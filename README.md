# PostGuard

A job posting scam detector, measured honestly.

PostGuard scores a pasted job posting and returns a scam probability, a risk band and the exact
phrases that pushed the score up. The model combines TF-IDF word and character n-grams with
structured signals (company logo, company profile, salary disclosed, telecommuting, screening
questions, posting length, blank fields) into a class-balanced, calibrated LinearSVC.

**Held-out results** (2,682 postings, 130 fraudulent, scored once): PR-AUC 0.955, precision 0.947,
recall 0.831, catching 108 of 130 scams while flagging 6 real postings.

- Project page: https://garvitofficial.github.io/PostGuard/
- Notebook: https://www.kaggle.com/code/garvitofficial/catching-fraudulent-job-postings
- Dataset: https://www.kaggle.com/datasets/shivamb/real-or-fake-fake-jobposting-prediction

The demo itself is a FastAPI service with one HTML page, loading the joblib artifact the notebook
saves. It is not hosted: the model is a Python service, not a browser app. The project page shows
the demo as it ran and the full results table.

Team: Garvit Bhardwaj (@garvitofficial), Sonali Duvesh (@syntaxerrorincoding).
