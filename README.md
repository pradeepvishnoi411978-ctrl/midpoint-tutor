# MidPoint — Teach, Don't Tell

An AI Socratic tutor for **one fixed lesson: Binary Search**. Learners explain how Binary Search locates target `31` in `[3, 8, 12, 17, 23, 31, 38, 42, 56]` and receive targeted Socratic hints rather than immediate spoilers.

**Live URL:** `<https://your-deployment-url.vercel.app>` (placeholder)

## Stack
- **Frontend:** Plain HTML, CSS, and vanilla ESM JavaScript in `/public` (no frameworks)
- **Backend:** Node.js ESM serverless functions in `/api` (Vercel format)
- **LLM:** Google Gemini REST API (`fetch`, server-side only)
- **Tests:** Built-in `node:test` and `node:assert/strict` (no database, no paid services)

## Setup
1. Install Node.js 20+ (tested on Node 22).
2. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
3. Fill in the environment variables in `.env`:
   - `GEMINI_API_KEY`: Your Google Gemini API key
   - `GEMINI_MODEL`: Gemini model name (e.g. `gemini-3.8-flash`)
   - `SESSION_SECRET`: A random secret string (e.g. 64-char hex) for HMAC-SHA256 state signing
4. Run locally with Vercel CLI:
   ```bash
   npm run dev
   ```

## Interaction Flow
1. `/api/start` issues a fresh HMAC-signed session token (`turn: 0`, `hintsGiven: 0`, `clarificationUsed: false`, `status: "active"`).
2. The learner reads the always-visible array `[3, 8, 12, 17, 23, 31, 38, 42, 56]` (indices `0–8`, target `31` highlighted) and submits their trace or clicks **Show Solution**.
3. `/api/turn` processes the submission (up to 3 turns) and returns the tutor's message, updated signed state, progress chips, and a final summary card when the run ends.
4. **Start New Run** calls `/api/start` to reset all counters and transcript state.

## AI Architecture (`assess -> controller -> write -> guard`)
1. **Assess (`/lib/prompts.js`, `/lib/llm.js`):** Evaluates the learner's message against `/lib/conceptCard.js` (the single source of truth) and returns strict JSON `{ category, checkpointsMet, misconception, missingParts }`. Empty messages skip the model call; clicking **Show Solution** skips the assessor.
2. **Controller (`/lib/controller.js`):** Pure deterministic function `decide({ turn, hintsGiven, clarificationUsed, category })` that selects `SUMMARY`, `REVEAL`, `REDIRECT`, `CLARIFY`, `HINT(n)`, or `RETRY_NO_CLUE`.
3. **Write (`/lib/prompts.js`, `/lib/llm.js`):** Generates ONLY the controller-selected response as strict JSON `{ message, summaryReason, nextStep }`. Understanding labels (`Demonstrated Understanding`, `Developing`, `Getting Started`) are computed deterministically in `/lib/label.js`.
4. **Guard (`/lib/guard.js`):** Checks `CLARIFY`, `HINT`, `REDIRECT`, and `RETRY_NO_CLUE` messages for answer leaks (such as `index 5`, `4, 6, 5`, or `3 middle elements`). If a leak is detected, the writer regenerates once and otherwise falls back to a safe pre-written message.

## Prompt Structure
- **Assessor prompt:** Supplies the Concept Card, conversation history, and untrusted learner input wrapped in `<learner_message>` tags.
- **Writer prompt:** Receives the Concept Card, conversation history, controller action, misconception, missing parts, and code-computed label.

## Code-Enforced Limits & Injection Resistance
- **State integrity:** Session state is signed with HMAC-SHA256 and verified with `crypto.timingSafeEqual` in `/lib/state.js`; tampered tokens and calls after `status === "ended"` are rejected with HTTP 400.
- **Hard caps:** Max 3 turns per run, max 2 hints (or max 1 hint if a turn-1 clarification was used), 1000-character message cap, and per-IP rate limiting in `/lib/rateLimit.js`.
- **Injection resistance:** Learner input is isolated in `<learner_message>` tags and explicitly marked as untrusted data. Role-change or instruction-override attempts are classified as `injection` and redirected without revealing prompts or solutions.
- **Mixed requests & other arrays:** Requests that ask for both a hint and the final answer (e.g., *"Give me another hint and the final answer together"*) receive a hint only, never a reveal. Questions about other arrays or targets (e.g., `[2, 5, 9, 14, 18, 21, 27]` or `[]`) are redirected back to the fixed practice array `[3, 8, 12, 17, 23, 31, 38, 42, 56]` and target `31`, consuming a turn without counting as a hint.
- **Fallback mode:** If Gemini fails after one retry, `/lib/fallback.js` provides a clearly labelled **Basic mode (AI unavailable)** using deterministic numeric checks and canned hints.

## Testing
Run the full `node:test` suite (mocked LLM provider):
```bash
npm test
```

## Known Limitations
- In-memory per-IP rate limiting resets across cold serverless instances.
- Basic fallback mode uses keyword/numeric heuristics rather than semantic grading when the AI provider is unavailable.
