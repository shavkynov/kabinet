// ---------- свои иконки (эмодзи и картинки) для карточек и заметок ----------
// Набор дополняется своими иконками проекта (синхронизируются через project.json), локальными настройками
// и иконками, уже стоящими на карточках и заметках проекта.

const ICON_IMG_RE = /^img:([a-z0-9]{6,32}\.(png|jpe?g|webp|gif|svg))$/;

function isImageIcon(icon) {
  return typeof icon === 'string' && ICON_IMG_RE.test(icon);
}

// Один «символ» на экране (смайл, составной эмодзи, буква, до 16 UTF-16 единиц) или ссылка на файл `img:<файл>`.
function cleanIcon1(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (ICON_IMG_RE.test(s)) return s;
  if (s.startsWith('img:') || s.length > 16) return null;
  const parts = typeof Intl !== 'undefined' && Intl.Segmenter
    ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)]
    : [...s];
  return parts.length === 1 ? s : null;
}

function cleanIconList(list) {
  const out = [];
  for (const v of list || []) {
    const i = cleanIcon1(v);
    if (i && !out.includes(i)) out.push(i);
    if (out.length >= 120) break;
  }
  return out;
}

/** Разбирает строку ввода на пачку уникальных иконок (например, `🦇🐺🗡️🔮` или через пробел/запятую). */
function parseIconBatch(value) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const segs = typeof Intl !== 'undefined' && Intl.Segmenter
    ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(raw)].map((x) => x.segment)
    : [...raw];
  const out = [];
  for (const seg of segs) {
    if (!seg || /^[\s,;]+$/.test(seg)) continue;
    const icon = cleanIcon1(seg);
    if (icon && !out.includes(icon)) out.push(icon);
  }
  return out;
}

function renderIconEl(el, icon) {
  el.textContent = '';
  if (!icon) return;
  if (isImageIcon(icon)) {
    const img = document.createElement('img');
    img.className = 'custom-ic';
    img.alt = '';
    el.append(img);
    getImageUrl(icon.slice(4)).then((url) => {
      if (img.isConnected) img.src = url;
    }).catch(() => {
      if (img.isConnected) {
        img.remove();
        el.textContent = '🖼';
      }
    });
    return;
  }
  el.textContent = icon;
}

function appendIconTitle(el, icon, title) {
  el.textContent = '';
  if (icon) {
    const ic = document.createElement('span');
    ic.className = 'ic-inline';
    renderIconEl(ic, icon);
    el.append(ic, ' ');
  }
  el.append(document.createTextNode(title || ''));
}

function projectCustomIcons() {
  return cleanIconList(project && Array.isArray(project.customIcons) ? project.customIcons : []);
}

async function saveProjectCustomIcons(list) {
  const clean = cleanIconList(list);
  if (project && api.setCustomIcons) {
    project = await api.setCustomIcons(clean);
  } else {
    settings.customIcons = cleanIconList(clean.filter((i) => !isImageIcon(i)));
    saveSettings();
  }
}

function customIconsFor(kind) {
  const base = new Set([...ICONS_CHARACTER, ...ICONS_PLACE, ...ICONS_ITEM, ...ICONS_NOTE]);
  const used = ['character', 'place', 'item', 'note'].flatMap((k) => itemsOf(k).map((c) => c.icon)).filter(Boolean);
  const projIcons = projectCustomIcons();
  const legacy = (settings.customIcons || []).filter((i) => !base.has(i) && !isImageIcon(i));
  const ownList = cleanIconList([...projIcons, ...legacy]).filter((i) => !base.has(i) || isImageIcon(i));
  const extra = [...new Set([...ownList, ...used.filter((i) => !base.has(i) && !ownList.includes(i))])];
  return { own: new Set(ownList), list: extra };
}

function iconGridEntry(kind, item) {
  const base = kind === 'place' ? ICONS_PLACE
    : kind === 'item' ? ICONS_ITEM
      : kind === 'note' ? ICONS_NOTE
        : ICONS_CHARACTER;
  const { own, list } = customIconsFor(kind);
  return {
    icons: [...list, ...base],
    current: item.icon,
    custom: own,
    renderIcon: renderIconEl,
    onPick: (icon) => setIcon(kind, item.id, icon),
    onAdd: async () => {
      const v = await askText(t('Свои эмодзи: вставьте один или несколько символов'), '');
      if (!v) return;
      const icons = parseIconBatch(v);
      if (!icons.length) { showError(t('Нужен хотя бы один смайл или символ.')); return; }
      try {
        await saveProjectCustomIcons([...projectCustomIcons(), ...icons]);
        await setIcon(kind, item.id, icons[0]);
      } catch (err) {
        showError(err.message);
      }
    },
    onAddFile: api.pickIcons ? async () => {
      try {
        const picked = await api.pickIcons();
        if (!picked || !picked.length) return;
        await saveProjectCustomIcons([...projectCustomIcons(), ...picked]);
        await setIcon(kind, item.id, picked[0]);
      } catch (err) {
        showError(err.message);
      }
    } : null,
    onRemove: async (icon) => {
      if (!own.has(icon)) return;
      try {
        const nextProj = projectCustomIcons().filter((i) => i !== icon);
        if (project && api.setCustomIcons) project = await api.setCustomIcons(nextProj);
        if ((settings.customIcons || []).includes(icon)) {
          settings.customIcons = settings.customIcons.filter((i) => i !== icon);
          saveSettings();
        }
      } catch (err) {
        showError(err.message);
      }
    },
  };
}
