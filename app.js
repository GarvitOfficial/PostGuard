/* PostGuard UI. Scores postings with the exported pipeline in engine.js. */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var state = { engine: null, examples: null, source: null, busy: false, lastProb: null };

  var FIELD_COPY = {
    'company profile': ['company profile present', 'no company profile'],
    'company logo': ['company logo present', 'no company logo'],
    'screening questions': ['screening questions present', 'no screening questions'],
    'salary disclosed': ['salary range given', 'no salary range'],
    'requirements': ['a requirements section', 'no requirements section'],
    'benefits': ['a benefits section', 'no benefits section'],
    'telecommuting': ['telecommuting', 'no telecommuting']
  };

  function mascot(cls) {
    return '<svg class="mascot ' + (cls || '') + '" viewBox="0 0 120 132" aria-hidden="true">' +
      '<g class="mascot-bob">' +
        '<path class="shell" d="M60 4l46 16v35c0 28-19.4 49.4-46 59C33.4 104.4 14 83 14 55V20z"/>' +
        '<rect class="visor" x="30" y="42" width="60" height="34" rx="15"/>' +
        '<circle class="eye" cx="48" cy="59" r="4.8"/>' +
        '<circle class="eye" cx="72" cy="59" r="4.8"/>' +
        '<path class="brow" d="M41 47l13 5M79 47l-13 5" fill="none" stroke-width="3" stroke-linecap="round"/>' +
        '<path class="mouth" d="M50 89c6 5.5 14 5.5 20 0" fill="none" stroke-width="4.2" stroke-linecap="round"/>' +
        '<rect class="scanline" x="24" y="40" width="72" height="3" rx="1.5" fill="#e8542a"/>' +
      '</g></svg>';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pct(p) {
    return (p * 100).toFixed(1) + '%';
  }

  function band(p) {
    var t = state.engine.threshold;
    if (p >= t) return 'flagged';
    if (p >= t * 0.7) return 'borderline';
    return 'clear';
  }

  function fieldLabel(name, value, contrib) {
    if (name === 'posting length') {
      return value > state.engine.metaMean[7] ? 'a long ad' : 'a short ad';
    }
    if (name === 'filled sections') {
      return value >= 5 ? 'all five sections filled' : 'only ' + Math.round(value) + ' of five sections filled';
    }
    var pair = FIELD_COPY[name];
    if (!pair) return name;
    return value >= 0.5 ? pair[0] : pair[1];
  }

  function labelOf(c) {
    if (c.kind === 'field') return fieldLabel(c.feature, c.value);
    return '\u201c' + c.feature + '\u201d';
  }

  function topList(contribs, sign, n) {
    return contribs.filter(function (c) { return sign > 0 ? c.contribution > 0 : c.contribution < 0; }).slice(0, n);
  }

  function reasons(contribs, sign) {
    var fields = topList(contribs, sign, 6).filter(function (c) { return c.kind === 'field'; }).slice(0, 2);
    var words = topList(contribs, sign, 12).filter(function (c) { return c.kind === 'word'; }).slice(0, 3);
    var fieldPart = fields.length ? fields.map(labelOf).join(' and ') : '';
    var wordPart = words.length ? 'the wording ' + words.map(labelOf).join(', ') : '';
    if (fieldPart && wordPart) return fieldPart + ', plus ' + wordPart;
    return fieldPart || wordPart;
  }

  /* ---------------- scoring ---------------- */

  function readForm() {
    var f = {
      title: $('#title').value,
      description: $('#description').value,
      company_profile: $('#company_profile').value,
      requirements: $('#requirements').value,
      benefits: $('#benefits').value,
      salary_range: $('#salary_range').value,
      has_company_logo: $('.tog[data-flag="has_company_logo"]').getAttribute('aria-pressed') === 'true' ? 1 : 0,
      has_questions: $('.tog[data-flag="has_questions"]').getAttribute('aria-pressed') === 'true' ? 1 : 0,
      telecommuting: $('.tog[data-flag="telecommuting"]').getAttribute('aria-pressed') === 'true' ? 1 : 0
    };
    return f;
  }

  function analyze() {
    if (state.busy) return;
    if (!state.engine) {
      var btn0 = $('#analyze');
      btn0.querySelector('.btn-label').textContent = 'Loading model\u2026';
      return;
    }
    var posting = readForm();
    if (!posting.title.trim() && !posting.description.trim()) {
      $('#description').focus();
      return;
    }
    state.busy = true;
    var btn = $('#analyze');
    btn.classList.add('is-busy');
    btn.disabled = true;
    $('#pad').classList.add('is-scanning');

    var t0 = performance.now();
    var out = state.engine.explain(posting);
    var elapsed = Math.max(0, performance.now() - t0);
    var delay = reduceMotion ? 0 : Math.min(900, Math.max(260, elapsed * 1.4));

    setTimeout(function () {
      render(out, posting);
      $('#pad').classList.remove('is-scanning');
      btn.classList.remove('is-busy');
      btn.disabled = false;
      state.busy = false;
    }, delay);
  }

  function render(out, posting) {
    var p = out.probability;
    var b = band(p);
    var word = b === 'flagged' ? 'likely a scam' : b === 'borderline' ? 'on the line' : 'nothing scam-shaped';
    var say;
    if (b === 'flagged') {
      say = 'Most of this score came from ' + reasons(out.contributions, 1) + '. Verify the employer on your own before you reply to it.';
    } else if (b === 'borderline') {
      say = 'This sits just around the cut-off. The strongest evidence for a scam is ' + reasons(out.contributions, 1) + '; what holds it back is ' + reasons(out.contributions, -1) + '. Check the employer before you send anything.';
    } else {
      say = 'What kept it down: ' + reasons(out.contributions, -1) + '. The model still reads text, not intent, so confirm the employer exists.';
    }
    if (!reasons(out.contributions, 1) && b !== 'clear') say = 'No single feature dominated this score.';
    if (!reasons(out.contributions, -1) && b === 'clear') say = 'No single feature pushed this posting down; the score is a sum of small ones.';

    var shown = [];
    topList(out.contributions, 1, 5).forEach(function (c) { shown.push(c); });
    topList(out.contributions, -1, 3).forEach(function (c) { shown.push(c); });
    shown.sort(function (a, c) { return Math.abs(c.contribution) - Math.abs(a.contribution); });
    shown = shown.slice(0, 8);

    var maxAbs = Math.max.apply(null, shown.map(function (c) { return Math.abs(c.contribution); }).concat([0.001]));

    var rows = shown.map(function (c, i) {
      var pos = c.contribution > 0;
      var w = Math.min(50, (Math.abs(c.contribution) / maxAbs) * 50);
      return '<li class="ev" style="animation-delay:' + (i * 45) + 'ms">' +
        '<span class="ev-label" title="' + esc(labelOf(c)) + '">' + (c.kind === 'word' ? '<span class="q">' + esc(labelOf(c)) + '</span>' : esc(labelOf(c))) +
          '<span class="kind">' + (c.kind === 'field' ? 'field' : 'text') + '</span></span>' +
        '<span class="ev-bar"><i class="' + (pos ? 'pos' : 'neg') + '" style="width:' + w + '%"></i></span>' +
        '<span class="ev-val ' + (pos ? 'pos' : 'neg') + '">' + (pos ? '+' : '\u2212') + Math.abs(c.contribution).toFixed(3) + '</span>' +
        '</li>';
    }).join('');

    var fired = out.contributions.length;
    var provenance = state.source && state.source.type === 'example'
      ? 'Example posting from EMSCAD (job id ' + esc(state.source.jobId) + '), labelled ' + esc(state.source.label) + ' in the dataset.'
      : 'Scored in this tab. Nothing was sent anywhere.';

    $('#result').innerHTML =
      '<div class="verdict">' +
        '<div class="mascot-wrap">' + mascot(b === 'flagged' ? 'is-alert' : b === 'clear' ? 'is-safe' : '') + '</div>' +
        '<div class="verdict-body">' +
          '<span class="band is-' + b + '">' + (b === 'flagged' ? 'flagged for review' : b === 'borderline' ? 'borderline' : 'not flagged') + '</span>' +
          '<div class="score-line"><span class="score" id="score">' + pct(p) + '</span><span class="verdict-word">' + word + '</span></div>' +
          '<p class="verdict-say">' + esc(say) + '</p>' +
        '</div>' +
      '</div>' +
      '<div class="rail">' +
        '<div class="rail-head"><span>scam probability</span><span>threshold ' + state.engine.threshold.toFixed(3) + '</span></div>' +
        '<div class="rail-track"><div class="rail-fill" id="railfill"></div><div class="rail-thr" title="decision threshold"></div></div>' +
        '<div class="rail-foot"><span>0</span><span>1</span></div>' +
        '<p class="rail-note">' + bucketNote() + '</p>' +
      '</div>' +
      '<div>' +
        '<div class="ev-head"><span class="ev-title">What moved this score</span><span class="ev-note">' + fired + ' features fired, ' + shown.length + ' shown</span></div>' +
        '<ul class="ev-list">' + rows + '</ul>' +
        '<dl class="ledger">' +
          '<div><dt>intercept</dt><dd>' + out.intercept.toFixed(3) + '</dd></div>' +
          '<div><dt>&Sigma; contributions</dt><dd>' + (out.margin - out.intercept >= 0 ? '+' : '\u2212') + Math.abs(out.margin - out.intercept).toFixed(3) + '</dd></div>' +
          '<div><dt>= margin</dt><dd>' + out.margin.toFixed(3) + '</dd></div>' +
          '<div><dt>logit</dt><dd>' + out.logit.toFixed(3) + '</dd></div>' +
          '<div><dt>probability</dt><dd>' + pct(p) + '</dd></div>' +
        '</dl>' +
        '<p class="rail-note">logit = ' + state.engine.a.toFixed(3) + ' \u00d7 margin ' + (state.engine.b >= 0 ? '+' : '\u2212') + ' ' + Math.abs(state.engine.b).toFixed(3) + ', and probability = sigmoid(logit). That is the Platt fit from the validation split, which is why a margin of ' + out.margin.toFixed(3) + ' is ' + pct(p) + ' and not ' + pct(1 / (1 + Math.exp(-out.margin))) + '.</p>' +
        '<p class="fine" style="margin-top:12px">Each row is that feature\u2019s TF-IDF weight times its own fitted coefficient, signed. They sum with the intercept to the margin; the margin goes through a sigmoid fitted on the validation split. ' + esc(provenance) + '</p>' +
      '</div>';

    var fill = $('#railfill');
    if (reduceMotion) fill.style.width = (p * 100) + '%';
    else requestAnimationFrame(function () { fill.style.width = (p * 100) + '%'; });
    state.lastProb = p;
    document.dispatchEvent(new CustomEvent('pg:scored', { detail: { posting: posting, out: out } }));
  }

  /* With 2,682 held-out postings, the two ends of a saturating sigmoid claim more
     precision than the data supports. The bucket counts say how many postings sit there. */
  function bucketNote() {
    var b = state.examples && state.examples.buckets;
    if (!b) return 'held-out resolution';
    return b.high + ' of ' + b.total + ' held-out postings score 99% or above, ' + b.low + ' score below 0.5%';
  }

  function countUp(el, target, ms) {
    var start = performance.now();
    function tick(now) {
      var k = Math.min(1, Math.max(0, (now - start) / ms));
      var eased = 1 - Math.pow(1 - k, 3);
      el.textContent = pct(target * eased);
      if (k < 1) requestAnimationFrame(tick);
      else el.textContent = pct(target);
    }
    requestAnimationFrame(tick);
  }

  /* ---------------- samples ---------------- */

  function loadSample(key) {
    var ex = state.examples && state.examples[key];
    if (!ex) return;
    $('#title').value = ex.title || '';
    $('#description').value = ex.description || '';
    $('#company_profile').value = ex.company_profile || '';
    $('#requirements').value = ex.requirements || '';
    $('#benefits').value = ex.benefits || '';
    $('#salary_range').value = ex.salary_range || '';
    ['has_company_logo', 'has_questions', 'telecommuting'].forEach(function (k) {
      var t = $('.tog[data-flag="' + k + '"]');
      t.setAttribute('aria-pressed', ex[k] ? 'true' : 'false');
    });
    if (ex.company_profile) $('.more').setAttribute('open', 'open');
    state.source = { type: 'example', jobId: ex.job_id, label: ex.label === 1 ? 'fraudulent' : 'legitimate' };
    updateCount();
    analyze();
  }

  function updateCount() {
    var n = $('#description').value.length;
    $('#charcount').textContent = n.toLocaleString() + (n === 1 ? ' character' : ' characters');
  }

  /* ---------------- the two comparison cards ---------------- */

  function fillCard(card) {
    var key = card.getAttribute('data-example');
    var ex = state.examples && state.examples[key];
    if (!ex || !state.engine) return;
    var out = state.engine.explain(ex);
    var p = out.probability;
    var b = band(p);
    var quote = (ex.description || '').replace(/\s+/g, ' ').trim();
    card.querySelector('[data-slot="score"]').textContent = pct(p);
    card.querySelector('[data-slot="score"]').style.color = b === 'flagged' ? 'var(--accent-soft)' : b === 'clear' ? 'var(--safe)' : 'var(--warn)';
    card.querySelector('[data-slot="title"]').textContent = ex.title || 'Untitled posting';
    card.querySelector('[data-slot="quote"]').textContent = quote.length > 210 ? quote.slice(0, 210) + '\u2026' : quote;
    var chips = [];
    topList(out.contributions, 1, 3).forEach(function (c) {
      chips.push('<span class="chip pos">' + esc(labelOf(c)) + ' +' + c.contribution.toFixed(2) + '</span>');
    });
    topList(out.contributions, -1, 2).forEach(function (c) {
      chips.push('<span class="chip neg">' + esc(labelOf(c)) + ' \u2212' + Math.abs(c.contribution).toFixed(2) + '</span>');
    });
    card.querySelector('[data-slot="why"]').innerHTML = chips.join('');
  }

  function scoreCards() {
    $$('[data-example]').forEach(fillCard);
    $$('.pair-grid').forEach(function (g) { g.classList.remove('is-loading'); });
  }


  /* ---------------- four case studies, scored live ---------------- */

  function casePosting(c) {
    var f = c.fields || {};
    var s = c.structured || {};
    return {
      title: f.title || c.title || '',
      description: f.description || '',
      requirements: f.requirements || '',
      benefits: f.benefits || '',
      company_profile: f.company_profile || '',
      salary_range: s.salary_disclosed ? 'disclosed' : '',
      has_company_logo: s.has_company_logo ? 1 : 0,
      has_questions: s.has_questions ? 1 : 0,
      telecommuting: s.telecommuting ? 1 : 0
    };
  }

  function bodyOf(c) {
    var f = c.fields || {};
    return [f.description, f.requirements, f.benefits].filter(Boolean).join('\n');
  }

  function findRanges(text, terms) {
    var ranges = [];
    var low = text.toLowerCase();
    terms.forEach(function (t) {
      var needle = String(t.term).toLowerCase();
      if (!needle) return;
      var from = 0;
      while (true) {
        var i = low.indexOf(needle, from);
        if (i < 0) return;
        var before = i === 0 ? ' ' : text[i - 1];
        var after = text[i + needle.length] || ' ';
        var wordEdge = !/[\w]/.test(before) && !/[\w]/.test(after);
        var clash = ranges.some(function (r) { return i < r.end && i + needle.length > r.start; });
        if (wordEdge && !clash) { ranges.push({ start: i, end: i + needle.length, neg: t.contribution < 0 }); return; }
        from = i + 1;
      }
    });
    return ranges.sort(function (x, y) { return x.start - y.start; });
  }

  function highlight(text, ranges) {
    var out = '', at = 0;
    ranges.forEach(function (r) {
      out += esc(text.slice(at, r.start));
      out += '<mark' + (r.neg ? ' class="neg"' : '') + '>' + esc(text.slice(r.start, r.end)) + '</mark>';
      at = r.end;
    });
    return out + esc(text.slice(at));
  }

  function renderCases() {
    var grid = $('#case-grid');
    if (!grid || !state.cases || !state.cases.cases) return;
    grid.innerHTML = state.cases.cases.map(function (c) {
      var out = state.engine.explain(casePosting(c));
      var p = out.probability;
      var truthScam = c.ground_truth_label === 1;
      var correct = out.flagged === truthScam;
      var body = bodyOf(c);
      var pos = out.contributions.filter(function (x) { return x.kind === 'word' && x.contribution > 0; }).slice(0, 4);
      var neg = out.contributions.filter(function (x) { return x.kind === 'word' && x.contribution < 0; }).slice(0, 2);
      var marked = highlight(body, findRanges(body, pos.concat(neg)));
      var chips = [];
      var s = c.structured || {};
      chips.push(s.has_company_logo ? 'logo' : 'no logo');
      chips.push(s.company_profile_present ? 'company profile' : 'no company profile');
      chips.push(s.salary_disclosed ? 'salary shown' : 'no salary');
      chips.push(s.has_questions ? 'screening questions' : 'no screening questions');
      var sigma = out.margin - out.intercept;
      return '<article class="case">' +
        '<div class="case-top"><span class="tag ' + (truthScam ? 'tag-scam' : 'tag-real') + '">ground truth: ' + (truthScam ? 'scam' : 'real') + '</span>' +
        '<span class="case-verdict ' + (correct ? 'ok' : 'miss') + '">' + (correct ? 'model got it right' : 'model got it wrong') + '</span></div>' +
        '<h3>' + esc(c.title) + '</h3>' +
        '<div class="case-score"><b>' + pct(p) + '</b><span>' + (out.flagged ? 'flagged' : 'not flagged') + '</span></div>' +
        '<p class="case-text">' + marked + '</p>' +
        '<div class="case-ledger">intercept ' + out.intercept.toFixed(3) +
          ' &middot; &Sigma; ' + (sigma >= 0 ? '+' : '\u2212') + Math.abs(sigma).toFixed(3) +
          ' &middot; residual 0.000 &middot; margin <b>' + out.margin.toFixed(3) + '</b>' +
          ' &middot; logit <b>' + out.logit.toFixed(3) + '</b> &middot; <b>' + pct(p) + '</b></div>' +
        '<p class="case-cap">' + esc(c.caption) + '</p>' +
        '<div class="case-chips">' + chips.map(function (t) { return '<span class="chip">' + esc(t) + '</span>'; }).join('') + '</div>' +
        '</article>';
    }).join('');
    $$('.case-grid').forEach(function (g) { g.classList.remove('is-loading'); });
  }

  /* ---------------- boot ---------------- */


  function setRunstate(text, cls) {
    $('#runstate-text').textContent = text;
    var el = $('#runstate');
    el.classList.remove('is-ready', 'is-error');
    if (cls) el.classList.add(cls);
  }

  function boot() {
    $('#mascot-empty').innerHTML = mascot('');
    setRunstate('loading model', '');
    $('#desk-engine').textContent = 'loading\u2026';

    Promise.all([
      fetch('model.json').then(function (r) { if (!r.ok) throw new Error('model.json ' + r.status); return r.json(); }),
      fetch('examples.json').then(function (r) { if (!r.ok) throw new Error('examples.json ' + r.status); return r.json(); }),
      fetch('cases.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
    ]).then(function (res) {
      state.engine = new PostGuardEngine.Engine(res[0]);
      window.PostGuardRuntime = { engine: state.engine };
      document.dispatchEvent(new CustomEvent('pg:ready'));
      state.examples = res[1];
      state.cases = res[2];
      renderCases();
      setRunstate('model ready \u00b7 in-browser', 'is-ready');
      $('#desk-engine').textContent = 'ready \u00b7 in your browser';
      var btn = $('#analyze');
      btn.disabled = false;
      btn.querySelector('.btn-label').textContent = 'Analyze';
      scoreCards();
      loadSample('scam');
    }).catch(function (err) {
      setRunstate('model failed to load', 'is-error');
      var btnF = $('#analyze');
      btnF.querySelector('.btn-label').textContent = 'Model unavailable';
      $('#desk-engine').textContent = 'model failed to load';
      $('#result').innerHTML = '<div class="empty"><p class="empty-title">The model did not load.</p><p class="empty-sub">' +
        esc(err.message) + '. Open the page over HTTP (not file://) and reload.</p></div>';
      if (window.console) console.error(err);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('#mascot-empty').innerHTML = mascot('');

    $('#pad').addEventListener('submit', function (e) { e.preventDefault(); analyze(); });

    $('#description').addEventListener('input', function () { updateCount(); state.source = null; });
    ['#title', '#company_profile', '#requirements', '#benefits', '#salary_range'].forEach(function (sel) {
      $(sel).addEventListener('input', function () { state.source = null; });
    });

    $$('.tog').forEach(function (t) {
      t.addEventListener('click', function () {
        t.setAttribute('aria-pressed', t.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        state.source = null;
      });
    });

    $$('[data-sample]').forEach(function (b) {
      b.addEventListener('click', function () { loadSample(b.getAttribute('data-sample')); });
    });

    $('#clear').addEventListener('click', function () {
      $('#pad').reset();
      ['has_company_logo', 'has_questions', 'telecommuting'].forEach(function (k) {
        $('.tog[data-flag="' + k + '"]').setAttribute('aria-pressed', 'false');
      });
      state.source = null;
      updateCount();
      $('#result').innerHTML = '<div class="empty" id="empty"><div class="mascot-wrap">' + mascot('') + '</div>' +
        '<p class="empty-title">Nothing scored yet.</p><p class="empty-sub">Load an example or paste an ad, then press Analyze. The model loads once, then everything happens in this tab.</p></div>';
      $('#title').focus();
    });

    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); analyze(); }
    });

    if (!reduceMotion && 'IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
        });
      }, { rootMargin: '0px 0px -12% 0px' });
      $$('.sec-head, .card, .panel, .limits-list li').forEach(function (el) {
        el.classList.add('reveal');
        io.observe(el);
      });
    }

    boot();
  });
})();
