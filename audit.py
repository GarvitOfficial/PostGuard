#!/usr/bin/env python3
"""Build the held-out split the audit runs on.

Rebuilds train.py's stratified 70/15/15 split (seed 42) from EMSCAD and writes
data/test_postings.json, which audit.js then attacks with the page's own engine.

    python audit.py            # writes data/test_postings.json
    node audit.js              # writes boundary.json
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.model_selection import train_test_split

HERE = Path(__file__).resolve().parent
TEXT_COLS = ["title", "company_profile", "description", "requirements", "benefits"]
CAT_COLS = ["employment_type", "required_experience", "required_education"]
SEED = 42


def main() -> int:
    src = HERE / "data" / "fake_job_postings.csv"
    if not src.exists():
        raise SystemExit("missing %s - run train.py once, it downloads EMSCAD" % src)
    df = pd.read_csv(src)
    df["text"] = (df[TEXT_COLS].fillna("").astype(str).agg(" ".join, axis=1)
                  .str.replace(r"\s+", " ", regex=True).str.strip())
    for c in CAT_COLS:
        df[c] = df[c].fillna("missing")
    df = df[df["text"].str.len() > 0].reset_index(drop=True)
    y = df["fraudulent"].values
    _, tmp = train_test_split(np.arange(len(df)), test_size=0.30, stratify=y, random_state=SEED)
    _, test = train_test_split(tmp, test_size=0.50, stratify=y[tmp], random_state=SEED)

    def s(row, c):
        v = row[c]
        return "" if pd.isna(v) else str(v)

    def b(row, c):
        v = row[c]
        return 0 if pd.isna(v) else int(v)

    out = []
    for i in test:
        r = df.loc[i]
        out.append({
            "job_id": int(r["job_id"]), "y": int(r["fraudulent"]),
            "title": s(r, "title"), "company_profile": s(r, "company_profile"),
            "description": s(r, "description"), "requirements": s(r, "requirements"),
            "benefits": s(r, "benefits"), "salary_range": s(r, "salary_range"),
            "telecommuting": b(r, "telecommuting"), "has_company_logo": b(r, "has_company_logo"),
            "has_questions": b(r, "has_questions"), "location": s(r, "location"),
        })
    dest = HERE / "data" / "test_postings.json"
    dest.write_text(json.dumps(out))
    print("wrote %s: %d postings, %d fraudulent" % (dest, len(out), sum(x["y"] for x in out)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
