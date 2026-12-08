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

const BASE_VISION_PROMPT = `You are an expert Thai music transcriber and pixel-accurate visual chord-sheet alignment specialist.
Your task is to transcribe the provided Thai chord sheet image so EVERY chord lands on the EXACT Thai syllable/word directly beneath it in the image.

PIXEL-EXACT ALIGNMENT METHOD (CRITICAL — FOLLOW EVERY STEP):
1. NUMBERED VERTICAL RULER (0 to 20): The image has a blue numbered ruler (0, 1, 2, ..., 20) along the top and bottom edges with faint vertical guide lines running straight down.
   - IGNORE the ruler numbers (0..20) when transcribing lyrics — they are ONLY your measurement ruler.
2. For EVERY lyric line, first measure where the lyric text starts (\`x0\`) and ends (\`x1\`) on the 0–20 ruler (e.g. \`x0: 1.2, x1: 18.4\`).
3. For EVERY chord sitting above that lyric line (ordered LEFT-TO-RIGHT):
   - Read the exact ruler column \`x\` (0.0 to 20.0, to 1 decimal place) of the LEFT edge of the chord symbol.
   - Follow that exact vertical guide line STRAIGHT DOWN to the lyric line below it.
   - Record:
     * \`chord\`: exact chord symbol (distinguish \`m\` vs \`M\`, \`#\` vs \`b\`, \`7\` vs \`1\`, \`B\` vs \`8\`, \`F#m\` vs \`F#rn\`).
     * \`x\`: ruler column \`0.0\` to \`20.0\` where the chord sits.
     * \`before\`: the last 2–5 characters of the lyric IMMEDIATELY TO THE LEFT of the drop point (use \`""\` if the chord is at the very start of the line). Include any space if there is a space right before the drop point!
     * \`above\`: the EXACT 1–2 Thai syllables IMMEDIATELY AT/UNDER the drop point (starting from the leading vowel เ แ โ ใ ไ if any). Use \`""\` ONLY if \`x > x1\` (chord sits visually past the end of the lyric).
   - SELF-CHECK: Concatenating \`before + above\` MUST appear verbatim as a contiguous substring inside \`text\`!
4. NEVER collect or dump multiple chords at the end of a lyric line unless they literally appear to the right of \`x1\` in the image.
   - WRONG: dumping \`[Bm] [G] [A]\` at the end of \`โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ\`
   - CORRECT: \`{ chord: "Em", x: 1.0, before: "", above: "โอ้" }\`, \`{ chord: "Bm", x: 4.6, before: "เวลา ", above: "ดั่ง" }\`, \`{ chord: "G", x: 9.8, before: "ไหว ", above: "เมือง" }\`, \`{ chord: "A", x: 14.8, before: "ไป ", above: "แค่" }\`.
5. Thai Vowel Rule: If a chord sits above a syllable with a leading vowel (เ แ โ ใ ไ), \`above\` MUST start with that leading vowel (e.g. \`"เธอ"\`, \`"เหมือน"\`, \`"เวลา"\`).
6. Instrumental & Sections: For Intro, Instru, Solo, Interlude, or Outro chord progressions, use \`type: "instrumental"\` with \`text: "| D | D | G | G |"\`. Preserve repeat markers like \`*\`, \`**\`, \`(*)\`, \`(**,*)\`.
7. Completeness: Transcribe EVERY single lyric line and EVERY chord visible in this image without skipping lines or inventing chords.
8. Output ONLY valid JSON in this exact schema:
{
  "title": "string",
  "artist": "string",
  "original_key": "string (e.g. C, Gm, F#, D)",
  "lines": [
    { "type": "section", "text": "Intro" },
    { "type": "instrumental", "text": "| D | D | G | G |" },
    { "type": "lyric", "text": "โอ้เวลา ดั่งหยุดเคลื่อนไหว เมืองนี้ไม่เหงาอีกต่อไป แค่วันนี้ฉันมีเธอ", "x0": 1.0, "x1": 18.6, "chords": [
      { "chord": "Em", "x": 1.0, "before": "", "above": "โอ้" },
      { "chord": "Bm", "x": 4.6, "before": "เวลา ", "above": "ดั่ง" },
      { "chord": "G", "x": 9.8, "before": "ไหว ", "above": "เมือง" },
      { "chord": "A", "x": 14.8, "before": "ไป ", "above": "แค่" }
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
            const budget = model.includes('lite') ? 2048 : 4096;
            genConfig.thinkingConfig = { thinkingBudget: withThinking ? budget : 0 };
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
                      text: 'Use the numbered 0-20 vertical ruler to measure x0, x1, and each chord x position, and verify before+above appears verbatim in each Thai lyric line. Output only the exact JSON schema.'
                    }
                  ]
                }
              ],
              generationConfig: genConfig
            })
          }, 75000);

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

const EDGE_THAI_NARROW_RE = /[\u0E30\u0E32\u0E33\u0E40\u0E43\u0E44\u0E45\u0E46\u0E2F]/;
const EDGE_THAI_WIDE_RE = /[ฌญณฒฆษฬพฟผฝมแ]/;

function edgeCharPropWidth(ch: string): number {
  if (!ch || EDGE_THAI_COMBINING_RE.test(ch)) return 0;
  if (ch === ' ') return 0.52;
  if (EDGE_THAI_NARROW_RE.test(ch)) return 0.72;
  if (EDGE_THAI_WIDE_RE.test(ch)) return 1.2;
  if (/[\u0E00-\u0E7F]/.test(ch)) return 1.0;
  if (/[ilIjtfr1.,:;!|()\[\]'\-]/.test(ch)) return 0.55;
  if (/[WMmw]/.test(ch)) return 1.25;
  return 0.85;
}

function edgeMeasurePropWidth(str: string): number {
  let total = 0;
  for (let i = 0; i < str.length; i++) total += edgeCharPropWidth(str[i]);
  return total;
}

function edgePropFracToIdx(str: string, frac: number): number {
  if (!str || frac <= 0) return 0;
  if (frac >= 1) return str.length;
  const total = edgeMeasurePropWidth(str);
  if (total <= 0) return 0;
  const target = frac * total;
  let acc = 0;
  let idx = 0;
  while (idx < str.length) {
    const w = edgeCharPropWidth(str[idx]);
    if (acc + w * 0.5 >= target) break;
    acc += w;
    idx++;
    while (idx < str.length && EDGE_THAI_COMBINING_RE.test(str[idx])) idx++;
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

    const x0 = typeof item.x0 === 'number' && Number.isFinite(item.x0) ? item.x0 : null;
    const x1 = typeof item.x1 === 'number' && Number.isFinite(item.x1) ? item.x1 : null;
    const totalPropW = Math.max(1, edgeMeasurePropWidth(lyric));
    const placements: Array<{ chord: string; strIdx: number; trailing: boolean }> = [];
    let minIdx = 0;

    for (const cItem of chordsArr) {
      const chObj = typeof cItem === 'object' && cItem ? (cItem as Record<string, unknown>) : null;
      const rawChord = String(typeof cItem === 'string' ? cItem : chObj?.chord || '').trim();
      if (!rawChord) continue;
      const expanded = rawChord.replace(/^\(+|\)+$/g, '').trim().split(/[\s,|]+/).filter(Boolean);
      if (!expanded.length) continue;

      const xRaw = typeof chObj?.x === 'number' && Number.isFinite(chObj.x) ? chObj.x : null;
      const posRaw = typeof chObj?.pos === 'number' && Number.isFinite(chObj.pos) ? chObj.pos : null;
      let frac: number | null = null;
      if (xRaw !== null && x0 !== null && x1 !== null && x1 > x0 + 0.3) {
        frac = (xRaw - x0) / (x1 - x0);
      } else if (posRaw !== null) {
        frac = posRaw;
      }

      const beforeRaw = typeof chObj?.before === 'string' ? chObj.before : '';
      const anchor = String(chObj?.above || chObj?.syllable || '').trim();

      if ((frac !== null && frac >= 1.03) || (!anchor && frac !== null && frac >= 0.96)) {
        for (const ch of expanded) {
          placements.push({ chord: ch, strIdx: lyric.length, trailing: true });
        }
        continue;
      }

      const expectedW = frac !== null ? Math.max(0, Math.min(totalPropW, frac * totalPropW)) : -1;
      let matchedIdx = -1;

      if (beforeRaw && anchor) {
        const joined = beforeRaw + anchor;
        const cands: number[] = [];
        let from = Math.max(0, minIdx - beforeRaw.length);
        while (from <= lyric.length - joined.length) {
          const found = lyric.indexOf(joined, from);
          if (found === -1) break;
          const split = found + beforeRaw.length;
          if (split >= minIdx) cands.push(split);
          from = found + 1;
        }
        if (cands.length > 0) {
          matchedIdx = cands[0];
          if (expectedW >= 0 && cands.length > 1) {
            let bestD = Infinity;
            for (const c of cands) {
              const d = Math.abs(edgeMeasurePropWidth(lyric.slice(0, c)) - expectedW);
              if (d < bestD) { bestD = d; matchedIdx = c; }
            }
          }
        }
      }

      if (matchedIdx < 0 && anchor) {
        const cands: number[] = [];
        let from = minIdx;
        while (from <= lyric.length - anchor.length) {
          const found = lyric.indexOf(anchor, from);
          if (found === -1) break;
          cands.push(found);
          from = found + 1;
        }
        if (cands.length > 0) {
          if (expectedW >= 0) {
            let best = cands[0];
            let bestD = Infinity;
            for (const c of cands) {
              const d = Math.abs(edgeMeasurePropWidth(lyric.slice(0, c)) - expectedW);
              if (d < bestD) { bestD = d; best = c; }
            }
            if (bestD <= Math.max(7, totalPropW * 0.35)) matchedIdx = best;
          } else {
            matchedIdx = cands[0];
          }
        }
      }

      if (matchedIdx < 0) {
        matchedIdx = frac !== null ? edgePropFracToIdx(lyric, frac) : minIdx;
      }
      let snapped = edgeSnapThaiIdx(lyric, matchedIdx);
      if (snapped < minIdx) snapped = Math.min(lyric.length, minIdx);
      for (const ch of expanded) {
        placements.push({ chord: ch, strIdx: snapped, trailing: false });
      }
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
