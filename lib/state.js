import crypto from 'node:crypto';

/**
 * Creates a fresh initial run state.
 */
export function createInitialState() {
  return {
    turn: 0,
    hintsGiven: 0,
    clarificationUsed: false,
    status: 'active',
    history: [],
  };
}

function cleanEnv(val) {
  if (typeof val !== 'string') return '';
  return val.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function getSecret(secretOverride) {
  const secret = cleanEnv(secretOverride ?? process.env.SESSION_SECRET);
  if (!secret) {
    throw new Error('SESSION_SECRET environment variable is required');
  }
  return secret;
}

function computeHmac(payloadB64, secret) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

/**
 * Signs a state object into an HMAC-SHA256 token: "<payloadB64>.<sigB64>".
 */
export function signState(state, secretOverride) {
  const secret = getSecret(secretOverride);
  const payloadB64 = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  const sigB64 = computeHmac(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a signed state token using constant-time comparison.
 * Returns the parsed state object, or null if invalid/tampered.
 */
export function verifyState(token, secretOverride) {
  if (typeof token !== 'string' || !token.includes('.')) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return null;
  }

  let secret;
  try {
    secret = getSecret(secretOverride);
  } catch {
    return null;
  }

  const expectedSigB64 = computeHmac(payloadB64, secret);
  const providedBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSigB64, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return null;
  }

  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const json = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.turn !== 'number' ||
      typeof parsed.hintsGiven !== 'number' ||
      typeof parsed.clarificationUsed !== 'boolean' ||
      (parsed.status !== 'active' && parsed.status !== 'ended') ||
      !Array.isArray(parsed.history)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
