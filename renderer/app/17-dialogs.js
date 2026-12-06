// ---------- маленькие диалоги: название поля, шаблоны ----------

// prompt() в окне приложения не работает, поэтому свой диалог.
function askText(title, initial = '') {
  return new Promise((resolve) => {
    const dlg = $('#textDialog');
    const input = $('#textDialogInput');
    $('#textDialogTitle').textContent = title;
    input.value = initial;
    dlg.returnValue = '';
    const onClose = () => {
      dlg.removeEventListener('close', onClose);
      const v = input.value.trim();
      resolve(dlg.returnValue === 'ok' && v ? v : null);
    };
    dlg.addEventListener('close', onClose);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

// Нативный window.confirm() в Tauri WKWebView и безголовых окнах не работает, поэтому свой диалог.
function askConfirm(message, okLabel = t('Да'), title = t('Подтвердите действие')) {
  return new Promise((resolve) => {
    const dlg = $('#confirmDialog');
    if (dlg.open) dlg.close();
    $('#confirmDialogTitle').textContent = title;
    $('#confirmDialogMsg').textContent = message;
    const okBtn = $('#confirmDialogOk');
    okBtn.textContent = okLabel;
    dlg.returnValue = '';
    const onClose = () => {
      dlg.removeEventListener('close', onClose);
      resolve(dlg.returnValue === 'ok');
    };
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}
window.askConfirm = askConfirm;

// Enter в поле диалога подтверждает его (по умолчанию сработала бы «Отмена»: она первая в форме).
function enterConfirms(dlg, input) {
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    if (!input.value.trim()) return;
    dlg.close('ok');
  });
}

let tplKind = 'character';
let tplDraft = { character: [], place: [] };

function renderTemplateRows(focusLast) {
  const box = $('#tplList');
  box.textContent = '';
  const list = tplDraft[tplKind];
  list.forEach((name, i) => {
    const row = document.createElement('div');
    row.className = 'tpl-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = name;
    input.maxLength = 100;
    input.autocomplete = 'off';
    input.addEventListener('input', () => { list[i] = input.value; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        list.splice(i + 1, 0, '');
        renderTemplateRows(i + 1);
      }
    });
    const mkBtn = (label, title, fn, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.disabled = !!disabled;
      b.addEventListener('click', fn);
      return b;
    };
    const swap = (a, b) => { [list[a], list[b]] = [list[b], list[a]]; renderTemplateRows(); };
    row.append(
      input,
      mkBtn('↑', 'Выше', () => swap(i, i - 1), i === 0),
      mkBtn('↓', 'Ниже', () => swap(i, i + 1), i === list.length - 1),
      mkBtn('×', 'Убрать', () => { list.splice(i, 1); renderTemplateRows(); }),
    );
    box.append(row);
  });
  if (focusLast !== undefined) {
    const inputs = box.querySelectorAll('input');
    const target = inputs[focusLast === true ? inputs.length - 1 : focusLast];
    if (target) target.focus();
  }
}

function openTemplates(kind) {
  if (!project) return;
  const tpl = project.templates || {};
  tplDraft = { character: [...(tpl.character || [])], place: [...(tpl.place || [])] };
  tplKind = kind === 'place' ? 'place' : 'character';
  document.querySelectorAll('input[name="tplKind"]').forEach((r) => { r.checked = r.value === tplKind; });
  renderTemplateRows();
  const dlg = $('#tplDialog');
  dlg.returnValue = '';
  dlg.showModal();
}

function wireTemplates() {
  const dlg = $('#tplDialog');
  document.querySelectorAll('input[name="tplKind"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      tplKind = r.value;
      renderTemplateRows();
    });
  });
  $('#tplAdd').addEventListener('click', () => {
    tplDraft[tplKind].push('');
    renderTemplateRows(true);
  });
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') return;
    try {
      for (const kind of ['character', 'place']) {
        const names = tplDraft[kind].map((n) => n.trim()).filter(Boolean);
        const old = (project.templates && project.templates[kind]) || [];
        if (JSON.stringify(names) !== JSON.stringify(old)) project = await api.setTemplate(kind, names);
      }
    } catch (err) {
      showError(err.message);
    }
  });
  enterConfirms($('#textDialog'), $('#textDialogInput'));
}

/** Встроенное редактирование любого текстового элемента по месту (по Enter/blur сохраняет, по Esc отменяет). */
function startInlineEdit(targetEl, { value, maxLength = 200, multiline = false, placeholder = '', className = '', onCommit } = {}) {
  if (!targetEl || !targetEl.parentNode || targetEl.dataset.editing === '1') return;
  targetEl.dataset.editing = '1';
  const prevHidden = targetEl.hidden;
  targetEl.hidden = true;

  const inp = document.createElement(multiline ? 'textarea' : 'input');
  if (!multiline) inp.type = 'text';
  inp.className = 'inline-rename' + (className ? ` ${className}` : '');
  inp.value = String(value ?? '');
  if (maxLength) inp.maxLength = maxLength;
  if (placeholder) inp.placeholder = placeholder;
  if (multiline) inp.rows = 4;
  inp.autocomplete = 'off';
  inp.spellcheck = false;
  targetEl.parentNode.insertBefore(inp, targetEl.nextSibling);

  let done = false;
  const finish = async (commit, viaEnter = false) => {
    if (done) return;
    done = true;
    delete targetEl.dataset.editing;
    const raw = inp.value;
    inp.remove();
    targetEl.hidden = prevHidden;
    if (commit && onCommit) await onCommit(raw.trim(), viaEnter);
  };

  for (const ev of ['click', 'dblclick', 'mousedown', 'pointerdown']) {
    inp.addEventListener(ev, (e) => e.stopPropagation());
  }
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      finish(true, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false, false);
    }
  });
  inp.addEventListener('blur', () => finish(true, false));
  inp.focus();
  inp.select();
}

/** Двойной клик мышью + двойной тап на тач-экране (Android). */
function bindDoubleActivate(el, fn, shouldHandle = () => true) {
  if (!el) return;
  let lastTap = null;
  el.addEventListener('dblclick', (e) => {
    if (!shouldHandle(e)) return;
    e.preventDefault();
    e.stopPropagation();
    fn(e);
  });
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch' || e.isPrimary === false || !shouldHandle(e)) return;
    const now = Date.now();
    if (lastTap && now - lastTap.t <= 360 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 26) {
      lastTap = null;
      e.preventDefault();
      e.stopPropagation();
      fn(e);
    } else {
      lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  });
}

