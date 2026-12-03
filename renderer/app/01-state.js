// ---------- состояние ----------

let project = null;   // { name, chapters: [{ id, title }] }
let currentId = null; // открытый документ
let currentKind = null; // 'chapter' | 'character' | 'place' | 'item' | 'note'
let editor = null;
let loading = false;  // true, пока мы сами подставляем текст (это не правка пользователя)
let dirty = false;    // есть несохранённые изменения
let dirtyId = null;   // в каком документе
let dirtyKind = null;
let saveTimer = null;
let openToken = 0;    // защита от гонок при быстром переключении глав
let busy = false;     // защита от двойного создания
let statusTimer = null;

// Android (35-mobile.js): kbd — подключена физическая клавиатура, drawer — какая панель выехала ('l' | 'r' | null).
// Состояние объявлено здесь, чтобы быть доступным до запуска init() в 99-boot.js.
const MOB = { kbd: false, drawer: null };

// Окно «Синхронизация…» с сетевой папкой (36-dav.js): session — вход, выполненный в главном процессе; mode — 'link' (связать открытый проект) или 'open' (открыть проект из папки).
const DAV = { session: null, label: '', mode: 'link', lastError: '' };

// Не системный alert(): он блокирует всю страницу, и в окне Tauri диалог может оказаться незаметным — программа выглядит зависшей.
function showError(message) {
  const text = tdom(message);
  try {
    const dlg = document.getElementById('errorDialog');
    dlg.querySelector('#errorDialogText').textContent = text;
    if (!dlg.open) dlg.showModal();
  } catch (e) {
    console.error(text);
  }
}

// ---------- комментарии к фрагментам (логика в 34-comments.js) ----------
const CMT_CTX = 30;
const CMT_MAX_QUOTE = 2000;
let cmtList = [];        // комментарии открытой главы
let cmtChapter = null;   // глава, которой они принадлежат
let cmtDirty = false;
let cmtTimer = null;
let cmtRefreshTimer = null;
let cmtPending = null;   // выделение, к которому пишется новый комментарий
let cmtEditing = null;   // id комментария, который правится в списке
let cmtActive = null;
