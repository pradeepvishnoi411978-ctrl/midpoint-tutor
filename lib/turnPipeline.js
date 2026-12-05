import { CONCEPT_CARD } from './conceptCard.js';
import { decide, formatAction } from './controller.js';
import { createFallbackProvider } from './fallback.js';
import { containsLeak, getSafeFallbackMessage } from './guard.js';
import { computeLabel } from './label.js';
import { createGeminiProvider } from './llm.js';
import { signState, verifyState } from './state.js';

const MAX_MESSAGE_LENGTH = 1000;
const GUARDED_ACTIONS = new Set(['CLARIFY', 'HINT', 'REDIRECT', 'RETRY_NO_CLUE']);
const EMPTY_CHECKPOINTS = Object.freeze({
  bounds: false,
  mids: false,
  updates: false,
  finalIndex: false,
  count: false,
});

function buildRevealOutcome({ assessment, label, isShowSolutionAction }) {
  const gap =
    Array.isArray(assessment.missingParts) && assessment.missingParts.length > 0
      ? assessment.missingParts[0]
      : 'tracing each step of low, high, and mid';
  const nextStep =
    assessment.checkpointsMet && assessment.checkpointsMet.bounds === false
      ? CONCEPT_CARD.nextStepOptions[1]
      : CONCEPT_CARD.nextStepOptions[0];

  return {
    message: CONCEPT_CARD.referenceSolutionText,
    summaryReason: isShowSolutionAction
      ? `You were assigned "${label}" because you requested the reference solution.`
      : `You were assigned "${label}" because the reference solution was revealed before you completed all trace details (${gap}).`,
    nextStep,
  };
}

/**
 * Runs one full learner turn: verify -> assess -> decide -> write -> guard -> update state.
 */
export async function processTurn({
  stateToken,
  message = '',
  action = 'submit',
  provider = null,
  fallbackProvider = createFallbackProvider(),
  secret,
}) {
  const currentState = verifyState(stateToken, secret);
  if (!currentState) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Invalid or tampered session state. Please start a new run.',
    };
  }

  if (currentState.status !== 'active' || currentState.turn >= 3) {
    return {
      ok: false,
      statusCode: 400,
      error: 'This run has already ended. Please start a new run.',
    };
  }

  const activeProvider = provider ?? createGeminiProvider();
  const cappedMessage = String(message ?? '').slice(0, MAX_MESSAGE_LENGTH);
  const trimmedMessage = cappedMessage.trim();
  const isShowSolutionAction = action === 'show_solution';

  let mode = 'ai';
  let fallbackReason = null;
  let assessment;

  if (isShowSolutionAction) {
    assessment = {
      category: 'show_solution_request',
      checkpointsMet: {
        bounds: false,
        mids: false,
        updates: false,
        finalIndex: false,
        count: false,
      },
      misconception: '',
      missingParts: [],
    };
  } else if (trimmedMessage.length === 0) {
    // Empty message: no model call
    assessment = {
      category: 'empty',
      checkpointsMet: {
        bounds: false,
        mids: false,
        updates: false,
        finalIndex: false,
        count: false,
      },
      misconception: 'No response provided.',
      missingParts: ['full trace'],
    };
  } else {
    try {
      assessment = await activeProvider.assess({
        conceptCard: CONCEPT_CARD,
        history: currentState.history,
        message: trimmedMessage,
      });
    } catch (err) {
      mode = 'basic';
      fallbackReason = err?.reason || 'unknown';
      assessment = await fallbackProvider.assess({
        conceptCard: CONCEPT_CARD,
        history: currentState.history,
        message: trimmedMessage,
      });
    }
  }

  const nextTurn = currentState.turn + 1;
  const controllerAction = decide({
    turn: nextTurn,
    hintsGiven: currentState.hintsGiven,
    clarificationUsed: currentState.clarificationUsed,
    category: assessment.category,
  });

  const newHintsGiven =
    controllerAction.type === 'HINT'
      ? currentState.hintsGiven + 1
      : currentState.hintsGiven;
  const newClarificationUsed =
    controllerAction.type === 'CLARIFY'
      ? true
      : currentState.clarificationUsed;

  const isEnded =
    controllerAction.type === 'SUMMARY' || controllerAction.type === 'REVEAL';
  const solutionRevealed = controllerAction.type === 'REVEAL';
  const label = isEnded
    ? computeLabel({ hintsGiven: newHintsGiven, solutionRevealed })
    : null;

  const writerInput = {
    conceptCard: CONCEPT_CARD,
    action: controllerAction,
    category: assessment.category,
    misconception: assessment.misconception,
    missingParts: assessment.missingParts,
    checkpointsMet: assessment.checkpointsMet,
    label,
    history: currentState.history,
  };

  let writerResult;
  if (controllerAction.type === 'REDIRECT') {
    writerResult = {
      message: getSafeFallbackMessage(controllerAction, assessment.category),
      summaryReason: '',
      nextStep: '',
    };
  } else if (controllerAction.type === 'REVEAL') {
    writerResult = buildRevealOutcome({ assessment, label, isShowSolutionAction });
  } else if (mode === 'basic') {
    writerResult = await fallbackProvider.write(writerInput);
  } else {
    try {
      writerResult = await activeProvider.write(writerInput);
    } catch (err) {
      mode = 'basic';
      fallbackReason = fallbackReason || err?.reason || 'unknown';
      writerResult = await fallbackProvider.write(writerInput);
    }
  }

  let tutorMessage = writerResult.message;
  let summaryReason = writerResult.summaryReason;
  let nextStep = writerResult.nextStep;

  // Leak guard for non-terminal / non-reveal actions
  if (GUARDED_ACTIONS.has(controllerAction.type) && containsLeak(tutorMessage, trimmedMessage)) {
    if (mode === 'ai') {
      try {
        const regen = await activeProvider.write({
          ...writerInput,
          misconception: `${writerInput.misconception} (IMPORTANT: Do NOT mention index 5, mid=5, mid=6, 4, 6, 5, or 3 middle elements.)`.trim(),
        });
        tutorMessage = containsLeak(regen.message, trimmedMessage)
          ? getSafeFallbackMessage(controllerAction, assessment.category)
          : regen.message;
      } catch {
        tutorMessage = getSafeFallbackMessage(controllerAction, assessment.category);
      }
    } else {
      tutorMessage = getSafeFallbackMessage(controllerAction, assessment.category);
    }
  }

  if (isEnded) {
    if (!summaryReason) {
      summaryReason = solutionRevealed
        ? `Assigned "${label}" because the reference solution was revealed.`
        : `Assigned "${label}" based on your trace of Binary Search.`;
    }
    if (!nextStep) {
      nextStep = CONCEPT_CARD.nextStepOptions[0];
    }
  }

  const learnerEntryText = isShowSolutionAction
    ? '[Requested Solution]'
    : trimmedMessage || '[Empty submission]';

  const nextState = {
    turn: nextTurn,
    hintsGiven: newHintsGiven,
    clarificationUsed: newClarificationUsed,
    status: isEnded ? 'ended' : 'active',
    history: [
      ...currentState.history,
      { role: 'learner', text: learnerEntryText },
      { role: 'tutor', text: tutorMessage },
    ],
  };

  const nextStateToken = signState(nextState, secret);

  return {
    ok: true,
    statusCode: 200,
    data: {
      state: nextStateToken,
      turn: nextTurn,
      hintsGiven: newHintsGiven,
      clarificationUsed: newClarificationUsed,
      tutorMessage,
      status: nextState.status,
      action: formatAction(controllerAction),
      mode,
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(isEnded
        ? {
            summary: {
              label,
              reason: summaryReason,
              nextStep,
            },
          }
        : {}),
    },
  };
}
