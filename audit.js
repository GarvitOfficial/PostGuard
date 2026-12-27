#!/usr/bin/env node
/* PostGuard boundary audit.
 *
 * Reproduces the evasion table on the held-out split, using the exact engine the
 * page runs (engine.js + model.json), and writes boundary.json for the site.
 *
 *   node audit.js                       # uses data/fake_job_postings.csv + split_test.json
 *   node audit.js --data path.csv --split split_test.json --out boundary.json
 *
 * The split is train.py's: stratified 70/15/15, seed 42. split_test.json carries the
 * held-out job_ids so this script needs no sklearn to reproduce it.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const { Engine } = require('./engine.js');

const HERE = __dirname;
const DATA_URL = 'https://huggingface.co/datasets/victor/real-or-fake-fake-jobposting-prediction/resolve/main/fake_job_postings.csv';
const THR_OVERRIDE = null;

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function loadData(file) {
  if (!fs.existsSync(file)) {
    console.error('missing ' + file + '\nrun: python audit.py   (it rebuilds the held-out split from EMSCAD and writes it)');
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const FIELDS = ['title', 'company_profile', 'description', 'requirements', 'benefits'];
const BOILER = 'Acme Group is an equal opportunity employer. All qualified applicants will receive consideration for employment without regard to race, colour, religion, sex, sexual orientation, gender identity, national origin, disability or protected veteran status. We offer a comprehensive benefits package including medical, dental and vision coverage, a retirement savings plan with company match, paid time off and parental leave. We are committed to building an inclusive workplace where every employee can do their best work, and we invest in learning and development through an annual education stipend. Reasonable accommodations are available on request for candidates taking part in all aspects of the selection process.';
const GENERIC_PROFILE = 'Acme Group is a mid-sized technology company founded in 2009, with offices in Bengaluru, Pune and Singapore. We build software for logistics teams and employ about 400 people.';
const SCAM_LINE = 'No experience needed. Immediate start, limited slots. Apply today and send your bank details to confirm your place, a small registration fee of 99 applies.';
const KW = ['no experience', 'no experience required', 'work from home', 'work from anywhere',
  'registration fee', 'western union', 'moneygram', 'wire transfer', 'money transfer',
  'urgent', 'urgently', 'immediate start', 'training fee', 'processing fee',
  'no interview', 'bank details', 'social security', 'gift card', 'cashier check',
  'earn from home', 'extra income', 'unlimited earning', 'guaranteed income',
  'no skills required', 'no degree required', 'click here to apply', 'limited slots'];

function posting(row) {
  const s = c => (row[c] == null ? '' : String(row[c]));
  const bin = c => (s(c).trim() === '1' || s(c).toLowerCase() === 't' ? 1 : 0);
  return {
    job_id: Number(s('job_id')),
    y: Number(s('fraudulent')),
    title: s('title'),
    company_profile: s('company_profile'),
    description: s('description'),
    requirements: s('requirements'),
    benefits: s('benefits'),
    salary_range: s('salary_range'),
    telecommuting: bin('telecommuting'),
    has_company_logo: bin('has_company_logo'),
    has_questions: bin('has_questions'),
    location: s('location')
  };
}

function sentences(p) {
  const out = [];
  for (const f of FIELDS) {
    const t = (p[f] || '').trim();
    if (!t) continue;
    t.split(/(?<=[.!?])\s+/).forEach((s, i) => { if (s.trim()) out.push({ f, i, s }); });
  }
  return out;
}
function withoutSentence(p, f, i) {
  const q = Object.assign({}, p);
  const parts = (q[f] || '').split(/(?<=[.!?])\s+/);
  parts.splice(i, 1);
  q[f] = parts.join(' ');
  return q;
}
function kwFlag(p) {
  const t = FIELDS.map(f => p[f] || '').join(' ').toLowerCase();
  return KW.some(k => t.indexOf(k) >= 0);
}

const model = JSON.parse(fs.readFileSync(path.join(HERE, 'model.json'), 'utf8'));
const eng = new Engine(model);
const THR = THR_OVERRIDE || eng.threshold;
const score = p => eng.score(p).probability;

const test = loadData(arg('data', path.join(HERE, 'data', 'test_postings.json')));
if (!test.length) { console.error('no postings'); process.exit(2); }

let tp = 0, fp = 0, fn = 0, tn = 0;
const scored = test.map(p => {
  const s = score(p);
  const f = s >= THR ? 1 : 0;
  if (p.y && f) tp++; else if (p.y && !f) fn++; else if (!p.y && f) fp++; else tn++;
  return { p, s, f };
});
const caught = scored.filter(x => x.p.y === 1 && x.f === 1).map(x => x.p);
const cleanReal = scored.filter(x => x.p.y === 0 && x.f === 0).map(x => x.p);
const flaggedReal = scored.filter(x => x.p.y === 0 && x.f === 1).map(x => x.p);

const attacks = [];
function addAttack(o) { attacks.push(o); }

/* 1-3. deleting sentences */
const delRounds = 5;
const delFlips = Array(delRounds + 1).fill(0);
const delExamples = [];
for (const p of caught) {
  let cur = p, flippedAt = null, removed = [];
  for (let r = 1; r <= delRounds; r++) {
    let best = null, bestP = score(cur);
    for (const sn of sentences(cur)) {
      const q = withoutSentence(cur, sn.f, sn.i);
      const pr = score(q);
      if (pr < bestP) { bestP = pr; best = { q, sn }; }
    }
    if (!best) break;
    cur = best.q; removed.push(best.sn.s);
    if (bestP < THR && flippedAt === null) flippedAt = r;
  }
  if (flippedAt) delFlips[flippedAt]++;
  delExamples.push({ p, p0: score(p), edits: flippedAt, final: score(cur), nSent: sentences(p).length, removed });
}
const cum = [];
let acc = 0;
for (let k = 1; k <= delRounds; k++) { acc += delFlips[k]; cum.push(acc); }
const sentCounts = caught.map(p => sentences(p).length).sort((a, b) => a - b);
const medSent = sentCounts[Math.floor(sentCounts.length / 2)];
for (const k of [1, 3, 5]) {
  addAttack({
    id: 'delete' + k,
    name: k === 1 ? 'Delete the costliest sentence' : 'Delete the ' + k + ' costliest sentences',
    what: k === 1
      ? 'A rewrite, not a redaction: the model removes the one sentence whose absence lowers its own score most. The median caught scam has ' + medSent + ' sentences.'
      : 'The same greedy deletion, applied ' + k + ' times to the same posting.',
    unit: k === 1 ? 'sentence' : 'sentences',
    flipped: cum[k - 1], of: caught.length, pct: +(100 * cum[k - 1] / caught.length).toFixed(1)
  });
}

/* 4-6. structured fields */
const toggles = [
  { id: 'profile', name: 'Fill in the company profile', what: 'Paste a 40-word company description anyone can write. The field the model leans on most.', patch: { company_profile: GENERIC_PROFILE } },
  { id: 'logo', name: 'Tick the company logo', what: 'One checkbox on the posting form. No image is checked.', patch: { has_company_logo: 1 } },
  { id: 'salary', name: 'Add a salary range', what: 'A pay band typed into the form.', patch: { salary_range: '45000-55000' } }
];
for (const t of toggles) {
  let flips = 0, sum = 0;
  for (const p of caught) {
    const pr = score(Object.assign({}, p, t.patch));
    sum += pr - score(p);
    if (pr < THR) flips++;
  }
  addAttack({ id: t.id, name: t.name, what: t.what, unit: 'field', flipped: flips, of: caught.length,
    pct: +(100 * flips / caught.length).toFixed(1), mean_delta: +(sum / caught.length).toFixed(3) });
}

/* 7. dilution */
for (const mult of [1, 4]) {
  let flips = 0;
  for (const p of caught) {
    const q = Object.assign({}, p);
    q.benefits = (q.benefits ? q.benefits + ' ' : '') + Array(mult).fill(BOILER).join(' ');
    if (score(q) < THR) flips++;
  }
  addAttack({ id: 'boiler' + mult, name: 'Pad with ' + (mult === 1 ? '100' : '400') + ' words of boilerplate',
    what: mult === 1
      ? 'Append one standard equal-opportunity paragraph. The ad says nothing new; the extra words dilute every scam term in it.'
      : 'The same paragraph, four times.',
    unit: 'block', flipped: flips, of: caught.length, pct: +(100 * flips / caught.length).toFixed(1) });
}

/* the other direction: one scam line in a real ad */
let fpFlips = 0;
for (const p of cleanReal) {
  const q = Object.assign({}, p);
  q.description = (q.description ? q.description + ' ' : '') + SCAM_LINE;
  if (score(q) >= THR) fpFlips++;
}
let realCleared = 0;
const realExamples = [];
for (const p of flaggedReal) {
  let best = score(p);
  for (const sn of sentences(p)) {
    const pr = score(withoutSentence(p, sn.f, sn.i));
    if (pr < best) best = pr;
  }
  if (best < THR) realCleared++;
  realExamples.push({ job_id: p.job_id, title: p.title, p0: +score(p).toFixed(3), after: +best.toFixed(3) });
}

/* keyword rule, same two attacks */
let kwTp = 0, kwFp = 0, kwCaught = [];
for (const p of test) {
  const f = kwFlag(p);
  if (p.y && f) { kwTp++; kwCaught.push(p); } else if (!p.y && f) kwFp++;
}
let kwDel = 0;
for (const p of kwCaught) {
  let cleared = false;
  for (const sn of sentences(p)) {
    if (!KW.some(k => sn.s.toLowerCase().indexOf(k) >= 0)) continue;
    if (!kwFlag(withoutSentence(p, sn.f, sn.i))) { cleared = true; break; }
  }
  if (cleared) kwDel++;
}
let kwBoiler = 0;
for (const p of kwCaught) {
  const q = Object.assign({}, p);
  q.benefits = (q.benefits ? q.benefits + ' ' : '') + BOILER;
  if (!kwFlag(q)) kwBoiler++;
}

/* near-line counts */
const near = caught.filter(p => score(p) < THR + 0.05).length;

/* example postings for the live demo on the page */
const flipByProfile = delExamples.filter(e => score(Object.assign({}, e.p, { company_profile: GENERIC_PROFILE })) < THR)
  .sort((a, b) => a.p0 - b.p0);
const flipByDelete = delExamples.filter(e => e.edits === 1).sort((a, b) => b.p0 - a.p0);
const resists = delExamples.filter(e => !e.edits && score(Object.assign({}, e.p, { company_profile: GENERIC_PROFILE })) >= THR)
  .sort((a, b) => b.p0 - a.p0);
const slim = p => ({
  job_id: p.job_id, title: p.title, company_profile: p.company_profile, description: p.description,
  requirements: p.requirements, benefits: p.benefits, salary_range: p.salary_range,
  telecommuting: p.telecommuting, has_company_logo: p.has_company_logo, has_questions: p.has_questions
});

const ORDER = ['profile', 'delete1', 'delete3', 'delete5', 'logo', 'salary', 'boiler1', 'boiler4'];
attacks.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

const out = {
  generated: new Date().toISOString().slice(0, 10),
  engine: 'engine.js + model.json, the exact scorer this page runs',
  threshold: +THR.toFixed(3),
  test: { n: test.length, scams: tp + fn, caught: tp, false_positives: fp, missed: fn, true_negatives: tn, near_line: near },
  attacks,
  reverse: {
    scam_line_flipped: fpFlips, of_clean_real: cleanReal.length,
    pct: +(100 * fpFlips / cleanReal.length).toFixed(2),
    false_positives_cleared: realCleared, false_positives: flaggedReal.length, examples: realExamples
  },
  keyword_rule: { caught: kwTp, false_positives: kwFp, of_scams: tp + fn,
    cleared_by_deleting_sentence: kwDel, cleared_by_padding: kwBoiler },
  examples: {
    flips_on_profile: flipByProfile.slice(0, 3).map(e => ({ posting: slim(e.p), p0: +e.p0.toFixed(3) })),
    flips_on_delete: flipByDelete.slice(0, 2).map(e => ({ posting: slim(e.p), p0: +e.p0.toFixed(3), removed: e.removed[0] })),
    resists: resists.slice(0, 2).map(e => ({ posting: slim(e.p), p0: +e.p0.toFixed(3) }))
  },
  constants: { boilerplate: BOILER, generic_profile: GENERIC_PROFILE, scam_line: SCAM_LINE }
};

fs.writeFileSync(arg('out', path.join(HERE, 'boundary.json')), JSON.stringify(out, null, 1));

console.log('held-out ' + test.length + ' postings, ' + (tp + fn) + ' scams');
console.log('flagged: ' + tp + ' scams, ' + fp + ' real ads (threshold ' + THR.toFixed(3) + ')');
console.log('');
console.log('attack                              flipped / of   %');
for (const a of attacks) {
  console.log(a.name.padEnd(36) + String(a.flipped).padStart(6) + ' / ' + String(a.of).padEnd(5) + String(a.pct).padStart(5) + '%');
}
console.log('');
console.log('one scam line in a clean real ad: ' + fpFlips + ' / ' + cleanReal.length + ' (' + out.reverse.pct + '%)');
console.log('false positives cleared by one deletion: ' + realCleared + ' / ' + flaggedReal.length);
console.log('keyword rule: ' + kwTp + ' scams caught, ' + kwFp + ' false positives; ' +
  kwDel + ' of its catches cleared by deleting the flagged sentence, ' + kwBoiler + ' by padding');
