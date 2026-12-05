import { VALID_CATEGORIES } from './controller.js';
import { buildAssessorPrompt, buildWriterPrompt } from './prompts.js';

const DEFAULT_MODEL = 'gemini-3.8-flash';
const DEFAULT_FALLBACK_MODEL = 'gemini-3.5-flash';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RETRY_AFTER_MS = 5000;

export function cleanEnv(val) {
  if (typeof val !== 'string') return '';
  return val.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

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

function extractFirstJsonObject(text) {
  const cleaned = stripCodeFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch (err) {
        throw new LlmError(`Invalid JSON from model: ${err.message}`, { reason: 'bad_json' });
      }
    }
    throw new LlmError('Invalid JSON from model: no JSON object found', { reason: 'bad_json' });
  }
}

/**
 * Parses and validates the Assessor JSON response.
 */
export function parseAssessorJson(rawText) {
  const parsed = extractFirstJsonObject(rawText);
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
  const parsed = extractFirstJsonObject(rawText);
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
  if (status >= 500 && status < 600) return 'server_error';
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

function extractResponseText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => p && !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim();
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()));
  }
  return 0;
}

function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function isFallbackEligible(err) {
  if (!err) return false;
  if (
    err.reason === 'quota' ||
    err.reason === 'timeout' ||
    err.reason === 'server_error' ||
    err.reason === 'model_not_found'
  ) {
    return true;
  }
  return typeof err.status === 'number' && (err.status === 429 || err.status === 404 || err.status >= 500);
}

async function callGeminiOnce({ apiKey, model, prompt, fetchImpl, timeoutMs, maxOutputTokens = 512 }) {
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
          maxOutputTokens,
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingBudget: 0 },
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
      const retryAfterMs =
        response.status === 429
          ? parseRetryAfterMs(response.headers?.get?.('retry-after'))
          : 0;
      const err = new LlmError(
        `Gemini API HTTP ${response.status}${safeErrMsg ? `: ${safeErrMsg}` : ''}`,
        { reason, status: response.status }
      );
      err.retryAfterMs = retryAfterMs;
      throw err;
    }

    const data = await response.json();
    const text = extractResponseText(data);
    if (!text) {
      throw new LlmError('Gemini API returned empty content', { reason: 'bad_json', status: 200 });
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

async function callWithModelChain({ primaryModel, fallbackModel, runForModel }) {
  try {
    const value = await runForModel(primaryModel);
    return { value, model: primaryModel };
  } catch (primaryErr) {
    console.error(
      `[MidPoint LLM] model=${primaryModel} status=${primaryErr?.status ?? 'none'} reason=${primaryErr?.reason || 'unknown'}`
    );

    if (isFallbackEligible(primaryErr)) {
      if (primaryErr.status === 429 && primaryErr.retryAfterMs > 0) {
        await sleep(primaryErr.retryAfterMs);
      }
      try {
        const value = await runForModel(fallbackModel);
        return { value, model: fallbackModel };
      } catch (fallbackErr) {
        console.error(
          `[MidPoint LLM] model=${fallbackModel} status=${fallbackErr?.status ?? 'none'} reason=${fallbackErr?.reason || 'unknown'}`
        );
        if (fallbackErr && typeof fallbackErr === 'object') {
          fallbackErr.model = fallbackModel;
        }
        throw fallbackErr;
      }
    }

    if (primaryErr?.reason === 'bad_json') {
      try {
        const value = await runForModel(primaryModel);
        return { value, model: primaryModel };
      } catch (retryErr) {
        console.error(
          `[MidPoint LLM] model=${primaryModel} status=${retryErr?.status ?? 'none'} reason=${retryErr?.reason || 'unknown'}`
        );
        throw retryErr;
      }
    }

    throw primaryErr;
  }
}

/**
 * Creates a Gemini LLM provider. Injectable for testing.
 */
export function createGeminiProvider({
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || DEFAULT_MODEL,
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const cleanedKey = cleanEnv(apiKey);
  const primaryModel = cleanEnv(model) || DEFAULT_MODEL;
  const secondaryModel = cleanEnv(fallbackModel) || DEFAULT_FALLBACK_MODEL;

  return {
    async assess({ conceptCard, history, message }) {
      if (!cleanedKey) {
        const err = new LlmError('GEMINI_API_KEY is not configured', { reason: 'auth' });
        console.error(`[MidPoint LLM] model=${primaryModel} status=none reason=auth`);
        throw err;
      }
      const prompt = buildAssessorPrompt({ conceptCard, history, message });
      const { value } = await callWithModelChain({
        primaryModel,
        fallbackModel: secondaryModel,
        runForModel: async (m) => {
          const raw = await callGeminiOnce({
            apiKey: cleanedKey,
            model: m,
            prompt,
            fetchImpl,
            timeoutMs,
            maxOutputTokens: 512,
          });
          return parseAssessorJson(raw);
        },
      });
      return value;
    },

    async write(writerInput) {
      if (!cleanedKey) {
        const err = new LlmError('GEMINI_API_KEY is not configured', { reason: 'auth' });
        console.error(`[MidPoint LLM] model=${primaryModel} status=none reason=auth`);
        throw err;
      }
      const prompt = buildWriterPrompt(writerInput);
      const { value } = await callWithModelChain({
        primaryModel,
        fallbackModel: secondaryModel,
        runForModel: async (m) => {
          const raw = await callGeminiOnce({
            apiKey: cleanedKey,
            model: m,
            prompt,
            fetchImpl,
            timeoutMs,
            maxOutputTokens: 768,
          });
          return parseWriterJson(raw);
        },
      });
      return value;
    },

    async ping() {
      if (!cleanedKey) {
        return { ok: false, reason: 'auth', status: null, model: primaryModel };
      }
      try {
        const { value, model: answeredModel } = await callWithModelChain({
          primaryModel,
          fallbackModel: secondaryModel,
          runForModel: async (m) => {
            const raw = await callGeminiOnce({
              apiKey: cleanedKey,
              model: m,
              prompt: 'Return JSON: {"ok": true}',
              fetchImpl,
              timeoutMs,
              maxOutputTokens: 64,
            });
            const parsed = extractFirstJsonObject(raw);
            if (!parsed?.ok) {
              throw new LlmError('Health check returned ok=false', { reason: 'bad_json', status: 200 });
            }
            return parsed;
          },
        });
        return {
          ok: Boolean(value?.ok),
          reason: 'ok',
          status: 200,
          model: answeredModel,
        };
      } catch (err) {
        return {
          ok: false,
          reason: err.reason || 'unknown',
          status: err.status ?? null,
          model: err.model || primaryModel,
        };
      }
    },
  };
}
