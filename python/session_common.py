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


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def connect_viewer(export_directory=None):
    conn = duckdb.connect(":memory:")
    try:
        if export_directory is not None:
            conn.execute("SET allowed_directories = ?", [[export_directory.as_posix().rstrip('/') + '/']])
        conn.execute("SET enable_external_access = false")
        conn.execute("SET lock_configuration = true")
        return conn
    except Exception:
        conn.close()
        raise
