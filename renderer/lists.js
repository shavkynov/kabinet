// Универсальный список в левой колонке: главы, персонажи, места, заметки.
// Умеет: показывать строки и группы, выбор, переименование двойным кликом (и двойным тапом),
// перетаскивание, клавиши (Enter создаёт, стрелки ходят, Delete удаляет, F2 переименовывает),
// правый клик (меню строит вызывающий код).

const AUTO_TITLE = /^(Глава|Рассказ|Chapter|Story) \d+$/;

export function createList(opts) {
  const { el, numbered = false, showNumbers = () => true, reorderable = true, renameable = true } = opts;
  let drag = null;
  let suppressClickUntil = 0;
  let activeRename = null; // { kind: 'item' | 'group', key, input, abort }
  let lastTouchTap = null;

  function items() {
    return opts.getItems() || [];
  }

  function indexOf(id) {
    return items().findIndex((c) => c.id === id);
  }

  function clearDropMarks() {
    el.querySelectorAll('.drop-before, .drop-after, .drop-into')
      .forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
  }

  function snapshotActiveRename() {
    if (!activeRename) return null;
    const { kind, key, input, abort } = activeRename;
    const focused = typeof document !== 'undefined' && document.activeElement === input;
    activeRename = null;
    abort();
    if (!focused || !input.isConnected) return null;
    return key ? {
      kind,
      key,
      value: input.value,
      start: input.selectionStart ?? input.value.length,
      end: input.selectionEnd ?? input.value.length,
    } : null;
  }

  function restoreActiveRename(snap) {
    if (!snap) return;
    if (snap.kind === 'group') {
      const head = [...el.querySelectorAll('.list-group-head')].find((h) => h.dataset.group === snap.key);
      if (head) startGroupRename(head, snap.key, snap);
    } else {
      const row = [...el.querySelectorAll('.ch')].find((r) => r.dataset.id === snap.key);
      const item = items().find((c) => c.id === snap.key);
      if (row && item) startRename(row, item, snap);
    }
  }

  function makeGroupBlock(groupName, groupItems) {
    const wrap = document.createElement('div');
    wrap.className = 'list-group';
    wrap.dataset.group = groupName;
    if (opts.isGroupCollapsed && opts.isGroupCollapsed(groupName)) wrap.classList.add('collapsed');

    const head = document.createElement('div');
    head.className = 'list-group-head';
    head.dataset.group = groupName;

    const chev = document.createElement('span');
    chev.className = 'chev';
    chev.setAttribute('aria-hidden', 'true');

    const gic = document.createElement('span');
    gic.className = 'group-ic';
    gic.setAttribute('aria-hidden', 'true');
    gic.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.5h4l1.4 1.4H14v6.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/></svg>';

    const title = document.createElement('span');
    title.className = 'group-title';
    title.setAttribute('translate', 'no');
    title.textContent = groupName;
    title.title = groupName;

    const count = document.createElement('span');
    count.className = 'group-count';
    count.setAttribute('translate', 'no');
    count.textContent = String(groupItems.length);

    head.append(chev, gic, title, count);

    if (opts.onAddInGroup) {
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'group-plus';
      plus.textContent = '+';
      plus.title = opts.addInGroupTitle || '';
      plus.addEventListener('click', (e) => {
        e.stopPropagation();
        opts.onAddInGroup(groupName);
      });
      head.append(plus);
    }

    head.addEventListener('click', (e) => {
      if (e.target.closest('input, button') || head.querySelector('input') || e.detail >= 2) return;
      const nextCollapsed = !wrap.classList.contains('collapsed');
      wrap.classList.toggle('collapsed', nextCollapsed);
      if (opts.onToggleGroup) opts.onToggleGroup(groupName, nextCollapsed);
    });
    const openGroupRename = () => {
      if (!opts.onRenameGroup) return;
      if (wrap.classList.contains('collapsed')) {
        wrap.classList.remove('collapsed');
        if (opts.onToggleGroup) opts.onToggleGroup(groupName, false);
      }
      startGroupRename(head, groupName);
    };
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input')) return;
      e.preventDefault();
      openGroupRename();
    });
    head.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch' || e.isPrimary === false || e.target.closest('button, input') || head.querySelector('input')) return;
      const now = Date.now();
      const key = `group:${groupName}`;
      if (lastTouchTap && lastTouchTap.key === key && now - lastTouchTap.t <= 360 && Math.hypot(e.clientX - lastTouchTap.x, e.clientY - lastTouchTap.y) < 26) {
        lastTouchTap = null;
        openGroupRename();
      } else {
        lastTouchTap = { key, t: now, x: e.clientX, y: e.clientY };
      }
    });
    if (opts.onGroupContext) {
      head.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        opts.onGroupContext(groupName, e.clientX, e.clientY);
      });
    }

    const body = document.createElement('div');
    body.className = 'list-group-body';
    if (groupItems.length) {
      groupItems.forEach(({ item, i }) => body.append(makeRow(item, i)));
    } else if (opts.emptyGroupText) {
      const empty = document.createElement('div');
      empty.className = 'group-empty';
      empty.textContent = opts.emptyGroupText;
      body.append(empty);
    }

    wrap.append(head, body);
    return wrap;
  }

  function render() {
    if (drag) drag.cleanup(false);
    const renameSnap = snapshotActiveRename();
    el.textContent = '';
    const list = items();
    const groups = opts.getGroups ? (opts.getGroups() || []) : [];
    const groupedAny = groups.length > 0 || list.some((it) => it.group);

    if (!groupedAny) {
      list.forEach((item, i) => el.append(makeRow(item, i)));
    } else {
      const orderGroups = [...groups];
      for (const it of list) {
        if (it.group && !orderGroups.includes(it.group)) orderGroups.push(it.group);
      }
      const ungrouped = [];
      const byGroup = new Map(orderGroups.map((g) => [g, []]));
      list.forEach((item, i) => {
        if (item.group && byGroup.has(item.group)) byGroup.get(item.group).push({ item, i });
        else ungrouped.push({ item, i });
      });
      if (opts.onMoveToGroup) {
        const dropTop = document.createElement('div');
        dropTop.className = 'list-ungrouped-drop';
        dropTop.textContent = opts.ungroupedLabel || 'Без группы';
        el.append(dropTop);
      }
      ungrouped.forEach(({ item, i }) => el.append(makeRow(item, i)));
      for (const g of orderGroups) el.append(makeGroupBlock(g, byGroup.get(g) || []));
    }

    updateSelection();
    restoreActiveRename(renameSnap);
  }

  function updateSelection() {
    const sel = opts.getSelectedId();
    for (const row of el.querySelectorAll('.ch')) {
      const on = opts.isSelected ? !!opts.isSelected(row.dataset.id) : row.dataset.id === sel;
      row.classList.toggle('selected', on);
      if (opts.isPicked) row.classList.toggle('picked', !!opts.isPicked(row.dataset.id));
      if (on && (!opts.isSelected || row.dataset.id === sel)) {
        const grp = row.closest('.list-group');
        if (grp && grp.classList.contains('collapsed') && !opts.preserveCollapsed) {
          // Если выбрали свёрнутую строку извне, оставляем свернутой до явного открытия; scrollIntoView только если видима.
        }
        if (!grp || !grp.classList.contains('collapsed')) row.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function startDrag(e, row, item) {
    if (e.detail >= 2 || e.button !== 0 || e.pointerType === 'touch' || e.target.closest('input, button') || row.querySelector('input')) return;
    if (drag) drag.cleanup(false);
    const d = { id: item.id, row, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, to: -1, targetGroup: null, moveToGroup: undefined };
    const onMove = (ev) => {
      if (ev.pointerId !== d.pointerId) return;
      if (!d.active) {
        if (Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY) < 5) return;
        d.active = true;
        row.classList.add('dragging');
        if (item.group && opts.onMoveToGroup) el.classList.add('list-dragging-grouped');
        document.body.classList.add('reordering');
        try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
      }
      ev.preventDefault();
      const scroller = el.closest('#binder') || el;
      const sr = scroller.getBoundingClientRect();
      if (ev.clientY < sr.top + 28) scroller.scrollTop -= 10;
      else if (ev.clientY > sr.bottom - 28) scroller.scrollTop += 10;

      const er = el.getBoundingClientRect();
      if (ev.clientX < er.left - 80 || ev.clientX > er.right + 80 || ev.clientY < er.top - 48 || ev.clientY > er.bottom + 48) {
        clearDropMarks();
        d.to = -1;
        d.targetGroup = null;
        d.moveToGroup = undefined;
        return;
      }

      clearDropMarks();
      d.to = -1;
      d.targetGroup = null;
      d.moveToGroup = undefined;

      // Сначала проверяем попадание прямо в зону «Без группы» или в заголовок группы
      const ungroupedDrop = el.querySelector('.list-ungrouped-drop');
      if (ungroupedDrop) {
        const ur = ungroupedDrop.getBoundingClientRect();
        if (ur.height > 0 && ev.clientY >= ur.top && ev.clientY <= ur.bottom) {
          ungroupedDrop.classList.add('drop-into');
          d.targetGroup = '';
          return;
        }
      }
      if (opts.onMoveToGroup) {
        for (const h of el.querySelectorAll('.list-group-head')) {
          const hr = h.getBoundingClientRect();
          if (ev.clientY >= hr.top && ev.clientY <= hr.bottom) {
            h.classList.add('drop-into');
            d.targetGroup = h.dataset.group || '';
            return;
          }
        }
      }

      const rows = [...el.querySelectorAll('.ch')].filter((rEl) => rEl.offsetParent !== null);
      if (!rows.length) return;
      let hit = rows[0];
      let best = Infinity;
      for (const rEl of rows) {
        const rr = rEl.getBoundingClientRect();
        const dist = ev.clientY >= rr.top && ev.clientY <= rr.bottom ? 0 : Math.abs(ev.clientY - (rr.top + rr.height / 2));
        if (dist < best) { best = dist; hit = rEl; if (dist === 0) break; }
      }
      const hr = hit.getBoundingClientRect();
      const after = ev.clientY > hr.top + hr.height / 2;
      const from = indexOf(d.id);
      const idx = indexOf(hit.dataset.id);
      let to = idx + (after ? 1 : 0);
      if (from < to) to -= 1;
      const list = items();
      const srcGroup = (list[from] && list[from].group) || '';
      const dstGroup = (list[idx] && list[idx].group) || '';
      if (from >= 0 && idx >= 0 && (to !== from || (opts.onMoveToGroup && srcGroup !== dstGroup))) {
        d.to = to;
        d.moveToGroup = opts.onMoveToGroup && srcGroup !== dstGroup ? (dstGroup || null) : undefined;
        hit.classList.add(after ? 'drop-after' : 'drop-before');
      }
    };
    const onUp = (ev) => { if (ev.pointerId === d.pointerId) d.cleanup(true); };
    const onCancel = (ev) => { if (ev.pointerId === undefined || ev.pointerId === d.pointerId) d.cleanup(false); };
    const onKey = (ev) => { if (ev.key === 'Escape') d.cleanup(false); };
    const onBlur = () => d.cleanup(false);
    d.cleanup = async (commit) => {
      if (drag !== d) return;
      drag = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('keydown', onKey);
      clearDropMarks();
      row.classList.remove('dragging');
      el.classList.remove('list-dragging-grouped');
      document.body.classList.remove('reordering');
      if (d.active) suppressClickUntil = Date.now() + 250;
      if (commit && d.active) {
        try {
          if (d.targetGroup !== null && opts.onMoveToGroup) {
            await opts.onMoveToGroup(d.id, d.targetGroup || null);
          } else if (d.to >= 0 || d.moveToGroup !== undefined) {
            if (d.moveToGroup !== undefined && opts.onMoveToGroup) await opts.onMoveToGroup(d.id, d.moveToGroup);
            const curFrom = indexOf(d.id);
            if (d.to >= 0 && d.to !== curFrom) await opts.onReorder(d.id, d.to);
          }
        } catch (err) {
          opts.onError(err);
        }
        render();
      }
    };
    drag = d;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    window.addEventListener('keydown', onKey);
  }

  function makeRow(item, i) {
    const row = document.createElement('div');
    row.className = 'ch' + (numbered ? '' : ' card');
    row.dataset.id = item.id;

    if (numbered) {
      // цветовой маркер главы: полоса слева
      const mk = document.createElement('span');
      mk.className = 'mk';
      if (item.marker && opts.markerColor) mk.style.background = opts.markerColor(item.marker);
      row.append(mk);
    }

    const lead = document.createElement('span');
    if (numbered) {
      lead.className = 'num';
      // номер всегда по позиции в списке; у «Глава N» номер уже в названии
      lead.textContent = AUTO_TITLE.test(item.title) || !showNumbers() ? '' : `${i + 1}.`;
      if (!lead.textContent) lead.hidden = true;
    } else {
      lead.className = 'ic';
      if (opts.renderIcon) opts.renderIcon(lead, item.icon || '');
      else lead.textContent = item.icon || '';
    }

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = item.title;
    title.setAttribute('translate', 'no');
    title.title = item.title;

    row.append(lead, title);
    if (opts.badge && opts.badge(item)) {
      const star = document.createElement('span');
      star.className = 'star';
      star.textContent = '★';
      star.title = opts.badgeTitle || '';
      row.append(star);
    }

    row.addEventListener('click', (e) => {
      if (Date.now() < suppressClickUntil || row.querySelector('input')) return;
      opts.onOpen(item.id);
      if (e.detail < 2) el.focus();
    });
    if (renameable) {
      row.addEventListener('dblclick', (e) => {
        e.preventDefault();
        startRename(row, item);
      });
      row.addEventListener('pointerup', (e) => {
        if (e.pointerType !== 'touch' || e.isPrimary === false || row.querySelector('input')) return;
        const now = Date.now();
        const key = `row:${item.id}`;
        if (lastTouchTap && lastTouchTap.key === key && now - lastTouchTap.t <= 360 && Math.hypot(e.clientX - lastTouchTap.x, e.clientY - lastTouchTap.y) < 26) {
          lastTouchTap = null;
          startRename(row, item);
        } else {
          lastTouchTap = { key, t: now, x: e.clientX, y: e.clientY };
        }
      });
    }
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      opts.onContext(item, e.clientX, e.clientY);
    });
    if (reorderable) row.addEventListener('pointerdown', (e) => startDrag(e, row, item));

    return row;
  }

  function startRename(row, item, restored) {
    const titleEl = row.querySelector('.title');
    if (!titleEl || row.querySelector('input')) return;

    const input = document.createElement('input');
    input.className = 'rename';
    input.value = restored ? restored.value : item.title;
    input.maxLength = 200;
    titleEl.replaceWith(input);

    let done = false;
    activeRename = { kind: 'item', key: item.id, input, abort: () => { done = true; } };
    const finish = async (commit, refocus) => {
      if (done) return;
      done = true;
      if (activeRename && activeRename.input === input) activeRename = null;
      const value = input.value.trim();
      if (commit && value && value !== item.title) {
        try {
          await opts.onRename(item.id, value);
        } catch (err) {
          opts.onError(err);
        }
      }
      render();
      if (refocus) {
        if (!(commit && opts.onAfterRename && opts.onAfterRename(item.id))) el.focus();
      }
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false, true);
      }
    });
    input.addEventListener('blur', () => finish(true, false));

    input.focus();
    if (restored) {
      try { input.setSelectionRange(restored.start, restored.end); } catch { input.select(); }
    } else {
      input.select();
    }
  }

  function startGroupRename(head, groupName, restored) {
    const titleEl = head.querySelector('.group-title');
    if (!titleEl || head.querySelector('input') || !opts.onRenameGroup) return;

    const input = document.createElement('input');
    input.className = 'rename';
    input.dataset.renameGroup = groupName;
    input.value = restored ? restored.value : groupName;
    input.maxLength = 80;
    titleEl.replaceWith(input);

    let done = false;
    activeRename = { kind: 'group', key: groupName, input, abort: () => { done = true; } };
    const finish = async (commit) => {
      if (done) return;
      done = true;
      if (activeRename && activeRename.input === input) activeRename = null;
      const value = input.value.trim();
      if (commit && value && value !== groupName) {
        try {
          await opts.onRenameGroup(groupName, value);
        } catch (err) {
          opts.onError(err);
        }
      }
      render();
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));

    input.focus();
    if (restored) {
      try { input.setSelectionRange(restored.start, restored.end); } catch { input.select(); }
    } else {
      input.select();
    }
  }

  function renameById(id) {
    if (!renameable) return;
    const row = [...el.querySelectorAll('.ch')].find((r) => r.dataset.id === id);
    const item = items().find((c) => c.id === id);
    if (!row || !item) return;
    const grp = row.closest('.list-group');
    if (grp && grp.classList.contains('collapsed')) {
      grp.classList.remove('collapsed');
      if (opts.onToggleGroup) opts.onToggleGroup(grp.dataset.group, false);
    }
    startRename(row, item);
  }

  function renameGroup(groupName) {
    const head = [...el.querySelectorAll('.list-group-head')].find((h) => h.dataset.group === groupName);
    if (head) startGroupRename(head, groupName);
  }

  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return; // не вмешиваемся, пока идёт переименование
    // ⌘⌫ и ⌃⌫ удаляют так же, как просто Delete
    if ((e.metaKey || e.ctrlKey || e.altKey) && !((e.metaKey || e.ctrlKey) && (e.key === 'Backspace' || e.key === 'Delete'))) return;
    switch (e.key) {
      case 'Enter':
        e.preventDefault();
        if (!e.repeat) opts.onAdd();
        break;
      case 'ArrowDown':
        e.preventDefault();
        opts.onSelectRelative(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        opts.onSelectRelative(-1);
        break;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        if (!e.repeat) opts.onDelete();
        break;
      case 'F2': {
        if (!renameable) break;
        e.preventDefault();
        const id = opts.getSelectedId();
        if (id) renameById(id);
        break;
      }
      case 'Escape':
        if (opts.onEscape && opts.onEscape()) {
          e.preventDefault();
          e.stopPropagation();
        }
        break;
      case 'Tab':
        if (!e.shiftKey && opts.onTab && opts.onTab()) e.preventDefault();
        break;
      default:
    }
  });

  return { render, updateSelection, renameById, renameGroup, el };
}
