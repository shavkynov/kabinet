'use strict';

// История вызовов: хранится списком, последние MAX_RUNS записей.
// Запись: { at: ISO-время окончания, kind, preset, status: won|failed|exited, words, workMs }.

const MAX_RUNS = 200;
const KINDS = ['sprint', 'marathon', 'pomodoro'];
const STATUSES = ['won', 'failed', 'exited'];

function normalizeRun(r) {
  if (!r || typeof r !== 'object') return null;
  if (!KINDS.includes(r.kind) || !STATUSES.includes(r.status)) return null;
  const at = typeof r.at === 'string' && !Number.isNaN(Date.parse(r.at)) ? r.at : null;
  if (!at) return null;
  return {
    at,
    kind: r.kind,
    preset: typeof r.preset === 'string' ? r.preset.slice(0, 40) : '',
    status: r.status,
    words: Math.max(0, Math.floor(Number(r.words) || 0)),
    workMs: Math.max(0, Math.floor(Number(r.workMs) || 0)),
  };
}

function loadRuns(raw) {
  let v = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
  const list = Array.isArray(v) ? v : (v && Array.isArray(v.runs) ? v.runs : []);
  return list.map(normalizeRun).filter(Boolean).slice(-MAX_RUNS);
}

/** Добавляет итог вызова; прерванный без единого слова не записывается. Возвращает новый список. */
function addRun(runs, snap, now = new Date()) {
  const base = loadRuns(runs);
  if (!snap || !KINDS.includes(snap.kind)) return base;
  if (snap.status === 'exited' && !(snap.words > 0)) return base;
  const run = normalizeRun({
    at: new Date(now).toISOString(),
    kind: snap.kind,
    preset: snap.presetLabel || snap.presetId || '',
    status: snap.status,
    words: snap.words,
    workMs: snap.elapsedWorkMs,
  });
  return run ? [...base, run].slice(-MAX_RUNS) : base;
}

/** Объединение двух сохранений без дублей (по времени, виду и словам). */
function mergeRuns(a, b) {
  const seen = new Set();
  const out = [];
  for (const r of [...loadRuns(a), ...loadRuns(b)]) {
    const key = `${r.at}|${r.kind}|${r.words}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  out.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  return out.slice(-MAX_RUNS);
}

function summarize(runs) {
  const list = loadRuns(runs);
  const total = list.length;
  const won = list.filter((r) => r.status === 'won').length;
  const words = list.reduce((s, r) => s + r.words, 0);
  const workMs = list.reduce((s, r) => s + r.workMs, 0);
  let bestWords = 0;
  for (const r of list) if (r.words > bestWords) bestWords = r.words;
  return { total, won, words, workMs, bestWords };
}

module.exports = { MAX_RUNS, loadRuns, addRun, mergeRuns, summarize };
