// Простое контекстное меню (правый клик по строке списка) и выбор иконки.
import { t } from './i18n.js';

// Иконки для персонажей: люди, профессии и архетипы, существа, животные.
export const ICONS_CHARACTER = [
  '👤', '👨', '👩', '🧑', '👦', '👧', '🧒', '👶',
  '👴', '👵', '🧔', '👱', '🧙', '🧝', '🧛', '🧟',
  '🧞', '🧜', '🧚', '🦸', '🦹', '🥷', '🕵️', '👮',
  '🤴', '👸', '👑', '🤺', '🏴‍☠️', '🧑‍⚕️', '🧑‍🏫', '🧑‍🌾',
  '🧑‍🍳', '🧑‍🔧', '🧑‍🎨', '🧑‍🚀', '🧑‍✈️', '🎭', '🤡', '💀',
  '👻', '👹', '🐺', '🦊', '🐉', '🦅', '🐈‍⬛', '🐎',
  '🧑‍🎓', '🧑‍💼', '🧑‍🔬', '🧑‍⚖️', '🧑‍🚒', '💂', '👷', '🧑‍🎤',
  '🧑‍🏭', '🧑‍💻', '😎', '🧓', '🤵', '👰', '🎅', '🦖',
  '👽', '🤖', '👾', '😈', '👿', '☠️', '🎃', '🦄',
  '🐻', '🐯', '🦁', '🐍', '🦇', '🦉', '🐀', '🕷️',
  '🐕', '🐈', '🐗', '🦌', '🐘', '🦂', '🐢', '🦎',
  '🐦', '🕊️', '🐟', '🦈', '🐙', '🦋', '🐝', '🐜',
];

// Иконки для мест: постройки, природа, города, необычные локации.
export const ICONS_PLACE = [
  '🏰', '🏯', '🏛️', '⛪', '🕌', '⛩️', '🏠', '🏡',
  '🏘️', '🏚️', '🏢', '🏭', '🏥', '🏫', '🏪', '🍺',
  '☕', '🏨', '⛺', '🏕️', '🌲', '🌳', '🌴', '🌾',
  '⛰️', '🏔️', '🌋', '🏜️', '🏝️', '🏖️', '🌊', '⛲',
  '🌉', '🏙️', '🌆', '🌃', '🚉', '⚓', '🚢', '✈️',
  '🗼', '🗽', '🚪', '🕳️', '⚰️', '🪦', '❄️', '🌌',
  '🛕', '🕍', '🏦', '🏬', '🏣', '🏤', '🏩', '💒',
  '🏗️', '🏟️', '🏞️', '🌅', '🌄', '🌇', '🌁', '🛤️',
  '🛣️', '🚏', '🛋️', '⛱️', '🌵', '🍄', '🌸', '🍁',
  '🌐', '🗺️', '🧭', '🚂', '🚁', '⛵', '🛶', '🚀',
  '🛸', '🪐', '🌍', '🌎', '🌏', '🌑', '🌒', '🏴',
  '🕰️', '⛓️', '🔒', '🔓', '🏺', '🗿', '🧱', '🚧',
];

// Иконки для предметов: вещи, которые могут быть важны сюжету.
export const ICONS_ITEM = [
  '🗝', '🔑', '📦', '🎁', '💎', '💍', '👑', '🪙',
  '🗡', '⚔️', '🏹', '🛡', '🪄', '📜', '📖', '📕',
  '🕯', '⚱️', '🏺', '🔮', '🧿', '⌛', '🕰', '🧭',
  '🗺', '📿', '💰', '⚒', '🔨', '🧰', '🥇', '🎖',
  '🧵', '🪡', '🍷', '🧪', '⚗️', '🩸', '🦴', '🪶',
  '📚', '📘', '📗', '📙', '📓', '📔', '📒', '📝',
  '✉️', '📨', '📯', '🔔', '🔭', '🔬', '💊', '💉',
  '🩺', '⚖️', '⛓️', '📌', '🧲', '💣', '🔫', '🪓',
  '⛏️', '🔧', '🪛', '🔦', '🪔', '💡', '🕶️', '👓',
  '🎩', '🧢', '👒', '🎓', '👜', '🎒', '🧳', '👢',
  '👞', '🧤', '🧣', '🧥', '🥾', '⌚', '📱', '💻',
  '📷', '🎻', '🎺', '🥁', '🎸', '🪕', '🎲', '🃏',
  '♟️', '🧸', '🎎', '🖼️', '🔍', '🛏️', '🪑', '🚪',
  '🍎', '🍞', '🧀', '🍖', '🥃', '🍾', '🥂', '🍵',
  '🏆', '🏅', '🎫', '🆔', '💳', '🧾', '📎', '🖋️',
  '🌹', '🌿', '🍀', '🍂', '🔥', '💧', '⚡', '☠️',
];

// Иконки для заметок: метки, идеи, задачи, закладки.
export const ICONS_NOTE = [
  '📝', '📌', '💡', '🔖', '📎', '🗂️', '📋', '📅',
  '⏰', '✅', '❓', '❗', '⭐', '🔥', '💬', '🎯',
  '🧭', '🗺️', '🧩', '📚', '✏️', '🔍', '💭', '🏷️',
];

let menuEl = null;
let stop = null;

export function closeMenu() {
  if (stop) stop();
  stop = null;
  if (menuEl) menuEl.remove();
  menuEl = null;
}

/**
 * entries: массив пунктов
 *   { label, onClick, checked?, swatch?, disabled? }
 *   { separator: true }
 *   { icons: [...], current, onPick(иконка | null) }   сетка иконок
 */
export function showMenu(x, y, entries) {
  closeMenu();

  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  // клик по пункту не должен отнимать фокус у текста: иначе «Вставить» и замена слова не найдут курсор
  menu.addEventListener('mousedown', (ev) => ev.preventDefault());

  for (const e of entries) {
    if (e.separator) {
      const hr = document.createElement('div');
      hr.className = 'ctx-sep';
      menu.append(hr);
    } else if (e.icons) {
      menu.append(makeIconGrid(e));
    } else if (e.submenu) {
      menu.append(makeSub(e));
    } else {
      menu.append(makeItem(e));
    }
  }

  document.body.append(menu);
  menuEl = menu;

  // не даём меню уйти за край окна
  const r = menu.getBoundingClientRect();
  const left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6));
  const top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const onDown = (ev) => { if (!menu.contains(ev.target)) closeMenu(); };
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopImmediatePropagation(); closeMenu(); } };
  const onOther = () => closeMenu();
  // подписываемся чуть позже, чтобы не поймать то же самое нажатие, которое открыло меню
  const timer = setTimeout(() => {
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onOther);
    window.addEventListener('resize', onOther);
  }, 0);
  stop = () => {
    clearTimeout(timer);
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onOther);
    window.removeEventListener('resize', onOther);
  };
}

function makeSub(e) {
  const wrap = document.createElement('div');
  wrap.className = 'ctx-subwrap';
  const btn = makeItem({ label: e.label, raw: e.raw, noClose: true });
  const arrow = document.createElement('span');
  arrow.className = 'ctx-arrow';
  arrow.textContent = '›';
  btn.append(arrow);
  const sm = document.createElement('div');
  sm.className = 'ctx-menu ctx-sub';
  sm.setAttribute('role', 'menu');
  for (const it of e.submenu) sm.append(it.separator ? Object.assign(document.createElement('div'), { className: 'ctx-sep' }) : makeItem(it));
  const open = () => {
    for (const o of document.querySelectorAll('.ctx-sub.open')) if (o !== sm) o.classList.remove('open');
    sm.classList.add('open');
    const r = btn.getBoundingClientRect();
    const w = sm.offsetWidth || 240;
    const left = r.right + 4 + w > window.innerWidth ? Math.max(6, r.left - w - 4) : r.right + 4;
    sm.style.left = `${left}px`;
    sm.style.top = `${Math.max(6, Math.min(r.top - 5, window.innerHeight - sm.offsetHeight - 6))}px`;
  };
  wrap.addEventListener('mouseenter', open);
  wrap.addEventListener('mouseleave', () => sm.classList.remove('open'));
  btn.addEventListener('click', open);
  wrap.append(btn, sm);
  return wrap;
}

function makeItem(e) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ctx-item';
  btn.setAttribute('role', 'menuitem');
  btn.disabled = !!e.disabled;

  const mark = document.createElement('span');
  mark.className = 'ctx-mark';
  if (e.swatch) {
    mark.classList.add('swatch');
    mark.style.background = e.swatch;
  } else {
    mark.textContent = e.checked ? '✓' : '';
  }

  const label = document.createElement('span');
  label.textContent = e.label;
  if (e.raw) label.setAttribute('translate', 'no');
  if (e.icon && e.renderIcon) {
    const ic = document.createElement('span');
    ic.className = 'ctx-item-ic';
    e.renderIcon(ic, e.icon);
    btn.append(mark, ic, label);
  } else {
    btn.append(mark, label);
  }

  btn.addEventListener('click', () => {
    if (e.noClose) return;
    closeMenu();
    if (e.onClick) e.onClick();
  });
  return btn;
}

function makeIconGrid(e) {
  const box = document.createElement('div');
  box.className = 'ctx-icons-box';
  const wrap = document.createElement('div');
  wrap.className = 'ctx-icons';

  for (const icon of e.icons) {
    const b = document.createElement('button');
    b.type = 'button';
    const mine = !!(e.custom && e.custom.has(icon));
    b.className = 'ctx-icon' + (icon === e.current ? ' current' : '');
    if (e.renderIcon) e.renderIcon(b, icon);
    else b.textContent = icon;
    if (mine) b.title = t('Своя иконка. Shift + клик или × — убрать из набора');
    b.addEventListener('click', (ev) => {
      closeMenu();
      if (mine && ev.shiftKey && e.onRemove) { e.onRemove(icon); return; }
      e.onPick(icon);
    });
    if (mine && e.onRemove) {
      const cell = document.createElement('div');
      cell.className = 'ctx-icon-wrap';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ctx-icon-del';
      del.textContent = '×';
      del.title = t('Убрать из набора');
      del.setAttribute('aria-label', t('Убрать из набора'));
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMenu();
        e.onRemove(icon);
      });
      cell.append(b, del);
      wrap.append(cell);
    } else {
      wrap.append(b);
    }
  }

  const foot = document.createElement('div');
  foot.className = 'ctx-icon-foot';
  if (e.onAdd) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ctx-icon-act';
    add.textContent = t('＋ Эмодзи');
    add.title = t('Добавить свои эмодзи');
    add.addEventListener('click', () => {
      closeMenu();
      e.onAdd();
    });
    foot.append(add);
  }
  if (e.onAddFile) {
    const addFile = document.createElement('button');
    addFile.type = 'button';
    addFile.className = 'ctx-icon-act';
    addFile.textContent = t('＋ Файл');
    addFile.title = t('Загрузить файл иконки (PNG, JPG, WebP, GIF, SVG)');
    addFile.addEventListener('click', () => {
      closeMenu();
      e.onAddFile();
    });
    foot.append(addFile);
  }

  const none = document.createElement('button');
  none.type = 'button';
  none.className = 'ctx-icon-none';
  none.textContent = t('Без иконки');
  none.addEventListener('click', () => {
    closeMenu();
    e.onPick(null);
  });
  foot.append(none);
  box.append(wrap, foot);
  return box;
}
