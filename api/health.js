import { cleanEnv, createGeminiProvider } from '../lib/llm.js';

const HEALTH_CACHE_TTL_MS = 60_000;
let cachedHealth = null;
let cachedAt = 0;

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const now = Date.now();
  if (cachedHealth && now - cachedAt < HEALTH_CACHE_TTL_MS) {
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60');
    return res.status(200).json({ ...cachedHealth, cached: true });
  }

  const start = Date.now();
  const hasKey = Boolean(cleanEnv(process.env.GEMINI_API_KEY));
  const hasSessionSecret = Boolean(cleanEnv(process.env.SESSION_SECRET));
  const provider = createGeminiProvider();
  const result = await provider.ping();
  const elapsedMs = Date.now() - start;

  const payload = {
    ok: result.ok,
    reason: result.reason,
    model: result.model,
    hasKey,
    hasSessionSecret,
    node: process.version,
    elapsedMs,
    status: result.status,
  };

  cachedHealth = payload;
  cachedAt = now;
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60');
  return res.status(200).json(payload);
}
