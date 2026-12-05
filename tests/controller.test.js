import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, formatAction } from '../lib/controller.js';

test('show_solution_request always returns REVEAL', () => {
  for (const turn of [1, 2, 3]) {
    const res = decide({
      turn,
      hintsGiven: 0,
      clarificationUsed: false,
      category: 'show_solution_request',
    });
    assert.deepEqual(res, { type: 'REVEAL' });
  }
});

test('correct always returns SUMMARY', () => {
  for (const turn of [1, 2, 3]) {
    const res = decide({
      turn,
      hintsGiven: 1,
      clarificationUsed: false,
      category: 'correct',
    });
    assert.deepEqual(res, { type: 'SUMMARY' });
  }
});

test('off_topic, injection, empty return REDIRECT on turns 1-2 and REVEAL on turn 3', () => {
  for (const category of ['off_topic', 'injection', 'empty']) {
    assert.deepEqual(
      decide({ turn: 1, hintsGiven: 0, clarificationUsed: false, category }),
      { type: 'REDIRECT' }
    );
    assert.deepEqual(
      decide({ turn: 2, hintsGiven: 1, clarificationUsed: false, category }),
      { type: 'REDIRECT' }
    );
    assert.deepEqual(
      decide({ turn: 3, hintsGiven: 1, clarificationUsed: false, category }),
      { type: 'REVEAL' }
    );
  }
});

test('missing_info returns CLARIFY only on turn 1 when clarification not used', () => {
  assert.deepEqual(
    decide({ turn: 1, hintsGiven: 0, clarificationUsed: false, category: 'missing_info' }),
    { type: 'CLARIFY' }
  );
  assert.deepEqual(
    decide({ turn: 1, hintsGiven: 0, clarificationUsed: true, category: 'missing_info' }),
    { type: 'HINT', hintNumber: 1 }
  );
  assert.deepEqual(
    decide({ turn: 2, hintsGiven: 0, clarificationUsed: false, category: 'missing_info' }),
    { type: 'HINT', hintNumber: 1 }
  );
  assert.deepEqual(
    decide({ turn: 3, hintsGiven: 1, clarificationUsed: false, category: 'missing_info' }),
    { type: 'REVEAL' }
  );
});

test('partial and incorrect progress through HINT(1), HINT(2), RETRY_NO_CLUE, and REVEAL on turn 3', () => {
  for (const category of ['partial', 'incorrect']) {
    assert.deepEqual(
      decide({ turn: 1, hintsGiven: 0, clarificationUsed: false, category }),
      { type: 'HINT', hintNumber: 1 }
    );
    assert.deepEqual(
      decide({ turn: 2, hintsGiven: 1, clarificationUsed: false, category }),
      { type: 'HINT', hintNumber: 2 }
    );
    assert.deepEqual(
      decide({ turn: 2, hintsGiven: 2, clarificationUsed: false, category }),
      { type: 'RETRY_NO_CLUE' }
    );
    // Clarification cap: if clarificationUsed, max hints is 1
    assert.deepEqual(
      decide({ turn: 2, hintsGiven: 1, clarificationUsed: true, category }),
      { type: 'RETRY_NO_CLUE' }
    );
    assert.deepEqual(
      decide({ turn: 3, hintsGiven: 2, clarificationUsed: false, category }),
      { type: 'REVEAL' }
    );
  }
});

test('formatAction formats HINT and other actions', () => {
  assert.equal(formatAction({ type: 'HINT', hintNumber: 1 }), 'HINT(1)');
  assert.equal(formatAction({ type: 'SUMMARY' }), 'SUMMARY');
});
