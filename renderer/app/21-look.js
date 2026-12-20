// ---------- оформление и режим «печатная машинка» ----------

const DEFAULT_SETTINGS = {
  an: {},          // какие виды слов подсвечены (анализ текста)
  anLongMin: 30,   // с скольких слов предложение считается длинным
  typo: true,
  autoCap: true,    // заглавная буква в начале нового предложения при наборе
  paraFocus: false, // приглушать соседние абзацы, оставляя ярким текущий
  marks: false,       // показ скрытых символов (¶, неразрывные пробелы, табуляции)
  marksSpaces: false, // ...и обычных пробелов
  customIcons: [], // резерв миграции старых версий (актуальный набор хранится в project.customIcons)
  startScreen: 'last', // что открывать при входе в проект: 'last' последняя глава, 'board' доска глав, 'first' первая глава
  searchEngine: LANG === 'en' ? 'google' : 'yandex', // «Искать в интернете» в меню правой кнопки
  typeAnim: true,   // плавное появление набираемых букв
  chromeFade: true, // кнопки по краям окна гаснут, пока печатаете
  typoNbsp: false,  // неразрывные пробелы: по умолчанию выключены (Word и онлайн-публикации)
  typoLayout: true, // «Привести типографику в порядок» убирает пустые абзацы (красную строку выбирают отдельно, в «Абзацах»)
  exportNumbers: false,
  typoKeep: 0, // сколько пустых строк подряд между абзацами оставить при этом (0–3)
  spellOn: true,
  typewriter: false,
  links: true,
  theme: 'system',
  paper: 'none',
  font: 'iowan',
  noteFont: 'same',
  size: 20,
  noteSize: 15,
  line: 1.7,
  noteLine: 1.55,
  width: 720,
  para: 'space',
  grain: 35,        // 0..100
  fontName: '',     // имя шрифта, установленного в системе (необязательно)
  soundOn: true,
  volume: 50,       // 0..100
  goalChime: true,  // динь при достижении цели по словам
  soundProfile: 'typewriter', // typewriter | soft | mech | pen
  fillers: [],      // список слов-паразитов (заполняется стандартным при первом запуске)
  anShow: {},       // дополнительные виды подсветки, вынесенные в список (глаголы, существительные…)
  tenseMode: 'auto', // основное время текста: auto (определять) | present (всегда настоящее)
  anRepeatWin: 25,  // повтор слова ближе, чем через столько слов
  keySrc: {},       // клавиша (key | space | backspace | enter) -> default | * | имя загруженного файла
  ambientSrc: {},   // вариант эмбиента -> default | имя загруженного файла
  ambientOn: false,
  ambient: 'rain',  // rain | fire | wind | sea | hum
  ambientVol: 40,   // 0..100
  projectGoalOn: true, // счётчик цели проекта в нижней панели
  fillerSkipSpeech: true, // слова-паразиты не отмечаются в репликах героев
  storyCharacters: false, // режим «Рассказы»: показывать раздел «Персонажи»
  storyPlaces: false,     // режим «Рассказы»: показывать раздел «Места»
  storyItems: false,      // режим «Рассказы»: показывать раздел «Предметы»
};

// Допустимые значения для чисел, которые можно вписать вручную (шире, чем у ползунков).
const LIMITS = {
  size: { min: 8, max: 72, decimals: 0, step: 1 },
  noteSize: { min: 10, max: 36, decimals: 0, step: 1 },
  line: { min: 1, max: 3, decimals: 2, step: 0.05 },
  noteLine: { min: 1.1, max: 2.6, decimals: 2, step: 0.05 },
  width: { min: 300, max: 1600, decimals: 0, step: 20 },
  grain: { min: 0, max: 100, decimals: 0, step: 1 },
  volume: { min: 0, max: 100, decimals: 0, step: 1 },
  ambientVol: { min: 0, max: 100, decimals: 0, step: 1 },
};

const FONTS = {
  iowan: '"Iowan Old Style", "Palatino", "Palatino Linotype", Cambria, "KabinetGeorgiaDigits", Georgia, "Noto Serif", serif',
  palatino: '"Palatino", "Palatino Linotype", "KabinetGeorgiaDigits", Georgia, serif',
  georgia: '"KabinetGeorgiaDigits", Georgia, "Times New Roman", serif',
  times: '"Times New Roman", Times, serif',
  typewriter: '"American Typewriter", "Courier New", monospace',
  courier: '"Courier New", "Droid Sans Mono", Courier, monospace',
  sans: '-apple-system, BlinkMacSystemFont, Roboto, "Segoe UI", "Helvetica Neue", sans-serif',
  robotoLight: '"sans-serif-light", Roboto, "Helvetica Neue", sans-serif',
  robotoMedium: '"sans-serif-medium", Roboto, "Helvetica Neue", sans-serif',
  condensed: '"sans-serif-condensed", "Arial Narrow", sans-serif',
};

let settings = { ...DEFAULT_SETTINGS };
let followCaret = false; // true, пока пользователь печатает или двигает курсор клавишами
let twTarget = 0;
let twRaf = 0;
let lastTheme = null;
let lastParaFocus = null;
const customFonts = new Map(); // ключ 'custom:<файл>' -> имя семейства

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function loadSettings() {
  const s = { ...DEFAULT_SETTINGS, keySrc: {}, ambientSrc: {}, fillers: cleanFillerList(DEFAULT_FILLERS[LANG] || DEFAULT_FILLERS.ru) };
  try {
    const raw = JSON.parse(localStorage.getItem('kabinet.settings') || '{}');
    if (typeof raw.typewriter === 'boolean') s.typewriter = raw.typewriter;
    if (typeof raw.links === 'boolean') s.links = raw.links;
    if (raw.an && typeof raw.an === 'object') s.an = Object.fromEntries(AN_CATS.filter((k) => raw.an[k] === true).map((k) => [k, true]));
    s.anLongMin = clampNum(raw.anLongMin, 10, 200, 30);
    s.anRepeatWin = clampNum(raw.anRepeatWin, 5, 200, 25);
    if (raw.tenseMode === 'present' || raw.tenseMode === 'past') s.tenseMode = raw.tenseMode;
    if (raw.anShow && typeof raw.anShow === 'object') s.anShow = Object.fromEntries(['verb', 'noun', 'adj', 'part', 'pron'].filter((k) => raw.anShow[k] === true).map((k) => [k, true]));
    if (Array.isArray(raw.fillers)) s.fillers = cleanFillerList(raw.fillers);
    if (typeof raw.spellOn === 'boolean') s.spellOn = raw.spellOn;
    if (typeof raw.typo === 'boolean') s.typo = raw.typo;
    if (typeof raw.autoCap === 'boolean') s.autoCap = raw.autoCap;
    if (typeof raw.paraFocus === 'boolean') s.paraFocus = raw.paraFocus;
    if (typeof raw.typeAnim === 'boolean') s.typeAnim = raw.typeAnim;
    if (typeof raw.chromeFade === 'boolean') s.chromeFade = raw.chromeFade;
    if (isEngine(raw.searchEngine)) s.searchEngine = raw.searchEngine;
    if (isStart(raw.startScreen)) s.startScreen = raw.startScreen;
    if (Array.isArray(raw.customIcons)) s.customIcons = cleanIconList(raw.customIcons); // резерв миграции старых настроек
    if (typeof raw.marks === 'boolean') s.marks = raw.marks;
    if (typeof raw.marksSpaces === 'boolean') s.marksSpaces = raw.marksSpaces;
    if (typeof raw.typoNbsp === 'boolean') s.typoNbsp = raw.typoNbsp;
    if (typeof raw.exportNumbers === 'boolean') s.exportNumbers = raw.exportNumbers;
    if (typeof raw.typoLayout === 'boolean') s.typoLayout = raw.typoLayout;
    if ([0, 1, 2, 3].includes(raw.typoKeep)) s.typoKeep = raw.typoKeep;
    if (raw.typoWeb !== true) s.typoNbsp = false; // один раз при обновлении неразрывные пробелы выключаются, дальше выбор за автором
    if (isTheme(raw.theme)) s.theme = raw.theme;
    if (['none', 'grain', 'warm'].includes(raw.paper)) s.paper = raw.paper;
    if (typeof raw.font === 'string' && (Object.hasOwn(FONTS, raw.font) || raw.font.startsWith('custom:'))) {
      s.font = raw.font;
    }
    if (typeof raw.noteFont === 'string' && (raw.noteFont === 'same' || raw.noteFont === 'ui' || Object.hasOwn(FONTS, raw.noteFont) || raw.noteFont.startsWith('custom:'))) {
      s.noteFont = raw.noteFont;
    }
    for (const key of Object.keys(LIMITS)) {
      s[key] = clampNum(raw[key], LIMITS[key].min, LIMITS[key].max, s[key]);
    }
    if (typeof raw.fontName === 'string') s.fontName = cleanFontName(raw.fontName);
    if (typeof raw.soundOn === 'boolean') s.soundOn = raw.soundOn;
    if (['typewriter', 'soft', 'mech', 'pen'].includes(raw.soundProfile)) s.soundProfile = raw.soundProfile;
    for (const [field, names] of [['keySrc', ['key', 'space', 'backspace', 'enter']], ['ambientSrc', Object.keys(AMBIENTS)]]) {
      if (!raw[field] || typeof raw[field] !== 'object') continue;
      for (const k of names) if (typeof raw[field][k] === 'string' && raw[field][k].length <= 200) s[field][k] = raw[field][k];
    }
    if (typeof raw.ambientOn === 'boolean') s.ambientOn = raw.ambientOn;
    if (typeof raw.projectGoalOn === 'boolean') s.projectGoalOn = raw.projectGoalOn;
    if (typeof raw.storyCharacters === 'boolean') s.storyCharacters = raw.storyCharacters;
    if (typeof raw.fillerSkipSpeech === 'boolean') s.fillerSkipSpeech = raw.fillerSkipSpeech;
    if (typeof raw.storyPlaces === 'boolean') s.storyPlaces = raw.storyPlaces;
    if (typeof raw.storyItems === 'boolean') s.storyItems = raw.storyItems;
    if (typeof raw.ambient === 'string' && Object.hasOwn(AMBIENTS, raw.ambient)) s.ambient = raw.ambient;
    if (typeof raw.goalChime === 'boolean') s.goalChime = raw.goalChime;
    if (['space', 'indent'].includes(raw.para)) s.para = raw.para;
  } catch { /* повреждённые настройки: берём стандартные */ }
  return s;
}

function saveSettings() {
  settings.typoWeb = true; // отметка: выключение неразрывных пробелов при обновлении уже сделано
  try { localStorage.setItem('kabinet.settings', JSON.stringify(settings)); } catch { /* ignore */ }
}

// Имя шрифта попадает в CSS, поэтому убираем всё, что могло бы его сломать.
function cleanFontName(name) {
  return String(name).replace(/["'\\;{}<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

// Полная цепочка шрифтов для текста: имя из системы > выбранный из списка > запасные.
function fontStack(fontKey = settings.font) {
  let base = FONTS.iowan;
  if (Object.hasOwn(FONTS, fontKey)) {
    base = FONTS[fontKey];
  } else if (customFonts.has(fontKey)) {
    base = `"${customFonts.get(fontKey).css}", "KabinetGeorgiaDigits", Georgia, serif`;
  }
  return fontKey === settings.font && settings.fontName ? `"${settings.fontName}", ${base}` : base;
}

function noteFontStack() {
  if (settings.noteFont === 'ui') return 'var(--font-ui)';
  if (!settings.noteFont || settings.noteFont === 'same') return fontStack();
  return fontStack(settings.noteFont);
}

// Показываем число в поле так, как оно хранится: без лишних нулей у целых.
function fmt(key, value) {
  return Number(value).toFixed(LIMITS[key].decimals);
}

function applySettings() {
  const root = document.documentElement;
  root.style.setProperty('--font-text', fontStack());
  root.style.setProperty('--text-size', `${settings.size}px`);
  root.style.setProperty('--text-line', String(settings.line));
  root.style.setProperty('--font-note', noteFontStack());
  root.style.setProperty('--note-size', `${settings.noteSize}px`);
  root.style.setProperty('--note-line', String(settings.noteLine));
  root.style.setProperty('--column-w', `${settings.width}px`);
  root.style.setProperty('--grain-level', String(settings.grain / 100));
  root.dataset.paper = settings.paper;
  root.dataset.para = settings.para;
  document.body.classList.toggle('typewriter', twOn());
  updateTwPad();

  document.documentElement.setAttribute('data-theme', settings.theme); // цвета цветных тем лежат в style.css
  setTimeout(syncWindowChrome, 50); // цвет полосы заголовка окна следует за листом
  // Тему применяет сама macOS-часть окна: так подстраиваются и меню, и полосы прокрутки
  if (settings.theme !== lastTheme) {
    lastTheme = settings.theme;
    api.setTheme(settings.theme).catch((err) => console.error('theme:', err));
  }

  sounds.setEnabled(settings.soundOn);
  sounds.setVolume(settings.volume / 100);
  sounds.setProfile(settings.soundProfile);
  for (const kind of ['key', 'space', 'backspace', 'enter']) sounds.setKeySel(kind, settings.keySrc[kind]);
  if (settings.soundOn && sounds.native) sounds.native.start();
  applyAmbient();
  markChips('#chipProfile', settings.soundProfile);
  markChips('#chipAmbient', settings.ambient);

  refreshBar();
  $('#setLinks').checked = settings.links;
  $('#setSpell').checked = settings.spellOn;
  applyAnalysisSettings();
  $('#setTypo').checked = settings.typo;
  if ($('#setAutoCap')) $('#setAutoCap').checked = settings.autoCap;
  if ($('#setParaFocus')) $('#setParaFocus').checked = settings.paraFocus;
  document.body.classList.toggle('para-focus', !!settings.paraFocus);
  if (editor && settings.paraFocus !== lastParaFocus) {
    lastParaFocus = settings.paraFocus;
    if (typeof refreshParaFocus === 'function') refreshParaFocus(editor);
  }
  $('#setTypoNbsp').checked = settings.typoNbsp;
  $('#setTypoLayout').checked = settings.typoLayout;
  $('#setTypoKeep').value = String(settings.typoKeep);
  $('#setTypoKeep').disabled = !settings.typoLayout;
  $('#setTypeAnim').checked = settings.typeAnim;
  $('#setChromeFade').checked = settings.chromeFade;
  if (!settings.chromeFade) document.body.classList.remove('typing');
  $('#setSearchEngine').value = settings.searchEngine;
  if ($('#setStartScreen')) $('#setStartScreen').value = settings.startScreen;
  $('#setMarks').checked = settings.marks;
  $('#setMarksSpaces').checked = settings.marksSpaces;
  $('#setMarksSpaces').disabled = !settings.marks;
  document.body.classList.toggle('marks-on', settings.marks);
  if (editor && (settings.marks !== lastMarks || settings.marksSpaces !== lastMarksSpaces)) {
    lastMarks = settings.marks;
    lastMarksSpaces = settings.marksSpaces;
    for (const ed of [editor, editor2]) if (ed) refreshMarks(ed);
    if (typeof editorNote !== 'undefined' && editorNote) refreshMarks(editorNote);
  }
  document.documentElement.setAttribute('spellcheck', settings.spellOn ? 'true' : 'false');
  document.body.classList.toggle('links-off', !settings.links);
  if (settings.links !== lastLinks) {
    lastLinks = settings.links;
    applyLinks();
  }
  $('#setSoundOn').checked = settings.soundOn;
  $('#setAmbientOn').checked = settings.ambientOn;
  $('#setProjectGoalOn').checked = settings.projectGoalOn;
  $('#setStoryCharacters').checked = settings.storyCharacters;
  $('#setStoryPlaces').checked = settings.storyPlaces;
  $('#setStoryItems').checked = settings.storyItems;
  applyKinds();
  if (project) renderTotal();
  if (!settings.projectGoalOn) closeProjPop();
  $('#setGoalChime').checked = settings.goalChime;
  $('#setTheme').value = settings.theme;
  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    const on = b.dataset.themePick === settings.theme;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('#setPaper').value = settings.paper;
  $('#setPara').value = settings.para;
  $('#setExportNumbers').checked = settings.exportNumbers;

  // поле имени шрифта не трогаем, пока в нём печатают
  const nameInput = $('#setFontName');
  if (document.activeElement !== nameInput) nameInput.value = settings.fontName;

  if ([...$('#setFont').options].some((o) => o.value === settings.font)) {
    $('#setFont').value = settings.font;
  }
  const noteFontSel = $('#setNoteFont');
  if (noteFontSel && [...noteFontSel.options].some((o) => o.value === settings.noteFont)) {
    noteFontSel.value = settings.noteFont;
  }
  const qNoteFont = $('#quickNoteFont');
  if (qNoteFont && [...qNoteFont.options].some((o) => o.value === settings.noteFont)) {
    qNoteFont.value = settings.noteFont;
  }
  if ($('#quickNoteSize')) $('#quickNoteSize').value = String(settings.noteSize);
  if ($('#quickNoteSizeVal')) $('#quickNoteSizeVal').textContent = `${fmt('noteSize', settings.noteSize)} px`;
  if ($('#quickNoteLine')) $('#quickNoteLine').value = String(settings.noteLine);
  if ($('#quickNoteLineVal')) $('#quickNoteLineVal').textContent = fmt('noteLine', settings.noteLine);
  $('#btnRemoveFont').hidden = !customFonts.has(settings.font);

  for (const key of Object.keys(LIMITS)) {
    const id = key.charAt(0).toUpperCase() + key.slice(1);
    $(`#set${id}`).value = String(settings[key]);
    const num = $(`#num${id}`);
    if (document.activeElement !== num) num.value = fmt(key, settings[key]);
  }
}

