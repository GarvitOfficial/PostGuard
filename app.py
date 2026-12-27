"""PostGuard demo: score a pasted job posting with the fitted model.

    pip install -r requirements.txt
    python train.py          # only if scam_detector.joblib is missing
    uvicorn app:app --reload

GET  /          the page
POST /analyze   {"title", "body", ...structured fields} -> probability, band, terms
GET  /health    {"status": "ok", "threshold": ...}

The probability comes from the fitted pipeline in scam_detector.joblib, not from a
lookup table: the same posting always scores the same, and a posting the model has
never seen is scored by the model.
"""
from __future__ import annotations

import json
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel

BASE = Path(__file__).resolve().parent
MODEL_PATH = BASE / "scam_detector.joblib"
PAGE_PATH = BASE / "page.html"
EXAMPLES_PATH = BASE / "examples.json"

if not MODEL_PATH.exists():
    raise SystemExit(
        f"{MODEL_PATH.name} is missing. Run `python train.py` once (it downloads EMSCAD "
        "and fits the model, about a minute) and start the server again."
    )

art = joblib.load(MODEL_PATH)
PIPE = art["pipeline"]
THR = float(art["threshold"])
COLS = art["columns"]
CARD = {k: v for k, v in art.items() if k != "pipeline"}

EXAMPLES = json.loads(EXAMPLES_PATH.read_text()) if EXAMPLES_PATH.exists() else []
PAGE = PAGE_PATH.read_text()

app = FastAPI(title="PostGuard", description="Job posting scam detector")


class Post(BaseModel):
    title: str = ""
    body: str = ""
    has_company_logo: bool = False
    has_salary: bool = False
    telecommuting: bool = False
    has_questions: bool = False
    has_company_profile: bool = True
    employment_type: str = "missing"
    required_experience: str = "missing"
    required_education: str = "missing"
    n_missing_fields: int | None = None


def make_row(p: Post) -> pd.DataFrame:
    """Build the one-row frame the pipeline expects, using the artifact's column contract."""
    text = " ".join((p.title + " " + p.body).split())
    missing = sum(x == "missing" for x in
                  (p.employment_type, p.required_experience, p.required_education))
    if p.n_missing_fields is None:
        n_missing = missing + (0 if p.has_company_profile else 1)
    else:                       # a loaded example carries the posting's real value
        n_missing = int(p.n_missing_fields)
    row = {
        "text": text, "text_short": text[:2000],
        "telecommuting": int(p.telecommuting),
        "has_company_logo": int(p.has_company_logo),
        "has_questions": int(p.has_questions),
        "has_salary": int(p.has_salary),
        "has_company_profile": int(p.has_company_profile),
        "employment_type": p.employment_type,
        "required_experience": p.required_experience,
        "required_education": p.required_education,
        "n_words": len(text.split()),
        "n_missing_fields": n_missing,
    }
    return pd.DataFrame([row])[COLS["all"]]


FIELDS = ("required education", "required experience", "employment type",
          "has company logo", "has company profile", "has salary", "has questions",
          "telecommuting", "n words", "n missing fields")


def readable(name: str):
    """Feature name as a person would read it; character n-grams are dropped from the UI."""
    if name.startswith("char__"):
        return None
    n = name[len("meta__"):] if name.startswith("meta__") else name
    for prefix in ("word__", "bin__", "cat__", "num__"):
        if n.startswith(prefix):
            n = n[len(prefix):]
            break
    n = n.replace("_", " ").strip()
    for field in FIELDS:
        if n.startswith(field + " "):
            return f"{field}: {n[len(field) + 1:]}"
    return n or None


def explain(row: pd.DataFrame, top: int = 5, bottom: int = 3) -> dict:
    """Signed contributions to the raw decision score, so the numbers reconcile.

    For a calibrated LinearSVC the probability is a Platt-scaled function of the
    decision score. The score is intercept + sum(feature value x coefficient); this
    splits that sum into the terms shown, everything else, and the intercept.
    """
    feats = np.array(PIPE.named_steps["features"].get_feature_names_out())
    X = PIPE.named_steps["features"].transform(row).tocsr()
    clf = PIPE.named_steps["clf"]

    if hasattr(clf, "coef_"):
        coef = clf.coef_[0]
        intercept = float(clf.intercept_[0])
        folds = 1
    else:  # CalibratedClassifierCV: average the raw margins over the calibration folds
        estimators = [getattr(c, "estimator", getattr(c, "base_estimator", None))
                      for c in clf.calibrated_classifiers_]
        coef = np.mean([e.coef_[0] for e in estimators], axis=0)
        intercept = float(np.mean([e.intercept_[0] for e in estimators]))
        folds = len(estimators)

    r = X[0]
    contrib = np.zeros(X.shape[1], dtype=np.float64)
    contrib[r.indices] = r.data * coef[r.indices]

    order = np.argsort(-contrib)
    positives, negatives = [], []
    for i in order:
        if contrib[i] <= 0 or len(positives) == top:
            break
        name = readable(feats[i])
        if name:
            positives.append({"term": name, "weight": round(float(contrib[i]), 3)})
    for i in order[::-1]:
        if contrib[i] >= 0 or len(negatives) == bottom:
            break
        name = readable(feats[i])
        if name:
            negatives.append({"term": name, "weight": round(float(contrib[i]), 3)})

    shown = {p["term"] for p in positives} | {n["term"] for n in negatives}
    shown_idx = [i for i in range(len(feats)) if contrib[i] != 0 and readable(feats[i]) in shown]
    rest = float(contrib.sum() - contrib[shown_idx].sum())
    return {
        "positive": positives,
        "negative": negatives,
        "rest": round(rest, 3),
        "intercept": round(intercept, 3),
        "score": round(intercept + float(contrib.sum()), 3),
        "folds": folds,
    }


@app.get("/", response_class=HTMLResponse)
def index():
    return PAGE


@app.get("/health")
def health():
    return {"status": "ok", "threshold": THR, "model": CARD.get("model_name")}


@app.get("/examples")
def examples():
    return JSONResponse([{k: e[k] for k in ("key", "label", "title", "body", "meta")}
                         for e in EXAMPLES])


@app.post("/analyze")
def analyze(post: Post):
    if not (post.title.strip() or post.body.strip()):
        raise HTTPException(status_code=400, detail="Paste a posting or load an example first.")
    row = make_row(post)
    prob = float(PIPE.predict_proba(row)[0, 1])
    return {"probability": prob, "threshold": THR, "flag": prob >= THR,
            "words": int(row["n_words"].iloc[0]), "explain": explain(row)}
