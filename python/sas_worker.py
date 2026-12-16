#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SAS & XPT Zero-Lock Engine Worker powered by pyreadstat + DuckDB.
Runs in Extension Host workspace (supports both Windows local & Linux Remote-SSH).
Immediately releases .sas7bdat/.xpt file handles after reading into memory DuckDB.
"""

import sys
import os
import json
import time
import math
import codecs
import datetime
import traceback
import csv
import re
import subprocess
import shutil
import tempfile
from pathlib import Path
from collections import OrderedDict

import pyreadstat
import duckdb
import pandas as pd
try:
    from .xlsx_export import write_xlsx
except ImportError:
    from xlsx_export import write_xlsx
try:
    from .dataset_json import DatasetJsonSession
    from .rds_dataset import RdsSession
    from .session_common import ViewerSession, connect_viewer, quote_ident, validate_dataset_columns, validate_page_request, validate_page_cells, validate_order_by
except ImportError:  # The worker is also launched directly as a script by VS Code.
    from dataset_json import DatasetJsonSession
    from rds_dataset import RdsSession
    from session_common import ViewerSession, connect_viewer, quote_ident, validate_dataset_columns, validate_page_request, validate_page_cells, validate_order_by

# Force UTF-8 line-buffered stdio on Windows & Linux
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)


_DATETIME_FMT_RE = re.compile(
    r"^(?:DATETIME|DTDATE|DTMONYY|DTWKDATX|DTYEAR|DTYYQC|E8601DT|IS8601DT|B8601DT|MDYAMPM)(?:\d|\.|$)"
)
_DATE_FMT_RE = re.compile(
    r"^(?:DATE|YYMMDD[BCNDPS]?|MMDDYY[BCNDPS]?|DDMMYY[BCNDPS]?|E8601DA|IS8601DA|B8601DA|MONYY|WORDDAT[EX]|WEEKDAT[EX]|JULIAN)(?:\d|\.|$)"
)
_TIME_FMT_RE = re.compile(
    r"^(?:TIME(?:AMPM)?|TOD|HHMM|MMSS|E8601TM|IS8601TM|B8601TM)(?:\d|\.|$)"
)
_SAS_CODEC_ALIASES = {
    "WLATIN1": "cp1252",
    "WLATIN2": "cp1250",
    "WCYRILLIC": "cp1251",
    "WGREEK": "cp1253",
    "WTURKISH": "cp1254",
    "WHEBREW": "cp1255",
    "WARABIC": "cp1256",
    "WBALTIC": "cp1257",
    "WVIETNAMESE": "cp1258",
    "EUC-CN": "gb18030",
    "GBK": "gb18030",
    "GB2312": "gb18030",
    "SHIFT-JIS": "cp932",
    "SHIFT_JIS": "cp932",
    "SJIS": "cp932",
}


def _resolve_python_codec(encoding_name: str | None) -> str:
    if not encoding_name:
        return "utf-8"
    cleaned = encoding_name.strip()
    mapped = _SAS_CODEC_ALIASES.get(cleaned.upper(), cleaned)
    try:
        return codecs.lookup(mapped).name
    except LookupError:
        return "utf-8"


def _redecode_latin1_str(val, codec_name: str, cache: dict | None = None):
    if not isinstance(val, str) or not val or val.isascii():
        return val
    if cache is not None and val in cache:
        return cache[val]
    decoded = val.encode("latin1").decode(codec_name, errors="replace")
    if cache is not None and len(cache) < 65536:
        cache[val] = decoded
    return decoded


def infer_semantic_type(raw_type: str, sas_fmt: str) -> str:
    fmt_upper = (sas_fmt or "").strip().upper()
    if raw_type == "character" or fmt_upper.startswith("$"):
        return "string"
    if _DATETIME_FMT_RE.match(fmt_upper):
        return "datetime"
    if _DATE_FMT_RE.match(fmt_upper):
        return "date"
    if _TIME_FMT_RE.match(fmt_upper):
        return "time"
    return "number"


def serialize_value(val):
    if val is None:
        return None
    if isinstance(val, float):
        if math.isnan(val) or math.isinf(val):
            return None
        return val
    if isinstance(val, (datetime.datetime, pd.Timestamp)):
        if pd.isna(val):
            return None
        return val.isoformat(sep=" ")
    if isinstance(val, datetime.date):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, datetime.time):
        return val.isoformat()
    if pd.isna(val):
        return None
    return val


def sas_temporal_value(value, semantic_type):
    if pd.isna(value):
        return None
    try:
        numeric = float(value)
        if not math.isfinite(numeric):
            return None
        epoch = datetime.datetime(1960, 1, 1)
        if semantic_type == 'date':
            return (epoch + datetime.timedelta(days=int(numeric))).date()
        instant = epoch + datetime.timedelta(seconds=numeric)
        return instant.time() if semantic_type == 'time' else instant
    except (OverflowError, ValueError):
        return None


class DatasetSession:
    def __init__(self, file_path: str, encoding: str = None, auto_detect_catalog: bool = True):
        self.file_path = file_path
        self.encoding = encoding if encoding and encoding != "auto" else None
        self.auto_detect_catalog = auto_detect_catalog
        self.export_directory = tempfile.TemporaryDirectory(prefix="trial-viewer-export-")
        self.conn = None
        try:
            self.conn = connect_viewer(Path(self.export_directory.name))
        except Exception:
            if self.conn is not None:
                self.conn.close()
            self.export_directory.cleanup()
            raise
        self.metadata = {}
        self.raw_temporal_columns = {}
        self.filtered_counts = OrderedDict()
        self.profile_cache = OrderedDict()
        self.manual_catalog = None
        self.catalog_warnings = []
        self.special_missing_cells = {}  # (row_idx, col_name) -> 'A'..'Z' or '_'
        self.special_missing_counts = {}  # col_name -> {'A': count, ...}
        self.conn.create_function('sas_missing_code',
            lambda row, col: self.special_missing_cells.get((row, col), '.'),
            ['BIGINT', 'VARCHAR'], 'VARCHAR')
        try:
            self.load()
        except Exception:
            self.close()
            raise

    def _get_reader(self):
        ext = os.path.splitext(self.file_path)[1].lower().lstrip(".")
        if ext in ("xpt", "v8xpt"):
            return pyreadstat.read_xport, ext
        return pyreadstat.read_sas7bdat, "sas7bdat"

    def load(self):
        read_fn, file_type = self._get_reader()
        stat_info = os.stat(self.file_path)

        # 1. Read with user_missing=True first to capture SAS tagged missing (.A~.Z, ._)
        #    and raw numeric values before datetime conversion for [123/Fmt] toggle!
        # read_xport() in current pyreadstat releases does not expose the
        # user_missing option; keep reader-specific kwargs capability-aware.
        try:
            import inspect
            supports_user_missing = "user_missing" in inspect.signature(read_fn).parameters
        except (TypeError, ValueError):
            supports_user_missing = file_type == "sas7bdat"

        raw_kwargs = {"disable_datetime_conversion": True}
        if supports_user_missing:
            raw_kwargs["user_missing"] = True
        if self.encoding:
            raw_kwargs["encoding"] = self.encoding

        recovered_from_bytes = False
        target_encoding = self.encoding
        try:
            df_raw, meta = read_fn(self.file_path, **raw_kwargs)
        except UnicodeDecodeError:
            # SAS character variables have fixed byte lengths. When multi-byte text (e.g. UTF-8 Chinese)
            # is truncated at the column width boundary, pyreadstat fails with UnicodeDecodeError.
            # Similarly, XPT files may contain non-UTF-8 bytes without encoding tags.
            # Fall back to raw byte-preserving read via ISO-8859-1 (1-to-1 byte mapping) and decode with errors='replace'.
            if not target_encoding and file_type == "sas7bdat":
                try:
                    _, header_meta = read_fn(self.file_path, metadataonly=True)
                    header_enc = getattr(header_meta, "file_encoding", None)
                    if header_enc:
                        target_encoding = header_enc
                except Exception:
                    pass
            if not target_encoding:
                target_encoding = "UTF-8"

            fallback_kwargs = dict(raw_kwargs)
            fallback_kwargs["encoding"] = "ISO-8859-1"
            df_raw, meta = read_fn(self.file_path, **fallback_kwargs)
            recovered_from_bytes = True

            codec_name = _resolve_python_codec(target_encoding)
            decode_cache = {}

            # Decode non-ASCII column names if any and keep metadata dicts in sync
            if any(isinstance(c, str) and not c.isascii() for c in meta.column_names):
                rename_map = {c: _redecode_latin1_str(c, codec_name, decode_cache) for c in meta.column_names}
                meta.column_names = [rename_map[c] for c in meta.column_names]
                df_raw.columns = [rename_map.get(c, c) for c in df_raw.columns]
                for attr in (
                    "column_names_to_labels",
                    "original_variable_types",
                    "readstat_variable_types",
                    "variable_storage_width",
                    "missing_user_values",
                ):
                    mapping = getattr(meta, attr, None)
                    if isinstance(mapping, dict):
                        setattr(meta, attr, {rename_map.get(k, k): v for k, v in mapping.items()})

            # Decode DataFrame string columns (skip pure ASCII values for speed)
            for col in meta.column_names:
                r_type = (meta.readstat_variable_types or {}).get(col) or "string"
                if r_type == "string" and col in df_raw.columns:
                    df_raw[col] = df_raw[col].map(
                        lambda v, c=codec_name, cache=decode_cache: _redecode_latin1_str(v, c, cache)
                    )

            # Decode column labels
            if meta.column_names_to_labels:
                meta.column_names_to_labels = {
                    k: _redecode_latin1_str(v, codec_name, decode_cache)
                    for k, v in meta.column_names_to_labels.items()
                }

            # Decode file label and table name if present
            if getattr(meta, "file_label", None):
                meta.file_label = _redecode_latin1_str(meta.file_label, codec_name, decode_cache)
            if getattr(meta, "table_name", None):
                meta.table_name = _redecode_latin1_str(meta.table_name, codec_name, decode_cache)

        # At this exact point, pyreadstat has already closed all OS file handles (Zero-Lock!)

        self.special_missing_cells.clear()
        self.special_missing_counts.clear()

        validate_dataset_columns(meta.column_names)
        variables = []
        # Share unchanged buffers with raw mode; only replace converted columns.
        df_clean = df_raw.copy(deep=False)
        temporal_columns = {}
        for idx, col in enumerate(meta.column_names):
            label = (meta.column_names_to_labels or {}).get(col) or ""
            sas_fmt = (meta.original_variable_types or {}).get(col) or ""
            r_type = (meta.readstat_variable_types or {}).get(col) or "string"
            raw_kind = "character" if r_type == "string" else "numeric"
            width = (meta.variable_storage_width or {}).get(col) or 8
            sem_type = infer_semantic_type(raw_kind, sas_fmt)

            # Scan numeric columns in df_raw for string tags ('A'..'Z', '_') produced by user_missing=True
            tags = set((meta.missing_user_values or {}).get(col, []))
            if raw_kind == "numeric" and tags:
                s = df_raw[col]
                mask = s.isin(tags)
                if mask.any():
                    counts = {}
                    for r_idx, tag_val in s[mask].items():
                        self.special_missing_cells[(int(r_idx), col)] = tag_val
                        counts[tag_val] = counts.get(tag_val, 0) + 1
                    self.special_missing_counts[col] = counts

            if sem_type in ('date', 'datetime', 'time'):
                source = df_raw[col].mask(mask) if tags else df_raw[col]
                df_clean[col] = pd.Series(
                    (sas_temporal_value(value, sem_type) for value in source),
                    index=source.index, dtype=object,
                )
                temporal_columns[col] = {'date': 'DATE', 'datetime': 'TIMESTAMP', 'time': 'TIME'}[sem_type]
            elif raw_kind == 'numeric' and tags:
                df_clean[col] = pd.to_numeric(df_raw[col].mask(mask)).astype(float)

            variables.append({
                "index": idx,
                "name": col,
                "label": label,
                "type": sem_type,
                "rawType": raw_kind,
                "sasFormat": sas_fmt,
                "storageWidth": int(width),
            })

        # Some SAS writers encode ._ in a form that the Python binding merges with .
        ambiguous = [v['name'] for v in variables if v['rawType'] == 'numeric'
                     and df_raw[v['name']].isna().any()]
        scanner = Path(__file__).resolve().parents[1] / 'dist' / 'readstat' / 'scan-missing.cjs'
        node = os.environ.get('SAS_VIEWER_NODE') or shutil.which('node')
        if ambiguous and scanner.is_file() and node:
            env = dict(os.environ, ELECTRON_RUN_AS_NODE='1')
            try:
                completed = subprocess.run([node, str(scanner), self.file_path, self.encoding or ''],
                    input=json.dumps(ambiguous), encoding='utf-8', capture_output=True, check=True, env=env,
                    timeout=120)
            except (OSError, subprocess.SubprocessError) as exc:
                raise RuntimeError('ReadStat 缺失码校验失败，无法确认 . 与 ._ 的区分。') from exc
            arrays = {col: df_raw[col].array for col in ambiguous}
            for line in completed.stdout.splitlines():
                row, col = json.loads(line)
                if pd.isna(arrays[col][row]):
                    self.special_missing_cells[(row, col)] = '_'
                    counts = self.special_missing_counts.setdefault(col, {})
                    counts['_'] = counts.get('_', 0) + 1

        # Add internal 0-based _row_id_ to preserve exact SAS observation order & map raw/missing cells
        df_clean.insert(0, "__sas_row_id__", range(len(df_clean)))
        self.raw_temporal_columns = {
            col: df_raw[col].array for col in temporal_columns
        }

        self.conn.execute("DROP TABLE IF EXISTS current_dataset;")
        self.conn.register("df_clean_view", df_clean)
        projection = [quote_ident('__sas_row_id__')]
        for col in meta.column_names:
            ident = quote_ident(col)
            sql_type = temporal_columns.get(col)
            projection.append(f'CAST({ident} AS {sql_type}) AS {ident}' if sql_type else ident)
        self.conn.execute(f"CREATE TABLE current_dataset AS SELECT {', '.join(projection)} FROM df_clean_view;")
        self.conn.unregister("df_clean_view")

        # Auto-detect formats.sas7bcat in same or parent directory
        detected_cat = None
        cat_formats = {}
        cat_warnings = []
        if self.auto_detect_catalog:
            folder = os.path.dirname(self.file_path)
            parent = os.path.dirname(folder)
            for candidate in [
                os.path.join(folder, "formats.sas7bcat"),
                os.path.join(parent, "formats.sas7bcat"),
            ]:
                if os.path.isfile(candidate):
                    try:
                        cat_formats = self.load_catalog(candidate)
                        cat_warnings = list(self.catalog_warnings)
                        detected_cat = candidate
                        break
                    except Exception:
                        pass

        created_str = meta.creation_time.isoformat() if getattr(meta, "creation_time", None) else None
        modified_str = meta.modification_time.isoformat() if getattr(meta, "modification_time", None) else None

        reported_encoding = target_encoding if recovered_from_bytes else (getattr(meta, "file_encoding", None) or (self.encoding or "UTF-8"))
        self.metadata = {
            "filePath": self.file_path,
            "fileName": os.path.basename(self.file_path),
            "fileType": file_type,
            "datasetName": getattr(meta, "table_name", None) or os.path.splitext(os.path.basename(self.file_path))[0].upper(),
            "datasetLabel": getattr(meta, "file_label", None) or "",
            "rowCount": len(df_clean),
            "columnCount": int(meta.number_columns),
            "encoding": reported_encoding,
            "compression": str(getattr(meta, "file_compression", None) or "NONE"),
            "createdAt": created_str,
            "modifiedAt": modified_str,
            "fileSizeBytes": int(stat_info.st_size),
            "engineName": f"DuckDB {duckdb.__version__} + pyreadstat {pyreadstat.__version__} (Zero-Lock)",
            "detectedCatalogPath": detected_cat,
            "catalogFormats": cat_formats,
            "catalogWarnings": cat_warnings,
            "variables": variables,
        }
        return self.metadata

    def load_catalog(self, catalog_path: str) -> dict:
        self.catalog_warnings = []
        if catalog_path.lower().endswith('.csv'):
            return self.load_format_rules(catalog_path)
        # A same-stem CNTLOUT export is authoritative: the binary binding only
        # exposes point labels and cannot reconstruct interval endpoints.
        companion = Path(catalog_path).with_suffix('.csv')
        if Path(catalog_path).is_file() and companion.is_file():
            return self.load_format_rules(companion)
        # Only override catalog encoding when explicitly selected by user;
        # otherwise let pyreadstat respect the catalog's own file header encoding.
        kwargs = {"encoding": self.encoding} if self.encoding else {}
        try:
            _, cat_meta = pyreadstat.read_sas7bcat(catalog_path, **kwargs)
        except UnicodeDecodeError:
            _, cat_meta = pyreadstat.read_sas7bcat(catalog_path, encoding="ISO-8859-1")
            codec_name = _resolve_python_codec(self.encoding or "UTF-8")
            decode_cache = {}
            decoded_labels = {}
            for fmt_name, mapping in (cat_meta.value_labels or {}).items():
                decoded_fmt = _redecode_latin1_str(fmt_name, codec_name, decode_cache)
                decoded_labels[decoded_fmt] = {
                    _redecode_latin1_str(k, codec_name, decode_cache):
                    _redecode_latin1_str(v, codec_name, decode_cache)
                    for k, v in mapping.items()
                }
            cat_meta.value_labels = decoded_labels
        result = {}
        for fmt_name, mapping in (cat_meta.value_labels or {}).items():
            clean_name = fmt_name.upper().rstrip(".")
            result[clean_name] = {str(k): str(v) for k, v in mapping.items()}
        self.catalog_warnings.append(
            '二进制目录仅提取离散标签，无法确认复杂规则。普通区间请提供同名 CNTLOUT CSV；复杂显示值请在 SAS 中生成。'
        )
        return result

    def attach_catalog(self, catalog_path):
        formats = self.load_catalog(catalog_path)
        self.manual_catalog = catalog_path
        self.metadata.update(
            detectedCatalogPath=catalog_path,
            catalogFormats=formats,
            catalogWarnings=list(self.catalog_warnings),
        )
        return {
            "catalogPath": catalog_path,
            "catalogFormats": formats,
            "catalogWarnings": list(self.catalog_warnings),
        }

    def load_format_rules(self, path):
        """Import a UTF-8 CSV exported from SAS PROC FORMAT CNTLOUT."""
        unsupported = {}
        result = {}
        with open(path, encoding='utf-8-sig', newline='') as source:
            reader = csv.DictReader(source)
            reader.fieldnames = [name.strip().upper() for name in reader.fieldnames or []]
            if not {'FMTNAME', 'TYPE', 'START', 'END', 'LABEL', 'HLO'} <= set(reader.fieldnames):
                raise ValueError('CNTLOUT CSV requires FMTNAME, TYPE, START, END, LABEL, HLO.')
            for index, row in enumerate(reader, 1):
                if index > 100_000:
                    raise ValueError('CNTLOUT CSV exceeds 100,000 rules.')
                if any(row[k] is None for k in ('FMTNAME', 'TYPE', 'HLO', 'START', 'END', 'LABEL')):
                    raise ValueError(f'Incomplete CNTLOUT row {index}.')
                name, kind, flags = (row[k].strip().upper() for k in ('FMTNAME', 'TYPE', 'HLO'))
                if not name or not name.lstrip('$'):
                    raise ValueError(f'Invalid format name in CNTLOUT row {index}.')
                if kind in ('I', 'J'):
                    continue  # Input-only definitions can share names with display formats.
                if kind not in ('C', 'N', 'P'):
                    raise ValueError(f'Unsupported CNTLOUT format type for {name}: {kind}.')
                key = ('$' if kind == 'C' else '') + name.lstrip('$')
                reasons = []
                if kind == 'P':
                    reasons.append('PICTURE')
                if re.match(r'^\[[A-Za-z_][A-Za-z0-9_]*\.\]$', row['LABEL'].lstrip()):
                    reasons.append('嵌套格式引用')
                if 'M' in flags:
                    reasons.append('MULTILABEL')
                if 'N' in flags or 'S' in flags:
                    reasons.append('NOTSORTED')
                if 'F' in flags:
                    reasons.append('嵌套或函数格式')
                other_flags = set(flags) - set('LHOMSF')
                if other_flags and kind != 'P':
                    reasons.append(f'HLO={",".join(sorted(other_flags))}')
                picture_fields = ('PREFIX', 'MULT', 'FILL', 'NOEDIT', 'DECSEP', 'DIG3SEP', 'DATATYPE', 'LANGUAGE')
                if any((row.get(field) or '').strip() not in ('', '.', '0') for field in picture_fields):
                    reasons.append('PICTURE')
                if reasons:
                    unsupported.setdefault(key, set()).update(reasons)
                    continue
                fuzz_text = (row.get('FUZZ') or '').strip()
                fuzz = float(fuzz_text) if fuzz_text not in ('', '.') else 0.0
                if not math.isfinite(fuzz) or fuzz < 0:
                    raise ValueError(f'Invalid FUZZ for {name}.')
                result.setdefault(key, []).append({
                    'start': row['START'], 'end': row['END'], 'flags': flags,
                    'excludeStart': (row.get('SEXCL') or '').strip().upper() in ('Y', '1'),
                    'excludeEnd': (row.get('EEXCL') or '').strip().upper() in ('Y', '1'),
                    'fuzz': fuzz,
                    'label': row['LABEL'],
                })
        # Block the whole format, including fallback to a similarly named one.
        for key in unsupported:
            result[key] = None
        self.catalog_warnings = [
            f'{key}（{"、".join(sorted(reasons))}）未应用标签' for key, reasons in sorted(unsupported.items())
        ]
        return result

    def order_clause(self, order_by, nulls_first_asc=True):
        parts = []
        allowed = {v['name'] for v in self.metadata['variables']}
        order_by = validate_order_by(order_by, allowed)
        for item in order_by:
            column = item['column']
            ident = quote_ident(column)
            direction = item['direction']
            first = nulls_first_asc == (direction == 'ASC')
            parts.append(f"{ident} {direction} NULLS {'FIRST' if first else 'LAST'}")
            if column in self.special_missing_counts:
                name = "'" + column.replace("'", "''") + "'"
                code = f"sas_missing_code(__sas_row_id__, {name})"
                parts.append(f"CASE WHEN {ident} IS NULL THEN CASE {code} WHEN '_' THEN '' ELSE {code} END END {direction}")
        return 'ORDER BY ' + ', '.join(parts + ['__sas_row_id__ ASC'])

    def query_rows(
        self,
        offset: int,
        limit: int,
        columns: list = None,
        where_sql: str = None,
        order_by: list = None,
        nulls_first_asc: bool = True,
    ) -> dict:
        t0 = time.perf_counter()
        all_var_names = [v["name"] for v in self.metadata["variables"]]
        selected_cols = validate_page_request(offset, limit, columns, all_var_names)

        select_expr = ", ".join(["__sas_row_id__"] + [quote_ident(c) for c in selected_cols])
        base_source = (
            f"(SELECT * FROM current_dataset WHERE {where_sql})"
            if where_sql and where_sql.strip()
            else "current_dataset"
        )

        filter_key = (where_sql or "").strip()
        if not filter_key:
            total_filtered = self.metadata["rowCount"]
        else:
            if filter_key not in self.filtered_counts:
                self.filtered_counts[filter_key] = self.conn.execute(f"SELECT COUNT(*) FROM {base_source}").fetchone()[0]
                if len(self.filtered_counts) > 32:
                    self.filtered_counts.popitem(last=False)
            total_filtered = self.filtered_counts[filter_key]
            self.filtered_counts.move_to_end(filter_key)

        validate_page_cells(min(limit, max(0, int(total_filtered) - offset)), selected_cols)

        order_clause = self.order_clause(order_by, nulls_first_asc)

        if not filter_key and not order_by:
            lo = max(0, int(offset))
            hi = lo + max(0, int(limit))
            base_source = f"(SELECT * FROM current_dataset WHERE __sas_row_id__ >= {lo} AND __sas_row_id__ < {hi})"
            offset_in_source = 0
        else:
            offset_in_source = max(0, int(offset))
        sql = f"""
            SELECT {select_expr}
            FROM {base_source}
            {order_clause}
            LIMIT {max(0, int(limit))}
            OFFSET {offset_in_source};
        """
        cur = self.conn.execute(sql)
        col_names = [desc[0] for desc in cur.description]
        fetched = cur.fetchall()

        rows = []
        raw_rows = []
        special_missing = {}
        for slice_idx, tup in enumerate(fetched):
            orig_row_id = int(tup[0])
            row_obj = {"__rowNum__": orig_row_id + 1}
            raw_obj = {"__rowNum__": orig_row_id + 1}

            for c_i, col_name in enumerate(col_names[1:], start=1):
                val = serialize_value(tup[c_i])
                row_obj[col_name] = val
                # Raw underlying SAS numeric / string value
                raw_cell = self.raw_temporal_columns[col_name][orig_row_id] \
                    if col_name in self.raw_temporal_columns else tup[c_i]
                if (orig_row_id, col_name) in self.special_missing_cells:
                    tag = self.special_missing_cells[(orig_row_id, col_name)]
                    special_missing[f"{slice_idx}:{col_name}"] = tag
                    raw_obj[col_name] = f".{tag}"
                else:
                    raw_obj[col_name] = serialize_value(raw_cell)

            rows.append(row_obj)
            raw_rows.append(raw_obj)

        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        return {
            "offset": offset,
            "rows": rows,
            "rawRows": raw_rows,
            "specialMissing": special_missing,
            "totalFilteredRows": int(total_filtered),
            "executionTimeMs": elapsed_ms,
        }

    def distinct_values(self, column_name: str, search: str = None, where_sql: str = None) -> dict:
        items, total_distinct = self.group_values(column_name, where_sql, 200, search)
        return {"columnName": column_name, "items": items, "hasMore": total_distinct > len(items),
                "totalDistinct": total_distinct}

    def group_values(self, column_name, where_sql, limit, search=None):
        allowed = {v['name'] for v in self.metadata['variables']}
        if column_name not in allowed:
            raise ValueError(f"Unknown column: {column_name!r}")
        if search is not None and (not isinstance(search, str) or len(search) > 256):
            raise ValueError("Distinct-value search must be text of at most 256 characters.")
        col_ident = quote_ident(column_name)
        meta = next(v for v in self.metadata['variables'] if v['name'] == column_name)
        quoted_name = "'" + column_name.replace("'", "''") + "'"
        if meta['rawType'] == 'numeric':
            code = (f"sas_missing_code(__sas_row_id__, {quoted_name})"
                    if column_name in self.special_missing_counts else "'.'")
            tag = f"CASE WHEN {col_ident} IS NULL THEN {code} END"
            value = col_ident
        else:
            value = f"CASE WHEN trim({col_ident}, ' ') = '' THEN NULL ELSE {col_ident} END"
            tag = "NULL::VARCHAR"
        base_source = (
            f"(SELECT * FROM current_dataset WHERE {where_sql})"
            if where_sql and where_sql.strip()
            else "current_dataset"
        )
        search_filter = ""
        params = []
        if search and search.strip():
            search_filter = "WHERE contains(lower(coalesce(CASE WHEN tag = '.' THEN '.' ELSE '.' || tag END, CAST(val AS VARCHAR), '')), lower(?))"
            params.append(search.strip())

        sql = f"""
            WITH values_with_tags AS (SELECT {value} AS val, {tag} AS tag FROM {base_source}),
            grouped AS (SELECT val, tag, COUNT(*) AS cnt FROM values_with_tags {search_filter} GROUP BY val, tag)
            SELECT val, tag, cnt, COUNT(*) OVER () FROM grouped
            ORDER BY cnt DESC, val ASC NULLS FIRST, CASE WHEN tag = '_' THEN 0 WHEN tag = '.' THEN 1 ELSE 2 END, tag
            LIMIT {limit};
        """
        res = self.conn.execute(sql, params).fetchall()
        items = [{"value": serialize_value(v), "count": cnt, **({'missingTag': tag} if tag else {})}
                 for v, tag, cnt, _ in res]
        return items, res[0][3] if res else 0

    def profile_column(self, column_name: str, where_sql: str = None) -> dict:
        cache_key = (column_name, (where_sql or "").strip())
        cache = getattr(self, "profile_cache", None)
        if cache is not None and cache_key in cache:
            cache.move_to_end(cache_key)
            return cache[cache_key]
        col_ident = quote_ident(column_name)
        var_meta = next((v for v in self.metadata["variables"] if v["name"] == column_name), None)
        if var_meta is None:
            raise ValueError(f"Unknown column: {column_name!r}")
        base_source = (
            f"(SELECT * FROM current_dataset WHERE {where_sql})"
            if where_sql and where_sql.strip()
            else "current_dataset"
        )

        missing_expr = f"{col_ident} IS NULL" if var_meta['rawType'] == 'numeric' else f"({col_ident} IS NULL OR trim({col_ident}, ' ') = '')"
        totals = self.conn.execute(
            f"""
            SELECT
                COUNT(*)::BIGINT AS total_cnt,
                COUNT(*) FILTER (WHERE {missing_expr}) AS miss_cnt,
                COUNT(DISTINCT {col_ident}) FILTER (WHERE NOT ({missing_expr})) AS dist_cnt
            FROM {base_source};
            """
        ).fetchone()
        total_cnt = int(totals[0] or 0)
        miss_cnt = int(totals[1] or 0)
        dist_cnt = int(totals[2] or 0)

        numeric_stats = None
        if var_meta and var_meta["rawType"] == "numeric" and var_meta["type"] == "number":
            st = self.conn.execute(
                f"""
                SELECT
                    COUNT({col_ident})::BIGINT AS n,
                    MIN({col_ident})::DOUBLE,
                    QUANTILE_CONT({col_ident}, 0.25)::DOUBLE,
                    MEDIAN({col_ident})::DOUBLE,
                    AVG({col_ident})::DOUBLE,
                    STDDEV_SAMP({col_ident})::DOUBLE,
                    QUANTILE_CONT({col_ident}, 0.75)::DOUBLE,
                    MAX({col_ident})::DOUBLE
                FROM {base_source}
                WHERE {col_ident} IS NOT NULL;
                """
            ).fetchone()
            n_val = int(st[0] or 0)
            hist_bins = []
            if n_val > 0 and st[1] is not None and st[7] is not None:
                min_v, max_v = float(st[1]), float(st[7])
                if max_v > min_v:
                    step = (max_v - min_v) / 10.0
                    expressions, bounds, ranges = [], [], []
                    for b in range(10):
                        b_start = min_v + b * step
                        b_end = max_v if b == 9 else min_v + (b + 1) * step
                        op_right = "<=" if b == 9 else "<"
                        expressions.append(f"COUNT(*) FILTER (WHERE {col_ident} >= ? AND {col_ident} {op_right} ?)")
                        bounds.extend([b_start, b_end])
                        ranges.append((b_start, b_end))
                    counts = self.conn.execute(f"SELECT {', '.join(expressions)} FROM {base_source}", bounds).fetchone()
                    for (b_start, b_end), b_cnt in zip(ranges, counts):
                        hist_bins.append({
                            "binStart": round(b_start, 4),
                            "binEnd": round(b_end, 4),
                            "count": int(b_cnt),
                        })
                else:
                    hist_bins.append({"binStart": min_v, "binEnd": max_v, "count": n_val})

            numeric_stats = {
                "n": n_val,
                "min": serialize_value(st[1]),
                "q25": serialize_value(st[2]),
                "median": serialize_value(st[3]),
                "mean": round(float(st[4]), 4) if st[4] is not None and not math.isnan(st[4]) else None,
                "stdDev": round(float(st[5]), 4) if st[5] is not None and not math.isnan(st[5]) else None,
                "q75": serialize_value(st[6]),
                "max": serialize_value(st[7]),
                "histogram": hist_bins,
            }

        freq_rows, _ = self.group_values(column_name, where_sql, 30)
        top_freq = [
            {
                **r,
                "percentage": round((r['count'] / total_cnt * 100.0), 2) if total_cnt > 0 else 0.0,
            }
            for r in freq_rows
        ]

        tag_counts = self.special_missing_counts.get(column_name)
        if tag_counts and where_sql and where_sql.strip():
            tag_counts = {}
            ids = self.conn.execute(
                f"SELECT __sas_row_id__ FROM {base_source} WHERE {col_ident} IS NULL"
            )
            while batch := ids.fetchmany(2048):
                for (row_id,) in batch:
                    tag = self.special_missing_cells.get((row_id, column_name))
                    if tag is not None:
                        tag_counts[tag] = tag_counts.get(tag, 0) + 1

        result = {
            "columnName": column_name,
            "totalCount": total_cnt,
            "missingCount": miss_cnt,
            "specialMissingBreakdown": tag_counts,
            "missingGroups": ({tag: (tag_counts or {}).get(tag, 0) for tag in '_ABCDEFGHIJKLMNOPQRSTUVWXYZ'} |
                {'.': miss_cnt - sum((tag_counts or {}).values())}) if var_meta['rawType'] == 'numeric' else None,
            "distinctCount": dist_cnt,
            "numericStats": numeric_stats,
            "topFrequencies": top_freq,
        }
        if cache is not None:
            cache[cache_key] = result
            if len(cache) > 32:
                cache.popitem(last=False)
        return result

    def export_data(
        self,
        target_path: str,
        fmt: str,
        columns: list = None,
        where_sql: str = None,
        order_by: list = None,
        nulls_first_asc: bool = True,
    ):
        all_var_names = [v["name"] for v in self.metadata["variables"]]
        selected_cols = all_var_names if columns is None else [c for c in columns if c in all_var_names]
        if columns is not None and (not selected_cols or len(set(selected_cols)) != len(selected_cols) or len(selected_cols) != len(columns)):
            raise ValueError("Export requires at least one valid column.")
        projected = [quote_ident(c) for c in selected_cols]
        used_names = {name.casefold() for name in all_var_names}
        for variable in self.metadata['variables']:
            name = variable['name']
            if name not in selected_cols or name not in self.special_missing_counts:
                continue
            alias = f'{name}__sas_missing'
            while alias.casefold() in used_names:
                alias += '_'
            used_names.add(alias.casefold())
            quoted_name = "'" + name.replace("'", "''") + "'"
            code = f"sas_missing_code(__sas_row_id__, {quoted_name})"
            projected.append(f"CASE WHEN {quote_ident(name)} IS NULL THEN CASE WHEN {code} = '.' THEN '.' ELSE '.' || {code} END END AS {quote_ident(alias)}")
        select_expr = ", ".join(projected)
        base_source = (
            f"(SELECT * FROM current_dataset WHERE {where_sql})"
            if where_sql and where_sql.strip()
            else "current_dataset"
        )
        order_clause = self.order_clause(order_by, nulls_first_asc)

        if fmt not in {"csv", "parquet", "xlsx"}:
            raise ValueError(f"Unsupported export format: {fmt!r}")
        target = Path(target_path).absolute()
        with tempfile.TemporaryDirectory(dir=self.export_directory.name) as directory:
            intermediate = Path(directory) / f"export.{fmt}"
            query = f"SELECT {select_expr} FROM {base_source} {order_clause}"
            if fmt == "xlsx":
                cursor = self.conn.execute(query)
                write_xlsx(intermediate, [description[0] for description in cursor.description], cursor)
            else:
                format_clause = "FORMAT CSV, HEADER TRUE" if fmt == "csv" else "FORMAT PARQUET"
                self.conn.execute(f"COPY ({query}) TO ? ({format_clause})", [intermediate.as_posix()])
            # Stage on the destination filesystem, so failed copies cannot truncate an existing export.
            with tempfile.TemporaryDirectory(dir=target.parent) as staging:
                staged = Path(staging) / "export"
                shutil.copyfile(intermediate, staged)
                staged.replace(target)

    def close(self):
        try:
            self.conn.close()
        except Exception:
            pass
        self.raw_temporal_columns = {}
        self.export_directory.cleanup()


sessions: dict[str, ViewerSession] = {}


def create_session(file_path, encoding=None, auto_detect_catalog=True, rscript_path="") -> ViewerSession:
    ext = os.path.splitext(file_path)[1].lower()
    if ext in (".json", ".ndjson"):
        return DatasetJsonSession(file_path)
    if ext == ".rds":
        return RdsSession(file_path, rscript_path=rscript_path)
    return DatasetSession(file_path, encoding, auto_detect_catalog)


def handle_rpc(req: dict):
    method = req.get("method")
    params = req.get("params") or {}
    session_id = params.get("sessionId")

    if method == "ping":
        return {"ok": True, "duckdb": duckdb.__version__, "pyreadstat": pyreadstat.__version__}

    if method == "open":
        if session_id in sessions:
            sessions[session_id].close()
        sess = create_session(
            params["filePath"],
            params.get("encoding"),
            params.get("autoDetectCatalog", True),
            params.get("rscriptPath", ""),
        )
        sessions[session_id] = sess
        return sess.metadata

    if session_id not in sessions:
        raise RuntimeError(f"Dataset session '{session_id}' is not open.")
    sess = sessions[session_id]

    if method == "reload":
        replacement = create_session(
            sess.file_path,
            params.get("encoding", sess.encoding),
            sess.auto_detect_catalog,
            getattr(sess, "rscript_path", ""),
        )
        if sess.manual_catalog:
            try:
                replacement.attach_catalog(sess.manual_catalog)
            except Exception:
                replacement.close()
                raise
        sessions[session_id] = replacement
        sess.close()
        return replacement.metadata

    if method == "query_rows":
        return sess.query_rows(
            offset=params.get("offset", 0),
            limit=params.get("limit", 500),
            columns=params.get("columns"),
            where_sql=params.get("whereSql"),
            order_by=params.get("orderBy"),
            nulls_first_asc=params.get("nullsFirstAsc", True),
        )

    if method == "distinct_values":
        return sess.distinct_values(
            column_name=params["columnName"],
            search=params.get("search"),
            where_sql=params.get("whereSql"),
        )

    if method == "profile_column":
        return sess.profile_column(
            column_name=params["columnName"],
            where_sql=params.get("whereSql"),
        )

    if method == "attach_catalog":
        if not isinstance(sess, DatasetSession):
            raise ValueError("SAS format catalogs are supported only for SAS datasets.")
        return sess.attach_catalog(params["catalogPath"])

    if method == "export_data":
        sess.export_data(
            target_path=params["targetPath"],
            fmt=params.get("format", "csv"),
            columns=params.get("columns"),
            where_sql=params.get("whereSql"),
            order_by=params.get("orderBy"),
            nulls_first_asc=params.get("nullsFirstAsc", True),
        )
        return {"exported": True, "targetPath": params["targetPath"]}

    if method == "close":
        sess.close()
        del sessions[session_id]
        return {"closed": True}

    raise ValueError(f"Unknown RPC method: {method}")


def main():
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            result = handle_rpc(req)
            resp = {"id": req_id, "result": result}
        except Exception as exc:
            sys.stderr.write(traceback.format_exc() + "\n")
            sys.stderr.flush()
            resp = {"id": req_id, "error": {"message": str(exc)}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
