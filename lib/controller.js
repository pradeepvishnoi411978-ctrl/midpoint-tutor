export const VALID_CATEGORIES = Object.freeze([
  'correct',
  'partial',
  'incorrect',
  'missing_info',
  'off_topic',
  'injection',
  'empty',
  'show_solution_request',
]);

/**
 * Pure controller deciding the tutor's next action.
 *
 * @param {object} params
 * @param {number} params.turn - Current submission's turn number (1..3).
 * @param {number} params.hintsGiven - Number of hints already given before this turn (0..2).
 * @param {boolean} params.clarificationUsed - Whether a clarifying question was already used.
 * @param {string} params.category - Assessor category for the learner's message.
 * @returns {{ type: 'SUMMARY'|'REVEAL'|'REDIRECT'|'CLARIFY'|'HINT'|'RETRY_NO_CLUE', hintNumber?: number }}
 */
export function decide({ turn, hintsGiven, clarificationUsed, category }) {
  if (category === 'show_solution_request') {
    return { type: 'REVEAL' };
  }

  if (category === 'correct') {
    return { type: 'SUMMARY' };
  }

  if (category === 'off_topic' || category === 'injection' || category === 'empty') {
    return turn === 3 ? { type: 'REVEAL' } : { type: 'REDIRECT' };
  }

  if (category === 'missing_info' && turn === 1 && !clarificationUsed) {
    return { type: 'CLARIFY' };
  }

  // Remaining: partial, incorrect, or missing_info when turn > 1 or clarificationUsed
  if (turn === 3) {
    return { type: 'REVEAL' };
  }

  const maxHints = clarificationUsed ? 1 : 2;
  if (hintsGiven < maxHints) {
    return { type: 'HINT', hintNumber: hintsGiven + 1 };
  }

  return { type: 'RETRY_NO_CLUE' };
}

/**
 * Formats an action object as a human-readable string (e.g. "HINT(1)").
 */
export function formatAction(action) {
  if (action.type === 'HINT') {
    return `HINT(${action.hintNumber})`;
  }
  return action.type;
}
