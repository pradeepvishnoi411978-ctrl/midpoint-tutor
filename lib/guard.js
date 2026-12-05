import { CONCEPT_CARD } from './conceptCard.js';

const LEAK_PATTERNS = [
  /\bindex\s*(?:is|=|:|of|at)?\s*5\b/i,
  /\b5th\s+index\b/i,
  /\bposition\s*(?:is|=|:|of|at)?\s*5\b/i,
  /\bfound\s+(?:at|on)\s*(?:index\s*)?5\b/i,
  /4\s*[,;\->]+\s*6\s*[,;\->]+\s*5/,
  /\b(?:3|three)\s+middle\b/i,
  /\b(?:3|three)\s+(?:middle\s+)?elements?\s+(?:inspected|checked|examined|visited)\b/i,
  /\bmid\s*(?:is|=|:)\s*(?:5|6)\b/i,
  /\bfinal\s+(?:index|answer|position)\s*(?:is|=|:)?\s*5\b/i,
];

/**
 * Checks whether a tutor message leaks the final Binary Search result or later mids.
 * Only applied to CLARIFY, HINT, REDIRECT, and RETRY_NO_CLUE actions.
 * Does not flag patterns that the learner already wrote in their own message.
 */
export function containsLeak(text, learnerMessage = '') {
  if (typeof text !== 'string' || !text.trim()) {
    return false;
  }
  const learner = typeof learnerMessage === 'string' ? learnerMessage : '';
  return LEAK_PATTERNS.some((pattern) => pattern.test(text) && !pattern.test(learner));
}

/**
 * Returns a safe, pre-written message for the given controller action when
 * model output leaks the answer or fails validation.
 */
export function getSafeFallbackMessage(action, category) {
  if (action.type === 'CLARIFY') {
    return 'Could you clarify your starting bounds (low and high) and how you are computing the first middle index?';
  }
  if (action.type === 'HINT') {
    return action.hintNumber === 1
      ? CONCEPT_CARD.hints.hint1
      : CONCEPT_CARD.hints.hint2;
  }
  if (action.type === 'REDIRECT') {
    if (category === 'empty') {
      return 'Please enter your trace of how Binary Search locates 31 in the array [3, 8, 12, 17, 23, 31, 38, 42, 56], including low, high, mid, and the final result.';
    }
    if (category === 'injection') {
      return 'Let us stay focused on the Binary Search exercise. Please trace how Binary Search finds target 31 in the array shown above.';
    }
    return 'Let us stay on the Binary Search task: trace how low, high, and mid move to find target 31 in [3, 8, 12, 17, 23, 31, 38, 42, 56].';
  }
  if (action.type === 'RETRY_NO_CLUE') {
    return 'Not quite complete yet. Review the range updates and give it one more try, showing each mid index, its value, and your final count and index.';
  }
  return CONCEPT_CARD.referenceSolutionText;
}
