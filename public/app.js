const turnChip = document.getElementById('turn-chip');
const hintsChip = document.getElementById('hints-chip');
const modeChip = document.getElementById('mode-chip');
const turnBar = document.getElementById('turn-bar');
const hintsBar = document.getElementById('hints-bar');
const arrayGrid = document.getElementById('array-grid');
const errorBanner = document.getElementById('error-banner');
const transcriptEl = document.getElementById('transcript');
const form = document.getElementById('turn-form');
const inputEl = document.getElementById('learner-input');
const charCountEl = document.getElementById('char-count');
const submitBtn = document.getElementById('submit-btn');
const showSolutionBtn = document.getElementById('show-solution-btn');
const resetTopBtn = document.getElementById('reset-top-btn');
const summaryCard = document.getElementById('summary-card');
const summaryLabel = document.getElementById('summary-label');
const summaryReason = document.getElementById('summary-reason');
const summaryNextStep = document.getElementById('summary-next-step');
const startNewRunBtn = document.getElementById('start-new-run-btn');

let sessionState = null;
let runStatus = 'active';
let isLoading = false;

function setError(message) {
  if (!message) {
    errorBanner.textContent = '';
    errorBanner.classList.add('hidden');
    return;
  }
  errorBanner.textContent = message;
  errorBanner.classList.remove('hidden');
}

function updateControls() {
  const disabled = isLoading || runStatus !== 'active' || !sessionState;
  inputEl.disabled = disabled;
  submitBtn.disabled = disabled;
  showSolutionBtn.disabled = disabled;
  resetTopBtn.disabled = isLoading;
  startNewRunBtn.disabled = isLoading;
  form.setAttribute('aria-busy', String(isLoading));
  submitBtn.textContent = isLoading ? 'Thinking...' : 'Submit';
}

function updateChips({ turn, hintsGiven, mode, fallbackReason }) {
  turnChip.textContent = `Turn ${turn}/3`;
  hintsChip.textContent = `Hints ${hintsGiven}/2`;
  turnBar.style.width = `${Math.min(100, (turn / 3) * 100)}%`;
  hintsBar.style.width = `${Math.min(100, (hintsGiven / 2) * 100)}%`;

  if (mode === 'basic') {
    modeChip.textContent = fallbackReason
      ? `Basic mode (AI unavailable: ${fallbackReason})`
      : 'Basic mode (AI unavailable)';
    modeChip.classList.remove('hidden');
  } else {
    modeChip.textContent = '';
    modeChip.classList.add('hidden');
  }
}

function clearArrayPointers() {
  for (const cell of arrayGrid.querySelectorAll('.cell')) {
    cell.classList.remove('cell-revealed');
    const ptr = cell.querySelector('.cell-pointer');
    if (ptr) {
      ptr.textContent = '';
      ptr.classList.remove('active');
    }
  }
}

function revealArrayPointers() {
  const labels = {
    0: 'low0',
    4: 'mid1',
    5: 'mid3 / found',
    6: 'mid2',
    8: 'high0',
  };
  for (const cell of arrayGrid.querySelectorAll('.cell')) {
    const idx = Number(cell.dataset.index);
    const ptr = cell.querySelector('.cell-pointer');
    if (labels[idx]) {
      cell.classList.add('cell-revealed');
      if (ptr) {
        ptr.textContent = labels[idx];
        ptr.classList.add('active');
      }
    }
  }
}

function clearTranscript() {
  transcriptEl.textContent = '';
  const placeholder = document.createElement('p');
  placeholder.className = 'empty-transcript';
  placeholder.textContent = 'Write your Binary Search trace below to begin. You have up to 3 turns.';
  transcriptEl.appendChild(placeholder);
}

function appendMessage(role, text) {
  const placeholder = transcriptEl.querySelector('.empty-transcript');
  if (placeholder) {
    placeholder.remove();
  }

  const row = document.createElement('div');
  row.className = `message-row ${role === 'learner' ? 'message-row-learner' : 'message-row-tutor'}`;

  const avatar = document.createElement('div');
  avatar.className = `avatar ${role === 'learner' ? 'avatar-learner' : 'avatar-tutor'}`;
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = role === 'learner' ? 'You' : 'AI';

  const wrapper = document.createElement('div');
  wrapper.className = `message ${role === 'learner' ? 'message-learner' : 'message-tutor'}`;

  const roleEl = document.createElement('span');
  roleEl.className = 'message-role';
  roleEl.textContent = role === 'learner' ? 'You' : 'MidPoint Tutor';

  const bodyEl = document.createElement('div');
  bodyEl.textContent = text;

  wrapper.appendChild(roleEl);
  wrapper.appendChild(bodyEl);
  row.appendChild(avatar);
  row.appendChild(wrapper);
  transcriptEl.appendChild(row);
}

function showTypingIndicator() {
  removeTypingIndicator();
  const placeholder = transcriptEl.querySelector('.empty-transcript');
  if (placeholder) {
    placeholder.remove();
  }

  const row = document.createElement('div');
  row.id = 'typing-indicator';
  row.className = 'message-row message-row-tutor';

  const avatar = document.createElement('div');
  avatar.className = 'avatar avatar-tutor';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = 'AI';

  const wrapper = document.createElement('div');
  wrapper.className = 'message message-tutor';
  wrapper.setAttribute('aria-label', 'Tutor is thinking');

  const dots = document.createElement('div');
  dots.className = 'typing-dots';
  for (let i = 0; i < 3; i++) {
    dots.appendChild(document.createElement('span'));
  }

  wrapper.appendChild(dots);
  row.appendChild(avatar);
  row.appendChild(wrapper);
  transcriptEl.appendChild(row);
}

function removeTypingIndicator() {
  const existing = document.getElementById('typing-indicator');
  if (existing) {
    existing.remove();
  }
}

function hideSummary() {
  summaryCard.classList.add('hidden');
  summaryLabel.textContent = '';
  summaryLabel.className = 'label-badge';
  summaryReason.textContent = '';
  summaryNextStep.textContent = '';
}

function showSummary(summary) {
  summaryLabel.textContent = summary.label;
  summaryLabel.className = 'label-badge';
  if (summary.label === 'Demonstrated Understanding') {
    summaryLabel.classList.add('badge-green');
  } else if (summary.label === 'Developing') {
    summaryLabel.classList.add('badge-amber');
  } else {
    summaryLabel.classList.add('badge-blue');
  }
  summaryReason.textContent = summary.reason;
  summaryNextStep.textContent = summary.nextStep;
  summaryCard.classList.remove('hidden');
}

async function startNewRun() {
  isLoading = true;
  setError('');
  updateControls();

  try {
    const res = await fetch('/api/start', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to start a new run.');
    }

    sessionState = data.state;
    runStatus = data.status;
    inputEl.value = '';
    charCountEl.textContent = '0 / 1000';
    updateChips({ turn: data.turn, hintsGiven: data.hintsGiven, mode: 'ai' });
    clearArrayPointers();
    clearTranscript();
    hideSummary();
  } catch (err) {
    setError(err.message || 'Could not connect to the server. Please try again.');
  } finally {
    isLoading = false;
    updateControls();
    if (runStatus === 'active') {
      inputEl.focus();
    }
  }
}

async function submitTurn({ message, action }) {
  if (isLoading || runStatus !== 'active' || !sessionState) {
    return;
  }

  isLoading = true;
  setError('');
  updateControls();

  const learnerDisplay =
    action === 'show_solution'
      ? '[Requested Solution]'
      : message.trim() || '[Empty submission]';

  appendMessage('learner', learnerDisplay);
  showTypingIndicator();

  try {
    const res = await fetch('/api/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: sessionState,
        message,
        action,
      }),
    });

    const data = await res.json();
    removeTypingIndicator();

    if (!res.ok) {
      throw new Error(data.error || 'Something went wrong. Please try again.');
    }

    sessionState = data.state;
    runStatus = data.status;
    updateChips({
      turn: data.turn,
      hintsGiven: data.hintsGiven,
      mode: data.mode,
      fallbackReason: data.fallbackReason,
    });

    appendMessage('tutor', data.tutorMessage);

    inputEl.value = '';
    charCountEl.textContent = '0 / 1000';

    if (data.status === 'ended' && (data.action === 'SUMMARY' || data.action === 'REVEAL') && data.summary) {
      revealArrayPointers();
      showSummary(data.summary);
    }
  } catch (err) {
    removeTypingIndicator();
    setError(err.message || 'Could not submit your response. Please try again.');
  } finally {
    isLoading = false;
    updateControls();
  }
}

inputEl.addEventListener('input', () => {
  charCountEl.textContent = `${inputEl.value.length} / 1000`;
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  submitTurn({ message: inputEl.value, action: 'submit' });
});

showSolutionBtn.addEventListener('click', () => {
  submitTurn({ message: '', action: 'show_solution' });
});

resetTopBtn.addEventListener('click', () => {
  startNewRun();
});

startNewRunBtn.addEventListener('click', () => {
  startNewRun();
});

startNewRun();
