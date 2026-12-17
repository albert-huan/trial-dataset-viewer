"""Read-only, bounded-memory ingestion for CDISC Dataset-JSON v1.1."""

from __future__ import annotations

import json
import math
import os
import pickle
import re
import tempfile
import time
from contextlib import ExitStack
from datetime import datetime
from decimal import Decimal
from pathlib import Path

try:
    from .session_common import ROW_ID as _ROW_ID, connect_viewer, quote_ident as _quote_ident, validate_dataset_columns, validate_page_request, validate_page_cells
except ImportError:
    from session_common import ROW_ID as _ROW_ID, connect_viewer, quote_ident as _quote_ident, validate_dataset_columns, validate_page_request, validate_page_cells


def _reject_constant(value: str):
    raise ValueError(f"Invalid JSON numeric constant: {value}")


_DECODER = json.JSONDecoder(parse_float=Decimal, parse_constant=_reject_constant)
_JSON_NUMBER = re.compile(r"^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$")
_SUPPORTED_DATA_TYPES = {
    "string", "integer", "decimal", "float", "double", "boolean",
    "date", "datetime", "time", "URI",
}
_NUMERIC_TYPES = {"integer", "decimal", "float", "double"}
_DATETIME = re.compile(
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}"
    r"(?::[0-9]{2}(?:\.[0-9]+)?)?"
    r"(?:Z|[+-][0-9]{2}:[0-9]{2})?$"
)
_ROOT_PROPERTIES = {
    "datasetJSONCreationDateTime", "datasetJSONVersion", "fileOID",
    "dbLastModifiedDateTime", "originator", "sourceSystem", "studyOID",
    "metaDataVersionOID", "metaDataRef", "itemGroupOID", "records", "name",
    "label", "columns", "rows",
}
_COLUMN_PROPERTIES = {
    "itemOID", "name", "label", "dataType", "targetDataType", "length",
    "displayFormat", "keySequence",
}


class _JsonStreamReader:
    """Small stdlib JSON tokenizer that streams the root `rows` array."""

    def __init__(self, stream):
        self.stream = stream
        self.buffer = ""
        self.position = 0
        self.eof = False

    def _fill(self) -> bool:
        if self.eof:
            return False
        if self.position:
            self.buffer = self.buffer[self.position:]
            self.position = 0
        chunk = self.stream.read(64 * 1024)
        if not chunk:
            self.eof = True
            return False
        self.buffer += chunk
        return True

    def _skip_ws(self):
        while True:
            while self.position < len(self.buffer) and self.buffer[self.position] in " \t\r\n":
                self.position += 1
            if self.position < len(self.buffer) or not self._fill():
                return

    def _peek(self):
        self._skip_ws()
        if self.position < len(self.buffer):
            return self.buffer[self.position]
        return None

    def _expect(self, char: str):
        actual = self._peek()
        if actual != char:
            raise ValueError(f"Expected {char!r} in Dataset-JSON, found {actual!r}.")
        self.position += 1

    def _decode(self):
        self._skip_ws()
        while True:
            try:
                value, end = _DECODER.raw_decode(self.buffer, self.position)
                self.position = end
                return value
            except json.JSONDecodeError as exc:
                if not self._fill():
                    raise ValueError(f"Invalid or truncated Dataset-JSON: {exc.msg}.") from exc

    def read_root(self, on_row, on_rows_start):
        self._expect("{")
        root = {}
        if self._peek() == "}":
            self.position += 1
            self._expect_end()
            return root

        while True:
            key = self._decode()
            if not isinstance(key, str):
                raise ValueError("Dataset-JSON root property names must be strings.")
            if key in root or key == "rows" and getattr(self, "_saw_rows", False):
                raise ValueError(f"Duplicate Dataset-JSON root property: {key}.")
            self._expect(":")
            if key == "rows":
                self._saw_rows = True
                self._expect("[")
                on_rows_start(root)
                if self._peek() != "]":
                    row_index = 0
                    while True:
                        try:
                            row = self._decode()
                        except ValueError as exc:
                            raise ValueError(f"Dataset-JSON rows[{row_index}] could not be parsed: {exc}") from exc
                        on_row(row, row_index)
                        row_index += 1
                        separator = self._peek()
                        if separator == "]":
                            break
                        self._expect(",")
                self._expect("]")
                root[key] = True
            else:
                root[key] = self._decode()

            separator = self._peek()
            if separator == "}":
                self.position += 1
                break
            self._expect(",")

        self._expect_end()
        return root

    def _expect_end(self):
        self._skip_ws()
        if self.position < len(self.buffer) or self._fill():
            self._skip_ws()
            if self.position < len(self.buffer):
                raise ValueError("Unexpected content after the Dataset-JSON document.")


def _check_version(header: dict):
    version = header.get("datasetJSONVersion")
    if not isinstance(version, str) or not re.fullmatch(r"1\.1(?:\.\d+)?", version):
        raise ValueError(
            "仅支持 CDISC Dataset-JSON v1.1（datasetJSONVersion 需为 1.1 或 1.1.x）；"
            "旧版 v1.0、普通 JSON 和其他结构不会自动按临床数据打开。"
        )


def _validate_header(header: dict):
    if not isinstance(header, dict):
        raise ValueError("Dataset-JSON header must be a JSON object.")
    _check_version(header)
    unknown = set(header) - _ROOT_PROPERTIES
    if unknown:
        raise ValueError(f"Unknown Dataset-JSON v1.1 root properties: {', '.join(sorted(unknown))}.")
    # Some Dataset-JSON producers omit the dataset label or serialize it as
    # null. The dataset name is a safe display fallback; this is metadata-only
    # and does not alter the data rows or schema.
    if not isinstance(header.get("label"), str):
        header["label"] = header.get("name", "")
    required_text = ("name", "label", "itemGroupOID")
    for key in required_text:
        if not isinstance(header.get(key), str) or (key != "label" and not header[key].strip()):
            raise ValueError(f"Dataset-JSON requires a non-empty string property {key!r}.")
    if "fileOID" in header and (not isinstance(header["fileOID"], str) or not header["fileOID"]):
        raise ValueError("Dataset-JSON property 'fileOID' must be a non-empty string when present.")
    for key in ("studyOID", "metaDataVersionOID"):
        if key in header and (not isinstance(header[key], str) or not header[key]):
            raise ValueError(f"Dataset-JSON property {key!r} must be a non-empty string.")
    for key in ("originator", "metaDataRef"):
        if key in header and not isinstance(header[key], str):
            raise ValueError(f"Dataset-JSON property {key!r} must be a string.")
    created_at = header.get("datasetJSONCreationDateTime")
    if not _valid_datetime(created_at, require_seconds=True):
        raise ValueError("Dataset-JSON requires datasetJSONCreationDateTime in ISO 8601 form.")
    if "dbLastModifiedDateTime" in header:
        modified_at = header["dbLastModifiedDateTime"]
        if not _valid_datetime(modified_at):
            raise ValueError("Dataset-JSON dbLastModifiedDateTime must use ISO 8601 form.")
    if "sourceSystem" in header:
        source_system = header["sourceSystem"]
        if not isinstance(source_system, dict) or set(source_system) != {"name", "version"}:
            raise ValueError("Dataset-JSON sourceSystem must contain only string name and version properties.")
        if not all(isinstance(source_system[k], str) for k in ("name", "version")):
            raise ValueError("Dataset-JSON sourceSystem.name and version must be strings.")
    records = header.get("records")
    if isinstance(records, bool) or not isinstance(records, int) or records < 0:
        raise ValueError("Dataset-JSON property 'records' must be a non-negative integer.")
    columns = header.get("columns")
    _validate_columns(columns)
    if not columns and records:
        raise ValueError("Dataset-JSON declares records but has no columns.")
    return columns, records


def _validate_columns(columns):
    if not isinstance(columns, list):
        raise ValueError("Dataset-JSON property 'columns' must be an array.")

    names, item_oids = set(), set()
    for index, column in enumerate(columns):
        where = f"columns[{index}]"
        if not isinstance(column, dict):
            raise ValueError(f"{where} must be an object.")
        unknown_column = set(column) - _COLUMN_PROPERTIES
        if unknown_column:
            raise ValueError(f"Unknown Dataset-JSON properties in {where}: {', '.join(sorted(unknown_column))}.")
        for key in ("itemOID", "name", "label"):
            if not isinstance(column.get(key), str) or (key != "label" and not column[key].strip()):
                raise ValueError(f"{where}.{key} must be a non-empty string.")
        data_type = column.get("dataType")
        if not isinstance(data_type, str) or data_type not in _SUPPORTED_DATA_TYPES:
            raise ValueError(f"{where}.dataType is unsupported or missing: {data_type!r}.")
        normalized_name = column["name"].casefold()
        if normalized_name in names:
            raise ValueError(f"Duplicate Dataset-JSON column name: {column['name']}.")
        if column["itemOID"] in item_oids:
            raise ValueError(f"Duplicate Dataset-JSON itemOID: {column['itemOID']}.")
        names.add(normalized_name)
        item_oids.add(column["itemOID"])
        validate_dataset_columns([column["name"]])
        if "length" in column and (
            isinstance(column["length"], bool)
            or not isinstance(column["length"], int)
            or column["length"] < 1
        ):
            raise ValueError(f"{where}.length must be an integer greater than or equal to 1.")
        if "keySequence" in column and (
            isinstance(column["keySequence"], bool)
            or not isinstance(column["keySequence"], int)
            or column["keySequence"] < 1
        ):
            raise ValueError(f"{where}.keySequence must be a positive integer.")
        if "displayFormat" in column and not isinstance(column["displayFormat"], str):
            raise ValueError(f"{where}.displayFormat must be a string.")
        if "targetDataType" in column and not isinstance(column["targetDataType"], str):
            raise ValueError(f"{where}.targetDataType must be a string.")
        target_type = column.get("targetDataType")
        if target_type is not None and target_type not in {"integer", "decimal"}:
            raise ValueError(f"{where}.targetDataType must be 'integer' or 'decimal'.")
        if target_type == "decimal" and data_type != "decimal":
            raise ValueError(f"{where}.targetDataType 'decimal' is supported only with dataType 'decimal'.")
        if target_type == "integer" and data_type not in {"date", "datetime", "time"}:
            raise ValueError(f"{where}.targetDataType 'integer' is supported only for date/time columns.")

def _valid_datetime(value, require_seconds=False) -> bool:
    if not isinstance(value, str) or not _DATETIME.fullmatch(value):
        return False
    if require_seconds and not re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}", value):
        return False
    try:
        datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
    except ValueError:
        return False
    return True


def _validate_row(row, columns, row_number):
    if not isinstance(row, list):
        raise ValueError(f"rows[{row_number}] must be an array.")
    if len(row) != len(columns):
        raise ValueError(
            f"rows[{row_number}] has {len(row)} values; expected {len(columns)}."
        )
    values = []
    for column, value in zip(columns, row):
        if value is None:
            values.append(None)
            continue
        data_type = column["dataType"].lower()
        valid = False
        if data_type in {"string", "date", "datetime", "time", "uri"}:
            valid = isinstance(value, str)
        elif data_type == "integer":
            valid = (
                isinstance(value, int) and not isinstance(value, bool)
            ) or (
                isinstance(value, Decimal)
                and value.is_finite()
                and value == value.to_integral_value()
            )
        elif data_type == "decimal":
            if isinstance(value, str) and column.get("targetDataType") == "decimal":
                decimal_text = value.strip()
                # ADaM exports commonly use space-padded numeric strings and
                # the conventional "NA" token for a missing decimal value.
                if decimal_text.upper() == "NA":
                    values.append(None)
                    continue
                valid = bool(_JSON_NUMBER.fullmatch(decimal_text))
        elif data_type in {"float", "double"}:
            valid = (
                isinstance(value, (int, Decimal, float))
                and not isinstance(value, bool)
                and math.isfinite(float(value))
            )
        elif data_type == "boolean":
            valid = isinstance(value, bool)
        if not valid:
            raise ValueError(
                f"rows[{row_number}].{column['name']} has a value incompatible "
                f"with declared dataType {column['dataType']!r}."
            )
        # Keep JSON numbers as exact decimal text in the viewer transport. In
        # particular, Dataset-JSON decimal values are strings by definition.
        if data_type == "integer":
            values.append(str(int(value)))
        elif data_type == "decimal":
            values.append(value.strip())
        else:
            values.append(str(value) if data_type in _NUMERIC_TYPES or data_type == "boolean" else value)
    return values


def _metadata_variable(index, column):
    data_type = column["dataType"].lower()
    if data_type in _NUMERIC_TYPES:
        semantic_type, raw_type = "number", "numeric"
    elif data_type == "date":
        semantic_type, raw_type = "date", "character"
    elif data_type == "datetime":
        semantic_type, raw_type = "datetime", "character"
    elif data_type == "time":
        semantic_type, raw_type = "time", "character"
    else:
        semantic_type, raw_type = "string", "character"
    return {
        "index": index,
        "name": column["name"],
        "label": column.get("label", ""),
        "type": semantic_type,
        "rawType": raw_type,
        "sasFormat": column.get("displayFormat", ""),
        "storageWidth": int(column.get("length", 0)),
        "itemOID": column["itemOID"],
        "dataType": column["dataType"],
        "targetDataType": column.get("targetDataType"),
        "length": column.get("length"),
        "displayFormat": column.get("displayFormat"),
        "keySequence": column.get("keySequence"),
    }


class DatasetJsonSession:
    """Batch-load rows, using a temporary spool only when columns follow rows."""

    def __init__(self, file_path: str):
        self.file_path = file_path
        self.conn = connect_viewer()
        self.raw_df = None
        self.encoding = "UTF-8"
        self.auto_detect_catalog = False
        self.manual_catalog = None
        self.filtered_counts = {}
        self.special_missing_counts = {}
        self.special_missing_cells = {}
        try:
            self.metadata = self._load()
        except Exception:
            self.close()
            raise

    def _load(self):
        stat = os.stat(self.file_path)
        ndjson = Path(self.file_path).suffix.lower() == ".ndjson"
        with ExitStack() as stack:
            spool = None
            loaded_columns = None
            batch = []
            row_count = 0

            def create_table(columns):
                nonlocal loaded_columns
                loaded_columns = columns
                col_sql = ", ".join(f"{_quote_ident(c['name'])} VARCHAR" for c in columns)
                schema = f"{_quote_ident(_ROW_ID)} BIGINT" + (f", {col_sql}" if col_sql else "")
                self.conn.execute(f"CREATE TABLE current_dataset ({schema})")

            def start_rows(header):
                if "columns" in header:
                    _validate_columns(header["columns"])
                    create_table(header["columns"])

            def insert_row(row, index):
                batch.append([index, *_validate_row(row, loaded_columns, index)])
                if len(batch) >= 500:
                    self._insert_batch(batch)
                    batch.clear()

            def accept_row(row, index):
                nonlocal spool, row_count
                if loaded_columns is None:
                    if spool is None:
                        spool = stack.enter_context(tempfile.TemporaryFile(mode="w+b"))
                    pickle.dump(row, spool, protocol=pickle.HIGHEST_PROTOCOL)
                else:
                    insert_row(row, index)
                row_count += 1

            if ndjson:
                header = self._read_ndjson(accept_row, start_rows)
            else:
                with open(self.file_path, "r", encoding="utf-8-sig", newline="") as source:
                    header = _JsonStreamReader(source).read_root(accept_row, start_rows)
            columns, declared_records = _validate_header(header)
            if declared_records != row_count:
                raise ValueError(
                    f"Dataset-JSON records declares {declared_records}, but {row_count} rows were read."
                )

            if loaded_columns is None:
                create_table(columns)
            if spool is not None:
                spool.seek(0)
                for index in range(row_count):
                    insert_row(pickle.load(spool), index)
            if batch:
                self._insert_batch(batch)

        return {
            "browseOnly": True,
            "filePath": self.file_path,
            "fileName": os.path.basename(self.file_path),
            "fileType": "dataset-ndjson" if ndjson else "dataset-json",
            "datasetName": header["name"],
            "datasetLabel": header["label"],
            "rowCount": row_count,
            "columnCount": len(columns),
            "encoding": "UTF-8",
            "compression": "none",
            "fileSizeBytes": stat.st_size,
            "engineName": "CDISC Dataset-JSON v1.1",
            "variables": [_metadata_variable(i, c) for i, c in enumerate(columns)],
            "datasetJsonMetadata": {k: v for k, v in header.items() if k != "rows"},
            "missingValueDisplay": "",
        }

    def _insert_batch(self, batch):
        vectors = [list(values) for values in zip(*batch)]
        sql = ', '.join(['unnest(?::BIGINT[])', *['unnest(?::VARCHAR[])'] * (len(vectors) - 1)])
        self.conn.execute(f"INSERT INTO current_dataset SELECT {sql}", vectors)

    def _read_ndjson(self, on_row, on_rows_start):
        with open(self.file_path, "r", encoding="utf-8-sig", newline="") as source:
            first = source.readline()
            if not first:
                raise ValueError("Dataset-NDJSON is empty; the first line must contain v1.1 metadata.")
            try:
                header = json.loads(first, parse_float=Decimal, parse_constant=_reject_constant)
            except Exception as exc:
                raise ValueError(f"Dataset-NDJSON line 1 metadata could not be parsed: {exc}") from exc
            if not isinstance(header, dict):
                raise ValueError("Dataset-NDJSON line 1 must be a metadata object.")
            if "rows" in header:
                raise ValueError("Dataset-NDJSON metadata line must not contain the Dataset-JSON 'rows' array.")
            _validate_header(header)
            on_rows_start(header)
            for line_number, line in enumerate(source, start=2):
                if not line.strip():
                    raise ValueError(f"Dataset-NDJSON line {line_number} is blank; rows cannot be skipped.")
                try:
                    row = json.loads(line, parse_float=Decimal, parse_constant=_reject_constant)
                except Exception as exc:
                    raise ValueError(f"Dataset-NDJSON line {line_number} could not be parsed: {exc}") from exc
                on_row(row, line_number - 2)
        return header

    def query_rows(self, offset, limit, columns=None, where_sql=None, order_by=None, **_kwargs):
        if where_sql and where_sql.strip() or order_by:
            raise ValueError("Dataset-JSON v1.1 目前只支持原序分页浏览。")
        started = time.perf_counter()
        all_columns = [v["name"] for v in self.metadata["variables"]]
        selected = validate_page_request(offset, limit, columns, all_columns)
        validate_page_cells(min(limit, max(0, self.metadata["rowCount"] - offset)), selected)
        projection = ", ".join([_quote_ident(_ROW_ID)] + [_quote_ident(c) for c in selected])
        fetched = self.conn.execute(
            f"SELECT {projection} FROM current_dataset ORDER BY {_quote_ident(_ROW_ID)} "
            "LIMIT ? OFFSET ?",
            [limit, offset],
        ).fetchall()
        rows = []
        for row in fetched:
            row_number = int(row[0])
            rows.append({"__rowNum__": row_number + 1, **dict(zip(selected, row[1:]))})
        return {
            "offset": offset,
            "rows": rows,
            "totalFilteredRows": self.metadata["rowCount"],
            "executionTimeMs": round((time.perf_counter() - started) * 1000, 1),
        }

    def close(self):
        try:
            self.conn.close()
        except Exception:
            pass
