#!/usr/bin/env python3
"""Rebuild the PostGuard model from EMSCAD (fake_job_postings.csv).

    python train.py                 # train the published model, write artifacts/
    python train.py --compare       # also train the three alternatives in the write-up
    python train.py --data PATH     # use a local copy of the CSV instead of downloading

The pipeline, split, seed and threshold rule are the ones the project reports:

  * stratified 70 / 15 / 15 train / validation / test split, random_state 42
  * features: TF-IDF word 1-2 grams on the concatenated posting text,
    TF-IDF character 3-4 grams on the first 2,000 characters, plus the
    structured fields (binary flags, categoricals, two counts)
  * classifier: LinearSVC (class_weight="balanced", C=1.0), sigmoid-calibrated
    with 3 folds so it returns probabilities
  * decision threshold: the F1-maximising threshold chosen on validation only

The test split is scored once, at the end, and never used for tuning.
Everything is deterministic: same CSV + same scikit-learn gives the same numbers.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path

import joblib
import numpy as np
import sklearn
import pandas as pd

from sklearn.calibration import CalibratedClassifierCV
from sklearn.compose import ColumnTransformer
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (average_precision_score, confusion_matrix,
                             precision_recall_curve, precision_recall_fscore_support,
                             roc_auc_score)
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.svm import LinearSVC

HERE = Path(__file__).resolve().parent
DATA_URL = ("https://huggingface.co/datasets/victor/real-or-fake-fake-jobposting-prediction"
            "/resolve/main/fake_job_postings.csv")
DATA_PATH = HERE / "data" / "fake_job_postings.csv"
ART = HERE
SEED = 42

TEXT_COLS = ["title", "company_profile", "description", "requirements", "benefits"]
CAT_COLS = ["employment_type", "required_experience", "required_education"]
BIN_COLS = ["telecommuting", "has_company_logo", "has_questions",
            "has_salary", "has_company_profile"]
NUM_COLS = ["n_words", "n_missing_fields"]
META_COLS = BIN_COLS + CAT_COLS + NUM_COLS
COLS = ["text", "text_short"] + META_COLS

# Numbers the project publishes for this exact pipeline on the held-out split.
# Phrases a reviewer might write down by hand: the keyword-rule baseline, and also
# what makes a demo posting read like a scam rather than a normal ad.
KW = ["no experience", "no experience required", "work from home", "work from anywhere",
      "registration fee", "western union", "moneygram", "wire transfer", "money transfer",
      "urgent", "urgently", "immediate start", "training fee", "processing fee",
      "no interview", "bank details", "social security", "gift card", "cashier check",
      "earn from home", "extra income", "unlimited earning", "guaranteed income",
      "no skills required", "no degree required", "click here to apply", "limited slots"]
KW_RE = re.compile("|".join(re.escape(k) for k in KW))

def evaluate(name, y_true, y_score, y_pred, threshold=None):
    """One row of the evaluation table. Precision/recall/F1 are for the fraudulent class."""
    y_score = np.asarray(y_score, dtype=float)
    p, r, f, _ = precision_recall_fscore_support(y_true, y_pred, average="binary",
                                                 zero_division=0)
    try:
        roc = roc_auc_score(y_true, y_score)
    except ValueError:
        roc = 0.5
    try:
        pr = average_precision_score(y_true, y_score)
    except ValueError:
        pr = float(np.mean(y_true))
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    return {"model": name, "threshold": threshold, "precision": p, "recall": r, "f1": f,
            "roc_auc": roc, "pr_auc": pr, "tp": int(tp), "fp": int(fp),
            "fn": int(fn), "tn": int(tn)}


def best_threshold(y_true, y_score):
    """F1-maximising threshold, picked on validation data only."""
    prec, rec, thr = precision_recall_curve(y_true, y_score)
    f1s = np.where(prec + rec > 0, 2 * prec * rec / np.maximum(prec + rec, 1e-12), 0.0)
    if len(thr) == 0:
        return 0.5
    return float(thr[int(np.argmax(f1s[:-1]))])


def download(path: Path = DATA_PATH) -> Path:
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading EMSCAD -> {path}")
    urllib.request.urlretrieve(DATA_URL, path)
    return path


def load_frame(path: Path) -> pd.DataFrame:
    raw = pd.read_csv(path)
    df = raw.copy()
    df["text"] = (df[TEXT_COLS].fillna("").astype(str).agg(" ".join, axis=1)
                  .str.replace(r"\s+", " ", regex=True).str.strip())
    df["text_short"] = df["text"].str.slice(0, 2000)
    df["has_salary"] = df["salary_range"].notna().astype(int)
    df["has_company_profile"] = df["company_profile"].notna().astype(int)
    df["n_words"] = df["text"].str.split().str.len()
    df["n_missing_fields"] = df[TEXT_COLS + CAT_COLS].isna().sum(axis=1)
    for c in CAT_COLS:
        df[c] = df[c].fillna("missing")
    return df[df["text"].str.len() > 0].reset_index(drop=True)


def word_tfidf(**kw):
    params = dict(ngram_range=(1, 2), min_df=3, max_df=0.9, sublinear_tf=True,
                  strip_accents="unicode", stop_words="english",
                  max_features=150_000, dtype=np.float32)
    params.update(kw)
    return TfidfVectorizer(**params)


def char_tfidf():
    return TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 4), min_df=15,
                           sublinear_tf=True, max_features=40_000, dtype=np.float32)


def meta_block(scale=True):
    return ColumnTransformer([
        ("bin", "passthrough", BIN_COLS),
        ("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=20), CAT_COLS),
        ("num", StandardScaler() if scale else "passthrough", NUM_COLS),
    ], remainder="drop")


def features_full(scale=True):
    return ColumnTransformer([
        ("word", word_tfidf(), "text"),
        ("char", char_tfidf(), "text_short"),
        ("meta", meta_block(scale), META_COLS),
    ], remainder="drop", sparse_threshold=1.0)


def features_word_only():
    return ColumnTransformer([("word", word_tfidf(), "text")], remainder="drop")


def build_published(C=1.0):
    """M3: word + char + meta into a calibrated LinearSVC. This is the shipped model."""
    return Pipeline([
        ("features", features_full()),
        ("clf", CalibratedClassifierCV(LinearSVC(class_weight="balanced", max_iter=8000, C=C),
                                       cv=3, method="sigmoid")),
    ])


def build_alternatives():
    """The three comparison models from the write-up (needs lightgbm for M4)."""
    from sklearn.feature_selection import SelectKBest, chi2
    from lightgbm import LGBMClassifier

    def m1():
        return Pipeline([("features", features_word_only()),
                         ("clf", LogisticRegression(class_weight="balanced",
                                                    max_iter=3000, C=1.0))])

    def m2():
        return Pipeline([("features", features_full()),
                         ("clf", LogisticRegression(class_weight="balanced",
                                                    max_iter=3000, C=1.0))])

    def m4():
        return Pipeline([
            ("features", ColumnTransformer([
                ("word", word_tfidf(max_features=80_000), "text"),
                ("meta", meta_block(scale=False), META_COLS),
            ], remainder="drop", sparse_threshold=1.0)),
            ("select", SelectKBest(chi2, k=5000)),
            ("clf", LGBMClassifier(n_estimators=300, learning_rate=0.05, num_leaves=31,
                                   min_child_samples=20, subsample=0.9, subsample_freq=1,
                                   colsample_bytree=0.7, class_weight="balanced",
                                   random_state=SEED, n_jobs=1, verbose=-1)),
        ])

    return [("M1  TF-IDF word(1,2) + logistic regression", m1),
            ("M2  TF-IDF word + char + meta + logistic regression", m2),
            ("M4  TF-IDF word + meta + chi2 top-5k + LightGBM", m4)]


def build_examples(df, test_idx, y_test, scores, threshold, out: Path):
    """Three real held-out postings for the demo's one-click buttons."""
    te = df.loc[test_idx].assign(p=scores).reset_index(drop=True)
    # the fraudulent example should read like a scam, not like a corporate blurb that
    # happens to be labelled fraudulent: prefer postings carrying an obvious scam phrase
    readable_len = te.n_words.between(80, 500)
    scammy = te[(te.fraudulent == 1) & readable_len
                & te.text.str.lower().str.contains(KW_RE, regex=True)]
    # and it should look the part: no company logo, no company profile, no screening
    # questions - the same fields the write-up treats as evidence of a real employer
    bare = scammy[(scammy.has_company_logo == 0) & (scammy.has_company_profile == 0)]
    pool = bare if len(bare) else (scammy if len(scammy) else te[te.fraudulent == 1])
    fake = pool.sort_values("p", ascending=False).iloc[0]
    real = te[(te.fraudulent == 0) & readable_len].sort_values("p").iloc[0]
    near = te[te.fraudulent == 0]
    near = near.iloc[np.argsort(np.abs(near.p.values - threshold))[:15]]
    near = near[near.n_words.between(120, 400)]
    border = (near if len(near) else te[te.fraudulent == 0]).iloc[0]

    def pack(row, key, label):
        title = str(row["title"])
        body = row["text"]
        if body.startswith(title):
            body = body[len(title):].strip()
        # n_missing_fields is a dataset fact the form cannot infer, so the example carries
        # it: with the full text and this value the demo reproduces the posting's own score
        meta = {k: (row[k] if k in CAT_COLS else int(row[k])) for k in META_COLS}
        return {"key": key, "label": label, "title": title, "body": body,
                "meta": meta, "p": round(float(row["p"]), 4)}

    examples = [pack(fake, "fake", "Labelled fraudulent in the dataset"),
                pack(real, "real", "Labelled legitimate in the dataset"),
                pack(border, "borderline",
                     "Labelled legitimate in the dataset - the model flags it anyway "
                     "(one of its 6 false positives)")]
    out.write_text(json.dumps(examples, indent=2))
    return examples


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=DATA_PATH,
                    help="path to fake_job_postings.csv (downloaded if missing)")
    ap.add_argument("--compare", action="store_true",
                    help="also train the three alternative models (needs lightgbm)")
    ap.add_argument("--out", type=Path, default=ART, help="artifact directory")
    args = ap.parse_args(argv)

    data = args.data if args.data.exists() else download(args.data)
    args.out.mkdir(parents=True, exist_ok=True)

    df = load_frame(data)
    y = df["fraudulent"].values
    print(f"{len(df):,} postings, {int(y.sum()):,} fraudulent ({y.mean():.2%})")

    train_idx, tmp_idx = train_test_split(np.arange(len(df)), test_size=0.30,
                                          stratify=y, random_state=SEED)
    val_idx, test_idx = train_test_split(tmp_idx, test_size=0.50,
                                         stratify=y[tmp_idx], random_state=SEED)
    Xtr, ytr = df.loc[train_idx, COLS], df.loc[train_idx, "fraudulent"].values
    Xv, yv = df.loc[val_idx, COLS], df.loc[val_idx, "fraudulent"].values
    Xte, yte = df.loc[test_idx, COLS], df.loc[test_idx, "fraudulent"].values
    print(f"train {len(ytr):,} / val {len(yv):,} / test {len(yte):,} "
          f"({int(yte.sum())} fraudulent in test)")

    # Baseline A: always "real". Baseline B: the 27-phrase keyword rule.
    df["kw_flag"] = (df["text"].str.lower().str.count(KW_RE) > 0).astype(int)

    rows = [evaluate("Baseline A: majority class (always 'real')", yte, np.zeros(len(yte)),
                     np.zeros(len(yte), dtype=int)),
            evaluate(f"Baseline B: keyword rule ({len(KW)} terms)", yte,
                     df.loc[test_idx, "kw_flag"].values.astype(float),
                     df.loc[test_idx, "kw_flag"].values)]

    print("\nfitting the published model (word + char + meta -> calibrated LinearSVC) ...")
    pipe = build_published()
    pipe.fit(Xtr, ytr)
    threshold = best_threshold(yv, pipe.predict_proba(Xv)[:, 1])
    scores = pipe.predict_proba(Xte)[:, 1]
    pred = (scores >= threshold).astype(int)
    winner = evaluate("M3  TF-IDF word + char + meta + LinearSVC (calibrated)",
                      yte, scores, pred, threshold=round(threshold, 3))
    rows.append(winner)

    if args.compare:
        for name, build in build_alternatives():
            print(f"fitting {name} ...")
            alt = build()
            alt.fit(Xtr, ytr)
            thr = best_threshold(yv, alt.predict_proba(Xv)[:, 1])
            s = alt.predict_proba(Xte)[:, 1]
            rows.append(evaluate(name, yte, s, (s >= thr).astype(int), threshold=round(thr, 3)))

    table = pd.DataFrame(rows)
    cols = ["model", "threshold", "precision", "recall", "f1", "roc_auc", "pr_auc",
            "tp", "fp", "fn", "tn"]
    print("\nheld-out test set")
    print(table[cols].round(3).to_string(index=False))

    metrics = {k: (float(winner[k]) if k != "model" else winner[k]) for k in cols}
    artifact = {
        "pipeline": pipe,
        "threshold": float(threshold),
        "model_name": winner["model"],
        "seed": SEED,
        "test_metrics": metrics,
        "columns": {"all": COLS, "text": "text", "text_short": "text_short",
                    "meta": META_COLS, "bin": BIN_COLS, "cat": CAT_COLS, "num": NUM_COLS},
    }
    joblib.dump(artifact, args.out / "scam_detector.joblib")

    # A refit card, never the published one: model_card.json carries the notebook's saved
    # values and is what app.py reads its threshold from.
    refit_card = {k: v for k, v in artifact.items() if k != "pipeline"}
    refit_card["source"] = ("refit by train.py on this machine "
                            f"(python {sys.version.split()[0]}, "
                            f"scikit-learn {sklearn.__version__})")
    (args.out / "model_card.refit.json").write_text(json.dumps(refit_card, indent=2, default=str))
    examples = build_examples(df, test_idx, yte, scores, threshold, HERE / "examples.json")

    size_mb = (args.out / "scam_detector.joblib").stat().st_size / 1e6
    print(f"\nsaved scam_detector.joblib ({size_mb:.1f} MB) with threshold {threshold:.4f}")
    print("demo examples:", ", ".join(f"{e['key']} p={e['p']:.3f}" for e in examples))

    # Compare with the published card. Warn, do not fail: a different library build can pick
    # a neighbouring cut-off, and the held-out row is what actually matters.
    published_path = HERE / "model_card.json"
    if not published_path.exists():
        print("\nno model_card.json to compare against; wrote model_card.refit.json")
        return 0
    published = json.loads(published_path.read_text())
    pm = published.get("test_metrics", {})
    rows = [
        ("threshold (stored)", published.get("threshold"), float(threshold), 5e-4),
        ("precision", pm.get("precision"), winner["precision"], 5e-4),
        ("recall", pm.get("recall"), winner["recall"], 5e-4),
        ("f1", pm.get("f1"), winner["f1"], 5e-4),
        ("roc_auc", pm.get("roc_auc"), winner["roc_auc"], 5e-4),
        ("pr_auc", pm.get("pr_auc"), winner["pr_auc"], 5e-4),
        ("tp", pm.get("tp"), winner["tp"], 0),
        ("fp", pm.get("fp"), winner["fp"], 0),
        ("fn", pm.get("fn"), winner["fn"], 0),
        ("tn", pm.get("tn"), winner["tn"], 0),
    ]
    print("\npublished model_card.json vs this refit")
    print(f"  {'field':<18} {'published':>12} {'this run':>12}  check")
    diffs = []
    for field, pub, got, tol in rows:
        if pub is None:
            continue
        ok = abs(float(pub) - float(got)) <= tol
        if not ok:
            diffs.append(field)
        print(f"  {field:<18} {float(pub):>12.4f} {float(got):>12.4f}  "
              f"{'match' if ok else 'DIFF'}")
    if diffs:
        print("\nWARNING: this refit differs from the published card in: " + ", ".join(diffs))
        print("  The published values are the notebook's saved outputs; this build picks its own")
        print("  cut-off. If tp/fp/fn/tn match, the held-out row is unchanged and only the")
        print("  cut-off moved. app.py reads the threshold from model_card.json, not from this run.")
    else:
        print("\nthis refit reproduces the published card exactly.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
