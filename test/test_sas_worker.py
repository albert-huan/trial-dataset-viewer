from pathlib import Path
from tempfile import TemporaryDirectory
import csv
import shutil
import unittest
from unittest.mock import patch

import pandas as pd
import duckdb
import pyreadstat

from python.sas_worker import (
    DatasetSession,
    handle_rpc,
    infer_semantic_type,
    sas_temporal_value,
    sessions,
)
from python.session_common import connect_viewer


FIXTURES = Path(__file__).parent / "fixtures" / "upstream"


class SasWorkerTests(unittest.TestCase):
    def test_viewer_connection_locks_external_access(self):
        with connect_viewer() as conn:
            self.assertEqual(conn.execute("SELECT current_setting('enable_external_access')").fetchone(), (False,))
            self.assertEqual(conn.execute("SELECT current_setting('lock_configuration')").fetchone(), (True,))

    def test_single_xpt_read_preserves_temporal_raw_values_and_lean_export(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "temporal.xpt"
            source = pd.DataFrame({"D": [-1.9, None], "T": [-1.9, 86400.25], "DT": [1.1234567, None], "N": [1.0, None]})
            pyreadstat.write_xport(source, str(path), variable_format={"D": "DATE9.", "T": "TIME12.3", "DT": "DATETIME24.3"})
            with patch.object(pyreadstat, "read_xport", wraps=pyreadstat.read_xport) as read:
                session = DatasetSession(str(path), auto_detect_catalog=False)
                self.addCleanup(session.close)
                read.assert_called_once()
            result = session.query_rows(0, 2)
            self.assertEqual(result["rows"][0]["D"], "1959-12-31")
            self.assertEqual(result["rows"][0]["T"], "23:59:58.100000")
            self.assertEqual(result["rows"][0]["DT"], "1960-01-01 00:00:01.123457")
            self.assertEqual(result["rows"][1]["T"], "00:00:00.250000")
            self.assertIsNone(result["rows"][1]["D"])
            self.assertAlmostEqual(result["rawRows"][0]["D"], -1.9)
            target = Path(directory) / "clean.csv"
            session.export_data(str(target), "csv")
            with target.open(newline="", encoding="utf-8") as exported:
                self.assertEqual(next(csv.reader(exported)), ["D", "T", "DT", "N"])

    def test_rejects_unknown_profile_column_and_empty_export_projection(self):
        session = DatasetSession.__new__(DatasetSession)
        session.metadata = {"variables": [{"name": "AVAL", "rawType": "numeric"}]}
        with self.assertRaisesRegex(ValueError, "Unknown column"):
            session.profile_column("unknown")
        for columns in ([], ["unknown"]):
            with self.subTest(columns=columns):
                with self.assertRaisesRegex(ValueError, "at least one valid column"):
                    session.export_data("unused.csv", "csv", columns=columns)

    def test_all_sas_missing_codes_round_trip(self):
        scanner = FIXTURES.parents[2] / 'dist' / 'readstat' / 'scan-missing.cjs'
        if not scanner.is_file() or not shutil.which('node'):
            self.skipTest('Build WASM and make Node available to verify lossless missing codes')
        fixture = FIXTURES.parent / 'missing28.sas7bdat'
        session = DatasetSession(str(fixture), auto_detect_catalog=False)
        self.addCleanup(session.close)
        codes = ['.', *'_ABCDEFGHIJKLMNOPQRSTUVWXYZ']
        profile = session.profile_column('value')
        self.assertEqual(profile['missingGroups'], dict.fromkeys(codes, 1))
        self.assertEqual(profile['missingCount'], 28)
        self.assertEqual(profile['numericStats']['n'], 2)
        page = session.query_rows(0, 30, columns=['value'])
        self.assertEqual([page['specialMissing'].get(f'{i}:value', '.') for i in range(28)], codes)
        for row, code in enumerate(codes, 1):
            predicate = f'"value" IS NULL AND sas_missing_code(__sas_row_id__, \'value\') = \'{code}\''
            result = session.query_rows(0, 30, where_sql=predicate)
            self.assertEqual([r['__rowNum__'] for r in result['rows']], [row])
            self.assertEqual(session.profile_column('value', predicate)['missingGroups'][code], 1)
        asc = [{'column': 'value', 'direction': 'ASC'}]
        desc = [{'column': 'value', 'direction': 'DESC'}]
        expected_asc = [2, 1, *range(3, 31)]
        for order, first, expected in [
            (asc, True, expected_asc), (desc, True, expected_asc[::-1]),
            (asc, False, [29, 30, *expected_asc[:-2]]),
            (desc, False, [*expected_asc[:-2][::-1], 30, 29]),
        ]:
            ordered = session.query_rows(0, 30, order_by=order, nulls_first_asc=first)
            self.assertEqual([row['__rowNum__'] for row in ordered['rows']], expected)
        distinct = session.distinct_values('value', '._')
        self.assertEqual(distinct['items'], [{'value': None, 'count': 1, 'missingTag': '_'}])
        with TemporaryDirectory() as directory:
            csv_path = str(Path(directory) / 'data.csv')
            parquet_path = str(Path(directory) / 'data.parquet')
            expected = [c if c == '.' else '.' + c for c in codes]
            session.export_data(csv_path, 'csv', columns=['value'])
            with open(csv_path, newline='', encoding='utf-8') as source:
                self.assertEqual([row['value__sas_missing'] for row in csv.DictReader(source)][:28], expected)
            session.export_data(parquet_path, 'parquet', columns=['value'])
            with duckdb.connect() as verifier:
                result = verifier.execute('SELECT value__sas_missing FROM read_parquet(?)', [parquet_path]).fetchall()
            self.assertEqual([row[0] for row in result], expected + [None, None])
            ordered_path = str(Path(directory) / 'ordered.csv')
            session.export_data(ordered_path, 'csv', columns=['id', 'value'], order_by=desc, nulls_first_asc=False)
            with open(ordered_path, newline='', encoding='utf-8') as source:
                self.assertEqual([int(float(row['id'])) for row in csv.DictReader(source)],
                                 [*expected_asc[:-2][::-1], 30, 29])

    def test_sas_generated_catalog_and_companion(self):
        fixture = FIXTURES.parent
        session = DatasetSession(str(fixture / 'missing28.sas7bdat'), auto_detect_catalog=False)
        self.addCleanup(session.close)
        data = session.attach_catalog(str(fixture / 'missing28_formats.sas7bcat'))['catalogFormats']
        self.assertEqual(data['MISSDEMO'][0]['start'], '.A')
        self.assertTrue(data['MISSDEMO'][1]['excludeEnd'])
        self.assertEqual(data['MISSDEMO'][2]['flags'], 'H')
        self.assertEqual(data['MISSDEMO'][3]['flags'], 'O')

    def test_cntlout_csv_and_reload(self):
        with TemporaryDirectory() as directory:
            catalog = Path(directory) / 'rules.csv'
            catalog.write_text('FMTNAME,TYPE,START,END,LABEL,HLO,SEXCL,EEXCL,FUZZ\n'
                               '$A,C,1,2,Known,,N,Y,0\n$A,C,OTHER,OTHER,Unknown,O,N,N,0\n', encoding='utf8')
            def rpc(method, **params):
                return handle_rpc({'method': method, 'params': {'sessionId': 'cntlout', **params}})
            try:
                rpc('open', filePath=str(FIXTURES / 'test_data_linux.sas7bdat'), autoDetectCatalog=False)
                rules = rpc('attach_catalog', catalogPath=str(catalog))['catalogFormats']['$A']
                self.assertEqual(len(rules), 2)
                self.assertTrue(rules[0]['excludeEnd'])
                self.assertEqual(rules[1]['flags'], 'O')
                self.assertEqual(rpc('reload')['catalogFormats']['$A'], rules)
                catalog.write_text('FMTNAME,TYPE,START,END,LABEL,HLO\nA,X,1,2,X,\n', encoding='utf8')
                with self.assertRaisesRegex(ValueError, 'Unsupported'):
                    rpc('reload')
                self.assertEqual(sessions['cntlout'].metadata['catalogFormats']['$A'], rules)
                self.assertEqual(rpc('query_rows', limit=1)['totalFilteredRows'], 3)
            finally:
                if 'cntlout' in sessions:
                    rpc('close')

    def test_cntlout_blocks_whole_complex_formats_and_keeps_simple_formats(self):
        session = self.open_sample('test_data_linux.sas7bdat')
        with TemporaryDirectory() as directory:
            catalog = Path(directory) / 'formats.csv'
            catalog.write_text(
                'FMTNAME,TYPE,START,END,LABEL,HLO\n'
                'A,C,1,1,[literal text],\nA,J,1,1,Input only,J\n'
                'DUP,N,1,9,Multi,M\nDUP,N,,,Fallback,O\n'
                'MASK,P,1,9,009,\nNEST,N,1,9,[DATE9.],F\n'
                'ORDERED,N,1,9,Group,S\n', encoding='utf8')
            result = session.attach_catalog(str(catalog))
            self.assertEqual(result['catalogFormats']['$A'][0]['label'], '[literal text]')
            for name in ('DUP', 'MASK', 'NEST', 'ORDERED'):
                self.assertIsNone(result['catalogFormats'][name])
                self.assertTrue(any(warning.startswith(name) for warning in result['catalogWarnings']))
            self.assertEqual(session.metadata['catalogWarnings'], result['catalogWarnings'])
            self.assertEqual(session.query_rows(0, 1, columns=['SEXA'])['rows'][0]['SEXA'], '1')

    def open_sample(self, name):
        session = DatasetSession(str(FIXTURES / name), auto_detect_catalog=False)
        self.addCleanup(session.close)
        return session

    def test_binary_compression_preserves_values_and_dates(self):
        standard = self.open_sample("sample.sas7bdat")
        compressed = self.open_sample("sample_bincompressed.sas7bdat")
        for session in (standard, compressed):
            self.assertEqual(session.metadata["rowCount"], 5)
        expected = standard.query_rows(0, 5)
        actual = compressed.query_rows(0, 5)
        self.assertEqual(actual["rows"], expected["rows"])
        self.assertEqual(actual["rawRows"], expected["rawRows"])
        self.assertEqual(actual["rows"][1]["mydate"], "1880-05-06")
        self.assertEqual(actual["rawRows"][1]["mydate"], -29093)

    def test_missing_tags_and_filtered_counts(self):
        session = self.open_sample("missing_test.sas7bdat")
        result = session.query_rows(0, 1)
        self.assertEqual(result["specialMissing"], {
            f"0:var{i}": tag for i, tag in enumerate("ABCXYZ_", 1)
        })
        self.assertEqual(result["rawRows"][0]["var1"], ".A")
        self.assertIsNone(result["rawRows"][0]["var8"])
        self.assertEqual(session.profile_column("var1", "var9 = 1")["specialMissingBreakdown"], {"A": 1})
        excluded = session.profile_column("var1", "var9 = 0")
        self.assertEqual(excluded["totalCount"], 0)
        self.assertEqual(excluded["specialMissingBreakdown"], {})

    def test_catalog_attachment_keeps_original_codes(self):
        sid = "catalog-regression"
        def rpc(method, **params):
            return handle_rpc({"method": method, "params": {"sessionId": sid, **params}})
        try:
            meta = rpc("open", filePath=str(FIXTURES / "test_data_linux.sas7bdat"), autoDetectCatalog=False)
            self.assertEqual(meta["variables"][1]["sasFormat"], "$A")
            attached = rpc("attach_catalog", catalogPath=str(FIXTURES / "test_formats_linux.sas7bcat"))
            self.assertEqual(attached["catalogFormats"]["$A"], {"1": "Male", "2": "Female"})
            self.assertTrue(attached['catalogWarnings'])
            self.assertEqual(rpc("query_rows", columns=["SEXA"], limit=1)["rows"][0]["SEXA"], "1")
        finally:
            if sid in sessions:
                rpc("close")

    def test_truncated_multibyte_utf8_recovery(self):
        # Synthetic truncated UTF-8 in both cell data and labels (always runs in CI)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "truncated_utf8.xpt"
            marker = "12345678901234567"
            pyreadstat.write_xport(
                pd.DataFrame({"TRT01P": [marker, "10mg"]}),
                str(path),
                column_labels=[marker],
                file_label=marker,
            )
            bad_utf8 = "未分配治疗".encode("utf-8") + "组".encode("utf-8")[:2]
            self.assertEqual(len(bad_utf8), len(marker))
            path.write_bytes(path.read_bytes().replace(marker.encode("ascii"), bad_utf8))
            session = DatasetSession(str(path), auto_detect_catalog=False)
            self.addCleanup(session.close)
            self.assertEqual(session.metadata["encoding"], "UTF-8")
            self.assertEqual(session.metadata["datasetLabel"], "未分配治疗\ufffd")
            self.assertEqual(session.metadata["variables"][0]["label"], "未分配治疗\ufffd")
            rows = session.query_rows(0, 2)["rows"]
            self.assertEqual(rows[0]["TRT01P"], "未分配治疗\ufffd")
            self.assertEqual(rows[1]["TRT01P"], "10mg")

        adcm = Path(__file__).parent / "adcm.sas7bdat"
        if adcm.is_file():
            session = DatasetSession(str(adcm), auto_detect_catalog=False)
            self.addCleanup(session.close)
            self.assertEqual(session.metadata["rowCount"], 300)
            self.assertEqual(session.metadata["encoding"], "UTF-8")
            # Row 101 has truncated UTF-8 string in trt01p (length 17 boundary)
            page = session.query_rows(100, 1, columns=["trt01p"])
            self.assertEqual(page["rows"][0]["trt01p"], "未分配治疗\ufffd")

    def test_semantic_type_and_temporal_overflow_protection(self):
        # Standard SAS date/time/datetime formats
        self.assertEqual(infer_semantic_type("numeric", "DATE9."), "date")
        self.assertEqual(infer_semantic_type("numeric", "YYMMDDN8."), "date")
        self.assertEqual(infer_semantic_type("numeric", "DATETIME20."), "datetime")
        self.assertEqual(infer_semantic_type("numeric", "DTDATE9."), "datetime")
        self.assertEqual(infer_semantic_type("numeric", "TIMEAMPM11."), "time")
        self.assertEqual(infer_semantic_type("numeric", "E8601TM."), "time")
        # Custom numeric formats that merely share a prefix must stay numeric
        for custom in ("DTYPE.", "DT_GRP.", "DATECAT.", "TIMEPT.", "TIMEGRP8."):
            self.assertEqual(infer_semantic_type("numeric", custom), "number", custom)
        # Out-of-range SAS date/datetime numeric values must not crash session load
        self.assertIsNone(sas_temporal_value(20250101, "date"))
        self.assertIsNone(sas_temporal_value(1e20, "datetime"))
        self.assertIsNone(sas_temporal_value(float("inf"), "time"))


if __name__ == "__main__":
    unittest.main()
