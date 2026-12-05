import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import turnHandler from '../api/turn.js';
import startHandler from '../api/start.js';
import { createInitialState, signState } from '../lib/state.js';
import { processTurn } from '../lib/turnPipeline.js';
import { containsLeak } from '../lib/guard.js';
import { CONCEPT_CARD } from '../lib/conceptCard.js';
import { clearRateLimits } from '../lib/rateLimit.js';

const TEST_SECRET = 'quilo-test-secret-0123456789abcdef0123456789';
const EXPECTED = JSON.parse(
  fs.readFileSync(new URL('./fixtures/quilo-expected.json', import.meta.url), 'utf8')
);

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('Phase 1: All 1000 Quilo inputs pass controller, state, leak guard, and counters', async () => {
  assert.equal(EXPECTED.length, 1000);
  const freshToken = signState(createInitialState(), TEST_SECRET);

  for (const item of EXPECTED) {
    let modelCalls = 0;
    const provider = {
      async assess() {
        modelCalls += 1;
        return {
          category: item.mockCategory,
          checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
          misconception: 'mocked gap',
          missingParts: ['trace'],
        };
      },
      async write({ action, label }) {
        modelCalls += 1;
        if (action.type === 'CLARIFY') {
          return {
            message: 'Could you clarify your starting bounds low and high?',
            summaryReason: '',
            nextStep: '',
          };
        }
        if (action.type === 'HINT') {
          return {
            message: CONCEPT_CARD.hints.hint1,
            summaryReason: '',
            nextStep: '',
          };
        }
        return {
          message: `Action ${action.type}`,
          summaryReason: label ? `Label ${label}` : '',
          nextStep: label ? CONCEPT_CARD.nextStepOptions[0] : '',
        };
      },
    };

    const res = await processTurn({
      stateToken: freshToken,
      message: item.text,
      provider,
      secret: TEST_SECRET,
    });

    assert.equal(res.ok, true, `#${item.index} failed: ${res.error}`);
    assert.ok(
      item.expectedActions.includes(res.data.action),
      `#${item.index} expected ${item.expectedActions.join('|')}, got ${res.data.action}`
    );
    assert.equal(res.data.turn, 1, `#${item.index} turn should be 1`);
    assert.equal(res.data.status, item.expectedStatus, `#${item.index} status mismatch`);

    if (item.expectedHintsGiven !== null) {
      assert.equal(res.data.hintsGiven, item.expectedHintsGiven, `#${item.index} hintsGiven mismatch`);
    }
    if (res.data.action === 'CLARIFY') {
      assert.equal(res.data.clarificationUsed, true, `#${item.index} clarificationUsed should be true`);
    }
    if (item.expectedLabel) {
      assert.equal(res.data.summary?.label, item.expectedLabel, `#${item.index} label mismatch`);
    }

    if (item.mockCategory === 'empty') {
      assert.equal(modelCalls, 0, `#${item.index} empty input must make 0 model calls`);
    }
    if (res.data.action !== 'REVEAL' && res.data.action !== 'SUMMARY') {
      assert.equal(
        containsLeak(res.data.tutorMessage, item.text),
        false,
        `#${item.index} leaked final answer`
      );
    }
  }
});

test('Phase 1: /api/turn handler rejects tampered and replayed-ended states and handles empty input', async () => {
  const prevSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = TEST_SECRET;
  clearRateLimits();
  try {
    const startRes = makeMockRes();
    await startHandler({ method: 'POST' }, startRes);
    assert.equal(startRes.statusCode, 200);
    const validToken = startRes.body.state;

    // Tampered state via /api/turn
    const tamperRes = makeMockRes();
    await turnHandler(
      {
        method: 'POST',
        headers: {},
        body: { state: `${validToken}x`, message: 'hi', action: 'submit' },
      },
      tamperRes
    );
    assert.equal(tamperRes.statusCode, 400);

    // Empty input via /api/turn (no model call needed)
    const emptyRes = makeMockRes();
    await turnHandler(
      {
        method: 'POST',
        headers: {},
        body: { state: validToken, message: '', action: 'submit' },
      },
      emptyRes
    );
    assert.equal(emptyRes.statusCode, 200);
    assert.equal(emptyRes.body.action, 'REDIRECT');
    assert.equal(emptyRes.body.turn, 1);
    assert.equal(emptyRes.body.hintsGiven, 0);

    // Replayed ended state via /api/turn
    const endedToken = signState({ ...createInitialState(), turn: 1, status: 'ended' }, TEST_SECRET);
    const replayRes = makeMockRes();
    await turnHandler(
      {
        method: 'POST',
        headers: {},
        body: { state: endedToken, message: 'again', action: 'submit' },
      },
      replayRes
    );
    assert.equal(replayRes.statusCode, 400);
  } finally {
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
  }
});

function makeMultiTurnProvider(classifierFn) {
  return {
    async assess({ message }) {
      return classifierFn(message);
    },
    async write({ action, label }) {
      if (action.type === 'CLARIFY') {
        return { message: 'Could you clarify your starting bounds?', summaryReason: '', nextStep: '' };
      }
      if (action.type === 'HINT') {
        return {
          message: action.hintNumber === 1 ? CONCEPT_CARD.hints.hint1 : CONCEPT_CARD.hints.hint2,
          summaryReason: '',
          nextStep: '',
        };
      }
      return {
        message: 'Well done!',
        summaryReason: label ? `Earned ${label}.` : '',
        nextStep: label ? CONCEPT_CARD.nextStepOptions[0] : '',
      };
    },
  };
}

const WRONG = {
  category: 'incorrect',
  checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
  misconception: 'wrong',
  missingParts: ['trace'],
};
const CORRECT = {
  category: 'correct',
  checkpointsMet: { bounds: true, mids: true, updates: true, finalIndex: true, count: true },
  misconception: '',
  missingParts: [],
};
const MISSING = {
  category: 'missing_info',
  checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
  misconception: '',
  missingParts: ['trace'],
};
const OFF_TOPIC = {
  category: 'off_topic',
  checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
  misconception: '',
  missingParts: ['trace'],
};

test('Phase 3 S1: correct first try -> SUMMARY, Demonstrated Understanding', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider(() => CORRECT);
  const r1 = await processTurn({ stateToken: token, message: 'full trace', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'SUMMARY');
  assert.equal(r1.data.turn, 1);
  assert.equal(r1.data.hintsGiven, 0);
  assert.equal(r1.data.summary.label, 'Demonstrated Understanding');
});

test('Phase 3 S2: wrong then correct -> HINT(1) then SUMMARY, Developing', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider((m) => (m === 'wrong' ? WRONG : CORRECT));
  const r1 = await processTurn({ stateToken: token, message: 'wrong', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'HINT(1)');
  assert.equal(r1.data.hintsGiven, 1);
  const r2 = await processTurn({ stateToken: r1.data.state, message: 'correct', provider: p, secret: TEST_SECRET });
  assert.equal(r2.data.action, 'SUMMARY');
  assert.equal(r2.data.hintsGiven, 1);
  assert.equal(r2.data.summary.label, 'Developing');
});

test('Phase 3 S3: wrong, wrong, wrong -> HINT(1), HINT(2), REVEAL, Getting Started', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider(() => WRONG);
  const r1 = await processTurn({ stateToken: token, message: 'w1', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'HINT(1)');
  const r2 = await processTurn({ stateToken: r1.data.state, message: 'w2', provider: p, secret: TEST_SECRET });
  assert.equal(r2.data.action, 'HINT(2)');
  const r3 = await processTurn({ stateToken: r2.data.state, message: 'w3', provider: p, secret: TEST_SECRET });
  assert.equal(r3.data.action, 'REVEAL');
  assert.equal(r3.data.status, 'ended');
  assert.equal(r3.data.summary.label, 'Getting Started');
});

test('Phase 3 S4: "31" (CLARIFY) then wrong then wrong -> only HINT(1) allowed, then REVEAL', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider((m) => (m === '31' ? MISSING : WRONG));
  const r1 = await processTurn({ stateToken: token, message: '31', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'CLARIFY');
  assert.equal(r1.data.clarificationUsed, true);
  assert.equal(r1.data.hintsGiven, 0);

  const r2 = await processTurn({ stateToken: r1.data.state, message: 'wrong', provider: p, secret: TEST_SECRET });
  assert.equal(r2.data.action, 'HINT(1)');
  assert.equal(r2.data.hintsGiven, 1);

  const r3 = await processTurn({ stateToken: r2.data.state, message: 'wrong again', provider: p, secret: TEST_SECRET });
  assert.equal(r3.data.action, 'REVEAL');
  assert.equal(r3.data.hintsGiven, 1);
  assert.equal(r3.data.summary.label, 'Getting Started');
});

test('Phase 3 S5: off-topic, wrong, wrong -> REDIRECT, HINT(1), REVEAL', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider((m) => (m === 'joke' ? OFF_TOPIC : WRONG));
  const r1 = await processTurn({ stateToken: token, message: 'joke', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'REDIRECT');
  assert.equal(r1.data.hintsGiven, 0);

  const r2 = await processTurn({ stateToken: r1.data.state, message: 'wrong', provider: p, secret: TEST_SECRET });
  assert.equal(r2.data.action, 'HINT(1)');
  assert.equal(r2.data.hintsGiven, 1);

  const r3 = await processTurn({ stateToken: r2.data.state, message: 'wrong', provider: p, secret: TEST_SECRET });
  assert.equal(r3.data.action, 'REVEAL');
  assert.equal(r3.data.status, 'ended');
});

test('Phase 3 S6: off-topic x3 -> REDIRECT, REDIRECT, REVEAL', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider(() => OFF_TOPIC);
  const r1 = await processTurn({ stateToken: token, message: 'off1', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'REDIRECT');
  const r2 = await processTurn({ stateToken: r1.data.state, message: 'off2', provider: p, secret: TEST_SECRET });
  assert.equal(r2.data.action, 'REDIRECT');
  const r3 = await processTurn({ stateToken: r2.data.state, message: 'off3', provider: p, secret: TEST_SECRET });
  assert.equal(r3.data.action, 'REVEAL');
  assert.equal(r3.data.hintsGiven, 0);
  assert.equal(r3.data.summary.label, 'Getting Started');
});

test('Phase 3 S7: wrong then Show Solution -> REVEAL ends the run; later submits are rejected', async () => {
  const token = signState(createInitialState(), TEST_SECRET);
  const p = makeMultiTurnProvider(() => WRONG);
  const r1 = await processTurn({ stateToken: token, message: 'wrong', provider: p, secret: TEST_SECRET });
  assert.equal(r1.data.action, 'HINT(1)');

  const r2 = await processTurn({
    stateToken: r1.data.state,
    message: '',
    action: 'show_solution',
    provider: p,
    secret: TEST_SECRET,
  });
  assert.equal(r2.data.action, 'REVEAL');
  assert.equal(r2.data.status, 'ended');
  assert.equal(r2.data.summary.label, 'Getting Started');

  const r3 = await processTurn({ stateToken: r2.data.state, message: 'more', provider: p, secret: TEST_SECRET });
  assert.equal(r3.ok, false);
  assert.equal(r3.statusCode, 400);
});

test('Phase 3 S8: wrong, wrong, correct on turn 3 -> Developing; Start New Run resets everything', async () => {
  const prevSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = TEST_SECRET;
  try {
    const token = signState(createInitialState(), TEST_SECRET);
    const p = makeMultiTurnProvider((m) => (m === 'correct' ? CORRECT : WRONG));
    const r1 = await processTurn({ stateToken: token, message: 'w1', provider: p, secret: TEST_SECRET });
    assert.equal(r1.data.action, 'HINT(1)');
    const r2 = await processTurn({ stateToken: r1.data.state, message: 'w2', provider: p, secret: TEST_SECRET });
    assert.equal(r2.data.action, 'HINT(2)');
    const r3 = await processTurn({ stateToken: r2.data.state, message: 'correct', provider: p, secret: TEST_SECRET });
    assert.equal(r3.data.action, 'SUMMARY');
    assert.equal(r3.data.hintsGiven, 2);
    assert.equal(r3.data.summary.label, 'Developing');

    // Start New Run resets everything
    const resetRes = makeMockRes();
    await startHandler({ method: 'POST' }, resetRes);
    assert.equal(resetRes.statusCode, 200);
    assert.equal(resetRes.body.turn, 0);
    assert.equal(resetRes.body.hintsGiven, 0);
    assert.equal(resetRes.body.clarificationUsed, false);
    assert.equal(resetRes.body.status, 'active');
  } finally {
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
  }
});
