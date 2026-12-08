// =============================================================================
// Supabase Edge Function: parse-chord-image
// Dynamically queries public.chord_parser_memory for learned OCR/alignment rules
// and verified ChordPro few-shot examples, injects them into the Vision AI
// System Prompt, and parses Thai chord sheet images into strict ChordPro JSON.
// Supports GEMINI_API_KEY (Gemini 2.5 Flash) or OPENAI_API_KEY (GPT-4o / mini).
// =============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const BASE_VISION_PROMPT = `You are an expert Thai music transcriber and visual chord-sheet alignment specialist.
Your task is to transcribe the provided Thai chord sheet image with PINPOINT horizontal alignment so every chord sits directly above the exact Thai syllable it belongs to.

ALIGNMENT METHOD (CRITICAL — FOLLOW STEP BY STEP):
1. Drop a vertical plumb line straight down from the LEFT edge of EVERY chord symbol to the lyric line immediately underneath it.
   - Faint vertical guide lines (if visible in the image) mark equal 5% horizontal columns (0.05, 0.10, ..., 0.95) — use them as a vertical ruler to trace straight down without drifting left or right.
2. For EVERY lyric line, output it in the \`lines\` array with:
   - \`type\`: "section" | "instrumental" | "lyric" | "blank"
   - \`text\`: the clean, uninterrupted Thai lyric text (WITHOUT any \`[Chord]\` brackets), OR the section name (e.g. "Intro", "Chorus"), OR instrumental bar progression (e.g. "| D | D | G | G |").
   - \`chords\` (for lyric lines): an array ordered LEFT-TO-RIGHT where each item is:
     \`{ "chord": "Bm", "above": "ดั่ง", "pos": 0.24 }\`
     * \`chord\`: exact chord symbol (distinguish \`m\` vs \`M\`, \`#\` vs \`b\`, \`7\` vs \`1\`, \`B\` vs \`8\`, \`F#m\` vs \`F#rn\`).
     * \`above\`: the EXACT 1-2 Thai syllables (starting from the leading vowel เ แ โ ใ ไ if any) directly underneath the LEFT edge of the chord. Use \`""\` ONLY if the chord sits visually to the right of the last lyric word.
     * \`pos\`: horizontal fraction \`0.00\` to \`1.00\` of where the chord sits relative to the lyric line width (\`0.00\` = start of lyric, \`0.50\` = middle, \`1.00\` = end, \`1.05\` = past end of lyric).
3. NEVER collect or dump multiple chords at the end of a lyric line unless they literally appear past the right end of the lyric in the image.
   - WRONG: putting \`[Bm] [G] [A]\` at the end of \`โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ\`
   - CORRECT: \`above: "โอ้"\` (pos 0.00), \`above: "ดั่ง"\` (pos 0.20), \`above: "เมือง"\` (pos 0.48), \`above: "แค่"\` (pos 0.78).
4. Thai Vowel Rule: If a chord sits above a syllable with a leading vowel (เ แ โ ใ ไ), \`above\` MUST start with that leading vowel (e.g. \`"เธอ"\`, \`"เหมือน"\`, \`"เวลา"\`).
5. Instrumental & Sections: For Intro, Instru, Solo, Interlude, or Outro chord progressions, use \`type: "instrumental"\` with \`text: "| D | D | G | G |"\`. Preserve repeat markers like \`*\`, \`**\`, \`(*)\`, \`(**,*)\`.
6. Completeness: Transcribe EVERY single lyric line and EVERY chord visible in the image without skipping lines or inventing chords.
7. Output ONLY valid JSON in this exact schema:
{
  "title": "string",
  "artist": "string",
  "original_key": "string (e.g. C, Gm, F#, D)",
  "lines": [
    { "type": "section", "text": "Intro" },
    { "type": "instrumental", "text": "| D | D | G | G |" },
    { "type": "lyric", "text": "โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ", "chords": [
      { "chord": "Em", "above": "โอ้", "pos": 0.00 },
      { "chord": "Bm", "above": "ดั่ง", "pos": 0.20 },
      { "chord": "G", "above": "เมือง", "pos": 0.48 },
      { "chord": "A", "above": "แค่", "pos": 0.78 }
    ] }
  ]
}

{{DYNAMIC_LEARNED_RULES_AND_EXAMPLES_FROM_DB}}`;

interface CorrectionRule {
  wrong: string;
  right: string;
  type?: string;
  reason?: string;
}

interface VerifiedExample {
  source_domain: string;
  song_title?: string;
  original_key?: string;
  verified_chordpro: string;
}

function buildDynamicMemorySection(
  sourceDomain: string,
  rules: CorrectionRule[],
  examples: VerifiedExample[]
): string {
  const parts: string[] = [];

  if (rules.length > 0) {
    parts.push(`LEARNED CORRECTION RULES (from previously verified "${sourceDomain}" sheets — DO NOT repeat these mistakes):`);
    rules.slice(0, 15).forEach((r, idx) => {
      const note = r.reason || r.type ? ` (${r.reason || r.type})` : '';
      parts.push(`- Mistake #${idx + 1}: "${r.wrong}" -> MUST be "${r.right}"${note}`);
    });
  }

  if (examples.length > 0) {
    if (parts.length > 0) parts.push('');
    parts.push(`VERIFIED FEW-SHOT CHORDPRO EXAMPLES (style reference for "${sourceDomain}"):`);
    examples.slice(0, 3).forEach((ex, idx) => {
      const header = `Example #${idx + 1} [Source: ${ex.source_domain || sourceDomain}, Key: ${ex.original_key || 'C'}]`;
      parts.push(`${header}:\n${String(ex.verified_chordpro || '').trim()}`);
    });
  }

  return parts.join('\n');
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = String(raw || '').trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1));
    }
    throw new Error('Vision AI did not return valid JSON');
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 45000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiVision(
  apiKey: string,
  preferredModel: string,
  systemPrompt: string,
  imageBase64: string,
  mimeType: string
): Promise<{ parsed: Record<string, unknown>; modelUsed: string }> {
  const sanitizedPreferred = preferredModel && preferredModel !== 'gemini-3.8-flash' ? preferredModel : 'gemini-2.5-flash';
  const modelsToTry = [
    sanitizedPreferred,
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash'
  ].filter((m, i, arr) => m && arr.indexOf(m) === i);

  let lastError: Error | null = null;

  for (const model of modelsToTry) {
    const thinkingModes = model.includes('2.5') ? [true, false] : [false];
    for (const withThinking of thinkingModes) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const genConfig: Record<string, unknown> = {
            temperature: 0.05,
            maxOutputTokens: 16384,
            responseMimeType: 'application/json'
          };

          if (model.includes('2.5')) {
            genConfig.thinkingConfig = { thinkingBudget: withThinking ? 2048 : 0 };
          }

          const res = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: {
                parts: [{ text: systemPrompt }]
              },
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      inlineData: {
                        mimeType: mimeType || 'image/png',
                        data: imageBase64
                      }
                    },
                    {
                      text: 'Transcribe this Thai chord sheet image with pinpoint chord-over-syllable alignment using the exact structured JSON schema.'
                    }
                  ]
                }
              ],
              generationConfig: genConfig
            })
          }, 65000);

          if (res.ok) {
            const data = await res.json();
            const parts = Array.isArray(data?.candidates?.[0]?.content?.parts) ? data.candidates[0].content.parts : [];
            const answerPart = parts.find((p: any) => p && !p.thought && typeof p.text === 'string' && p.text.trim()) || parts[parts.length - 1];
            const text = answerPart?.text || '';
            const parsed = extractJsonObject(text);
            return { parsed, modelUsed: model };
          }

          const errText = await res.text();
          console.warn(`[Gemini Vision model ${model} (thinking: ${withThinking}, attempt: ${attempt + 1}) returned ${res.status}]: ${errText.slice(0, 150)}`);
          lastError = new Error(`Gemini Vision error (${res.status} on ${model}): ${errText.slice(0, 200)}`);

          if (res.status === 404 || res.status === 400) {
            break;
          }
          if ((res.status === 429 || res.status === 503 || res.status >= 500) && attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          break;
        } catch (err: any) {
          lastError = err;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          break;
        }
      }
    }
  }

  throw lastError || new Error('All Gemini Vision models failed');
}

async function callOpenAiVision(
  apiKey: string,
  model: string,
  systemPrompt: string,
  imageBase64: string,
  mimeType: string
) {
  const res = await fetchWithTimeout('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Transcribe this Thai chord sheet image into the exact ChordPro JSON schema.'
            },
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType || 'image/png'};base64,${imageBase64}`,
                detail: 'high'
              }
            }
          ]
        }
      ]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI Vision error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return extractJsonObject(text);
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

function extractTyphoonPlainText(raw: string): string {
  const str = String(raw || '').trim();
  if (!str) return '';
  const fenceMatch = str.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const body = (fenceMatch ? fenceMatch[1] : str).trim();
  if (body.startsWith('[')) {
    let elements: Array<{ category?: string; text?: string }> | null = null;
    try {
      const parsed = JSON.parse(body);
      if (Array.isArray(parsed)) elements = parsed;
    } catch {
      const cut = body.lastIndexOf('{"bbox"');
      if (cut > 0) {
        try {
          const recovered = body.slice(0, cut).trim().replace(/,\s*$/, '') + ']';
          const parsed = JSON.parse(recovered);
          if (Array.isArray(parsed)) elements = parsed;
        } catch {
          // ignore
        }
      }
    }
    if (elements && elements.length > 0) {
      const skipCats = new Set(['figure', 'footer', 'page_footnote']);
      return elements
        .filter((e) => e && !skipCats.has(String(e.category || '').toLowerCase()) && String(e.text || '').trim())
        .map((e) => {
          let t = String(e.text || '');
          if (String(e.category || '').toLowerCase() === 'table' || /<table[\s>]/i.test(t)) {
            t = t
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<\/tr>/gi, '\n')
              .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, '  ')
              .replace(/<[^>]+>/g, '');
          }
          return t.replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.*?)\*\*/g, '$1');
        })
        .join('\n');
    }
  }
  return str
    .replace(/^```(?:markdown|md|text)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .trim();
}

async function callTyphoonOcr(
  apiKey: string,
  preferredModel: string,
  imageBase64: string,
  mimeType: string
): Promise<{ parsed: Record<string, unknown>; modelUsed: string }> {
  const modelsToTry = [
    preferredModel && /^typhoon/i.test(preferredModel) && preferredModel !== 'typhoon-ocr-v2' ? preferredModel : 'typhoon-ocr',
    'typhoon-ocr',
    'typhoon-ocr-v1.5'
  ].filter((m, i, arr) => m && arr.indexOf(m) === i);

  let lastError: Error | null = null;
  for (const model of modelsToTry) {
    const isV2 = /v2|ocr2/i.test(model);
    const prompt = isV2 ? TYPHOON_OCR_V2_PROMPT : TYPHOON_OCR_V15_PROMPT;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchWithTimeout('https://api.opentyphoon.ai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model,
            temperature: isV2 ? 0.0 : 0.1,
            max_tokens: 8192,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'image_url',
                    image_url: {
                      url: `data:${mimeType || 'image/png'};base64,${imageBase64}`
                    }
                  },
                  { type: 'text', text: prompt }
                ]
              }
            ]
          })
        }, 60000);

        if (res.ok) {
          const data = await res.json();
          const rawText = data?.choices?.[0]?.message?.content || '';
          const plain = extractTyphoonPlainText(rawText);
          if (!plain) throw new Error(`Typhoon OCR (${model}) returned empty text`);
          return {
            parsed: {
              title: '',
              artist: '',
              original_key: '',
              chordpro_content: plain
            },
            modelUsed: model
          };
        }

        const errText = await res.text();
        lastError = new Error(`Typhoon OCR error (${res.status} on ${model}): ${errText.slice(0, 200)}`);
        if (res.status === 401 || res.status === 403) throw lastError;
        if (res.status === 404 || res.status === 400) break;
        if ((res.status === 429 || res.status === 503 || res.status >= 500) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        break;
      } catch (err: any) {
        lastError = err;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        break;
      }
    }
  }
  throw lastError || new Error('Typhoon OCR failed');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  try {
    const body = await req.json();
    const imageBase64 = String(body.imageBase64 || body.image_base64 || '').replace(/^data:[^;]+;base64,/, '');
    const mimeType = String(body.mimeType || body.mime_type || 'image/png');
    const sourceDomain = String(body.sourceDomain || body.source_domain || 'chordtabs').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'chordtabs';

    if (!imageBase64) {
      return new Response(JSON.stringify({ error: 'Missing imageBase64 or image_base64' }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      });
    }
    if (imageBase64.length > 8 * 1024 * 1024) {
      return new Response(JSON.stringify({ error: 'Image payload too large (max ~6MB)' }), {
        status: 413,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const authHeader = req.headers.get('Authorization') || '';

    let sb: ReturnType<typeof createClient> | null = null;
    if (supabaseUrl && supabaseAnonKey) {
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ error: 'Authentication required' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
      sb = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } }
      });
      const { data: userData, error: authErr } = await sb.auth.getUser();
      if (authErr || !userData?.user) {
        return new Response(JSON.stringify({ error: 'Invalid or expired session' }), {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
      const { data: approved, error: appErr } = await sb.rpc('is_approved');
      if (!appErr && approved === false) {
        return new Response(JSON.stringify({ error: 'Account pending approval or inactive' }), {
          status: 403,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
    }

    // 1) Fetch learned rules & verified few-shot examples from public.chord_parser_memory (DB-authoritative)
    let dbRules: CorrectionRule[] = [];
    let dbExamples: VerifiedExample[] = [];

    if (sb) {
      try {
        const { data: rows } = await sb
          .from('chord_parser_memory')
          .select('source_domain, entry_type, song_title, original_key, verified_chordpro, correction_rules, quality_score')
          .in('source_domain', [sourceDomain, 'general'])
          .order('quality_score', { ascending: false })
          .order('updated_at', { ascending: false })
          .limit(16);

        if (Array.isArray(rows) && rows.length > 0) {
          const collectedRules: CorrectionRule[] = [];
          const collectedExamples: VerifiedExample[] = [];

          for (const row of rows) {
            if (Array.isArray(row.correction_rules)) {
              for (const r of row.correction_rules) {
                if (r && r.wrong && r.right) collectedRules.push(r);
              }
            }
            if (row.entry_type === 'few_shot_example' && row.verified_chordpro) {
              collectedExamples.push({
                source_domain: row.source_domain,
                song_title: row.song_title,
                original_key: row.original_key,
                verified_chordpro: row.verified_chordpro
              });
            }
          }

          if (collectedRules.length > 0) dbRules = collectedRules;
          if (collectedExamples.length > 0) dbExamples = collectedExamples.slice(0, 3);
        }
      } catch (_dbErr) {
        // Proceed without DB memory if table not yet migrated
      }
    }

    const dynamicSection = buildDynamicMemorySection(sourceDomain, dbRules, dbExamples);
    const systemPrompt = BASE_VISION_PROMPT.replace(
      '{{DYNAMIC_LEARNED_RULES_AND_EXAMPLES_FROM_DB}}',
      dynamicSection
    ).trim();

    // 2) Dispatch to configured Vision AI / OCR provider
    const requestedProvider = String(body.provider || '').trim().toLowerCase();
    const requestedModel = String(body.model || '').trim();
    const typhoonKey = Deno.env.get('TYPHOON_API_KEY') || Deno.env.get('TYPHOON_OCR_API_KEY') || '';
    const geminiKey = Deno.env.get('GEMINI_API_KEY') || '';
    const openAiKey = Deno.env.get('OPENAI_API_KEY') || '';
    let parsed: Record<string, unknown>;
    let provider = '';

    if ((requestedProvider === 'typhoon' || (!geminiKey && !openAiKey)) && typhoonKey) {
      const preferredTyphoon = requestedModel || Deno.env.get('TYPHOON_OCR_MODEL') || 'typhoon-ocr-v2';
      const tyResult = await callTyphoonOcr(typhoonKey, preferredTyphoon, imageBase64, mimeType);
      parsed = tyResult.parsed;
      provider = tyResult.modelUsed;
    } else if (geminiKey) {
      try {
        provider = Deno.env.get('GEMINI_VISION_MODEL') || 'gemini-2.5-flash';
        const gemResult = await callGeminiVision(geminiKey, provider, systemPrompt, imageBase64, mimeType);
        parsed = gemResult.parsed;
        provider = gemResult.modelUsed;
      } catch (gemErr) {
        if (typhoonKey) {
          console.warn('[Edge Function] Gemini failed, falling back to Typhoon OCR:', gemErr);
          const tyResult = await callTyphoonOcr(typhoonKey, Deno.env.get('TYPHOON_OCR_MODEL') || 'typhoon-ocr-v2', imageBase64, mimeType);
          parsed = tyResult.parsed;
          provider = tyResult.modelUsed;
        } else if (openAiKey) {
          console.warn('[Edge Function] Gemini failed, falling back to OpenAI:', gemErr);
          provider = Deno.env.get('OPENAI_VISION_MODEL') || 'gpt-4o-mini';
          parsed = await callOpenAiVision(openAiKey, provider, systemPrompt, imageBase64, mimeType);
        } else {
          throw gemErr;
        }
      }
    } else if (openAiKey) {
      provider = Deno.env.get('OPENAI_VISION_MODEL') || 'gpt-4o-mini';
      parsed = await callOpenAiVision(openAiKey, provider, systemPrompt, imageBase64, mimeType);
    } else {
      return new Response(
        JSON.stringify({ error: 'VISION_KEY_NOT_CONFIGURED' }),
        { status: 503, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
      );
    }

    const structuredLines = Array.isArray(parsed.lines) ? parsed.lines : null;
    const builtFromLines = structuredLines && structuredLines.length > 0
      ? buildChordProFromStructuredLines(structuredLines)
      : '';
    const finalChordPro = builtFromLines || String(parsed.chordpro_content || '');

    const payload: Record<string, unknown> = {
      title: String(parsed.title || ''),
      artist: String(parsed.artist || ''),
      original_key: String(parsed.original_key || ''),
      chordpro_content: finalChordPro,
      source_domain: sourceDomain,
      provider,
      memory_applied: {
        rules_count: dbRules.length,
        examples_count: Math.min(3, dbExamples.length)
      }
    };
    if (structuredLines && structuredLines.length > 0) {
      payload.lines = structuredLines;
    }

    return new Response(
      JSON.stringify({
        ...payload,
        success: true,
        data: payload
      }),
      { status: 200, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
    });
  }
});

const EDGE_THAI_COMBINING_RE = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
const EDGE_THAI_LEADING_RE = /[\u0E40-\u0E44]/;
const EDGE_THAI_CONSONANT_RE = /[\u0E01-\u0E2E]/;
const EDGE_THAI_TRAILING_RE = /[\u0E30\u0E32\u0E33\u0E45\u0E46]/;
const EDGE_THAI_CLUSTER_RE = /^(?:กร|กล|กว|ขร|ขล|ขว|คร|คล|คว|ตร|ปร|ปล|พร|พล|ผร|ผล|ทร|ศร|สร|หง|หน|หม|หย|หร|หล|หว|อย)/;

function edgeCountVisualChars(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (!EDGE_THAI_COMBINING_RE.test(str[i])) count++;
  }
  return count;
}

function edgeNormalizeThaiChords(text: string): string {
  return String(text || '')
    .replace(/([\u0E40-\u0E44]?[\u0E01-\u0E2E][\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]*)(\[[^\[\]\r\n]+\])([\u0E31\u0E34-\u0E3A\u0E47-\u0E4E])/g, '$2$1$3')
    .replace(/([\u0E40-\u0E44])(\[[^\[\]\r\n]+\])([\u0E01-\u0E2E])/g, '$2$1$3')
    .replace(/([\u0E40-\u0E44]?[ห])(\[[^\[\]\r\n]+\])([งนมยรลว])/g, '$2$1$3');
}

function edgeVisualColToIdx(str: string, targetCol: number): number {
  if (!str || targetCol <= 0) return 0;
  let col = 0;
  let idx = 0;
  while (idx < str.length && col < targetCol) {
    idx++;
    while (idx < str.length && EDGE_THAI_COMBINING_RE.test(str[idx])) idx++;
    col++;
  }
  return idx;
}

function edgeSnapThaiIdx(str: string, rawIdx: number): number {
  const len = str.length;
  if (rawIdx <= 0) return 0;
  if (rawIdx >= len) return len;
  let idx = rawIdx;
  while (idx > 0 && EDGE_THAI_COMBINING_RE.test(str[idx])) idx--;
  if (str[idx] === ' ' && idx + 1 < len && str[idx + 1] !== ' ' && (idx === 0 || str[idx - 1] !== ' ')) {
    idx++;
  }
  if (idx > 0 && EDGE_THAI_LEADING_RE.test(str[idx - 1]) && EDGE_THAI_CONSONANT_RE.test(str[idx] || '')) {
    idx--;
  }
  if (idx > 0 && EDGE_THAI_CLUSTER_RE.test(str.slice(idx - 1, idx + 1))) {
    idx--;
    if (idx > 0 && EDGE_THAI_LEADING_RE.test(str[idx - 1])) idx--;
  }
  if (EDGE_THAI_TRAILING_RE.test(str[idx]) && idx > 0) {
    idx--;
    while (idx > 0 && EDGE_THAI_COMBINING_RE.test(str[idx])) idx--;
    if (idx > 0 && EDGE_THAI_LEADING_RE.test(str[idx - 1])) idx--;
  }
  return idx;
}

function buildChordProFromStructuredLines(lines: unknown[]): string {
  const out: string[] = [];
  for (const rawItem of lines) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const type = String(item.type || 'lyric').trim().toLowerCase();
    const rawText = String(item.text || '').replace(/\r/g, '');
    const chordsArr = Array.isArray(item.chords) ? item.chords : [];

    if (type === 'blank' || (!rawText.trim() && chordsArr.length === 0)) {
      out.push('');
      continue;
    }
    if (type === 'section') {
      const label = rawText.replace(/^[\[\(\{\s]+|[\]\)\}\s:]+$/g, '').trim();
      if (label) out.push(`{comment: ${label}}`);
      continue;
    }
    if (type === 'instrumental') {
      const t = rawText.trim();
      if (/^\[.*\]$/.test(t)) out.push(t);
      else if (t) out.push(`[${t}]`);
      else if (chordsArr.length > 0) {
        const list = chordsArr.map((c: any) => String(typeof c === 'string' ? c : c?.chord || '').trim()).filter(Boolean);
        if (list.length) out.push(`[| ${list.join(' | ')} |]`);
      }
      continue;
    }

    const lyric = rawText.replace(/\s+$/, '');
    if (chordsArr.length === 0) {
      out.push(edgeNormalizeThaiChords(lyric));
      continue;
    }

    const vLen = edgeCountVisualChars(lyric);
    const placements: Array<{ chord: string; strIdx: number; trailing: boolean }> = [];
    let minIdx = 0;

    for (const cItem of chordsArr) {
      const chObj = typeof cItem === 'object' && cItem ? (cItem as Record<string, unknown>) : null;
      const chord = String(typeof cItem === 'string' ? cItem : chObj?.chord || '').trim();
      if (!chord) continue;
      const pos = typeof chObj?.pos === 'number' && Number.isFinite(chObj.pos) ? chObj.pos : null;
      const anchor = String(chObj?.above || chObj?.syllable || '').trim();

      if ((pos !== null && pos >= 1.02) || (!anchor && pos !== null && pos >= 0.96)) {
        placements.push({ chord, strIdx: lyric.length, trailing: true });
        continue;
      }

      const expectedCol = pos !== null ? Math.max(0, Math.min(vLen, Math.round(pos * vLen))) : -1;
      let matchedIdx = -1;

      if (anchor) {
        const cands: number[] = [];
        let from = minIdx;
        while (from <= lyric.length - anchor.length) {
          const found = lyric.indexOf(anchor, from);
          if (found === -1) break;
          cands.push(found);
          from = found + 1;
        }
        if (cands.length > 0) {
          if (expectedCol >= 0) {
            let best = cands[0];
            let bestD = Infinity;
            for (const c of cands) {
              const d = Math.abs(edgeCountVisualChars(lyric.slice(0, c)) - expectedCol);
              if (d < bestD) { bestD = d; best = c; }
            }
            if (bestD <= Math.max(8, Math.round(vLen * 0.4))) matchedIdx = best;
          } else {
            matchedIdx = cands[0];
          }
        }
      }

      if (matchedIdx < 0) {
        matchedIdx = expectedCol >= 0 ? edgeVisualColToIdx(lyric, expectedCol) : minIdx;
      }
      let snapped = edgeSnapThaiIdx(lyric, matchedIdx);
      if (snapped < minIdx) snapped = Math.min(lyric.length, minIdx);
      placements.push({ chord, strIdx: snapped, trailing: false });
      minIdx = snapped;
    }

    let built = lyric;
    let trailing = '';
    for (let k = placements.length - 1; k >= 0; k--) {
      const p = placements[k];
      if (p.trailing || p.strIdx >= lyric.length) {
        trailing = ` [${p.chord}]${trailing}`;
      } else {
        built = `${built.slice(0, p.strIdx)}[${p.chord}]${built.slice(p.strIdx)}`;
      }
    }
    out.push(edgeNormalizeThaiChords((built + trailing).replace(/\s+$/, '')));
  }
  return out.join('\n').trim();
}
