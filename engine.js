/* PostGuard inference engine.
   Runs the exported linear pipeline (word 1-2 gram TF-IDF, char_wb 3-4 gram TF-IDF,
   structured signals) and its Platt calibration. No network, no dependencies.
   This is a reduced export: the browser runs one sigmoid over the averaged margin,
   while the Python path in the repo runs the full fitted pipeline, so scores near
   the decision line can differ between the two. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PostGuardEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var WORD_RE = /[\p{L}\p{N}_]{2,}/gu;

  function stripAccents(s) {
    return s.normalize('NFKD').replace(/\p{Mn}/gu, '');
  }

  function b64ToF32(b64) {
    var bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    var n = bin.length;
    var bytes = new Uint8Array(n);
    for (var i = 0; i < n; i++) bytes[i] = bin.charCodeAt(i);
    return new Float32Array(bytes.buffer, 0, n / 4);
  }

  function wordFeatures(text) {
    var toks = stripAccents(String(text).toLowerCase()).match(WORD_RE) || [];
    var out = new Array(toks.length);
    for (var i = 0; i < toks.length; i++) out[i] = toks[i];
    for (var j = 0; j + 1 < toks.length; j++) out.push(toks[j] + ' ' + toks[j + 1]);
    return out;
  }

  function charFeatures(text) {
    var t = String(text).toLowerCase().replace(/\s\s+/g, ' ');
    var words = t.split(/\s+/);
    var out = [];
    for (var wi = 0; wi < words.length; wi++) {
      var w = words[wi];
      if (!w) continue;
      var p = ' ' + w + ' ';
      var len = p.length;
      for (var n = 3; n <= 4; n++) {
        var offset = 0;
        out.push(p.slice(0, n));
        while (offset + n < len) { offset++; out.push(p.slice(offset, offset + n)); }
        if (offset === 0) break;
      }
    }
    return out;
  }

  function counts(list) {
    var m = new Map();
    for (var i = 0; i < list.length; i++) {
      var k = list[i];
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }

  function Engine(model) {
    this.threshold = model.threshold;
    this.a = model.calibration.a;
    this.b = model.calibration.b;
    this.intercept = model.intercept;
    this.metaNames = model.meta.names;
    this.metaMean = model.meta.mean;
    this.metaScale = model.meta.scale;
    this.metaCoef = model.meta.coef;

    this.blocks = ['word', 'char'].map(function (key) {
      var blk = model[key];
      var toks = blk.tokens.split('\n');
      var idx = new Map();
      for (var i = 0; i < toks.length; i++) idx.set(toks[i], i);
      return { key: key, idx: idx, idf: b64ToF32(blk.idf), coef: b64ToF32(blk.coef) };
    }, this);
  }

  Engine.prototype.textOf = function (posting) {
    return [posting.title, posting.company_profile, posting.description,
            posting.requirements, posting.benefits].join(' \n ');
  };

  Engine.prototype.metaVector = function (posting) {
    var p = posting;
    var filled = 0;
    ['title', 'company_profile', 'description', 'requirements', 'benefits'].forEach(function (c) {
      if (String(p[c] || '').trim()) filled++;
    });
    var words = String(p.description || '').trim().split(/\s+/).filter(Boolean).length;
    return [
      p.telecommuting ? 1 : 0,
      p.has_company_logo ? 1 : 0,
      p.has_questions ? 1 : 0,
      String(p.salary_range || '').trim() ? 1 : 0,
      String(p.company_profile || '').trim() ? 1 : 0,
      String(p.requirements || '').trim() ? 1 : 0,
      String(p.benefits || '').trim() ? 1 : 0,
      Math.log1p(words),
      filled
    ];
  };

  /* Returns margin, calibrated probability, every feature contribution, and the ledger sum. */
  Engine.prototype.explain = function (posting) {
    var text = this.textOf(posting);
    var lists = { word: wordFeatures(text), char: charFeatures(text) };
    var contribs = [];
    var margin = this.intercept;
    var self = this;

    this.blocks.forEach(function (blk) {
      var c = counts(lists[blk.key]);
      var vals = [];
      var norm2 = 0;
      c.forEach(function (tf, tok) {
        var i = blk.idx.get(tok);
        if (i === undefined) return;
        var w = (1 + Math.log(tf)) * blk.idf[i];
        if (!w) return;
        norm2 += w * w;
        vals.push([tok, i, w]);
      });
      if (!norm2) return;
      var norm = Math.sqrt(norm2);
      for (var k = 0; k < vals.length; k++) {
        var v = vals[k][2] / norm;
        var coef = blk.coef[vals[k][1]];
        var contrib = v * coef;
        if (contrib === 0) continue;
        margin += contrib;
        contribs.push({ feature: vals[k][0], kind: blk.key, tfidf: v, coef: coef, contribution: contrib });
      }
    });

    var meta = this.metaVector(posting);
    for (var i = 0; i < meta.length; i++) {
      var z = (meta[i] - this.metaMean[i]) / this.metaScale[i];
      var mc = z * this.metaCoef[i];
      margin += mc;
      contribs.push({ feature: this.metaNames[i], kind: 'field', value: meta[i], contribution: mc });
    }

    var logit = this.a * margin + this.b;
    var prob = 1 / (1 + Math.exp(-logit));
    contribs.sort(function (x, y) { return Math.abs(y.contribution) - Math.abs(x.contribution); });

    var ledger = 0;
    for (var j = 0; j < contribs.length; j++) ledger += contribs[j].contribution;

    return {
      margin: margin,
      logit: logit,
      probability: prob,
      flagged: prob >= this.threshold,
      contributions: contribs,
      ledger: ledger,
      intercept: this.intercept
    };
  };

  Engine.prototype.score = function (posting) {
    var r = this.explain(posting);
    return { probability: r.probability, margin: r.margin, flagged: r.flagged };
  };

  return { Engine: Engine, wordFeatures: wordFeatures, charFeatures: charFeatures };
});
