import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from dataset_json import DatasetJsonSession
from python.sas_worker import handle_rpc


def header(records=0):
    return {
        "datasetJSONVersion": "1.1.0",
        "datasetJSONCreationDateTime": "2026-12-02T00:00:00Z",
        "fileOID": "F.TEST",
        "itemGroupOID": "IG.TEST",
        "name": "ADLB",
        "label": "Laboratory Results",
        "records": records,
        "columns": [
            {"itemOID": "IT.USUBJID", "name": "USUBJID", "label": "Subject", "dataType": "string", "length": 20, "keySequence": 1},
            {"itemOID": "IT.AVAL", "name": "AVAL", "label": "Analysis Value", "dataType": "decimal", "targetDataType": "decimal", "length": 50, "displayFormat": "decimal"},
            {"itemOID": "IT.FLAG", "name": "FLAG", "label": "Flag", "dataType": "boolean"},
            {"itemOID": "IT.DATE", "name": "ADTM", "label": "Analysis Time", "dataType": "datetime"},
        ],
    }


class DatasetJsonTests(unittest.TestCase):
    def write(self, suffix, content):
        tmp = tempfile.NamedTemporaryFile("w", suffix=suffix, encoding="utf-8", delete=False)
        self.addCleanup(lambda: Path(tmp.name).unlink(missing_ok=True))
        with tmp:
            tmp.write(content)
        return tmp.name

    def test_json_streams_rows_and_preserves_decimal_text(self):
        doc = header(2)
        rows = [
            ["01-001", "123456789012345678901234567890123456789.123", True, "2026-01-02T03:04:05Z"],
            ["01-002", None, False, None],
        ]
        # Put rows before columns to verify parsing does not depend on property order.
        doc = {"rows": rows, **doc}
        path = self.write(".json", json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)

        page = session.query_rows(0, 1, ["USUBJID", "AVAL"])
        self.assertEqual(session.metadata["fileType"], "dataset-json")
        self.assertEqual(session.metadata["rowCount"], 2)
        self.assertEqual(page["rows"][0]["AVAL"], rows[0][1])
        self.assertEqual(session.metadata["variables"][1]["dataType"], "decimal")
        self.assertEqual(session.metadata["variables"][1]["itemOID"], "IT.AVAL")
        self.assertEqual(session.query_rows(1, 1)["rows"][0]["AVAL"], None)

    def test_header_first_formats_batch_without_a_temporary_spool(self):
        rows = [[f"SUBJECT-{i}", "1.230", True, None] for i in range(503)]
        doc = header(len(rows))
        paths = [
            self.write(".json", json.dumps({**doc, "rows": rows})),
            self.write(".ndjson", "\n".join(json.dumps(record) for record in [doc, *rows])),
        ]
        with patch("dataset_json.tempfile.TemporaryFile", side_effect=AssertionError("unexpected row spool")):
            for path in paths:
                session = DatasetJsonSession(path)
                self.addCleanup(session.close)
                page = session.query_rows(499, 4)["rows"]
                self.assertEqual([row["__rowNum__"] for row in page], [500, 501, 502, 503])
                self.assertEqual([row["AVAL"] for row in page], ["1.230"] * 4)

    def test_ndjson_header_then_rows(self):
        doc = header(2)
        lines = [
            json.dumps(doc, separators=(",", ":")),
            json.dumps(["01-001", "1.230", True, "2026-01-02T03:04:05Z"]),
            json.dumps(["01-002", None, False, None]),
        ]
        path = self.write(".ndjson", "\n".join(lines) + "\n")
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)
        self.assertEqual(session.metadata["fileType"], "dataset-ndjson")
        self.assertEqual(session.query_rows(0, 2)["rows"][1]["AVAL"], None)

    def test_metadata_only_dataset_is_openable(self):
        path = self.write(".json", json.dumps(header(0)))
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)
        self.assertEqual(session.query_rows(0, 10)["rows"], [])
        self.assertEqual(session.metadata["rowCount"], 0)

    def test_integer_accepts_integral_decimal_lexemes_and_normalizes_them(self):
        doc = header(1)
        doc["columns"][1] = {
            "itemOID": "IT.AVAL", "name": "AVAL", "label": "Analysis Value",
            "dataType": "integer",
        }
        doc["rows"] = [["01-001", 63.0, True, "2026-01-02T03:04:05Z"]]
        path = self.write(".json", json.dumps(doc))
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)
        self.assertEqual(session.query_rows(0, 1)["rows"][0]["AVAL"], "63")

        doc["rows"] = [["01-001", 63.5, True, "2026-01-02T03:04:05Z"]]
        path = self.write(".json", json.dumps(doc))
        with self.assertRaisesRegex(ValueError, r"rows\[0\]\.AVAL.*integer"):
            DatasetJsonSession(path)

    def test_decimal_accepts_padded_numbers_and_na_missing_token(self):
        doc = header(2)
        doc["rows"] = [
            ["01-001", "  3.00000000000000  ", True, "2026-01-02T03:04:05Z"],
            ["01-002", "       NA       ", False, None],
        ]
        path = self.write(".json", json.dumps(doc))
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)
        rows = session.query_rows(0, 2)["rows"]
        self.assertEqual(rows[0]["AVAL"], "3.00000000000000")
        self.assertIsNone(rows[1]["AVAL"])

        doc["rows"][0][1] = "not-a-number"
        path = self.write(".json", json.dumps(doc))
        with self.assertRaisesRegex(ValueError, r"rows\[0\]\.AVAL.*decimal"):
            DatasetJsonSession(path)

    def test_adadas_dataset_json_fixture_opens(self):
        path = Path(__file__).resolve().parent / "datasetjson" / "adam" / "adadas.json"
        if not path.is_file():
            self.skipTest("local clinical ADaM fixture not present")
        session = DatasetJsonSession(str(path))
        self.addCleanup(session.close)
        self.assertEqual(session.metadata["rowCount"], 12463)
        page = session.query_rows(0, 1)["rows"][0]
        self.assertEqual(page["VISITNUM"], "3")

    def test_accepts_optional_file_oid_and_empty_labels(self):
        doc = header(0)
        doc.pop("fileOID")
        doc["label"] = ""
        doc["columns"][0]["label"] = ""
        path = self.write(".json", json.dumps(doc))
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)
        self.assertEqual(session.metadata["datasetLabel"], "")

    def test_accepts_v11_version_and_timezone_optional_creation_timestamp(self):
        doc = header(0)
        doc["datasetJSONVersion"] = "1.1"
        doc["datasetJSONCreationDateTime"] = "2026-12-02T08:09:10.123"
        doc["dbLastModifiedDateTime"] = "2026-12-02T08:09:10+08:00"
        path = self.write(".json", json.dumps(doc))
        session = DatasetJsonSession(path)
        self.addCleanup(session.close)
        self.assertEqual(session.metadata["datasetJsonMetadata"]["datasetJSONVersion"], "1.1")

    def test_rejects_timestamp_without_seconds_or_invalid_calendar_date(self):
        for timestamp in (
            "2026-12-02T08:09Z",
            "2026-02-30T08:09:10",
            "2026-12-02T08:09:10+25:00",
        ):
            with self.subTest(timestamp=timestamp):
                doc = header(0)
                doc["datasetJSONCreationDateTime"] = timestamp
                path = self.write(".json", json.dumps(doc))
                with self.assertRaisesRegex(ValueError, "CreationDateTime"):
                    DatasetJsonSession(path)

    def test_official_cdisc_v11_sdtm_adam_json_and_ndjson_examples(self):
        fixture_root = Path(__file__).resolve().parent / "fixtures" / "datasetjson" / "cdisc-v1.1"
        cases = (
            ("sdtm-dm.json", 18, 26),
            ("adam-adsl.json", 254, 49),
            ("sdtm-dm.ndjson", 18, 26),
            ("adam-adsl.ndjson", 254, 49),
        )
        for filename, rows, columns in cases:
            with self.subTest(fixture=filename):
                session = DatasetJsonSession(str(fixture_root / filename))
                try:
                    self.assertEqual(session.metadata["rowCount"], rows)
                    self.assertEqual(session.metadata["columnCount"], columns)
                    page = session.query_rows(0, 2)
                    self.assertEqual(len(page["rows"]), 2)
                    self.assertTrue(page["rows"][0])
                finally:
                    session.close()

    def test_worker_rpc_routes_dataset_json_and_pages_rows(self):
        doc = header(1)
        doc["rows"] = [["01-001", "1.230", True, "2026-01-02T03:04:05Z"]]
        path = self.write(".json", json.dumps(doc))
        opened = handle_rpc({"method": "open", "params": {"sessionId": "json-test", "filePath": path}})
        page = handle_rpc({
            "method": "query_rows",
            "params": {"sessionId": "json-test", "offset": 0, "limit": 1},
        })
        handle_rpc({"method": "close", "params": {"sessionId": "json-test"}})
        self.assertEqual(opened["fileType"], "dataset-json")
        self.assertEqual(page["rows"][0]["AVAL"], "1.230")

    def test_rejects_v10_arbitrary_json_width_and_record_mismatches(self):
        old = header(0)
        old["datasetJSONVersion"] = "1.0.0"
        arbitrary = self.write(".json", json.dumps(old))
        with self.assertRaisesRegex(ValueError, "v1.1"):
            DatasetJsonSession(arbitrary)

        wrong_width = header(1)
        wrong_width["rows"] = [["only one value"]]
        path = self.write(".json", json.dumps(wrong_width))
        with self.assertRaisesRegex(ValueError, r"rows\[0\].*expected 4"):
            DatasetJsonSession(path)

        wrong_count = header(2)
        wrong_count["rows"] = [["01-001", "1.2", True, None]]
        path = self.write(".json", json.dumps(wrong_count))
        with self.assertRaisesRegex(ValueError, "declares 2"):
            DatasetJsonSession(path)

    def test_rejects_incompatible_values_and_malformed_ndjson_line(self):
        doc = header(1)
        doc["rows"] = [["01-001", True, True, None]]
        path = self.write(".json", json.dumps(doc))
        with self.assertRaisesRegex(ValueError, "AVAL.*decimal"):
            DatasetJsonSession(path)

        doc = header(1)
        path = self.write(".ndjson", json.dumps(doc) + "\n[broken\n")
        with self.assertRaisesRegex(ValueError, "line 2"):
            DatasetJsonSession(path)

    def test_reports_truncated_json_rows(self):
        doc = header(1)
        doc["rows"] = [["01-001", "1.2", True, None]]
        content = json.dumps(doc)[:-3]
        path = self.write(".json", content)
        with self.assertRaisesRegex(ValueError, "Invalid or truncated"):
            DatasetJsonSession(path)


if __name__ == "__main__":
    unittest.main()
