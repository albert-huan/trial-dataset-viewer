import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

sys_path = Path(__file__).resolve().parents[1]
import sys

sys.path.insert(0, str(sys_path / "python"))
from rds_dataset import RdsSession


def _find_rscript():
    configured = os.environ.get("TRIAL_DATASET_WORKBENCH_RSCRIPT", "").strip()
    if configured:
        return configured
    if os.name == "nt":
        roots = (
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "R",
            Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "R",
        )
        candidates = []
        for root in roots:
            try:
                for version_dir in root.iterdir():
                    match = re.fullmatch(r"R-(\d+)\.(\d+)\.(\d+)", version_dir.name)
                    executable = version_dir / "bin" / "Rscript.exe"
                    if match and executable.is_file():
                        candidates.append((tuple(map(int, match.groups())), str(executable)))
            except OSError:
                continue
        if candidates:
            return max(candidates)[1]
    return shutil.which("Rscript")


def _r_environment():
    environment = os.environ.copy()
    if os.name == "nt":
        for name in tuple(environment):
            if name.upper() == "LANG" or name.upper().startswith("LC_"):
                environment.pop(name, None)
    return environment


class RdsIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rscript = _find_rscript()
        if not cls.rscript:
            raise unittest.SkipTest("Rscript is not installed; set TRIAL_DATASET_WORKBENCH_RSCRIPT to run RDS integration tests.")

    def test_real_r_worker_with_unicode_paths_types_empty_tables_and_rejections(self):
        with tempfile.TemporaryDirectory(prefix="trial-dataset-rds-") as directory:
            root = Path(directory)
            data_path = root / "病人 数据.rds"
            zero_column_path = root / "zero columns.rds"
            empty_path = root / "empty.rds"
            list_path = root / "list-column.rds"
            matrix_path = root / "matrix-column.rds"
            object_path = root / "not-a-table.rds"
            corrupt_path = root / "corrupt.rds"
            creator = root / "make_fixtures.R"
            creator.write_text(
                """
args <- commandArgs(trailingOnly = TRUE)
subject_name <- intToUtf8(c(0x53d7, 0x8bd5, 0x8005))
subject_value <- paste0(subject_name, "-", intToUtf8(0x1f600), "\\nA")
data <- data.frame(
  subject = c(subject_value, NA_character_),
  integer = c(1L, NA_integer_),
  numeric = c(1.25, NA_real_),
  numeric_edge = c(1e-5, Inf),
  logical = c(TRUE, NA),
  factor = factor(c("A", "B")),
  date = as.Date(c("2025-02-03", NA)),
  datetime = as.POSIXct(c("2025-02-03 10:11:12", NA), tz = "America/New_York"),
  check.names = FALSE
)
names(data)[[1]] <- subject_name
saveRDS(data, args[[1]])
saveRDS(data.frame(row.names = c("r1", "r2")), args[[2]])
saveRDS(data.frame(), args[[3]])
saveRDS(data.frame(items = I(list(1, 2))), args[[4]])
saveRDS(data.frame(matrix = I(matrix(1:4, nrow = 2))), args[[5]])
saveRDS(list(x = 1), args[[6]])
writeLines("not an RDS file", args[[7]])
""".lstrip(),
                encoding="utf-8",
            )
            subprocess.run(
                [
                    self.rscript,
                    "--vanilla",
                    str(creator),
                    str(data_path),
                    str(zero_column_path),
                    str(empty_path),
                    str(list_path),
                    str(matrix_path),
                    str(object_path),
                    str(corrupt_path),
                ],
                check=True,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env=_r_environment(),
            )

            worker = str(sys_path / "python" / "rds_worker.R")
            session = RdsSession(str(data_path), "", worker)
            self.addCleanup(session.close)
            self.assertEqual(session.metadata["rowCount"], 2)
            self.assertEqual(session.metadata["columnCount"], 8)
            self.assertEqual(session.metadata["filePath"], str(data_path).replace("\\", "/"))
            rows = session.query_rows(0, 2)["rows"]
            self.assertEqual(rows[0]["受试者"], "受试者-😀\nA")
            self.assertIsNone(rows[1]["受试者"])
            self.assertEqual(rows[0]["integer"], "1")
            self.assertEqual(rows[0]["numeric"], "1.25")
            self.assertAlmostEqual(float(rows[0]["numeric_edge"]), 1e-5)
            self.assertIsNone(rows[1]["numeric_edge"])
            self.assertEqual(rows[0]["logical"], "TRUE")
            self.assertEqual(rows[0]["factor"], "A")
            self.assertEqual(rows[0]["date"], "2025-02-03")
            self.assertTrue(rows[0]["datetime"].startswith("2025-02-03T15:11:12"))
            self.assertIsNone(rows[1]["datetime"])

            zero_column_session = RdsSession(str(zero_column_path), self.rscript, worker)
            self.addCleanup(zero_column_session.close)
            self.assertEqual(zero_column_session.metadata["rowCount"], 2)
            self.assertEqual(zero_column_session.metadata["columnCount"], 0)
            self.assertEqual(zero_column_session.query_rows(0, 10)["rows"], [{"__rowNum__": 1}, {"__rowNum__": 2}])

            empty_session = RdsSession(str(empty_path), self.rscript, worker)
            self.addCleanup(empty_session.close)
            self.assertEqual(empty_session.metadata["rowCount"], 0)
            self.assertEqual(empty_session.metadata["columnCount"], 0)
            self.assertEqual(empty_session.query_rows(0, 10)["rows"], [])

            for path, expected in (
                (list_path, "Unsupported RDS column"),
                (matrix_path, "Unsupported RDS column"),
                (object_path, "not a data.frame"),
                (corrupt_path, "RDS preview"),
            ):
                with self.subTest(path=path.name):
                    with self.assertRaisesRegex(RuntimeError, expected):
                        RdsSession(str(path), self.rscript, worker)

    def test_rds_files_converted_from_existing_sas_xpt_and_dataset_json_fixtures(self):
        fixture_root = sys_path / "test" / "fixtures" / "rds"
        worker = str(sys_path / "python" / "rds_worker.R")
        for name in (
            "dm-from-sas7bdat.rds",
            "dm-from-xpt.rds",
            "dm-from-dataset-json.rds",
        ):
            with self.subTest(fixture=name):
                path = fixture_root / name
                session = RdsSession(str(path), self.rscript, worker)
                self.addCleanup(session.close)
                self.assertEqual(session.metadata["rowCount"], 306)
                self.assertEqual(session.metadata["columnCount"], 25)
                page = session.query_rows(0, 3)
                self.assertEqual(len(page["rows"]), 3)
                self.assertEqual(page["rows"][0]["STUDYID"], "CDISCPILOT01")
                self.assertEqual(page["rows"][0]["DOMAIN"], "DM")
                self.assertTrue(page["rows"][0]["USUBJID"])


if __name__ == "__main__":
    unittest.main()
