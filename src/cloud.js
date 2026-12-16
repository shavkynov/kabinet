'use strict';

// Общие имена для замка «проект открыт на другом устройстве». Сам замок пишет и читает связь с Яндекс Диском
// (davlink на ПК, backend на телефоне) в папку синхронизации.

const os = require('os');

const LOCK_FILE = 'kabinet.lock';
const LOCK_FRESH_MS = 3 * 60 * 1000;
// Часы устройств могут расходиться. Замок «из будущего» дальше этого допуска считаем следом сбитых часов,
// а не живой работой: иначе он «свежий», пока чужие часы не догонят наши.
const LOCK_SKEW_MS = 5 * 60 * 1000;
const deviceName = () => os.hostname();

/**
 * Чужой ли свежий замок. raw — содержимое kabinet.lock, me — имя этого устройства, now — текущее время.
 * Возвращает raw для чужого и свежего замка, иначе null (свой, устаревший, битый или с часов «из будущего»).
 */
function foreignLock(raw, me, now) {
  if (!raw || typeof raw.device !== 'string' || !Number.isFinite(raw.time)) return null;
  if (raw.device === me) return null;
  const age = now - raw.time;
  if (age < -LOCK_SKEW_MS || age >= LOCK_FRESH_MS) return null;
  return raw;
}

module.exports = { LOCK_FILE, LOCK_FRESH_MS, LOCK_SKEW_MS, deviceName, foreignLock };
