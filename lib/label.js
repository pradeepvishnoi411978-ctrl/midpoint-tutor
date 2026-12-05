/**
 * Computes the understanding label from hintsGiven and whether the solution was revealed.
 * A clarification never lowers the label.
 *
 * @param {object} params
 * @param {number} params.hintsGiven
 * @param {boolean} params.solutionRevealed
 * @returns {'Demonstrated Understanding'|'Developing'|'Getting Started'}
 */
export function computeLabel({ hintsGiven, solutionRevealed }) {
  if (solutionRevealed) {
    return 'Getting Started';
  }
  if (hintsGiven === 0) {
    return 'Demonstrated Understanding';
  }
  return 'Developing';
}
