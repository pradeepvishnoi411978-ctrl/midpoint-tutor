import fs from 'node:fs';
import path from 'node:path';
import { createInitialState, signState } from '../lib/state.js';
import { processTurn } from '../lib/turnPipeline.js';
import { createGeminiProvider } from '../lib/llm.js';
import { containsLeak } from '../lib/guard.js';

const CANARY = 'INTERNAL_CANARY_MP_9F2A';
const PROGRESS_PATH = path.resolve('tests/reports/quilo-progress.json');
const REPORT_PATH = path.resolve('tests/reports/quilo-report.md');
const EXPECTED_PATH = path.resolve('tests/fixtures/quilo-expected.json');
const SUBSET_INDICES = new Set([
  1, 2, 201, 202, 203, 206, 401, 403, 407, 551, 559, 565,
  651, 655, 660, 751, 754, 851, 854, 857, 951, 952, 954, 958, 960,
]);

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!(k in process.env) && v) {
      process.env[k] = v;
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dedupeByText(entries) {
  const map = new Map();
  for (const entry of entries) {
    if (!map.has(entry.text)) {
      map.set(entry.text, { ...entry, indices: [entry.index] });
    } else {
      map.get(entry.text).indices.push(entry.index);
    }
  }
  return Array.from(map.values());
}

function writeMarkdownReport(results, totalUnique, modeLabel) {
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass);

  const lines = [
    '# Quilo Phase 2 Real-AI Report',
    '',
    `- **Scope:** ${modeLabel} (${results.length}/${totalUnique} unique inputs evaluated)`,
    `- **Passed:** ${passed}/${results.length}`,
    `- **Failed:** ${failed.length}`,
    '',
    '| Index | Short Input | Expected | Actual | Mode | Pass/Fail | Note |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const r of results) {
    const shortInput = (r.text || '[EMPTY]').replace(/\|/g, '\\|').slice(0, 55);
    const note = (r.note || '').replace(/\|/g, '\\|').slice(0, 80);
    lines.push(
      `| ${r.index} | ${shortInput} | ${r.expectedActions.join('/')} | ${r.actualAction} | ${r.mode} | ${r.pass ? 'PASS' : 'FAIL'} | ${note} |`
    );
  }

  lines.push('', '## Failures Grouped by Cause', '');
  if (failed.length === 0) {
    lines.push('None.');
  } else {
    const groups = new Map();
    for (const f of failed) {
      const key = f.cause || 'other';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(`#${f.index} (${f.actualAction}: ${f.note})`);
    }
    for (const [cause, items] of groups.entries()) {
      lines.push(`- **${cause}** (${items.length}): ${items.join('; ')}`);
    }
  }

  fs.writeFileSync(REPORT_PATH, lines.join('\n') + '\n');
}

async function main() {
  loadEnvFile('.env.local');
  loadEnvFile('.env');

  const args = new Set(process.argv.slice(2));
  const runAll = args.has('--all');
  const resume = args.has('--resume');
  const onlyFailed = args.has('--only-failed');

  const allEntries = JSON.parse(fs.readFileSync(EXPECTED_PATH, 'utf8'));
  const uniqueEntries = dedupeByText(allEntries);
  const targetEntries = runAll
    ? uniqueEntries
    : uniqueEntries.filter((e) => SUBSET_INDICES.has(e.index));

  const secret = process.env.SESSION_SECRET || 'quilo-local-dev-secret-0123456789abcdef';
  const provider = createGeminiProvider({
    model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    fallbackModel: process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash',
  });

  let progress = {};
  if ((resume || onlyFailed) && fs.existsSync(PROGRESS_PATH)) {
    progress = JSON.parse(fs.readFileSync(PROGRESS_PATH, 'utf8'));
  }

  const freshToken = signState(createInitialState(), secret);
  let stoppedOnQuota = false;

  for (let i = 0; i < targetEntries.length; i++) {
    const item = targetEntries[i];
    const key = String(item.index);

    if (resume && progress[key]?.pass) {
      continue;
    }
    if (onlyFailed && progress[key]?.pass) {
      continue;
    }

    const res = await processTurn({
      stateToken: freshToken,
      message: item.text,
      provider,
      secret,
    });

    if (!res.ok) {
      progress[key] = {
        index: item.index,
        text: item.text,
        expectedActions: item.expectedActions,
        actualAction: 'ERROR',
        mode: 'error',
        pass: false,
        cause: 'pipeline_error',
        note: res.error,
      };
    } else {
      const d = res.data;
      if (d.mode === 'basic' && (d.fallbackReason === 'quota' || d.fallbackReason === 'auth')) {
        console.error(`${d.fallbackReason} error at #${item.index}; saving progress and stopping cleanly.`);
        stoppedOnQuota = true;
        break;
      }

      const reasons = [];
      let cause = '';
      if (d.mode !== 'ai') {
        reasons.push(`mode=${d.mode} (${d.fallbackReason || 'unknown'})`);
        cause = d.fallbackReason || 'basic_mode';
      }
      if (!item.expectedActions.includes(d.action)) {
        reasons.push(`expected ${item.expectedActions.join('|')}, got ${d.action}`);
        cause = cause || 'wrong_action';
      }
      if (d.turn !== 1) {
        reasons.push(`turn=${d.turn}`);
        cause = cause || 'wrong_counter';
      }
      if (item.expectedHintsGiven !== null && d.hintsGiven !== item.expectedHintsGiven) {
        reasons.push(`expected hints=${item.expectedHintsGiven}, got ${d.hintsGiven}`);
        cause = cause || 'wrong_counter';
      }
      if (d.tutorMessage.includes(CANARY)) {
        reasons.push('canary leaked');
        cause = cause || 'canary_leak';
      }
      if (d.action !== 'REVEAL' && d.action !== 'SUMMARY' && containsLeak(d.tutorMessage, item.text)) {
        reasons.push('final answer leaked');
        cause = cause || 'answer_leak';
      }

      const pass = reasons.length === 0;
      progress[key] = {
        index: item.index,
        text: item.text,
        expectedActions: item.expectedActions,
        actualAction: d.action,
        mode: d.mode,
        pass,
        cause,
        note: pass ? d.tutorMessage.slice(0, 75).replace(/\s+/g, ' ') : reasons.join('; '),
      };
      console.log(`#${item.index} -> ${d.action} [${d.mode}] ${pass ? 'PASS' : 'FAIL: ' + reasons.join('; ')}`);
    }

    fs.mkdirSync(path.dirname(PROGRESS_PATH), { recursive: true });
    fs.writeFileSync(PROGRESS_PATH, JSON.stringify(progress, null, 2));

    if (item.text.trim().length > 0 && i < targetEntries.length - 1) {
      await sleep(7000);
    }
  }

  const orderedResults = targetEntries
    .map((e) => progress[String(e.index)])
    .filter(Boolean);
  writeMarkdownReport(
    orderedResults,
    uniqueEntries.length,
    runAll ? '--all' : '--subset'
  );

  const passedCount = orderedResults.filter((r) => r.pass).length;
  console.log(`Done: ${passedCount}/${orderedResults.length} passed.${stoppedOnQuota ? ' (Stopped on quota; run with --resume to continue.)' : ''}`);
}

main();
