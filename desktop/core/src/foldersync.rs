//! Двусторонняя синхронизация проекта с внешней папкой. Порт src/folder.js.
//! Правило: ничего не затираем молча. Для каждого файла хранится хэш последней согласованной
//! версии; при правках с обеих сторон чужая версия уходит в «Конфликты».
use crate::remote::Remote;
use crate::store::{write_atomic_bytes, R};
use crate::syncguard::{conflict_names, extname, now_local, save_conflict_copy, stem, CONFLICT_DIR};
use regex::Regex;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub const FOLDERS: [&str; 9] = ["Главы", "Персонажи", "Места", "Предметы", "Заметки", "Изображения", "Картинки", "Корзина", CONFLICT_DIR];
const MASS_DELETE_MIN: usize = 5;

fn root_re() -> &'static Regex {
    static RE: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| Regex::new(r"^project.*\.json$|^stats\.json$").unwrap());
    &RE
}

/// Имя файла, безопасное на всех платформах. Облако (или чужая папка) может прислать имя с обратным слешем,
/// двоеточием, именем устройства Windows и т. п.: на Windows такое имя выходит за папку проекта или пишет в
/// поток/устройство. Такие файлы не синхронизируем.
pub fn is_safe_file_name(name: &str) -> bool {
    if name.is_empty() || name.ends_with('.') || name.ends_with(' ') { return false; }
    if name.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c)) { return false; }
    let stem = name.split('.').next().unwrap_or("").trim_end().to_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit() && stem.as_bytes()[3] != b'0');
    !reserved
}

pub fn is_syncable(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').filter(|x| !x.is_empty()).collect();
    let Some(name) = parts.last() else { return false };
    if name.starts_with('.') || name.ends_with(".tmp") || !is_safe_file_name(name) { return false; }
    if parts.len() == 1 { return root_re().is_match(name); }
    parts.len() == 2 && FOLDERS.contains(&parts[0])
}

pub fn hash_bytes(b: &[u8]) -> String {
    let mut h = Sha1::new();
    h.update(b);
    h.finalize().iter().map(|x| format!("{:02x}", x)).collect()
}

/// Снимок локального проекта: относительный путь → хэш.
/// Снимок локальной папки: путь → хеш. Ошибку чтения НЕ принимаем за «файла нет»: иначе нечитаемый файл
/// (нет прав, блокировка, ещё не скачан из iCloud) выглядел бы удалённым, и удаление ушло бы в облако.
/// Не ошибка: папки нет совсем (NotFound) или файл исчез между чтением каталога и файла.
pub fn walk_local(dir: &Path) -> R<BTreeMap<String, String>> {
    fn io_err(what: &str, e: &std::io::Error) -> String {
        format!("Не удалось прочитать «{}»: {}. Синхронизация остановлена, чтобы не принять файл за удалённый.", what, e)
    }
    // Некоторые записи каталога можно пропустить, только если они действительно пропали.
    fn list(path: &Path, what: &str, must_exist: bool) -> R<Vec<(String, bool)>> {
        let rd = match fs::read_dir(path) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && !must_exist => return Ok(Vec::new()),
            Err(e) => return Err(io_err(what, &e)),
        };
        let mut out = Vec::new();
        for entry in rd {
            let entry = entry.map_err(|e| io_err(what, &e))?;
            let name = entry.file_name().to_string_lossy().to_string();
            match fs::symlink_metadata(entry.path()) {
                Ok(m) if m.file_type().is_symlink() => {} // не следуем по ссылке (symlink/junction)
                Ok(m) => out.push((name, m.is_file())),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {} // исчез по дороге
                Err(e) => return Err(io_err(&format!("{}/{}", what, name), &e)),
            }
        }
        Ok(out)
    }
    let mut out = BTreeMap::new();
    let mut add = |rel: String| -> R<()> {
        match fs::read(dir.join(&rel)) {
            Ok(b) => { out.insert(rel, hash_bytes(&b)); Ok(()) }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_err(&rel, &e)),
        }
    };
    for (name, is_file) in list(dir, "папку проекта", true)? {
        if is_file && is_syncable(&name) { add(name)?; }
    }
    for folder in FOLDERS {
        // Папку-ссылку (symlink/junction) не обходим: иначе прочитаем файлы вне корня проекта.
        if let Ok(m) = fs::symlink_metadata(dir.join(folder)) { if m.file_type().is_symlink() { continue; } }
        for (name, is_file) in list(&dir.join(folder), folder, false)? {
            let rel = format!("{}/{}", folder, name);
            if is_file && is_syncable(&rel) { add(rel)?; }
        }
    }
    Ok(out)
}

pub struct RemoteEntry {
    pub hash: String,
    pub bytes: Option<Vec<u8>>,
    pub sig: Option<String>,
}

type Cache = HashMap<String, (String, String)>; // rel → (sig, hash)

/// Сколько файлов качаем и грузим одновременно. Больше — Яндекс чаще отвечает 429.
const PARALLEL: usize = 4;

/// Выполнить `job` для каждого элемента на нескольких независимых дескрипторах хранилища.
/// Результаты — в порядке элементов; None — элемент не начат (отмена или сбой раньше). Без `fork` — None целиком:
/// вызывающий работает по-старому, последовательно.
fn run_parallel<I: Sync, O: Send>(
    remote: &dyn Remote, items: &[I], cancel: Option<&AtomicBool>,
    job: impl Fn(&mut dyn Remote, &I) -> O + Sync,
) -> Option<Vec<Option<O>>> {
    if items.len() < 2 { return None; }
    let n = PARALLEL.min(items.len());
    let mut workers: Vec<Box<dyn Remote>> = Vec::new();
    for _ in 0..n { workers.push(remote.fork()?); }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let slots: Vec<std::sync::Mutex<Option<O>>> = items.iter().map(|_| std::sync::Mutex::new(None)).collect();
    std::thread::scope(|sc| {
        for w in workers.iter_mut() {
            let (next, slots, job) = (&next, &slots, &job);
            sc.spawn(move || loop {
                if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) { break; }
                let i = next.fetch_add(1, Ordering::SeqCst);
                if i >= items.len() { break; }
                let out = job(w.as_mut(), &items[i]);
                *slots[i].lock().unwrap() = Some(out);
            });
        }
    });
    Some(slots.into_iter().map(|m| m.into_inner().unwrap()).collect())
}

fn walk_remote(remote: &mut dyn Remote, cache: Option<&Cache>, cancel: Option<&AtomicBool>, progress: Option<&ProgressFn>) -> R<BTreeMap<String, RemoteEntry>> {
    let mut files: Vec<(String, Option<String>)> = Vec::new();
    let mut stack = vec![String::new()];
    // Сначала списки целиком: ошибка списка не запускает чтение неполного снимка.
    while let Some(rel) = stack.pop() {
        for it in remote.list(&rel)? {
            let r = if rel.is_empty() { it.name.clone() } else { format!("{}/{}", rel, it.name) };
            if it.dir { stack.push(r); continue; }
            if !is_syncable(&r) { continue; }
            let sig = if it.mtime > 0 && it.size >= 0 { Some(format!("{}:{}", it.size, it.mtime)) } else { None };
            files.push((r, sig));
        }
    }
    let hit_of = |rel: &String, sig: &Option<String>| -> Option<String> {
        match (sig, cache) { (Some(s), Some(c)) => c.get(rel).filter(|x| &x.0 == s).map(|x| x.1.clone()), _ => None }
    };
    // Что не взято из кэша, скачиваем несколькими потоками сразу; ошибка любого файла останавливает проход,
    // как и при последовательном чтении.
    let need: Vec<String> = files.iter().filter(|(r, s)| hit_of(r, s).is_none()).map(|(r, _)| r.clone()).collect();
    let mut fetched: HashMap<String, Option<Vec<u8>>> = HashMap::new();
    let counter = std::sync::atomic::AtomicUsize::new(0);
    let total = need.len();
    if let Some(done) = run_parallel(&*remote, &need, cancel, |w, rel| {
        let r = w.read(rel);
        let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(p) = progress { p("download", n, total); }
        r
    }) {
        for (rel, got) in need.iter().zip(done) {
            match got {
                Some(Ok(b)) => { fetched.insert(rel.clone(), b); }
                Some(Err(e)) => return Err(e),
                None => {} // не начато: дочитаем ниже последовательно (или остановит отмена)
            }
        }
    }
    let mut out = BTreeMap::new();
    for (rel, sig) in files {
        if let Some(h) = hit_of(&rel, &sig) {
            out.insert(rel, RemoteEntry { hash: h, bytes: None, sig });
            continue;
        }
        if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
            return Err("Синхронизация остановлена. Изменения сохранены локально и уйдут при следующем обмене.".into());
        }
        let got = match fetched.remove(&rel) { Some(b) => b, None => remote.read(&rel)? };
        if let Some(bytes) = got {
            out.insert(rel, RemoteEntry { hash: hash_bytes(&bytes), bytes: Some(bytes), sig });
        }
    }
    Ok(out)
}

#[derive(Default, Debug, Clone)]
pub struct SyncResult {
    pub pulled: Vec<String>,
    pub pushed: Vec<String>,
    pub removed: Vec<String>,
    pub conflicts: Vec<String>,
}

// ---------- слова словаря (src/dict.js) ----------

use crate::dict::clean_words;

/// Слова, добавленные на другом устройстве, не теряем. Новый текст нашего project.json или None.
pub fn merge_meta_words(local: &[u8], remote: &[u8]) -> Option<Vec<u8>> {
    let l: Value = serde_json::from_slice(local).ok()?;
    let r: Value = serde_json::from_slice(remote).ok()?;
    let lw = l.get("words")?.as_array()?;
    let rw = r.get("words")?.as_array()?;
    let mut all = lw.clone();
    all.extend(rw.iter().cloned());
    let words = clean_words(&all);
    let local_clean = clean_words(lw);
    let local_strs: Vec<&str> = lw.iter().filter_map(|x| x.as_str()).collect();
    if words.len() == local_clean.len() && words.iter().all(|w| local_strs.contains(&w.as_str())) { return None; }
    let mut obj = l.as_object()?.clone();
    obj.insert("words".into(), json!(words));
    Some(serde_json::to_string_pretty(&Value::Object(obj)).ok()?.into_bytes())
}

const META_LISTS: [&str; 5] = ["chapters", "characters", "places", "items", "notes"];

fn id_of(v: &Value) -> Option<&str> { v.get("id").and_then(|x| x.as_str()) }

/// Слияние project.json, когда он разошёлся на двух устройствах: побеждает наш, но то, что появилось на другом
/// (главы, карточки, заметки, слова словаря), не теряется. Запись с чужого устройства добавляется, если её id у нас нет
/// ни в списках, ни в корзине (удалённое нами не воскрешаем). Новый текст нашего project.json или None.
pub fn merge_meta(local: &[u8], remote: &[u8]) -> Option<Vec<u8>> {
    let l: Value = serde_json::from_slice(local).ok()?;
    let r: Value = serde_json::from_slice(remote).ok()?;
    r.as_object()?;
    let mut out = l.as_object()?.clone();
    let ours = |key: &str| -> Vec<Value> { l.get(key).and_then(|x| x.as_array()).cloned().unwrap_or_default() };
    let mut known: std::collections::HashSet<String> = std::collections::HashSet::new();
    for key in META_LISTS.iter().copied().chain(std::iter::once("trash")) {
        for e in ours(key) { if let Some(id) = id_of(&e) { known.insert(id.to_string()); } }
    }
    let mut changed = false;
    for key in META_LISTS {
        let Some(remote_list) = r.get(key).and_then(|x| x.as_array()) else { continue };
        let mut merged = ours(key);
        let before = merged.len();
        let mut list_changed = false;
        let mut prev: Option<String> = None;
        for e in remote_list {
            let Some(id) = id_of(e) else { continue };
            if !known.contains(id) {
                // рядом с тем, после чего запись стоит у автора на другом устройстве
                let at = prev.as_ref().and_then(|p| merged.iter().position(|x| id_of(x) == Some(p.as_str()))).map(|i| i + 1).unwrap_or(0);
                merged.insert(at, e.clone());
                known.insert(id.to_string());
                list_changed = true;
                changed = true;
            } else if key == "chapters" {
                // Поэлементное слияние метаданных существующих глав: заполняем пустые поля
                // и объединяем комментарии по id (паритет с src/meta-merge.js).
                if let Some(pos) = merged.iter().position(|x| id_of(x) == Some(id)) {
                    if let (Some(cur_obj), Some(rem_obj)) = (merged[pos].as_object_mut(), e.as_object()) {
                        for field in ["synopsis", "notes", "marker", "goal"] {
                            let local_empty = match cur_obj.get(field) {
                                None | Some(Value::Null) => true,
                                Some(Value::String(s)) => s.is_empty(),
                                _ => false,
                            };
                            let rem_val = rem_obj.get(field);
                            let rem_filled = match rem_val {
                                None | Some(Value::Null) => false,
                                Some(Value::String(s)) => !s.is_empty(),
                                _ => true,
                            };
                            if local_empty && rem_filled {
                                cur_obj.insert(field.to_string(), rem_val.unwrap().clone());
                                list_changed = true;
                                changed = true;
                            }
                        }
                        if let Some(rem_cmts) = rem_obj.get("comments").and_then(|v| v.as_array()) {
                            let mut base_cmts = cur_obj.get("comments").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                            let mut seen: std::collections::HashSet<String> = base_cmts.iter()
                                .filter_map(|c| c.get("id").and_then(|x| x.as_str()).map(String::from))
                                .collect();
                            let before_c = base_cmts.len();
                            for c in rem_cmts {
                                if let Some(cid) = c.get("id").and_then(|x| x.as_str()) {
                                    if seen.insert(cid.to_string()) { base_cmts.push(c.clone()); }
                                }
                            }
                            if base_cmts.len() != before_c {
                                cur_obj.insert("comments".into(), Value::Array(base_cmts));
                                list_changed = true;
                                changed = true;
                            }
                        }
                    }
                }
            }
            if merged.iter().any(|x| id_of(x) == Some(id)) { prev = Some(id.to_string()); }
        }
        if merged.len() != before || list_changed { out.insert(key.to_string(), Value::Array(merged)); }
    }
    if let Some(remote_trash) = r.get("trash").and_then(|x| x.as_array()) {
        let mut trash = ours("trash");
        let have: std::collections::HashSet<String> = trash.iter().filter_map(|e| e.get("tid").and_then(|x| x.as_str()).map(String::from)).collect();
        let before = trash.len();
        for e in remote_trash {
            let (Some(tid), Some(id)) = (e.get("tid").and_then(|x| x.as_str()), id_of(e)) else { continue };
            if !have.contains(tid) && !known.contains(id) { trash.push(e.clone()); }
        }
        if trash.len() != before { out.insert("trash".into(), Value::Array(trash)); changed = true; }
    }
    let mut remote_note_groups: Vec<String> = r.get("noteGroups").and_then(|x| x.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    if let Some(rn) = r.get("notes").and_then(|x| x.as_array()) {
        for n in rn {
            if let Some(g) = n.get("group").and_then(|v| v.as_str()) {
                let s = g.split_whitespace().collect::<Vec<_>>().join(" ");
                if !s.is_empty() { remote_note_groups.push(s); }
            }
        }
    }
    if !remote_note_groups.is_empty() {
        let base_groups = ours("noteGroups");
        let mut merged_groups: Vec<Value> = Vec::new();
        let mut seen_groups: std::collections::HashSet<String> = std::collections::HashSet::new();
        let base_strs = base_groups.iter().filter_map(|v| v.as_str().map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")));
        for g in base_strs.chain(remote_note_groups.into_iter()) {
            let trimmed: String = g.chars().take(80).collect();
            let s = trimmed.trim().to_string();
            if s.is_empty() { continue; }
            if seen_groups.insert(s.clone()) {
                merged_groups.push(json!(s));
                if merged_groups.len() >= 60 { break; }
            }
        }
        if merged_groups.len() > base_groups.len() || (l.get("noteGroups").is_none() && !merged_groups.is_empty()) {
            out.insert("noteGroups".into(), Value::Array(merged_groups));
            changed = true;
        }
    }
    if let Some(remote_icons) = r.get("customIcons").and_then(|x| x.as_array()) {
        let base_icons = ours("customIcons");
        let mut merged_icons: Vec<Value> = Vec::new();
        let mut seen_icons: std::collections::HashSet<String> = std::collections::HashSet::new();
        for v in base_icons.iter().chain(remote_icons.iter()) {
            let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) else { continue };
            if seen_icons.insert(s.to_string()) {
                merged_icons.push(json!(s));
                if merged_icons.len() >= 120 { break; }
            }
        }
        if merged_icons.len() > base_icons.len() || (l.get("customIcons").is_none() && !merged_icons.is_empty()) {
            out.insert("customIcons".into(), Value::Array(merged_icons));
            changed = true;
        }
    }
    const KNOWN_TOP_KEYS: [&str; 20] = [
        "app", "version", "name", "mode", "chapters", "characters", "places", "items", "notes", "trash",
        "templates", "projectGoal", "analysisSkip", "words", "customIcons", "noteGroups", "deadline",
        "defaultGoal", "goalUnit", "charLimit",
    ];
    if let Some(rv) = r.get("version").and_then(|x| x.as_i64()) {
        let lv = l.get("version").and_then(|x| x.as_i64()).unwrap_or(1);
        if rv > lv {
            out.insert("version".into(), json!(rv));
            changed = true;
        }
    }
    if let Some(rmap) = r.as_object() {
        for (k, v) in rmap {
            if !KNOWN_TOP_KEYS.contains(&k.as_str()) && !out.contains_key(k) {
                out.insert(k.clone(), v.clone());
                changed = true;
            }
        }
    }
    let text = if changed { Some(serde_json::to_string_pretty(&Value::Object(out)).ok()?.into_bytes()) } else { None };
    // слова словаря (добавленные на другом устройстве) сливаются тем же проходом
    merge_meta_words(text.as_deref().unwrap_or(local), remote).or(text)
}

// ---------- движок ----------

/// Тестовая точка конфликтной ветки sync: после чтения локального project.json, до записи результата слияния.
/// Живёт только в unit-тестах (`cfg(test)`): в обычной сборке и в интеграционных тестах её нет.
#[cfg(test)]
pub(crate) mod sync_hook {
    use std::cell::RefCell;
    type Hook = Box<dyn FnOnce()>;
    thread_local! {
        static HOOK: RefCell<Option<Hook>> = RefCell::new(None);
        static REMOTE_HOOK: RefCell<Option<Hook>> = RefCell::new(None);
        static REMOTE_AFTER_HOOK: RefCell<Option<Hook>> = RefCell::new(None);
    }
    /// Вторая точка: в write_checked перед проверкой версии в облаке (имитирует запись с другого устройства).
    pub fn set_remote<F: FnOnce() + 'static>(f: F) { REMOTE_HOOK.with(|h| *h.borrow_mut() = Some(Box::new(f))); }
    pub fn fire_remote() {
        let hook = REMOTE_HOOK.with(|h| h.borrow_mut().take());
        if let Some(hook) = hook { hook(); }
    }
    /// Третья точка: в write_checked после проверки версии, перед самой записью (гонка создания).
    pub fn set_remote_after<F: FnOnce() + 'static>(f: F) { REMOTE_AFTER_HOOK.with(|h| *h.borrow_mut() = Some(Box::new(f))); }
    pub fn fire_remote_after() {
        let hook = REMOTE_AFTER_HOOK.with(|h| h.borrow_mut().take());
        if let Some(hook) = hook { hook(); }
    }
    pub fn set<F: FnOnce() + 'static>(f: F) { HOOK.with(|h| *h.borrow_mut() = Some(Box::new(f))); }
    pub fn fire() {
        let hook = HOOK.with(|h| h.borrow_mut().take());
        if let Some(hook) = hook { hook(); }
    }
}

/// Ход обмена: этап («download» — скачивание, «upload» — отправка), сделано, всего.
pub type ProgressFn = Arc<dyn Fn(&str, usize, usize) + Send + Sync>;

pub struct FolderSync<T: Remote> {
    pub dir: PathBuf,
    pub remote: T,
    state_file: Option<PathBuf>,
    state: BTreeMap<String, String>,
    cache: Cache,
    /// Флаг остановки сессии (владелец — davlink). Проверяется перед каждой НОВОЙ записью:
    /// уже отправленный запрос доигрывается, но результат не приводит к новым записям/сохранению.
    cancel: Option<Arc<AtomicBool>>,
    progress: Option<ProgressFn>,
}

fn label_of(rel: &str) -> String { if rel.contains('/') { stem(rel) } else { rel.to_string() } }

/// Человекочитаемое имя элемента для папки «Конфликты» по локальному `project.json`,
/// если это глава, карточка или заметка; иначе возвращается имя файла без расширения.
fn label_for_in(dir: &Path, rel: &str) -> String {
    let fallback = label_of(rel);
    let Some((folder, file)) = rel.split_once('/') else { return fallback };
    let list_key = match folder {
        "Главы" => "chapters",
        "Персонажи" => "characters",
        "Места" => "places",
        "Предметы" => "items",
        "Заметки" => "notes",
        _ => return fallback,
    };
    let id = stem(file);
    if id.is_empty() { return fallback; }
    let Ok(raw) = fs::read_to_string(dir.join("project.json")) else { return fallback };
    let Ok(meta) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else { return fallback };
    let Some(items) = meta.get(list_key).and_then(|v| v.as_array()) else { return fallback };
    for it in items {
        if it.get("id").and_then(|v| v.as_str()) == Some(id.as_str()) {
            if let Some(title) = it.get("title").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                return title.to_string();
            }
        }
    }
    fallback
}

impl<T: Remote> FolderSync<T> {
    pub fn new(dir: &Path, remote: T, state_file: Option<PathBuf>) -> R<Self> {
        let mut s = FolderSync { dir: dir.to_path_buf(), remote, state_file, state: BTreeMap::new(), cache: HashMap::new(), cancel: None, progress: None };
        s.load()?;
        Ok(s)
    }

    /// Подключить флаг остановки сессии (davlink::Work). Отмена кооперативная: проверяется
    /// перед каждой новой записью в локальные файлы, облако, «Конфликты» и state.
    pub fn set_cancel(&mut self, cancel: Option<Arc<AtomicBool>>) { self.cancel = cancel; }
    pub fn set_progress(&mut self, progress: Option<ProgressFn>) { self.progress = progress; }

    fn ensure_not_cancelled(&self) -> R<()> {
        if self.cancel.as_ref().map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
            return Err("Синхронизация остановлена. Изменения сохранены локально и уйдут при следующем обмене.".into());
        }
        Ok(())
    }

    fn cache_file(&self) -> Option<PathBuf> { self.state_file.as_ref().map(|p| PathBuf::from(format!("{}.cache", p.display()))) }

    /// Загрузка состояния: отсутствие файла — это первая синхронизация (безопасно); порча или ошибка
    /// чтения — Err, чтобы не принять повреждённое состояние за «первый запуск» и не затереть данные.
    fn load(&mut self) -> R<()> {
        if let Some(f) = &self.state_file {
            match fs::read_to_string(f) {
                Ok(raw) => {
                    let v: Value = serde_json::from_str(&raw).map_err(|e| format!(
                        "Файл состояния синхронизации повреждён: {}. Синхронизация остановлена, чтобы не затереть данные; проверьте папку проекта.", e))?;
                    // Формат состояния: объект { "путь": "хэш-строка" } — так пишет save().
                    // Синтаксически корректный, но иной JSON нельзя принимать за пустое/частичное
                    // состояние: неполный снимок опасен (решения об удалении/перезаписи), и это
                    // не «первая синхронизация». Валидируем целиком, затем заменяем state.
                    let Some(obj) = v.as_object() else {
                        return Err("Файл состояния синхронизации имеет неподдерживаемую структуру: ожидается объект «путь → хэш». Синхронизация остановлена, чтобы не затереть данные.".into());
                    };
                    let mut parsed = BTreeMap::new();
                    for (k, v) in obj {
                        let Some(hash) = v.as_str() else {
                            return Err(format!(
                                "Файл состояния синхронизации имеет неподдерживаемую структуру: для «{}» ожидается строка-хэш. Синхронизация остановлена, чтобы не затереть данные.", k));
                        };
                        parsed.insert(k.clone(), hash.to_string());
                    }
                    self.state = parsed;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {} // состояния ещё нет: первая синхронизация
                Err(e) => return Err(format!("Не удалось прочитать состояние синхронизации: {}. Синхронизация остановлена, чтобы не затереть данные.", e)),
            }
        }
        // Кэш — производная величина: порча или ошибка чтения не опасны, просто перечитаем файлы.
        let Some(cf) = self.cache_file() else { return Ok(()) };
        let Ok(raw) = fs::read_to_string(cf) else { return Ok(()) };
        let Ok(v) = serde_json::from_str::<Value>(&raw) else { return Ok(()) };
        if v.get("version").and_then(|x| x.as_i64()) != Some(1) { return Ok(()) }
        let Some(files) = v.get("files").and_then(|x| x.as_object()) else { return Ok(()) };
        let sig_re = Regex::new(r"^\d+:\d+$").unwrap();
        let hash_re = Regex::new(r"^[a-f0-9]{40}$").unwrap();
        for (rel, e) in files {
            let (Some(sig), Some(hash)) = (e.get("sig").and_then(|x| x.as_str()), e.get("hash").and_then(|x| x.as_str())) else { continue };
            if !is_syncable(rel) || !sig_re.is_match(sig) || !hash_re.is_match(hash) || self.state.get(rel).map(|s| s.as_str()) != Some(hash) { continue; }
            self.cache.insert(rel.clone(), (sig.to_string(), hash.to_string()));
        }
        Ok(())
    }

    /// Сохранение состояния: ошибка записи возвращается. Кэш — производная величина, его ошибка
    /// не отменяет уже выполненную синхронизацию.
    fn save(&self) -> R<()> {
        self.ensure_not_cancelled()?;
        let Some(f) = &self.state_file else { return Ok(()) };
        if let Some(p) = f.parent() { fs::create_dir_all(p).map_err(|e| format!("Не удалось создать папку состояния синхронизации: {}.", e))?; }
        let st: serde_json::Map<String, Value> = self.state.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        write_atomic_bytes(f, serde_json::to_string_pretty(&Value::Object(st)).unwrap().as_bytes())
            .map_err(|e| format!("Не удалось сохранить состояние синхронизации: {}. Повторите синхронизацию.", e))?;
        if let Some(cf) = self.cache_file() {
            let files: serde_json::Map<String, Value> = self.cache.iter()
                .filter(|(rel, e)| self.state.get(*rel) == Some(&e.1))
                .map(|(rel, e)| (rel.clone(), json!({ "sig": e.0, "hash": e.1 }))).collect();
            let _ = write_atomic_bytes(&cf, serde_json::to_string_pretty(&json!({ "version": 1, "files": files })).unwrap().as_bytes());
        }
        Ok(())
    }

    pub fn state(&self) -> BTreeMap<String, String> { self.state.clone() }

    fn read_local(&self, rel: &str) -> R<Vec<u8>> { fs::read(self.dir.join(rel)).map_err(|e| format!("{}: {}", rel, e)) }

    /// Хэш локального файла на диске; None, если файла уже нет. Позволяет заметить сохранение,
    /// случившееся после walk_local, но до обработки файла в проходе.
    fn local_hash(&self, rel: &str) -> R<Option<String>> {
        match fs::read(self.dir.join(rel)) {
            Ok(b) => Ok(Some(hash_bytes(&b))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("{}: {}", rel, e)),
        }
    }

    fn write_local(&self, rel: &str, bytes: &[u8]) -> R<()> {
        self.ensure_not_cancelled()?;
        let target = self.dir.join(rel);
        if let Some(p) = target.parent() { fs::create_dir_all(p).map_err(|e| e.to_string())?; }
        write_atomic_bytes(&target, bytes)
    }

    fn remote_bytes(&mut self, entry: &mut RemoteEntry, rel: &str) -> R<Vec<u8>> {
        if let Some(b) = &entry.bytes { return Ok(b.clone()); }
        let b = self.remote.read(rel)?.ok_or("Файл в папке недоступен. Синхронизация остановлена, ничего не удалено.")?;
        entry.bytes = Some(b.clone());
        Ok(b)
    }

    /// Чужую (или вытесненную) версию кладём в «Конфликты» и у нас, и в папке.
    /// Ошибка чтения имени-кандидата и ошибка облачного сохранения копии НЕ подавляются: иначе вызывающая
    /// операция (перезапись/удаление вытесняемой версии) продолжилась бы, хотя копия не подтверждена.
    fn keep(&mut self, rel: &str, bytes: &[u8], label: &str, suffix: &str) -> R<String> {
        self.ensure_not_cancelled()?;
        // Имя должно подойти и у нас, и в папке: другая версия под тем же именем (та же секунда) не затирается,
        // тогда берётся имя с SHA-256. Проверка папки идёт без замка: сеть под замком не держим.
        let mut candidates: Vec<String> = Vec::new();
        for name in conflict_names(&now_local(), label, suffix, &extname(rel), bytes) {
            let rel_conflict = format!("{}/{}", CONFLICT_DIR, name);
            match self.remote.read(&rel_conflict) {
                Ok(None) => candidates.push(name),
                // содержимое уже подтверждено чтением — ту же версию можно переиспользовать
                Ok(Some(b)) if b.as_slice() == bytes => candidates.push(name),
                // известная ДРУГАЯ версия под этим именем: имя не занимаем
                Ok(Some(_)) => {}
                Err(e) => {
                    return Err(format!(
                        "Не удалось прочитать конфликтную копию «{}»: {}. Вытесненная версия не сохранена — операция остановлена.",
                        rel_conflict, e
                    ))
                }
            }
        }
        if candidates.is_empty() {
            return Err("Не удалось подобрать имя для конфликтной копии: все имена заняты другими версиями. Операция остановлена.".into());
        }
        // Подбор имени ходил в сеть: не сохраняем локальную копию и не начинаем новую облачную запись после отмены.
        self.ensure_not_cancelled()?;
        let name = save_conflict_copy(&self.dir.join(CONFLICT_DIR), &candidates, bytes)?;
        let rel_conflict = format!("{}/{}", CONFLICT_DIR, name);
        self.ensure_not_cancelled()?;
        match self.remote.mkdir(CONFLICT_DIR).and_then(|_| self.remote.write(&rel_conflict, bytes)) {
            Ok(()) => {
                self.state.insert(rel_conflict, hash_bytes(bytes));
                Ok(name)
            }
            Err(e) => Err(format!(
                "Не удалось сохранить конфликтную копию «{}» в папке: {}. Локальная копия сохранена, вытесняемая версия не изменялась. Операция остановлена.",
                rel_conflict, e
            )),
        }
    }
    /// Запись в облако с проверкой версии: перед записью файл читается заново, и если он не такой, каким мы его видели
    /// (`expect` — хэш, None — «файла не было»), чужая версия сначала сохраняется в «Конфликтах». Список в начале прохода
    /// может быть старше записи на минуты, а кэш по размеру и дате не видит правку с тем же размером и временем.
    /// Ошибка чтения отменяет запись: лучше повторить проход, чем затереть чужую версию вслепую.
    fn write_checked(&mut self, rel: &str, data: &[u8], expect: Option<&str>, res: &mut SyncResult) -> R<()> {
        self.ensure_not_cancelled()?;
        #[cfg(test)]
        sync_hook::fire_remote();
        if let Some((parent, _)) = rel.rsplit_once('/') { self.remote.mkdir(parent)?; }
        // Нового файла в облаке, по нашим сведениям, нет: лишнее чтение не делаем, это защищает create без перезаписи.
        let fresh = if expect.is_some() { self.remote.read(rel)? } else { None };
        if let Some(b) = &fresh {
            let h = hash_bytes(b);
            if Some(h.as_str()) != expect && h != hash_bytes(data) {
                let label = label_for_in(&self.dir, rel);
                self.keep_foreign(rel, b, &label)?;
                if !res.conflicts.contains(&rel.to_string()) { res.conflicts.push(rel.to_string()); }
            }
        }
        // Сетевые чтения и сохранение конфликтной копии — реальное ожидание: перед новой записью
        // проверяем отмену ещё раз (проверка в начале функции уже устарела).
        self.ensure_not_cancelled()?;
        #[cfg(test)]
        sync_hook::fire_remote_after();
        if expect.is_none() {
            // Файла, по нашим сведениям, ещё нет: пишем без перезаписи. Если другое устройство успело
            // создать его между проверкой и записью, create это обнаружит и чужое не будет затёрто молча.
            match self.remote.create(rel, data) {
                Ok(()) => return Ok(()),
                Err(_) => {
                    // Отказ create — не повод начинать fallback-запись после отмены.
                    self.ensure_not_cancelled()?;
                    if fresh.is_none() {
                        if let Some(b) = self.remote.read(rel)? {
                            if hash_bytes(&b) != hash_bytes(data) {
                                let label = label_for_in(&self.dir, rel);
                                self.keep_foreign(rel, &b, &label)?;
                                if !res.conflicts.contains(&rel.to_string()) { res.conflicts.push(rel.to_string()); }
                            }
                        }
                    }
                    self.ensure_not_cancelled()?;
                }
            }
        }
        self.ensure_not_cancelled()?;
        self.remote.write(rel, data)
    }

    fn remove_local(&self, rel: &str) -> R<()> {
        self.ensure_not_cancelled()?;
        match fs::remove_file(self.dir.join(rel)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Не удалось удалить локальный файл «{}»: {}. Синхронизация остановлена, состояние не изменено.", rel, e)),
        }
    }

    fn keep_foreign(&mut self, rel: &str, bytes: &[u8], label: &str) -> R<String> { self.keep(rel, bytes, label, "с другого устройства") }

    /// Решение по одному файлу: r — хеш в облаке, l — у нас, b — последний согласованный (None, если нет).
    /// Решение принимаем заново, если перечитывание локального файла показало, что снимок l устарел
    /// (сохранение во время прохода). Обычная ветка выходит через return.
    fn settle(&mut self, rel: &String, remote: &mut BTreeMap<String, RemoteEntry>, local: &mut BTreeMap<String, String>, res: &mut SyncResult) -> R<()> {
    loop {
        let r = remote.get(rel).map(|e| e.hash.clone());
        let l = local.get(rel).cloned();
        let b = self.state.get(rel).cloned();
        if r.is_none() && l.is_none() { self.state.remove(rel); return Ok(()); }
        if r.is_some() && r == l { self.state.insert(rel.clone(), r.unwrap()); return Ok(()); }

        if let (Some(rh), Some(lh)) = (&r, &l) {
            if b.as_ref() == Some(rh) {
                let data = self.read_local(rel)?;
                self.write_checked(rel, &data, Some(rh), res)?;
                self.state.insert(rel.clone(), lh.clone());
                res.pushed.push(rel.clone());
                return Ok(());
            }
            if b.as_ref() == Some(lh) {
                // Облако обновило файл, а снимок говорит, что мы его не меняли. Перед тем как затереть свой файл,
                // перечитаем его: сохранение во время этого прохода уже изменило файл. Замок не даёт штатному
                // сохранению вклиниться между проверкой и записью; сетевых вызовов под замком нет.
                let mut e = remote.remove(rel).unwrap();
                let bytes = self.remote_bytes(&mut e, rel);
                remote.insert(rel.clone(), e);
                let bytes = bytes?;
                let _guard = crate::store::sync_save_lock().lock().map_err(|_| "Внутренний замок сохранения недоступен.".to_string())?;
                if let Some(fresh) = self.local_hash(rel)? {
                    if &fresh != lh {
                        local.insert(rel.clone(), fresh);
                        continue;
                    }
                }
                self.write_local(rel, &bytes)?;
                self.state.insert(rel.clone(), rh.clone());
                res.pulled.push(rel.clone());
                return Ok(());
            }
            let mut e = remote.remove(rel).unwrap();
            let foreign = self.remote_bytes(&mut e, rel);
            remote.insert(rel.clone(), e);
            let foreign = foreign?;
            let label = label_for_in(&self.dir, rel);
            self.keep_foreign(rel, &foreign, &label)?;
            // Чтение, слияние и запись под общим замком: сохранение не вклинится между чтением и записью
            // и не будет затёрто результатом, посчитанным по старой версии. Сети под замком нет.
            let with_words = {
                let _guard = crate::store::sync_save_lock().lock().map_err(|_| "Внутренний замок сохранения недоступен.".to_string())?;
                let mine = self.read_local(rel)?;
                #[cfg(test)]
                if rel == "project.json" { sync_hook::fire(); } // ТЕСТОВАЯ ТОЧКА: после чтения, до записи результата
                let merged = if rel == "project.json" { merge_meta(&mine, &foreign) } else { None };
                if let Some(w) = &merged { self.write_local(rel, w)?; }
                merged
            };
            let now_local = self.read_local(rel)?;
            let foreign_hash = hash_bytes(&foreign);
            self.write_checked(rel, &now_local, Some(&foreign_hash), res)?;
            self.state.insert(rel.clone(), match &with_words { Some(w) => hash_bytes(w), None => lh.clone() });
            res.pushed.push(rel.clone());
            res.conflicts.push(rel.clone());
            return Ok(());
        }

        if let Some(rh) = &r { // снаружи есть, у нас нет
            let mut e = remote.remove(rel).unwrap();
            let bytes = self.remote_bytes(&mut e, rel);
            remote.insert(rel.clone(), e);
            if b.is_none() {
                self.write_local(rel, &bytes?)?;
                self.state.insert(rel.clone(), rh.clone());
                res.pulled.push(rel.clone());
            } else if b.as_ref() == Some(rh) {
                // Мы удалили файл, а в облаке его не меняли: убираем и там. Ошибку удаления не выдаём за успех:
                // состояние не меняем, повторим при следующем проходе.
                self.ensure_not_cancelled()?;
                self.remote.remove(rel)?;
                self.state.remove(rel);
                res.removed.push(rel.clone());
            } else {
                // Мы удалили, а на другом устройстве файл успели изменить: правка важнее удаления, файл возвращается.
                self.write_local(rel, &bytes?)?;
                self.state.insert(rel.clone(), rh.clone());
                res.pulled.push(rel.clone());
            }
            return Ok(());
        }

        // у нас есть, снаружи нет
        let lh = l.unwrap();
        if b.is_none() {
            let data = self.read_local(rel)?;
            self.write_checked(rel, &data, None, res)?;
            self.state.insert(rel.clone(), lh);
            res.pushed.push(rel.clone());
        } else if Some(&lh) == b.as_ref() {
            // Перед удалением перечитаем локальный файл: сохранение во время прохода могло изменить его.
            {
                let _guard = crate::store::sync_save_lock().lock().map_err(|_| "Внутренний замок сохранения недоступен.".to_string())?;
                if let Some(fresh) = self.local_hash(rel)? {
                    if fresh != lh {
                        local.insert(rel.clone(), fresh);
                        continue;
                    }
                }
            }
            // Прямое чтение подтверждает исчезновение: неполный список облака не должен приводить к удалению.
            if self.remote.read(rel)?.is_some() { return Ok(()); }
            self.remove_local(rel)?;
            self.state.remove(rel);
            res.pulled.push(rel.clone());
        } else {
            res.conflicts.push(rel.clone());
        }
        return Ok(());
    }

    }

    /// Новые файлы (в облаке нет, в прошлых проходах не было) грузим несколькими потоками сразу: на Яндекс Диске
    /// каждый файл — несколько запросов, и по одному первый обмен тянется минутами. Грузим только `create`
    /// (без перезаписи); всё, что не вышло, остаётся обычному решению `settle`, которое разберёт причину.
    fn upload_new(&mut self, rels: &BTreeSet<String>, remote: &mut BTreeMap<String, RemoteEntry>, local: &BTreeMap<String, String>, res: &mut SyncResult) -> R<()> {
        self.ensure_not_cancelled()?;
        let mut jobs: Vec<(String, Vec<u8>, String)> = Vec::new();
        for rel in rels {
            if remote.contains_key(rel) || self.state.contains_key(rel) { continue; }
            let Some(lh) = local.get(rel) else { continue };
            let Ok(data) = self.read_local(rel) else { continue };
            if &hash_bytes(&data) != lh { continue; } // файл успели сохранить: решит settle
            jobs.push((rel.clone(), data, lh.clone()));
        }
        if jobs.len() < 2 { return Ok(()); }
        // Папки создаём заранее и по одному: потоки не спорят за создание одной папки.
        let mut dirs: BTreeSet<&str> = BTreeSet::new();
        for (rel, _, _) in &jobs { if let Some((parent, _)) = rel.rsplit_once('/') { dirs.insert(parent); } }
        for d in dirs { self.remote.mkdir(d)?; }
        self.ensure_not_cancelled()?;
        let counter = std::sync::atomic::AtomicUsize::new(0);
        let total = jobs.len();
        let progress = self.progress.clone();
        let done = run_parallel(&self.remote, &jobs, self.cancel.as_deref(), |w, (rel, data, _)| {
            let r = w.create(rel, data);
            let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(p) = &progress { p("upload", n, total); }
            r
        });
        let Some(done) = done else { return Ok(()) };
        for ((rel, _, lh), out) in jobs.iter().zip(done) {
            if let Some(Ok(())) = out {
                self.state.insert(rel.clone(), lh.clone());
                remote.insert(rel.clone(), RemoteEntry { hash: lh.clone(), bytes: None, sig: None });
                res.pushed.push(rel.clone());
            }
        }
        self.ensure_not_cancelled()
    }

    /// Один проход: что снаружи — к нам, что у нас — наружу.
    pub fn sync(&mut self) -> R<SyncResult> {
        self.ensure_not_cancelled()?;
        let cache = std::mem::take(&mut self.cache);
        let walked = walk_remote(&mut self.remote, Some(&cache), self.cancel.as_deref(), self.progress.as_ref());
        self.cache = cache;
        let mut remote = walked?;
        let mut local = walk_local(&self.dir)?;
        let mut res = SyncResult::default();
        let rr = root_re();

        let had_root = self.state.keys().any(|k| rr.is_match(k));
        let has_root = remote.keys().any(|k| rr.is_match(k));
        if had_root && !has_root {
            return Err("В папке не видно файлов проекта (облако не отвечает или папка пуста). Синхронизация остановлена, ничего не удалено.".into());
        }
        // То же с нашей стороны: если у нас пропал сам project.json (папка пуста, диск не подключён), главы не «удалены»,
        // и в облако это удаление не отправляется.
        let project_re = Regex::new(r"^project.*\.json$").unwrap();
        if self.state.keys().any(|k| project_re.is_match(k)) && !local.keys().any(|k| project_re.is_match(k)) {
            return Err("На этом устройстве не видно файлов проекта (папка пуста или диск не подключён). Синхронизация остановлена, в облаке ничего не удалено.".into());
        }
        let rels: BTreeSet<String> = remote.keys().chain(local.keys()).chain(self.state.keys()).filter(|r| is_syncable(r)).cloned().collect();
        let vanished = rels.iter().filter(|r| self.state.contains_key(*r) && !remote.contains_key(*r) && local.get(*r) == self.state.get(*r)).count();
        let tracked = self.state.keys().filter(|r| is_syncable(r)).count();
        if vanished >= MASS_DELETE_MIN && vanished * 2 >= tracked {
            return Err("Снаружи пропала большая часть файлов проекта. Похоже на неполный ответ облака, поэтому синхронизация остановлена и у вас ничего не удалено.".into());
        }

        let state_before = self.state.clone();
        let step = (|| -> R<()> {
            self.upload_new(&rels, &mut remote, &local, &mut res)?;
            for rel in &rels { self.settle(rel, &mut remote, &mut local, &mut res)?; }
            Ok(())
        })();
        if let Err(e) = step {
            if self.state != state_before && self.ensure_not_cancelled().is_ok() {
                let _ = self.save();
            }
            return Err(e);
        }

        self.cache.clear();
        for (rel, e) in &remote {
            if let Some(sig) = &e.sig {
                if !res.pushed.contains(rel) && !res.conflicts.contains(rel) && !res.removed.contains(rel) { self.cache.insert(rel.clone(), (sig.clone(), e.hash.clone())); }
            }
        }
        self.save()?;
        Ok(res)
    }

    /// Быстрая выгрузка только указанных файлов.
    pub fn push(&mut self, rels: &[String]) -> R<SyncResult> {
        let mut res = SyncResult::default();
        let uniq: BTreeSet<&String> = rels.iter().collect();
        let state_before = self.state.clone();
        let step = (|| -> R<()> {
            for rel in uniq {
                if !is_syncable(rel) { continue; }
                self.cache.remove(rel);
                // Снимок облака берём только по этому файлу, а решение то же, что в обычном проходе.
                let bytes = self.remote.read(rel)?;
                let mut remote = BTreeMap::new();
                if let Some(b) = bytes { remote.insert(rel.clone(), RemoteEntry { hash: hash_bytes(&b), bytes: Some(b), sig: None }); }
                let mut local = BTreeMap::new();
                if let Some(h) = self.local_hash(rel)? { local.insert(rel.clone(), h); }
                self.settle(rel, &mut remote, &mut local, &mut res)?;
            }
            Ok(())
        })();
        if let Err(e) = step {
            if self.state != state_before && self.ensure_not_cancelled().is_ok() {
                let _ = self.save();
            }
            return Err(e);
        }
        self.save()?;
        Ok(res)
    }

    /// Выгрузить локальный проект поверх папки; чего у нас нет, уходит в «Конфликты» папки.
    pub fn replace_all(&mut self) -> R<usize> {
        let remote = walk_remote(&mut self.remote, None, self.cancel.as_deref(), self.progress.as_ref())?;
        let local = walk_local(&self.dir)?;
        let mut hidden = 0;
        for (rel, e) in &remote {
            if local.contains_key(rel) || rel.starts_with(&format!("{}/", CONFLICT_DIR)) { continue; }
            let bytes = e.bytes.as_deref().unwrap_or(&[]);
            // Другая версия под тем же именем (та же секунда) не затирается: берём имя с SHA-256, иначе останавливаемся.
            let label = label_for_in(&self.dir, rel);
            let name = conflict_names(&now_local(), &label, "было в папке", &extname(rel), bytes).into_iter()
                .find(|n| !matches!(self.remote.read(&format!("{}/{}", CONFLICT_DIR, n)), Ok(Some(b)) if b.as_slice() != bytes))
                .ok_or_else(|| "Копия в «Конфликты» уже существует и была изменена. Замена остановлена, чтобы не затереть её.".to_string())?;
            self.remote.mkdir(CONFLICT_DIR)?;
            self.remote.write(&format!("{}/{}", CONFLICT_DIR, name), bytes)?;
            self.remote.remove(rel)?;
            hidden += 1;
        }
        self.export_all()?;
        Ok(hidden)
    }

    /// Взять облачный проект за основу при первом подключении к непустой папке.
    /// Локальные версии, которые облако заменит или не содержит, сначала сохраняются в «Конфликты»
    /// (локально и в папке). Затем облако скачивается целиком, а лишние локальные файлы убираются
    /// из проекта — только после того, как их версии подтверждённо сохранены.
    pub fn take_cloud(&mut self) -> R<usize> {
        self.ensure_not_cancelled()?;
        let remote = walk_remote(&mut self.remote, None, self.cancel.as_deref(), self.progress.as_ref())?;
        let local = walk_local(&self.dir)?;
        // Сначала читаем все вытесняемые версии: ошибка чтения останавливает операцию до любых изменений.
        let mut keep: Vec<(String, Vec<u8>)> = vec![];
        for (rel, lh) in &local {
            if rel.starts_with(&format!("{}/", CONFLICT_DIR)) { continue; }
            let differs = match remote.get(rel) { Some(e) => &e.hash != lh, None => true };
            if differs { keep.push((rel.clone(), self.read_local(rel)?)); }
        }
        for (rel, bytes) in &keep {
            let label = label_for_in(&self.dir, rel);
            self.keep(rel, bytes, &label, "было на этом устройстве")?;
        }
        // Пока шли сетевые чтения, в проект могли сохранить текст. Не перезаписываем его вслепую.
        let after = walk_local(&self.dir)?;
        let conflict_prefix = format!("{}/", CONFLICT_DIR);
        let changed = after.iter().any(|(rel, h)| !rel.starts_with(&conflict_prefix) && local.get(rel) != Some(h))
            || local.keys().any(|rel| !rel.starts_with(&conflict_prefix) && !after.contains_key(rel));
        if changed {
            return Err("Проект менялся во время подключения к папке. Ничего не перезаписано, повторите подключение.".into());
        }
        self.import_all()?;
        // Облако уже скачано; лишние локальные файлы убираем, только если их содержимое не изменилось
        // с момента снимка (иначе поздняя правка потерялась бы).
        for (rel, lh) in &local {
            if rel.starts_with(&conflict_prefix) || remote.contains_key(rel) { continue; }
            match self.local_hash(rel) {
                Ok(Some(h)) if &h != lh => {
                    return Err(format!("Файл «{}» изменился во время подключения. Он не удалён; повторите подключение.", rel));
                }
                Ok(_) => {}
                Err(e) => return Err(format!("Не удалось перечитать «{}» перед удалением: {}. Файл не удалён.", rel, e)),
            }
            match fs::remove_file(self.dir.join(rel)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!(
                    "Не удалось убрать локальный файл «{}» после сохранения его версии в «Конфликты»: {}. Файл не удалён, повторите подключение.",
                    rel, e
                )),
            }
        }
        Ok(keep.len())
    }

    pub fn has_project(&mut self) -> R<bool> {
        if self.remote.read("project.json")?.is_some() { return Ok(true); }
        let re = Regex::new(r"^project.*\.json$").unwrap();
        Ok(self.remote.list("")?.iter().any(|it| re.is_match(&it.name)))
    }

    /// Скопировать папку в локальный каталог (первое открытие проекта из папки).
    pub fn import_all(&mut self) -> R<Vec<String>> {
        let remote = walk_remote(&mut self.remote, None, self.cancel.as_deref(), self.progress.as_ref())?;
        self.state.clear();
        self.cache.clear();
        for (rel, e) in &remote {
            self.write_local(rel, e.bytes.as_deref().unwrap_or(&[]))?;
            self.state.insert(rel.clone(), e.hash.clone());
            if let Some(sig) = &e.sig { self.cache.insert(rel.clone(), (sig.clone(), e.hash.clone())); }
        }
        self.save()?;
        Ok(remote.keys().cloned().collect())
    }

    /// Выгрузить локальный проект в пустую папку.
    pub fn export_all(&mut self) -> R<Vec<String>> {
        let local = walk_local(&self.dir)?;
        self.state.clear();
        self.cache.clear();
        let mut jobs: Vec<(String, Vec<u8>, String)> = Vec::new();
        for (rel, hash) in &local { jobs.push((rel.clone(), self.read_local(rel)?, hash.clone())); }
        // Папки заранее и по одной, сами файлы — несколькими потоками сразу.
        let dirs: BTreeSet<&str> = jobs.iter().map(|(rel, _, _)| rel.rsplit_once('/').map(|x| x.0).unwrap_or("")).collect();
        for d in dirs { self.remote.mkdir(d)?; }
        let total = jobs.len();
        let counter = std::sync::atomic::AtomicUsize::new(0);
        let progress = self.progress.clone();
        let parallel = run_parallel(&self.remote, &jobs, self.cancel.as_deref(), |w, (rel, data, _)| {
            let r = w.write(rel, data);
            let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(p) = &progress { p("upload", n, total); }
            r
        });
        match parallel {
            Some(results) => {
                for ((rel, _, hash), out) in jobs.iter().zip(results) {
                    match out {
                        Some(Ok(())) => { self.state.insert(rel.clone(), hash.clone()); }
                        Some(Err(e)) => return Err(e),
                        None => { self.ensure_not_cancelled()?; return Err("Отправка прервана: часть файлов не ушла. Повторите обмен.".into()); }
                    }
                }
            }
            None => {
                for (i, (rel, data, hash)) in jobs.iter().enumerate() {
                    self.ensure_not_cancelled()?;
                    self.remote.write(rel, data)?;
                    self.state.insert(rel.clone(), hash.clone());
                    if let Some(p) = &self.progress { p("upload", i + 1, total); }
                }
            }
        }
        self.save()?;
        Ok(local.keys().cloned().collect())
    }

    pub fn reset(&mut self) -> R<()> { self.state.clear(); self.cache.clear(); self.save() }
}

#[cfg(test)]
#[path = "foldersync_tests.rs"]
mod tests;
