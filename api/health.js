import { cleanEnv, createGeminiProvider } from '../lib/llm.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const start = Date.now();
  const hasKey = Boolean(cleanEnv(process.env.GEMINI_API_KEY));
  const hasSessionSecret = Boolean(cleanEnv(process.env.SESSION_SECRET));
  const provider = createGeminiProvider();
  const result = await provider.ping();
  const elapsedMs = Date.now() - start;

  return res.status(200).json({
    ok: result.ok,
    reason: result.reason,
    model: result.model,
    hasKey,
    hasSessionSecret,
    node: process.version,
    elapsedMs,
    status: result.status,
  });
}
