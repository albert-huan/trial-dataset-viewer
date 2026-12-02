#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Generate realistic CDISC ADaM test datasets (adlb.xpt & adsl.v8xpt) in test/fixtures/
for F5 Extension Development Host preview and automated integration testing.
"""

import os
import datetime
import random
import pandas as pd
import pyreadstat

FIXTURE_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "test", "fixtures")
os.makedirs(FIXTURE_DIR, exist_ok=True)


def build_adlb():
    random.seed(42)
    subjects = [f"01-701-{1001 + i:04d}" for i in range(40)]
    arms = ["Placebo", "Active 50mg", "Active 100mg"]
    params = [
        ("ALT", "Alanine Aminotransferase (U/L)", 7.0, 40.0, 28.0, 18.0),
        ("AST", "Aspartate Aminotransferase (U/L)", 8.0, 40.0, 26.0, 15.0),
        ("BILI", "Bilirubin (umol/L)", 3.0, 21.0, 11.5, 5.2),
        ("CREAT", "Creatinine (umol/L)", 45.0, 105.0, 76.0, 16.0),
        ("HGB", "Hemoglobin (g/L)", 120.0, 165.0, 138.0, 14.0),
    ]
    visits = [
        (0, "Baseline", datetime.date(2023, 4, 15)),
        (2, "Week 2", datetime.date(2023, 5, 1)),
        (4, "Week 4", datetime.date(2023, 5, 15)),
        (8, "Week 8", datetime.date(2023, 6, 12)),
        (12, "Week 12", datetime.date(2023, 7, 10)),
    ]

    rows = []
    for s_idx, usubjid in enumerate(subjects):
        arm = arms[s_idx % len(arms)]
        age = 28 + (s_idx * 7) % 45
        sex = "F" if s_idx % 2 == 0 else "M"

        for paramcd, param, anrlo, anrhi, mu, sd in params:
            base_val = round(max(1.0, random.gauss(mu, sd * 0.6)), 2)
            for avisitn, avisit, base_dt in visits:
                adt = base_dt + datetime.timedelta(days=(s_idx % 5))
                if random.random() < 0.04 and avisitn > 0:
                    aval = None
                    chg = None
                    anrind = ""
                else:
                    drift = 12.5 if (arm == "Active 100mg" and paramcd in ("ALT", "AST") and avisitn >= 4) else 0.0
                    aval = base_val if avisitn == 0 else round(max(1.0, random.gauss(mu + drift, sd)), 2)
                    chg = 0.0 if avisitn == 0 else round(aval - base_val, 2)
                    if aval < anrlo:
                        anrind = "LOW"
                    elif aval > anrhi:
                        anrind = "HIGH"
                    else:
                        anrind = "NORMAL"

                rows.append({
                    "STUDYID": "CDISC01",
                    "USUBJID": usubjid,
                    "TRT01P": arm,
                    "AGE": float(age),
                    "SEX": sex,
                    "PARAMCD": paramcd,
                    "PARAM": param,
                    "AVISITN": float(avisitn),
                    "AVISIT": avisit,
                    "ADT": adt,
                    "AVAL": aval,
                    "BASE": base_val,
                    "CHG": chg,
                    "ANRLO": anrlo,
                    "ANRHI": anrhi,
                    "ANRIND": anrind,
                    "ABLFL": "Y" if avisitn == 0 else "",
                    "ANL01FL": "Y" if aval is not None else "",
                })

    df = pd.DataFrame(rows)
    labels = {
        "STUDYID": "Study Identifier",
        "USUBJID": "Unique Subject Identifier",
        "TRT01P": "Planned Treatment for Period 01",
        "AGE": "Age (Years)",
        "SEX": "Sex",
        "PARAMCD": "Parameter Code",
        "PARAM": "Parameter Description",
        "AVISITN": "Analysis Visit (N)",
        "AVISIT": "Analysis Visit",
        "ADT": "Analysis Date",
        "AVAL": "Analysis Value",
        "BASE": "Baseline Value",
        "CHG": "Change from Baseline",
        "ANRLO": "Analysis Normal Range Lower Limit",
        "ANRHI": "Analysis Normal Range Upper Limit",
        "ANRIND": "Analysis Reference Range Indicator",
        "ABLFL": "Baseline Record Flag",
        "ANL01FL": "Analysis Flag 01",
    }
    formats = {
        "ADT": "DATE9.",
        "AVAL": "8.2",
        "BASE": "8.2",
        "CHG": "8.2",
        "ANRLO": "8.2",
        "ANRHI": "8.2",
    }

    xpt_path = os.path.join(FIXTURE_DIR, "adlb.xpt")
    pyreadstat.write_xport(
        df,
        xpt_path,
        file_label="Laboratory Test Results Analysis",
        table_name="ADLB",
        column_labels=labels,
        variable_format=formats,
        file_format_version=5,
    )

    v8_path = os.path.join(FIXTURE_DIR, "adlb_v8.v8xpt")
    pyreadstat.write_xport(
        df,
        v8_path,
        file_label="ADaM Lab Analysis Dataset (XPT v8)",
        table_name="ADLB",
        column_labels=labels,
        variable_format=formats,
        file_format_version=8,
    )
    print(f"Generated fixtures: {xpt_path} ({len(df)} rows) & {v8_path}")


if __name__ == "__main__":
    build_adlb()
