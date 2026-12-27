<p align="center">
  <img src="assets/banner.png" alt="PostGuard: paste the ad, see the con" width="100%">
</p>

<p align="center">
  <img src="assets/logo.png" alt="PostGuard logo mark" width="64" height="64">
</p>

<p align="center">
  <a href="https://garvitbhardwaj.dev/PostGuard/"><img alt="Live demo" src="https://img.shields.io/badge/demo-live-2ea44f?style=flat-square"></a>
  <img alt="Held-out PR-AUC 0.954" src="https://img.shields.io/badge/PR--AUC-0.954-e8542a?style=flat-square">
  <img alt="Model: calibrated LinearSVC" src="https://img.shields.io/badge/model-calibrated%20LinearSVC-4a7ebb?style=flat-square">
  <img alt="Python 3.10" src="https://img.shields.io/badge/python-3.10-3776ab?style=flat-square">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6f6c67?style=flat-square">
</p>

# PostGuard

PostGuard scores a pasted job ad for fraud risk and shows the exact words and missing details that moved the score. It is a calibrated linear classifier trained on EMSCAD, exported to JSON and run in the browser tab, so the ad you paste never leaves your machine.

**[Open the live demo](https://garvitbhardwaj.dev/PostGuard/)** (no sign-in, no server call) · [Devpost entry](https://devpost.com/software/postguard) · [Kaggle notebook](https://www.kaggle.com/code/garvitofficial/catching-fraudulent-job-postings)

![The PostGuard app scoring a fraudulent posting at 99.6 percent, flagged for review, with the terms that carried the score listed underneath](assets/screenshot-flagged.png)

A fraudulent posting from the held-out split, scored in the browser: 99.6%, flagged. The list under the score is the fitted model's own arithmetic, and the panel below it shows the terms summing to the margin and the probability. Nothing is written by a second model after the fact.

## How it works

1. **Two views of the text.** TF-IDF over word 1-2 grams, and TF-IDF over character 3-4 grams inside word boundaries. The character view keeps obfuscated spellings like `w0rk fr0m h0me` on the same signal as the plain words.
2. **Nine structured signals.** Telecommuting, company logo, screening questions, salary disclosed, company profile, requirements, benefits, posting length, and how many of the five sections are filled. These are inputs, not decoration: filling them in visibly moves the score.
3. **One classifier.** A class-balanced LinearSVC, sigmoid-calibrated on the validation split so the output is a probability rather than a raw margin.
4. **A visible threshold.** 0.480 is drawn on the score bar, so the decision line is shown instead of implied.
5. **Evidence under the score.** The terms that moved this posting, signed, straight from the coefficients. Negative contributions are listed too, which is why a benefits section can push a score down.

```mermaid
flowchart LR
    ad["Job ad + structured fields"] --> word["TF-IDF word 1-2 grams"]
    ad --> char["TF-IDF char 3-4 grams"]
    ad --> meta["9 structured signals"]
    word --> svc["LinearSVC, class-balanced"]
    char --> svc
    meta --> svc
    svc --> cal["Sigmoid calibration"]
    cal --> band["Probability and risk band at 0.480"]
    svc --> terms["Top terms by coefficient"]
```

![The same app on a real ad: 0.0 percent, not flagged, with the company profile, requirements, benefits and salary fields filled in](assets/screenshot-legitimate.png)

The same page on a real ad, with the structured fields the ad came with. Loading those fields changes what the model reads, so the evidence list is different from the scam above: the company profile and logo are present, and the score is 0.0%.

## The model and its numbers

M3, the published model, on the held-out test split of 2,682 postings (130 fraudulent). Stratified 70/15/15 split, seed 42, scored once. Hyper-parameters and the threshold were chosen on validation PR-AUC only.

| Model | Thr | Prec | Recall | F1 | PR-AUC | TP | FP | FN | TN |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline A: majority class (always "real") | – | 0.000 | 0.000 | 0.000 | 0.048 | 0 | 0 | 130 | 2552 |
| Baseline B: keyword rule, 27 scam phrases | – | 0.144 | 0.200 | 0.167 | 0.068 | 26 | 155 | 104 | 2397 |
| M1: TF-IDF word 1-2 + logistic regression | 0.482 | 0.905 | 0.877 | 0.891 | 0.939 | 114 | 12 | 16 | 2540 |
| M2: TF-IDF word + char + meta + logistic regression | 0.706 | 0.915 | 0.831 | 0.871 | 0.946 | 108 | 10 | 22 | 2542 |
| **M3: TF-IDF word + char + meta, calibrated LinearSVC** | **0.480** | **0.947** | **0.831** | **0.885** | **0.954** | **108** | **6** | **22** | **2546** |
| M4: chi2 top-5k + LightGBM | 0.776 | 0.953 | 0.777 | 0.856 | 0.927 | 101 | 5 | 29 | 2547 |

Read the first two rows before the rest. At a 4.8% base rate, a model that answers "legitimate" every time is 95.2% accurate and catches nothing, so accuracy is not worth reporting here. The keyword rule finds 26 of the 130 scams and flags 155 real ads doing it.

M3 catches 108 of the 130 fraudulent postings at 0.947 precision, flags 6 of the 2,552 real ones, and carries the highest PR-AUC in the table (0.954, ROC-AUC 0.994). M4 buys precision with recall, catching 7 fewer scams. A gradient-boosted model losing to a linear one is a real result on this data: the signal is mostly lexical.

![Two scams from the held-out split scored by the page, each with its ground truth label and the phrases that carried the decision highlighted](assets/screenshot-cases.png)

Every score on the page is printed next to its ground truth, including the calls the model gets wrong, which is the only way to read a detector honestly.

One caveat, from the project page: the JSON export in this repo is a separate, smaller fit of the same pipeline. On the same held-out split it flags 109 of the 130 scams and 4 real ads, so the table above describes the notebook's run, not the browser build.

## The dataset

[EMSCAD, Real / Fake Job Posting Prediction](https://www.kaggle.com/datasets/shivamb/real-or-fake-fake-jobposting-prediction) on Kaggle: 17,880 postings, 866 labelled fraudulent, a 4.8% base rate. The test split is 2,682 of them, 130 fraudulent. `train.py` downloads the CSV and rebuilds the split.

It is an English, US-heavy sample (59.6% US postings, 84.3% of the frauds US-located) collected from Workable between 2012 and 2014. Nothing here is validated on Indian or European ads, or on any other language.

## Limits

- **Templates leak across the split.** Scam campaigns reuse wording and EMSCAD contains postings from the same campaign, so a stratified split flatters the score for a genuinely new campaign. A split grouped by company would give a harsher number.
- **It leans on the employer fields.** 67.8% of fraudulent ads carry no company profile against 16.0% of legitimate ones, so a scammer who fills in a profile gains the most. The audit below prices exactly that.
- **It reads text, not intent.** A careful scam written in clean prose scores low.
- **The threshold is a policy choice.** 0.480 is where validation PR-AUC peaked. An inbox that cannot afford false positives should move it up and accept fewer catches.

![The audit table on the project page: edits applied to held-out scams, with how many of the 109 the model catches pass each edit](assets/screenshot-audit.png)

Each row is an edit applied to the held-out scams the model catches, re-scored by the same engine. Filling in a company profile flips 42 of the 109, deleting the costliest sentence flips 26, and one scam line added to 2,548 clean real ads flips 4 of them.

## Run it locally

The app is a static page. Clone the repo and serve the folder; there is no build step and no API key.

```bash
git clone https://github.com/GarvitOfficial/PostGuard.git
cd PostGuard
python -m http.server 8000
# open http://localhost:8000
```

`index.html` loads `model.json` (2.5 MB) once, then `engine.js` scores every posting in the tab.

Retrain the model from the raw CSV:

```bash
pip install -r requirements.txt
python train.py             # downloads EMSCAD, writes scam_detector.joblib, model_card.json, examples.json
python train.py --compare   # also fits M1, M2 and M4, needs lightgbm
```

Reproduce the evasion audit:

```bash
python audit.py   # rebuilds the held-out split into data/test_postings.json
node audit.js     # applies every edit with engine.js and writes boundary.json
```

`app.py` is the same model behind FastAPI, with `POST /analyze` and `GET /health`. It loads `scam_detector.joblib` and serves `page.html` for `GET /`, which is not in the repo, so the static page above is the one to use.

## Project structure

```
PostGuard/
├── index.html            the app page: form, result panel, evidence list, project record
├── app.js                UI: scoring, risk bands, evidence list, case cards
├── engine.js             inference engine: tokenisers, TF-IDF, calibration, no dependencies
├── model.json            2.5 MB export of the fitted pipeline that the page runs
├── app.css               styles for the page
├── app.py                FastAPI service: POST /analyze over the same model
├── train.py              rebuilds the split, baselines, models and artifacts from EMSCAD
├── scam_detector.joblib  fitted scikit-learn pipeline, 11.9 MB
├── model_card.json       threshold, column contract, held-out metrics
├── examples.json         the demo postings the page loads
├── audit.py              rebuilds the held-out split the audit runs on
├── audit.js              runs every evasion edit with engine.js, writes boundary.json
├── boundary.js           renders the audit table
├── boundary.json         the audit results
├── cases.json            the four case-study postings
├── requirements.txt
├── LICENSE
└── assets/               banner, logo mark and screenshots used by this README
```

## Credits and license

Built by Garvit Bhardwaj ([@GarvitOfficial](https://github.com/GarvitOfficial)) and Sonali Duvesh for ML Build Challenge 4, December 2026. Model in scikit-learn and pandas, demo in FastAPI and plain JavaScript.

MIT licensed, see [LICENSE](LICENSE). EMSCAD is used under its own terms on Kaggle.
