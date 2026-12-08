import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Parser = require('../components/chord-parser/chord-parser.service.js');
const Viewer = require('../components/chord-parser/chord-text-viewer.js');

test('getThaiSyllableStarts identifies Thai word & multi-syllable starts without splitting vowels/clusters', () => {
  const line = 'โอ้เวลา ดั่งหยุดเคลื่อนไหว';
  const starts = Parser.getThaiSyllableStarts(line);
  const tokens = starts.map((idx) => line.slice(idx, idx + 2));

  assert.ok(starts.includes(line.indexOf('โอ้')), 'starts at โอ้');
  assert.ok(starts.includes(line.indexOf('เว')), 'starts at เว in เวลา');
  assert.ok(starts.includes(line.indexOf('ลา')), 'starts at ลา in เวลา');
  assert.ok(starts.includes(line.indexOf('ดั่ง')), 'starts at ดั่ง');
  assert.ok(starts.includes(line.indexOf('หยุด')), 'starts at หยุด');
  assert.ok(starts.includes(line.indexOf('เคล')), 'starts at เคลื่อน');
  assert.ok(starts.includes(line.indexOf('ไหว')), 'starts at ไหว');

  // Must NOT start on combining marks, trailing vowels, or 2nd char of leading-vowel/cluster
  assert.ok(!starts.includes(line.indexOf('ว')), 'does not split เ|ว');
  assert.ok(!starts.includes(line.indexOf('า')), 'does not start on trailing า');
  assert.ok(!starts.includes(line.indexOf('ย')), 'does not split ห|ย');
  assert.ok(!starts.includes(line.indexOf('ลื')), 'does not split คล cluster');
  assert.ok(tokens.length >= 6);
});

test('snapIndexToThaiSyllableStart snaps combining marks, leading vowels, clusters, and single spaces', () => {
  const s1 = 'เธอรักหมดใจ';
  // Landing on ธ after เ -> snaps to เ (index 0)
  assert.equal(Parser.snapIndexToThaiSyllableStart(s1, 1), 0);
  // Landing on ั in รัก -> snaps to ร
  assert.equal(Parser.snapIndexToThaiSyllableStart(s1, s1.indexOf('ั')), s1.indexOf('รัก'));
  // Landing on ม in หมด -> snaps to ห
  assert.equal(Parser.snapIndexToThaiSyllableStart(s1, s1.indexOf('ม')), s1.indexOf('หมด'));

  const s2 = 'โอ้เวลา ดั่งหยุด';
  // Landing on single space before ดั่ง -> snaps onto ดั่ง
  assert.equal(Parser.snapIndexToThaiSyllableStart(s2, s2.indexOf(' ')), s2.indexOf('ดั่ง'));

  // Landing on า in เวลา -> snaps to ล (start of ลา)
  assert.equal(Parser.snapIndexToThaiSyllableStart(s2, s2.indexOf('า')), s2.indexOf('ลา'));
});

test('normalizeThaiLeadingVowelChords & Viewer.normalizeThaiChordProPlacement fix leading vowels, combining marks, and ห-clusters', () => {
  const cases = [
    ['เ[G]ธอ', '[G]เธอ'],
    ['ร[G]ัก', '[G]รัก'],
    ['เมื[Em]่อง', '[Em]เมื่อง'],
    ['ห[Bm]มดใจ', '[Bm]หมดใจ']
  ];
  for (const [input, expected] of cases) {
    assert.equal(Parser.normalizeThaiLeadingVowelChords(input), expected);
    assert.equal(Viewer.normalizeThaiChordProPlacement(input), expected);
  }
});

test('buildChordProFromStructuredLines aligns multi-chord Thai lines with exact anchors & pos', () => {
  const lines = [
    { type: 'section', text: 'Chorus' },
    { type: 'instrumental', text: '| D | D | G | G |' },
    {
      type: 'lyric',
      text: 'โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ',
      chords: [
        { chord: 'Em', above: 'โอ้', pos: 0.0 },
        { chord: 'Bm', above: 'ดั่ง', pos: 0.2 },
        { chord: 'G', above: 'เมือง', pos: 0.48 },
        { chord: 'A', above: 'แค่', pos: 0.78 }
      ]
    }
  ];

  const cp = Parser.buildChordProFromStructuredLines(lines);
  assert.equal(
    cp,
    '{comment: Chorus}\n[| D | D | G | G |]\n[Em]โอ้เวลา [Bm]ดั่งหยุดเคลื่อนไหว [G]เมืองนี้ไม่เหงาอีกต่อไป [A]แค่วันนี้ฉันมีเธอ'
  );
});

test('buildChordProFromStructuredLines disambiguates repeated syllables via pos, fuzzy tone marks, and trailing chords', () => {
  const lines = [
    {
      type: 'lyric',
      text: 'เธอรักเธอ เธอคิดถึงเธอ',
      chords: [
        { chord: 'G', above: 'เธอ', pos: 0.30 },
        { chord: 'A', above: 'เธอ', pos: 0.88 },
        { chord: 'Bm', above: '', pos: 1.05 }
      ]
    },
    {
      type: 'lyric',
      text: 'ดั่งหยุดเคลื่อนไหว',
      chords: [
        // Missing tone mark in anchor ("ดัง" vs "ดั่ง") should still fuzzy-match!
        { chord: 'Em7', above: 'ดัง', pos: 0.0 },
        // Empty anchor falls back to pos + Thai syllable snapping
        { chord: 'A', above: '', pos: 0.55 }
      ]
    }
  ];

  const cp = Parser.buildChordProFromStructuredLines(lines);
  const outLines = cp.split('\n');
  assert.equal(outLines[0], 'เธอรัก[G]เธอ เธอคิดถึง[A]เธอ [Bm]');
  assert.ok(outLines[1].startsWith('[Em7]ดั่งหยุด'), `expected fuzzy match at ดั่ง, got: ${outLines[1]}`);
  assert.ok(outLines[1].includes('[A]'), `expected fallback [A] placed inline, got: ${outLines[1]}`);
  // Ensure [A] did not split a leading vowel or combining mark
  assert.ok(!/[\u0E40-\u0E44]\[A\]/.test(outLines[1]), 'must not split leading vowel');
  assert.ok(!/\[A\][\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(outLines[1]), 'must not land before combining mark');
});

test('normalizeTyphoonChordLines Pass 2 runs properly and spreads collapsed chords onto Thai syllable starts', () => {
  const collapsed = [
    'G D/F# Em7 Bm7',
    'ในคืนที่ดาวเต็มฟ้า ฉันยังคงคิดถึงเธออยู่ทุกวัน'
  ].join('\n');

  const normalized = Parser.normalizeTyphoonChordLines(collapsed);
  const [chordLine, lyricLine] = normalized.split('\n');
  assert.ok(chordLine.length > 'G D/F# Em7 Bm7'.length + 8, `expected chords spread across lyric width, got: "${chordLine}"`);

  const cp = Parser.convertMonospaceToChordPro(normalized);
  assert.ok(cp.includes('[G]'), 'has [G]');
  assert.ok(cp.includes('[D/F#]'), 'has [D/F#]');
  assert.ok(cp.includes('[Em7]'), 'has [Em7]');
  assert.ok(cp.includes('[Bm7]'), 'has [Bm7]');
  // None of the chords should split a leading vowel or combining mark
  assert.ok(!/[\u0E40-\u0E44]\[/.test(cp), `no split leading vowel in: ${cp}`);
  assert.ok(!/\][\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(cp), `no split combining mark in: ${cp}`);
  assert.equal(lyricLine, 'ในคืนที่ดาวเต็มฟ้า ฉันยังคงคิดถึงเธออยู่ทุกวัน');
});

test('parseChordImage integrates structured lines[] from visionRunner end-to-end', async () => {
  const result = await Parser.parseChordImage('https://chordtabs.in.th/fake.png', {
    fetchImageBlob: async () => ({ type: 'image/png', size: 100 }),
    visionRunner: async () => ({
      title: 'Test Song',
      artist: 'Test Artist',
      original_key: 'D',
      lines: [
        { type: 'section', text: 'Verse' },
        {
          type: 'lyric',
          text: 'เธอทำให้ฉันรู้สึกดี',
          chords: [
            { chord: 'D', above: 'เธอ', pos: 0.0 },
            { chord: 'Bm7', above: 'ฉัน', pos: 0.45 },
            { chord: 'G', above: 'ดี', pos: 0.88 }
          ]
        }
      ]
    })
  });

  assert.equal(result.original_key, 'D');
  assert.equal(result.chordpro_content, '{comment: Verse}\n[D]เธอทำให้[Bm7]ฉันรู้สึก[G]ดี');
  assert.equal(result.source, 'vision-ai');
});

test('parseChordImage converts raw Typhoon plain text returned by Edge/Vision into aligned ChordPro', async () => {
  const result = await Parser.parseChordImage('https://chordtabs.in.th/fake2.png', {
    fetchImageBlob: async () => ({ type: 'image/png', size: 100 }),
    visionRunner: async () => ({
      title: '',
      artist: '',
      original_key: '',
      provider: 'typhoon-ocr',
      chordpro_content: 'G D/F# Em7 Bm7\nในคืนที่ดาวเต็มฟ้า ฉันยังคงคิดถึงเธออยู่ทุกวัน'
    })
  });

  assert.ok(result.chordpro_content.includes('[G]'), `expected ChordPro brackets, got: ${result.chordpro_content}`);
  assert.ok(result.chordpro_content.includes('[Bm7]'), `expected [Bm7] inline, got: ${result.chordpro_content}`);
});

test('buildChordProFromStructuredLines locks exact split point via before+above and 0-20 ruler x0/x1 on short lines', () => {
  const lines = [
    {
      type: 'lyric',
      // Short line occupying only columns 1.0..9.0 of the 0-20 ruler
      text: 'โอ้เวลา เธอคือเวลา',
      x0: 1.0,
      x1: 9.0,
      chords: [
        { chord: 'Em', x: 1.0, before: '', above: 'โอ้' },
        // Chord sits directly above "ลา" (2nd syllable of first "เวลา") — must NOT over-snap back to "เว"
        { chord: 'Bm', x: 3.1, before: 'โอ้เว', above: 'ลา' },
        // Chord sits near right end of short line (x=7.8 out of x0=1..x1=9 -> ~85% of lyric)
        { chord: 'A', x: 7.8, before: 'คือ', above: 'เวลา' }
      ]
    }
  ];

  const cp = Parser.buildChordProFromStructuredLines(lines);
  assert.equal(cp, '[Em]โอ้เว[Bm]ลา เธอคือ[A]เวลา');
});

test('mergeVisionSlicePayloads merges multi-slice Vision results in order preserving metadata', () => {
  const merged = Parser.mergeVisionSlicePayloads([
    {
      title: 'เพียงสบตา',
      artist: 'Demo',
      original_key: 'G',
      modelUsed: 'gemini-2.5-flash',
      lines: [
        { type: 'section', text: 'Verse 1' },
        { type: 'lyric', text: 'โอ้เวลา ดั่งหยุดเคลื่อนไหว', x0: 1.0, x1: 14.0, chords: [
          { chord: 'Em', x: 1.0, before: '', above: 'โอ้' },
          { chord: 'Bm', x: 5.5, before: 'เวลา ', above: 'ดั่ง' }
        ] }
      ]
    },
    {
      title: '',
      artist: '',
      original_key: '',
      modelUsed: 'gemini-2.5-flash',
      lines: [
        { type: 'section', text: 'Chorus' },
        { type: 'lyric', text: 'แค่วันนี้ฉันมีเธอ', x0: 1.0, x1: 11.0, chords: [
          { chord: 'G', x: 1.0, before: '', above: 'แค่' },
          { chord: 'A', x: 9.2, before: 'ฉันมี', above: 'เธอ' }
        ] }
      ]
    }
  ]);

  assert.equal(merged.title, 'เพียงสบตา');
  assert.equal(merged.original_key, 'G');
  assert.equal(
    merged.chordpro_content,
    '{comment: Verse 1}\n[Em]โอ้เวลา [Bm]ดั่งหยุดเคลื่อนไหว\n{comment: Chorus}\n[G]แค่วันนี้ฉันมี[A]เธอ'
  );
});
