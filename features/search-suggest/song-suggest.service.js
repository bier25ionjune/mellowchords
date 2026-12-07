/* ==============================================================================
 * Mellow Chords — Fast Background Song Title Prediction Engine
 * Zero-Build Vanilla ES6+ Classic Browser Script (IIFE)
 * Features:
 *   - Off-main-thread Web Worker indexing & scoring (with automatic fallback)
 *   - Thai tone/diacritic-flexible normalization + compact & multi-token search
 *   - Kedmanee <-> QWERTY wrong-keyboard-layout detector & auto-suggestion
 *   - Bounded Damerau-Levenshtein fuzzy & ordered subsequence matching
 *   - 4-Tier progressive sources: Local Book/History -> Supabase Warmup/Query
 *     -> Built-in Popular Stage Catalog -> Apple iTunes Search API (country=th)
 *   - AbortController + Sequence Token + LRU Cache for zero race conditions
 * Exposes: window.MellowSongSuggestService
 * ============================================================================== */
(function (root) {
  'use strict';

  var DB_WARMUP_CACHE_KEY = 'mellowchords.suggest.dbWarmup.v1';
  var DB_WARMUP_TTL_MS = 10 * 60 * 1000; // 10 minutes
  var ONLINE_CACHE_KEY = 'mellowchords.suggest.online.v1';
  var ONLINE_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
  var MAX_LRU_ENTRIES = 80;

  // ============================================================================
  // Pure Self-Contained Core Engine Factory
  // Serialized via .toString() into an inline Blob Web Worker so main-thread
  // and worker run the exact same zero-dependency analyzer code.
  // ============================================================================
  function createSuggestCore() {
    var EN_TO_TH_MAP = {
      '1': 'ๅ', '2': '/', '3': '-', '4': 'ภ', '5': 'ถ', '6': 'ุ', '7': 'ึ', '8': 'ค', '9': 'ต', '0': 'จ', '-': 'ข', '=': 'ช',
      'q': 'ๆ', 'w': 'ไ', 'e': 'ำ', 'r': 'พ', 't': 'ะ', 'y': 'ั', 'u': 'ี', 'i': 'ร', 'o': 'น', 'p': 'ย', '[': 'บ', ']': 'ล',
      'a': 'ฟ', 's': 'ห', 'd': 'ก', 'f': 'ด', 'g': 'เ', 'h': '้', 'j': '่', 'k': 'า', 'l': 'ส', ';': 'ว', "'": 'ง',
      'z': 'ผ', 'x': 'ป', 'c': 'แ', 'v': 'อ', 'b': 'ิ', 'n': 'ื', 'm': 'ท', ',': 'ม', '.': 'ใ', '/': 'ฝ',
      '!': '+', '@': '๑', '#': '๒', '$': '๓', '%': '๔', '^': 'ู', '&': '฿', '*': '๕', '(': '๖', ')': '๗', '_': '๘', '+': '๙',
      'Q': '๐', 'W': '"', 'E': 'ฎ', 'R': 'ฑ', 'T': 'ธ', 'Y': 'ํ', 'U': '๊', 'I': 'ณ', 'O': 'ฯ', 'P': 'ญ', '{': 'ฐ', '}': ',',
      'A': 'ฤ', 'S': 'ฆ', 'D': 'ฏ', 'F': 'โ', 'G': 'ฌ', 'H': '็', 'J': '๋', 'K': 'ษ', 'L': 'ศ', ':': 'ซ', '"': '.',
      'Z': '(', 'X': ')', 'C': 'ฉ', 'V': 'ฮ', 'B': 'ฺ', 'N': '์', 'M': '?', '<': 'ฒ', '>': 'ฬ', '?': 'ฦ'
    };

    var TH_TO_EN_MAP = {};
    var mapKeys = Object.keys(EN_TO_TH_MAP);
    for (var mi = 0; mi < mapKeys.length; mi++) {
      var ek = mapKeys[mi];
      var tv = EN_TO_TH_MAP[ek];
      if (!TH_TO_EN_MAP[tv]) TH_TO_EN_MAP[tv] = ek;
    }

    var SOURCE_PRIORITY = {
      book: 5,
      db: 4,
      online: 3,
      catalog: 2,
      history: 1
    };

    var SOURCE_SCORE_BOOST = {
      book: 38,
      db: 26,
      history: 16,
      online: 12,
      catalog: 8
    };

    function normalizeText(str) {
      var s = String(str || '');
      if (typeof s.normalize === 'function') s = s.normalize('NFC');
      return s
        .replace(/\u0E4D\u0E32/g, '\u0E33') // ํา -> ำ
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    }

    // Strip Thai tone marks & silent markers (่ ้ ๊ ๋ ์ ็)
    function stripThaiTones(str) {
      return normalizeText(str).replace(/[\u0E47-\u0E4E]/g, '');
    }

    // Strip spaces & common punctuation for compact matching
    function compactText(str) {
      return stripThaiTones(str).replace(/[\s\-_'".,()[\]/&!?]+/g, '');
    }

    function hasThai(str) {
      return /[\u0E00-\u0E7F]/.test(str);
    }

    function isLikelyAsciiKeyboard(str) {
      return /^[\x21-\x7E\s]+$/.test(str) && !hasThai(str);
    }

    function convertEnToTh(str) {
      var out = '';
      var convertedCount = 0;
      for (var i = 0; i < str.length; i++) {
        var ch = str[i];
        if (ch === ' ') {
          out += ' ';
        } else if (EN_TO_TH_MAP[ch]) {
          out += EN_TO_TH_MAP[ch];
          convertedCount++;
        } else {
          out += ch;
        }
      }
      return convertedCount >= 2 ? normalizeText(out) : '';
    }

    function convertThToEn(str) {
      var out = '';
      var convertedCount = 0;
      for (var i = 0; i < str.length; i++) {
        var ch = str[i];
        if (ch === ' ') {
          out += ' ';
        } else if (TH_TO_EN_MAP[ch]) {
          out += TH_TO_EN_MAP[ch];
          convertedCount++;
        } else {
          out += ch;
        }
      }
      return convertedCount >= 2 ? normalizeText(out) : '';
    }

    // Fast bounded Damerau-Levenshtein distance (returns maxDist+1 if exceeded)
    function boundedEditDistance(a, b, maxDist) {
      var la = a.length;
      var lb = b.length;
      if (Math.abs(la - lb) > maxDist) return maxDist + 1;
      if (la === 0) return lb <= maxDist ? lb : maxDist + 1;
      if (lb === 0) return la <= maxDist ? la : maxDist + 1;

      var prev2 = new Array(lb + 1);
      var prev1 = new Array(lb + 1);
      var curr = new Array(lb + 1);

      for (var j = 0; j <= lb; j++) prev1[j] = j;

      for (var i = 1; i <= la; i++) {
        curr[0] = i;
        var rowMin = curr[0];
        var ca = a.charCodeAt(i - 1);
        for (var k = 1; k <= lb; k++) {
          var cost = ca === b.charCodeAt(k - 1) ? 0 : 1;
          var del = prev1[k] + 1;
          var ins = curr[k - 1] + 1;
          var sub = prev1[k - 1] + cost;
          var val = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
          if (i > 1 && k > 1 && ca === b.charCodeAt(k - 2) && a.charCodeAt(i - 2) === b.charCodeAt(k - 1)) {
            var trans = prev2[k - 2] + 1;
            if (trans < val) val = trans;
          }
          curr[k] = val;
          if (val < rowMin) rowMin = val;
        }
        if (rowMin > maxDist) return maxDist + 1;
        var tmp = prev2;
        prev2 = prev1;
        prev1 = curr;
        curr = tmp;
      }
      return prev1[lb];
    }

    // Ordered subsequence tightness score (returns 0 if not a subsequence)
    function subsequenceScore(query, target) {
      var ql = query.length;
      var tl = target.length;
      if (ql < 2 || ql > tl) return 0;
      var qi = 0;
      var firstPos = -1;
      var lastPos = -1;
      var contiguous = 0;
      var prevIdx = -2;
      for (var ti = 0; ti < tl && qi < ql; ti++) {
        if (target.charCodeAt(ti) === query.charCodeAt(qi)) {
          if (firstPos === -1) firstPos = ti;
          if (ti === prevIdx + 1) contiguous++;
          prevIdx = ti;
          lastPos = ti;
          qi++;
        }
      }
      if (qi !== ql) return 0;
      var span = lastPos - firstPos + 1;
      var density = ql / span;
      var startBonus = firstPos === 0 ? 12 : (firstPos <= 2 ? 6 : 0);
      return Math.round(36 + density * 24 + contiguous * 2 + startBonus);
    }

    function makeDedupeKey(title, artist) {
      var t = compactText(title);
      var a = compactText(artist);
      return t + '||' + a;
    }

    function prepareEntry(raw) {
      var title = String(raw.title || '').trim();
      if (!title) return null;
      var artist = String(raw.artist || '').trim();
      var titleNorm = normalizeText(title);
      var artistNorm = normalizeText(artist);
      var titleNoTone = stripThaiTones(title);
      var artistNoTone = stripThaiTones(artist);
      var fullNorm = artistNorm ? (titleNorm + ' ' + artistNorm) : titleNorm;
      var fullNoTone = artistNoTone ? (titleNoTone + ' ' + artistNoTone) : titleNoTone;
      var titleCompact = compactText(title);
      var fullCompact = compactText(fullNorm);
      var titleWords = titleNoTone.split(/[\s\-/()]+/).filter(Boolean);

      return {
        id: String(raw.id || (raw.source + ':' + titleNorm + ':' + artistNorm)),
        source: raw.source || 'catalog',
        title: title,
        artist: artist,
        key: raw.key || '',
        hitCount: Number(raw.hitCount || 0) || 0,
        recency: Number(raw.recency || 0) || 0,
        dedupeKey: makeDedupeKey(title, artist),
        titleKey: titleCompact,
        titleNorm: titleNorm,
        artistNorm: artistNorm,
        titleNoTone: titleNoTone,
        artistNoTone: artistNoTone,
        fullNorm: fullNorm,
        fullNoTone: fullNoTone,
        titleCompact: titleCompact,
        fullCompact: fullCompact,
        titleWords: titleWords,
        meta: raw.meta || null
      };
    }

    // Store per-bucket items so updating 'book' or 'online' is O(bucket) instead of full rebuild
    var buckets = {
      book: [],
      history: [],
      db: [],
      catalog: [],
      online: []
    };

    function setBucket(name, items) {
      if (!buckets[name]) buckets[name] = [];
      var out = [];
      var seen = {};
      for (var i = 0; i < (items || []).length; i++) {
        var entry = prepareEntry(items[i]);
        if (!entry) continue;
        if (seen[entry.dedupeKey]) continue;
        seen[entry.dedupeKey] = true;
        out.push(entry);
      }
      buckets[name] = out;
    }

    function mergeIntoBucket(name, items, maxLen) {
      if (!buckets[name]) buckets[name] = [];
      var map = {};
      var existing = buckets[name];
      for (var i = 0; i < existing.length; i++) {
        map[existing[i].dedupeKey] = existing[i];
      }
      for (var j = 0; j < (items || []).length; j++) {
        var entry = prepareEntry(items[j]);
        if (!entry) continue;
        var prev = map[entry.dedupeKey];
        if (!prev || entry.hitCount > prev.hitCount || (!prev.key && entry.key)) {
          map[entry.dedupeKey] = entry;
        }
      }
      var merged = Object.keys(map).map(function (k) { return map[k]; });
      if (maxLen && merged.length > maxLen) {
        merged.sort(function (a, b) { return (b.hitCount - a.hitCount) || (b.recency - a.recency); });
        merged = merged.slice(0, maxLen);
      }
      buckets[name] = merged;
    }

    function scoreEntryAgainstQuery(entry, qNorm, qNoTone, qCompact, qTokens, qTokensNoTone) {
      var score = 0;
      var matchType = '';

      // 1. Exact & Prefix matches (fastest & highest confidence)
      if (entry.titleNorm === qNorm) {
        score = 230;
        matchType = 'exact';
      } else if (entry.fullNorm === qNorm) {
        score = 210;
        matchType = 'exact';
      } else if (entry.titleNorm.indexOf(qNorm) === 0) {
        score = 165 - Math.min(20, entry.titleNorm.length - qNorm.length);
        matchType = 'prefix';
      } else if (entry.titleNoTone === qNoTone) {
        score = 195;
        matchType = 'exact-tone';
      } else if (entry.titleNoTone.indexOf(qNoTone) === 0) {
        score = 142 - Math.min(18, entry.titleNoTone.length - qNoTone.length);
        matchType = 'prefix-tone';
      } else if (entry.titleNorm.indexOf(qNorm) !== -1) {
        score = 122;
        matchType = 'substring';
      } else if (entry.titleNoTone.indexOf(qNoTone) !== -1) {
        score = 104;
        matchType = 'substring-tone';
      } else if (qCompact.length >= 2 && entry.titleCompact.indexOf(qCompact) === 0) {
        score = 115;
        matchType = 'compact-prefix';
      } else if (qCompact.length >= 2 && entry.titleCompact.indexOf(qCompact) !== -1) {
        score = 95;
        matchType = 'compact';
      } else if (entry.artistNorm && entry.artistNorm.indexOf(qNorm) === 0) {
        score = 86;
        matchType = 'artist-prefix';
      } else if (entry.artistNoTone && entry.artistNoTone.indexOf(qNoTone) === 0) {
        score = 76;
        matchType = 'artist-prefix';
      } else if (entry.artistNoTone && entry.artistNoTone.indexOf(qNoTone) !== -1) {
        score = 66;
        matchType = 'artist';
      } else if (qCompact.length >= 2 && entry.fullCompact.indexOf(qCompact) !== -1) {
        score = 82;
        matchType = 'full-compact';
      }

      // 2. Multi-token match across title + artist (e.g. "ก้อน ละ" or "ซม loso")
      if (score === 0 && qTokensNoTone.length > 1) {
        var allExactTokens = true;
        var allLooseTokens = true;
        for (var ti = 0; ti < qTokensNoTone.length; ti++) {
          if (entry.fullNorm.indexOf(qTokens[ti]) === -1) allExactTokens = false;
          if (entry.fullNoTone.indexOf(qTokensNoTone[ti]) === -1) {
            allLooseTokens = false;
            break;
          }
        }
        if (allExactTokens) {
          score = 106;
          matchType = 'tokens';
        } else if (allLooseTokens) {
          score = 88;
          matchType = 'tokens-tone';
        }
      }

      // 3. Ordered Subsequence match (for short/skipped-letter typing, len >= 2)
      if (score === 0 && qCompact.length >= 2 && qCompact.length <= 16) {
        var subTitle = subsequenceScore(qCompact, entry.titleCompact);
        if (subTitle >= 50) {
          score = subTitle;
          matchType = 'subseq';
        }
      }

      // 4. Bounded Fuzzy Typo Tolerance (Damerau-Levenshtein, len >= 3)
      if (score === 0 && qCompact.length >= 3) {
        var maxDist = qCompact.length >= 6 ? 2 : 1;
        // Compare against whole compact title or prefix of similar length
        var cmpLen = Math.min(entry.titleCompact.length, qCompact.length + maxDist);
        var titleSlice = entry.titleCompact.slice(0, cmpLen);
        var dist = boundedEditDistance(qCompact, titleSlice, maxDist);
        if (dist <= maxDist) {
          score = 78 - dist * 18;
          matchType = 'fuzzy';
        } else if (entry.titleWords.length > 1) {
          for (var wi = 0; wi < entry.titleWords.length; wi++) {
            var w = entry.titleWords[wi];
            if (Math.abs(w.length - qCompact.length) <= maxDist) {
              var wd = boundedEditDistance(qCompact, w, maxDist);
              if (wd <= maxDist) {
                score = 68 - wd * 16;
                matchType = 'fuzzy-word';
                break;
              }
            }
          }
        }
      }

      if (score <= 0) return null;

      // Apply source priority, hit popularity, and recency boosts
      var boost = SOURCE_SCORE_BOOST[entry.source] || 0;
      if (entry.hitCount > 0) {
        boost += Math.min(20, Math.round(Math.log(entry.hitCount + 1) * 4));
      }
      if (entry.source === 'history' && entry.recency > 0) {
        boost += Math.min(10, entry.recency);
      }

      return {
        entry: entry,
        score: score + boost,
        rawScore: score,
        matchType: matchType
      };
    }

    function runPass(rawQuery, limit) {
      var qNorm = normalizeText(rawQuery);
      var qNoTone = stripThaiTones(rawQuery);
      var qCompact = compactText(rawQuery);
      if (!qNorm) return [];

      var qTokens = qNorm.split(/\s+/).filter(Boolean);
      var qTokensNoTone = qNoTone.split(/\s+/).filter(Boolean);

      var bucketOrder = ['book', 'db', 'online', 'catalog', 'history'];
      var scored = [];

      for (var bi = 0; bi < bucketOrder.length; bi++) {
        var bName = bucketOrder[bi];
        var list = buckets[bName] || [];
        for (var i = 0; i < list.length; i++) {
          var res = scoreEntryAgainstQuery(list[i], qNorm, qNoTone, qCompact, qTokens, qTokensNoTone);
          if (res) scored.push(res);
        }
      }

      scored.sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        var pa = SOURCE_PRIORITY[a.entry.source] || 0;
        var pb = SOURCE_PRIORITY[b.entry.source] || 0;
        if (pb !== pa) return pb - pa;
        return a.entry.title.length - b.entry.title.length;
      });

      // Deduplicate: prefer book > db > online > catalog > history
      var byKey = Object.create(null);
      var byTitleOnly = Object.create(null);
      var deduped = [];

      for (var s = 0; s < scored.length; s++) {
        var item = scored[s];
        var e = item.entry;
        var dk = e.dedupeKey;
        var prio = SOURCE_PRIORITY[e.source] || 0;

        // Avoid duplicate history/empty-artist rows when an actual song with same title already exists
        if ((e.source === 'history' || !e.artist) && byTitleOnly[e.titleKey] !== undefined && byTitleOnly[e.titleKey] > prio) {
          continue;
        }
        if (byKey[dk] !== undefined) {
          // Keep higher priority source (replace if higher priority and close score)
          var existingIdx = byKey[dk];
          var existing = deduped[existingIdx];
          if (prio > (SOURCE_PRIORITY[existing.source] || 0)) {
            deduped[existingIdx] = formatOutput(item, rawQuery);
          }
          continue;
        }

        byKey[dk] = deduped.length;
        if (!byTitleOnly[e.titleKey] || prio > byTitleOnly[e.titleKey]) {
          byTitleOnly[e.titleKey] = prio;
        }
        deduped.push(formatOutput(item, rawQuery));
        if (deduped.length >= (limit || 12)) break;
      }

      return deduped;
    }

    function formatOutput(scoredItem, matchedQuery) {
      var e = scoredItem.entry;
      return {
        id: e.id,
        source: e.source,
        title: e.title,
        artist: e.artist,
        key: e.key,
        hitCount: e.hitCount,
        score: scoredItem.score,
        rawScore: scoredItem.rawScore,
        matchType: scoredItem.matchType,
        matchedQuery: matchedQuery,
        meta: e.meta
      };
    }

    function queryIndex(rawQuery, opts) {
      var limit = (opts && opts.limit) || 10;
      var q = String(rawQuery || '').trim();

      if (!q) {
        // Empty input: return recent history (up to 6) + top recent book songs (up to 4)
        var emptyOut = [];
        var hList = buckets.history || [];
        for (var hi = 0; hi < Math.min(6, hList.length); hi++) {
          emptyOut.push({
            id: hList[hi].id,
            source: 'history',
            title: hList[hi].title,
            artist: '',
            key: '',
            score: 100 - hi,
            rawScore: 100 - hi,
            matchType: 'recent',
            matchedQuery: '',
            meta: hList[hi].meta
          });
        }
        return {
          query: '',
          correctedQuery: '',
          correctionReason: '',
          items: emptyOut
        };
      }

      var primary = runPass(q, limit);
      var correctedQuery = '';
      var correctionReason = '';

      // Keyboard layout wrong-language detection (Kedmanee <-> QWERTY)
      // Run if primary results are empty or weak (top rawScore < 100)
      var topRaw = primary.length ? primary[0].rawScore : 0;
      if (q.length >= 2 && topRaw < 105) {
        var alt = '';
        if (isLikelyAsciiKeyboard(q)) {
          alt = convertEnToTh(q);
          if (alt && hasThai(alt)) {
            var altMatches = runPass(alt, limit);
            if (altMatches.length && altMatches[0].rawScore >= 80 && altMatches[0].rawScore > topRaw + 10) {
              correctedQuery = alt;
              correctionReason = 'keyboard-en-to-th';
              primary = altMatches;
            }
          }
        } else if (hasThai(q)) {
          alt = convertThToEn(q);
          if (alt && /^[a-z0-9\s'-]+$/.test(alt)) {
            var altEnMatches = runPass(alt, limit);
            if (altEnMatches.length && altEnMatches[0].rawScore >= 80 && altEnMatches[0].rawScore > topRaw + 10) {
              correctedQuery = alt;
              correctionReason = 'keyboard-th-to-en';
              primary = altEnMatches;
            }
          }
        }
      }

      return {
        query: q,
        correctedQuery: correctedQuery,
        correctionReason: correctionReason,
        items: primary
      };
    }

    return {
      normalizeText: normalizeText,
      stripThaiTones: stripThaiTones,
      compactText: compactText,
      convertEnToTh: convertEnToTh,
      convertThToEn: convertThToEn,
      boundedEditDistance: boundedEditDistance,
      setBucket: setBucket,
      mergeIntoBucket: mergeIntoBucket,
      queryIndex: queryIndex
    };
  }

  // ============================================================================
  // Inline Blob Web Worker Bridge (Zero extra network path, works in offline PWA)
  // ============================================================================
  function createWorkerBridge() {
    var worker = null;
    var fallbackCore = null;
    var seq = 0;
    var pending = new Map();

    var canUseWorker = (
      typeof Worker === 'function' &&
      typeof Blob === 'function' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    );

    if (canUseWorker) {
      try {
        var workerCode = [
          'var createSuggestCore = ' + createSuggestCore.toString() + ';',
          'var core = createSuggestCore();',
          'self.onmessage = function(ev) {',
          '  var msg = ev.data || {};',
          '  try {',
          '    if (msg.type === "SET_BUCKET") {',
          '      core.setBucket(msg.bucket, msg.items);',
          '      if (msg.reqId) self.postMessage({ reqId: msg.reqId, ok: true });',
          '    } else if (msg.type === "MERGE_BUCKET") {',
          '      core.mergeIntoBucket(msg.bucket, msg.items, msg.maxLen);',
          '      if (msg.reqId) self.postMessage({ reqId: msg.reqId, ok: true });',
          '    } else if (msg.type === "QUERY") {',
          '      var result = core.queryIndex(msg.query, msg.opts);',
          '      self.postMessage({ reqId: msg.reqId, ok: true, result: result });',
          '    }',
          '  } catch (err) {',
          '    if (msg.reqId) self.postMessage({ reqId: msg.reqId, ok: false, error: String(err && err.message || err) });',
          '  }',
          '};'
        ].join('\n');

        var blob = new Blob([workerCode], { type: 'application/javascript' });
        var blobUrl = URL.createObjectURL(blob);
        worker = new Worker(blobUrl);
        setTimeout(function () {
          try { URL.revokeObjectURL(blobUrl); } catch (_) {}
        }, 5000);

        worker.onmessage = function (ev) {
          var data = ev.data || {};
          if (!data.reqId || !pending.has(data.reqId)) return;
          var p = pending.get(data.reqId);
          pending.delete(data.reqId);
          if (data.ok) p.resolve(data.result);
          else p.reject(new Error(data.error || 'Worker query failed'));
        };

        worker.onerror = function () {
          // Gracefully degrade to in-process core on unexpected worker error
          try { worker.terminate(); } catch (_) {}
          worker = null;
          if (!fallbackCore) fallbackCore = createSuggestCore();
          pending.forEach(function (p) { p.reject(new Error('Worker degraded')); });
          pending.clear();
        };
      } catch (_) {
        worker = null;
      }
    }

    if (!worker) {
      fallbackCore = createSuggestCore();
    }

    return {
      isWorkerActive: function () { return Boolean(worker); },
      setBucket: function (bucket, items) {
        if (worker) {
          worker.postMessage({ type: 'SET_BUCKET', bucket: bucket, items: items });
        } else {
          fallbackCore.setBucket(bucket, items);
        }
      },
      mergeBucket: function (bucket, items, maxLen) {
        if (worker) {
          worker.postMessage({ type: 'MERGE_BUCKET', bucket: bucket, items: items, maxLen: maxLen || 0 });
        } else {
          fallbackCore.mergeIntoBucket(bucket, items, maxLen || 0);
        }
      },
      query: function (q, opts) {
        if (worker) {
          return new Promise(function (resolve, reject) {
            var reqId = ++seq;
            pending.set(reqId, { resolve: resolve, reject: reject });
            worker.postMessage({ type: 'QUERY', reqId: reqId, query: q, opts: opts || {} });
          });
        }
        return Promise.resolve(fallbackCore.queryIndex(q, opts || {}));
      },
      terminate: function () {
        if (worker) {
          try { worker.terminate(); } catch (_) {}
          worker = null;
        }
        pending.clear();
      }
    };
  }

  // ============================================================================
  // Helper: Clean noisy iTunes / streaming suffixes for clean chord searching
  // ============================================================================
  function cleanOnlineTitle(rawTitle) {
    var t = String(rawTitle || '').trim();
    if (!t) return '';
    t = t
      .replace(/\s*-\s*(?:Single|EP|Acoustic Version|Live Version|Radio Edit|Remastered.*)$/i, '')
      .replace(/\s*\((?:Remastered[^)]*|Official[^)]*|Audio[^)]*|Lyric[^)]*|From\s+["“][^)]*|OST[^)]*|Original Soundtrack[^)]*)\)/gi, '')
      .replace(/\s*\[(?:Official[^\]]*|Audio[^\]]*|Remastered[^\]]*)\]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    return t;
  }

  // ============================================================================
  // Service Factory
  // ============================================================================
  function createService(deps) {
    deps = deps || {};
    var getBook = typeof deps.getBook === 'function' ? deps.getBook : function () { return []; };
    var getHistory = typeof deps.getHistory === 'function' ? deps.getHistory : function () { return []; };
    var getSupabase = typeof deps.getSupabase === 'function' ? deps.getSupabase : function () { return null; };
    var isCloudActive = typeof deps.isCloudActive === 'function' ? deps.isCloudActive : function () { return false; };
    var extractChordtabsId = typeof deps.extractChordtabsId === 'function' ? deps.extractChordtabsId : function () { return ''; };

    var bridge = createWorkerBridge();
    var localCoreHelper = createSuggestCore(); // lightweight helper for keyboard-layout check in online fetcher
    var onlineLru = new Map();
    var dbQueryLru = new Map();
    var dbWarmedUp = false;
    var dbWarmupPromise = null;

    // Load built-in popular live-band catalog immediately into background Worker (~0ms offline)
    function initCatalogBucket() {
      var rawCatalog = (root.MellowSongSuggestCatalog && Array.isArray(root.MellowSongSuggestCatalog.songs))
        ? root.MellowSongSuggestCatalog.songs
        : [];
      var entries = rawCatalog.map(function (pair, idx) {
        return {
          id: 'cat-' + idx,
          source: 'catalog',
          title: pair[0],
          artist: pair[1] || '',
          key: '',
          hitCount: Math.max(1, 30 - Math.floor(idx / 15))
        };
      });
      bridge.setBucket('catalog', entries);
    }

    function refreshLocalIndex() {
      // 1. Local Songbook
      var book = [];
      try { book = getBook() || []; } catch (_) {}
      var bookItems = [];
      for (var i = 0; i < book.length; i++) {
        var s = book[i];
        if (!s || !s.title) continue;
        bookItems.push({
          id: String(s.id || ('book-' + i)),
          source: 'book',
          title: s.title,
          artist: s.artist || '',
          key: s.key || '',
          hitCount: s.fav ? 12 : 4,
          meta: {
            songId: s.id,
            hasImages: Boolean(s.images && s.images.length)
          }
        });
      }
      bridge.setBucket('book', bookItems);

      // 2. Search History
      var hist = [];
      try { hist = getHistory() || []; } catch (_) {}
      var histItems = [];
      for (var h = 0; h < hist.length; h++) {
        var term = String(hist[h] || '').trim();
        if (!term) continue;
        histItems.push({
          id: 'hist-' + h + '-' + term,
          source: 'history',
          title: term,
          artist: '',
          recency: Math.max(1, 15 - h),
          meta: { term: term }
        });
      }
      bridge.setBucket('history', histItems);
    }

    function hydrateCachedOnlineAndDb() {
      try {
        var rawDb = sessionStorage.getItem(DB_WARMUP_CACHE_KEY);
        if (rawDb) {
          var parsedDb = JSON.parse(rawDb);
          if (parsedDb && (Date.now() - parsedDb.ts < DB_WARMUP_TTL_MS) && Array.isArray(parsedDb.items)) {
            bridge.mergeBucket('db', parsedDb.items, 600);
            dbWarmedUp = true;
          }
        }
      } catch (_) {}

      try {
        var rawOn = sessionStorage.getItem(ONLINE_CACHE_KEY);
        if (rawOn) {
          var parsedOn = JSON.parse(rawOn);
          if (parsedOn && typeof parsedOn === 'object') {
            var now = Date.now();
            var allOnlineItems = [];
            Object.keys(parsedOn).forEach(function (k) {
              var slot = parsedOn[k];
              if (slot && (now - slot.ts < ONLINE_CACHE_TTL_MS) && Array.isArray(slot.items)) {
                onlineLru.set(k, slot.items);
                for (var i = 0; i < slot.items.length; i++) allOnlineItems.push(slot.items[i]);
              }
            });
            if (allOnlineItems.length) {
              bridge.mergeBucket('online', allOnlineItems, 250);
            }
          }
        }
      } catch (_) {}
    }

    function persistOnlineCache() {
      try {
        var obj = {};
        var count = 0;
        onlineLru.forEach(function (items, k) {
          if (count < 40) {
            obj[k] = { ts: Date.now(), items: items };
            count++;
          }
        });
        sessionStorage.setItem(ONLINE_CACHE_KEY, JSON.stringify(obj));
      } catch (_) {}
    }

    function lruSet(map, key, val) {
      if (map.has(key)) map.delete(key);
      map.set(key, val);
      if (map.size > MAX_LRU_ENTRIES) {
        var oldestKey = map.keys().next().value;
        map.delete(oldestKey);
      }
    }

    function mapDbRow(row, isFromCacheTable) {
      if (!row || !row.title) return null;
      var ctId = isFromCacheTable
        ? String(row.chordtabs_id || '').trim()
        : String(extractChordtabsId(row.src || '') || '').trim();
      var url = isFromCacheTable
        ? (row.source_url || (ctId ? ('https://chordtabs.in.th/' + ctId + '/') : ''))
        : (row.src || (ctId ? ('https://chordtabs.in.th/' + ctId + '/') : ''));
      var imgUrl = isFromCacheTable
        ? (row.image_url || (ctId ? ('https://chordtabs.in.th/img/nm/' + ctId + '.png') : ''))
        : ((Array.isArray(row.images) && row.images[0]) || (ctId ? ('https://chordtabs.in.th/img/nm/' + ctId + '.png') : ''));

      return {
        id: ctId ? ('ct-' + ctId) : ('db-' + String(row.id || row.title)),
        source: 'db',
        title: String(row.title || '').trim(),
        artist: String(row.artist || '').trim(),
        key: row.original_key || row.song_key || '',
        hitCount: Number(row.hit_count || 2),
        meta: {
          chordtabs_id: ctId,
          url: url,
          src: url,
          image_url: imgUrl,
          images: imgUrl ? [imgUrl] : [],
          key: row.original_key || row.song_key || 'C',
          isChordtabs: Boolean(ctId || (url && url.indexOf('chordtabs') !== -1)),
          domain: '⚡ แคชฐานข้อมูล'
        }
      };
    }

    // Background warmup: load top songs from Supabase chordtabs_cache once quietly
    function warmupCloudIndex(force) {
      if (dbWarmedUp && !force) return Promise.resolve();
      if (dbWarmupPromise) return dbWarmupPromise;
      var sb = getSupabase();
      if (!sb || !isCloudActive()) return Promise.resolve();

      dbWarmupPromise = (async function () {
        try {
          var res = await Promise.race([
            Promise.resolve(
              sb
                .from('chordtabs_cache')
                .select('chordtabs_id,title,artist,original_key,source_url,image_url,hit_count')
                .order('hit_count', { ascending: false })
                .limit(400)
            ),
            new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 4000); })
          ]);

          if (res && !res.error && Array.isArray(res.data) && res.data.length) {
            var mapped = [];
            for (var i = 0; i < res.data.length; i++) {
              var m = mapDbRow(res.data[i], true);
              if (m) mapped.push(m);
            }
            if (mapped.length) {
              bridge.mergeBucket('db', mapped, 600);
              dbWarmedUp = true;
              try {
                sessionStorage.setItem(DB_WARMUP_CACHE_KEY, JSON.stringify({ ts: Date.now(), items: mapped }));
              } catch (_) {}
            }
          }
        } catch (_) {
          // Silent background warmup failure
        } finally {
          dbWarmupPromise = null;
        }
      })();

      return dbWarmupPromise;
    }

    // Fast targeted Supabase lookup when user types something not yet warmed up
    async function fetchDbSuggestions(queryStr, signal) {
      var sb = getSupabase();
      if (!sb || !isCloudActive()) return [];
      var clean = String(queryStr || '').replace(/[%_,()]/g, ' ').trim();
      if (clean.length < 2) return [];
      var cacheKey = clean.toLowerCase();
      if (dbQueryLru.has(cacheKey)) return dbQueryLru.get(cacheKey);
      if (signal && signal.aborted) return [];

      try {
        var p = Promise.resolve(
          sb
            .from('chordtabs_cache')
            .select('chordtabs_id,title,artist,original_key,source_url,image_url,hit_count')
            .or('title.ilike.%' + clean + '%,artist.ilike.%' + clean + '%')
            .order('hit_count', { ascending: false })
            .limit(8)
        ).catch(function () { return null; });

        var res = await Promise.race([
          p,
          new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 1500); })
        ]);
        if (signal && signal.aborted) return [];

        var out = [];
        if (res && !res.error && Array.isArray(res.data)) {
          for (var i = 0; i < res.data.length; i++) {
            var m = mapDbRow(res.data[i], true);
            if (m) out.push(m);
          }
        }
        lruSet(dbQueryLru, cacheKey, out);
        if (out.length) bridge.mergeBucket('db', out, 600);
        return out;
      } catch (_) {
        return [];
      }
    }

    // Fast Online Autocomplete via Apple iTunes Search API (country=th, CORS-friendly JSON)
    async function fetchOnlineSuggestions(queryStr, signal) {
      var clean = String(queryStr || '').trim();
      if (clean.length < 2) return [];
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];

      var cacheKey = clean.toLowerCase();
      if (onlineLru.has(cacheKey)) return onlineLru.get(cacheKey);
      if (signal && signal.aborted) return [];

      var ctrl = new AbortController();
      var onExternalAbort = function () { try { ctrl.abort(); } catch (_) {} };
      if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
      var timeoutId = setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 2500);

      try {
        var url = 'https://itunes.apple.com/search?term=' + encodeURIComponent(clean) + '&country=th&media=music&entity=song&limit=10';
        var resp = await fetch(url, { signal: ctrl.signal });
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
        if (!resp || !resp.ok) return [];

        var data = await resp.json();
        var list = (data && Array.isArray(data.results)) ? data.results : [];
        var out = [];
        var seen = {};
        for (var i = 0; i < list.length; i++) {
          var track = list[i];
          if (!track || !track.trackName) continue;
          var title = cleanOnlineTitle(track.trackName);
          var artist = String(track.artistName || '').trim();
          if (!title) continue;
          var dk = (title.toLowerCase() + '||' + artist.toLowerCase());
          if (seen[dk]) continue;
          seen[dk] = true;
          out.push({
            id: 'itunes-' + String(track.trackId || (i + '-' + title)),
            source: 'online',
            title: title,
            artist: artist,
            key: '',
            hitCount: Math.max(1, 10 - i),
            meta: {
              artwork: track.artworkUrl60 || '',
              provider: 'itunes'
            }
          });
        }
        lruSet(onlineLru, cacheKey, out);
        if (out.length) {
          bridge.mergeBucket('online', out, 250);
          persistOnlineCache();
        }
        return out;
      } catch (_) {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
        return [];
      }
    }

    // Progressive suggestion controller for an input session
    function createSession() {
      var activeSeq = 0;
      var activeCtrl = null;
      var dbTimer = null;
      var onlineTimer = null;

      function cancel() {
        activeSeq++;
        clearTimeout(dbTimer);
        clearTimeout(onlineTimer);
        if (activeCtrl) {
          try { activeCtrl.abort(); } catch (_) {}
          activeCtrl = null;
        }
      }

      function request(rawQuery, opts, onUpdate) {
        cancel();
        var seq = activeSeq;
        var q = String(rawQuery || '').trim();
        var limit = (opts && opts.limit) || 10;
        var enableOnline = !(opts && opts.disableOnline);

        // Tier 1: Immediate Background Worker Query (0-5ms)
        bridge.query(q, { limit: limit }).then(function (instantRes) {
          if (seq !== activeSeq) return;
          var willFetchRemote = Boolean(q.length >= 2 && enableOnline);
          if (typeof onUpdate === 'function') {
            onUpdate({
              query: q,
              correctedQuery: instantRes.correctedQuery || '',
              correctionReason: instantRes.correctionReason || '',
              items: instantRes.items || [],
              loadingRemote: willFetchRemote,
              phase: 'instant'
            });
          }

          if (!willFetchRemote) return;

          var ctrl = new AbortController();
          activeCtrl = ctrl;

          // Determine best query for remote APIs (use layout-corrected Thai if local found strong correction)
          var remoteQ = instantRes.correctedQuery || q;
          // If pure ASCII didn't match anything locally, also check Kedmanee conversion for remote
          var altThaiQ = '';
          if (!instantRes.correctedQuery && /^[\x21-\x7E\s]+$/.test(q) && (!instantRes.items || !instantRes.items.length)) {
            altThaiQ = localCoreHelper.convertEnToTh(q);
          }

          var pendingRemoteCount = 0;
          var checkDone = function () {
            if (seq !== activeSeq) return;
            pendingRemoteCount--;
            if (pendingRemoteCount <= 0) {
              bridge.query(q, { limit: limit }).then(function (finalRes) {
                if (seq !== activeSeq) return;
                if (typeof onUpdate === 'function') {
                  onUpdate({
                    query: q,
                    correctedQuery: finalRes.correctedQuery || '',
                    correctionReason: finalRes.correctionReason || '',
                    items: finalRes.items || [],
                    loadingRemote: false,
                    phase: 'complete'
                  });
                }
              }).catch(function () {});
            }
          };

          // Tier 2: Fast Supabase chordtabs_cache lookup (debounced 120ms)
          var hasCloud = Boolean(getSupabase() && isCloudActive());
          if (hasCloud) {
            pendingRemoteCount++;
            dbTimer = setTimeout(function () {
              if (seq !== activeSeq) return;
              fetchDbSuggestions(remoteQ, ctrl.signal).then(function (dbItems) {
                if (seq !== activeSeq) return;
                if (dbItems && dbItems.length) {
                  bridge.query(q, { limit: limit }).then(function (res2) {
                    if (seq !== activeSeq) return;
                    if (typeof onUpdate === 'function') {
                      onUpdate({
                        query: q,
                        correctedQuery: res2.correctedQuery || '',
                        correctionReason: res2.correctionReason || '',
                        items: res2.items || [],
                        loadingRemote: pendingRemoteCount > 1,
                        phase: 'db'
                      });
                    }
                  }).catch(function () {});
                }
                checkDone();
              }).catch(function () { checkDone(); });
            }, 120);
          }

          // Tier 3: Fast iTunes Search API (debounced 190ms)
          pendingRemoteCount++;
          onlineTimer = setTimeout(function () {
            if (seq !== activeSeq) return;
            var fetchPromises = [fetchOnlineSuggestions(remoteQ, ctrl.signal)];
            if (altThaiQ && altThaiQ !== remoteQ) {
              fetchPromises.push(fetchOnlineSuggestions(altThaiQ, ctrl.signal));
            }
            Promise.all(fetchPromises).then(function () {
              checkDone();
            }).catch(function () {
              checkDone();
            });
          }, 190);
        }).catch(function () {});
      }

      return {
        request: request,
        cancel: cancel
      };
    }

    // Boot background index immediately
    initCatalogBucket();
    refreshLocalIndex();
    hydrateCachedOnlineAndDb();

    return {
      refreshLocalIndex: refreshLocalIndex,
      warmupCloudIndex: warmupCloudIndex,
      createSession: createSession,
      isWorkerActive: function () { return bridge.isWorkerActive(); },
      queryNow: function (q, opts) { return bridge.query(q, opts); },
      destroy: function () { bridge.terminate(); }
    };
  }

  root.MellowSongSuggestService = {
    createService: createService,
    createCoreEngine: createSuggestCore,
    cleanOnlineTitle: cleanOnlineTitle
  };
})(typeof window !== 'undefined' ? window : globalThis);
