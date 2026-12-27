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
    if (!state.engine || state.busy) return;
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
          '<div class="score-line"><span class="score" id="score">' + (reduceMotion ? pct(p) : '0.0%') + '</span><span class="verdict-word">' + word + '</span></div>' +
          '<p class="verdict-say">' + esc(say) + '</p>' +
        '</div>' +
      '</div>' +
      '<div class="rail">' +
        '<div class="rail-head"><span>scam probability</span><span>threshold ' + state.engine.threshold.toFixed(3) + '</span></div>' +
        '<div class="rail-track"><div class="rail-fill" id="railfill"></div><div class="rail-thr" title="decision threshold"></div></div>' +
        '<div class="rail-foot"><span>0</span><span>' + bucketNote() + '</span><span>1</span></div>' +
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
        '<p class="fine" style="margin-top:12px">Each row is that feature\u2019s TF-IDF weight times its own fitted coefficient, signed. They sum with the intercept to the margin; the margin goes through a sigmoid fitted on the validation split. ' + esc(provenance) + '</p>' +
      '</div>';

    var fill = $('#railfill');
    var scoreEl = $('#score');
    if (reduceMotion) {
      fill.style.width = (p * 100) + '%';
    } else {
      requestAnimationFrame(function () {
        fill.style.width = (p * 100) + '%';
      });
      countUp(scoreEl, p, 620);
    }
    state.lastProb = p;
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
      fetch('examples.json').then(function (r) { if (!r.ok) throw new Error('examples.json ' + r.status); return r.json(); })
    ]).then(function (res) {
      state.engine = new PostGuardEngine.Engine(res[0]);
      state.examples = res[1];
      setRunstate('model ready \u00b7 in-browser', 'is-ready');
      $('#desk-engine').textContent = 'ready \u00b7 in your browser';
      scoreCards();
      loadSample('scam');
    }).catch(function (err) {
      setRunstate('model failed to load', 'is-error');
      $('#desk-engine').textContent = 'model failed to load';
      $('#result').innerHTML = '<div class="empty"><p class="empty-title">The model did not load.</p><p class="empty-sub">' +
        esc(err.message) + '. Open the page over HTTP (not file://) and reload.</p></div>';
      if (window.console) console.error(err);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('#mascot-empty').innerHTML = mascot('');

    $('#pad').addEventListener('submit', function (e) { e.preventDefault(); analyze(); });

    $('#description').addEventListener('input', updateCount);

    $$('.tog').forEach(function (t) {
      t.addEventListener('click', function () {
        t.setAttribute('aria-pressed', t.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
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
