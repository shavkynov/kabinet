'use strict';

// Что показать при входе в проект: последнюю открытую главу, доску глав или первую главу.
// Последняя глава запоминается на устройстве (в самом проекте ничего не пишется и не синхронизируется).

const START_VALUES = ['last', 'board', 'first'];
const MAX_REMEMBERED = 50;

const isStart = (v) => START_VALUES.includes(v);

/**
 * Куда перейти при открытии проекта.
 * setting — 'last' | 'board' | 'first'; chapters — главы проекта; lastId — запомненная глава (или null).
 * Возвращает { board: true }, { chapterId } или null, если глав нет.
 */
function startTarget(setting, chapters, lastId) {
  const list = Array.isArray(chapters) ? chapters : [];
  if (setting === 'board') return { board: true };
  if (list.length === 0) return null;
  if (setting === 'first') return { chapterId: list[0].id };
  const found = lastId && list.find((c) => c && c.id === lastId);
  return { chapterId: found ? found.id : list[0].id };
}

/** Запоминает главу для проекта; новые записи идут в конец, старые вытесняются. */
function rememberChapter(map, projectName, chapterId) {
  const out = map && typeof map === 'object' && !Array.isArray(map) ? { ...map } : {};
  if (typeof projectName !== 'string' || !projectName || typeof chapterId !== 'string' || !chapterId) return out;
  delete out[projectName];
  out[projectName] = chapterId;
  const keys = Object.keys(out);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED))) delete out[k];
  return out;
}

module.exports = { START_VALUES, isStart, startTarget, rememberChapter };
