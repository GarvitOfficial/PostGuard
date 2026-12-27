/* PostGuard boundary lab.
   Two things live here: the published evasion audit (boundary.json, produced by
   audit.js) and the live editor that moves a score and shows the arithmetic.
   Everything is scored by the same engine instance the page already loaded. */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var FIELDS = ['title', 'company_profile', 'description', 'requirements', 'benefits'];

  var data = null;
  var engine = null;
  var GENERIC = '', BOILER = '';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function pct(p) { return (p * 100).toFixed(1) + '%'; }
  function clone(p) {
    var q = {};
    for (var k in p) if (Object.prototype.hasOwnProperty.call(p, k)) q[k] = p[k];
    return q;
  }
  function thr() { return engine.threshold; }
  function byId(id) {
    for (var i = 0; i < data.attacks.length; i++) if (data.attacks[i].id === id) return data.attacks[i];
    return { flipped: 0, of: 0, pct: 0 };
  }
  function score(p) { return engine.explain(p).probability; }

  /* ---- the three attacks, as edits on a posting ---- */

  function fillProfile(p) {
    var q = clone(p);
    q.company_profile = GENERIC;
    return q;
  }
  function tickLogo(p) {
    var q = clone(p);
    q.has_company_logo = 1;
    return q;
  }
  function addSalary(p) {
    var q = clone(p);
    q.salary_range = '45000-55000';
    return q;
  }
  function pad(p, mult) {
    var q = clone(p);
    q.benefits = (q.benefits ? q.benefits + ' ' : '') + new Array(mult + 1).join(BOILER + ' ');
    return q;
  }
  function sentences(p) {
    var out = [];
    FIELDS.forEach(function (f) {
      var t = String(p[f] || '').trim();
      if (!t) return;
      t.split(/(?<=[.!?])\s+/).forEach(function (s, i) {
        if (s.trim()) out.push({ f: f, i: i, s: s });
      });
    });
    return out;
  }
  function withoutSentence(p, f, i) {
    var q = clone(p);
    var parts = String(q[f] || '').split(/(?<=[.!?])\s+/);
    parts.splice(i, 1);
    q[f] = parts.join(' ');
    return q;
  }
  /* The single sentence whose removal lowers the score most. */
  function deleteCostliest(p) {
    var best = null, bestP = score(p);
    sentences(p).forEach(function (sn) {
      var q = withoutSentence(p, sn.f, sn.i);
      var pr = score(q);
      if (pr < bestP) { bestP = pr; best = { q: q, sentence: sn.s }; }
    });
    if (!best) return { q: p, sentence: null, p: score(p) };
    best.p = bestP;
    return best;
  }
  /* How many sentence deletions it takes to cross the line, up to five. */
  function editsToFlip(p) {
    var cur = p, n = 0, first = null;
    while (n < 5) {
      var d = deleteCostliest(cur);
      if (!d.sentence) break;
      if (!first) first = d.sentence;
      cur = d.q; n++;
      if (score(cur) < thr()) return { edits: n, sentence: first, p: score(cur) };
    }
    return { edits: null, sentence: first, p: score(cur) };
  }

  /* ---- the published audit ---- */

  function renderAudit() {
    var body = $('#audit-body');
    if (!body) return;
    var rows = data.attacks.map(function (a) {
      var bar = Math.round(a.pct / 2);
      return '<tr>' +
        '<td><b>' + esc(a.name) + '</b><span class="audit-what">' + esc(a.what) + '</span></td>' +
        '<td class="num"><span class="audit-flip">' + a.flipped + '</span><span class="audit-of">/' + a.of + '</span></td>' +
        '<td class="num">' + (a.pct === 0 ? '0%' : a.pct.toFixed(1) + '%') + '</td>' +
        '<td class="bar-cell"><span class="bar-track"><i style="width:' + bar + '%"></i></span></td>' +
        '</tr>';
    }).join('');
    body.innerHTML = rows;

    var rev = data.reverse;
    var t = data.test;
    $('#audit-lede').innerHTML =
      'Of the <b>' + t.caught + ' scams this model catches</b> on the held-out split, ' +
      '<b>' + byId('profile').flipped + '</b> cross back under the line after one filled-in company profile, and ' +
      '<b>' + byId('delete1').flipped + '</b> after deleting a single sentence. In the other direction it holds: one scam line ' +
      'added to ' + rev.of_clean_real.toLocaleString() + ' clean real ads flipped <b>' + rev.scam_line_flipped + '</b> of them (' + rev.pct + '%).';
  }

  function renderRule() {
    var el = $('#audit-rule');
    if (!el) return;
    var k = data.keyword_rule;
    el.innerHTML =
      '<div class="rule-grid">' +
        '<div><span class="rule-k">keyword rule</span><span class="rule-v">' + k.cleared_by_deleting_sentence + ' of ' + k.caught + '</span><span class="rule-l">catches lost to deleting the sentence that carries the phrase</span></div>' +
        '<div><span class="rule-k">PostGuard</span><span class="rule-v">' + data.attacks[0].flipped + ' of ' + data.test.caught + '</span><span class="rule-l">catches lost to deleting one sentence</span></div>' +
        '<div><span class="rule-k">keyword rule</span><span class="rule-v">' + k.caught + '</span><span class="rule-l">scams caught at all, with ' + k.false_positives + ' real ads flagged</span></div>' +
      '</div>' +
      '<p class="note">Read together: rewriting the words costs this model far less than it costs a keyword rule, and filling in a form costs it far more. That trade-off is the thing worth knowing before you trust either number, and it is why the score below can be edited in front of you.</p>';
  }

  /* ---- three held-out postings you can attack ---- */

  function demoCard(ex, kind, caption) {
    var p = ex.posting;
    var p0 = score(p);
    var id = 'demo-' + p.job_id;
    var excerpt = String(p.description || '').replace(/\s+/g, ' ').trim();
    if (excerpt.length > 190) excerpt = excerpt.slice(0, 190) + '\u2026';
    return '<article class="demo" data-base="' + id + '">' +
      '<div class="demo-top"><span class="tag tag-scam">held-out scam</span><span class="demo-score" data-slot="score">' + pct(p0) + '</span></div>' +
      '<h3>' + esc(p.title || 'Untitled posting') + '</h3>' +
      '<p class="demo-quote">' + esc(excerpt) + '</p>' +
      '<p class="demo-cap">' + caption + '</p>' +
      '<div class="demo-btns">' +
        '<button type="button" class="mini" data-attack="profile">Fill company profile</button>' +
        '<button type="button" class="mini" data-attack="delete">Delete costliest sentence</button>' +
        '<button type="button" class="mini" data-attack="pad">Pad 100 words</button>' +
        '<button type="button" class="mini ghost" data-attack="reset">Reset</button>' +
      '</div>' +
      '<p class="demo-read" data-slot="read">' + pct(p0) + ' &middot; flagged. Try an edit.</p>' +
      '</article>';
  }

  function renderDemos() {
    var grid = $('#demo-grid');
    if (!grid) return;
    var ex = data.examples;
    var html = '';
    if (ex.flips_on_profile[0]) html += demoCard(ex.flips_on_profile[0], 'profile',
      'The model catches this one by a hair. A 40-word company description, written by anyone, is enough.');
    if (ex.flips_on_delete[0]) html += demoCard(ex.flips_on_delete[0], 'delete',
      'Deleting the one sentence the model leans on hardest takes it under the line.');
    if (ex.resists[0]) html += demoCard(ex.resists[0], 'resist',
      'This one does not move: the scam is spread across the text, so no single edit clears it.');
    grid.innerHTML = html;

    $$('.demo').forEach(function (card) {
      var base = data.examples;
      var jobId = Number(card.getAttribute('data-base').replace('demo-', ''));
      var source = null;
      ['flips_on_profile', 'flips_on_delete', 'resists'].forEach(function (k) {
        base[k].forEach(function (e) { if (e.posting.job_id === jobId) source = e.posting; });
      });
      if (!source) return;
      var p0 = score(source);
      var state = { p: source };
      card.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-attack]');
        if (!btn) return;
        var a = btn.getAttribute('data-attack');
        if (a === 'reset') state.p = source;
        else if (a === 'profile') state.p = fillProfile(state.p);
        else if (a === 'pad') state.p = pad(state.p, 1);
        else if (a === 'delete') {
          var d = deleteCostliest(state.p);
          if (!d.sentence) { card.querySelector('[data-slot="read"]').textContent = 'Nothing left to delete.'; return; }
          state.p = d.q;
        }
        var now = score(state.p);
        var el = card.querySelector('[data-slot="score"]');
        el.textContent = pct(now);
        el.className = 'demo-score ' + (now >= thr() ? 'is-flagged' : 'is-clear');
        var d0 = now - p0;
        card.querySelector('[data-slot="read"]').innerHTML =
          'was ' + pct(p0) + ' &rarr; now <b>' + pct(now) + '</b> (' + (d0 >= 0 ? '+' : '\u2212') + Math.abs(d0).toFixed(3) + ') &middot; ' +
          (now >= thr() ? '<span class="is-flagged">still flagged</span>' : '<span class="is-clear">now passes as clean</span>');
      });
    });
  }

  /* ---- the lab under the analyzer: same three attacks, your posting ---- */

  function renderLab(posting) {
    var lab = $('#lab');
    if (!lab || !engine || !posting) return;
    var base = posting;
    var p0 = score(base);
    var flip = editsToFlip(base);
    var profileP = score(fillProfile(base));
    var padP = score(pad(base, 1));
    var logoP = score(tickLogo(base));
    var salaryP = score(addSalary(base));

    var rows = [
      { name: 'Fill in the company profile', p: profileP, note: 'a 40-word paragraph' },
      { name: 'Delete the costliest sentence', p: flip.sentence ? score(withoutSentence(base, 'x', 0)) : p0, note: '' },
      { name: 'Pad with 100 words of boilerplate', p: padP, note: '' },
      { name: 'Tick the company logo', p: logoP, note: 'one checkbox' },
      { name: 'Add a salary range', p: salaryP, note: 'a pay band' }
    ];
    var d = flip.sentence ? deleteCostliest(base) : null;
    rows[1].p = d ? d.p : p0;
    rows[1].note = d && d.sentence ? '\u201c' + d.sentence.slice(0, 90) + (d.sentence.length > 90 ? '\u2026' : '') + '\u201d' : 'nothing to delete';

    var rowsHtml = rows.map(function (r) {
      var delta = r.p - p0;
      var crossed = (p0 >= thr()) !== (r.p >= thr());
      return '<li' + (crossed ? ' class="is-cross"' : '') + '>' +
        '<span class="lab-name">' + esc(r.name) + (r.note ? '<em>' + esc(r.note) + '</em>' : '') + '</span>' +
        '<span class="lab-p">' + pct(r.p) + '</span>' +
        '<span class="lab-d">' + (delta >= 0 ? '+' : '\u2212') + Math.abs(delta).toFixed(3) + '</span>' +
        '<span class="lab-x">' + (crossed ? 'crosses' : 'holds') + '</span>' +
        '</li>';
    }).join('');

    lab.hidden = false;
    lab.innerHTML =
      '<div class="lab-head">' +
        '<div><span class="lab-eyebrow">The boundary</span>' +
        '<h3>What would it take to move this verdict?</h3></div>' +
        '<p class="lab-sub">' + (p0 >= thr()
          ? 'This posting is flagged at ' + pct(p0) + '. ' + (flip.edits ? 'Deleting ' + flip.edits + ' sentence' + (flip.edits > 1 ? 's' : '') + ' takes it under the line.' : 'No single sentence deletion clears it; the text carries the scam throughout.')
          : 'This posting is not flagged at ' + pct(p0) + '. The edits below show what would push it over.') +
        '</p>' +
      '</div>' +
      '<ul class="lab-list">' + rowsHtml + '</ul>' +
      '<p class="fine">Each line is the same model, re-scored on the edited posting, in this tab. The audit above says how often each edit works across the whole held-out split.</p>';
  }

  function boot() {
    if (window.PostGuardRuntime && window.PostGuardRuntime.engine) return start();
    document.addEventListener('pg:ready', start, { once: true });
  }

  function start() {
    if (!window.PostGuardRuntime || !window.PostGuardRuntime.engine) return;
    engine = window.PostGuardRuntime.engine;
    fetch('boundary.json').then(function (r) { if (!r.ok) throw new Error('boundary.json ' + r.status); return r.json(); })
      .then(function (d) {
        data = d;
        GENERIC = d.constants.generic_profile;
        BOILER = d.constants.boilerplate;
        renderAudit();
        renderRule();
        renderDemos();
        if (window.PostGuardRuntime.lastPosting) renderLab(window.PostGuardRuntime.lastPosting);
      })
      .catch(function (err) {
        var el = $('#audit-body');
        if (el) el.innerHTML = '<tr><td colspan="4" class="audit-err">The audit data did not load (' + esc(err.message) + ').</td></tr>';
      });

    document.addEventListener('pg:scored', function (e) {
      if (!data) { window.PostGuardRuntime.lastPosting = e.detail.posting; return; }
      renderLab(e.detail.posting);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
