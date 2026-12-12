(function (global) {
  'use strict';

  /**
   * ============================================================================
   * Mellow Chords — Precision Chord Parser + Dynamic Learning Memory Service
   * - Standardized ChordPro output (`original_key`, `chordpro_content`,
   *   `source_domain`, `is_verified`)
   * - Vision AI client (Supabase Edge Function + Gemini/OpenAI direct + custom)
   *   with Dynamic Few-Shot Prompting from `chord_parser_memory`
   * - Diff-based OCR & Thai syllable alignment learning + auto-pruning (max 10)
   * - Spatial OCR + Thai-syllable ChordPro fallback for 100% offline resilience
   * ============================================================================
   */

  const CACHE_KEY = 'mellowchords.parsedChords.v1';
  const MEMORY_KEY = 'mellowchords.parserMemory.v1';
  const VISION_CFG_KEY = 'mellowchords.visionConfig.v1';
  const MAX_MEMORY_PER_DOMAIN = 10;
  const TESSERACT_CDN_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js';

  const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLATS  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const BASE   = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const FLAT_KEYS = [5, 10, 3, 8, 1]; // F, Bb, Eb, Ab, Db

  // Strict chord regex: matches standard, slash & complex chords (C#m7, G/B, F#m7b5, Asus4, C6/9)
  const CHORD_RE =
    /^[A-G][#b]?(?:(?:maj|min|dim|aug|sus|add|m|M)(?:2|4|5|6|7|9|11|13)?|(?:2|4|5|6|7|9|11|13)|(?:6\/9)|[+\-°])*(?:[#b](?:5|9|11|13))*(?:\((?:add|sus|maj|min|dim|aug|no)?[#b+\-\d,/]+\))?(?:\/[A-G][#b]?)?$/;

  // Thai combining characters (vowels/tone marks that have 0 visual width above/below base consonants)
  const THAI_COMBINING_RE = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
  const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;

  // Section header patterns (including ChordPro {comment: ...})
  const CHORDPRO_COMMENT_RE = /^\s*\{\s*(?:comment|c|section)\s*:\s*([^}]+)\}\s*$/i;
  const SECTION_ONLY_RE =
    /^\s*[\[\(\*]*\s*(?:intro|verse\s*\d*|pre[\s-]*chorus\s*\d*|chorus\s*\d*|hook\s*\d*|solo\s*\d*|bridge\s*\d*|outro|ending|interlude|instru(?:ment(?:al)?)?|coda|tag|rap|ท่อน\s*(?:ฮุค|แยก|จบ|อินโทร|โซโล่)?|อินโทร|ฮุค|โซโล่|จบ)\s*[\]\)\*:]*\s*$/i;

  const SECTION_PREFIX_RE =
    /^\s*[\[\(]?\s*(intro|verse\s*\d*|pre[\s-]*chorus\s*\d*|chorus\s*\d*|hook\s*\d*|solo\s*\d*|bridge\s*\d*|outro|ending|interlude|instru(?:ment(?:al)?)?|อินโทร|ฮุค|โซโล่)\s*[\]\)]?\s*[:\-–—/]\s*(.+)$/i;

  // Common Thai chord website headers, watermarks, and metadata lines to strip
  const WATERMARK_LINE_RE =
    /(?:chordtabs\.in\.th|chordzaa|dochord|siamchord|guitarthai|chordhit|https?:\/\/|www\.|\.in\.th|\.com\b|คอร์ดเพลง\s*[:：]?|ศิลปิน\s*[:：]|อัลบั้ม\s*[:：]|ต้นฉบับ\s*[:：]|จังหวะ\s*[:：]|tempo\s*[:：]|tuning\s*[:：]|capo\s*[:：]|key\s*[:：=]|คีย์\s*[:：=]|ตั้งสาย\s*[:：]|กดไลค์|ติดตาม|facebook|youtube|line\s*@)/i;

  const EXPLICIT_KEY_RE = /(?:key|คีย์(?:เดิม|เพลง)?)\s*[:：=]?\s*([A-G][#b♯♭]?m?)\b/i;

  // Non-chord punctuation tokens commonly seen on chord lines (bar lines, repeat markers)
  const CHORD_LINE_DECOR_RE = /^[\|\[\]\(\)\/\\\-–—•·.,:;*~xX0-9]+$/;

  // Exact Vision AI System Prompt Template (Numbered 0-20 Ruler + before/above Exact Split Anchor)
  const VISION_SYSTEM_PROMPT_TEMPLATE = [
    'You are an expert Thai music transcriber and pixel-accurate visual chord-sheet alignment specialist.',
    'Your task is to transcribe the provided Thai chord sheet image so EVERY chord lands on the EXACT Thai syllable/word directly beneath it in the image.',
    '',
    'PIXEL-EXACT ALIGNMENT METHOD (CRITICAL — FOLLOW EVERY STEP):',
    '1. NUMBERED VERTICAL RULER (0 to 20): The image has a blue numbered ruler (0, 1, 2, ..., 20) along the top and bottom edges with faint vertical guide lines running straight down.',
    '   - IGNORE the ruler numbers (0..20) when transcribing lyrics — they are ONLY your measurement ruler.',
    '2. For EVERY lyric line, first measure where the lyric text starts (`x0`) and ends (`x1`) on the 0–20 ruler (e.g. `x0: 1.2, x1: 18.4`).',
    '3. For EVERY chord sitting above that lyric line (ordered LEFT-TO-RIGHT):',
    '   - Read the exact ruler column `x` (0.0 to 20.0, to 1 decimal place) of the LEFT edge of the chord symbol.',
    '   - Follow that exact vertical guide line STRAIGHT DOWN to the lyric line below it.',
    '   - Record:',
    '     * `chord`: exact chord symbol (distinguish `m` vs `M`, `#` vs `b`, `7` vs `1`, `B` vs `8`, `F#m` vs `F#rn`).',
    '     * `x`: ruler column `0.0` to `20.0` where the chord sits.',
    '     * `before`: the last 2–5 characters of the lyric IMMEDIATELY TO THE LEFT of the drop point (use `""` if the chord is at the very start of the line). Include any space if there is a space right before the drop point!',
    '     * `above`: the EXACT 1–2 Thai syllables IMMEDIATELY AT/UNDER the drop point (starting from the leading vowel เ แ โ ใ ไ if any). Use `""` ONLY if `x > x1` (chord sits visually past the end of the lyric).',
    '   - SELF-CHECK: Concatenating `before + above` MUST appear verbatim as a contiguous substring inside `text`!',
    '4. NEVER collect or dump multiple chords at the end of a lyric line unless they literally appear to the right of `x1` in the image.',
    '   - WRONG: dumping `[Bm] [G] [A]` at the end of `โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ`',
    '   - CORRECT: `{ chord: "Em", x: 1.0, before: "", above: "โอ้" }`, `{ chord: "Bm", x: 4.6, before: "เวลา ", above: "ดั่ง" }`, `{ chord: "G", x: 9.8, before: "ไหว ", above: "เมือง" }`, `{ chord: "A", x: 14.8, before: "ไป ", above: "แค่" }`.',
    '5. Thai Vowel Rule: If a chord sits above a syllable with a leading vowel (เ แ โ ใ ไ), `above` MUST start with that leading vowel (e.g. `"เธอ"`, `"เหมือน"`, `"เวลา"`).',
    '6. Trailing Turnaround Chords (CRITICAL): NEVER drop or merge chords sitting at the far right end of a lyric line (e.g. `F#7sus4 F#7` or `(F#7sus4 F#7)`). Emit EVERY trailing chord as its own object in `chords[]` with `above: ""` and its ruler `x` (even when `x > x1`).',
    '7. Instrumental & Sections: For Intro, Instru, Solo, Interlude, or Outro chord progressions, use `type: "instrumental"` with `text: "| D | D | G | G |"`. Preserve repeat markers like `*`, `**`, `***`, `(*)`, `(**,*)`.',
    '8. Completeness: Transcribe EVERY single lyric line and EVERY chord visible in this image without skipping lines or inventing chords.',
    '9. Output ONLY valid JSON in this exact schema:',
    '{',
    '  "title": "string",',
    '  "artist": "string",',
    '  "original_key": "string (e.g. C, Gm, F#, D)",',
    '  "lines": [',
    '    { "type": "section", "text": "Intro" },',
    '    { "type": "instrumental", "text": "| D | D | G | G |" },',
    '    { "type": "lyric", "text": "โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ", "x0": 1.0, "x1": 18.6, "chords": [',
    '      { "chord": "Em", "x": 1.0, "before": "", "above": "โอ้" },',
    '      { "chord": "Bm", "x": 4.6, "before": "เวลา ", "above": "ดั่ง" },',
    '      { "chord": "G", "x": 9.8, "before": "ไหว ", "above": "เมือง" },',
    '      { "chord": "A", "x": 14.8, "before": "ไป ", "above": "แค่" }',
    '    ] }',
    '  ]',
    '}',
    '',
    '{{DYNAMIC_LEARNED_RULES_AND_EXAMPLES_FROM_DB}}'
  ].join('\n');

  // Optional Supabase backend hooks configured by app.js
  let backendDeps = {
    getSupabase: function () { return null; },
    getCurrentUser: function () { return null; },
    isCloudActive: function () { return false; }
  };

  function configureBackend(deps) {
    if (!deps || typeof deps !== 'object') return;
    if (typeof deps.getSupabase === 'function') backendDeps.getSupabase = deps.getSupabase;
    if (typeof deps.getCurrentUser === 'function') backendDeps.getCurrentUser = deps.getCurrentUser;
    if (typeof deps.isCloudActive === 'function') backendDeps.isCloudActive = deps.isCloudActive;
  }

  /* ============================================================================
   * 1) Source Domain Detection & Vision Config
   * ============================================================================ */

  function detectSourceDomain(songOrSource) {
    if (!songOrSource) return 'chordtabs';
    if (typeof songOrSource === 'object') {
      if (songOrSource.source_domain && songOrSource.source_domain !== 'unknown') {
        return String(songOrSource.source_domain).trim().toLowerCase();
      }
      if (songOrSource.parsedChordSheet && songOrSource.parsedChordSheet.source_domain && songOrSource.parsedChordSheet.source_domain !== 'unknown') {
        return String(songOrSource.parsedChordSheet.source_domain).trim().toLowerCase();
      }
    }

    const candidates = [];
    if (typeof songOrSource === 'string') {
      candidates.push(songOrSource);
    } else if (typeof songOrSource === 'object') {
      if (songOrSource.src) candidates.push(String(songOrSource.src));
      if (songOrSource.url) candidates.push(String(songOrSource.url));
      if (songOrSource.sourceUrl) candidates.push(String(songOrSource.sourceUrl));
      if (songOrSource._ctSongId) return 'chordtabs';
      if (Array.isArray(songOrSource.images)) {
        for (let i = 0; i < songOrSource.images.length; i++) {
          const im = String(songOrSource.images[i] || '');
          if (im.startsWith('ct-img-')) return 'chordtabs';
          candidates.push(im);
        }
      }
    }

    const joined = candidates.join(' ').toLowerCase();
    if (joined.includes('chordtabs')) return 'chordtabs';
    if (joined.includes('dochord')) return 'dochord';
    if (joined.includes('chordzaa')) return 'chordzaa';
    if (joined.includes('siamchord')) return 'siamchord';
    if (joined.includes('guitarthai')) return 'guitarthai';
    if (joined.includes('musicatm')) return 'musicatm';
    if (/^img-|^data:|^blob:/.test(joined)) return 'upload';
    return 'chordtabs';
  }

  function getVisionConfig() {
    try {
      if (typeof localStorage === 'undefined') return { provider: 'auto', apiKey: '', model: 'gemini-2.5-flash', autoParseOnOpen: true };
      const raw = localStorage.getItem(VISION_CFG_KEY);
      if (!raw) return { provider: 'auto', apiKey: '', model: 'gemini-2.5-flash', autoParseOnOpen: true };
      const parsed = JSON.parse(raw);
      const provider = (parsed && parsed.provider) || 'auto'; // 'auto' | 'gemini' | 'openai' | 'typhoon' | 'edge' | 'ocr'
      const rawModel = (parsed && parsed.model) || '';
      const defaultModel = provider === 'typhoon'
        ? 'typhoon-ocr'
        : (provider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash');
      return {
        provider: provider,
        apiKey: (parsed && parsed.apiKey) || '',
        model: (rawModel && rawModel !== 'gemini-3.8-flash' && rawModel !== 'typhoon-ocr-v2') ? rawModel : defaultModel,
        autoParseOnOpen: parsed && typeof parsed.autoParseOnOpen === 'boolean' ? parsed.autoParseOnOpen : true
      };
    } catch (_e) {
      return { provider: 'auto', apiKey: '', model: 'gemini-2.5-flash', autoParseOnOpen: true };
    }
  }

  function setVisionConfig(cfg) {
    try {
      if (typeof localStorage === 'undefined') return;
      const provider = (cfg && cfg.provider) || 'auto';
      const model = String((cfg && cfg.model) || '').trim();
      const defaultModel = provider === 'typhoon'
        ? 'typhoon-ocr'
        : (provider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash');
      const next = {
        provider: provider,
        apiKey: String((cfg && cfg.apiKey) || '').trim(),
        model: (model && model !== 'gemini-3.8-flash' && model !== 'typhoon-ocr-v2') ? model : defaultModel,
        autoParseOnOpen: typeof (cfg && cfg.autoParseOnOpen) === 'boolean' ? cfg.autoParseOnOpen : true
      };
      localStorage.setItem(VISION_CFG_KEY, JSON.stringify(next));
    } catch (_e) {}
  }

  /* ============================================================================
   * 2) Music Theory & Transposition Helpers
   * ============================================================================ */

  function noteIndex(note) {
    if (!note || typeof note !== 'string') return 0;
    const ch0 = note[0] ? note[0].toUpperCase() : '';
    const root = BASE[ch0];
    if (root === undefined) return 0;
    const acc = note[1] === '#' || note[1] === '♯' ? 1 : (note[1] === 'b' || note[1] === '♭' ? -1 : 0);
    return (root + acc + 12) % 12;
  }

  function isChordToken(token) {
    if (!token || typeof token !== 'string') return false;
    const cleaned = token.trim();
    if (!cleaned || cleaned.length > 20) return false;
    if (/^(Intro|Verse|Chorus|Hook|Solo|Bridge|Outro|Interlude|End|Fine)$/i.test(cleaned)) return false;
    return CHORD_RE.test(cleaned);
  }

  /**
   * Conservatively normalizes OCR artifacts on chord tokens.
   * Preserves real words so lyrics are not corrupted.
   */
  function normalizeOcrChordToken(token) {
    if (!token || typeof token !== 'string') return '';
    let t = token.trim();
    if (!t) return '';

    t = t
      .replace(/[♯＃]/g, '#')
      .replace(/♭/g, 'b')
      .replace(/[–—]/g, '-')
      .replace(/[／]/g, '/');

    t = t.replace(/^[_\|\[\{\.,;:*~•·(/\'\"“”‘’\^\\–—]+/, '').replace(/[_\|\]\}\.,;:*~•·)/\'\"“”‘’\^\\–—]+$/, '');
    if (t.startsWith('(') && t.endsWith(')') && !t.slice(1, -1).includes('(')) {
      const inner = t.slice(1, -1).trim();
      if (inner) t = inner;
    }
    t = t.replace(/^[_\|\[\{\.,;:*~•·(/\'\"“”‘’\^\\–—]+/, '').replace(/[_\|\]\}\.,;:*~•·)/\'\"“”‘’\^\\–—]+$/, '');

    if (!t) return '';
    if (isChordToken(t)) return t;

    let candidate = t;

    if (/^[a-g]#/.test(candidate)) {
      candidate = candidate[0].toUpperCase() + candidate.slice(1);
    }

    if (/^Cc$/i.test(candidate)) {
      candidate = 'C';
    }

    if (/^Fn$/i.test(candidate)) {
      candidate = 'F';
    }

    if (candidate === '๑ท' || candidate === '๑m' || candidate === 'Gท') {
      candidate = 'Gm';
    }

    if (candidate === '87') {
      candidate = 'B7';
    }

    // Fix OCR "rn" misread for "m" (Arn -> Am, F#rn -> F#m, Crnaj7 -> Cmaj7)
    candidate = candidate.replace(/^([A-G][#b]?)rn(aj)?/i, function (_m, root, aj) {
      const normRoot = root[0].toUpperCase() + (root[1] || '');
      return normRoot + 'm' + (aj ? aj.toLowerCase() : '');
    });

    // Fix OCR "6" misread for "G" when followed by chord quality or slash bass
    if (/^6(?:[#b]|m(?:aj|in)?|sus|add|dim|aug|\/[A-G])/i.test(candidate)) {
      candidate = 'G' + candidate.slice(1);
    }

    // Fix OCR "8" misread for "B" when followed by chord quality or slash bass
    if (/^8(?:b|m(?:aj|in)?|sus|add|dim|aug|\/[A-G])/i.test(candidate)) {
      candidate = 'B' + candidate.slice(1);
    }

    // Fix OCR trailing "l", "I", or "1" misread for "7" on chords (e.g. Aml -> Am7, F#m1 -> F#m7)
    if (/^[A-G][#b]?(?:m|maj|min|sus|dim)?[lI1]$/.test(candidate)) {
      candidate = candidate.slice(0, -1) + '7';
    }

    // Fix lowercase slash bass when root is valid (e.g. G/b -> G/B, D/f# -> D/F#)
    candidate = candidate.replace(/\/([a-g])([#b]?)$/, function (_m, bass, acc) {
      return '/' + bass.toUpperCase() + acc;
    });

    return isChordToken(candidate) ? candidate : t;
  }

  function transposeChord(chord, shift, useFlat) {
    if (!chord || typeof chord !== 'string') return chord || '';
    const s = (((parseInt(shift, 10) || 0) % 12) + 12) % 12;
    if (s === 0) return chord;

    const m = chord.replace(/♯/g, '#').replace(/♭/g, 'b').match(/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
    if (!m) return chord;

    const scale = useFlat ? FLATS : SHARPS;
    const tr = function (n) {
      return scale[(noteIndex(n) + s) % 12];
    };
    return tr(m[1]) + (m[2] || '') + (m[3] ? '/' + tr(m[3]) : '');
  }

  function preferFlat(key, shift) {
    const m = String(key || '').trim().match(/^([A-G][#b♯♭]?)(.*)$/);
    if (!m) return false;
    const isMinor = /^m(?!aj)/i.test(m[2]);
    const s = (((parseInt(shift, 10) || 0) % 12) + 12) % 12;
    const target = (noteIndex(m[1]) + s) % 12;
    const majorEq = isMinor ? (target + 3) % 12 : target;
    if (majorEq === 6) return m[1].includes('b') || m[1].includes('♭');
    return FLAT_KEYS.includes(majorEq);
  }

  function detectOriginalKey(chordList, rawText) {
    if (rawText) {
      const explicitMatch = String(rawText).match(EXPLICIT_KEY_RE);
      if (explicitMatch && explicitMatch[1]) {
        const cleaned = normalizeOcrChordToken(explicitMatch[1]);
        if (isChordToken(cleaned)) {
          const km = cleaned.match(/^([A-G][#b]?)(m(?!aj))?/);
          if (km) return km[1] + (km[2] || '');
        }
      }
      const dirKey = String(rawText).match(/\{\s*(?:key|k)\s*:\s*([A-G][#b]?m?)\s*\}/i);
      if (dirKey && dirKey[1]) return dirKey[1];
    }

    const valid = (chordList || [])
      .map(function (c) {
        return normalizeOcrChordToken(String(c || '')).replace(/\/.*$/, '').trim();
      })
      .filter(isChordToken);

    if (!valid.length) return '';

    const parsed = valid
      .map(function (c) {
        const m = c.match(/^([A-G][#b]?)(m(?!aj))?/);
        return m ? { raw: m[1] + (m[2] || ''), root: noteIndex(m[1]), isMinor: !!m[2] } : null;
      })
      .filter(Boolean);

    if (!parsed.length) return valid[0];

    const DIATONIC = [
      { offset: 0, minor: false, weight: 3.0 },
      { offset: 2, minor: true,  weight: 1.5 },
      { offset: 4, minor: true,  weight: 1.5 },
      { offset: 5, minor: false, weight: 2.2 },
      { offset: 7, minor: false, weight: 2.5 },
      { offset: 9, minor: true,  weight: 2.2 }
    ];

    let bestKey = parsed[0].raw;
    let bestScore = -1;

    for (let tonic = 0; tonic < 12; tonic++) {
      let score = 0;
      for (let i = 0; i < parsed.length; i++) {
        const ch = parsed[i];
        for (let d = 0; d < DIATONIC.length; d++) {
          if ((tonic + DIATONIC[d].offset) % 12 === ch.root && DIATONIC[d].minor === ch.isMinor) {
            score += DIATONIC[d].weight;
            break;
          }
        }
      }

      const first = parsed[0];
      const last = parsed[parsed.length - 1];
      if (first.root === tonic && !first.isMinor) score += 4.5;
      if (last.root === tonic && !last.isMinor) score += 2.5;

      const relMinor = (tonic + 9) % 12;
      let minorScore = score;
      if (first.root === relMinor && first.isMinor) minorScore += 4.0;
      if (last.root === relMinor && last.isMinor) minorScore += 2.0;

      const scaleNames = FLAT_KEYS.includes(tonic) ? FLATS : SHARPS;

      if (score >= bestScore) {
        bestScore = score;
        bestKey = scaleNames[tonic];
      }
      if (minorScore > bestScore) {
        bestScore = minorScore;
        bestKey = scaleNames[relMinor] + 'm';
      }
    }

    return bestKey;
  }

  /* ============================================================================
   * 3) Line Classification & Thai Visual Width Helpers
   * ============================================================================ */

  const THAI_LEADING_VOWEL_RE = /[\u0E40-\u0E44]/;
  const THAI_CONSONANT_RE = /[\u0E01-\u0E2E]/;
  const THAI_TRAILING_VOWEL_RE = /[\u0E30\u0E32\u0E33\u0E45\u0E46]/;
  const THAI_TRUE_CLUSTER_RE = /^(?:กร|กล|กว|ขร|ขล|ขว|คร|คล|คว|ตร|ปร|ปล|พร|พล|ผร|ผล|ทร|ศร|สร|หง|หน|หม|หย|หร|หล|หว|อย)/;
  let cachedThaiWordSegmenter = null;
  function getThaiWordSegmenter() {
    if (cachedThaiWordSegmenter !== null) return cachedThaiWordSegmenter || null;
    try {
      if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        cachedThaiWordSegmenter = new Intl.Segmenter('th', { granularity: 'word' });
        return cachedThaiWordSegmenter;
      }
    } catch (_e) {}
    cachedThaiWordSegmenter = false;
    return null;
  }

  function countVisualChars(str) {
    if (!str) return 0;
    let count = 0;
    for (let i = 0; i < str.length; i++) {
      if (!THAI_COMBINING_RE.test(str[i])) count++;
    }
    return count;
  }

  /**
   * Computes sorted string indices of valid syllable/word starts in a Thai/mixed lyric line.
   * Combines Intl.Segmenter('th', word) with Thai orthographic syllable-start rules so
   * multi-syllable words (e.g. "เวลา" -> เ|ล, "เคลื่อนไหว" -> เ|ไ) also expose internal syllable starts,
   * while never splitting leading vowels, combining marks, trailing vowels, or consonant clusters.
   */
  function getThaiSyllableStarts(str) {
    if (!str) return [0];
    const startSet = new Set([0]);
    const len = str.length;

    // 1) Thai word boundaries from Intl.Segmenter (when available)
    const seg = getThaiWordSegmenter();
    if (seg) {
      try {
        for (const part of seg.segment(str)) {
          if (part && part.segment && /\S/.test(part.segment)) {
            startSet.add(part.index);
          }
        }
      } catch (_e) {}
    }

    // 2) Orthographic Thai syllable starts & English/numeric word starts
    for (let i = 0; i < len; i++) {
      const ch = str[i];
      if (/\s/.test(ch)) {
        if (i + 1 < len && !/\s/.test(str[i + 1])) {
          startSet.add(i + 1);
        }
        continue;
      }
      if (THAI_COMBINING_RE.test(ch) || THAI_TRAILING_VOWEL_RE.test(ch)) {
        continue;
      }
      // Thai leading vowels (เ แ โ ใ ไ) always start a syllable
      if (THAI_LEADING_VOWEL_RE.test(ch)) {
        startSet.add(i);
        continue;
      }
      // Thai consonant starting a syllable (not immediately after a leading vowel or cluster lead)
      if (THAI_CONSONANT_RE.test(ch)) {
        const prev = i > 0 ? str[i - 1] : '';
        if (prev && THAI_LEADING_VOWEL_RE.test(prev)) continue;
        if (prev && THAI_TRUE_CLUSTER_RE.test(prev + ch)) continue;
        // Look ahead past any combining marks to see if this consonant carries a vowel (likely syllable onset)
        let look = i + 1;
        let hasVowelMark = false;
        while (look < len && THAI_COMBINING_RE.test(str[look])) {
          if (str[look] !== '\u0E4C') hasVowelMark = true; // exclude karan (์)
          look++;
        }
        // If this consonant has a karan (์), it's a silent final consonant — never a syllable start
        if (i + 1 < len && str[i + 1] === '\u0E4C') continue;
        if (hasVowelMark || (look < len && THAI_TRAILING_VOWEL_RE.test(str[look]))) {
          startSet.add(i);
        }
      }
    }

    // Remove any start index that violates Thai leading-vowel or combining-mark integrity
    const cleaned = [];
    const sorted = Array.from(startSet).sort(function (a, b) { return a - b; });
    for (let i = 0; i < sorted.length; i++) {
      const idx = sorted[i];
      if (idx < 0 || idx >= len) continue;
      const ch = str[idx];
      if (THAI_COMBINING_RE.test(ch) || THAI_TRAILING_VOWEL_RE.test(ch)) continue;
      if (idx > 0 && THAI_LEADING_VOWEL_RE.test(str[idx - 1]) && THAI_CONSONANT_RE.test(ch)) continue;
      if (idx + 1 < len && str[idx + 1] === '\u0E4C') continue;
      cleaned.push(idx);
    }

    return cleaned.length ? cleaned : [0];
  }

  /**
   * Snaps a raw string index in a lyric line to the cleanest Thai syllable/word start.
   * Never splits combining marks, leading vowels (เ แ โ ใ ไ), trailing vowels, or clusters.
   */
  function snapIndexToThaiSyllableStart(str, rawIdx, maxShiftVisual) {
    if (!str) return 0;
    const len = str.length;
    if (rawIdx <= 0) return 0;
    if (rawIdx >= len) return len;

    const maxShift = typeof maxShiftVisual === 'number' ? maxShiftVisual : 2;
    let idx = rawIdx;

    // 1) If landed on a combining mark, walk back to its base character
    while (idx > 0 && THAI_COMBINING_RE.test(str[idx])) {
      idx--;
    }

    // 2) If landed on a single space immediately before a word (not a multi-space pause), snap onto the word
    if (str[idx] === ' ' && idx + 1 < len && str[idx + 1] !== ' ' && (idx === 0 || str[idx - 1] !== ' ')) {
      idx = idx + 1;
    }

    // 3) If landed on a consonant right after a leading vowel (เ แ โ ใ ไ), snap before the leading vowel
    if (idx > 0 && THAI_LEADING_VOWEL_RE.test(str[idx - 1]) && THAI_CONSONANT_RE.test(str[idx] || '')) {
      idx = idx - 1;
    }

    // 4) If landed on the 2nd consonant of a cluster (ห+น/ม/ล/ร/ย/ว/ง, อ+ย, ก/ค/ป/พ/ต+ร/ล/ว), snap to cluster start
    if (idx > 0 && THAI_TRUE_CLUSTER_RE.test(str.slice(idx - 1, idx + 1))) {
      idx = idx - 1;
      if (idx > 0 && THAI_LEADING_VOWEL_RE.test(str[idx - 1])) idx = idx - 1;
    }

    // 5) Check against valid syllable starts
    const starts = getThaiSyllableStarts(str);
    if (starts.indexOf(idx) !== -1) return idx;

    // If landed on a multi-space pause, preserve pause position
    if (/\s/.test(str[idx])) return idx;

    const curCol = countVisualChars(str.slice(0, idx));
    let bestBack = -1;
    let bestBackDist = Infinity;
    let bestFwd = -1;
    let bestFwdDist = Infinity;

    for (let i = 0; i < starts.length; i++) {
      const s = starts[i];
      const sCol = countVisualChars(str.slice(0, s));
      if (s < idx) {
        const d = curCol - sCol;
        if (d < bestBackDist) {
          bestBackDist = d;
          bestBack = s;
        }
      } else if (s > idx) {
        const d = sCol - curCol;
        if (d < bestFwdDist) {
          bestFwdDist = d;
          bestFwd = s;
        }
        break;
      }
    }

    // Prefer snapping backward to the start of the current syllable when within maxShift
    // (especially when landed on a trailing vowel like า/ะ/ำ or final consonant)
    if (bestBack >= 0 && bestBackDist <= maxShift) {
      if (THAI_TRAILING_VOWEL_RE.test(str[idx]) || bestBackDist <= bestFwdDist) {
        return bestBack;
      }
    }
    if (bestFwd >= 0 && bestFwdDist <= Math.min(1, maxShift)) {
      return bestFwd;
    }
    if (bestBack >= 0 && bestBackDist <= maxShift + 1) {
      return bestBack;
    }
    return idx;
  }

  function visualColToStringIndex(str, targetCol) {
    if (!str || targetCol <= 0) return 0;
    let col = 0;
    let idx = 0;
    while (idx < str.length && col < targetCol) {
      idx++;
      while (idx < str.length && THAI_COMBINING_RE.test(str[idx])) {
        idx++;
      }
      col++;
    }
    return snapIndexToThaiSyllableStart(str, idx, 2);
  }

  function normalizeThaiLeadingVowelChords(chordProText) {
    if (!chordProText) return '';
    let out = String(chordProText);
    // 1) Snap [Chord] placed before a Thai combining vowel/tone mark: ร[G]ัก -> [G]รัก, เมื[Em]่อง -> [Em]เมื่อง
    out = out.replace(
      /([\u0E40-\u0E44]?[\u0E01-\u0E2E][\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]*)(\[[^\[\]\r\n]+\])([\u0E31\u0E34-\u0E3A\u0E47-\u0E4E])/g,
      '$2$1$3'
    );
    // 2) Snap [Chord] placed immediately after a Thai leading vowel (เ แ โ ใ ไ): เ[G]ธอ -> [G]เธอ
    out = out.replace(
      /([\u0E40-\u0E44])(\[[^\[\]\r\n]+\])([\u0E01-\u0E2E])/g,
      '$2$1$3'
    );
    // 3) Snap [Chord] splitting a leading ห/อ cluster: ห[G]มด -> [G]หมด
    out = out.replace(
      /([\u0E40-\u0E44]?[ห])(\[[^\[\]\r\n]+\])([งนมยรลว])/g,
      '$2$1$3'
    );
    return out;
  }

  function stripThaiCombiningWithMap(str) {
    let stripped = '';
    const map = [];
    for (let i = 0; i < str.length; i++) {
      if (!THAI_COMBINING_RE.test(str[i])) {
        stripped += str[i];
        map.push(i);
      }
    }
    return { stripped: stripped, map: map };
  }

  const THAI_NARROW_CHAR_RE = /[\u0E30\u0E32\u0E33\u0E40\u0E43\u0E44\u0E45\u0E46\u0E2F]/;
  const THAI_WIDE_CHAR_RE = /[ฌญณฒฆษฬพฟผฝมแ]/;

  function getThaiCharVisualWidth(ch) {
    if (!ch || THAI_COMBINING_RE.test(ch)) return 0;
    if (ch === ' ') return 0.52;
    if (THAI_NARROW_CHAR_RE.test(ch)) return 0.72;
    if (THAI_WIDE_CHAR_RE.test(ch)) return 1.2;
    if (THAI_CHAR_RE.test(ch)) return 1.0;
    if (/[ilIjtfr1.,:;!|()\[\]'\-]/.test(ch)) return 0.55;
    if (/[WMmw]/.test(ch)) return 1.25;
    return 0.85;
  }

  let cachedMeasureCtx = null;
  function getThaiMeasureCtx() {
    if (cachedMeasureCtx !== null) return cachedMeasureCtx || null;
    try {
      if (typeof document !== 'undefined') {
        const c = document.createElement('canvas');
        const ctx = c.getContext('2d');
        if (ctx && typeof ctx.measureText === 'function') {
          ctx.font = '14px Tahoma, "Cordia New", "Sarabun", "Noto Sans Thai", sans-serif';
          cachedMeasureCtx = ctx;
          return ctx;
        }
      }
    } catch (_e) {}
    cachedMeasureCtx = false;
    return null;
  }

  function measureProportionalVisualWidth(str) {
    if (!str) return 0;
    const mCtx = getThaiMeasureCtx();
    if (mCtx) {
      const px = mCtx.measureText(str).width;
      if (px > 0) return px / 8.2; // normalize ~14px Tahoma consonant width (~8.2px) to ~1.0 unit
    }
    let total = 0;
    for (let i = 0; i < str.length; i++) {
      total += getThaiCharVisualWidth(str[i]);
    }
    return total;
  }

  function proportionalFracToStringIndex(str, frac) {
    if (!str || frac <= 0) return 0;
    if (frac >= 1) return str.length;

    const mCtx = getThaiMeasureCtx();
    if (mCtx) {
      const totalPx = mCtx.measureText(str).width;
      if (totalPx > 0) {
        const targetPx = frac * totalPx;
        let idx = 0;
        let prevPx = 0;
        while (idx < str.length) {
          let nextIdx = idx + 1;
          while (nextIdx < str.length && THAI_COMBINING_RE.test(str[nextIdx])) {
            nextIdx++;
          }
          const curPx = mCtx.measureText(str.slice(0, nextIdx)).width;
          if (curPx >= targetPx) {
            // Pick closer boundary between idx and nextIdx
            idx = (targetPx - prevPx) <= (curPx - targetPx) ? idx : nextIdx;
            break;
          }
          prevPx = curPx;
          idx = nextIdx;
        }
        return snapIndexToThaiSyllableStart(str, idx, 2);
      }
    }

    const totalW = measureProportionalVisualWidth(str);
    if (totalW <= 0) return 0;
    const targetW = frac * totalW;
    let acc = 0;
    let idx = 0;
    while (idx < str.length) {
      const chW = getThaiCharVisualWidth(str[idx]);
      if (acc + chW * 0.5 >= targetW) break;
      acc += chW;
      idx++;
      while (idx < str.length && THAI_COMBINING_RE.test(str[idx])) {
        idx++;
      }
    }
    return snapIndexToThaiSyllableStart(str, idx, 2);
  }

  /**
   * Resolves a single structured chord anchor `{ chord, x, before, above, pos }` to a pixel-exact
   * string index inside `lyricText`, fusing:
   *  1) `before + above` exact/fuzzy split-point match (unambiguous, no over-snapping)
   *  2) `above` exact/tone-insensitive match disambiguated by ruler `x` relative to `[x0, x1]`
   *  3) Thai proportional visual width projection from `(x - x0) / (x1 - x0)` or `pos`
   */
  function resolveStructuredChordPosition(lyricText, chordItem, minStrIdx, visualLen, lineBounds) {
    const xRaw = chordItem && typeof chordItem.x === 'number' && isFinite(chordItem.x)
      ? chordItem.x
      : null;
    const posRaw = chordItem && typeof chordItem.pos === 'number' && isFinite(chordItem.pos)
      ? chordItem.pos
      : null;

    // Compute normalized fraction along THIS lyric line from 0-20 ruler (x0..x1) if available,
    // otherwise fall back to legacy `pos` (0.00..1.00).
    let frac = null;
    if (
      xRaw !== null &&
      lineBounds &&
      typeof lineBounds.x0 === 'number' && isFinite(lineBounds.x0) &&
      typeof lineBounds.x1 === 'number' && isFinite(lineBounds.x1) &&
      lineBounds.x1 > lineBounds.x0 + 0.3
    ) {
      frac = (xRaw - lineBounds.x0) / (lineBounds.x1 - lineBounds.x0);
    } else if (posRaw !== null) {
      frac = posRaw;
    }

    const beforeRaw = typeof (chordItem && chordItem.before) === 'string' ? chordItem.before : '';
    const anchor = String((chordItem && (chordItem.above || chordItem.syllable || chordItem.word)) || '').trim();

    if (frac !== null && frac >= 1.03) {
      return { strIdx: lyricText.length, trailing: true };
    }
    if (!anchor && frac !== null && frac >= 0.96) {
      return { strIdx: lyricText.length, trailing: true };
    }

    const totalPropW = Math.max(1, measureProportionalVisualWidth(lyricText));
    const expectedPropW = frac !== null
      ? Math.max(0, Math.min(totalPropW, frac * totalPropW))
      : -1;

    let matchedIdx = -1;
    let exactAnchorMatched = false;

    // Priority 1: `before + above` verbatim join match (locks exact split point even with repeated words)
    if (beforeRaw && anchor) {
      const joinedCandidates = [];
      const joined = beforeRaw + anchor;
      let sFrom = Math.max(0, minStrIdx - beforeRaw.length);
      while (sFrom <= lyricText.length - joined.length) {
        const found = lyricText.indexOf(joined, sFrom);
        if (found === -1) break;
        const splitIdx = found + beforeRaw.length;
        if (splitIdx >= minStrIdx) joinedCandidates.push(splitIdx);
        sFrom = found + 1;
      }
      // Also try trimmed `beforeRaw` + optional space + `anchor`
      if (joinedCandidates.length === 0 && beforeRaw.trim()) {
        const bTrim = beforeRaw.trim();
        const altJoined = bTrim + ' ' + anchor;
        let s2 = Math.max(0, minStrIdx - bTrim.length - 1);
        while (s2 <= lyricText.length - altJoined.length) {
          const found = lyricText.indexOf(altJoined, s2);
          if (found === -1) break;
          const splitIdx = found + bTrim.length + 1;
          if (splitIdx >= minStrIdx) joinedCandidates.push(splitIdx);
          s2 = found + 1;
        }
      }
      if (joinedCandidates.length > 0) {
        if (expectedPropW >= 0 && joinedCandidates.length > 1) {
          let best = joinedCandidates[0];
          let bestD = Infinity;
          for (let i = 0; i < joinedCandidates.length; i++) {
            const d = Math.abs(measureProportionalVisualWidth(lyricText.slice(0, joinedCandidates[i])) - expectedPropW);
            if (d < bestD) { bestD = d; best = joinedCandidates[i]; }
          }
          matchedIdx = best;
        } else {
          matchedIdx = joinedCandidates[0];
        }
        exactAnchorMatched = true;
      }
    }

    // Priority 2: `above` exact / tone-insensitive fuzzy match disambiguated by proportional width
    if (matchedIdx < 0 && anchor) {
      const candidates = [];
      let searchFrom = Math.max(0, minStrIdx);
      while (searchFrom <= lyricText.length - anchor.length) {
        const found = lyricText.indexOf(anchor, searchFrom);
        if (found === -1) break;
        candidates.push(found);
        searchFrom = found + 1;
      }

      if (candidates.length === 0) {
        const baseText = stripThaiCombiningWithMap(lyricText);
        const baseAnchor = stripThaiCombiningWithMap(anchor).stripped;
        if (baseAnchor.length >= 1) {
          let sFrom = 0;
          while (sFrom <= baseText.stripped.length - baseAnchor.length) {
            const f = baseText.stripped.indexOf(baseAnchor, sFrom);
            if (f === -1) break;
            const origIdx = baseText.map[f];
            if (origIdx >= minStrIdx) candidates.push(origIdx);
            sFrom = f + 1;
          }
        }
      }

      if (candidates.length === 0 && countVisualChars(anchor) > 2) {
        const prefixEnd = visualColToStringIndex(anchor, 2);
        const prefix = anchor.slice(0, Math.max(2, prefixEnd));
        if (prefix.length >= 2) {
          let sFrom = Math.max(0, minStrIdx);
          while (sFrom <= lyricText.length - prefix.length) {
            const f = lyricText.indexOf(prefix, sFrom);
            if (f === -1) break;
            candidates.push(f);
            sFrom = f + 1;
          }
        }
      }

      if (candidates.length > 0) {
        if (expectedPropW >= 0) {
          let bestCand = candidates[0];
          let bestDist = Infinity;
          for (let i = 0; i < candidates.length; i++) {
            const w = measureProportionalVisualWidth(lyricText.slice(0, candidates[i]));
            const dist = Math.abs(w - expectedPropW);
            if (dist < bestDist) {
              bestDist = dist;
              bestCand = candidates[i];
            }
          }
          const maxAllowedDist = Math.max(7, totalPropW * 0.35);
          if (bestDist <= maxAllowedDist) {
            matchedIdx = bestCand;
            exactAnchorMatched = true;
          }
        } else {
          matchedIdx = candidates[0];
          exactAnchorMatched = true;
        }
      }
    }

    // Priority 3: Geometric fallback using proportional Thai character widths
    if (matchedIdx < 0) {
      if (frac !== null) {
        matchedIdx = proportionalFracToStringIndex(lyricText, frac);
      } else {
        matchedIdx = minStrIdx;
      }
    }

    // When `before+above` or `above` matched cleanly, use maxShift=0 so we only protect
    // leading vowels / combining marks / clusters without drifting away from the exact syllable.
    let snapped = snapIndexToThaiSyllableStart(lyricText, matchedIdx, exactAnchorMatched ? 0 : 2);
    if (snapped < minStrIdx) {
      snapped = Math.min(lyricText.length, minStrIdx);
    }
    return { strIdx: snapped, trailing: false };
  }

  /**
   * Deterministically converts Vision AI structured `lines[]` into pinpoint-aligned ChordPro text.
   */
  function buildChordProFromStructuredLines(lines) {
    if (!Array.isArray(lines) || lines.length === 0) return '';
    const out = [];

    for (let i = 0; i < lines.length; i++) {
      const item = lines[i];
      if (!item || typeof item !== 'object') continue;
      const type = String(item.type || 'lyric').trim().toLowerCase();
      const rawText = String(item.text || '').replace(/\r/g, '');

      if (type === 'blank' || (!rawText.trim() && (!Array.isArray(item.chords) || item.chords.length === 0))) {
        out.push('');
        continue;
      }

      if (type === 'section') {
        const label = cleanSectionName(rawText);
        if (label) out.push('{comment: ' + label + '}');
        continue;
      }

      if (type === 'instrumental') {
        const trimmed = rawText.trim();
        if (/^\[.*\]$/.test(trimmed)) {
          out.push(trimmed);
        } else if (trimmed) {
          out.push('[' + trimmed + ']');
        } else if (Array.isArray(item.chords) && item.chords.length > 0) {
          const barChords = item.chords
            .map(function (c) { return normalizeOcrChordToken(typeof c === 'string' ? c : (c && c.chord) || ''); })
            .filter(isChordToken);
          if (barChords.length > 0) {
            out.push('[| ' + barChords.join(' | ') + ' |]');
          }
        }
        continue;
      }

      // Lyric line with optional structured chords
      const lyricText = rawText.replace(/\s+$/, '');
      const chordsArr = Array.isArray(item.chords) ? item.chords : [];
      if (chordsArr.length === 0) {
        out.push(normalizeThaiLeadingVowelChords(lyricText));
        continue;
      }

      const visualLen = countVisualChars(lyricText);
      const lineBounds = {
        x0: typeof item.x0 === 'number' ? item.x0 : null,
        x1: typeof item.x1 === 'number' ? item.x1 : null
      };
      const placements = [];
      let minStrIdx = 0;

      for (let c = 0; c < chordsArr.length; c++) {
        const chObj = chordsArr[c];
        const rawChord = String(typeof chObj === 'string' ? chObj : ((chObj && chObj.chord) || '')).trim();
        if (!rawChord) continue;

        // Expand grouped/parenthesized trailing chords e.g. "(F#7sus4 F#7)" or "F#7sus4 F#7"
        // so neither chord is ever dropped by single-token validation.
        const singleNorm = normalizeOcrChordToken(rawChord);
        let expandedChords = [];
        if (isChordToken(singleNorm)) {
          expandedChords = [singleNorm];
        } else {
          const strippedGroup = rawChord.replace(/^\(+|\)+$/g, '').trim();
          const subTokens = strippedGroup.split(/[\s,|]+/).filter(Boolean);
          for (let st = 0; st < subTokens.length; st++) {
            const subNorm = normalizeOcrChordToken(subTokens[st]);
            if (isChordToken(subNorm)) expandedChords.push(subNorm);
          }
        }
        if (expandedChords.length === 0) continue;

        const resolved = resolveStructuredChordPosition(lyricText, chObj, minStrIdx, visualLen, lineBounds);
        for (let ec = 0; ec < expandedChords.length; ec++) {
          placements.push({
            chord: expandedChords[ec],
            strIdx: resolved.strIdx,
            trailing: resolved.trailing
          });
        }
        if (!resolved.trailing) {
          minStrIdx = resolved.strIdx;
        }
      }

      if (placements.length === 0) {
        out.push(normalizeThaiLeadingVowelChords(lyricText));
        continue;
      }

      let built = lyricText;
      let trailingStr = '';
      for (let k = placements.length - 1; k >= 0; k--) {
        const p = placements[k];
        if (p.trailing || p.strIdx >= lyricText.length) {
          trailingStr = ' [' + p.chord + ']' + trailingStr;
        } else {
          built = built.slice(0, p.strIdx) + '[' + p.chord + ']' + built.slice(p.strIdx);
        }
      }

      out.push(normalizeThaiLeadingVowelChords((built + trailingStr).replace(/\s+$/, '')));
    }

    return formatChordProStanzaSpacing(out.join('\n').trim());
  }

  /**
   * Formats ChordPro stanza breaks to match Chordtabs layout:
   * - Blank line before section headers (`{comment: ...}`), `*` / `**` / `***` stanzas, and `(*)` / `(**,*)` repeat markers
   * - Blank line after instrumental progression bars (`[| ... |]`) and standalone `(*)` repeat markers
   * - Never creates duplicate consecutive blank lines
   */
  function formatChordProStanzaSpacing(chordProText) {
    if (!chordProText) return '';
    const lines = String(chordProText).replace(/\r\n/g, '\n').split('\n');
    const out = [];
    const STAR_SECTION_RE = /^(?:\[[^\[\]]+\]\s*)*\*{1,3}(?:\s|$|[\u0E00-\u0E7FA-Za-z])/;
    const REPEAT_REF_RE = /^\(\s*\*{1,3}(?:\s*,\s*\*{1,3})*\s*\)$/;
    const INSTRU_LINE_RE = /^\[[^\[\]]*\|[^\[\]]*\](?:\s*(?:x\d+|\(\d+x\)))?$/i;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      const isStar = STAR_SECTION_RE.test(trimmed);
      const isRepeat = REPEAT_REF_RE.test(trimmed);
      const isSection = CHORDPRO_COMMENT_RE.test(trimmed);
      const isInstru = INSTRU_LINE_RE.test(trimmed);

      if (trimmed === '') {
        if (out.length > 0 && out[out.length - 1].trim() !== '') {
          out.push('');
        }
        continue;
      }

      if (out.length > 0) {
        const prev = out[out.length - 1].trim();
        const needBlankBefore =
          ((isStar || isRepeat || isSection) && prev !== '' && !CHORDPRO_COMMENT_RE.test(prev)) ||
          (INSTRU_LINE_RE.test(prev) && !isInstru) ||
          (REPEAT_REF_RE.test(prev));
        if (needBlankBefore) {
          out.push('');
        }
      }

      out.push(line);
    }

    return out.join('\n').trim();
  }

  /* ============================================================================
   * 3.5) Pixel-Exact Chord-Blob Realignment Engine (Computer Vision Lock-On)
   * Directly measures exact ink X-coordinates of every chord blob & every
   * space-separated Thai lyric chunk from the chord sheet image pixels,
   * eliminating LLM horizontal drift & Typhoon OCR whitespace collapse.
   * ============================================================================ */

  function getInkBlobsFromColMask(colHas, x0, x1, maxGapPx) {
    const blobs = [];
    let x = x0;
    while (x <= x1) {
      if (colHas[x]) {
        const bx0 = x;
        let bx1 = x;
        x++;
        while (x <= x1) {
          if (colHas[x]) {
            bx1 = x;
            x++;
          } else {
            let nx = x;
            while (nx <= x1 && !colHas[nx] && (nx - x) < maxGapPx) nx++;
            if (nx <= x1 && colHas[nx]) {
              x = nx;
            } else {
              break;
            }
          }
        }
        blobs.push([bx0, bx1]);
      } else {
        x++;
      }
    }
    return blobs;
  }

  function extractPixelChordLyricPairs(imageData) {
    if (!imageData || !imageData.width || !imageData.height || !imageData.data) return [];
    const w = imageData.width;
    const h = imageData.height;
    const data = imageData.data;

    // Sample 4 corners to detect light vs dark background
    const samplePts = [
      [1, 1],
      [Math.max(1, w - 2), 1],
      [1, Math.max(1, h - 2)],
      [Math.max(1, w - 2), Math.max(1, h - 2)]
    ];
    let bgLumaSum = 0;
    for (let s = 0; s < samplePts.length; s++) {
      const idx = (samplePts[s][1] * w + samplePts[s][0]) * 4;
      bgLumaSum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    }
    const isDarkBg = (bgLumaSum / samplePts.length) < 120;

    // Binary ink projection per row (luma < 145 cleanly strips pastel watermarks!)
    const rowCounts = new Int32Array(h);
    const inkMask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      let cnt = 0;
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const p = (rowOff + x) * 4;
        const luma = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        const isInk = isDarkBg ? (luma > 130) : (luma < 145);
        if (isInk) {
          inkMask[rowOff + x] = 1;
          cnt++;
        }
      }
      rowCounts[y] = cnt;
    }

    // Split on near-empty rows (<= 2 ink pixels) so a single touching Thai tone mark doesn't fuse two lines
    const emptyRowMaxInk = Math.max(1, Math.min(3, Math.round(w * 0.003)));
    const rawBands = [];
    let y = 0;
    while (y < h) {
      if (rowCounts[y] > emptyRowMaxInk) {
        const y0 = y;
        while (y < h && rowCounts[y] > emptyRowMaxInk) y++;
        rawBands.push([y0, y - 1]);
      } else {
        y++;
      }
    }

    // Estimate median single-row height for scale-invariant diacritic merging & tall-band splitting
    const mainHeights = rawBands
      .map(function (b) { return b[1] - b[0] + 1; })
      .filter(function (bh) { return bh >= 7 && bh <= 30; })
      .sort(function (a, b) { return a - b; });
    const medianH = mainHeights.length ? mainHeights[Math.floor(mainHeights.length / 2)] : 12;

    // Split any fused tall band (> 1.75 * medianH) at its deepest horizontal ink valley
    const splitBands = [];
    for (let i = 0; i < rawBands.length; i++) {
      const stack = [rawBands[i]];
      while (stack.length > 0) {
        const cur = stack.pop();
        const bh = cur[1] - cur[0] + 1;
        if (bh > Math.round(medianH * 1.75)) {
          const margin = Math.max(5, Math.round(medianH * 0.45));
          let minVal = Infinity;
          let minY = -1;
          for (let yy = cur[0] + margin; yy <= cur[1] - margin; yy++) {
            if (rowCounts[yy] < minVal) {
              minVal = rowCounts[yy];
              minY = yy;
            }
          }
          // Compute peak ink in band to verify this is a real valley
          let maxVal = 0;
          for (let yy = cur[0]; yy <= cur[1]; yy++) {
            if (rowCounts[yy] > maxVal) maxVal = rowCounts[yy];
          }
          if (minY > cur[0] && minY < cur[1] && minVal <= Math.max(8, Math.round(maxVal * 0.22))) {
            stack.push([minY + 1, cur[1]]);
            stack.push([cur[0], minY - 1]);
            continue;
          }
        }
        splitBands.push(cur);
      }
    }
    splitBands.sort(function (a, b) { return a[0] - b[0]; });

    const diacriticMaxH = Math.max(4, Math.round(medianH * 0.36));
    const diacriticMaxGap = Math.max(3, Math.round(medianH * 0.26));

    // Merge tiny floating Thai upper-vowel / tone-mark slivers into adjacent main band
    const bands = [];
    let bi = 0;
    while (bi < splitBands.length) {
      const y0 = splitBands[bi][0];
      const y1 = splitBands[bi][1];
      const bh = y1 - y0 + 1;
      if (bh <= diacriticMaxH && bi + 1 < splitBands.length) {
        const nextGap = splitBands[bi + 1][0] - y1;
        const nextH = splitBands[bi + 1][1] - splitBands[bi + 1][0] + 1;
        if (nextGap <= diacriticMaxGap && nextH >= Math.max(6, Math.round(medianH * 0.5))) {
          splitBands[bi + 1][0] = y0;
          bi++;
          continue;
        }
      }
      if (bh <= diacriticMaxH && bands.length > 0 && (y0 - bands[bands.length - 1][1]) <= diacriticMaxGap) {
        bands[bands.length - 1][1] = y1;
        bi++;
        continue;
      }
      if (bh >= Math.max(5, Math.round(medianH * 0.42))) {
        bands.push([y0, y1]);
      }
      bi++;
    }

    // Compute horizontal column projection for each band
    const bandObjs = [];
    for (let i = 0; i < bands.length; i++) {
      const y0 = bands[i][0];
      const y1 = bands[i][1];
      const colHas = new Uint8Array(w);
      let x0 = w;
      let x1 = -1;
      let inkCols = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const off = yy * w;
        for (let x = 0; x < w; x++) {
          if (inkMask[off + x]) {
            if (!colHas[x]) {
              colHas[x] = 1;
              inkCols++;
            }
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
          }
        }
      }
      if (x1 < x0 || inkCols < 4) continue;
      const span = Math.max(1, x1 - x0 + 1);
      bandObjs.push({
        y0: y0,
        y1: y1,
        h: y1 - y0 + 1,
        x0: x0,
        x1: x1,
        span: span,
        inkCols: inkCols,
        density: inkCols / span,
        colHas: colHas
      });
    }

    // Pair (chordBand, lyricBand) based on vertical proximity & horizontal density contrast
    const pairs = [];
    for (let i = 0; i < bandObjs.length - 1; i++) {
      const top = bandObjs[i];
      const bot = bandObjs[i + 1];
      const vGap = bot.y0 - top.y1;
      const maxPairGap = Math.max(14, Math.round(bot.h * 1.25));
      const isChordDensity = top.density < 0.56 || (bot.density - top.density >= 0.14 && top.density < 0.66);
      const isLyricWide = bot.span >= Math.max(36, Math.round(w * 0.12)) && bot.density >= 0.46;
      const heightRatioOk = top.h <= bot.h * 1.4 && bot.h <= top.h * 2.2;

      if (vGap >= 0 && vGap <= maxPairGap && isChordDensity && isLyricWide && heightRatioOk) {
        pairs.push({ chordBand: top, lyricBand: bot });
        i++; // consume both bands
      }
    }

    return pairs;
  }

  function findExactChordBlobsForCount(chordBand, targetCount) {
    if (!chordBand || targetCount <= 0) return null;
    const h = Math.max(8, chordBand.h);
    const multipliers = [0.38, 0.48, 0.30, 0.58, 0.68, 0.24, 0.82, 1.0, 1.25, 0.18, 0.14, 0.10];
    const tried = new Set();
    let defaultBlobs = null;
    for (let i = 0; i < multipliers.length; i++) {
      const gap = Math.max(2, Math.round(h * multipliers[i]));
      if (tried.has(gap)) continue;
      tried.add(gap);
      const blobs = getInkBlobsFromColMask(chordBand.colHas, chordBand.x0, chordBand.x1, gap);
      if (i === 0) defaultBlobs = blobs;
      if (blobs.length === targetCount) {
        return blobs;
      }
    }
    return null;
  }

  function getDefaultChordBlobs(chordBand) {
    if (!chordBand) return [];
    const gap = Math.max(3, Math.round(Math.max(8, chordBand.h) * 0.38));
    return getInkBlobsFromColMask(chordBand.colHas, chordBand.x0, chordBand.x1, gap);
  }

  function projectChordBlobToLyricIndex(chordBlob, lyricBand, lyricText, textChunks, pixelChunks, minStrIdx) {
    const cx = chordBlob[0]; // Exact LEFT edge pixel of the chord ink
    const trailingMargin = Math.max(6, Math.round(lyricBand.h * 0.6));

    if (cx > lyricBand.x1 + trailingMargin) {
      return { strIdx: lyricText.length, trailing: true };
    }

    let rawIdx = -1;

    // Mode A: Exact space-separated phrase chunk match (pixelChunks.length === textChunks.length)
    if (pixelChunks && textChunks && pixelChunks.length === textChunks.length && textChunks.length > 0) {
      if (cx <= pixelChunks[0][0]) {
        rawIdx = textChunks[0].start;
      } else {
        for (let p = 0; p < pixelChunks.length; p++) {
          const pc = pixelChunks[p];
          const tc = textChunks[p];
          if (cx >= pc[0] && cx <= pc[1]) {
            const localFrac = (cx - pc[0]) / Math.max(1, pc[1] - pc[0]);
            const localIdx = proportionalFracToStringIndex(tc.text, localFrac);
            rawIdx = tc.start + localIdx;
            break;
          }
          if (p + 1 < pixelChunks.length) {
            const nextPc = pixelChunks[p + 1];
            if (cx > pc[1] && cx < nextPc[0]) {
              const distToPrev = cx - pc[1];
              const distToNext = nextPc[0] - cx;
              rawIdx = distToNext <= distToPrev + 3
                ? textChunks[p + 1].start
                : (tc.start + proportionalFracToStringIndex(tc.text, 0.92));
              break;
            }
          }
        }
        if (rawIdx < 0) {
          const lastTc = textChunks[textChunks.length - 1];
          rawIdx = lastTc.start + proportionalFracToStringIndex(lastTc.text, 0.95);
        }
      }
    } else {
      // Mode B: Full-line proportional Thai projection
      const frac = Math.max(0, Math.min(1, (cx - lyricBand.x0) / Math.max(1, lyricBand.x1 - lyricBand.x0)));
      rawIdx = proportionalFracToStringIndex(lyricText, frac);
    }

    let snapped = snapIndexToThaiSyllableStart(lyricText, rawIdx, 2);
    if (snapped < minStrIdx) {
      snapped = Math.min(lyricText.length, minStrIdx);
    }
    return { strIdx: snapped, trailing: false };
  }

  /**
   * Re-aligns every chord on every lyric line in `chordProText` directly against
   * the actual chord-ink pixel X-coordinates from `imageData`.
   * Safely skips any line whose chord count does not cleanly match a pixel row pair.
   */
  function realignChordProFromImagePixels(chordProText, imageData) {
    const emptyStats = { totalLyricChordLines: 0, realignedLines: 0, totalChords: 0, realignedChords: 0, pixelPairsFound: 0 };
    if (!chordProText || !imageData) {
      return { chordpro_content: String(chordProText || ''), stats: emptyStats };
    }

    const pixelPairs = extractPixelChordLyricPairs(imageData);
    emptyStats.pixelPairsFound = pixelPairs.length;
    if (pixelPairs.length === 0) {
      return { chordpro_content: String(chordProText), stats: emptyStats };
    }

    const lines = String(chordProText).replace(/\r\n/g, '\n').split('\n');
    const chordLyricIndices = [];

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || CHORDPRO_COMMENT_RE.test(trimmed)) continue;
      if (/^\[[^\[\]]+\](?:\s*(?:x\d+|\(\d+x\)))?$/i.test(trimmed)) continue;

      const chordsInLine = [];
      let lyricOnly = '';
      const re = /\[([^\[\]]+)\]/g;
      let lastIdx = 0;
      let m;
      while ((m = re.exec(raw)) !== null) {
        lyricOnly += raw.slice(lastIdx, m.index);
        const norm = normalizeOcrChordToken(m[1].trim());
        if (isChordToken(norm)) {
          chordsInLine.push(norm);
        } else {
          lyricOnly += m[0];
        }
        lastIdx = re.lastIndex;
      }
      lyricOnly += raw.slice(lastIdx);
      const cleanLyric = lyricOnly.replace(/\s+$/, '');
      if (chordsInLine.length > 0 && cleanLyric.trim().length > 0 && /[\u0E00-\u0E7FA-Za-z]/.test(cleanLyric)) {
        chordLyricIndices.push({
          lineIdx: i,
          chords: chordsInLine,
          lyric: cleanLyric
        });
      }
    }

    emptyStats.totalLyricChordLines = chordLyricIndices.length;
    for (let i = 0; i < chordLyricIndices.length; i++) {
      emptyStats.totalChords += chordLyricIndices[i].chords.length;
    }

    if (chordLyricIndices.length === 0) {
      return { chordpro_content: String(chordProText), stats: emptyStats };
    }

    // Sequentially match each ChordPro lyric line to its corresponding pixel (chordBand, lyricBand) pair
    let pairCursor = 0;
    let prevMatchedPair = null;
    let prevMatchedLineIdx = -1;
    const stanzaBreakBeforeLine = new Set();
    for (let li = 0; li < chordLyricIndices.length && pairCursor < pixelPairs.length; li++) {
      const entry = chordLyricIndices[li];
      const k = entry.chords.length;

      let chosenPairIdx = -1;
      let chosenBlobs = null;
      const maxLook = Math.min(pixelPairs.length, pairCursor + 3);
      for (let pi = pairCursor; pi < maxLook; pi++) {
        const blobs = findExactChordBlobsForCount(pixelPairs[pi].chordBand, k);
        if (blobs && blobs.length === k) {
          chosenPairIdx = pi;
          chosenBlobs = blobs;
          break;
        }
      }

      // If exact count missed because OCR dropped 1 chord (e.g. 3 OCR chords vs 4 pixel blobs),
      // still advance cursor when the immediate pixel pair has k+1 blobs and map cleanly.
      if (chosenPairIdx < 0 && pairCursor < pixelPairs.length) {
        const defBlobs = getDefaultChordBlobs(pixelPairs[pairCursor].chordBand);
        if (defBlobs.length === k + 1 && k >= 2) {
          chosenPairIdx = pairCursor;
          // Pick k evenly distributed blobs from the k+1 blobs (preserving left & right endpoints)
          chosenBlobs = [];
          for (let c = 0; c < k; c++) {
            const bIdx = Math.round((c * (defBlobs.length - 1)) / Math.max(1, k - 1));
            chosenBlobs.push(defBlobs[bIdx]);
          }
        }
      }

      if (chosenPairIdx < 0 || !chosenBlobs) {
        continue;
      }

      const pair = pixelPairs[chosenPairIdx];
      pairCursor = chosenPairIdx + 1;

      // Detect Chordtabs visual stanza break directly from vertical pixel gap between consecutive pairs
      if (prevMatchedPair && prevMatchedLineIdx >= 0) {
        const verticalStanzaGap = pair.chordBand.y0 - prevMatchedPair.lyricBand.y1;
        const stanzaThreshold = Math.max(15, Math.round(pair.lyricBand.h * 1.25));
        if (verticalStanzaGap >= stanzaThreshold) {
          let alreadyHasBlank = false;
          for (let bCheck = prevMatchedLineIdx + 1; bCheck < entry.lineIdx; bCheck++) {
            if (!lines[bCheck] || !lines[bCheck].trim()) {
              alreadyHasBlank = true;
              break;
            }
          }
          if (!alreadyHasBlank) {
            stanzaBreakBeforeLine.add(entry.lineIdx);
          }
        }
      }
      prevMatchedPair = pair;
      prevMatchedLineIdx = entry.lineIdx;

      const textChunks = [];
      const chunkRe = /\S+/g;
      let cm;
      while ((cm = chunkRe.exec(entry.lyric)) !== null) {
        textChunks.push({ text: cm[0], start: cm.index, end: cm.index + cm[0].length });
      }

      const lyricBand = pair.lyricBand;
      let pixelChunks = null;
      const chunkGaps = [0.32, 0.26, 0.40, 0.22, 0.50];
      for (let gi = 0; gi < chunkGaps.length; gi++) {
        const gPx = Math.max(3, Math.round(lyricBand.h * chunkGaps[gi]));
        const pChunks = getInkBlobsFromColMask(lyricBand.colHas, lyricBand.x0, lyricBand.x1, gPx);
        if (pChunks.length === textChunks.length) {
          pixelChunks = pChunks;
          break;
        }
      }

      const placements = [];
      let minStrIdx = 0;
      for (let c = 0; c < k; c++) {
        const proj = projectChordBlobToLyricIndex(
          chosenBlobs[c],
          lyricBand,
          entry.lyric,
          textChunks,
          pixelChunks,
          minStrIdx
        );
        placements.push({
          chord: entry.chords[c],
          strIdx: proj.strIdx,
          trailing: proj.trailing
        });
        if (!proj.trailing) {
          minStrIdx = proj.strIdx;
        }
      }

      let built = entry.lyric;
      let trailingStr = '';
      for (let p = placements.length - 1; p >= 0; p--) {
        const pl = placements[p];
        if (pl.trailing || pl.strIdx >= entry.lyric.length) {
          trailingStr = ' [' + pl.chord + ']' + trailingStr;
        } else {
          built = built.slice(0, pl.strIdx) + '[' + pl.chord + ']' + built.slice(pl.strIdx);
        }
      }

      lines[entry.lineIdx] = normalizeThaiLeadingVowelChords((built + trailingStr).replace(/\s+$/, ''));
      emptyStats.realignedLines++;
      emptyStats.realignedChords += k;
    }

    const finalLines = [];
    for (let i = 0; i < lines.length; i++) {
      if (stanzaBreakBeforeLine.has(i) && finalLines.length > 0 && finalLines[finalLines.length - 1].trim() !== '') {
        finalLines.push('');
      }
      finalLines.push(lines[i]);
    }

    return {
      chordpro_content: formatChordProStanzaSpacing(finalLines.join('\n')),
      stats: emptyStats
    };
  }

  async function realignChordProFromImageBlob(chordProText, imageBlob) {
    if (!chordProText || !(typeof Blob !== 'undefined' && imageBlob instanceof Blob)) {
      return { chordpro_content: String(chordProText || ''), stats: null };
    }
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
      return { chordpro_content: String(chordProText), stats: null };
    }
    try {
      const img = await loadBlobAsImage(imageBlob);
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h) return { chordpro_content: String(chordProText), stats: null };
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { chordpro_content: String(chordProText), stats: null };
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      return realignChordProFromImagePixels(chordProText, imageData);
    } catch (_e) {
      return { chordpro_content: String(chordProText), stats: null };
    }
  }

  /* ============================================================================
   * 3.6) Hybrid Per-Line Authentic Lyric Fusion, Chord-Strip Cropper & Nudger
   * ============================================================================ */

  function extractLyricsFromChordtabsHtml(html) {
    if (!html || typeof html !== 'string') return '';
    const m = html.match(/<div[^>]+id=["']divlyric["'][^>]*>([\s\S]*?)<\/div>\s*(?:<div|<script|<\/td|<\/section|<!--)/i)
      || html.match(/id=["']divlyric["'][^>]*>([\s\S]{40,12000})/i);
    if (!m) return '';
    let body = m[1];
    // Strip heading like <h3>เนื้อเพลง ...</h3>
    body = body.replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, '');
    body = body
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:div|p|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
    const lines = body
      .split('\n')
      .map(function (l) { return l.replace(/\s+/g, ' ').trim(); })
      .filter(function (l) { return l.length >= 2 && /[\u0E00-\u0E7FA-Za-z]/.test(l); });
    return lines.join('\n');
  }

  async function fetchChordtabsLyrics(srcUrl) {
    if (!srcUrl || !/^https?:\/\/(?:www\.)?chordtabs\.in\.th\/\d+/i.test(String(srcUrl))) {
      return '';
    }
    try {
      const isCrossOriginBrowser = typeof window !== 'undefined' &&
        window.location &&
        !/chordtabs\.in\.th$/i.test(String(window.location.hostname || ''));
      const fetchUrl = isCrossOriginBrowser
        ? ('https://api.allorigins.win/raw?url=' + encodeURIComponent(String(srcUrl)))
        : String(srcUrl);
      const res = await fetchWithTimeout(fetchUrl, { method: 'GET' }, 3500);
      if (!res || !res.ok) return '';
      const html = await res.text();
      return extractLyricsFromChordtabsHtml(html);
    } catch (_e) {
      return '';
    }
  }

  function normalizeForLyricMatch(str) {
    return String(str || '')
      .replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '')
      .replace(/[\s*•·.,:;!?()\[\]'"\-–—]/g, '')
      .toLowerCase();
  }

  function bigramDiceSimilarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const map = new Map();
    for (let i = 0; i < a.length - 1; i++) {
      const bg = a.slice(i, i + 2);
      map.set(bg, (map.get(bg) || 0) + 1);
    }
    let hits = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const bg = b.slice(i, i + 2);
      const cnt = map.get(bg) || 0;
      if (cnt > 0) {
        hits++;
        map.set(bg, cnt - 1);
      }
    }
    return (2 * hits) / (a.length - 1 + b.length - 1);
  }

  /**
   * Fuses 100% authentic Thai lyrics (e.g. from chordtabs `#divlyric` or song.content)
   * into an OCR/Vision ChordPro draft, fixing OCR typos & bad spacing while preserving
   * chord order and relative positions (ready for Pixel-Exact Lock-On).
   */
  function fuseAuthenticLyricsIntoChordPro(chordProText, authenticLyricsText) {
    if (!chordProText || !authenticLyricsText) {
      return { chordpro_content: String(chordProText || ''), replacedLines: 0 };
    }
    const authLines = String(authenticLyricsText)
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map(function (l) { return l.replace(/\s+/g, ' ').trim(); })
      .filter(function (l) { return l.length >= 4 && /[\u0E00-\u0E7F]/.test(l); });
    if (!authLines.length) {
      return { chordpro_content: String(chordProText), replacedLines: 0 };
    }

    const authNorms = authLines.map(normalizeForLyricMatch);
    const cpLines = String(chordProText).replace(/\r\n/g, '\n').split('\n');
    let replacedLines = 0;

    for (let i = 0; i < cpLines.length; i++) {
      const raw = cpLines[i];
      const trimmed = raw.trim();
      if (!trimmed || CHORDPRO_COMMENT_RE.test(trimmed)) continue;
      if (/^\[[^\[\]]+\](?:\s*(?:x\d+|\(\d+x\)))?$/i.test(trimmed)) continue;

      const chords = [];
      let lyricOnly = '';
      const re = /\[([^\[\]]+)\]/g;
      let last = 0;
      let m;
      while ((m = re.exec(raw)) !== null) {
        lyricOnly += raw.slice(last, m.index);
        const norm = normalizeOcrChordToken(m[1].trim());
        if (isChordToken(norm)) {
          chords.push({ chord: norm, origIdx: lyricOnly.length });
        } else {
          lyricOnly += m[0];
        }
        last = re.lastIndex;
      }
      lyricOnly += raw.slice(last);
      const cleanLyric = lyricOnly.replace(/\s+$/, '');
      if (!/[\u0E00-\u0E7F]/.test(cleanLyric)) continue;

      // Preserve leading repeat marker like "* " or "** "
      const leadMarkMatch = cleanLyric.match(/^(\*+\s+)/);
      const leadMark = leadMarkMatch ? leadMarkMatch[1] : '';
      const coreLyric = leadMark ? cleanLyric.slice(leadMark.length) : cleanLyric;
      const coreNorm = normalizeForLyricMatch(coreLyric);
      if (coreNorm.length < 4) continue;

      let bestIdx = -1;
      let bestSim = 0;
      for (let a = 0; a < authNorms.length; a++) {
        const sim = bigramDiceSimilarity(coreNorm, authNorms[a]);
        if (sim > bestSim) {
          bestSim = sim;
          bestIdx = a;
        }
      }

      if (bestIdx >= 0 && bestSim >= 0.52) {
        const authTarget = leadMark + authLines[bestIdx];
        if (chords.length === 0) {
          cpLines[i] = authTarget;
          replacedLines++;
          continue;
        }
        const oldW = Math.max(1, measureProportionalVisualWidth(cleanLyric));
        const placements = [];
        let minIdx = 0;
        for (let c = 0; c < chords.length; c++) {
          const frac = Math.max(0, Math.min(1, measureProportionalVisualWidth(cleanLyric.slice(0, chords[c].origIdx)) / oldW));
          const isTrailing = chords[c].origIdx >= cleanLyric.length;
          if (isTrailing) {
            placements.push({ chord: chords[c].chord, strIdx: authTarget.length, trailing: true });
          } else {
            let mapped = proportionalFracToStringIndex(authTarget, frac);
            if (mapped < minIdx) mapped = Math.min(authTarget.length, minIdx);
            placements.push({ chord: chords[c].chord, strIdx: mapped, trailing: false });
            minIdx = mapped;
          }
        }
        let built = authTarget;
        let trailingStr = '';
        for (let p = placements.length - 1; p >= 0; p--) {
          const pl = placements[p];
          if (pl.trailing || pl.strIdx >= authTarget.length) {
            trailingStr = ' [' + pl.chord + ']' + trailingStr;
          } else {
            built = built.slice(0, pl.strIdx) + '[' + pl.chord + ']' + built.slice(pl.strIdx);
          }
        }
        cpLines[i] = normalizeThaiLeadingVowelChords((built + trailingStr).replace(/\s+$/, ''));
        replacedLines++;
      }
    }

    return { chordpro_content: cpLines.join('\n'), replacedLines: replacedLines };
  }

  /**
   * Crops ONLY the watermark-stripped chord rows from a chord sheet image into a clean
   * numbered composite strip canvas (1:, 2:, 3:...) for ultra-high-accuracy chord-only OCR.
   */
  async function buildChordStripsCompositeBlob(imageBlob) {
    if (!(typeof Blob !== 'undefined' && imageBlob instanceof Blob)) return null;
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') return null;
    try {
      const img = await loadBlobAsImage(imageBlob);
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h) return null;

      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = w;
      srcCanvas.height = h;
      const srcCtx = srcCanvas.getContext('2d');
      if (!srcCtx) return null;
      srcCtx.fillStyle = '#ffffff';
      srcCtx.fillRect(0, 0, w, h);
      srcCtx.drawImage(img, 0, 0, w, h);

      const imageData = srcCtx.getImageData(0, 0, w, h);
      const pairs = extractPixelChordLyricPairs(imageData);
      if (!pairs.length) return null;

      const padY = 6;
      const labelW = 42;
      const scale = w < 800 ? 1.5 : 1;
      const outW = Math.round((w + labelW) * scale);
      let totalH = padY;
      for (let i = 0; i < pairs.length; i++) {
        totalH += Math.round((pairs[i].chordBand.h + padY * 2) * scale);
      }

      const outCanvas = document.createElement('canvas');
      outCanvas.width = outW;
      outCanvas.height = Math.max(40, totalH);
      const outCtx = outCanvas.getContext('2d');
      if (!outCtx) return null;

      outCtx.fillStyle = '#ffffff';
      outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
      outCtx.font = 'bold ' + Math.round(13 * scale) + 'px ui-monospace, monospace';
      outCtx.textBaseline = 'middle';

      let curY = padY;
      for (let i = 0; i < pairs.length; i++) {
        const cb = pairs[i].chordBand;
        const sy0 = Math.max(0, cb.y0 - 2);
        const sy1 = Math.min(h - 1, cb.y1 + 2);
        const sh = sy1 - sy0 + 1;
        const dh = Math.round(sh * scale);

        outCtx.fillStyle = '#1d4ed8';
        outCtx.fillText(String(i + 1) + ':', 6, curY + Math.round(dh / 2));
        outCtx.drawImage(srcCanvas, 0, sy0, w, sh, Math.round(labelW * scale), curY, Math.round(w * scale), dh);
        curY += dh + Math.round(padY * 2 * scale);
      }

      const outBlob = await new Promise(function (resolve) {
        outCanvas.toBlob(function (b) { resolve(b || null); }, 'image/png');
      });
      return outBlob ? { blob: outBlob, stripCount: pairs.length } : null;
    } catch (_e) {
      return null;
    }
  }

  /**
   * Nudges a specific chord token (`lineIdx`, `chordIdx`) left (-1) or right (+1)
   * by exactly 1 Thai syllable/word start without touching any other chord on the line.
   */
  function nudgeChordBySyllable(chordProText, lineIdx, chordIdx, direction) {
    const dir = direction < 0 ? -1 : 1;
    const lines = String(chordProText || '').replace(/\r\n/g, '\n').split('\n');
    if (lineIdx < 0 || lineIdx >= lines.length) {
      return { chordpro_content: String(chordProText || ''), moved: false };
    }

    const raw = lines[lineIdx];
    const chords = [];
    let lyric = '';
    const re = /\[([^\[\]]+)\]/g;
    let last = 0;
    let m;
    while ((m = re.exec(raw)) !== null) {
      lyric += raw.slice(last, m.index);
      const inner = m[1].trim();
      if (isChordToken(normalizeOcrChordToken(inner))) {
        chords.push({ token: m[0], strIdx: lyric.length });
      } else {
        lyric += m[0];
      }
      last = re.lastIndex;
    }
    lyric += raw.slice(last);

    if (chordIdx < 0 || chordIdx >= chords.length || !lyric.length) {
      return { chordpro_content: String(chordProText || ''), moved: false };
    }

    const starts = getThaiSyllableStarts(lyric);
    // Include end-of-line as a valid trailing stop
    if (starts[starts.length - 1] !== lyric.length) {
      starts.push(lyric.length);
    }

    const curIdx = chords[chordIdx].strIdx;
    let targetIdx = curIdx;

    if (dir < 0) {
      for (let i = starts.length - 1; i >= 0; i--) {
        if (starts[i] < curIdx) {
          targetIdx = starts[i];
          break;
        }
      }
      // Do not cross previous chord
      if (chordIdx > 0 && targetIdx < chords[chordIdx - 1].strIdx) {
        targetIdx = chords[chordIdx - 1].strIdx;
      }
    } else {
      for (let i = 0; i < starts.length; i++) {
        if (starts[i] > curIdx) {
          targetIdx = starts[i];
          break;
        }
      }
      // Do not cross next chord
      if (chordIdx + 1 < chords.length && targetIdx > chords[chordIdx + 1].strIdx) {
        targetIdx = chords[chordIdx + 1].strIdx;
      }
    }

    if (targetIdx === curIdx) {
      return { chordpro_content: lines.join('\n'), moved: false };
    }

    chords[chordIdx].strIdx = targetIdx;

    // Reconstruct line cleanly
    let built = lyric;
    for (let i = chords.length - 1; i >= 0; i--) {
      const idx = Math.max(0, Math.min(built.length, chords[i].strIdx));
      built = built.slice(0, idx) + chords[i].token + built.slice(idx);
    }

    lines[lineIdx] = normalizeThaiLeadingVowelChords(built);
    return {
      chordpro_content: lines.join('\n'),
      moved: true,
      lineIdx: lineIdx,
      chordIdx: chordIdx,
      newStrIdx: targetIdx
    };
  }

  const BUILTIN_OCR_CORRECTIONS = [
    { wrong: '6 ทาล ]7', right: 'Gmaj7' },
    { wrong: '6 ทาล 7', right: 'Gmaj7' },
    { wrong: '6 ทาล]7', right: 'Gmaj7' },
    { wrong: '6ทาล]7', right: 'Gmaj7' },
    { wrong: '8 ทา 7', right: 'Bmaj7' },
    { wrong: '8ทา7', right: 'Bmaj7' },
    { wrong: 'คิเทา 7 0', right: 'Cmaj7' },
    { wrong: 'คิเทา 7', right: 'Cmaj7' },
    { wrong: 'คิเทา7', right: 'Cmaj7' },
    { wrong: '0 รนร 4', right: 'Dsus4' },
    { wrong: '0 รนร 2', right: 'Dsus2' },
    { wrong: '0รนร4', right: 'Dsus4' },
    { wrong: '0รนร2', right: 'Dsus2' },
    { wrong: '0 รนร', right: 'Dsus' },
    { wrong: '05 นร 2 87', right: 'Dsus2 B7' },
    { wrong: '05 นร 2', right: 'Dsus2' },
    { wrong: 'อ๒กา 7', right: 'Emaj7' },
    { wrong: 'โทรไหน', right: 'Intro' },
    { wrong: 'Am7 0', right: 'Am7' },
    { wrong: '(Fmaj7z)', right: 'Fmaj7' },
    { wrong: 'Fmaj7z', right: 'Fmaj7' },
    { wrong: 'อย าก', right: 'อยาก' }
  ];

  const OCR_PHRASE_RULES = [
    // Gmaj7 / Gmaj variants
    { pattern: /(?:6[ \t]*ทาล[ \t]*\]?7|6[ \t]*ทา[ \t]*7|6ทาล\]?7)/gi, replace: 'Gmaj7' },
    { pattern: /(?:6[ \t]*ทาล|6ทาล)/gi, replace: 'Gmaj' },
    { pattern: /(?:6[ \t]*ทา|6ทา)(?=[^\u0E00-\u0E7FA-Za-z0-9]|$)/gi, replace: 'Gmaj' },

    // Bmaj7 / Bmaj variants
    { pattern: /(?:8[ \t]*ทา[ \t]*\]?7|8[ \t]*ทา[ \t]*7|8ทา7)/gi, replace: 'Bmaj7' },
    { pattern: /(?:8[ \t]*ทา|8ทา)(?=[^\u0E00-\u0E7FA-Za-z0-9]|$)/gi, replace: 'Bmaj' },

    // Cmaj7 / Cmaj variants
    { pattern: /(?:คิเทา[ \t]*7[ \t]*0?|คิเทา7|คิเฑา[ \t]*7)/gi, replace: 'Cmaj7' },
    { pattern: /(?:คิเทา|คิเฑา)/gi, replace: 'Cmaj' },

    // Dsus variants
    { pattern: /(?:05[ \t]*นร[ \t]*2[ \t]*87|05[ \t]*นร[ \t]*2[ \t]*B7)/gi, replace: 'Dsus2 B7' },
    { pattern: /(?:0[ \t]*รนร[ \t]*4|0รนร4)/gi, replace: 'Dsus4' },
    { pattern: /(?:0[ \t]*รนร[ \t]*2|0รนร2|05[ \t]*นร[ \t]*2)/gi, replace: 'Dsus2' },
    { pattern: /(?:0[ \t]*รนร|0[ \t]*นร)/gi, replace: 'Dsus' },

    // Emaj7 / Emaj variants
    { pattern: /(?:อ๒กา[ \t]*7|อ๒กา7)/gi, replace: 'Emaj7' },
    { pattern: /(?:อ๒กา|อ๒)/gi, replace: 'Emaj' },

    // Sections
    { pattern: /(?:โทรไหน)/gi, replace: 'Intro' },
    { pattern: /(?:เอาโทร|0utro)/gi, replace: 'Outro' },
    { pattern: /(?:โซโล่|5olo)/gi, replace: 'Solo' },
    { pattern: /(?:ฮุค|ท่อนฮุก)/gi, replace: 'Chorus' },
    { pattern: /(?:อินโทร)/gi, replace: 'Intro' },

    // Complex chords & fixes
    { pattern: /\bFn[ \t]*['"”’‘]?\b/gi, replace: 'F' },
    { pattern: /_([A-G][#b]?(?:m|maj|min|sus|dim|add|aug|7|\d+)?)\b/g, replace: '$1' },
    { pattern: /(?:๑[ \t]*ท|๑ท)(?=[ \t\r\n/|\]]|$)/g, replace: 'Gm' },
    { pattern: /\b๑m\b/g, replace: 'Gm' },
    { pattern: /\bGท\b/g, replace: 'Gm' },
    { pattern: /\bGm[ \t]+(?:6[ \t]*0|[o0]|Cc)\b/gi, replace: 'Gm C' },
    { pattern: /\b6[ \t]*0\b/g, replace: 'C' },
    { pattern: /\bCc[ \t]+[\u0E01-\u0E2E]\b/gi, replace: 'C' },
    { pattern: /\bCc\b/g, replace: 'C' },
    { pattern: /\bCC\b/g, replace: 'C' },
    { pattern: /\b([A-G][#b]?(?:m|maj|min|sus|dim|add|aug|7)?)[ \t]+[o0]\b/g, replace: '$1 C' },
    { pattern: /(?:F#rn7b5|F#m7b5z)/gi, replace: 'F#m7b5' },
    { pattern: /(?:Fmaj7z)/gi, replace: 'Fmaj7' },
    { pattern: /\((Fmaj7)\)D\b/g, replace: 'Fmaj7 D' },
    { pattern: /\bAm7[ \t]+0\b/g, replace: 'Am7' },
    { pattern: /\bBm[ \t]*7\b/g, replace: 'Bm7' },
    { pattern: /\b([A-G][#b]?)m[ \t]*7\b/g, replace: '$1m7' },
    { pattern: /\b([A-G][#b]?)maj[ \t]*7\b/g, replace: '$1maj7' },
    { pattern: /\b([A-G][#b]?)sus[ \t]*4\b/g, replace: '$1sus4' },
    { pattern: /\b([A-G][#b]?)sus[ \t]*2\b/g, replace: '$1sus2' },

    // Repeat counts: ( 3 Times) -> (x3)
    { pattern: /\([ \t]*(\d+)[ \t]*(?:Times|รอบ|เที่ยว)[ \t]*\)/gi, replace: '(x$1)' },
    { pattern: /\b(\d+)[ \t]*(?:Times|รอบ|เที่ยว)\b/gi, replace: '(x$1)' }
  ];

  function sanitizeChordLineText(line) {
    if (!line || typeof line !== 'string') return '';
    let t = line;
    for (let i = 0; i < OCR_PHRASE_RULES.length; i++) {
      const r = OCR_PHRASE_RULES[i];
      t = t.replace(r.pattern, r.replace);
    }
    return t;
  }

  /**
   * Aggressively purges non-chord garbage, stray OCR numbers (0, 05, ]7, 87),
   * and corrupted Thai misreads from chord progressions and ChordPro lines.
   */
  function cleanOcrArtifacts(text, userRules) {
    if (!text || typeof text !== 'string') return '';
    let out = String(text).replace(/\r\n/g, '\n');

    const allRules = BUILTIN_OCR_CORRECTIONS.concat(Array.isArray(userRules) ? userRules : []);
    for (let i = 0; i < allRules.length; i++) {
      const rule = allRules[i];
      if (!rule || !rule.wrong || !rule.right || rule.wrong === rule.right) continue;
      if (out.indexOf(rule.wrong) !== -1) {
        out = out.split(rule.wrong).join(rule.right);
      }
    }

    const lines = out.split('\n');
    const cleanedLines = [];

    for (let i = 0; i < lines.length; i++) {
      let l = lines[i];
      const trimmed = l.trim();
      if (!trimmed) {
        cleanedLines.push('');
        continue;
      }

      // Only apply OCR_PHRASE_RULES on lines without Thai characters (chord/section lines) so Thai lyrics are never mutated
      if (!/[\u0E00-\u0E7F]/.test(l)) {
        l = sanitizeChordLineText(l);
      }

      // 1) Line with ChordPro brackets [Chord]
      if (/\[[^\]]+\]/.test(l)) {
        l = l.replace(/\[([^\]]+)\]/g, function (full, inner) {
          const inTrim = sanitizeChordLineText(inner).trim();
          if (/^(?:Pre[- ]?Chorus|Intro|Verse|Chorus|Hook|Solo|Bridge|Outro|Interlude|End|Coda)(?:\s*\d+)?$/i.test(inTrim)) {
            return '{comment: ' + inTrim + '}';
          }
          if (/^\(?x\d+\)?$/i.test(inTrim) || /^\d+x$/i.test(inTrim)) {
            return '[' + inTrim + ']';
          }
          if (inTrim.indexOf('|') !== -1 || inTrim.indexOf(' ') !== -1 || inTrim.indexOf('/') !== -1) {
            const toks = inTrim.split(/\s+/).filter(Boolean);
            const validToks = [];
            for (let j = 0; j < toks.length; j++) {
              const tk = toks[j];
              if (/^[|/%-]+$/.test(tk) || /^\(?x\d+\)?$/i.test(tk) || /^\d+x$/i.test(tk)) {
                validToks.push(tk.indexOf('/') !== -1 ? '/' : tk);
              } else {
                const norm = normalizeOcrChordToken(tk);
                if (isChordToken(norm)) {
                  validToks.push(norm);
                } else if (tk === '87') {
                  validToks.push('B7');
                }
              }
            }
            return validToks.length > 0 ? '[' + validToks.join(' ') + ']' : '';
          }

          const norm = normalizeOcrChordToken(inTrim);
          if (isChordToken(norm)) return '[' + norm + ']';
          if (inTrim === '87') return '[B7]';
          const subChords = inTrim.split(/\s+/).map(normalizeOcrChordToken).filter(isChordToken);
          if (subChords.length > 0) {
            return subChords.map(function (c) { return '[' + c + ']'; }).join(' ');
          }
          return '';
        });
        cleanedLines.push(normalizeThaiLeadingVowelChords(l));
        continue;
      }

      // 2) Instrumental section line e.g. "Intro / Gmaj7 Bm7 / Cmaj7 / (x3) /"
      const secPref = trimmed.match(SECTION_PREFIX_RE);
      if (secPref) {
        const secName = cleanSectionName(secPref[1]);
        const chordPart = secPref[2];
        const toks = chordPart.split(/\s+/).filter(Boolean);
        const validToks = [];
        let chordHits = 0;

        for (let j = 0; j < toks.length; j++) {
          const tk = toks[j];
          if (/^[|/\\–—]+$/.test(tk) || /^\(x\d+\)$/i.test(tk) || /^x\d+$/i.test(tk)) {
            validToks.push(tk.indexOf('/') !== -1 ? '/' : tk);
          } else {
            const norm = normalizeOcrChordToken(tk);
            if (isChordToken(norm)) {
              chordHits++;
              validToks.push(norm);
            } else if (tk === '87') {
              chordHits++;
              validToks.push('B7');
            }
          }
        }

        if (chordHits > 0) {
          cleanedLines.push((secName ? secName + ' : ' : '') + validToks.join(' '));
          continue;
        }
      }

      // 3) Chord-only progression line
      const toks = trimmed.split(/\s+/).filter(Boolean);
      let chordCount = 0;
      let meaningfulCount = 0;
      for (let j = 0; j < toks.length; j++) {
        const tk = toks[j];
        if (CHORD_LINE_DECOR_RE.test(tk)) continue;
        meaningfulCount++;
        const norm = normalizeOcrChordToken(tk);
        if (isChordToken(norm) || tk === '87') chordCount++;
      }

      if (meaningfulCount > 0 && chordCount / meaningfulCount >= 0.5) {
        const pureChords = [];
        for (let j = 0; j < toks.length; j++) {
          const tk = toks[j];
          if (/^[|/\\–—]+$/.test(tk) || /^\(x\d+\)$/i.test(tk) || /^x\d+$/i.test(tk)) {
            pureChords.push(tk.indexOf('/') !== -1 ? '/' : tk);
          } else {
            const norm = normalizeOcrChordToken(tk);
            if (isChordToken(norm)) {
              pureChords.push(norm);
            } else if (tk === '87') {
              pureChords.push('B7');
            }
          }
        }
        cleanedLines.push(pureChords.join(' '));
        continue;
      }

      cleanedLines.push(l);
    }

    return normalizeThaiLeadingVowelChords(cleanedLines.join('\n'));
  }

  function classifyTextLine(line) {
    const rawTrimmed = String(line || '').trim();
    if (!rawTrimmed) return 'blank';

    const trimmed = sanitizeChordLineText(rawTrimmed);
    if (CHORDPRO_COMMENT_RE.test(trimmed) || SECTION_ONLY_RE.test(trimmed)) return 'section';

    if (/\[[^\]]+\]/.test(trimmed)) {
      return 'mixed';
    }

    const secPref = trimmed.match(SECTION_PREFIX_RE);
    if (secPref) {
      const restTokens = secPref[2].trim().split(/\s+/).filter(Boolean);
      const chordHits = restTokens.filter(function (tok) {
        return isChordToken(normalizeOcrChordToken(tok)) || tok === '87';
      }).length;
      if (chordHits > 0) return 'mixed';
      return 'section';
    }

    const rawTokens = trimmed.split(/\s+/).filter(Boolean);
    if (!rawTokens.length) return 'blank';

    let chordCount = 0;
    let meaningfulCount = 0;

    for (let i = 0; i < rawTokens.length; i++) {
      const tok = rawTokens[i];
      if (CHORD_LINE_DECOR_RE.test(tok)) continue;
      meaningfulCount++;
      const norm = normalizeOcrChordToken(tok);
      if (isChordToken(norm) || tok === '87') chordCount++;
    }

    if (chordCount > 0 && meaningfulCount > 0 && chordCount / meaningfulCount >= 0.5) {
      return 'chord';
    }

    if (THAI_CHAR_RE.test(trimmed)) {
      return 'lyric';
    }

    return 'lyric';
  }

  function extractChordsFromText(text) {
    const chords = [];
    const lines = String(text || '').split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const type = classifyTextLine(line);

      if (type === 'mixed') {
        const inlineRe = /\[([^\]]+)\]/g;
        let m;
        let foundInline = false;
        while ((m = inlineRe.exec(line)) !== null) {
          const innerParts = m[1].split(/[\s|]+/).filter(Boolean);
          for (let p = 0; p < innerParts.length; p++) {
            const norm = normalizeOcrChordToken(innerParts[p]);
            if (isChordToken(norm)) {
              chords.push(norm);
              foundInline = true;
            }
          }
        }
        if (!foundInline) {
          const secPref = line.match(SECTION_PREFIX_RE);
          const rest = secPref ? secPref[2] : line;
          const toks = rest.split(/\s+/);
          for (let j = 0; j < toks.length; j++) {
            const norm = normalizeOcrChordToken(toks[j]);
            if (isChordToken(norm)) chords.push(norm);
          }
        }
      } else if (type === 'chord') {
        const toks = line.trim().split(/\s+/);
        for (let j = 0; j < toks.length; j++) {
          const norm = normalizeOcrChordToken(toks[j]);
          if (isChordToken(norm)) chords.push(norm);
        }
      }
    }

    return chords;
  }

  function uniqueChords(chordList) {
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < chordList.length; i++) {
      const c = chordList[i];
      if (c && !seen[c]) {
        seen[c] = true;
        out.push(c);
      }
    }
    return out;
  }

  /* ============================================================================
   * 4) Monospace <-> ChordPro Conversion & Transposition
   * ============================================================================ */

  function extractChordPositions(chordLine) {
    const sanitized = sanitizeChordLineText(chordLine);
    const positions = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(sanitized)) !== null) {
      const raw = m[0];
      if (CHORD_LINE_DECOR_RE.test(raw)) continue;
      const norm = normalizeOcrChordToken(raw);
      if (isChordToken(norm)) {
        positions.push({ chord: norm, col: m.index });
      } else if (raw === '87') {
        positions.push({ chord: 'B7', col: m.index });
      }
    }
    return positions;
  }

  function cleanSectionName(rawSection) {
    const dir = String(rawSection || '').match(CHORDPRO_COMMENT_RE);
    if (dir) return dir[1].trim();
    return String(rawSection || '')
      .replace(/^[\[\(\*\/\\\s]+/, '')
      .replace(/[\]\)\*:\/\\\s]+$/, '')
      .trim();
  }

  function convertMonospaceToChordPro(monospaceText) {
    const cleaned = cleanOcrArtifacts(monospaceText);
    const lines = String(cleaned || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const type = classifyTextLine(line);

      if (type === 'section') {
        if (CHORDPRO_COMMENT_RE.test(line)) {
          out.push(line.trim());
        } else {
          const secLabel = cleanSectionName(line);
          out.push(secLabel ? '{comment: ' + secLabel + '}' : line);
        }
        continue;
      }

      if (type === 'chord') {
        const chordPositions = extractChordPositions(line);
        const nextLine = i + 1 < lines.length ? lines[i + 1] : null;
        const nextType = nextLine !== null ? classifyTextLine(nextLine) : 'blank';

        if (nextType === 'lyric' && chordPositions.length > 0) {
          let result = nextLine;
          const insertions = chordPositions.map(function (cp) {
            return {
              chord: cp.chord,
              strIdx: visualColToStringIndex(nextLine, cp.col),
              col: cp.col
            };
          });

          const lyricVisualLen = countVisualChars(nextLine);
          let trailingChords = '';

          for (let k = insertions.length - 1; k >= 0; k--) {
            const ins = insertions[k];
            if (ins.col >= lyricVisualLen) {
              trailingChords = ' [' + ins.chord + ']' + trailingChords;
            } else {
              result =
                result.slice(0, ins.strIdx) +
                '[' + ins.chord + ']' +
                result.slice(ins.strIdx);
            }
          }

          out.push(normalizeThaiLeadingVowelChords((result + trailingChords).replace(/\s+$/, '')));
          i++;
        } else if (chordPositions.length > 0) {
          // Standalone instrumental progression -> [| C | G/B | Am7 | F |]
          const barChords = chordPositions.map(function (cp) { return cp.chord; }).join(' | ');
          out.push('[| ' + barChords + ' |]');
        } else {
          out.push(line);
        }
      } else if (type === 'mixed') {
        const secPref = line.match(SECTION_PREFIX_RE);
        if (secPref && !/\[[A-G|#b]/.test(line)) {
          const progChords = [];
          secPref[2].replace(/\S+/g, function (tok) {
            const norm = normalizeOcrChordToken(tok);
            if (isChordToken(norm)) progChords.push(norm);
            return tok;
          });
          if (progChords.length > 0) {
            out.push('{comment: ' + secPref[1].trim() + '}');
            out.push('[| ' + progChords.join(' | ') + ' |]');
          } else {
            out.push(line);
          }
        } else {
          out.push(normalizeThaiLeadingVowelChords(line));
        }
      } else {
        out.push(line);
      }
    }

    return out.join('\n');
  }

  /**
   * Converts ChordPro (`[C]เธอทำให้ฉัน[Em7]รู้สึก`) back into 2-line monospace format
   * for backward compatibility with legacy monospace viewers & plain text exports.
   */
  function convertChordProToMonospace(chordProText) {
    const lines = String(chordProText || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      if (!trimmed) {
        out.push('');
        continue;
      }

      const commentMatch = trimmed.match(CHORDPRO_COMMENT_RE);
      if (commentMatch) {
        out.push('[' + commentMatch[1].trim() + ']');
        continue;
      }

      if (/^\{\s*(?:title|t|artist|subtitle|key|k)\s*:/i.test(trimmed)) {
        continue;
      }

      // Instrumental bracket block e.g. [| C | G/B | Am7 | F |]
      const instruBlock = trimmed.match(/^\[([^\[\]]+)\](?:\s*(x\d+))?$/i);
      if (instruBlock && !isChordToken(instruBlock[1].trim()) && /[|\s]/.test(instruBlock[1])) {
        out.push(instruBlock[1].trim() + (instruBlock[2] ? ' ' + instruBlock[2] : ''));
        continue;
      }

      if (!/\[[^\]]+\]/.test(rawLine)) {
        out.push(rawLine);
        continue;
      }

      let lyricLine = '';
      const positioned = [];
      const re = /\[([^\]]+)\]/g;
      let lastIdx = 0;
      let m;

      while ((m = re.exec(rawLine)) !== null) {
        const chunk = rawLine.slice(lastIdx, m.index);
        lyricLine += chunk;
        const inner = m[1].trim();
        if (isChordToken(inner)) {
          positioned.push({ chord: inner, col: countVisualChars(lyricLine) });
        } else {
          lyricLine += m[0];
        }
        lastIdx = re.lastIndex;
      }
      lyricLine += rawLine.slice(lastIdx);

      if (positioned.length > 0) {
        const chordLine = renderPositionedChords(positioned);
        if (lyricLine.trim()) {
          out.push(chordLine);
          out.push(lyricLine);
        } else {
          out.push(chordLine);
        }
      } else {
        out.push(lyricLine);
      }
    }

    return out.join('\n');
  }

  function transposeChordLinePreservingColumns(line, shift, useFlat) {
    return line.replace(/(\S+)([ \t]*)/g, function (full, tok, spaces) {
      if (CHORD_LINE_DECOR_RE.test(tok)) return full;
      const norm = normalizeOcrChordToken(tok);
      if (!isChordToken(norm)) return full;

      const transposed = transposeChord(norm, shift, useFlat);
      const diff = transposed.length - tok.length;

      if (diff === 0 || !spaces) return transposed + spaces;
      if (diff > 0) {
        const removable = Math.max(0, spaces.length - 1);
        const removeCount = Math.min(diff, removable);
        return transposed + spaces.slice(removeCount);
      }
      return transposed + spaces + ' '.repeat(-diff);
    });
  }

  function transposeMonospaceText(text, shift, originalKey) {
    const s = parseInt(shift, 10) || 0;
    if (!text || s === 0) return text || '';

    const key = originalKey || detectOriginalKey(extractChordsFromText(text), text);
    const useFlat = preferFlat(key, s);
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');

    return lines
      .map(function (line) {
        const type = classifyTextLine(line);
        if (type === 'chord') {
          return transposeChordLinePreservingColumns(line, s, useFlat);
        }
        if (type === 'mixed') {
          if (/\[[^\]]+\]/.test(line)) {
            return transposeChordProText(line, s, key);
          }
          const secPref = line.match(SECTION_PREFIX_RE);
          if (secPref) {
            const prefixLen = line.indexOf(secPref[2]);
            return line.slice(0, prefixLen) + transposeChordLinePreservingColumns(secPref[2], s, useFlat);
          }
        }
        return line;
      })
      .join('\n');
  }

  function transposeChordProText(text, shift, originalKey, accidentalMode) {
    if (global.MellowChordTextViewer && typeof global.MellowChordTextViewer.transposeChordPro === 'function') {
      return global.MellowChordTextViewer.transposeChordPro(text, shift, originalKey, accidentalMode || 'auto');
    }
    const s = parseInt(shift, 10) || 0;
    if (!text || s === 0) return text || '';

    const key = originalKey || detectOriginalKey(extractChordsFromText(text), text);
    const useFlat = accidentalMode === 'flat' ? true : (accidentalMode === 'sharp' ? false : preferFlat(key, s));

    return String(text).replace(/\[([^\]]+)\]/g, function (full, inner) {
      const trimmed = inner.trim();
      if (isChordToken(trimmed)) {
        return '[' + transposeChord(trimmed, s, useFlat) + ']';
      }
      // Handle instrumental bar blocks [| C | G/B | Am7 | F |]
      let changed = false;
      const mapped = inner.replace(/[A-G][#b]?[^\s|\]]*/g, function (tok) {
        const norm = normalizeOcrChordToken(tok);
        if (isChordToken(norm)) {
          changed = true;
          return transposeChord(norm, s, useFlat);
        }
        return tok;
      });
      return changed ? '[' + mapped + ']' : full;
    });
  }

  /* ============================================================================
   * 5) Dynamic Learning Memory (`chord_parser_memory`) & System Prompt Builder
   * ============================================================================ */

  function readLocalMemory() {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(MEMORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_e) {
      return [];
    }
  }

  function writeLocalMemory(entries) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(MEMORY_KEY, JSON.stringify(entries));
    } catch (_e) {}
  }

  function pruneLocalMemoryList(entries) {
    const grouped = Object.create(null);
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (!item || !item.entry_type) continue;
      const k = (item.source_domain || 'chordtabs') + '::' + item.entry_type;
      if (!grouped[k]) grouped[k] = [];
      grouped[k].push(item);
    }

    const out = [];
    const keys = Object.keys(grouped);
    for (let k = 0; k < keys.length; k++) {
      const bucket = grouped[keys[k]];
      bucket.sort(function (a, b) {
        const qDiff = (b.quality_score || 0) - (a.quality_score || 0);
        if (qDiff !== 0) return qDiff;
        return (Date.parse(b.updated_at || 0) || 0) - (Date.parse(a.updated_at || 0) || 0);
      });
      const kept = bucket.slice(0, MAX_MEMORY_PER_DOMAIN);
      for (let j = 0; j < kept.length; j++) out.push(kept[j]);
    }
    return out;
  }

  /**
   * Builds the dynamic section injected into {{DYNAMIC_LEARNED_RULES_AND_EXAMPLES_FROM_DB}}
   */
  function buildDynamicMemorySection(sourceDomain, correctionRules, verifiedExamples) {
    const domain = sourceDomain || 'chordtabs';
    const rules = Array.isArray(correctionRules) ? correctionRules : [];
    const examples = Array.isArray(verifiedExamples) ? verifiedExamples : [];
    const lines = [];

    if (rules.length > 0) {
      lines.push('LEARNED CORRECTION RULES (from previously verified "' + domain + '" sheets — DO NOT repeat these mistakes):');
      const cappedRules = rules.slice(0, 15);
      for (let i = 0; i < cappedRules.length; i++) {
        const r = cappedRules[i];
        const reasonSuffix = r.reason ? ' (' + r.reason + ')' : '';
        lines.push('- Mistake #' + (i + 1) + ': "' + r.wrong + '" -> MUST be "' + r.right + '"' + reasonSuffix);
      }
    }

    if (examples.length > 0) {
      if (lines.length > 0) lines.push('');
      lines.push('VERIFIED FEW-SHOT CHORDPRO EXAMPLES (style reference for "' + domain + '"):');
      const cappedExamples = examples.slice(0, 3);
      for (let j = 0; j < cappedExamples.length; j++) {
        const ex = cappedExamples[j];
        lines.push(
          'Example #' + (j + 1) + ' [Source: ' + (ex.source_domain || domain) +
          ', Key: ' + (ex.original_key || 'C') + ']:\n' +
          String(ex.verified_chordpro || '').trim()
        );
      }
    }

    return lines.join('\n');
  }

  /**
   * Generates the full Vision AI System Prompt with dynamic rules & verified examples injected.
   */
  function buildVisionSystemPrompt(memoryContext) {
    const ctx = memoryContext || {};
    const dynamicSection = buildDynamicMemorySection(
      ctx.sourceDomain || 'chordtabs',
      ctx.correctionRules || [],
      ctx.verifiedExamples || []
    );
    return VISION_SYSTEM_PROMPT_TEMPLATE.replace(
      '{{DYNAMIC_LEARNED_RULES_AND_EXAMPLES_FROM_DB}}',
      dynamicSection
    ).trim();
  }

  /**
   * Fetches learned rules and verified few-shot examples from Supabase `chord_parser_memory`
   * merged with local offline memory for `sourceDomain`.
   */
  async function fetchParserMemory(sourceDomain) {
    const domain = String(sourceDomain || 'chordtabs').trim().toLowerCase() || 'chordtabs';
    let rows = readLocalMemory().filter(function (r) {
      return r && (r.source_domain === domain || r.source_domain === 'general');
    });

    const sb = backendDeps.getSupabase();
    if (sb && backendDeps.isCloudActive()) {
      try {
        const res = await sb
          .from('chord_parser_memory')
          .select('*')
          .in('source_domain', [domain, 'general'])
          .order('quality_score', { ascending: false })
          .order('updated_at', { ascending: false })
          .limit(20);

        if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
          // Merge remote + local by id / song_id+entry_type
          const mergedMap = new Map();
          res.data.concat(rows).forEach(function (item) {
            const key = item.id || ((item.song_id || '') + ':' + item.entry_type + ':' + (item.verified_chordpro || '').slice(0, 40));
            if (!mergedMap.has(key)) mergedMap.set(key, item);
          });
          rows = Array.from(mergedMap.values());
        }
      } catch (_err) {
        // Graceful fallback to local memory when offline or table unmigrated
      }
    }

    rows.sort(function (a, b) {
      const qDiff = (b.quality_score || 0) - (a.quality_score || 0);
      if (qDiff !== 0) return qDiff;
      return (Date.parse(b.updated_at || 0) || 0) - (Date.parse(a.updated_at || 0) || 0);
    });

    const ruleSeen = Object.create(null);
    const correctionRules = [];
    const verifiedExamples = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (Array.isArray(row.correction_rules)) {
        for (let r = 0; r < row.correction_rules.length; r++) {
          const rule = row.correction_rules[r];
          if (rule && rule.wrong && rule.right && rule.wrong !== rule.right) {
            const sig = rule.wrong + '=>' + rule.right;
            if (!ruleSeen[sig]) {
              ruleSeen[sig] = true;
              correctionRules.push(rule);
            }
          }
        }
      }
      if (row.entry_type === 'few_shot_example' && row.verified_chordpro && row.verified_chordpro.trim()) {
        verifiedExamples.push({
          id: row.id,
          source_domain: row.source_domain || domain,
          song_id: row.song_id || '',
          song_title: row.song_title || '',
          original_key: row.original_key || 'C',
          verified_chordpro: row.verified_chordpro.trim(),
          quality_score: row.quality_score || 100
        });
      }
    }

    return {
      sourceDomain: domain,
      correctionRules: correctionRules.slice(0, 15),
      verifiedExamples: verifiedExamples.slice(0, 3),
      allDomainExamplesCount: verifiedExamples.length,
      entries: rows
    };
  }

  function stripChordsFromChordProLine(line) {
    return String(line || '')
      .replace(/\[[^\[\]]+\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Computes character overlap similarity (0..1) to pair raw vs verified lines.
   */
  function textSimilarity(a, b) {
    if (!a && !b) return 1;
    if (!a || !b) return 0;
    if (a === b) return 1;
    const bigramsA = new Set();
    for (let i = 0; i < a.length - 1; i++) bigramsA.add(a.slice(i, i + 2));
    if (bigramsA.size === 0) return a === b ? 1 : 0;
    let hits = 0;
    let totalB = 0;
    for (let j = 0; j < b.length - 1; j++) {
      totalB++;
      if (bigramsA.has(b.slice(j, j + 2))) hits++;
    }
    return totalB === 0 ? 0 : (2 * hits) / (bigramsA.size + totalB);
  }

  /**
   * Extracts structured OCR & Thai alignment correction rules + best verified few-shot excerpt
   * by diffing `rawChordPro` against user-verified `verifiedChordPro`.
   */
  function extractLearningDiff(rawChordPro, verifiedChordPro) {
    const rawLines = String(rawChordPro || '').replace(/\r\n/g, '\n').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    const verLines = String(verifiedChordPro || '').replace(/\r\n/g, '\n').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);

    const rules = [];
    const seen = Object.create(null);

    function addRule(wrong, right, type, reason) {
      const w = String(wrong || '').trim();
      const r = String(right || '').trim();
      if (!w || !r || w === r || w.length > 90 || r.length > 90) return;
      const key = w + '->' + r;
      if (seen[key]) return;
      seen[key] = true;
      rules.push({ wrong: w, right: r, type: type, reason: reason });
    }

    const usedRaw = Object.create(null);

    for (let v = 0; v < verLines.length; v++) {
      const vLine = verLines[v];
      const vLyric = stripChordsFromChordProLine(vLine);

      let bestIdx = -1;
      let bestSim = 0;

      for (let r = 0; r < rawLines.length; r++) {
        if (usedRaw[r]) continue;
        const rLine = rawLines[r];
        if (rLine === vLine) {
          bestIdx = r;
          bestSim = 1;
          break;
        }
        const rLyric = stripChordsFromChordProLine(rLine);
        const sim = vLyric && rLyric ? textSimilarity(rLyric, vLyric) : textSimilarity(rLine, vLine);
        if (sim > bestSim) {
          bestSim = sim;
          bestIdx = r;
        }
      }

      if (bestIdx < 0 || bestSim < 0.45) continue;
      usedRaw[bestIdx] = true;

      const rLine = rawLines[bestIdx];
      if (rLine === vLine) continue;

      const rLyric = stripChordsFromChordProLine(rLine);
      const rBrackets = (rLine.match(/\[[^\[\]]+\]/g) || []);
      const vBrackets = (vLine.match(/\[[^\[\]]+\]/g) || []);

      // 1) Chord symbol OCR correction (same bracket count, chord text fixed e.g. [F#rn] -> [F#m])
      if (rBrackets.length === vBrackets.length && rBrackets.length > 0) {
        for (let b = 0; b < rBrackets.length; b++) {
          if (rBrackets[b] !== vBrackets[b]) {
            addRule(rBrackets[b], vBrackets[b], 'chord_ocr', 'Chord symbol OCR correction');
          }
        }
      }

      // 2) Thai syllable / space alignment correction (lyrics identical, [Chord] position shifted!)
      if (rLyric && rLyric === vLyric && rLine !== vLine) {
        addRule(rLine, vLine, 'thai_alignment', 'Exact Thai syllable chord placement');
      } else if (rLyric && vLyric && rLyric !== vLyric) {
        // 3) Lyric word OCR correction
        const rWords = rLyric.split(/\s+/);
        const vWords = vLyric.split(/\s+/);
        if (rWords.length === vWords.length) {
          for (let w = 0; w < rWords.length; w++) {
            if (rWords[w] !== vWords[w] && rWords[w].length <= 32 && vWords[w].length <= 32) {
              addRule(rWords[w], vWords[w], 'lyric_ocr', 'Thai lyric OCR correction');
            }
          }
        } else {
          addRule(rLine, vLine, 'line_correction', 'Verified line & chord correction');
        }
      }
    }

    // Extract best 4-8 line verified snippet for Few-Shot prompting & compute quality score
    const snippetLines = [];
    let hasSection = false;
    let chordBearingCount = 0;
    let thaiLyricCount = 0;

    for (let i = 0; i < verLines.length && snippetLines.length < 8; i++) {
      const l = verLines[i];
      if (CHORDPRO_COMMENT_RE.test(l)) {
        hasSection = true;
        snippetLines.push(l);
      } else if (/\[[^\[\]]+\]/.test(l)) {
        chordBearingCount++;
        if (THAI_CHAR_RE.test(l)) thaiLyricCount++;
        snippetLines.push(l);
      }
    }

    const bestSnippet = (snippetLines.length >= 2 ? snippetLines : verLines.slice(0, 8)).join('\n');
    let qualityScore = 75;
    if (thaiLyricCount >= 2) qualityScore += 10;
    if (chordBearingCount >= 3) qualityScore += 10;
    if (hasSection) qualityScore += 5;
    qualityScore = Math.min(100, qualityScore);

    return {
      correctionRules: rules.slice(0, 12),
      bestSnippet: bestSnippet,
      qualityScore: qualityScore
    };
  }

  /**
   * Applies learned correction rules to a parsed ChordPro text (used as post-processor
   * for offline/fallback OCR and safety guard against known recurring OCR errors).
   */
  function applyLearnedCorrectionRules(chordProText, correctionRules) {
    if (!chordProText) return '';
    return cleanOcrArtifacts(chordProText, correctionRules);
  }

  /**
   * Saves user-verified ChordPro to the song (`is_verified = true`) AND stores
   * extracted correction rules + verified few-shot snippet in `chord_parser_memory`
   * (capped to top 10 per source_domain).
   */
  async function saveVerifiedAndTeach(params) {
    const p = params || {};
    const song = p.song || {};
    const sourceDomain = detectSourceDomain(p.sourceDomain || song);
    const verifiedChordPro = normalizeThaiLeadingVowelChords(String(p.verifiedChordPro || '').trim());
    if (!verifiedChordPro) {
      throw new Error('กรุณากรอกเนื้อหา ChordPro ก่อนบันทึกและสอนระบบ');
    }

    const rawChordPro = String(
      p.rawChordPro ||
      (song.parsedChordSheet && (song.parsedChordSheet.rawAiOutput || song.parsedChordSheet.chordpro_content || song.parsedChordSheet.chordPro)) ||
      ''
    ).trim();

    const chords = uniqueChords(extractChordsFromText(verifiedChordPro));
    const originalKey = String(p.originalKey || '').trim() || detectOriginalKey(chords, verifiedChordPro) || song.key || 'C';
    const alignedMonospace = convertChordProToMonospace(verifiedChordPro);

    const updatedParsed = {
      original_key: originalKey,
      originalKey: originalKey,
      chordpro_content: verifiedChordPro,
      chordPro: verifiedChordPro,
      alignedText: alignedMonospace,
      monospaceText: alignedMonospace,
      source_domain: sourceDomain,
      sourceDomain: sourceDomain,
      is_verified: true,
      rawAiOutput: rawChordPro || verifiedChordPro,
      chords: chords,
      lineCount: verifiedChordPro.split('\n').length,
      source: 'verified',
      parsedAt: Date.now(),
      verifiedAt: Date.now()
    };

    saveParsedChord(song, updatedParsed, p.onSongUpdated);

    const diff = extractLearningDiff(rawChordPro, verifiedChordPro);
    const nowIso = new Date().toISOString();
    const user = backendDeps.getCurrentUser();
    const userId = user && user.id && !user.local && user.isCloud !== false ? user.id : null;

    const exampleEntry = {
      id: 'mem-ex-' + (song.id || Date.now().toString(36)),
      source_domain: sourceDomain,
      entry_type: 'few_shot_example',
      song_id: song.id || null,
      song_title: song.title || '',
      original_key: originalKey,
      raw_ai_output: rawChordPro,
      verified_chordpro: diff.bestSnippet,
      correction_rules: diff.correctionRules,
      quality_score: diff.qualityScore,
      usage_count: 1,
      created_by: userId,
      created_at: nowIso,
      updated_at: nowIso
    };

    // 1) Save & auto-prune in local memory (max 10 per domain + entry_type)
    const localList = readLocalMemory().filter(function (item) {
      return !(item && item.song_id && song.id && item.song_id === song.id && item.entry_type === 'few_shot_example');
    });
    localList.unshift(exampleEntry);

    if (diff.correctionRules.length > 0) {
      localList.unshift({
        id: 'mem-rule-' + Date.now().toString(36),
        source_domain: sourceDomain,
        entry_type: 'correction_rule',
        song_id: song.id || null,
        song_title: song.title || '',
        original_key: originalKey,
        raw_ai_output: rawChordPro.slice(0, 1000),
        verified_chordpro: diff.bestSnippet,
        correction_rules: diff.correctionRules,
        quality_score: 95,
        usage_count: 1,
        created_by: userId,
        created_at: nowIso,
        updated_at: nowIso
      });
    }

    const prunedLocal = pruneLocalMemoryList(localList);
    writeLocalMemory(prunedLocal);

    // 2) Sync to Supabase `public.chord_parser_memory` when cloud is active
    let cloudSaved = false;
    const sb = backendDeps.getSupabase();
    if (sb && backendDeps.isCloudActive() && userId) {
      try {
        const rowsToInsert = [
          {
            source_domain: sourceDomain,
            entry_type: 'few_shot_example',
            song_id: song.id || null,
            song_title: song.title || '',
            original_key: originalKey,
            raw_ai_output: rawChordPro,
            verified_chordpro: diff.bestSnippet,
            correction_rules: diff.correctionRules,
            quality_score: diff.qualityScore,
            created_by: userId
          }
        ];
        if (diff.correctionRules.length > 0) {
          rowsToInsert.push({
            source_domain: sourceDomain,
            entry_type: 'correction_rule',
            song_id: song.id || null,
            song_title: song.title || '',
            original_key: originalKey,
            raw_ai_output: rawChordPro.slice(0, 1500),
            verified_chordpro: diff.bestSnippet,
            correction_rules: diff.correctionRules,
            quality_score: 95,
            created_by: userId
          });
        }
        const ins = await sb.from('chord_parser_memory').insert(rowsToInsert);
        if (!ins.error) cloudSaved = true;
      } catch (_cloudErr) {
        // Local memory already persisted
      }
    }

    const domainExamplesCount = prunedLocal.filter(function (x) {
      return x.source_domain === sourceDomain && x.entry_type === 'few_shot_example';
    }).length;

    return {
      updatedParsed: updatedParsed,
      rulesLearned: diff.correctionRules,
      exampleSaved: diff.bestSnippet,
      qualityScore: diff.qualityScore,
      totalDomainExamples: domainExamplesCount,
      cloudSaved: cloudSaved
    };
  }

  /* ============================================================================
   * 6) Vision AI Runner (Edge Function / Gemini / OpenAI)
   * ============================================================================ */

  function fetchWithTimeout(url, init, timeoutMs) {
    const ms = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 45000;
    if (typeof AbortController === 'undefined') {
      return fetch(url, init);
    }
    const controller = new AbortController();
    const timer = setTimeout(function () {
      try { controller.abort(); } catch (_e) {}
    }, ms);
    const nextInit = Object.assign({}, init || {}, { signal: controller.signal });
    return fetch(url, nextInit).finally(function () {
      clearTimeout(timer);
    });
  }

  function delayMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function drawNumberedRulerOnSlice(ctx, targetW, sliceContentH, rulerH, isDarkBg) {
    const totalH = sliceContentH + rulerH * 2;
    ctx.save();

    // Tinted ruler bars at top and bottom (outside the chord sheet content area)
    ctx.fillStyle = isDarkBg ? 'rgba(15, 23, 42, 0.92)' : 'rgba(239, 246, 255, 0.96)';
    ctx.fillRect(0, 0, targetW, rulerH);
    ctx.fillRect(0, totalH - rulerH, targetW, rulerH);

    // Subtle horizontal separator between ruler bar and sheet
    ctx.strokeStyle = isDarkBg ? 'rgba(56, 189, 248, 0.35)' : 'rgba(37, 99, 235, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rulerH - 0.5);
    ctx.lineTo(targetW, rulerH - 0.5);
    ctx.moveTo(0, totalH - rulerH + 0.5);
    ctx.lineTo(targetW, totalH - rulerH + 0.5);
    ctx.stroke();

    // Draw 0..20 vertical plumb lines & crisp column numbers
    const fontSize = Math.max(10, Math.min(13, Math.round(targetW / 72)));
    ctx.font = 'bold ' + fontSize + 'px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textBaseline = 'middle';

    for (let col = 0; col <= 20; col++) {
      const rawX = (targetW * col) / 20;
      const lineX = Math.max(0.5, Math.min(targetW - 0.5, Math.round(rawX) + 0.5));
      const isMajor = col % 2 === 0;

      // Vertical plumb line through the sheet content
      if (col > 0 && col < 20) {
        ctx.strokeStyle = isDarkBg
          ? (isMajor ? 'rgba(56, 189, 248, 0.17)' : 'rgba(56, 189, 248, 0.08)')
          : (isMajor ? 'rgba(37, 99, 235, 0.16)' : 'rgba(37, 99, 235, 0.08)');
        ctx.beginPath();
        ctx.moveTo(lineX, rulerH);
        ctx.lineTo(lineX, totalH - rulerH);
        ctx.stroke();
      }

      // Tick mark inside ruler bars
      ctx.strokeStyle = isDarkBg ? 'rgba(125, 211, 252, 0.7)' : 'rgba(29, 78, 216, 0.65)';
      ctx.beginPath();
      ctx.moveTo(lineX, rulerH - 4);
      ctx.lineTo(lineX, rulerH);
      ctx.moveTo(lineX, totalH - rulerH);
      ctx.lineTo(lineX, totalH - rulerH + 4);
      ctx.stroke();

      // Column number label
      ctx.fillStyle = isDarkBg ? '#7dd3fc' : '#1d4ed8';
      ctx.textAlign = col === 0 ? 'left' : (col === 20 ? 'right' : 'center');
      const labelX = col === 0 ? 3 : (col === 20 ? targetW - 3 : rawX);
      ctx.fillText(String(col), labelX, Math.round(rulerH * 0.45));
      ctx.fillText(String(col), labelX, totalH - Math.round(rulerH * 0.45));
    }
    ctx.restore();
  }

  /**
   * Finds the widest blank horizontal row band near `idealY` so we cut ONLY between stanzas
   * or lyric-to-next-chord gaps (never between a chord line and its own lyric line).
   */
  function findCleanHorizontalCutY(ctx, width, height, idealY, isDarkBg) {
    const searchRadius = Math.min(200, Math.round(height * 0.12));
    const yStart = Math.max(40, idealY - searchRadius);
    const yEnd = Math.min(height - 40, idealY + searchRadius);
    if (yEnd <= yStart) return idealY;

    let imgData;
    try {
      imgData = ctx.getImageData(0, yStart, width, yEnd - yStart).data;
    } catch (_e) {
      return idealY;
    }

    const stepX = Math.max(2, Math.floor(width / 200));
    const bandHeight = yEnd - yStart;
    let bestRunStart = -1;
    let bestRunLen = 0;
    let curRunStart = -1;
    let curRunLen = 0;

    for (let dy = 0; dy < bandHeight; dy++) {
      const rowOffset = dy * width * 4;
      let nonBg = 0;
      let sampled = 0;
      for (let x = 0; x < width; x += stepX) {
        const idx = rowOffset + x * 4;
        const luma = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
        const isBg = isDarkBg ? luma < 40 : luma > 232;
        if (!isBg) nonBg++;
        sampled++;
      }
      const isBlankRow = sampled > 0 && nonBg / sampled <= 0.015;
      if (isBlankRow) {
        if (curRunStart < 0) curRunStart = dy;
        curRunLen++;
        if (curRunLen > bestRunLen) {
          bestRunLen = curRunLen;
          bestRunStart = curRunStart;
        }
      } else {
        curRunStart = -1;
        curRunLen = 0;
      }
    }

    if (bestRunStart >= 0 && bestRunLen >= 6) {
      return yStart + bestRunStart + Math.floor(bestRunLen / 2);
    }
    return idealY;
  }

  /**
   * Prepares 1..3 crisp horizontal slices of a chord sheet for Vision AI, each equipped with
   * a numbered 0-20 vertical ruler at top & bottom. Tall sheets (>1550px, ratio >1.75) are
   * sliced at clean whitespace gaps so Gemini sees Thai syllables at 2-3x sharper resolution.
   */
  async function prepareVisionImageSlices(blob) {
    if (!(typeof Blob !== 'undefined' && blob instanceof Blob)) return [blob];
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
      return [blob];
    }
    try {
      const img = await loadBlobAsImage(blob);
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h) return [blob];

      const maxW = 1600;
      const scale = Math.min(1, maxW / w);
      const targetW = Math.max(1, Math.round(w * scale));
      const targetH = Math.max(1, Math.round(h * scale));

      const masterCanvas = document.createElement('canvas');
      masterCanvas.width = targetW;
      masterCanvas.height = targetH;
      const masterCtx = masterCanvas.getContext('2d');
      if (!masterCtx) return [blob];
      masterCtx.fillStyle = '#ffffff';
      masterCtx.fillRect(0, 0, targetW, targetH);
      masterCtx.drawImage(img, 0, 0, targetW, targetH);

      let isDarkBg = false;
      try {
        const px = masterCtx.getImageData(2, 2, 1, 1).data;
        const luma = 0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2];
        isDarkBg = luma < 110;
      } catch (_e) {}

      // Determine slice ranges
      const ranges = [];
      if (targetH > 1550 && targetH / targetW > 1.75) {
        const numSlices = Math.min(3, Math.ceil(targetH / 1200));
        let prevY = 0;
        for (let k = 1; k < numSlices; k++) {
          const idealY = Math.round((targetH * k) / numSlices);
          const cutY = findCleanHorizontalCutY(masterCtx, targetW, targetH, idealY, isDarkBg);
          if (cutY > prevY + 200 && cutY < targetH - 200) {
            ranges.push({ y0: prevY, y1: cutY });
            prevY = cutY;
          }
        }
        ranges.push({ y0: prevY, y1: targetH });
      } else {
        ranges.push({ y0: 0, y1: targetH });
      }

      const RULER_H = 26;
      const sliceBlobs = [];
      for (let i = 0; i < ranges.length; i++) {
        const r = ranges[i];
        const sliceContentH = Math.max(1, r.y1 - r.y0);
        const sliceCanvas = document.createElement('canvas');
        sliceCanvas.width = targetW;
        sliceCanvas.height = sliceContentH + RULER_H * 2;
        const sCtx = sliceCanvas.getContext('2d');
        if (!sCtx) continue;

        sCtx.fillStyle = isDarkBg ? '#111116' : '#ffffff';
        sCtx.fillRect(0, 0, targetW, sliceCanvas.height);
        sCtx.drawImage(masterCanvas, 0, r.y0, targetW, sliceContentH, 0, RULER_H, targetW, sliceContentH);
        drawNumberedRulerOnSlice(sCtx, targetW, sliceContentH, RULER_H, isDarkBg);

        const mimeOut = (targetW * sliceCanvas.height <= 1400000) ? 'image/png' : 'image/jpeg';
        const outBlob = await new Promise(function (resolve) {
          sliceCanvas.toBlob(function (b) { resolve(b || null); }, mimeOut, 0.93);
        });
        if (outBlob && outBlob.size > 0) {
          sliceBlobs.push(outBlob);
        }
      }

      if (sliceBlobs.length > 0) return sliceBlobs;
    } catch (_e) {}
    return [blob];
  }

  async function optimizeImageBlobForVision(blob) {
    const slices = await prepareVisionImageSlices(blob);
    return slices[0] || blob;
  }

  function mergeVisionSlicePayloads(payloads) {
    const valid = (Array.isArray(payloads) ? payloads : []).filter(Boolean);
    if (!valid.length) return null;
    if (valid.length === 1) return valid[0];

    let title = '';
    let artist = '';
    let originalKey = '';
    let provider = '';
    let modelUsed = '';
    const mergedLines = [];
    const fallbackChunks = [];

    for (let i = 0; i < valid.length; i++) {
      const p = valid[i];
      if (!title && p.title) title = String(p.title).trim();
      if (!artist && p.artist) artist = String(p.artist).trim();
      if (!originalKey && p.original_key) originalKey = String(p.original_key).trim();
      if (!provider && p.provider) provider = p.provider;
      if (!modelUsed && p.modelUsed) modelUsed = p.modelUsed;

      if (Array.isArray(p.lines) && p.lines.length > 0) {
        for (let j = 0; j < p.lines.length; j++) {
          mergedLines.push(p.lines[j]);
        }
      } else if (typeof p.chordpro_content === 'string' && p.chordpro_content.trim()) {
        fallbackChunks.push(p.chordpro_content.trim());
      }
    }

    const merged = {
      title: title,
      artist: artist,
      original_key: originalKey,
      provider: provider || modelUsed || 'vision-ai',
      modelUsed: modelUsed || provider || 'vision-ai'
    };
    if (mergedLines.length > 0) {
      merged.lines = mergedLines;
      merged.chordpro_content = buildChordProFromStructuredLines(mergedLines);
    } else if (fallbackChunks.length > 0) {
      merged.chordpro_content = fallbackChunks.join('\n');
    }
    return merged;
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      if (typeof FileReader !== 'undefined') {
        const reader = new FileReader();
        reader.onloadend = function () {
          const res = String(reader.result || '');
          const comma = res.indexOf(',');
          resolve(comma >= 0 ? res.slice(comma + 1) : res);
        };
        reader.onerror = function (err) { reject(err || new Error('Failed to encode image')); };
        reader.readAsDataURL(blob);
        return;
      }
      reject(new Error('FileReader unavailable'));
    });
  }

  function extractJsonPayload(rawText) {
    const cleaned = String(rawText || '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch (_e) {
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        return JSON.parse(cleaned.slice(first, last + 1));
      }
      throw new Error('Vision AI response is not valid JSON');
    }
  }

  const TYPHOON_OCR_V2_PROMPT = [
    '- Extract layout information from the provided PDF image.',
    '- For each layout element, output its bbox, category, and the text content within the bbox.',
    '- Bbox format: [x1, y1, x2, y2].',
    "- Allowed layout categories: ['header', 'title', 'text', 'figure', 'table', 'formula', 'figure_caption', 'table_caption', 'formula_caption', 'figure_footnote', 'table_footnote', 'page_footnote', 'footer'].",
    '- Text extraction and formatting:',
    "  1) For 'figure', the text field must be an empty string.",
    "  2) For 'formula', format text as LaTeX.",
    "  3) For 'table', format text as HTML.",
    '  4) For all other categories (e.g., text, title), format text as Markdown.',
    '- The output text must be exactly the original text from the image, with no translation or rewriting.',
    '- Sort all layout elements in human reading order.',
    '- Final output must be a single JSON object.'
  ].join('\n');

  const TYPHOON_OCR_V15_PROMPT =
    'Extract all text from the image accurately. Preserve every chord symbol, Thai lyric, line break, and horizontal spacing above lyrics.';

  async function optimizeImageBlobForTyphoon(blob) {
    if (!(typeof Blob !== 'undefined' && blob instanceof Blob)) return blob;
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
      return blob;
    }
    try {
      const img = await loadBlobAsImage(blob);
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (!w || !h) return blob;
      const longSide = Math.max(w, h);
      // Official Typhoon OCR V2 recommendation: upscale images under 1,600px on the long edge
      // while capping very large uploads at 2,048px to keep API payload fast.
      let scale = 1;
      if (longSide < 1600) {
        scale = 1600 / longSide;
      } else if (longSide > 2048) {
        scale = 2048 / longSide;
      } else if (blob.size <= 1500 * 1024) {
        return blob;
      }
      const targetW = Math.max(1, Math.round(w * scale));
      const targetH = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return blob;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const out = await new Promise(function (resolve) {
        canvas.toBlob(function (b) { resolve(b || null); }, 'image/png');
      });
      if (out && out.size > 0) return out;
    } catch (_e) {}
    return blob;
  }

  function htmlTableToPlainLines(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/tr>/gi, '\n')
      .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, '  ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
  }

  function cleanTyphoonTextLine(line) {
    return String(line || '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/\r/g, '');
  }

  function parseTyphoonOcrElements(raw) {
    const str = String(raw || '').trim();
    if (!str) return null;
    const fenceMatch = str.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
    const body = (fenceMatch ? fenceMatch[1] : str).trim();
    if (!body.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(body);
      return Array.isArray(parsed) ? parsed : null;
    } catch (_e) {
      // Truncation recovery (official Typhoon OCR V2 helper pattern)
      const cut = body.lastIndexOf('{"bbox"');
      if (cut > 0) {
        try {
          const recovered = body.slice(0, cut).trim().replace(/,\s*$/, '') + ']';
          const parsed = JSON.parse(recovered);
          return Array.isArray(parsed) ? parsed : null;
        } catch (_e2) {}
      }
      return null;
    }
  }

  function extractPlainTextFromTyphoonOutput(rawContent) {
    const elements = parseTyphoonOcrElements(rawContent);
    if (elements && elements.length > 0) {
      const skipCats = { figure: true, footer: true, page_footnote: true };
      const chunks = [];
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        if (!el || typeof el !== 'object') continue;
        const cat = String(el.category || '').toLowerCase();
        if (skipCats[cat]) continue;
        let txt = String(el.text || '');
        if (!txt.trim()) continue;
        if (cat === 'table' || /<table[\s>]/i.test(txt)) {
          txt = htmlTableToPlainLines(txt);
        }
        const cleanedLines = txt.split('\n').map(cleanTyphoonTextLine);
        chunks.push(cleanedLines.join('\n'));
      }
      return chunks.join('\n');
    }

    let plain = String(rawContent || '')
      .trim()
      .replace(/^```(?:markdown|md|text)?\s*/i, '')
      .replace(/\s*```$/i, '');
    if (/<table[\s>]/i.test(plain)) {
      plain = htmlTableToPlainLines(plain);
    }
    return plain.split('\n').map(cleanTyphoonTextLine).join('\n');
  }

  function normalizeTyphoonChordLines(plainText) {
    const rawLines = String(plainText || '').split('\n');
    const splitLines = [];

    // Pass 1: Split lines where Typhoon OCR merged leading chords + Thai lyrics onto one line
    // e.g. "G D/F# Em7 Bm7 ในคืนที่ดาวเต็มฟ้า ฉันยังคงคิดถึงเธอ"
    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        splitLines.push('');
        continue;
      }
      if (/[\u0E00-\u0E7F]/.test(trimmed) && !trimmed.includes('[')) {
        const tokens = trimmed.split(/\s+/);
        let chordCount = 0;
        while (chordCount < tokens.length && isChordToken(normalizeOcrChordToken(tokens[chordCount]))) {
          chordCount++;
        }
        if (chordCount >= 1 && chordCount < tokens.length) {
          const rest = tokens.slice(chordCount).join(' ');
          if (/[\u0E00-\u0E7F]/.test(rest)) {
            splitLines.push(tokens.slice(0, chordCount).join(' '));
            splitLines.push(rest);
            continue;
          }
        }
      }
      splitLines.push(line);
    }

    // Pass 2: When Typhoon OCR collapses multi-space chord lines to single spaces
    // (e.g. "G D/F# Em7 Bm7" above a long Thai lyric), spread chords proportionally across visual width
    // and snap each chord onto the nearest Thai syllable/word start.
    const out = [];
    for (let i = 0; i < splitLines.length; i++) {
      const cur = splitLines[i];
      const next = i + 1 < splitLines.length ? splitLines[i + 1] : '';
      const curTrim = cur.trim();
      const nextTrim = next.trim();
      if (
        curTrim &&
        nextTrim &&
        !/[|]/.test(curTrim) &&
        !/\s{2,}/.test(curTrim) &&
        classifyTextLine(curTrim) === 'chord' &&
        classifyTextLine(nextTrim) === 'lyric'
      ) {
        const chordTokens = curTrim.split(/\s+/).filter(Boolean);
        const lyricVisualLen = countVisualChars(nextTrim);
        if (chordTokens.length >= 2 && lyricVisualLen > curTrim.length + 5) {
          const syllableStarts = getThaiSyllableStarts(nextTrim);
          const syllableCols = syllableStarts.map(function (sIdx) {
            return countVisualChars(nextTrim.slice(0, sIdx));
          });
          let spaced = '';
          for (let c = 0; c < chordTokens.length; c++) {
            const rawTargetCol = Math.round((c * lyricVisualLen) / chordTokens.length);
            let snappedCol = rawTargetCol;
            let bestDist = Infinity;
            for (let s = 0; s < syllableCols.length; s++) {
              const d = Math.abs(syllableCols[s] - rawTargetCol);
              if (d < bestDist) {
                bestDist = d;
                snappedCol = syllableCols[s];
              }
            }
            const targetPos = bestDist <= 3 ? snappedCol : rawTargetCol;
            if (spaced.length < targetPos) {
              spaced += ' '.repeat(targetPos - spaced.length);
            } else if (spaced.length > 0) {
              spaced += ' ';
            }
            spaced += chordTokens[c];
          }
          out.push(spaced);
          continue;
        }
      }
      out.push(cur);
    }
    return out.join('\n');
  }

  function parseTyphoonOcrResponse(rawContent, modelUsed) {
    const plainText = extractPlainTextFromTyphoonOutput(rawContent);
    if (!plainText || !plainText.trim()) {
      throw new Error('Typhoon OCR returned empty text');
    }
    const normalizedText = normalizeTyphoonChordLines(plainText);
    const aligned = parseRawTextToAlignedSheet(normalizedText);
    const rawCp = aligned.chordpro_content || aligned.chordPro || normalizedText;
    const cleanedCp = cleanOcrArtifacts(rawCp);
    const chords = uniqueChords(extractChordsFromText(cleanedCp));
    const origKey = aligned.originalKey || detectOriginalKey(chords, cleanedCp) || 'C';
    return {
      title: aligned.title || '',
      artist: aligned.artist || '',
      original_key: origKey,
      chordpro_content: cleanedCp,
      rawOcrText: plainText,
      modelUsed: modelUsed || 'typhoon-ocr'
    };
  }

  async function testVisionConnection(cfgInput) {
    const cfg = Object.assign({}, getVisionConfig(), cfgInput || {});
    const apiKey = String(cfg.apiKey || '').trim();
    let provider = cfg.provider || 'auto';
    if (provider === 'auto') {
      provider = apiKey.startsWith('sk-') ? 'openai' : (apiKey ? 'gemini' : 'auto');
    }
    if (!apiKey) {
      return { ok: false, provider: provider, message: 'กรุณาใส่ API Key ก่อนทดสอบ' };
    }

    try {
      if (provider === 'gemini') {
        const model = (cfg.model && /^gemini/i.test(cfg.model) && cfg.model !== 'gemini-3.8-flash')
          ? cfg.model : 'gemini-2.5-flash';
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
          encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(apiKey);
        const res = await fetchWithTimeout(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
            generationConfig: { maxOutputTokens: 16, temperature: 0 }
          })
        }, 15000);
        if (res.ok) {
          return { ok: true, provider: 'gemini', model: model, message: 'เชื่อมต่อ Google Gemini (' + model + ') สำเร็จ ✔' };
        }
        const errTxt = await res.text();
        return { ok: false, provider: 'gemini', model: model, message: 'Gemini HTTP ' + res.status + ': ' + errTxt.slice(0, 160) };
      }

      if (provider === 'typhoon') {
        const res = await fetchWithTimeout('https://api.opentyphoon.ai/v1/models', {
          method: 'GET',
          headers: { Authorization: 'Bearer ' + apiKey }
        }, 15000);
        if (res.ok) {
          return { ok: true, provider: 'typhoon', model: 'typhoon-ocr', message: 'เชื่อมต่อ OpenTyphoon OCR (typhoon-ocr) สำเร็จ ✔' };
        }
        const errTxt = await res.text();
        return { ok: false, provider: 'typhoon', message: 'OpenTyphoon HTTP ' + res.status + ': ' + errTxt.slice(0, 160) };
      }

      if (provider === 'openai') {
        const res = await fetchWithTimeout('https://api.openai.com/v1/models', {
          method: 'GET',
          headers: { Authorization: 'Bearer ' + apiKey }
        }, 15000);
        if (res.ok) {
          return { ok: true, provider: 'openai', model: cfg.model || 'gpt-4o-mini', message: 'เชื่อมต่อ OpenAI Vision สำเร็จ ✔' };
        }
        const errTxt = await res.text();
        return { ok: false, provider: 'openai', message: 'OpenAI HTTP ' + res.status + ': ' + errTxt.slice(0, 160) };
      }

      return { ok: false, provider: provider, message: 'โหมดนี้ไม่ต้องทดสอบ API Key' };
    } catch (err) {
      return { ok: false, provider: provider, message: (err && err.message) ? err.message : String(err) };
    }
  }

  async function invokeDirectVisionApi(cfg, systemPrompt, base64Data, mimeType) {
    if (cfg.provider === 'gemini') {
      const preferred = (cfg.model && /^gemini/i.test(cfg.model) && cfg.model !== 'gemini-3.8-flash')
        ? cfg.model : 'gemini-2.5-flash';
      const modelsToTry = [
        preferred,
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash'
      ].filter(function (m, i, arr) { return m && arr.indexOf(m) === i; });

      let lastErr = null;

      for (let mi = 0; mi < modelsToTry.length; mi++) {
        const model = modelsToTry[mi];
        const thinkingModes = model.includes('2.5') ? [true, false] : [false];
        for (let ti = 0; ti < thinkingModes.length; ti++) {
          const withThinking = thinkingModes[ti];
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
                encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(cfg.apiKey);

              const genConfig = {
                temperature: 0.05,
                maxOutputTokens: 16384,
                responseMimeType: 'application/json'
              };
              if (model.includes('2.5')) {
                const budget = model.includes('lite') ? 2048 : 4096;
                genConfig.thinkingConfig = { thinkingBudget: withThinking ? budget : 0 };
              }

              const res = await fetchWithTimeout(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  systemInstruction: { parts: [{ text: systemPrompt }] },
                  contents: [{
                    role: 'user',
                    parts: [
                      { inlineData: { mimeType: mimeType || 'image/png', data: base64Data } },
                      { text: 'Use the numbered 0-20 vertical ruler to measure x0, x1, and each chord x position, and verify before+above appears verbatim in each Thai lyric line. Output only the exact JSON schema.' }
                    ]
                  }],
                  generationConfig: genConfig
                })
              }, 75000);

              if (res.ok) {
                const data = await res.json();
                const parts = (data && data.candidates && data.candidates[0] &&
                  data.candidates[0].content && Array.isArray(data.candidates[0].content.parts))
                  ? data.candidates[0].content.parts
                  : [];
                const answerPart = parts.find(function (p) { return p && !p.thought && typeof p.text === 'string' && p.text.trim(); }) || parts[parts.length - 1];
                const txt = answerPart && answerPart.text ? answerPart.text : '';
                const payload = extractJsonPayload(txt);
                payload.modelUsed = model;
                return payload;
              }

              const errBody = await res.text();
              console.warn('[Gemini API ' + model + ' (thinking:' + withThinking + ', attempt:' + (attempt + 1) + ') error ' + res.status + ']: ' + errBody.slice(0, 150));
              lastErr = new Error('Gemini API error (' + res.status + ' on ' + model + '): ' + errBody.slice(0, 180));

              if (res.status === 401 || res.status === 403) {
                throw lastErr;
              }
              if (res.status === 404 || res.status === 400) {
                break;
              }
              if ((res.status === 429 || res.status === 503 || res.status >= 500) && attempt === 0) {
                await delayMs(800);
                continue;
              }
              break;
            } catch (e) {
              lastErr = e;
              if (e && /401|403/.test(String(e.message || ''))) {
                throw e;
              }
              if (attempt === 0) {
                await delayMs(600);
                continue;
              }
              break;
            }
          }
        }
      }

      throw lastErr || new Error('All Gemini models failed');
    }

    if (cfg.provider === 'openai') {
      const model = cfg.model || 'gpt-4o-mini';
      let lastOpenAiErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetchWithTimeout('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + cfg.apiKey
            },
            body: JSON.stringify({
              model: model,
              temperature: 0.1,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: systemPrompt },
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: 'Transcribe this Thai chord sheet image into the exact ChordPro JSON schema.' },
                    { type: 'image_url', image_url: { url: 'data:' + (mimeType || 'image/png') + ';base64,' + base64Data, detail: 'high' } }
                  ]
                }
              ]
            })
          }, 45000);
          if (res.ok) {
            const data = await res.json();
            const txt = data && data.choices && data.choices[0] && data.choices[0].message
              ? data.choices[0].message.content : '';
            return extractJsonPayload(txt);
          }
          lastOpenAiErr = new Error('OpenAI API error (' + res.status + ')');
          if ((res.status === 429 || res.status === 503 || res.status >= 500) && attempt === 0) {
            await delayMs(800);
            continue;
          }
          throw lastOpenAiErr;
        } catch (err) {
          lastOpenAiErr = err;
          if (attempt === 0) {
            await delayMs(600);
            continue;
          }
          throw lastOpenAiErr;
        }
      }
    }

    if (cfg.provider === 'typhoon') {
      const preferred = (cfg.model && /^typhoon/i.test(cfg.model) && cfg.model !== 'typhoon-ocr-v2') ? cfg.model : 'typhoon-ocr';
      const modelsToTry = [
        preferred,
        'typhoon-ocr',
        'typhoon-ocr-v1.5'
      ].filter(function (m, i, arr) { return m && arr.indexOf(m) === i; });

      let lastTyphoonErr = null;
      const endpoint = (cfg.baseUrl || 'https://api.opentyphoon.ai/v1').replace(/\/+$/, '') + '/chat/completions';

      for (let mi = 0; mi < modelsToTry.length; mi++) {
        const model = modelsToTry[mi];
        const isV2 = /v2|ocr2/i.test(model);
        const promptText = isV2 ? TYPHOON_OCR_V2_PROMPT : TYPHOON_OCR_V15_PROMPT;

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await fetchWithTimeout(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + cfg.apiKey
              },
              body: JSON.stringify({
                model: model,
                temperature: 0.0,
                max_tokens: 4096,
                messages: [
                  {
                    role: 'user',
                    content: [
                      {
                        type: 'image_url',
                        image_url: {
                          url: 'data:' + (mimeType || 'image/png') + ';base64,' + base64Data
                        }
                      },
                      { type: 'text', text: promptText }
                    ]
                  }
                ]
              })
            }, 60000);

            if (res.ok) {
              const data = await res.json();
              const txt = data && data.choices && data.choices[0] && data.choices[0].message
                ? data.choices[0].message.content : '';
              return parseTyphoonOcrResponse(txt, model);
            }

            const errBody = await res.text();
            console.warn('[Typhoon OCR ' + model + ' (attempt:' + (attempt + 1) + ') error ' + res.status + ']: ' + errBody.slice(0, 180));
            lastTyphoonErr = new Error('Typhoon OCR API error (' + res.status + ' on ' + model + '): ' + errBody.slice(0, 180));

            if (res.status === 401 || res.status === 403) {
              throw lastTyphoonErr;
            }
            if (res.status === 404 || res.status === 400) {
              break; // Try next fallback model
            }
            if ((res.status === 429 || res.status === 503 || res.status >= 500) && attempt === 0) {
              await delayMs(900);
              continue;
            }
            break;
          } catch (err) {
            lastTyphoonErr = err;
            if (err && /401|403/.test(String(err.message || ''))) {
              throw err;
            }
            if (attempt === 0) {
              await delayMs(700);
              continue;
            }
            break;
          }
        }
      }

      throw lastTyphoonErr || new Error('Typhoon OCR API failed');
    }

    return null;
  }

  async function tryVisionAiChordPro(imageBlob, context) {
    const cfg = getVisionConfig();
    if (cfg.provider === 'ocr') return null;

    // 1) Custom injected visionRunner (e.g. unit/E2E tests or custom host adapter)
    if (typeof context.visionRunner === 'function') {
      const customOut = await context.visionRunner(imageBlob, {
        systemPrompt: context.systemPrompt,
        sourceDomain: context.sourceDomain,
        memory: context.memory,
        songId: context.songId,
        onProgress: context.onProgress
      });
      if (customOut && typeof customOut === 'object' && (customOut.chordpro_content || Array.isArray(customOut.lines))) {
        return customOut;
      }
      if (typeof customOut === 'string') {
        return extractJsonPayload(customOut);
      }
    }

    if (!(typeof Blob !== 'undefined' && imageBlob instanceof Blob)) return null;

    // 2) Direct Gemini / OpenAI / Typhoon OCR API if user configured an API key
    const trimmedKey = (cfg.apiKey || '').trim();
    const effectiveProvider = (cfg.provider === 'auto' || !cfg.provider)
      ? (trimmedKey.startsWith('sk-') ? 'openai' : (trimmedKey ? 'gemini' : 'auto'))
      : cfg.provider;

    const sliceBlobs = effectiveProvider === 'typhoon'
      ? [await optimizeImageBlobForTyphoon(imageBlob)]
      : await prepareVisionImageSlices(imageBlob);
    const encodedSlices = [];
    for (let si = 0; si < sliceBlobs.length; si++) {
      const sbBlob = sliceBlobs[si];
      encodedSlices.push({
        base64: await blobToBase64(sbBlob),
        mimeType: sbBlob.type || 'image/png'
      });
    }

    if (trimmedKey && (effectiveProvider === 'gemini' || effectiveProvider === 'openai' || effectiveProvider === 'typhoon')) {
      const rawModel = String(cfg.model || '').trim();
      let matchedModel = 'gemini-2.5-flash';
      if (effectiveProvider === 'typhoon') {
        matchedModel = (rawModel && /^typhoon/i.test(rawModel) && rawModel !== 'typhoon-ocr-v2') ? rawModel : 'typhoon-ocr';
      } else if (effectiveProvider === 'openai') {
        matchedModel = (rawModel && !/^(?:gemini|typhoon)/i.test(rawModel)) ? rawModel : 'gpt-4o-mini';
      } else {
        matchedModel = (rawModel && !/^(?:gpt-|typhoon)/i.test(rawModel)) ? rawModel : 'gemini-2.5-flash';
      }
      const activeCfg = Object.assign({}, cfg, {
        provider: effectiveProvider,
        apiKey: trimmedKey,
        model: matchedModel
      });
      const providerLabel = effectiveProvider === 'typhoon'
        ? 'Typhoon OCR'
        : (effectiveProvider === 'gemini' ? 'Gemini Flash' : 'OpenAI');
      const sliceNote = encodedSlices.length > 1 ? ' (' + encodedSlices.length + ' ช่วงความละเอียดสูง)' : '';
      context.onProgress('กำลังส่งภาพให้ ' + providerLabel + sliceNote + ' แกะตำแหน่งคอร์ด...', 45);
      try {
        if (encodedSlices.length === 1) {
          return await invokeDirectVisionApi(activeCfg, context.systemPrompt, encodedSlices[0].base64, encodedSlices[0].mimeType);
        }
        const results = await Promise.all(encodedSlices.map(function (sl) {
          return invokeDirectVisionApi(activeCfg, context.systemPrompt, sl.base64, sl.mimeType);
        }));
        const merged = mergeVisionSlicePayloads(results);
        if (merged) return merged;
      } catch (directErr) {
        context.lastVisionError = directErr && directErr.message ? directErr.message : String(directErr);
        console.warn('[Direct Vision AI error]', directErr);
      }
    }

    // 3) Supabase Edge Function `parse-chord-image` with automatic retry (supports parallel slices)
    const sb = backendDeps.getSupabase();
    if (sb && sb.functions && typeof sb.functions.invoke === 'function') {
      const invokeEdgeForSlice = async function (sl, sliceIdx, totalSlices) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            if (sliceIdx === 0) {
              const sliceTag = totalSlices > 1 ? ' (' + totalSlices + ' ช่วงความละเอียดสูง)' : '';
              context.onProgress(
                attempt === 0
                  ? 'กำลังส่งภาพไปยัง Vision AI' + sliceTag + ' (Edge Function)...'
                  : 'กำลังเชื่อมต่อ Vision AI ใหม่อีกครั้ง...',
                attempt === 0 ? 40 : 48
              );
            }
            const invokePromise = sb.functions.invoke('parse-chord-image', {
              body: {
                imageBase64: sl.base64,
                provider: effectiveProvider !== 'auto' ? effectiveProvider : undefined,
                model: cfg.model || (effectiveProvider === 'typhoon' ? 'typhoon-ocr' : 'gemini-2.5-flash'),
                mimeType: sl.mimeType,
                sourceDomain: context.sourceDomain,
                song_title: (context.song && context.song.title) || '',
                artist: (context.song && context.song.artist) || ''
              }
            });
            const timeoutPromise = new Promise(function (_resolve, reject) {
              setTimeout(function () { reject(new Error('Edge Function timeout (80s)')); }, 80000);
            });
            const res = await Promise.race([invokePromise, timeoutPromise]);

            if (res.error) {
              let detailedMsg = res.error && res.error.message ? res.error.message : JSON.stringify(res.error);
              if (res.error.context) {
                try {
                  const errJson = typeof res.error.context.json === 'function' ? await res.error.context.json() : null;
                  if (errJson && errJson.error) {
                    detailedMsg = typeof errJson.error === 'string' ? errJson.error : JSON.stringify(errJson.error);
                  }
                } catch (_) {
                  try {
                    const errTxt = typeof res.error.context.text === 'function' ? await res.error.context.text() : '';
                    if (errTxt) detailedMsg = errTxt;
                  } catch (_) {}
                }
              }
              context.lastVisionError = detailedMsg;
              console.warn('[Vision AI Edge Function Warning]', detailedMsg);
              if (attempt === 0 && !String(detailedMsg).includes('VISION_KEY_NOT_CONFIGURED')) {
                await delayMs(900);
                continue;
              }
            }
            if (!res.error && res.data) {
              const payload = (res.data.data && (res.data.data.chordpro_content || Array.isArray(res.data.data.lines)))
                ? res.data.data
                : res.data;
              if (payload && (payload.chordpro_content || Array.isArray(payload.lines))) {
                return payload;
              }
              if (res.data.error) {
                context.lastVisionError = typeof res.data.error === 'string' ? res.data.error : JSON.stringify(res.data.error);
              }
            }
            break;
          } catch (_edgeErr) {
            context.lastVisionError = _edgeErr && _edgeErr.message ? _edgeErr.message : String(_edgeErr);
            console.warn('[Vision AI Network/Edge exception]', _edgeErr);
            if (attempt === 0) {
              await delayMs(900);
              continue;
            }
          }
        }
        return null;
      };

      if (encodedSlices.length === 1) {
        const single = await invokeEdgeForSlice(encodedSlices[0], 0, 1);
        if (single) return single;
      } else {
        const slicePayloads = await Promise.all(encodedSlices.map(function (sl, idx) {
          return invokeEdgeForSlice(sl, idx, encodedSlices.length);
        }));
        if (slicePayloads.every(Boolean)) {
          const mergedEdge = mergeVisionSlicePayloads(slicePayloads);
          if (mergedEdge) return mergedEdge;
        }
      }
    }

    return null;
  }

  /* ============================================================================
   * 7) Spatial OCR Alignment Engine (Fallback & Hybrid Preprocessor)
   * ============================================================================ */

  function isWatermarkOrHeaderLine(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    if (WATERMARK_LINE_RE.test(trimmed)) {
      const hasSite = /(?:chordtabs|chordzaa|dochord|siamchord|guitarthai|http|www\.|\.in\.th|\.com)/i.test(trimmed);
      if (hasSite) return true;
      if (/^(?:คอร์ดเพลง|ศิลปิน|อัลบั้ม|ต้นฉบับ|จังหวะ|tempo|tuning|capo|key|คีย์|ตั้งสาย)/i.test(trimmed)) {
        return true;
      }
    }
    return false;
  }

  function extractOcrLines(ocrData) {
    if (!ocrData || typeof ocrData !== 'object') return null;
    const data = ocrData.data && typeof ocrData.data === 'object' ? ocrData.data : ocrData;

    if (Array.isArray(data.lines) && data.lines.length > 0) {
      return data.lines;
    }

    if (Array.isArray(data.blocks) && data.blocks.length > 0) {
      const collected = [];
      for (let b = 0; b < data.blocks.length; b++) {
        const block = data.blocks[b];
        const paragraphs = block && Array.isArray(block.paragraphs) ? block.paragraphs : [];
        for (let p = 0; p < paragraphs.length; p++) {
          const para = paragraphs[p];
          const lines = para && Array.isArray(para.lines) ? para.lines : [];
          for (let l = 0; l < lines.length; l++) {
            collected.push(lines[l]);
          }
        }
      }
      if (collected.length > 0) return collected;
    }

    return null;
  }

  function hasValidWordBboxes(ocrLines) {
    if (!Array.isArray(ocrLines) || !ocrLines.length) return false;
    let validLines = 0;
    for (let i = 0; i < ocrLines.length; i++) {
      const words = ocrLines[i] && ocrLines[i].words;
      if (Array.isArray(words) && words.some(function (w) {
        return w && w.bbox && typeof w.bbox.x0 === 'number' && typeof w.bbox.x1 === 'number';
      })) {
        validLines++;
      }
    }
    return validLines > 0;
  }

  function buildLyricWordMap(words, avgCharWidth) {
    const sorted = words
      .filter(function (w) {
        return w && typeof w.text === 'string' && w.text.trim().length > 0;
      })
      .slice()
      .sort(function (a, b) {
        return (a.bbox ? a.bbox.x0 : 0) - (b.bbox ? b.bbox.x0 : 0);
      });

    let text = '';
    const map = [];
    let currentVisualCol = 0;

    for (let i = 0; i < sorted.length; i++) {
      const w = sorted[i];
      const wText = w.text.trim();
      const prev = i > 0 ? sorted[i - 1] : null;

      if (prev && prev.bbox && w.bbox) {
        const gapPx = w.bbox.x0 - prev.bbox.x1;
        const prevIsThai = THAI_CHAR_RE.test(prev.text);
        const curIsThai = THAI_CHAR_RE.test(wText);
        if (gapPx > avgCharWidth * 1.35) {
          const spaces = Math.max(1, Math.min(8, Math.round(gapPx / avgCharWidth)));
          text += ' '.repeat(spaces);
          currentVisualCol += spaces;
        } else if (!prevIsThai || !curIsThai || gapPx > avgCharWidth * 0.65) {
          text += ' ';
          currentVisualCol += 1;
        }
      } else if (i > 0) {
        text += ' ';
        currentVisualCol += 1;
      }

      const vLen = Math.max(1, countVisualChars(wText));
      map.push({
        text: wText,
        x0: w.bbox ? w.bbox.x0 : 0,
        x1: w.bbox ? w.bbox.x1 : 0,
        colStart: currentVisualCol,
        colEnd: currentVisualCol + vLen,
        visualLen: vLen
      });

      text += wText;
      currentVisualCol += vLen;
    }

    return { text: text, words: map, totalVisualCols: currentVisualCol };
  }

  function mapChordXToLyricCol(chordX, lyricMap, pageLeftX, avgCharWidth) {
    if (!lyricMap || !lyricMap.words.length) {
      return Math.max(0, Math.round((chordX - pageLeftX) / avgCharWidth));
    }

    const words = lyricMap.words;
    const first = words[0];
    const last = words[words.length - 1];

    if (chordX <= first.x0) return 0;

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (chordX >= w.x0 && chordX <= w.x1) {
        const spanPx = Math.max(1, w.x1 - w.x0);
        const ratio = (chordX - w.x0) / spanPx;
        return Math.round(w.colStart + ratio * w.visualLen);
      }
      if (i + 1 < words.length) {
        const next = words[i + 1];
        if (chordX > w.x1 && chordX < next.x0) {
          const gapPx = Math.max(1, next.x0 - w.x1);
          const ratio = (chordX - w.x1) / gapPx;
          return Math.round(w.colEnd + ratio * (next.colStart - w.colEnd));
        }
      }
    }

    const extraCols = Math.round((chordX - last.x1) / avgCharWidth);
    return Math.max(last.colEnd, last.colEnd + Math.min(extraCols, 12));
  }

  function renderPositionedChords(items) {
    if (!items.length) return '';
    const sorted = items.slice().sort(function (a, b) {
      return a.col - b.col;
    });

    let line = '';
    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i];
      const desiredCol = Math.max(0, item.col);
      const minCol = line.length === 0 ? 0 : line.length + 1;
      const targetCol = Math.max(desiredCol, minCol);
      if (targetCol > line.length) {
        line += ' '.repeat(targetCol - line.length);
      }
      line += item.chord;
    }
    return line;
  }

  function parseRawTextToAlignedSheet(rawText) {
    const raw = String(rawText || '').replace(/\r\n/g, '\n');
    const rawLines = raw.split('\n');

    let explicitKey = '';
    const explicitMatch = raw.match(EXPLICIT_KEY_RE);
    if (explicitMatch && explicitMatch[1]) {
      const normK = normalizeOcrChordToken(explicitMatch[1]);
      if (isChordToken(normK)) explicitKey = normK;
    }

    const cleanedLines = [];
    const allChords = [];
    let consecutiveBlanks = 0;

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        consecutiveBlanks++;
        if (consecutiveBlanks <= 1 && cleanedLines.length > 0) {
          cleanedLines.push('');
        }
        continue;
      }

      if (isWatermarkOrHeaderLine(trimmed)) continue;

      consecutiveBlanks = 0;
      const type = classifyTextLine(line);

      if (type === 'chord') {
        const normalizedLine = line.replace(/\S+/g, function (tok) {
          if (CHORD_LINE_DECOR_RE.test(tok)) return tok;
          const norm = normalizeOcrChordToken(tok);
          if (isChordToken(norm)) {
            allChords.push(norm);
            return norm;
          }
          return tok;
        });
        cleanedLines.push(normalizedLine.replace(/\s+$/, ''));
      } else if (type === 'mixed') {
        const inlineRe = /\[([^\]]+)\]/g;
        let hasInline = false;
        const normalizedMixed = line.replace(inlineRe, function (full, inner) {
          const norm = normalizeOcrChordToken(inner);
          if (isChordToken(norm)) {
            hasInline = true;
            allChords.push(norm);
            return '[' + norm + ']';
          }
          // Check instrumental bar block [| C | G/B |]
          let barHit = false;
          const barMapped = inner.split(/(\s+|\|+)/).map(function (part) {
            const pTrim = part.trim();
            if (!pTrim || /^\|+$/.test(pTrim)) return part;
            const n2 = normalizeOcrChordToken(pTrim);
            if (isChordToken(n2)) {
              barHit = true;
              allChords.push(n2);
              return n2;
            }
            return part;
          }).join('');
          if (barHit) {
            hasInline = true;
            return '[' + barMapped + ']';
          }
          return full;
        });
        if (!hasInline) {
          const secPref = line.match(SECTION_PREFIX_RE);
          if (secPref) {
            const restNorm = secPref[2].replace(/\S+/g, function (tok) {
              if (CHORD_LINE_DECOR_RE.test(tok)) return tok;
              const norm = normalizeOcrChordToken(tok);
              if (isChordToken(norm)) {
                allChords.push(norm);
                return norm;
              }
              return tok;
            });
            cleanedLines.push(secPref[1].trim() + ': ' + restNorm.trim());
          } else {
            cleanedLines.push(normalizedMixed.replace(/\s+$/, ''));
          }
        } else {
          cleanedLines.push(normalizedMixed.replace(/\s+$/, ''));
        }
      } else {
        cleanedLines.push(trimmed);
      }
    }

    while (cleanedLines.length && cleanedLines[cleanedLines.length - 1] === '') {
      cleanedLines.pop();
    }

    const joined = cleanedLines.join('\n');
    const isAlreadyChordPro = /\[[A-G|#b][^\]]*\]/.test(joined) || CHORDPRO_COMMENT_RE.test(joined);
    const chordPro = isAlreadyChordPro
      ? normalizeThaiLeadingVowelChords(joined)
      : convertMonospaceToChordPro(joined);
    const alignedText = isAlreadyChordPro ? convertChordProToMonospace(chordPro) : joined;
    const originalKey = explicitKey || detectOriginalKey(allChords, raw);

    return {
      alignedText: alignedText,
      monospaceText: alignedText,
      chordPro: chordPro,
      chordpro_content: chordPro,
      originalKey: originalKey,
      original_key: originalKey,
      chords: uniqueChords(allChords),
      lineCount: cleanedLines.length,
      source: 'text'
    };
  }

  function alignOcrDataToChordSheet(ocrData) {
    if (typeof ocrData === 'string') {
      return parseRawTextToAlignedSheet(ocrData);
    }
    if (!ocrData || typeof ocrData !== 'object') {
      return {
        alignedText: '',
        monospaceText: '',
        chordPro: '',
        chordpro_content: '',
        originalKey: '',
        original_key: '',
        chords: [],
        lineCount: 0,
        source: 'text'
      };
    }

    // Direct JSON Vision AI response object
    if (typeof ocrData.chordpro_content === 'string' && ocrData.chordpro_content.trim()) {
      const cp = normalizeThaiLeadingVowelChords(ocrData.chordpro_content.trim());
      const mono = convertChordProToMonospace(cp);
      const chords = uniqueChords(extractChordsFromText(cp));
      const origKey = ocrData.original_key || detectOriginalKey(chords, cp) || 'C';
      return {
        alignedText: mono,
        monospaceText: mono,
        chordPro: cp,
        chordpro_content: cp,
        originalKey: origKey,
        original_key: origKey,
        title: ocrData.title || '',
        artist: ocrData.artist || '',
        chords: chords,
        lineCount: cp.split('\n').length,
        source: 'vision-ai'
      };
    }

    const data = ocrData.data && typeof ocrData.data === 'object' ? ocrData.data : ocrData;
    const rawText = typeof data.text === 'string' ? data.text : '';
    const ocrLines = extractOcrLines(data);

    if (!ocrLines || !hasValidWordBboxes(ocrLines)) {
      return parseRawTextToAlignedSheet(rawText);
    }

    let explicitKey = '';
    const explicitMatch = rawText.match(EXPLICIT_KEY_RE);
    if (explicitMatch && explicitMatch[1]) {
      const normK = normalizeOcrChordToken(explicitMatch[1]);
      if (isChordToken(normK)) explicitKey = normK;
    }

    const sortedLines = ocrLines
      .filter(function (l) {
        return l && ((l.text && l.text.trim()) || (Array.isArray(l.words) && l.words.length > 0));
      })
      .slice()
      .sort(function (a, b) {
        const ay = a.bbox && typeof a.bbox.y0 === 'number' ? a.bbox.y0 : 0;
        const by = b.bbox && typeof b.bbox.y0 === 'number' ? b.bbox.y0 : 0;
        return ay - by;
      });

    let pageLeftX = Infinity;
    let totalCharPx = 0;
    let totalVisualChars = 0;

    const prepared = [];
    for (let i = 0; i < sortedLines.length; i++) {
      const l = sortedLines[i];
      const words = Array.isArray(l.words)
        ? l.words.filter(function (w) {
            return w && typeof w.text === 'string' && w.text.trim().length > 0;
          })
        : [];
      const lineText =
        typeof l.text === 'string' && l.text.trim()
          ? l.text.trim()
          : words.map(function (w) { return w.text.trim(); }).join(' ');

      if (!lineText) continue;

      if (!explicitKey) {
        const km = lineText.match(EXPLICIT_KEY_RE);
        if (km && km[1]) {
          const nk = normalizeOcrChordToken(km[1]);
          if (isChordToken(nk)) explicitKey = nk;
        }
      }

      if (isWatermarkOrHeaderLine(lineText)) continue;

      const type = classifyTextLine(lineText);
      const y0 = l.bbox && typeof l.bbox.y0 === 'number' ? l.bbox.y0 : (words[0] && words[0].bbox ? words[0].bbox.y0 : 0);
      const y1 = l.bbox && typeof l.bbox.y1 === 'number' ? l.bbox.y1 : (words[0] && words[0].bbox ? words[0].bbox.y1 : y0 + 20);

      for (let w = 0; w < words.length; w++) {
        const word = words[w];
        if (word.bbox && typeof word.bbox.x0 === 'number' && typeof word.bbox.x1 === 'number') {
          if (word.bbox.x0 < pageLeftX) pageLeftX = word.bbox.x0;
          const vLen = countVisualChars(word.text.trim());
          const width = word.bbox.x1 - word.bbox.x0;
          if (vLen > 0 && width > 2) {
            totalCharPx += width;
            totalVisualChars += vLen;
          }
        }
      }

      prepared.push({
        type: type,
        text: lineText,
        words: words,
        y0: y0,
        y1: y1,
        height: Math.max(10, y1 - y0)
      });
    }

    if (!prepared.length) {
      return parseRawTextToAlignedSheet(rawText);
    }

    if (!isFinite(pageLeftX)) pageLeftX = 0;
    const avgCharWidth = totalVisualChars > 0 ? Math.max(6, totalCharPx / totalVisualChars) : 12;

    const heights = prepared.map(function (p) { return p.height; }).sort(function (a, b) { return a - b; });
    const medianHeight = heights[Math.floor(heights.length / 2)] || 24;

    const outputLines = [];
    const allChords = [];

    for (let i = 0; i < prepared.length; i++) {
      const cur = prepared[i];

      if (i > 0) {
        const prev = prepared[i - 1];
        const vGap = cur.y0 - prev.y1;
        if (vGap > medianHeight * 1.45 && outputLines.length > 0 && outputLines[outputLines.length - 1] !== '') {
          outputLines.push('');
        }
      }

      if (cur.type === 'section') {
        if (outputLines.length > 0 && outputLines[outputLines.length - 1] !== '') {
          outputLines.push('');
        }
        outputLines.push(cur.text);
        continue;
      }

      if (cur.type === 'chord') {
        const next = i + 1 < prepared.length ? prepared[i + 1] : null;
        const isPairedWithLyric =
          next &&
          next.type === 'lyric' &&
          next.y0 - cur.y1 <= medianHeight * 1.8;

        const lyricMap = isPairedWithLyric ? buildLyricWordMap(next.words, avgCharWidth) : null;

        const positioned = [];
        const sortedWords = cur.words.slice().sort(function (a, b) {
          return (a.bbox ? a.bbox.x0 : 0) - (b.bbox ? b.bbox.x0 : 0);
        });

        for (let w = 0; w < sortedWords.length; w++) {
          const word = sortedWords[w];
          const rawTok = word.text.trim();
          if (!rawTok) continue;
          if (CHORD_LINE_DECOR_RE.test(rawTok)) {
            const col = word.bbox
              ? mapChordXToLyricCol(word.bbox.x0, lyricMap, pageLeftX, avgCharWidth)
              : w * 4;
            positioned.push({ chord: rawTok, col: col });
            continue;
          }

          const norm = normalizeOcrChordToken(rawTok);
          if (isChordToken(norm)) allChords.push(norm);
          const col = word.bbox
            ? mapChordXToLyricCol(word.bbox.x0, lyricMap, pageLeftX, avgCharWidth)
            : w * 4;
          positioned.push({ chord: isChordToken(norm) ? norm : rawTok, col: col });
        }

        const chordLineStr = renderPositionedChords(positioned);
        if (chordLineStr) outputLines.push(chordLineStr);

        if (isPairedWithLyric && lyricMap) {
          outputLines.push(lyricMap.text);
          i++;
        }
        continue;
      }

      if (cur.type === 'mixed') {
        const secPref = cur.text.match(SECTION_PREFIX_RE);
        if (secPref) {
          const restNorm = secPref[2].replace(/\S+/g, function (tok) {
            if (CHORD_LINE_DECOR_RE.test(tok)) return tok;
            const norm = normalizeOcrChordToken(tok);
            if (isChordToken(norm)) {
              allChords.push(norm);
              return norm;
            }
            return tok;
          });
          outputLines.push(secPref[1].trim() + ': ' + restNorm.trim());
        } else {
          const normMixed = cur.text.replace(/\[([^\]]+)\]/g, function (full, inner) {
            const norm = normalizeOcrChordToken(inner);
            if (isChordToken(norm)) {
              allChords.push(norm);
              return '[' + norm + ']';
            }
            return full;
          });
          outputLines.push(normMixed);
        }
        continue;
      }

      const lyricMap = buildLyricWordMap(cur.words, avgCharWidth);
      outputLines.push(lyricMap.text || cur.text);
    }

    while (outputLines.length && outputLines[outputLines.length - 1] === '') {
      outputLines.pop();
    }

    const alignedText = outputLines.join('\n');
    const chordPro = convertMonospaceToChordPro(alignedText);
    const originalKey = explicitKey || detectOriginalKey(allChords, rawText);

    return {
      alignedText: alignedText,
      monospaceText: alignedText,
      chordPro: chordPro,
      chordpro_content: chordPro,
      originalKey: originalKey,
      original_key: originalKey,
      chords: uniqueChords(allChords),
      lineCount: outputLines.length,
      source: 'bbox'
    };
  }

  /* ============================================================================
   * 8) Image Preprocessing & Main Parse Pipeline (Vision AI + Memory + OCR)
   * ============================================================================ */

  async function preprocessImageForOcr(blob, opts) {
    if (!blob || typeof document === 'undefined' || typeof Blob === 'undefined') {
      return blob;
    }

    const minWidth = (opts && opts.minWidth) || 1200;
    const maxDim = (opts && opts.maxDim) || 2800;

    try {
      const img = await loadBlobAsImage(blob);
      const srcW = img.naturalWidth || img.width || 0;
      const srcH = img.naturalHeight || img.height || 0;
      if (!srcW || !srcH) return blob;

      let scale = 1;
      if (srcW < minWidth) scale = minWidth / srcW;
      if (srcW * scale > maxDim) scale = maxDim / srcW;
      if (srcH * scale > maxDim) scale = Math.min(scale, maxDim / srcH);

      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return blob;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dstW, dstH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, dstW, dstH);

      const imgData = ctx.getImageData(0, 0, dstW, dstH);
      const pixels = imgData.data;

      let lumSum = 0;
      const pixelCount = pixels.length / 4;
      for (let i = 0; i < pixels.length; i += 4) {
        lumSum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      }
      const avgLum = pixelCount > 0 ? lumSum / pixelCount : 200;
      const invertDarkBg = avgLum < 110;

      const contrast = 1.45;
      for (let i = 0; i < pixels.length; i += 4) {
        let gray = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        if (invertDarkBg) gray = 255 - gray;
        gray = (gray - 128) * contrast + 128;
        if (gray < 0) gray = 0;
        else if (gray > 255) gray = 255;
        pixels[i] = gray;
        pixels[i + 1] = gray;
        pixels[i + 2] = gray;
        pixels[i + 3] = 255;
      }

      ctx.putImageData(imgData, 0, 0);

      const processed = await new Promise(function (resolve) {
        canvas.toBlob(function (b) {
          resolve(b || blob);
        }, 'image/png');
      });

      return processed || blob;
    } catch (_err) {
      return blob;
    }
  }

  function loadBlobAsImage(blob) {
    return new Promise(function (resolve, reject) {
      if (typeof URL === 'undefined' || typeof Image === 'undefined') {
        reject(new Error('Image API unavailable'));
        return;
      }
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(objUrl);
        resolve(img);
      };
      img.onerror = function (err) {
        URL.revokeObjectURL(objUrl);
        reject(err || new Error('Failed to decode image'));
      };
      img.src = objUrl;
    });
  }

  async function fetchImageBlob(url) {
    if (!url) throw new Error('ไม่พบแหล่งรูปภาพสำหรับแกะคอร์ด');
    if (typeof Blob !== 'undefined' && url instanceof Blob) {
      return url;
    }

    const src = String(url).trim();
    if (!src) throw new Error('ไม่พบ URL รูปภาพ');

    if (src.startsWith('blob:') || src.startsWith('data:')) {
      const res = await fetchWithTimeout(src, {}, 15000);
      if (!res.ok) throw new Error('โหลดรูปภาพไม่สำเร็จ (' + res.status + ')');
      return await res.blob();
    }

    const candidates = [
      src,
      'https://wsrv.nl/?url=' + encodeURIComponent(src) + '&output=png',
      'https://images.weserv.nl/?url=' + encodeURIComponent(src) + '&output=png'
    ];

    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      try {
        const res = await fetchWithTimeout(candidates[i], { mode: 'cors' }, 15000);
        if (res.ok) {
          const b = await res.blob();
          if (b && b.size > 0) return b;
        }
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('ไม่สามารถดาวน์โหลดรูปภาพได้');
  }

  async function defaultTesseractRunner(imageBlob, opts) {
    const onProgress = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;
    if (onProgress) onProgress('กำลังโหลดเอนจิน OCR (ไทย + อังกฤษ)...', 22);

    const mod = await import(TESSERACT_CDN_URL);
    const Tesseract = mod.default || mod;
    const createWorker = Tesseract.createWorker || mod.createWorker;

    if (typeof createWorker !== 'function') {
      throw new Error('ไม่สามารถเริ่มต้น Tesseract.js ได้');
    }

    const worker = await createWorker(['tha', 'eng'], 1, {
      logger: function (m) {
        if (!onProgress || !m) return;
        const p = typeof m.progress === 'number' ? m.progress : 0;
        if (m.status === 'recognizing text') {
          onProgress('กำลังอ่านคอร์ดและเนื้อเพลงจากรูป...', Math.round(35 + p * 52));
        } else if (m.status === 'loading language traineddata') {
          onProgress('กำลังโหลดข้อมูลภาษาไทย/อังกฤษ...', Math.round(24 + p * 11));
        }
      }
    });

    try {
      return await worker.recognize(imageBlob);
    } finally {
      try {
        await worker.terminate();
      } catch (_e) {}
    }
  }

  /**
   * Main entry point:
   * 1. Fetches learned rules + verified examples from `chord_parser_memory` for `source_domain`
   * 2. Builds Dynamic Few-Shot Vision AI System Prompt
   * 3. Dispatches to Vision AI (or Spatial OCR + Learned Memory Post-Processor fallback)
   * 4. Always outputs standardized ChordPro format (`chordpro_content`, `original_key`, `source_domain`, `is_verified`)
   */
  const inflightParses = new Map();

  async function parseChordImage(imageSource, options) {
    const opts = options || {};
    const dedupeKey = !opts.ocrRunner && !opts.visionRunner
      ? (opts.songId ? 'song:' + String(opts.songId) : (typeof imageSource === 'string' && imageSource.length < 300 ? 'url:' + imageSource : ''))
      : '';

    if (dedupeKey && inflightParses.has(dedupeKey)) {
      return inflightParses.get(dedupeKey);
    }

    const runPromise = parseChordImageInternal(imageSource, opts).finally(function () {
      if (dedupeKey) inflightParses.delete(dedupeKey);
    });

    if (dedupeKey) {
      inflightParses.set(dedupeKey, runPromise);
    }
    return runPromise;
  }

  async function parseChordImageInternal(imageSource, options) {
    const opts = options || {};
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
    const fetcher = typeof opts.fetchImageBlob === 'function' ? opts.fetchImageBlob : fetchImageBlob;
    const sourceDomain = detectSourceDomain(opts.sourceDomain || opts.song || imageSource);

    onProgress('กำลังดึงความจำระบบ (Dynamic Few-Shot Memory)...', 6);
    const memory = await fetchParserMemory(sourceDomain);
    const systemPrompt = buildVisionSystemPrompt(memory);

    onProgress('กำลังเตรียมรูปภาพคอร์ด...', 10);
    let imageBlob = imageSource;
    if (!(typeof Blob !== 'undefined' && imageSource instanceof Blob)) {
      if (typeof imageSource === 'string') {
        imageBlob = await fetcher(imageSource);
      }
    }

    // Try Vision AI first unless caller explicitly supplied a custom ocrRunner
    let lastVisionError = null;
    if (!opts.ocrRunner) {
      try {
        const vCtx = {
          systemPrompt: systemPrompt,
          sourceDomain: sourceDomain,
          memory: memory,
          songId: opts.songId,
          visionRunner: opts.visionRunner,
          onProgress: onProgress,
          lastVisionError: null
        };
        const visionJson = await tryVisionAiChordPro(imageBlob, vCtx);
        if (vCtx.lastVisionError) lastVisionError = vCtx.lastVisionError;

        let rawVisionCp = '';
        if (visionJson && Array.isArray(visionJson.lines) && visionJson.lines.length > 0) {
          rawVisionCp = buildChordProFromStructuredLines(visionJson.lines);
        }
        if (!rawVisionCp && visionJson && typeof visionJson.chordpro_content === 'string' && visionJson.chordpro_content.trim()) {
          rawVisionCp = visionJson.chordpro_content.trim();
          // If Edge Function returned raw plain text from Typhoon OCR (no ChordPro brackets yet),
          // run Typhoon chord-line normalization + Thai-syllable Monospace->ChordPro conversion.
          const isTyphoonProvider = /^typhoon/i.test(String(visionJson.provider || visionJson.modelUsed || ''));
          const hasChordProBrackets = /\[[A-G|#b][^\[\]\n]*\]/.test(rawVisionCp);
          if (!hasChordProBrackets && (isTyphoonProvider || /\n/.test(rawVisionCp))) {
            const normPlain = normalizeTyphoonChordLines(rawVisionCp);
            const converted = convertMonospaceToChordPro(normPlain);
            if (converted && /\[[A-G|#b][^\[\]\n]*\]/.test(converted)) {
              rawVisionCp = converted;
            }
          }
        }

        if (rawVisionCp) {
          onProgress('กำลังผสานเนื้อเพลงแท้และล็อกพิกเซลคอร์ด...', 94);
          let cleanedCp = applyLearnedCorrectionRules(rawVisionCp, memory.correctionRules);
          const authLyrics = opts.authenticLyrics
            || (opts.song && typeof opts.song.content === 'string' && /[\u0E00-\u0E7F]/.test(opts.song.content) ? opts.song.content : '')
            || (opts.song && opts.song.src ? await fetchChordtabsLyrics(opts.song.src) : '');
          if (authLyrics) {
            const fused = fuseAuthenticLyricsIntoChordPro(cleanedCp, authLyrics);
            if (fused && fused.chordpro_content) cleanedCp = fused.chordpro_content;
          }
          const pixelLock = await realignChordProFromImageBlob(cleanedCp, imageBlob);
          if (pixelLock && pixelLock.chordpro_content) {
            cleanedCp = pixelLock.chordpro_content;
          }
          const mono = convertChordProToMonospace(cleanedCp);
          const chords = uniqueChords(extractChordsFromText(cleanedCp));
          const origKey = String(visionJson.original_key || '').trim() || detectOriginalKey(chords, cleanedCp) || 'C';

          onProgress('แกะคอร์ดด้วย Vision AI เสร็จสมบูรณ์', 100);
          return {
            title: String(visionJson.title || '').trim(),
            artist: String(visionJson.artist || '').trim(),
            original_key: origKey,
            originalKey: origKey,
            chordpro_content: cleanedCp,
            chordPro: cleanedCp,
            alignedText: mono,
            monospaceText: mono,
            source_domain: sourceDomain,
            sourceDomain: sourceDomain,
            is_verified: false,
            rawAiOutput: rawVisionCp,
            chords: chords,
            lineCount: cleanedCp.split('\n').length,
            source: 'vision-ai',
            isFallbackOcr: false,
            provider: visionJson.provider || visionJson.modelUsed || 'vision-ai',
            modelUsed: visionJson.modelUsed || visionJson.provider || 'vision-ai',
            pixelAlignmentStats: pixelLock ? pixelLock.stats : null,
            systemPromptUsed: systemPrompt,
            memoryApplied: {
              rulesCount: memory.correctionRules.length,
              examplesCount: memory.verifiedExamples.length
            },
            parsedAt: Date.now()
          };
        }
      } catch (_visionErr) {
        lastVisionError = _visionErr && _visionErr.message ? _visionErr.message : String(_visionErr);
        // If explicit visionRunner threw in test or Vision API failed, fall through only if fallback not disabled
        if (opts.strictVision) throw _visionErr;
      }
    }

    // Fallback: Preprocess + Spatial OCR + ChordPro Conversion + Learned Rules Application
    let processed = imageBlob;
    if (!opts.skipPreprocess && typeof Blob !== 'undefined' && imageBlob instanceof Blob) {
      onProgress('กำลังปรับความคมชัดรูปภาพ...', 15);
      processed = await preprocessImageForOcr(imageBlob);
    }

    const runner = typeof opts.ocrRunner === 'function' ? opts.ocrRunner : defaultTesseractRunner;
    const ocrResult = await runner(processed, {
      onProgress: onProgress,
      songId: opts.songId,
      systemPrompt: systemPrompt,
      memory: memory
    });

    onProgress('กำลังผสานเนื้อเพลงแท้และล็อกพิกเซลคอร์ด...', 94);
    const aligned = alignOcrDataToChordSheet(ocrResult);
    const rawCp = aligned.chordpro_content || aligned.chordPro || '';
    const cleanedCp = cleanOcrArtifacts(rawCp);
    let postLearnedCp = applyLearnedCorrectionRules(cleanedCp, memory.correctionRules);
    const ocrAuthLyrics = opts.authenticLyrics
      || (opts.song && typeof opts.song.content === 'string' && /[\u0E00-\u0E7F]/.test(opts.song.content) ? opts.song.content : '')
      || (opts.song && opts.song.src ? await fetchChordtabsLyrics(opts.song.src) : '');
    if (ocrAuthLyrics) {
      const fusedOcr = fuseAuthenticLyricsIntoChordPro(postLearnedCp, ocrAuthLyrics);
      if (fusedOcr && fusedOcr.chordpro_content) postLearnedCp = fusedOcr.chordpro_content;
    }
    const ocrPixelLock = await realignChordProFromImageBlob(postLearnedCp, imageBlob);
    if (ocrPixelLock && ocrPixelLock.chordpro_content) {
      postLearnedCp = ocrPixelLock.chordpro_content;
    }
    const postMono = convertChordProToMonospace(postLearnedCp);
    const finalChords = uniqueChords(extractChordsFromText(postLearnedCp));
    const finalKey = aligned.originalKey || detectOriginalKey(finalChords, postLearnedCp) || 'C';

    onProgress('แกะคอร์ดเสร็จสมบูรณ์', 100);
    return {
      title: aligned.title || '',
      artist: aligned.artist || '',
      original_key: finalKey,
      originalKey: finalKey,
      chordpro_content: postLearnedCp,
      chordPro: postLearnedCp,
      alignedText: postMono,
      monospaceText: postMono,
      source_domain: sourceDomain,
      sourceDomain: sourceDomain,
      is_verified: false,
      rawAiOutput: rawCp,
      chords: finalChords,
      lineCount: postLearnedCp ? postLearnedCp.split('\n').length : 0,
      source: 'fallback-ocr',
      isFallbackOcr: true,
      visionError: lastVisionError,
      systemPromptUsed: systemPrompt,
      memoryApplied: {
        rulesCount: memory.correctionRules.length,
        examplesCount: memory.verifiedExamples.length
      },
      parsedAt: Date.now()
    };
  }

  /* ============================================================================
   * 9) Persistence / DB Cache
   * ============================================================================ */

  function getImageSignature(song) {
    if (!song || typeof song !== 'object') return '';
    if (Array.isArray(song.images) && song.images.length && song.images[0]) {
      return 'img:' + String(song.images[0]).slice(0, 180);
    }
    if (Array.isArray(song.imgUrls) && song.imgUrls.length && song.imgUrls[0]) {
      return 'url:' + String(song.imgUrls[0]).slice(0, 180);
    }
    if (Array.isArray(song.imgIds) && song.imgIds.length && song.imgIds[0]) {
      return 'idb:' + String(song.imgIds[0]);
    }
    if (song.imageUrl) {
      return 'url:' + String(song.imageUrl).slice(0, 180);
    }
    return '';
  }

  function readCacheMap() {
    try {
      if (typeof localStorage === 'undefined') return {};
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_e) {
      return {};
    }
  }

  function compactCacheRecord(rec) {
    if (!rec || typeof rec !== 'object') return null;
    const cp = String(rec.chordpro_content || rec.chordPro || '').trim();
    if (!cp) return null;
    return {
      chordpro_content: cp,
      original_key: rec.original_key || rec.originalKey || '',
      source_domain: rec.source_domain || rec.sourceDomain || 'unknown',
      is_verified: Boolean(rec.is_verified),
      parsedAt: rec.parsedAt || Date.now()
    };
  }

  function writeCacheMap(map) {
    try {
      if (typeof localStorage === 'undefined') return;
      const entries = Object.entries(map || {})
        .map(([k, v]) => [k, compactCacheRecord(v)])
        .filter(([, v]) => Boolean(v))
        .sort((a, b) => (b[1].parsedAt || 0) - (a[1].parsedAt || 0))
        .slice(0, 30);
      const slim = {};
      for (const [k, v] of entries) slim[k] = v;
      localStorage.setItem(CACHE_KEY, JSON.stringify(slim));
    } catch (_e) {
      // Never starve main songbook localStorage quota
      try { localStorage.removeItem(CACHE_KEY); } catch {}
    }
  }

  function normalizeCachedRecord(record, song) {
    if (!record) return null;
    const fallbackDomain = detectSourceDomain(song);

    if (typeof record === 'string') {
      const trimmed = record.trim();
      if (!trimmed) return null;
      const parsed = parseRawTextToAlignedSheet(trimmed);
      return {
        original_key: parsed.originalKey,
        originalKey: parsed.originalKey,
        chordpro_content: parsed.chordPro,
        chordPro: parsed.chordPro,
        alignedText: parsed.alignedText,
        monospaceText: parsed.alignedText,
        source_domain: fallbackDomain,
        sourceDomain: fallbackDomain,
        is_verified: false,
        rawAiOutput: parsed.chordPro,
        chords: parsed.chords,
        lineCount: parsed.lineCount,
        source: parsed.source,
        parsedAt: Date.now()
      };
    }

    if (typeof record === 'object') {
      const rawCp = String(record.chordpro_content || record.chordPro || '').trim();
      const rawMono = String(record.alignedText || record.monospaceText || '').trim();
      if (!rawCp && !rawMono) return null;

      const chordPro = rawCp
        ? cleanOcrArtifacts(rawCp)
        : convertMonospaceToChordPro(rawMono);
      const alignedText = cleanOcrArtifacts(rawMono) || convertChordProToMonospace(chordPro);
      const chords = Array.isArray(record.chords) && record.chords.length
        ? record.chords
        : uniqueChords(extractChordsFromText(chordPro));
      const origKey = record.original_key || record.originalKey || detectOriginalKey(chords, chordPro) || '';
      const srcDomain = record.source_domain || record.sourceDomain || fallbackDomain;

      return {
        original_key: origKey,
        originalKey: origKey,
        chordpro_content: chordPro,
        chordPro: chordPro,
        alignedText: alignedText,
        monospaceText: alignedText,
        source_domain: srcDomain,
        sourceDomain: srcDomain,
        is_verified: Boolean(record.is_verified),
        rawAiOutput: record.rawAiOutput || chordPro,
        chords: chords,
        lineCount: record.lineCount || chordPro.split('\n').length,
        source: record.source || 'text',
        memoryApplied: record.memoryApplied || null,
        systemPromptUsed: record.systemPromptUsed || '',
        parsedAt: record.parsedAt || Date.now(),
        verifiedAt: record.verifiedAt || null
      };
    }

    return null;
  }

  function getCachedParsedChord(song) {
    if (!song || typeof song !== 'object') return null;

    // 1) Top-level standardized ChordPro song fields (from Supabase songs table)
    if (typeof song.chordpro_content === 'string' && song.chordpro_content.trim()) {
      const fromFields = normalizeCachedRecord({
        chordpro_content: song.chordpro_content,
        original_key: song.original_key || song.key || '',
        source_domain: song.source_domain || detectSourceDomain(song),
        is_verified: Boolean(song.is_verified),
        rawAiOutput: (song.parsedChordSheet && song.parsedChordSheet.rawAiOutput) || song.chordpro_content
      }, song);
      if (fromFields) return fromFields;
    }

    // 2) song.parsedChordSheet object
    if (song.parsedChordSheet) {
      const fromSong = normalizeCachedRecord(song.parsedChordSheet, song);
      if (fromSong) return fromSong;
    }

    // 3) LocalStorage cache by song.id or image signature
    const cache = readCacheMap();
    if (song.id && cache[song.id]) {
      const fromId = normalizeCachedRecord(cache[song.id], song);
      if (fromId) return fromId;
    }

    const sig = getImageSignature(song);
    if (sig && cache[sig]) {
      const fromSig = normalizeCachedRecord(cache[sig], song);
      if (fromSig) return fromSig;
    }

    return null;
  }

  function saveParsedChord(song, parsedData, saveToSongAdapter) {
    const normalized = normalizeCachedRecord(parsedData, song);
    if (!normalized) return null;

    const cache = readCacheMap();
    if (song && song.id) {
      cache[song.id] = normalized;
    } else {
      const sig = getImageSignature(song);
      if (sig) cache[sig] = normalized;
    }
    writeCacheMap(cache);

    if (song && typeof song === 'object') {
      song.original_key = normalized.original_key;
      song.chordpro_content = normalized.chordpro_content;
      song.source_domain = normalized.source_domain;
      song.is_verified = normalized.is_verified;
      song.parsedChordSheet = normalized;
    }

    if (typeof saveToSongAdapter === 'function' && song && song.id) {
      try {
        saveToSongAdapter(song.id, normalized);
      } catch (_e) {}
    }

    return normalized;
  }

  function clearCachedParsedChord(songOrId) {
    if (!songOrId) return;
    const cache = readCacheMap();
    if (typeof songOrId === 'string') {
      delete cache[songOrId];
    } else if (typeof songOrId === 'object') {
      if (songOrId.id) delete cache[songOrId.id];
      const sig = getImageSignature(songOrId);
      if (sig) delete cache[sig];
    }
    writeCacheMap(cache);
  }

  /* ============================================================================
   * Public API
   * ============================================================================ */

  const api = {
    CACHE_KEY: CACHE_KEY,
    MEMORY_KEY: MEMORY_KEY,
    VISION_CFG_KEY: VISION_CFG_KEY,
    CHORD_RE: CHORD_RE,
    VISION_SYSTEM_PROMPT_TEMPLATE: VISION_SYSTEM_PROMPT_TEMPLATE,

    // Configuration & Domain Detection
    configureBackend: configureBackend,
    detectSourceDomain: detectSourceDomain,
    getVisionConfig: getVisionConfig,
    setVisionConfig: setVisionConfig,

    // Music theory & transposition
    noteIndex: noteIndex,
    isChordToken: isChordToken,
    normalizeOcrChordToken: normalizeOcrChordToken,
    transposeChord: transposeChord,
    preferFlat: preferFlat,
    detectOriginalKey: detectOriginalKey,
    convertMonospaceToChordPro: convertMonospaceToChordPro,
    convertChordProToMonospace: convertChordProToMonospace,
    transposeMonospaceText: transposeMonospaceText,
    transposeChordProText: transposeChordProText,

    // Dynamic Learning Memory & Few-Shot Prompt Builder
    buildVisionSystemPrompt: buildVisionSystemPrompt,
    fetchParserMemory: fetchParserMemory,
    extractLearningDiff: extractLearningDiff,
    applyLearnedCorrectionRules: applyLearnedCorrectionRules,
    cleanOcrArtifacts: cleanOcrArtifacts,
    sanitizeChordLineText: sanitizeChordLineText,
    sanitizeChordPro: cleanOcrArtifacts,
    saveVerifiedAndTeach: saveVerifiedAndTeach,

    // Spatial OCR & Thai syllable alignment
    classifyTextLine: classifyTextLine,
    getThaiSyllableStarts: getThaiSyllableStarts,
    snapIndexToThaiSyllableStart: snapIndexToThaiSyllableStart,
    normalizeThaiLeadingVowelChords: normalizeThaiLeadingVowelChords,
    formatChordProStanzaSpacing: formatChordProStanzaSpacing,
    measureProportionalVisualWidth: measureProportionalVisualWidth,
    buildChordProFromStructuredLines: buildChordProFromStructuredLines,
    mergeVisionSlicePayloads: mergeVisionSlicePayloads,
    extractPixelChordLyricPairs: extractPixelChordLyricPairs,
    realignChordProFromImagePixels: realignChordProFromImagePixels,
    realignChordProFromImageBlob: realignChordProFromImageBlob,
    extractLyricsFromChordtabsHtml: extractLyricsFromChordtabsHtml,
    fetchChordtabsLyrics: fetchChordtabsLyrics,
    fuseAuthenticLyricsIntoChordPro: fuseAuthenticLyricsIntoChordPro,
    buildChordStripsCompositeBlob: buildChordStripsCompositeBlob,
    nudgeChordBySyllable: nudgeChordBySyllable,
    alignOcrDataToChordSheet: alignOcrDataToChordSheet,
    parseRawTextToAlignedSheet: parseRawTextToAlignedSheet,

    // Image preprocessing & Vision/OCR runner
    preprocessImageForOcr: preprocessImageForOcr,
    fetchImageBlob: fetchImageBlob,
    parseChordImage: parseChordImage,
    parseImageToChords: parseChordImage, // Alias for app.js OCR modal
    testVisionConnection: testVisionConnection,
    TYPHOON_OCR_V2_PROMPT: TYPHOON_OCR_V2_PROMPT,
    parseTyphoonOcrElements: parseTyphoonOcrElements,
    extractPlainTextFromTyphoonOutput: extractPlainTextFromTyphoonOutput,
    normalizeTyphoonChordLines: normalizeTyphoonChordLines,
    parseTyphoonOcrResponse: parseTyphoonOcrResponse,

    // Persistence / DB cache
    getCachedParsedChord: getCachedParsedChord,
    saveParsedChord: saveParsedChord,
    clearCachedParsedChord: clearCachedParsedChord
  };

  global.MellowChordParser = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
