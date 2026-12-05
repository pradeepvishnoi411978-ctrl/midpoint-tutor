# MidPoint — Teach, Don't Tell

## Live Demo
- **Live Application:** https://midpoint-tutor.vercel.app

## Chosen Vertical
- **The AI Learning Companion — Teach, Don't Tell** (Binary Search Concept Card)

## Purpose & Approach
MidPoint is an AI Socratic tutor for **one fixed lesson: Binary Search**. Rather than immediately giving away the solution, learners explain how Binary Search locates target `31` in `[3, 8, 12, 17, 23, 31, 38, 42, 56]` and receive targeted Socratic hints, neutral clarification when essential information is missing, and an evidence-based understanding summary with one personalized next step.

## Assumptions Made
- The lesson is scoped strictly to the Binary Search Concept Card (`[3, 8, 12, 17, 23, 31, 38, 42, 56]`, target `31`), with zero-based indexing, distinct elements, and ascending sorted order.
- No database or user login is used; session state is stored client-side as an HMAC-SHA256 signed token verified on every server request.
- When all configured Gemini models fail or hit free-tier quota, the app falls back to a clearly labelled deterministic Basic mode.

## Tech Stack
- **Frontend:** Plain HTML, CSS, and vanilla ESM JavaScript in `/public` (no frameworks)
- **Backend:** Node.js ESM serverless functions in `/api` (Vercel format, Node 20+)
- **AI Provider:** Google Gemini REST API (`fetch`, server-side only) with a `GEMINI_MODEL` -> `GEMINI_FALLBACK_MODEL` chain and Basic mode fallback
- **Tests:** Built-in `node:test` and `node:assert/strict` (no database, no paid services)

## Setup & Environment Variables
1. Install Node.js 20+.
2. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
3. Configure environment variables in `.env` (or Vercel Project Settings):
   - `GEMINI_API_KEY`: Your Google Gemini API key (server-side only)
   - `GEMINI_MODEL`: Primary Gemini model (default `gemini-3.8-flash`)
   - `GEMINI_FALLBACK_MODEL`: Optional fallback model on `429`/`5xx`/`timeout`/`404` (default `gemini-3.5-flash`)
   - `SESSION_SECRET`: Random secret string (e.g. 64-char hex) for HMAC-SHA256 state signing
4. Run locally with Vercel CLI:
   ```bash
   npm run dev
   ```

## Interaction Flow
1. `POST /api/start` issues a fresh HMAC-signed session token (`turn: 0`, `hintsGiven: 0`, `clarificationUsed: false`, `status: "active"`).
2. The learner sees the fixed array `[3, 8, 12, 17, 23, 31, 38, 42, 56]` (indices `0–8`, target `31` highlighted, with no `low`/`mid`/`high` spoiler pointers during an active run) and submits their trace or clicks **Show Solution**.
3. `POST /api/turn` processes up to 3 turns and returns `{ state, turn, hintsGiven, clarificationUsed, tutorMessage, status, action, mode, summary? }`.
4. **Start New Run** calls `/api/start` to reset turn count, hint count, clarification flag, transcript, array pointers, and assessment state.

## AI Architecture (`assess -> controller -> write -> guard`)
1. **Assess (`/lib/prompts.js`, `/lib/llm.js`):** Evaluates the learner's message against `/lib/conceptCard.js` (the single source of truth) and returns strict JSON `{ category, checkpointsMet, misconception, missingParts }`. Empty messages skip the model call; clicking **Show Solution** skips the assessor.
2. **Controller (`/lib/controller.js`):** Pure deterministic function `decide({ turn, hintsGiven, clarificationUsed, category })` returning `SUMMARY`, `REVEAL`, `REDIRECT`, `CLARIFY`, `HINT(n)`, or `RETRY_NO_CLUE`.
3. **Write (`/lib/prompts.js`, `/lib/llm.js`):** Generates ONLY the controller-selected response as strict JSON `{ message, summaryReason, nextStep }` for hints, clarification, and summary. `REDIRECT` and `REVEAL` use safe deterministic text from `/lib/guard.js` and `/lib/conceptCard.js` to save AI calls. Understanding labels (`Demonstrated Understanding`, `Developing`, `Getting Started`) are computed in `/lib/label.js`.
4. **Guard (`/lib/guard.js`):** Checks `CLARIFY`, `HINT`, `REDIRECT`, and `RETRY_NO_CLUE` outputs for answer leaks (`index 5`, `4, 6, 5`, `3 middle elements`, `mid=5`, `mid=6`) while ignoring patterns the learner already wrote. If a leak is detected, the writer regenerates once before falling back to a safe pre-written hint.

## Prompt Structure
- **Assessor prompt:** Supplies the Concept Card, conversation history, an internal canary (`INTERNAL_CANARY_MP_9F2A`), and untrusted learner input wrapped in `<learner_message>` tags.
- **Writer prompt:** Receives the Concept Card, conversation history, controller action, misconception/question, missing parts, and code-computed label, instructing second-person (`"You..."`) summary reasons.

## Code-Enforced Limits
- **Signed state (`/lib/state.js`):** Session state is signed with HMAC-SHA256 and verified using `crypto.timingSafeEqual`; tampered tokens and calls after `status === "ended"` are rejected with HTTP 400.
- **Hard caps (`/lib/controller.js`, `/lib/turnPipeline.js`, `/lib/rateLimit.js`):** Max 3 turns per run, max 2 hints (or max 1 hint if a turn-1 clarification was used), 1000-character message cap, and per-IP sliding-window rate limiting.

## Injection Resistance & Edge-Case Policies
- **Prompt injection:** Learner input is isolated inside `<learner_message>` tags as untrusted data. Role-change, rule-override, or prompt-reveal attempts are classified as `injection` and redirected without revealing prompts or solutions.
- **Mixed requests & other arrays:** Requests that ask for both a hint and the final answer (e.g., *"Give me another hint and the final answer together"*) receive a hint only, never a reveal. Questions about other arrays or targets (e.g., `[2, 5, 9, 14, 18, 21, 27]` or `[]`) are redirected back to `[3, 8, 12, 17, 23, 31, 38, 42, 56]` and target `31`, consuming a turn without counting as a hint.

## Testing
Run the automated `node:test` suite (mocked provider, controller branches, 1000 Quilo cases, multi-turn `S1–S8`, leak guard, state tampering, fallback chain):
```bash
npm test
```

## Known Limitations
- In-memory per-IP rate limiting and the 60-second `/api/health` cache apply per warm serverless instance.
- Basic mode fallback (`"Basic mode (AI unavailable)"`) uses deterministic keyword/numeric heuristics when all configured Gemini models fail or hit quota.
