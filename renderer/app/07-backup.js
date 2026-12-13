// ---------- резервные копии ----------

async function backupNow() {
  try {
    await flush();
    const name = await api.backupNow();
    setStatus('ok', name ? 'Копия создана' : 'С прошлой копии ничего не изменилось');
  } catch (err) {
    showError(err.message);
  }
}

async function restoreBackupNow() {
  if (!project || typeof api.restoreBackupInteractive !== 'function') return;
  try {
    if (!(await flush())) return;
    const files = await api.restoreBackupInteractive();
    if (!files) return;
    const fresh = await api.reloadProject();
    if (fresh) enterProject(fresh);
    setStatus('ok', t('Проект восстановлен из резервной копии'));
  } catch (err) {
    showError(err.message);
  }
}

