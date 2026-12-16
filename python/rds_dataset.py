"""Read-only RDS data-frame adapter backed by an isolated Rscript process."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time

try:
    from .session_common import ROW_ID as _ROW_ID, connect_viewer, quote_ident as _quote_ident, validate_dataset_columns, validate_page_request, validate_page_cells
except ImportError:
    from session_common import ROW_ID as _ROW_ID, connect_viewer, quote_ident as _quote_ident, validate_dataset_columns, validate_page_request, validate_page_cells


class RdsSession:
    def __init__(self, file_path: str, rscript_path: str = "", worker_path: str = ""):
        self.file_path = file_path
        self.rscript_path = rscript_path
        self.worker_path = worker_path
        self.encoding = "UTF-8"
        self.auto_detect_catalog = False
        self.manual_catalog = None
        self.conn = connect_viewer()
        self.raw_df = None
        self.filtered_counts = {}
        self.special_missing_counts = {}
        self.special_missing_cells = {}
        script = worker_path or os.path.join(os.path.dirname(__file__), "rds_worker.R")
        executable = self._resolve_rscript(rscript_path)
        if not executable:
            self.conn.close()
            raise RuntimeError(
                "未找到 Rscript。请安装 R，或在设置 sasdatasetsViewer.rscriptPath 中指定 Rscript 可执行文件。"
            )
        try:
            self.metadata = self._load(executable, script)
        except Exception:
            self.conn.close()
            raise

    @staticmethod
    def _resolve_rscript(configured: str):
        if configured.strip():
            return configured.strip()
        if os.name == "nt":
            roots = (
                os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "R"),
                os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), "R"),
            )
            candidates = []
            for root in roots:
                try:
                    for name in os.listdir(root):
                        match = re.fullmatch(r"R-(\d+)\.(\d+)\.(\d+)", name)
                        executable = os.path.join(root, name, "bin", "Rscript.exe")
                        if match and os.path.isfile(executable):
                            candidates.append((tuple(map(int, match.groups())), executable))
                except OSError:
                    continue
            if candidates:
                return max(candidates, key=lambda candidate: candidate[0])[1]
        return shutil.which("Rscript")

    def _load(self, executable: str, script: str):
        worker_env = os.environ.copy()
        if os.name == "nt":
            # POSIX locale values such as C.UTF-8 are not valid Windows R
            # locales and can corrupt non-ASCII paths in commandArgs().
            for name in tuple(worker_env):
                if name.upper() == "LANG" or name.upper().startswith("LC_"):
                    worker_env.pop(name, None)
        stderr_file = tempfile.TemporaryFile(mode="w+t", encoding="utf-8")
        try:
            process = subprocess.Popen(
                [executable, "--vanilla", script, self.file_path],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=stderr_file,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=worker_env,
            )
        except Exception:
            stderr_file.close()
            raise
        timed_out = threading.Event()
        def stop_overdue_process():
            timed_out.set()
            try:
                process.kill()
            except OSError:
                pass
        timeout = threading.Timer(15 * 60, stop_overdue_process)
        timeout.daemon = True
        timeout.start()
        started = time.perf_counter()
        try:
            first = process.stdout.readline()
            if not first:
                stderr_file.seek(0)
                error = stderr_file.read().strip()
                process.wait()
                if timed_out.is_set():
                    raise RuntimeError("RDS preview exceeded the 15 minute load limit.")
                raise RuntimeError(error or "Rscript did not return RDS metadata.")
            envelope = json.loads(first)
            if envelope.get("kind") != "metadata" or not isinstance(envelope.get("metadata"), dict):
                raise RuntimeError("RDS Worker returned an invalid metadata record.")
            metadata = envelope["metadata"]
            variables = metadata.get("variables")
            if not isinstance(variables, list):
                raise RuntimeError("RDS Worker returned invalid column metadata.")

            names = [v["name"] for v in variables]
            validate_dataset_columns(names)
            schema = [_quote_ident(_ROW_ID) + " BIGINT"]
            schema.extend(_quote_ident(name) + " VARCHAR" for name in names)
            self.conn.execute(f"CREATE TABLE current_dataset ({', '.join(schema)})")
            placeholders = ", ".join("?" for _ in range(len(names) + 1))
            insert = f"INSERT INTO current_dataset VALUES ({placeholders})"
            batch = []
            row_index = 0
            for line in process.stdout:
                record = json.loads(line)
                if record.get("kind") != "row":
                    raise RuntimeError("RDS Worker returned an invalid row record.")
                values = record.get("values")
                if not isinstance(values, list) or len(values) != len(names):
                    raise RuntimeError(f"RDS row {row_index} does not match its column count.")
                batch.append([
                    row_index,
                    *[None if value is None else str(value) for value in values],
                ])
                row_index += 1
                if len(batch) >= 500:
                    self.conn.executemany(insert, batch)
                    batch.clear()
            if batch:
                self.conn.executemany(insert, batch)
            stderr_file.seek(0)
            stderr = stderr_file.read().strip()
            code = process.wait()
            if timed_out.is_set():
                raise RuntimeError("RDS preview exceeded the 15 minute load limit.")
            if code != 0:
                raise RuntimeError(stderr or f"Rscript exited with code {code}.")
            if row_index != metadata.get("rowCount"):
                raise RuntimeError(
                    f"RDS row count mismatch: metadata declares {metadata.get('rowCount')}, received {row_index}."
                )
            metadata["filePath"] = os.path.abspath(self.file_path).replace("\\", "/")
            metadata["fileName"] = os.path.basename(self.file_path)
            metadata["datasetName"] = os.path.splitext(os.path.basename(self.file_path))[0]
            metadata["fileSizeBytes"] = os.path.getsize(self.file_path)
            metadata["loadTimeMs"] = round((time.perf_counter() - started) * 1000, 2)
            return metadata
        except Exception:
            if process.poll() is None:
                process.kill()
            process.wait()
            raise
        finally:
            timeout.cancel()
            process.stdout.close()
            stderr_file.close()

    def query_rows(self, offset, limit, columns=None, where_sql=None, order_by=None, **_kwargs):
        if where_sql and where_sql.strip() or order_by:
            raise ValueError("RDS 首版仅支持原序分页浏览。")
        started = time.perf_counter()
        all_columns = [v["name"] for v in self.metadata["variables"]]
        selected = validate_page_request(offset, limit, columns, all_columns)
        validate_page_cells(min(limit, max(0, self.metadata["rowCount"] - offset)), selected)
        projection = ", ".join([_quote_ident(_ROW_ID)] + [_quote_ident(c) for c in selected])
        fetched = self.conn.execute(
            f"SELECT {projection} FROM current_dataset ORDER BY {_quote_ident(_ROW_ID)} LIMIT ? OFFSET ?",
            [limit, offset],
        ).fetchall()
        rows = [
            {**dict(zip(selected, row[1:])), "__rowNum__": int(row[0]) + 1}
            for row in fetched
        ]
        return {
            "offset": offset,
            "rows": rows,
            "totalFilteredRows": self.metadata["rowCount"],
            "executionTimeMs": round((time.perf_counter() - started) * 1000, 2),
        }

    def close(self):
        try:
            self.conn.close()
        except Exception:
            pass
        self.raw_df = None
