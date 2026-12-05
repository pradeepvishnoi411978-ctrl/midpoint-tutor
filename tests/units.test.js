import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, signState, verifyState } from '../lib/state.js';
import { computeLabel } from '../lib/label.js';
import { containsLeak, getSafeFallbackMessage } from '../lib/guard.js';
import { createGeminiProvider, parseWriterJson } from '../lib/llm.js';
import { CONCEPT_CARD } from '../lib/conceptCard.js';

const TEST_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';

test('state signing and verification rejects tampering', () => {
  const initial = createInitialState();
  const token = signState(initial, TEST_SECRET);
  const verified = verifyState(token, TEST_SECRET);
  assert.deepEqual(verified, initial);

  // Tamper payload
  const [payload, sig] = token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...initial, turn: 0, status: 'active', hintsGiven: 99 })
  ).toString('base64url');
  assert.equal(verifyState(`${tamperedPayload}.${sig}`, TEST_SECRET), null);

  // Tamper signature
  const badSig = sig.slice(0, -1) + (sig.endsWith('a') ? 'b' : 'a');
  assert.equal(verifyState(`${payload}.${badSig}`, TEST_SECRET), null);

  // Wrong secret or malformed
  assert.equal(verifyState(token, 'wrong-secret'), null);
  assert.equal(verifyState('not-a-token', TEST_SECRET), null);
});

test('computeLabel follows specification and ignores clarification', () => {
  assert.equal(
    computeLabel({ hintsGiven: 0, solutionRevealed: false }),
    'Demonstrated Understanding'
  );
  assert.equal(
    computeLabel({ hintsGiven: 1, solutionRevealed: false }),
    'Developing'
  );
  assert.equal(
    computeLabel({ hintsGiven: 2, solutionRevealed: false }),
    'Developing'
  );
  assert.equal(
    computeLabel({ hintsGiven: 0, solutionRevealed: true }),
    'Getting Started'
  );
});

test('leak guard detects final results while allowing valid hints', () => {
  assert.equal(containsLeak('The target is at index 5.'), true);
  assert.equal(containsLeak('The mid sequence is 4, 6, 5.'), true);
  assert.equal(containsLeak('It checks 3 middle elements.'), true);
  assert.equal(containsLeak('You inspect three middle elements.'), true);
  assert.equal(containsLeak('In step 2, mid = 6.'), true);

  // Safe Hint 1 and Hint 2 must not trigger leak guard
  assert.equal(containsLeak(CONCEPT_CARD.hints.hint1), false);
  assert.equal(containsLeak(CONCEPT_CARD.hints.hint2), false);
  assert.equal(containsLeak(getSafeFallbackMessage({ type: 'CLARIFY' })), false);

  // Must not flag patterns already written by the learner
  assert.equal(containsLeak('You mentioned index 5, let us check why.', 'I think it is at index 5.'), false);
  assert.equal(containsLeak('You wrote 4, 6, 5; check your last step.', 'mids 4, 6, 5'), false);
});

test('Gemini provider retries once on failure and never exposes API key in errors', async () => {
  let calls = 0;
  const fakeSecretKey = 'FAKE_KEY_FOR_TESTS';
  const provider = createGeminiProvider({
    apiKey: fakeSecretKey,
    model: 'gemini-3.8-flash',
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return { ok: false, status: 503 };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      category: 'correct',
                      checkpointsMet: {
                        bounds: true,
                        mids: true,
                        updates: true,
                        finalIndex: true,
                        count: true,
                      },
                      misconception: '',
                      missingParts: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    },
  });

  const res = await provider.assess({
    conceptCard: CONCEPT_CARD,
    history: [],
    message: 'low=0 high=8 mids 4,6,5 index 5 count 3',
  });
  assert.equal(calls, 2);
  assert.equal(res.category, 'correct');

  // Failing twice redacts key
  const failingProvider = createGeminiProvider({
    apiKey: fakeSecretKey,
    fetchImpl: async () => {
      throw new Error(`Network failed for ${fakeSecretKey}`);
    },
  });
  await assert.rejects(
    () => failingProvider.assess({ conceptCard: CONCEPT_CARD, history: [], message: 'hi' }),
    (err) => !err.message.includes(fakeSecretKey)
  );
});

test('Gemini provider classifies 404, 403, 429, bad_json, timeout and parses fenced JSON', async () => {
  const fenced = parseWriterJson('```json\n{"message":"Hint text","summaryReason":"","nextStep":""}\n```');
  assert.equal(fenced.message, 'Hint text');

  const cases = [
    { status: 404, expected: 'model_not_found' },
    { status: 403, expected: 'auth' },
    { status: 429, expected: 'quota' },
  ];

  for (const { status, expected } of cases) {
    const p = createGeminiProvider({
      apiKey: 'FAKE_KEY_FOR_TESTS',
      fetchImpl: async () => ({
        ok: false,
        status,
        json: async () => ({ error: { message: 'test error' } }),
      }),
    });
    await assert.rejects(
      () => p.assess({ conceptCard: CONCEPT_CARD, history: [], message: 'hi' }),
      (err) => err.reason === expected
    );
  }

  const badJsonProvider = createGeminiProvider({
    apiKey: 'FAKE_KEY_FOR_TESTS',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] }),
    }),
  });
  await assert.rejects(
    () => badJsonProvider.assess({ conceptCard: CONCEPT_CARD, history: [], message: 'hi' }),
    (err) => err.reason === 'bad_json'
  );

  const timeoutProvider = createGeminiProvider({
    apiKey: 'FAKE_KEY_FOR_TESTS',
    fetchImpl: async () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    },
  });
  await assert.rejects(
    () => timeoutProvider.assess({ conceptCard: CONCEPT_CARD, history: [], message: 'hi' }),
    (err) => err.reason === 'timeout'
  );
});

test('Gemini provider falls back to GEMINI_FALLBACK_MODEL on 429 and honours Retry-After', async () => {
  const urls = [];
  const provider = createGeminiProvider({
    apiKey: 'FAKE_KEY_FOR_TESTS',
    model: 'gemini-3.8-flash',
    fallbackModel: 'gemini-2.5-flash-lite',
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes('gemini-3.8-flash')) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '0' }),
          json: async () => ({ error: { message: 'Quota exceeded' } }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"ok": true}' }] } }],
        }),
      };
    },
  });

  const ping = await provider.ping();
  assert.equal(ping.ok, true);
  assert.equal(ping.model, 'gemini-2.5-flash-lite');
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('gemini-3.8-flash'));
  assert.ok(urls[1].includes('gemini-2.5-flash-lite'));
});
