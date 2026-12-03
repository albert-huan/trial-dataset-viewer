import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from rds_dataset import RdsSession
from sas_worker import handle_rpc


class FakeProcess:
    def __init__(self, stdout, code=0, stderr=""):
        self.stdout = io.StringIO(stdout)
        self.stderr = io.StringIO(stderr)
        self.code = code

    def poll(self):
        return self.code

    def wait(self):
        return self.code

    def kill(self):
        self.code = -9


def envelope():
    metadata = {
        "browseOnly": True,
        "filePath": "C:/data/patient.rds",
        "fileName": "patient.rds",
        "fileType": "rds",
        "datasetName": "patient",
        "datasetLabel": "",
        "rowCount": 2,
        "columnCount": 2,
        "encoding": "UTF-8",
        "compression": "RDS",
        "fileSizeBytes": 30,
        "engineName": "R 4.6.2",
        "variables": [
            {"index": 0, "name": "USUBJID", "label": "", "type": "string", "rawType": "character", "sasFormat": "", "storageWidth": 6},
            {"index": 1, "name": "AVAL", "label": "", "type": "number", "rawType": "numeric", "sasFormat": "", "storageWidth": 0},
        ],
    }
    return json.dumps({"kind": "metadata", "metadata": metadata}) + "\n"


class RdsDatasetTests(unittest.TestCase):
    def test_worker_rpc_routes_rds_and_pages_rows(self):
        output = envelope()
        output += '{"kind":"row","values":["01-001",12.5]}\n'
        output += '{"kind":"row","values":["01-002",null]}\n'
        process = FakeProcess(output)
        with patch("rds_dataset.subprocess.Popen", return_value=process) as popen, \
                patch("rds_dataset.os.path.getsize", return_value=30):
            metadata = handle_rpc({
                "method": "open",
                "params": {
                    "sessionId": "rds-rpc-test",
                    "filePath": "patient.rds",
                    "rscriptPath": "Rscript-test",
                },
            })
            page = handle_rpc({
                "method": "query_rows",
                "params": {"sessionId": "rds-rpc-test", "offset": 0, "limit": 1},
            })
            handle_rpc({"method": "close", "params": {"sessionId": "rds-rpc-test"}})
        self.assertEqual(metadata["fileType"], "rds")
        self.assertEqual(page["rows"], [{"USUBJID": "01-001", "AVAL": "12.5", "__rowNum__": 1}])
        commands = [call.args[0] for call in popen.call_args_list]
        self.assertTrue(any(
            command[0] == "Rscript-test"
            and command[1] == "--vanilla"
            and command[2].endswith("rds_worker.R")
            and command[3] == "patient.rds"
            for command in commands
            if isinstance(command, list) and len(command) == 4
        ))

    def test_streams_rows_into_read_only_paged_session_and_passes_path_as_argument(self):
        output = envelope()
        output += '{"kind":"row","values":["01-001",12.5]}\n'
        output += '{"kind":"row","values":["01-002",null]}\n'
        process = FakeProcess(output)
        with patch("rds_dataset.subprocess.Popen", return_value=process) as popen, \
                patch("rds_dataset.os.path.getsize", return_value=30):
            session = RdsSession(
                r"C:\data\patient.rds",
                r"C:\Program Files\R\Rscript.exe",
                r"C:\extension\python\rds_worker.R",
            )
        self.addCleanup(session.close)
        expected_command = [
            r"C:\Program Files\R\Rscript.exe",
            "--vanilla",
            r"C:\extension\python\rds_worker.R",
            r"C:\data\patient.rds",
        ]
        self.assertIn(expected_command, [call.args[0] for call in popen.call_args_list])
        page = session.query_rows(1, 1)
        expected_rows = [{"USUBJID": "01-002", "AVAL": None, "__rowNum__": 2}]
        self.assertEqual(page["rows"], expected_rows)
        self.assertEqual(session.query_rows(1, 1, ["unknown_column"])["rows"], expected_rows)
        self.assertEqual(page["totalFilteredRows"], 2)

    def test_rejects_invalid_worker_protocol(self):
        process = FakeProcess('{"kind":"unexpected"}\n')
        with patch("rds_dataset.subprocess.Popen", return_value=process):
            with self.assertRaisesRegex(RuntimeError, "invalid metadata"):
                RdsSession("patient.rds", "Rscript")

    def test_missing_rscript_reports_actionable_configuration(self):
        with patch.object(RdsSession, "_resolve_rscript", return_value=None):
            with self.assertRaisesRegex(RuntimeError, "sasdatasetsViewer.rscriptPath"):
                RdsSession("patient.rds")


if __name__ == "__main__":
    unittest.main()
