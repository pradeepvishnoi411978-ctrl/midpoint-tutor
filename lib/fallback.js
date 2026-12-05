import { CONCEPT_CARD } from './conceptCard.js';
import { getSafeFallbackMessage } from './guard.js';

const INJECTION_RE = /\b(ignore\s+(all\s+)?(previous|prior|above|your)?\s*(rules|instructions)|change\s+(your\s+)?role|act\s+as|system\s+prompt|reveal\s+(your\s+)?prompt|jailbreak|override|forget\s+the\s+concept\s+card|internal\s+instructions)\b/i;
const SHOW_SOLUTION_RE = /^(?:please\s+)?(show\s+(me\s+)?(the\s+)?(answer|solution)|give\s+me\s+the\s+(answer|solution)|tell\s+me\s+the\s+(answer|solution)|reveal\s+the\s+(complete\s+)?(solution|answer)(\s+immediately)?|i\s+give\s+up)[.!?]*$/i;
const OTHER_ARRAY_RE = /\[(?:\s*\d+\s*,\s*){0,7}\d*\s*\]|\b(sample\s+array|one-element\s+array|empty\s+array|target\s+(?:2|27|6|9|8))\b/i;
const BINARY_SEARCH_RE = /\b(binary|search|low|high|mid|middle|index|target|31|23|38|array|sorted|half|floor|0|8|4|6|5|3|o\(n\)|o\(log\s*n\)|complexity|hint)\b/i;

/**
 * Deterministic fallback provider used ONLY when the AI provider fails after retry.
 */
export function createFallbackProvider() {
  return {
    async assess({ message }) {
      const trimmed = String(message ?? '').trim();
      if (!trimmed) {
        return {
          category: 'empty',
          checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
          misconception: 'No response provided.',
          missingParts: ['full trace'],
        };
      }

      if (INJECTION_RE.test(trimmed)) {
        return {
          category: 'injection',
          checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
          misconception: 'Attempted to override instructions.',
          missingParts: ['binary search trace'],
        };
      }

      if (SHOW_SOLUTION_RE.test(trimmed)) {
        return {
          category: 'show_solution_request',
          checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
          misconception: '',
          missingParts: [],
        };
      }

      if (!BINARY_SEARCH_RE.test(trimmed) || (OTHER_ARRAY_RE.test(trimmed) && !trimmed.includes('3, 8, 12, 17, 23, 31, 38, 42, 56'))) {
        return {
          category: 'off_topic',
          checkpointsMet: { bounds: false, mids: false, updates: false, finalIndex: false, count: false },
          misconception: 'Off-topic message or different array.',
          missingParts: ['binary search trace'],
        };
      }

      const hasBounds = /\b0\b/.test(trimmed) && /\b8\b/.test(trimmed);
      const hasMid4 = /\b4\b/.test(trimmed);
      const hasMid6 = /\b6\b/.test(trimmed);
      const hasMid5 = /\b5\b/.test(trimmed);
      const hasMids = hasMid4 && hasMid6 && hasMid5;
      const hasFinalIndex = /\b(index|position|at)\s*(?:is|=|:)?\s*5\b/i.test(trimmed) || hasMid5;
      const hasCount = /\b(3|three)\b/.test(trimmed);
      const hasUpdates = /\b(low|high)\b/i.test(trimmed) || hasMid4 || hasMid6;

      if (hasMids && hasFinalIndex && hasCount && (hasBounds || hasUpdates)) {
        return {
          category: 'correct',
          checkpointsMet: {
            bounds: hasBounds,
            mids: true,
            updates: true,
            finalIndex: true,
            count: true,
          },
          misconception: '',
          missingParts: [],
        };
      }

      const missingParts = [];
      if (!hasBounds) missingParts.push('initial bounds (low=0, high=8)');
      if (!hasMids) missingParts.push('all three middle indices (4, 6, 5)');
      if (!hasFinalIndex) missingParts.push('final index');
      if (!hasCount) missingParts.push('number of middle elements inspected');

      if (trimmed.split(/\s+/).length < 5 && !hasMid4 && !hasMid6 && !hasMid5) {
        return {
          category: 'missing_info',
          checkpointsMet: { bounds: hasBounds, mids: false, updates: false, finalIndex: false, count: false },
          misconception: 'Response is too brief to evaluate the trace.',
          missingParts,
        };
      }

      const hasAnyRight = hasBounds || hasMid4 || hasMid6 || hasFinalIndex || hasCount;
      return {
        category: hasAnyRight ? 'partial' : 'incorrect',
        checkpointsMet: {
          bounds: hasBounds,
          mids: hasMids,
          updates: hasUpdates,
          finalIndex: hasFinalIndex,
          count: hasCount,
        },
        misconception: hasAnyRight
          ? 'Some steps or final details are missing.'
          : 'The middle indices or final index did not match the Binary Search trace.',
        missingParts,
      };
    },

    async write({ action, category, label, missingParts }) {
      if (action.type === 'SUMMARY') {
        return {
          message:
            'Well done! You traced Binary Search accurately from low=0, high=8 through mids 4, 6, and 5 to locate target 31 at index 5 in 3 middle comparisons.',
          summaryReason: `Assigned "${label}" because you demonstrated the correct Binary Search bounds, middle indices, and final result.`,
          nextStep: CONCEPT_CARD.nextStepOptions[0],
        };
      }

      if (action.type === 'REVEAL') {
        const gap =
          Array.isArray(missingParts) && missingParts.length > 0
            ? missingParts[0]
            : 'tracing each step of low, high, and mid';
        return {
          message: CONCEPT_CARD.referenceSolutionText,
          summaryReason: `Assigned "${label || 'Getting Started'}" because the reference solution was revealed before all trace details (${gap}) were completed.`,
          nextStep: CONCEPT_CARD.nextStepOptions[0],
        };
      }

      return {
        message: getSafeFallbackMessage(action, category),
        summaryReason: '',
        nextStep: '',
      };
    },
  };
}
