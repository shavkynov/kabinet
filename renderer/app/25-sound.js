// ---------- звук: варианты, эмбиент ----------

function markChips(sel, value) {
  const buttons = [...document.querySelectorAll(`${sel} button`)];
  const selected = buttons.find((b) => !b.disabled && b.dataset.value === value);
  const entry = selected || buttons.find((b) => !b.disabled);
  for (const b of buttons) {
    const on = b === selected;
    b.classList.toggle('active', on);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.tabIndex = b === entry ? 0 : -1;
  }
}

function wireRadioChips(sel) {
  const group = $(sel);
  group.setAttribute('role', 'radiogroup');
  group.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const current = e.target.closest('button[data-value]');
    if (!current || !group.contains(current) || current.disabled) return;
    const buttons = [...group.querySelectorAll('button[data-value]')].filter((b) => !b.disabled);
    const index = buttons.indexOf(current);
    if (index < 0) return;
    let next;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    else next = (index + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    e.preventDefault();
    e.stopPropagation();
    buttons[next].focus();
    if (buttons[next] !== current) buttons[next].click();
  });
}

let ambientToken = 0;
let ambientNeedsRestart = false;

async function applyAmbient() {
  ambientNeedsRestart = false;
  ambient.setVolume(settings.ambientVol / 100);
  const token = ++ambientToken;
  if (!(settings.ambientOn && project)) {
    ambient.stop();
    return;
  }
  const variant = settings.ambient;
  const file = settings.ambientSrc[variant] || 'default';
  let buffer = null;
  if (file !== 'default') {
    try { buffer = await getSoundBuffer(`ambient/${variant}`, file); } catch { buffer = null; }
  }
  if (token !== ambientToken) return; // за это время выбрали другое
  ambient.play(variant, buffer);
}

function wireChips() {
  wireRadioChips('#chipProfile');
  wireRadioChips('#chipAmbient');
  markChips('#chipProfile', settings.soundProfile);
  markChips('#chipAmbient', settings.ambient);
  $('#chipProfile').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    settings.soundProfile = b.dataset.value;
    settings.soundOn = true;
    applySettings();
    saveSettings();
    sounds.test();
  });
  $('#chipAmbient').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    ambientListOpen = b.dataset.value !== settings.ambient || !ambientListOpen;
    settings.ambient = b.dataset.value;
    settings.ambientOn = true;
    applySettings();
    saveSettings();
    renderMySounds();
  });
  $('#chipKeySlots').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    keySlotOpen = keySlotOpen === b.dataset.value ? null : b.dataset.value;
    renderMySounds();
  });

  if (typeof sounds !== 'undefined' && sounds && typeof sounds.onReset === 'function') {
    sounds.onReset(() => {
      ambient.reset();
      ambientNeedsRestart = !!(settings.ambientOn && project);
    });
  }

  // Будим звуковой контекст на любом жесте пользователя, в том числе после долгого сворачивания.
  const wakeAudio = (ev) => {
    if (ev && ev.type === 'keydown' && (ev.key === 'Shift' || ev.key === 'Control' || ev.key === 'Alt' || ev.key === 'Meta' || ev.key === 'CapsLock')) {
      return;
    }
    const needAudio = settings.soundOn || (settings.ambientOn && project);
    if (!needAudio) return;
    sounds.warmUp(true);
    if (ambientNeedsRestart && settings.ambientOn && project) applyAmbient();
  };
  document.addEventListener('pointerdown', wakeAudio, true);
  document.addEventListener('pointerup', wakeAudio, true);
  document.addEventListener('click', wakeAudio, true);
  document.addEventListener('keydown', wakeAudio, true);

  const resumeAmbientOnReturn = () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!ambientNeedsRestart || !settings.ambientOn || !project) return;
    sounds.warmUp(false);
    if (sounds.ctx && sounds.ctx.state === 'running') applyAmbient();
  };
  document.addEventListener('visibilitychange', resumeAmbientOnReturn);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', resumeAmbientOnReturn);
    window.addEventListener('kabinet:window-focus', (e) => {
      if (e && e.detail && e.detail.focused) resumeAmbientOnReturn();
    });
  }
}

function toggleFocusMode(force) {
  if (typeof isChallengeActive === 'function' && isChallengeActive()) return;
  const on = typeof force === 'boolean' ? force : !document.body.classList.contains('focus-mode');
  if (on && !project) return;
  document.body.classList.toggle('focus-mode', on);
  if (!on && p2.id) closePane2(); // «Рядом» живёт только в режиме «Только лист»
  refreshBar();
  if (on) {
    closeSettings();
    if (currentId && isTextKind(currentKind)) editor.commands.focus();
  }
  setTimeout(() => { updateTwPad(); layoutGoal(); }, 0);
}

function wireChrome() {
  wireToolbar();
  wireNarrowLayout();
  wireChromeFade();

  // На компьютере кнопки нет: панель глав прячется и возвращается границей (⌘\ тоже работает). Кнопка осталась только на Android.
  if (document.body.classList.contains('mob')) $('#btnSidebar').addEventListener('click', toggleSidebar);
  else $('#btnSidebar').remove();
  $('#btnTheme').addEventListener('click', () => togglePanel('theme'));
  if ($('#btnStartTheme')) $('#btnStartTheme').addEventListener('click', () => togglePanel('theme'));
  $('#themePanel').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-pick]');
    if (!btn || !isTheme(btn.dataset.themePick)) return;
    settings.theme = btn.dataset.themePick;
    applySettings();
    saveSettings();
  });
  $('#btnSettings').addEventListener('click', toggleSettings);
  $('#btnSound').addEventListener('click', () => togglePanel('sound'));
  $('#btnSplit').addEventListener('click', toggleSplit);
  $('#btnFocus').addEventListener('click', () => toggleFocusMode());
  wireSheetBar();
  wireChips();
  wireBinderTop();

  bindSetting('#setLinks', 'links', (el) => el.checked);
  bindSetting('#setSpell', 'spellOn', (el) => el.checked);
  bindSetting('#setTypo', 'typo', (el) => el.checked);
  bindSetting('#setAutoCap', 'autoCap', (el) => el.checked);
  bindSetting('#setTypoNbsp', 'typoNbsp', (el) => el.checked);
  bindSetting('#setTypoLayout', 'typoLayout', (el) => el.checked);
  bindSetting('#setTypoKeep', 'typoKeep', (el) => Number(el.value));
  bindSetting('#setTypeAnim', 'typeAnim', (el) => el.checked);
  bindSetting('#setChromeFade', 'chromeFade', (el) => el.checked);
  bindSetting('#setSearchEngine', 'searchEngine', (el) => el.value);
  bindSetting('#setStartScreen', 'startScreen', (el) => el.value);
  bindSetting('#setMarks', 'marks', (el) => el.checked);
  bindSetting('#setMarksSpaces', 'marksSpaces', (el) => el.checked);
  $('#btnFixTypo').addEventListener('click', fixChapterTypography);
  $('#btnCheck').addEventListener('click', () => togglePanel('check'));
  $('#btnTyping').addEventListener('click', () => togglePanel('typing'));
  $('#btnStyle').addEventListener('click', () => togglePanel('style'));
  wireSheetClick();
  document.querySelectorAll('.start-lang button').forEach((b) => {
    b.classList.toggle('on', b.dataset.lang === LANG);
    b.addEventListener('click', () => switchLang(b.dataset.lang));
  });
  bindSetting('#setTheme', 'theme', (el) => el.value);
  bindSetting('#setPaper', 'paper', (el) => el.value);
  bindSetting('#setFont', 'font', (el) => el.value);
  bindSetting('#setNoteFont', 'noteFont', (el) => el.value);
  if ($('#quickNoteFont')) bindSetting('#quickNoteFont', 'noteFont', (el) => el.value);
  for (const [sel, key] of [['#quickNoteSize', 'noteSize'], ['#quickNoteLine', 'noteLine']]) {
    const el = $(sel);
    if (!el) continue;
    const lim = LIMITS[key];
    el.addEventListener('input', () => {
      settings[key] = Number(Math.min(lim.max, Math.max(lim.min, Number(el.value))).toFixed(lim.decimals));
      applySettings();
      saveSettings();
    });
  }
  bindSetting('#setFontName', 'fontName', (el) => cleanFontName(el.value));
  bindSetting('#setPara', 'para', (el) => el.value);
  bindSetting('#setParaFocus', 'paraFocus', (el) => el.checked);
  bindSetting('#setExportNumbers', 'exportNumbers', (el) => el.checked);
  bindSetting('#setSoundOn', 'soundOn', (el) => el.checked);
  bindSetting('#setAmbientOn', 'ambientOn', (el) => el.checked);
  bindSetting('#setProjectGoalOn', 'projectGoalOn', (el) => el.checked);
  bindSetting('#setStoryCharacters', 'storyCharacters', (el) => el.checked);
  bindSetting('#anFillerSpeech', 'fillerSkipSpeech', (el) => el.checked);
  bindSetting('#setStoryPlaces', 'storyPlaces', (el) => el.checked);
  bindSetting('#setStoryItems', 'storyItems', (el) => el.checked);
  bindSetting('#setGoalChime', 'goalChime', (el) => el.checked);
  for (const key of Object.keys(LIMITS)) bindNumeric(key);

  // клавиши внутри полей настроек не должны попадать в текст или вызывать звуки
  document.querySelectorAll('.panel').forEach((p) => {
    p.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
  });

  $('#btnAddFont').addEventListener('click', addFontsFromFiles);
  $('#btnRemoveFont').addEventListener('click', removeCurrentFont);
  $('#btnTestSound').addEventListener('click', () => {
    if (settings.volume <= 0) {
      setStatus('ok', t('Прибавьте громкость звука клавиш'));
      return;
    }
    sounds.test();
  });
  $('#btnSoundsFolder').addEventListener('click', () => {
    api.openSoundsFolder().catch((err) => showError(err.message));
  });

  // клик мимо панели настроек и всплывающих плашек закрывает их
  document.addEventListener('mousedown', (e) => {
    if (anyPanelOpen() && !e.target.closest('.panel, #chromeRight, #btnStartTheme, #anPop, dialog, .mob-modal, .ctx-menu')) {
      closePanels();
    }
    const noteStyle = $('#noteStyleBox');
    if (noteStyle && !noteStyle.hidden && !e.target.closest('#noteStyleBox, #btnNoteFont, dialog, .mob-modal, .ctx-menu')) {
      noteStyle.hidden = true;
      if ($('#btnNoteFont')) $('#btnNoteFont').classList.remove('on');
    }
    const cmtPop = $('#cmtPop');
    if (cmtPop && !cmtPop.hidden && !e.target.closest('#cmtPop, #cmtBtn, dialog, .mob-modal, .ctx-menu')) {
      hideCommentPop();
    }
  });

  document.addEventListener('keydown', (e) => {
    // ProseMirror всегда вызывает preventDefault() на Escape (captureKeyDown, keyCode 27), поэтому e.defaultPrevented здесь проверять нельзя.
    if (e.key !== 'Escape' || e.isComposing || document.querySelector('dialog[open]')) return;
    if (typeof isChallengeActive === 'function' && isChallengeActive()) {
      requestChallengeExit();
    } else if (!$('#sheetMenu').hidden) {
      closeSheetMenu();
    } else if (!$('#board').hidden) {
      closeBoard();
    } else if (!$('#projPop').hidden) {
      closeProjPop();
    } else if ($('#streakPop') && !$('#streakPop').hidden) {
      closeStreakPop();
    } else if (!$('#search').hidden) {
      closeSearch(true);
    } else if (!$('#goalPop').hidden) {
      closeGoalPop();
    } else if ($('#cmtPop') && !$('#cmtPop').hidden) {
      hideCommentPop();
    } else if (anyPanelOpen()) {
      closePanels();
    } else if ($('#noteStyleBox') && !$('#noteStyleBox').hidden) {
      $('#noteStyleBox').hidden = true;
      if ($('#btnNoteFont')) $('#btnNoteFont').classList.remove('on');
    } else if (document.body.classList.contains('focus-mode')) {
      toggleFocusMode(false);
    }
  });

  new ResizeObserver(updateTwPad).observe($('#paper-area'));
  const ro = new ResizeObserver(layoutGoal);
  ro.observe($('#canvas'));
  ro.observe($('#paper'));
}

