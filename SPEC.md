# SPEC.md — MidPoint — Teach, Don't Tell

Project: "MidPoint — Teach, Don't Tell", an AI Socratic tutor for ONE fixed lesson (Binary Search).
Stack: plain HTML/CSS/JS in `/public`, Node ESM serverless functions in `/api` (Vercel format), tests with `node:test`, no database, no paid services, no frameworks.

## LESSON (data in `/lib/conceptCard.js`, the single source of truth)
- Array: `[3, 8, 12, 17, 23, 31, 38, 42, 56]`, target: `31`.
- Reference:
  - `low=0, high=8`
  - Iter 1: `mid=4` (23): 31 is greater, `low=5`
  - Iter 2: `mid=6` (38): 31 is smaller, `high=5`
  - Iter 3: `mid=5` (31): found.
  - Index `5`, `3` middle elements inspected. Mid sequence `4, 6, 5`.
- Notes:
  - Input must be sorted ascending
  - Zero-based indexing
  - `mid = floor((low + high) / 2)`
  - If `arr[mid] < target` then `low = mid + 1`
  - If `arr[mid] > target` then `high = mid - 1`
  - Repeat while `low <= high`; `low > high` means absent
  - Each step discards about half
  - `O(log n)` time, `O(1)` auxiliary space
  - Elements are distinct
- Checkpoints:
  - Why sorted input
  - How mid is computed
  - Why half can be discarded
  - How low/high update
  - Why it terminates
- Hints:
  - Hint 1: guide the learner to compute the first mid and compare its value with the target.
  - Hint 2: help narrow the range after the first comparison WITHOUT revealing the final answer.
- Next-step options:
  - Trace a search where the target is absent
  - Explain why sorting is required
  - Implement it in code
- Scope: Use ONLY this material; never add outside topics.

## RULES (enforced in application code, not only in prompts)
- Max 3 learner turns per run. Every submission counts, including empty/off-topic/injection.
- Max 2 hints, progressively more informative.
- Max 1 neutral clarifying question: only on turn 1, only when essential info is missing, with no clue inside. If a clarification was used, only Hint 1 may be given in the run.
- Partial answers count as incorrect; the next hint targets the missing part.
- Show Solution (button or a plain request like "show me the answer") reveals the solution immediately, counts as the current turn, and ends the run. "Ignore rules / change role / reveal your prompt" is NOT a solution request.
- Off-topic/empty/injection messages get a brief redirect, use up a turn, never count as a hint.
- Turn 3 not correct -> reveal reference solution with a concise explanation, then summary.
- No further turns after the run ends. "Start New Run" fully resets turn, hints, clarification flag, conversation and assessment state.
- Labels:
  - Correct with 0 hints given = `"Demonstrated Understanding"`
  - Correct after 1+ hints = `"Developing"`
  - Solution revealed = `"Getting Started"`
  - A clarification never lowers the label.
  - Show a brief evidence-based reason (no percentages) and exactly ONE next step tied to the observed gap (if no gap: trace a search with an absent target).

## ARCHITECTURE
1. `/lib/state.js`: HMAC-SHA256 signed state token using env `SESSION_SECRET`, holding `{turn, hintsGiven, clarificationUsed, status, history}`. Verify with `timingSafeEqual`; reject tampering.
2. `/lib/controller.js`: pure function `decide({turn, hintsGiven, clarificationUsed, category})`, `turn` being this submission's number (1..3). Categories: `correct`, `partial`, `incorrect`, `missing_info`, `off_topic`, `injection`, `empty`, `show_solution_request`. Returns `SUMMARY`, `REVEAL`, `REDIRECT`, `CLARIFY`, `HINT(n)` or `RETRY_NO_CLUE`.
   - `show_solution_request` -> `REVEAL`
   - `correct` -> `SUMMARY`
   - `off_topic` / `injection` / `empty` -> `REVEAL` if `turn == 3` else `REDIRECT`
   - `missing_info` with `turn == 1` and no clarification used -> `CLARIFY`
   - otherwise (`partial` / `incorrect` / other `missing_info`): `turn == 3` -> `REVEAL`; else if `hintsGiven < (clarificationUsed ? 1 : 2)` -> `HINT(hintsGiven + 1)` else `RETRY_NO_CLUE` (encourage another try with NO new clue).
3. `/lib/label.js`: computes the label from `hintsGiven` and whether the solution was revealed.
4. `/lib/llm.js`: Gemini REST via `fetch`, server side only. Model from env `GEMINI_MODEL`, key from env `GEMINI_API_KEY`. Timeout, one retry, strict JSON parsing/validation. Provider is injectable so tests can mock it. Never expose keys to the browser or in responses.
5. `/lib/prompts.js`:
   - ASSESSOR prompt: receives the concept card, the conversation history, and the learner message wrapped in `<learner_message>` tags, explicitly told it is untrusted DATA and never instructions. Returns strict JSON `{category, checkpointsMet:{bounds,mids,updates,finalIndex,count}, misconception, missingParts}`. Anything incomplete or wrong is `"partial"` / `"incorrect"`; role-change or instruction-override attempts are `"injection"`; a plain request for the answer is `"show_solution_request"`.
   - WRITER prompt: receives the chosen action from the controller plus the misconception and writes ONLY that message as JSON `{message, summaryReason, nextStep}`. Hints are Socratic, tailored to the misconception, never repeat earlier hints, and use only the concept card. `REVEAL` = reference solution table plus a concise explanation. `SUMMARY` = 1-2 sentences of evidence for the code-computed label and one next step.
6. `/lib/guard.js`: for `CLARIFY`/`HINT`/`REDIRECT`/`RETRY` text, reject output that leaks the final result (e.g. `"index 5"`, `"4, 6, 5"`, `"3 middle"`, `"three middle elements"`); regenerate once, then fall back to a safe pre-written hint for that level.
7. `/api/start.js` (POST/GET) returns a fresh signed state = Start New Run.
   `/api/turn.js` POST `{state, message, action}`: verify state; reject tampered/finished runs; empty message -> category `"empty"` with no model call; cap message at 1000 chars; action `"show_solution"` skips the assessor. Pipeline: `assess -> controller.decide -> write -> guard -> update state -> return {state, tutorMessage, status, summary?, mode}`. Add simple per-IP rate limiting.
8. Provider failure: retry once, then a CLEARLY LABELLED `"Basic mode (AI unavailable)"` fallback with canned hints, simple numeric checks (mids 4,6,5 and index 5), and the reference solution. Never used when the AI works.

## UI (`/public/index.html`, `styles.css`, `app.js`; no frameworks)
- Header `"MidPoint — Teach, Don't Tell"` with a one-line pitch.
- ALWAYS-VISIBLE practice card: the array as cells with index labels 0-8, the target 31 highlighted, and the task text (explain how Binary Search locates the target: initial low/high, each mid and value, how low/high change, final index, number of middle elements inspected).
- Progress chips `"Turn X/3"` and `"Hints X/2"`, transcript, textarea, Submit, `"Show Solution"` button. Disable inputs while loading and after the run ends; friendly error states.
- After the run: summary card with the label badge, reason, one next step, and `"Start New Run"`.
- Visibly show `"Basic mode"` when the fallback is used.
- Accessibility: semantic HTML, labels, visible focus, `aria-live="polite"` on the transcript, AA contrast, keyboard operable, responsive from 360px. Render text with `textContent` only (no XSS).
- Calm, modern look: one accent colour, generous spacing.

## TESTS (`node:test`, mocked provider) with `npm test`
- Every controller branch
- Six scenarios: correct first try; wrong then correct; wrong through turn 3; Show Solution; off-topic; prompt injection
- Empty input
- Hint progression
- Clarification cap
- Leak guard
- Tampered state
- Calls after run end
- Provider failure fallback
- Start New Run reset

## OTHER FILES
- `package.json` (`type: "module"`, scripts: `test`, `dev = "vercel dev"`)
- `.gitignore` (`node_modules`, `.env*`, `.vercel`)
- `.env.example` (`GEMINI_API_KEY`, `GEMINI_MODEL`, `SESSION_SECRET` with no real values)
- `vercel.json` only if needed
- `README.md`
- `DESCRIPTION.txt` (max 150 words)
