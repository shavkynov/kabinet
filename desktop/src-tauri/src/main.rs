#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Кабинет на Tauri: этап 1 — ядро (проекты, главы, корзина, недавние). Интерфейс тот же, что у JS-версии;
// он вызывает единственную команду `call(channel, args)`, как раньше ipcRenderer.invoke(channel, ...args).
use kabinet_core::davapi::DavApi;
use kabinet_core::davlink::{DavLink, Event, Secret};
use kabinet_core::{applog, backup, export, exporttarget, import, mentions, searchreplace, store, updates};
use kabinet_core::style_parser::StyleParser;
use kabinet_core::offline_spell::{resolve_dict_dir, OfflineSpell};
use kabinet_core::check::CheckApi;
use kabinet_core::media;
use kabinet_core::stats;
mod spell;
mod native_sound;
use kabinet_core::http::{Http, Retrying, UreqHttp};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;

/// Пароль облака лежит в связке ключей системы; в файле связей остаётся только ссылка «kr:…» / «st:…» / «mem:…».
struct KeyringSecret {
    #[cfg(not(any(windows, target_os = "macos")))]
    data_dir: PathBuf,
    #[cfg(not(any(windows, target_os = "macos")))]
    mem: Mutex<std::collections::HashMap<String, String>>,
}

#[cfg(any(windows, target_os = "macos"))]
impl KeyringSecret {
    fn new(_data_dir: &Path) -> Self { Self {} }
}

#[cfg(not(any(windows, target_os = "macos")))]
impl KeyringSecret {
    fn new(data_dir: &Path) -> Self {
        Self { data_dir: data_dir.to_path_buf(), mem: Mutex::new(std::collections::HashMap::new()) }
    }

    fn key_hash(key: &str) -> String {
        kabinet_core::foldersync::hash_bytes(key.as_bytes())
    }

    fn secret_file(&self, name: &str) -> Option<PathBuf> {
        if name.is_empty() || name.len() > 64 || !name.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some(self.data_dir.join("secrets").join(name))
    }

    fn secret_tool_store(key: &str, pass: &str) -> Result<(), String> {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new("secret-tool")
            .args(["store", "--label=Кабинет: сетевая папка", "service", "kabinet-dav", "key", key])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(pass.as_bytes()).map_err(|e| e.to_string())?;
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        if status.success() { Ok(()) } else { Err("secret-tool завершился с ошибкой".into()) }
    }

    fn secret_tool_lookup(key: &str) -> Result<String, String> {
        let out = std::process::Command::new("secret-tool")
            .args(["lookup", "service", "kabinet-dav", "key", key])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() { return Err("Запись не найдена в связке ключей.".into()); }
        let mut val = String::from_utf8(out.stdout).map_err(|e| e.to_string())?;
        if val.ends_with('\n') { val.pop(); }
        Ok(val)
    }

    fn secret_tool_clear(key: &str) {
        let _ = std::process::Command::new("secret-tool")
            .args(["clear", "service", "kabinet-dav", "key", key])
            .output();
    }
}

#[cfg(any(windows, target_os = "macos"))]
impl Secret for KeyringSecret {
    fn seal(&self, key: &str, pass: &str) -> Result<String, String> {
        let e = keyring::Entry::new("Кабинет: сетевая папка", key).map_err(|e| e.to_string())?;
        e.set_password(pass).map_err(|e| format!("Не удалось сохранить пароль в защищённом хранилище системы: {}", e))?;
        Ok(format!("kr:{}", key))
    }
    fn open(&self, key: &str, sealed: &str) -> Result<String, String> {
        if !sealed.starts_with("kr:") { return Err("Пароль не найден в защищённом хранилище.".into()); }
        keyring::Entry::new("Кабинет: сетевая папка", key).and_then(|e| e.get_password()).map_err(|e| e.to_string())
    }
    fn forget(&self, key: &str) {
        if let Ok(e) = keyring::Entry::new("Кабинет: сетевая папка", key) { let _ = e.delete_credential(); }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
impl Secret for KeyringSecret {
    fn seal(&self, key: &str, pass: &str) -> Result<String, String> {
        let hash = Self::key_hash(key);
        if Self::secret_tool_store(key, pass).is_ok() {
            if let Ok(mut g) = self.mem.lock() { g.remove(&hash); }
            if let Some(file) = self.secret_file(&hash) { let _ = std::fs::remove_file(file); }
            return Ok(format!("st:{}", key));
        }
        // Если системная связка ключей (secret-tool / libsecret) недоступна, не пишем токен на диск
        // в открытом виде — храним только в памяти текущего процесса до закрытия программы.
        self.mem.lock().map_err(|_| "Внутренняя ошибка хранилища.".to_string())?.insert(hash.clone(), pass.to_string());
        if let Some(file) = self.secret_file(&hash) { let _ = std::fs::remove_file(file); }
        applog::warn("Связка ключей Linux (secret-tool / libsecret) недоступна: данные входа сохранены только в памяти до закрытия программы.");
        Ok(format!("mem:{}", hash))
    }
    fn open(&self, key: &str, sealed: &str) -> Result<String, String> {
        if sealed.starts_with("st:") {
            return Self::secret_tool_lookup(key);
        }
        if let Some(hash) = sealed.strip_prefix("mem:") {
            if let Ok(g) = self.mem.lock() {
                if let Some(v) = g.get(hash) { return Ok(v.clone()); }
            }
            return Err("Вход действовал только до закрытия программы, так как системная связка ключей Linux (secret-tool) недоступна. Войдите в Яндекс Диск заново.".into());
        }
        if let Some(hash) = sealed.strip_prefix("fs:") {
            // Однократная миграция со старого резервного файла (0.44.2): читаем, переносим в связку/память и стираем файл с диска.
            if let Ok(g) = self.mem.lock() {
                if let Some(v) = g.get(hash) { return Ok(v.clone()); }
            }
            let file = self.secret_file(hash).ok_or_else(|| "Неверная ссылка на данные входа.".to_string())?;
            let val = std::fs::read_to_string(&file).map_err(|_| "Пароль не найден в защищённом хранилище.".to_string())?;
            let _ = Self::secret_tool_store(key, &val);
            if let Ok(mut g) = self.mem.lock() { g.insert(hash.to_string(), val.clone()); }
            let _ = std::fs::remove_file(&file);
            return Ok(val);
        }
        Err("Пароль не найден в защищённом хранилище.".into())
    }
    fn forget(&self, key: &str) {
        Self::secret_tool_clear(key);
        let hash = Self::key_hash(key);
        if let Ok(mut g) = self.mem.lock() { g.remove(&hash); }
        if let Some(file) = self.secret_file(&hash) {
            let _ = std::fs::remove_file(file);
        }
    }
}

fn load_ui_lang(data: &Path) -> bool {
    std::fs::read_to_string(data.join("ui.json")).ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("lang").and_then(|x| x.as_str()).map(|s| s == "en"))
        .unwrap_or(false)
}

fn save_ui_lang(data: &Path, lang: &str) {
    let _ = std::fs::create_dir_all(data);
    let mut obj = std::fs::read_to_string(data.join("ui.json")).ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    obj.insert("lang".into(), json!(if lang == "en" { "en" } else { "ru" }));
    if let Ok(text) = serde_json::to_string_pretty(&Value::Object(obj)) {
        let _ = store::write_atomic(&data.join("ui.json"), &text);
    }
}

fn device_name() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).or_else(|_| std::env::var("HOST")).unwrap_or_else(|_| "Компьютер".into())
}

fn open_path(p: &Path) {
    #[cfg(windows)] { let _ = std::process::Command::new("explorer").arg(p).spawn(); }
    #[cfg(target_os = "macos")] { let _ = std::process::Command::new("open").arg(p).spawn(); }
    #[cfg(not(any(windows, target_os = "macos")))] { let _ = std::process::Command::new("xdg-open").arg(p).spawn(); }
}

/// Копия проекта в папку копий (внутри проекта или, для облачных папок, в данных приложения).
fn backup_now(app: &tauri::AppHandle, dir: &Path) -> Result<Option<String>, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    backup::make_backup(dir, &backup::backup_root(&data, dir), None)
}

/// Естественный порядок имён: «глава 2» раньше «глава 10».
fn natural_key(name: &str) -> Vec<(bool, u64, String)> {
    let mut out = Vec::new();
    let mut digits = String::new();
    let mut text = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_digit() {
            if !text.is_empty() { out.push((false, 0, std::mem::take(&mut text))); }
            digits.push(c);
        } else {
            if !digits.is_empty() { out.push((true, digits.parse().unwrap_or(0), String::new())); digits.clear(); }
            text.push(c);
        }
    }
    if !digits.is_empty() { out.push((true, digits.parse().unwrap_or(0), String::new())); }
    if !text.is_empty() { out.push((false, 0, text)); }
    out
}

/// Язык интерфейса: нужен для поиска в Википедии.
static LANG_EN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Адрес поиска для слова (поисковые системы зашиты в код: наружу открываются только они). Порт src/searchengines.js.
fn search_url(engine: &str, text: &str, en: bool) -> Option<String> {
    let q: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    if q.trim().is_empty() { return None; }
    let base = match engine {
        "yandex" => "https://yandex.ru/search/?text=".to_string(),
        "duckduckgo" => "https://duckduckgo.com/?q=".into(),
        "bing" => "https://www.bing.com/search?q=".into(),
        "wikipedia" => format!("https://{}.wikipedia.org/w/index.php?search=", if en { "en" } else { "ru" }),
        _ => "https://www.google.com/search?q=".into(),
    };
    Some(format!("{}{}", base, url::form_urlencoded::byte_serialize(q.as_bytes()).collect::<String>().replace('+', "%20")))
}

fn open_url(url: &str) {
    // Не через «cmd /C start»: в адресе входа Яндекса есть «&», и cmd принял бы его за конец команды.
    #[cfg(windows)] { let _ = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn(); }
    #[cfg(target_os = "macos")] { let _ = std::process::Command::new("open").arg(url).spawn(); }
    #[cfg(not(any(windows, target_os = "macos")))] { let _ = std::process::Command::new("xdg-open").arg(url).spawn(); }
}

/// Полный экран. F11 приходит дважды (ускоритель меню и клавиша из окна), поэтому повтор в пределах 300 мс игнорируется.
/// На Windows и Linux в полном экране полоска меню прячется; Alt (см. peek_menu) показывает её на время.
fn toggle_fullscreen(app: &tauri::AppHandle) {
    static LAST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    if now.saturating_sub(LAST.swap(now, std::sync::atomic::Ordering::SeqCst)) < 300 { return; }
    if let Some(w) = app.get_webview_window("main").or_else(|| app.webview_windows().into_values().next()) {
        let on = w.is_fullscreen().unwrap_or(false);
        let _ = w.set_fullscreen(!on);
        #[cfg(not(target_os = "macos"))]
        { if on { let _ = w.show_menu(); } else { let _ = w.hide_menu(); } }
    }
}

/// Alt в полном экране: показать или спрятать полоску меню (вне полного экрана ничего не делает).
fn peek_menu(app: &tauri::AppHandle) {
    #[cfg(not(target_os = "macos"))]
    if let Some(w) = app.get_webview_window("main").or_else(|| app.webview_windows().into_values().next()) {
        if w.is_fullscreen().unwrap_or(false) {
            if w.is_menu_visible().unwrap_or(false) { let _ = w.hide_menu(); } else { let _ = w.show_menu(); }
        }
    }
    #[cfg(target_os = "macos")]
    let _ = app;
}

/// Выполнить системную проверку орфографии там, где это разрешено: на macOS в главном потоке, иначе в рабочем.
async fn spell_run<T: Send + 'static>(app: &tauri::AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || { let _ = tx.send(f()); }).ok()?;
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(2)).ok()).await.ok().flatten()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(f).await.ok()
    }
}

/// Пункт меню. Если сочетание клавиш система не приняла, пункт всё равно создаётся (без сочетания): меню не должно ломать запуск.
fn menu_item(app: &tauri::AppHandle, id: &str, label: &str, accel: Option<&str>) -> tauri::Result<tauri::menu::MenuItem<tauri::Wry>> {
    use tauri::menu::MenuItemBuilder;
    if let Some(a) = accel {
        if let Ok(item) = MenuItemBuilder::with_id(id, label).accelerator(a).build(app) { return Ok(item); }
    }
    MenuItemBuilder::with_id(id, label).build(app)
}

/// Подпись пункта меню на выбранном языке интерфейса (английские подписи — из того же словаря, что и у окна).
fn mt(ru: &str) -> String {
    if !LANG_EN.load(std::sync::atomic::Ordering::SeqCst) { return ru.to_string(); }
    match ru {
        "Вид" => "View",
        "Бумага" => "Paper",
        "Графит" => "Graphite",
        "Как в системе" => "Match system",
        "Кофе" => "Coffee",
        "Лес" => "Forest",
        "Песок" => "Sand",
        "Полночь" => "Midnight",
        "Пудра" => "Rose",
        "Сепия" => "Sepia",
        "Снежная" => "Snow",
        "Темы" => "Themes",
        "Темы и бумага…" => "Themes and paper…",
        "Тёплая тьма" => "Warm dark",
        "Чернильная ночь" => "Ink night",
        "Шалфей" => "Sage",
        "Восстановить из копии…" => "Restore from backup…",
        "Вставить" => "Paste",
        "Выделить всё" => "Select all",
        "Вырезать" => "Cut",
        "Выход" => "Exit",
        "Где взять новые версии…" => "Where to get new versions…",
        "Где хранятся копии…" => "Where backups are stored…",
        "Завершить «Кабинет»" => "Quit Kabinet",
        "Закрыть окно" => "Close window",
        "Закрыть проект" => "Close project",
        "Звуки клавиш вкл / выкл" => "Key sounds on / off",
        "Импорт глав…" => "Import chapters…",
        "Кабинет" => "Kabinet",
        "Копировать" => "Copy",
        "Новый проект…" => "New project…",
        "О программе «Кабинет»" => "About Kabinet",
        "Окно" => "Window",
        "Орфография при наборе вкл / выкл" => "Spelling as you type on / off",
        "Открыть папку журнала" => "Open the log folder",
        "Открыть папку копий" => "Open the backups folder",
        "Открыть проект…" => "Open project…",
        "Отменить" => "Undo",
        "Переименовать проект…" => "Rename project…",
        "Повторить" => "Redo",
        "Поиск и замена…" => "Find and replace…",
        "Поиск по проекту…" => "Search project…",
        "Показать / скрыть панель глав" => "Show / hide chapter panel",
        "Показать все" => "Show All",
        "Полный экран" => "Full screen",
        "Правка" => "Edit",
        "Проверить обновления…" => "Check for updates…",
        "Проверить текст главы…" => "Check chapter text…",
        "Режим вызова…" => "Challenge mode…",
        "Режим «печатная машинка»" => "Typewriter mode",
        "Резервные копии" => "Backups",
        "Русский" => "Russian",
        "Свернуть" => "Minimize",
        "Сделать копию сейчас" => "Make a backup now",
        "Синхронизация…" => "Sync…",
        "Синхронизировать сейчас" => "Sync Now",
        "Скрытые символы" => "Hidden characters",
        "Скрыть «Кабинет»" => "Hide Kabinet",
        "Скрыть остальные" => "Hide Others",
        "Сообщить об ошибке или идее…" => "Report a bug or suggest an idea…",
        "Справка" => "Help",
        "Текст и оформление…" => "Text and appearance…",
        "Только лист" => "Page only",
        "Файл" => "File",
        "Фокус на абзаце" => "Paragraph focus",
        "Фоновый эмбиент вкл / выкл" => "Background ambient on / off",
        "Шаблоны карточек…" => "Card templates…",
        "Экспорт проекта…" => "Export project…",
        "Экспортировать главу…" => "Export chapter…",
        "Язык интерфейса" => "Interface language",
        _ => ru,
    }.to_string()
}

/// Главное меню. Пункты «ui:…» передаются окну событием с тем же именем.
fn build_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, SubmenuBuilder};
    let mac = cfg!(target_os = "macos");
    let it = |id: &str, label: &str, accel: Option<&str>| menu_item(app, id, &mt(label), accel);

    let lang = SubmenuBuilder::new(app, &mt("Язык интерфейса"))
        .item(&it("lang:ru", "Русский", None)?)
        .item(&it("lang:en", "English", None)?)
        .build()?;
    let about = it("app:about", "О программе «Кабинет»", None)?;
    let backups = SubmenuBuilder::new(app, &mt("Резервные копии"))
        .item(&it("ui:backupNow", "Сделать копию сейчас", None)?)
        .item(&it("ui:restoreBackup", "Восстановить из копии…", None)?)
        .item(&it("backup:info", "Где хранятся копии…", None)?)
        .item(&it("ui:openBackups", "Открыть папку копий", None)?)
        .build()?;

    let mut file = SubmenuBuilder::new(app, &mt("Файл"))
        .item(&it("ui:newProject", "Новый проект…", Some("CmdOrCtrl+N"))?)
        .item(&it("ui:openProject", "Открыть проект…", Some("CmdOrCtrl+O"))?)
        .item(&it("ui:importFiles", "Импорт глав…", None)?)
        .separator()
        .item(&it("ui:export", "Экспорт проекта…", Some("CmdOrCtrl+E"))?)
        .item(&it("ui:exportChapter", "Экспортировать главу…", Some("CmdOrCtrl+Shift+E"))?)
        .separator()
        .item(&it("ui:openTemplates", "Шаблоны карточек…", None)?)
        .item(&backups)
        .item(&it("ui:openSync", "Синхронизация…", None)?)
        .item(&it("ui:syncNow", "Синхронизировать сейчас", Some(if mac { "Cmd+Shift+S" } else { "F5" }))?)
        .separator()
        .item(&it("ui:renameProject", "Переименовать проект…", None)?)
        .item(&it("ui:closeProject", "Закрыть проект", Some("CmdOrCtrl+Shift+W"))?)
        .close_window_with_text(&mt("Закрыть окно"));
    if !mac { file = file.separator().item(&lang).item(&about).separator().quit_with_text(&mt("Выход")); }
    let file = file.build()?;

    let edit = SubmenuBuilder::new(app, &mt("Правка"))
        .undo_with_text(&mt("Отменить"))
        .redo_with_text(&mt("Повторить"))
        .separator()
        .cut_with_text(&mt("Вырезать"))
        .copy_with_text(&mt("Копировать"))
        .paste_with_text(&mt("Вставить"))
        .select_all_with_text(&mt("Выделить всё"))
        .separator()
        .item(&it("ui:openCheck", "Проверить текст главы…", Some("CmdOrCtrl+Shift+L"))?)
        .item(&it("ui:toggleSpell", "Орфография при наборе вкл / выкл", None)?)
        .build()?;

    let view = SubmenuBuilder::new(app, &mt("Вид"))
        .item(&it("ui:openSearch", "Поиск и замена…", Some("CmdOrCtrl+F"))?)
        .separator()
        .item(&it("ui:toggleSidebar", "Показать / скрыть панель глав", Some("CmdOrCtrl+\\"))?)
        .item(&it("ui:toggleFocus", "Только лист", Some("CmdOrCtrl+Shift+F"))?)
        .item(&it("ui:openChallenge", "Режим вызова…", None)?)
        .item(&it("ui:toggleTypewriter", "Режим «печатная машинка»", Some("CmdOrCtrl+Shift+T"))?)
        .item(&it("ui:toggleParaFocus", "Фокус на абзаце", None)?)
        .item(&it("ui:toggleMarks", "Скрытые символы", Some("CmdOrCtrl+Shift+8"))?)
        .item(&it("ui:toggleSound", "Звуки клавиш вкл / выкл", Some("CmdOrCtrl+Shift+M"))?)
        .item(&it("ui:toggleAmbient", "Фоновый эмбиент вкл / выкл", Some("CmdOrCtrl+Shift+A"))?)
        .item(&it("ui:openSettings", "Текст и оформление…", Some("CmdOrCtrl+,"))?)
        .separator()
        .item(&it("app:fullscreen", "Полный экран", Some(if mac { "Ctrl+Cmd+F" } else { "F11" }))?)
        .build()?;

    let themes = SubmenuBuilder::new(app, &mt("Темы"))
        .item(&it("ui:openThemes", "Темы и бумага…", None)?)
        .separator()
        .item(&it("theme:system", "Как в системе", None)?)
        .separator()
        .item(&it("theme:light", "Бумага", None)?)
        .item(&it("theme:light-sepia", "Сепия", None)?)
        .item(&it("theme:light-snow", "Снежная", None)?)
        .item(&it("theme:light-sage", "Шалфей", None)?)
        .item(&it("theme:light-sand", "Песок", None)?)
        .item(&it("theme:light-rose", "Пудра", None)?)
        .separator()
        .item(&it("theme:dark", "Тёплая тьма", None)?)
        .item(&it("theme:dark-oled", "Чернильная ночь", None)?)
        .item(&it("theme:dark-graphite", "Графит", None)?)
        .item(&it("theme:dark-forest", "Лес", None)?)
        .item(&it("theme:dark-midnight", "Полночь", None)?)
        .item(&it("theme:dark-ember", "Кофе", None)?)
        .build()?;

    let updates = SubmenuBuilder::new(app, &mt("Справка"))
        .item(&it("ui:feedback", "Сообщить об ошибке или идее…", None)?)
        .item(&it("log:folder", "Открыть папку журнала", None)?)
        .separator()
        .item(&it("ui:checkUpdates", "Проверить обновления…", None)?)
        .item(&it("app:updates", "Где взять новые версии…", None)?)
        .build()?;
    let window = SubmenuBuilder::new(app, &mt("Окно")).minimize_with_text(&mt("Свернуть")).build()?;

    let mut menu = MenuBuilder::new(app);
    if mac {
        let app_menu = SubmenuBuilder::new(app, &mt("Кабинет")).item(&about).separator().item(&lang).separator().hide_with_text(&mt("Скрыть «Кабинет»")).hide_others_with_text(&mt("Скрыть остальные")).show_all_with_text(&mt("Показать все")).separator().quit_with_text(&mt("Завершить «Кабинет»")).build()?;
        menu = menu.item(&app_menu);
    }
    menu.item(&file).item(&edit).item(&view).item(&themes).item(&updates).item(&window).build()
}

fn on_menu(app: &tauri::AppHandle, id: &str) {
    match id {
        "lang:ru" => { let _ = app.emit("ui:setLang", "ru"); }
        "lang:en" => { let _ = app.emit("ui:setLang", "en"); }
        "app:about" => { let _ = app.emit("ui:openAbout", ()); }
        "log:folder" => { if let Some(d) = applog::folder() { open_path(&d); } }
        "app:updates" => open_url("https://github.com/shavkynov/kabinet/releases"),
        "app:fullscreen" => toggle_fullscreen(&app),
        "app:menuPeek" => peek_menu(&app),
        "backup:info" => {
            // Текст о месте хранения копий берётся из существующего раздела «Резервные копии».
            // Путь вычисляется ровно той же `backup_root`, что и `make_backup`, — в интерфейсе алгоритм не дублируется.
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                let dir = app2.state::<AppState>().current.lock().ok().and_then(|g| g.clone());
                let text = match dir {
                    Some(dir) => match app2.path().app_data_dir() {
                        Ok(data) => {
                            let folder = backup::backup_root(&data, &dir);
                            format!("Автоматические копии: до 30 на этом устройстве\n\nПапка копий: {}", folder.display())
                        }
                        Err(e) => format!("Не удалось определить папку копий: {}", e),
                    },
                    None => "Откройте проект, чтобы узнать папку его резервных копий.".to_string(),
                };
                rfd::AsyncMessageDialog::new().set_title("Резервные копии").set_description(text).show().await;
            });
        }
        "backup:restore" => {
            // Восстановление из копии без участия renderer: меню → нативный выбор копии → согласованное восстановление.
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                let dav = app2.state::<Arc<DavApi>>().inner().clone();
                let state = app2.state::<AppState>();
                let Ok(dir) = current_dir(&state) else { return; };
                let _ = restore_interactive(&app2, dir, dav).await;
            });
        }
        other if other.starts_with("theme:") => { let _ = app.emit("ui:pickTheme", &other[6..]); }
        other if other.starts_with("ui:") => { let _ = app.emit(other, ()); }
        _ => {}
    }
}

fn reveal(p: &Path) {
    #[cfg(windows)] { let _ = std::process::Command::new("explorer").arg(format!("/select,{}", p.display())).spawn(); }
    #[cfg(target_os = "macos")] { let _ = std::process::Command::new("open").arg("-R").arg(p).spawn(); }
    #[cfg(not(any(windows, target_os = "macos")))] { if let Some(d) = p.parent() { open_path(d); } }
}

/// Остановить обмен с облаком прежнего проекта и запустить для нового, если он связан.
/// Остановка ограниченная: незавершённый проход не забыт (учитывается в DavLink) и новых записей не делает.
async fn switch_sync(dav: &Arc<DavApi>, dir: Option<PathBuf>) {
    let d = dav.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let _ = d.link.stop();
        if let Some(dir) = dir { d.link.start(&dir); }
    }).await;
}

/// Как switch_sync, но перед остановкой прежний проект отдаёт облаку последние правки
/// (закрытие проекта, переход к другому). Не дольше 20 с; при сбое — нативное предупреждение,
/// правки остаются на диске и уйдут при следующем открытии.
async fn push_then_switch(dav: &Arc<DavApi>, dir: Option<PathBuf>) {
    let d = dav.clone();
    let failed = tauri::async_runtime::spawn_blocking(move || d.link.push_and_stop(std::time::Duration::from_secs(20))).await.ok().flatten();
    if let Some(why) = failed {
        applog::warn(format!("финальная выгрузка перед закрытием проекта: {}", why));
        let text = format!("Проект сохранён на этом компьютере, но последние правки в облако не отправлены: {}.\n\nОни уйдут, когда вы снова откроете этот проект здесь. На других устройствах пока будет прежняя версия.", why);
        rfd::AsyncMessageDialog::new().set_level(rfd::MessageLevel::Warning).set_title("Синхронизация").set_description(text).show().await;
    }
    switch_sync(dav, dir).await;
}

/// Выбор копии нативным диалогом и согласованное восстановление (обмен на время восстановления останавливается).
async fn restore_interactive(app: &tauri::AppHandle, dir: PathBuf, dav: Arc<DavApi>) -> Result<Option<Vec<String>>, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let root = backup::backup_root(&data, &dir);
    let picked = rfd::AsyncFileDialog::new().set_title("Выберите резервную копию").set_directory(&root).pick_folder().await;
    let Some(folder) = picked else { return Ok(None) };
    let name = folder.path().file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if name.is_empty() { return Ok(None); }
    switch_sync(&dav, None).await;
    let d = dir.clone();
    let result = tauri::async_runtime::spawn_blocking(move || backup::restore_backup(&d, &root, &name)).await.map_err(|e| e.to_string())?;
    switch_sync(&dav, Some(dir)).await;
    let files = result?;
    let _ = app.emit("sync:changed", &files);
    Ok(Some(files))
}

#[derive(Default)]
struct AppState {
    current: Mutex<Option<PathBuf>>,
    watcher: Mutex<Option<kabinet_core::watcher::Watcher>>,
    /// Окно уже дописало несохранённое и теперь закрывается по-настоящему.
    closing: std::sync::atomic::AtomicBool,
    quit_requested: std::sync::atomic::AtomicBool,
    on_external: std::sync::OnceLock<Arc<dyn Fn(Vec<String>) + Send + Sync>>,
}

/// Режим окна по id темы (см. src/themes.js): `light*` — светлый, `dark*` — тёмный, иначе системный.
fn window_theme(id: &str) -> Option<tauri::Theme> {
    if id == "light" || id.starts_with("light-") { Some(tauri::Theme::Light) }
    else if id == "dark" || id.starts_with("dark-") { Some(tauri::Theme::Dark) }
    else { None }
}

fn arg_str(args: &[Value], i: usize) -> Result<String, String> {
    match args.get(i) {
        Some(Value::String(s)) => Ok(s.clone()),
        Some(Value::Number(n)) => Ok(n.to_string()),
        _ => Err("Неверные параметры вызова.".to_string()),
    }
}

fn arg_opt_str(args: &[Value], i: usize) -> Option<String> {
    args.get(i).and_then(|v| v.as_str()).map(|s| s.to_string())
}

fn recents_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("Нет папки данных приложения: {}", e))?;
    Ok(dir.join("recents.json"))
}

fn current_dir(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    state.current.lock().map_err(|_| "Внутренняя ошибка состояния.".to_string())?
        .clone().ok_or_else(|| "Проект не открыт.".to_string())
}

fn set_current(state: &State<'_, AppState>, dir: Option<PathBuf>) {
    // Наблюдатель за внешними правками файлов (облако принесло изменения, другая программа).
    if let Ok(mut w) = state.watcher.lock() {
        *w = match (&dir, state.on_external.get()) {
            (Some(d), Some(cb)) => Some(kabinet_core::watcher::Watcher::start(d, cb.clone(), std::time::Duration::from_millis(800), std::time::Duration::from_secs(5))),
            _ => None,
        };
    }
    if let Ok(mut g) = state.current.lock() { *g = dir; }
}

async fn open_at(app: &tauri::AppHandle, state: &State<'_, AppState>, dav: &Arc<DavApi>, dir: &Path) -> Result<Value, String> {
    let proj = store::open_project(dir)?;
    // Прежний проект отдаёт правки облаку, пока он ещё текущий: его события не уходят чужому проекту.
    push_then_switch(dav, None).await;
    set_current(state, Some(dir.to_path_buf()));
    let _ = backup_now(app, dir);
    switch_sync(dav, Some(dir.to_path_buf())).await;
    let name = proj["name"].as_str().unwrap_or("");
    store::recents_add(&recents_file(app)?, &dir.to_string_lossy(), name)?;
    Ok(proj)
}

fn existing_dir_or_parent(p: &Path) -> Option<PathBuf> {
    if p.is_dir() { return Some(p.to_path_buf()); }
    p.parent().filter(|parent| parent.is_dir()).map(|parent| parent.to_path_buf())
}

fn default_projects_parent(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(rf) = recents_file(app) {
        if let Some(arr) = store::recents_list(&rf).as_array() {
            for it in arr {
                if let Some(parent) = it["path"].as_str().and_then(|p| Path::new(p).parent()).filter(|p| p.is_dir()) {
                    return Ok(parent.to_path_buf());
                }
            }
        }
    }
    if let Ok(doc) = app.path().document_dir().or_else(|_| app.path().home_dir()) {
        return Ok(doc.join("Кабинет"));
    }
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("Проекты"))
}

async fn pick_folder(title: &str, start_dir: Option<&Path>) -> Option<PathBuf> {
    let mut dlg = rfd::AsyncFileDialog::new().set_title(title);
    if let Some(dir) = start_dir.and_then(existing_dir_or_parent) {
        dlg = dlg.set_directory(dir);
    }
    dlg.pick_folder().await.map(|h| h.path().to_path_buf())
}

#[tauri::command]
async fn call(app: tauri::AppHandle, state: State<'_, AppState>, dav: State<'_, Arc<DavApi>>, chk: State<'_, Arc<CheckApi>>, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let name = channel.clone();
    let result = dispatch(app, state, dav, chk, channel, args).await;
    // Любая ошибка команды попадает в журнал (кроме самих записей журнала).
    if let Err(e) = &result { if !name.starts_with("log:") { applog::error(format!("{}: {}", name, e)); } }
    result
}

/// Текст обращения: сообщение пользователя, сведения о системе и (по желанию) журнал.
fn feedback_report(kind: &str, text: &str, with_log: bool) -> String {
    let mut out = format!(
        "Тип: {}\nВерсия: {}\nСистема: {} {}\n\nСообщение:\n{}\n",
        kind, env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH, text.trim()
    );
    if with_log {
        out.push_str("\n--- Журнал приложения (последние события) ---\n");
        let log = applog::read_tail(90 * 1024);
        out.push_str(if log.trim().is_empty() { "(журнал пуст)\n" } else { &log });
    }
    out
}

/// Адрес нового обращения на GitHub: заголовок и начало сообщения. Полный отчёт идёт через буфер обмена,
/// потому что в адресе помещается всего около тысячи русских букв.
fn feedback_url(kind: &str, text: &str, with_log: bool) -> String {
    let first: String = text.trim().chars().take(600).collect();
    let title: String = first.lines().next().unwrap_or("").chars().take(70).collect();
    let mut body = format!("{}\n\nВерсия: {} ({} {})\n", first, env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH);
    body.push_str(if with_log { "\n_Полный отчёт с журналом скопирован в буфер обмена. Нажмите здесь Ctrl+V (⌘V на Mac)._\n" } else { "" });
    let q = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20");
    format!("https://github.com/shavkynov/kabinet/issues/new?title={}&body={}", q(&format!("[{}] {}", kind, title)), q(&body))
}

async fn dispatch(app: tauri::AppHandle, state: State<'_, AppState>, dav: State<'_, Arc<DavApi>>, chk: State<'_, Arc<CheckApi>>, channel: String, args: Vec<Value>) -> Result<Value, String> {
    let a = &args;
    let dav: Arc<DavApi> = dav.inner().clone();
    match channel.as_str() {
        // Звук клавиш через системный вывод (macOS). Любая ошибка означает «окну остаться на Web Audio».
        "sound:nativeInit" => Ok(match app.state::<native_sound::NativeSound>().init() {
            Ok(()) => json!({ "ok": true }),
            Err(e) => { applog::warn(format!("системный звук недоступен: {}", e)); json!({ "ok": false, "error": e }) }
        }),
        "sound:nativeBank" => {
            let kind = arg_str(a, 0)?;
            let list = a.get(1).and_then(|v| v.as_array()).ok_or("Нет списка звуков.")?;
            let mut variants = Vec::with_capacity(list.len());
            for item in list {
                let pair = item.as_array().filter(|p| p.len() == 2).ok_or("Звук задан неверно.")?;
                let rate = pair[0].as_u64().ok_or("Не указана частота звука.")?;
                variants.push(native_sound::decode_variant(rate, pair[1].as_str().ok_or("Нет данных звука.")?)?);
            }
            app.state::<native_sound::NativeSound>().set_bank(&kind, variants)?;
            Ok(json!(true))
        }
        "sound:nativePlay" => {
            let kind = arg_str(a, 0)?;
            let volume = a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.6) as f32;
            app.state::<native_sound::NativeSound>().play(&kind, volume)?;
            Ok(json!(true))
        }
        "sound:nativeReset" => Ok(json!(app.state::<native_sound::NativeSound>().reopen())),
        "style:parse" => {
            let text = arg_str(a, 0)?;
            let task_id = a.get(1).and_then(Value::as_u64).ok_or_else(|| "Не передан номер задачи.".to_string())?;
            let svc = app.state::<Arc<StyleParser>>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || svc.parse(task_id, &text))
                .await.map_err(|e| format!("Поток разбора завершился: {}", e))?
        }
        "style:cancel" => {
            let task_id = a.first().and_then(Value::as_u64).ok_or_else(|| "Не передан номер задачи.".to_string())?;
            app.state::<Arc<StyleParser>>().cancel(task_id);
            Ok(json!(true))
        }
        "style:status" => {
            let svc = app.state::<Arc<StyleParser>>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || svc.status())
                .await.map_err(|e| format!("Поток проверки модели завершился: {}", e))
        }
        "app:version" => Ok(json!(env!("CARGO_PKG_VERSION"))),
        "app:checkUpdates" => {
            tauri::async_runtime::spawn_blocking(|| updates::check_latest(&UreqHttp::with_timeout(15), env!("CARGO_PKG_VERSION")))
                .await
                .map_err(|e| format!("Поток проверки обновлений завершился: {}", e))?
        }
        "app:openReleaseUrl" => {
            let u = arg_str(a, 0)?;
            if u.starts_with(updates::RELEASES_PREFIX) {
                open_url(&u);
                Ok(json!(true))
            } else {
                Ok(json!(false))
            }
        }
        "log:write" => {
            let level = a.first().and_then(|v| v.as_str()).unwrap_or("info");
            let msg = a.get(1).and_then(|v| v.as_str()).unwrap_or("");
            applog::write(level, &format!("окно: {}", msg));
            Ok(json!(true))
        }
        "log:report" => {
            let kind = a.first().and_then(|v| v.as_str()).unwrap_or("Ошибка");
            let text = a.get(1).and_then(|v| v.as_str()).unwrap_or("");
            let with_log = a.get(2).and_then(|v| v.as_bool()).unwrap_or(true);
            Ok(json!(feedback_report(kind, text, with_log)))
        }
        "feedback:open" => {
            let kind = a.first().and_then(|v| v.as_str()).unwrap_or("Ошибка");
            let text = a.get(1).and_then(|v| v.as_str()).unwrap_or("");
            let with_log = a.get(2).and_then(|v| v.as_bool()).unwrap_or(true);
            open_url(&feedback_url(kind, text, with_log));
            Ok(json!(true))
        }
        "log:openFolder" => { if let Some(d) = applog::folder() { open_path(&d); } Ok(json!(true)) }
        "app:close-cancel" => {
            state.quit_requested.store(false, std::sync::atomic::Ordering::SeqCst);
            state.closing.store(false, std::sync::atomic::Ordering::SeqCst);
            Ok(json!(true))
        }
        "app:exit" => {
            let d = dav.clone();
            tauri::async_runtime::spawn_blocking(move || d.link.stop()).await.map_err(|e| e.to_string())?;
            state.closing.store(true, std::sync::atomic::Ordering::SeqCst);
            if state.quit_requested.load(std::sync::atomic::Ordering::SeqCst) {
                app.exit(0);
            } else if let Some(w) = app.get_webview_window("main") {
                if let Err(e) = w.close() {
                    state.closing.store(false, std::sync::atomic::Ordering::SeqCst);
                    return Err(e.to_string());
                }
            } else { app.exit(0); }
            Ok(json!(true))
        }
        "app:setLang" => {
            let next = if arg_str(a, 0).ok().as_deref() == Some("en") { "en" } else { "ru" };
            LANG_EN.store(next == "en", std::sync::atomic::Ordering::SeqCst);
            if let Ok(data) = app.path().app_data_dir() { save_ui_lang(&data, next); }
            { let h = app.clone(); let _ = app.run_on_main_thread(move || { if let Ok(m) = build_menu(&h) { let _ = h.set_menu(m); } }); }
            chk.set_lang_if_fixed(next);
            Ok(json!(true))
        }
        "app:about" => Ok(json!(true)),
        // Тема окна: системные элементы (заголовок, полосы прокрутки, диалоги) следуют выбору, а не только системе.
        // Цвета самого интерфейса задаёт renderer через data-theme; «system» и неизвестное значение отдают выбор системе.
        "ui:setTheme" => {
            let theme = window_theme(&arg_opt_str(a, 0).unwrap_or_default());
            if let Some(w) = app.get_webview_window("main") { let _ = w.set_theme(theme); }
            Ok(json!(true))
        }
        "stats:setDay" => { stats::set_day_words(&current_dir(&state)?, &arg_str(a, 0)?, a.get(1).unwrap_or(&Value::Null))?; Ok(json!(true)) }
        "stats:summary" => {
            let dir = current_dir(&state)?;
            let v = store::open_project(&dir)?;
            let st = store::project_stats(&dir)?;
            let total = if v["mode"] == "stories" && v["goalUnit"] == "chars" { st["totalChars"].as_i64() } else { st["total"].as_i64() }.unwrap_or(0);
            let today_words = a.get(1).cloned().unwrap_or(Value::Null);
            stats::summary(&dir, stats::SummaryIn { today: &arg_str(a, 0)?, today_words: &today_words, goal: v["projectGoal"].as_i64(), deadline: v["deadline"].as_str(), total })
        }
        "project:setAnalysisSkip" => store::set_analysis_skip(&current_dir(&state)?, a.get(0).unwrap_or(&Value::Null)),
        "project:setCustomIcons" => store::set_custom_icons(&current_dir(&state)?, a.get(0).unwrap_or(&Value::Null)),
        "item:setGroup" => store::set_item_group(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?, a.get(2)),
        "noteGroups:add" => store::add_note_group(&current_dir(&state)?, &arg_str(a, 0)?),
        "noteGroups:rename" => store::rename_note_group(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?),
        "noteGroups:delete" => store::delete_note_group(&current_dir(&state)?, &arg_str(a, 0)?),
        "image:pick" => {
            let dir = current_dir(&state)?;
            let Some(f) = rfd::AsyncFileDialog::new().set_title("Выберите картинку").add_filter("Картинки", &["png", "jpg", "jpeg", "webp", "gif"]).pick_file().await else { return Ok(Value::Null) };
            Ok(json!(store::add_image(&dir, f.path())?))
        }
        "icon:pick" => {
            let dir = current_dir(&state)?;
            let Some(files) = rfd::AsyncFileDialog::new()
                .set_title("Выберите иконки")
                .add_filter("Иконки", &["png", "jpg", "jpeg", "webp", "gif", "svg"])
                .pick_files()
                .await else { return Ok(json!([])) };
            let mut out = Vec::new();
            for f in files.into_iter().take(20) {
                let file = store::add_icon_image(&dir, f.path())?;
                out.push(format!("img:{}", file));
            }
            Ok(json!(out))
        }
        "ctx:edit" => {
            let js = match arg_str(a, 0)?.as_str() {
                "cut" => "document.execCommand('cut')",
                "copy" => "document.execCommand('copy')",
                "selectAll" => "document.execCommand('selectAll')",
                "undo" => "document.execCommand('undo')",
                "redo" => "document.execCommand('redo')",
                "paste" => "navigator.clipboard.readText().then(t=>{if(t){window.__kabinetNonTypedUntil=Date.now()+250;document.execCommand('insertText',false,t);}}).catch(()=>{})",
                _ => return Err("Неизвестная команда.".into()),
            };
            if let Some(w) = app.get_webview_window("main") { let _ = w.eval(js); }
            Ok(json!(true))
        }
        "spell:check" => {
            let word = arg_str(a, 0)?;
            let en = LANG_EN.load(std::sync::atomic::Ordering::SeqCst);
            let w_sys = word.clone();
            let v = spell_run(&app, move || spell::check(&w_sys, en)).await.flatten();
            if v.is_some() {
                Ok(spell::to_json(v))
            } else if let Some(off) = app.try_state::<Arc<OfflineSpell>>() {
                let svc = off.inner().clone();
                let res = tauri::async_runtime::spawn_blocking(move || svc.check_word(&word, en))
                    .await
                    .ok()
                    .flatten();
                match res {
                    Some((ok, suggestions)) => Ok(json!({ "available": true, "ok": ok, "suggestions": suggestions })),
                    None => Ok(spell::to_json(None)),
                }
            } else {
                Ok(spell::to_json(None))
            }
        }
        "spell:learn" => {
            let word = arg_str(a, 0)?;
            let en = LANG_EN.load(std::sync::atomic::Ordering::SeqCst);
            Ok(json!(spell_run(&app, move || spell::learn(&word, en)).await.unwrap_or(false)))
        }
        "app:fullscreen" | "app:menuPeek" => {
            if channel == "app:fullscreen" { toggle_fullscreen(&app); } else { peek_menu(&app); }
            Ok(json!(true))
        }
        "ctx:replaceMisspelling" => {
            let word = serde_json::to_string(&arg_str(a, 0)?).map_err(|e| e.to_string())?;
            if let Some(w) = app.get_webview_window("main") { let _ = w.eval(format!("window.__kabinetNonTypedUntil=Date.now()+250;document.execCommand('insertText',false,{})", word)); }
            Ok(json!(true))
        }
        "ctx:webSearch" => {
            let q = arg_str(a, 0).unwrap_or_default();
            let en = LANG_EN.load(std::sync::atomic::Ordering::SeqCst);
            match search_url(&arg_opt_str(a, 1).unwrap_or_default(), &q, en) { Some(u) => { open_url(&u); Ok(json!(true)) } None => Ok(json!(false)) }
        }
        "app:popupMenu" => {
            use tauri::menu::ContextMenu;
            if let (Some(menu), Some(w)) = (app.menu(), app.get_webview_window("main")) {
                let wv: &tauri::Webview = w.as_ref();
                let (x, y) = (a.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0), a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0));
                let _ = menu.popup_at(wv.window(), tauri::LogicalPosition::new(x, y));
            }
            Ok(json!(true))
        }
        c if c.starts_with("check:") => {
            let op = c["check:".len()..].to_string();
            let chk: Arc<CheckApi> = chk.inner().clone();
            let cur = state.current.lock().map_err(|_| "Внутренняя ошибка состояния.".to_string())?.clone();
            let args = args.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let h = app.clone();
                chk.call(&op, &args, cur.as_deref(), &move |done, total| { let _ = h.emit("check:progress", json!({ "done": done, "total": total })); })
            }).await.map_err(|e| e.to_string())?
        }
        "recents:list" => Ok(store::recents_list(&recents_file(&app)?)),
        "recents:remove" => { store::recents_remove(&recents_file(&app)?, &arg_str(a, 0)?)?; Ok(json!(true)) }
        "project:current" => match state.current.lock().map_err(|_| "Внутренняя ошибка состояния.".to_string())?.clone() {
            Some(dir) => store::open_project(&dir),
            None => Ok(Value::Null),
        },
        "project:create" => {
            let name = arg_str(a, 0)?;
            let folder = store::safe_folder_name(&name)?;
            let start = default_projects_parent(&app).ok();
            let Some(parent) = pick_folder("Где создать проект?", start.as_deref()).await else { return Ok(Value::Null) };
            let dir = parent.join(folder);
            let proj = store::create_project(&dir, &name, arg_opt_str(a, 1).as_deref())?;
            push_then_switch(&dav, None).await;
            set_current(&state, Some(dir.clone()));
            store::recents_add(&recents_file(&app)?, &dir.to_string_lossy(), proj["name"].as_str().unwrap_or(""))?;
            Ok(proj)
        }
        "project:createSample" => {
            let parent = default_projects_parent(&app)?;
            let en = LANG_EN.load(std::sync::atomic::Ordering::SeqCst);
            let (dir, proj) = store::create_sample_project(&parent, en)?;
            push_then_switch(&dav, None).await;
            set_current(&state, Some(dir.clone()));
            store::recents_add(&recents_file(&app)?, &dir.to_string_lossy(), proj["name"].as_str().unwrap_or(""))?;
            Ok(proj)
        }
        "conflicts:list" => Ok(json!(store::conflicts_list(&current_dir(&state)?)?)),
        "conflicts:read" => store::conflicts_read(&current_dir(&state)?, &arg_str(a, 0)?),
        "conflicts:delete" => Ok(json!(store::conflicts_delete(&current_dir(&state)?, &arg_str(a, 0)?)?)),
        "conflicts:restore" => store::conflicts_restore(&current_dir(&state)?, &arg_str(a, 0)?),
        "project:openDialog" => {
            let start = default_projects_parent(&app).ok();
            let Some(dir) = pick_folder("Открыть проект: выберите папку, в которой лежит project.json", start.as_deref()).await else { return Ok(Value::Null) };
            open_at(&app, &state, &dav, &dir).await
        }
        "project:openRecent" => {
            let p = arg_str(a, 0)?;
            if !store::recents_has(&recents_file(&app)?, &p) { return Err("Этого проекта нет в списке недавних.".into()); }
            open_at(&app, &state, &dav, Path::new(&p)).await
        }
        "project:close" => { if let Ok(d) = current_dir(&state) { let _ = backup_now(&app, &d); } push_then_switch(&dav, None).await; set_current(&state, None); Ok(json!(true)) }
        "project:reload" => store::open_project(&current_dir(&state)?),
        "chapter:add" => store::add_chapter(&current_dir(&state)?, arg_opt_str(a, 0).as_deref()),
        "project:rename" => {
            let dir = current_dir(&state)?;
            let proj = store::rename_project(&dir, &arg_str(a, 0)?)?;
            store::recents_add(&recents_file(&app)?, &dir.to_string_lossy(), proj["name"].as_str().unwrap_or(""))?;
            Ok(proj)
        }
        "chapter:rename" => store::rename_chapter(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?),
        "chapter:move" => store::move_chapter(&current_dir(&state)?, &arg_str(a, 0)?, a.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0)),
        "chapter:setGoal" => store::set_chapter_goal(&current_dir(&state)?, &arg_str(a, 0)?, a.get(1)),
        "chapter:setMarker" => store::set_chapter_marker(&current_dir(&state)?, &arg_str(a, 0)?, arg_opt_str(a, 1).as_deref()),
        "project:setDefaultGoal" => store::set_default_goal(&current_dir(&state)?, a.get(0)),
        "chapter:delete" => store::delete_chapter(&current_dir(&state)?, &arg_str(a, 0)?),
        "chapter:read" => Ok(json!(store::read_chapter(&current_dir(&state)?, &arg_str(a, 0)?)?)),
        "chapter:write" => store::write_chapter(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1).unwrap_or_default()),
        "project:stats" => store::project_stats(&current_dir(&state)?),
        "cards:index" => store::card_index(&current_dir(&state)?),
        "cards:mentions" => {
            let dir = current_dir(&state)?;
            mentions::card_mentions(&dir, &arg_str(a, 0)?, &arg_str(a, 1)?)
        }
        "item:add" => store::add_item_in_group(&current_dir(&state)?, &arg_str(a, 0)?, arg_opt_str(a, 1).as_deref(), arg_opt_str(a, 2).as_deref()),
        "item:rename" => store::rename_item(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?, &arg_str(a, 2)?),
        "item:move" => store::move_item(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?, a.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0)),
        "item:setIcon" => store::set_item_icon(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?, a.get(2)),
        "item:delete" => store::delete_item(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?),
        "item:read" => Ok(json!(store::read_item(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?)?)),
        "item:write" => store::write_item(&current_dir(&state)?, &arg_str(a, 0)?, &arg_str(a, 1)?, &arg_str(a, 2)?),
        "project:setTemplate" => store::set_template(&current_dir(&state)?, &arg_str(a, 0)?, a.get(1)),
        "chapter:readMeta" => store::read_chapter_meta(&current_dir(&state)?, &arg_str(a, 0)?),
        "chapter:writeMeta" => store::write_chapter_meta(&current_dir(&state)?, &arg_str(a, 0)?, a.get(1).unwrap_or(&Value::Null)),
        "project:setProjectGoal" => store::set_project_goal(&current_dir(&state)?, a.get(0)),
        "project:setDeadline" => store::set_project_deadline(&current_dir(&state)?, a.get(0)),
        "project:setMode" => store::set_project_mode(&current_dir(&state)?, arg_opt_str(a, 0).as_deref()),
        "project:setGoalUnit" => store::set_goal_unit(&current_dir(&state)?, arg_opt_str(a, 0).as_deref()),
        "project:setCharLimit" => store::set_char_limit(&current_dir(&state)?, a.get(0)),
        "project:board" => store::board_data(&current_dir(&state)?),
        "image:read" => store::read_image(&current_dir(&state)?, &arg_str(a, 0)?),
        "kv:get" | "kv:set" => {
            // Небольшие личные данные приложения (серия дней, история вызовов): файл в данных приложения,
            // чтобы они не пропадали вместе с очисткой хранилища окна.
            let name = arg_str(a, 0)?;
            if name.is_empty() || name.len() > 32 || !name.bytes().all(|b| b.is_ascii_lowercase() || b == b'-') {
                return Err("Недопустимое имя данных.".into());
            }
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let file = data.join("kv").join(format!("{}.json", name));
            if channel == "kv:get" {
                return Ok(match std::fs::read_to_string(&file) { Ok(t) => Value::String(t), Err(_) => Value::Null });
            }
            let text = arg_str(a, 1)?;
            if text.len() > 2_000_000 { return Err("Слишком большой объём данных.".into()); }
            std::fs::create_dir_all(file.parent().unwrap_or(&data)).map_err(|e| e.to_string())?;
            store::write_atomic(&file, &text)?;
            Ok(json!(true))
        }
        "fonts:list" | "fonts:add" | "fonts:remove" | "sounds:list" | "sounds:read" | "sounds:add" | "sounds:remove" | "sounds:openFolder" => {
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            match channel.as_str() {
                "fonts:list" => tauri::async_runtime::spawn_blocking(move || Ok(json!(media::fonts_list(&data)))).await.map_err(|e| e.to_string())?,
                "fonts:add" => {
                    let picked = rfd::AsyncFileDialog::new().set_title("Добавить шрифты").add_filter("Шрифты", &["ttf", "otf", "ttc", "woff", "woff2"]).pick_files().await;
                    let Some(files) = picked else { return Ok(json!([])) };
                    let paths: Vec<PathBuf> = files.iter().map(|f| f.path().to_path_buf()).collect();
                    Ok(json!(media::fonts_add(&data, &paths)?))
                }
                "fonts:remove" => { media::fonts_remove(&data, &arg_str(a, 0)?)?; Ok(json!(true)) }
                "sounds:list" => Ok(media::sounds_list(&data)),
                "sounds:read" => { let (s, f) = (arg_str(a, 0)?, arg_str(a, 1)?); tauri::async_runtime::spawn_blocking(move || media::sound_read(&data, &s, &f).map(Value::String)).await.map_err(|e| e.to_string())? }
                "sounds:add" => {
                    let slot = arg_str(a, 0)?;
                    let picked = rfd::AsyncFileDialog::new().set_title("Загрузить звук").add_filter("Звук", &["wav", "mp3", "ogg", "m4a", "aac"]).pick_files().await;
                    let Some(files) = picked else { return Ok(json!([])) };
                    let paths: Vec<PathBuf> = files.iter().map(|f| f.path().to_path_buf()).collect();
                    Ok(json!(media::sounds_add(&data, &slot, &paths)?))
                }
                "sounds:remove" => { media::sound_remove(&data, &arg_str(a, 0)?, &arg_str(a, 1)?)?; Ok(json!(true)) }
                _ => { open_path(&media::sounds_folder(&data)?); Ok(json!(true)) }
            }
        }
        "trash:restore" => store::restore_trash(&current_dir(&state)?, &arg_str(a, 0)?),
        "trash:purge" => store::purge_trash(&current_dir(&state)?, &arg_str(a, 0)?),
        "trash:empty" => store::empty_trash(&current_dir(&state)?),
        "project:search" => {
            let dir = current_dir(&state)?;
            let q = arg_str(a, 0)?;
            tauri::async_runtime::spawn_blocking(move || searchreplace::search_project(&dir, &q)).await.map_err(|e| e.to_string())?
        }
        "project:replace" => {
            let dir = current_dir(&state)?;
            let (find, repl) = (arg_str(a, 0)?, arg_str(a, 1).unwrap_or_default());
            let dry = a.get(2).map(|v| v.as_bool().unwrap_or(false) || v.as_i64() == Some(1)).unwrap_or(false);
            let app2 = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if !dry { backup_now(&app2, &dir)?; } // если копия не удалась, ничего не меняем
                searchreplace::replace_project(&dir, &find, &repl, dry)
            }).await.map_err(|e| e.to_string())?
        }
        "backup:now" => {
            let dir = current_dir(&state)?;
            Ok(match backup_now(&app, &dir)? { Some(n) => json!(n), None => Value::Null })
        }
        "backup:openFolder" => {
            let dir = current_dir(&state)?;
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let folder = backup::backup_root(&data, &dir);
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            open_path(&folder);
            Ok(json!(true))
        }
        "backup:list" => {
            let dir = current_dir(&state)?;
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            Ok(json!(backup::list_backups(&backup::backup_root(&data, &dir))))
        }
        "backup:restore" => {
            let dir = current_dir(&state)?;
            let name = arg_str(a, 0)?;
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let root = backup::backup_root(&data, &dir);
            // Остановить обмен, чтобы в облако не ушёл частично восстановленный проект.
            switch_sync(&dav, None).await;
            let d = dir.clone();
            let result = tauri::async_runtime::spawn_blocking(move || backup::restore_backup(&d, &root, &name)).await.map_err(|e| e.to_string())?;
            switch_sync(&dav, Some(dir)).await;
            Ok(json!(result?))
        }
        "backup:restoreInteractive" => {
            let dir = current_dir(&state)?;
            Ok(match restore_interactive(&app, dir, dav.clone()).await? { Some(v) => json!(v), None => Value::Null })
        }
        "project:import" => {
            let dir = current_dir(&state)?;
            let picked = rfd::AsyncFileDialog::new().set_title("Импорт глав")
                .add_filter("Документы", &["docx", "rtf", "md", "markdown", "txt"]).pick_files().await;
            let Some(files) = picked else { return Ok(Value::Null) };
            let mut paths: Vec<PathBuf> = files.iter().map(|f| f.path().to_path_buf()).collect();
            paths.sort_by_key(|p| natural_key(&p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()));
            let app2 = app.clone();
            let out = tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
                let mut items: Vec<(String, String)> = Vec::new();
                let mut skipped: Vec<String> = Vec::new();
                for p in &paths {
                    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                    let res = std::fs::metadata(p).map_err(|e| e.to_string())
                        .and_then(|md| if md.len() as usize > import::MAX_FILE { Err("Файл слишком большой для импорта (больше 30 МБ).".to_string()) } else { Ok(()) })
                        .and_then(|_| std::fs::read(p).map_err(|e| e.to_string()))
                        .and_then(|bytes| import::parse_file(&name, &bytes));
                    match res {
                        Ok(chs) => items.extend(chs.into_iter().map(|c| (c.title, c.text))),
                        Err(e) => skipped.push(format!("{}: {}", name, e)),
                    }
                }
                if items.is_empty() { return Err(if skipped.is_empty() { "В файлах нет текста.".into() } else { skipped.join("\n") }); }
                backup_now(&app2, &dir)?; // без копии ничего не меняем
                let out = store::import_chapters(&dir, &items)?;
                Ok(json!({ "project": out["project"], "ids": out["ids"], "skipped": skipped }))
            }).await.map_err(|e| e.to_string())??;
            Ok(out)
        }
        "project:export" => {
            let dir = current_dir(&state)?;
            let opts = a.first().cloned().unwrap_or(Value::Null);
            let indent = opts["indent"].as_bool().unwrap_or(false);
            let numbers = opts["chapterNumbers"].as_bool() == Some(true);
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let docs = app.path().document_dir().unwrap_or_else(|_| dir.clone());
            let default = exporttarget::default_path(&data, &dir, &docs);
            let mut dlg = rfd::AsyncFileDialog::new().set_title("Экспорт проекта").set_directory(default.parent().unwrap_or(&docs))
                .set_file_name(default.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default());
            for (ext, name) in exporttarget::filters(&default) { dlg = dlg.add_filter(name, &[ext]); }
            let Some(picked) = dlg.save_file().await else { return Ok(Value::Null) };
            let mut file = picked.path().to_path_buf();
            let mut ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            if !exporttarget::FORMATS.contains(&ext.as_str()) { ext = "docx".into(); file.set_extension("docx"); }
            let lang = if LANG_EN.load(std::sync::atomic::Ordering::SeqCst) { "en" } else { "ru" }.to_string();
            if ext == "pdf" {
                // Печать окна в PDF на этих системах без отдельного кода не вызвать: открываем готовую страницу в браузере.
                let (d2, l2) = (dir.clone(), lang.clone());
                let html = tauri::async_runtime::spawn_blocking(move || export::build_export(&d2, "html", &l2, indent, numbers))
                    .await.map_err(|e| e.to_string())??;
                let page = export::print_page(&String::from_utf8_lossy(&html));
                let stem = file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Проект".into());
                let tmp = std::env::temp_dir().join(format!("{} (для печати в PDF).html", stem));
                store::write_atomic_bytes(&tmp, page.as_bytes())?;
                let _ = exporttarget::remember(&data, &dir, &file);
                open_path(&tmp);
                return Ok(json!(tmp.to_string_lossy()));
            }
            let d2 = dir.clone();
            let ext2 = ext.clone();
            let bytes = tauri::async_runtime::spawn_blocking(move || export::build_export(&d2, &ext2, &lang, indent, numbers))
                .await.map_err(|e| e.to_string())??;
            store::write_atomic_bytes(&file, &bytes)?;
            let _ = exporttarget::remember(&data, &dir, &file);
            reveal(&file);
            Ok(json!(file.to_string_lossy()))
        }
        "chapter:export" => {
            let dir = current_dir(&state)?;
            let chapter_id = arg_str(a, 0)?;
            let opts = a.get(1).cloned().unwrap_or(Value::Null);
            let indent = opts["indent"].as_bool().unwrap_or(false);
            let numbers = opts["chapterNumbers"].as_bool() == Some(true);
            let view = store::open_project(&dir)?;
            let raw_title = view["chapters"].as_array()
                .and_then(|arr| arr.iter().find(|c| c["id"].as_str() == Some(chapter_id.as_str())))
                .and_then(|c| c["title"].as_str())
                .ok_or_else(|| "Глава не найдена в проекте.".to_string())?
                .to_string();
            let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let docs = app.path().document_dir().unwrap_or_else(|_| dir.clone());
            let default = exporttarget::default_chapter_path(&data, &dir, &docs, &raw_title);
            let dlg_title = if LANG_EN.load(std::sync::atomic::Ordering::SeqCst) { "Export chapter" } else { "Экспорт главы" };
            let mut dlg = rfd::AsyncFileDialog::new().set_title(dlg_title).set_directory(default.parent().unwrap_or(&docs))
                .set_file_name(default.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default());
            for (ext, name) in exporttarget::filters(&default) { dlg = dlg.add_filter(name, &[ext]); }
            let Some(picked) = dlg.save_file().await else { return Ok(Value::Null) };
            let mut file = picked.path().to_path_buf();
            let mut ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            if !exporttarget::FORMATS.contains(&ext.as_str()) { ext = "docx".into(); file.set_extension("docx"); }
            let lang = if LANG_EN.load(std::sync::atomic::Ordering::SeqCst) { "en" } else { "ru" }.to_string();
            if ext == "pdf" {
                let (d2, cid2, l2) = (dir.clone(), chapter_id.clone(), lang.clone());
                let html = tauri::async_runtime::spawn_blocking(move || export::build_chapter_export(&d2, &cid2, "html", &l2, indent, numbers))
                    .await.map_err(|e| e.to_string())??;
                let page = export::print_page(&String::from_utf8_lossy(&html));
                let stem = file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Глава".into());
                let tmp = std::env::temp_dir().join(format!("{} (для печати в PDF).html", stem));
                store::write_atomic_bytes(&tmp, page.as_bytes())?;
                let _ = exporttarget::remember(&data, &dir, &file);
                open_path(&tmp);
                return Ok(json!(tmp.to_string_lossy()));
            }
            let (d2, cid2, ext2) = (dir.clone(), chapter_id.clone(), ext.clone());
            let bytes = tauri::async_runtime::spawn_blocking(move || export::build_chapter_export(&d2, &cid2, &ext2, &lang, indent, numbers))
                .await.map_err(|e| e.to_string())??;
            store::write_atomic_bytes(&file, &bytes)?;
            let _ = exporttarget::remember(&data, &dir, &file);
            reveal(&file);
            Ok(json!(file.to_string_lossy()))
        }
        "dav:yandexOAuth" => {
            let y = dav.yandex.clone();
            tauri::async_runtime::spawn_blocking(move || y.run(&|u| { open_url(u); true })).await.map_err(|e| e.to_string())?
        }
        "dav:yandexCancel" => { dav.yandex.cancel(); Ok(json!(true)) }
        "dav:defaultTarget" => {
            let (session, root) = (arg_str(a, 0)?, arg_str(a, 1)?);
            if let Some(dir) = dav.local_copy(&session, &root)? {
                let parent = dir.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
                return Ok(json!({ "parent": parent, "target": dir.to_string_lossy(), "existing": true }));
            }
            let parent = default_projects_parent(&app)?;
            let (_, target) = dav.open_target(&session, &root, &parent)?;
            Ok(json!({ "parent": parent.to_string_lossy(), "target": target.to_string_lossy(), "existing": false }))
        }
        "dav:openConflicts" => {
            let dir = current_dir(&state)?;
            let f = dir.join("Конфликты");
            let _ = std::fs::create_dir_all(&f);
            open_path(&f);
            Ok(json!(true))
        }
        "dav:open" => {
            let (session, root) = (arg_str(a, 0)?, arg_str(a, 1)?);
            let pick_custom = a.get(2).and_then(|v| v.as_bool()).unwrap_or(false);
            let target = if pick_custom {
                let d_check = dav.clone();
                let (s_check, r_check) = (session.clone(), root.clone());
                let has = tauri::async_runtime::spawn_blocking(move || d_check.check_openable(&s_check, &r_check))
                    .await.map_err(|e| e.to_string())?;
                match has {
                    Ok(true) => {}
                    Ok(false) => {
                        let msg = format!(
                            "В облачной папке «{}» нет файла project.json, поэтому проект не открыт. Либо выбрана не сама папка проекта (нужна «Кабинет/Название», а не «Кабинет»), либо проект с телефона ещё не выгружен полностью: откройте его на телефоне, дождитесь синхронизации и повторите.",
                            root
                        );
                        applog::warn(format!("открытие из облака «{}»: {}", root, msg));
                        return Err(msg);
                    }
                    Err(e) => {
                        let msg = format!("Не удалось прочитать облачную папку «{}»: {}", root, e);
                        applog::warn(format!("открытие из облака «{}»: {}", root, msg));
                        return Err(msg);
                    }
                }
                let start = default_projects_parent(&app).ok();
                let Some(parent) = pick_folder("Куда сохранить копию проекта? Выберите существующую папку на этом компьютере", start.as_deref()).await else { return Ok(Value::Null) };
                let (acc, target) = dav.open_target(&session, &root, &parent)?;
                // Текущий проект остаётся открытым, пока копия из облака не готова: при ошибке ничего не теряется.
                let d = dav.clone();
                let t = target.clone();
                if let Err(e) = tauri::async_runtime::spawn_blocking(move || d.link.open_remote(&acc, &t)).await.map_err(|e| e.to_string())? {
                    applog::warn(format!("открытие из облака «{}» в «{}»: {}", root, target.display(), e));
                    return Err(e);
                }
                target
            } else {
                // Проект уже скачан на этот компьютер: открываем ту же копию, а не создаём «Имя 2».
                if let Some(dir) = dav.local_copy(&session, &root)? {
                    return open_at(&app, &state, &dav, &dir).await;
                }
                let parent = default_projects_parent(&app)?;
                let parent_existed = parent.exists();
                std::fs::create_dir_all(&parent).map_err(|e| format!("Не удалось создать папку для проектов «{}»: {}", parent.display(), e))?;
                let (acc, target) = dav.open_target(&session, &root, &parent)?;
                // Текущий проект остаётся открытым, пока копия из облака не готова: при ошибке ничего не теряется.
                let d = dav.clone();
                let t = target.clone();
                if let Err(e) = tauri::async_runtime::spawn_blocking(move || d.link.open_remote(&acc, &t)).await.map_err(|e| e.to_string())? {
                    if !parent_existed { let _ = std::fs::remove_dir(&parent); }
                    applog::warn(format!("открытие из облака «{}» в «{}»: {}", root, target.display(), e));
                    return Err(e);
                }
                target
            };
            open_at(&app, &state, &dav, &target).await
        }
        "dav:info" => {
            let dir = state.current.lock().ok().and_then(|g| g.clone());
            let mut text = String::new();
            if dir.is_some() { text.push_str("Сейчас проект лежит на этом компьютере. Чтобы он синхронизировался, выберите «Файл → Синхронизация…».\n\n"); }
            text.push_str("Облако без установки программ: подключает Яндекс Диск через вход в браузере (пароль вводится только на сайте Яндекса). Проект остаётся на этом компьютере, а его копия синхронизируется с облаком; на телефоне в Кабинете для Android подключается тот же Яндекс Диск.\n\nПравки с обеих сторон сохраняются: если один и тот же текст изменили на двух устройствах, чужая версия сохраняется в папке «Конфликты».\n\nСовет: работайте на одном устройстве за раз и закрывайте проект перед переходом на другое, чтобы облако успело всё передать.");
            let buttons = if dir.is_some() { rfd::MessageButtons::OkCancelCustom("OK".into(), "Открыть папку «Конфликты»".into()) } else { rfd::MessageButtons::Ok };
            let res = rfd::AsyncMessageDialog::new().set_title("Синхронизация").set_description(text).set_buttons(buttons).show().await;
            if let (Some(dir), rfd::MessageDialogResult::Custom(c)) = (dir, res) {
                if c.starts_with("Открыть") {
                    let f = dir.join("Конфликты");
                    let _ = std::fs::create_dir_all(&f);
                    open_path(&f);
                }
            }
            Ok(json!(true))
        }
        other if other.starts_with("dav:") => {
            let op = other[4..].to_string();
            let cur = state.current.lock().ok().and_then(|g| g.clone());
            let args = args.clone();
            tauri::async_runtime::spawn_blocking(move || dav.call(&op, &args, cur.as_deref())).await.map_err(|e| e.to_string())?
        }
        other => Err(format!("Эта функция пока не перенесена в версию на Tauri: {}", other)),
    }
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); }
}

fn main() {
    // Паника в любом потоке (в том числе синхронизации) записывается в журнал, затем работает обычный обработчик.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let at = info.location().map(|l| format!("{}:{}", l.file(), l.line())).unwrap_or_default();
        let what = info.payload().downcast_ref::<&str>().map(|s| s.to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned()).unwrap_or_default();
        applog::error(format!("паника в {}: {}", at, what));
        default_hook(info);
    }));
    tauri::Builder::default()
        // Второй запуск (например, возврат из браузера по ссылке kabinet://) не открывает вторую копию:
        // ссылка передаётся уже работающей, а окно выходит вперёд.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| { show_main(app); }))
        .plugin(tauri_plugin_deep_link::init())
        .manage(AppState::default())
        .manage(native_sound::NativeSound::default())
        .plugin(tauri::plugin::Builder::<tauri::Wry, ()>::new("safe-close")
            .on_event(|app, event| {
                if let tauri::RunEvent::ExitRequested { api, .. } = event {
                    let st = app.state::<AppState>();
                    if !st.closing.load(std::sync::atomic::Ordering::SeqCst) {
                        if let Some(w) = app.get_webview_window("main") {
                            api.prevent_exit();
                            st.quit_requested.store(true, std::sync::atomic::Ordering::SeqCst);
                            let _ = w.close();
                        }
                    }
                }
            }).build())
        .setup(|app| {
            let data = app.path().app_data_dir().map_err(|e| format!("Нет папки данных приложения: {}", e))?;
            LANG_EN.store(load_ui_lang(&data), std::sync::atomic::Ordering::SeqCst);
            applog::init(&data.join("logs"));
            applog::info(format!("Запуск Кабинета {} ({} {})", env!("CARGO_PKG_VERSION"), std::env::consts::OS, std::env::consts::ARCH));
            let handle = app.handle().clone();
            let h2 = handle.clone();
            let _ = app.state::<AppState>().on_external.set(Arc::new(move |files: Vec<String>| { let _ = h2.emit("sync:changed", files); }));
            let on_event = Arc::new(move |dir: &Path, e: Event| {
                // Запоздавшие события старого проекта не должны обновлять интерфейс другого открытого проекта.
                let cur = handle.state::<AppState>().current.lock().ok().and_then(|g| g.clone());
                if cur.as_deref() != Some(dir) { return; }
                match e {
                    Event::Conflict => { let _ = handle.emit("dav:event", json!({ "type": "conflict" })); }
                    Event::Error(m) => { applog::warn(format!("синхронизация: {}", m)); let _ = handle.emit("dav:event", json!({ "type": "error", "message": m })); }
                    Event::Changed(files) => { let _ = handle.emit("sync:changed", files); }
                    Event::Progress(phase, done, total) => { let _ = handle.emit("dav:event", json!({ "type": "progress", "phase": phase, "done": done, "total": total })); }
                }
            });
            let link = DavLink::new(&data, Arc::new(KeyringSecret::new(&data)), &device_name(),
                Arc::new(|| Box::new(Retrying::new(UreqHttp::new())) as Box<dyn Http>), on_event);
            app.manage(Arc::new(DavApi::new(link)));
            // Возврат из браузера после входа в Яндекс: ссылка kabinet://oauth/yandex?… Чужие ссылки ядро игнорирует.
            #[cfg(any(windows, target_os = "linux"))]
            { let _ = app.deep_link().register_all(); }
            let (dav_for_links, app_for_links) = (app.state::<Arc<DavApi>>().inner().clone(), app.handle().clone());
            let take = move |urls: Vec<String>| {
                for u in urls {
                    let (y, a) = (dav_for_links.yandex.clone(), app_for_links.clone());
                    std::thread::spawn(move || { if y.receive(&u) { show_main(&a); } });
                }
            };
            if let Ok(Some(start)) = app.deep_link().get_current() { take(start.iter().map(|u| u.to_string()).collect()); }
            app.deep_link().on_open_url(move |e| take(e.urls().iter().map(|u| u.to_string()).collect()));
            let resource_dir = app.path().resource_dir().ok();
            let dict_dir = resolve_dict_dir(std::env::var("KABINET_SPELL_DIR").ok().map(PathBuf::from), &data, resource_dir.as_deref());
            let offline_spell = Arc::new(OfflineSpell::new(dict_dir));
            app.manage(offline_spell.clone());
            app.manage(Arc::new(CheckApi::with_offline(&data, Arc::new(|| Box::new(UreqHttp::with_timeout(30)) as Box<dyn Http>), offline_spell.clone())));
            // Встроенная офлайн-модель языкового разбора (из resource_dir установщика или KABINET_STYLE_MODEL).
            let style_model = kabinet_core::style_parser::resolve_model_path(std::env::var("KABINET_STYLE_MODEL").ok().map(PathBuf::from), &data, resource_dir.as_deref());
            let style_svc = Arc::new(StyleParser::new(style_model, std::env::var("KABINET_STYLE_MODEL_VERSION").ok(), std::env::var("KABINET_STYLE_MODEL_SHA256").ok()));
            app.manage(style_svc.clone());
            // Выгружаем загруженные модель и словари после 10 минут простоя, чтобы не держать RAM зря.
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
                let idle = std::time::Duration::from_secs(10 * 60);
                if style_svc.unload_if_idle(idle) {
                    applog::info("Языковая модель выгружена из памяти после простоя.");
                }
                if offline_spell.unload_if_idle(idle) {
                    applog::info("Словари офлайн-орфографии выгружены из памяти после простоя.");
                }
            });
            app.set_menu(build_menu(app.handle()).map_err(|e| format!("Не удалось построить меню: {}", e))?).map_err(|e| format!("Не удалось установить меню: {}", e))?;
            // Копия раз в 20 минут. Ошибка копирования не мешает писать.
            let h = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(20 * 60));
                let cur = h.state::<AppState>().current.lock().ok().and_then(|g| g.clone());
                if let Some(d) = cur { let _ = backup_now(&h, &d); }
            });
            Ok(())
        })
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let st = window.app_handle().state::<AppState>();
                    if !st.closing.load(std::sync::atomic::Ordering::SeqCst) {
                        // Закрываем только после подтверждения успешной записи из окна.
                        api.prevent_close();
                        let _ = window.emit("app:close-requested", ());
                        return;
                    }
                    if let Some(d) = window.app_handle().try_state::<Arc<DavApi>>() { d.link.stop(); }
                }
                tauri::WindowEvent::Focused(focused) => {
                    let _ = window.emit("app:window-focus", json!({
                        "focused": focused,
                        "minimized": window.is_minimized().unwrap_or(false),
                    }));
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![call])
        .run(tauri::generate_context!())
        .expect("не удалось запустить Кабинет на Tauri");
}

#[cfg(test)]
mod theme_tests {
    use super::window_theme;

    #[test]
    fn window_theme_follows_chosen_mode() {
        assert_eq!(window_theme("light"), Some(tauri::Theme::Light));
        assert_eq!(window_theme("light-sage"), Some(tauri::Theme::Light));
        assert_eq!(window_theme("dark"), Some(tauri::Theme::Dark));
        assert_eq!(window_theme("dark-ember"), Some(tauri::Theme::Dark));
        assert_eq!(window_theme("system"), None);
        assert_eq!(window_theme("lightning"), None);
        assert_eq!(window_theme(""), None);
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn linux_secret_rejects_traversal_and_scrubs_legacy_fs_file() {
        use super::{KeyringSecret, Secret};
        let dir = std::env::temp_dir().join(format!("kabinet-sec-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ks = KeyringSecret::new(&dir);
        assert!(ks.secret_file("../evil").is_none());
        assert!(ks.secret_file("").is_none());
        assert!(ks.secret_file("not-hex!").is_none());

        // Проверяем однократную миграцию устаревшего fs:<hash> с удалением открытого файла с диска.
        let key = "yandex-test-key";
        let hash = KeyringSecret::key_hash(key);
        let file = ks.secret_file(&hash).unwrap();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "tok-123").unwrap();
        assert_eq!(ks.open(key, &format!("fs:{}", hash)).unwrap(), "tok-123");
        assert!(!file.exists(), "открытый файл secrets/<hash> должен быть удалён с диска");
        // Внутри того же процесса повторное чтение продолжает работать из памяти.
        assert_eq!(ks.open(key, &format!("fs:{}", hash)).unwrap(), "tok-123");
        assert_eq!(ks.open(key, &format!("mem:{}", hash)).unwrap(), "tok-123");
        ks.forget(key);
        assert!(ks.open(key, &format!("mem:{}", hash)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
