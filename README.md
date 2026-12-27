# PostGuard

**[Live demo and results](https://garvitbhardwaj.dev/PostGuard/)** · [Devpost](https://devpost.com/software/postguard) · [Notebook](https://www.kaggle.com/code/garvitofficial/catching-fraudulent-job-postings)

[![project page](https://img.shields.io/badge/demo-live-brightgreen)](https://garvitbhardwaj.dev/PostGuard/)
![model](https://img.shields.io/badge/model-calibrated%20LinearSVC-blue)
![PR-AUC](https://img.shields.io/badge/PR--AUC-0.955-brightgreen)
![python](https://img.shields.io/badge/python-3.10-blue)

![A fraudulent posting scored 100%, flagged for review, with the signals that carried the score](postguard-fraudulent.jpg)

A job posting scam detector that reports what it actually catches. PostGuard reads a posting and
returns a scam probability, a risk band, and the exact phrases that pushed the score up, measured
on a held-out test set of 2,682 postings.

**Held out and scored once:** PR-AUC 0.955, precision 0.947, recall 0.831. It catches 108 of the
130 fraudulent postings and flags 6 real ones.

## Why it is interesting

Job scams are rare in the data and common in the inbox, and that gap is where most detectors
quietly fail. Fraud is 4.8% of EMSCAD, 866 postings out of 17,880. A model that answers
"legitimate" every time is 95.2% accurate and catches nothing, so accuracy is not a number worth
reporting here. PostGuard is measured on PR-AUC and a confusion matrix against two baselines a
person would actually write: the majority class, and a keyword rule built from 27 scam phrases.

The keyword rule finds a fifth of the scams. The model finds 83% of them at 95% precision, and it
shows the phrases that carried the decision, taken from the fitted model's own coefficients rather
than from a separate explainer bolted on afterwards.

## Results

Test split, stratified 70/15/15, seed 42, scored once. Thresholds and hyper-parameters were chosen
on validation PR-AUC only.

| Model | Thr | Prec | Recall | F1 | ROC-AUC | PR-AUC | TP | FP | FN | TN |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline A: majority class | – | 0.000 | 0.000 | 0.000 | 0.500 | 0.048 | 0 | 0 | 130 | 2552 |
| Baseline B: 27 scam phrases | – | 0.144 | 0.200 | 0.167 | 0.570 | 0.068 | 26 | 155 | 104 | 2397 |
| M1: word TF-IDF + logistic regression | 0.479 | 0.905 | 0.877 | 0.891 | 0.992 | 0.940 | 114 | 12 | 16 | 2540 |
| M2: word + char TF-IDF + meta + logistic | 0.709 | 0.923 | 0.831 | 0.874 | 0.994 | 0.946 | 108 | 9 | 22 | 2543 |
| **M3: word + char + meta, calibrated LinearSVC** | 0.475 | **0.947** | 0.831 | 0.885 | 0.994 | **0.955** | 108 | 6 | 22 | 2546 |
| M4: chi2 top-5k + LightGBM | 0.219 | 0.910 | 0.854 | 0.881 | 0.990 | 0.929 | 111 | 11 | 19 | 2541 |

M4 is worth keeping in the table: a gradient-boosted model loses to a linear one here, which says
the signal in this dataset is mostly lexical.

## How it works

1. **Two views of the text.** TF-IDF over word 1-2 grams and character 3-4 grams. The character
   n-grams catch obfuscated spellings like `w0rk fr0m h0me` that a word-only model reads as
   ordinary text.
2. **Structured signals, as inputs rather than decoration.** Company logo, company profile, salary
   disclosed, telecommuting, screening questions, posting length and blank fields. Each one visibly
   moves the score.
3. **One calibrated classifier.** The features feed a class-balanced LinearSVC, then a calibrator,
   so the output is a probability instead of a raw margin.
4. **A visible threshold.** The interface draws the 0.475 cut-off on the score bar, so the decision
   line is shown rather than implied.
5. **Evidence under the score.** The terms that moved this posting, with their direction, straight
   from the coefficients.

```mermaid
flowchart LR
  post["A job posting<br/>text + structured fields"] --> text["TF-IDF<br/>word 1-2 grams<br/>char 3-4 grams"]
  post --> meta["Structured signals<br/>logo, profile, salary,<br/>telecommuting, blanks"]
  text --> svc["Class-balanced<br/>LinearSVC"]
  meta --> svc
  svc --> cal["Calibration<br/>probability"]
  cal --> verdict["Risk band<br/>threshold 0.475"]
  svc --> ev["Top terms<br/>by coefficient"]
```

## The demo, as it ran

The three screenshots below are the demo's three outcomes.

![A legitimate posting under 0.1%, with the employer signals that kept it low](postguard-legitimate.jpg)

A legitimate posting lands under 0.1%. Company logo, company profile and screening questions are
present, and the model treats those as evidence of a real employer.

![The hard case: 62.9%, just over the 0.475 threshold, with no logo, no profile and no salary](postguard-borderline.jpg)

The hard case: 62.9%, just over the line. No logo, no company profile, no salary, a commission-only
pitch. The bar shows how far over the threshold it sits, which is the honest way to show a borderline
call.

## Reproduce it

The notebook runs the whole pipeline end to end on Kaggle in about nine minutes: cleaning, both
baselines, the four models, the tuning table, confusion matrices, PR and ROC curves, error analysis
on real false positives and false negatives, and the limitations section.

- Notebook: [kaggle.com/code/garvitofficial/catching-fraudulent-job-postings](https://www.kaggle.com/code/garvitofficial/catching-fraudulent-job-postings)
- Data: [EMSCAD, Real / Fake Job Posting Prediction](https://www.kaggle.com/datasets/shivamb/real-or-fake-fake-jobposting-prediction), 17,880 postings, 866 labelled fraudulent

## Run it locally

Two entry points, one UI.

**The page.** Open `index.html` (or the live site). It scores a posting in the browser from
`model.json`, an export of the fitted pipeline: one averaged margin, one Platt calibration, and the
structured fields recomputed in JavaScript. Nothing to install and no server.

**The Python path.** `app.py` serves that page and exposes the published pipeline as an API:

```bash
pip install -r requirements.txt
uvicorn app:app --port 8000        # then open http://localhost:8000
```

`POST /analyze` takes a posting and returns the keys the page's engine returns (`probability`,
`margin`, `flagged`, `contributions`, `ledger`, `intercept`) plus `threshold`, `band`, `words` and
`explain`, which adds the three fold margins and their calibrated probabilities so the arithmetic
can be checked rather than taken on trust. It accepts a pasted `title` and `body`, or EMSCAD's own
columns (`company_profile`, `description`, `requirements`, `benefits`, `salary_range`,
`employment_type`, `required_experience`, `required_education`). `GET /health` returns the
threshold, the refit's own cut-off and the published metrics.

The two paths are the same pipeline, but not the same arithmetic: the browser export collapses the
three calibration folds into one averaged calibration and recomputes the length and completeness
fields in JavaScript, so the same posting can land a few points apart between them. The page is the
demo; `app.py` is the model the write-up measures.

`scam_detector.joblib` (11.9 MB) is a refit of the published pipeline on the current scikit-learn
build. `model_card.json` carries the notebook's saved values, and `app.py` reads the threshold from
it: the notebook's cut-off is 0.4803758, the refit's own is 0.4753, and no test posting scores
between the two, so both give the same held-out row, 108 TP, 6 FP, 22 FN.

To rebuild the model from scratch:

```bash
python train.py                  # downloads EMSCAD (50 MB), refits, ~1 minute on one core
python train.py --compare        # also trains M1, M2 and M4 from the table (needs lightgbm)
```

`train.py` writes `model_card.refit.json` and prints the published card beside its own numbers,
warning rather than failing when a value drifts: a different library build can pick a neighbouring
cut-off, and the held-out row is what matters.

## Tech stack

Python 3.10 for the model: scikit-learn (TF-IDF, LinearSVC, calibration), pandas for the cleaning,
LightGBM for the comparison model. FastAPI and uvicorn for the local demo, one HTML page and no
front-end framework. The project page is static HTML and CSS with the screenshots committed here.

## Limits

- **Templates leak across the split.** Scam campaigns reuse wording, and EMSCAD contains postings
  from the same campaign, so a stratified split flatters the score for a genuinely new campaign.
  Grouping by company or template would give a harsher and more truthful number.
- **English and US-centric.** EMSCAD is a US job board sample. Nothing here is validated on Indian
  or European postings, or on another language.
- **It reads text, not intent.** A careful scam written in clean prose scores low. The structured
  signals are the defence, and they are the fields a scammer can fake.
- **The threshold is a policy choice.** 0.475 is where validation PR-AUC peaked. An inbox that
  cannot afford false positives should move it up and accept fewer catches.

## Team

Garvit Bhardwaj ([@garvitofficial](https://github.com/GarvitOfficial)), Sonali Duvesh. Built for ML
Build Challenge 4, December 2026.

The dataset is EMSCAD, under its own terms on Kaggle.
