// ---------- запуск приложения (выполняется последним после всех частей 00..40) ----------

function init() {
  const plat = window.kabinet.platform;
  document.body.classList.add(plat === 'darwin' ? 'plat-mac' : plat === 'win32' ? 'plat-win' : 'plat-other');
  initDomTranslation();
  initKeyLabels();
  settings = loadSettings();
  fillFontSelect();
  initEditor();
  checker = initTextCheck({
    api,
    $,
    getEditor: () => editor,
    canCheck: () => !!(project && currentId && isTextKind(currentKind)),
    cardNames: () => cardIdx.flatMap((c) => [c.title, ...(c.aliases || []), ...(c.forms || [])]).flatMap((x) => String(x).split(/\s+/)).filter(Boolean),
    showError,
    setStatus,
    openConsent,
  });
  initEditor2();
  initNoteEditor();
  wireRightPanel();
  wireComments();
  wireSearch();
  wireBoard();
  wireProjGoal();
  wireChrome();
  wireAnalysis();
  wireGoal();
  wireStreakChallenge();
  applySettings();
  wireSidebar();
  wireMobile();
  wireDav();
  wireDock();
  // шрифты и звуки подгружаем в фоне; после загрузки применяем настройки ещё раз
  loadCustomFonts().then(applySettings);
  loadSounds();
  wireLists();

  $('#btnNewNovel').addEventListener('click', () => askNewProject('novel'));
  $('#btnNewStories').addEventListener('click', () => askNewProject('stories'));
  $('#btnOpen').addEventListener('click', openProjectFromDialog);
  if ($('#btnSampleProject') && typeof api.createSampleProject === 'function') {
    $('#btnSampleProject').addEventListener('click', async () => {
      try {
        const proj = await api.createSampleProject();
        if (proj) enterProject(proj);
      } catch (err) { showError(err.message); }
    });
  }

  enterConfirms($('#nameDialog'), $('#projectNameInput'));
  const dlg = $('#nameDialog');
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const name = $('#projectNameInput').value.trim();
    if (name) createProjectFromName(name, dlg.dataset.mode || 'novel');
  });

  enterConfirms($('#renameProjectDialog'), $('#renameProjectInput'));
  $('#renameProjectDialog').addEventListener('close', () => {
    if ($('#renameProjectDialog').returnValue === 'ok') renameProjectTo($('#renameProjectInput').value.trim());
  });
  $('#projectName').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [{ label: 'Переименовать проект…', onClick: askRenameProject }]);
  });
  if (api.onRenameProject) api.onRenameProject(() => { if (!(typeof isChallengeActive === 'function' && isChallengeActive())) askRenameProject(); });
  api.onToggleSidebar(() => { if (project) toggleSidebar(); });
  api.onNewProject(() => { if (project) leaveProject(); else showStart(); }); // «Новый проект» ведёт на стартовую страницу: там выбор «Роман» или «Рассказы»
  api.onOpenProject(openProjectFromDialog);
  api.onCloseProject(() => { if (project) leaveProject(); });
  api.onToggleTypewriter(() => { if (project) toggleTypewriter(); });
  if (api.onToggleParaFocus) api.onToggleParaFocus(() => {
    settings.paraFocus = !settings.paraFocus;
    applySettings();
    saveSettings();
    setStatus('ok', settings.paraFocus ? t('Фокус на абзаце включён') : t('Фокус на абзаце выключен'));
  });
  api.onToggleMarks(() => { settings.marks = !settings.marks; applySettings(); saveSettings(); });
  api.onToggleFocus(() => toggleFocusMode());
  api.onOpenSettings(() => { if (project && !(typeof isChallengeActive === 'function' && isChallengeActive())) toggleSettings(); });
  if (api.onOpenThemes) api.onOpenThemes(() => { if (!(typeof isChallengeActive === 'function' && isChallengeActive())) togglePanel('theme'); });
  if (api.onPickTheme) api.onPickTheme((id) => { if (isTheme(id)) { settings.theme = id; applySettings(); saveSettings(); } });
  if (api.onSaveNow) api.onSaveNow(() => { if (project) saveNow(); });
  if (api.onOpenBoard) api.onOpenBoard(() => { if (project) openBoard(); });
  if (api.onOpenStyle) api.onOpenStyle(() => { if (project) openPanel('style'); });
  if (api.onOpenChallenge) api.onOpenChallenge(() => { if (project) openChallengeDialog(); });
  if (api.onOpenAbout) api.onOpenAbout(() => openAbout());
  if (api.onCheckUpdates) api.onCheckUpdates(() => { if (!(typeof isChallengeActive === 'function' && isChallengeActive())) openUpdateCheck(); });
  api.onToggleSound(() => toggleSound());
  api.onToggleAmbient(() => toggleAmbient());
  api.onOpenSearch(openSearch);
  api.onExport(() => { if (!(typeof isChallengeActive === 'function' && isChallengeActive())) exportProject(); });
  if (api.onExportChapter) api.onExportChapter(() => { if (!(typeof isChallengeActive === 'function' && isChallengeActive())) exportChapter(); });
  api.onImportFiles(() => { if (!(typeof isChallengeActive === 'function' && isChallengeActive())) importFiles(); });
  api.onExternalChange(onExternalChange);
  // Windows и Linux: строку меню можно спрятать, тогда вместо неё в окне кнопка «☰» с тем же меню.
  api.onMenuBar((visible) => { $('#btnMenu').hidden = visible !== false; });
  $('#btnMenu').addEventListener('click', () => {
    const r = $('#btnMenu').getBoundingClientRect();
    api.popupMenu(r.left, r.bottom).catch((err) => showError(err.message));
  });
  if (api.onOpenFeedback) api.onOpenFeedback(() => { if (typeof isChallengeActive === 'function' && isChallengeActive()) return; closePanels(); openFeedback(); });
  api.onOpenTemplates(() => { if (project && !(typeof isChallengeActive === 'function' && isChallengeActive())) { closePanels(); openTemplates('character'); } });
  api.onBackupNow(() => { if (project) backupNow(); });
  if (api.onRestoreBackup) api.onRestoreBackup(() => { if (project && !(typeof isChallengeActive === 'function' && isChallengeActive())) restoreBackupNow(); });
  api.onOpenBackups(() => {
    if (project) api.openBackupFolder().catch((err) => showError(err.message));
  });
  api.onSetLang((l) => switchLang(l));
  api.onOpenCheck(() => { if (project && !(typeof isChallengeActive === 'function' && isChallengeActive())) { setCheckView('check'); openPanel('check'); } });
  api.onToggleSpell(() => {
    settings.spellOn = !settings.spellOn;
    applySettings();
    saveSettings();
    setStatus('ok', settings.spellOn ? t('Орфография: подчёркивание включено') : t('Орфография: подчёркивание выключено'));
  });
  api.onContextMenu(onNativeContext);

  showStart().then(() => resumeAfterReload());
}

init();
