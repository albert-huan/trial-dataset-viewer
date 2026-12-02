# Upstream SAS test fixtures

These are public pyreadstat test fixtures, not production clinical data. Source: [Roche/pyreadstat at commit 59583c8](https://github.com/Roche/pyreadstat/tree/59583c8441d1b0025177bd99e8b0b9b8421d1a8a/test_data).

| Local fixture | Upstream path (under test_data) |
| --- | --- |
| sample.sas7bdat | basic/sample.sas7bdat |
| sample_bincompressed.sas7bdat | basic/sample_bincompressed.sas7bdat |
| missing_test.sas7bdat | missing_data/missing_test.sas7bdat |
| test_data_linux.sas7bdat | sas_catalog/test_data_linux.sas7bdat |
| test_formats_linux.sas7bcat | sas_catalog/test_formats_linux.sas7bcat |

These samples are excluded from the extension package. See the [upstream repository license](https://github.com/Roche/pyreadstat/blob/59583c8441d1b0025177bd99e8b0b9b8421d1a8a/LICENSE).
