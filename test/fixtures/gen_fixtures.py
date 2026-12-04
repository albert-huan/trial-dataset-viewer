#!/usr/bin/env python3
"""Generate minimal synthetic SAS7BDAT fixture for CI tests.

Produces test/fixtures/tiny.sas7bdat — a 5-row dataset with one character
and one numeric column. Contains no clinical data.
"""
import pathlib
import pandas as pd
import pyreadstat

OUT = pathlib.Path(__file__).parent

df = pd.DataFrame({
    "SUBJ": ["S01", "S02", "S03", "S04", "S05"],
    "AVAL": [1.0, 2.5, None, 4.0, 5.0],
})

pyreadstat.write_sas7bdat(
    df,
    str(OUT / "tiny.sas7bdat"),
    column_labels={"SUBJ": "Subject ID", "AVAL": "Analysis Value"},
)
print(f"Written {OUT / 'tiny.sas7bdat'}")
