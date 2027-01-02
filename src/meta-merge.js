'use strict';
// Слияние project.json, когда он разошёлся на двух устройствах: побеждает наш, но то, что появилось на другом
// устройстве (главы, карточки, заметки, слова словаря), не теряется. Файлы глав и карточек при этом приходят отдельно,
// без записи в списке они выглядели бы «найденными» и теряли название.

const dict = require('./dict');

const LISTS = ['chapters', 'characters', 'places', 'items', 'notes'];
const KNOWN_TOP_KEYS = new Set([
  'app', 'version', 'name', 'mode', 'chapters', 'characters', 'places', 'items', 'notes', 'trash',
  'templates', 'projectGoal', 'analysisSkip', 'words', 'customIcons', 'noteGroups', 'deadline',
  'defaultGoal', 'goalUnit', 'charLimit',
]);

function parse(bytes) {
  try {
    const v = JSON.parse(Buffer.from(bytes).toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/**
 * Возвращает новый текст нашего project.json или null, если сливать нечего.
 * Запись с чужого устройства добавляется, если её id у нас нет ни в списках, ни в корзине (удалённое нами не воскрешаем).
 * Остальное (названия, цели, порядок того, что есть у нас) остаётся нашим.
 */
function mergeMeta(localBytes, remoteBytes) {
  const local = parse(localBytes);
  const remote = parse(remoteBytes);
  if (!local || !remote) return null;
  const out = { ...local };
  let changed = false;

  const ours = (key) => (Array.isArray(local[key]) ? local[key] : []);
  const known = new Set();
  for (const key of LISTS) for (const e of ours(key)) if (e && typeof e.id === 'string') known.add(e.id);
  for (const e of ours('trash')) if (e && typeof e.id === 'string') known.add(e.id);

  for (const key of LISTS) {
    if (!Array.isArray(remote[key])) continue;
    const merged = [...ours(key)];
    const placed = new Set(merged.map((x) => x && x.id));
    let listChanged = false;
    let prev = null;
    for (const e of remote[key]) {
      if (!e || typeof e.id !== 'string') continue;
      if (!known.has(e.id)) {
        // рядом с тем, после чего запись стоит у автора на другом устройстве
        const at = prev ? merged.findIndex((x) => x && x.id === prev) : -1;
        merged.splice(at + 1, 0, e);
        known.add(e.id);
        listChanged = true;
        changed = true;
      } else if (key === 'chapters') {
        // Поэлементное слияние метаданных существующих глав: заполняем пустые поля
        // и объединяем комментарии по id, чтобы правка синопсиса/комментария другой главы не терялась.
        const idx = merged.findIndex((x) => x && x.id === e.id);
        if (idx >= 0 && merged[idx] && typeof merged[idx] === 'object') {
          let cur = merged[idx];
          let entryChanged = false;
          for (const field of ['synopsis', 'notes', 'marker', 'goal']) {
            const localVal = cur[field];
            const remoteVal = e[field];
            const localEmpty = localVal === undefined || localVal === null || localVal === '';
            const remoteFilled = remoteVal !== undefined && remoteVal !== null && remoteVal !== '';
            if (localEmpty && remoteFilled) {
              if (!entryChanged) { cur = { ...cur }; entryChanged = true; }
              cur[field] = remoteVal;
            }
          }
          if (Array.isArray(e.comments) && e.comments.length) {
            const baseComments = Array.isArray(cur.comments) ? cur.comments : [];
            const seenCmt = new Set(baseComments.map((c) => c && c.id).filter(Boolean));
            const extraCmt = [];
            for (const c of e.comments) {
              if (!c || typeof c.id !== 'string' || seenCmt.has(c.id)) continue;
              seenCmt.add(c.id);
              extraCmt.push(c);
            }
            if (extraCmt.length) {
              if (!entryChanged) { cur = { ...cur }; entryChanged = true; }
              cur.comments = [...baseComments, ...extraCmt];
            }
          }
          if (entryChanged) { merged[idx] = cur; listChanged = true; changed = true; }
        }
      }
      if (placed.has(e.id) || merged.some((x) => x && x.id === e.id)) { placed.add(e.id); prev = e.id; }
    }
    if (merged.length !== ours(key).length || listChanged) out[key] = merged;
  }

  if (Array.isArray(remote.trash)) {
    const have = new Set(ours('trash').map((e) => e && e.tid));
    const extra = remote.trash.filter((e) => e && typeof e.tid === 'string' && !have.has(e.tid) && !known.has(e.id));
    if (extra.length) { out.trash = [...ours('trash'), ...extra]; changed = true; }
  }

  const remoteNotes = Array.isArray(remote.notes) ? remote.notes.map((n) => n && typeof n.group === 'string' ? n.group.trim() : '').filter(Boolean) : [];
  if (Array.isArray(remote.noteGroups) || remoteNotes.length) {
    const baseGroups = ours('noteGroups');
    const mergedGroups = [];
    const seenGroups = new Set();
    for (const g of [...baseGroups, ...ours('noteGroups'), ...(Array.isArray(remote.noteGroups) ? remote.noteGroups : []), ...remoteNotes]) {
      const s = typeof g === 'string' ? g.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      if (!s || seenGroups.has(s)) continue;
      seenGroups.add(s);
      mergedGroups.push(s);
      if (mergedGroups.length >= 60) break;
    }
    if (mergedGroups.length > baseGroups.length || (!Array.isArray(local.noteGroups) && mergedGroups.length > 0)) {
      out.noteGroups = mergedGroups;
      changed = true;
    }
  }

  if (Array.isArray(remote.customIcons)) {
    const baseIcons = ours('customIcons');
    const mergedIcons = [];
    const seenIcons = new Set();
    for (const ic of [...baseIcons, ...remote.customIcons]) {
      const s = typeof ic === 'string' ? ic.trim() : '';
      if (!s || seenIcons.has(s)) continue;
      seenIcons.add(s);
      mergedIcons.push(s);
      if (mergedIcons.length >= 120) break;
    }
    if (mergedIcons.length > baseIcons.length || (!Array.isArray(local.customIcons) && mergedIcons.length > 0)) {
      out.customIcons = mergedIcons;
      changed = true;
    }
  }

  // Прямая совместимость формата 1.x+: более высокая version и незнакомые верхнеуровневые поля с другого устройства не теряются.
  if (typeof remote.version === 'number' && Number.isInteger(remote.version) && remote.version > (typeof local.version === 'number' ? local.version : 1)) {
    out.version = remote.version;
    changed = true;
  }
  for (const [k, val] of Object.entries(remote)) {
    if (!KNOWN_TOP_KEYS.has(k) && !Object.hasOwn(out, k)) {
      out[k] = val;
      changed = true;
    }
  }

  const text = changed ? Buffer.from(JSON.stringify(out, null, 2), 'utf8') : null;
  // слова словаря (добавленные на другом устройстве) сливаются тем же проходом
  return dict.mergeMetaWords(text || localBytes, remoteBytes) || text;
}

module.exports = { mergeMeta };
