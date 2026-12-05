import { VALID_CATEGORIES } from './controller.js';
import { buildAssessorPrompt, buildWriterPrompt } from './prompts.js';

const DEFAULT_MODEL = 'gemini-3.8-flash';
const DEFAULT_TIMEOUT_MS = 12000;

export class LlmError extends Error {
  constructor(message, { reason = 'unknown', status = null } = {}) {
    super(message);
    this.name = 'LlmError';
    this.reason = reason;
    this.status = status;
  }
}

function stripCodeFences(text) {
  const trimmed = String(text ?? '').trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fencedMatch) {
    return fencedMatch[1].trim();
  }
  return trimmed;
}

function parseJsonStrict(rawText) {
  const cleaned = stripCodeFences(rawText);
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    throw new LlmError(`Invalid JSON from model: ${err.message}`, { reason: 'bad_json' });
  }
}

/**
 * Parses and validates the Assessor JSON response.
 */
export function parseAssessorJson(rawText) {
  const parsed = parseJsonStrict(rawText);
  if (!parsed || typeof parsed !== 'object') {
    throw new LlmError('Assessor response is not a JSON object', { reason: 'bad_json' });
  }
  if (!VALID_CATEGORIES.includes(parsed.category)) {
    throw new LlmError(`Invalid assessor category: ${String(parsed.category)}`, {
      reason: 'bad_json',
    });
  }

  const cp =
    parsed.checkpointsMet && typeof parsed.checkpointsMet === 'object'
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
  const parsed = parseJsonStrict(rawText);
  if (!parsed || typeof parsed !== 'object') {
    throw new LlmError('Writer response is not a JSON object', { reason: 'bad_json' });
  }
  if (typeof parsed.message !== 'string' || parsed.message.trim().length === 0) {
    throw new LlmError('Writer response missing non-empty message', { reason: 'bad_json' });
  }

  return {
    message: parsed.message.trim(),
    summaryReason: typeof parsed.summaryReason === 'string' ? parsed.summaryReason.trim() : '',
    nextStep: typeof parsed.nextStep === 'string' ? parsed.nextStep.trim() : '',
  };
}

function classifyHttpStatus(status, errorMessage = '') {
  if (status === 404) return 'model_not_found';
  if (status === 429) return 'quota';
  if (status === 400 || status === 401 || status === 403) {
    if (/not found|unknown model/i.test(errorMessage)) {
      return 'model_not_found';
    }
    return 'auth';
  }
  return 'unknown';
}

function sanitizeMessage(msg, apiKey) {
  const str = String(msg || 'Gemini API error');
  return apiKey ? str.replaceAll(apiKey, '[REDACTED]') : str;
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
      let apiErrMsg = '';
      try {
        const errBody = await response.json();
        apiErrMsg = errBody?.error?.message || '';
      } catch {
        // ignore body parse failure
      }
      const safeErrMsg = sanitizeMessage(apiErrMsg, apiKey);
      const reason = classifyHttpStatus(response.status, safeErrMsg);
      throw new LlmError(
        `Gemini API HTTP ${response.status}${safeErrMsg ? `: ${safeErrMsg}` : ''}`,
        { reason, status: response.status }
      );
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== 'string' || !text.trim()) {
      throw new LlmError('Gemini API returned empty content', { reason: 'bad_json' });
    }
    return text;
  } catch (err) {
    if (err instanceof LlmError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new LlmError('Gemini API request timed out', { reason: 'timeout' });
    }
    throw new LlmError(sanitizeMessage(err?.message, apiKey), { reason: 'unknown' });
  } finally {
    clearTimeout(timer);
  }
}

async function callWithRetry(fn, model) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
    }
  }
  const reason = lastError?.reason || 'unknown';
  const status = lastError?.status ?? 'none';
  console.error(
    `[MidPoint LLM] fallback reason=${reason} status=${status} model=${model} error=${lastError?.message || 'unknown'}`
  );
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
        const err = new LlmError('GEMINI_API_KEY is not configured', { reason: 'auth' });
        console.error(`[MidPoint LLM] fallback reason=${err.reason} status=none model=${model} error=${err.message}`);
        throw err;
      }
      const prompt = buildAssessorPrompt({ conceptCard, history, message });
      return callWithRetry(async () => {
        const raw = await callGeminiOnce({ apiKey, model, prompt, fetchImpl, timeoutMs });
        return parseAssessorJson(raw);
      }, model);
    },

    async write(writerInput) {
      if (!apiKey) {
        const err = new LlmError('GEMINI_API_KEY is not configured', { reason: 'auth' });
        console.error(`[MidPoint LLM] fallback reason=${err.reason} status=none model=${model} error=${err.message}`);
        throw err;
      }
      const prompt = buildWriterPrompt(writerInput);
      return callWithRetry(async () => {
        const raw = await callGeminiOnce({ apiKey, model, prompt, fetchImpl, timeoutMs });
        return parseWriterJson(raw);
      }, model);
    },
  };
}
