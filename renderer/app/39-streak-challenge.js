// ---------- серия дней (стрики) и режим вызова ----------

const STREAK_STORAGE_KEY = 'kabinet.streak';
const STREAK_WEEKDAYS = [
  { wd: 1, label: 'Пн' },
  { wd: 2, label: 'Вт' },
  { wd: 3, label: 'Ср' },
  { wd: 4, label: 'Чт' },
  { wd: 5, label: 'Пт' },
  { wd: 6, label: 'Сб' },
  { wd: 0, label: 'Вс' },
];

let streakCache = null;
let streakHitTimer = null;
const wordTracker = createWordTracker();
let challengeWordTracker = createWordTracker();
let challengeSession = null;
let challengeTimer = null;
let challengePrevFocus = false;
let challengeFinishing = false;
let challengeKind = 'sprint';
const challengePresetByKind = { sprint: '15m', marathon: '30m', pomodoro: '4r' };

function readStreakState() {
  if (streakCache) return streakCache;
  let raw = null;
  try { raw = localStorage.getItem(STREAK_STORAGE_KEY); } catch { /* ignore */ }
  streakCache = loadStreak(raw);
  return streakCache;
}

// Копия данных лежит ещё и файлом в данных приложения (ПК и Android), чтобы очистка хранилища окна не стирала серию.
const kvTimers = new Map();
const kvPending = new Map();

function kvSave(name, value, immediate = false) {
  if (!api || typeof api.kvSet !== 'function') return;
  if (immediate) {
    if (kvTimers.has(name)) { clearTimeout(kvTimers.get(name)); kvTimers.delete(name); }
    kvPending.delete(name);
    try { Promise.resolve(api.kvSet(name, JSON.stringify(value))).catch(() => {}); } catch { /* ignore */ }
    return;
  }
  kvPending.set(name, value);
  if (kvTimers.has(name)) clearTimeout(kvTimers.get(name));
  kvTimers.set(name, setTimeout(() => {
    kvTimers.delete(name);
    const v = kvPending.get(name);
    kvPending.delete(name);
    if (v !== undefined) {
      try { Promise.resolve(api.kvSet(name, JSON.stringify(v))).catch(() => {}); } catch { /* ignore */ }
    }
  }, 1500));
}

function flushKv() {
  for (const [name, tmr] of kvTimers.entries()) clearTimeout(tmr);
  kvTimers.clear();
  for (const [name, value] of kvPending.entries()) {
    try { Promise.resolve(api.kvSet(name, JSON.stringify(value))).catch(() => {}); } catch { /* ignore */ }
  }
  kvPending.clear();
}

function writeStreakState(state, immediate = false) {
  streakCache = state;
  try { localStorage.setItem(STREAK_STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  kvSave('streak', state, immediate);
}

const CHALLENGE_RUNS_KEY = 'kabinet.challenges';
let challengeRunsCache = null;

function readChallengeRuns() {
  if (challengeRunsCache) return challengeRunsCache;
  let raw = null;
  try { raw = localStorage.getItem(CHALLENGE_RUNS_KEY); } catch { /* ignore */ }
  challengeRunsCache = loadRuns(raw);
  return challengeRunsCache;
}

function writeChallengeRuns(list) {
  challengeRunsCache = list;
  try { localStorage.setItem(CHALLENGE_RUNS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
  kvSave('challenges', list, true);
}

/** При запуске: объединяет сохранённое в окне и в файле, чтобы ничего не потерялось ни с одной стороны. */
async function hydrateStreakStorage() {
  if (!api || typeof api.kvGet !== 'function') return;
  try {
    const fileStreak = await api.kvGet('streak');
    const merged = fileStreak ? mergeStates(readStreakState(), loadStreak(fileStreak)) : readStreakState();
    writeStreakState(merged);
    const fileRuns = await api.kvGet('challenges');
    writeChallengeRuns(fileRuns ? mergeRuns(readChallengeRuns(), fileRuns) : readChallengeRuns());
    refreshStreakBadge();
  } catch { /* останется то, что есть в окне */ }
}

function streakDaysForm(k) {
  if (LANG === 'en') return k === 1 ? 'day' : 'days';
  const m10 = k % 10;
  const m100 = k % 100;
  if (m10 === 1 && m100 !== 11) return 'день';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'дня';
  return 'дней';
}

function isChallengeActive() {
  return !!challengeSession;
}

function refreshStreakBadge() {
  const summary = computeStreak(readStreakState());
  const n = (v) => v.toLocaleString(LOCALE);
  const title = t(
    'Серия: {0} {1} · Сегодня {2} из {3} слов',
    n(summary.current),
    streakDaysForm(summary.current),
    n(summary.todayWords),
    n(summary.goal),
  );
  const pop = $('#streakPop');
  const open = !!(pop && !pop.hidden);
  for (const [btnSel, numSel] of [['#barStreak', '#barStreakNum'], ['#startStreak', '#startStreakNum']]) {
    const btn = $(btnSel);
    const num = $(numSel);
    if (!btn || !num) continue;
    num.textContent = n(summary.current);
    btn.classList.toggle('met', summary.metToday);
    btn.title = title;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if (open) renderStreakPop(summary);
}

function renderStreakPop(precomputed) {
  const summary = precomputed || computeStreak(readStreakState());
  const n = (v) => v.toLocaleString(LOCALE);
  const pop = $('#streakPop');
  pop.classList.toggle('met', summary.metToday);
  pop.classList.toggle('alive', summary.current > 0);
  $('#stStreakNum').textContent = n(summary.current);
  $('#stStreakUnit').textContent = streakDaysForm(summary.current);
  $('#stStreakBest').textContent = t('Рекорд: {0}', n(summary.best));
  $('#stTodayText').textContent = t('Сегодня {0} из {1} {2}', n(summary.todayWords), n(summary.goal), wordsForm(summary.goal));
  $('#stTodaySub').textContent = summary.metToday
    ? t('Цель на сегодня выполнена')
    : t('Осталось {0} {1}', n(summary.remaining), wordsForm(summary.remaining));
  const pct = summary.goal > 0 ? Math.min(100, Math.round((summary.todayWords / summary.goal) * 100)) : 0;
  $('#stTodayFill').style.width = `${summary.todayWords > 0 ? Math.max(3, pct) : 0}%`;

  const daysBox = $('#stDays');
  daysBox.textContent = '';
  for (const d of summary.last14) {
    const wrap = document.createElement('div');
    wrap.className = 'st-day-wrap';
    if (d.today) wrap.classList.add('today');
    const cell = document.createElement('div');
    cell.className = 'st-day';
    if (d.met) cell.classList.add('met');
    else if (d.rest) cell.classList.add('rest');
    if (d.today) cell.classList.add('today');
    const restLabel = d.rest ? ` · ${t('выходной')}` : '';
    cell.title = `${d.date}: ${n(d.words)} / ${n(d.goal)}${restLabel}`;
    const bar = document.createElement('i');
    const fillPct = d.goal > 0 ? Math.min(100, Math.round((d.words / d.goal) * 100)) : 0;
    bar.style.height = `${d.words > 0 ? Math.max(14, fillPct) : 0}%`;
    cell.append(bar);
    const lbl = document.createElement('span');
    lbl.className = 'st-dl';
    const short = STREAK_WEEKDAYS.find((x) => x.wd === d.weekday);
    lbl.textContent = short ? t(short.label) : '';
    wrap.append(cell, lbl);
    daysBox.append(wrap);
  }

  document.querySelectorAll('#stGoalPresets button[data-goal]').forEach((b) => {
    const on = Number(b.dataset.goal) === summary.goal;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });

  const inp = $('#stGoalInput');
  if (inp && document.activeElement !== inp) inp.value = String(summary.goal);

  const restBox = $('#stRestDays');
  restBox.textContent = '';
  for (const item of STREAK_WEEKDAYS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'st-wd';
    b.dataset.wd = String(item.wd);
    const on = summary.restDays.includes(item.wd);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.textContent = t(item.label);
    restBox.append(b);
  }
}

function openStreakPop(anchor) {
  if (isChallengeActive()) return;
  if (typeof closeGoalPop === 'function') closeGoalPop();
  if (typeof closeProjPop === 'function') closeProjPop();
  const pop = $('#streakPop');
  renderStreakPop();
  pop.hidden = false;
  const btn = anchor || (project ? $('#barStreak') : $('#startStreak'));
  if (btn) {
    btn.classList.add('on');
    btn.setAttribute('aria-expanded', 'true');
  }
  if (!document.body.classList.contains('m-narrow') && btn) {
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth || 320;
    const h = pop.offsetHeight || 360;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    const above = window.innerHeight - r.top + 8;
    if (r.top >= h + 16) {
      pop.style.top = '';
      pop.style.bottom = `${Math.max(8, above)}px`;
    } else {
      pop.style.bottom = '';
      pop.style.top = `${Math.max(8, Math.min(r.bottom + 8, window.innerHeight - h - 8))}px`;
    }
  } else {
    pop.style.left = '';
    pop.style.top = '';
    pop.style.bottom = '';
  }
}

function closeStreakPop() {
  const pop = $('#streakPop');
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  for (const sel of ['#barStreak', '#startStreak']) {
    const btn = $(sel);
    if (btn) {
      btn.classList.remove('on');
      btn.setAttribute('aria-expanded', 'false');
    }
  }
}

function commitStreakGoalInput() {
  const inp = $('#stGoalInput');
  if (!inp) return;
  const parsed = Number(String(inp.value).replace(/[^\d]/g, ''));
  if (!Number.isFinite(parsed) || parsed <= 0) {
    inp.value = String(readStreakState().goal);
    return;
  }
  const clamped = Math.max(MIN_GOAL, Math.min(MAX_GOAL, Math.round(parsed)));
  const res = setDailyGoal(readStreakState(), clamped, new Date());
  writeStreakState(res.state);
  inp.value = String(res.summary.goal);
  refreshStreakBadge();
}

function onManualEditorInput({ docKey = '', before = 0, after = 0, delta = 0, inserted = false, isNonTyped = false, isHistory = false, fromPane2 = false }) {
  const now = new Date();
  const credit = trackDocDelta(wordTracker, writingDay(now), docKey, before, after, { isNonTyped, isHistory });
  const chCredit = (challengeSession && !challengeFinishing)
    ? trackDocDelta(challengeWordTracker, 'challenge', docKey, before, after, { isNonTyped, isHistory })
    : 0;
  if (isNonTyped || isHistory) return;
  if (credit > 0) {
    const { state, reachedTodayNow } = recordTypedWords(readStreakState(), credit, now);
    writeStreakState(state);
    if (project && (currentKind === 'chapter' || fromPane2)) {
      addToday(credit);
      refreshBar();
    } else {
      refreshStreakBadge();
    }
    if (reachedTodayNow && !isChallengeActive()) {
      if (settings.goalChime) sounds.chime();
      const btn = $('#barStreak');
      if (btn) {
        btn.classList.remove('hit');
        void btn.offsetWidth;
        btn.classList.add('hit');
        clearTimeout(streakHitTimer);
        streakHitTimer = setTimeout(() => btn.classList.remove('hit'), 1200);
      }
      setStatus('ok', t('Дневная цель выполнена!'));
    }
  }
  if (challengeSession && !challengeFinishing) {
    const events = challengeOnInput(challengeSession, { wordDelta: chCredit, inserted }, Date.now());
    handleChallengeEvents(events);
    renderChallengeHud();
    if (events.includes('won') || events.includes('failed')) finishChallenge();
  }
}

function formatChallengeDuration(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return `${h} ${t('ч')} ${rm} ${t('мин')}`;
  }
  if (m > 0 && s > 0) return `${m} ${t('мин')} ${s} ${t('с')}`;
  if (m > 0) return `${m} ${t('мин')}`;
  return `${s} ${t('с')}`;
}

let challengeTab = 'new';

function challengeKindName(kind) {
  const cfg = CHALLENGES[kind];
  return cfg ? t(cfg.name) : kind;
}

function renderChallengeHistory() {
  const n = (v) => v.toLocaleString(LOCALE);
  const runs = readChallengeRuns();
  const sum = summarizeRuns(runs);
  const stats = $('#chHistStats');
  const list = $('#chHistList');
  stats.textContent = '';
  list.textContent = '';
  if (!runs.length) {
    const e = document.createElement('div');
    e.className = 'ch-hempty';
    e.textContent = t('Здесь появятся ваши вызовы. Начните первый на вкладке «Новый вызов».');
    list.append(e);
    return;
  }
  const hours = sum.workMs / 3600000;
  const cells = [
    [n(sum.total), t('вызовов')],
    [n(sum.won), t('выполнено')],
    [n(sum.words), t('слов')],
    [hours >= 1 ? hours.toLocaleString(LOCALE, { maximumFractionDigits: 1 }) : n(Math.round(sum.workMs / 60000)), hours >= 1 ? t('часов') : t('минут')],
  ];
  for (const [v, l] of cells) {
    const c = document.createElement('div');
    c.className = 'ch-hstat';
    const b = document.createElement('b');
    b.textContent = v;
    const sp = document.createElement('span');
    sp.textContent = l;
    c.append(b, sp);
    stats.append(c);
  }
  for (const r of runs.slice(-12).reverse()) {
    const row = document.createElement('div');
    row.className = 'ch-hrow';
    const d = document.createElement('span');
    d.className = 'd';
    d.textContent = new Date(r.at).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
    const what = document.createElement('span');
    what.textContent = `${challengeKindName(r.kind)} · ${t(r.preset)}`;
    const badge = document.createElement('span');
    badge.className = `ch-badge ${r.status}`;
    badge.textContent = r.status === 'won' ? t('выполнен') : r.status === 'failed' ? t('не пройден') : t('прерван');
    what.append(badge);
    const w = document.createElement('span');
    w.className = 'w';
    w.textContent = `${n(r.words)} ${wordsForm(r.words)}`;
    row.append(d, what, w);
    list.append(row);
  }
}

function setChallengeTab(tab) {
  challengeTab = tab === 'hist' ? 'hist' : 'new';
  const isNew = challengeTab === 'new';
  for (const b of document.querySelectorAll('#challengeDialog .ch-tabs button')) {
    const on = b.dataset.tab === challengeTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  $('#chPaneNew').hidden = !isNew;
  $('#chPaneHist').hidden = isNew;
  $('#chStartBtn').hidden = !isNew;
  if (!isNew) renderChallengeHistory();
}

function renderChallengeDialog() {
  const kindsBox = $('#chKindList');
  kindsBox.textContent = '';
  for (const k of CHALLENGE_ORDER) {
    const cfg = CHALLENGES[k];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ch-kind';
    b.dataset.kind = k;
    b.classList.toggle('active', k === challengeKind);
    b.setAttribute('aria-pressed', k === challengeKind ? 'true' : 'false');
    const name = document.createElement('span');
    name.className = 'ch-kind-name';
    name.textContent = t(cfg.name);
    const desc = document.createElement('span');
    desc.className = 'ch-kind-desc';
    desc.textContent = t(cfg.desc);
    b.append(name, desc);
    kindsBox.append(b);
  }

  const cfg = CHALLENGES[challengeKind];
  const presetsBox = $('#chPresetList');
  presetsBox.textContent = '';
  const selectedPresetId = challengePresetByKind[challengeKind] || cfg.defaultPreset;
  for (const p of cfg.presets) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ch-preset secondary small';
    b.dataset.preset = p.id;
    const on = p.id === selectedPresetId;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.textContent = t(p.label);
    presetsBox.append(b);
  }

  const preset = getPreset(challengeKind, selectedPresetId);
  if (challengeKind === 'marathon') {
    $('#chRuleHint').textContent = t('Паузы нет: остановка дольше 60 секунд завершает вызов. Таймер запустится с первой набранной буквы.');
  } else {
    const workMs = challengeKind === 'pomodoro' ? preset.workSec * preset.rounds * 1000 : preset.durationSec * 1000;
    const bankMs = Math.round(workMs * cfg.pauseRatio);
    $('#chRuleHint').textContent = t('Общий запас паузы (шахматные часы): {0}. Таймер запустится с первой набранной буквы.', formatClock(bankMs));
  }

  const hasChapter = !!(project && project.chapters && project.chapters.length > 0);
  $('#chChapterWarn').hidden = hasChapter;
  $('#chStartBtn').disabled = !hasChapter;
}

function openChallengeDialog() {
  if (!project || isChallengeActive()) return;
  closeStreakPop();
  closeSettings();
  if (typeof closeGoalPop === 'function') closeGoalPop();
  if (typeof closeProjPop === 'function') closeProjPop();
  if (typeof closeBoard === 'function') closeBoard();
  renderChallengeDialog();
  setChallengeTab('new');
  const dlg = $('#challengeDialog');
  dlg.returnValue = '';
  dlg.showModal();
}

function handleChallengeEvents(events) {
  if (!events || !events.length) return;
  if (events.includes('pause-expired')) {
    if (settings.goalChime) sounds.chime();
    setStatus('ok', t('Запас паузы исчерпан — таймер продолжил отсчёт'));
  } else if (events.includes('phase-break') || events.includes('phase-work')) {
    if (settings.goalChime) sounds.chime();
  }
}

function layoutChallengeHud() {
  const hud = $('#challengeHud');
  if (!hud || hud.hidden) {
    document.body.classList.remove('ch-top');
    return;
  }
  const mob = document.body.classList.contains('mob');
  const paper = $('#paper');
  const paperW = paper && paper.offsetWidth ? paper.offsetWidth : (settings ? settings.width : 720);
  const sideMargin = (window.innerWidth - paperW) / 2;
  // Для боковых рельсов нужно: 168px рельс + 22px от края + 18px зазор до текста = 208px с каждой стороны
  const topBar = mob || sideMargin < 208;
  const changed = document.body.classList.contains('ch-top') !== topBar;
  document.body.classList.toggle('ch-top', topBar);
  if (changed && challengeSession) renderChallengeHud();
}

function renderChallengeHud() {
  if (!challengeSession) return;
  const snap = challengeSnapshot(challengeSession, Date.now());
  const hud = $('#challengeHud');
  const cfg = CHALLENGES[snap.kind];
  const isTopBar = document.body.classList.contains('ch-top');

  let phase = t(cfg.name);
  if (snap.status === 'waiting') phase = `${t(cfg.name)} · ${t('готовность')}`;
  else if (snap.status === 'paused') phase = t('Пауза');
  else if (snap.kind === 'pomodoro') {
    phase = snap.status === 'break'
      ? t('Отдых · раунд {0}/{1}', snap.round, snap.rounds)
      : t('Письмо · раунд {0}/{1}', snap.round, snap.rounds);
  }
  $('#chPhase').textContent = phase;
  // В «Марафонце» слева идёт секундомер вверх, в остальных режимах — обратный отсчёт.
  $('#chTimer').textContent = snap.kind === 'marathon'
    ? formatElapsed(snap.elapsedWorkMs)
    : formatClock(snap.remainingMs);

  let subTime = '';
  if (snap.status === 'waiting' && isTopBar) {
    subTime = t('Начните печатать — таймер пойдёт сам');
  } else if (snap.kind === 'marathon') {
    subTime = snap.status === 'waiting'
      ? t('Без паузы · лимит 60 с')
      : t('Простой до сброса: {0} с', Math.ceil(snap.idleRemainingMs / 1000));
  } else if (snap.allowPause) {
    subTime = t('Пауза: {0}', formatClock(snap.pauseRemainingMs));
  }
  $('#chSubTime').textContent = subTime;

  const n = (v) => v.toLocaleString(LOCALE);
  if (snap.kind === 'sprint') {
    $('#chMetric').textContent = `${n(snap.words)} / ${n(snap.targetWords)}`;
    $('#chSubMetric').textContent = t('{0}% цели', Math.round(snap.progress * 100));
  } else if (snap.kind === 'marathon') {
    $('#chMetric').textContent = t('Цель: {0}', formatClock(snap.durationMs));
    $('#chSubMetric').textContent = `${n(snap.words)} ${wordsForm(snap.words)} · ${Math.round(snap.progress * 100)}%`;
  } else {
    $('#chMetric').textContent = `${n(snap.words)} ${wordsForm(snap.words)}`;
    $('#chSubMetric').textContent = t('Раунд {0} из {1}', snap.round, snap.rounds);
  }
  $('#chProgFill').style.width = `${Math.round(snap.progress * 100)}%`;

  $('#chWaitHint').hidden = snap.status !== 'waiting' || isTopBar;
  const pauseBtn = $('#chPauseBtn');
  pauseBtn.hidden = !snap.allowPause || snap.status === 'waiting' || snap.status === 'break';
  pauseBtn.disabled = !snap.canPause;
  pauseBtn.textContent = snap.status === 'paused' ? t('Продолжить') : t('Пауза');
  $('#chSkipBreakBtn').hidden = !(snap.kind === 'pomodoro' && snap.status === 'break');

  hud.classList.toggle('is-waiting', snap.status === 'waiting');
  hud.classList.toggle('is-paused', snap.status === 'paused');
  hud.classList.toggle('is-break', snap.status === 'break');
  hud.classList.toggle('idle-warn', snap.kind === 'marathon' && snap.idleWarn);
  hud.classList.toggle('idle-danger', snap.kind === 'marathon' && snap.status === 'running' && snap.idleRemainingMs <= 5000);
}

function tickChallenge() {
  if (!challengeSession || challengeFinishing) return;
  const events = challengeTick(challengeSession, Date.now());
  handleChallengeEvents(events);
  renderChallengeHud();
  if (events.includes('won') || events.includes('failed')) finishChallenge();
}

async function startSelectedChallenge() {
  if (!project || isChallengeActive()) return;
  const dlg = $('#challengeDialog');
  if (dlg.open) dlg.close('ok');

  if (currentKind !== 'chapter' || !currentId) {
    if (!project.chapters || !project.chapters.length) {
      showError(t('Чтобы начать вызов, сначала создайте главу.'));
      return;
    }
    const lastId = typeof lastChapterOf === 'function' ? lastChapterOf(project.name) : null;
    const target = project.chapters.find((c) => c.id === lastId) || project.chapters[0];
    await openDoc('chapter', target.id);
  }
  if (currentKind !== 'chapter' || !currentId || !editor || !editor.isEditable) {
    showError(t('Не удалось открыть главу для вызова.'));
    return;
  }

  closeSettings();
  if (typeof closeSearch === 'function') closeSearch(false);
  if (typeof closeBoard === 'function') closeBoard();
  if (typeof closeGoalPop === 'function') closeGoalPop();
  if (typeof closeProjPop === 'function') closeProjPop();
  closeStreakPop();
  if (p2.id && !(await closePane2())) return;

  challengePrevFocus = document.body.classList.contains('focus-mode');
  const presetId = challengePresetByKind[challengeKind] || CHALLENGES[challengeKind].defaultPreset;
  challengeWordTracker = createWordTracker();
  challengeSession = createSession(challengeKind, presetId);
  challengeFinishing = false;

  document.body.classList.add('challenge-mode');
  $('#challengeHud').hidden = false;
  layoutChallengeHud();
  renderChallengeHud();
  clearInterval(challengeTimer);
  challengeTimer = setInterval(tickChallenge, 250);
  editor.commands.focus();
  setTimeout(() => { layoutChallengeHud(); updateTwPad(); if (settings.typewriter) recenterNow(); }, 0);
}

function teardownChallengeShell() {
  clearInterval(challengeTimer);
  challengeTimer = null;
  challengeSession = null;
  document.body.classList.remove('challenge-mode', 'ch-top');
  const hud = $('#challengeHud');
  if (hud) {
    hud.hidden = true;
    hud.classList.remove('is-waiting', 'is-paused', 'is-break', 'idle-warn', 'idle-danger');
  }
  document.body.classList.toggle('focus-mode', !!challengePrevFocus);
}

function saveActiveChallengeOnClose() {
  if (!challengeSession || challengeFinishing || challengeSession.status === 'waiting') return;
  try {
    challengeExitSession(challengeSession, Date.now());
    const snap = challengeSnapshot(challengeSession, Date.now());
    writeChallengeRuns(addRun(readChallengeRuns(), snap, new Date()));
  } catch { /* история не критична */ }
}

async function confirmAbortChallengeIfActive() {
  if (!challengeSession || challengeFinishing) return true;
  if (challengeSession.status === 'waiting') {
    exitChallengeQuiet();
    return true;
  }
  const ok = await askConfirm(
    t('Прервать вызов и выйти? Написанный текст и слова дня сохранятся.'),
    t('Выйти'),
    t('Выйти из вызова?'),
  );
  if (!ok) return false;
  saveActiveChallengeOnClose();
  exitChallengeQuiet();
  return true;
}

function exitChallengeQuiet() {
  if (!challengeSession) return;
  teardownChallengeShell();
  refreshBar();
  refreshStreakBadge();
  setTimeout(() => { updateTwPad(); layoutGoal(); }, 0);
}

async function finishChallenge() {
  if (!challengeSession || challengeFinishing) return;
  challengeFinishing = true;
  const snap = challengeSnapshot(challengeSession, Date.now());
  teardownChallengeShell();
  if (snap.status === 'won' && settings.goalChime) sounds.chime();
  try { writeChallengeRuns(addRun(readChallengeRuns(), snap, new Date())); } catch { /* история не критична */ }
  try { await flush(); } catch { /* сохранится по таймеру */ }
  challengeFinishing = false;
  refreshBar();
  refreshStreakBadge();
  setTimeout(() => { updateTwPad(); layoutGoal(); }, 0);
  showChallengeSummary(snap);
}

async function requestChallengeExit() {
  if (!challengeSession || challengeFinishing) return;
  if (challengeSession.status === 'waiting') {
    exitChallengeQuiet();
    return;
  }
  const ok = await askConfirm(
    t('Прервать вызов и выйти? Написанный текст и слова дня сохранятся.'),
    t('Выйти'),
    t('Выйти из вызова?'),
  );
  if (!ok || !challengeSession) return;
  challengeExitSession(challengeSession, Date.now());
  await finishChallenge();
}

function showChallengeSummary(snap) {
  const cfg = CHALLENGES[snap.kind];
  let title = t('Вызов прерван');
  let sub = `${t(cfg.name)} · ${t(snap.presetLabel)}`;
  if (snap.status === 'won') {
    title = t('Вызов выполнен!');
  } else if (snap.status === 'failed') {
    title = t('Вызов не пройден');
    sub += snap.failReason === 'idle'
      ? ` — ${t('пауза в наборе превысила 60 секунд')}`
      : ` — ${t('время вышло')}`;
  }
  $('#chSumTitle').textContent = title;
  $('#chSumSub').textContent = sub;

  const box = $('#chSumStats');
  box.textContent = '';
  const n = (v) => v.toLocaleString(LOCALE);
  const streak = computeStreak(readStreakState());
  const rows = [
    [t('Написано в вызове'), `${n(snap.words)} ${wordsForm(snap.words)}`],
    [t('Время письма'), formatChallengeDuration(snap.elapsedWorkMs)],
  ];
  if (snap.allowPause) {
    rows.push([t('Потрачено паузы'), formatClock(snap.pauseUsedMs)]);
  } else {
    rows.push([t('Макс. простой'), `${Math.round(snap.maxIdleMsSeen / 1000)} ${t('с')}`]);
  }
  rows.push([
    t('Серия дней'),
    `${n(streak.current)} ${streakDaysForm(streak.current)} (${n(streak.todayWords)} / ${n(streak.goal)})`,
  ]);

  for (const [k, v] of rows) {
    const row = document.createElement('div');
    row.className = 'ch-sum-row';
    const lbl = document.createElement('span');
    lbl.textContent = k;
    const val = document.createElement('b');
    val.textContent = v;
    row.append(lbl, val);
    box.append(row);
  }

  const dlg = $('#challengeSummaryDialog');
  dlg.returnValue = '';
  dlg.showModal();
}

function wireStreakChallenge() {
  refreshStreakBadge();

  $('#barStreak').addEventListener('click', () => {
    if ($('#streakPop').hidden) openStreakPop($('#barStreak'));
    else closeStreakPop();
  });
  if ($('#startStreak')) {
    $('#startStreak').addEventListener('click', () => {
      if ($('#streakPop').hidden) openStreakPop($('#startStreak'));
      else closeStreakPop();
    });
  }

  $('#stGoalPresets').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-goal]');
    if (!b) return;
    const res = setDailyGoal(readStreakState(), Number(b.dataset.goal), new Date());
    writeStreakState(res.state);
    refreshStreakBadge();
  });

  const goalInput = $('#stGoalInput');
  goalInput.addEventListener('change', commitStreakGoalInput);
  goalInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitStreakGoalInput();
      goalInput.blur();
    }
    if (e.key !== 'Escape') e.stopPropagation();
  });

  $('#stRestDays').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-wd]');
    if (!b) return;
    const res = toggleRestDay(readStreakState(), Number(b.dataset.wd), new Date());
    if (res.limitReached) {
      setStatus('ok', t('Хотя бы один день недели должен оставаться рабочим'));
      return;
    }
    writeStreakState(res.state);
    refreshStreakBadge();
  });

  $('#barChallenge').addEventListener('click', openChallengeDialog);
  document.querySelector('#challengeDialog .ch-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) setChallengeTab(b.dataset.tab);
  });
  hydrateStreakStorage();

  document.addEventListener('mousedown', (e) => {
    const pop = $('#streakPop');
    if (!pop || pop.hidden) return;
    if (e.target.closest('#streakPop') || e.target.closest('#barStreak') || e.target.closest('#startStreak')) return;
    closeStreakPop();
  });

  $('#chKindList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-kind]');
    if (!b) return;
    challengeKind = b.dataset.kind;
    renderChallengeDialog();
  });

  $('#chPresetList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-preset]');
    if (!b) return;
    challengePresetByKind[challengeKind] = b.dataset.preset;
    renderChallengeDialog();
  });

  $('#chStartBtn').addEventListener('click', startSelectedChallenge);

  $('#chPauseBtn').addEventListener('click', () => {
    if (!challengeSession) return;
    const ev = challengeTogglePause(challengeSession, Date.now());
    handleChallengeEvents(ev);
    renderChallengeHud();
    if (challengeSession.status === 'running' && editor) editor.commands.focus();
  });

  $('#chSkipBreakBtn').addEventListener('click', () => {
    if (!challengeSession) return;
    const ev = challengeSkipBreak(challengeSession, Date.now());
    handleChallengeEvents(ev);
    renderChallengeHud();
    if (editor) editor.commands.focus();
  });

  $('#chExitBtn').addEventListener('click', () => { requestChallengeExit(); });

  $('#chSumAgain').addEventListener('click', () => {
    const dlg = $('#challengeSummaryDialog');
    if (dlg.open) dlg.close();
    openChallengeDialog();
  });

  document.addEventListener('visibilitychange', () => {
    const isMob = (api && api.platform === 'android') || document.body.classList.contains('mob');
    if (document.hidden) {
      if (isMob && challengeSession) challengeSuspendBg(challengeSession, Date.now());
    } else {
      if (challengeSession) challengeResumeBg(challengeSession, Date.now());
      tickChallenge();
    }
  });
  window.addEventListener('focus', tickChallenge);
  window.addEventListener('resize', layoutChallengeHud);
  if (typeof ResizeObserver === 'function' && $('#paper')) {
    new ResizeObserver(layoutChallengeHud).observe($('#paper'));
  }
}
