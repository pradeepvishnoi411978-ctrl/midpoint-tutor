import { createInitialState, signState } from '../lib/state.js';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    const initialState = createInitialState();
    const stateToken = signState(initialState);
    return res.status(200).json({
      state: stateToken,
      turn: initialState.turn,
      hintsGiven: initialState.hintsGiven,
      clarificationUsed: initialState.clarificationUsed,
      status: initialState.status,
    });
  } catch {
    return res.status(500).json({ error: 'Server configuration error.' });
  }
}
