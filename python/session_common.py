"""Shared dataset contract and restricted DuckDB connections."""

from typing import Protocol

import duckdb


class ViewerSession(Protocol):
    file_path: str
    encoding: str | None
    auto_detect_catalog: bool
    manual_catalog: str | None
    metadata: dict

    def close(self) -> None: ...


ROW_ID = "__trial_dataset_workbench_row_id__"
ROW_NUMBER = "__rowNum__"
SAS_ROW_ID = "__sas_row_id__"
RESERVED_DATASET_COLUMNS = frozenset({ROW_ID.casefold(), ROW_NUMBER.casefold(), SAS_ROW_ID.casefold()})
MAX_PAGE_ROWS = 1000
MAX_PAGE_CELLS = 250_000
MAX_SAFE_OFFSET = 9_007_199_254_740_991


def validate_dataset_columns(names):
    """Reject names that collide with viewer fields or internal query columns."""
    for name in names:
        if not isinstance(name, str) or not name:
            raise ValueError("Dataset column names must be non-empty strings.")
        if name.casefold() in RESERVED_DATASET_COLUMNS:
            raise ValueError(f"Dataset column name {name!r} is reserved by the viewer.")


def validate_page_request(offset, limit, selected_columns, all_columns):
    if isinstance(offset, bool) or not isinstance(offset, int) or not 0 <= offset <= MAX_SAFE_OFFSET:
        raise ValueError("offset must be a non-negative safe integer.")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_PAGE_ROWS:
        raise ValueError(f"limit must be an integer from 1 to {MAX_PAGE_ROWS}.")
    if selected_columns is not None and not isinstance(selected_columns, (list, tuple)):
        raise ValueError("columns must be an array of dataset column names.")
    columns = list(all_columns if selected_columns is None else selected_columns)
    if (not columns and (selected_columns is not None or all_columns)) or any(
        not isinstance(name, str) or name not in all_columns for name in columns
    ):
        raise ValueError("columns must contain at least one valid dataset column.")
    if len(set(columns)) != len(columns):
        raise ValueError("columns must not contain duplicates.")
    return columns


def validate_page_cells(row_count, selected_columns):
    if row_count * len(selected_columns) > MAX_PAGE_CELLS:
        raise ValueError(f"Requested page exceeds the {MAX_PAGE_CELLS} cell limit.")


def validate_order_by(order_by, all_columns):
    if order_by is None:
        return []
    if not isinstance(order_by, list):
        raise ValueError("orderBy must be an array.")
    if len(order_by) > 64:
        raise ValueError("orderBy cannot contain more than 64 sort columns.")
    seen = set()
    for item in order_by:
        if not isinstance(item, dict):
            raise ValueError("Each orderBy item must be an object.")
        column = item.get("column")
        direction = item.get("direction")
        if column not in all_columns:
            raise ValueError(f"Unknown sort column: {column!r}.")
        if direction not in ("ASC", "DESC"):
            raise ValueError("Sort direction must be ASC or DESC.")
        if column in seen:
            raise ValueError(f"Duplicate sort column: {column!r}.")
        seen.add(column)
    return order_by


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def connect_viewer(export_directory=None):
    conn = duckdb.connect(":memory:")
    try:
        # DuckDB accepts byte units here, but not percentage values on all
        # bundled/runtime versions. Keep its default memory limit so opening
        # a dataset does not fail during connection initialization.
        if export_directory is not None:
            export_path = export_directory.as_posix().rstrip('/') + '/'
            conn.execute("SET allowed_directories = ?", [[export_path]])
            conn.execute("SET temp_directory = ?", [export_path])
        conn.execute("SET enable_external_access = false")
        conn.execute("SET lock_configuration = true")
        return conn
    except Exception:
        conn.close()
        raise
