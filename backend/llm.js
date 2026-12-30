/**
 * llm.js — Resilient Multi-Key & Multi-Provider LLM Helper for TreeMind AI
 *
 * Supports primary + backup keys across Google Gemini and NVIDIA NIM.
 * Fails fast on non-retryable HTTP errors (400/401/403/404/429) so backup
 * keys/providers kick in immediately and the queue does not fail.
 */

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 422, 429]);
const DEFAULT_NVIDIA_MODELS = ['meta/llama-3.1-70b-instruct'];
const DEFAULT_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'];

/**
 * Normalize one or more key inputs (single string, comma-separated list, or array)
 * into a deduplicated array of non-empty trimmed API keys.
 */
function collectApiKeys(...inputs) {
  const seen = new Set();
  const keys = [];
  for (const input of inputs) {
    if (!input) continue;
    const parts = Array.isArray(input) ? input : String(input).split(',');
    for (const raw of parts) {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        keys.push(trimmed);
      }
    }
  }
  return keys;
}

function repairJson(str) {
  let trimmed = String(str || '').trim();
  if (!trimmed.endsWith('}')) {
    const quoteCount = (trimmed.match(/"/g) || []).length;
    if (quoteCount % 2 !== 0) {
      trimmed += '"';
    }
    if (!trimmed.endsWith('}')) {
      trimmed += '\n}';
    }
  }
  return trimmed;
}

function parseRobustJson(str) {
  const repaired = repairJson(str);
  try {
    return JSON.parse(repaired);
  } catch (e) {
    try {
      const sanitized = repaired.replace(/"([^"\\]|\\.)*"/g, (match) =>
        match.replace(/\r?\n/g, '\\n')
      );
      return JSON.parse(sanitized);
    } catch (e2) {
      throw new Error(`JSON parse failed: ${e.message} (Sanitization retry failed: ${e2.message})`);
    }
  }
}

async function fetchWithFastFallback(url, options, { fetchFn = fetch, logger = () => {}, retries = 2, delayMs = 1000 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetchFn(url, {
        ...options,
        signal: options?.signal || AbortSignal.timeout(30000),
      });
      if (res.ok) {
        return res;
      }
      const errBody = await res.text().catch(() => '');
      const statusErr = new Error(`HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 200)}` : ''}`);
      statusErr.status = res.status;
      if (NON_RETRYABLE_STATUSES.has(res.status) || attempt === retries - 1) {
        throw statusErr;
      }
      lastError = statusErr;
      logger(`[Warning] Transient LLM error (HTTP ${res.status}). Retrying in ${delayMs}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch (err) {
      lastError = err;
      if ((err && NON_RETRYABLE_STATUSES.has(err.status)) || attempt === retries - 1) {
        throw err;
      }
      logger(`[Warning] LLM request error (${err.message}). Retrying in ${delayMs}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError || new Error('LLM request failed.');
}

const SAFETY_FINISH_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION']);
const REFUSAL_PATTERNS = [
  /^\s*(i('m| am)\s+(sorry|unable)|i\s+cannot|sorry,?\s+i\s+(can't|cannot)|as an ai\b|this (content|video|request)\s+(violates?|cannot))/i,
];

function validateStructuredNote(noteJson) {
  if (!noteJson || typeof noteJson !== 'object') {
    throw new Error('AI returned an invalid note structure.');
  }
  const title = String(noteJson.title || noteJson.Title || '').trim();
  const markdown = String(noteJson.markdown || noteJson.Markdown || noteJson.content || '').trim();
  const snippet = String(noteJson.snippet || noteJson.Snippet || '').trim();

  if (!markdown) {
    throw new Error('AI returned an empty or incomplete summary.');
  }

  const combinedSample = `${title}\n${snippet}\n${markdown.slice(0, 400)}`;
  if (REFUSAL_PATTERNS.some((re) => re.test(markdown)) || (markdown.length < 280 && /\b(policy|safety guidelines|cannot assist|cannot summarize|not appropriate)\b/i.test(combinedSample))) {
    const err = new Error('This content could not be summarized because it triggered AI safety or content guidelines.');
    err.status = 422;
    err.isContentBlocked = true;
    throw err;
  }

  return noteJson;
}

async function callGeminiNote({ apiKey, model, prompt, youtubeUrl, fetchFn, logger }) {
  logger(`[LLM] Calling Gemini API (${model}${youtubeUrl ? ' + YouTube video' : ''})...`);
  const parts = youtubeUrl
    ? [{ fileData: { fileUri: youtubeUrl } }, { text: prompt }]
    : [{ text: prompt }];

  const res = await fetchWithFastFallback(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              title: { type: 'STRING' },
              categoryPath: { type: 'ARRAY', items: { type: 'STRING' } },
              tags: { type: 'ARRAY', items: { type: 'STRING' } },
              snippet: { type: 'STRING' },
              markdown: { type: 'STRING' },
            },
            required: ['title', 'categoryPath', 'tags', 'snippet', 'markdown'],
          },
        },
      }),
      signal: youtubeUrl ? AbortSignal.timeout(60000) : undefined,
    },
    { fetchFn, logger }
  );

  const data = await res.json();
  const blockReason = data?.promptFeedback?.blockReason;
  const candidate = data?.candidates?.[0];
  const finishReason = candidate?.finishReason;
  if (blockReason || SAFETY_FINISH_REASONS.has(finishReason)) {
    const err = new Error(`This content could not be summarized due to AI safety guidelines (${blockReason || finishReason}).`);
    err.status = 422;
    err.isContentBlocked = true;
    throw err;
  }
  const text = candidate?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Gemini returned an empty response payload.');
  }
  return validateStructuredNote(parseRobustJson(text));
}

async function callNvidiaNote({ apiKey, model, prompt, fetchFn, logger }) {
  logger(`[LLM] Calling NVIDIA NIM API (${model})...`);
  const res = await fetchWithFastFallback(
    'https://integrate.api.nvidia.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content:
              prompt +
              '\nRespond strictly in valid JSON format matching this schema:\n{\n  "title": "A clean, concise title for the note (string)",\n  "categoryPath": ["Category", "Subcategory"] (array of 1-2 strings),\n  "tags": ["tag1", "tag2"] (array of 3-5 strings),\n  "snippet": "A brief 20-30 word summary snippet for the index (string)",\n  "markdown": "The complete structured note content in Markdown. Do not include YAML frontmatter. (string)"\n}',
          },
        ],
        temperature: 0.2,
        max_tokens: 2048,
      }),
    },
    { fetchFn, logger }
  );

  const data = await res.json();
  const finishReason = data?.choices?.[0]?.finish_reason;
  const rawContent = data?.choices?.[0]?.message?.content?.trim();
  if (finishReason === 'content_filter') {
    const err = new Error('This content could not be summarized due to AI safety guidelines.');
    err.status = 422;
    err.isContentBlocked = true;
    throw err;
  }
  if (!rawContent) {
    throw new Error('NVIDIA NIM returned an empty response payload.');
  }
  const jsonMatch =
    rawContent.match(/```json\s*([\s\S]*?)\s*```/) ||
    rawContent.match(/```\s*([\s\S]*?)\s*```/);
  const jsonString = jsonMatch ? jsonMatch[1].trim() : rawContent;
  return validateStructuredNote(parseRobustJson(jsonString));
}

/**
 * Generate a structured note JSON object by trying primary Gemini key(s) first,
 * then falling back through backup NVIDIA NIM key(s) (and any additional keys).
 */
async function generateStructuredNoteWithFallback({
  prompt,
  youtubeUrl,
  geminiKeys = [],
  nvidiaKeys = [],
  logger = () => {},
  fetchFn = fetch,
}) {
  const attempts = [];

  for (let i = 0; i < geminiKeys.length; i++) {
    const label = i === 0 ? 'Primary Gemini' : `Backup Gemini #${i}`;
    attempts.push({ provider: 'gemini', label, apiKey: geminiKeys[i] });
  }
  for (let i = 0; i < nvidiaKeys.length; i++) {
    const label = geminiKeys.length === 0 && i === 0
      ? 'Primary NVIDIA'
      : `Backup NVIDIA${i > 0 ? ` #${i + 1}` : ''}`;
    attempts.push({ provider: 'nvidia', label, apiKey: nvidiaKeys[i] });
  }

  let lastError = null;

  for (let idx = 0; idx < attempts.length; idx++) {
    const current = attempts[idx];
    const hasNext = idx < attempts.length - 1;

    if (current.provider === 'gemini') {
      const models = process.env.GEMINI_MODEL
        ? [process.env.GEMINI_MODEL, ...DEFAULT_GEMINI_MODELS.filter((m) => m !== process.env.GEMINI_MODEL)]
        : DEFAULT_GEMINI_MODELS;

      for (let mIdx = 0; mIdx < models.length; mIdx++) {
        try {
          const noteJson = await callGeminiNote({
            apiKey: current.apiKey,
            model: models[mIdx],
            prompt,
            youtubeUrl,
            fetchFn,
            logger,
          });
          return { noteJson, provider: current.label, model: models[mIdx] };
        } catch (err) {
          lastError = err;
          // If YouTube fileData caused a 400 on this model, retry text-only once on the same model
          if (youtubeUrl && err.status === 400) {
            try {
              logger(`[Warning] ${current.label} (${models[mIdx]}) rejected YouTube fileData (${err.message}), retrying text-only...`);
              const textOnlyNote = await callGeminiNote({
                apiKey: current.apiKey,
                model: models[mIdx],
                prompt,
                youtubeUrl: undefined,
                fetchFn,
                logger,
              });
              return { noteJson: textOnlyNote, provider: current.label, model: models[mIdx] };
            } catch (textErr) {
              lastError = textErr;
            }
          }
          // Only try an alternate Gemini model on 404 (model unavailable); otherwise move straight to backup key/provider
          if (err.status === 404 && mIdx < models.length - 1) {
            logger(`[Warning] ${current.label} model ${models[mIdx]} unavailable (${err.message}), trying ${models[mIdx + 1]}...`);
            continue;
          }
          logger(
            `[Warning] ${current.label} failed (${lastError.message})${hasNext ? ', switching to backup API...' : ''}`
          );
          break;
        }
      }
    } else {
      for (let mIdx = 0; mIdx < DEFAULT_NVIDIA_MODELS.length; mIdx++) {
        try {
          const noteJson = await callNvidiaNote({
            apiKey: current.apiKey,
            model: DEFAULT_NVIDIA_MODELS[mIdx],
            prompt,
            fetchFn,
            logger,
          });
          return { noteJson, provider: current.label, model: DEFAULT_NVIDIA_MODELS[mIdx] };
        } catch (err) {
          lastError = err;
          logger(
            `[Warning] ${current.label} failed (${err.message})${hasNext ? ', trying next backup key...' : ''}`
          );
          break;
        }
      }
    }
  }

  throw lastError || new Error('No LLM API keys configured.');
}

/**
 * Generate a chat reply by trying primary Gemini key(s) first and falling back
 * to backup NVIDIA NIM key(s) on any error.
 */
async function generateChatReplyWithFallback({
  systemInstruction,
  messages,
  geminiKeys = [],
  nvidiaKeys = [],
  logger = () => {},
  fetchFn = fetch,
}) {
  const attempts = [];
  for (let i = 0; i < geminiKeys.length; i++) {
    attempts.push({ provider: 'gemini', label: i === 0 ? 'Primary Gemini' : `Backup Gemini #${i}`, apiKey: geminiKeys[i] });
  }
  for (let i = 0; i < nvidiaKeys.length; i++) {
    attempts.push({ provider: 'nvidia', label: geminiKeys.length === 0 && i === 0 ? 'Primary NVIDIA' : `Backup NVIDIA${i > 0 ? ` #${i + 1}` : ''}`, apiKey: nvidiaKeys[i] });
  }

  let lastError = null;

  for (let idx = 0; idx < attempts.length; idx++) {
    const current = attempts[idx];
    const hasNext = idx < attempts.length - 1;

    if (current.provider === 'gemini') {
      const models = process.env.GEMINI_MODEL
        ? [process.env.GEMINI_MODEL, ...DEFAULT_GEMINI_MODELS.filter((m) => m !== process.env.GEMINI_MODEL)]
        : DEFAULT_GEMINI_MODELS;
      const contents = messages.map((msg) => ({
        role: msg.role === 'model' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      }));

      for (let mIdx = 0; mIdx < models.length; mIdx++) {
        try {
          logger(`[Chat] Calling Gemini API (${models[mIdx]})...`);
          const res = await fetchWithFastFallback(
            `https://generativelanguage.googleapis.com/v1beta/models/${models[mIdx]}:generateContent?key=${encodeURIComponent(current.apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents,
                systemInstruction: { parts: [{ text: systemInstruction }] },
                generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
              }),
            },
            { fetchFn, logger }
          );
          const resJson = await res.json();
          const reply = resJson?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (!reply) throw new Error('Gemini returned empty chat response.');
          return { reply, provider: current.label, model: models[mIdx] };
        } catch (err) {
          lastError = err;
          if (err.status === 404 && mIdx < models.length - 1) {
            continue;
          }
          logger(`[Warning] ${current.label} chat failed (${err.message})${hasNext ? ', switching to backup API...' : ''}`);
          break;
        }
      }
    } else {
      try {
        logger(`[Chat] Calling NVIDIA NIM API (${DEFAULT_NVIDIA_MODELS[0]})...`);
        const formattedMessages = [
          { role: 'system', content: systemInstruction },
          ...messages.map((msg) => ({
            role: msg.role === 'model' ? 'assistant' : 'user',
            content: msg.content,
          })),
        ];
        const res = await fetchWithFastFallback(
          'https://integrate.api.nvidia.com/v1/chat/completions',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${current.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: DEFAULT_NVIDIA_MODELS[0],
              messages: formattedMessages,
              temperature: 0.2,
              max_tokens: 1024,
            }),
          },
          { fetchFn, logger }
        );
        const resJson = await res.json();
        const reply = resJson?.choices?.[0]?.message?.content?.trim();
        if (!reply) throw new Error('NVIDIA NIM returned empty chat response.');
        return { reply, provider: current.label, model: DEFAULT_NVIDIA_MODELS[0] };
      } catch (err) {
        lastError = err;
        logger(`[Warning] ${current.label} chat failed (${err.message})${hasNext ? ', trying next backup key...' : ''}`);
      }
    }
  }

  throw lastError || new Error('No LLM API keys configured.');
}

module.exports = {
  collectApiKeys,
  parseRobustJson,
  generateStructuredNoteWithFallback,
  generateChatReplyWithFallback,
};
