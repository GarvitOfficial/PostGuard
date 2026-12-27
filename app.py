"""PostGuard demo: score a pasted job posting with the fitted model.

    pip install -r requirements.txt
    python train.py          # only if scam_detector.joblib is missing
    uvicorn app:app --reload

GET  /          index.html (the page)
POST /analyze   {"title", "body", ...structured fields} -> probability, band, terms
GET  /health    {"status": "ok", "threshold", "refit_threshold", "metrics"}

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
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel

BASE = Path(__file__).resolve().parent
MODEL_PATH = BASE / "scam_detector.joblib"
CARD_PATH = BASE / "model_card.json"
PAGE_PATH = BASE / "index.html"
EXAMPLES_PATH = BASE / "examples.json"

if not MODEL_PATH.exists():
    raise SystemExit(
        f"{MODEL_PATH.name} is missing. Run `python train.py` once (it downloads EMSCAD "
        "and fits the model, about a minute) and start the server again."
    )

art = joblib.load(MODEL_PATH)
PIPE = art["pipeline"]
COLS = art["columns"]

# The published cut-off and metrics come from model_card.json (the notebook's saved values).
# The joblib is a refit, so it carries its own slightly different cut-off; both are reported.
CARD = json.loads(CARD_PATH.read_text()) if CARD_PATH.exists() else {}
THR = float(CARD.get("threshold", art["threshold"]))
REFIT_THR = float(art["threshold"])
METRICS = CARD.get("test_metrics", art.get("test_metrics", {}))

EXAMPLES = json.loads(EXAMPLES_PATH.read_text()) if EXAMPLES_PATH.exists() else []
def page_html() -> str:
    if PAGE_PATH.exists():
        return PAGE_PATH.read_text()
    return ("<!doctype html><meta charset=utf-8><title>PostGuard</title>"
            "<body style='font-family:system-ui;max-width:40rem;margin:3rem auto;line-height:1.5'>"
            "<h1>PostGuard</h1><p>The page (index.html) is missing from this checkout. "
            "The scoring API is up: <code>POST /analyze</code>, <code>GET /health</code>.</p>")

app = FastAPI(title="PostGuard", description="Job posting scam detector")


class Post(BaseModel):
    # the page's examples carry the raw EMSCAD fields; a caller can pass either shape
    title: str = ""
    body: str = ""
    company_profile: str = ""
    description: str = ""
    requirements: str = ""
    benefits: str = ""
    salary_range: str = ""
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
    raw = [p.company_profile, p.description, p.requirements, p.benefits]
    if any(x.strip() for x in raw):
        # the posting arrived in EMSCAD's own columns: build the text the dataset builds
        parts = [p.title, p.company_profile, p.description, p.requirements, p.benefits]
        text = " ".join(" ".join(parts).split())
        has_salary = 1 if (p.salary_range.strip() or p.has_salary) else 0
        has_profile = 1 if (p.company_profile.strip() or p.has_company_profile) else 0
        missing = sum(1 for x in parts if not x.strip())
        missing += sum(x == "missing" for x in
                       (p.employment_type, p.required_experience, p.required_education))
    else:
        # a caller pasted one blob: approximate the two fields the blob cannot tell us
        text = " ".join((p.title + " " + p.body).split())
        has_salary = int(p.has_salary)
        has_profile = int(p.has_company_profile)
        missing = sum(x == "missing" for x in
                      (p.employment_type, p.required_experience, p.required_education))
        missing += 0 if p.has_company_profile else 1
    n_missing = int(p.n_missing_fields) if p.n_missing_fields is not None else missing
    row = {
        "text": text, "text_short": text[:2000],
        "telecommuting": int(p.telecommuting),
        "has_company_logo": int(p.has_company_logo),
        "has_questions": int(p.has_questions),
        "has_salary": has_salary,
        "has_company_profile": has_profile,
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
    """Signed contributions, reconciled to the mean margin over the calibration folds.

    The published score is the average of three Platt-calibrated folds, so no single
    additive decomposition sums to it. What does sum exactly is the mean margin:
    mean_f(coef_f . x + intercept_f). This splits that sum into the terms shown,
    everything else and the intercept, and reports the three fold margins and the
    three calibrated probabilities next to it, so every number can be checked.
    """
    feats = np.array(PIPE.named_steps["features"].get_feature_names_out())
    X = PIPE.named_steps["features"].transform(row).tocsr()
    clf = PIPE.named_steps["clf"]

    if hasattr(clf, "coef_"):
        coef = clf.coef_[0]
        intercept = float(clf.intercept_[0])
        margins = [float(X.dot(coef)[0] + intercept)]
        fold_probs = [float(PIPE.predict_proba(row)[0, 1])]
    else:  # CalibratedClassifierCV: one fitted LinearSVC and one sigmoid per fold
        estimators = [getattr(c, "estimator", getattr(c, "base_estimator", None))
                      for c in clf.calibrated_classifiers_]
        coef = np.mean([e.coef_[0] for e in estimators], axis=0)
        intercept = float(np.mean([e.intercept_[0] for e in estimators]))
        margins = [float(X.dot(e.coef_[0])[0] + e.intercept_[0]) for e in estimators]
        fold_probs = [float(c.predict_proba(X)[0, 1]) for c in clf.calibrated_classifiers_]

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
        "margin": round(intercept + float(contrib.sum()), 4),
        "margins": [round(m, 4) for m in margins],
        "fold_probabilities": [round(p, 4) for p in fold_probs],
        "probability": round(float(np.mean(fold_probs)), 4),
        "folds": len(margins),
    }


def band(prob: float) -> str:
    """Same three bands the page uses in app.js."""
    if prob >= THR:
        return "flagged"
    if prob >= THR * 0.7:
        return "borderline"
    return "clear"


@app.get("/", response_class=HTMLResponse)
def index():
    return page_html()


@app.get("/health")
def health():
    return {"status": "ok", "threshold": THR, "refit_threshold": REFIT_THR,
            "model": CARD.get("model_name", art.get("model_name")),
            "metrics": METRICS}


@app.get("/examples")
def examples():
    """The same examples.json the page loads, unchanged."""
    return JSONResponse(EXAMPLES)


@app.post("/analyze")
def analyze(post: Post):
    if not (post.title.strip() or post.body.strip()):
        raise HTTPException(status_code=400, detail="Paste a posting or load an example first.")
    row = make_row(post)
    prob = float(PIPE.predict_proba(row)[0, 1])
    detail = explain(row)
    contributions = [
        {"feature": t["term"], "kind": "term", "contribution": t["weight"]}
        for t in detail["positive"] + detail["negative"]
    ]
    # the remainder absorbs the rounding of the listed terms, so the column adds to the ledger
    ledger = round(detail["margin"] - detail["intercept"], 3)
    remainder = round(ledger - sum(c["contribution"] for c in contributions), 3)
    contributions.append({"feature": "all other features", "kind": "remainder",
                          "contribution": remainder})
    return {
        # the keys the page's engine returns, so a caller can swap the two paths
        "probability": prob,
        "margin": detail["margin"],
        "flagged": prob >= THR,
        "contributions": contributions,
        # the engine's ledger is the unrounded sum of contributions, i.e. margin - intercept
        "ledger": ledger,
        "intercept": detail["intercept"],
        # server-path extras
        "threshold": THR,
        "band": band(prob),
        "words": int(row["n_words"].iloc[0]),
        "explain": detail,
    }


STATIC_TYPES = {".css": "text/css", ".js": "application/javascript", ".json": "application/json",
                ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml",
                ".html": "text/html"}


@app.get("/{filename}")
def static_file(filename: str):
    """app.css, app.js, engine.js, model.json: the files index.html loads."""
    path = (BASE / filename).resolve()
    if (path.is_file() and path.parent == BASE
            and path.suffix.lower() in STATIC_TYPES and not filename.startswith(".")):
        return FileResponse(path, media_type=STATIC_TYPES[path.suffix.lower()])
    raise HTTPException(status_code=404)
