// ---------- свои шрифты ----------

function isAndroidUi() {
  return document.body.classList.contains('mob') || (window.kabinet && window.kabinet.platform === 'android');
}

function builtInFonts() {
  if (isAndroidUi()) {
    return [
      ['iowan', t('С засечками (Noto Serif)')],
      ['sans', t('Без засечек (Roboto)')],
      ['robotoLight', t('Тонкий (Roboto Light)')],
      ['robotoMedium', t('Плотный (Roboto Medium)')],
      ['condensed', t('Узкий (Roboto Condensed)')],
      ['courier', t('Моноширинный')],
    ];
  }
  return [
    ['iowan', 'Iowan Old Style'],
    ['palatino', 'Palatino'],
    ['georgia', 'Georgia'],
    ['times', 'Times New Roman'],
    ['typewriter', 'American Typewriter'],
    ['courier', 'Courier New'],
    ['sans', t('Системный без засечек')],
  ];
}

function fillFontOptions(sel, { forNotes = false } = {}) {
  if (!sel) return;
  const builtIn = builtInFonts();
  const known = new Set(builtIn.map(([v]) => v));
  const cur = forNotes ? settings.noteFont : settings.font;
  sel.textContent = '';
  if (forNotes) {
    sel.append(new Option(t('Как в основном тексте'), 'same'));
    sel.append(new Option(t('Системный (интерфейс)'), 'ui'));
  }
  for (const [value, label] of builtIn) sel.append(new Option(label, value));
  if (cur && Object.hasOwn(FONTS, cur) && !known.has(cur)) sel.append(new Option(cur, cur));
  if (customFonts.size > 0) {
    const group = document.createElement('optgroup');
    group.label = t('Мои шрифты');
    for (const [key, info] of customFonts) group.append(new Option(info.label, key));
    sel.append(group);
  }
}

function fillFontSelect() {
  fillFontOptions($('#setFont'));
  fillFontOptions($('#setNoteFont'), { forNotes: true });
  fillFontOptions($('#quickNoteFont'), { forNotes: true });
  if (isAndroidUi() && $('#setFontName')) $('#setFontName').placeholder = t('например, serif или monospace');
}

function toFontArrayBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  return data;
}

// Регистрируем файлы шрифтов прямо из памяти: так не нужны ни пути, ни разрешения.
async function loadCustomFonts() {
  let list = [];
  try {
    list = await api.listFonts();
  } catch (err) {
    console.error('fonts:', err);
  }
  for (const f of document.fonts) {
    const fam = String(f.family || '').replace(/^["']|["']$/g, '');
    if (fam.startsWith('KabinetCustom_') || fam.startsWith('Кабинет: ')) document.fonts.delete(f);
  }
  customFonts.clear();
  let idx = 0;
  for (const f of list) {
    const css = `KabinetCustom_${++idx}`;
    try {
      const face = new FontFace(css, toFontArrayBuffer(f.data));
      await face.load();
      document.fonts.add(face);
      customFonts.set(`custom:${f.file}`, { css, label: f.family });
    } catch (err) {
      console.error('Не удалось загрузить шрифт', f.file, err);
    }
  }
  fillFontSelect();
}

async function addFontsFromFiles() {
  try {
    const added = await api.addFonts();
    if (!added || added.length === 0) return;
    await loadCustomFonts();
    const key = `custom:${added[added.length - 1]}`;
    if (customFonts.has(key)) settings.font = key;
    else showError(t('Не удалось загрузить файл шрифта.'));
    applySettings();
    saveSettings();
  } catch (err) {
    showError(err.message);
  }
}

async function removeCurrentFont() {
  if (!settings.font.startsWith('custom:')) return;
  const file = settings.font.slice('custom:'.length);
  try {
    await api.removeFont(file);
    settings.font = DEFAULT_SETTINGS.font;
    if (settings.noteFont === `custom:${file}`) settings.noteFont = 'same';
    await loadCustomFonts();
    applySettings();
    saveSettings();
  } catch (err) {
    showError(err.message);
  }
}

