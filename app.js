'use strict';

/**
 * ==============================================================================
 * mellowchords - คลังคอร์ดกลางคืน (Night Busker Chordbook)
 * Real Web Chord Extraction, Key-Consistent Alignment, Guitar Audio & Metronome
 * ==============================================================================
 */

/* ==============================================================================
 * 1) การตั้งค่า (Configuration) & คลังเพลงคอร์ดจริงมาตรฐานในแอป
 * ============================================================================== */
const CFG = {
  url: 'https://otbfzxypqyzobglbdrxp.supabase.co',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im90YmZ6eHlwcXl6b2JnbGJkcnhwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI5NzA2MTksImV4cCI6MjEwODU0NjYxOX0.GouGscQsPmLRrHZwSz9W71IY-sgDo_nmOZs55Eciqf4'
};

const POPULAR_SONGS = [];
const MOCK_DB = [];

function hash(s) {
  if (!s || typeof s !== 'string') return '0';
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return '' + h;
}

/* ==============================================================================
 * 2) ทฤษฎีดนตรี, การวิเคราะห์คีย์จริงจากคอร์ดในเนื้อเพลง, เสียงดีดคอร์ดกีตาร์ & Capo
 * ============================================================================== */
const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const BASE   = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const FLAT_KEYS = [5, 10, 3, 8, 1]; // F, Bb, Eb, Ab, Db

const CHORD_RE = /^[A-G][#b]?(?:maj|min|dim|aug|sus|add|m|M|\d+|[#b+\-°()])*(?:\/[A-G][#b]?)?$/;
const isChord = t => CHORD_RE.test(t);
const noteIndex = n => {
  if (!n || typeof n !== 'string') return 0;
  const ch0 = n[0] ? n[0].toUpperCase() : '';
  const root = BASE[ch0];
  if (root === undefined) return 0;
  return (root + (n[1] === '#' ? 1 : n[1] === 'b' ? -1 : 0) + 12) % 12;
};

function transposeChord(ch, shift, flat) {
  const s = (((parseInt(shift, 10) || 0) % 12) + 12) % 12;
  if (!s || !ch) return ch;
  const m = String(ch).replace(/♯/g, '#').replace(/♭/g, 'b').match(/^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/);
  if (!m) return ch;
  const N = flat ? FLATS : SHARPS, tr = n => N[(noteIndex(n) + s) % 12];
  return tr(m[1]) + (m[2] || '') + (m[3] ? '/' + tr(m[3]) : '');
}

function preferFlat(key, shift) {
  const m = (key || '').match(/^([A-G][#b♯♭]?)(.*)$/);
  if (!m) return false;
  const s = (((parseInt(shift, 10) || 0) % 12) + 12) % 12;
  const minor = /^m(?!aj)/i.test(m[2]), t = (noteIndex(m[1]) + s) % 12;
  const majEq = minor ? (t + 3) % 12 : t;
  if (majEq === 6) return m[1].includes('b') || m[1].includes('♭');
  return FLAT_KEYS.includes(majEq);
}

const normShift = s => {
  const n = parseInt(s, 10);
  if (isNaN(n)) return 0;
  return Math.max(-12, Math.min(12, n));
};

function calcKeyShift(fromKey, toKey) {
  if (!fromKey || !toKey) return 0;
  const m1 = String(fromKey).match(/([A-G][#b]?)/i);
  const m2 = String(toKey).match(/([A-G][#b]?)/i);
  if (!m1 || !m2) return 0;
  const r1 = noteIndex(m1[1].toUpperCase());
  const r2 = noteIndex(m2[1].toUpperCase());
  if (isNaN(r1) || isNaN(r2)) return 0;
  const v = ((r2 - r1) % 12 + 12) % 12;
  return v > 6 ? v - 12 : v;
}

const fmtShift = s => (s === 0 ? 'คีย์เดิม' : (s > 0 ? '+' : '') + s + ' คีย์');

// วิเคราะห์คีย์เพลงจริงจากชุดคอร์ดที่ปรากฏในเนื้อเพลงนั้นโดยตรง (เพื่อให้คีย์และคอร์ดบนเนื้อเพลงตรงกัน 100%)
function detectTrueKeyFromChords(chordList, explicitText = '') {
  const explicitMatch = String(explicitText || '').match(/(?:key|คีย์)\s*[:=]?\s*([A-G][#b]?m?)\b/i);
  if (explicitMatch && isChord(explicitMatch[1])) {
    return explicitMatch[1];
  }

  const valid = (chordList || [])
    .map(c => c.replace(/\/.*$/, '').trim())
    .filter(isChord);
  if (!valid.length) return '';

  const parsed = valid.map(c => {
    const m = c.match(/^([A-G][#b]?)(m(?!aj))?/);
    return m ? { raw: m[1] + (m[2] || ''), root: noteIndex(m[1]), isMinor: !!m[2] } : null;
  }).filter(Boolean);

  if (!parsed.length) return valid[0];

  // Major scale diatonic triads offsets: I(0,Maj), ii(2,min), iii(4,min), IV(5,Maj), V(7,Maj), vi(9,min)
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
    for (const ch of parsed) {
      const match = DIATONIC.find(d => (tonic + d.offset) % 12 === ch.root && d.minor === ch.isMinor);
      if (match) score += match.weight;
    }
    const first = parsed[0];
    const last = parsed[parsed.length - 1];
    if (first.root === tonic && !first.isMinor) score += 4.5;
    if (last.root === tonic && !last.isMinor) score += 2.5;

    const relMinor = (tonic + 9) % 12;
    let minorScore = score;
    if (first.root === relMinor && first.isMinor) minorScore += 4.0;
    if (last.root === relMinor && last.isMinor) minorScore += 2.0;

    const useFlats = FLAT_KEYS.includes(tonic);
    const scaleNames = useFlats ? FLATS : SHARPS;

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

function getCapoRecommendation(origKey, targetKey) {
  if (!origKey || !targetKey) return '';
  const m = targetKey.match(/^([A-G][#b]?)(m(?!aj))?/);
  if (!m) return '';
  const targetIdx = noteIndex(m[1]);
  const isMinor = !!m[2];
  const easyShapes = isMinor
    ? [{ name: 'Am', idx: 9 }, { name: 'Em', idx: 4 }, { name: 'Dm', idx: 2 }]
    : [{ name: 'C', idx: 0 }, { name: 'G', idx: 7 }, { name: 'D', idx: 2 }, { name: 'A', idx: 9 }, { name: 'E', idx: 4 }];

  let best = null;
  for (const sh of easyShapes) {
    const capo = (targetIdx - sh.idx + 12) % 12;
    if (capo > 0 && capo <= 7) {
      if (!best || capo < best.capo) best = { capo, shape: sh.name };
    }
  }
  return best ? `🎸 Capo เฟรต ${best.capo} (จับทรง ${best.shape})` : '';
}

const GUITAR_VOICINGS = {
  'C': [-1, 3, 2, 0, 1, 0], 'Cm': [-1, 3, 5, 5, 4, 3], 'C7': [-1, 3, 2, 3, 1, 0], 'Cmaj7': [-1, 3, 2, 0, 0, 0],
  'C#': [-1, 4, 6, 6, 6, 4], 'Db': [-1, 4, 6, 6, 6, 4], 'C#m': [-1, 4, 6, 6, 5, 4], 'C#m7': [-1, 4, 6, 4, 5, 4],
  'D': [-1, -1, 0, 2, 3, 2], 'Dm': [-1, -1, 0, 2, 3, 1], 'D7': [-1, -1, 0, 2, 1, 2], 'Dmaj7': [-1, -1, 0, 2, 2, 2], 'Dm7': [-1, -1, 0, 2, 1, 1], 'Dsus4': [-1, -1, 0, 2, 3, 3],
  'D#': [-1, 6, 8, 8, 8, 6], 'Eb': [-1, 6, 8, 8, 8, 6], 'D#m': [-1, 6, 8, 8, 7, 6], 'Ebm': [-1, 6, 8, 8, 7, 6],
  'E': [0, 2, 2, 1, 0, 0], 'Em': [0, 2, 2, 0, 0, 0], 'E7': [0, 2, 0, 1, 0, 0], 'Emaj7': [0, 2, 1, 1, 0, 0], 'Em7': [0, 2, 0, 0, 0, 0], 'Esus4': [0, 2, 2, 2, 0, 0],
  'F': [1, 3, 3, 2, 1, 1], 'Fm': [1, 3, 3, 1, 1, 1], 'F7': [1, 3, 1, 2, 1, 1], 'Fmaj7': [-1, -1, 3, 2, 1, 0], 'Fm7': [1, 3, 1, 1, 1, 1],
  'F#': [2, 4, 4, 3, 2, 2], 'Gb': [2, 4, 4, 3, 2, 2], 'F#m': [2, 4, 4, 2, 2, 2], 'F#m7': [2, 4, 2, 2, 2, 2], 'F#7': [2, 4, 2, 3, 2, 2],
  'G': [3, 2, 0, 0, 0, 3], 'Gm': [3, 5, 5, 3, 3, 3], 'G7': [3, 2, 0, 0, 0, 1], 'Gmaj7': [3, 2, 0, 0, 0, 2], 'Gm7': [3, 5, 3, 3, 3, 3], 'Gsus4': [3, 3, 0, 0, 1, 3],
  'G#': [4, 6, 6, 5, 4, 4], 'Ab': [4, 6, 6, 5, 4, 4], 'G#m': [4, 6, 6, 4, 4, 4], 'Abm': [4, 6, 6, 4, 4, 4],
  'A': [-1, 0, 2, 2, 2, 0], 'Am': [-1, 0, 2, 2, 1, 0], 'A7': [-1, 0, 2, 0, 2, 0], 'Amaj7': [-1, 0, 2, 1, 2, 0], 'Am7': [-1, 0, 2, 0, 1, 0], 'Asus2': [-1, 0, 2, 2, 0, 0], 'Asus4': [-1, 0, 2, 2, 3, 0],
  'A#': [-1, 1, 3, 3, 3, 1], 'Bb': [-1, 1, 3, 3, 3, 1], 'A#m': [-1, 1, 3, 3, 2, 1], 'Bbm': [-1, 1, 3, 3, 2, 1], 'Bb7': [-1, 1, 3, 1, 3, 1],
  'B': [-1, 2, 4, 4, 4, 2], 'Bm': [-1, 2, 4, 4, 3, 2], 'B7': [-1, 2, 1, 2, 0, 2], 'Bm7': [-1, 2, 4, 2, 3, 2]
};

// Web Audio API Acoustic Guitar Chord Strum Synthesizer
let audioCtx = null;
const OPEN_STRING_MIDI = [40, 45, 50, 55, 59, 64]; // E2, A2, D3, G3, B3, E4

function getAudioContext() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) audioCtx = new AudioContextClass();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function strumGuitarChord(chordName) {
  const ctx = getAudioContext();
  if (!ctx) return;

  const baseName = chordName.replace(/\/.*$/, '');
  let frets = GUITAR_VOICINGS[baseName] || GUITAR_VOICINGS[baseName.replace(/add9|9|11|13/g, '')];

  // Fallback synthetic triad if uncommon chord
  if (!frets) {
    const m = baseName.match(/^([A-G][#b]?)(m(?!aj))?/);
    if (!m) return;
    const rootMidi = 48 + noteIndex(m[1]);
    const third = m[2] ? 3 : 4;
    playMidiNotes(ctx, [rootMidi - 12, rootMidi, rootMidi + third, rootMidi + 7]);
    return;
  }

  const midiNotes = [];
  for (let s = 0; s < 6; s++) {
    if (frets[s] >= 0) {
      midiNotes.push(OPEN_STRING_MIDI[s] + frets[s]);
    }
  }
  playMidiNotes(ctx, midiNotes);
}

function playMidiNotes(ctx, midiNotes) {
  const now = ctx.currentTime;
  midiNotes.forEach((midi, idx) => {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const start = now + idx * 0.035; // Guitar strum stagger across strings

    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc2.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, start);
    osc2.frequency.setValueAtTime(freq * 1.002, start);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(freq * 4, start);
    filter.frequency.exponentialRampToValueAtTime(freq * 1.2, start + 1.4);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(0.16, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, start + 1.8);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc2.start(start);
    osc.stop(start + 1.85);
    osc2.stop(start + 1.85);
  });
}

function buildChordDiagramSVG(chordName) {
  const baseName = chordName.replace(/\/.*$/, '');
  const frets = GUITAR_VOICINGS[baseName] || GUITAR_VOICINGS[baseName.replace(/add9|9|11|13/g, '')];
  if (!frets) return null;

  const activeFrets = frets.filter(f => f > 0);
  const minFret = activeFrets.length ? Math.min(...activeFrets) : 1;
  const maxFret = activeFrets.length ? Math.max(...activeFrets) : 4;
  const startFret = maxFret <= 4 ? 1 : minFret;

  let svg = `<svg viewBox="0 0 180 210" xmlns="http://www.w3.org/2000/svg">`;
  if (startFret === 1) {
    svg += `<rect x="30" y="34" width="120" height="5" fill="#f4f4f6" rx="2"/>`;
  } else {
    svg += `<text x="20" y="55" fill="#f59e0b" font-size="13" font-weight="bold" text-anchor="end">${startFret}fr</text>`;
  }

  for (let f = 0; f <= 5; f++) {
    const y = 38 + f * 30;
    svg += `<line x1="30" y1="${y}" x2="150" y2="${y}" stroke="#3a3a46" stroke-width="1.5"/>`;
  }

  for (let s = 0; s < 6; s++) {
    const x = 30 + s * 24;
    svg += `<line x1="${x}" y1="38" x2="${x}" y2="188" stroke="#71717a" stroke-width="${s < 3 ? 2 : 1.3}"/>`;
    const fret = frets[s];
    if (fret === -1) {
      svg += `<text x="${x}" y="26" fill="#ef4444" font-size="14" font-weight="bold" text-anchor="middle">✕</text>`;
    } else if (fret === 0) {
      svg += `<circle cx="${x}" cy="21" r="5" fill="none" stroke="#22c55e" stroke-width="2"/>`;
    } else {
      const relFret = fret - startFret + 1;
      const cy = 38 + (relFret - 0.5) * 30;
      svg += `<circle cx="${x}" cy="${cy}" r="9" fill="#f59e0b"/>`;
      svg += `<text x="${x}" y="${cy + 4}" fill="#09090b" font-size="11" font-weight="bold" text-anchor="middle">${fret}</text>`;
    }
  }
  svg += `</svg>`;
  return svg;
}

function showChordPopup(chordName) {
  strumGuitarChord(chordName);
  modal(`🎸 คอร์ด ${chordName}`, (box, _close, ov) => {
    if (ov) ov.classList.add('is-popup-over');
    const wrap = mk('div', 'chordDiagWrap');
    const svg = buildChordDiagramSVG(chordName);
    if (svg) {
      wrap.innerHTML = svg;
    } else {
      wrap.appendChild(mk('p', 'muted', `คอร์ด ${chordName} (คอร์ดประยุกต์ / Slash Chord)`));
    }
    const playBtn = btn(`🔊 ฟังเสียงดีดคอร์ด ${chordName}`, () => strumGuitarChord(chordName), 'primary small');
    playBtn.style.marginTop = '8px';
    const hint = mk('p', 'muted small', 'สาย 6 (ซ้าย) → สาย 1 (ขวา)');
    hint.style.textAlign = 'center';
    wrap.append(playBtn, hint);
    box.appendChild(wrap);
  });
}

/* ==============================================================================
 * 3) Smart Parser & Section Detector
 * ============================================================================== */
const THAI_MARK = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
const safeCut = (i, s) => {
  while (i < s.length && THAI_MARK.test(s[i])) i++;
  return i;
};

function isChordLine(l) {
  if (!l.trim()) return false;
  const Parser = window.MellowChordParser;
  const sanitized = (Parser && typeof Parser.cleanOcrArtifacts === 'function')
    ? Parser.cleanOcrArtifacts(l)
    : l;
  const cleaned = sanitized.replace(/^\s*(intro|instru|instrument|interlude|solo|outro|outtro|ending)\s*[:\-]?\s*/i, '')
                   .replace(/\(.*?\)/g, '')
                   .replace(/[|/\\\-]+/g, ' ')
                   .trim();
  if (!cleaned) return false;
  const t = cleaned.split(/\s+/).filter(Boolean);
  if (!t.length) return false;
  const chordHits = t.filter(x => isChord(x) || x === '*' || x === '%' || x === '87').length;
  return chordHits > 0 && (chordHits === t.length || (t.length >= 2 && chordHits / t.length >= 0.6));
}

function getSectionType(line) {
  const clean = line.replace(/[\[\]():]/g, '').trim().toLowerCase();
  if (/^(intro|อินโทร)/i.test(clean)) return 'intro';
  if (/^(chorus|hook|ฮุก|ท่อนฮุก)/i.test(clean)) return 'chorus';
  if (/^(verse|ท่อน|เวิร์ส|\d+)/i.test(clean)) return 'verse';
  if (/^(bridge|ท่อนแยก|ส่ง)/i.test(clean)) return 'bridge';
  if (/^(solo|instru|instrument|interlude|โซโล่)/i.test(clean)) return 'solo';
  if (/^(outro|outtro|out-tro|ending|จบ|ท่อนจบ)/i.test(clean)) return 'outro';
  return 'general';
}

function parseSong(text) {
  const L = String(text || '').replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  const out = [];

  for (let i = 0; i < L.length; i++) {
    const line = L[i];
    if (!line.trim()) {
      out.push({ type: 'blank' });
      continue;
    }

    const introInline = line.match(/^\s*(intro|instru|instrument|interlude|solo|outro|outtro|ending)\s*[:\-]\s*(.+)$/i);
    if (introInline && isChordLine(introInline[2])) {
      const secName = introInline[1].charAt(0).toUpperCase() + introInline[1].slice(1).toLowerCase();
      out.push({ type: 'section', secType: getSectionType(secName), text: `[${secName}]` });
      const chordPart = introInline[2].replace(/[|/]+/g, '  ');
      const toks = [...chordPart.matchAll(/\S+/g)].map(m => ({ chord: isChord(m[0]) ? m[0] : '', text: isChord(m[0]) ? '' : m[0] + ' ' }));
      out.push({ type: 'line', chordOnly: toks.every(x => !x.text.trim()), segs: toks });
      continue;
    }

    if (isChordLine(line)) {
      const toks = [...line.matchAll(/\S+/g)].map(m => ({ t: m[0], i: m.index }));
      const next = L[i + 1];
      const isTabLine = next && /^\s*[1-6eBGDAE]\s*[|\-]/.test(next);
      if (next !== undefined && next.trim() && !isChordLine(next) && !isTabLine) {
        let p = 0;
        const cuts = toks.map(k => (p = Math.max(p, safeCut(k.i, next))));
        const segs = [];
        if (cuts[0] > 0) segs.push({ chord: '', text: next.slice(0, cuts[0]) });
        toks.forEach((k, n) => segs.push({ chord: k.t, text: next.slice(cuts[n], cuts[n + 1]) }));
        out.push({ type: 'line', segs });
        i++;
      } else {
        out.push({ type: 'line', chordOnly: true, segs: toks.map(k => ({ chord: k.t, text: '' })) });
      }
      continue;
    }

    const re = /\[([^\]]+)\]/g;
    if ([...line.matchAll(re)].some(m => isChord(m[1]))) {
      const segs = [];
      let cur = { chord: '', text: '' }, last = 0;
      for (const m of line.matchAll(re)) {
        cur.text += line.slice(last, m.index);
        last = m.index + m[0].length;
        if (isChord(m[1])) {
          segs.push(cur);
          cur = { chord: m[1], text: '' };
        } else {
          cur.text += m[0];
        }
      }
      cur.text += line.slice(last);
      segs.push(cur);
      out.push({ type: 'line', segs: segs.filter(s => s.chord || s.text) });
      continue;
    }

    const isSection = line.length < 50 && (
      /^\s*\[[^\]]+\]\s*$/.test(line) ||
      /^\s*(intro|verse|chorus|hook|bridge|solo|instru|instrument|outro|outtro|ending|interlude|pre-?chorus|ท่อน|อินโทร|ฮุก|ท่อนฮุก|โซโล่|ท่อนจบ)\s*[:\-]?\s*$/i.test(line)
    );

    if (isSection) {
      const secType = getSectionType(line);
      out.push({ type: 'section', secType, text: line.trim() });
    } else {
      out.push({ type: 'line', segs: [{ chord: '', text: line }] });
    }
  }
  return out;
}

// ดึงรายชื่อคอร์ดทั้งหมดที่ปรากฏในเนื้อเพลงจริงๆ
function extractUniqueChordsFromSheet(text) {
  const list = [];
  for (const l of parseSong(text)) {
    if (l.segs) {
      for (const s of l.segs) {
        if (isChord(s.chord) && !list.includes(s.chord)) {
          list.push(s.chord);
        }
      }
    }
  }
  return list;
}

function detectKey(text, titleHint = '') {
  const allChords = [];
  for (const l of parseSong(text)) {
    if (l.segs) {
      for (const s of l.segs) {
        if (isChord(s.chord)) allChords.push(s.chord);
      }
    }
  }
  return detectTrueKeyFromChords(allChords, titleHint);
}

function renderSheet(box, text, shift, flat) {
  box.replaceChildren();
  const isInlineChordPro = /\{\s*(?:comment|c)\s*:/i.test(text || '') ||
    /\[[A-G|#b][^\[\]\r\n]*\][\u0E00-\u0E7FA-Za-z]/.test(text || '') ||
    /\[\|\s*[A-G]/.test(text || '');
  if (isInlineChordPro && window.MellowChordTextViewer && typeof window.MellowChordTextViewer.renderChordProToElement === 'function') {
    const origKey = (current && current.song && (current.song.original_key || current.song.key)) || detectKey(text) || 'C';
    window.MellowChordTextViewer.renderChordProToElement(box, text, {
      semitones: shift || 0,
      originalKey: origKey,
      accidentalMode: typeof flat === 'boolean' ? (flat ? 'flat' : 'sharp') : 'auto',
      card: false,
      onChordClick: ch => showChordPopup(ch)
    });
    return;
  }
  for (const item of parseSong(text)) {
    if (item.type === 'blank') {
      box.appendChild(mk('div', 'line blank'));
      continue;
    }

    if (item.type === 'section') {
      const secBadge = mk('div', `secBadge sec-${item.secType}`, item.text);
      box.appendChild(secBadge);
      continue;
    }

    const hasChord = item.segs.some(s => s.chord);
    const row = mk('div', 'line' + (item.chordOnly ? ' chordonly' : '') + (hasChord ? ' hasChords' : ' noChords'));
    for (const s of item.segs) {
      const seg = mk('span', 'seg');
      if (hasChord) {
        const trChord = s.chord ? transposeChord(s.chord, shift, flat) : '';
        const chSpan = mk('span', 'ch', trChord);
        if (trChord && isChord(trChord)) {
          chSpan.title = `แตะเพื่อฟังเสียงและดูตารางคอร์ด ${trChord}`;
          chSpan.onclick = (e) => {
            e.stopPropagation();
            showChordPopup(trChord);
          };
        }
        seg.appendChild(chSpan);
      }
      seg.appendChild(mk('span', 'ly', s.text));
      row.appendChild(seg);
    }
    box.appendChild(row);
  }
}

/* ==============================================================================
 * 4) Smart Formatter
 * ============================================================================== */
function smartFormatChordSheet(rawText, convertToBracket = false) {
  if (!rawText) return '';
  const lines = rawText.replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  const formatted = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trimEnd();

    const secMatch = line.match(/^\s*[\[(]?\s*(intro|verse\s*\d*|chorus|hook|bridge|solo|instru|instrument|outro|outtro|ending|pre-?chorus|อินโทร|ฮุก|ท่อนฮุก|โซโล่|ท่อนแยก|ท่อนจบ)\s*[:\])]?\s*$/i);
    if (secMatch) {
      let name = secMatch[1].trim();
      const lower = name.toLowerCase();
      if (/intro|อินโทร/i.test(lower)) name = 'Intro';
      else if (/chorus|hook|ฮุก|ท่อนฮุก/i.test(lower)) name = 'Chorus';
      else if (/solo|instru|instrument|โซโล่/i.test(lower)) name = 'Solo';
      else if (/bridge|ท่อนแยก/i.test(lower)) name = 'Bridge';
      else if (/outro|outtro|ending|ท่อนจบ/i.test(lower)) name = 'Outro';
      else if (/verse/i.test(lower)) name = name.charAt(0).toUpperCase() + name.slice(1);

      formatted.push(`\n[${name}]`);
      continue;
    }

    if (convertToBracket && isChordLine(line) && i + 1 < lines.length && lines[i + 1].trim() && !isChordLine(lines[i + 1])) {
      const next = lines[i + 1].trimEnd();
      const toks = [...line.matchAll(/\S+/g)].map(m => ({ t: m[0], i: m.index }));
      let p = 0;
      const cuts = toks.map(k => (p = Math.max(p, safeCut(k.i, next))));
      let result = '';
      if (cuts[0] > 0) result += next.slice(0, cuts[0]);
      toks.forEach((k, idx) => {
        result += `[${k.t}]` + next.slice(cuts[idx], cuts[idx + 1] || next.length);
      });
      formatted.push(result);
      i++;
      continue;
    }

    formatted.push(line);
  }

  return formatted.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ==============================================================================
 * 5) Real Web Chord Search & Key-Consistent Extractor
 *    (ดึงเฉพาะตารางคอร์ดจริงจากเว็บ และซิงก์คีย์กับคอร์ดในเนื้อเพลงให้ตรงกัน 100%)
 * ============================================================================== */
function cleanTitle(t) {
  return (t || '')
    .replace(/\s*\(Key\s*[A-G][#b]?m?\)/gi, '')
    .replace(/\s*\(คอร์ด\s*ง่ายๆ?\).*$/i, '')
    .replace(/\s*-\s*เนื้อเพลง.*$/i, '')
    .replace(/^คอร์ด(เพลง)?\s*/i, '')
    .replace(/คอร์ด\s*$/i, '')
    .replace(/\s*เวอร์ชั่น\s*\d+.*$/i, '')
    .trim();
}

function parseTitleAndArtist(rawTitle, snippet = '', url = '') {
  let title = '', artist = '', key = '';
  let str = String(rawTitle || '').replace(/[\r\n]+/g, ' ').trim();

  // Extract key
  const km = str.match(/\(\s*Key\s*([A-G][#b]?m?)\s*\)/i) || str.match(/\bKey\s*([A-G][#b]?m?)\b/i);
  if (km) key = km[1];

  // 1. ตรวจหาชื่อศิลปินจาก snippet ก่อน (เช่น "- ศิลปิน Greasy Cafe" บน Chordtabs)
  if (snippet) {
    const artSnippet = String(snippet).match(/(?:ศิลปิน|artist)\s*[:：\-]?\s*([^\n,;|.]+?)(?=\s+(?:อัลบั้ม|album|ค่าย|สังกัด|คำร้อง|ทำนอง|เรียบเรียง|\||$|\n))/i);
    if (artSnippet) {
      artist = artSnippet[1].replace(/\*\*/g, '').replace(/\s*[-–—].*$/, '').trim();
    }
  }

  let cleaned = str
    .replace(/\(\s*Key\s*[A-G][#b]?m?\s*\)/gi, '')
    .replace(/\|\s*(Chordtabs(?:\.in\.th)?|MusicATM|คอร์ดกีตาร์|คอร์ดเพลง|sanook|guitarthai|chordzaa|meemodel).*$/i, '')
    .trim();

  // จัดการกรณี Title มี pipe เช่น "สิ่งเหล่านี้คอร์ด | คอร์ด สิ่งเหล่านี้ Greasy Cafe"
  if (cleaned.includes('|')) {
    const parts = cleaned.split('|').map(p => p.trim());
    cleaned = parts[0];
    if (!artist && parts.length > 1) {
      const p2 = parts[1].replace(/^(คอร์ด|เนื้อเพลง|คอร์ดเพลง|เพลง)\s*/i, '').trim();
      const p2Art = p2.match(/(?:ศิลปิน|artist)\s*[:：\-]?\s*([^\n,;|.]+)/i) ||
                    p2.match(/[-–—]\s*(.+)$/);
      if (p2Art) {
        artist = p2Art[1].trim();
      } else {
        const tPrefix = cleaned.replace(/\s*คอร์ด.*$/i, '').trim();
        if (tPrefix && p2.startsWith(tPrefix)) {
          artist = p2.slice(tPrefix.length).trim();
        }
      }
    }
  }

  // Common prefix clean
  cleaned = cleaned
    .replace(/^(เนื้อเพลง\s*และ\s*คอร์ด|เนื้อเพลง\s*คอร์ด|คอร์ดเพลง|คอร์ดกีตาร์|คอร์ด)\s*/i, '')
    .replace(/\s*คอร์ด(กีตาร์|เพลง)?\s*$/i, '')
    .replace(/\s*\(คอร์ด\s*ง่ายๆ?\).*$/i, '')
    .trim();

  // Split on hyphen or slash or 'โดย'
  if (cleaned.includes(' - ')) {
    const parts = cleaned.split(/\s+-\s+/);
    title = parts[0].trim();
    if (!artist) {
      artist = parts.slice(1).join(' - ')
        .replace(/\s*[-–—]\s*(คอร์ด|เนื้อเพลง|แทปกีตาร์|musicatm|chordtabs).*$/i, '')
        .replace(/\s*(คอร์ด|เนื้อเพลง|แทปกีตาร์|musicatm|chordtabs).*$/i, '')
        .replace(/\s*[-–—]\s*$/, '')
        .trim();
    }
  } else if (cleaned.includes(' / ')) {
    const parts = cleaned.split(/\s+\/\s+/);
    title = parts[0].trim();
    if (!artist) artist = parts.slice(1).join(' / ').trim();
  } else if (cleaned.includes(' โดย ')) {
    const parts = cleaned.split(/\s+โดย\s+/);
    title = parts[0].trim();
    if (!artist) artist = parts.slice(1).join(' โดย ').trim();
  } else {
    title = cleaned;
  }

  // ถ้า title ยังมีชื่อ artist ติดอยู่ที่ท้าย
  if (artist && title.toLowerCase().endsWith(artist.toLowerCase())) {
    title = title.slice(0, title.length - artist.length).trim();
  }

  title = title.replace(/\s*คอร์ด.*$/i, '').replace(/^คอร์ด\s*/i, '').trim();
  artist = (artist || '').replace(/^(โดย|by)\s*/i, '').replace(/\*\*/g, '').trim();

  if (!title && url) {
    try {
      title = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '')
        .replace(/\.\w+$/, '')
        .replace(/[-_+]+/g, ' ')
        .trim();
    } catch {}
  }
  return { title, artist, key };
}

function cleanExtractedWebChordPage(rawContent) {
  const lines = String(rawContent || '').replace(/\r/g, '').split('\n');
  let rawTitle = '';
  const bodyLines = [];
  let startedChordSection = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('Title:')) {
      rawTitle = trimmed.replace(/^Title:\s*/, '').trim();
      continue;
    }

    if (!startedChordSection) {
      if (
        /^(Intro|Instru|Instrument|Verse|Chorus|Solo)\s*[:\-]/i.test(trimmed) ||
        /^เพลง\s+.+/i.test(trimmed) ||
        isChordLine(line) ||
        (/\[([A-G][#b]?[^\]]*)\]/.test(line))
      ) {
        startedChordSection = true;
      } else {
        continue;
      }
    }

    if (
      /^(ความคิดเห็น|คอมเมนต์|เพลงอื่นๆ|คอร์ดเพลงอื่นๆ|แชร์ไปยัง|Tags:|Copyright|All Rights Reserved)/i.test(trimmed) ||
      trimmed.startsWith('*   [')
    ) {
      break;
    }

    if (/^!\[.*?\]\(.*?\)$/.test(trimmed) || /^\[.*?\]\(https?:\/\/.*?\)$/.test(trimmed)) {
      continue;
    }

    if (/^\s*[1-6eBGDAE]\s*[|\-][0-9hHpPsb/\-^]+/.test(trimmed) || /^-{15,}$/.test(trimmed)) {
      continue;
    }

    bodyLines.push(line.replace(/\s+$/, ''));
  }

  const finalSheet = bodyLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { rawTitle, text: finalSheet };
}

function extractChordTextFromHtml(html) {
  if (html.startsWith('Title:') && html.includes('Markdown Content:')) {
    return cleanExtractedWebChordPage(html);
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const ogTitle = doc.querySelector('meta[property="og:title"]');
  const h1 = doc.querySelector('h1');
  const rawTitle = ((ogTitle && ogTitle.content) || (h1 && h1.textContent) || doc.title || '').trim();

  doc.querySelectorAll('script, style, nav, header, footer, noscript, svg, iframe, form, button, .ads, .ad, .advertisement, .banner, .social-share, .comments, .related-posts, #sidebar, .sidebar').forEach(n => n.remove());

  doc.querySelectorAll('[class*="chord"], [id*="chord"], font[color]').forEach(el => {
    const txt = el.textContent.trim();
    if (isChord(txt)) {
      el.replaceWith(`[${txt}]`);
    }
  });

  const chordRoot = doc.querySelector('#chord_text') ||
                    doc.querySelector('.chord_text') ||
                    doc.querySelector('.chord-content') ||
                    doc.querySelector('.song-content') ||
                    doc.querySelector('pre.chord') ||
                    doc.querySelector('.entry-content pre') ||
                    doc.querySelector('article pre') ||
                    doc.querySelector('pre') ||
                    doc.querySelector('.entry-content') ||
                    doc.querySelector('article') ||
                    doc.querySelector('main') ||
                    doc.body;

  chordRoot.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
  chordRoot.querySelectorAll('p, div, li, h1, h2, h3, h4, tr').forEach(n => n.append('\n'));

  const rawText = (chordRoot.textContent || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const cleaned = cleanExtractedWebChordPage(rawText);
  return { rawTitle, text: cleaned.text || rawText };
}

async function fetchPageWithFallbacks(url) {
  const userProxy = (LS.get(PROXY, '') || '').trim();
  if (userProxy) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const r = await fetch(userProxy.replace('{url}', encodeURIComponent(url)), { signal: ctrl.signal });
      clearTimeout(timer);
      if (r.ok) {
        const text = await r.text();
        if (text && text.length > 200) return text;
      }
    } catch {}
  }

  const attempts = [
    { endpoint: `https://r.jina.ai/${url}`, headers: { 'X-Engine': 'direct' } },
    { endpoint: `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`, headers: {} }
  ];

  const fetchOne = async ({ endpoint, headers }) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(endpoint, { headers, signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      if (text && text.length > 200 && !text.includes('Performing security verification')) {
        return text;
      }
      throw new Error('EMPTY_OR_BLOCKED');
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  };

  try {
    return await Promise.any(attempts.map(fetchOne));
  } catch {
    throw new Error('ไม่สามารถดึงข้อมูลจากลิงก์นี้ได้');
  }
}

function extractRealChordsFromSnippet(title, snippet) {
  const combined = `${title} ${snippet}`.replace(/\*\*/g, '');
  const chords = [];

  const chordMentions = [...combined.matchAll(/(?:คอร์ด|chord)\s+([A-G][#b]?(?:maj|min|dim|aug|sus|add|m|M|\d+)*(?:\/[A-G][#b]?)?)\b/gi)];
  for (const m of chordMentions) {
    if (isChord(m[1]) && !chords.includes(m[1])) chords.push(m[1]);
  }

  const listMatch = combined.match(/ประกอบด้วย[^.]*/i);
  if (listMatch) {
    for (const tok of listMatch[0].split(/[\s,]+/)) {
      const cleanTok = tok.replace(/[^A-Za-z0-9#b/]/g, '');
      if (isChord(cleanTok) && !chords.includes(cleanTok)) chords.push(cleanTok);
    }
  }

  const trueKey = detectTrueKeyFromChords(chords, combined);
  return { chords, trueKey };
}

function parseDdgLiteMarkdown(md, q) {
  const items = [];
  const entryRegex = /\d+\.\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)\s*\n([\s\S]*?)(?=\n\d+\.\[|$)/g;
  for (const m of md.matchAll(entryRegex)) {
    const rawLinkTitle = m[1].trim();
    let targetUrl = m[2].trim();
    const snippetBlock = m[3].trim();

    const uddgMatch = targetUrl.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch) {
      targetUrl = decodeURIComponent(uddgMatch[1]);
    }

    let domain = '';
    try {
      domain = new URL(targetUrl).hostname.replace(/^www\./, '');
    } catch {
      continue;
    }

    const isChordtabs = domain.includes('chordtabs.in.th');
    if (/\/(artist|category|tag|search)\//i.test(targetUrl)) continue;
    if (isChordtabs && (!/\/\d+/.test(targetUrl) && !/song\.php/i.test(targetUrl))) continue;

    let { chords, trueKey } = extractRealChordsFromSnippet(rawLinkTitle, snippetBlock);
    const { title, artist, key } = parseTitleAndArtist(rawLinkTitle, snippetBlock, targetUrl);
    if (key && !trueKey) trueKey = key;

    const displayDomain = isChordtabs ? 'chordtabs.in.th (คอร์ดภาพ)' : domain;

    items.push({
      id: 'web-' + hash(targetUrl),
      title: title || q,
      artist: artist || '',
      key: trueKey || '',
      realChords: chords,
      url: targetUrl,
      domain: displayDomain,
      isChordtabs,
      snippet: snippetBlock.replace(/\*\*/g, '').split('\n')[0].slice(0, 120),
      source: 'web'
    });
  }
  return items;
}

const SEARCH_CACHE_KEY = 'nightChordbook.searchCache.v1';
const SEARCH_CACHE_TTL_MS = 8 * 60 * 1000;
const searchMemCache = new Map();
const inFlightSearches = new Map();

function readSearchCache(qLower) {
  const now = Date.now();
  const memHit = searchMemCache.get(qLower);
  if (memHit && now - memHit.ts < SEARCH_CACHE_TTL_MS) {
    return memHit.items;
  }
  try {
    const raw = sessionStorage.getItem(SEARCH_CACHE_KEY);
    if (raw) {
      const store = JSON.parse(raw);
      const entry = store && store[qLower];
      if (entry && now - entry.ts < SEARCH_CACHE_TTL_MS && Array.isArray(entry.items)) {
        searchMemCache.set(qLower, entry);
        return entry.items;
      }
    }
  } catch {}
  return null;
}

function writeSearchCache(qLower, items) {
  const entry = { ts: Date.now(), items };
  searchMemCache.set(qLower, entry);
  try {
    const raw = sessionStorage.getItem(SEARCH_CACHE_KEY);
    const store = raw ? JSON.parse(raw) : {};
    store[qLower] = entry;
    const keys = Object.keys(store);
    if (keys.length > 40) {
      keys.sort((a, b) => (store[a].ts || 0) - (store[b].ts || 0));
      for (let i = 0; i < keys.length - 40; i++) delete store[keys[i]];
    }
    sessionStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(store));
  } catch {}
}

// ค้นหาหน้าคอร์ดจริงจากเว็บ โดยอิง Chordtabs เป็นหลักพร้อมระบบแคชและรวมคำขอที่ซ้ำกัน
async function searchChordtabsDatabaseFirst(q) {
  if (!q || typeof sb === 'undefined' || !sb || typeof cloudOn !== 'function' || !cloudOn()) return [];
  const clean = q.replace(/[%_,()]/g, ' ').trim();
  if (!clean) return [];
  const out = [];
  const seen = new Set();

  try {
    const songsQuery = Promise.resolve(
      sb
        .from('songs')
        .select('id,title,artist,song_key,original_key,content,chordpro_content,images,src,source_domain')
        .or(`title.ilike.%${clean}%,artist.ilike.%${clean}%`)
        .limit(6)
    ).catch(() => null);
    const cacheQuery = Promise.resolve(
      sb
        .from('chordtabs_cache')
        .select('chordtabs_id,title,artist,original_key,source_url,image_url,chordpro_content')
        .or(`title.ilike.%${clean}%,artist.ilike.%${clean}%`)
        .order('hit_count', { ascending: false })
        .limit(8)
    ).catch(() => null);

    const timeoutP = new Promise(res => setTimeout(() => res([null, null]), 1800));
    const [songsRes, cacheRes] = await Promise.race([
      Promise.all([songsQuery, cacheQuery]),
      timeoutP
    ]);

    if (songsRes && !songsRes.error && Array.isArray(songsRes.data)) {
      for (const r of songsRes.data) {
        if (!r || !r.title) continue;
        const key = (r.src || r.id || r.title).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const ctId = extractChordtabsId(r.src);
        const imgs = Array.isArray(r.images) ? r.images.slice() : [];
        if (!imgs.length && ctId) imgs.push(`https://chordtabs.in.th/img/nm/${ctId}.png`);
        const textVal = r.content || '';
        out.push({
          ...r,
          key: r.original_key || r.song_key || 'C',
          text: textVal,
          _ctSongId: ctId || undefined,
          images: imgs,
          source: 'db-cache',
          isChordtabs: Boolean((r.src && r.src.includes('chordtabs')) || ctId || r.source_domain === 'chordtabs'),
          domain: '⚡ ในฐานข้อมูล',
          realChords: extractUniqueChordsFromSheet(r.chordpro_content || textVal)
        });
      }
    }

    if (cacheRes && Array.isArray(cacheRes.data)) {
      for (const c of cacheRes.data) {
        if (!c || !c.title) continue;
        const ctId = String(c.chordtabs_id || '').trim();
        const url = c.source_url || (ctId ? `https://chordtabs.in.th/${ctId}/` : '');
        const dedupeKey = (url || ctId || c.title).toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const imgUrl = c.image_url || (ctId ? `https://chordtabs.in.th/img/nm/${ctId}.png` : '');
        out.push({
          id: ctId ? `ct-${ctId}` : ('ct-' + hash(c.title + c.artist)),
          title: c.title,
          artist: c.artist || '',
          key: c.original_key || 'C',
          text: '',
          chordpro_content: c.chordpro_content || '',
          images: imgUrl ? [imgUrl] : [],
          src: url,
          url: url,
          _ctSongId: ctId || null,
          source: 'db-cache',
          isChordtabs: true,
          domain: '⚡ แคชฐานข้อมูล (Chordtabs)',
          realChords: extractUniqueChordsFromSheet(c.chordpro_content || '')
        });
      }
    }
  } catch (_) {}
  return out;
}

async function searchRealWebChords(query, optionsOrSignal = null) {
  const q = query.trim();
  if (!q) return { results: [], webTrueKey: '' };

  const isOptsObj = optionsOrSignal && typeof optionsOrSignal === 'object' && !(typeof AbortSignal !== 'undefined' && optionsOrSignal instanceof AbortSignal) && typeof optionsOrSignal.aborted !== 'boolean';
  const externalSignal = isOptsObj ? (optionsOrSignal.signal || null) : optionsOrSignal;
  const forceWeb = Boolean(isOptsObj && optionsOrSignal.forceWeb);

  const results = [];
  const qLower = q.toLowerCase();
  const t = qLower.split(/\s+/).filter(Boolean);
  const seenKeys = new Set();

  if (!forceWeb) {
    // 1. คลังเพลงในเครื่องของผู้ใช้
    for (const s of loadBook()) {
      const h = (s.title + ' ' + (s.artist || '')).toLowerCase();
      if (t.every(x => h.includes(x))) {
        seenKeys.add((s.src || s.id || s.title).toLowerCase());
        results.push({
          ...s,
          source: 'builtin',
          domain: '💾 ในคลังเครื่อง',
          realChords: extractUniqueChordsFromSheet(s.text)
        });
      }
    }

    // 2. แอบค้นหาจาก Database (public.songs + public.chordtabs_cache) ก่อนเสมอ
    const dbHits = await searchChordtabsDatabaseFirst(q);
    for (const hit of dbHits) {
      const k = (hit.src || hit.id || hit.title).toLowerCase();
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      results.push(hit);
    }

    // หากพบเพลงที่ตรงชื่อเพลงเป๊ะในคลังหรือฐานข้อมูลแล้ว ไม่ต้องยิงเว็บให้เปลือง (แต่หากค้นด้วยชื่อศิลปินหรือคำบางส่วน ให้รวมผลจากเว็บ Chordtabs ด้วย)
    const hasExactDbTitleMatch = results.some(r => {
      const rt = String(r.title || '').trim().toLowerCase();
      const rtFull = `${rt} ${String(r.artist || '').trim().toLowerCase()}`.trim();
      return rt === qLower || rtFull === qLower;
    });
    if (hasExactDbTitleMatch) {
      const finalResults = results.slice(0, 10);
      const bestKey = finalResults.find(r => r.key)?.key || '';
      return { results: finalResults, webTrueKey: bestKey };
    }
  } else {
    // Even in forceWeb mode, check shared chordtabs_cache first for verified Chordtabs URLs
    const dbHits = await searchChordtabsDatabaseFirst(q);
    for (const hit of dbHits) {
      if (!hit || !hit.isChordtabs || (!hit.url && !hit.src && !hit._ctSongId)) continue;
      const k = (hit.src || hit.url || hit.id || hit.title).toLowerCase();
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      results.push({ ...hit, url: hit.url || hit.src });
    }
  }

  // 3. ตรวจแคช (in-memory + sessionStorage) และรวม in-flight promise (เฉพาะ chordtabs.in.th)
  let relevantWeb = readSearchCache(qLower);

  if (!relevantWeb) {
    let webPromise = inFlightSearches.get(qLower);
    if (!webPromise) {
      webPromise = (async () => {
        const fetchDdg = async (searchStr) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 4500);
          try {
            const ddgUrl = `https://r.jina.ai/https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(searchStr)}`;
            const res = await fetch(ddgUrl, { signal: ctrl.signal });
            clearTimeout(timer);
            if (res.ok) return parseDdgLiteMarkdown(await res.text(), q);
          } catch {
            clearTimeout(timer);
          }
          return [];
        };

        const chordtabsItems = await fetchDdg(`${q} site:chordtabs.in.th`);

        const seenUrls = new Set();
        const rawWebList = [];
        for (const item of chordtabsItems) {
          if (!item || !item.url || !item.url.includes('chordtabs.in.th')) continue;
          if (seenUrls.has(item.url)) continue;
          seenUrls.add(item.url);
          rawWebList.push(item);
        }

        const hasExactMatches = rawWebList.some(it => (it.title || '').toLowerCase().includes(qLower));
        const filtered = hasExactMatches
          ? rawWebList.filter(it => (it.title || '').toLowerCase().includes(qLower) || (it.artist || '').toLowerCase().includes(qLower))
          : rawWebList;

        filtered.sort((a, b) => {
          const aCt = (a.isChordtabs || (a.domain && a.domain.includes('chordtabs')) || (a.url && a.url.includes('chordtabs.in.th'))) ? 1 : 0;
          const bCt = (b.isChordtabs || (b.domain && b.domain.includes('chordtabs')) || (b.url && b.url.includes('chordtabs.in.th'))) ? 1 : 0;
          if (aCt !== bCt) return bCt - aCt;

          let scA = 0, scB = 0;
          const aT = (a.title || '').toLowerCase(), bT = (b.title || '').toLowerCase();
          const aA = (a.artist || '').toLowerCase(), bA = (b.artist || '').toLowerCase();

          if (aT === qLower) scA += 100; else if (aT.includes(qLower)) scA += 60;
          if (aA.includes(qLower)) scA += 30;

          if (bT === qLower) scB += 100; else if (bT.includes(qLower)) scB += 60;
          if (bA.includes(qLower)) scB += 30;

          return scB - scA;
        });

        if (filtered.length) writeSearchCache(qLower, filtered);
        return filtered;
      })().finally(() => {
        inFlightSearches.delete(qLower);
      });
      inFlightSearches.set(qLower, webPromise);
    }

    if (externalSignal) {
      if (externalSignal.aborted) return { results: [], webTrueKey: '' };
      relevantWeb = await new Promise(resolve => {
        const onAbort = () => resolve([]);
        externalSignal.addEventListener('abort', onAbort, { once: true });
        webPromise.then(items => {
          externalSignal.removeEventListener('abort', onAbort);
          resolve(externalSignal.aborted ? [] : items);
        }).catch(() => {
          externalSignal.removeEventListener('abort', onAbort);
          resolve([]);
        });
      });
    } else {
      relevantWeb = await webPromise.catch(() => []);
    }
  }

  for (const item of relevantWeb) {
    results.push(item);
  }

  // ไม่แสดงเยอะเกินไป ตัดเหลือ 6-8 ผลลัพธ์ที่ตรงที่สุด เพื่อความรวดเร็วและไม่รก
  const finalResults = results.slice(0, 8);
  const bestKey = finalResults.find(r => r.key)?.key || '';

  return { results: finalResults, webTrueKey: bestKey };
}

// ฟังก์ชันสกัดท่อนเพลงเริ่มต้นสำหรับเล่นสด
function autoExtractSectionsFromText(text) {
  if (!text) return [];
  const lines = text.split('\n');
  const sections = [];
  let secIdx = 1;

  for (const line of lines) {
    const trimmed = line.trim();
    const m = trimmed.match(/^\[(Intro|Instru|Verse\s*\d*|Pre-Chorus|Chorus|Hook|Solo|Bridge|Outro|ท่อน[^\s\]]+)\]/i) ||
              trimmed.match(/^(Intro|Instru|Verse\s*\d*|Pre-Chorus|Chorus|Hook|Solo|Bridge|Outro|ท่อน[^\s:]+)\s*[:\-]/i);
    if (m) {
      const name = m[1].replace(/[:\-]$/, '').trim();
      const cue = trimmed.slice(m[0].length).replace(/^[\s:\-]+/, '').trim();
      sections.push({
        id: 'sec-' + (secIdx++),
        name,
        tag: name.toLowerCase().includes('chorus') ? 'x2' : '',
        cue: cue || ''
      });
    }
  }

  if (!sections.length) {
    sections.push(
      { id: 'sec-1', name: 'Intro', tag: '', cue: '' },
      { id: 'sec-2', name: 'Verse 1', tag: '', cue: '' },
      { id: 'sec-3', name: 'Pre-Chorus', tag: '', cue: '' },
      { id: 'sec-4', name: 'Chorus', tag: 'x2', cue: 'ร้องคู่' },
      { id: 'sec-5', name: 'Verse 2', tag: '', cue: '' },
      { id: 'sec-6', name: 'Chorus', tag: 'x2', cue: '' },
      { id: 'sec-7', name: 'Solo', tag: '8 ห้อง', cue: 'กีต้าร์ลีด' },
      { id: 'sec-8', name: 'Chorus', tag: 'x2', cue: 'ส่งกลองเต็ม' },
      { id: 'sec-9', name: 'Outro', tag: '', cue: 'จบ' }
    );
  }

  return sections;
}

// ==============================================================================
// Fast (< 5s) Chordtabs Image Pipeline Helpers
// ==============================================================================
const CT_IMG_MAP_KEY = 'nightChordbook.ctImgMap.v1';
const ctResolvedImgMem = new Map();
const inFlightCtMeta = new Map();
const inFlightCtBgCache = new Set();

function extractChordtabsId(url) {
  if (!url || typeof url !== 'string') return '';
  const m = url.match(/chordtabs\.in\.th\/(\d+)/i) || url.match(/[?&]song_id=(\d+)/i);
  return m ? m[1] : '';
}

function getCachedCtImgUrl(songId) {
  if (!songId) return '';
  if (ctResolvedImgMem.has(songId)) return ctResolvedImgMem.get(songId);
  try {
    const map = JSON.parse(localStorage.getItem(CT_IMG_MAP_KEY) || '{}');
    if (map && typeof map[songId] === 'string') {
      ctResolvedImgMem.set(songId, map[songId]);
      return map[songId];
    }
  } catch {}
  return '';
}

function setCachedCtImgUrl(songId, imgUrl) {
  if (!songId || !imgUrl) return;
  ctResolvedImgMem.set(songId, imgUrl);
  try {
    const map = JSON.parse(localStorage.getItem(CT_IMG_MAP_KEY) || '{}');
    map[songId] = imgUrl;
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (let i = 0; i < keys.length - 200; i++) delete map[keys[i]];
    }
    localStorage.setItem(CT_IMG_MAP_KEY, JSON.stringify(map));
  } catch {}
}

function resolveChordtabsMetaViaJina(targetUrl, timeoutMs = 4500) {
  if (!targetUrl) return Promise.resolve(null);
  if (inFlightCtMeta.has(targetUrl)) return inFlightCtMeta.get(targetUrl);

  const p = (async () => {
    const songId = extractChordtabsId(targetUrl);
    const extractFromText = (rawText) => {
      if (!rawText) return '';
      const fullMatch =
        rawText.match(/!\[.*?\]\((https?:\/\/(?:www\.)?chordtabs\.in\.th\/img\/nm\/[^\s)"']+\.(?:png|webp|jpe?g|gif))\)/i) ||
        rawText.match(/(https?:\/\/(?:www\.)?chordtabs\.in\.th\/img\/nm\/[^\s)"'<>]+\.(?:png|webp|jpe?g|gif))/i);
      if (fullMatch) return fullMatch[1].replace(/^http:\/\//i, 'https://');
      const relMatch = rawText.match(/(?:src|href|content)=["']?(?:https?:\/\/(?:www\.)?chordtabs\.in\.th)?\/?(img\/nm\/[^\s)"'<>]+\.(?:png|webp|jpe?g|gif))/i) ||
        rawText.match(/\b(img\/nm\/[^\s)"'<>]+\.(?:png|webp|jpe?g|gif))/i);
      if (relMatch) return 'https://chordtabs.in.th/' + relMatch[1].replace(/^\/+/, '');
      return '';
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const jinaUrl = `https://r.jina.ai/${targetUrl}`;
      const res = await fetch(jinaUrl, {
        headers: { 'X-Engine': 'direct', 'X-With-Images-Summary': 'true' },
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (res.ok) {
        const md = await res.text();
        let chordImgUrl = extractFromText(md);
        if (chordImgUrl && songId) setCachedCtImgUrl(songId, chordImgUrl);

        let { title, artist, key } = parseTitleAndArtist('', md, targetUrl);
        const titleLine = md.split('\n').find(l => l.startsWith('Title:') || l.startsWith('# '));
        if (titleLine) {
          const parsedH = parseTitleAndArtist(titleLine.replace(/^Title:\s*|^#\s*/, ''), md, targetUrl);
          if (parsedH.title) title = parsedH.title;
          if (parsedH.artist && !artist) artist = parsedH.artist;
          if (parsedH.key && !key) key = parsedH.key;
        }

        const chordsUsed = [];
        for (const cm of md.matchAll(/chord-([A-G][#b]?(?:m|maj|dim|aug|sus|\d+)*)/gi)) {
          if (!chordsUsed.includes(cm[1])) chordsUsed.push(cm[1]);
        }
        if (!chordsUsed.length) {
          for (const cm of md.matchAll(/\/([A-G][#b]?(?:m|maj|dim|aug|sus|\d+)*)\.webp/gi)) {
            if (!chordsUsed.includes(cm[1])) chordsUsed.push(cm[1]);
          }
        }
        if (!key && chordsUsed.length) key = chordsUsed[0];
        if (chordImgUrl) {
          return { chordImgUrl, title, artist, key, chordsUsed };
        }
      }
    } catch {
      clearTimeout(timer);
    }

    // Secondary fallback: scrape Chordtabs HTML via allorigins if Jina was rate-limited or missed image
    try {
      const ctrl2 = new AbortController();
      const timer2 = setTimeout(() => ctrl2.abort(), 4500);
      const proxyRes = await fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`, { signal: ctrl2.signal });
      clearTimeout(timer2);
      if (proxyRes.ok) {
        const html = await proxyRes.text();
        const chordImgUrl = extractFromText(html);
        if (chordImgUrl) {
          if (songId) setCachedCtImgUrl(songId, chordImgUrl);
          return { chordImgUrl, title: '', artist: '', key: '', chordsUsed: [] };
        }
      }
    } catch {}

    return null;
  })().finally(() => {
    inFlightCtMeta.delete(targetUrl);
  });

  inFlightCtMeta.set(targetUrl, p);
  return p;
}

const DEVICE_IMG_LRU_KEY = 'nightChordbook.imgCacheLru.v1';
const MAX_DEVICE_IMG_CACHE = 250;
const inFlightDeviceImgCache = new Map();

function unwrapProxyImageUrl(rawUrl) {
  let out = String(rawUrl || '').trim();
  if (!out) return '';
  try {
    if (out.includes('wsrv.nl') || out.includes('weserv.nl')) {
      const u = new URL(out);
      const inner = u.searchParams.get('url');
      if (inner) {
        out = /^https?:\/\//i.test(inner) ? inner : 'https://' + inner;
      }
    }
  } catch {}
  return out;
}

function normalizeRemoteImageCacheKey(rawUrl, ctSongId = '') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return ctSongId ? `ct-img-${ctSongId}` : '';
  if (/^(?:img-|ct-img-|url-|sb-)/i.test(clean)) return clean;
  if (ctSongId && /^\d+$/.test(String(ctSongId))) return `ct-img-${ctSongId}`;
  const originUrl = unwrapProxyImageUrl(clean);
  if (!/^https?:\/\//i.test(originUrl)) return '';
  const ctNumMatch = originUrl.match(/chordtabs\.in\.th\/img\/nm\/(\d+)\.(?:png|jpe?g|webp|gif)/i);
  if (ctNumMatch) return `ct-img-${ctNumMatch[1]}`;
  try {
    const u = new URL(originUrl);
    if (u.hostname.includes('supabase.co') && u.pathname.includes('/storage/v1/object/')) {
      const mImg = u.pathname.match(/\/(img-[^/?#]+)\.[a-z0-9]+$/i);
      if (mImg) return mImg[1];
      return 'sb-' + hash(u.origin + u.pathname);
    }
    u.searchParams.delete('_t');
    u.searchParams.delete('_lb');
    u.searchParams.delete('_retry');
    return 'url-' + hash(u.toString());
  } catch {
    return 'url-' + hash(originUrl);
  }
}

function isEvictableDeviceCacheKey(key) {
  return typeof key === 'string' && /^(?:ct-img-|url-|sb-)/i.test(key);
}

function touchDeviceImgCacheLru(key) {
  if (!isEvictableDeviceCacheKey(key)) return;
  try {
    const raw = localStorage.getItem(DEVICE_IMG_LRU_KEY);
    const lru = raw ? JSON.parse(raw) : {};
    const map = (lru && typeof lru === 'object' && !Array.isArray(lru)) ? lru : {};
    map[key] = Date.now();
    const entries = Object.entries(map);
    if (entries.length > MAX_DEVICE_IMG_CACHE) {
      entries.sort((a, b) => (a[1] || 0) - (b[1] || 0));
      const excess = entries.length - MAX_DEVICE_IMG_CACHE;
      for (let i = 0; i < excess; i++) {
        const oldKey = entries[i][0];
        delete map[oldKey];
        if (isEvictableDeviceCacheKey(oldKey)) {
          idbDel(oldKey).catch(() => {});
        }
      }
    }
    localStorage.setItem(DEVICE_IMG_LRU_KEY, JSON.stringify(map));
  } catch {}
}

async function getCachedDeviceImageBlob(keyOrUrl, ctSongId = '') {
  if (!keyOrUrl && !ctSongId) return null;
  const candidates = [];
  const pushKey = k => { if (k && !candidates.includes(k)) candidates.push(k); };
  const raw = String(keyOrUrl || '').trim();
  if (/^(?:img-|ct-img-|url-|sb-)/i.test(raw)) pushKey(raw);
  if (ctSongId) pushKey(`ct-img-${ctSongId}`);
  const normKey = normalizeRemoteImageCacheKey(raw, ctSongId);
  pushKey(normKey);
  for (const k of candidates) {
    try {
      const b = await idbGet(k);
      if (b instanceof Blob && b.size > 0) {
        touchDeviceImgCacheLru(k);
        return { key: k, blob: b };
      }
    } catch {}
  }
  return null;
}

function cacheRemoteImageInDevice(imageUrl, opts = {}) {
  const raw = String(imageUrl || '').trim();
  if (!raw || /^(?:data:|blob:)/i.test(raw)) return Promise.resolve(null);
  const ctSongId = opts.ctSongId ? String(opts.ctSongId) : '';
  const songRef = opts.songRef || null;
  const originUrl = unwrapProxyImageUrl(raw);
  if (!/^https?:\/\//i.test(originUrl)) return Promise.resolve(null);

  const idbKey = normalizeRemoteImageCacheKey(originUrl, ctSongId);
  if (!idbKey) return Promise.resolve(null);
  if (inFlightDeviceImgCache.has(idbKey)) return inFlightDeviceImgCache.get(idbKey);

  if (ctSongId && originUrl.includes('chordtabs.in.th/img/nm/')) {
    setCachedCtImgUrl(ctSongId, originUrl);
  }

  const job = (async () => {
    try {
      const existing = await idbGet(idbKey).catch(() => null);
      if (existing instanceof Blob && existing.size > 0) {
        touchDeviceImgCacheLru(idbKey);
        return idbKey;
      }

      const fetchCandidates = [];
      const isSupabaseSigned = originUrl.includes('supabase.co') && originUrl.includes('/storage/v1/object/');
      if (isSupabaseSigned) {
        fetchCandidates.push(originUrl);
      }
      if (raw !== originUrl && (raw.includes('wsrv.nl') || raw.includes('weserv.nl'))) {
        fetchCandidates.push(raw);
      }
      fetchCandidates.push(
        `https://wsrv.nl/?url=${encodeURIComponent(originUrl)}&output=webp&q=85&w=1400&we`,
        `https://images.weserv.nl/?url=${encodeURIComponent(originUrl)}&output=webp`
      );
      if (!isSupabaseSigned && !fetchCandidates.includes(originUrl)) {
        fetchCandidates.push(originUrl);
      }

      for (const candidateUrl of fetchCandidates) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4500);
        try {
          const res = await fetch(candidateUrl, { signal: ctrl.signal });
          clearTimeout(timer);
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && ct.startsWith('image/')) {
            const blob = await res.blob();
            if (blob && blob.size > 0) {
              await idbPut(idbKey, blob);
              touchDeviceImgCacheLru(idbKey);
              if (ctSongId && idbKey !== `ct-img-${ctSongId}`) {
                await idbPut(`ct-img-${ctSongId}`, blob).catch(() => {});
                touchDeviceImgCacheLru(`ct-img-${ctSongId}`);
              }
              if (ctSongId && songRef && Array.isArray(songRef.images)) {
                const ctKey = `ct-img-${ctSongId}`;
                const idx = songRef.images.indexOf(imageUrl);
                if (idx >= 0) songRef.images[idx] = ctKey;
                else if (songRef.images.length === 1 && /^https?:\/\//i.test(songRef.images[0])) {
                  songRef.images[0] = ctKey;
                }
                const book = loadBook();
                const bi = book.findIndex(s => s.id === songRef.id);
                if (bi >= 0 && Array.isArray(book[bi].images)) {
                  const matchIdx = book[bi].images.indexOf(imageUrl);
                  if (matchIdx >= 0) {
                    book[bi].images[matchIdx] = ctKey;
                    saveBook(book);
                  } else if (book[bi].images.length === 1 && typeof book[bi].images[0] === 'string' && /^https?:\/\//i.test(book[bi].images[0]) && book[bi].images[0].includes('chordtabs.in.th')) {
                    book[bi].images[0] = ctKey;
                    saveBook(book);
                  }
                }
              }
              return idbKey;
            }
          }
        } catch {
          clearTimeout(timer);
        }
      }
      return null;
    } finally {
      inFlightDeviceImgCache.delete(idbKey);
      inFlightCtBgCache.delete(idbKey);
    }
  })();

  inFlightDeviceImgCache.set(idbKey, job);
  inFlightCtBgCache.add(idbKey);
  return job;
}

function cacheChordtabsImageInBackground(songId, imageUrl, songRef = null) {
  if (!songId || !imageUrl) return;
  cacheRemoteImageInDevice(imageUrl, { ctSongId: songId, songRef });
}

function prewarmSongsImageCache(songs, currentIdx = 0, lookahead = 2) {
  if (!Array.isArray(songs) || !songs.length || navigator.onLine === false) return;
  const start = Math.max(0, Number(currentIdx) || 0);
  const targets = [];
  for (let offset = 1; offset <= lookahead; offset++) {
    const s = songs[start + offset];
    if (s && s.type !== 'break') targets.push(s);
  }
  if (!targets.length) return;
  setTimeout(async () => {
    for (const s of targets) {
      const ctId = s._ctSongId || extractChordtabsId(s.src || s.url || '') || '';
      const imgs = Array.isArray(s.images) && s.images.length
        ? s.images
        : (ctId ? [`https://chordtabs.in.th/img/nm/${ctId}.png`] : []);
      const first = imgs[0];
      if (!first || typeof first !== 'string') continue;
      if (/^(?:data:|blob:)/i.test(first)) continue;
      const existing = await getCachedDeviceImageBlob(first, ctId);
      if (existing) continue;
      const urlToFetch = /^ct-img-(\d+)$/i.test(first)
        ? `https://chordtabs.in.th/img/nm/${first.match(/^ct-img-(\d+)$/i)[1]}.png`
        : first;
      if (/^https?:\/\//i.test(urlToFetch)) {
        await cacheRemoteImageInDevice(urlToFetch, { ctSongId: ctId }).catch(() => {});
      }
    }
  }, 600);
}

function saveChordtabsGlobalCache(song) {
  if (!song || !song.title || typeof sb === 'undefined' || !sb || typeof cloudOn !== 'function' || !cloudOn()) return;
  const ctId = song._ctSongId || extractChordtabsId(song.src || song.url || '') || '';
  if (!ctId) return;
  const firstImg = Array.isArray(song.images) && song.images.length
    ? song.images.find(u => typeof u === 'string' && /^https?:\/\//i.test(u)) || `https://chordtabs.in.th/img/nm/${ctId}.png`
    : `https://chordtabs.in.th/img/nm/${ctId}.png`;
  const cpText = String(song.chordpro_content || '').trim();
  const payload = {
    p_chordtabs_id: String(ctId),
    p_title: String(song.title).trim(),
    p_artist: String(song.artist || '').trim(),
    p_original_key: String(song.original_key || song.key || '').trim(),
    p_source_url: song.src || song.url || `https://chordtabs.in.th/${ctId}/`,
    p_image_url: firstImg,
    p_chordpro_content: cpText
  };
  if (typeof sb.rpc === 'function') {
    Promise.resolve(sb.rpc('upsert_chordtabs_cache', payload)).then(res => {
      if (res && res.error && /could not find the function|does not exist|PGRST202|42883/i.test(String(res.error.message || res.error.code || ''))) {
        const fallbackRow = {
          chordtabs_id: payload.p_chordtabs_id,
          title: payload.p_title,
          artist: payload.p_artist,
          original_key: payload.p_original_key,
          source_url: payload.p_source_url,
          image_url: payload.p_image_url,
          created_by: (typeof user !== 'undefined' && user && user.id) ? user.id : null,
          updated_at: new Date().toISOString()
        };
        if (cpText) fallbackRow.chordpro_content = cpText;
        Promise.resolve(sb.from('chordtabs_cache').upsert(fallbackRow, { onConflict: 'chordtabs_id' })).catch(() => {});
      }
    }).catch(() => {});
  }
}

function autoSaveSearchedSongToLibrary(song) {
  if (!song || !song.title) return song;
  try {
    const book = loadBook();
    const normTitle = String(song.title || '').trim().toLowerCase();
    const normArtist = String(song.artist || '').trim().toLowerCase();
    const idx = book.findIndex(b =>
      b && (
        (song.id && b.id === song.id) ||
        (song._ctSongId && b._ctSongId && String(b._ctSongId) === String(song._ctSongId)) ||
        (song.src && b.src && b.src === song.src) ||
        (normTitle && String(b.title || '').trim().toLowerCase() === normTitle && String(b.artist || '').trim().toLowerCase() === normArtist)
      )
    );
    const cleanEntry = {
      id: song.id || ('ct-' + (song._ctSongId || Date.now().toString(36))),
      title: song.title,
      artist: song.artist || '',
      key: song.key || song.original_key || 'C',
      original_key: song.original_key || song.key || 'C',
      chordpro_content: song.chordpro_content || '',
      source_domain: song.source_domain || '',
      is_verified: Boolean(song.is_verified),
      text: song.text || '',
      images: Array.isArray(song.images) ? song.images.slice() : [],
      sections: Array.isArray(song.sections) ? song.sections : [],
      src: song.src || '',
      shift: typeof song.shift === 'number' ? song.shift : 0,
      _ctSongId: song._ctSongId || null,
      savedAt: Date.now()
    };
    if (idx >= 0) {
      book[idx] = {
        ...book[idx],
        images: cleanEntry.images.length ? cleanEntry.images : (book[idx].images || []),
        chordpro_content: cleanEntry.chordpro_content || book[idx].chordpro_content || '',
        original_key: cleanEntry.original_key || book[idx].original_key || book[idx].key || 'C',
        _ctSongId: cleanEntry._ctSongId || book[idx]._ctSongId || null,
        src: cleanEntry.src || book[idx].src || ''
      };
      song.id = book[idx].id;
    } else {
      book.unshift(cleanEntry);
      song.id = cleanEntry.id;
    }
    saveBook(book);
    if (typeof renderSongbook === 'function') renderSongbook();
    saveChordtabsGlobalCache(song);
  } catch (_) {}
  return song;
}

// ดึงตารางคอร์ดจริง หรือรูปภาพคอร์ดจาก Chordtabs แบบความเร็วสูง (< 5 วินาที) พร้อมแคช IndexedDB ออฟไลน์
async function loadRealWebChordResult(item, allResults = []) {
  const candidateUrls = [];
  if (item.url) candidateUrls.push(item.url);

  // 1. Chordtabs.in.th Fast Path (< 5s): IDB first -> immediate direct <img> + parallel X-Engine: direct metadata/legacy resolution
  const ctUrls = candidateUrls.filter(u => u.includes('chordtabs.in.th'));
  if (ctUrls.length) {
    const targetUrl = ctUrls[0];
    const songId = extractChordtabsId(targetUrl);

    if (songId) {
      const idbKey = `ct-img-${songId}`;
      const cachedBlob = await idbGet(idbKey).catch(() => null);
      const needsMeta = !item.title || !item.artist || !item.key;
      const metaPromise = (needsMeta && (!cachedBlob || navigator.onLine !== false))
        ? resolveChordtabsMetaViaJina(targetUrl, 4000)
        : null;

      if (cachedBlob) {
        return autoSaveSearchedSongToLibrary({
          id: item.id || ('ct-' + songId),
          title: item.title || `Chordtabs #${songId}`,
          artist: item.artist || '',
          key: item.key || 'C',
          text: '',
          images: [idbKey],
          sections: [],
          src: targetUrl,
          shift: 0,
          _ctSongId: songId,
          _metaPromise: metaPromise
        });
      }

      const cachedImgUrl = getCachedCtImgUrl(songId);
      const directImgUrl = cachedImgUrl || `https://chordtabs.in.th/img/nm/${songId}.png`;
      // Always kick off X-Engine: direct in parallel on cold open so legacy IDs (e.g. 620 -> c0013003.png) resolve in ~0.8-1.5s without waiting!
      const parallelMetaPromise = metaPromise || resolveChordtabsMetaViaJina(targetUrl, 4000);

      return autoSaveSearchedSongToLibrary({
        id: item.id || ('ct-' + songId),
        title: item.title || `Chordtabs #${songId}`,
        artist: item.artist || '',
        key: item.key || 'C',
        text: '',
        images: [directImgUrl],
        sections: [],
        src: targetUrl,
        shift: 0,
        _ctSongId: songId,
        _metaPromise: parallelMetaPromise
      });
    }

    // Non-numeric Chordtabs URL fallback: resolve via X-Engine: direct (4.0s timeout)
    const meta = await resolveChordtabsMetaViaJina(targetUrl, 4000);
    if (meta && meta.chordImgUrl) {
      return autoSaveSearchedSongToLibrary({
        id: item.id || ('ct-' + Date.now().toString(36)),
        title: meta.title || item.title || 'Chordtabs',
        artist: item.artist || meta.artist || '',
        key: meta.key || item.key || 'C',
        text: '',
        images: [meta.chordImgUrl],
        sections: [],
        src: targetUrl,
        shift: 0
      });
    }
  }

  // 2. ถ้าเป็นเว็บข้อความคอร์ดทั่วไป (เช่น MusicATM)
  for (const r of allResults) {
    if (r.url && r.domain && r.domain.includes('musicatm.com') && !candidateUrls.includes(r.url)) {
      candidateUrls.push(r.url);
    }
  }

  if (!candidateUrls.some(u => u.includes('musicatm.com')) && item.title) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const ddgUrl = `https://r.jina.ai/https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(item.title + ' คอร์ด site:musicatm.com')}`;
      const res = await fetch(ddgUrl, { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const extra = parseDdgLiteMarkdown(await res.text(), item.title);
        for (const ex of extra) {
          if (ex.url && !candidateUrls.includes(ex.url)) candidateUrls.push(ex.url);
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }

  for (const targetUrl of candidateUrls) {
    try {
      const rawHtml = await fetchPageWithFallbacks(targetUrl);
      const { rawTitle, text } = extractChordTextFromHtml(rawHtml);
      const formattedText = smartFormatChordSheet(text, false);
      const sheetChords = extractUniqueChordsFromSheet(formattedText);

      if (formattedText && formattedText.length > 80 && sheetChords.length >= 2) {
        const actualSheetKey = detectTrueKeyFromChords(sheetChords, formattedText);
        const parsed = parseTitleAndArtist(rawTitle, '', targetUrl);

        return {
          id: item.id,
          title: item.title || parsed.title,
          artist: (item.artist && !item.artist.includes('.com')) ? item.artist : (parsed.artist || item.artist),
          key: actualSheetKey || item.key || sheetChords[0],
          text: formattedText,
          sections: autoExtractSectionsFromText(formattedText),
          src: targetUrl
        };
      }
    } catch {}
  }

  throw new Error('เว็บปลายทางติดระบบป้องกันบอท');
}

/* ==============================================================================
 * 6) Image OCR / AI Chord Scanner
 * ============================================================================== */
async function scanImageWithOCR(imageFileOrBlob, progressCb) {
  const Parser = window.MellowChordParser;
  if (Parser && typeof Parser.getVisionConfig === 'function' && typeof Parser.parseChordImage === 'function') {
    const vcfg = Parser.getVisionConfig();
    if (vcfg && vcfg.provider !== 'ocr' && (vcfg.apiKey || vcfg.provider === 'typhoon')) {
      try {
        const res = await Parser.parseChordImage(imageFileOrBlob, {
          onProgress: (msg, pct) => {
            if (progressCb) progressCb(msg, pct);
          }
        });
        if (res && !res.isFallbackOcr && (res.chordpro_content || res.alignedText)) {
          return res.chordpro_content || res.alignedText;
        }
      } catch (err) {
        console.warn('[scanImageWithOCR] Vision/Typhoon OCR failed, falling back to Tesseract.js:', err);
      }
    }
  }

  if (progressCb) progressCb('กำลังโหลดโมดูล AI/OCR...', 5);
  const { createWorker } = await import('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js');

  const worker = await createWorker(['tha', 'eng'], 1, {
    logger: m => {
      if (progressCb && m.status) {
        const pct = m.progress != null ? Math.round(m.progress * 100) : 0;
        let msg = 'กำลังประมวลผล...';
        if (m.status.includes('loading')) msg = 'กำลังโหลดชุดภาษา Thai/Eng...';
        else if (m.status.includes('recognizing')) msg = `กำลังสแกนคอร์ดและเนื้อเพลง... (${pct}%)`;
        progressCb(msg, pct);
      }
    }
  });

  const ret = await worker.recognize(imageFileOrBlob);
  await worker.terminate();
  return ret.data.text;
}

/* ==============================================================================
 * 7) Storage & IndexedDB
 * ============================================================================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const escapeHtml = s => String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (typeof text === 'string' || typeof text === 'number') {
    e.textContent = text;
  }
  return e;
}
const btn = (t, fn, cls) => {
  const b = mk('button', cls || null, t);
  b.type = 'button';
  b.onclick = fn;
  return b;
};

const LS = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  }
};

const BOOK = 'nightChordbook.v1', SITES = 'nightChordbook.sites', FSK = 'nightChordbook.fs', PROXY = 'nightChordbook.proxy', COLS = 'nightChordbook.cols';
const K = {
  cfg: 'nightChordbook.sbcfg',
  favs: 'nightChordbook.favs',
  pls: 'nightChordbook.playlists',
  meta: 'nightChordbook.syncmeta',
  localUser: 'nightChordbook.localuser'
};

const loadBook = () => {
  const b = LS.get(BOOK, []);
  return Array.isArray(b) ? b : [];
};
const compactSongForStorage = s => {
  if (!s || typeof s !== 'object') return s;
  if (!s.parsedChordSheet) return s;
  const pcs = s.parsedChordSheet;
  const cp = (typeof s.chordpro_content === 'string' && s.chordpro_content.trim())
    ? s.chordpro_content
    : String(pcs.chordpro_content || pcs.chordPro || '').trim();
  const copy = { ...s };
  if (cp) copy.chordpro_content = cp;
  if (!copy.original_key && (pcs.original_key || pcs.originalKey)) {
    copy.original_key = pcs.original_key || pcs.originalKey;
  }
  if (!copy.source_domain && (pcs.source_domain || pcs.sourceDomain)) {
    copy.source_domain = pcs.source_domain || pcs.sourceDomain;
  }
  if (pcs.is_verified) copy.is_verified = true;
  delete copy.parsedChordSheet;
  return copy;
};

const saveBook = b => {
  const slim = Array.isArray(b) ? b.map(compactSongForStorage) : b;
  let ok = LS.set(BOOK, slim);
  if (!ok) {
    // Reclaim space from legacy duplicated parser cache and retry once
    try { localStorage.removeItem('mellowchords.parsedChords.v1'); } catch {}
    ok = LS.set(BOOK, slim);
  }
  if (!ok) {
    toast('บันทึกไม่สำเร็จ (พื้นที่ LocalStorage เต็ม)', true);
    return false;
  }
  if (typeof refreshSongSuggestIndex === 'function') refreshSongSuggestIndex();
  return true;
};

let toastT;
function toast(m, isErr = false) {
  const t = $('#toast');
  t.textContent = m;
  t.classList.toggle('err', isErr);
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.hidden = true), 3400);
}

let _db;
const idb = () =>
  _db ||
  (_db = new Promise((res, rej) => {
    const r = indexedDB.open('nightChordbook', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('imgs');
    r.onsuccess = () => res(r.result);
    r.onerror = () => {
      _db = null;
      rej(r.error);
    };
  }));

const idbTx = async (mode, fn) => {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('imgs', mode);
    const req = fn(tx.objectStore('imgs'));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = () => rej(tx.error);
  });
};

const idbPut = (id, b) => idbTx('readwrite', s => s.put(b, id));
const idbGet = id => idbTx('readonly', s => s.get(id));
const idbDel = id => idbTx('readwrite', s => s.delete(id));

function shrinkImage(file, max = 2048) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k);
      c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      c.toBlob(b => {
        URL.revokeObjectURL(u);
        b ? res(b) : rej();
      }, 'image/jpeg', 0.88);
    };
    im.onerror = () => {
      URL.revokeObjectURL(u);
      rej();
    };
    im.src = u;
  });
}

const blobToDataURL = b =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(b);
  });

/* ==============================================================================
 * 8) ระบบนำทางแบบ Native PWA, Metronome & Wake Lock
 * ============================================================================== */
let current = null, curPl = null, filterMode = 'all', wakeLock = null;
let activeSetlistContext = null;

// Metronome & Tap Tempo Engine
let metroBpm = 100, metroPlaying = false, metroTimer = null, metroBeat = 0;
let tapTimes = [];

function playMetronomeClick(isDownbeat) {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(isDownbeat ? 1100 : 750, now);
  gain.gain.setValueAtTime(0.22, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.05);
}

function updateMetroBtnLabel() {
  const btnEl = $('#metroBtn');
  if (!btnEl) return;
  btnEl.classList.toggle('metroOn', metroPlaying);
  btnEl.textContent = metroPlaying ? `⏹️ ${metroBpm} BPM` : `⏱️ ${metroBpm} BPM`;
}

function setMetronome(on) {
  metroBpm = Math.min(300, Math.max(30, parseInt(metroBpm, 10) || 100));
  metroPlaying = on;
  clearInterval(metroTimer);
  updateMetroBtnLabel();
  if (on) {
    metroBeat = 0;
    playMetronomeClick(true);
    metroTimer = setInterval(() => {
      metroBeat = (metroBeat + 1) % 4;
      playMetronomeClick(metroBeat === 0);
    }, (60 / metroBpm) * 1000);
  }
}

if ($('#metroBtn')) {
  $('#metroBtn').onclick = () => setMetronome(!metroPlaying);
}

if ($('#tapTempoBtn')) {
  $('#tapTempoBtn').onclick = () => {
    const now = performance.now();
    tapTimes = tapTimes.filter(t => now - t < 2500);
    tapTimes.push(now);
    if (tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < tapTimes.length; i++) sum += tapTimes[i] - tapTimes[i - 1];
      const avgMs = sum / (tapTimes.length - 1);
      metroBpm = Math.min(240, Math.max(45, Math.round(60000 / avgMs)));
      updateMetroBtnLabel();
      if (metroPlaying) setMetronome(true);
      toast(`⏱️ จังหวะ Tap Tempo: ${metroBpm} BPM`);
    } else {
      toast('👆 แตะซ้ำตามจังหวะเพลงอีก 2-3 ครั้งเพื่อวัด BPM');
    }
  };
}

if ($('#printBtn')) {
  $('#printBtn').onclick = () => window.print();
}

let wakeLockReqId = 0;
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  if (wakeLock && !wakeLock.released) {
    $('#wakeLockBadge').hidden = false;
    return;
  }
  const reqId = ++wakeLockReqId;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    const view = document.body.dataset.view;
    if (reqId !== wakeLockReqId || (view !== 'song' && view !== 'live-room')) {
      sentinel.release().catch(() => {});
      return;
    }
    if (wakeLock && wakeLock !== sentinel && !wakeLock.released) {
      wakeLock.release().catch(() => {});
    }
    wakeLock = sentinel;
    $('#wakeLockBadge').hidden = false;
    sentinel.addEventListener('release', () => {
      if (wakeLock === sentinel) {
        $('#wakeLockBadge').hidden = true;
        wakeLock = null;
      }
    });
  } catch {}
}

function releaseWakeLock() {
  wakeLockReqId++;
  if (wakeLock) {
    const prev = wakeLock;
    wakeLock = null;
    prev.release().catch(() => {});
    $('#wakeLockBadge').hidden = true;
  }
}

function updateBottomNav(viewName) {
  $$('#bottomNav .navTab').forEach(tab => {
    const nav = tab.dataset.nav;
    const isActive = (nav === viewName) ||
                     (nav === 'home' && viewName === 'song' && !activeSetlistContext) ||
                     (nav === 'playlists' && (viewName === 'playlist' || (viewName === 'song' && activeSetlistContext)));
    tab.classList.toggle('active', isActive);
  });
}

function show(name, push = true) {
  if (name === 'admin' && !isAdminUser()) {
    redirectUnauthorizedAdmin(true);
    return;
  }
  const prevView = document.body.dataset.view;
  if (prevView === 'song' && name !== 'song' && typeof captureActiveTabState === 'function') {
    captureActiveTabState();
    saveSongTabs();
  }
  if (prevView !== name) {
    if (typeof closeLightbox === 'function' && $('#lightbox') && !$('#lightbox').hidden) {
      closeLightbox();
    }
    document.querySelectorAll('.modal:not(#requiredLoginModal):not(#pendingGate)').forEach(m => {
      try { m.remove(); } catch {}
    });
  }
  if (prevView === 'editor' && name !== 'editor' && typeof revokeEdImgUrls === 'function') {
    revokeEdImgUrls();
    edImgs = [];
    const thumbsEl = $('#thumbs');
    if (thumbsEl) thumbsEl.innerHTML = '';
  }
  document.body.dataset.view = name;
  $('#placeholder').hidden = !(name === 'home' || name === 'playlists');
  $('#editorView').hidden = name !== 'editor';
  $('#songView').hidden = name !== 'song';
  $('#plView').hidden = name !== 'playlist';
  const adminViewEl = $('#adminView');
  if (adminViewEl) adminViewEl.hidden = name !== 'admin';
  const friendsViewEl = $('#friendsView');
  if (friendsViewEl) friendsViewEl.hidden = name !== 'friends';
  const liveRoomViewEl = $('#liveRoomView');
  if (liveRoomViewEl) liveRoomViewEl.hidden = name !== 'live-room';

  updateBottomNav(name);

  if (name !== 'playlist' && typeof setlistPickerInstance !== 'undefined' && setlistPickerInstance && setlistPickerInstance.isOpen()) {
    setlistPickerInstance.close();
  }

  if (name !== 'song') {
    setFocus(false);
    setScroll(false);
    setMetronome(false);
  }
  if (name === 'song' || name === 'live-room') {
    requestWakeLock();
  } else {
    releaseWakeLock();
  }
  if (typeof setHH === 'function') {
    requestAnimationFrame(() => setHH());
  }

  scrollTo(0, 0);
  if (name === 'admin') {
    if (push && location.hash !== '#/admin') {
      history.pushState({ v: 'admin' }, '', '#/admin');
    }
  } else if (name === 'friends') {
    if (push && location.hash !== '#/friends') {
      history.pushState({ v: 'friends' }, '', '#/friends');
    }
  } else if (name === 'live-room') {
    if (push && !location.hash.startsWith('#/live')) {
      history.pushState({ v: 'live-room' }, '', '#/live');
    }
  } else {
    const hasFeatureHash = location.hash === '#/friends' || location.hash.startsWith('#/live');
    if (isAdminRouteUrl() || hasFeatureHash) {
      history.replaceState(name !== 'home' ? { v: name } : null, '', cleanNonAdminUrl());
    } else if (push && name !== 'home') {
      history.pushState({ v: name }, '', '');
    }
  }
}

const goBack = () => {
  if (activeSetlistContext && document.body.dataset.view === 'song') {
    const plId = activeSetlistContext.plId;
    activeSetlistContext = null;
    openPlaylist(plId);
    return;
  }
  if (document.body.dataset.view === 'admin' || document.body.dataset.view === 'friends' || document.body.dataset.view === 'live-room') {
    show('home', false);
    return;
  }
  history.state && history.state.v ? history.back() : show('home', false);
};

addEventListener('popstate', e => {
  const v = e.state && e.state.v;
  if (v === 'admin' || isAdminRouteUrl()) {
    if (!isAdminUser()) {
      redirectUnauthorizedAdmin(true);
      return;
    }
    openAdminUsersView({ push: false });
    return;
  }
  if (v === 'friends' || location.hash === '#/friends') {
    openFriendsView({ push: false });
    return;
  }
  if (v === 'live-room' || location.hash.startsWith('#/live')) {
    openLiveRoomView({ push: false });
    return;
  }
  show((v === 'song' && !current) || (v === 'playlist' && !curPl) ? 'home' : (v || 'home'), false);
});

$$('.backBtn').forEach(b => (b.onclick = goBack));
if ($('#adminBackBtn')) $('#adminBackBtn').onclick = () => show('home', false);
$('#plBack').onclick = () => {
  const hasShareQuery = new URLSearchParams(location.search).has('p');
  if (hasShareQuery || location.hash.startsWith('#/p/') || location.hash.startsWith('#/s/')) {
    history.replaceState(null, '', location.pathname);
  }
  show('playlists', false);
};

$('#brandHome').onclick = () => {
  activeSetlistContext = null;
  show('home', false);
};

if ($('#friendsNavBtn')) $('#friendsNavBtn').onclick = () => openFriendsView();
if ($('#liveRoomNavBtn')) $('#liveRoomNavBtn').onclick = () => openLiveRoomView();
if ($('#quickLiveBtn')) $('#quickLiveBtn').onclick = () => openLiveRoomView();

$$('#bottomNav .navTab').forEach(tab => {
  tab.onclick = () => {
    const target = tab.dataset.nav;
    if (target === 'home') {
      activeSetlistContext = null;
      show('home', false);
    } else if (target === 'playlists') {
      activeSetlistContext = null;
      show('playlists', false);
    } else if (target === 'friends') {
      openFriendsView();
    } else if (target === 'live-room') {
      openLiveRoomView();
    } else if (target === 'editor') {
      openEditor(null, $('#q').value.trim());
    } else if (target === 'admin') {
      openAdminUsersView();
    } else if (target === 'settings') {
      openAcct();
    }
  };
});

/* ==============================================================================
 * 9) ค้นหาคอร์ดจริงจากเว็บในแอป & คลังเพลง
 * ============================================================================== */
function openInAppWebFinderModal(initialQuery = '') {
  modal('🔎 ดึงคอร์ดจากลิงก์เว็บเข้าแอปโดยตรง', (box, close) => {
    const qVal = initialQuery || $('#q').value.trim();
    const wrap = mk('div');
    wrap.innerHTML = `
      <p class="muted small" style="margin-top:0">
        วางลิงก์หน้าเว็บคอร์ดเพลง (เช่น MusicATM, Ultimate-Guitar, บล็อกคอร์ดเพลง) เพื่อดึงคอร์ดและวิเคราะห์คีย์ต้นฉบับเข้าแอปทันที
      </p>
    `;

    const urlLabel = mk('label', null, '🔗 ลิงก์หน้าเว็บคอร์ด');
    const urlRow = mk('div', 'row');
    const urlInp = mk('input', 'grow');
    urlInp.type = 'url';
    urlInp.placeholder = 'https://www.musicatm.com/chord/...';
    const fetchBtn = btn('🌐 ดึงคอร์ดจริง', async () => {
      const u = urlInp.value.trim();
      if (!/^https?:\/\//.test(u)) {
        toast('กรุณาวางลิงก์ที่ขึ้นต้นด้วย https://', true);
        return;
      }
      close();
      openEditor(null, qVal);
      $('#fUrl').value = u;
      importFromUrl();
    }, 'primary small');
    urlRow.append(urlInp, fetchBtn);

    wrap.append(urlLabel, urlRow);
    box.appendChild(wrap);
  });
}

if ($('#extGoogleModalBtn')) {
  $('#extGoogleModalBtn').onclick = () => openInAppWebFinderModal($('#q').value.trim());
}

let searchSeq = 0;
let onlineSearchCtrl = null;
async function runInAppOnlineSearch() {
  const q = $('#q').value.trim();
  if (!q) {
    toast('พิมพ์ชื่อเพลงหรือศิลปินในช่องค้นหาก่อนครับ');
    $('#q').focus();
    return;
  }

  if (document.body.dataset.view !== 'home') {
    show('home', false);
  }

  if (onlineSearchCtrl) {
    try { onlineSearchCtrl.abort(); } catch {}
  }
  onlineSearchCtrl = new AbortController();
  const { signal } = onlineSearchCtrl;

  const seq = ++searchSeq;
  const box = $('#resultsBox'), list = $('#results'), btnEl = $('#onlineSearchBtn');
  box.hidden = false;
  $('#resultsTitle').textContent = `🌐 กำลังค้นหาคอร์ดจริงจากเว็บสำหรับ “${q}”…`;
  btnEl.disabled = true;
  list.innerHTML = `<div class="empty"><span class="spinner"></span> กำลังสืบค้นตารางคอร์ดจริงจากเว็บคอร์ด…</div>`;

  let items = [];
  let webTrueKey = '';
  try {
    const res = await searchRealWebChords(q, signal);
    items = res.results;
    webTrueKey = res.webTrueKey;
  } finally {
    if (seq === searchSeq) btnEl.disabled = false;
  }
  if (seq !== searchSeq || signal.aborted) return;

  const keyInfo = webTrueKey ? ` · คีย์ต้นฉบับ: ${webTrueKey}` : '';
  $('#resultsTitle').textContent = `🌐 คอร์ดจากเว็บสำหรับ “${q}” (${items.length})${keyInfo}`;
  list.replaceChildren();

  if (!items.length) {
    const empty = mk('div', 'empty');
    empty.innerHTML = `<b>🔍</b>ไม่พบหน้าเว็บคอร์ดสำหรับ “${escapeHtml(q)}”`;
    const customBtn = btn('🔗 วางลิงก์เว็บคอร์ดเอง / พิมพ์คอร์ด', () => openInAppWebFinderModal(q), 'primary small');
    customBtn.style.marginTop = '10px';
    empty.appendChild(customBtn);
    list.appendChild(empty);
    return;
  }

  for (const it of items) {
    const row = mk('div', 'item');
    const b = mk('button', 'open');
    const displayTitle = it.artist && !it.title.toLowerCase().includes(it.artist.toLowerCase())
      ? `${it.title} - ${it.artist}`
      : it.title;
    const titleEl = mk('div', 't', displayTitle);

    if (it.key) {
      titleEl.appendChild(mk('span', 'badge', `Key ${it.key}`));
    }
    titleEl.appendChild(mk('span', 'badge green', it.domain));

    if (it.realChords && it.realChords.length) {
      const chordsEl = mk('div', 'a');
      chordsEl.innerHTML = `<span class="muted small">คอร์ดในเพลง: ${it.realChords.slice(0, 8).join(' ')}</span>`;
      b.append(titleEl, chordsEl);
    } else {
      b.append(titleEl);
    }

    b.onclick = async () => {
      activeSetlistContext = null;
      recordSearchHistory(it.title || $('#q').value.trim());
      hideSearchHistoryDropdown();
      if (it.source === 'builtin') {
        openSong({ ...it }, 0);
        return;
      }
      if (it.source === 'db-cache') {
        const saved = autoSaveSearchedSongToLibrary({ ...it });
        openSong(saved, 0);
        toast(`เปิดเพลง “${saved.title}” จากแคชฐานข้อมูล ✔`);
        return;
      }

      b.disabled = true;
      const isImgTab = it.isChordtabs || (it.domain && it.domain.includes('chordtabs'));
      const statusEl = mk('div', 'a muted small', isImgTab ? '⏳ กำลังดึงรูปคอร์ดจาก Chordtabs เข้าแอป…' : '⏳ กำลังดึงตารางคอร์ดเข้าแอป…');
      b.appendChild(statusEl);
      try {
        const loadedSong = await loadRealWebChordResult(it, items);
        openSong(loadedSong, 0);
        const displayName = loadedSong.artist && !loadedSong.title.toLowerCase().includes(loadedSong.artist.toLowerCase())
          ? `${loadedSong.title} - ${loadedSong.artist}`
          : loadedSong.title;
        toast(isImgTab ? `ดึงรูปคอร์ด “${displayName}” สำเร็จ ✔` : `ดึงตารางคอร์ด “${displayName}” (คีย์ ${loadedSong.key}) เรียบร้อย ✔`);
      } catch (err) {
        console.warn('Load web chord error:', err);
        toast('การเชื่อมต่อไปยังเว็บต้นทางใช้เวลานานหรือติดขัด กรุณาลองใหม่อีกครั้งครับ', true);
      } finally {
        b.disabled = false;
        statusEl.remove();
      }
    };

    row.appendChild(b);
    list.appendChild(row);
  }
}

const SEARCH_HISTORY_KEY = 'mellowchords.searchHistory.v1';
function getSearchHistory() {
  try {
    const arr = LS.get(SEARCH_HISTORY_KEY, []);
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

function recordSearchHistory(term) {
  const clean = String(term || '').trim();
  if (!clean || clean.length < 2) return;
  const list = getSearchHistory().filter(x => x.toLowerCase() !== clean.toLowerCase());
  list.unshift(clean);
  LS.set(SEARCH_HISTORY_KEY, list.slice(0, 15));
  if (typeof refreshSongSuggestIndex === 'function') refreshSongSuggestIndex();
}

let songSuggestService = null;
let mainSuggestCtrl = null;

function getSongSuggestService() {
  if (!songSuggestService && window.MellowSongSuggestService) {
    songSuggestService = window.MellowSongSuggestService.createService({
      getBook: () => loadBook(),
      getHistory: () => getSearchHistory(),
      getSupabase: () => (typeof sb !== 'undefined' ? sb : null),
      isCloudActive: () => (typeof cloudOn === 'function' ? cloudOn() : false),
      extractChordtabsId: (url) => (typeof extractChordtabsId === 'function' ? extractChordtabsId(url) : '')
    });
  }
  return songSuggestService;
}

function refreshSongSuggestIndex() {
  if (songSuggestService) songSuggestService.refreshLocalIndex();
}

function buildSuggestSearchQuery(item) {
  if (!item) return '';
  const title = String(item.title || '').trim();
  const artist = String(item.artist || '').trim();
  if (artist && !title.toLowerCase().includes(artist.toLowerCase())) {
    return `${title} ${artist}`;
  }
  return title;
}

async function openSuggestedDbItem(item, openOpts = {}) {
  if (!item) return;
  const meta = item.meta || {};
  const dispName = item.artist && !item.title.toLowerCase().includes(item.artist.toLowerCase())
    ? `${item.title} - ${item.artist}`
    : item.title;
  const isTabMode = !!(openOpts && (openOpts.newTab || openOpts.background));

  const webCandidate = {
    id: item.id,
    title: item.title,
    artist: item.artist || '',
    key: item.key || meta.key || 'C',
    text: '',
    images: Array.isArray(meta.images) ? meta.images.slice() : (meta.image_url ? [meta.image_url] : []),
    src: meta.src || meta.url || '',
    url: meta.url || meta.src || '',
    _ctSongId: meta.chordtabs_id || null,
    source: 'db-cache',
    isChordtabs: Boolean(meta.isChordtabs || meta.chordtabs_id),
    domain: meta.domain || '⚡ แคชฐานข้อมูล'
  };

  toast(`⏳ กำลังเปิดคอร์ด “${dispName}”…`);
  try {
    const loaded = await loadRealWebChordResult(webCandidate, [webCandidate]);
    if (openOpts && typeof openOpts.onLoadedSong === 'function') {
      await openOpts.onLoadedSong(loaded, 0, openOpts);
      return;
    }
    if (!isTabMode) activeSetlistContext = null;
    openSong(loaded, 0, isTabMode ? { ...openOpts, setlistContext: null } : {});
    if (!openOpts || !openOpts.background) {
      toast(isTabMode ? `📑 เปิดแท็บใหม่: “${dispName}” ✔` : `🎶 เปิดเพลง “${dispName}” เรียบร้อย ✔`);
    }
  } catch {
    toast('การเชื่อมต่อไปยังเว็บต้นทางติดขัด กรุณาลองใหม่ครับ', true);
  }
}

function hideSearchHistoryDropdown() {
  if (mainSuggestCtrl) {
    mainSuggestCtrl.hide();
    return;
  }
  const dd = $('#searchHistoryDropdown');
  if (dd) dd.hidden = true;
}

function renderSearchHistoryDropdown() {
  if (mainSuggestCtrl) {
    mainSuggestCtrl.refresh();
    return;
  }
  const dd = $('#searchHistoryDropdown');
  const qEl = $('#q');
  if (!dd || !qEl) return;
  const typed = qEl.value.trim().toLowerCase();
  const history = getSearchHistory().filter(h => !typed || h.toLowerCase().includes(typed));
  const bookMatches = typed
    ? loadBook().filter(s => (s.title + ' ' + (s.artist || '')).toLowerCase().includes(typed)).slice(0, 5)
    : [];

  if (!history.length && !bookMatches.length) {
    dd.hidden = true;
    return;
  }

  dd.replaceChildren();
  if (history.length) {
    const head = mk('div', 'shHead');
    head.appendChild(mk('span', null, '🕒 ชื่อเพลง / คำค้นหาล่าสุด'));
    const clrAll = btn('ล้างทั้งหมด', e => {
      e.preventDefault();
      e.stopPropagation();
      LS.set(SEARCH_HISTORY_KEY, []);
      hideSearchHistoryDropdown();
    }, 'small ghost');
    clrAll.style.cssText = 'padding:2px 6px;min-height:24px;font-size:0.72rem';
    head.appendChild(clrAll);
    dd.appendChild(head);

    history.slice(0, 8).forEach(term => {
      const row = mk('div', 'shRow');
      const itemBtn = mk('button', 'shItemBtn');
      itemBtn.type = 'button';
      itemBtn.innerHTML = `<span class="shItemText">🕒 ${escapeHtml(term)}</span><span class="small muted">ค้นหา</span>`;
      itemBtn.onclick = () => {
        qEl.value = term;
        if ($('#clearSearchBtn')) $('#clearSearchBtn').hidden = false;
        hideSearchHistoryDropdown();
        doInstantLocalFilter();
        runInAppOnlineSearch();
      };
      const delBtn = mk('button', 'shDelBtn', '✕');
      delBtn.type = 'button';
      delBtn.title = 'ลบประวัตินี้';
      delBtn.onclick = e => {
        e.stopPropagation();
        LS.set(SEARCH_HISTORY_KEY, getSearchHistory().filter(x => x !== term));
        renderSearchHistoryDropdown();
      };
      row.append(itemBtn, delBtn);
      dd.appendChild(row);
    });
  }

  if (bookMatches.length) {
    const head2 = mk('div', 'shHead');
    head2.appendChild(mk('span', null, '💾 เพลงในคลังที่ตรงกัน'));
    dd.appendChild(head2);
    bookMatches.forEach(s => {
      const row = mk('div', 'shRow');
      const itemBtn = mk('button', 'shItemBtn');
      itemBtn.type = 'button';
      itemBtn.innerHTML = `<span class="shItemText">🎵 ${escapeHtml(s.title)}${s.artist ? ' - ' + escapeHtml(s.artist) : ''}</span><span class="badge green">เปิด</span>`;
      itemBtn.onclick = () => {
        recordSearchHistory(s.title);
        hideSearchHistoryDropdown();
        activeSetlistContext = null;
        openSong(s, s.shift || 0);
      };
      row.appendChild(itemBtn);
      dd.appendChild(row);
    });
  }

  dd.hidden = false;
}

if ($('#q') && $('#searchHistoryDropdown') && window.MellowSongSuggestUI && getSongSuggestService()) {
  mainSuggestCtrl = window.MellowSongSuggestUI.attach({
    inputEl: $('#q'),
    dropdownEl: $('#searchHistoryDropdown'),
    containerEl: $('#searchForm'),
    service: getSongSuggestService(),
    limit: 9,
    showEmptyHistory: true,
    onSelect: (item) => {
      if (!item) return;
      if (item.source === 'book') {
        const songId = item.meta && item.meta.songId;
        const found = loadBook().find(s => (songId && s.id === songId) || s.title === item.title);
        if (found) {
          recordSearchHistory(found.title);
          activeSetlistContext = null;
          openSong(found, found.shift || 0);
          return;
        }
      }
      if (item.source === 'db') {
        recordSearchHistory(item.title);
        openSuggestedDbItem(item);
        return;
      }
      const queryText = buildSuggestSearchQuery(item);
      $('#q').value = queryText;
      if ($('#clearSearchBtn')) $('#clearSearchBtn').hidden = !queryText;
      recordSearchHistory(queryText);
      clearTimeout(deb);
      clearTimeout(onlineDeb);
      doInstantLocalFilter();
      runInAppOnlineSearch();
    },
    onFill: (filled) => {
      if ($('#clearSearchBtn')) $('#clearSearchBtn').hidden = !filled;
      clearTimeout(deb);
      clearTimeout(onlineDeb);
      doInstantLocalFilter();
    },
    onDeleteHistory: (term) => {
      LS.set(SEARCH_HISTORY_KEY, getSearchHistory().filter(x => x !== term));
    },
    onClearHistory: () => {
      LS.set(SEARCH_HISTORY_KEY, []);
    }
  });
} else {
  if ($('#q')) {
    $('#q').addEventListener('focus', () => renderSearchHistoryDropdown());
    $('#q').addEventListener('input', () => renderSearchHistoryDropdown());
  }
  document.addEventListener('click', e => {
    const form = $('#searchForm');
    if (form && !form.contains(e.target)) hideSearchHistoryDropdown();
  });
}

$('#searchForm').onsubmit = e => {
  e.preventDefault();
  clearTimeout(onlineDeb);
  recordSearchHistory($('#q') ? $('#q').value.trim() : '');
  hideSearchHistoryDropdown();
  runInAppOnlineSearch();
};

$('#clearSearchBtn').onclick = () => {
  clearTimeout(deb);
  clearTimeout(onlineDeb);
  if (onlineSearchCtrl) {
    try { onlineSearchCtrl.abort(); } catch {}
    onlineSearchCtrl = null;
  }
  const osBtn = $('#onlineSearchBtn');
  if (osBtn) osBtn.disabled = false;
  $('#q').value = '';
  $('#clearSearchBtn').hidden = true;
  $('#resultsBox').hidden = true;
  renderSongbook();
  $('#q').focus();
};


const POPULAR_SEARCH_CHIPS = [];

function renderPopularChips() {
  const bar = $('#popularChipsBar');
  if (bar) bar.hidden = true;
}

let deb, onlineDeb;
function doInstantLocalFilter() {
  const q = $('#q').value.trim();
  $('#clearSearchBtn').hidden = !q;
  renderSongbook();

  if (!q) {
    $('#resultsBox').hidden = true;
    return;
  }

  const t = q.toLowerCase().split(/\s+/).filter(Boolean);
  const allLookup = loadBook();
  const seenIds = new Set();
  const localMatches = allLookup.filter(s => {
    if (seenIds.has(s.id)) return false;
    const h = (s.title + ' ' + (s.artist || '')).toLowerCase();
    const match = t.every(x => h.includes(x));
    if (match) seenIds.add(s.id);
    return match;
  });

  const box = $('#resultsBox'), list = $('#results');
  if (localMatches.length) {
    box.hidden = false;
    $('#resultsTitle').textContent = `🎵 พบในคลังเพลง (${localMatches.length}) · กด “🌐 ค้นออนไลน์” เพื่อดึงจากเว็บคอร์ด`;
    list.replaceChildren();
    for (const it of localMatches) {
      const displayTitle = it.artist && !it.title.toLowerCase().includes(it.artist.toLowerCase())
        ? `${it.title} - ${it.artist}`
        : it.title;
      const row = mk('div', 'item'), b = mk('button', 'open'), titleEl = mk('div', 't', displayTitle);
      if (it.key) titleEl.appendChild(mk('span', 'badge', `Key ${it.key}`));
      titleEl.appendChild(mk('span', 'badge green', '💾 ในคลัง'));
      b.append(titleEl);
      b.onclick = () => {
        activeSetlistContext = null;
        openSong(it, it.shift || 0);
      };
      row.appendChild(b);
      list.appendChild(row);
    }
  }
}

$('#q').oninput = () => {
  clearTimeout(deb);
  clearTimeout(onlineDeb);
  if (onlineSearchCtrl) {
    try { onlineSearchCtrl.abort(); } catch {}
    onlineSearchCtrl = null;
  }
  const osBtn = $('#onlineSearchBtn');
  if (osBtn) osBtn.disabled = false;
  deb = setTimeout(doInstantLocalFilter, 120);
  const qVal = $('#q').value.trim();
  if (qVal.length >= 2) {
    // Allow fast background song-suggest dropdown (~0-200ms) to respond first before heavy web scraping
    onlineDeb = setTimeout(() => {
      runInAppOnlineSearch();
    }, 620);
  }
};

$$('#librarySection .filterTabs .pillTab').forEach(pill => {
  pill.onclick = () => {
    filterMode = pill.dataset.filter || 'all';
    $$('#librarySection .filterTabs .pillTab').forEach(p => p.classList.toggle('active', p === pill));
    renderSongbook();
  };
});

$$('#adminFilterBar [data-admin-filter]').forEach(pill => {
  pill.onclick = () => {
    adminFilter = pill.dataset.adminFilter || 'all';
    $$('#adminFilterBar [data-admin-filter]').forEach(p => p.classList.toggle('active', p === pill));
    if (typeof renderAdminUserList === 'function') renderAdminUserList();
  };
});

const favs = () => new Set(LS.get(K.favs, [])), setFavs = s => { LS.set(K.favs, [...s]); if (typeof schedSync === 'function') schedSync(); };
function toggleFav(id) {
  const F = favs();
  F.has(id) ? F.delete(id) : F.add(id);
  setFavs(F);
  renderSongbook();
  paintFav();
}
function paintFav() {
  if (current) {
    const isFav = favs().has(current.song.id);
    $('#favBtn').textContent = isFav ? '★' : '☆';
    $('#favBtn').style.color = isFav ? 'var(--accent)' : '';
  }
}
$('#favBtn').onclick = () => {
  if (!current || !current.song) return;
  const id = current.song.id;
  if (!loadBook().some(s => s.id === id)) {
    if (typeof saveCurrentSongDirect === 'function') saveCurrentSongDirect(true);
    else $('#saveBtn').click();
  }
  toggleFav(id);
};

let bookBulkMode = false;
const bookSelectedIds = new Set();

if ($('#bookBulkToggleBtn')) {
  $('#bookBulkToggleBtn').onclick = () => {
    bookBulkMode = !bookBulkMode;
    if (!bookBulkMode) bookSelectedIds.clear();
    renderSongbook();
  };
}

function openBulkAddToSetlistModal(songIds) {
  const ids = Array.from(songIds || []).filter(Boolean);
  if (!ids.length) {
    toast('กรุณาเลือกเพลงอย่างน้อย 1 เพลง', true);
    return;
  }
  modal(`➕ เพิ่ม ${ids.length} เพลงเข้าเซ็ตลิสต์`, (box, close) => {
    const pls = getPls();
    const list = mk('div', 'list');
    list.style.maxHeight = '48vh';
    list.style.overflowY = 'auto';
    if (!pls.length) {
      list.appendChild(mk('div', 'muted small', 'ยังไม่มีเซ็ตลิสต์ — สร้างเซ็ตใหม่ด้านล่างได้เลย'));
    } else {
      pls.forEach(pl => {
        const b = btn(`🎼 ${pl.name} (${(pl.songIds || []).length} เพลง)`, () => {
          mutPl(pl.id, x => {
            if (!Array.isArray(x.songIds)) x.songIds = [];
            ids.forEach(sid => {
              const exists = x.songIds.some(it => normalizePlItem(it).songId === sid);
              if (!exists) x.songIds.push(sid);
            });
          });
          renderPlaylists();
          if (document.body.dataset.view === 'playlist') renderPlView();
          toast(`เพิ่ม ${ids.length} เพลงเข้าเซ็ต “${pl.name}” เรียบร้อย ✔`);
          bookBulkMode = false;
          bookSelectedIds.clear();
          renderSongbook();
          close();
        }, 'small');
        b.style.justifyContent = 'flex-start';
        b.style.width = '100%';
        b.style.marginBottom = '6px';
        list.appendChild(b);
      });
    }
    const newPlBtn = btn('➕ สร้างเซ็ตใหม่จากเพลงที่เลือก', () => {
      const name = (prompt('ตั้งชื่อเซ็ตลิสต์ใหม่', `เซ็ตเพลงใหม่ (${ids.length} เพลง)`) || '').trim();
      if (!name) return;
      createPlaylist(name, ids);
      renderPlaylists();
      toast(`สร้างเซ็ต “${name}” พร้อม ${ids.length} เพลงเรียบร้อย ✔`);
      bookBulkMode = false;
      bookSelectedIds.clear();
      renderSongbook();
      close();
    }, 'primary small');
    newPlBtn.style.marginTop = '10px';
    box.append(list, newPlBtn);
  });
}

async function bulkDeleteSongs(songIds) {
  const ids = Array.from(songIds || []).filter(Boolean);
  if (!ids.length) return;
  if (!confirm(`ลบเพลงที่เลือกทั้งหมด ${ids.length} เพลงออกจากคลัง?`)) return;
  const idSet = new Set(ids);
  const all = loadBook();
  for (const s of all) {
    if (idSet.has(s.id) && s.images) {
      for (const im of s.images) await idbDel(im).catch(() => {});
      cloudDelImgs(s.images);
    }
  }
  saveBook(all.filter(x => !idSet.has(x.id)));
  const F = favs();
  let favChanged = false;
  ids.forEach(id => { if (F.delete(id)) favChanged = true; });
  if (favChanged) setFavs(F);
  setPls(getPls().map(p => ({
    ...p,
    songIds: (p.songIds || []).filter(it => !idSet.has(normalizePlItem(it).songId))
  })));
  schedSync();
  if (current && current.song && idSet.has(current.song.id)) {
    current = null;
    if (document.body.dataset.view === 'song') show('home', false);
  }
  bookSelectedIds.clear();
  bookBulkMode = false;
  renderSongbook();
  renderPlaylists();
  toast(`ลบ ${ids.length} เพลงออกจากคลังแล้ว ✔`);
}

function renderSongbook() {
  const q = $('#q').value.trim().toLowerCase(), F = favs();
  const savedBook = loadBook();

  let book = [];
  if (filterMode === 'fav') {
    book = savedBook.filter(s => F.has(s.id));
  } else if (filterMode === 'recent') {
    book = [...savedBook].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  } else {
    book = [...savedBook];
  }

  if (filterMode === 'recent') {
    // already sorted
  } else if (q) {
    book.sort((a, b) => {
      const aTitleMatch = a.title.toLowerCase().includes(q);
      const bTitleMatch = b.title.toLowerCase().includes(q);
      if (aTitleMatch && !bTitleMatch) return -1;
      if (!aTitleMatch && bTitleMatch) return 1;
      return a.title.localeCompare(b.title, 'th');
    });
  } else {
    book.sort((a, b) => a.title.localeCompare(b.title, 'th'));
  }

  if (q) {
    book = book.filter(s => (s.title + ' ' + (s.artist || '') + ' ' + (s.text || '')).toLowerCase().includes(q));
  }

  $('#count').textContent = savedBook.length;
  const toggleBtn = $('#bookBulkToggleBtn');
  if (toggleBtn) {
    toggleBtn.className = bookBulkMode ? 'small primary' : 'small ghost';
    toggleBtn.textContent = bookBulkMode ? '✕ เสร็จสิ้น' : '☑️ เลือก';
  }

  const bulkBar = $('#bookBulkBar');
  if (bulkBar) {
    bulkBar.replaceChildren();
    bulkBar.hidden = !bookBulkMode;
    if (bookBulkMode) {
      const selCount = bookSelectedIds.size;
      const allSelected = book.length > 0 && book.every(s => bookSelectedIds.has(s.id));
      bulkBar.append(
        btn(allSelected ? 'ล้างที่เลือก' : `☑️ ทั้งหมด (${book.length})`, () => {
          if (allSelected) bookSelectedIds.clear();
          else book.forEach(s => bookSelectedIds.add(s.id));
          renderSongbook();
        }, 'small ghost'),
        btn(`➕ เพิ่มเข้าเซ็ต (${selCount})`, () => openBulkAddToSetlistModal(bookSelectedIds), 'small primary'),
        btn(`🗑 ลบ (${selCount})`, () => bulkDeleteSongs(bookSelectedIds), 'small danger')
      );
    }
  }

  const list = $('#songbook');
  list.replaceChildren();

  if (!book.length) {
    const emptyBox = mk('div', 'empty');
    emptyBox.innerHTML = `<b>🎶</b>${q ? `ไม่พบเพลง “${escapeHtml(q)}” ในคลังเครื่อง` : (filterMode === 'fav' ? 'ยังไม่มีเพลงรายการโปรด (กด ☆ บนเพลงที่ชอบ)' : 'ยังไม่มีเพลงในคลัง — แตะ “+ เพิ่มเพลง / รูปคอร์ด” หรือค้นหาจากเว็บเพื่อเพิ่มเพลง')}`;
    if (q) {
      const searchOnlineNowBtn = btn(`🌐 ค้นหาคอร์ดจริง “${q}” จากเว็บ`, runInAppOnlineSearch, 'primary small');
      searchOnlineNowBtn.style.marginTop = '10px';
      emptyBox.appendChild(searchOnlineNowBtn);
    }
    list.appendChild(emptyBox);
    return;
  }

  for (const s of book) {
    const isCurrent = current && current.song.id === s.id;
    const row = mk('div', 'item' + (isCurrent ? ' active' : ''));
    if (bookBulkMode) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = bookSelectedIds.has(s.id);
      cb.style.cssText = 'width:20px;height:20px;flex-shrink:0;margin-right:8px;accent-color:#10b981;cursor:pointer';
      cb.onclick = e => {
        e.stopPropagation();
        if (cb.checked) bookSelectedIds.add(s.id);
        else bookSelectedIds.delete(s.id);
        renderSongbook();
      };
      row.appendChild(cb);
    }

    const open = mk('button', 'open');
    open.type = 'button';
    const displayTitle = s.artist && !s.title.toLowerCase().includes(s.artist.toLowerCase())
      ? `${s.title} - ${s.artist}`
      : s.title;
    const t = mk('div', 't', displayTitle);

    const actualKey = (s.text ? detectKey(s.text) : '') || s.key || '';
    if (actualKey) t.appendChild(mk('span', 'badge', `Key ${actualKey}`));
    if (s.shift) t.appendChild(mk('span', 'badge dim', (s.shift > 0 ? '+' : '') + s.shift));
    if (s.images && s.images.length) t.appendChild(mk('span', 'badge dim', '🖼 ' + s.images.length));
    t.appendChild(mk('span', 'badge green', '💾 ในคลัง'));

    open.append(t);
    open.onclick = () => {
      if (bookBulkMode) {
        if (bookSelectedIds.has(s.id)) bookSelectedIds.delete(s.id);
        else bookSelectedIds.add(s.id);
        renderSongbook();
        return;
      }
      activeSetlistContext = null;
      openSong(s, s.shift || 0);
    };

    const actions = mk('div', 'itemActions');
    const tabButton = btn('📑', (e) => {
      e.stopPropagation();
      openSong(s, s.shift || 0, { newTab: true, background: true });
    });
    tabButton.title = 'เปิดแท็บรอไว้ (เพลงเดิมไม่หาย)';
    tabButton.setAttribute('aria-label', `เปิดเพลง ${s.title} ในแท็บใหม่`);
    actions.appendChild(tabButton);

    const favButton = btn(F.has(s.id) ? '★' : '☆', (e) => {
      e.stopPropagation();
      toggleFav(s.id);
    }, F.has(s.id) ? 'favOn' : '');
    favButton.title = 'รายการโปรด';
    actions.appendChild(favButton);

    const delButton = btn('🗑', (e) => {
      e.stopPropagation();
      removeSong(s.id, s.title);
    });
    delButton.title = 'ลบเพลงออกจากคลัง';
    actions.appendChild(delButton);

    row.append(open, actions);
    list.appendChild(row);
  }
}

async function removeSong(id, title) {
  if (!confirm(`ลบเพลง “${title}” ออกจากคลังเพลง?`)) return;
  const s = loadBook().find(x => x.id === id);
  if (s && s.images) {
    for (const i of s.images) await idbDel(i).catch(() => {});
    cloudDelImgs(s.images);
  }
  saveBook(loadBook().filter(x => x.id !== id));
  const F = favs();
  if (F.delete(id)) setFavs(F);
  let plChanged = false;
  const pls = getPls().map(p => {
    const prevLen = (p.songIds || []).length;
    const nextIds = (p.songIds || []).filter(item => {
      const norm = normalizePlItem(item);
      return norm.type === 'break' || norm.songId !== id;
    });
    if (nextIds.length !== prevLen) {
      plChanged = true;
      return { ...p, songIds: nextIds, updatedAt: Date.now() };
    }
    return p;
  });
  if (plChanged) {
    setPls(pls);
    renderPlaylists();
    if (document.body.dataset.view === 'playlist') renderPlView();
  }
  renderSongbook();
  if (typeof schedSync === 'function') schedSync();
  if (typeof closeSongTabsBySongId === 'function') {
    closeSongTabsBySongId(id);
  } else if (current && current.song.id === id) {
    current = null;
    show('home', false);
  }
  toast('ลบเพลงแล้ว');
}

$('#exportBtn').onclick = async () => {
  try {
    const out = [];
    for (const s of loadBook()) {
      const o = { ...s };
      if (s.images && s.images.length) {
        o.imagesData = [];
        for (const id of s.images) {
          const b = await getImg(id);
          if (b) o.imagesData.push({ id, data: await blobToDataURL(b) });
        }
      }
      out.push(o);
    }
    const name = 'mellowchords-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    const a = mk('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('ดาวน์โหลดไฟล์สำรองข้อมูลแล้ว ✔');
  } catch {
    toast('สำรองข้อมูลไม่สำเร็จ', true);
  }
};

$('#importBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!Array.isArray(data)) throw 0;
    const map = new Map(loadBook().map(s => [s.id, s]));
    let n = 0;
    for (const s of data) {
      if (!s || !s.id || !s.title || (!s.text && !(s.images && s.images.length))) continue;
      const { imagesData, ...clean } = s;
      for (const im of imagesData || []) {
        if (!im || !im.id || typeof im.data !== 'string' || !/^data:image\//i.test(im.data)) continue;
        try {
          await idbPut(im.id, await (await fetch(im.data)).blob());
        } catch {}
      }
      map.set(String(s.id), { ...clean, id: String(s.id) });
      n++;
    }
    saveBook([...map.values()]);
    if (typeof schedSync === 'function') schedSync();
    renderSongbook();
    toast(`นำเข้า ${n} เพลงเรียบร้อยแล้ว ✔`);
  } catch {
    toast('ไฟล์สำรองข้อมูลไม่ถูกต้อง', true);
  }
};

/* ==============================================================================
 * 10) หน้าแสดงคอร์ดเพลง, แถบสรุปคอร์ดทั้งหมดในเพลง & ตัวเลือกคีย์แบบกดข้ามคีย์ได้ทันที
 * ============================================================================== */
let twoCols = LS.get(COLS, false);
function applyCols() {
  $('#sheet').classList.toggle('cols2', twoCols);
  $('#colToggleBtn').textContent = twoCols ? '📖 2 คอลัมน์' : '📄 1 คอลัมน์';
}
$('#colToggleBtn').onclick = () => {
  twoCols = !twoCols;
  LS.set(COLS, twoCols);
  applyCols();
};
applyCols();

/* ==============================================================================
 * 9.5) Browser-Style Multi-Song Tabs (เปิดแท็บเพลงถัดไปไว้รอ สลับกลับเพลงเดิมได้ทันที)
 * ============================================================================== */
const SONG_TABS_KEY = 'nightChordbook.songTabs.v1';
const MAX_SONG_TABS = 12;
let songTabs = [];
let activeSongTabId = null;

function formatSongTabKey(song, shift = 0) {
  if (!song) return '';
  const origKey = (song.text ? detectKey(song.text) : '') || song.original_key || song.key || '';
  if (!origKey) {
    return shift ? `${shift > 0 ? '+' : ''}${shift}` : '';
  }
  const nowKey = transposeChord(origKey, shift || 0, preferFlat(origKey, shift || 0));
  return shift ? `${nowKey} (${shift > 0 ? '+' : ''}${shift})` : nowKey;
}

function saveSongTabs() {
  try {
    const compact = songTabs.slice(0, MAX_SONG_TABS).map(t => ({
      tabId: t.tabId,
      song: t.song,
      shift: normShift(t.shift || 0),
      scrollY: Math.max(0, Math.round(t.scrollY || 0))
    }));
    sessionStorage.setItem(SONG_TABS_KEY, JSON.stringify({ activeSongTabId, tabs: compact }));
  } catch {}
}

function restoreSongTabs() {
  try {
    const raw = sessionStorage.getItem(SONG_TABS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.tabs)) return;
    const bookMap = new Map(loadBook().map(s => [s.id, s]));
    songTabs = parsed.tabs
      .filter(t => t && t.tabId && t.song && t.song.title)
      .slice(0, MAX_SONG_TABS)
      .map(t => ({
        tabId: String(t.tabId),
        song: bookMap.get(t.song.id) ? { ...t.song, ...bookMap.get(t.song.id) } : t.song,
        shift: normShift(t.shift || 0),
        scrollY: Math.max(0, Number(t.scrollY) || 0),
        setlistContext: null
      }));
    if (songTabs.length) {
      activeSongTabId = songTabs.some(t => t.tabId === parsed.activeSongTabId)
        ? parsed.activeSongTabId
        : songTabs[0].tabId;
      renderSongTabBar();
    }
  } catch {}
}

function captureActiveTabState() {
  if (!activeSongTabId || !songTabs.length) return;
  const tab = songTabs.find(t => t.tabId === activeSongTabId);
  if (!tab) return;
  if (current && current.song) {
    tab.song = current.song;
    tab.shift = normShift(current.shift || 0);
  }
  if (document.body.dataset.view === 'song') {
    tab.scrollY = Math.max(0, Math.round(window.scrollY || 0));
  }
  tab.setlistContext = activeSetlistContext || null;
}

function syncActiveTabMeta() {
  if (!activeSongTabId || !current || !current.song) return;
  const tab = songTabs.find(t => t.tabId === activeSongTabId);
  if (!tab) return;
  tab.song = current.song;
  tab.shift = normShift(current.shift || 0);
  tab.setlistContext = activeSetlistContext || null;
  saveSongTabs();
  renderSongTabBar();
}

function buildSongTabFragment() {
  const frag = document.createDocumentFragment();
  const inSongView = document.body.dataset.view === 'song';

  songTabs.forEach((tab, idx) => {
    const isActive = tab.tabId === activeSongTabId;
    const tabEl = mk('div', 'songTab' + (isActive ? ' active' : ''));
    tabEl.setAttribute('role', 'tab');
    tabEl.setAttribute('tabindex', isActive ? '0' : '-1');
    tabEl.setAttribute('aria-selected', isActive ? 'true' : 'false');
    tabEl.dataset.tabId = tab.tabId;
    tabEl.dataset.songId = tab.song && tab.song.id ? String(tab.song.id) : '';
    const keyLabel = formatSongTabKey(tab.song, tab.shift || 0);
    tabEl.title = `${idx + 1}. ${tab.song.title}${tab.song.artist ? ' - ' + tab.song.artist : ''}${keyLabel ? ' [Key ' + keyLabel + ']' : ''}${isActive && !inSongView ? ' (แตะเพื่อกลับไปดูคอร์ด)' : ''}`;

    const dot = mk('span', 'songTabDot');
    const titleSpan = mk('span', 'songTabTitle', tab.song.title || 'ไม่มีชื่อเพลง');
    tabEl.append(dot, titleSpan);

    if (keyLabel) {
      tabEl.appendChild(mk('span', 'songTabKey', keyLabel));
    }

    const closeBtn = mk('button', 'songTabClose', '✕');
    closeBtn.type = 'button';
    closeBtn.title = `ปิดแท็บ “${tab.song.title}”`;
    closeBtn.setAttribute('aria-label', `ปิดแท็บ ${tab.song.title}`);
    closeBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeSongTab(tab.tabId);
    };
    tabEl.appendChild(closeBtn);

    tabEl.onclick = () => switchSongTab(tab.tabId);
    tabEl.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchSongTab(tab.tabId);
      }
    };

    frag.appendChild(tabEl);
  });

  return frag;
}

function renderSongTabBar() {
  const bar = $('#songTabBar');
  const list = $('#songTabList');
  if (!bar || !list) return;

  const hasTabs = songTabs.length > 0;
  bar.hidden = !hasTabs;
  document.body.classList.toggle('has-song-tabs', hasTabs);

  if (!hasTabs) {
    list.replaceChildren();
    if (typeof renderLightboxControls === 'function') renderLightboxControls();
    if (typeof setHH === 'function') setHH();
    return;
  }

  list.replaceChildren(buildSongTabFragment());

  const activeEl = list.querySelector('.songTab.active');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    try {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    } catch {}
  }

  if (typeof renderLightboxControls === 'function') {
    renderLightboxControls();
  }

  if (typeof setHH === 'function') {
    requestAnimationFrame(() => setHH());
  }
}

function switchSongTab(tabId) {
  const target = songTabs.find(t => t.tabId === tabId);
  if (!target) return;

  const isSameTab = tabId === activeSongTabId;
  const inSongView = document.body.dataset.view === 'song';
  if (isSameTab && inSongView && current && current.song && current.song.id === target.song.id) {
    return;
  }

  if (!isSameTab) {
    captureActiveTabState();
    if (typeof setScroll === 'function' && scrolling) setScroll(false);
  }

  activeSongTabId = target.tabId;
  activeSetlistContext = target.setlistContext || null;
  current = { song: target.song, shift: normShift(target.shift || 0) };

  renderSong(true);
  renderSongbook();
  show('song', !inSongView);
  saveSongTabs();
  renderSongTabBar();

  const savedY = target.scrollY || 0;
  if (savedY > 0) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (document.body.dataset.view === 'song' && activeSongTabId === target.tabId) {
          window.scrollTo({ top: savedY, behavior: 'instant' });
        }
      });
    });
  }
}

function switchSongTabByDelta(delta) {
  if (songTabs.length < 2) return;
  const curIdx = songTabs.findIndex(t => t.tabId === activeSongTabId);
  const baseIdx = curIdx >= 0 ? curIdx : 0;
  const nextIdx = (baseIdx + delta + songTabs.length) % songTabs.length;
  switchSongTab(songTabs[nextIdx].tabId);
}

function closeSongTab(tabId) {
  const idx = songTabs.findIndex(t => t.tabId === tabId);
  if (idx < 0) return;
  const wasActive = songTabs[idx].tabId === activeSongTabId;
  songTabs.splice(idx, 1);

  if (!songTabs.length) {
    activeSongTabId = null;
    current = null;
    activeSetlistContext = null;
    saveSongTabs();
    renderSongTabBar();
    renderSongbook();
    if (document.body.dataset.view === 'song') {
      show('home', false);
    }
    return;
  }

  if (wasActive) {
    const nextTab = songTabs[Math.min(idx, songTabs.length - 1)];
    activeSongTabId = null;
    switchSongTab(nextTab.tabId);
  } else {
    saveSongTabs();
    renderSongTabBar();
  }
}

function closeSongTabsBySongId(songId) {
  const matching = songTabs.filter(t => t.song && t.song.id === songId);
  if (!matching.length) {
    if (current && current.song && current.song.id === songId) {
      current = null;
      show('home', false);
    }
    return;
  }
  const activeWasDeleted = matching.some(t => t.tabId === activeSongTabId);
  songTabs = songTabs.filter(t => !(t.song && t.song.id === songId));
  if (!songTabs.length) {
    activeSongTabId = null;
    current = null;
    activeSetlistContext = null;
    saveSongTabs();
    renderSongTabBar();
    if (document.body.dataset.view === 'song') show('home', false);
    return;
  }
  if (activeWasDeleted) {
    activeSongTabId = null;
    switchSongTab(songTabs[0].tabId);
  } else {
    saveSongTabs();
    renderSongTabBar();
  }
}

function clearAllSongTabs() {
  songTabs = [];
  activeSongTabId = null;
  try { sessionStorage.removeItem(SONG_TABS_KEY); } catch {}
  renderSongTabBar();
}

if ($('#songTabAddBtn')) {
  $('#songTabAddBtn').onclick = () => {
    openQuickSongSwitcherModal('', { openInNewTab: true });
  };
}

function openSong(song, shift = 0, opts = {}) {
  if (!song) return;
  if (song && song.text && window.MellowChordParser && typeof window.MellowChordParser.cleanOcrArtifacts === 'function') {
    if (/(?:6\s*ทาล|8\s*ทา|0\s*รนร|คิเทา|อ๒กา|โทรไหน|05\s*นร)/.test(song.text)) {
      song.text = window.MellowChordParser.cleanOcrArtifacts(song.text);
    }
  }
  // Ensure the song's base key always matches the actual chords in its text sheet
  const sheetDetectedKey = detectKey(song.text);
  const syncedSong = {
    ...song,
    key: sheetDetectedKey || song.key || ''
  };
  const normS = normShift(shift);
  const { newTab = false, background = false, setlistContext = undefined } = opts || {};

  if (newTab || background) {
    const existing = syncedSong.id ? songTabs.find(t => t.song && t.song.id === syncedSong.id) : null;
    if (existing) {
      existing.song = syncedSong;
      if (typeof shift === 'number' && !Number.isNaN(shift)) existing.shift = normS;
      if (setlistContext !== undefined) existing.setlistContext = setlistContext;
      if (typeof prewarmSongsImageCache === 'function') {
        prewarmSongsImageCache([syncedSong], 0, 1);
      }
      saveSongTabs();
      renderSongTabBar();
      if (background) {
        toast(`📑 เพลง “${syncedSong.title}” เปิดรอไว้ในแท็บอยู่แล้ว`);
      } else {
        switchSongTab(existing.tabId);
        toast(`📑 สลับไปยังแท็บ “${syncedSong.title}” แล้ว`);
      }
      return existing;
    }

    if (songTabs.length >= MAX_SONG_TABS) {
      const evictIdx = songTabs.findIndex(t => t.tabId !== activeSongTabId);
      if (evictIdx >= 0) songTabs.splice(evictIdx, 1);
    }

    const tab = {
      tabId: 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      song: syncedSong,
      shift: normS,
      scrollY: 0,
      setlistContext: setlistContext !== undefined ? setlistContext : null
    };
    songTabs.push(tab);

    if (typeof prewarmSongsImageCache === 'function') {
      prewarmSongsImageCache([syncedSong], 0, 1);
    }

    if (background) {
      saveSongTabs();
      renderSongTabBar();
      toast(`📑 เปิดแท็บรอไว้แล้ว: “${syncedSong.title}” (แตะสลับได้ทันที)`);
      return tab;
    }

    captureActiveTabState();
    activeSongTabId = tab.tabId;
    activeSetlistContext = tab.setlistContext;
    current = { song: syncedSong, shift: normS };
    renderSong(true);
    renderSongbook();
    show('song');
    saveSongTabs();
    renderSongTabBar();
    return tab;
  }

  const activeTab = activeSongTabId ? songTabs.find(t => t.tabId === activeSongTabId) : null;
  if (activeTab) {
    activeTab.song = syncedSong;
    activeTab.shift = normS;
    activeTab.scrollY = 0;
    activeTab.setlistContext = setlistContext !== undefined ? setlistContext : (activeSetlistContext || null);
  } else {
    const tab = {
      tabId: 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      song: syncedSong,
      shift: normS,
      scrollY: 0,
      setlistContext: setlistContext !== undefined ? setlistContext : (activeSetlistContext || null)
    };
    songTabs.push(tab);
    activeSongTabId = tab.tabId;
  }

  current = { song: syncedSong, shift: normS };
  renderSong(true);
  renderSongbook();
  show('song');
  saveSongTabs();
  renderSongTabBar();
}

// เปิดป๊อปอัปให้เลือกคีย์ที่ต้องการเล่นได้โดยตรง (เช่น C, Db, D, Eb, E, F...) แล้วทดคอร์ดทั้งเพลงให้ตรงคีย์ทันที
function openDirectKeyPickerModal() {
  if (!current) return;
  const origKey = detectKey(current.song.text) || current.song.key;
  if (!origKey) return;

  const m = origKey.match(/^([A-G][#b]?)(m(?!aj))?/);
  if (!m) return;
  const origRoot = noteIndex(m[1]);
  const isMinor = !!m[2];
  const curShift = current.shift;

  modal('🎹 เลือกคีย์ที่ต้องการเล่น (Instant Key Jump)', (box, close) => {
    const info = mk('p', 'muted small', `คีย์ต้นฉบับบนชีท: ${origKey} · แตะเลือกคีย์ที่ต้องการเพื่อให้ระบบทดคอร์ดบนเนื้อเพลงทั้งหมดให้ตรงคีย์ทันที`);
    info.style.marginTop = '0';
    const grid = mk('div', 'keyGrid');

    const keysList = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    for (const kRoot of keysList) {
      const targetIdx = noteIndex(kRoot);
      const diff = normShift(targetIdx - origRoot);
      const label = kRoot + (isMinor ? 'm' : '');
      const isCur = diff === curShift;
      const shiftTxt = diff === 0 ? ' (เดิม)' : ` (${diff > 0 ? '+' : ''}${diff})`;

      const kBtn = btn(label + shiftTxt, () => {
        setShift(diff);
        close();
        toast(`เปลี่ยนเป็นคีย์ ${label} เรียบร้อย ✔`);
      }, isCur ? 'activeKey' : '');
      grid.appendChild(kBtn);
    }

    const resetBtn = btn('🔄 รีเซ็ตกลับคีย์ต้นฉบับ (' + origKey + ')', () => {
      setShift(0);
      close();
    }, 'small');
    resetBtn.style.width = '100%';
    resetBtn.style.marginTop = '8px';

    box.append(info, grid, resetBtn);
  });
}

let stageInvertImg = LS.get('stage_invert_img', false);

function applyImgInvertFilter() {
  document.querySelectorAll('.sheetImg').forEach(im => {
    im.classList.toggle('invertFilter', stageInvertImg);
  });
  const btnEl = $('#toggleInvertImgBtn');
  if (btnEl) {
    btnEl.textContent = stageInvertImg ? '☀️ สีกระดาษปกติ' : '🌓 โหมดมืดเวที';
  }
}

if ($('#toggleInvertImgBtn')) {
  $('#toggleInvertImgBtn').onclick = () => {
    stageInvertImg = !stageInvertImg;
    LS.set('stage_invert_img', stageInvertImg);
    applyImgInvertFilter();
    toast(stageInvertImg ? 'เปิดโหมดมืดเวที (พื้นดำ ตัวหนังสือขาว) แล้ว 🌓' : 'กลับสู่สีต้นฉบับ ☀️');
  };
}

let hideLyrics = LS.get('hide_lyrics', false);

function applyLyricsVisibility() {
  const sheetEl = $('#sheet');
  if (sheetEl) sheetEl.classList.toggle('hideLyrics', hideLyrics);
  const btnEl = $('#toggleLyricsBtn');
  if (btnEl) {
    btnEl.textContent = hideLyrics ? '📄 แสดงเนื้อเพลง' : '🎸 ตัดเนื้อเพลง';
    btnEl.classList.toggle('active', hideLyrics);
  }
}

if ($('#toggleLyricsBtn')) {
  $('#toggleLyricsBtn').onclick = () => {
    hideLyrics = !hideLyrics;
    LS.set('hide_lyrics', hideLyrics);
    applyLyricsVisibility();
    toast(hideLyrics ? 'ตัดเนื้อเพลงออก — แสดงเฉพาะคอร์ด 🎸' : 'แสดงเนื้อเพลงควบคู่คอร์ด 📄');
  };
}

if ($('#openImgLightboxBtn')) {
  $('#openImgLightboxBtn').onclick = () => {
    if (galUrls.length) openLightbox(galUrls[0]);
  };
}

function updateSetlistQueueBar() {
  const nav = $('#setlistNav');
  const cueBanner = $('#liveCueBanner');

  if (!activeSetlistContext || !activeSetlistContext.songs.length) {
    nav.hidden = true;
    if (cueBanner) {
      if (current && current.song && current.song.cue) {
        cueBanner.hidden = false;
        $('#liveCueText').textContent = current.song.cue;
        $('#liveCuePills').replaceChildren(mk('span', 'cuePill', `คีย์: ${$('#cKeyNow').textContent}`));
        $('#liveCueNextRow').hidden = true;
      } else {
        cueBanner.hidden = true;
      }
    }
    return;
  }

  nav.hidden = false;
  const { name, songs, index } = activeSetlistContext;
  const curSong = songs[index] || current.song;
  $('#setlistName').textContent = `🎼 สคริปต์สด: ${name}`;
  $('#setlistPos').textContent = `เพลงที่ ${index + 1} / ${songs.length} · ${curSong ? curSong.title : ''}`;
  $('#prevSongBtn').disabled = index <= 0;
  $('#nextSongBtn').disabled = index >= songs.length - 1;

  if (cueBanner && curSong) {
    cueBanner.hidden = false;
    const itemCue = curSong.cue || (curSong.sections && curSong.sections.find(s => s.cue)?.cue) || 'คิวพร้อมเล่นสด — โฟกัสท่อนเพลง';
    $('#liveCueText').textContent = itemCue;

    const pills = $('#liveCuePills');
    pills.replaceChildren();

    if (curSong.singer) pills.appendChild(mk('span', 'cuePill', `🎤 ร้อง: ${curSong.singer}`));
    if (curSong.targetKey) pills.appendChild(mk('span', 'cuePill', `🎹 คีย์เล่นจริง: ${curSong.targetKey}`));
    if (curSong.bpm) {
      pills.appendChild(mk('span', 'cuePill', `⏱️ ${curSong.bpm} BPM`));
      const parsedBpm = parseInt(curSong.bpm, 10);
      if (!Number.isNaN(parsedBpm)) {
        const clampedBpm = Math.min(300, Math.max(30, parsedBpm));
        const bpmChanged = clampedBpm !== metroBpm;
        metroBpm = clampedBpm;
        updateMetroBtnLabel();
        if (metroPlaying && bpmChanged) setMetronome(true);
      }
    }

    const nextRow = $('#liveCueNextRow');
    if (index < songs.length - 1) {
      nextRow.hidden = false;
      const nextSong = songs[index + 1];
      $('#liveCueNextTitle').textContent = `${nextSong.title} (${nextSong.artist || 'ศิลปิน'})`;
      const nextKey = nextSong.targetKey || detectKey(nextSong.text) || nextSong.key || '-';
      $('#liveCueNextKey').textContent = `Key ${nextKey}`;
    } else {
      nextRow.hidden = true;
    }
  }
}

function renderSongRoadmap(song) {
  const mapWrap = $('#songRoadmap');
  const chipsBox = $('#roadmapChips');
  const summaryEl = $('#roadmapSummary');
  if (!mapWrap || !chipsBox) return;

  const sections = song.sections && song.sections.length
    ? song.sections
    : autoExtractSectionsFromText(song.text || '');

  if (!sections.length) {
    mapWrap.hidden = true;
    return;
  }

  mapWrap.hidden = false;
  chipsBox.replaceChildren();
  if (summaryEl) summaryEl.textContent = `${sections.length} ท่อน`;

  sections.forEach((sec, idx) => {
    if (idx > 0) {
      chipsBox.appendChild(mk('span', 'roadmapArrow', '➔'));
    }
    const chip = mk('button', 'roadmapChip');
    chip.type = 'button';
    chip.textContent = sec.name;

    if (sec.tag) {
      chip.appendChild(mk('span', 'badge', sec.tag));
    }
    if (sec.cue) {
      chip.appendChild(mk('span', 'roadmapCue', `📢 ${sec.cue}`));
    }

    chip.onclick = () => {
      chipsBox.querySelectorAll('.roadmapChip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      if (song.text) {
        const needle = sec.name.toLowerCase();
        const headers = Array.from($('#sheet').querySelectorAll('.secBadge, b, .ch'));
        const target = headers.find(h => h.textContent.toLowerCase().includes(needle));
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    };

    chipsBox.appendChild(chip);
  });
}

$('#prevSongBtn').onclick = async () => {
  if (!activeSetlistContext || activeSetlistContext.index <= 0) return;
  activeSetlistContext.index--;
  let prev = activeSetlistContext.songs[activeSetlistContext.index];
  if (activeSetlistContext.plId === 'shared' && typeof ensureSharedSongPlayable === 'function') {
    prev = await ensureSharedSongPlayable(prev);
    activeSetlistContext.songs[activeSetlistContext.index] = prev;
  }
  const origKey = prev.original_key || prev.key || detectKey(prev.text || '');
  const startShift = prev.targetKey && origKey ? calcKeyShift(origKey, prev.targetKey) : (prev.shift || 0);
  openSong(prev, startShift);
};

$('#nextSongBtn').onclick = async () => {
  if (!activeSetlistContext || activeSetlistContext.index >= activeSetlistContext.songs.length - 1) return;
  activeSetlistContext.index++;
  let next = activeSetlistContext.songs[activeSetlistContext.index];
  if (activeSetlistContext.plId === 'shared' && typeof ensureSharedSongPlayable === 'function') {
    next = await ensureSharedSongPlayable(next);
    activeSetlistContext.songs[activeSetlistContext.index] = next;
  }
  const origKey = next.original_key || next.key || detectKey(next.text || '');
  const startShift = next.targetKey && origKey ? calcKeyShift(origKey, next.targetKey) : (next.shift || 0);
  openSong(next, startShift);
};

let galTok = 0, galUrls = [];
function renderSong(reload = true) {
  if (!current) return;
  const { song, shift } = current;
  const hasImages = !!(song.images && song.images.length);
  // ถ้ามีภาพคอร์ด ให้ตัดเนื้อเพลงที่แนบมาออก ไม่แสดงเนื้อเพลงใต้รูป (สามารถสลับดูแบบข้อความได้ผ่าน Dual View)
  const hasText = !hasImages && !!(song.text && song.text.trim());

  if (typeof chordDualViewInstance !== 'undefined' && chordDualViewInstance) {
    if (reload) chordDualViewInstance.setSong(song, shift);
    else chordDualViewInstance.setShift(shift);
  }
  const isDualTextActive = hasImages && typeof chordDualViewInstance !== 'undefined' && chordDualViewInstance && chordDualViewInstance.getMode() === 'text';

  const cachedParsed = (!song.parsedChordSheet && window.MellowChordParser && typeof window.MellowChordParser.getCachedParsedChord === 'function')
    ? window.MellowChordParser.getCachedParsedChord(song)
    : song.parsedChordSheet;
  const key = detectKey(song.text) || (cachedParsed && cachedParsed.originalKey) || song.key;
  const flat = preferFlat(key, shift);
  const now = key ? transposeChord(key, shift, flat) : '-';

  $('#cTitle').textContent = song.title;
  $('#cArtist').textContent = song.artist || 'ไม่ระบุศิลปิน';
  $('#cKeyOrig').textContent = key || '-';
  $('#cKeyNow').textContent = now;
  $('#dockKey').textContent = now;
  $('#shiftLabel').textContent = fmtShift(shift);

  const capoStr = getCapoRecommendation(key, now);
  const capoEl = $('#capoHint');
  if (capoStr) {
    capoEl.textContent = capoStr;
    capoEl.hidden = false;
  } else {
    capoEl.hidden = true;
  }

  // Render All Chords Used in This Song Bar
  const chordsBar = $('#songChordsBar');
  if (chordsBar) {
    const baseChords = extractUniqueChordsFromSheet(song.text);
    if (baseChords.length) {
      chordsBar.hidden = false;
      chordsBar.replaceChildren(mk('small', null, `🎸 คอร์ดในเพลง (คีย์ ${now}):`));
      const seenTransposed = new Set();
      for (const ch of baseChords) {
        const tr = transposeChord(ch, shift, flat);
        if (seenTransposed.has(tr)) continue;
        seenTransposed.add(tr);
        const chip = btn(tr, () => showChordPopup(tr), 'chordChip');
        chip.title = `แตะเพื่อฟังเสียงและดูวิธีจับคอร์ด ${tr}`;
        chordsBar.appendChild(chip);
      }
    } else {
      chordsBar.hidden = true;
    }
  }

  $('#sheet').hidden = !hasText;
  $('#tpGrp').hidden = !hasText && !isDualTextActive;
  if (hasText) {
    renderSheet($('#sheet'), song.text, shift, flat);
    applyLyricsVisibility();
  }
  const lyricsToggleBtn = $('#toggleLyricsBtn');
  if (lyricsToggleBtn) lyricsToggleBtn.hidden = !hasText;
  if (reload) loadGallery(song);
  if (isDualTextActive && $('#galleryWrap')) {
    $('#galleryWrap').hidden = true;
  }
  renderSongRoadmap(song);

  const saved = loadBook().some(s => s.id === song.id);
  $('#savedTag').hidden = !saved;
  $('#deleteBtn').hidden = !saved;
  $('#saveBtn').textContent = saved ? '💾 อัปเดตคีย์' : '💾 บันทึกเข้าคลัง';
  $('#saveBtn').hidden = saved && (loadBook().find(s => s.id === song.id)?.shift || 0) === shift;
  const saveOcrBtnEl = $('#saveOcrBtn');
  if (saveOcrBtnEl) {
    saveOcrBtnEl.hidden = !hasImages;
  }

  paintFav();
  updateSetlistQueueBar();
}

function buildImageFallbackChain(primaryUrl, resolvedLegacyUrl = '') {
  const urls = [];
  const add = u => {
    if (u && !urls.includes(u)) urls.push(u);
  };
  if (resolvedLegacyUrl && resolvedLegacyUrl !== primaryUrl) {
    add(resolvedLegacyUrl);
    add(`https://wsrv.nl/?url=${encodeURIComponent(resolvedLegacyUrl)}&output=webp&q=85&w=1400&we`);
    add(`https://images.weserv.nl/?url=${encodeURIComponent(resolvedLegacyUrl)}&output=webp`);
  }
  const cleanOrigin = primaryUrl.replace(/^https?:\/\/(?:wsrv\.nl|images\.weserv\.nl)\/\?url=/i, '').split('&')[0];
  let baseUrl = primaryUrl;
  try {
    if (primaryUrl.includes('wsrv.nl') || primaryUrl.includes('weserv.nl')) {
      baseUrl = decodeURIComponent(cleanOrigin);
      if (!/^https?:\/\//i.test(baseUrl)) baseUrl = 'https://' + baseUrl;
    }
  } catch {}
  add(`https://wsrv.nl/?url=${encodeURIComponent(baseUrl)}&output=webp&q=85&w=1400&we`);
  add(`https://images.weserv.nl/?url=${encodeURIComponent(baseUrl)}&output=webp`);
  if (/\.png(\?.*)?$/i.test(baseUrl)) {
    const jpgUrl = baseUrl.replace(/\.png(\?.*)?$/i, '.jpg$1');
    const webpUrl = baseUrl.replace(/\.png(\?.*)?$/i, '.webp$1');
    add(jpgUrl);
    add(`https://wsrv.nl/?url=${encodeURIComponent(jpgUrl)}&output=webp&q=85&w=1400&we`);
    add(webpUrl);
  }
  return urls;
}

async function loadGallery(song) {
  const tok = ++galTok, g = $('#gallery'), wrap = $('#galleryWrap');
  galUrls.forEach(u => {
    if (typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u);
  });
  galUrls = [];
  g.replaceChildren();
  if (!song.images || !song.images.length) {
    if (wrap) wrap.hidden = true;
    g.hidden = true;
    if (typeof isSongLightboxOpen === 'function' && isSongLightboxOpen()) {
      closeLightbox();
    }
    return;
  }
  if (wrap) wrap.hidden = false;
  g.hidden = false;
  if (typeof isSongLightboxOpen === 'function' && isSongLightboxOpen()) {
    const lbBody = $('#lbBody');
    if (lbBody) lbBody.classList.remove('zoom');
    setLightboxStatus('loading', `⏳ กำลังโหลดภาพคอร์ด “${song.title || ''}”…`);
  }

  const ctSongId = song._ctSongId || extractChordtabsId(song.src || '');
  const resolvedItems = await Promise.all(song.images.map(async id => {
    if (typeof id === 'string' && id.startsWith('data:')) {
      return { kind: 'url', id, url: id };
    }
    if (typeof id === 'string' && (id.startsWith('http://') || id.startsWith('https://'))) {
      const cached = await getCachedDeviceImageBlob(id, ctSongId);
      if (cached && cached.blob) {
        return { kind: 'blob', id, url: URL.createObjectURL(cached.blob), origUrl: id };
      }
      return { kind: 'url', id, url: id };
    }
    const b = await getImg(id);
    if (!b) return { kind: 'missing', id };
    return { kind: 'blob', id, url: URL.createObjectURL(b) };
  }));

  if (tok !== galTok) {
    resolvedItems.forEach(r => {
      if (r.kind === 'blob' && r.url) URL.revokeObjectURL(r.url);
    });
    return;
  }

  resolvedItems.forEach((entry, idx) => {
    if (entry.kind === 'missing') {
      g.appendChild(mk('div', 'empty', 'ไม่พบภาพในเครื่อง (อาจลบไปแล้ว)'));
      return;
    }

    const galIdx = galUrls.length;
    galUrls.push(entry.url);

    const imgWrap = mk('div', 'sheetImgWrap');
    const isRemote = entry.kind === 'url' && /^https?:\/\//i.test(entry.url);
    const skel = mk('div', 'sheetImgSkeleton');
    skel.innerHTML = `<span class="spinner"></span><span>กำลังโหลดภาพคอร์ด…</span>`;

    const im = mk('img', 'sheetImg');
    if (stageInvertImg) im.classList.add('invertFilter');
    im.alt = 'ภาพคอร์ด';
    im.decoding = 'async';
    try { im.fetchPriority = 'high'; } catch {}
    im.referrerPolicy = 'no-referrer';
    im.onclick = () => openLightbox(galUrls[galIdx] || im.src);

    const setImgSrc = url => {
      if (typeof url === 'string' && (url.includes('wsrv.nl') || url.includes('weserv.nl'))) {
        im.crossOrigin = 'anonymous';
      } else {
        im.removeAttribute('crossorigin');
      }
      im.src = url;
    };

    let fallbackQueue = [];
    let triedMetaResolve = false;
    let settled = false;
    let loadingSafetyTimer = null;

    const clearLoading = () => {
      if (loadingSafetyTimer) {
        clearTimeout(loadingSafetyTimer);
        loadingSafetyTimer = null;
      }
      imgWrap.classList.remove('loading');
      if (skel.parentNode) skel.remove();
    };

    const armLoadingSafety = () => {
      if (loadingSafetyTimer) clearTimeout(loadingSafetyTimer);
      loadingSafetyTimer = setTimeout(() => {
        if (tok !== galTok || settled) return;
        if (im.complete && im.naturalWidth > 0) {
          im.onload();
        } else {
          im.onerror();
        }
      }, 12000);
    };

    const showRetryBox = () => {
      clearLoading();
      im.hidden = true;
      const errBox = mk('div', 'sheetImgError');
      errBox.appendChild(mk('div', null, 'ไม่สามารถโหลดภาพคอร์ดได้ในขณะนี้'));
      const btnRow = mk('div', 'row');
      btnRow.style.justifyContent = 'center';
      btnRow.style.gap = '8px';
      btnRow.style.flexWrap = 'wrap';
      const retryBtn = btn('🔄 ลองโหลดใหม่', () => {
        errBox.remove();
        im.hidden = false;
        settled = false;
        triedMetaResolve = false;
        fallbackQueue = [];
        song._metaPromise = null;
        imgWrap.classList.add('loading');
        imgWrap.prepend(skel);
        armLoadingSafety();
        setImgSrc(entry.origUrl || entry.url);
      }, 'primary small');
      const searchFetchBtn = btn('🔍 ค้นหาและดึงภาพใหม่', async () => {
        searchFetchBtn.disabled = true;
        searchFetchBtn.textContent = '⏳ กำลังค้นหาภาพใหม่…';
        try {
          const updated = await refetchSongImageByTitleAndArtist(song);
          if (updated && updated.images && updated.images.length) {
            toast(`ดึงภาพคอร์ด “${song.title}” ใหม่สำเร็จ ✔`);
            if (current && current.song && current.song.id === song.id) {
              renderSong(true);
            }
          } else {
            toast('ไม่พบภาพคอร์ดใหม่สำหรับเพลงนี้', true);
          }
        } catch (err) {
          toast('ค้นหาภาพใหม่ไม่สำเร็จ: ' + ((err && err.message) || err), true);
        } finally {
          if (searchFetchBtn.isConnected) {
            searchFetchBtn.disabled = false;
            searchFetchBtn.textContent = '🔍 ค้นหาและดึงภาพใหม่';
          }
        }
      }, 'small');
      btnRow.append(retryBtn, searchFetchBtn);
      errBox.appendChild(btnRow);
      imgWrap.appendChild(errBox);
    };

    im.onload = () => {
      if (tok !== galTok || settled) return;
      if (im.naturalWidth === 0) {
        im.onerror();
        return;
      }
      settled = true;
      clearLoading();
      galUrls[galIdx] = im.src;
      if (galIdx === 0 && typeof isSongLightboxOpen === 'function' && isSongLightboxOpen()) {
        const lbStatusEl = $('#lbStatus');
        const lbImgEl = $('#lbImg');
        if ((lbStatusEl && !lbStatusEl.hidden) || (lbImgEl && (!lbImgEl.src || lbImgEl.naturalWidth === 0))) {
          setLightboxImgSrc(im.src);
        }
      }
      if (isRemote) {
        if (ctSongId) {
          cacheChordtabsImageInBackground(ctSongId, im.src, song);
        } else {
          cacheRemoteImageInDevice(im.src, { songRef: song });
        }
      }
    };

    im.onerror = async () => {
      if (tok !== galTok || settled) return;
      if (isRemote && !triedMetaResolve && ctSongId && song.src && song.src.includes('chordtabs.in.th')) {
        triedMetaResolve = true;
        let legacyUrl = '';
        try {
          const meta = song._metaPromise
            ? await song._metaPromise
            : await resolveChordtabsMetaViaJina(song.src, 4000);
          if (tok !== galTok || settled) return;
          if (meta && meta.chordImgUrl) {
            legacyUrl = meta.chordImgUrl;
            if (current && current.song === song) {
              if (meta.title && /^Chordtabs #\d+$/.test(song.title || '')) {
                song.title = meta.title;
                $('#cTitle').textContent = song.title;
              }
              if (meta.artist && !song.artist) {
                song.artist = meta.artist;
                $('#cArtist').textContent = song.artist;
              }
              if (meta.key && (!song.key || song.key === 'C')) {
                song.key = meta.key;
                $('#cKeyOrig').textContent = song.key;
                $('#cKeyNow').textContent = song.key;
                $('#dockKey').textContent = song.key;
              }
            }
          }
        } catch {}
        fallbackQueue = buildImageFallbackChain(entry.url, legacyUrl);
      } else if (isRemote && !fallbackQueue.length && !triedMetaResolve) {
        triedMetaResolve = true;
        fallbackQueue = buildImageFallbackChain(entry.url);
      }

      if (fallbackQueue.length) {
        const nextUrl = fallbackQueue.shift();
        galUrls[galIdx] = nextUrl;
        armLoadingSafety();
        setImgSrc(nextUrl);
        return;
      }
      showRetryBox();
    };

    if (isRemote) {
      imgWrap.classList.add('loading');
      imgWrap.appendChild(skel);
      armLoadingSafety();
    }
    imgWrap.appendChild(im);
    g.appendChild(imgWrap);
    setImgSrc(entry.url);
    if (im.complete && im.naturalWidth > 0) {
      im.onload();
    }
  });

  if (typeof isSongLightboxOpen === 'function' && isSongLightboxOpen()) {
    if (galUrls.length > 0) {
      setLightboxImgSrc(galUrls[0]);
      if (typeof renderLightboxControls === 'function') renderLightboxControls();
    } else {
      setLightboxStatus('error', 'ไม่พบภาพคอร์ดสำหรับเพลงนี้');
    }
  }

  // Enrich title/artist/key in background if metadata promise resolves while viewing
  if (song._metaPromise) {
    song._metaPromise.then(meta => {
      if (tok !== galTok || !meta || !current || current.song !== song) return;
      let changed = false;
      if (meta.title && (!song.title || /^Chordtabs #\d+$/.test(song.title))) {
        song.title = meta.title;
        changed = true;
      }
      if (meta.artist && !song.artist) {
        song.artist = meta.artist;
        changed = true;
      }
      if (meta.key && (!song.key || song.key === 'C')) {
        song.key = meta.key;
        changed = true;
      }
      if (changed) renderSong(false);
    }).catch(() => {});
  }

  if (activeSetlistContext && Array.isArray(activeSetlistContext.songs)) {
    prewarmSongsImageCache(activeSetlistContext.songs, activeSetlistContext.index || 0, 2);
  }

  applyImgInvertFilter();
}

const setShift = n => {
  current.shift = normShift(n);
  renderSong(false);
  if (typeof syncActiveTabMeta === 'function') syncActiveTabMeta();
  if (typeof syncFullscreenChordControls === 'function') syncFullscreenChordControls();
};
$('#upBtn').onclick = () => setShift(current.shift + 1);
$('#downBtn').onclick = () => setShift(current.shift - 1);
$('#resetBtn').onclick = () => openDirectKeyPickerModal();
if ($('#keyPickerTrigger')) $('#keyPickerTrigger').onclick = () => openDirectKeyPickerModal();

function saveSongEntryToBook(entry, toastMsg) {
  const book = loadBook();
  const i = book.findIndex(s => s.id === entry.id);
  const existed = i >= 0;
  if (existed) book[i] = entry; else book.push(entry);
  if (!saveBook(book)) return false;
  if (current && current.song && current.song.id === entry.id) {
    current.song = { ...current.song, ...entry };
  }
  if (Array.isArray(songTabs) && songTabs.length) {
    let tabChanged = false;
    songTabs.forEach(t => {
      if (t.song && t.song.id === entry.id) {
        t.song = { ...t.song, ...entry };
        tabChanged = true;
      }
    });
    if (tabChanged) {
      saveSongTabs();
      renderSongTabBar();
    }
  }
  renderSongbook();
  renderSong(false);
  toast(toastMsg || (existed ? 'บันทึกคีย์ปัจจุบันแล้ว ✔' : 'บันทึกเข้าคลังเพลงแล้ว ✔'));
  return true;
}

async function getSongFirstImageBlob(song) {
  if (!song || !Array.isArray(song.images) || !song.images.length) {
    throw new Error('ไม่พบรูปภาพคอร์ดในเพลงนี้');
  }
  const first = song.images[0];
  if (typeof first === 'string' && /^(https?:|data:|blob:)/i.test(first)) {
    return fetchImageBlobForOcr(first);
  }
  const idbBlob = await getImg(first);
  if (idbBlob instanceof Blob) return idbBlob;
  if (typeof first === 'string') return fetchImageBlobForOcr(first);
  throw new Error('ไม่สามารถโหลดรูปภาพสำหรับแกะคอร์ดได้');
}

function saveCurrentSongDirect() {
  if (!current || !current.song) return;
  const { song, shift } = current;
  const detectedOrigKey = song.original_key || detectKey(song.text) || (song.parsedChordSheet && song.parsedChordSheet.originalKey) || song.key || '';
  const cpContent = song.chordpro_content || (song.parsedChordSheet && (song.parsedChordSheet.chordpro_content || song.parsedChordSheet.chordPro)) || '';
  const srcDomain = song.source_domain || (window.MellowChordParser ? window.MellowChordParser.detectSourceDomain(song) : 'unknown');
  const e = {
    id: song.id,
    title: song.title,
    artist: song.artist || '',
    key: detectedOrigKey,
    original_key: detectedOrigKey,
    chordpro_content: cpContent,
    source_domain: srcDomain,
    is_verified: Boolean(song.is_verified || (song.parsedChordSheet && song.parsedChordSheet.is_verified)),
    text: song.text || '',
    images: song.images || [],
    sections: song.sections || [],
    parsedChordSheet: song.parsedChordSheet || undefined,
    src: song.src || '',
    shift,
    savedAt: Date.now()
  };
  saveSongEntryToBook(e);
}

function openSaveChordModeModal(song, shift = 0) {
  if (!song) return;
  modal('💾 เลือกรูปแบบการเก็บคอร์ดเข้าคลัง', (box, close) => {
    const intro = mk('p', 'muted small');
    intro.style.marginTop = '0';
    intro.textContent = `เพลง "${song.title || 'ไม่ระบุชื่อ'}" — เลือกว่าจะเก็บเป็นภาพคอร์ดต้นฉบับ แปลงเป็น Text (ChordPro/OCR) หรือเปิดโหมดเทียบภาพสอนระบบ`;

    const choiceGrid = mk('div', 'saveModeGrid');

    const imgBtn = mk('button', 'saveModeCard');
    imgBtn.type = 'button';
    imgBtn.id = 'saveChoiceImageBtn';
    imgBtn.innerHTML = '<b>🖼️ เก็บเป็นภาพ (ทันที)</b><small>บันทึกรูปชีทคอร์ดต้นฉบับลงคลังเพลงและดูออฟไลน์ได้ทันที</small>';
    imgBtn.onclick = () => {
      saveCurrentSongDirect();
      close();
    };

    const ocrBtn = mk('button', 'saveModeCard');
    ocrBtn.type = 'button';
    ocrBtn.id = 'saveChoiceOcrBtn';
    ocrBtn.innerHTML = '<b>📝 แปลงเป็น Text (OCR / ChordPro)</b><small>สแกนคอร์ดและเนื้อร้องจากภาพ แล้วปรับแก้ข้อความก่อนบันทึกเข้าคลัง</small>';

    const verifyTeachCardBtn = mk('button', 'saveModeCard');
    verifyTeachCardBtn.type = 'button';
    verifyTeachCardBtn.id = 'saveChoiceVerifyBtn';
    verifyTeachCardBtn.innerHTML = '<b>🎯 ตรวจสอบเทียบภาพ &amp; สอนระบบ</b><small>เปิดหน้าจอเทียบภาพซ้าย-ขวา แก้ไข ChordPro และสอน Vision AI จดจำ</small>';
    verifyTeachCardBtn.onclick = () => {
      close();
      if (chordDualViewInstance && typeof chordDualViewInstance.openVerifyModal === 'function') {
        chordDualViewInstance.openVerifyModal();
      }
    };

    choiceGrid.append(imgBtn, ocrBtn, verifyTeachCardBtn);

    const statusEl = mk('div', 'muted small');
    statusEl.id = 'saveOcrStatus';
    statusEl.hidden = true;

    const editorWrap = mk('div');
    editorWrap.id = 'saveOcrEditorWrap';
    editorWrap.hidden = true;
    editorWrap.style.marginTop = '10px';

    const metaRow = mk('div', 'row');
    metaRow.style.gap = '8px';
    metaRow.style.marginBottom = '8px';

    const titleInp = mk('input', 'grow');
    titleInp.id = 'saveOcrTitleInput';
    titleInp.placeholder = 'ชื่อเพลง';
    titleInp.value = song.title || '';

    const artistInp = mk('input', 'grow');
    artistInp.id = 'saveOcrArtistInput';
    artistInp.placeholder = 'ศิลปิน';
    artistInp.value = song.artist || '';

    const keyInp = mk('input');
    keyInp.id = 'saveOcrKeyInput';
    keyInp.style.width = '76px';
    keyInp.placeholder = 'คีย์';
    keyInp.value = song.original_key || song.key || '';

    metaRow.append(titleInp, artistInp, keyInp);

    const textLabel = mk('label', null, '✏️ ปรับแก้คอร์ดและเนื้อเพลงหลังสแกน (Text / ChordPro):');
    textLabel.style.display = 'block';
    textLabel.style.marginBottom = '6px';
    textLabel.style.fontSize = '0.86rem';

    const ta = mk('textarea', 'saveOcrTextarea');
    ta.id = 'saveOcrTextArea';
    ta.placeholder = 'คอร์ดและเนื้อร้องที่สแกนได้จะแสดงที่นี่ สามารถแก้ไขได้ทันที...';

    const keepImgLabel = mk('label');
    keepImgLabel.style.display = 'inline-flex';
    keepImgLabel.style.alignItems = 'center';
    keepImgLabel.style.gap = '6px';
    keepImgLabel.style.margin = '8px 0';
    keepImgLabel.style.fontSize = '0.84rem';
    const keepImgCb = mk('input');
    keepImgCb.type = 'checkbox';
    keepImgCb.id = 'saveOcrKeepImgCb';
    keepImgCb.checked = true;
    keepImgLabel.append(keepImgCb, document.createTextNode('เก็บภาพต้นฉบับแนบไว้ด้วย (สลับดูภาพ/ข้อความได้)'));

    const actionRow = mk('div', 'row');
    actionRow.style.gap = '8px';
    actionRow.style.marginTop = '8px';

    const saveTextBtn = btn('💾 บันทึก Text เข้าคลังเพลง', () => {
      const editedText = ta.value.trim();
      if (!editedText) {
        toast('กรุณากรอกหรือสแกนข้อความคอร์ดก่อนบันทึก', true);
        return;
      }
      const detectedKey = keyInp.value.trim() || detectKey(editedText) || song.original_key || song.key || '';
      const keptImages = keepImgCb.checked ? (song.images || []) : [];
      const chordProText = (window.MellowChordTextViewer && typeof window.MellowChordTextViewer.ensureChordProContent === 'function')
        ? window.MellowChordTextViewer.ensureChordProContent(editedText)
        : editedText;
      const srcDomain = song.source_domain || (window.MellowChordParser ? window.MellowChordParser.detectSourceDomain(song) : 'unknown');
      const updatedParsed = {
        ...(song.parsedChordSheet || {}),
        original_key: detectedKey || 'C',
        originalKey: detectedKey || 'C',
        chordpro_content: chordProText,
        chordPro: chordProText,
        monospaceText: editedText,
        alignedText: editedText,
        source_domain: srcDomain,
        is_verified: true,
        updatedAt: Date.now()
      };
      const entry = {
        id: song.id,
        title: titleInp.value.trim() || song.title || 'ไม่ระบุชื่อเพลง',
        artist: artistInp.value.trim(),
        key: detectedKey,
        original_key: detectedKey,
        chordpro_content: chordProText,
        source_domain: srcDomain,
        is_verified: true,
        text: editedText,
        images: keptImages,
        sections: song.sections || [],
        parsedChordSheet: updatedParsed,
        src: song.src || '',
        shift: shift || 0,
        savedAt: Date.now()
      };
      if (saveSongEntryToBook(entry, 'บันทึกคอร์ดแบบ Text เข้าคลังแล้ว ✔')) {
        if (current && current.song && current.song.id === entry.id) {
          openSong(entry, entry.shift || 0);
        }
        close();
      }
    }, 'primary grow');
    saveTextBtn.id = 'saveOcrConfirmBtn';

    const cancelBtn = btn('ยกเลิก', close, 'ghost');
    actionRow.append(saveTextBtn, cancelBtn);
    editorWrap.append(metaRow, textLabel, ta, keepImgLabel, actionRow);

    ocrBtn.onclick = async () => {
      statusEl.hidden = false;
      ocrBtn.disabled = true;
      try {
        let initialText = '';
        let detectedKey = song.original_key || song.key || '';

        const directSheet = song.parsedChordSheet;
        const cached = directSheet ||
          (window.MellowChordParser && typeof window.MellowChordParser.getCachedParsedChord === 'function'
            ? window.MellowChordParser.getCachedParsedChord(song)
            : null);
        const vcfgNow = (window.MellowChordParser && typeof window.MellowChordParser.getVisionConfig === 'function')
          ? window.MellowChordParser.getVisionConfig()
          : null;
        const hasVisionKeyNow = Boolean(vcfgNow && vcfgNow.provider !== 'ocr' && vcfgNow.apiKey && String(vcfgNow.apiKey).trim());
        const cachedIsStaleFallback = Boolean(
          cached && !cached.is_verified && (cached.isFallbackOcr || cached.source === 'fallback-ocr') && hasVisionKeyNow
        );

        if (!cachedIsStaleFallback && directSheet && directSheet.monospaceText && !directSheet.chordpro_content) {
          initialText = directSheet.monospaceText;
          detectedKey = directSheet.originalKey || detectedKey;
          statusEl.textContent = '✅ โหลดผลแกะคอร์ดจากแคชแล้ว — คุณสามารถปรับแก้ข้อความด้านล่างได้เลย';
        } else if (!cachedIsStaleFallback && cached && (cached.chordpro_content || cached.monospaceText)) {
          initialText = cached.chordpro_content || cached.monospaceText;
          detectedKey = cached.original_key || cached.originalKey || detectedKey;
          statusEl.textContent = '✅ โหลดผลแกะคอร์ดจากแคชแล้ว — คุณสามารถปรับแก้ข้อความด้านล่างได้เลย';
        } else if (window.MellowChordParser && typeof window.MellowChordParser.parseChordImage === 'function') {
          statusEl.textContent = '⏳ กำลังโหลดภาพและแกะเป็น ChordPro...';
          const blob = await getSongFirstImageBlob(song);
          const parsed = await window.MellowChordParser.parseChordImage(blob, {
            songId: song.id,
            song: song,
            title: song.title,
            onProgress: (msg, pct) => {
              const numPct = typeof pct === 'number' ? Math.round(pct) : 50;
              statusEl.textContent = `⏳ ${msg || 'กำลังแกะคอร์ด...'} ${numPct}%`;
            }
          });
          initialText = (parsed && (parsed.chordpro_content || parsed.monospaceText)) || '';
          detectedKey = (parsed && (parsed.original_key || parsed.originalKey)) || detectedKey;
          if (parsed) song.parsedChordSheet = parsed;
          statusEl.textContent = initialText
            ? '✅ แกะคอร์ดสำเร็จ! ตรวจสอบและปรับแก้ด้านล่างก่อนบันทึก'
            : '⚠️ ไม่พบข้อความชัดเจนจากภาพ — คุณสามารถพิมพ์หรือปรับแก้ในช่องด้านล่างได้ทันที';
        } else {
          statusEl.textContent = '⚠️ โมดูล OCR ไม่พร้อมใช้งาน — สามารถพิมพ์ข้อความคอร์ดด้านล่างได้เลย';
        }

        ta.value = initialText || song.chordpro_content || song.text || '';
        if (detectedKey && !keyInp.value) keyInp.value = detectedKey;
        editorWrap.hidden = false;
        ta.focus();
      } catch (err) {
        statusEl.textContent = '⚠️ สแกน OCR ไม่สำเร็จ (' + (err.message || err) + ') — คุณยังสามารถพิมพ์/วาง Text เพื่อบันทึกได้';
        ta.value = song.chordpro_content || song.text || '';
        editorWrap.hidden = false;
      } finally {
        ocrBtn.disabled = false;
      }
    };

    box.append(intro, choiceGrid, statusEl, editorWrap);
  });
}

$('#saveBtn').onclick = () => {
  if (!current || !current.song) return;
  const { song, shift } = current;
  const alreadySaved = loadBook().some(s => s.id === song.id);
  const hasImages = Array.isArray(song.images) && song.images.length > 0;
  const hasText = !!(song.text && song.text.trim());
  // For unsaved image-based chords (e.g. fetched from home search), show Image vs OCR Text pop-up
  if (!alreadySaved && hasImages && !hasText) {
    openSaveChordModeModal(song, shift);
    return;
  }
  saveCurrentSongDirect();
};

if ($('#saveOcrBtn')) {
  $('#saveOcrBtn').onclick = () => {
    if (!current || !current.song) return;
    openSaveChordModeModal(current.song, current.shift || 0);
  };
}

$('#deleteBtn').onclick = () => removeSong(current.song.id, current.song.title);
$('#editBtn').onclick = () => openEditor(current.song);

let _lbSetlistEl = null;
let _lbSetlistSearchQuery = '';
let _lbCurrentOpts = null;
let _lbImgTok = 0;
let _lbOwnedBlobUrl = '';

function revokeLightboxBlobUrl() {
  if (_lbOwnedBlobUrl) {
    try { URL.revokeObjectURL(_lbOwnedBlobUrl); } catch {}
    _lbOwnedBlobUrl = '';
  }
}

function setLightboxStatus(mode, message = '') {
  const statusEl = $('#lbStatus');
  const msgEl = $('#lbStatusMsg');
  const actionsEl = $('#lbStatusActions');
  const lbImg = $('#lbImg');
  if (!statusEl) return;
  if (mode === 'hidden') {
    statusEl.hidden = true;
    if (actionsEl) actionsEl.hidden = true;
    if (lbImg) lbImg.hidden = false;
    return;
  }
  statusEl.hidden = false;
  if (msgEl) {
    msgEl.textContent = message || (mode === 'error'
      ? 'ไม่สามารถโหลดภาพคอร์ดได้ในขณะนี้'
      : '⏳ กำลังโหลดภาพคอร์ด…');
  }
  if (actionsEl) actionsEl.hidden = mode !== 'error';
  if (lbImg) lbImg.hidden = mode === 'error';
}

function setLightboxImgSrc(url) {
  const lbImg = $('#lbImg');
  if (!lbImg) return;
  const rawUrl = String(url || '').trim();
  if (!rawUrl) {
    setLightboxStatus('loading', '⏳ กำลังเตรียมภาพคอร์ด…');
    return;
  }
  const tok = ++_lbImgTok;
  const cleanOrig = unwrapProxyImageUrl(rawUrl);
  lbImg.dataset.origSrc = cleanOrig || rawUrl;
  lbImg.dataset.fallbackStep = '0';
  lbImg.referrerPolicy = 'no-referrer';
  lbImg.hidden = false;

  const applySrc = (targetSrc, isOwnedBlob = false) => {
    if (tok !== _lbImgTok) {
      if (isOwnedBlob && targetSrc && targetSrc.startsWith('blob:')) {
        try { URL.revokeObjectURL(targetSrc); } catch {}
      }
      return;
    }
    revokeLightboxBlobUrl();
    if (isOwnedBlob) _lbOwnedBlobUrl = targetSrc;
    if (typeof targetSrc === 'string' && (targetSrc.includes('wsrv.nl') || targetSrc.includes('weserv.nl'))) {
      lbImg.crossOrigin = 'anonymous';
    } else {
      lbImg.removeAttribute('crossorigin');
    }
    lbImg.onload = () => {
      if (tok !== _lbImgTok) return;
      if (lbImg.naturalWidth === 0) {
        lbImg.onerror();
        return;
      }
      setLightboxStatus('hidden');
      if (/^https?:\/\//i.test(lbImg.src)) {
        cacheRemoteImageInDevice(lbImg.src).catch(() => {});
      }
    };
    lbImg.onerror = () => {
      if (tok !== _lbImgTok) return;
      const step = Number(lbImg.dataset.fallbackStep || '0');
      const base = lbImg.dataset.origSrc || lbImg.src || '';
      if (!/^https?:\/\//i.test(base)) {
        setLightboxStatus('error', 'ไม่สามารถเปิดภาพคอร์ดนี้ได้ (ไฟล์ภาพไม่สมบูรณ์หรือถูกลบ)');
        return;
      }
      if (step === 0) {
        lbImg.dataset.fallbackStep = '1';
        lbImg.crossOrigin = 'anonymous';
        lbImg.src = 'https://wsrv.nl/?url=' + encodeURIComponent(base) + '&output=webp&q=85&w=1400&we';
      } else if (step === 1) {
        lbImg.dataset.fallbackStep = '2';
        lbImg.crossOrigin = 'anonymous';
        lbImg.src = 'https://images.weserv.nl/?url=' + encodeURIComponent(base) + '&output=png&we';
      } else if (step === 2) {
        lbImg.dataset.fallbackStep = '3';
        lbImg.removeAttribute('crossorigin');
        lbImg.src = base + (base.includes('?') ? '&' : '?') + '_lb=' + Date.now();
      } else {
        setLightboxStatus('error', 'ไม่สามารถโหลดภาพคอร์ดได้ในขณะนี้ กรุณาลองใหม่หรือปิดโหมดเต็มจอ');
      }
    };
    lbImg.src = targetSrc;
    if (lbImg.complete && lbImg.naturalWidth > 0) {
      lbImg.onload();
    }
  };

  if (/^(?:blob:|data:)/i.test(rawUrl)) {
    setLightboxStatus('hidden');
    applySrc(rawUrl, false);
    return;
  }

  setLightboxStatus('loading', '⏳ กำลังโหลดภาพคอร์ด…');
  getCachedDeviceImageBlob(rawUrl).then(cached => {
    if (tok !== _lbImgTok) return;
    if (cached && cached.blob) {
      const bUrl = URL.createObjectURL(cached.blob);
      applySrc(bUrl, true);
      return;
    }
    const fallbackUrl = /^ct-img-(\d+)$/i.test(rawUrl)
      ? `https://chordtabs.in.th/img/nm/${rawUrl.match(/^ct-img-(\d+)$/i)[1]}.png`
      : rawUrl;
    if (/^https?:\/\//i.test(fallbackUrl)) {
      applySrc(fallbackUrl, false);
    } else {
      setLightboxStatus('error', 'ไม่พบไฟล์ภาพคอร์ดในเครื่อง');
    }
  }).catch(() => {
    if (tok !== _lbImgTok) return;
    if (/^https?:\/\//i.test(rawUrl)) applySrc(rawUrl, false);
    else setLightboxStatus('error', 'ไม่สามารถโหลดภาพคอร์ดได้');
  });
}

function matchesSetlistSongQuery(song, idx, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const num = String(idx + 1);
  const hay = [
    num,
    '#' + num,
    song && song.title ? song.title : '',
    song && song.artist ? song.artist : '',
    song && song.key ? song.key : '',
    song && song.original_key ? song.original_key : '',
    song && song.targetKey ? song.targetKey : '',
    song && song.singer ? song.singer : '',
    song && song.cue ? song.cue : ''
  ].join(' ').toLowerCase();
  return tokens.every(t => hay.includes(t));
}

function renderLightboxFloatingSetlist(opts) {
  const lb = $('#lightbox');
  if (!lb) return;
  const wasCollapsed = _lbSetlistEl ? _lbSetlistEl.classList.contains('is-collapsed') : false;
  const prevListEl = _lbSetlistEl ? _lbSetlistEl.querySelector('.lr-floating-setlist-list') : null;
  const savedScrollTop = prevListEl ? prevListEl.scrollTop : 0;
  let wasSearchFocused = false;
  let selStart = null;
  let selEnd = null;
  if (document.activeElement && document.activeElement.id === 'lbFloatSearchInput') {
    wasSearchFocused = true;
    try {
      selStart = document.activeElement.selectionStart;
      selEnd = document.activeElement.selectionEnd;
    } catch {}
  }
  if (_lbSetlistEl && _lbSetlistEl.parentNode) _lbSetlistEl.remove();
  _lbSetlistEl = null;
  _lbCurrentOpts = opts || null;
  if (!opts || !Array.isArray(opts.songs) || !opts.songs.length) return;

  const wrap = document.createElement('aside');
  wrap.className = 'lr-floating-setlist' + (wasCollapsed ? ' is-collapsed' : '');
  wrap.id = 'lbFloatingSetlist';
  wrap.setAttribute('aria-label', 'คิวเพลงแบบโปร่งแสง');

  const curIdx = Math.max(0, Math.min(opts.songs.length - 1, Number(opts.currentIndex) || 0));
  const head = document.createElement('div');
  head.className = 'lr-floating-setlist-head';
  const headTitle = document.createElement('span');
  headTitle.id = 'lbFloatHeadTitle';
  head.appendChild(headTitle);

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'small ghost';
  toggleBtn.style.cssText = 'padding:2px 6px;min-height:24px;font-size:0.72rem';
  toggleBtn.textContent = wasCollapsed ? '▴ คิวเพลง' : '▾ ซ่อน';
  toggleBtn.onclick = e => {
    e.stopPropagation();
    const collapsed = wrap.classList.toggle('is-collapsed');
    toggleBtn.textContent = collapsed ? '▴ คิวเพลง' : '▾ ซ่อน';
  };
  head.appendChild(toggleBtn);
  wrap.appendChild(head);

  const searchWrap = document.createElement('div');
  searchWrap.className = 'lr-list-search lr-floating-search';
  searchWrap.onclick = e => e.stopPropagation();
  const sIcon = document.createElement('span');
  sIcon.className = 'lr-list-search-icon';
  sIcon.setAttribute('aria-hidden', 'true');
  sIcon.textContent = '🔍';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.id = 'lbFloatSearchInput';
  searchInput.className = 'lr-list-search-input';
  searchInput.placeholder = 'ค้นหาเพลงในคิว...';
  searchInput.autocomplete = 'off';
  searchInput.autocapitalize = 'none';
  searchInput.setAttribute('aria-label', 'ค้นหาเพลงในคิว');
  searchInput.value = _lbSetlistSearchQuery;
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.id = 'lbFloatSearchClear';
  clearBtn.className = 'lr-list-search-clear';
  clearBtn.setAttribute('aria-label', 'ล้างคำค้นหา');
  clearBtn.textContent = '✕';
  clearBtn.hidden = !_lbSetlistSearchQuery;
  searchWrap.append(sIcon, searchInput, clearBtn);
  wrap.appendChild(searchWrap);

  const list = document.createElement('div');
  list.className = 'lr-floating-setlist-list';

  let activeBtnRef = null;
  const populateList = (qStr, resetScroll) => {
    list.replaceChildren();
    activeBtnRef = null;
    const trimmed = String(qStr || '').trim();
    let matchCount = 0;
    opts.songs.forEach((s, idx) => {
      if (trimmed && !matchesSetlistSongQuery(s, idx, trimmed)) return;
      matchCount++;
      const btnEl = document.createElement('button');
      btnEl.type = 'button';
      btnEl.className = 'lr-floating-song-btn' + (idx === curIdx ? ' active' : '');
      if (idx === curIdx) activeBtnRef = btnEl;
      btnEl.innerHTML = `<span class="lr-song-label">${idx + 1}. ${escapeHtml(s.title || 'ไม่ระบุชื่อ')}</span><small>${escapeHtml(s.key || '-')}</small>`;
      btnEl.onclick = async e => {
        e.stopPropagation();
        if (typeof opts.onSelectSong === 'function') {
          await opts.onSelectSong(idx);
        } else {
          opts.currentIndex = idx;
          renderLightboxFloatingSetlist(opts);
        }
      };
      list.appendChild(btnEl);
    });
    if (!matchCount && trimmed) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'lr-list-search-empty';
      emptyEl.textContent = `ไม่พบเพลง “${trimmed}”`;
      list.appendChild(emptyEl);
    }
    headTitle.textContent = trimmed
      ? `🎼 คิวเพลง (พบ ${matchCount}/${opts.songs.length})`
      : `🎼 คิวเพลง (${curIdx + 1}/${opts.songs.length})`;
    if (resetScroll) list.scrollTop = 0;
  };

  searchInput.oninput = () => {
    _lbSetlistSearchQuery = searchInput.value || '';
    clearBtn.hidden = !_lbSetlistSearchQuery;
    populateList(_lbSetlistSearchQuery, true);
  };
  searchInput.onclick = e => e.stopPropagation();
  searchInput.onkeydown = e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (searchInput.value) {
        searchInput.value = '';
        _lbSetlistSearchQuery = '';
        clearBtn.hidden = true;
        populateList('', true);
      } else {
        searchInput.blur();
      }
    }
  };
  clearBtn.onclick = e => {
    e.stopPropagation();
    searchInput.value = '';
    _lbSetlistSearchQuery = '';
    clearBtn.hidden = true;
    populateList('', true);
    searchInput.focus();
  };

  populateList(_lbSetlistSearchQuery, false);
  wrap.appendChild(list);
  lb.appendChild(wrap);
  _lbSetlistEl = wrap;

  if (wasSearchFocused) {
    try {
      searchInput.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
    } catch {}
  }

  if (savedScrollTop > 0) list.scrollTop = savedScrollTop;
  if (activeBtnRef && typeof activeBtnRef.scrollIntoView === 'function') {
    try { activeBtnRef.scrollIntoView({ block: 'nearest' }); } catch {}
  }
}

function isActiveLiveRoomLightbox() {
  return Boolean(_lbCurrentOpts && _lbCurrentOpts.isLiveRoom);
}

function isLiveRoomLightboxMode() {
  return document.body.dataset.view === 'live-room' || Boolean(_lbCurrentOpts && (_lbCurrentOpts.isLiveRoom || (Array.isArray(_lbCurrentOpts.songs) && _lbCurrentOpts.songs.length)));
}

function isSongLightboxOpen() {
  const lb = $('#lightbox');
  return Boolean(lb && !lb.hidden && !isLiveRoomLightboxMode());
}

function buildLiveRoomLightboxTabFragment(lrOpts) {
  const frag = document.createDocumentFragment();
  const tabs = Array.isArray(lrOpts && lrOpts.roomTabs) ? lrOpts.roomTabs : [];
  const activeId = lrOpts && lrOpts.activeTabId ? lrOpts.activeTabId : null;
  const isHostNow = Boolean(lrOpts && lrOpts.isHost);

  tabs.forEach((tab, idx) => {
    const isActive = tab.tabId === activeId;
    const tabEl = mk('div', 'songTab lr-room-tab' + (isActive ? ' active' : ''));
    tabEl.setAttribute('role', 'tab');
    tabEl.setAttribute('tabindex', isActive ? '0' : '-1');
    tabEl.setAttribute('aria-selected', isActive ? 'true' : 'false');
    tabEl.dataset.tabId = tab.tabId;
    tabEl.dataset.songId = tab.songId ? String(tab.songId) : '';

    const keyLabel = (lrOpts && typeof lrOpts.formatTabKey === 'function')
      ? lrOpts.formatTabKey(tab)
      : (tab.key || '');
    tabEl.title = `${idx + 1}. ${tab.title || ''}${tab.artist ? ' - ' + tab.artist : ''}${keyLabel ? ' [Key ' + keyLabel + ']' : ''}`;

    const dot = mk('span', 'songTabDot');
    const titleSpan = mk('span', 'songTabTitle', tab.title || 'ไม่มีชื่อเพลง');
    tabEl.append(dot, titleSpan);

    if (keyLabel) {
      tabEl.appendChild(mk('span', 'songTabKey', keyLabel));
    }

    if (isHostNow && tabs.length > 1 && typeof lrOpts.onCloseTab === 'function') {
      const closeBtn = mk('button', 'songTabClose', '✕');
      closeBtn.type = 'button';
      closeBtn.title = `ปิดแท็บ “${tab.title}”`;
      closeBtn.setAttribute('aria-label', `ปิดแท็บ ${tab.title}`);
      closeBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        lrOpts.onCloseTab(tab.tabId);
      };
      tabEl.appendChild(closeBtn);
    }

    tabEl.onclick = () => {
      if (typeof lrOpts.onSelectTab === 'function') lrOpts.onSelectTab(tab.tabId);
    };
    tabEl.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (typeof lrOpts.onSelectTab === 'function') lrOpts.onSelectTab(tab.tabId);
      }
    };

    frag.appendChild(tabEl);
  });

  return frag;
}

function renderLightboxControls() {
  const lb = $('#lightbox');
  const actionsEl = $('#lbSongActions');
  const tabBar = $('#lbTabBar');
  const tabList = $('#lbTabList');
  const lbAddBtn = $('#lbTabAddBtn');
  if (!lb) return;

  if (isActiveLiveRoomLightbox()) {
    const lrOpts = _lbCurrentOpts;
    const lrTabs = Array.isArray(lrOpts.roomTabs) ? lrOpts.roomTabs : [];
    if (actionsEl) {
      actionsEl.hidden = !(lrOpts.isHost && !lb.hidden);
    }
    if (!tabBar || !tabList) return;
    if (lbAddBtn) lbAddBtn.hidden = !lrOpts.isHost;

    const showLrTabs = !lb.hidden && lrTabs.length > 0;
    tabBar.hidden = !showLrTabs;
    if (!showLrTabs) {
      tabList.replaceChildren();
      return;
    }
    tabList.replaceChildren(buildLiveRoomLightboxTabFragment(lrOpts));
    const activeEl = tabList.querySelector('.songTab.active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      try {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      } catch {}
    }
    return;
  }

  const isLiveRoom = isLiveRoomLightboxMode();
  if (actionsEl) {
    actionsEl.hidden = isLiveRoom;
  }
  if (lbAddBtn) lbAddBtn.hidden = false;
  if (!tabBar || !tabList) return;

  const showTabs = !isLiveRoom && !lb.hidden && songTabs.length > 0;
  tabBar.hidden = !showTabs;
  if (!showTabs) {
    tabList.replaceChildren();
    return;
  }

  tabList.replaceChildren(buildSongTabFragment());
  const activeEl = tabList.querySelector('.songTab.active');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    try {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    } catch {}
  }
}

let _lbViewMode = 'image'; // 'image' | 'chord'
let _lbChordViewer = null;
let _lbChordViewerSongId = '';
let _lbChordViewerCpLen = -1;
let _lbActiveUrl = '';

function getLightboxContextTarget() {
  if (isActiveLiveRoomLightbox()) {
    return {
      isLiveRoom: true,
      song: _lbCurrentOpts.currentSong || null,
      shift: normShift(_lbCurrentOpts.keyShift || 0),
      accidentalMode: _lbCurrentOpts.accidentalMode || 'auto',
      canControl: Boolean(_lbCurrentOpts.canControl)
    };
  }
  return {
    isLiveRoom: false,
    song: current && current.song ? current.song : null,
    shift: normShift((current && current.shift) || 0),
    accidentalMode: 'auto',
    canControl: true
  };
}

function formatKeyLabelForSong(songObj, shiftVal, accMode = 'auto') {
  if (!songObj) return 'คีย์ -';
  const origKey = songObj.original_key || (songObj.parsedChordSheet && (songObj.parsedChordSheet.original_key || songObj.parsedChordSheet.originalKey)) || songObj.key || 'C';
  const sh = normShift(shiftVal || 0);
  const Viewer = window.MellowChordTextViewer;
  const nowKey = Viewer
    ? Viewer.getTransposedKey(origKey, sh, accMode || 'auto')
    : (transposeChord(origKey, sh, preferFlat(origKey, sh)) || origKey);
  const shiftTag = sh === 0 ? '' : (sh > 0 ? ' (+' + sh + ')' : ' (' + sh + ')');
  return 'คีย์ ' + nowKey + shiftTag;
}

function getFullscreenKeyLabel() {
  if (!current || !current.song) return 'คีย์ -';
  return formatKeyLabelForSong(current.song, current.shift || 0, 'auto');
}

function syncFullscreenChordControls() {
  const stageKeyText = getFullscreenKeyLabel();
  const isFocus = document.body.classList.contains('focus');
  const hasSong = !!(current && current.song);
  const hasImages = !!(hasSong && Array.isArray(current.song.images) && current.song.images.length > 0);
  const dualMode = (chordDualViewInstance && typeof chordDualViewInstance.getMode === 'function')
    ? chordDualViewInstance.getMode()
    : (hasImages ? 'image' : 'text');

  // 1) Stage Focus Mode top bar
  const stageToggle = $('#stageModeToggleBtn');
  const stageKeyCtrl = $('#stageKeyCtrl');
  const stageKeyBadge = $('#stageKeyBadge');
  if (stageToggle) {
    stageToggle.hidden = !(isFocus && hasSong && hasImages);
    stageToggle.textContent = dualMode === 'text' ? '🖼️ ดูรูปภาพ' : '🎸 ดูแบบคอร์ด';
  }
  if (stageKeyCtrl) {
    const showStageKey = isFocus && hasSong && (dualMode === 'text' || !hasImages);
    stageKeyCtrl.hidden = !showStageKey;
  }
  if (stageKeyBadge) stageKeyBadge.textContent = stageKeyText;

  // 2) Lightbox top bar (supports both solo Song View and synced Live Room!)
  const lb = $('#lightbox');
  const lbOpen = !!(lb && !lb.hidden);
  const lbTarget = getLightboxContextTarget();
  const lbHasSong = !!lbTarget.song;
  const lbKeyText = formatKeyLabelForSong(lbTarget.song, lbTarget.shift, lbTarget.accidentalMode);
  const lbToggle = $('#lbModeToggleBtn');
  const lbKeyCtrl = $('#lbKeyCtrl');
  const lbKeyBadge = $('#lbKeyBadge');
  if (lbToggle) {
    lbToggle.hidden = !(lbOpen && lbHasSong);
    lbToggle.textContent = _lbViewMode === 'chord' ? '🖼️ ดูรูปภาพ' : '🎸 ดูแบบคอร์ด';
  }
  if (lbKeyCtrl) {
    lbKeyCtrl.hidden = !(lbOpen && _lbViewMode === 'chord');
  }
  if ($('#lbKeyDown')) $('#lbKeyDown').disabled = !lbTarget.canControl || lbTarget.shift <= -12;
  if ($('#lbKeyReset')) $('#lbKeyReset').disabled = !lbTarget.canControl;
  if ($('#lbKeyUp')) $('#lbKeyUp').disabled = !lbTarget.canControl || lbTarget.shift >= 12;
  if (lbKeyBadge) lbKeyBadge.textContent = lbKeyText;
  if (lbOpen && _lbViewMode === 'chord' && _lbChordViewer && lbTarget.song) {
    const origKey = lbTarget.song.original_key || (lbTarget.song.parsedChordSheet && (lbTarget.song.parsedChordSheet.original_key || lbTarget.song.parsedChordSheet.originalKey)) || lbTarget.song.key || 'C';
    _lbChordViewer.update({
      semitones: lbTarget.shift,
      originalKey: origKey,
      accidentalMode: lbTarget.accidentalMode || 'auto'
    });
  }
}

async function setLightboxViewMode(mode) {
  const next = mode === 'chord' ? 'chord' : 'image';
  _lbViewMode = next;
  const lbImg = $('#lbImg');
  const lbChordMount = $('#lbChordMount');
  const lbZoom = $('#lbZoom');

  if (next === 'image') {
    if (lbChordMount) lbChordMount.hidden = true;
    if (lbImg) lbImg.hidden = false;
    if (lbZoom) lbZoom.hidden = false;
    syncFullscreenChordControls();
    return;
  }

  // Chord mode inside Lightbox
  setLightboxStatus('hidden');
  if (lbImg) lbImg.hidden = true;
  if (lbZoom) lbZoom.hidden = true;
  if (lbChordMount) {
    lbChordMount.hidden = false;
    lbChordMount.textContent = '';
  }
  syncFullscreenChordControls();

  const lbTarget = getLightboxContextTarget();
  const song = lbTarget.song;
  const Parser = window.MellowChordParser;
  const Viewer = window.MellowChordTextViewer;
  if (!song || !Viewer) {
    if (lbChordMount) lbChordMount.textContent = 'ยังไม่มีข้อมูลคอร์ดข้อความสำหรับเพลงนี้';
    return;
  }

  let cp = String(
    song.chordpro_content ||
    (song.parsedChordSheet && (song.parsedChordSheet.chordpro_content || song.parsedChordSheet.chordPro)) ||
    ''
  ).trim();
  if (!cp && Parser && typeof Parser.getCachedParsedChord === 'function') {
    const cached = Parser.getCachedParsedChord(song);
    if (cached && !cached.isFallbackOcr && (cached.chordpro_content || cached.chordPro)) {
      cp = String(cached.chordpro_content || cached.chordPro).trim();
    }
  }
  if (!cp && song.text && song.text.trim()) {
    cp = song.text.trim();
  }

  // In Live Room when Member is locked to Host and Host is still parsing image -> wait cleanly for Host sync
  if (!cp && lbTarget.isLiveRoom && !lbTarget.canControl) {
    _lbChordViewerSongId = String(song.id || '');
    _lbChordViewerCpLen = 0;
    if (lbChordMount) {
      lbChordMount.innerHTML = '<div style="padding:36px;text-align:center;color:#fcd34d;font-weight:700">⏳ Host เปิดโหมด Text — กำลังซิงก์เนื้อคอร์ดจากหน้าจอ Host อัตโนมัติ…</div>';
    }
    return;
  }

  // Auto-parse on demand if not yet parsed
  if (!cp && Parser && typeof Parser.parseChordImage === 'function') {
    const setLbParseMsg = (txt) => {
      if (lbChordMount) {
        lbChordMount.innerHTML = '<div style="padding:36px;text-align:center;color:#fcd34d;font-weight:700">' + escapeHtml(txt) + '</div>';
      }
    };
    setLbParseMsg('⚡ กำลังเตรียมรูปภาพสำหรับแกะคอร์ด…');
    try {
      const parsedRes = await parseSongChordTextForLiveRoom(
        song,
        (msg, pct) => setLbParseMsg('⚡ ' + (msg || 'กำลังแกะคอร์ด…') + (typeof pct === 'number' ? ' (' + Math.round(pct) + '%)' : '')),
        _lbActiveUrl
      );
      if (parsedRes && parsedRes.chordpro_content) {
        cp = parsedRes.chordpro_content;
        song.chordpro_content = cp;
        song.original_key = parsedRes.original_key || song.original_key || song.key || 'C';
        // If Host parsed inside Live Room Lightbox, push updated text to room members too
        if (lbTarget.isLiveRoom && _lbCurrentOpts && _lbCurrentOpts.isHost && liveRoomUIInstance && liveRoomServiceInstance) {
          const activeRm = liveRoomUIInstance.getActiveRoom();
          if (activeRm && Array.isArray(activeRm.setlist_snapshot)) {
            const sIdx = activeRm.setlist_snapshot.findIndex(s => s && s.id === song.id);
            if (sIdx >= 0) {
              activeRm.setlist_snapshot[sIdx] = {
                ...activeRm.setlist_snapshot[sIdx],
                chordpro_content: cp,
                original_key: song.original_key,
                key: song.original_key || activeRm.setlist_snapshot[sIdx].key || '',
                parsedChordSheet: parsedRes.parsedChordSheet || null
              };
              liveRoomServiceInstance.broadcastRoomSetlist(activeRm, activeRm.setlist_snapshot).catch(() => {});
            }
          }
        }
      }
    } catch (err) {
      if (lbChordMount) {
        lbChordMount.innerHTML = '<div style="padding:28px;text-align:center;color:#fca5a5">⚠️ แกะคอร์ดไม่สำเร็จ: ' + escapeHtml((err && err.message) || String(err)) + '</div>';
      }
      return;
    }
  }

  if (!cp) {
    _lbChordViewerSongId = String(song.id || '');
    _lbChordViewerCpLen = 0;
    if (lbChordMount) lbChordMount.innerHTML = '<div style="padding:28px;text-align:center;color:#9898a6">ยังไม่มีคอร์ดข้อความสำหรับเพลงนี้</div>';
    return;
  }

  if (_lbChordViewer && typeof _lbChordViewer.destroy === 'function') {
    _lbChordViewer.destroy();
    _lbChordViewer = null;
  }
  const origKey = song.original_key || (song.parsedChordSheet && (song.parsedChordSheet.original_key || song.parsedChordSheet.originalKey)) || song.key || 'C';
  _lbChordViewerSongId = String(song.id || '');
  _lbChordViewerCpLen = cp.length;
  _lbChordViewer = Viewer.createChordTextViewer({
    chordPro: cp,
    originalKey: origKey,
    semitones: lbTarget.shift,
    accidentalMode: lbTarget.accidentalMode || 'auto',
    showControls: false,
    card: false,
    onChordClick: (ch) => { if (typeof showChordPopup === 'function') showChordPopup(ch); }
  });
  _lbChordViewer.mount(lbChordMount);
  syncFullscreenChordControls();
}

function closeLightbox() {
  _lbImgTok++;
  revokeLightboxBlobUrl();
  _lbViewMode = 'image';
  _lbActiveUrl = '';
  _lbChordViewerSongId = '';
  _lbChordViewerCpLen = -1;
  if (_lbChordViewer && typeof _lbChordViewer.destroy === 'function') {
    _lbChordViewer.destroy();
    _lbChordViewer = null;
  }
  if ($('#lbChordMount')) $('#lbChordMount').hidden = true;
  if ($('#lbImg')) $('#lbImg').hidden = false;
  if ($('#lbZoom')) $('#lbZoom').hidden = false;
  const lb = $('#lightbox');
  if (lb) lb.hidden = true;
  setLightboxStatus('hidden');
  if (_lbSetlistEl && _lbSetlistEl.parentNode) _lbSetlistEl.remove();
  _lbSetlistEl = null;
  _lbCurrentOpts = null;
  _lbSetlistSearchQuery = '';
  renderLightboxControls();
  syncFullscreenChordControls();
}

function openLightbox(url, opts = null) {
  const cleanUrl = String(url || '').trim();
  const startInChord = Boolean(opts && opts.mode === 'chord');
  if (!cleanUrl && !startInChord) {
    toast('ยังไม่มีภาพคอร์ดสำหรับขยายเต็มจอ', true);
    return;
  }
  _lbActiveUrl = cleanUrl;
  _lbViewMode = startInChord ? 'chord' : 'image';
  $('#lbBody').classList.remove('zoom');
  $('#lightbox').hidden = false;
  if (cleanUrl && !startInChord) {
    setLightboxImgSrc(cleanUrl);
  } else if (cleanUrl && !cleanUrl.startsWith('data:image/gif;base64,R0lGODlhAQAB')) {
    setLightboxImgSrc(cleanUrl);
  } else {
    setLightboxStatus('hidden');
  }
  renderLightboxFloatingSetlist(opts);
  renderLightboxControls();
  setLightboxViewMode(_lbViewMode);
}

$('#lbClose').onclick = closeLightbox;
if ($('#lbStatusCloseBtn')) $('#lbStatusCloseBtn').onclick = closeLightbox;
if ($('#lbRetryBtn')) {
  $('#lbRetryBtn').onclick = () => {
    const lbImg = $('#lbImg');
    const retryUrl = lbImg && (lbImg.dataset.origSrc || lbImg.src);
    if (retryUrl) setLightboxImgSrc(retryUrl);
    else closeLightbox();
  };
}
$('#lbZoom').onclick = () => $('#lbBody').classList.toggle('zoom');
if ($('#lbModeToggleBtn')) {
  $('#lbModeToggleBtn').onclick = () => {
    const nextLbMode = _lbViewMode === 'chord' ? 'image' : 'chord';
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onToggleMode === 'function') {
      _lbCurrentOpts.onToggleMode(nextLbMode);
      return;
    }
    setLightboxViewMode(nextLbMode);
  };
}
if ($('#lbKeyDown')) {
  $('#lbKeyDown').onclick = () => {
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onChangeShift === 'function') {
      _lbCurrentOpts.onChangeShift(-1, false);
      return;
    }
    if (current) setShift(current.shift - 1);
  };
}
if ($('#lbKeyReset')) {
  $('#lbKeyReset').onclick = () => {
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onChangeShift === 'function') {
      _lbCurrentOpts.onChangeShift(0, true);
      return;
    }
    if (current) setShift(0);
  };
}
if ($('#lbKeyUp')) {
  $('#lbKeyUp').onclick = () => {
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onChangeShift === 'function') {
      _lbCurrentOpts.onChangeShift(1, false);
      return;
    }
    if (current) setShift(current.shift + 1);
  };
}
if ($('#lbSearchBtn')) {
  $('#lbSearchBtn').onclick = () => {
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onQuickSearch === 'function') {
      _lbCurrentOpts.onQuickSearch();
      return;
    }
    openQuickSongSwitcherModal('', { overLightbox: true });
  };
}
if ($('#lbNewTabBtn')) {
  $('#lbNewTabBtn').onclick = () => {
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onAddTab === 'function') {
      _lbCurrentOpts.onAddTab();
      return;
    }
    openQuickSongSwitcherModal('', { openInNewTab: true, overLightbox: true });
  };
}
if ($('#lbTabAddBtn')) {
  $('#lbTabAddBtn').onclick = () => {
    if (isActiveLiveRoomLightbox() && typeof _lbCurrentOpts.onAddTab === 'function') {
      _lbCurrentOpts.onAddTab();
      return;
    }
    openQuickSongSwitcherModal('', { openInNewTab: true, overLightbox: true });
  };
}

if ($('#stageModeToggleBtn')) {
  $('#stageModeToggleBtn').onclick = () => {
    if (!chordDualViewInstance || typeof chordDualViewInstance.setMode !== 'function') return;
    const curMode = typeof chordDualViewInstance.getMode === 'function' ? chordDualViewInstance.getMode() : 'image';
    chordDualViewInstance.setMode(curMode === 'text' ? 'image' : 'text');
    syncFullscreenChordControls();
  };
}
if ($('#stageKeyDown')) $('#stageKeyDown').onclick = () => { if (current) setShift(current.shift - 1); };
if ($('#stageKeyReset')) $('#stageKeyReset').onclick = () => { if (current) setShift(0); };
if ($('#stageKeyUp')) $('#stageKeyUp').onclick = () => { if (current) setShift(current.shift + 1); };

/* -------------------- Sequential 1-by-1 Batch Parse All Songs -------------------- */
let _batchState = {
  running: false,
  paused: false,
  stopRequested: false,
  dockDismissed: false,
  total: 0,
  done: 0,
  ok: 0,
  fail: 0,
  currentTitle: '',
  currentArtist: '',
  currentStep: '',
  currentPct: 0,
  lastError: ''
};

function renderBatchFloatingDock() {
  const dock = $('#batchFloatingDock');
  if (!dock) return;

  if ((!_batchState.running && _batchState.total === 0) || _batchState.dockDismissed) {
    dock.hidden = true;
    return;
  }

  dock.hidden = false;

  const subFrac = _batchState.running ? Math.max(0, Math.min(1, (_batchState.currentPct || 0) / 100)) : 0;
  const rawPct = _batchState.total > 0 ? Math.round(((_batchState.done + subFrac) / _batchState.total) * 100) : 0;
  const overallPct = _batchState.running ? Math.max(2, Math.min(99, rawPct)) : Math.min(100, rawPct);
  const songPct = _batchState.running ? Math.max(0, Math.min(100, Math.round(_batchState.currentPct || 0))) : 100;
  const remaining = Math.max(0, _batchState.total - _batchState.done);

  const pulseCls = 'batchDockPulse' + (_batchState.running ? (_batchState.paused ? ' is-paused' : '') : ' is-done');
  const songIdx = Math.min(_batchState.done + 1, _batchState.total);
  const artistSuffix = _batchState.currentArtist ? (' — ' + escapeHtml(_batchState.currentArtist)) : '';

  const titleHtml = _batchState.running
    ? (_batchState.paused
        ? ('⏸ พักการแกะคอร์ด (' + _batchState.done + '/' + _batchState.total + ')')
        : ('เพลงที่ ' + songIdx + '/' + _batchState.total + ': ' + escapeHtml(_batchState.currentTitle || 'กำลังเตรียม…') + artistSuffix))
    : (_batchState.stopRequested
        ? ('⏹ หยุดการแกะคอร์ดแล้ว (' + _batchState.done + '/' + _batchState.total + ')')
        : ('✅ แกะคอร์ดเสร็จครบ ' + _batchState.ok + '/' + _batchState.total + ' เพลงแล้ว'));

  const stepLabel = _batchState.running
    ? (_batchState.paused
        ? '⏸ กด "ทำต่อ" เพื่อรันต่อจากเพลงนี้'
        : ('⚙️ ขั้นตอน: ' + escapeHtml(_batchState.currentStep || 'กำลังประมวลผล…')))
    : '💾 บันทึกคอร์ดทั้งหมดลงฐานข้อมูลเรียบร้อยแล้ว';

  const errHtml = _batchState.lastError
    ? ('<div style="font-size:0.76rem;color:#fca5a5;margin-top:2px;word-break:break-word">⚠️ ล่าสุด: ' + escapeHtml(_batchState.lastError) + '</div>')
    : '';

  dock.innerHTML =
    '<div class="batchDockHeader">' +
      '<div class="batchDockTitle">' +
        '<span class="' + pulseCls + '"></span>' +
        '<span>' + titleHtml + '</span>' +
        '<span style="color:#fde047;font-family:ui-monospace,monospace;font-size:0.82rem;margin-left:4px">(' + overallPct + '%)</span>' +
      '</div>' +
      '<div class="row" style="gap:6px;flex-shrink:0">' +
        (_batchState.running
          ? '<button type="button" id="dockPauseBtn" class="small secondary">' + (_batchState.paused ? '▶ ทำต่อ' : '⏸ พัก') + '</button>' +
            '<button type="button" id="dockStopBtn" class="small ghost">⏹ หยุด</button>'
          : '<button type="button" id="dockCloseBtn" class="small ghost">✕ ปิด</button>') +
      '</div>' +
    '</div>' +
    '<div class="batchDockStep">' +
      '<span>' + stepLabel + '</span>' +
      '<span style="font-family:ui-monospace,monospace;font-weight:700">' + (_batchState.running ? (songPct + '%') : '100%') + '</span>' +
    '</div>' +
    '<div class="batchDockGaugeWrap">' +
      '<div class="batchDockGaugeTrack" title="ความคืบหน้าทั้งหมด ' + overallPct + '%"><div class="batchDockGaugeFill" style="width:' + overallPct + '%"></div></div>' +
      '<div class="batchDockSubTrack" title="ความคืบหน้าเพลงปัจจุบัน ' + songPct + '%"><div class="batchDockSubFill" style="width:' + songPct + '%"></div></div>' +
    '</div>' +
    '<div class="batchDockMeta">' +
      '<span>✅ สำเร็จ ' + _batchState.ok + ' • ❌ พลาด ' + _batchState.fail + ' • ⏳ เหลือ ' + remaining + ' เพลง</span>' +
      '<span>' + _batchState.done + '/' + _batchState.total + ' เพลง</span>' +
    '</div>' +
    errHtml;

  if ($('#dockPauseBtn')) {
    $('#dockPauseBtn').onclick = () => {
      _batchState.paused = !_batchState.paused;
      renderBatchParseBar(false);
    };
  }
  if ($('#dockStopBtn')) {
    $('#dockStopBtn').onclick = () => {
      _batchState.stopRequested = true;
      _batchState.paused = false;
      renderBatchParseBar(false);
    };
  }
  if ($('#dockCloseBtn')) {
    $('#dockCloseBtn').onclick = () => {
      _batchState.dockDismissed = true;
      dock.hidden = true;
    };
  }
}

function renderBatchParseBar(showControlsOnly) {
  const bar = $('#batchParseBar');
  if (!bar) {
    renderBatchFloatingDock();
    return;
  }
  const book = loadBook();
  const withImg = book.filter(s => Array.isArray(s.images) && s.images.length > 0);
  const missing = withImg.filter(s => !(s.chordpro_content && String(s.chordpro_content).trim().length > 20));
  const doneCount = withImg.length - missing.length;
  const basePct = withImg.length > 0 ? Math.round((doneCount / withImg.length) * 100) : 0;

  bar.hidden = false;
  if (!_batchState.running && showControlsOnly) {
    bar.innerHTML =
      '<div class="batchParseTop">' +
        '<span>⚡ <b>ทยอยแกะคอร์ดทีละ 1 เพลง</b> (แกะแล้ว ' + doneCount + '/' + withImg.length + ' เพลง • ' + basePct + '%, เหลือ ' + missing.length + ' เพลง)</span>' +
        '<div class="row" style="gap:6px;flex-wrap:wrap">' +
          '<button type="button" id="batchStartMissingBtn" class="small primary"' + (missing.length ? '' : ' disabled') + '>▶ แกะเพลงที่เหลือ (' + missing.length + ')</button>' +
          '<button type="button" id="batchStartAllBtn" class="small secondary"' + (withImg.length ? '' : ' disabled') + '>🔄 แกะใหม่ทั้งหมด (' + withImg.length + ')</button>' +
          '<button type="button" id="batchCloseBtn" class="small ghost">✕ ปิด</button>' +
        '</div>' +
      '</div>' +
      '<div class="batchParseProgress"><div class="batchParseFill" style="width:' + basePct + '%"></div></div>';
    if ($('#batchStartMissingBtn')) $('#batchStartMissingBtn').onclick = () => runSequentialBatchParse(false);
    if ($('#batchStartAllBtn')) $('#batchStartAllBtn').onclick = () => runSequentialBatchParse(true);
    if ($('#batchCloseBtn')) $('#batchCloseBtn').onclick = () => { bar.hidden = true; };
    return;
  }

  const subFrac = _batchState.running ? Math.max(0, Math.min(1, (_batchState.currentPct || 0) / 100)) : 0;
  const rawPct = _batchState.total > 0 ? Math.round(((_batchState.done + subFrac) / _batchState.total) * 100) : 0;
  const pct = _batchState.running ? Math.max(3, Math.min(99, rawPct)) : Math.min(100, rawPct);

  const stepDetail = _batchState.currentStep
    ? (' — ' + escapeHtml(_batchState.currentStep) + (_batchState.currentPct ? ' (' + _batchState.currentPct + '%)' : ''))
    : '';
  const statsDetail = ' • สำเร็จ ' + _batchState.ok + (_batchState.fail ? ' • พลาด ' + _batchState.fail : '');
  const errDetail = _batchState.lastError ? ('<div style="font-size:0.78rem;color:#fca5a5;margin-top:2px">ล่าสุด: ' + escapeHtml(_batchState.lastError) + '</div>') : '';

  const statusText = _batchState.running
    ? (_batchState.paused
        ? ('⏸ หยุดชั่วคราว (' + _batchState.done + '/' + _batchState.total + ')' + statsDetail)
        : ('⚡ เพลงที่ ' + Math.min(_batchState.done + 1, _batchState.total) + '/' + _batchState.total + ': <b>' + escapeHtml(_batchState.currentTitle) + '</b>' + stepDetail + statsDetail))
    : ('✅ ทยอยแกะเสร็จแล้ว ' + _batchState.ok + '/' + _batchState.total + ' เพลง (พลาด ' + _batchState.fail + ') — บันทึกลงฐานข้อมูลแล้ว');

  bar.innerHTML =
    '<div class="batchParseTop">' +
      '<span>' + statusText + '</span>' +
      '<div class="row" style="gap:6px">' +
        (_batchState.running
          ? '<button type="button" id="batchPauseBtn" class="small secondary">' + (_batchState.paused ? '▶ ทำต่อ' : '⏸ พักไว้ก่อน') + '</button>' +
            '<button type="button" id="batchStopBtn" class="small ghost">⏹ หยุด</button>'
          : '<button type="button" id="batchCloseBtn" class="small ghost">✕ ปิด</button>') +
      '</div>' +
    '</div>' +
    errDetail +
    '<div class="batchParseProgress"><div class="batchParseFill" style="width:' + pct + '%"></div></div>';

  if ($('#batchPauseBtn')) {
    $('#batchPauseBtn').onclick = () => {
      _batchState.paused = !_batchState.paused;
      renderBatchParseBar(false);
    };
  }
  if ($('#batchStopBtn')) {
    $('#batchStopBtn').onclick = () => {
      _batchState.stopRequested = true;
      _batchState.paused = false;
      renderBatchParseBar(false);
    };
  }
  if ($('#batchCloseBtn')) {
    $('#batchCloseBtn').onclick = () => { bar.hidden = true; };
  }

  renderBatchFloatingDock();
}

async function resolveSongFirstImageForBatch(song, overrideUrl) {
  const first = overrideUrl || (song && Array.isArray(song.images) && song.images[0]) || '';
  if (!first) return null;

  // 1) Direct URL / Data URL / Blob URL -> use app's CORS-safe fetchImageBlobForOcr
  if (typeof first === 'string' && /^(https?:|data:|blob:)/i.test(first)) {
    if (typeof fetchImageBlobForOcr === 'function') {
      try {
        const b = await fetchImageBlobForOcr(first);
        if (b instanceof Blob) return b;
      } catch {}
    }
    return first;
  }

  // 2) IndexedDB / Supabase Storage image key (e.g. ct-img-5010) -> real getImg()
  if (typeof getImg === 'function') {
    try {
      const localBlob = await getImg(first);
      if (localBlob instanceof Blob) return localBlob;
    } catch {}
  }

  // 3) Fallback: if song.src is a chordtabs numeric page, try direct chordtabs PNG via CORS-safe fetcher
  const ctMatch = String((song && song.src) || first).match(/(?:chordtabs\.in\.th\/|ct-img-)(\d+)/i);
  if (ctMatch && typeof fetchImageBlobForOcr === 'function') {
    try {
      const b = await fetchImageBlobForOcr('https://chordtabs.in.th/img/nm/' + ctMatch[1] + '.png');
      if (b instanceof Blob) return b;
    } catch {}
  }

  return null;
}

async function runSequentialBatchParse(reparseAll) {
  const Parser = window.MellowChordParser;
  if (!Parser || typeof Parser.parseChordImage !== 'function') {
    toast('ระบบแกะคอร์ดยังไม่พร้อมใช้งาน', true);
    return;
  }
  if (_batchState.running) return;

  const book = loadBook();
  const queue = book.filter(s => {
    if (!Array.isArray(s.images) || !s.images.length) return false;
    if (reparseAll) return true;
    return !(s.chordpro_content && String(s.chordpro_content).trim().length > 20);
  });

  if (!queue.length) {
    toast('ไม่มีเพลงที่ต้องแกะคอร์ดแล้วครับ ✔');
    renderBatchParseBar(true);
    return;
  }

  _batchState = {
    running: true,
    paused: false,
    stopRequested: false,
    dockDismissed: false,
    total: queue.length,
    done: 0,
    ok: 0,
    fail: 0,
    currentTitle: queue[0].title || queue[0].id || '',
    currentArtist: queue[0].artist || '',
    currentStep: 'กำลังเริ่มต้นคิวแกะคอร์ด…',
    currentPct: 5,
    lastError: ''
  };
  renderBatchParseBar(false);

  for (let i = 0; i < queue.length; i++) {
    while (_batchState.paused && !_batchState.stopRequested) {
      await new Promise(r => setTimeout(r, 400));
    }
    if (_batchState.stopRequested) break;

    const song = queue[i];
    _batchState.currentTitle = song.title || song.id;
    _batchState.currentArtist = song.artist || '';
    _batchState.currentStep = 'กำลังโหลดรูปคอร์ด…';
    _batchState.currentPct = 5;
    renderBatchParseBar(false);

    try {
      const imgBlob = await resolveSongFirstImageForBatch(song);
      if (!imgBlob) {
        _batchState.fail++;
        _batchState.lastError = (song.title || song.id) + ': ไม่พบไฟล์ภาพคอร์ด';
        _batchState.done++;
        _batchState.currentPct = 0;
        renderBatchParseBar(false);
        continue;
      }

      const parsed = await Parser.parseChordImage(imgBlob, {
        songId: song.id,
        song,
        fetchImageBlob: typeof fetchImageBlobForOcr === 'function' ? fetchImageBlobForOcr : undefined,
        onProgress: (msg, pct) => {
          _batchState.currentStep = msg || 'กำลังแกะคอร์ด…';
          if (typeof pct === 'number' && !isNaN(pct)) {
            _batchState.currentPct = Math.max(5, Math.min(99, Math.round(pct)));
          }
          renderBatchParseBar(false);
        }
      });

      const cp = parsed && String(parsed.chordpro_content || parsed.chordPro || '').trim();
      if (cp) {
        const origKey = parsed.original_key || parsed.originalKey || song.original_key || song.key || 'C';
        const srcDomain = parsed.source_domain || parsed.sourceDomain || song.source_domain || 'chordtabs';
        Parser.saveParsedChord(song, parsed);

        const latestBook = loadBook();
        const bIdx = latestBook.findIndex(b => b.id === song.id);
        if (bIdx >= 0) {
          latestBook[bIdx] = {
            ...latestBook[bIdx],
            chordpro_content: cp,
            original_key: origKey,
            key: origKey || latestBook[bIdx].key || '',
            source_domain: srcDomain,
            parsedChordSheet: parsed
          };
          saveBook(latestBook);
        }
        if (current && current.song && current.song.id === song.id) {
          current.song.chordpro_content = cp;
          current.song.original_key = origKey;
          current.song.parsedChordSheet = parsed;
        }
        // Non-blocking cloud sync so the next song starts smoothly
        if (cloudOn()) {
          syncAll().catch(() => {});
        }
        _batchState.ok++;
        _batchState.lastError = '';
      } else {
        _batchState.fail++;
        _batchState.lastError = (song.title || song.id) + ': แกะไม่ได้ข้อความคอร์ด';
      }
    } catch (err) {
      console.warn('[BatchParse] failed on', song.title, err);
      _batchState.fail++;
      _batchState.lastError = (song.title || song.id) + ': ' + ((err && err.message) ? err.message.slice(0, 90) : 'เกิดข้อผิดพลาด');
    }

    _batchState.done++;
    _batchState.currentPct = 0;
    _batchState.currentStep = '';
    renderBatchParseBar(false);

    // Gentle cooldown between songs to protect API rate limits
    if (i + 1 < queue.length && !_batchState.stopRequested) {
      await new Promise(r => setTimeout(r, 900));
    }
  }

  _batchState.running = false;
  renderSongbook();
  renderBatchParseBar(false);
  toast('✅ ทยอยแกะคอร์ดเสร็จสิ้น ' + _batchState.ok + '/' + _batchState.total + ' เพลง (บันทึกลงฐานข้อมูลแล้ว)');
}

if ($('#batchParseAllBtn')) {
  $('#batchParseAllBtn').onclick = () => {
    const bar = $('#batchParseBar');
    if (bar && !bar.hidden && !_batchState.running) {
      bar.hidden = true;
    } else {
      renderBatchParseBar(!_batchState.running);
    }
  };
}

let fs = LS.get(FSK, 1.65);
const applyFs = () => document.documentElement.style.setProperty('--fs', fs + 'rem');
const bumpFs = d => {
  fs = Math.min(3.5, Math.max(0.95, +(fs + d).toFixed(2)));
  applyFs();
  LS.set(FSK, fs);
};
$('#fontUp').onclick = () => bumpFs(0.15);
$('#fontDown').onclick = () => bumpFs(-0.15);
applyFs();

function setFocus(on) {
  document.body.classList.toggle('focus', on);
  $('#exitFocus').hidden = !on;
  if ($('#stageQuickSearchBtn')) $('#stageQuickSearchBtn').hidden = !on;
  if ($('#stageNewTabBtn')) $('#stageNewTabBtn').hidden = !on;
  syncFullscreenChordControls();
  if (on) {
    scrollTo(0, 0);
    requestWakeLock();
    if (typeof renderSongTabBar === 'function') renderSongTabBar();
  } else {
    requestAnimationFrame(() => {
      if (typeof setHH === 'function') setHH();
    });
  }
}
$('#focusBtn').onclick = () => setFocus(true);
$('#exitFocus').onclick = () => setFocus(false);

const SPEEDS = [['1x (ช้า)', 18, '1x'], ['2x (กลาง)', 32, '2x'], ['3x (เร็ว)', 55, '3x'], ['4x (ไว)', 85, '4x']];
let spIdx = 1, scrolling = false, lastT = 0, acc = 0, scrollRafId = null;
$('#speedBtn').textContent = SPEEDS[spIdx][2];

function tick(t) {
  if (!scrolling) return;
  const dt = Math.min(100, Math.max(0, t - lastT));
  acc += SPEEDS[spIdx][1] * dt / 1000;
  lastT = t;
  const px = Math.floor(acc);
  if (px >= 1) {
    window.scrollBy({ top: px, left: 0, behavior: 'instant' });
    acc -= px;
  }
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) {
    setScroll(false);
    return;
  }
  scrollRafId = requestAnimationFrame(tick);
}

function setScroll(on) {
  if (scrollRafId !== null) {
    cancelAnimationFrame(scrollRafId);
    scrollRafId = null;
  }
  scrolling = on;
  $('#scrollBtn').textContent = on ? '⏸ หยุด' : '⏬ เลื่อน';
  if (on) {
    lastT = performance.now();
    acc = 0;
    scrollRafId = requestAnimationFrame(tick);
  }
}
$('#scrollBtn').onclick = () => setScroll(!scrolling);
$('#speedBtn').onclick = () => {
  spIdx = (spIdx + 1) % SPEEDS.length;
  $('#speedBtn').textContent = SPEEDS[spIdx][2];
  toast(`ความเร็วเลื่อนอัตโนมัติ: ${SPEEDS[spIdx][0]}`);
};

['touchstart', 'wheel'].forEach(ev =>
  addEventListener(
    ev,
    e => {
      if (scrolling && !(e.target.closest && e.target.closest('.dock'))) setScroll(false);
    },
    { passive: true }
  )
);

addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const overLbModals = Array.from(document.querySelectorAll('.modal.is-over-lightbox'));
    if (overLbModals.length) {
      e.preventDefault();
      overLbModals[overLbModals.length - 1].remove();
      return;
    }
    if ($('#lightbox') && !$('#lightbox').hidden) {
      e.preventDefault();
      closeLightbox();
      return;
    }
    const openModals = Array.from(document.querySelectorAll('.modal'));
    if (openModals.length) {
      const topModal = openModals[openModals.length - 1];
      const closeBtn = topModal.querySelector('.mclose');
      const isLockedGate = topModal.id === 'pendingGate' || (topModal.id === 'requiredLoginModal' && closeBtn && closeBtn.hidden);
      if (!isLockedGate) {
        e.preventDefault();
        topModal.remove();
        return;
      }
    }
  }
  const activeEl = document.activeElement;
  if (activeEl && (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) || activeEl.isContentEditable)) return;
  if (document.querySelector('.modal, #cvmOverlay, .midi-modal-backdrop, .sp-root.is-open, #pendingGate')) return;
  if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
    e.preventDefault();
    openQuickSongSwitcherModal();
    return;
  }
  if (e.altKey && e.key.toLowerCase() === 't') {
    e.preventDefault();
    openQuickSongSwitcherModal('', { openInNewTab: true });
    return;
  }
  if (e.altKey && e.key === '[') {
    e.preventDefault();
    if (document.body.dataset.view === 'live-room' && liveRoomUIInstance && liveRoomUIInstance.isInActiveRoom()) {
      liveRoomUIInstance.switchRoomTabByDelta(-1);
      return;
    }
    switchSongTabByDelta(-1);
    return;
  }
  if (e.altKey && e.key === ']') {
    e.preventDefault();
    if (document.body.dataset.view === 'live-room' && liveRoomUIInstance && liveRoomUIInstance.isInActiveRoom()) {
      liveRoomUIInstance.switchRoomTabByDelta(1);
      return;
    }
    switchSongTabByDelta(1);
    return;
  }
  if (document.body.dataset.view !== 'song') return;
  if (e.code === 'Space') {
    e.preventDefault();
    setScroll(!scrolling);
  } else if (e.code === 'ArrowRight' && activeSetlistContext) {
    $('#nextSongBtn').click();
  } else if (e.code === 'ArrowLeft' && activeSetlistContext) {
    $('#prevSongBtn').click();
  }
});

/* ==============================================================================
 * 11) เพิ่ม / แก้ไขเพลง, ดูตัวอย่างคอร์ดสด (Live Preview), จัดท่อนเพลง & OCR
 * ============================================================================== */
let editingId = null, edImgs = [], edRemoved = [], edSections = [];

function switchEditorMode(mode) {
  $('#tabEditBtn').classList.toggle('active', mode === 'edit');
  if ($('#tabSectionsBtn')) $('#tabSectionsBtn').classList.toggle('active', mode === 'sections');
  $('#tabPreviewBtn').classList.toggle('active', mode === 'preview');

  $('#fText').hidden = mode !== 'edit';
  if ($('#sectionEditorBox')) $('#sectionEditorBox').hidden = mode !== 'sections';
  $('#livePreviewBox').hidden = mode !== 'preview';

  if (mode === 'sections') {
    if (!edSections.length) {
      edSections = autoExtractSectionsFromText($('#fText').value.trim());
    }
    renderSectionEditorList(edSections);
  } else if (mode === 'preview') {
    const text = $('#fText').value.trim();
    const key = detectKey(text) || $('#fKey').value.trim();
    if (text) {
      renderSheet($('#livePreviewBox'), text, 0, preferFlat(key, 0));
    } else {
      $('#livePreviewBox').innerHTML = `<div class="muted" style="text-align:center; padding:40px 10px">ยังไม่มีข้อความคอร์ด — พิมพ์หรือวางคอร์ดในแท็บแก้ไขข้อความ</div>`;
    }
  }
}

function renderSectionEditorList(sections) {
  const list = $('#sectionCardList');
  if (!list) return;
  list.replaceChildren();

  if (!sections.length) {
    list.innerHTML = `<div class="muted small" style="text-align:center; padding:15px">ยังไม่มีท่อนเพลง — กดปุ่ม “เพิ่มท่อนด่วน” ด้านบน หรือ “✨ สกัดท่อนจากเนื้อเพลง”</div>`;
    return;
  }

  sections.forEach((sec, idx) => {
    const card = mk('div', 'sectionCard');

    const nameInp = mk('input', 'secName');
    nameInp.value = sec.name || '';
    nameInp.placeholder = 'ชื่อท่อน (เช่น Chorus)';
    nameInp.oninput = () => { sec.name = nameInp.value; };

    const tagInp = mk('input', 'secTag');
    tagInp.value = sec.tag || '';
    tagInp.placeholder = 'ซ้ำ (เช่น x2)';
    tagInp.oninput = () => { sec.tag = tagInp.value; };

    const cueInp = mk('input', 'secCue');
    cueInp.value = sec.cue || '';
    cueInp.placeholder = 'โน้ตบอกคิวในวง (เช่น ร้องคู่ / โซโล่ 8 ห้อง)';
    cueInp.oninput = () => { sec.cue = cueInp.value; };

    const actions = mk('div', 'sectionCardActions');
    const moveUpBtn = btn('↑', () => {
      if (idx > 0) {
        [sections[idx - 1], sections[idx]] = [sections[idx], sections[idx - 1]];
        renderSectionEditorList(sections);
      }
    });
    const moveDownBtn = btn('↓', () => {
      if (idx < sections.length - 1) {
        [sections[idx + 1], sections[idx]] = [sections[idx], sections[idx + 1]];
        renderSectionEditorList(sections);
      }
    });
    const dupBtn = btn('⧉', () => {
      sections.splice(idx + 1, 0, { ...sec, id: 'sec-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5) });
      renderSectionEditorList(sections);
    });
    const delBtn = btn('✕', () => {
      sections.splice(idx, 1);
      renderSectionEditorList(sections);
    });

    actions.append(moveUpBtn, moveDownBtn, dupBtn, delBtn);
    card.append(nameInp, tagInp, cueInp, actions);
    list.appendChild(card);
  });
}

$('#tabEditBtn').onclick = () => switchEditorMode('edit');
if ($('#tabSectionsBtn')) $('#tabSectionsBtn').onclick = () => switchEditorMode('sections');
$('#tabPreviewBtn').onclick = () => switchEditorMode('preview');
$('#topSaveEditorBtn').onclick = () => $('#editorForm').requestSubmit();

document.querySelectorAll('.addSecBtn').forEach(b => {
  b.onclick = () => {
    const rawName = b.dataset.name;
    const name = rawName === 'Custom' ? (prompt('ชื่อท่อน (เช่น Hook, ท่อนแยก)') || 'ท่อนใหม่') : rawName;
    edSections.push({
      id: 'sec-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
      name,
      tag: name.toLowerCase().includes('chorus') ? 'x2' : '',
      cue: ''
    });
    renderSectionEditorList(edSections);
  };
});

if ($('#autoExtractSectionsBtn')) {
  $('#autoExtractSectionsBtn').onclick = () => {
    edSections = autoExtractSectionsFromText($('#fText').value);
    renderSectionEditorList(edSections);
    toast('สกัดโครงสร้างท่อนจากเนื้อเพลงเรียบร้อย ✔');
  };
}

function revokeEdImgUrls() {
  for (const im of edImgs) {
    if (im && typeof im.url === 'string' && im.url.startsWith('blob:')) {
      URL.revokeObjectURL(im.url);
    }
  }
}

let edTok = 0;

async function openEditor(song, prefill = '') {
  const tok = ++edTok;
  revokeEdImgUrls();
  const keep = song && (song.id.startsWith('u-') || song.id.startsWith('sh-') || loadBook().some(s => s.id === song.id));
  editingId = keep ? song.id : null;
  edImgs = [];
  edRemoved = [];
  edSections = song && song.sections && song.sections.length
    ? JSON.parse(JSON.stringify(song.sections))
    : autoExtractSectionsFromText(song ? song.text || '' : '');

  $('#editorTitle').textContent = song ? 'แก้ไขเพลง' : 'เพิ่มเพลงใหม่';
  $('#fTitle').value = song ? song.title : prefill;
  $('#fArtist').value = song ? song.artist || '' : '';
  $('#fKey').value = song ? (detectKey(song.text) || song.key || '') : '';
  $('#fText').value = song ? song.text || '' : '';
  $('#fUrl').value = song ? song.src || '' : '';
  switchEditorMode('edit');
  show('editor');
  renderThumbs();
  if (song && song.images && song.images.length) {
    const loadedEntries = await Promise.all(song.images.map(async id => {
      if (typeof id === 'string' && (id.startsWith('http://') || id.startsWith('https://') || id.startsWith('data:'))) {
        return { id, blob: null, url: id, isNew: false };
      }
      const b = await getImg(id);
      return b ? { id, blob: b, url: URL.createObjectURL(b), isNew: false } : null;
    }));
    if (tok !== edTok || document.body.dataset.view !== 'editor') {
      for (const entry of loadedEntries) {
        if (entry && typeof entry.url === 'string' && entry.url.startsWith('blob:')) {
          URL.revokeObjectURL(entry.url);
        }
      }
      return;
    }
    for (const entry of loadedEntries) {
      if (entry) edImgs.push(entry);
    }
    renderThumbs();
  }
}

function renderThumbs() {
  const box = $('#thumbs');
  box.replaceChildren();
  edImgs.forEach((im, i) => {
    const d = mk('div', 'thumb'), img = mk('img');
    img.referrerPolicy = 'no-referrer';
    img.alt = '';
    img.src = im.url;

    const delBtn = btn('✕', () => {
      if (!im.isNew && typeof im.id === 'string' && !im.id.startsWith('http://') && !im.id.startsWith('https://') && !im.id.startsWith('data:')) {
        edRemoved.push(im.id);
      }
      if (im.url && im.url.startsWith('blob:')) URL.revokeObjectURL(im.url);
      edImgs.splice(i, 1);
      renderThumbs();
    }, 'delImgBtn');

    const ocrBtn = btn('🔍 สแกน', () => {
      runOcrOnImage(im);
    }, 'ocrThisBtn');

    d.append(img, delBtn, ocrBtn);
    box.appendChild(d);
  });
}

async function addImageFiles(files) {
  const validFiles = [...files].filter(f => f && f.type && f.type.startsWith('image/'));
  if (!validFiles.length) return;
  const tok = edTok;
  let failed = 0;
  const results = await Promise.all(validFiles.map(async f => {
    try {
      const blob = await shrinkImage(f);
      return { id: 'img-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), blob, url: URL.createObjectURL(blob), isNew: true };
    } catch {
      failed++;
      return null;
    }
  }));
  if (tok !== edTok || document.body.dataset.view !== 'editor') {
    for (const r of results) {
      if (r && r.url && r.url.startsWith('blob:')) URL.revokeObjectURL(r.url);
    }
    return;
  }
  let n = 0;
  for (const r of results) {
    if (r) {
      edImgs.push(r);
      n++;
    }
  }
  if (failed) toast('อ่านบางภาพไม่ได้ (ลองแคปหน้าจอเป็น PNG/JPG)', true);
  renderThumbs();
  if (n) toast(`แนบ ${n} ภาพแล้ว (กด “🔍 สแกน” บนภาพเพื่อแปลงเป็นข้อความได้)`);
}

$('#fImgs').onchange = async e => {
  const f = [...e.target.files];
  e.target.value = '';
  await addImageFiles(f);
};

$('#pasteImgBtn').onclick = async () => {
  if (!navigator.clipboard || !navigator.clipboard.read) {
    toast('กดค้างที่ช่องข้อความแล้วเลือก “วาง” หรือเลือกรูปจากเครื่อง');
    return;
  }
  try {
    const files = [];
    for (const it of await navigator.clipboard.read()) {
      const type = it.types.find(t => t.startsWith('image/'));
      if (type) files.push(new File([await it.getType(type)], 'paste.' + type.split('/')[1], { type }));
    }
    if (!files.length) {
      toast('ในคลิปบอร์ดไม่มีรูปภาพ');
      return;
    }
    addImageFiles(files);
  } catch {
    toast('อ่านคลิปบอร์ดไม่ได้ — ลองเลือกรูปจากปุ่ม “📁 เลือกรูปภาพ”');
  }
};

document.addEventListener('paste', e => {
  if ($('#editorView').hidden || !e.clipboardData) return;
  let files = [...(e.clipboardData.items || [])].filter(i => i.kind === 'file' && i.type.startsWith('image/')).map(i => i.getAsFile()).filter(Boolean);
  if (!files.length) files = [...(e.clipboardData.files || [])].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  if (!e.clipboardData.getData('text/plain')) e.preventDefault();
  addImageFiles(files);
});

const edView = $('#editorView');
edView.addEventListener('dragover', e => e.preventDefault());
edView.addEventListener('drop', e => {
  const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  addImageFiles(files);
});

$('#formatTextBtn').onclick = () => {
  const currentText = $('#fText').value;
  if (!currentText.trim()) {
    toast('ยังไม่มีข้อความคอร์ดในช่อง');
    return;
  }
  $('#fText').value = smartFormatChordSheet(currentText, false);
  const actualKey = detectKey($('#fText').value);
  if (actualKey) $('#fKey').value = actualKey;
  if (!$('#livePreviewBox').hidden) switchEditorMode('preview');
  toast('✨ จัดระเบียบชื่อท่อนเพลงและซิงก์คีย์เรียบร้อย ✔');
};

$('#convertBracketBtn').onclick = () => {
  const currentText = $('#fText').value;
  if (!currentText.trim()) {
    toast('ยังไม่มีข้อความคอร์ดในช่อง');
    return;
  }
  $('#fText').value = smartFormatChordSheet(currentText, true);
  if (!$('#livePreviewBox').hidden) switchEditorMode('preview');
  toast('🔤 แปลงคอร์ดเป็น [G]เนื้อเพลง เรียบร้อย (คอร์ดไม่เพี้ยนบนมือถือ) ✔');
};

async function fetchImageBlobForOcr(url) {
  if (!url) throw new Error('ไม่พบภาพสำหรับสแกน');
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('อ่านภาพไม่ได้');
    return res.blob();
  }
  const localCached = await getCachedDeviceImageBlob(url);
  if (localCached && localCached.blob) {
    return localCached.blob;
  }
  let originUrl = unwrapProxyImageUrl(url);
  const candidates = [];
  if (originUrl.includes('supabase.co') && originUrl.includes('/storage/v1/object/')) {
    candidates.push(originUrl);
  }
  candidates.push(
    `https://wsrv.nl/?url=${encodeURIComponent(originUrl)}&output=png`,
    `https://images.weserv.nl/?url=${encodeURIComponent(originUrl)}&output=png`
  );
  for (const proxyUrl of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(proxyUrl, { signal: ctrl.signal });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && ct.startsWith('image/')) {
        const b = await res.blob();
        if (b && b.size > 0) {
          const cacheKey = normalizeRemoteImageCacheKey(originUrl);
          if (cacheKey) {
            idbPut(cacheKey, b).then(() => touchDeviceImgCacheLru(cacheKey)).catch(() => {});
          }
          return b;
        }
      }
    } catch {} finally {
      clearTimeout(timer);
    }
  }
  throw new Error('ไม่สามารถดาวน์โหลดภาพจากเว็บเพื่อสแกน OCR ได้');
}

async function runOcrOnImage(imgOrBlob) {
  modal('🔍 AI สแกนคอร์ดจากภาพ', (box, close) => {
    const statusText = mk('p', 'muted', 'กำลังเตรียมโมดูลสแกน...');
    const progressBar = mk('div', 'progressBar');
    const progressFill = mk('div', 'progressFill');
    progressBar.appendChild(progressFill);
    const cancelBtn = btn('ยกเลิก', close, 'small');

    box.append(statusText, progressBar, cancelBtn);

    const resolveBlob = async () => {
      if (imgOrBlob instanceof Blob) return imgOrBlob;
      if (imgOrBlob && imgOrBlob.blob instanceof Blob) return imgOrBlob.blob;
      if (imgOrBlob && imgOrBlob.url) {
        statusText.textContent = 'กำลังดึงภาพต้นฉบับเพื่อเตรียมสแกน...';
        const b = await fetchImageBlobForOcr(imgOrBlob.url);
        imgOrBlob.blob = b;
        return b;
      }
      throw new Error('ไม่พบข้อมูลรูปภาพ');
    };

    resolveBlob()
      .then(blob => scanImageWithOCR(blob, (msg, pct) => {
        statusText.textContent = msg;
        progressFill.style.width = pct + '%';
      }))
      .then(extractedText => {
        if (!extractedText || !extractedText.trim()) {
          statusText.textContent = 'ไม่พบข้อความในภาพนี้';
          return;
        }
        close();
        const formatted = smartFormatChordSheet(extractedText, false);
        const existing = $('#fText').value.trim();
        $('#fText').value = existing ? existing + '\n\n' + formatted : formatted;

        const detected = detectKey($('#fText').value);
        if (detected) $('#fKey').value = detected;
        toast('สแกนเสร็จสิ้น — นำเข้าเนื้อเพลงและคอร์ดแล้ว ✔');
      })
      .catch(err => {
        statusText.textContent = 'เกิดข้อผิดพลาดในการสแกน: ' + (err.message || err);
        statusText.className = 'err';
      });
  });
}

$('#ocrScanBtn').onclick = () => {
  if (!edImgs.length) {
    $('#fImgs').click();
    toast('เลือกรูปภาพคอร์ดที่ต้องการสแกน');
    return;
  }
  runOcrOnImage(edImgs[0]);
};

$('#editorForm').onsubmit = async e => {
  e.preventDefault();
  let text = $('#fText').value.replace(/\s+$/, '');
  if (!text.trim() && !edImgs.length) {
    toast('ใส่ข้อความคอร์ด หรือแนบรูปคอร์ดอย่างน้อย 1 อย่าง', true);
    return;
  }

  const sheetKey = detectKey(text);
  const keyRaw = $('#fKey').value.trim();
  const finalKey = isChord(keyRaw) ? keyRaw : (sheetKey || '');

  const book = loadBook();
  const targetId = editingId || 'u-' + Date.now();
  const existingIdx = book.findIndex(s => s.id === targetId);
  const existing = existingIdx >= 0 ? book[existingIdx] : {};

  const song = {
    ...existing,
    id: targetId,
    title: $('#fTitle').value.trim(),
    artist: $('#fArtist').value.trim(),
    key: finalKey,
    original_key: finalKey || existing.original_key || '',
    text,
    images: edImgs.map(i => i.id),
    sections: edSections,
    src: $('#fUrl').value.trim(),
    shift: typeof existing.shift === 'number' ? existing.shift : 0,
    savedAt: Date.now()
  };
  try {
    for (const i of edImgs) if (i.isNew) await idbPut(i.id, i.blob);
    for (const id of edRemoved) await idbDel(id);
    cloudDelImgs(edRemoved);
  } catch {
    toast('บันทึกภาพไม่สำเร็จ (พื้นที่เก็บข้อมูลอาจเต็ม)', true);
    return;
  }
  if (existingIdx >= 0) book[existingIdx] = song; else book.push(song);
  if (!saveBook(book)) return;
  if (typeof schedSync === 'function') schedSync();
  renderSongbook();
  openSong(song, song.shift || 0);
  toast('บันทึกเพลงเรียบร้อย ✔');
};

if ($('#addBtn')) $('#addBtn').onclick = () => openEditor(null, $('#q').value.trim());
$('#pasteBtn').onclick = async () => {
  const clip = navigator.clipboard && navigator.clipboard.readText ? navigator.clipboard.readText() : Promise.reject();
  openEditor(null, $('#q').value.trim());
  try {
    const t = (await clip).trim();
    if (!t) {
      toast('คลิปบอร์ดว่างเปล่า — วางข้อความหรือเลือกรูปคอร์ดได้เลย');
      return;
    }
    if (/^https?:\/\/\S+$/.test(t) || /^\d{3,6}$/.test(t)) {
      $('#fUrl').value = t;
      importFromUrl();
    } else {
      const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
      if (!$('#fTitle').value && lines.length && !isChordLine(lines[0]) && lines[0].length < 45) {
        const { title, artist } = parseTitleAndArtist(lines[0]);
        if (title) $('#fTitle').value = title;
        if (artist) $('#fArtist').value = artist;
      }
      $('#fText').value = smartFormatChordSheet(t, false);
      const guessedKey = detectKey($('#fText').value);
      if (guessedKey) $('#fKey').value = guessedKey;
      toast(`วางและวิเคราะห์คีย์จากคอร์ดในเพลง (${guessedKey || 'อัตโนมัติ'}) เรียบร้อย ✔`);
    }
  } catch {
    toast('กดค้างในช่องข้อความแล้วเลือก “วาง” ได้เลย');
    $('#fText').focus();
  }
};

async function importFromUrl() {
  let url = $('#fUrl').value.trim();
  const b = $('#fetchUrlBtn');
  if (/^\d{3,6}$/.test(url)) {
    url = `https://chordtabs.in.th/${url}/`;
    $('#fUrl').value = url;
  }
  if (!/^https?:\/\//.test(url)) {
    toast('วางลิงก์ https://chordtabs.in.th/… หรือรหัสเพลงก่อนครับ', true);
    return;
  }
  b.disabled = true;
  const old = b.textContent;
  b.textContent = 'กำลังดึง…';
  try {
    if (url.includes('chordtabs.in.th')) {
      const loaded = await loadRealWebChordResult({ url, title: '', artist: '', id: 'imp-' + Date.now() }, []);
      if (loaded.title) $('#fTitle').value = loaded.title;
      if (loaded.artist) $('#fArtist').value = loaded.artist;
      if (loaded.key) $('#fKey').value = loaded.key;
      if (loaded.text) $('#fText').value = loaded.text;
      if (loaded.sections && loaded.sections.length) {
        edSections = loaded.sections;
        renderSectionEditorList(edSections);
      }
      if (loaded.images && loaded.images.length) {
        for (const id of loaded.images) {
          if (typeof id === 'string' && (id.startsWith('http://') || id.startsWith('https://') || id.startsWith('data:'))) {
            edImgs.push({ id, blob: null, url: id, isNew: false });
          } else {
            const blob = await getImg(id);
            if (blob) {
              edImgs.push({ id, blob, url: URL.createObjectURL(blob), isNew: false });
            }
          }
        }
        renderThumbs();
      }
      if (loaded._metaPromise) {
        loaded._metaPromise.then(meta => {
          if (!meta || $('#editorView').hidden) return;
          if (meta.title && (!$('#fTitle').value || /^Chordtabs #\d+$/.test($('#fTitle').value))) {
            $('#fTitle').value = meta.title;
          }
          if (meta.artist && !$('#fArtist').value) $('#fArtist').value = meta.artist;
          if (meta.key && (!$('#fKey').value || $('#fKey').value === 'C')) $('#fKey').value = meta.key;
          if (meta.chordImgUrl) {
            const targetImg = loaded.images && loaded.images[0];
            const idx = targetImg ? edImgs.findIndex(x => x.id === targetImg) : -1;
            if (idx >= 0 && edImgs[idx].id !== meta.chordImgUrl) {
              edImgs[idx] = { id: meta.chordImgUrl, blob: null, url: meta.chordImgUrl, isNew: false };
              renderThumbs();
            }
          }
        }).catch(() => {});
      }
      toast(`ดึงรูปคอร์ด “${loaded.title || 'Chordtabs'}” สำเร็จแล้ว ✔`);
      return;
    }

    const html = await fetchPageWithFallbacks(url);
    const { rawTitle, text } = extractChordTextFromHtml(html);
    const { title, artist } = parseTitleAndArtist(rawTitle, '', url);

    if (title && !$('#fTitle').value) $('#fTitle').value = title;
    if (artist && !$('#fArtist').value) $('#fArtist').value = artist;
    const formatted = smartFormatChordSheet(text, false);
    $('#fText').value = formatted;
    edSections = autoExtractSectionsFromText(formatted);
    renderSectionEditorList(edSections);

    const trueKey = detectKey(formatted);
    if (trueKey) $('#fKey').value = trueKey;

    toast(`ดึงคอร์ดจริงและคีย์ต้นฉบับ (Key ${trueKey || '-'}) เรียบร้อยแล้ว ✔`);
  } catch {
    toast('เว็บปลายทางติดระบบป้องกันบอท — คัดลอกเนื้อเพลงมาวางแทนได้ครับ', true);
  } finally {
    b.disabled = false;
    b.textContent = old;
  }
}

$('#fetchUrlBtn').onclick = importFromUrl;
$('#fUrl').addEventListener('paste', () => setTimeout(() => {
  const val = $('#fUrl').value.trim();
  if (/^https?:\/\//.test(val) || /^\d{3,6}$/.test(val)) importFromUrl();
}, 60));

/* ==============================================================================
 * 12) ระบบบัญชีไฮบริด (Hybrid Cloud + Local Account) & ตัวตรวจสอบสถานะ Supabase
 * ============================================================================== */
let sb = null, user = null, syncing = false, status = '', sbErr = '';
/* Approval state: 'none' = not applicable (local profile / profiles table missing / unknown),
 * 'checking' | 'approved' | 'pending' | 'rejected'. Server RLS is the real gate; this just drives the UI. */
let profile = null, approval = 'none', pendingCount = 0, profPromise = null, authReadyPromise = null;
let authSubscription = null, pendingGateDismissedForUser = null;
let adminUsersCache = [], adminFilter = 'all', adminSearchQuery = '', adminLoading = false;

function isKnownSuperAdmin() {
  return false;
}

function getUserRole(p = profile) {
  if (!p) return 'user';
  if (p.role === 'admin' || p.role === 'user') return p.role;
  return p.is_admin ? 'admin' : 'user';
}

function isUserActive(p = profile) {
  return !p || p.is_active !== false;
}

function cloudOn() {
  return !!(sb && user && !user.isLocal && isUserActive(profile) && (approval === 'approved' || approval === 'none'));
}

function isAdminUser() {
  if (!user) return false;
  if (user.isLocal) {
    return user.role === 'admin' || user.is_admin === true;
  }
  return !!(!user.isLocal && profile && getUserRole(profile) === 'admin' && isUserActive(profile) && (approval === 'approved' || approval === 'none'));
}

function isAdminRouteUrl() {
  const h = location.hash || '';
  const s = location.search || '';
  const p = location.pathname || '';
  return /^#\/?admin(?:\/|$|\?)/i.test(h) ||
    /(?:^|[?&])(?:view|page)=admin(?:&|$)/i.test(s) ||
    /\/admin\/?$/i.test(p);
}

function cleanNonAdminUrl() {
  let p = (location.pathname || '/').replace(/\/admin\/?$/i, '/');
  if (!p) p = '/';
  const params = new URLSearchParams(location.search || '');
  params.delete('view');
  params.delete('page');
  const q = params.toString();
  const keepHash = /^#\/(?:p|s)\//.test(location.hash || '') ? location.hash : '';
  return p + (q ? '?' + q : '') + keepHash;
}

function redirectUnauthorizedAdmin(notify = true) {
  const adminEl = $('#adminView');
  if (adminEl) adminEl.hidden = true;
  if (isAdminRouteUrl()) {
    history.replaceState(null, '', cleanNonAdminUrl());
  }
  if (document.body.dataset.view === 'admin') {
    document.body.dataset.view = 'home';
  }
  show('home', false);
  if (matchMedia('(min-width: 1024px) and (orientation: landscape), (min-width: 1100px)').matches && !current) {
    const firstSong = loadBook()[0] || MOCK_DB[0];
    if (firstSong) openSong(firstSong, firstSong.shift || 0);
  }
  if (notify) {
    toast('⛔ เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น ระบบพากลับหน้าหลักแล้ว', true);
  }
}

function requireAdmin(notify = true) {
  if (isAdminUser()) return true;
  redirectUnauthorizedAdmin(notify);
  return false;
}

function syncAdminUI() {
  const admin = isAdminUser();
  document.body.classList.toggle('is-admin', admin);
  $$('.adminOnly').forEach(el => { el.hidden = !admin; });
  const hdrBtn = $('#adminNavBtn');
  if (hdrBtn) {
    hdrBtn.hidden = !admin;
    hdrBtn.textContent = pendingCount > 0 ? `🛡️ จัดการผู้ใช้ (${pendingCount})` : '🛡️ จัดการผู้ใช้';
  }
  const bottomTab = $('#bottomAdminTab');
  if (bottomTab) bottomTab.hidden = !admin;
  const adminViewEl = $('#adminView');
  if (!admin && adminViewEl) adminViewEl.hidden = true;
  if (!admin && document.body.dataset.view === 'admin') {
    redirectUnauthorizedAdmin(false);
  }
}

const isMissingTable = e => !!e && (e.code === 'PGRST205' || e.code === '42P01' || e.status === 404 || /does not exist|schema cache|Could not find the table/i.test(e.message || ''));
const conf = () => {
  const s = LS.get(K.cfg, {});
  return { url: s.url || CFG.url || '', key: s.key || CFG.key || '' };
};
const getPls = () => LS.get(K.pls, []), setPls = p => LS.set(K.pls, p);
const getMeta = () => LS.get(K.meta, { songs: {}, pls: {} });
const songH = (s, f) => hash(JSON.stringify([
  s.title,
  s.artist,
  s.original_key || s.key,
  s.text,
  s.chordpro_content || '',
  s.source_domain || '',
  Boolean(s.is_verified),
  s.shift || 0,
  !(!f),
  s.images || []
]));
const plH = p => hash(JSON.stringify([p.name, p.songIds, !(!p.shared), p.token || '']));
const toRowLegacy = (s, f) => ({
  user_id: user.id,
  id: s.id,
  title: s.title,
  artist: s.artist || '',
  song_key: s.original_key || s.key || '',
  content: s.text || '',
  src: s.src || '',
  shift: s.shift || 0,
  favorite: !(!f),
  images: s.images || []
});
const toRow = (s, f) => ({
  ...toRowLegacy(s, f),
  original_key: s.original_key || (s.parsedChordSheet && (s.parsedChordSheet.original_key || s.parsedChordSheet.originalKey)) || s.key || '',
  chordpro_content: s.chordpro_content || (s.parsedChordSheet && (s.parsedChordSheet.chordpro_content || s.parsedChordSheet.chordPro)) || '',
  source_domain: s.source_domain || (s.parsedChordSheet && s.parsedChordSheet.source_domain) || (window.MellowChordParser ? window.MellowChordParser.detectSourceDomain(s) : 'unknown'),
  is_verified: Boolean(s.is_verified || (s.parsedChordSheet && s.parsedChordSheet.is_verified)),
  sections: Array.isArray(s.sections) ? s.sections : []
});
const fromRow = (r, old) => {
  const origKey = r.original_key || r.song_key || (old && (old.original_key || old.key)) || '';
  const cpContent = r.chordpro_content || (old && old.chordpro_content) || '';
  const srcDomain = r.source_domain || (old && old.source_domain) || '';
  const verified = typeof r.is_verified === 'boolean' ? r.is_verified : Boolean(old && old.is_verified);
  const sections = Array.isArray(r.sections) && r.sections.length
    ? r.sections
    : (old && Array.isArray(old.sections) ? old.sections : []);
  return {
    ...(old || {}),
    id: r.id,
    title: r.title,
    artist: r.artist,
    key: origKey,
    original_key: origKey,
    chordpro_content: cpContent,
    source_domain: srcDomain,
    is_verified: verified,
    sections,
    text: r.content,
    src: r.src,
    shift: r.shift,
    images: r.images || [],
    savedAt: Date.parse(r.updated_at)
  };
};
const fromP = (r, old) => {
  const richItems = Array.isArray(r.items_meta) && r.items_meta.length
    ? r.items_meta
    : (r.playlist_items || []).slice().sort((a, b) => a.position - b.position).map(x => x.song_id);
  return {
    id: r.id,
    name: r.name,
    shared: r.is_shared,
    token: r.share_token,
    updatedAt: Date.parse(r.updated_at),
    songIds: richItems.length ? richItems : (old && Array.isArray(old.songIds) ? old.songIds : [])
  };
};

function modal(title, build) {
  const ov = mk('div', 'modal'), box = mk('div', 'box'), bar = mk('div', 'row between');
  bar.style.marginBottom = '10px';
  ov._onCloseCallbacks = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const cb of ov._onCloseCallbacks) {
      try { cb(); } catch {}
    }
    ov._onCloseCallbacks.length = 0;
    if (ov.parentNode) ov.remove();
  };
  bar.append(mk('h2', null, title), btn('✕', close, 'small iconBtn mclose'));
  box.appendChild(bar);
  ov.onclick = e => { if (e.target === ov) close(); };
  ov.appendChild(box);
  document.body.appendChild(ov);
  try {
    build(box, close, ov);
  } catch (err) {
    close();
    console.error('[Modal] Failed to render modal:', err);
    throw err;
  }
  return ov;
}

function clearLocalAccountData() {
  LS.set(BOOK, []);
  LS.set(K.favs, []);
  LS.set(K.pls, []);
  LS.set(K.meta, { songs: {}, pls: {}, ownerUserId: null });
  current = null;
  curPl = null;
  activeSetlistContext = null;
  if (typeof clearAllSongTabs === 'function') clearAllSongTabs();
  renderSongbook();
  renderPlaylists();
}

function closeRequiredLoginModal() {
  const gate = document.getElementById('requiredLoginModal');
  if (gate) gate.remove();
}

function initClient() {
  const c = conf();
  if (authSubscription && typeof authSubscription.unsubscribe === 'function') {
    try { authSubscription.unsubscribe(); } catch {}
    authSubscription = null;
  }
  sb = null;
  sbErr = '';
  authReadyPromise = null;

  try {
    localStorage.removeItem('nightChordbook.localAdminUsers.v1');
    LS.set(K.localUser, null);
  } catch {}

  if (!window.supabase) {
    sbErr = 'ไลบรารีคลาวด์ไม่พร้อม — กรุณาเชื่อมต่ออินเทอร์เน็ตเพื่อเข้าสู่ระบบ';
    paintAcct();
    return;
  }
  if (!c.url || !c.key) {
    sbErr = 'ยังไม่ได้ตั้งค่า Supabase URL / Key';
    paintAcct();
    return;
  }
  try {
    sb = window.supabase.createClient(c.url, c.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
    authReadyPromise = Promise.race([
      sb.auth.getSession().then(async ({ data }) => {
        if (data && data.session && data.session.user) {
          user = data.session.user;
          LS.set(K.localUser, null);
          closeRequiredLoginModal();
          paintAcct();
          await loadProfile();
          if (typeof friendsUIInstance !== 'undefined' && friendsUIInstance && document.body.dataset.view === 'friends') {
            friendsUIInstance.refresh();
          }
        }
      }).catch(() => {}),
      new Promise(res => setTimeout(res, 3500))
    ]);
    const subRes = sb.auth.onAuthStateChange((_e, s) => {
      if (s && s.user) {
        const prevUserId = user && user.id ? user.id : null;
        user = s.user;
        LS.set(K.localUser, null);
        closeRequiredLoginModal();
        if (prevUserId && prevUserId !== user.id) {
          pendingGateDismissedForUser = null;
        }
        paintAcct();
        setTimeout(() => {
          loadProfile().then(() => {
            syncAll();
            if (typeof friendsUIInstance !== 'undefined' && friendsUIInstance && document.body.dataset.view === 'friends') {
              friendsUIInstance.refresh();
            }
          });
        }, 0);
      } else if (!LS.get(K.localUser, null)) {
        user = null;
        profile = null;
        approval = 'none';
        pendingCount = 0;
        adminUsersCache = [];
        pendingGateDismissedForUser = null;
        closePendingGate();
        if (typeof liveRoomUIInstance !== 'undefined' && liveRoomUIInstance && typeof liveRoomUIInstance.leaveRoom === 'function') {
          liveRoomUIInstance.leaveRoom({ silent: true });
        }
        if (typeof friendsUIInstance !== 'undefined' && friendsUIInstance && typeof friendsUIInstance.refresh === 'function') {
          friendsUIInstance.refresh();
        }
        paintAcct();
      }
    });
    if (subRes && subRes.data && subRes.data.subscription) {
      authSubscription = subRes.data.subscription;
    }
  } catch (e) {
    sb = null;
    sbErr = 'ตั้งค่าไม่ถูกต้อง: ' + e.message;
  }
  paintAcct();
}

const setStatus = s => {
  status = s;
  paintAcct();
};

function paintAcct() {
  let t = '👤 เข้าสู่ระบบ';
  if (user) {
    const name = (user.email || 'นักดนตรี').split('@')[0];
    let badge = user.isLocal ? '📱' : ({ ok: '☁️✓', sync: '☁️⟳', err: '📱', off: '⚡' }[status] || '☁️');
    if (!user.isLocal && !isUserActive(profile)) badge = '🚫';
    else if (!user.isLocal && approval === 'pending') badge = '⏳';
    else if (!user.isLocal && approval === 'rejected') badge = '⛔';
    t = `${badge} ${name}`;
    if (isAdminUser() && pendingCount > 0) t += ` 🛡️${pendingCount}`;
  }
  const a = $('#acct');
  if (a) {
    a.textContent = t;
    a.classList.toggle('hasBadge', isAdminUser() && pendingCount > 0);
    a.title = user && !user.isLocal && !isUserActive(profile) ? 'บัญชีถูกระงับการใช้งาน'
      : user && !user.isLocal && approval === 'pending' ? 'รอแอดมินอนุมัติ'
      : isAdminUser() && pendingCount > 0 ? `มีผู้สมัครรออนุมัติ ${pendingCount} คน` : '';
  }
  syncAdminUI();
}

/* ---- Approval & RBAC Gate: own profile, pending/inactive screen, admin management ---- */
function closePendingGate() {
  const g = document.getElementById('pendingGate');
  if (g) g.remove();
}

function showPendingGate(force = false) {
  if (!force && user && pendingGateDismissedForUser === user.id && approval === 'pending' && isUserActive(profile)) {
    return;
  }
  closePendingGate();
  const inactive = profile && !isUserActive(profile);
  const rejected = !inactive && approval === 'rejected';
  const ov = mk('div', 'modal');
  ov.id = 'pendingGate';
  ov.style.zIndex = 'var(--z-gate, 1300)';
  ov.setAttribute('role', 'alertdialog');
  const box = mk('div', 'box pendingBox');
  const icon = inactive ? '🚫' : rejected ? '⛔' : '⏳';
  const heading = inactive
    ? 'บัญชีของคุณถูกระงับการใช้งาน'
    : rejected
    ? 'บัญชีของคุณไม่ได้รับการอนุมัติ'
    : 'รอแอดมินอนุมัติบัญชี';
  const desc = inactive
    ? 'ผู้ดูแลระบบได้ปิดการใช้งานบัญชีนี้ชั่วคราว ระบบซิงก์คลาวด์ถูกปิดไว้ หากต้องการเปิดใช้งานอีกครั้ง โปรดติดต่อแอดมิน (bierbebad)'
    : rejected
    ? 'แอดมินปฏิเสธคำขอสมัครของบัญชีนี้ ระบบซิงก์คลาวด์ถูกปิดไว้ หากคิดว่าผิดพลาด โปรดติดต่อแอดมิน (bierbebad)'
    : 'สมัครสมาชิกเรียบร้อยแล้ว ตอนนี้กำลังรอแอดมิน (bierbebad) อนุมัติ ระหว่างนี้ยังไม่ซิงก์ข้อมูลกับคลาวด์ แต่ยังใช้งานแอปในเครื่องได้ตามปกติ';

  box.append(
    mk('div', 'pendingIcon', icon),
    mk('h2', null, heading),
    mk('p', 'pendingMsg', desc),
    mk('div', 'pendingUser', user && user.email ? user.email : '')
  );
  const row = mk('div', 'col');
  const chk = btn('🔄 ตรวจสอบสถานะอีกครั้ง', async () => {
    chk.disabled = true;
    await loadProfile();
    chk.disabled = false;
    if (isUserActive(profile) && approval === 'approved') {
      toast('บัญชีพร้อมใช้งานแล้ว ✔ กำลังซิงก์…');
      syncAll();
    } else if (!isUserActive(profile)) {
      showPendingGate(true);
      toast('บัญชียังถูกระงับการใช้งานอยู่', true);
    } else if (approval === 'pending' || approval === 'rejected') {
      showPendingGate(true);
      toast(approval === 'pending' ? 'ยังรออนุมัติอยู่' : 'บัญชีถูกปฏิเสธ', approval === 'rejected');
    }
  }, 'primary');
  row.append(
    chk,
    btn('📱 ใช้งานในเครื่องระหว่างรอ', () => {
      if (user) pendingGateDismissedForUser = user.id;
      ov.remove();
    }),
    btn('ออกจากระบบ', () => doSignOut(), 'danger')
  );
  box.appendChild(row);
  ov.appendChild(box);
  document.body.appendChild(ov);
}

function loadProfile() {
  if (profPromise) return profPromise;
  profPromise = (async () => {
    const prev = approval;
    if (!sb || !user || user.isLocal) {
      profile = null;
      approval = 'none';
      pendingCount = 0;
      paintAcct();
      return approval;
    }
    approval = 'checking';
    try {
      const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
      if (error) {
        // Table missing => migration not applied yet: behave exactly like before.
        // Other (network) errors: keep last known verdict, else fail open (RLS still protects data).
        approval = isMissingTable(error) ? 'none' : (['approved', 'pending', 'rejected'].includes(prev) ? prev : 'none');
        if (isMissingTable(error)) profile = null;
      } else if (!data) {
        profile = null;
        approval = 'none';
      } else {
        profile = data;
        approval = ['approved', 'pending', 'rejected'].includes(data.status) ? data.status : 'pending';
      }
    } catch {
      approval = ['approved', 'pending', 'rejected'].includes(prev) ? prev : 'none';
    }
    if ((profile && !isUserActive(profile)) || approval === 'pending' || approval === 'rejected') {
      showPendingGate();
    } else {
      closePendingGate();
    }
    if (isAdminUser()) await refreshPendingCount();
    else pendingCount = 0;
    paintAcct();
    return approval;
  })().finally(() => { profPromise = null; });
  return profPromise;
}

async function refreshPendingCount() {
  if (!isAdminUser() || !sb) return 0;
  try {
    const { count, error } = await sb.from('profiles').select('id', { count: 'exact', head: true }).eq('status', 'pending');
    if (!error && typeof count === 'number') pendingCount = count;
  } catch {}
  paintAcct();
  return pendingCount;
}

async function doSignOut() {
  const wasCloud = Boolean(user && !user.isLocal);
  if (sb && wasCloud) await sb.auth.signOut().catch(() => {});
  LS.set(K.localUser, null);
  user = null;
  profile = null;
  approval = 'none';
  pendingCount = 0;
  adminUsersCache = [];
  pendingGateDismissedForUser = null;
  if (wasCloud) {
    clearLocalAccountData();
  } else {
    LS.set(K.meta, { songs: {}, pls: {}, ownerUserId: null });
  }
  if (typeof liveRoomUIInstance !== 'undefined' && liveRoomUIInstance && typeof liveRoomUIInstance.leaveRoom === 'function') {
    liveRoomUIInstance.leaveRoom({ silent: true });
  }
  if (typeof friendsUIInstance !== 'undefined' && friendsUIInstance && typeof friendsUIInstance.refresh === 'function') {
    friendsUIInstance.refresh();
  }
  closePendingGate();
  paintAcct();
  if (document.body.dataset.view === 'song' || document.body.dataset.view === 'playlist') {
    show('home', false);
  }
  toast('ออกจากระบบแล้ว');
}

function openApprovals() {
  if (!isAdminUser()) return;
  modal('🛡️ อนุมัติผู้สมัคร', (box, close) => {
    let filter = 'pending';
    const tabs = mk('div', 'row'), list = mk('div', 'approvalList');
    const labels = { pending: 'รออนุมัติ', rejected: 'ปฏิเสธแล้ว', approved: 'อนุมัติแล้ว' };
    const tabBtns = {};
    const draw = async () => {
      Object.entries(tabBtns).forEach(([k, b]) => b.classList.toggle('primary', k === filter));
      list.replaceChildren(mk('div', 'empty', 'กำลังโหลด…'));
      const { data, error } = await sb.from('profiles').select('*').eq('status', filter).order('created_at', { ascending: true });
      list.replaceChildren();
      if (error) {
        list.appendChild(mk('div', 'err', 'โหลดรายชื่อไม่สำเร็จ: ' + error.message));
        return;
      }
      if (filter === 'pending') { pendingCount = (data || []).length; paintAcct(); }
      if (!data || !data.length) {
        const emptyDiv = mk('div', 'empty');
        if (filter === 'pending') {
          emptyDiv.innerHTML = `
            <div style="font-size:1.05rem; font-weight:700; margin-bottom:8px">✅ ไม่มีผู้สมัครที่รออนุมัติ</div>
            <div class="small dim" style="margin-top:12px; line-height:1.55; text-align:left; background:var(--panel2, #1f2937); padding:10px 12px; border-radius:8px; border:1px solid rgba(255,255,255,0.08);">
              💡 <b>มีคนสมัครแล้วแต่ชื่อไม่ขึ้น?</b><br>
              1. <b>รันคำสั่ง SQL ใน Supabase:</b> ตรวจสอบว่าได้รันคำสั่ง SQL Migration ใน Supabase SQL Editor แล้ว (เพื่อให้ Trigger บันทึกคนสมัครเข้าตาราง profiles)<br>
              2. <b>ปิด Confirm email:</b> ใน Supabase ไปที่ <b>Authentication → Providers → Email</b> แล้วตั้ง <b>Confirm email = OFF</b><br>
              3. กดปุ่ม <b>"🔄 รีเฟรช"</b> ด้านบนเพื่อดึงรายชื่อล่าสุด
            </div>
          `;
        } else {
          emptyDiv.textContent = 'ไม่มีรายการ';
        }
        list.appendChild(emptyDiv);
        return;
      }
      for (const r of data) {
        const item = mk('div', 'approvalItem');
        const info = mk('div', 'approvalInfo');
        info.append(
          mk('b', null, r.username || (r.email || '').split('@')[0]),
          mk('div', 'small dim', (r.email || '') + (r.created_at ? ' · สมัคร ' + new Date(r.created_at).toLocaleDateString('th-TH') : ''))
        );
        const act = mk('div', 'row');
        const set = async st => {
          const validAdminUid = (user && !user.isLocal && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id)) ? user.id : null;
          const patch = {
            status: st,
            is_active: st === 'approved',
            approved_at: st === 'approved' ? new Date().toISOString() : null,
            approved_by: validAdminUid,
            updated_at: new Date().toISOString()
          };
          const { error: e } = await sb.from('profiles').update(patch).eq('id', r.id);
          if (e) { toast('ทำรายการไม่สำเร็จ: ' + e.message, true); return; }
          toast(st === 'approved' ? `อนุมัติ ${r.username || r.email} แล้ว ✔` : `ปฏิเสธ ${r.username || r.email} แล้ว`);
          draw();
          if (typeof fetchAdminUsers === 'function') fetchAdminUsers(false);
        };
        if (filter !== 'approved') act.appendChild(btn('✔ อนุมัติ', () => set('approved'), 'primary small approveBtn'));
        if (filter !== 'rejected' && r.id !== user.id) act.appendChild(btn('✖ ปฏิเสธ', () => set('rejected'), 'danger small rejectBtn'));
        item.append(info, act);
        list.appendChild(item);
      }
    };
    for (const k of Object.keys(labels)) {
      tabBtns[k] = btn(labels[k], () => { filter = k; draw(); }, 'small');
      tabs.appendChild(tabBtns[k]);
    }
    tabs.appendChild(btn('🔄 รีเฟรช', () => draw(), 'small secondary'));
    box.append(tabs, list);
    draw();
  });
}

/* ---- Admin User Management View (#adminView / #/admin) ---- */
function renderAdminStats() {
  const bar = $('#adminStatsBar');
  if (!bar) return;
  const total = adminUsersCache.length;
  const admins = adminUsersCache.filter(u => getUserRole(u) === 'admin').length;
  const active = adminUsersCache.filter(u => u.status === 'approved' && isUserActive(u)).length;
  const inactive = adminUsersCache.filter(u => u.status === 'approved' && !isUserActive(u)).length;
  const pending = adminUsersCache.filter(u => u.status === 'pending').length;
  const rejected = adminUsersCache.filter(u => u.status === 'rejected').length;

  bar.replaceChildren();
  const stats = [
    { label: '👥 ผู้ใช้ทั้งหมด', val: total },
    { label: '🛡️ สิทธิ์ Admin', val: admins },
    { label: '🟢 ใช้งานปกติ', val: active },
    { label: '🔴 ปิดใช้งาน', val: inactive },
    { label: '⏳ รออนุมัติ', val: pending }
  ];
  if (rejected > 0) {
    stats.push({ label: '⛔ ปฏิเสธแล้ว', val: rejected });
  }
  for (const st of stats) {
    const c = mk('div', 'adminStatCard');
    c.append(mk('b', null, String(st.val)), mk('small', null, st.label));
    bar.appendChild(c);
  }
}

async function updateUserProfileByAdmin(targetUser, patch, successMsg) {
  if (!requireAdmin()) return false;
  const isTargetSelf = !!(user && (
    targetUser.id === user.id ||
    (user.email && targetUser.email && String(user.email).toLowerCase().trim() === String(targetUser.email).toLowerCase().trim())
  ));
  if (isTargetSelf && (patch.role === 'user' || patch.is_admin === false || patch.is_active === false || (patch.status && patch.status !== 'approved'))) {
    toast('ไม่สามารถลดสิทธิ์หรือปิดการใช้งานบัญชีของตัวเองได้', true);
    return false;
  }

  const cleanPatch = { ...patch, updated_at: new Date().toISOString() };
  if (cleanPatch.status === 'approved') {
    cleanPatch.is_active = true;
    cleanPatch.approved_at = cleanPatch.approved_at || new Date().toISOString();
  } else if (cleanPatch.status === 'rejected') {
    cleanPatch.is_active = false;
    cleanPatch.approved_at = null;
  }

  if ('approved_by' in cleanPatch) {
    const uid = cleanPatch.approved_by;
    const isValidUUID = uid && typeof uid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid);
    if (!isValidUUID) cleanPatch.approved_by = null;
  }

  if (sb) {
    const { error } = await sb.from('profiles').update(cleanPatch).eq('id', targetUser.id);
    if (error) {
      toast('อัปเดตข้อมูลบนคลาวด์ไม่สำเร็จ: ' + error.message, true);
      return false;
    }
  }

  adminUsersCache = adminUsersCache.map(u => u.id === targetUser.id ? { ...u, ...cleanPatch } : u);
  pendingCount = adminUsersCache.filter(u => u.status === 'pending').length;
  paintAcct();
  renderAdminStats();
  renderAdminUserList();
  if (successMsg) toast(successMsg);
  return true;
}

function confirmAdminRoleChange(targetUser, nextRole, onCancel) {
  const dispName = targetUser.username || (targetUser.email || '').split('@')[0] || targetUser.id;
  const fromLabel = getUserRole(targetUser) === 'admin' ? 'Admin' : 'User';
  const toLabel = nextRole === 'admin' ? 'Admin' : 'User';
  let committed = false;

  modal('🛡️ ยืนยันการเปลี่ยนสิทธิ์ผู้ใช้', (box, close) => {
    const cleanup = () => {
      if (!committed && typeof onCancel === 'function') onCancel();
    };
    const origCloseBtn = box.querySelector('.iconBtn');
    if (origCloseBtn) {
      origCloseBtn.onclick = () => { cleanup(); close(); };
    }
    if (box.parentElement) {
      box.parentElement.onclick = e => {
        if (e.target === box.parentElement) { cleanup(); close(); }
      };
    }

    const p = mk('p', 'muted');
    p.style.marginTop = '0';
    p.textContent = `ต้องการเปลี่ยนสิทธิ์ของ "${dispName}" (${targetUser.email || ''}) จาก ${fromLabel} เป็น ${toLabel} ใช่หรือไม่?`;

    const row = mk('div', 'row');
    row.style.justifyContent = 'flex-end';
    const cancelBtn = btn('ยกเลิก', () => { cleanup(); close(); }, 'small');
    const confirmBtn = btn('✔ ยืนยันเปลี่ยนสิทธิ์', async () => {
      confirmBtn.disabled = true;
      committed = true;
      const ok = await updateUserProfileByAdmin(
        targetUser,
        { role: nextRole, is_admin: nextRole === 'admin' },
        `เปลี่ยนสิทธิ์ของ ${dispName} เป็น ${toLabel} แล้ว ✔`
      );
      confirmBtn.disabled = false;
      if (!ok && typeof onCancel === 'function') onCancel();
      close();
    }, 'primary small confirmRoleBtn');

    row.append(cancelBtn, confirmBtn);
    box.append(p, row);
  });
}

function renderAdminUserList() {
  const list = $('#adminUserList');
  if (!list) return;
  list.replaceChildren();

  $$('#adminFilterBar [data-admin-filter]').forEach(b => {
    b.classList.toggle('active', b.dataset.adminFilter === adminFilter);
  });

  if (adminLoading && !adminUsersCache.length) {
    list.appendChild(mk('div', 'empty', '⏳ กำลังโหลดรายชื่อผู้ใช้…'));
    return;
  }

  const tokens = adminSearchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = adminUsersCache.filter(u => {
    const role = getUserRole(u);
    const active = isUserActive(u);
    if (adminFilter === 'admin' && role !== 'admin') return false;
    if (adminFilter === 'user' && role !== 'user') return false;
    if (adminFilter === 'active' && (!active || u.status !== 'approved')) return false;
    if (adminFilter === 'inactive' && (active && u.status === 'approved')) return false;
    if (adminFilter === 'pending' && u.status !== 'pending') return false;
    if (tokens.length) {
      const hay = `${u.username || ''} ${u.email || ''} ${u.id || ''} ${role}`.toLowerCase();
      if (!tokens.every(tok => hay.includes(tok))) return false;
    }
    return true;
  });

  if (!filtered.length) {
    list.appendChild(mk('div', 'empty', adminUsersCache.length ? 'ไม่พบรายชื่อผู้ใช้ที่ตรงกับการค้นหา/ตัวกรอง' : 'ยังไม่มีข้อมูลผู้ใช้ในระบบ'));
    return;
  }

  for (const r of filtered) {
    const isSelf = !!(user && (
      r.id === user.id ||
      (user.email && r.email && String(user.email).toLowerCase().trim() === String(r.email).toLowerCase().trim())
    ));
    const role = getUserRole(r);
    const active = isUserActive(r);
    const dispName = r.username || (r.email || '').split('@')[0] || 'ไม่ระบุชื่อ';

    const isRowInactive = (r.status === 'rejected' || !active);
    const row = mk('div', 'adminUserRow' + (isRowInactive ? ' isInactive' : ''));
    row.dataset.userId = r.id;
    row.dataset.role = role;
    row.dataset.active = String(active);
    row.dataset.status = r.status || 'approved';

    const info = mk('div', 'adminUserInfo');
    const titleLine = mk('div', 'adminUserTitle');
    titleLine.appendChild(mk('span', null, dispName));
    if (isSelf) titleLine.appendChild(mk('span', 'badge dim', 'คุณ'));
    titleLine.appendChild(mk('span', role === 'admin' ? 'badge adminRoleBadge' : 'badge dim adminRoleBadge', role === 'admin' ? '🛡️ Admin' : '👤 User'));

    if (r.status === 'pending') {
      titleLine.appendChild(mk('span', 'badge', '⏳ รออนุมัติ'));
    } else if (r.status === 'rejected') {
      titleLine.appendChild(mk('span', 'badge red', '⛔ ปฏิเสธแล้ว'));
    } else {
      titleLine.appendChild(mk('span', active ? 'badge green adminActiveBadge' : 'badge red adminActiveBadge', active ? '🟢 ใช้งานปกติ' : '🔴 ปิดใช้งาน'));
    }

    const createdStr = r.created_at ? ' · สมัคร ' + new Date(r.created_at).toLocaleDateString('th-TH') : '';
    const subLine = mk('div', 'adminUserSub', (r.email || '') + createdStr);
    info.append(titleLine, subLine);

    const actions = mk('div', 'adminUserActions');

    // Role Switcher (admin <-> user)
    const roleSelect = mk('select', 'adminRoleSelect');
    roleSelect.setAttribute('aria-label', `เปลี่ยนสิทธิ์ของ ${dispName}`);
    const optUser = mk('option', null, '👤 สิทธิ์: User');
    optUser.value = 'user';
    const optAdmin = mk('option', null, '🛡️ สิทธิ์: Admin');
    optAdmin.value = 'admin';
    roleSelect.append(optUser, optAdmin);
    roleSelect.value = role;
    if (isSelf) {
      roleSelect.disabled = true;
      roleSelect.title = 'ไม่สามารถลดสิทธิ์บัญชีของตัวเองได้';
    } else {
      roleSelect.onchange = () => {
        const nextRole = roleSelect.value === 'admin' ? 'admin' : 'user';
        if (nextRole === role) return;
        confirmAdminRoleChange(r, nextRole, () => { roleSelect.value = role; });
      };
    }
    actions.appendChild(roleSelect);

    const validAdminUid = (user && !user.isLocal && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id)) ? user.id : null;

    // Enable / Disable Account Toggle (is_active) - for approved users
    if (r.status === 'approved') {
      const toggleBtn = btn(
        active ? '🚫 ปิดการใช้งาน' : '✅ เปิดการใช้งาน',
        async () => {
          toggleBtn.disabled = true;
          await updateUserProfileByAdmin(
            r,
            { is_active: !active },
            !active ? `เปิดการใช้งานบัญชี ${dispName} แล้ว ✔` : `ระงับการใช้งานบัญชี ${dispName} แล้ว`
          );
          toggleBtn.disabled = false;
        },
        (active ? 'danger small toggleActiveBtn' : 'primary small toggleActiveBtn')
      );
      if (isSelf) {
        toggleBtn.disabled = true;
        toggleBtn.title = 'ไม่สามารถปิดการใช้งานบัญชีของตัวเองได้';
      }
      actions.appendChild(toggleBtn);
    }

    // Quick Approve / Reject for pending or rejected accounts
    if (!isSelf && r.status !== 'approved') {
      actions.appendChild(btn('✔ อนุมัติ', async () => {
        await updateUserProfileByAdmin(
          r,
          { status: 'approved', is_active: true, approved_at: new Date().toISOString(), approved_by: validAdminUid },
          `อนุมัติ ${dispName} แล้ว ✔`
        );
      }, 'primary small adminApproveBtn'));
    }
    if (!isSelf && r.status === 'pending') {
      actions.appendChild(btn('✖ ปฏิเสธ', async () => {
        await updateUserProfileByAdmin(
          r,
          { status: 'rejected', is_active: false, approved_at: null, approved_by: validAdminUid },
          `ปฏิเสธ ${dispName} แล้ว`
        );
      }, 'small adminRejectBtn'));
    }

    row.append(info, actions);
    list.appendChild(row);
  }
}

async function fetchAdminUsers(showToastOnRefresh = false) {
  if (!requireAdmin()) return;
  adminLoading = true;
  renderAdminUserList();

  // Clear any stale mock user cache
  try {
    localStorage.removeItem('nightChordbook.localAdminUsers.v1');
  } catch {}

  if (sb) {
    try {
      const { data, error } = await sb.from('profiles').select('*').order('created_at', { ascending: false });
      adminLoading = false;
      if (error) {
        const list = $('#adminUserList');
        if (list) {
          list.replaceChildren(mk('div', 'err', 'โหลดรายชื่อผู้ใช้จากคลาวด์ไม่สำเร็จ: ' + error.message));
        }
        return;
      }
      adminUsersCache = Array.isArray(data) ? data : [];
      pendingCount = adminUsersCache.filter(u => u.status === 'pending').length;
      paintAcct();
      renderAdminStats();
      renderAdminUserList();
      if (showToastOnRefresh) {
        toast(`อัปเดตรายชื่อผู้ใช้แล้ว ✔ (พบ ${adminUsersCache.length} บัญชี)`);
      }
      return;
    } catch (err) {
      adminLoading = false;
      const list = $('#adminUserList');
      if (list) list.replaceChildren(mk('div', 'err', 'เกิดข้อผิดพลาดในการโหลดข้อมูลผู้ใช้'));
      return;
    }
  }

  adminLoading = false;
  adminUsersCache = user ? [
    {
      id: user.id,
      email: user.email,
      username: user.username || (user.email || '').split('@')[0],
      role: getUserRole(user),
      is_admin: isAdminUser(),
      is_active: isUserActive(user),
      status: approval || 'approved',
      created_at: new Date(user.createdAt || Date.now()).toISOString()
    }
  ] : [];
  pendingCount = adminUsersCache.filter(u => u.status === 'pending').length;
  paintAcct();
  renderAdminStats();
  renderAdminUserList();
  if (showToastOnRefresh) toast('อัปเดตรายชื่อผู้ใช้แล้ว ✔');
}

function openAdminUsersView(opts = {}) {
  if (!requireAdmin()) return false;
  activeSetlistContext = null;
  show('admin', opts.push !== false);
  fetchAdminUsers(false);
  return true;
}

if ($('#adminNavBtn')) $('#adminNavBtn').onclick = () => openAdminUsersView();
if ($('#adminRefreshBtn')) $('#adminRefreshBtn').onclick = () => fetchAdminUsers(true);
if ($('#adminSearchInput')) {
  $('#adminSearchInput').oninput = e => {
    adminSearchQuery = e.target.value || '';
    const clr = $('#adminSearchClearBtn');
    if (clr) clr.hidden = !adminSearchQuery.trim();
    renderAdminUserList();
  };
}
if ($('#adminSearchClearBtn')) {
  $('#adminSearchClearBtn').onclick = () => {
    adminSearchQuery = '';
    const inp = $('#adminSearchInput');
    if (inp) {
      inp.value = '';
      inp.focus();
    }
    $('#adminSearchClearBtn').hidden = true;
    renderAdminUserList();
  };
}
/* ==============================================================================
 * 12.5) User Guide & Version Release Notice System
 * ============================================================================== */
const CURRENT_VERSION = 'v2.9.4';
const RELEASE_DATE = '11 ธ.ค. 2026';

const RELEASE_NOTICES = [
  {
    version: 'v2.9.4',
    date: '11 ธ.ค. 2026',
    title: 'แท็บเตรียมเพลงของห้องซิงก์ทั้งวง + อิงหน้าจอ Host เต็มรูปแบบ (Self-Healing Live Room)',
    items: [
      {
        title: '📑 แท็บเตรียมเพลงของห้อง (Room Song Tabs) ซิงก์ทั้งวงเมื่อ Host สลับแท็บ',
        desc: 'Host กด "＋ แท็บใหม่" หรือกด "📌 ไว้รอ" เพื่อเตรียมเพลงขอคิวถัดไปล่วงหน้าบนแถบแท็บของห้องโดยไม่ขัดจังหวะเพลงที่กำลังเล่น และเมื่อแตะสลับแท็บ หน้าจอสมาชิกทั้งวงจะเปลี่ยนตามทันที'
      },
      {
        title: '👑 อิงหน้าจอเจ้าของห้องเป็นหลัก (Image / Text & เปลี่ยนคีย์สดทั้งวง)',
        desc: 'ไม่ว่า Host จะเปิดดูแบบรูปภาพ (🖼️) หรือรูปแบบ Text (📝) รวมถึงทดคีย์ ±12 ครึ่งเสียง และสลับเครื่องหมาย ♯/♭ ทั้งบนหน้าห้องปกติและโหมดขยายเต็มจอ (Lightbox) หน้าจอสมาชิกจะแสดงตรงกับ Host แบบเรียลไทม์'
      },
      {
        title: '⚡ แปลงรูปคอร์ดเป็น Text ซิงก์อัตโนมัติ & จำคีย์แยกตามแท็บเพลง',
        desc: 'เมื่อ Host สลับเพลงที่มีเฉพาะรูปภาพเป็นโหมด Text ระบบจะแกะคอร์ดและส่งเนื้อคอร์ดให้สมาชิกทั้งวงเห็นพร้อมปรับคีย์ตามทันที พร้อมจำค่าคีย์ที่ทดไว้แยกแต่ละแท็บเพลงไม่รีเซ็ตหายเมื่อสลับไปมา'
      },
      {
        title: '🛠️ ตรวจสอบและแก้ไขบั๊กครบวงจร (Live Room, Lightbox, DB Constraint & Friends)',
        desc: 'รองรับการทดคีย์ ±12 เต็มอ็อกเทฟบน Cloud DB, แก้ไขโหมดเต็มจอไม่ให้เด้งปิดเมื่อ Host สลับเป็น Text, ป้องกันปุ่มค้นหาด่วนเด้งออกจากห้อง Live และแก้ไขการตอบรับเพื่อนโหมด Local Demo'
      }
    ]
  },
  {
    version: 'v2.8.5',
    date: '8 ธ.ค. 2026',
    title: 'อัปเกรด AI แกะคอร์ด Gemini 2.5 Flash เร็วขึ้น 3 เท่า + เชื่อมต่อ OpenTyphoon OCR ภาษาไทย',
    items: [
      {
        title: '⚡ Gemini 2.5 Flash โหมดเร็วพิเศษ (~3.5 วินาที) & วางคอร์ดตรงพยางค์ยิ่งขึ้น',
        desc: 'ปรับจูนการประมวลผลและ Prompt ใหม่ให้แทรกคอร์ดตรงพยางค์ภาษาไทยครบทุกท่อน พร้อมใช้งานร่วมกันผ่านเซิร์ฟเวอร์กลาง (Edge Function) สำหรับสมาชิกทุกคนโดยไม่ต้องกรอก API Key เอง'
      },
      {
        title: '🌪️ เชื่อมต่อ OpenTyphoon OCR (typhoon-ocr) แม่นภาษาไทย + ระบบ Fallback อัตโนมัติ',
        desc: 'เพิ่มเอนจิน OpenTyphoon OCR พร้อมขยายภาพ 1600px อัตโนมัติเพื่อความแม่นยำของสระและวรรณยุกต์ไทย สามารถเลือกใช้งานตรงจากหน้าตั้งค่า หรือทำงานเป็นตัวสำรองอัตโนมัติเมื่อ Gemini มีปัญหา'
      },
      {
        title: '🔄 ล้างแคช OCR เก่าอัตโนมัติ & ปุ่ม "🧪 ทดสอบ API" ในหน้าตั้งค่า',
        desc: 'เมื่อเปิดใช้งาน Vision AI ระบบจะอัปเกรดผลแกะคอร์ดที่เคยแคชจาก Offline OCR เดิมให้อัตโนมัติ พร้อมปุ่มทดสอบการเชื่อมต่อ Gemini / Typhoon / OpenAI ได้ทันทีในคลิกเดียว'
      },
      {
        title: '🔎 ระบบเดาชื่อเพลงอัจฉริยะขณะพิมพ์ (Fast Autocomplete)',
        desc: 'แนะนำชื่อเพลงและศิลปินแบบเรียลไทม์ด้วย Web Worker ช่วยค้นหาเพลงเข้าเซ็ตลิสต์ได้ไวขึ้นโดยไม่หน่วงหน้าจอ'
      }
    ]
  },
  {
    version: 'v2.8.0',
    date: '29 พ.ย. 2026',
    title: 'ระบบ Self-Healing Live Room (ต่อสัญญาณอัตโนมัติไม่หลุดกลางเวที) + แก้ไขบั๊กครบวงจร',
    items: [
      {
        title: '🔄 Self-Healing Live Room & Watchdog Auto-Reconnect',
        desc: 'เมื่อสัญญาณเน็ตกระตุกหรือสลับหน้าจอ ระบบต่อท่อซิงก์ใหม่ให้อัตโนมัติพร้อมดึงเพลง คีย์ และเซ็ตล่าสุดจากฐานข้อมูลทุก 4.5 วินาที โดยไม่ต้องกดออกแล้วเข้าห้องใหม่'
      },
      {
        title: '⚡ ปุ่ม "ซิงก์ทันที" (สมาชิก) & "ส่งซิงก์ซ้ำให้ทั้งวง" (Host) + สถานะสัญญาณสด',
        desc: 'แสดงแถบสถานะ 🟢 ซิงก์ปกติ / 🟡 กำลังต่อสัญญาณใหม่ / 🔴 ออฟไลน์ พร้อมปุ่มกดซิงก์ด่วนในคลิกเดียวและระบบล็อกหน้าจอเปิดค้าง (WakeLock) ตลอดเวลาที่อยู่ในห้อง Live'
      },
      {
        title: '🔑 แก้ไขการเข้าห้องด้วยโค้ด 6 หลัก, โหมดเต็มจอ และระบบค้นหา DB-First',
        desc: 'รองรับการเข้าห้อง Live ด้วยรหัส 6 หลักบน Cloud 100%, ซิงก์รูปภาพเต็มจอ (Lightbox) ตาม Host ทันที, ค้นหา DB-First + Chordtabs ไม่บล็อกผลลัพธ์ใหม่ และดึงประวัติคำค้นเป็น Dropdown'
      },
      {
        title: '🛠️ แก้ไขบั๊กการจัดการเพลงและเพลย์ลิสต์แบบกลุ่ม (QA Full Pass)',
        desc: 'แก้ไขการเพิ่ม/ลบเพลงหลายรายการในคลัง เพลย์ลิสต์ และห้อง Live, การลากจัดลำดับเพลง และการจำตำแหน่งเลื่อนของคิวเพลงไม่ให้เด้งกลับรายการที่ 1'
      }
    ]
  },
  {
    version: 'v2.7.0',
    date: '26 พ.ย. 2026',
    title: 'เสถียรภาพ API 100%, ปรับแต่งหน้าจอ iPad แนวตั้ง/แนวนอน & แจ้งอัปเดตใน Notice',
    items: [
      {
        title: '🔌 แกะเพลงผ่าน API เสถียร 100% ไม่หลุดกลางทาง',
        desc: 'เพิ่มระบบ Timeout, Retry อัตโนมัติ, ย่อขนาดภาพก่อนส่ง และป้องกันการยิง API ซ้ำซ้อน พร้อม Fallback ไป Spatial OCR ทันทีหากเครือข่ายมีปัญหา'
      },
      {
        title: '⚡ ค้นหา → ดึงภาพ → แกะคอร์ดต่อเนื่องอัตโนมัติ',
        desc: 'กดเลือกเพลงจากผลการค้นหาแล้วดึงภาพพร้อมแกะคอร์ดในพื้นหลังแบบไม่รบกวนและไม่ซ้ำซ้อน'
      },
      {
        title: '📱 ปรับแต่งหน้าจอ iPad ทั้งแนวตั้งและแนวนอน',
        desc: 'รองรับ iPad Portrait เต็มจอ 100% และ iPad Landscape 2-Pane อิสระ พร้อมปุ่มสัมผัสขนาดใหญ่ 44px+ และ Safe-Area iPadOS'
      },
      {
        title: '📢 แจ้งเตือนอัปเดตแอปทุกครั้งใน Notice',
        desc: 'เมื่อมีเวอร์ชันใหม่หรือ Service Worker อัปเดต ระบบจะแจ้งเตือนผ่าน Notice ทันทีโดยไม่กระทบการทำงานพื้นหลังเดิม'
      }
    ]
  },
  {
    version: 'v2.6.0',
    date: '25 พ.ย. 2026',
    title: 'อัปเกรด Vision AI (Gemini 3.8 Flash Low) + Precision ChordPro & Auto-Parse',
    items: [
      {
        title: '⚡ Google Gemini 3.8 Flash (Low Thinking Mode)',
        desc: 'ประมวลผลแกะรูปภาพคอร์ดแท็บได้เร็วขึ้นระดับเสี้ยววินาที ประหยัด Token สูงสุด ลดต้นทุนและ Latency ลงกว่า 40–50%'
      },
      {
        title: '🎯 ระบบ Side-by-Side Verify & Teach (เทียบภาพ/สอนระบบ)',
        desc: 'หน้าจอตรวจแก้เทียบภาพต้นฉบับทางซ้ายกับกล่อง ChordPro ทางขวา พร้อมระบบ Diff Learning บันทึกคำที่มักแกะผิดลง chord_parser_memory'
      },
      {
        title: '🎼 ChordTextViewer วางคอร์ดลอยเหนือพยางค์แม่นยำ',
        desc: 'แสดงคอร์ดลอยตรงพยางค์ภาษาไทย 100% ด้วย CSS Inline-flex ไม่ใช้การนับ Spacebar พร้อมปรับคีย์ ±12 ครึ่งเสียง ทั้งคอร์ด Slash และคอร์ดซับซ้อน'
      },
      {
        title: '⚡ Auto-Parse on Open (แกะคอร์ดอัตโนมัติ)',
        desc: 'เปิดเพลงที่มีรูปภาพปุ๊บ ระบบสั่ง AI ประมวลผลในพื้นหลังให้อัตโนมัติทันที พร้อมสลับดูคอร์ดตัวหนังสือที่ปรับคีย์ได้ทันที'
      },
      {
        title: '📖 User Guide & Version Notice',
        desc: 'เพิ่มคู่มือแนะนำปุ่มฟังก์ชันสำคัญบนหน้า Login และ Header พร้อมระบบแจ้งเตือนอัปเดตเวอร์ชันใหม่ทุกครั้ง'
      }
    ]
  },
  {
    version: 'v2.5.0',
    date: '24 พ.ย. 2026',
    title: 'ระบบ Live Room ซิงก์คอร์ดเรียลไทม์ & iPad Stage Mode & MIDI Footswitch',
    items: [
      {
        title: '🎤 Live Room',
        desc: 'ห้องเล่นสดซิงก์คอร์ดและคีย์เพลงแบบเรียลไทม์ทั้งวง พร้อมระบบเชิญเพื่อนเข้าห้องซ้อมด้วยคลิกเดียว'
      },
      {
        title: '🎹 MIDI Footswitch',
        desc: 'รองรับการเชื่อมต่อแป้นเหยียบ MIDI แป้นคีย์บอร์ด หรือตัวจำลองสัญญาณ เพื่อเปลี่ยนเพลงและเลื่อนหน้าคอร์ด'
      },
      {
        title: '📱 iPad Stage & Focus Mode',
        desc: 'โหมดเวทีขยายคอร์ดเต็มหน้าจอ ซ่อนเมนูด้านข้าง และมีปุ่มค้นหาเพลงต่อไปบนเวทีได้ทันที'
      }
    ]
  }
];

function openNoticeModal(force) {
  modal(`📢 ประกาศการอัปเดตระบบ — ${CURRENT_VERSION}`, (box, close) => {
    const wrap = mk('div');
    const headerBanner = mk('div', 'noticeBanner');
    headerBanner.innerHTML = `
      <div>
        <div style="font-weight:700; font-size:1.05rem; color:#10b981; margin-bottom:2px">🚀 Mellow Chords ${escapeHtml(CURRENT_VERSION)}</div>
        <div style="font-size:0.82rem; color:#a1a1aa">อัปเดตล่าสุดเมื่อ ${escapeHtml(RELEASE_DATE)}</div>
      </div>
      <span class="guideBtnBadge">ล่าสุด</span>
    `;
    wrap.appendChild(headerBanner);

    const titleEl = mk('h3');
    titleEl.style.margin = '14px 0 10px';
    titleEl.style.fontSize = '1rem';
    titleEl.textContent = RELEASE_NOTICES[0].title;
    wrap.appendChild(titleEl);

    const list = mk('div', 'noticeList');
    RELEASE_NOTICES[0].items.forEach(it => {
      const card = mk('div', 'noticeItem');
      card.innerHTML = `
        <div class="noticeItemTitle">${escapeHtml(it.title)}</div>
        <div class="noticeItemDesc">${escapeHtml(it.desc)}</div>
      `;
      list.appendChild(card);
    });
    wrap.appendChild(list);

    const btnRow = mk('div', 'row');
    btnRow.style.marginTop = '16px';
    btnRow.style.justifyContent = 'space-between';

    const guideBtn = btn('📖 เปิดคู่มือการใช้งาน (User Guide)', () => {
      close();
      openUserGuideModal();
    }, 'small secondary');

    const okBtn = btn('✓ รับทราบและเริ่มใช้งาน', () => {
      LS.set('mellowchords.lastSeenVersion', CURRENT_VERSION);
      close();
    }, 'small primary');

    btnRow.append(guideBtn, okBtn);
    wrap.appendChild(btnRow);
    box.appendChild(wrap);
  });
}

function openUserGuideModal() {
  modal('📖 คู่มือการใช้งาน & แนะนำปุ่มสำคัญ (User Guide)', (box, close) => {
    const wrap = mk('div');
    wrap.style.maxHeight = '72vh';
    wrap.style.overflowY = 'auto';
    wrap.style.paddingRight = '4px';

    const intro = mk('p', 'small dim');
    intro.style.lineHeight = '1.5';
    intro.style.marginBottom = '16px';
    intro.textContent = 'Mellow Chords ออกแบบมาเพื่อให้นักดนตรีเปิดคอร์ด แกะเพลง ปรับคีย์ และซิงก์เล่นสดในวงได้อย่างรวดเร็ว ด้านล่างนี้คือคำอธิบายปุ่มสำคัญทั้งหมดที่คุณสามารถใช้งานได้ครับ:';
    wrap.appendChild(intro);

    const sections = [
      {
        title: '🎸 1. ระบบแกะคอร์ดด้วย Vision AI & ตรวจสอบเทียบภาพ',
        items: [
          {
            badge: '🎯 เทียบภาพ/สอนระบบ',
            name: 'ปุ่มตรวจสอบและสอนระบบ (Side-by-Side Calibration)',
            desc: 'เปิดหน้าต่างคู่ขนาน: ฝั่งซ้ายคือรูปภาพคอร์ดแท็บต้นฉบับ ฝั่งขวาคือกล่อง ChordPro ที่แก้ไขได้ เพื่อตรวจเช็กตำแหน่งคอร์ดให้ตรงพยางค์ 100%'
          },
          {
            badge: '🔄 ลองแกะใหม่',
            name: 'ปุ่ม Re-parse ด้วย Vision AI',
            desc: 'สั่งให้ AI (Gemini 3.8 Flash Low) สแกนอ่านรูปภาพใหม่แบบทันควัน พร้อมนำกฎที่เคยสอนระบบไว้มาช่วยจัดตำแหน่งให้แม่นยำยิ่งขึ้น'
          },
          {
            badge: '🎓 บันทึกและสอนระบบ',
            name: 'ปุ่มบันทึกการเรียนรู้ (Diff Learning)',
            desc: 'บันทึกเพลงที่ตรวจแล้ว และดึงคำที่เคยแก้ผิดเข้าสู่ฐานข้อมูล chord_parser_memory เพื่อให้ AI ไม่ทำผิดซ้ำในเพลงต่อๆ ไป'
          },
          {
            badge: '📝 ข้อความคอร์ด / 📷 รูปภาพ',
            name: 'ปุ่มสลับโหมดการดูคอร์ด (Dual View Mode)',
            desc: 'สลับระหว่างดูรูปภาพคอร์ดแท็บต้นฉบับ กับดูข้อความคอร์ด ChordPro ที่มีคอร์ดลอยเหนือพยางค์และปรับคีย์ได้'
          },
          {
            badge: '− / + / รีเซ็ต',
            name: 'ปุ่มปรับคีย์เพลง (Transpose ±12 Semitones)',
            desc: 'เพิ่มหรือลดคีย์เพลงได้แบบเรียลไทม์ถึง 1 อ็อกเทฟเต็ม รองรับคอร์ดปกติ, Slash Chord (เช่น G/B), และเลือกแสดงแบบ # หรือ b'
          },
          {
            badge: '⚡ Auto-Parse on Open',
            name: 'สวิตช์แกะคอร์ดอัตโนมัติเมื่อเปิดเพลง',
            desc: 'เมื่อเปิดเพลงที่เป็นรูปภาพ ระบบจะสั่ง AI ประมวลผลในพื้นหลังให้อัตโนมัติทันที สะดวกโดยไม่ต้องกดปุ่มเอง'
          }
        ]
      },
      {
        title: '🎤 2. ระบบห้องซ้อมสด & วงดนตรี (Live Room & Band)',
        items: [
          {
            badge: '🎤 Live',
            name: 'ปุ่มเข้าห้อง Live Room',
            desc: 'ห้องแสดงสดและซ้อมดนตรีแบบเรียลไทม์ หัวหน้าห้องเปลี่ยนเพลงหรือปรับคีย์ สมาชิกทุกคนในห้องจะเปลี่ยนตามทันที'
          },
          {
            badge: '＋ แท็บใหม่ / 📌 ไว้รอ',
            name: 'แท็บเตรียมเพลงของห้อง (ซิงก์ทั้งวงตามหน้าจอ Host)',
            desc: 'Host เปิดแท็บเตรียมเพลงล่วงหน้าไว้รอได้โดยไม่กวนเพลงปัจจุบัน เมื่อแตะสลับแท็บ สลับดูรูปภาพ/Text หรือเปลี่ยนคีย์ หน้าจอสมาชิกทั้งวงจะเปลี่ยนตามทันที'
          },
          {
            badge: '👥 เพื่อน/วง',
            name: 'ปุ่มจัดการเพื่อนและวงดนตรี (Friends & Band Groups)',
            desc: 'ค้นหาเพื่อนนักดนตรี สร้างกลุ่มวงดนตรี และกดชวนสมาชิกทั้งวงเข้าห้อง Live Room ได้ในคลิกเดียว'
          },
          {
            badge: '📱 โหมดเวที',
            name: 'ปุ่ม iPad Stage & Focus Mode',
            desc: 'ขยายคอร์ดเต็มหน้าจอ ซ่อนแถบเครื่องมือรกตา เหมาะสำหรับวางบนขาตั้งโน้ต พร้อมปุ่มค้นหาเพลงถัดไปได้อย่างรวดเร็ว'
          },
          {
            badge: '⏱️ เมโทรนอม / BPM',
            name: 'ปุ่มเครื่องเคาะจังหวะ (Metronome)',
            desc: 'เปิดเสียงเคาะจังหวะตามความเร็ว BPM ที่บันทึกไว้ในเพลงหรือเซ็ตลิสต์'
          },
          {
            badge: '🎹 MIDI Footswitch',
            name: 'ปุ่มตั้งค่าแป้นเหยียบ MIDI',
            desc: 'เชื่อมต่อแป้นเหยียบ Bluetooth หรือ USB เพื่อเหยียบเปลี่ยนเพลงและเลื่อนหน้าคอร์ดโดยไม่ต้องปล่อยมือจากเครื่องดนตรี'
          }
        ]
      },
      {
        title: '📚 3. การจัดการคลังเพลง & บัญชีผู้ใช้งาน',
        items: [
          {
            badge: '🌐 ค้นออนไลน์',
            name: 'ปุ่มค้นหาคอร์ดออนไลน์',
            desc: 'ค้นหาคอร์ดเพลงจากเว็บคอร์ดแท็บชั้นนำและบันทึกเข้าคลังเพลงส่วนตัวได้ทันที'
          },
          {
            badge: '➕ เพิ่มเพลง / 📋 วางคอร์ด',
            name: 'ปุ่มสร้างเพลงใหม่',
            desc: 'พิมพ์เนื้อเพลงเอง หรือวางเนื้อเพลงที่มีคอร์ด เพื่อจัดรูปแบบและบันทึกเก็บไว้'
          },
          {
            badge: '🎼 เซ็ตเพลง (Playlist)',
            name: 'ปุ่มสร้างเซ็ตเพลง',
            desc: 'จัดชุดเพลงสำหรับเล่นในแต่ละงานหรือวันซ้อม พร้อมเรียงลำดับและกำหนด BPM ได้'
          },
          {
            badge: '⬇ สำรอง / ⬆ นำเข้า',
            name: 'ปุ่มสำรองและนำเข้าข้อมูล (Backup & Restore)',
            desc: 'ดาวน์โหลดไฟล์ .json เก็บไว้เพื่อความปลอดภัย หรือนำเข้าข้อมูลเพลงและเซ็ตลิสต์ข้ามอุปกรณ์'
          },
          {
            badge: '👤 เข้าสู่ระบบ',
            name: 'ปุ่มบัญชีและระบบคลาวด์',
            desc: 'เข้าสู่ระบบด้วยบัญชีวงเพื่อซิงก์ข้อมูลอัตโนมัติ หรือใช้งานในเครื่องแบบออฟไลน์ 100%'
          }
        ]
      }
    ];

    sections.forEach(sec => {
      const secBox = mk('div', 'guideSection');
      const secTitle = mk('div', 'guideSectionTitle', sec.title);
      const grid = mk('div', 'guideGrid');

      sec.items.forEach(it => {
        const card = mk('div', 'guideCard');
        card.innerHTML = `
          <div class="guideBtnTitle">
            <span class="guideBtnBadge">${escapeHtml(it.badge)}</span>
            <span>${escapeHtml(it.name)}</span>
          </div>
          <div class="guideBtnDesc">${escapeHtml(it.desc)}</div>
        `;
        grid.appendChild(card);
      });

      secBox.append(secTitle, grid);
      wrap.appendChild(secBox);
    });

    const bottomRow = mk('div', 'row');
    bottomRow.style.marginTop = '16px';
    bottomRow.style.justifyContent = 'flex-end';
    bottomRow.appendChild(btn('✕ ปิดคู่มือ', () => close(), 'small primary'));
    wrap.appendChild(bottomRow);

    box.appendChild(wrap);
  });
}

function checkVersionNotice() {
  try {
    if (typeof navigator !== 'undefined' && navigator.webdriver) return;
    const last = LS.get('mellowchords.lastSeenVersion', '');
    const navBtn = $('#noticeNavBtn');
    if (last !== CURRENT_VERSION) {
      if (navBtn) navBtn.textContent = `📢 ${CURRENT_VERSION} • ใหม่`;
      setTimeout(() => {
        if (document.querySelector('.modal')) return;
        if (navBtn) navBtn.textContent = `📢 ${CURRENT_VERSION}`;
        openNoticeModal(false);
      }, 1000);
    } else if (navBtn) {
      navBtn.textContent = `📢 ${CURRENT_VERSION}`;
    }
  } catch {}
}

if ($('#userGuideNavBtn')) $('#userGuideNavBtn').onclick = () => openUserGuideModal();
if ($('#noticeNavBtn')) $('#noticeNavBtn').onclick = () => {
  const navBtn = $('#noticeNavBtn');
  if (navBtn) navBtn.textContent = `📢 ${CURRENT_VERSION}`;
  openNoticeModal(true);
};
$('#acct').onclick = () => openAcct();

function signInLocalProfile(email, forceAdmin = false) {
  const cleanEmail = (email || 'musician@local').trim();
  const isAdmin = forceAdmin || /^(admin|bierbebad)(@|$)/i.test(cleanEmail);
  const localProfile = {
    id: 'local-' + hash(cleanEmail),
    email: cleanEmail,
    role: isAdmin ? 'admin' : 'user',
    is_admin: isAdmin,
    is_active: true,
    status: 'approved',
    isLocal: true,
    createdAt: Date.now()
  };
  LS.set(K.localUser, localProfile);
  user = localProfile;
  profile = localProfile;
  approval = 'approved';
  setStatus('ok');
  paintAcct();
}

function openAcct(opts = {}) {
  const requiredGate = Boolean(opts && opts.required && (!user || user.isLocal));
  modal(requiredGate ? '🔐 เข้าสู่ระบบ / สมัครสมาชิกเพื่อใช้งาน' : '👤 บัญชีผู้ใช้ & ตั้งค่า', (box, close, ov) => {
    if (requiredGate && ov) ov.id = 'requiredLoginModal';
    const body = mk('div');
    box.appendChild(body);
    const draw = () => {
      body.replaceChildren();
      if (requiredGate && ov) {
        const closeBtn = ov.querySelector('.mclose');
        const mustLock = !user || user.isLocal || user.local;
        if (closeBtn) closeBtn.hidden = mustLock;
        ov.onclick = e => {
          if (e.target === ov && !mustLock) close();
        };
      }

      const noticeBox = mk('div', 'noticeBanner');
      const noticeText = mk('div');
      noticeText.innerHTML = `📢 <b>อัปเดตระบบ ${escapeHtml(CURRENT_VERSION)}:</b> ${escapeHtml(RELEASE_NOTICES[0] ? RELEASE_NOTICES[0].title : '')}`;
      noticeBox.append(
        noticeText,
        btn('ดูประกาศอัปเดต', () => { close(); openNoticeModal(true); }, 'small primary')
      );
      body.appendChild(noticeBox);

      const guideBox = mk('div', 'userGuideBanner');
      const guideText = mk('div');
      guideText.innerHTML = '📖 <b>คู่มือการใช้งาน &amp; แนะนำปุ่มสำคัญ</b> (เข้าใจง่ายใน 1 นาที พร้อมบอกหน้าที่ทุกปุ่ม)';
      guideBox.append(
        guideText,
        btn('เปิดคู่มือ', () => { close(); openUserGuideModal(); }, 'small')
      );
      body.appendChild(guideBox);

      const pwaBox = mk('div', 'installBanner');
      pwaBox.append(
        mk('div', null, '📲 ติดตั้งแอปลงจอมือถือ/แท็บเล็ต (ใช้งานออฟไลน์ 100%)'),
        btn('วิธีติดตั้ง', installPWA, 'primary small')
      );
      body.appendChild(pwaBox);

      if (typeof openMidiSettingsModal === 'function') {
        const midiBox = mk('div', 'installBanner');
        midiBox.style.marginTop = '8px';
        midiBox.append(
          mk('div', null, '🎹 ตั้งค่า MIDI Footswitch (เหยียบเปลี่ยนเพลง / MIDI Learn / จำลองสัญญาณ)'),
          btn('⚙️ ตั้งค่า MIDI', () => {
            close();
            openMidiSettingsModal();
          }, 'small')
        );
        body.appendChild(midiBox);
      }

      const accTitle = mk('label', null, '👤 บัญชีผู้ใช้งาน');
      accTitle.style.marginTop = '4px';
      body.appendChild(accTitle);

      if (user) {
        const userCard = mk('div', 'card');
        userCard.style.padding = '14px';
        const modeBadge = user.isLocal
          ? `<span class="badge green">📱 โหมดโปรไฟล์ในเครื่อง (${isAdminUser() ? '🛡️ แอดมิน' : '👤 ผู้ใช้'})</span>`
          : !isUserActive(profile) ? `<span class="badge red">🚫 บัญชีถูกระงับการใช้งาน — ปิดการซิงก์คลาวด์</span>`
          : approval === 'pending' ? `<span class="badge">⏳ รอแอดมินอนุมัติ — ยังไม่ซิงก์คลาวด์</span>`
          : approval === 'rejected' ? `<span class="badge">⛔ บัญชีไม่ได้รับการอนุมัติ</span>`
          : `<span class="badge">☁️ เชื่อมต่อบัญชีคลาวด์แล้ว${isAdminUser() ? ' · 🛡️ แอดมิน' : ' · 👤 ผู้ใช้ทั่วไป'}</span>`;

        userCard.innerHTML = `
          <div style="font-weight:700; font-size:1.05rem; margin-bottom:6px">${escapeHtml(user.email || '')}</div>
          <div style="margin-bottom:12px">${modeBadge}</div>
        `;

        const btnRow = mk('div', 'row');
        if (isAdminUser()) {
          btnRow.appendChild(btn('👥 จัดการผู้ใช้ทั้งหมด', () => {
            close();
            openAdminUsersView();
          }, 'primary small adminManageUsersBtn'));
          btnRow.appendChild(btn(`🛡️ อนุมัติผู้สมัคร${pendingCount ? ' (' + pendingCount + ')' : ''}`, () => openApprovals(), 'small'));
        }
        if (user.isLocal) {
          btnRow.appendChild(
            btn(isAdminUser() ? '👤 สลับเป็นสิทธิ์ User (ทดสอบ)' : '🛡️ สลับเป็นสิทธิ์ Admin (ทดสอบ)', () => {
              signInLocalProfile(user.email, !isAdminUser());
              toast(isAdminUser() ? 'สลับเป็นสิทธิ์ Admin แล้ว 🛡️' : 'สลับเป็นสิทธิ์ User แล้ว 👤');
              draw();
            }, 'small secondary')
          );
        }
        if (!user.isLocal && sb && (!isUserActive(profile) || approval === 'pending' || approval === 'rejected')) {
          btnRow.appendChild(btn('สถานะบัญชี', () => showPendingGate(), 'small'));
        }
        if (cloudOn()) {
          btnRow.appendChild(
            btn('🔄 ซิงก์คลาวด์ตอนนี้', async () => {
              await syncAll();
              toast('ซิงก์ข้อมูลเรียบร้อย ✔');
            }, 'primary small')
          );
        }
        btnRow.appendChild(
          btn('⬇ สำรองไฟล์เพลงทั้งหมด', () => $('#exportBtn').click(), 'small')
        );
        btnRow.appendChild(
          btn('ออกจากระบบ', async () => {
            await doSignOut();
            draw();
          }, 'danger small')
        );
        userCard.appendChild(btnRow);
        body.appendChild(userCard);
      } else {
        let authTab = 'signin';

        const tabWrap = mk('div', 'authTabs');
        const tabIn = btn('🔑 เข้าสู่ระบบ', () => switchTab('signin'), 'small primary');
        const tabUp = btn('📝 สมัครสมาชิกใหม่', () => switchTab('signup'), 'small secondary');
        tabWrap.append(tabIn, tabUp);

        const formArea = mk('div');

        const switchTab = t => {
          authTab = t;
          tabIn.className = t === 'signin' ? 'btn primary small' : 'btn secondary small';
          tabUp.className = t === 'signup' ? 'btn primary small' : 'btn secondary small';
          renderAuthForm();
        };

        const renderAuthForm = () => {
          formArea.replaceChildren();

          if (authTab === 'signin') {
            const subtitle = mk('div', 'small dim');
            subtitle.style.marginBottom = '10px';
            subtitle.textContent = 'เข้าสู่ระบบด้วยบัญชีคลาวด์ หรือพิมพ์ชื่อผู้ใช้เพื่อเริ่มใช้งานในเครื่อง';

            const em = mk('input');
            em.type = 'email';
            em.placeholder = 'ชื่อผู้ใช้ หรือ อีเมล (เช่น guitarist@band.com)';
            em.autocapitalize = 'none';
            em.autocomplete = 'email';

            const pw = mk('input');
            pw.type = 'password';
            pw.placeholder = 'รหัสผ่าน (อย่างน้อย 6 ตัวอักษร)';
            pw.autocomplete = 'current-password';

            const msg = mk('div', 'err');
            const b1 = btn('🔑 เข้าสู่ระบบ', () => go(false), 'primary small');
            const b2 = btn('📝 สมัครสมาชิกใหม่ (รอแอดมินอนุมัติ)', () => switchTab('signup'), 'small secondary');
            const bOffline = btn('📱 ใช้งานออฟไลน์ในเครื่อง', () => {
              close();
              toast('กำลังใช้งานโหมดออฟไลน์ในเครื่อง (เข้าสู่ระบบภายหลังเพื่อซิงก์คลาวด์ได้)');
            }, 'small ghost');

            const btnWrap = mk('div', 'row');
            btnWrap.style.flexWrap = 'wrap';
            btnWrap.append(b1, b2, bOffline);

            const switchPrompt = mk('div', 'small dim');
            switchPrompt.style.marginTop = '12px';
            switchPrompt.innerHTML = '👉 ยังไม่มีบัญชีสมาชิก? <a href="#" style="color:var(--accent); font-weight:600; text-decoration:underline">กดที่นี่เพื่อสมัครสมาชิกใหม่</a>';
            switchPrompt.querySelector('a').onclick = e => { e.preventDefault(); switchTab('signup'); };

            formArea.append(subtitle, em, pw, msg, btnWrap, switchPrompt);

            const go = async up => {
              msg.style.color = '';
              msg.textContent = '';
              const rawIdentity = em.value.trim();
              if (!rawIdentity) {
                msg.textContent = 'กรุณาใส่ชื่อผู้ใช้หรืออีเมล';
                em.focus();
                return;
              }
              const emailVal = rawIdentity.includes('@') ? rawIdentity : `${rawIdentity}@mellowchords.local`;

              if (!pw.value || pw.value.length < 6) {
                msg.textContent = 'กรุณาใส่รหัสผ่านอย่างน้อย 6 ตัวอักษร';
                pw.focus();
                return;
              }
              if (!sb) {
                msg.textContent = 'ไม่สามารถเชื่อมต่อระบบสมาชิกได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่';
                return;
              }

              b1.disabled = b2.disabled = true;
              msg.style.color = 'var(--muted)';
              msg.textContent = 'กำลังตรวจสอบกับเซิร์ฟเวอร์…';

              try {
                const c = {
                  email: emailVal,
                  password: pw.value,
                  options: up ? {
                    data: {
                      username: rawIdentity,
                      name: rawIdentity
                    }
                  } : undefined
                };
                const authPromise = up ? sb.auth.signUp(c) : sb.auth.signInWithPassword(c);
                const timeoutPromise = new Promise((_, rej) => setTimeout(() => rej(new Error('CLOUD_TIMEOUT')), 6500));
                const { data, error } = await Promise.race([authPromise, timeoutPromise]);

                msg.style.color = '';
                if (error) {
                  msg.textContent = error.message;
                  return;
                }

                if (data && data.session) {
                  user = data.session.user;
                  LS.set(K.localUser, null);
                  paintAcct();
                  await loadProfile();
                  if (!isUserActive(profile)) {
                    toast('เข้าสู่ระบบแล้ว — บัญชีนี้ถูกระงับการใช้งาน', true);
                  } else if (approval === 'pending' || approval === 'rejected') {
                    toast(up ? 'สมัครแล้ว ✔ รอแอดมินอนุมัติ' : 'เข้าสู่ระบบแล้ว — บัญชียังไม่ได้รับการอนุมัติ');
                  } else {
                    toast(up ? 'สมัครบัญชีสำเร็จ ✔' : 'เข้าสู่ระบบสำเร็จ ✔');
                    syncAll();
                  }
                  if (requiredGate) close();
                  else draw();
                } else {
                  msg.textContent = up
                    ? 'สมัครแล้ว แต่ต้องยืนยันอีเมลก่อนจึงจะเข้าสู่ระบบได้ และต้องรอแอดมินอนุมัติ'
                    : 'เข้าสู่ระบบไม่สำเร็จ (ไม่ได้รับ session จากเซิร์ฟเวอร์)';
                }
              } catch (e) {
                msg.style.color = '';
                msg.textContent = 'เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง';
              } finally {
                b1.disabled = b2.disabled = false;
              }
            };
          } else {
            // Sign Up Tab
            const subtitle = mk('div', 'small dim');
            subtitle.style.marginBottom = '10px';
            subtitle.textContent = 'สมัครสมาชิกใหม่สำหรับสมาชิกวง เพื่อซิงก์คอร์ดและเพลย์ลิสต์ร่วมกัน';

            const signupName = mk('input');
            signupName.type = 'text';
            signupName.placeholder = 'ชื่อเล่น / ชื่อเรียกในวง (เช่น โต้ง กีตาร์, นนท์ กลอง)';
            signupName.autocapitalize = 'words';

            const signupIdentity = mk('input');
            signupIdentity.type = 'text';
            signupIdentity.placeholder = 'ชื่อผู้ใช้ หรือ อีเมล (เช่น tong หรือ tong@gmail.com)';
            signupIdentity.autocapitalize = 'none';

            const signupPw = mk('input');
            signupPw.type = 'password';
            signupPw.placeholder = 'กำหนดรหัสผ่าน (อย่างน้อย 6 ตัวอักษร)';
            signupPw.autocomplete = 'new-password';

            const signupMsg = mk('div', 'err');
            const bSignup = btn('🚀 ส่งคำขอสมัครสมาชิก (รอแอดมินอนุมัติ)', () => goSignUp(), 'primary small');
            const bBack = btn('👈 กลับไปหน้าเข้าสู่ระบบ', () => switchTab('signin'), 'small secondary');

            const btnWrap = mk('div', 'row');
            btnWrap.style.flexWrap = 'wrap';
            btnWrap.append(bSignup, bBack);

            const hintBox = mk('div', 'authHintBox');
            hintBox.innerHTML = `
              💡 <b>สมัครง่ายมากใน 3 สเต็ป:</b><br>
              1. ใส่ชื่อเล่น และตั้งชื่อผู้ใช้/รหัสผ่าน<br>
              2. กดส่งคำขอสมัครสมาชิก<br>
              3. แจ้งแอดมิน (พี่เบียร์) เพื่อกดอนุมัติ แล้วเข้าใช้งานได้ทันที!
            `;

            formArea.append(subtitle, signupName, signupIdentity, signupPw, signupMsg, btnWrap, hintBox);

            const goSignUp = async () => {
              signupMsg.style.color = '';
              signupMsg.textContent = '';
              const dispName = signupName.value.trim();
              const rawId = signupIdentity.value.trim();
              const rawPw = signupPw.value;

              if (!rawId) {
                signupMsg.textContent = 'กรุณาใส่ชื่อผู้ใช้หรืออีเมล';
                signupIdentity.focus();
                return;
              }
              if (!rawPw || rawPw.length < 6) {
                signupMsg.textContent = 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร';
                signupPw.focus();
                return;
              }

              const emailVal = rawId.includes('@') ? rawId : `${rawId}@mellowchords.local`;
              const usernameVal = dispName || rawId;

              if (!sb) {
                signupMsg.textContent = 'ไม่สามารถเชื่อมต่อระบบสมัครสมาชิกได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่';
                return;
              }

              bSignup.disabled = true;
              signupMsg.style.color = 'var(--muted)';
              signupMsg.textContent = 'กำลังส่งคำขอสมัครไปยังเซิร์ฟเวอร์…';

              try {
                const signupPayload = {
                  email: emailVal,
                  password: rawPw,
                  options: {
                    data: {
                      username: usernameVal,
                      name: usernameVal,
                      display_name: usernameVal
                    }
                  }
                };
                const authPromise = sb.auth.signUp(signupPayload);
                const timeoutPromise = new Promise((_, rej) => setTimeout(() => rej(new Error('CLOUD_TIMEOUT')), 6500));
                const { data, error } = await Promise.race([authPromise, timeoutPromise]);

                signupMsg.style.color = '';
                if (error) {
                  signupMsg.textContent = 'สมัครไม่สำเร็จ: ' + error.message;
                  return;
                }

                if (data && data.session) {
                  user = data.session.user;
                  LS.set(K.localUser, null);
                  paintAcct();
                  await loadProfile();
                  toast('ส่งคำขอสมัครแล้ว ✔ รอแอดมินอนุมัติ');
                  if (requiredGate) close();
                  else draw();
                } else {
                  signupMsg.innerHTML = `
                    <div class="authSuccessBox">
                      <div style="font-weight:700; color:#10b981; margin-bottom:4px">✅ ส่งคำขอสมัครสำเร็จแล้ว!</div>
                      ชื่อบัญชี: <b>${escapeHtml(usernameVal)}</b> (${escapeHtml(emailVal)})<br>
                      ข้อมูลของคุณถูกส่งไปยังระบบรอแอดมินอนุมัติเรียบร้อยแล้ว<br>
                      👉 <b>กรุณาแจ้งแอดมินเพื่อกดอนุมัติการใช้งาน</b><br>
                      <small style="opacity:0.85; display:block; margin-top:6px">💡 เมื่อแอดมินอนุมัติแล้ว คุณสามารถเข้าสู่ระบบด้วยชื่อและรหัสผ่านนี้ได้ทันที</small>
                    </div>
                  `;
                }
              } catch (e) {
                signupMsg.style.color = '';
                signupMsg.textContent = 'เกิดข้อผิดพลาด: ' + (e.message || e);
              } finally {
                bSignup.disabled = false;
              }
            };
          }
        };

        renderAuthForm();
        body.append(tabWrap, formArea);
      }

      if (isAdminUser()) {
        const advDetails = mk('details');
        const u = mk('input'), k = mk('input');
        u.placeholder = 'Supabase Project URL (https://xxxx.supabase.co)';
        u.value = conf().url;
        k.placeholder = 'Supabase anon public key';
        k.value = conf().key;

        advDetails.append(
          mk('summary', null, '🛠️ ตั้งค่า Project URL / Key ของ Supabase (เฉพาะ Admin)'),
          mk('label', null, 'Supabase Project URL & anon key'),
          u,
          k,
          btn('บันทึกการตั้งค่าเซิร์ฟเวอร์', () => {
            LS.set(K.cfg, { url: u.value.trim(), key: k.value.trim() });
            initClient();
            paintAcct();
            draw();
            toast('บันทึกการตั้งค่าเซิร์ฟเวอร์แล้ว ✔');
          }, 'small primary')
        );
        body.appendChild(advDetails);
      }
    };
    draw();
  });
}

const BUCKET = 'chord-images';
async function getImg(id) {
  let b = await idbGet(id).catch(() => null);
  if (!b && cloudOn()) {
    try {
      const downloadPromise = sb.storage.from(BUCKET).download(user.id + '/' + id + '.jpg');
      const timeoutPromise = new Promise((_, rej) => setTimeout(() => rej(new Error('IMG_TIMEOUT')), 3500));
      const { data, error } = await Promise.race([downloadPromise, timeoutPromise]);
      if (!error && data) {
        b = data;
        idbPut(id, b).catch(() => {});
      }
    } catch {}
  }
  return b;
}

async function pushImages(m, list) {
  if (!cloudOn()) return;
  m.imgs = m.imgs || {};
  for (const s of list) {
    for (const id of s.images || []) {
      if (m.imgs[id]) continue;
      if (typeof id === 'string' && (id.startsWith('http://') || id.startsWith('https://') || id.startsWith('data:'))) continue;
      const b = await idbGet(id).catch(() => null);
      if (!b) continue;
      const contentType = (b && b.type) ? b.type : 'image/jpeg';
      const { error } = await sb.storage.from(BUCKET).upload(user.id + '/' + id + '.jpg', b, { contentType, upsert: true });
      if (error) throw error;
      m.imgs[id] = 1;
    }
  }
}

function cloudDelImgs(ids) {
  if (!cloudOn() || !ids || !ids.length) return;
  const localIds = ids.filter(i => typeof i === 'string' && i && !/^(https?:|data:|blob:)/i.test(i));
  if (!localIds.length) return;
  sb.storage.from(BUCKET).remove(localIds.map(i => user.id + '/' + i + '.jpg')).catch(() => {});
}

function needsSync() {
  if (!cloudOn()) return false;
  const m = getMeta(), f = favs(), book = loadBook(), ids = new Set(book.map(s => s.id)), P = getPls(), pids = new Set(P.map(p => p.id));
  return (
    book.some(s => !m.songs[s.id] || m.songs[s.id].h !== songH(s, f.has(s.id))) ||
    Object.keys(m.songs).some(i => !ids.has(i)) ||
    P.some(p => !m.pls[p.id] || m.pls[p.id].h !== plH(p)) ||
    Object.keys(m.pls).some(i => !pids.has(i))
  );
}

let st, syncFailCount = 0;
const schedSync = () => {
  clearTimeout(st);
  const delay = syncFailCount > 0 ? Math.min(60000, 2500 * Math.pow(2, syncFailCount)) : 2500;
  st = setTimeout(() => {
    if (needsSync()) syncAll();
  }, delay);
};

async function syncAll() {
  if (!cloudOn() || syncing) return;
  if (!navigator.onLine) {
    setStatus('off');
    return;
  }
  syncing = true;
  setStatus('sync');
  const m = getMeta();
  if (m.ownerUserId && m.ownerUserId !== user.id) {
    LS.set(BOOK, []);
    LS.set(K.favs, []);
    LS.set(K.pls, []);
    m.songs = {};
    m.pls = {};
    m.imgs = {};
  }
  m.ownerUserId = user.id;
  const f = favs();
  try {
    const { data: cs, error: e1 } = await sb.from('songs').select('*');
    if (e1) throw e1;
    const cmap = new Map(cs.map(r => [r.id, r])), book = loadBook(), ids = new Set(book.map(s => s.id));
    const gone = Object.keys(m.songs).filter(i => !ids.has(i)), del = gone.filter(i => cmap.has(i));
    if (del.length) {
      const { error } = await sb.from('songs').delete().in('id', del);
      if (error) throw error;
    }
    gone.forEach(i => delete m.songs[i]);
    const up = [], rep = new Map(), rem = new Set(), add = [];
    for (const s of book) {
      const c = cmap.get(s.id), mm = m.songs[s.id], dirty = !mm || mm.h !== songH(s, f.has(s.id));
      if (!c) {
        if (mm) {
          delete m.songs[s.id];
          f.delete(s.id);
          rem.add(s.id);
        } else up.push(s);
        continue;
      }
      const newer = mm ? c.updated_at !== mm.cu : Date.parse(c.updated_at) > (s.savedAt || 0);
      if (dirty && !(newer && !mm)) up.push(s);
      else if (newer) {
        const n = fromRow(c, s);
        rep.set(s.id, n);
        c.favorite ? f.add(n.id) : f.delete(n.id);
        m.songs[n.id] = { h: songH(n, c.favorite), cu: c.updated_at };
      }
    }
    for (const c of cs) {
      if (!ids.has(c.id) && !gone.includes(c.id)) {
        const n = fromRow(c);
        add.push(n);
        if (c.favorite) f.add(n.id);
        m.songs[n.id] = { h: songH(n, c.favorite), cu: c.updated_at };
      }
    }
    if (up.length) {
      let { data, error } = await sb.from('songs').upsert(up.map(s => toRow(s, f.has(s.id))), { onConflict: 'user_id,id' }).select('id,updated_at');
      if (error && /column .* does not exist|Could not find the .* column|PGRST204/i.test(String(error.message || error.code || ''))) {
        ({ data, error } = await sb.from('songs').upsert(up.map(s => toRowLegacy(s, f.has(s.id))), { onConflict: 'user_id,id' }).select('id,updated_at'));
      }
      if (error) throw error;
      for (const r of data) {
        const s = up.find(x => x.id === r.id);
        m.songs[r.id] = { h: songH(s, f.has(r.id)), cu: r.updated_at };
      }
    }
    await pushImages(m, loadBook());
    if (rep.size || rem.size || add.length) {
      const cur = loadBook().filter(s => !rem.has(s.id)).map(s => rep.get(s.id) || s), have = new Set(cur.map(s => s.id));
      add.forEach(n => have.has(n.id) || cur.push(n));
      saveBook(cur);
    }
    LS.set(K.favs, [...f]);

    const { data: cp, error: e2 } = await sb.from('playlists').select('*,playlist_items(song_id,position)');
    if (e2) throw e2;
    const pm = new Map(cp.map(r => [r.id, r])), P = getPls(), pids = new Set(P.map(p => p.id));
    const pgone = Object.keys(m.pls).filter(i => !pids.has(i)), pdel = pgone.filter(i => pm.has(i));
    if (pdel.length) {
      const { error } = await sb.from('playlists').delete().in('id', pdel);
      if (error) throw error;
    }
    pgone.forEach(i => delete m.pls[i]);
    const pup = [], prep = new Map(), prem = new Set(), padd = [];
    for (const p of P) {
      const c = pm.get(p.id), mm = m.pls[p.id], dirty = !mm || mm.h !== plH(p);
      if (!c) {
        if (mm) {
          delete m.pls[p.id];
          prem.add(p.id);
        } else pup.push(p);
        continue;
      }
      const newer = mm ? c.updated_at !== mm.cu : Date.parse(c.updated_at) > (p.updatedAt || 0);
      if (dirty && !(newer && !mm)) pup.push(p);
      else if (newer) {
        const n = fromP(c, p);
        prep.set(p.id, n);
        m.pls[n.id] = { h: plH(n), cu: c.updated_at };
      }
    }
    for (const c of cp) {
      if (!pids.has(c.id) && !pgone.includes(c.id)) {
        const n = fromP(c);
        padd.push(n);
        m.pls[n.id] = { h: plH(n), cu: c.updated_at };
      }
    }
    for (const p of pup) {
      const plPayload = { id: p.id, user_id: user.id, name: p.name, is_shared: !(!p.shared), share_token: p.token || null, items_meta: p.songIds || [] };
      let { data, error } = await sb.from('playlists').upsert(plPayload, { onConflict: 'id' }).select('id,updated_at');
      if (error && /column .* does not exist|Could not find the .* column|PGRST204/i.test(String(error.message || error.code || ''))) {
        const { items_meta: _omit, ...legacyPlPayload } = plPayload;
        ({ data, error } = await sb.from('playlists').upsert(legacyPlPayload, { onConflict: 'id' }).select('id,updated_at'));
      }
      if (error) throw error;
      const { error: e3 } = await sb.from('playlist_items').delete().eq('playlist_id', p.id);
      if (e3) throw e3;
      if (p.songIds.length) {
        const plRows = p.songIds
          .filter(it => !(it && typeof it === 'object' && it.type === 'break'))
          .map(it => (typeof it === 'string' ? it : (it && it.songId ? it.songId : '')))
          .filter(Boolean)
          .map((sid, i) => ({ playlist_id: p.id, song_id: sid, position: i }));
        if (plRows.length) {
          const { error: e4 } = await sb.from('playlist_items').insert(plRows);
          if (e4) throw e4;
        }
      }
      m.pls[p.id] = { h: plH(p), cu: data[0].updated_at };
    }
    if (prep.size || prem.size || padd.length) {
      const cur = getPls().filter(p => !prem.has(p.id)).map(p => prep.get(p.id) || p), have = new Set(cur.map(p => p.id));
      padd.forEach(n => have.has(n.id) || cur.push(n));
      setPls(cur);
    }
    syncFailCount = 0;
    setStatus('ok');
  } catch (e) {
    syncFailCount = Math.min(syncFailCount + 1, 5);
    console.warn('[Sync] Cloud unavailable, running in local mode:', e);
    setStatus('err');
  } finally {
    LS.set(K.meta, m);
    syncing = false;
    renderPlaylists();
    renderSongbook();
    if (!$('#plView').hidden && !window.__mellowDragging) renderPlView();
    if (typeof liveRoomUIInstance !== 'undefined' && liveRoomUIInstance && typeof liveRoomUIInstance.syncLinkedSetlist === 'function') {
      liveRoomUIInstance.syncLinkedSetlist(null, { silent: true });
    }
    if (current) paintFav();
  }
}

/* ==============================================================================
 * 13) เซ็ตเพลง / Playlist & แชร์ลิงก์แบบไม่ต้องง้อเซิร์ฟเวอร์
 * ============================================================================== */

function normalizePlItem(it) {
  if (!it) return { id: 'it-' + Math.random().toString(36).slice(2, 7), type: 'song', songId: '' };
  if (typeof it === 'string') return { id: 'it-' + hash(it), type: 'song', songId: it, targetKey: '', singer: '', bpm: '', cue: '' };
  return {
    id: it.id || ('it-' + hash(it.songId || it.title || Math.random())),
    type: it.type || 'song',
    songId: it.songId || '',
    targetKey: it.targetKey || '',
    singer: it.singer || '',
    bpm: it.bpm || '',
    cue: it.cue || '',
    title: it.title || ''
  };
}

function encodePlaylistSharePayload(plName, songs, rawItems = []) {
  const payload = {
    n: plName,
    s: songs.map(s => ({
      i: s.id,
      t: s.title,
      a: s.artist || '',
      k: detectKey(s.text) || s.key || '',
      x: s.text || '',
      h: s.shift || 0,
      c: s.cue || '',
      sec: s.sections || []
    })),
    it: rawItems
  };
  const jsonStr = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = '';
  bytes.forEach(b => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodePlaylistSharePayload(b64) {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(norm);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const obj = JSON.parse(new TextDecoder().decode(bytes));
  return {
    name: obj.n || 'สคริปต์เพลงที่แชร์มา',
    songs: (obj.s || []).map(x => ({
      id: x.i || 's-' + Math.random().toString(36).slice(2, 7),
      title: x.t,
      artist: x.a,
      key: x.k,
      text: x.x,
      shift: x.h || 0,
      cue: x.c || '',
      sections: x.sec || []
    })),
    rawItems: obj.it || []
  };
}

function createPlaylist(name, songIds = []) {
  const normIds = songIds.map(normalizePlItem);
  const p = { id: crypto.randomUUID(), name, songIds: normIds, shared: false, token: null, updatedAt: Date.now() };
  setPls([...getPls(), p]);
  renderPlaylists();
  schedSync();
  return p;
}

function mutPl(id, fn) {
  const P = getPls(), p = P.find(x => x.id === id);
  if (!p) return;
  fn(p);
  p.updatedAt = Date.now();
  setPls(P);
  renderPlaylists();
  if (typeof liveRoomUIInstance !== 'undefined' && liveRoomUIInstance && typeof liveRoomUIInstance.syncLinkedSetlist === 'function') {
    liveRoomUIInstance.syncLinkedSetlist(id, { silent: true });
  }
  schedSync();
  return p;
}

$('#plNew').onclick = () => {
  const n = (prompt('ตั้งชื่อสคริปต์เล่นสด / Setlist (เช่น เล่นสดคืนวันศุกร์, เซ็ต 1 ร้านชิล)') || '').trim();
  if (n) createPlaylist(n);
};

function renderPlaylists() {
  const P = getPls(), box = $('#plList');
  $('#plCount').textContent = P.length;
  box.replaceChildren();
  if (!P.length) {
    const empty = mk('div', 'empty');
    empty.innerHTML = `<b>🎼</b>ยังไม่มีเซ็ตสคริปต์เพลง — กด <b>“＋ สร้างเซ็ตใหม่”</b> หรือ <b>“📥 นำเข้าสคริปต์วง”</b> เพื่อจัดลำดับเพลงขึ้นเล่นสด`;
    box.appendChild(empty);
    return;
  }
  for (const p of P) {
    const row = mk('div', 'item'), b = mk('button', 'open'), t = mk('div', 't', p.name);
    const count = (p.songIds || []).filter(i => (typeof i === 'string' ? true : i.type !== 'break')).length;
    t.appendChild(mk('span', 'badge dim', count + ' เพลง'));
    if (p.shared) t.appendChild(mk('span', 'badge', 'แชร์ลิงก์'));
    b.appendChild(t);
    b.onclick = () => openPlaylist(p.id);
    row.appendChild(b);
    box.appendChild(row);
  }
}

let plBulkMode = false;
let plSearchQuery = '';
const plSelectedIndices = new Set();

function openPlaylist(id) {
  curPl = { id };
  plBulkMode = false;
  plSearchQuery = '';
  plSelectedIndices.clear();
  show('playlist');
  renderPlView();
}

function movePlaylistItem(plId, fromIdx, toIdx) {
  if (fromIdx === toIdx) return;
  plSelectedIndices.clear();
  mutPl(plId, x => {
    if (!Array.isArray(x.songIds)) return;
    if (fromIdx < 0 || fromIdx >= x.songIds.length || toIdx < 0 || toIdx >= x.songIds.length) return;
    const [item] = x.songIds.splice(fromIdx, 1);
    x.songIds.splice(toIdx, 0, item);
  });
  renderPlView();
}

function openQuickMoveModal(title, fromIdx, total, onMove) {
  modal(`🎯 ย้าย “${title}” (คิว #${fromIdx + 1}) ไปลำดับที่...`, (box, close) => {
    const topBar = mk('div', 'row');
    topBar.style.cssText = 'gap:8px;flex-wrap:wrap;margin-bottom:12px';
    topBar.append(
      btn('⏫ ขึ้นบนสุด (#1)', () => { close(); onMove(fromIdx, 0); }, 'small primary'),
      btn(`⏬ ลงล่างสุด (#${total})`, () => { close(); onMove(fromIdx, total - 1); }, 'small secondary')
    );
    const grid = mk('div', 'row');
    grid.style.cssText = 'gap:6px;flex-wrap:wrap;max-height:46vh;overflow-y:auto';
    for (let i = 0; i < total; i++) {
      const b = btn(`#${i + 1}`, () => { close(); onMove(fromIdx, i); }, i === fromIdx ? 'small primary' : 'small ghost');
      b.style.minWidth = '48px';
      b.style.minHeight = '42px';
      if (i === fromIdx) b.disabled = true;
      grid.appendChild(b);
    }
    box.append(topBar, grid);
  });
}

function attachPointerReorder(container, itemSelector, handleSelector, idxAttr, onMove) {
  if (!container) return;
  container.querySelectorAll(handleSelector).forEach(handle => {
    handle.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
    };
    handle.onpointerdown = e => {
      const srcEl = handle.closest(itemSelector);
      if (!srcEl) return;
      e.preventDefault();
      e.stopPropagation();
      const fromIdx = Number(srcEl.dataset[idxAttr]);
      let targetIdx = fromIdx;
      let lastClientX = e.clientX;
      let lastClientY = e.clientY;
      let autoScrollRaf = null;
      let finished = false;
      const pointerId = e.pointerId;

      window.__mellowDragging = true;
      srcEl.classList.add('is-dragging');
      try { handle.setPointerCapture(pointerId); } catch (_) {}

      const clearOver = () => {
        if (!container.isConnected) return;
        container.querySelectorAll(itemSelector).forEach(el => el.classList.remove('is-drag-over'));
      };

      const updateTargetAt = (cx, cy) => {
        if (!srcEl.isConnected || !container.isConnected) return;
        clearOver();
        const hit = document.elementFromPoint(cx, cy);
        const overEl = hit ? hit.closest(itemSelector) : null;
        if (overEl && container.contains(overEl)) {
          const nextIdx = Number(overEl.dataset[idxAttr]);
          if (!Number.isNaN(nextIdx)) {
            targetIdx = nextIdx;
            if (targetIdx !== fromIdx) overEl.classList.add('is-drag-over');
          }
        }
      };

      const stepAutoScroll = () => {
        if (finished || !srcEl.isConnected) {
          autoScrollRaf = null;
          return;
        }
        const edge = 72;
        let dy = 0;
        if (lastClientY < edge) {
          dy = -Math.ceil(((edge - lastClientY) / edge) * 14);
        } else if (lastClientY > window.innerHeight - edge) {
          dy = Math.ceil(((lastClientY - (window.innerHeight - edge)) / edge) * 14);
        }
        if (dy !== 0) {
          window.scrollBy(0, dy);
          updateTargetAt(lastClientX, lastClientY);
          autoScrollRaf = requestAnimationFrame(stepAutoScroll);
        } else {
          autoScrollRaf = null;
        }
      };

      const onMoveEv = ev => {
        if (finished) return;
        if (!srcEl.isConnected) {
          finish(false);
          return;
        }
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        updateTargetAt(lastClientX, lastClientY);
        if (!autoScrollRaf && (lastClientY < 72 || lastClientY > window.innerHeight - 72)) {
          autoScrollRaf = requestAnimationFrame(stepAutoScroll);
        }
      };

      const finish = commit => {
        if (finished) return;
        finished = true;
        if (autoScrollRaf) {
          cancelAnimationFrame(autoScrollRaf);
          autoScrollRaf = null;
        }
        window.removeEventListener('pointermove', onMoveEv);
        window.removeEventListener('pointerup', onUpEv);
        window.removeEventListener('pointercancel', onCancelEv);
        handle.removeEventListener('lostpointercapture', onCancelEv);
        try {
          if (handle.hasPointerCapture && handle.hasPointerCapture(pointerId)) {
            handle.releasePointerCapture(pointerId);
          }
        } catch (_) {}
        window.__mellowDragging = false;
        window.__mellowLastDragEndAt = Date.now();
        srcEl.classList.remove('is-dragging');
        clearOver();
        if (commit && srcEl.isConnected && !Number.isNaN(fromIdx) && !Number.isNaN(targetIdx) && targetIdx !== fromIdx) {
          onMove(fromIdx, targetIdx);
        }
      };

      const onUpEv = () => finish(true);
      const onCancelEv = () => finish(false);

      window.addEventListener('pointermove', onMoveEv);
      window.addEventListener('pointerup', onUpEv);
      window.addEventListener('pointercancel', onCancelEv);
      handle.addEventListener('lostpointercapture', onCancelEv);
    };
  });
}

function renderPlView() {
  const savedScrollY = (document.body.dataset.view === 'playlist') ? window.scrollY : 0;
  const box = $('#plSongs'), bar = $('#plBar'), lk = $('#plLink');
  [box, bar, lk].forEach(e => e.replaceChildren());
  lk.className = '';
  if (!curPl) return;
  let songs = [], p = null, items = [];

  if (curPl.shared) {
    $('#plTitle').textContent = '🎼 ' + curPl.data.name + ' (แชร์มา)';
    const rawItemsMeta = Array.isArray(curPl.data.rawItems) ? curPl.data.rawItems : [];
    const metaBySongId = new Map();
    rawItemsMeta.forEach(it => {
      if (it && typeof it === 'object' && it.songId) metaBySongId.set(String(it.songId), it);
    });
    songs = (curPl.data.songs || []).map((s, realIdx) => {
      const m = metaBySongId.get(String(s.id)) || {};
      return {
        id: 'sh-' + (curPl.token || 'link').slice(0, 6) + '-' + s.id,
        origSongId: s.id,
        title: s.title,
        artist: s.artist || '',
        key: detectKey(s.text) || s.key || s.original_key || '',
        original_key: s.original_key || s.key || '',
        text: s.text || '',
        images: Array.isArray(s.images) ? [...s.images] : [],
        src: s.src || '',
        chordpro_content: s.chordpro_content || '',
        source_domain: s.source_domain || '',
        is_verified: !!s.is_verified,
        shift: s.shift || 0,
        targetKey: s.targetKey || m.targetKey || '',
        singer: s.singer || m.singer || '',
        bpm: s.bpm || m.bpm || '',
        cue: s.cue || m.cue || '',
        sections: s.sections || [],
        _sharedRef: s,
        _realPlIdx: realIdx
      };
    });
    bar.append(
      btn('▶️ เริ่มเล่นเซ็ตนี้', async () => {
        if (!songs.length) return;
        const first = songs[0];
        const ready = typeof ensureSharedSongPlayable === 'function' ? await ensureSharedSongPlayable(first) : first;
        songs[0] = ready;
        activeSetlistContext = { plId: 'shared', name: curPl.data.name, songs, index: 0 };
        const origKey = detectKey(ready.text) || ready.key || ready.original_key || '';
        const startShift = ready.targetKey && origKey ? calcKeyShift(origKey, ready.targetKey) : (ready.shift || 0);
        openSong(ready, startShift);
      }, 'primary small'),
      btn('💾 บันทึกทั้งเซ็ตเข้าคลังของฉัน', importShared, 'small')
    );
  } else {
    p = getPls().find(x => x.id === curPl.id);
    if (!p) {
      show('home', false);
      return;
    }
    $('#plTitle').textContent = '🎼 ' + p.name;
    const book = loadBook();
    const bookById = new Map(book.map(s => [s.id, s]));
    items = (p.songIds || []).map(normalizePlItem);

    // Build visible songs list while tracking each item's exact index in p.songIds
    songs = [];
    items.forEach((it, realIdx) => {
      if (it.type === 'break') {
        songs.push({
          type: 'break',
          id: it.id,
          title: it.title || 'ช่วงพูดคุย / พักเบรก',
          cue: it.cue || '',
          _realPlIdx: realIdx,
          _plItem: it
        });
        return;
      }
      let found = it.songId ? bookById.get(it.songId) : null;
      if (!found && it.title) found = it;
      if (found) {
        songs.push({
          ...found,
          targetKey: it.targetKey || found.targetKey || '',
          singer: it.singer || found.singer || '',
          bpm: it.bpm || found.bpm || '',
          cue: it.cue || found.cue || '',
          itemId: it.id,
          _realPlIdx: realIdx,
          _plItem: it
        });
      }
    });

    const playableOnly = songs.filter(s => s.type !== 'break');

    if (playableOnly.length) {
      const playBtn = btn('▶️ เริ่มเล่นเซ็ตนี้', () => {
        activeSetlistContext = { plId: p.id, name: p.name, songs: playableOnly, index: 0 };
        const first = playableOnly[0];
        let startShift = first.shift || 0;
        if (first.targetKey) {
          const origKey = detectKey(first.text) || first.key;
          if (origKey) {
            startShift = calcKeyShift(origKey, first.targetKey);
          }
        }
        openSong(first, startShift);
      }, 'primary small');
      playBtn.id = 'plPlayAll';
      bar.append(playBtn);
    }

    const addFromPickerBtn = btn('➕ เพิ่มเพลงเข้าเซ็ต', () => {
      if (typeof openSetlistSongPicker === 'function') openSetlistSongPicker(p);
    }, 'primary small');
    addFromPickerBtn.id = 'plAddSongPickerBtn';

    const bulkPlBtn = btn(
      plBulkMode ? '✕ เสร็จสิ้น' : '☑️ ลบหลายเพลง',
      () => {
        plBulkMode = !plBulkMode;
        if (!plBulkMode) plSelectedIndices.clear();
        renderPlView();
      },
      plBulkMode ? 'primary small' : 'small ghost'
    );

    bar.append(
      addFromPickerBtn,
      bulkPlBtn,
      btn('📢 + เพิ่มช่วงพูด/พักเบรก', () => openAddBreakModal(p.id), 'small'),
      btn('📦 ส่งสคริปต์ให้เพื่อนในวง', () => exportBandScriptPackage(p.id), 'small primary'),
      btn('✏️ เปลี่ยนชื่อ', () => {
        const n = (prompt('ชื่อเซ็ตใหม่', p.name) || '').trim();
        if (n) {
          mutPl(p.id, x => { x.name = n; });
          renderPlView();
        }
      }, 'small'),
      btn(p.shared ? '🔗 แชร์อยู่' : '🔗 สร้างลิงก์แชร์', () => sharePlaylist(p.id), 'small'),
      btn('🗑 ลบเซ็ต', () => delPlaylist(p.id), 'danger small')
    );

    if (plBulkMode) {
      const visibleRealIndices = songs.map(s => s._realPlIdx);
      const allSelected = visibleRealIndices.length > 0 && visibleRealIndices.every(i => plSelectedIndices.has(i));
      bar.append(
        btn(allSelected ? 'ล้างที่เลือก' : `☑️ ทั้งหมด (${visibleRealIndices.length})`, () => {
          if (allSelected) plSelectedIndices.clear();
          else visibleRealIndices.forEach(i => plSelectedIndices.add(i));
          renderPlView();
        }, 'small ghost'),
        btn(`🗑 ลบออกจากเซ็ต (${plSelectedIndices.size})`, () => {
          if (!plSelectedIndices.size) {
            toast('กรุณาเลือกเพลงที่ต้องการลบออกจากเซ็ต', true);
            return;
          }
          if (!confirm(`นำเพลง/รายการที่เลือกทั้งหมด ${plSelectedIndices.size} รายการออกจากเซ็ตนี้?`)) return;
          mutPl(p.id, x => {
            x.songIds = (x.songIds || []).filter((_item, i) => !plSelectedIndices.has(i));
          });
          plSelectedIndices.clear();
          plBulkMode = false;
          renderPlView();
          toast('นำรายการที่เลือกออกจากเซ็ตแล้ว ✔');
        }, 'danger small')
      );
    }

    if (typeof setlistPickerInstance !== 'undefined' && setlistPickerInstance && setlistPickerInstance.isOpen()) {
      const currentIds = items.filter(it => it.type !== 'break').map(it => it.songId).filter(Boolean);
      setlistPickerInstance.update({ setlistId: p.id, setlistName: p.name, currentSongIds: currentIds });
    }

    if (p.shared) {
      const shareInfo = buildPlaylistShareUrl(p, playableOnly, items);
      const link = shareInfo.url;
      const header = mk('div', 'plLinkHeader');
      const statusBadge = mk(
        'span',
        shareInfo.mode === 'cloud' ? 'badge green' : (shareInfo.isTooLong ? 'badge' : 'badge dim'),
        shareInfo.mode === 'cloud'
          ? `☁️ ลิงก์สั้น (${link.length} ตัวอักษร · ส่ง Facebook / Messenger / LINE ได้)`
          : `📱 ลิงก์ออฟไลน์ (${link.length.toLocaleString()} ตัวอักษร)`
      );
      header.appendChild(statusBadge);

      const inp = mk('input', 'plLinkInput');
      inp.id = 'plShareUrlInput';
      inp.readOnly = true;
      inp.value = link;
      inp.onclick = () => { try { inp.select(); } catch {} };

      const linkRow = mk('div', 'plLinkRow');
      linkRow.append(
        inp,
        btn('📋 คัดลอกลิงก์', () => copyShareLink(link), 'primary small'),
        btn('📤 แชร์ให้เพื่อน', () => shareLink(p, link), 'secondary small'),
        btn('🚫 ปิดแชร์', async () => {
          mutPl(p.id, x => { x.shared = false; });
          renderPlView();
          if (typeof syncPlaylistShareToCloud === 'function') {
            syncPlaylistShareToCloud().catch(() => {});
          }
        }, 'small')
      );

      lk.className = 'plLink';
      lk.append(header, linkRow);
      if (shareInfo.isTooLong) {
        const warn = mk(
          'div',
          'plLinkWarn',
          '⚠️ ลิงก์ออฟไลน์นี้ยาวเกินไปสำหรับส่งทาง Facebook / Messenger — แนะนำให้เข้าสู่ระบบคลาวด์เพื่อใช้ลิงก์สั้น หรือกดปุ่ม “📦 ส่งสคริปต์ให้เพื่อนในวง” เพื่อส่งเป็นไฟล์แทนครับ'
        );
        lk.appendChild(warn);
      }
    }
  }

  const searchBar = $('#plSearchBar');
  const searchInput = $('#plSearchInput');
  const searchClearBtn = $('#plSearchClearBtn');
  const searchCountEl = $('#plSearchCount');

  if (!songs.length) {
    if (searchBar) searchBar.hidden = true;
    box.appendChild(mk('div', 'empty', 'ยังไม่มีเพลงในสคริปต์นี้ — เปิดเพลงแล้วกดปุ่ม “➕ เซ็ตเพลง” หรือเพิ่มช่วงพูดคุย'));
    return;
  }

  // Move by visible neighbor index so hidden/orphan entries never stall ↑ / ↓ / Quick Jump
  const moveByVisibleIndex = (visFrom, visTo) => {
    if (!p || visFrom === visTo) return;
    if (visFrom < 0 || visFrom >= songs.length || visTo < 0 || visTo >= songs.length) return;
    const realFrom = songs[visFrom]._realPlIdx;
    const realTo = songs[visTo]._realPlIdx;
    movePlaylistItem(p.id, realFrom, realTo);
  };

  const renderPlSongList = () => {
    box.replaceChildren();
    const q = String(plSearchQuery || '').trim();
    let songIndex = 0;
    let matchedCount = 0;
    const frag = document.createDocumentFragment();
    songs.forEach((s, idx) => {
      const targetPlIdx = typeof s._realPlIdx === 'number' ? s._realPlIdx : idx;

      if (s.type === 'break') {
        if (q && !matchesSetlistSongQuery(s, idx, q)) return;
        matchedCount++;
        const breakCard = mk('div', 'plBreakCard');
        const left = mk('div', 'row');
        left.style.gap = '10px';
        left.style.alignItems = 'center';
        const bTitleWrap = mk('div');
        bTitleWrap.appendChild(mk('b', null, s.title));
        if (s.cue) {
          bTitleWrap.appendChild(mk('div', 'small muted', `📢 ${s.cue}`));
        }
        left.append(mk('span', 'plBreakIcon', '🎙️'), bTitleWrap);

        if (p) {
          breakCard.dataset.plIdx = String(targetPlIdx);
          const handle = mk('span', 'dragHandle', '⠿');
          handle.title = 'ลากเพื่อจัดลำดับ';
          const jumpBtn = btn(`#${idx + 1}`, e => {
            e.stopPropagation();
            openQuickMoveModal(s.title, idx, songs.length, (vf, vt) => moveByVisibleIndex(vf, vt));
          }, 'orderJumpBtn');
          jumpBtn.title = 'แตะเพื่อย้ายคิว';
          left.prepend(handle, jumpBtn);
        }

        const actions = mk('div', 'itemActions');
        actions.append(
          btn('↑', () => moveByVisibleIndex(idx, idx - 1)),
          btn('↓', () => moveByVisibleIndex(idx, idx + 1)),
          btn('✕', () => {
            if (!p) return;
            mutPl(p.id, x => { x.songIds.splice(targetPlIdx, 1); });
            renderPlView();
          })
        );

        breakCard.append(left, actions);
        frag.appendChild(breakCard);
        return;
      }

      songIndex++;
      if (q && !matchesSetlistSongQuery(s, songIndex - 1, q) && !matchesSetlistSongQuery(s, idx, q)) {
        return;
      }
      matchedCount++;
      const row = mk('div', 'plItemCard');
      const topRow = mk('div', 'plItemTop');

      const mainBtn = mk('button', 'plItemMainBtn');
      mainBtn.type = 'button';
      const titleWrap = mk('div', 'row');
      titleWrap.style.gap = '8px';
      titleWrap.style.alignItems = 'center';

      const t = mk('b', null, `${songIndex}. ${s.title}`);
      const origK = (s.text ? detectKey(s.text) : '') || s.key || '';
      titleWrap.append(t);

      if (origK) titleWrap.appendChild(mk('span', 'badge', `Key ${origK}`));
      if (s.targetKey && s.targetKey !== origK) {
        titleWrap.appendChild(mk('span', 'badge green', `เล่นจริง: ${s.targetKey}`));
      }
      if (s.images && s.images.length) {
        titleWrap.appendChild(mk('span', 'badge', '🖼️ คอร์ดภาพ'));
      }

      mainBtn.append(titleWrap, mk('div', 'small muted', s.artist || 'ไม่ระบุศิลปิน'));

      const openThisSong = async (tabOpts = {}) => {
        const playableOnly = songs.filter(x => x.type !== 'break');
        const playIdx = playableOnly.findIndex(x => x._realPlIdx === targetPlIdx);
        let songToOpen = s;
        if (curPl && curPl.shared && typeof ensureSharedSongPlayable === 'function') {
          songToOpen = await ensureSharedSongPlayable(s);
          if (playIdx >= 0) playableOnly[playIdx] = songToOpen;
        }
        const nextCtx = {
          plId: p ? p.id : 'shared',
          name: p ? p.name : curPl.data.name,
          songs: playableOnly,
          index: playIdx >= 0 ? playIdx : 0
        };
        if (!tabOpts.background) {
          activeSetlistContext = nextCtx;
        }

        const resolvedOrigK = detectKey(songToOpen.text) || songToOpen.key || origK;
        let startShift = typeof songToOpen.shift === 'number' && !isNaN(songToOpen.shift) ? songToOpen.shift : 0;
        if (songToOpen.targetKey && resolvedOrigK) {
          startShift = calcKeyShift(resolvedOrigK, songToOpen.targetKey);
        }
        openSong(songToOpen, startShift, { ...tabOpts, setlistContext: nextCtx });
      };

      mainBtn.onclick = (e) => {
        e.stopPropagation();
        if (Date.now() - (window.__mellowLastDragEndAt || 0) < 300) return;
        openThisSong();
      };

      row.onclick = (e) => {
        if (
          e.target.closest('.itemActions') ||
          e.target.closest('button') ||
          e.target.closest('.dragHandle') ||
          e.target.closest('input') ||
          Date.now() - (window.__mellowLastDragEndAt || 0) < 300
        ) return;
        openThisSong();
      };

      if (p && plBulkMode) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = plSelectedIndices.has(targetPlIdx);
        cb.style.cssText = 'width:20px;height:20px;flex-shrink:0;margin-right:8px;accent-color:#10b981;cursor:pointer';
        cb.onclick = e => {
          e.stopPropagation();
          if (cb.checked) plSelectedIndices.add(targetPlIdx);
          else plSelectedIndices.delete(targetPlIdx);
          renderPlView();
        };
        topRow.appendChild(cb);
      }

      if (p) {
        row.dataset.plIdx = String(targetPlIdx);
        const handle = mk('span', 'dragHandle', '⠿');
        handle.title = 'ลากเพื่อจัดลำดับ';
        const jumpBtn = btn(`#${idx + 1}`, e => {
          e.stopPropagation();
          openQuickMoveModal(s.title, idx, songs.length, (vf, vt) => moveByVisibleIndex(vf, vt));
        }, 'orderJumpBtn');
        jumpBtn.title = 'แตะเพื่อย้ายคิว';
        topRow.append(handle, jumpBtn);
      }

      topRow.appendChild(mainBtn);

      const actions = mk('div', 'itemActions');
      const queueTabBtn = btn('📑', (e) => {
        e.stopPropagation();
        openThisSong({ newTab: true, background: true });
      });
      queueTabBtn.title = 'เปิดแท็บรอไว้ (เพลงเดิมไม่หาย)';
      queueTabBtn.setAttribute('aria-label', `เปิดเพลง ${s.title} ในแท็บใหม่`);
      actions.appendChild(queueTabBtn);

      if (p) {
        const curPlItem = s._plItem || items[targetPlIdx] || {};
        const editCueBtn = btn('✏️ สคริปต์/คีย์', () => openEditPlaylistItemModal(p.id, curPlItem, s), 'small secondary');
        actions.append(
          editCueBtn,
          btn('↑', () => moveByVisibleIndex(idx, idx - 1)),
          btn('↓', () => moveByVisibleIndex(idx, idx + 1)),
          btn('✕', () => {
            mutPl(p.id, x => { x.songIds.splice(targetPlIdx, 1); });
            renderPlView();
          })
        );
      }
      topRow.appendChild(actions);
      row.appendChild(topRow);

      // Cue Info Sub-bar
      const cuesRow = mk('div', 'plItemCues');
      if (s.singer) cuesRow.appendChild(mk('span', 'cuePill', `🎤 ร้อง: ${s.singer}`));
      if (s.bpm) cuesRow.appendChild(mk('span', 'cuePill', `⏱️ ${s.bpm} BPM`));
      if (s.cue) cuesRow.appendChild(mk('span', 'cuePill', `📢 ${s.cue}`));
      if (!s.singer && !s.bpm && !s.cue) {
        cuesRow.appendChild(mk('span', 'small muted', '💡 แตะ “✏️ สคริปต์/คีย์” เพื่อนัดแนะคีย์, ผู้ร้อง และคิวในวง'));
      }
      row.appendChild(cuesRow);

      frag.appendChild(row);
    });

    if (!matchedCount && q) {
      box.appendChild(mk('div', 'empty', `ไม่พบเพลงที่ตรงกับ “${q}” ในเซ็ตนี้`));
    } else {
      box.appendChild(frag);
      if (p) {
        attachPointerReorder(box, '[data-pl-idx]', '.dragHandle', 'plIdx', (fromIdx, toIdx) => {
          movePlaylistItem(p.id, fromIdx, toIdx);
        });
      }
    }

    if (searchCountEl) {
      if (q) {
        searchCountEl.hidden = false;
        searchCountEl.textContent = `พบ ${matchedCount} / ${songs.length}`;
      } else {
        searchCountEl.hidden = true;
      }
    }
  };

  if (searchBar && searchInput) {
    searchBar.hidden = false;
    if (searchInput.value !== plSearchQuery) searchInput.value = plSearchQuery;
    if (searchClearBtn) searchClearBtn.hidden = !plSearchQuery;
    searchInput.oninput = () => {
      plSearchQuery = searchInput.value || '';
      if (searchClearBtn) searchClearBtn.hidden = !plSearchQuery;
      renderPlSongList();
    };
    searchInput.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (searchInput.value) {
          searchInput.value = '';
          plSearchQuery = '';
          if (searchClearBtn) searchClearBtn.hidden = true;
          renderPlSongList();
        } else {
          searchInput.blur();
        }
      }
    };
    if (searchClearBtn) {
      searchClearBtn.onclick = () => {
        searchInput.value = '';
        plSearchQuery = '';
        searchClearBtn.hidden = true;
        renderPlSongList();
        searchInput.focus();
      };
    }
  }

  renderPlSongList();

  if (savedScrollY > 0 && document.body.dataset.view === 'playlist') {
    window.scrollTo({ top: savedScrollY, left: 0, behavior: 'instant' });
  }
}

function openEditPlaylistItemModal(plId, item, song) {
  modal(`✏️ ตั้งค่าคิวสด: ${song.title}`, (box, close) => {
    const origKey = detectKey(song.text) || song.key || 'C';

    const form = mk('div');
    form.innerHTML = `
      <div class="row" style="margin-top:0">
        <div class="grow" style="min-width:140px">
          <label style="margin-top:0">คีย์ที่วงเล่นจริง (ออริจินอล: ${escapeHtml(origKey)})</label>
          <input id="cueKeyInp" placeholder="เช่น ${escapeHtml(origKey)}" value="${escapeHtml(item.targetKey || origKey)}" autocapitalize="characters">
        </div>
        <div class="grow" style="min-width:120px">
          <label style="margin-top:0">ผู้ร้องนำ</label>
          <input id="cueSingerInp" placeholder="เช่น บอย, เมย์" value="${escapeHtml(item.singer || '')}">
        </div>
        <div style="width:105px">
          <label style="margin-top:0">จังหวะ (BPM)</label>
          <input id="cueBpmInp" type="number" min="30" max="300" placeholder="เช่น 100" value="${escapeHtml(String(item.bpm || ''))}">
        </div>
      </div>
      <label style="margin-top:10px">📢 โน้ตบอกคิวเล่นสด / สคริปต์ส่งเพลงในวง</label>
      <textarea id="cueNoteInp" rows="3" placeholder="เช่น ส่งไม้กลอง 4 จังหวะ, จบแล้วต่อเพลงซมซานทันที (Medley), ท่อนฮุกรอบสุดท้ายดรอปเครื่อง">${escapeHtml(item.cue || '')}</textarea>
    `;

    const saveBtn = btn('💾 บันทึกคิวนี้', () => {
      const targetKey = $('#cueKeyInp').value.trim();
      const singer = $('#cueSingerInp').value.trim();
      const bpm = $('#cueBpmInp').value.trim();
      const cue = $('#cueNoteInp').value.trim();

      mutPl(plId, x => {
        let idx = x.songIds.findIndex(i =>
          typeof i === 'string'
            ? ('it-' + hash(i)) === item.id
            : i.id === item.id
        );
        if (idx === -1) {
          idx = x.songIds.findIndex(i =>
            typeof i === 'string'
              ? i === song.id
              : (i.songId && i.songId === song.id)
          );
        }
        if (idx !== -1) {
          const entry = typeof x.songIds[idx] === 'string'
            ? normalizePlItem(x.songIds[idx])
            : x.songIds[idx];
          entry.targetKey = targetKey;
          entry.singer = singer;
          entry.bpm = bpm;
          entry.cue = cue;
          x.songIds[idx] = entry;
        }
      });
      close();
      renderPlView();
      toast('บันทึกคิวและคีย์เรียบร้อย ✔');
    }, 'primary');
    saveBtn.style.width = '100%';
    saveBtn.style.marginTop = '12px';

    box.append(form, saveBtn);
  });
}

function openAddBreakModal(plId) {
  modal('📢 เพิ่มช่วงพูดคุย / พักเบรกในสคริปต์', (box, close) => {
    const form = mk('div');
    form.innerHTML = `
      <label style="margin-top:0">ชื่อช่วงกิจกรรม *</label>
      <input id="brkTitleInp" placeholder="เช่น ช่วงทักทายคนดู & แนะนำวง (3 นาที)" value="ช่วงพูดคุย / แนะนำวง">
      <label style="margin-top:10px">โน้ตบอกคิวในวง (ไม่บังคับ)</label>
      <textarea id="brkCueInp" rows="2" placeholder="เช่น เปิดเพลงคลอเบาๆ, นักร้องนำพูดขอบคุณร้าน"></textarea>
    `;

    const addBtn = btn('➕ เพิ่มลงในสคริปต์', () => {
      const title = $('#brkTitleInp').value.trim() || 'ช่วงพูดคุย / พักเบรก';
      const cue = $('#brkCueInp').value.trim();
      mutPl(plId, x => {
        x.songIds.push({
          id: 'brk-' + Date.now(),
          type: 'break',
          title,
          cue
        });
      });
      close();
      renderPlView();
      toast('เพิ่มช่วงพักเบรกในสคริปต์แล้ว ✔');
    }, 'primary');
    addBtn.style.width = '100%';
    addBtn.style.marginTop = '12px';

    box.append(form, addBtn);
  });
}

// ส่งออกแพ็กเกจสคริปต์วง (.mellow / .json) พร้อมรูปคอร์ดออฟไลน์ 100% ส่งเข้า LINE / AirDrop ได้ทันที
async function exportBandScriptPackage(plId) {
  const p = getPls().find(x => x.id === plId);
  if (!p) return;
  const book = loadBook();
  const allLookup = [...book];
  const items = (p.songIds || []).map(normalizePlItem);
  const bundleSongs = [];

  for (const it of items) {
    if (it.type === 'break') continue;
    const s = allLookup.find(x => x.id === it.songId);
    if (!s) continue;
    const songObj = { ...s };
    if (s.images && s.images.length) {
      songObj.imagesData = [];
      for (const imgId of s.images) {
        const blob = await getImg(imgId);
        if (blob) {
          songObj.imagesData.push({ id: imgId, data: await blobToDataURL(blob) });
        }
      }
    }
    bundleSongs.push(songObj);
  }

  const pkg = {
    type: 'mellowchords-band-package',
    version: 1,
    playlist: p,
    songs: bundleSongs,
    exportedAt: new Date().toISOString()
  };

  const fileName = `band-script-${p.name.replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_')}.mellow`;
  const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
  const file = new File([blob], fileName, { type: 'application/json' });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: `สคริปต์เล่นสด: ${p.name}` });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }

  const a = mk('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`สร้างไฟล์สคริปต์วง “${p.name}” พร้อมรูปคอร์ดออฟไลน์เรียบร้อย ✔`);
}

// นำเข้าแพ็กเกจสคริปต์วงจากเพื่อน (.mellow / .json)
async function importBandScriptPackage(file) {
  try {
    const text = await file.text();
    const pkg = JSON.parse(text);
    if (!pkg || !pkg.playlist || !Array.isArray(pkg.songs)) {
      toast('ไฟล์สคริปต์วงไม่ถูกต้อง', true);
      return;
    }
    const book = loadBook();
    const map = new Map(book.map(s => [s.id, s]));
    let imgCount = 0;

    for (const s of pkg.songs) {
      if (!s || !s.id) continue;
      const { imagesData, ...cleanSong } = s;
      if (imagesData && imagesData.length) {
        for (const im of imagesData) {
          try {
            const resp = await fetch(im.data);
            const blob = await resp.blob();
            await idbPut(im.id, blob);
            imgCount++;
          } catch {}
        }
      }
      map.set(String(s.id), { ...cleanSong, id: String(s.id) });
    }
    saveBook([...map.values()]);

    const pls = getPls();
    const existingIdx = pls.findIndex(p => p.id === pkg.playlist.id);
    if (existingIdx >= 0) {
      pls[existingIdx] = pkg.playlist;
    } else {
      pls.push(pkg.playlist);
    }
    setPls(pls);
    renderSongbook();
    renderPlaylists();
    openPlaylist(pkg.playlist.id);
    toast(`นำเข้าสคริปต์ “${pkg.playlist.name}” (${pkg.songs.length} เพลง, ${imgCount} รูปคอร์ด) สำเร็จแล้ว ✔`);
  } catch (err) {
    toast('นำเข้าไฟล์สคริปต์ไม่สำเร็จ', true);
  }
}

if ($('#plImportBandBtn')) {
  $('#plImportBandBtn').onclick = () => $('#importBandFile').click();
}
if ($('#importBandFile')) {
  $('#importBandFile').onchange = e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) importBandScriptPackage(f);
  };
}

function delPlaylist(id) {
  if (!confirm('ลบเซ็ตเพลงนี้? (เพลงในคลังหลักจะไม่ถูกลบ)')) return;
  setPls(getPls().filter(p => p.id !== id));
  renderPlaylists();
  schedSync();
  show('playlists', false);
}

$('#plBtn').onclick = () => {
  if (!current || !current.song) return;
  const song = current.song;
  if (!loadBook().some(s => s.id === song.id)) {
    if (typeof saveCurrentSongDirect === 'function') saveCurrentSongDirect(true);
    else $('#saveBtn').click();
  }
  modal('➕ เพิ่มเพลงเข้าสคริปต์ / Setlist', box => {
    const body = mk('div');
    box.appendChild(body);
    const draw = () => {
      body.replaceChildren();
      const pls = getPls();
      if (!pls.length) {
        body.appendChild(mk('p', 'muted small', 'ยังไม่มีเซ็ตสคริปต์เพลง กดปุ่มด้านล่างเพื่อสร้างเซ็ตแรกได้เลย'));
      }
      for (const p of pls) {
        const inn = (p.songIds || []).some(i => (typeof i === 'string' ? i : i.songId) === song.id);
        const b = btn((inn ? '✅ ' : '⬜ ') + p.name + ` (${p.songIds.length})`, () => {
          mutPl(p.id, x => {
            x.songIds = inn
              ? x.songIds.filter(i => (typeof i === 'string' ? i : i.songId) !== song.id)
              : [...x.songIds, { id: 'it-' + Date.now(), type: 'song', songId: song.id, targetKey: song.key || '', singer: '', bpm: 100, cue: '' }];
          });
          draw();
        });
        b.style.cssText = 'display:flex;justify-content:flex-start;width:100%;margin:6px 0';
        body.appendChild(b);
      }
      const newBtn = btn('＋ สร้างเซ็ตเพลงใหม่พร้อมเพิ่มเพลงนี้', () => {
        const n = (prompt('ชื่อเซ็ตสคริปต์ใหม่') || '').trim();
        if (n) {
          createPlaylist(n, [{ id: 'it-' + Date.now(), type: 'song', songId: song.id, targetKey: song.key || '', singer: '', bpm: 100, cue: '' }]);
          draw();
          toast(`เพิ่มเข้าสคริปต์ “${n}” แล้ว ✔`);
        }
      }, 'primary');
      newBtn.style.width = '100%';
      newBtn.style.marginTop = '10px';
      body.appendChild(newBtn);
    };
    draw();
  });
};

function getSharedQueryToken() {
  try {
    const val = (new URLSearchParams(location.search).get('p') || '').trim();
    return /^[\w-]{6,128}$/.test(val) ? val : '';
  } catch {
    return '';
  }
}

function buildPlaylistShareUrl(p, playableOnly = [], items = []) {
  const baseUrl = location.origin + location.pathname;
  const hasCloudShare = !!(p && p.token && sb && (cloudOn() || (user && !user.local && !user.isLocal)));
  if (hasCloudShare) {
    const url = `${baseUrl}?p=${encodeURIComponent(p.token)}`;
    return { url, mode: 'cloud', isTooLong: false };
  }
  const encodedData = encodePlaylistSharePayload(p.name, playableOnly, items);
  const url = `${baseUrl}#/s/${encodedData}`;
  return { url, mode: 'offline', isTooLong: url.length > 1800 };
}

async function syncPlaylistShareToCloud() {
  if (!cloudOn()) return false;
  let waited = 0;
  while (syncing && waited < 4000) {
    await new Promise(r => setTimeout(r, 150));
    waited += 150;
  }
  if (!syncing) {
    await syncAll();
  }
  return syncFailCount === 0;
}

async function sharePlaylist(id) {
  let token = '';
  mutPl(id, p => {
    p.shared = true;
    p.token = p.token || crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    token = p.token;
  });
  renderPlView();

  if (cloudOn()) {
    toast('⏳ กำลังสร้างลิงก์สั้นบนคลาวด์…');
    const synced = await syncPlaylistShareToCloud();
    renderPlView();
    if (synced) {
      toast('☁️ สร้างลิงก์สั้นแชร์สคริปต์เรียบร้อย ✔ ส่งเข้า Facebook / Messenger / LINE ได้เลย');
    } else {
      toast('สร้างลิงก์แชร์แล้ว (กำลังรอซิงก์คลาวด์เมื่อมีอินเทอร์เน็ต)', true);
    }
  } else {
    const p = getPls().find(x => x.id === id);
    const items = (p && p.songIds ? p.songIds : []).map(normalizePlItem);
    const bookById = new Map(loadBook().map(s => [s.id, s]));
    const playable = items.filter(it => it.type !== 'break').map(it => bookById.get(it.songId)).filter(Boolean);
    const info = p ? buildPlaylistShareUrl(p, playable, items) : { isTooLong: false };
    if (info.isTooLong) {
      toast('⚠️ โหมดออฟไลน์: ลิงก์ยาวเกินสำหรับ Facebook — เข้าสู่ระบบเพื่อใช้ลิงก์สั้นหรือส่งเป็นไฟล์ .mellow แทนครับ', true);
    } else {
      toast('สร้างลิงก์แชร์เซ็ตเพลงเรียบร้อย ✔ กด “📋 คัดลอกลิงก์” ได้เลย');
    }
  }
  return token;
}

async function copyShareLink(link) {
  try {
    await navigator.clipboard.writeText(link);
    toast('คัดลอกลิงก์แชร์แล้ว ✔ วางส่งใน Facebook / Messenger / LINE ได้เลย');
    return true;
  } catch {
    const inp = $('#plShareUrlInput');
    if (inp) {
      try {
        inp.focus();
        inp.select();
        if (document.execCommand && document.execCommand('copy')) {
          toast('คัดลอกลิงก์แชร์แล้ว ✔ วางส่งใน Facebook / Messenger / LINE ได้เลย');
          return true;
        }
      } catch {}
    }
    prompt('คัดลอกลิงก์นี้', link);
    return false;
  }
}

async function shareLink(p, link) {
  if (navigator.share) {
    try {
      await navigator.share({ title: `🎼 สคริปต์เล่นสด: ${p.name}`, url: link });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  await copyShareLink(link);
}

async function hydrateSharedPlaylistSongs(data) {
  if (!data || !Array.isArray(data.songs) || !data.songs.length) return data;
  const localBook = loadBook();
  const byId = new Map(localBook.map(s => [String(s.id), s]));
  const byTitle = new Map();
  localBook.forEach(s => {
    const k = String(s.title || '').trim().toLowerCase();
    if (k && !byTitle.has(k)) byTitle.set(k, s);
  });

  const missingForCache = [];
  data.songs.forEach(s => {
    if (!s) return;
    const hasText = !!(s.text && String(s.text).trim());
    const hasImgs = Array.isArray(s.images) && s.images.length > 0;
    if (hasText || hasImgs) return;

    const localHit = byId.get(String(s.id)) || byTitle.get(String(s.title || '').trim().toLowerCase());
    if (localHit) {
      if (!hasImgs && Array.isArray(localHit.images) && localHit.images.length) s.images = [...localHit.images];
      if (!s.src && localHit.src) s.src = localHit.src;
      if (!hasText && localHit.text) s.text = localHit.text;
      if (!s.chordpro_content && localHit.chordpro_content) s.chordpro_content = localHit.chordpro_content;
      if (!s.source_domain && localHit.source_domain) s.source_domain = localHit.source_domain;
      return;
    }
    if (s.title) missingForCache.push(s);
  });

  if (missingForCache.length && sb && user && !user.local && !user.isLocal) {
    try {
      const uniqueTitles = [...new Set(missingForCache.map(s => String(s.title).trim()).filter(Boolean))].slice(0, 80);
      if (uniqueTitles.length) {
        const { data: rows } = await sb
          .from('chordtabs_cache')
          .select('chordtabs_id,title,artist,song_url')
          .in('title', uniqueTitles);
        if (Array.isArray(rows) && rows.length) {
          const cacheMap = new Map();
          rows.forEach(r => {
            const tKey = String(r.title || '').trim().toLowerCase();
            if (!tKey) return;
            const list = cacheMap.get(tKey) || [];
            list.push(r);
            cacheMap.set(tKey, list);
          });
          missingForCache.forEach(s => {
            const candidates = cacheMap.get(String(s.title || '').trim().toLowerCase());
            if (!candidates || !candidates.length) return;
            const artistLow = String(s.artist || '').trim().toLowerCase();
            const best = (artistLow && candidates.find(r => String(r.artist || '').toLowerCase().includes(artistLow))) || candidates[0];
            if (best && best.chordtabs_id) {
              s.images = [`ct-img-${best.chordtabs_id}`];
              s.src = best.song_url || `https://chordtabs.in.th/${best.chordtabs_id}/`;
              s.source_domain = 'chordtabs';
            }
          });
        }
      }
    } catch {}
  }
  return data;
}

async function ensureSharedSongPlayable(song) {
  if (!song) return song;
  const hasText = !!(song.text && String(song.text).trim());
  const hasImgs = Array.isArray(song.images) && song.images.length > 0;
  if (hasText || hasImgs) return song;
  if (!song.title) return song;

  const query = [song.title, song.artist].filter(Boolean).join(' ').trim();
  toast(`⏳ กำลังโหลดคอร์ดเพลง “${song.title}”…`);
  try {
    const { results } = await searchRealWebChords(query);
    if (results && results.length) {
      const loaded = await loadRealWebChordResult(results[0], results);
      if (loaded) {
        const merged = {
          ...song,
          text: loaded.text || song.text || '',
          images: Array.isArray(loaded.images) && loaded.images.length ? loaded.images : (song.images || []),
          src: loaded.src || song.src || '',
          key: song.key || loaded.key || '',
          source_domain: loaded.source_domain || song.source_domain || 'chordtabs'
        };
        if (song._sharedRef) {
          song._sharedRef.text = merged.text;
          song._sharedRef.images = [...merged.images];
          song._sharedRef.src = merged.src;
          song._sharedRef.source_domain = merged.source_domain;
        }
        return merged;
      }
    }
  } catch {}
  return song;
}

async function openShared(token) {
  if (!sb) {
    toast('ลิงก์นี้ต้องการการเชื่อมต่อเซิร์ฟเวอร์', true);
    return;
  }
  toast('⏳ กำลังโหลดสคริปต์เพลงที่แชร์มา…');
  const { data, error } = await sb.rpc('get_shared_playlist', { p_token: token });
  if (error || !data) {
    toast('ไม่พบเซ็ตเพลงนี้ หรือเจ้าของปิดการแชร์แล้ว', true);
    return;
  }
  await hydrateSharedPlaylistSongs(data);
  curPl = { shared: true, data, token };
  plSearchQuery = '';
  show('playlist');
  renderPlView();
}

function importShared() {
  const { data, token } = curPl, book = loadBook(), have = new Set(book.map(s => s.id)), itemsToCreate = [];
  const rawItemsMeta = Array.isArray(data.rawItems) ? data.rawItems : [];
  const metaBySongId = new Map();
  rawItemsMeta.forEach(it => {
    if (it && typeof it === 'object' && it.songId) metaBySongId.set(String(it.songId), it);
  });

  for (const s of (data.songs || [])) {
    const id = 'sh-' + (token || 'set').slice(0, 6) + '-' + s.id;
    const m = metaBySongId.get(String(s.id)) || {};
    itemsToCreate.push({
      id: 'it-' + hash(id + Math.random()),
      type: 'song',
      songId: id,
      targetKey: s.targetKey || m.targetKey || '',
      singer: s.singer || m.singer || '',
      bpm: s.bpm || m.bpm || '',
      cue: s.cue || m.cue || ''
    });
    if (!have.has(id)) {
      book.push({
        id,
        title: s.title,
        artist: s.artist || '',
        key: detectKey(s.text) || s.key || s.original_key || '',
        original_key: s.original_key || s.key || '',
        text: s.text || '',
        images: Array.isArray(s.images) ? [...s.images] : [],
        src: s.src || '',
        chordpro_content: s.chordpro_content || '',
        source_domain: s.source_domain || '',
        is_verified: !!s.is_verified,
        cue: s.cue || m.cue || '',
        sections: Array.isArray(s.sections) ? s.sections : [],
        shift: s.shift || 0,
        savedAt: Date.now()
      });
    }
  }
  saveBook(book);
  const p = createPlaylist(data.name, itemsToCreate);
  renderSongbook();
  toast('บันทึกทั้งเซ็ตเพลงเข้าคลังแล้ว ✔');
  const hasShareQuery = !!getSharedQueryToken();
  if (hasShareQuery || location.hash.startsWith('#/p/') || location.hash.startsWith('#/s/')) {
    history.replaceState(history.state, '', location.pathname);
  }
  curPl = { id: p.id };
  renderPlView();
}

async function handleAdminRoute() {
  const adminEl = $('#adminView');
  if (adminEl && !isAdminUser()) adminEl.hidden = true;
  if (authReadyPromise) {
    try { await authReadyPromise; } catch {}
  }
  if (profPromise) {
    try { await profPromise; } catch {}
  }
  if (!isAdminRouteUrl()) return;
  if (!isAdminUser()) {
    redirectUnauthorizedAdmin(true);
    return;
  }
  openAdminUsersView({ push: false });
}

function route() {
  if (isAdminRouteUrl()) {
    handleAdminRoute();
    return;
  }

  const queryToken = getSharedQueryToken();
  if (queryToken) {
    openShared(queryToken);
    return;
  }

  const selfMatch = location.hash.match(/^#\/s\/([A-Za-z0-9_-]+)/);
  if (selfMatch) {
    try {
      const data = decodePlaylistSharePayload(selfMatch[1]);
      curPl = { shared: true, data, token: selfMatch[1].slice(0, 8) };
      plSearchQuery = '';
      show('playlist');
      renderPlView();
      return;
    } catch {
      toast('ลิงก์แชร์เซ็ตเพลงไม่ถูกต้อง', true);
    }
  }

  const m = location.hash.match(/^#\/p\/([\w-]+)/);
  if (m) {
    openShared(m[1]);
    return;
  }

  if (location.hash === '#/friends') {
    openFriendsView({ push: false });
    return;
  }

  const liveMatch = location.hash.match(/^#\/live(?:\/([A-Za-z0-9_-]+))?/);
  if (liveMatch) {
    openLiveRoomView({ push: false, roomCode: liveMatch[1] || '' });
    return;
  }

  if (document.body.dataset.view === 'admin') {
    show('home', false);
  }
}

/* ==============================================================================
 * 14) PWA Controller & Service Worker
 * ============================================================================== */
let deferredPrompt = null;

function registerPWA() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then(reg => {
        try { if (typeof reg.update === 'function') reg.update().catch(() => {}); } catch (_) {}
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              try {
                LS.set('mellowchords.lastSeenVersion', '');
                const navBtn = $('#noticeNavBtn');
                if (navBtn) navBtn.textContent = `📢 ${CURRENT_VERSION} • ใหม่`;
                if (!document.querySelector('.modal')) {
                  openNoticeModal(false);
                }
              } catch (_) {}
              toast('💡 อัปเดตแอปเป็นเวอร์ชันใหม่แล้ว (ดูรายละเอียดใน Notice)');
            }
          });
        });
      }).catch(() => {});
    });
  }

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    const btn = $('#pwaInstallHeaderBtn');
    if (btn) btn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    const btn = $('#pwaInstallHeaderBtn');
    if (btn) btn.hidden = true;
    toast('🎉 ติดตั้งแอปลงเครื่องเรียบร้อยแล้ว!');
  });
}

async function installPWA() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      const btn = $('#pwaInstallHeaderBtn');
      if (btn) btn.hidden = true;
    }
    deferredPrompt = null;
  } else {
    modal('📲 วิธีติดตั้งแอปลงมือถือ / แท็บเล็ต', (box, close) => {
      const info = mk('div');
      info.innerHTML = `
        <p style="margin-top:0">เมื่อติดตั้งแล้ว แอปจะเปิดแบบ<b>เต็มจอไร้แถบเบราว์เซอร์</b> และ<b>เปิดดูคอร์ดออฟไลน์ได้ 100%</b>:</p>
        <div class="card" style="padding:12px; margin-bottom:10px">
          <b style="color:var(--accent)">🍎 สำหรับ iPhone / iPad (Safari)</b>
          <ol style="margin:6px 0 0; padding-left:20px; font-size:0.92rem">
            <li>แตะปุ่ม <b>แชร์ (Share ⎙)</b> ที่แถบด้านล่างหรือมุมบนของ Safari</li>
            <li>เลื่อนลงมาแล้วเลือก <b>“เพิ่มไปยังหน้าจอโฮม” (Add to Home Screen)</b></li>
            <li>กด <b>“เพิ่ม” (Add)</b> แล้วเปิดแอปจากไอคอนบนหน้าจอโฮมได้เลย</li>
          </ol>
        </div>
        <div class="card" style="padding:12px; margin-bottom:14px">
          <b style="color:var(--ok)">🤖 สำหรับ Android / Chrome</b>
          <ol style="margin:6px 0 0; padding-left:20px; font-size:0.92rem">
            <li>แตะเมนู <b>⋮ (มุมขวาบน)</b> ของเบราว์เซอร์ Chrome</li>
            <li>เลือก <b>“ติดตั้งแอป” (Install app)</b> หรือ <b>“เพิ่มลงในหน้าจอหลัก”</b></li>
          </ol>
        </div>
      `;
      const okBtn = btn('เข้าใจแล้ว', close, 'primary');
      okBtn.style.width = '100%';
      box.append(info, okBtn);
    });
  }
}

const pwaBtn = $('#pwaInstallHeaderBtn');
if (pwaBtn) pwaBtn.onclick = installPWA;


/* ==============================================================================
 * 14.5) โหมดค้นหาเพลงต่อไปด่วน (Next Song Quick Switcher จากทุกหน้า)
 * ============================================================================== */
function openQuickSongSwitcherModal(initialQuery = '', opts = {}) {
  const openInNewTab = !!(opts && opts.openInNewTab);
  const overLightbox = Boolean((opts && opts.overLightbox) || ($('#lightbox') && !$('#lightbox').hidden));

  // When invoked from global shortcuts or header search while inside an active Live Room, route to Live Room Tabs!
  if (!opts?.liveRoomCtx && document.body.dataset.view === 'live-room' && liveRoomUIInstance && liveRoomUIInstance.isInActiveRoom()) {
    liveRoomUIInstance.openTabSwitcher(openInNewTab, overLightbox);
    return;
  }

  const lrCtx = (opts && opts.liveRoomCtx) || null;
  const isLrMode = Boolean(lrCtx && typeof lrCtx.onPickSong === 'function');
  const modalTitle = isLrMode
    ? (openInNewTab
        ? '📑 เปิดแท็บเตรียมเพลงของห้อง Live (ซิงก์ทั้งวงเมื่อสลับแท็บ)'
        : '🔍 ค้นหาเพลงและซิงก์ทั้งห้อง Live ทันที')
    : (openInNewTab
        ? '📑 เปิดแท็บเพลงใหม่ (เพลงเดิมไม่หาย)'
        : '🔍 ค้นหาและเปลี่ยนเพลงต่อไปทันที');

  const effectiveSetlistCtx = isLrMode
    ? {
        plId: 'live-room',
        name: (lrCtx.room && lrCtx.room.name) || 'ห้อง Live',
        index: Number(lrCtx.currentIndex) || 0,
        songs: Array.isArray(lrCtx.existingSongs) ? lrCtx.existingSongs : []
      }
    : activeSetlistContext;

  const commitQuickPick = async (songObj, shiftVal, pickOpts = {}) => {
    const useNewTab = Boolean(pickOpts.newTab);
    const useBg = Boolean(pickOpts.background);
    if (isLrMode) {
      if (songObj && songObj.id) {
        const curBook = loadBook();
        if (!curBook.some(b => b && b.id === songObj.id)) {
          autoSaveSearchedSongToLibrary(songObj);
        }
      }
      await lrCtx.onPickSong(songObj, shiftVal, { newTab: useNewTab, background: useBg });
      return;
    }
    const nextSetCtx = pickOpts.setlistContext !== undefined ? pickOpts.setlistContext : null;
    if (!useNewTab && !useBg) {
      if (nextSetCtx) {
        activeSetlistContext = nextSetCtx;
      } else {
        activeSetlistContext = null;
      }
    }
    openSong(
      songObj,
      shiftVal,
      (useNewTab || useBg)
        ? { newTab: true, background: useBg, setlistContext: nextSetCtx }
        : (nextSetCtx ? { setlistContext: nextSetCtx } : {})
    );
    if (!useBg) {
      const label = pickOpts.toastLabel || (songObj && songObj.title) || '';
      toast(useNewTab ? `📑 เปิดแท็บใหม่: “${label}” ✔` : `🎶 เปิดเพลง “${label}” เรียบร้อย ✔`);
    }
  };

  modal(modalTitle, (box, close, ov) => {
    if (overLightbox && ov) ov.classList.add('is-over-lightbox');
    box.classList.add('quickSwitcherBox');

    const contextBanner = mk('div', 'qsContextBanner');
    if (isLrMode) {
      const lrCurSong = lrCtx.currentSong;
      const roomName = (lrCtx.room && lrCtx.room.name) || 'ห้อง Live';
      const playingLabel = lrCurSong
        ? `🎤 ${escapeHtml(roomName)} — กำลังเล่น: <b>${escapeHtml(lrCurSong.title)}</b>`
        : `🎤 ห้อง Live: <b>${escapeHtml(roomName)}</b>`;
      contextBanner.innerHTML = `
        <div class="qsContextTitle">${playingLabel}</div>
        <small class="muted">แตะชื่อเพลงเพื่อ${openInNewTab ? 'เปิดแท็บใหม่และซิงก์ทั้งวงทันที' : 'เล่นและซิงก์ทั้งวงทันที'} หรือกด <b>“📌 ไว้รอ”</b> เพื่อเตรียมแท็บบนห้อง Live ล่วงหน้าโดยไม่เปลี่ยนเพลงที่กำลังเล่น</small>
      `;
    } else if (openInNewTab) {
      const playingLabel = current && current.song ? `กำลังเล่น: <b>${escapeHtml(current.song.title)}</b>` : 'เปิดแท็บเตรียมไว้รอเล่นต่อ';
      contextBanner.innerHTML = `
        <div class="qsContextTitle">📑 ${playingLabel}</div>
        <small class="muted">แตะชื่อเพลงเพื่อเปิดในแท็บใหม่ หรือกด <b>“📌 ไว้รอ”</b> เพื่อเปิดแท็บรอไว้โดยไม่ออกจากเพลงเดิม</small>
      `;
    } else if (effectiveSetlistCtx && effectiveSetlistCtx.songs && effectiveSetlistCtx.songs.length) {
      const curIdx = effectiveSetlistCtx.index;
      const total = effectiveSetlistCtx.songs.length;
      contextBanner.innerHTML = `
        <div class="qsContextTitle">🎼 เซ็ตเพลง: <b>${escapeHtml(effectiveSetlistCtx.name)}</b> (เพลงที่ ${curIdx + 1}/${total})</div>
        <small class="muted">แตะเพลงเพื่อเปิดทันที หรือกด <b>“＋ แท็บ”</b> เพื่อเปิดแท็บเตรียมไว้รอเล่นต่อ</small>
      `;
    } else if (current && current.song) {
      contextBanner.innerHTML = `
        <div class="qsContextTitle">🎸 เพลงปัจจุบัน: <b>${escapeHtml(current.song.title)}</b></div>
        <small class="muted">แตะเพลงเพื่อเล่นทันที หรือกด <b>“＋ แท็บ”</b> เพื่อเปิดแท็บไว้รอลูกค้าขอเพลง</small>
      `;
    } else {
      contextBanner.innerHTML = `
        <div class="qsContextTitle">🎵 ค้นหาเพลงที่ต้องการเล่น</div>
        <small class="muted">พิมพ์ชื่อเพลงเพื่อเปิดคอร์ดทันที หรือเปิดหลายแท็บไว้สลับเล่นสด</small>
      `;
    }

    const searchWrap = mk('div', 'searchWrap');
    searchWrap.style.margin = '10px 0 8px';
    const sIcon = mk('span', 'sIcon', '🔍');
    const input = mk('input');
    input.type = 'search';
    input.id = 'qsModalInput';
    input.placeholder = isLrMode
      ? (openInNewTab ? 'พิมพ์ชื่อเพลงที่จะเตรียมในแท็บห้อง Live (คลัง & Chordtabs)…' : 'พิมพ์ชื่อเพลงที่จะเล่นต่อในห้อง Live…')
      : (openInNewTab ? 'พิมพ์ชื่อเพลงที่จะเปิดในแท็บใหม่…' : 'พิมพ์ชื่อเพลงที่ต้องการเล่นต่อ…');
    input.value = initialQuery;
    input.autocomplete = 'off';
    input.autocapitalize = 'none';

    const clearBtn = mk('button', 'clearBtn', '✕');
    clearBtn.type = 'button';
    clearBtn.hidden = !initialQuery;
    clearBtn.onclick = () => {
      input.value = '';
      clearBtn.hidden = true;
      renderQsResults('');
      input.focus();
    };

    searchWrap.append(sIcon, input, clearBtn);

    const resultsContainer = mk('div', 'qsResultsContainer');
    let qsWebDeb = null, qsWebSeq = 0;

    const wrapWithTabAction = (card, onQueueBg) => {
      const row = mk('div', 'qsItemRow');
      const tabBtn = mk('button', 'qsTabBtn', (openInNewTab || isLrMode) ? '📌 ไว้รอ' : '＋ แท็บ');
      tabBtn.type = 'button';
      tabBtn.title = isLrMode
        ? 'เตรียมแท็บเพลงนี้ไว้บนห้อง Live โดยไม่เปลี่ยนเพลงที่กำลังเล่น'
        : 'เปิดแท็บรอไว้โดยไม่ออกจากเพลงที่กำลังเล่น';
      tabBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onQueueBg(tabBtn);
      };
      row.append(card, tabBtn);
      return row;
    };

    function renderQsResults(qStr) {
      const q = qStr.trim().toLowerCase();
      resultsContainer.replaceChildren();

      const savedBook = loadBook();
      const allKnown = [...savedBook];

      if (!q) {
        // 1. Show upcoming in current setlist (or Live Room setlist)
        if (effectiveSetlistCtx && effectiveSetlistCtx.songs && effectiveSetlistCtx.songs.length) {
          const songs = effectiveSetlistCtx.songs;
          const curIdx = effectiveSetlistCtx.index;
          const upcoming = songs.map((s, idx) => ({ ...s, origIdx: idx })).filter(x => x.origIdx !== curIdx);

          if (upcoming.length) {
            const setHeader = mk('div', 'qsSecHeader', isLrMode
              ? `🎼 เพลงในเซ็ตของห้องนี้ (${upcoming.length} เพลง):`
              : `🎼 เพลงในเซ็ตลิสต์นี้ (${upcoming.length} เพลง):`);
            resultsContainer.appendChild(setHeader);

            for (const s of upcoming) {
              const card = mk('button', 'qsItem' + (s.origIdx === curIdx + 1 ? ' qsNextInQueue' : ''));
              card.type = 'button';
              const isNext = s.origIdx === curIdx + 1;
              const titleDiv = mk('div', 'qsTitleRow');
              titleDiv.innerHTML = `
                <b class="qsTitle">${s.origIdx + 1}. ${escapeHtml(s.title)}</b>
                ${s.key ? `<span class="badge">Key ${escapeHtml(s.key)}</span>` : ''}
                ${s.targetKey && s.targetKey !== s.key ? `<span class="badge green">เล่นจริง: ${escapeHtml(s.targetKey)}</span>` : ''}
                ${isNext ? '<span class="badge accent">⏭ คิวต่อไป</span>' : ''}
                ${s.cue ? `<span class="badge dim">📢 ${escapeHtml(s.cue)}</span>` : ''}
              `;

              const playIcon = mk('span', 'qsPlayAction', openInNewTab ? '📑 เปิดแท็บใหม่' : '▶️ เล่นทันที');
              card.append(titleDiv, playIcon);

              const calcShiftForItem = () => {
                let startShift = typeof s.shift === 'number' ? s.shift : 0;
                if (s.targetKey && s.key) startShift = calcKeyShift(s.key, s.targetKey);
                return startShift;
              };

              card.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const startShift = calcShiftForItem();
                const nextCtx = isLrMode ? null : { ...effectiveSetlistCtx, index: s.origIdx };
                close();
                commitQuickPick(s, startShift, { newTab: openInNewTab, setlistContext: nextCtx, toastLabel: s.title });
              };

              resultsContainer.appendChild(wrapWithTabAction(card, () => {
                const startShift = calcShiftForItem();
                const nextCtx = isLrMode ? null : { ...effectiveSetlistCtx, index: s.origIdx };
                commitQuickPick(s, startShift, { newTab: true, background: true, setlistContext: nextCtx, toastLabel: s.title });
                close();
              }));
            }
          }
        }

        // 2. Show library
        const hotHeader = mk('div', 'qsSecHeader', '📚 เพลงในคลังของคุณ:');
        resultsContainer.appendChild(hotHeader);

        if (!allKnown.length) {
          const emptyHint = mk('div', 'muted small');
          emptyHint.style.padding = '8px 4px';
          emptyHint.textContent = 'ยังไม่มีเพลงในคลัง — พิมพ์ชื่อเพลงด้านบนเพื่อค้นหาจากเว็บ';
          resultsContainer.appendChild(emptyHint);
        }

        for (const s of allKnown.slice(0, 15)) {
          const card = mk('button', 'qsItem');
          card.type = 'button';
          const titleDiv = mk('div', 'qsTitleRow');
          titleDiv.innerHTML = `
            <b class="qsTitle">${escapeHtml(s.title)}</b>
            ${s.key ? `<span class="badge">Key ${escapeHtml(s.key)}</span>` : ''}
            <span class="badge green">💾 ในคลัง</span>
            ${s.images && s.images.length ? '<span class="badge dim">🖼️ คอร์ดภาพ</span>' : ''}
          `;

          const playIcon = mk('span', 'qsPlayAction', openInNewTab ? '📑 เปิดแท็บใหม่' : '▶️ เล่นทันที');
          card.append(titleDiv, playIcon);

          card.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            close();
            commitQuickPick(s, s.shift || 0, { newTab: openInNewTab, setlistContext: null, toastLabel: s.title });
          };

          resultsContainer.appendChild(wrapWithTabAction(card, () => {
            commitQuickPick(s, s.shift || 0, { newTab: true, background: true, setlistContext: null, toastLabel: s.title });
            close();
          }));
        }
        return;
      }

      // 0. If inside an active setlist (or Live Room setlist), search & prioritize songs in this setlist first
      const matchedSetlistIds = new Set();
      if (effectiveSetlistCtx && Array.isArray(effectiveSetlistCtx.songs) && effectiveSetlistCtx.songs.length) {
        const curIdx = effectiveSetlistCtx.index;
        const setlistMatches = effectiveSetlistCtx.songs
          .map((s, idx) => ({ ...s, origIdx: idx }))
          .filter(s => matchesSetlistSongQuery(s, s.origIdx, q));
        if (setlistMatches.length) {
          const setHeader = mk('div', 'qsSecHeader', isLrMode
            ? `🎼 พบในเซ็ตของห้องนี้ (${setlistMatches.length} เพลง):`
            : `🎼 พบในเซ็ตลิสต์นี้ (${setlistMatches.length} เพลง):`);
          resultsContainer.appendChild(setHeader);
          for (const s of setlistMatches) {
            if (s.id) matchedSetlistIds.add(s.id);
            const card = mk('button', 'qsItem' + (s.origIdx === curIdx ? ' qsNextInQueue' : ''));
            card.type = 'button';
            const titleDiv = mk('div', 'qsTitleRow');
            titleDiv.innerHTML = `
              <b class="qsTitle">${s.origIdx + 1}. ${escapeHtml(s.title)}</b>
              ${s.key ? `<span class="badge">Key ${escapeHtml(s.key)}</span>` : ''}
              ${s.targetKey && s.targetKey !== s.key ? `<span class="badge green">เล่นจริง: ${escapeHtml(s.targetKey)}</span>` : ''}
              ${s.origIdx === curIdx ? '<span class="badge accent">▶️ กำลังเล่น</span>' : '<span class="badge accent">🎼 ในเซ็ต</span>'}
              ${s.cue ? `<span class="badge dim">📢 ${escapeHtml(s.cue)}</span>` : ''}
            `;
            const playIcon = mk('span', 'qsPlayAction', openInNewTab ? '📑 เปิดแท็บใหม่' : '▶️ เล่นทันที');
            card.append(titleDiv, playIcon);

            const calcShiftForItem = () => {
              let startShift = typeof s.shift === 'number' ? s.shift : 0;
              if (s.targetKey && s.key) startShift = calcKeyShift(s.key, s.targetKey);
              return startShift;
            };

            card.onclick = async (e) => {
              e.preventDefault();
              e.stopPropagation();
              let songToOpen = s;
              if (!isLrMode && effectiveSetlistCtx.plId === 'shared' && typeof ensureSharedSongPlayable === 'function') {
                songToOpen = await ensureSharedSongPlayable(s);
                effectiveSetlistCtx.songs[s.origIdx] = songToOpen;
              }
              const startShift = calcShiftForItem();
              const nextCtx = isLrMode ? null : { ...effectiveSetlistCtx, index: s.origIdx };
              close();
              await commitQuickPick(songToOpen, startShift, { newTab: openInNewTab, setlistContext: nextCtx, toastLabel: s.title });
            };

            resultsContainer.appendChild(wrapWithTabAction(card, () => {
              const startShift = calcShiftForItem();
              const nextCtx = isLrMode ? null : { ...effectiveSetlistCtx, index: s.origIdx };
              commitQuickPick(s, startShift, { newTab: true, background: true, setlistContext: nextCtx, toastLabel: s.title });
              close();
            }));
          }
        }
      }

      // Filter with query (prioritizing title)
      const tokens = q.split(/\s+/).filter(Boolean);
      const matches = allKnown.filter(s => {
        if (s.id && matchedSetlistIds.has(s.id)) return false;
        const full = (s.title + ' ' + (s.artist || '') + ' ' + (s.text || '')).toLowerCase();
        return tokens.every(tok => full.includes(tok));
      });

      matches.sort((a, b) => {
        const aExact = a.title.toLowerCase() === q;
        const bExact = b.title.toLowerCase() === q;
        if (aExact && !bExact) return -1;
        if (!aExact && bExact) return 1;
        const aStarts = a.title.toLowerCase().startsWith(q);
        const bStarts = b.title.toLowerCase().startsWith(q);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;
        return a.title.localeCompare(b.title, 'th');
      });

      if (matches.length) {
        const header = mk('div', 'qsSecHeader', `🎵 พบในคลัง ${matches.length} เพลง:`);
        resultsContainer.appendChild(header);

        for (const s of matches) {
          const card = mk('button', 'qsItem');
          card.type = 'button';
          const isSaved = savedBook.some(x => x.id === s.id);
          const inSetlist = effectiveSetlistCtx && effectiveSetlistCtx.songs.some(x => x.id === s.id);

          const displayTitle = s.artist && !s.title.toLowerCase().includes(s.artist.toLowerCase())
            ? `${s.title} - ${s.artist}`
            : s.title;

          const titleDiv = mk('div', 'qsTitleRow');
          titleDiv.innerHTML = `
            <b class="qsTitle">${escapeHtml(displayTitle)}</b>
            ${s.key ? `<span class="badge">Key ${escapeHtml(s.key)}</span>` : ''}
            ${inSetlist ? '<span class="badge accent">🎼 ในเซ็ต</span>' : ''}
            <span class="badge ${isSaved ? 'green' : 'dim'}">${isSaved ? '💾 ในคลัง' : '🌐 เว็บ'}</span>
            ${s.images && s.images.length ? '<span class="badge dim">🖼️ คอร์ดภาพ</span>' : ''}
          `;

          const playIcon = mk('span', 'qsPlayAction', openInNewTab ? '📑 เปิดแท็บใหม่' : '▶️ เล่นทันที');
          card.append(titleDiv, playIcon);

          card.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            let targetCtx = null;
            if (!isLrMode && inSetlist) {
              const idx = effectiveSetlistCtx.songs.findIndex(x => x.id === s.id);
              targetCtx = idx >= 0 ? { ...effectiveSetlistCtx, index: idx } : effectiveSetlistCtx;
            }
            close();
            commitQuickPick(s, s.shift || 0, { newTab: openInNewTab, setlistContext: targetCtx, toastLabel: displayTitle });
          };

          resultsContainer.appendChild(wrapWithTabAction(card, () => {
            commitQuickPick(s, s.shift || 0, { newTab: true, background: true, setlistContext: null, toastLabel: displayTitle });
            close();
          }));
        }
      }

      // Always show 1-Tap Web Search & Open Card if searching
      const runQuickWebOpen = async (tabOpts) => {
        toast(`⏳ กำลังดึงคอร์ดเพลง “${qStr}” จากเว็บ…`);
        close();
        const isTabMode = !!(tabOpts && (tabOpts.newTab || tabOpts.background));
        const isBgMode = !!(tabOpts && tabOpts.background);

        try {
          const { results: webResults } = await searchRealWebChords(qStr);
          if (webResults && webResults.length) {
            const targetItem = webResults[0];
            try {
              const loaded = await loadRealWebChordResult(targetItem, webResults);
              const dispName = loaded.artist && !loaded.title.toLowerCase().includes(loaded.artist.toLowerCase())
                ? `${loaded.title} - ${loaded.artist}`
                : loaded.title;
              await commitQuickPick(loaded, 0, { newTab: isTabMode, background: isBgMode, setlistContext: null, toastLabel: dispName });
              return;
            } catch {}

            // Direct fallback with targetItem
            const dispFallback = targetItem.artist && !targetItem.title.toLowerCase().includes(targetItem.artist.toLowerCase())
              ? `${targetItem.title} - ${targetItem.artist}`
              : (targetItem.title || qStr);
            await commitQuickPick({
              id: targetItem.id,
              title: targetItem.title || qStr,
              artist: targetItem.artist || '',
              key: targetItem.key || 'C',
              text: targetItem.realChords && targetItem.realChords.length
                ? `[Intro]\n${targetItem.realChords.join('   ')}`
                : '',
              images: targetItem.images || [],
              src: targetItem.url || ''
            }, 0, { newTab: isTabMode, background: isBgMode, setlistContext: null, toastLabel: dispFallback });
            return;
          }
        } catch {}

        // Fallback: always open song sheet for qStr so user is never stuck on previous song!
        await commitQuickPick({
          id: 'q-' + Date.now(),
          title: qStr,
          artist: '',
          key: 'C',
          text: '',
          images: [],
          src: ''
        }, 0, { newTab: isTabMode, background: isBgMode, setlistContext: null, toastLabel: qStr });
      };

      const webActionCard = mk('button', 'qsItem qsWebActionCard');
      webActionCard.type = 'button';
      webActionCard.innerHTML = `
        <div class="qsTitleRow">
          <b class="qsTitle">🌐 ดึงคอร์ด “${escapeHtml(qStr)}” จาก Chordtabs ${openInNewTab ? (isLrMode ? 'เข้าแท็บห้อง Live' : 'ในแท็บใหม่') : (isLrMode ? 'และซิงก์ทั้งห้องทันที' : 'และเปิดเล่นทันที')}</b>
          <span class="badge green">chordtabs.in.th (คอร์ดภาพ)</span>
        </div>
        <span class="qsPlayAction">${openInNewTab ? '📑 เปิดแท็บใหม่' : '⚡ เปิดทันที'}</span>
      `;
      webActionCard.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        webActionCard.disabled = true;
        runQuickWebOpen(openInNewTab ? { newTab: true } : {});
      };

      const webActionRow = wrapWithTabAction(webActionCard, (btnEl) => {
        btnEl.disabled = true;
        runQuickWebOpen({ newTab: true, background: true });
      });
      webActionRow.style.marginTop = matches.length ? '10px' : '0';
      resultsContainer.appendChild(webActionRow);

      // Live Chordtabs results list inside modal
      if (qStr.trim().length >= 2) {
        const webListWrap = mk('div');
        webListWrap.style.marginTop = '10px';
        webListWrap.innerHTML = `<div class="muted small" style="padding:6px 4px"><span class="spinner"></span> กำลังค้นหาคอร์ดจาก Chordtabs สำหรับ “${escapeHtml(qStr)}”…</div>`;
        resultsContainer.appendChild(webListWrap);

        clearTimeout(qsWebDeb);
        const curTok = ++qsWebSeq;
        qsWebDeb = setTimeout(async () => {
          try {
            const { results: webItems } = await searchRealWebChords(qStr);
            if (curTok !== qsWebSeq) return;
            webListWrap.replaceChildren();
            const onlyWeb = (webItems || []).filter(x => x.source !== 'builtin');
            if (!onlyWeb.length) return;

            webListWrap.appendChild(mk('div', 'qsSecHeader', `🌐 เลือกศิลปินจาก Chordtabs (${onlyWeb.length}):`));
            for (const item of onlyWeb) {
              const wCard = mk('button', 'qsItem');
              wCard.type = 'button';
              const disp = item.artist && !item.title.toLowerCase().includes(item.artist.toLowerCase())
                ? `${item.title} - ${item.artist}`
                : item.title;
              const tRow = mk('div', 'qsTitleRow');
              tRow.innerHTML = `
                <b class="qsTitle">${escapeHtml(disp)}</b>
                ${item.key ? `<span class="badge">Key ${escapeHtml(item.key)}</span>` : ''}
                <span class="badge green">${escapeHtml(item.domain)}</span>
              `;
              const pAct = mk('span', 'qsPlayAction', openInNewTab ? '📑 เปิดแท็บใหม่' : '▶️ เปิดคอร์ด');
              wCard.append(tRow, pAct);

              const openWebItem = async (tabOpts) => {
                const isTabMode = !!(tabOpts && (tabOpts.newTab || tabOpts.background));
                const isBgMode = !!(tabOpts && tabOpts.background);
                toast(`⏳ กำลังดึงรูปคอร์ด “${disp}”…`);
                close();
                try {
                  const loaded = await loadRealWebChordResult(item, onlyWeb);
                  await commitQuickPick(loaded, 0, { newTab: isTabMode, background: isBgMode, setlistContext: null, toastLabel: disp });
                } catch {
                  toast('การเชื่อมต่อไปยังเว็บต้นทางติดขัด กรุณาลองใหม่ครับ', true);
                }
              };

              wCard.onclick = (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                wCard.disabled = true;
                pAct.textContent = '⏳ กำลังดึง…';
                openWebItem(openInNewTab ? { newTab: true } : {});
              };
              webListWrap.appendChild(wrapWithTabAction(wCard, (btnEl) => {
                btnEl.disabled = true;
                openWebItem({ newTab: true, background: true });
              }));
            }
          } catch {}
        }, 420);
      }
    }

    input.oninput = () => {
      clearBtn.hidden = !input.value.trim();
      renderQsResults(input.value);
    };

    box.append(contextBanner, searchWrap, resultsContainer);

    if (window.MellowSongSuggestUI && getSongSuggestService()) {
      searchWrap.classList.add('ssAnchor');
      const qsSuggestCtrl = window.MellowSongSuggestUI.attach({
        inputEl: input,
        containerEl: searchWrap,
        service: getSongSuggestService(),
        limit: 7,
        showEmptyHistory: false,
        onSelect: (item) => {
          if (!item) return;
          if (item.source === 'book') {
            const songId = item.meta && item.meta.songId;
            const found = loadBook().find(s => (songId && s.id === songId) || s.title === item.title);
            if (found) {
              recordSearchHistory(found.title);
              close();
              commitQuickPick(found, found.shift || 0, { newTab: openInNewTab, setlistContext: null, toastLabel: found.title });
              return;
            }
          }
          if (item.source === 'db') {
            recordSearchHistory(item.title);
            close();
            openSuggestedDbItem(
              item,
              isLrMode
                ? {
                    newTab: openInNewTab,
                    onLoadedSong: (loaded, sh, oOpts) => commitQuickPick(loaded, sh, { newTab: Boolean(oOpts && oOpts.newTab), background: Boolean(oOpts && oOpts.background), toastLabel: loaded.title })
                  }
                : (openInNewTab ? { newTab: true } : {})
            );
            return;
          }
          const queryText = buildSuggestSearchQuery(item);
          input.value = queryText;
          clearBtn.hidden = !queryText;
          recordSearchHistory(queryText);
          renderQsResults(queryText);
        },
        onFill: (filled) => {
          clearBtn.hidden = !filled;
          renderQsResults(filled);
        }
      });
      if (ov && Array.isArray(ov._onCloseCallbacks)) {
        ov._onCloseCallbacks.push(() => {
          clearTimeout(qsWebDeb);
          if (qsSuggestCtrl) qsSuggestCtrl.destroy();
        });
      }
    } else if (ov && Array.isArray(ov._onCloseCallbacks)) {
      ov._onCloseCallbacks.push(() => clearTimeout(qsWebDeb));
    }

    renderQsResults(initialQuery);
    setTimeout(() => input.focus(), 80);
  });
}
if ($('#hdrSearchBtn')) $('#hdrSearchBtn').onclick = () => openQuickSongSwitcherModal();
if ($('#quickNextSongBtn')) $('#quickNextSongBtn').onclick = () => openQuickSongSwitcherModal();
if ($('#dockSearchBtn')) $('#dockSearchBtn').onclick = () => openQuickSongSwitcherModal();
if ($('#stageQuickSearchBtn')) $('#stageQuickSearchBtn').onclick = () => openQuickSongSwitcherModal();
if ($('#stageNewTabBtn')) $('#stageNewTabBtn').onclick = () => openQuickSongSwitcherModal('', { openInNewTab: true });
if ($('#setlistSearchBtn')) $('#setlistSearchBtn').onclick = () => openQuickSongSwitcherModal();
if ($('#setlistInfoTrigger')) $('#setlistInfoTrigger').onclick = () => openQuickSongSwitcherModal();
if ($('#liveCueNextRow')) {
  $('#liveCueNextRow').onclick = () => {
    if (activeSetlistContext && activeSetlistContext.songs && activeSetlistContext.index < activeSetlistContext.songs.length - 1) {
      activeSetlistContext.index++;
      const nextSong = activeSetlistContext.songs[activeSetlistContext.index];
      let startShift = typeof nextSong.shift === 'number' && !isNaN(nextSong.shift) ? nextSong.shift : 0;
      if (nextSong.targetKey && nextSong.key) {
        startShift = calcKeyShift(nextSong.key, nextSong.targetKey);
      }
      openSong(nextSong, startShift);
      toast(`▶️ เปิดเพลงถัดไป: “${nextSong.title}” เรียบร้อย ✔`);
    } else {
      openQuickSongSwitcherModal();
    }
  };
}

/* ==============================================================================
 * 14B) Modular Feature Integration (Setlist Picker, Chord Dual View, MIDI)
 * ============================================================================== */
let setlistPickerInstance = null;
let chordDualViewInstance = null;
let midiControllerInstance = null;

function upsertSongToBookForModules(song) {
  if (!song || !song.title) return song;
  const book = loadBook();
  const id = song.id || ('s-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6));
  const origKey = song.original_key || detectKey(song.text) || (song.parsedChordSheet && (song.parsedChordSheet.original_key || song.parsedChordSheet.originalKey)) || song.key || '';
  const cpContent = song.chordpro_content || (song.parsedChordSheet && (song.parsedChordSheet.chordpro_content || song.parsedChordSheet.chordPro)) || '';
  const srcDomain = song.source_domain || (song.parsedChordSheet && song.parsedChordSheet.source_domain) || (window.MellowChordParser ? window.MellowChordParser.detectSourceDomain(song) : 'unknown');
  const normalized = {
    id,
    title: song.title,
    artist: song.artist || '',
    key: origKey,
    original_key: origKey,
    chordpro_content: cpContent,
    source_domain: srcDomain,
    is_verified: Boolean(song.is_verified || (song.parsedChordSheet && song.parsedChordSheet.is_verified)),
    text: song.text || '',
    images: Array.isArray(song.images) ? song.images : [],
    sections: Array.isArray(song.sections) ? song.sections : [],
    parsedChordSheet: song.parsedChordSheet || undefined,
    src: song.src || song.sourceUrl || song.url || '',
    shift: typeof song.shift === 'number' ? song.shift : 0,
    savedAt: song.savedAt || Date.now()
  };
  const idx = book.findIndex(s => s.id === normalized.id);
  if (idx >= 0) {
    book[idx] = { ...book[idx], ...normalized };
  } else {
    book.push(normalized);
  }
  saveBook(book);
  renderSongbook();
  if (cloudOn()) syncAll();
  return idx >= 0 ? book[idx] : normalized;
}

if (window.MellowChordParser && typeof window.MellowChordParser.configureBackend === 'function') {
  window.MellowChordParser.configureBackend({
    getSupabase: () => sb,
    getCurrentUser: () => getCurrentUserSummary(),
    isCloudActive: () => cloudOn()
  });
}

// 1) Setlist Songbook Picker & Online Auto-Add
if (window.MellowSetlistPicker && typeof window.MellowSetlistPicker.createPicker === 'function') {
  setlistPickerInstance = window.MellowSetlistPicker.createPicker({
    getSongbook: () => loadBook(),
    getFavIds: () => [...favs()],
    searchOnline: async (query) => {
      const res = await searchRealWebChords(query);
      return Array.isArray(res) ? res : (res && Array.isArray(res.results) ? res.results : []);
    },
    loadOnlineSong: (item, allResults) => loadRealWebChordResult(item, allResults),
    saveSongToBook: song => upsertSongToBookForModules(song),
    addSongToSetlist: (setlistId, song) => {
      if (!setlistId || !song || !song.id) return false;
      let added = false;
      mutPl(setlistId, x => {
        x.songIds = Array.isArray(x.songIds) ? x.songIds : [];
        const exists = x.songIds.some(raw => {
          const it = normalizePlItem(raw);
          return it.type !== 'break' && it.songId === song.id;
        });
        if (!exists) {
          x.songIds.push({
            id: 'pi-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
            type: 'song',
            songId: song.id,
            targetKey: '',
            singer: '',
            bpm: '',
            cue: ''
          });
          added = true;
        }
      });
      return added;
    },
    removeSongFromSetlist: (setlistId, songId) => {
      if (!setlistId || !songId) return false;
      let removed = false;
      mutPl(setlistId, x => {
        if (!Array.isArray(x.songIds)) return;
        const idx = x.songIds.findIndex(raw => {
          const it = normalizePlItem(raw);
          return it.type !== 'break' && it.songId === songId;
        });
        if (idx >= 0) {
          x.songIds.splice(idx, 1);
          removed = true;
        }
      });
      return removed;
    },
    onChanged: () => {
      renderPlaylists();
      if (document.body.dataset.view === 'playlist') renderPlView();
    },
    onToast: (msg, isErr) => toast(msg, isErr)
  });
}

function openSetlistSongPicker(playlist) {
  if (!setlistPickerInstance || !playlist) return;
  const items = (playlist.songIds || []).map(normalizePlItem);
  const currentSongIds = items.filter(it => it.type !== 'break').map(it => it.songId).filter(Boolean);
  setlistPickerInstance.open({
    setlistId: playlist.id,
    setlistName: playlist.name,
    currentSongIds
  });
}

// 2) Image-to-Text Chord Parser, ChordTextViewer & Verify/Teach Calibration UI
if (window.MellowChordDualView && typeof window.MellowChordDualView.createDualView === 'function') {
  chordDualViewInstance = window.MellowChordDualView.createDualView({
    onModeChange: (mode) => {
      if (!current) return;
      const hasImages = !!(current.song.images && current.song.images.length);
      const hasText = !hasImages && !!(current.song.text && current.song.text.trim());
      if (mode === 'text' && hasImages) {
        if ($('#galleryWrap')) $('#galleryWrap').hidden = true;
        if ($('#sheet')) $('#sheet').hidden = true;
        if ($('#tpGrp')) $('#tpGrp').hidden = false;
      } else {
        if ($('#galleryWrap')) $('#galleryWrap').hidden = !hasImages;
        if ($('#sheet')) $('#sheet').hidden = !hasText;
        if ($('#tpGrp')) $('#tpGrp').hidden = !hasText;
      }
      if (typeof syncFullscreenChordControls === 'function') syncFullscreenChordControls();
    },
    onShiftChange: (newShift) => {
      if (!current) return;
      current.shift = normShift(newShift);
      renderSong(false);
    },
    onParsedSaved: (songId, parsedData) => {
      if (!parsedData) return;
      const origKey = parsedData.original_key || parsedData.originalKey || '';
      const cpContent = parsedData.chordpro_content || parsedData.chordPro || '';
      const srcDomain = parsedData.source_domain || parsedData.sourceDomain || 'chordtabs';
      const verified = Boolean(parsedData.is_verified);

      if (current && current.song && (!songId || current.song.id === songId)) {
        current.song.parsedChordSheet = parsedData;
        current.song.original_key = origKey || current.song.original_key || current.song.key || '';
        current.song.chordpro_content = cpContent;
        current.song.source_domain = srcDomain;
        current.song.is_verified = verified;
        if (origKey) current.song.key = origKey;
      }

      const book = loadBook();
      const idx = book.findIndex(s => s.id === songId);
      if (idx >= 0) {
        book[idx] = {
          ...book[idx],
          parsedChordSheet: parsedData,
          key: origKey || book[idx].key || '',
          original_key: origKey || book[idx].original_key || book[idx].key || '',
          chordpro_content: cpContent,
          source_domain: srcDomain,
          is_verified: verified
        };
        saveBook(book);
        renderSongbook();
        if (cloudOn()) syncAll();
      } else if (verified && current && current.song) {
        // User verified & taught an unsaved online chord -> save to Songbook automatically
        upsertSongToBookForModules({
          ...current.song,
          id: current.song.id || songId,
          key: origKey || current.song.key || 'C',
          original_key: origKey || current.song.key || 'C',
          chordpro_content: cpContent,
          source_domain: srcDomain,
          is_verified: true,
          parsedChordSheet: parsedData
        });
      }

      if (current && current.song && (!songId || current.song.id === songId)) {
        renderSong(false);
      }
    },
    onChordClick: (chordName) => {
      if (typeof showChordPopup === 'function') showChordPopup(chordName);
    },
    resolveImageUrls: async (song) => {
      if (!song || !Array.isArray(song.images) || !song.images.length) return [];
      if (galUrls && galUrls.length && current && current.song && current.song.id === song.id) {
        return galUrls.slice();
      }
      const resolved = [];
      for (const id of song.images) {
        if (typeof id === 'string' && /^(https?:|data:|blob:)/i.test(id)) {
          resolved.push(id);
        } else {
          const b = await getImg(id);
          if (b instanceof Blob) resolved.push(URL.createObjectURL(b));
        }
      }
      return resolved;
    },
    getImageBlob: async (song) => {
      if (!song || !Array.isArray(song.images) || !song.images.length) {
        throw new Error('ไม่พบรูปภาพคอร์ดในเพลงนี้');
      }
      const first = song.images[0];
      if (typeof first === 'string' && /^(https?:|data:|blob:)/i.test(first)) {
        return fetchImageBlobForOcr(first);
      }
      const idbBlob = await getImg(first);
      if (idbBlob instanceof Blob) return idbBlob;
      if (typeof first === 'string') return fetchImageBlobForOcr(first);
      throw new Error('ไม่สามารถโหลดรูปภาพสำหรับแกะคอร์ดได้');
    },
    onToast: (msg, isErr) => toast(msg, isErr)
  });

  const dualToolbarEl = $('#chordDualViewToolbar');
  const dualTextEl = $('#chordDualViewText');
  if (dualToolbarEl && dualTextEl) {
    chordDualViewInstance.mount(dualToolbarEl, dualTextEl);
  }
}

async function syncSongViewLightboxToSong(target) {
  const lb = $('#lightbox');
  if (!lb || lb.hidden || !target) return;
  const imgs = Array.isArray(target.images) ? target.images : [];
  if (!imgs.length) {
    if ($('#lbClose')) $('#lbClose').click();
    else lb.hidden = true;
    return;
  }
  const first = imgs[0];
  if (typeof first === 'string' && /^(https?:|data:|blob:)/i.test(first)) {
    setLightboxImgSrc(first);
  } else if (typeof first === 'string') {
    try {
      const b = await getImg(first);
      if (b instanceof Blob && current && current.song && current.song.id === target.id && !lb.hidden) {
        const u = URL.createObjectURL(b);
        galUrls.push(u);
        setLightboxImgSrc(u);
      }
    } catch {}
  }
}

// 3) MIDI Footswitch Controller & Settings UI
function navigateSongByMidi(direction) {
  // Priority: Real-time Live Room MIDI Sync (Host broadcasts to all / Member locked or local)
  if (document.body.dataset.view === 'live-room' && liveRoomUIInstance && liveRoomUIInstance.isInActiveRoom()) {
    liveRoomUIInstance.handleMidiStep(direction);
    return;
  }
  if (document.body.dataset.view !== 'song') {
    toast(direction > 0 ? '🎹 MIDI: เพลงถัดไป (เปิดหน้าเพลงหรือ Live Room เพื่อใช้งาน)' : '🎹 MIDI: เพลงก่อนหน้า (เปิดหน้าเพลงหรือ Live Room เพื่อใช้งาน)');
    return;
  }
  if (activeSetlistContext && Array.isArray(activeSetlistContext.songs) && activeSetlistContext.songs.length) {
    const nextIdx = activeSetlistContext.index + direction;
    if (nextIdx < 0 || nextIdx >= activeSetlistContext.songs.length) {
      toast(direction > 0 ? '🎹 ถึงเพลงสุดท้ายของเซ็ตแล้ว' : '🎹 อยู่ที่เพลงแรกของเซ็ตแล้ว');
      return;
    }
    activeSetlistContext.index = nextIdx;
    const target = activeSetlistContext.songs[nextIdx];
    let startShift = typeof target.shift === 'number' && !isNaN(target.shift) ? target.shift : 0;
    const origKey = target.original_key || target.key || detectKey(target.text || '');
    if (target.targetKey && origKey) {
      startShift = calcKeyShift(origKey, target.targetKey);
    }
    openSong(target, startShift);
    syncSongViewLightboxToSong(target);
    toast(`🎹 MIDI ${direction > 0 ? '⏭' : '⏮'} ${target.title}`);
    return;
  }
  // Fallback: step through Songbook when playing outside a setlist
  const book = loadBook();
  if (!book.length || !current) return;
  const curIdx = book.findIndex(s => s.id === current.song.id);
  if (curIdx < 0) return;
  const targetIdx = curIdx + direction;
  if (targetIdx < 0 || targetIdx >= book.length) {
    toast(direction > 0 ? '🎹 ถึงเพลงสุดท้ายในคลังแล้ว' : '🎹 อยู่ที่เพลงแรกในคลังแล้ว');
    return;
  }
  const target = book[targetIdx];
  openSong(target, target.shift || 0);
  syncSongViewLightboxToSong(target);
  toast(`🎹 MIDI ${direction > 0 ? '⏭' : '⏮'} ${target.title}`);
}

function openMidiSettingsModal() {
  if (!window.MellowMidi || !midiControllerInstance) return;
  window.MellowMidi.openSettingsModal(midiControllerInstance, {
    onToast: (msg, isErr) => toast(msg, isErr)
  });
}

if (window.MellowMidi && typeof window.MellowMidi.useMidiFootswitch === 'function') {
  midiControllerInstance = window.MellowMidi.useMidiFootswitch({
    onNextSong: () => navigateSongByMidi(1),
    onPrevSong: () => navigateSongByMidi(-1)
  });
  // Auto-init Web MIDI only if already granted (prevents unsolicited permission prompts in Firefox)
  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    navigator.permissions.query({ name: 'midi' }).then(res => {
      if (res && res.state === 'granted') midiControllerInstance.init();
    }).catch(() => {});
  }

  const midiSlot = $('#midiHeaderSlot');
  if (midiSlot && typeof window.MellowMidi.createStatusBadge === 'function') {
    const badge = window.MellowMidi.createStatusBadge(midiControllerInstance, openMidiSettingsModal);
    midiSlot.appendChild(badge);
  }
}

// 4) Friends, Band Groups & Real-time Live Room Integration
let friendsServiceInstance = null;
let friendsUIInstance = null;
let liveRoomServiceInstance = null;
let liveRoomUIInstance = null;

function getCurrentUserSummary() {
  if (user && user.id && !user.isLocal && !user.local) {
    return {
      id: user.id,
      username: (profile && profile.username) || (user.email ? user.email.split('@')[0] : 'นักดนตรี'),
      email: user.email || '',
      isCloud: true
    };
  }
  const localProfile = LS.get(K.localUser, null);
  return {
    id: (localProfile && localProfile.id) || 'local-me',
    username: (localProfile && (localProfile.username || localProfile.name)) || 'นักดนตรี (Local)',
    email: (localProfile && localProfile.email) || 'local@mellowchords.local',
    isCloud: false
  };
}

function getResolvedSetlistsForLiveRoom() {
  const pls = getPls();
  const book = loadBook();
  const songMap = new Map(book.map(s => [s.id, s]));
  return pls.map(p => {
    const rawSource = Array.isArray(p.songIds) && p.songIds.length
      ? p.songIds
      : (Array.isArray(p.items) ? p.items : []);
    const resolvedSongs = [];
    rawSource.forEach(raw => {
      const item = normalizePlItem(raw);
      if (!item || item.type === 'break') return;
      let found = item.songId ? songMap.get(item.songId) : null;
      if (!found && raw && typeof raw === 'object' && raw.title) {
        found = raw;
      }
      if (found) {
        const origKey = (found.text ? detectKey(found.text) : '') || found.key || '';
        const targetKey = item.targetKey || found.targetKey || '';
        resolvedSongs.push({
          ...found,
          targetKey,
          singer: item.singer || found.singer || '',
          bpm: item.bpm || found.bpm || '',
          cue: item.cue || found.cue || '',
          shift: targetKey && origKey ? calcKeyShift(origKey, targetKey) : (found.shift || 0)
        });
      }
    });
    return { id: p.id, name: p.name, songs: resolvedSongs };
  });
}

function openFriendsView(opts = {}) {
  show('friends', opts.push !== false);
  if (friendsUIInstance) {
    friendsUIInstance.refresh();
  }
}

function openLiveRoomView(opts = {}) {
  show('live-room', opts.push !== false);
  if (!liveRoomUIInstance) return;
  if (opts.bandGroupId) {
    liveRoomUIInstance.openWithBandGroup(opts.bandGroupId);
  } else if (opts.roomCode) {
    liveRoomUIInstance.joinByCodeAndEnter(opts.roomCode).catch(err => {
      toast(err.message || 'ไม่พบห้อง Live Room นี้', true);
      liveRoomUIInstance.refresh();
    });
  } else {
    liveRoomUIInstance.refresh();
  }
}

if (window.MellowFriendsService && window.MellowFriendsUI) {
  friendsServiceInstance = window.MellowFriendsService.createService({
    getSupabase: () => sb,
    getCurrentUser: getCurrentUserSummary,
    isCloudActive: () => cloudOn()
  });

  friendsUIInstance = window.MellowFriendsUI.createFriendsUI({
    service: friendsServiceInstance,
    onToast: (msg, isErr) => toast(msg, isErr),
    onOpenLiveWithGroup: (groupId) => openLiveRoomView({ bandGroupId: groupId })
  });

  const friendsMount = $('#friendsMount');
  if (friendsMount) friendsUIInstance.mount(friendsMount);
}

function openLiveRoomSongPicker({ room, existingSongs = [], onAddSong }) {
  const existingIds = new Set((existingSongs || []).map(s => s.id));
  modal('➕ เพิ่มเพลงเข้าเซ็ตในห้อง Live Room', (box, close, ov) => {
    const searchForm = mk('form', 'row ssAnchor');
    searchForm.style.gap = '8px';
    searchForm.style.marginBottom = '10px';

    const searchInp = mk('input', 'grow');
    searchInp.id = 'lrPickerSearchInput';
    searchInp.type = 'search';
    searchInp.autocomplete = 'off';
    searchInp.placeholder = 'ค้นชื่อเพลง / ศิลปินในคลัง หรือกดค้นออนไลน์...';

    const onlineBtn = btn('🌐 ค้นออนไลน์', () => runOnlineSearch(), 'secondary small');
    onlineBtn.id = 'lrPickerOnlineBtn';
    onlineBtn.type = 'button';

    searchForm.append(searchInp, onlineBtn);

    const statusEl = mk('div', 'muted small');
    statusEl.id = 'lrPickerStatus';
    statusEl.style.marginBottom = '8px';

    const listEl = mk('div', 'list');
    listEl.id = 'lrPickerList';
    listEl.style.maxHeight = '52vh';
    listEl.style.overflowY = 'auto';

    function appendSongToLinkedPlaylist(song) {
      if (!room || typeof room.setlist_id !== 'string' || !room.setlist_id.startsWith('pl:')) return;
      const plId = room.setlist_id.slice(3);
      mutPl(plId, pl => {
        if (!Array.isArray(pl.songIds)) pl.songIds = [];
        const exists = pl.songIds.some(raw => normalizePlItem(raw).songId === song.id);
        if (!exists) pl.songIds.push(song.id);
        if (Array.isArray(pl.items) && !pl.items.some(it => it && it.songId === song.id)) {
          pl.items.push({ songId: song.id, targetKey: song.key || '' });
        }
      });
    }

    async function handlePickSong(song) {
      if (!song) return;
      await onAddSong(song);
      existingIds.add(song.id);
      appendSongToLinkedPlaylist(song);
      renderPlaylists();
      renderLocalList(searchInp.value);
    }

    const pickerSelectedIds = new Set();

    async function handlePickSongsBulk(songsArr) {
      const toAdd = (songsArr || []).filter(s => s && !existingIds.has(s.id));
      if (!toAdd.length) return;
      for (const s of toAdd) {
        await onAddSong(s);
        existingIds.add(s.id);
        pickerSelectedIds.delete(s.id);
        appendSongToLinkedPlaylist(s);
      }
      renderPlaylists();
      renderLocalList(searchInp.value);
    }

    function renderLocalList(query = '') {
      const q = String(query || '').trim().toLowerCase();
      const book = loadBook();
      const filtered = book.filter(s => {
        if (!q) return true;
        return String(s.title || '').toLowerCase().includes(q) ||
               String(s.artist || '').toLowerCase().includes(q);
      });
      listEl.innerHTML = '';
      statusEl.textContent = `📚 คลังเพลงของฉัน (${filtered.length} เพลง)`;
      if (!filtered.length) {
        const empty = mk('div', 'muted small', 'ไม่พบเพลงในคลัง — กดปุ่ม "🌐 ค้นออนไลน์" เพื่อดึงคอร์ดจากเว็บเข้าห้องได้เลย');
        empty.style.padding = '16px';
        empty.style.textAlign = 'center';
        listEl.append(empty);
        return;
      }

      const addable = filtered.filter(s => !existingIds.has(s.id));
      if (addable.length) {
        const bulkRow = mk('div', 'row');
        bulkRow.style.cssText = 'gap:8px;flex-wrap:wrap;margin-bottom:8px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.04)';
        const allSel = addable.every(s => pickerSelectedIds.has(s.id));
        bulkRow.append(
          btn(allSel ? 'ล้างที่เลือก' : `☑️ เลือกทั้งหมด (${addable.length})`, () => {
            if (allSel) addable.forEach(s => pickerSelectedIds.delete(s.id));
            else addable.forEach(s => pickerSelectedIds.add(s.id));
            renderLocalList(searchInp.value);
          }, 'small ghost'),
          btn(`➕ เพิ่มที่เลือก (${pickerSelectedIds.size}) เข้าห้อง`, async () => {
            const chosen = addable.filter(s => pickerSelectedIds.has(s.id));
            if (!chosen.length) {
              toast('กรุณาติ๊กเลือกเพลงก่อน', true);
              return;
            }
            await handlePickSongsBulk(chosen);
            toast(`เพิ่ม ${chosen.length} เพลงเข้าห้อง Live แล้ว ✔`);
          }, 'small primary')
        );
        listEl.append(bulkRow);
      }

      filtered.forEach(s => {
        const row = mk('div', 'row');
        row.style.justifyContent = 'space-between';
        row.style.alignItems = 'center';
        row.style.padding = '10px 12px';
        row.style.borderRadius = '10px';
        row.style.background = 'rgba(255,255,255,0.04)';
        row.style.marginBottom = '6px';

        const leftWrap = mk('div', 'row');
        leftWrap.style.cssText = 'gap:8px;align-items:center;min-width:0;flex:1';
        if (!existingIds.has(s.id)) {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = pickerSelectedIds.has(s.id);
          cb.style.cssText = 'width:18px;height:18px;flex-shrink:0;accent-color:#10b981;cursor:pointer';
          cb.onchange = () => {
            if (cb.checked) pickerSelectedIds.add(s.id);
            else pickerSelectedIds.delete(s.id);
            renderLocalList(searchInp.value);
          };
          leftWrap.appendChild(cb);
        }

        const info = mk('div');
        info.innerHTML = `<b>${escapeHtml(s.title)}</b><div class="muted small">${escapeHtml(s.artist || '')}${s.key ? ' · คีย์ ' + escapeHtml(s.key) : ''}</div>`;
        leftWrap.appendChild(info);

        if (existingIds.has(s.id)) {
          const badge = mk('span', 'badge green', '✓ อยู่ในห้องแล้ว');
          row.append(leftWrap, badge);
        } else {
          const addBtn = btn('➕ เพิ่มเข้าห้อง', () => handlePickSong(s), 'primary small');
          addBtn.dataset.lrPickerAdd = s.id;
          addBtn.style.minHeight = '40px';
          row.append(leftWrap, addBtn);
        }
        listEl.append(row);
      });
    }

    async function runOnlineSearch() {
      const q = searchInp.value.trim();
      if (!q) {
        toast('กรุณาพิมพ์ชื่อเพลงที่ต้องการค้นหาออนไลน์', true);
        searchInp.focus();
        return;
      }
      statusEl.textContent = `🌐 กำลังค้นหา "${q}" ออนไลน์...`;
      listEl.innerHTML = '';
      try {
        const res = await searchRealWebChords(q);
        const rawItems = Array.isArray(res) ? res : (res && Array.isArray(res.results) ? res.results : []);
        const items = rawItems.filter(it => it && it.source !== 'builtin');
        statusEl.textContent = `🌐 พบผลลัพธ์ออนไลน์ ${items.length} รายการ`;
        if (!items.length) {
          listEl.append(mk('div', 'muted small', 'ไม่พบเพลงออนไลน์ที่ตรงกับคำค้นหา'));
          return;
        }
        items.slice(0, 15).forEach(item => {
          const row = mk('div', 'row');
          row.style.justifyContent = 'space-between';
          row.style.alignItems = 'center';
          row.style.padding = '10px 12px';
          row.style.borderRadius = '10px';
          row.style.background = 'rgba(255,255,255,0.04)';
          row.style.marginBottom = '6px';

          const info = mk('div');
          const domBadge = item.isChordtabs || (item.domain && item.domain.includes('chordtabs')) ? ' · chordtabs.in.th' : (item.domain ? ' · ' + item.domain : '');
          info.innerHTML = `<b>${escapeHtml(item.title || item.name || 'เพลงออนไลน์')}</b><div class="muted small">${escapeHtml(item.artist || '')}${escapeHtml(domBadge)}</div>`;

          const addOnlineBtn = btn('⬇️ ดึงเข้าห้อง', async () => {
            addOnlineBtn.disabled = true;
            addOnlineBtn.textContent = '⏳ กำลังดึง...';
            try {
              const loaded = await loadRealWebChordResult(item, items);
              if (loaded && loaded._metaPromise) {
                try {
                  const meta = await Promise.race([
                    loaded._metaPromise,
                    new Promise(resolve => setTimeout(() => resolve(null), 3500))
                  ]);
                  if (meta && meta.chordImgUrl) loaded.images = [meta.chordImgUrl];
                } catch (_) {}
              }
              const songObj = loaded && loaded.id ? loaded : {
                id: 'web-' + Date.now().toString(36),
                title: item.title || q,
                artist: item.artist || '',
                key: item.key || '',
                text: '',
                images: item.imgUrl ? [item.imgUrl] : [],
                savedAt: Date.now()
              };
              const book = loadBook();
              if (!book.some(b => b.id === songObj.id)) {
                book.push(songObj);
                saveBook(book);
                renderSongbook();
              }
              await handlePickSong(songObj);
              addOnlineBtn.textContent = '✓ เพิ่มแล้ว';
            } catch (err) {
              toast('ดึงเพลงออนไลน์ไม่สำเร็จ: ' + (err.message || err), true);
              addOnlineBtn.disabled = false;
              addOnlineBtn.textContent = '⬇️ ดึงเข้าห้อง';
            }
          }, 'primary small');
          addOnlineBtn.style.minHeight = '40px';
          row.append(info, addOnlineBtn);
          listEl.append(row);
        });
      } catch (err) {
        statusEl.textContent = 'ค้นหาออนไลน์ไม่สำเร็จ: ' + (err.message || err);
      }
    }

    searchInp.oninput = () => renderLocalList(searchInp.value);
    searchForm.onsubmit = (e) => {
      e.preventDefault();
      renderLocalList(searchInp.value);
      if (searchInp.value.trim() && !listEl.querySelector('[data-lr-picker-add]')) {
        runOnlineSearch();
      }
    };

    const footer = mk('div', 'row');
    footer.style.justifyContent = 'flex-end';
    footer.style.marginTop = '10px';
    footer.append(btn('เสร็จสิ้น', close, 'ghost'));

    box.append(searchForm, statusEl, listEl, footer);

    if (window.MellowSongSuggestUI && getSongSuggestService()) {
      const lrSuggestCtrl = window.MellowSongSuggestUI.attach({
        inputEl: searchInp,
        containerEl: searchForm,
        service: getSongSuggestService(),
        limit: 7,
        showEmptyHistory: false,
        onSelect: (item) => {
          if (!item) return;
          if (item.source === 'book') {
            searchInp.value = item.title;
            renderLocalList(item.title);
            return;
          }
          const queryText = buildSuggestSearchQuery(item);
          searchInp.value = queryText;
          recordSearchHistory(queryText);
          renderLocalList(queryText);
          runOnlineSearch();
        },
        onFill: (filled) => {
          renderLocalList(filled);
        }
      });
      if (ov && Array.isArray(ov._onCloseCallbacks)) {
        ov._onCloseCallbacks.push(() => {
          if (lrSuggestCtrl) lrSuggestCtrl.destroy();
        });
      }
    }

    renderLocalList('');
  });
}

async function refetchSongImageByTitleAndArtist(song) {
  if (!song || !song.title) throw new Error('ไม่พบชื่อเพลงสำหรับค้นหา');

  // Fast path 0: If song already has a Chordtabs page URL or _ctSongId, try resolving its true image URL directly via Jina first
  const directCtUrl = (song.src && song.src.includes('chordtabs.in.th'))
    ? song.src
    : (song._ctSongId ? `https://chordtabs.in.th/${song._ctSongId}/` : '');
  if (directCtUrl) {
    try {
      const meta = await resolveChordtabsMetaViaJina(directCtUrl, 5000);
      if (meta && meta.chordImgUrl) {
        const ok = await verifyImageUrlLoads(meta.chordImgUrl, 5000);
        if (ok) {
          song.images = [meta.chordImgUrl];
          song.src = directCtUrl;
          autoSaveSearchedSongToLibrary(song);
          return { ...song, images: [meta.chordImgUrl] };
        }
      }
    } catch (_) {}
  }

  const queries = [];
  const cleanTitle = String(song.title || '').replace(/\s*\(.*?\)\s*/g, ' ').trim() || song.title.trim();
  const fullQ = `${song.title} ${song.artist || ''}`.trim();
  if (fullQ) queries.push(fullQ);
  if (song.artist && song.title.trim() && song.title.trim() !== fullQ) {
    queries.push(song.title.trim());
  }
  if (cleanTitle && !queries.includes(cleanTitle)) {
    queries.push(cleanTitle);
  }

  let webResults = [];
  for (const q of queries) {
    try {
      const resp = await searchRealWebChords(q, { forceWeb: true });
      const list = Array.isArray(resp) ? resp : (resp && Array.isArray(resp.results) ? resp.results : []);
      const webOnly = list.filter(it => it && it.source !== 'builtin' && (it.url || it.src));
      if (webOnly.length) {
        webResults = webOnly.map(it => ({ ...it, url: it.url || it.src }));
        const hasCt = webResults.some(it => it.isChordtabs || (it.domain && it.domain.includes('chordtabs')) || (it.url && it.url.includes('chordtabs.in.th')));
        if (hasCt) break;
      }
    } catch (_) {}
  }

  if (!webResults.length) {
    throw new Error(`ไม่พบผลการค้นหาจาก Chordtabs สำหรับ “${fullQ}”`);
  }

  const ctCandidates = webResults.filter(it => it.isChordtabs || (it.domain && it.domain.includes('chordtabs')) || (it.url && it.url.includes('chordtabs.in.th')));
  const ordered = [...ctCandidates, ...webResults.filter(it => !ctCandidates.includes(it))];
  let loaded = null;
  for (const candidate of ordered.slice(0, 4)) {
    try {
      const res = await loadRealWebChordResult(candidate, webResults);
      if (res && res._metaPromise) {
        try {
          const meta = await Promise.race([
            res._metaPromise,
            new Promise(resolve => setTimeout(() => resolve(null), 4500))
          ]);
          if (meta && meta.chordImgUrl) {
            res.images = [meta.chordImgUrl];
          }
        } catch (_) {}
      }
      if (res && Array.isArray(res.images) && res.images.length) {
        let verified = await verifySongImagesReady(res);
        if (!verified && res.src && res.src.includes('chordtabs.in.th')) {
          try {
            const meta2 = await resolveChordtabsMetaViaJina(res.src, 4500);
            if (meta2 && meta2.chordImgUrl && await verifyImageUrlLoads(meta2.chordImgUrl, 4500)) {
              res.images = [meta2.chordImgUrl];
              verified = true;
            }
          } catch (_) {}
        }
        if (verified) {
          loaded = res;
          break;
        }
      }
    } catch (_) {}
  }
  if (!loaded || !Array.isArray(loaded.images) || !loaded.images.length) {
    throw new Error('ไม่พบไฟล์ภาพคอร์ดที่โหลดได้จาก Chordtabs');
  }

  song.images = loaded.images.slice();
  if (loaded._ctSongId) song._ctSongId = loaded._ctSongId;
  if (loaded.src) song.src = loaded.src;
  autoSaveSearchedSongToLibrary(song);
  if (current && current.song && (current.song.id === song.id || current.song === song)) {
    current.song.images = loaded.images.slice();
    if (loaded._ctSongId) current.song._ctSongId = loaded._ctSongId;
  }
  return loaded;
}

function verifyImageUrlLoads(url, timeoutMs = 4500) {
  return new Promise(resolve => {
    if (!url || typeof Image === 'undefined') {
      resolve(false);
      return;
    }
    let settled = false;
    const done = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    const im = new Image();
    im.referrerPolicy = 'no-referrer';
    im.onload = () => done(im.naturalWidth > 0);
    im.onerror = () => {
      if (/^https?:\/\//i.test(url) && !url.includes('wsrv.nl') && !url.includes('weserv.nl')) {
        const proxyUrl = 'https://wsrv.nl/?url=' + encodeURIComponent(url) + '&output=webp&q=85&w=1400&we';
        const im2 = new Image();
        im2.crossOrigin = 'anonymous';
        im2.onload = () => done(im2.naturalWidth > 0);
        im2.onerror = () => done(false);
        im2.src = proxyUrl;
      } else {
        done(false);
      }
    };
    im.src = url;
  });
}

async function verifySongImagesReady(song) {
  if (!song || !Array.isArray(song.images) || !song.images.length) return false;
  const validEntries = [];
  for (const raw of song.images) {
    if (typeof raw !== 'string') continue;
    const entry = raw.trim();
    if (!entry) continue;
    if (/^(?:data:|blob:)/i.test(entry)) {
      validEntries.push(entry);
      continue;
    }
    if (/^(?:img-|ct-img-)/i.test(entry)) {
      try {
        const blob = await Promise.race([
          getImg(entry),
          new Promise(resolve => setTimeout(() => resolve(null), 2500))
        ]);
        if (blob instanceof Blob && blob.size > 0) {
          validEntries.push(entry);
          continue;
        }
      } catch (_) {}
      const ctMatch = entry.match(/^ct-img-(\d+)$/i);
      if (ctMatch) {
        const ctUrl = `https://chordtabs.in.th/img/nm/${ctMatch[1]}.png`;
        const ok = await verifyImageUrlLoads(ctUrl, 4000);
        if (ok) validEntries.push(ctUrl);
      }
      continue;
    }
    if (/^https?:\/\//i.test(entry)) {
      const localCached = await getCachedDeviceImageBlob(entry, song._ctSongId || '');
      if (localCached && localCached.blob) {
        validEntries.push(entry);
        continue;
      }
      const ok = await verifyImageUrlLoads(entry, 4500);
      if (ok) {
        validEntries.push(entry);
        cacheRemoteImageInDevice(entry, { ctSongId: song._ctSongId || '' }).catch(() => {});
      }
    }
  }
  if (validEntries.length) {
    song.images = validEntries;
    return true;
  }
  return false;
}

async function signHostUploadedImagesForCloud(song) {
  if (!song || !Array.isArray(song.images) || !song.images.length || !cloudOn() || !sb || !user) return;
  const resolved = [];
  for (const entry of song.images) {
    if (typeof entry === 'string' && /^img-/i.test(entry)) {
      try {
        const path = `${user.id}/${entry}.jpg`;
        const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 43200);
        if (!error && data && data.signedUrl) {
          resolved.push(data.signedUrl);
          continue;
        }
      } catch (_) {}
    }
    resolved.push(entry);
  }
  song.images = resolved;
}

async function prepareSetlistImagesForLiveRoom(rawSongs, onProgress) {
  const list = Array.isArray(rawSongs) ? rawSongs.map(s => (s ? { ...s } : s)) : [];
  const total = list.length;
  if (!total) return list;

  let done = 0;
  const book = loadBook();
  let bookDirty = false;
  const concurrency = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < total) {
      const idx = cursor++;
      const song = list[idx];
      if (!song || song.type === 'break') {
        done++;
        if (typeof onProgress === 'function') onProgress(done, total, song);
        continue;
      }

      // 1) Sync latest images from local songbook if missing on snapshot
      if ((!Array.isArray(song.images) || !song.images.length) && song.id) {
        const match = book.find(b => b && b.id === song.id);
        if (match && Array.isArray(match.images) && match.images.length) {
          song.images = match.images.slice();
          if (match._ctSongId && !song._ctSongId) song._ctSongId = match._ctSongId;
          if (match.src && !song.src) song.src = match.src;
        }
      }

      // 2) Derive initial Chordtabs URL if images still empty
      if ((!Array.isArray(song.images) || !song.images.length) && song._ctSongId) {
        song.images = [`https://chordtabs.in.th/img/nm/${song._ctSongId}.png`];
      }
      if ((!Array.isArray(song.images) || !song.images.length) && song.src) {
        const m = String(song.src).match(/chordtabs\.in\.th\/(\d+)/i);
        if (m) {
          song._ctSongId = m[1];
          song.images = [`https://chordtabs.in.th/img/nm/${m[1]}.png`];
        }
      }

      // 3) Actually verify images load (not 404 or missing IndexedDB blob)
      let ready = await verifySongImagesReady(song);

      // 4) If broken/404 and we have a Chordtabs source URL, try resolving legacy chordImgUrl via Jina
      if (!ready && song.src && song.src.includes('chordtabs.in.th') && navigator.onLine !== false) {
        try {
          const meta = await resolveChordtabsMetaViaJina(song.src, 4000);
          if (meta && meta.chordImgUrl) {
            const ok = await verifyImageUrlLoads(meta.chordImgUrl, 4500);
            if (ok) {
              song.images = [meta.chordImgUrl];
              ready = true;
              const bIdx = book.findIndex(b => b && b.id === song.id);
              if (bIdx >= 0) {
                book[bIdx] = { ...book[bIdx], images: [meta.chordImgUrl] };
                bookDirty = true;
              }
            }
          }
        } catch (_) {}
      }

      // 5) Still missing or broken? Re-fetch from Chordtabs by title & artist and save
      if (!ready && song.title && navigator.onLine !== false) {
        try {
          await Promise.race([
            refetchSongImageByTitleAndArtist(song),
            new Promise(resolve => setTimeout(resolve, 6500))
          ]);
        } catch (_) {}
      }

      // 6) Generate signed URLs for Host-uploaded img-* storage entries so band members can view them
      await signHostUploadedImagesForCloud(song);

      done++;
      if (typeof onProgress === 'function') onProgress(done, total, song);
    }
  }

  const workers = [];
  for (let w = 0; w < Math.min(concurrency, total); w++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  if (bookDirty) saveBook(book);
  return list;
}

async function parseSongChordTextForLiveRoom(song, onProgress, overrideUrl) {
  if (!song) throw new Error('ไม่พบข้อมูลเพลงสำหรับแกะคอร์ด');
  const Parser = window.MellowChordParser;
  const directCp = String(
    song.chordpro_content ||
    (song.parsedChordSheet && (song.parsedChordSheet.chordpro_content || song.parsedChordSheet.chordPro)) ||
    ''
  ).trim();
  if (directCp) {
    return {
      chordpro_content: directCp,
      original_key: song.original_key || (song.parsedChordSheet && (song.parsedChordSheet.original_key || song.parsedChordSheet.originalKey)) || song.key || 'C',
      parsedChordSheet: song.parsedChordSheet || null
    };
  }
  if (Parser && typeof Parser.getCachedParsedChord === 'function') {
    const cached = Parser.getCachedParsedChord(song);
    if (cached && !cached.isFallbackOcr && (cached.chordpro_content || cached.chordPro)) {
      const cp = String(cached.chordpro_content || cached.chordPro).trim();
      return {
        chordpro_content: cp,
        original_key: cached.original_key || cached.originalKey || song.original_key || song.key || 'C',
        parsedChordSheet: cached
      };
    }
  }
  if (song.text && String(song.text).trim()) {
    return {
      chordpro_content: String(song.text).trim(),
      original_key: song.original_key || song.key || detectKey(song.text) || 'C',
      parsedChordSheet: null
    };
  }
  if (!Parser || typeof Parser.parseChordImage !== 'function') {
    throw new Error('ระบบแกะคอร์ดยังไม่พร้อมใช้งาน');
  }
  const imgBlob = await resolveSongFirstImageForBatch(song, overrideUrl);
  if (!imgBlob) {
    throw new Error('ไม่พบไฟล์ภาพคอร์ดต้นฉบับสำหรับแกะเป็น Text');
  }
  const parsed = await Parser.parseChordImage(imgBlob, {
    songId: song.id,
    song,
    fetchImageBlob: typeof fetchImageBlobForOcr === 'function' ? fetchImageBlobForOcr : undefined,
    onProgress: typeof onProgress === 'function' ? onProgress : undefined
  });
  const cp = parsed && String(parsed.chordpro_content || parsed.chordPro || '').trim();
  if (!cp) {
    throw new Error('ไม่สามารถแกะเนื้อคอร์ดจากภาพนี้ได้');
  }
  const origKey = (parsed && (parsed.original_key || parsed.originalKey)) || song.original_key || song.key || 'C';
  song.chordpro_content = cp;
  song.original_key = origKey;
  if (typeof Parser.saveParsedChord === 'function') {
    Parser.saveParsedChord(song, parsed);
  }
  const book = loadBook();
  const bIdx = book.findIndex(b => b && b.id === song.id);
  if (bIdx >= 0) {
    book[bIdx] = {
      ...book[bIdx],
      chordpro_content: cp,
      original_key: origKey,
      key: origKey || book[bIdx].key || '',
      parsedChordSheet: parsed
    };
    saveBook(book);
    if (cloudOn()) syncAll().catch(() => {});
  }
  return {
    chordpro_content: cp,
    original_key: origKey,
    parsedChordSheet: parsed
  };
}

if (window.MellowLiveRoomService && window.MellowLiveRoomUI) {
  liveRoomServiceInstance = window.MellowLiveRoomService.createService({
    getSupabase: () => sb,
    getCurrentUser: getCurrentUserSummary,
    isCloudActive: () => cloudOn()
  });

  const lrBlobUrlCache = new Map();
  const MAX_LR_BLOB_CACHE = 40;
  function setLrBlobCache(key, url) {
    if (lrBlobUrlCache.size >= MAX_LR_BLOB_CACHE) {
      const oldestKey = lrBlobUrlCache.keys().next().value;
      const oldestUrl = lrBlobUrlCache.get(oldestKey);
      lrBlobUrlCache.delete(oldestKey);
      if (oldestUrl && oldestUrl.startsWith('blob:')) {
        try { URL.revokeObjectURL(oldestUrl); } catch {}
      }
    }
    lrBlobUrlCache.set(key, url);
  }

  liveRoomUIInstance = window.MellowLiveRoomUI.createLiveRoomUI({
    service: liveRoomServiceInstance,
    friendsService: friendsServiceInstance,
    getSetlists: getResolvedSetlistsForLiveRoom,
    getSongbook: () => loadBook(),
    onPrepareSetlistImages: (songs, onProgress) => prepareSetlistImagesForLiveRoom(songs, onProgress),
    onRefetchSongImage: (song) => refetchSongImageByTitleAndArtist(song),
    onParseSongChordText: (song, onProgress) => parseSongChordTextForLiveRoom(song, onProgress),
    onOpenTabSwitcher: (lrCtx) => {
      openQuickSongSwitcherModal('', {
        openInNewTab: Boolean(lrCtx && lrCtx.openInNewTab),
        overLightbox: Boolean(lrCtx && lrCtx.overLightbox),
        liveRoomCtx: lrCtx
      });
    },
    resolveImageUrl: async (rawKey) => {
      if (!rawKey || typeof rawKey !== 'string') return '';
      const key = rawKey.trim();
      if (!key) return '';
      if (/^(?:data:|blob:)/i.test(key)) return key;
      const cacheKey = normalizeRemoteImageCacheKey(key) || key;
      if (lrBlobUrlCache.has(cacheKey)) return lrBlobUrlCache.get(cacheKey);
      if (lrBlobUrlCache.has(key)) return lrBlobUrlCache.get(key);
      try {
        const cached = await getCachedDeviceImageBlob(key);
        if (cached && cached.blob) {
          const url = URL.createObjectURL(cached.blob);
          setLrBlobCache(cached.key || cacheKey, url);
          return url;
        }
      } catch (_) {}
      if (/^https?:\/\//i.test(key)) return key;
      try {
        const blob = await getImg(key);
        if (blob instanceof Blob && blob.size > 0) {
          const url = URL.createObjectURL(blob);
          setLrBlobCache(key, url);
          return url;
        }
      } catch (_) {}
      const ctMatch = key.match(/^ct-img-(\d+)$/i);
      if (ctMatch) return `https://chordtabs.in.th/img/nm/${ctMatch[1]}.png`;
      return '';
    },
    cacheImageUrl: (url, meta) => {
      if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
      const ctId = (meta && meta.ctSongId) || (meta && meta.song && (meta.song._ctSongId || extractChordtabsId(meta.song.src || meta.song.url || ''))) || '';
      cacheRemoteImageInDevice(url, { ctSongId: ctId }).catch(() => {});
    },
    prewarmSongs: (songs, currentIdx) => {
      prewarmSongsImageCache(songs, currentIdx, 2);
    },
    onQuickMove: (title, fromIdx, total, onMove) => {
      openQuickMoveModal(title, fromIdx, total, onMove);
    },
    transposeText: (txt) => txt,
    transposeChord: (ch, sh) => transposeChord(ch, sh, preferFlat(ch, sh)),
    renderChordHtml: (txt, sh) => {
      const tmp = document.createElement('div');
      const k = detectKey(txt);
      renderSheet(tmp, txt, sh || 0, preferFlat(k, sh || 0));
      return tmp.innerHTML;
    },
    onChordClick: (ch) => {
      if (typeof showChordPopup === 'function') showChordPopup(ch);
    },
    onAddSongRequest: openLiveRoomSongPicker,
    onOpenLightbox: (imgUrl, opts) => {
      if (typeof openLightbox === 'function') openLightbox(imgUrl, opts || null);
    },
    onUpdateLightboxImage: (imgUrl, syncMeta = null) => {
      const lb = $('#lightbox');
      if (!lb || lb.hidden) return;
      if (syncMeta && syncMeta.close) {
        closeLightbox();
        return;
      }
      if (syncMeta && syncMeta.isLiveRoom) {
        _lbCurrentOpts = syncMeta;
      } else if (syncMeta && _lbCurrentOpts) {
        if (Array.isArray(syncMeta.songs)) _lbCurrentOpts.songs = syncMeta.songs;
        if (typeof syncMeta.currentIndex === 'number') _lbCurrentOpts.currentIndex = syncMeta.currentIndex;
      }
      if (imgUrl && typeof setLightboxImgSrc === 'function') {
        _lbActiveUrl = imgUrl;
        setLightboxImgSrc(imgUrl);
      } else if (!imgUrl && !syncMeta?.keepImage && (!syncMeta || syncMeta.mode !== 'chord')) {
        if ($('#lbImg')) {
          $('#lbImg').removeAttribute('src');
          $('#lbImg').alt = 'กำลังโหลดภาพ หรือเพลงนี้แสดงผลแบบ Text';
        }
        setLightboxStatus('loading', (syncMeta && syncMeta.statusMessage) || '⏳ กำลังโหลดภาพคอร์ดเพลงนี้…');
      }
      if (_lbCurrentOpts) {
        renderLightboxFloatingSetlist(_lbCurrentOpts);
      }
      renderLightboxControls();
      if (syncMeta && syncMeta.isLiveRoom) {
        const targetLbMode = syncMeta.mode === 'chord' ? 'chord' : 'image';
        if (targetLbMode === 'chord') {
          setLightboxStatus('hidden');
        }
        const nextSong = syncMeta.currentSong || null;
        const nextCp = nextSong
          ? String(
              nextSong.chordpro_content ||
              (nextSong.parsedChordSheet && (nextSong.parsedChordSheet.chordpro_content || nextSong.parsedChordSheet.chordPro)) ||
              nextSong.text ||
              ''
            ).trim()
          : '';
        const songChanged = _lbChordViewerSongId !== String((nextSong && nextSong.id) || '');
        const cpChanged = _lbChordViewerCpLen !== nextCp.length;
        if (targetLbMode !== _lbViewMode || (targetLbMode === 'chord' && (!_lbChordViewer || songChanged || cpChanged))) {
          setLightboxViewMode(targetLbMode);
        } else {
          syncFullscreenChordControls();
        }
      }
    },
    onToast: (msg, isErr) => toast(msg, isErr)
  });

  const liveRoomMount = $('#liveRoomMount');
  if (liveRoomMount) liveRoomUIInstance.mount(liveRoomMount);
}

window.__mellowModules = {
  setlistPicker: setlistPickerInstance,
  chordDualView: chordDualViewInstance,
  chordParser: window.MellowChordParser || null,
  chordTextViewer: window.MellowChordTextViewer || null,
  chordVerifyModal: window.MellowChordVerifyModal || null,
  midi: midiControllerInstance,
  friends: friendsUIInstance,
  friendsService: friendsServiceInstance,
  liveRoom: liveRoomUIInstance,
  liveRoomService: liveRoomServiceInstance,
  openMidiSettings: openMidiSettingsModal,
  openSetlistPicker: openSetlistSongPicker,
  openFriendsView,
  openLiveRoomView,
  openSaveChordModeModal,
  openEditor,
  openUserGuide: openUserGuideModal,
  openNotice: openNoticeModal,
  openSong,
  switchSongTab,
  closeSongTab,
  getSongTabs: () => songTabs,
  buildPlaylistShareUrl,
  version: CURRENT_VERSION
};

/* ==============================================================================
 * 15) การเริ่มต้นระบบ (Initialization)
 * ============================================================================== */
const setHH = () => {
  const hdr = $('#hdr');
  if (!hdr) return;
  const hdrH = hdr.offsetHeight;
  if (hdrH > 0) {
    document.documentElement.style.setProperty('--hdr-h', hdrH + 'px');
  }
  const tabBar = $('#songTabBar');
  let tabH = 0;
  if (tabBar && !tabBar.hidden && getComputedStyle(tabBar).display !== 'none' && !document.body.classList.contains('focus')) {
    tabH = tabBar.offsetHeight || 0;
  }
  const totalH = hdrH + tabH;
  if (totalH > 0) {
    document.documentElement.style.setProperty('--hh', totalH + 'px');
  }
};
addEventListener('resize', setHH);
addEventListener('orientationchange', () => setTimeout(setHH, 120));
setHH();

if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}

window.addEventListener('online', () => {
  toast('⚡ ออนไลน์แล้ว');
  syncAll();
  const sSvc = getSongSuggestService();
  if (sSvc) sSvc.warmupCloudIndex();
});
window.addEventListener('offline', () => {
  toast('⚡ โหมดออฟไลน์ (เปิดคอร์ดในเครื่องได้ตามปกติ 100%)');
  setStatus('off');
});

initClient();
paintAcct();
renderPlaylists();
renderPopularChips();
renderSongbook();
restoreSongTabs();
const isCloudDeepLink = location.hash.startsWith('#/live') || location.hash === '#/friends';
if (!isCloudDeepLink) {
  route();
}
registerPWA();
checkVersionNotice();

Promise.resolve(authReadyPromise).then(() => {
  const sSvc = getSongSuggestService();
  if (sSvc) {
    sSvc.refreshLocalIndex();
    setTimeout(() => sSvc.warmupCloudIndex(), 600);
  }
  if (isCloudDeepLink) {
    route();
  }
  if (typeof navigator !== 'undefined' && navigator.webdriver) return;
  if (navigator.onLine === false) return;
  if (getSharedQueryToken() || location.hash.startsWith('#/s/') || location.hash.startsWith('#/p/') || isAdminRouteUrl()) return;
  if (!user || user.isLocal || user.local) {
    openAcct({ required: true });
  }
});

if (
  matchMedia('(min-width: 1024px) and (orientation: landscape), (min-width: 1100px)').matches &&
  !current &&
  !isAdminRouteUrl() &&
  !getSharedQueryToken() &&
  !location.hash.startsWith('#/p/') &&
  !location.hash.startsWith('#/s/') &&
  !location.hash.startsWith('#/live') &&
  location.hash !== '#/friends'
) {
  const firstSong = loadBook()[0] || MOCK_DB[0];
  if (firstSong) openSong(firstSong, firstSong.shift || 0);
}

addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (approval === 'pending' || !isUserActive(profile) || isAdminUser()) loadProfile().then(syncAll);
    else syncAll();
    if (document.body.dataset.view === 'song' || document.body.dataset.view === 'live-room') requestWakeLock();
  }
});
setInterval(() => {
  if (document.visibilityState === 'visible') syncAll();
}, 90000);
