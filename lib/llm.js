import { VALID_CATEGORIES } from './controller.js';
import { buildAssessorPrompt, buildWriterPrompt } from './prompts.js';

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_TIMEOUT_MS = 12000;

function stripCodeFences(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

/**
 * Parses and validates the Assessor JSON response.
 */
export function parseAssessorJson(rawText) {
  const parsed = JSON.parse(stripCodeFences(rawText));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Assessor response is not a JSON object');
  }
  if (!VALID_CATEGORIES.includes(parsed.category)) {
    throw new Error(`Invalid assessor category: ${String(parsed.category)}`);
  }

  const cp = parsed.checkpointsMet && typeof parsed.checkpointsMet === 'object'
    ? parsed.checkpointsMet
    : {};

  return {
    category: parsed.category,
    checkpointsMet: {
      bounds: Boolean(cp.bounds),
      mids: Boolean(cp.mids),
      updates: Boolean(cp.updates),
      finalIndex: Boolean(cp.finalIndex),
      count: Boolean(cp.count),
    },
    misconception: typeof parsed.misconception === 'string' ? parsed.misconception : '',
    missingParts: Array.isArray(parsed.missingParts)
      ? parsed.missingParts.filter((item) => typeof item === 'string')
      : [],
  };
}

/**
 * Parses and validates the Writer JSON response.
 */
export function parseWriterJson(rawText) {
  const parsed = JSON.parse(stripCodeFences(rawText));
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Writer response is not a JSON object');
  }
  if (typeof parsed.message !== 'string' || parsed.message.trim().length === 0) {
    throw new Error('Writer response missing non-empty message');
  }

  return {
    message: parsed.message.trim(),
    summaryReason: typeof parsed.summaryReason === 'string' ? parsed.summaryReason.trim() : '',
    nextStep: typeof parsed.nextStep === 'string' ? parsed.nextStep.trim() : '',
  };
}

async function callGeminiOnce({ apiKey, model, prompt, fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Gemini API HTTP ${response.status}`);
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Gemini API returned empty content');
    }
    return text;
  } catch (err) {
    // Sanitize error so API key is never leaked
    const safeMsg = err?.name === 'AbortError'
      ? 'Gemini API request timed out'
      : String(err?.message || 'Gemini API error').replaceAll(apiKey, '[REDACTED]');
    throw new Error(safeMsg);
  } finally {
    clearTimeout(timer);
  }
}

async function callWithRetry(fn) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/**
 * Creates a Gemini LLM provider. Injectable for testing.
 */
export function createGeminiProvider({
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  return {
    async assess({ conceptCard, history, message }) {
      if (!apiKey) {
        throw new Error('GEMINI_API_KEY is not configured');
      }
      const prompt = buildAssessorPrompt({ conceptCard, history, message });
      return callWithRetry(async () => {
        const raw = await callGeminiOnce({ apiKey, model, prompt, fetchImpl, timeoutMs });
        return parseAssessorJson(raw);
      });
    },

    async write(writerInput) {
      if (!apiKey) {
        throw new Error('GEMINI_API_KEY is not configured');
      }
      const prompt = buildWriterPrompt(writerInput);
      return callWithRetry(async () => {
        const raw = await callGeminiOnce({ apiKey, model, prompt, fetchImpl, timeoutMs });
        return parseWriterJson(raw);
      });
    },
  };
}
