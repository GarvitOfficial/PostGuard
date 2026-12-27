# PostGuard

**Paste a job ad, get a scam score: [garvitbhardwaj.dev/PostGuard](https://garvitbhardwaj.dev/PostGuard/)** · [Devpost](https://devpost.com/software/postguard) · [Notebook](https://www.kaggle.com/code/garvitofficial/catching-fraudulent-job-postings)

PostGuard reads a job posting and returns a scam probability, a risk band with the decision
threshold drawn on it, and the terms that moved the score, each with its signed contribution. It is
trained and measured on EMSCAD: 17,880 postings, 866 of them fraudulent.

**Held out and scored once:** PR-AUC 0.954, precision 0.947, recall 0.831. It catches 108 of the
130 fraudulent postings in the test split and flags 6 real ones.

## Why it is interesting

Job scams are rare in the data and common in the inbox, and that gap is where most detectors quietly
fail. Fraud is 4.8% of EMSCAD. A model that answers "legitimate" every time is 95.2% accurate and
catches nothing, so accuracy is not a number worth reporting here. PostGuard is measured on PR-AUC
and a confusion matrix against two baselines a person would actually write: the majority class, and
a keyword rule built from 27 scam phrases.

The keyword rule finds 26 of the 130 scams. The model finds 108 at 95% precision. The evidence under
the score is not a second model explaining the first: every line is a feature's TF-IDF weight
multiplied by its own fitted coefficient, and the lines plus the intercept add up to the margin the
probability was computed from. Negative contributions are shown too.

## Results

Test split, stratified 70/15/15, seed 42, scored once. Hyper-parameters and the threshold were
chosen on validation PR-AUC only. These are the notebook's saved held-out numbers
(`metrics_test.csv`), the same table the project page shows.

| Model | Thr | Prec | Recall | F1 | ROC-AUC | PR-AUC | TP | FP | FN | TN |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline A: majority class (always "real") | – | 0.000 | 0.000 | 0.000 | 0.500 | 0.048 | 0 | 0 | 130 | 2552 |
| Baseline B: keyword rule (27 scam phrases) | – | 0.144 | 0.200 | 0.167 | 0.570 | 0.068 | 26 | 155 | 104 | 2397 |
| M1: word TF-IDF + logistic regression | 0.482 | 0.905 | 0.877 | 0.891 | 0.992 | 0.939 | 114 | 12 | 16 | 2540 |
| M2: word + char TF-IDF + meta + logistic regression | 0.706 | 0.915 | 0.831 | 0.871 | 0.994 | 0.946 | 108 | 10 | 22 | 2542 |
| **M3: word + char + meta, calibrated LinearSVC** | 0.480 | **0.947** | 0.831 | 0.885 | 0.994 | **0.954** | 108 | 6 | 22 | 2546 |
| M4: word + meta + chi2 top-5k + LightGBM | 0.776 | 0.953 | 0.777 | 0.856 | 0.991 | 0.927 | 101 | 5 | 29 | 2547 |

M3 carries the highest PR-AUC, which is the metric that matters at a 4.8% base rate. M1 posts the
best F1 at its own cut-off and M4 the best precision while catching seven fewer scams, so M3 is a
choice about PR-AUC and recall at high precision, not a claim to win every column. A gradient-boosted
model losing to a linear one is a real result here: the signal in this dataset is mostly lexical.

## What it would take to fool it

A verdict on its own is a commodity. Every job-scam extension gives you a score and a list of red
flags. What none of them publish is the boundary: how much of the verdict is load-bearing, and what
one edit does to it.

PostGuard attacks its own model on the same 2,682 held-out postings, with the same engine the page
runs, and reports the result. Of the 109 scams it catches:

| Edit made to the posting | Caught scams that now pass |
| --- | --- |
| Fill in the company profile (a 40-word paragraph anyone can write) | 42 / 109 (38.5%) |
| Delete the costliest sentence | 26 / 109 (23.9%) |
| Delete the 3 costliest sentences | 47 / 109 (43.1%) |
| Delete the 5 costliest sentences | 70 / 109 (64.2%) |
| Tick the company logo | 12 / 109 (11.0%) |
| Add a salary range | 0 / 109 (0.0%) |
| Pad with 100 words of boilerplate | 12 / 109 (11.0%) |
| Pad with 400 words of boilerplate | 33 / 109 (30.3%) |

The direction that matters most is the cheap one: the field the model leans on is the field a scammer
can type. Against a keyword rule the trade-off runs the other way - 20 of its 26 catches die when the
sentence carrying the phrase is deleted, against 26 of 109 here - which is what a learned model buys
you and what it costs you, in one table.

In the other direction the model holds. One scam line appended to 2,548 clean real ads flips 4 of
them (0.16%), all four false positives clear with a single sentence deletion, and only 2 of the 109
catches sit within 0.05 of the threshold, so these flips are not coin tosses.

The page runs this live: paste a posting, then fill the profile, delete a sentence or pad it and
watch the same engine re-score it with the arithmetic. Held-out postings are attacked in place.

Reproduce: `python audit.py` rebuilds the held-out split from EMSCAD, `node audit.js` runs every
attack and writes `boundary.json`, which the page reads.

## How it works

1. **Two views of the text.** TF-IDF over word 1-2 grams, and over character 3-4 grams inside word
   boundaries, so obfuscated spellings like `w0rk fr0m h0me` still land on the same signal.
2. **Nine structured signals beside the text.** Telecommuting, company logo, screening questions,
   salary disclosed, company profile, requirements, benefits, posting length, and how many of the
   five sections are filled.
3. **One calibrated classifier.** Those features feed a class-balanced LinearSVC; a sigmoid fitted
   on the validation split turns its margin into the probability on screen.
4. **A visible threshold.** The page draws the 0.480 cut-off on the score bar, so the decision line
   is shown rather than implied.
5. **Evidence that reconciles.** The strongest features up and down, signed, and a ledger that adds
   them with the intercept to the margin, then the margin through the sigmoid to the probability. A
   reader can check the arithmetic instead of trusting it.

## What is where

| File | What it is |
| --- | --- |
| `index.html`, `app.css`, `app.js` | The project page: the screen, the measure, the failures, the run-it section |
| `engine.js`, `model.json` | The inference engine and the exported model it runs in the browser |
| `cases.json`, `examples.json` | The scored postings behind the case studies and the one-click examples, with their dataset labels |
| `app.py` | The same page served locally, plus `POST /analyze` and `GET /health` over the Python pipeline |
| `scam_detector.joblib` | The Python pipeline, pickled, with its column contract |
| `model_card.json` | The notebook's saved threshold and test metrics, plus a note on how the refit differs |
| `train.py` | Refits the pipeline from EMSCAD and writes `model_card.refit.json` to compare against the card |
| `boundary.js`, `boundary.json` | The boundary section: the live editor and the published evasion audit it reads |
| `audit.py`, `audit.js` | Reproduces the audit: rebuilds the held-out split, then attacks it with `engine.js` |
| `requirements.txt` | What the demo and `train.py` need |

## Run it

**In the browser.** The live page needs nothing installed: it loads `model.json` and scores in plain
JavaScript, with no request leaving the browser. The page fetches that file at load, so a copy on
disk has to be served over http rather than opened as a `file://` path.

**The Python path.** `app.py` serves the same page and exposes the pipeline as an API:

```bash
pip install -r requirements.txt
uvicorn app:app --port 8000        # then open http://localhost:8000
```

`POST /analyze` takes a posting, either as `title` plus `body` or in EMSCAD's own columns
(`company_profile`, `description`, `requirements`, `benefits`, `salary_range`, `employment_type`,
`required_experience`, `required_education`), and returns `probability`, `margin`, `flagged`,
`contributions`, `ledger`, `intercept`, `threshold`, `band`, `words` and `explain`. `GET /health`
returns both cut-offs and the published metrics.

`scam_detector.joblib` was pickled by scikit-learn 1.6.1, and newer builds cannot unpickle it
(`AttributeError: _RemainderColsList`). If your resolver picks something newer, install
`scikit-learn==1.6.1`; otherwise the server fails at import.

**Rebuild the model.**

```bash
python train.py              # downloads EMSCAD, refits, writes model_card.refit.json
python train.py --compare    # also fits M1, M2 and M4 from the table (needs lightgbm)
```

`train.py` prints the published card beside its own numbers and warns when a value drifts: a
different library build can pick a neighbouring cut-off, and the held-out row is what matters.

## Reproduce the notebook

The notebook runs the whole pipeline end to end on Kaggle in about nine minutes: cleaning, both
baselines, the four models, the tuning table, confusion matrices, PR and ROC curves, error analysis
on real false positives and false negatives, and the limits below.

- Notebook: [kaggle.com/code/garvitofficial/catching-fraudulent-job-postings](https://www.kaggle.com/code/garvitofficial/catching-fraudulent-job-postings)
- Data: [EMSCAD, Real / Fake Job Posting Prediction](https://www.kaggle.com/datasets/shivamb/real-or-fake-fake-jobposting-prediction), 17,880 postings, 866 labelled fraudulent

## Limits

- **Templates leak across the split.** Scam campaigns reuse wording and EMSCAD holds postings from
  the same campaign, so a stratified split flatters the score for a genuinely new campaign.
  Grouping by company or template would give a harsher and truer number.
- **It leans on the employer fields.** Missing company profile and logo dominate the signal: 67.8%
  of fraudulent ads have no profile against 16.0% of legitimate ones, and among the 14,572 ads that
  do carry a profile the fraud rate falls to 1.9%. That is a real pattern in this corpus and a field
  a scammer can fill in.
- **Salary is the reverse of the folk wisdom.** 74.2% of fraudulent ads omit the salary range against
  84.5% of legitimate ones, so "no salary shown" is not evidence of a scam here and the model does
  not treat it as one.
- **It is 2012-2014 Workable ads.** 59.6% of the corpus is US and 84.3% of all frauds are
  US-located; India has four fraudulent ads in total. Nothing here is validated on Indian or
  European postings, or on any language but English.
- **It reads text, not intent.** A careful scam written in clean prose scores low. The structured
  signals are the defence, and they are the fields a scammer can fake.
- **The threshold is a policy choice.** 0.480 was chosen on the validation split. An inbox that
  cannot afford false positives should move it up and accept fewer catches.
- **The two paths are not bit-identical.** The browser runs a separate, smaller export of the
  pipeline; `app.py` runs a refit whose structured block is a different set of fields, and it fills
  the categorical fields as missing when a posting arrives as pasted text. On the four case studies
  the page and the API score 0.996 vs 0.975, 0.0001 vs 0.0003, 0.542 vs 0.286 and 0.039 vs 0.130, so
  one of them changes band between the two. Run against the same held-out split, the browser export
  scores PR-AUC 0.956 with 109 TP, 4 FP and 21 FN at the 0.480 cut-off, against the recorded 0.954
  and 108 / 6 / 22: it reproduces the published row to within two postings.

## Team and licence

Garvit Bhardwaj ([@GarvitOfficial](https://github.com/GarvitOfficial)) and Sonali Duvesh. Built for
ML Build Challenge 4, December 2026. MIT licensed.

The dataset is EMSCAD, under its own terms on Kaggle.
