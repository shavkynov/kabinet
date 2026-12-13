use super::*;
use crate::testutil::*;

fn w(dir: &Path, rel: &str, s: &str) { let p = dir.join(rel); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, s).unwrap(); }
fn r(dir: &Path, rel: &str) -> String { fs::read_to_string(dir.join(rel)).unwrap_or_default() }
fn project(dir: &Path, ch: &[(&str, &str)]) {
    let list: Vec<Value> = ch.iter().map(|(id, _)| json!({"id": id, "title": id})).collect();
    w(dir, "project.json", &serde_json::to_string_pretty(&json!({"name":"Роман","chapters":list})).unwrap());
    for (id, t) in ch { w(dir, &format!("Главы/{}.md", id), t); }
}
fn sync_of(dir: &Path, s: &FakeServer, st: &str) -> FolderSync<crate::yandexdisk::YandexDisk<FakeServer>> {
    FolderSync::new(dir, dav_on(s, "/Кабинет/Роман"), Some(dir.parent().unwrap().join(format!("{}.state", st)))).unwrap()
}

fn meta_ids(bytes: &[u8], key: &str) -> Vec<String> {
    let v: Value = serde_json::from_slice(bytes).unwrap();
    v[key].as_array().map(|a| a.iter().filter_map(|e| e["id"].as_str().map(String::from)).collect()).unwrap_or_default()
}

/// Удаление главы на одном устройстве доходит до облака обычным проходом и не возвращается «Найденной главой».
#[test]
fn local_delete_reaches_cloud_in_ordinary_sync() {
    let s = FakeServer::new();
    let a = tmpdir("del-a").join("p");
    let b = tmpdir("del-b").join("p");
    project(&a, &[("aaaaaa", "один"), ("bbbbbb", "два")]);
    let mut sa = sync_of(&a, &s, "del-a");
    sa.export_all().unwrap();
    let mut sb = sync_of(&b, &s, "del-b");
    sb.import_all().unwrap();
    fs::remove_file(a.join("Главы/bbbbbb.md")).unwrap();
    let res = sa.sync().unwrap();
    assert!(res.removed.iter().any(|x| x == "Главы/bbbbbb.md"), "{:?}", res.removed);
    assert!(!s.names().iter().any(|n| n.ends_with("Главы/bbbbbb.md")), "файл остался в облаке");
    sb.sync().unwrap();
    assert!(!b.join("Главы/bbbbbb.md").exists(), "на втором устройстве глава не исчезла");
    sa.sync().unwrap();
    assert!(!a.join("Главы/bbbbbb.md").exists(), "глава вернулась на устройство, где её удалили");
}

/// Удалили на одном устройстве, а на другом успели дописать: дописанное возвращается, а не теряется.
#[test]
fn local_delete_does_not_beat_a_cloud_edit() {
    let s = FakeServer::new();
    let a = tmpdir("deledit-a").join("p");
    let b = tmpdir("deledit-b").join("p");
    project(&a, &[("aaaaaa", "один"), ("bbbbbb", "два")]);
    let mut sa = sync_of(&a, &s, "deledit-a");
    sa.export_all().unwrap();
    let mut sb = sync_of(&b, &s, "deledit-b");
    sb.import_all().unwrap();
    w(&b, "Главы/bbbbbb.md", "два, дописано на втором устройстве");
    sb.sync().unwrap();
    fs::remove_file(a.join("Главы/bbbbbb.md")).unwrap();
    sa.sync().unwrap();
    assert_eq!(r(&a, "Главы/bbbbbb.md"), "два, дописано на втором устройстве");
    assert!(s.names().iter().any(|n| n.ends_with("Главы/bbbbbb.md")));
}

/// У нас пропал project.json (диск не подключён): в облаке ничего не удаляем.
#[test]
fn missing_local_project_json_stops_sync_and_keeps_cloud() {
    let s = FakeServer::new();
    let a = tmpdir("noroot").join("p");
    project(&a, &[("aaaaaa", "один"), ("bbbbbb", "два")]);
    let mut sa = sync_of(&a, &s, "noroot");
    sa.export_all().unwrap();
    let before = s.names();
    fs::remove_file(a.join("project.json")).unwrap();
    fs::remove_dir_all(a.join("Главы")).unwrap();
    assert!(sa.sync().is_err());
    assert_eq!(s.names(), before);
}

/// Офлайн-правка на одном устройстве не стирает запись главы, добавленной на другом.
#[test]
fn meta_merge_keeps_remote_chapters_and_does_not_revive_trashed() {
    let local = r#"{"name":"Роман","chapters":[{"id":"aaaaaa","title":"Начало"}],"trash":[{"tid":"t1","kind":"chapter","id":"bbbbbb","title":"Удалена"}]}"#;
    let remote = r#"{"name":"Роман","chapters":[{"id":"aaaaaa","title":"Глава 1"},{"id":"bbbbbb","title":"Удалена"},{"id":"cccccc","title":"Работа"}]}"#;
    let (local, remote) = (local.as_bytes(), remote.as_bytes());
    let m = merge_meta(local, remote).unwrap();
    assert_eq!(meta_ids(&m, "chapters"), vec!["aaaaaa", "cccccc"]);
    let v: Value = serde_json::from_slice(&m).unwrap();
    assert_eq!(v["chapters"][0]["title"], "Начало", "наше название остаётся");
    assert_eq!(v["chapters"][1]["title"], "Работа", "название чужой главы сохранено");
    assert!(merge_meta(local, local).is_none());

    let ci_local = r#"{"name":"P","chapters":[],"customIcons":["🦊"]}"#.as_bytes();
    let ci_remote = r#"{"name":"P","chapters":[],"customIcons":["🦊","img:abcdef12.png","🐺"]}"#.as_bytes();
    let ci_merged: Value = serde_json::from_slice(&merge_meta(ci_local, ci_remote).unwrap()).unwrap();
    assert_eq!(ci_merged["customIcons"], json!(["🦊", "img:abcdef12.png", "🐺"]));

    let ng_local = r#"{"name":"P","chapters":[],"noteGroups":["Локальная"]}"#.as_bytes();
    let ng_remote = r#"{"name":"P","chapters":[],"notes":[{"id":"aaaaaa","title":"A","group":"Из заметки"}],"noteGroups":["Удалённая"]}"#.as_bytes();
    let ng_merged: Value = serde_json::from_slice(&merge_meta(ng_local, ng_remote).unwrap()).unwrap();
    assert_eq!(ng_merged["noteGroups"], json!(["Локальная", "Удалённая", "Из заметки"]));
}

/// Слияние слов словаря в конфликтной ветке: сохранение меты между чтением и записью не должно теряться.
/// Сохранение идёт из ДРУГОГО потока, как настоящая команда: после исправления она ждёт замок, а не вклинивается.
#[test]
fn meta_saved_during_word_merge_is_not_lost() {
    use std::sync::{Arc, Mutex, mpsc};
    use std::time::Duration;
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    w(&a, "project.json", &serde_json::to_string_pretty(&json!({"name":"Роман","chapters":[{"id":"aaaaaa","title":"aaaaaa"}],"words":["альфа"]})).unwrap());
    w(&a, "Главы/aaaaaa.md", "текст");
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    let b = tmpdir("b").join("p");
    let mut sb = sync_of(&b, &s, "b");
    sb.import_all().unwrap();

    // Оба устройства меняют мету: у A появилось слово «гамма», у B — «бета».
    let meta = |words: &[&str]| serde_json::to_string_pretty(&json!({"name":"Роман","chapters":[{"id":"aaaaaa","title":"aaaaaa"}],"words":words})).unwrap();
    w(&a, "project.json", &meta(&["альфа", "гамма"]));
    sa.sync().unwrap();
    w(&b, "project.json", &meta(&["альфа", "бета"]));

    let handle: Arc<Mutex<Option<std::thread::JoinHandle<()>>>> = Arc::new(Mutex::new(None));
    let (h2, b2) = (handle.clone(), b.clone());
    sync_hook::set(move || {
        let (tx, rx) = mpsc::channel();
        let t = std::thread::spawn(move || {
            crate::store::rename_chapter(&b2, "aaaaaa", "название, сохранённое во время прохода").unwrap();
            let _ = tx.send(());
        });
        *h2.lock().unwrap() = Some(t);
        // До исправления сохранение успевает завершиться здесь; после — ждёт замок, а таймаут лишь страховка.
        let _ = rx.recv_timeout(Duration::from_millis(600));
    });
    sb.sync().unwrap();
    if let Some(t) = handle.lock().unwrap().take() { t.join().unwrap(); }

    let live = r(&b, "project.json");
    let in_conflicts = fs::read_dir(b.join("Конфликты")).map(|d| d.flatten().any(|e| fs::read_to_string(e.path()).map(|t| t.contains("название, сохранённое")).unwrap_or(false))).unwrap_or(false);
    assert!(live.contains("название, сохранённое во время прохода") || in_conflicts,
        "конфликтная ветка sync затёрла project.json, сохранённый во время слияния слов");
    assert!(live.contains("бета"), "наше слово словаря должно остаться в живой мете");
}

/// Имена из облака, которые на Windows выходят за папку проекта или занимают устройство, не принимаем.
#[test]
fn unsafe_remote_names_are_not_pulled() {
    let s = FakeServer::new();
    let a = tmpdir("unsafe-names").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "unsafe-names");
    sa.export_all().unwrap();
    for bad in ["Главы/x\\..\\..\\evil.md", "Главы/a:stream.md", "Главы/CON.md", "Главы/nul.txt", "Главы/trailing.md.", "Главы/a*b.md", "Главы/tab\tname.md", "project..\\x.json"] {
        s.put(&format!("Кабинет/Роман/{}", bad), b"evil");
    }
    s.put("Кабинет/Роман/Главы/bbbbbb.md", b"good");
    let res = sa.sync().unwrap();
    assert_eq!(r(&a, "Главы/bbbbbb.md"), "good", "обычное имя должно скачаться");
    let names: Vec<String> = fs::read_dir(a.join("Главы")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names.len(), 2, "скачано лишнее: {:?} / {:?}", names, res.pulled);
    assert!(!a.parent().unwrap().join("evil.md").exists());
}

/// Папку с главами заменили файлом: чтение каталога падает не «нет файла», а ошибкой. Раньше это считалось
/// «все главы удалены локально», и удаление уходило в облако.
#[test]
fn unreadable_local_folder_is_not_taken_for_deletion() {
    let s = FakeServer::new();
    let a = tmpdir("walk-err").join("p");
    project(&a, &[("aaaaaa", "текст"), ("bbbbbb", "ещё")]);
    let mut sa = sync_of(&a, &s, "walk-err");
    sa.export_all().unwrap();
    fs::remove_dir_all(a.join("Главы")).unwrap();
    fs::write(a.join("Главы"), b"not a folder").unwrap();
    let res = sa.sync();
    assert!(res.is_err(), "проход должен остановиться, а не принять нечитаемую папку за пустую");
    assert!(s.names().iter().any(|n| n.ends_with("Главы/aaaaaa.md")) && s.names().iter().any(|n| n.ends_with("Главы/bbbbbb.md")),
        "главы в облаке удалены из-за ошибки чтения");
}

/// Нет прав на чтение файла (не root): файл не должен считаться удалённым.
#[cfg(unix)]
#[test]
fn unreadable_local_file_is_not_taken_for_deletion() {
    use std::os::unix::fs::PermissionsExt;
    let s = FakeServer::new();
    let a = tmpdir("walk-file").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "walk-file");
    sa.export_all().unwrap();
    let f = a.join("Главы/aaaaaa.md");
    fs::set_permissions(&f, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::read(&f).is_ok() { fs::set_permissions(&f, fs::Permissions::from_mode(0o644)).unwrap(); return; } // root читает всё: проверка неприменима
    let res = sa.sync();
    fs::set_permissions(&f, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(res.is_err());
    assert!(s.names().iter().any(|n| n.ends_with("Главы/aaaaaa.md")), "файл в облаке удалён из-за ошибки чтения");
}

/// Контроль: папки с главами нет совсем (удалена) — это обычное удаление, не ошибка чтения.
#[test]
fn missing_local_folder_is_still_a_normal_deletion() {
    let a = tmpdir("walk-missing").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    fs::remove_dir_all(a.join("Главы")).unwrap();
    let local = walk_local(&a).unwrap();
    assert!(local.keys().all(|k| !k.starts_with("Главы/")));
    assert!(local.contains_key("project.json"));
}

fn fixed_second() { crate::syncguard::set_test_now(Some(chrono::TimeZone::with_ymd_and_hms(&chrono::Local, 2026, 11, 14, 12, 0, 0).single().unwrap())); }
fn local_conflicts(dir: &Path) -> Vec<String> {
    fs::read_dir(dir.join("Конфликты")).map(|d| d.flatten().filter_map(|e| fs::read_to_string(e.path()).ok()).collect()).unwrap_or_default()
}
fn remote_conflicts(s: &FakeServer) -> Vec<String> {
    s.names().iter().filter(|n| n.contains("/Конфликты/")).filter_map(|n| s.get(n)).map(|b| String::from_utf8_lossy(&b).into_owned()).collect()
}

/// P1: облако изменилось уже после списка в начале прохода. Наша запись не должна затереть чужую версию молча.
#[test]
fn cloud_change_after_listing_is_kept_before_our_push() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "исходный")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    sa.sync().unwrap();
    w(&a, "Главы/aaaaaa.md", "правка на этом устройстве");
    let s2 = s.clone();
    sync_hook::set_remote(move || s2.put("Кабинет/Роман/Главы/aaaaaa.md", "правка с другого устройства".as_bytes()));
    let res = sa.sync().unwrap();
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "правка на этом устройстве".as_bytes());
    assert!(remote_conflicts(&s).contains(&"правка с другого устройства".to_string()), "чужая версия не сохранена: {:?}", remote_conflicts(&s));
    assert!(local_conflicts(&a).contains(&"правка с другого устройства".to_string()));
    assert!(res.conflicts.contains(&"Главы/aaaaaa.md".to_string()));
}

/// То же для нового файла: на момент списка его в облаке не было, к моменту записи другое устройство его создало.
#[test]
fn file_created_in_cloud_after_listing_is_kept_before_our_push() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "один")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    sa.sync().unwrap();
    w(&a, "Главы/bbbbbb.md", "новая глава здесь");
    let s2 = s.clone();
    sync_hook::set_remote(move || s2.put("Кабинет/Роман/Главы/bbbbbb.md", "новая глава там".as_bytes()));
    sa.sync().unwrap();
    assert_eq!(s.get("Кабинет/Роман/Главы/bbbbbb.md").unwrap(), "новая глава здесь".as_bytes());
    assert!(remote_conflicts(&s).contains(&"новая глава там".to_string()));
}

/// Обычная запись без чужих правок не создаёт ложных конфликтов.
#[test]
fn plain_push_makes_no_false_conflict() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "исходный")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    sa.sync().unwrap();
    w(&a, "Главы/aaaaaa.md", "обновлённый");
    w(&a, "Главы/cccccc.md", "новый");
    let res = sa.sync().unwrap();
    assert!(res.conflicts.is_empty() && remote_conflicts(&s).is_empty() && !a.join("Конфликты").exists());
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "обновлённый".as_bytes());
    assert_eq!(s.get("Кабинет/Роман/Главы/cccccc.md").unwrap(), "новый".as_bytes());
}

#[test]
fn keep_does_not_overwrite_another_version_kept_in_the_same_second() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "x")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.keep_foreign("Главы/aaaaaa.md", b"version one", "aaaaaa").unwrap();
    sa.keep_foreign("Главы/aaaaaa.md", b"version two", "aaaaaa").unwrap();
    let (local, remote) = (local_conflicts(&a), remote_conflicts(&s));
    crate::syncguard::set_test_now(None);
    assert!(local.contains(&"version one".to_string()), "локально первая версия затёрта: {local:?}");
    assert!(local.contains(&"version two".to_string()), "локально вторая версия потеряна: {local:?}");
    assert!(remote.contains(&"version one".to_string()), "в папке первая версия затёрта: {remote:?}");
    assert!(remote.contains(&"version two".to_string()), "в папке вторая версия потеряна: {remote:?}");
}

#[test]
fn keep_same_version_twice_makes_one_copy() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "x")]);
    let mut sa = sync_of(&a, &s, "a");
    let first = sa.keep_foreign("Главы/aaaaaa.md", b"same", "aaaaaa").unwrap();
    let second = sa.keep_foreign("Главы/aaaaaa.md", b"same", "aaaaaa").unwrap();
    let (local, remote) = (local_conflicts(&a), remote_conflicts(&s));
    crate::syncguard::set_test_now(None);
    assert_eq!(first, second);
    assert_eq!((local.len(), remote.len()), (1, 1));
}

/// C1.1: ошибка чтения кандидата имени — Err, запись в непроверенный кандидат не выполняется.
#[test]
fn keep_read_error_returns_error_without_writing_candidate() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "x")]);
    let mut sa = sync_of(&a, &s, "a");
    s.0.lock().unwrap().fail_get_prefixes.insert("/Кабинет/Роман/Конфликты/".to_string());
    let res = sa.keep_foreign("Главы/aaaaaa.md", "чужая версия".as_bytes(), "aaaaaa");
    let log = s.0.lock().unwrap().log.clone();
    let local_created = a.join("Конфликты").exists();
    crate::syncguard::set_test_now(None);
    assert!(res.is_err(), "ошибка чтения кандидата должна возвращать Err");
    assert!(log.iter().any(|l| l.starts_with("GETLINK /Кабинет/Роман/Конфликты/")), "ветка достигнута — чтение кандидата: {log:?}");
    assert!(!log.iter().any(|l| l.starts_with("PUT ")), "запись в непроверенный кандидат: {log:?}");
    assert!(!local_created, "локальная копия не должна создаваться при непроверенном имени");
}

/// C1.2: отказ mkdir «Конфликты» возвращается; состояние не отмечает несохранённую облачную копию.
#[test]
fn keep_mkdir_error_is_returned_and_state_not_marked() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "x")]);
    let mut sa = sync_of(&a, &s, "a");
    s.0.lock().unwrap().fail_mkdir_paths.insert("/Кабинет/Роман/Конфликты".to_string());
    let res = sa.keep_foreign("Главы/aaaaaa.md", "чужая версия".as_bytes(), "aaaaaa");
    let log = s.0.lock().unwrap().log.clone();
    let marked = sa.state.keys().any(|k| k.starts_with("Конфликты/"));
    let local = local_conflicts(&a);
    crate::syncguard::set_test_now(None);
    assert!(res.is_err(), "отказ mkdir должен возвращаться вызывающему");
    assert!(log.iter().any(|l| l == "MKDIR /Кабинет/Роман/Конфликты"), "ветка достигнута: {log:?}");
    assert!(!marked, "состояние не должно отмечать облачную копию сохранённой");
    assert_eq!(local, vec!["чужая версия".to_string()], "локальная копия сохранена с правильными байтами");
}

/// C1.3: отказ записи облачной копии возвращается; локальная копия цела; повтор её не теряет.
#[test]
fn keep_cloud_write_error_is_returned_and_retry_keeps_local_copy() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "x")]);
    let mut sa = sync_of(&a, &s, "a");
    s.0.lock().unwrap().fail_put_prefixes.insert("/Кабинет/Роман/Конфликты/".to_string());
    let res = sa.keep_foreign("Главы/aaaaaa.md", "чужая версия".as_bytes(), "aaaaaa");
    let log = s.0.lock().unwrap().log.clone();
    let marked = sa.state.keys().any(|k| k.starts_with("Конфликты/"));
    assert!(res.is_err(), "отказ записи облачной копии должен возвращаться");
    assert!(log.iter().any(|l| l.starts_with("PUT ") && l.contains("Конфликты")), "ветка достигнута — запись копии: {log:?}");
    assert!(!marked, "состояние не должно отмечать несуществующую облачную копию");
    assert_eq!(local_conflicts(&a), vec!["чужая версия".to_string()], "локальная копия цела");
    s.0.lock().unwrap().fail_put_prefixes.clear();
    let name = sa.keep_foreign("Главы/aaaaaa.md", "чужая версия".as_bytes(), "aaaaaa").unwrap();
    let local_after = local_conflicts(&a);
    crate::syncguard::set_test_now(None);
    assert!(a.join("Конфликты").join(&name).exists(), "повтор указывает на прежнюю локальную копию");
    assert_eq!(local_after, vec!["чужая версия".to_string()], "копия не потеряна и не задвоена");
    assert!(s.get(&format!("Кабинет/Роман/Конфликты/{}", name)).is_some(), "облачная копия подтверждена после повтора");
}

/// C1.4a: отказ копии перед ПЕРЕЗАПИСЬЮ останавливает запись; чужая версия не затёрта.
#[test]
fn keep_error_blocks_overwrite_of_foreign_version() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "моё")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "чужая".as_bytes());
    w(&a, "Главы/aaaaaa.md", "моё новое");
    s.0.lock().unwrap().fail_put_prefixes.insert("/Кабинет/Роман/Конфликты/".to_string());
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]);
    assert!(res.is_err(), "отказ копии должен останавливать перезапись");
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "чужая".as_bytes(), "вытесняемая версия не перезаписана");
    assert_eq!(local_conflicts(&a), vec!["чужая".to_string()], "локальная копия вытесненной версии сохранена");
    s.0.lock().unwrap().fail_put_prefixes.clear();
    sa.push(&["Главы/aaaaaa.md".to_string()]).unwrap();
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "моё новое".as_bytes(), "повтор проходит после снятия отказа");
    assert_eq!(local_conflicts(&a), vec!["чужая".to_string()], "прежняя локальная копия не потеряна");
    crate::syncguard::set_test_now(None);
}

/// Мы удалили главу, а в облаке её успели изменить: правка важнее удаления, файл возвращается, облако не трогаем.
#[test]
fn local_delete_of_cloud_edited_file_brings_it_back() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "моё")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "чужая".as_bytes());
    fs::remove_file(a.join("Главы/aaaaaa.md")).unwrap();
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]).unwrap();
    assert!(res.pulled.contains(&"Главы/aaaaaa.md".to_string()) && res.removed.is_empty());
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "чужая".as_bytes(), "облачная версия не удалена");
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "чужая", "файл вернулся");
}

#[test]
fn replace_all_does_not_overwrite_a_copy_hidden_in_the_same_second() {
    fixed_second();
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "x")]);
    let mut sa = sync_of(&a, &s, "a");
    s.put("Кабинет/Роман/Главы/zzzzzz.md", b"folder version one");
    sa.replace_all().unwrap();
    s.put("Кабинет/Роман/Главы/zzzzzz.md", b"folder version two");
    sa.replace_all().unwrap();
    let remote = remote_conflicts(&s);
    crate::syncguard::set_test_now(None);
    assert!(remote.contains(&"folder version one".to_string()), "«было в папке»: первая версия затёрта: {remote:?}");
    assert!(remote.contains(&"folder version two".to_string()), "«было в папке»: вторая версия потеряна: {remote:?}");
}

#[test]
fn syncable_rules() {
    assert!(is_syncable("project.json") && is_syncable("project-2.json") && is_syncable("stats.json"));
    assert!(is_syncable("Главы/abc123.md") && is_syncable("Конфликты/x.md"));
    assert!(!is_syncable("kabinet.lock") && !is_syncable("Копии/x.md") && !is_syncable("Главы/.x.md") && !is_syncable("Главы/a.tmp") && !is_syncable("Главы/a/b.md"));
}

#[test]
fn export_then_import_on_second_device() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "Первая"), ("bbbbbb", "Вторая")]);
    let mut sa = sync_of(&a, &s, "a");
    assert!(!sa.has_project().unwrap());
    sa.export_all().unwrap();
    assert!(sa.has_project().unwrap());
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "Первая".as_bytes());

    let b = tmpdir("b").join("p");
    let mut sb = sync_of(&b, &s, "b");
    let files = sb.import_all().unwrap();
    assert_eq!(files.len(), 3);
    assert_eq!(r(&b, "Главы/bbbbbb.md"), "Вторая");
    let res = sb.sync().unwrap();
    assert!(res.pulled.is_empty() && res.pushed.is_empty() && res.conflicts.is_empty());
}

#[test]
fn edits_flow_both_ways() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "один")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    let b = tmpdir("b").join("p");
    let mut sb = sync_of(&b, &s, "b");
    sb.import_all().unwrap();

    w(&a, "Главы/aaaaaa.md", "один два");
    w(&a, "Главы/cccccc.md", "новая");
    let res = sa.sync().unwrap();
    assert_eq!(res.pushed.len(), 2);
    let res = sb.sync().unwrap();
    assert_eq!(res.pulled.len(), 2);
    assert_eq!(r(&b, "Главы/aaaaaa.md"), "один два");
    assert_eq!(r(&b, "Главы/cccccc.md"), "новая");

    fs::remove_file(b.join("Главы/cccccc.md")).unwrap();
    sb.push(&["Главы/cccccc.md".to_string()]).unwrap();
    assert!(s.get("Кабинет/Роман/Главы/cccccc.md").is_none());
}

#[test]
fn both_edited_keeps_foreign_in_conflicts() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "база")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    let b = tmpdir("b").join("p");
    let mut sb = sync_of(&b, &s, "b");
    sb.import_all().unwrap();

    w(&a, "Главы/aaaaaa.md", "правка A");
    sa.sync().unwrap();
    w(&b, "Главы/aaaaaa.md", "правка B");
    let res = sb.sync().unwrap();
    assert_eq!(res.conflicts, vec!["Главы/aaaaaa.md".to_string()]);
    assert_eq!(r(&b, "Главы/aaaaaa.md"), "правка B");
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "правка B".as_bytes());
    let conflicts: Vec<String> = fs::read_dir(b.join("Конфликты")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert_eq!(conflicts.len(), 1);
    assert!(conflicts[0].contains("(с другого устройства)"));
    assert_eq!(r(&b, &format!("Конфликты/{}", conflicts[0])), "правка A");
    assert!(s.names().iter().any(|n| n.contains("Конфликты/")));
}

#[test]
fn remote_delete_removes_untouched_local_but_keeps_edited() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    let b = tmpdir("b").join("p");
    let mut sb = sync_of(&b, &s, "b");
    sb.import_all().unwrap();

    s.0.lock().unwrap().files.remove("/Кабинет/Роман/Главы/aaaaaa.md");
    s.0.lock().unwrap().files.remove("/Кабинет/Роман/Главы/bbbbbb.md");
    w(&b, "Главы/bbbbbb.md", "правил у себя");
    let res = sb.sync().unwrap();
    assert!(!b.join("Главы/aaaaaa.md").exists());
    assert!(res.conflicts.contains(&"Главы/bbbbbb.md".to_string()));
    assert_eq!(r(&b, "Главы/bbbbbb.md"), "правил у себя");
}

#[test]
fn incomplete_cloud_answers_delete_nothing() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2"), ("cccccc", "3"), ("dddddd", "4"), ("eeeeee", "5"), ("ffffff", "6")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    // совсем пусто
    s.0.lock().unwrap().hide_all_files = true;
    let err = sa.sync().unwrap_err();
    assert!(err.contains("не видно файлов проекта"));
    // корень на месте, остальное пропало
    s.0.lock().unwrap().hide_all_files = false;
    s.put("Кабинет/Роман/project.json", &fs::read(a.join("project.json")).unwrap());
    for id in ["aaaaaa", "bbbbbb", "cccccc", "dddddd", "eeeeee", "ffffff"] { s.0.lock().unwrap().files.remove(&format!("/Кабинет/Роман/Главы/{}.md", id)); }
    let err = sa.sync().unwrap_err();
    assert!(err.contains("большая часть"));
    for id in ["aaaaaa", "ffffff"] { assert!(a.join(format!("Главы/{}.md", id)).exists()); }
}

#[test]
fn failed_read_stops_before_changes() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "1")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().fail_gets = true;
    w(&a, "Главы/aaaaaa.md", "правка");
    assert!(sa.sync().is_err());
    assert_eq!(r(&a, "Главы/aaaaaa.md"), "правка");
}

#[test]
fn signature_cache_skips_unchanged_downloads() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    sa.sync().unwrap(); // прогрев кэша
    s.0.lock().unwrap().log.clear();
    sa.sync().unwrap();
    let gets = s.0.lock().unwrap().log.iter().filter(|l| l.starts_with("GET")).count();
    assert_eq!(gets, 0);
    // после перезапуска кэш читается с диска
    let mut sa2 = sync_of(&a, &s, "a");
    s.0.lock().unwrap().log.clear();
    sa2.sync().unwrap();
    assert_eq!(s.0.lock().unwrap().log.iter().filter(|l| l.starts_with("GET")).count(), 0);
}

/// «Взять облако»: локальные версии вытесняются, но сначала сохраняются в «Конфликты».
#[test]
fn take_cloud_replaces_local_project_and_keeps_local_versions() {
    let s = FakeServer::new();
    let a = tmpdir("tc-a").join("p");
    project(&a, &[("aaaaaa", "облако")]);
    sync_of(&a, &s, "a").export_all().unwrap();

    let b = tmpdir("tc-b").join("p");
    project(&b, &[("aaaaaa", "локально"), ("bbbbbb", "местная глава")]);
    let mut sb = sync_of(&b, &s, "b");
    let kept = sb.take_cloud().unwrap();
    assert_eq!(kept, 3, "project.json, вытесненная глава и лишняя местная глава");
    assert_eq!(r(&b, "Главы/aaaaaa.md"), "облако", "основным стал облачный текст");
    assert!(!b.join("Главы/bbbbbb.md").exists(), "лишняя глава убрана из проекта");
    let meta: Value = serde_json::from_str(&r(&b, "project.json")).unwrap();
    let ids: Vec<&str> = meta["chapters"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["aaaaaa"], "структура проекта — из облака");
    let local = local_conflicts(&b);
    assert!(local.iter().any(|t| t.contains("локально")), "локальный текст сохранён в «Конфликты»: {local:?}");
    assert!(local.iter().any(|t| t.contains("местная глава")), "лишняя глава сохранена в «Конфликты»: {local:?}");
    assert!(local.iter().any(|t| t.contains("bbbbbb")), "локальная мета сохранена: {local:?}");
    let remote = remote_conflicts(&s);
    assert!(remote.iter().any(|t| t.contains("локально")) && remote.iter().any(|t| t.contains("местная глава")),
        "копии видны и в папке: {remote:?}");
    assert_eq!(sb.state.get("Главы/aaaaaa.md"), Some(&hash_bytes("облако".as_bytes())), "снимок указывает на облако");
}

/// Первая выгрузка многих файлов идёт параллельно, но результат тот же: всё в облаке, всё записано в состояние.
#[test]
fn first_upload_of_many_files_goes_parallel_and_is_complete() {
    let s = FakeServer::new();
    let a = tmpdir("par-up-a").join("p");
    let ids: Vec<String> = (0..14).map(|i| format!("ch{:04}", i)).collect();
    let chapters: Vec<(&str, String)> = ids.iter().map(|id| (id.as_str(), format!("текст {}", id))).collect();
    let refs: Vec<(&str, &str)> = chapters.iter().map(|(i, t)| (*i, t.as_str())).collect();
    project(&a, &refs);
    let mut sa = sync_of(&a, &s, "a");
    assert!(sa.remote.fork().is_some(), "Яндекс-адаптер умеет работать параллельно");
    let res = sa.sync().unwrap();
    assert_eq!(res.pushed.len(), 15, "14 глав и project.json: {:?}", res.pushed);
    for id in &ids {
        assert_eq!(s.0.lock().unwrap().files.get(&format!("/Кабинет/Роман/Главы/{}.md", id)).map(|f| f.0.clone()), Some(format!("текст {}", id).into_bytes()));
    }
    // повторный проход ничего не меняет и ничего не удаляет
    let again = sa.sync().unwrap();
    assert!(again.pushed.is_empty() && again.pulled.is_empty() && again.removed.is_empty() && again.conflicts.is_empty(), "{:?}", again);
    assert_eq!(r(&a, "Главы/ch0003.md"), "текст ch0003");
}

/// Прогресс: при выгрузке и скачивании приходят события «сделано из всего», последнее — полное.
#[test]
fn progress_is_reported_for_upload_and_download() {
    let s = FakeServer::new();
    let a = tmpdir("prog-a").join("p");
    let ids: Vec<String> = (0..10).map(|i| format!("ch{:04}", i)).collect();
    let chapters: Vec<(&str, String)> = ids.iter().map(|id| (id.as_str(), format!("т {}", id))).collect();
    let refs: Vec<(&str, &str)> = chapters.iter().map(|(i, t)| (*i, t.as_str())).collect();
    project(&a, &refs);
    let seen: Arc<std::sync::Mutex<Vec<(String, usize, usize)>>> = Default::default();
    let sink = seen.clone();
    let mut sa = sync_of(&a, &s, "a");
    sa.set_progress(Some(Arc::new(move |ph, d, t| sink.lock().unwrap().push((ph.to_string(), d, t)))));
    sa.sync().unwrap();
    let up: Vec<_> = seen.lock().unwrap().iter().filter(|e| e.0 == "upload").cloned().collect();
    assert!(!up.is_empty(), "события выгрузки есть");
    assert!(up.iter().all(|e| e.2 >= e.1 && e.2 > 0), "{:?}", up);
    assert_eq!(up.last().map(|e| e.1 == e.2), Some(true), "последнее событие — всё готово: {:?}", up);

    let b = tmpdir("prog-b").join("p");
    std::fs::create_dir_all(&b).unwrap();
    let seen2: Arc<std::sync::Mutex<Vec<(String, usize, usize)>>> = Default::default();
    let sink2 = seen2.clone();
    let mut sb = sync_of(&b, &s, "b");
    sb.set_progress(Some(Arc::new(move |ph, d, t| sink2.lock().unwrap().push((ph.to_string(), d, t)))));
    sb.sync().unwrap();
    let down: Vec<_> = seen2.lock().unwrap().iter().filter(|e| e.0 == "download").cloned().collect();
    assert!(!down.is_empty() && down.last().map(|e| e.1 == e.2) == Some(true), "{:?}", down);
}

/// Переименование проекта меняет только название: путь в облаке тот же, другое устройство получает новое имя.
#[test]
fn project_rename_syncs_and_keeps_cloud_path() {
    let s = FakeServer::new();
    let a = tmpdir("ren-a").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    sync_of(&a, &s, "a").sync().unwrap();
    let b = tmpdir("ren-b").join("p");
    std::fs::create_dir_all(&b).unwrap();
    sync_of(&b, &s, "b").sync().unwrap();

    crate::store::rename_project(&a, "Новое имя").unwrap();
    let res = sync_of(&a, &s, "a").sync().unwrap();
    assert!(res.conflicts.is_empty(), "{:?}", res);
    assert!(s.0.lock().unwrap().files.contains_key("/Кабинет/Роман/project.json"), "путь в облаке прежний");
    let res_b = sync_of(&b, &s, "b").sync().unwrap();
    assert!(res_b.conflicts.is_empty(), "{:?}", res_b);
    let v: Value = serde_json::from_str(&r(&b, "project.json")).unwrap();
    assert_eq!(v["name"], json!("Новое имя"), "второе устройство получило новое название");
    assert_eq!(r(&b, "Главы/aaaaaa.md"), "текст");
}

/// Второе устройство скачивает много файлов параллельно и получает тот же проект.
#[test]
fn first_download_of_many_files_goes_parallel_and_matches() {
    let s = FakeServer::new();
    let a = tmpdir("par-down-a").join("p");
    let ids: Vec<String> = (0..14).map(|i| format!("ch{:04}", i)).collect();
    let chapters: Vec<(&str, String)> = ids.iter().map(|id| (id.as_str(), format!("текст {}", id))).collect();
    let refs: Vec<(&str, &str)> = chapters.iter().map(|(i, t)| (*i, t.as_str())).collect();
    project(&a, &refs);
    sync_of(&a, &s, "a").sync().unwrap();

    let b = tmpdir("par-down-b").join("p");
    std::fs::create_dir_all(&b).unwrap();
    let res = sync_of(&b, &s, "b").sync().unwrap();
    assert_eq!(res.pulled.len(), 15, "{:?}", res.pulled);
    for id in &ids { assert_eq!(r(&b, &format!("Главы/{}.md", id)), format!("текст {}", id)); }
    assert!(res.conflicts.is_empty());
}

/// Остановка сессии до параллельной выгрузки: в облаке ничего нового не появляется.
#[test]
fn cancelled_pass_uploads_nothing_in_parallel() {
    let s = FakeServer::new();
    let a = tmpdir("par-cancel").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2"), ("cccccc", "3")]);
    let mut sa = sync_of(&a, &s, "a");
    let flag = Arc::new(AtomicBool::new(true));
    sa.set_cancel(Some(flag));
    assert!(sa.sync().is_err());
    assert!(s.0.lock().unwrap().files.keys().all(|k| !k.contains("Главы")), "ничего не выгружено");
}

/// «Взять облако» при совпадающих файлах не создаёт лишних копий.
#[test]
fn take_cloud_leaves_identical_files_alone() {
    let s = FakeServer::new();
    let a = tmpdir("tc-same-a").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    sync_of(&a, &s, "a").export_all().unwrap();

    let b = tmpdir("tc-same-b").join("p");
    project(&b, &[("aaaaaa", "текст")]);
    let mut sb = sync_of(&b, &s, "b");
    assert_eq!(sb.take_cloud().unwrap(), 0);
    assert!(!b.join("Конфликты").exists(), "копий нет: всё совпало");
    assert_eq!(r(&b, "Главы/aaaaaa.md"), "текст");
}

/// Отказ сохранения конфликтной копии останавливает «взять облако» до перезаписи локального.
#[test]
fn take_cloud_stops_when_conflict_copy_fails() {
    let s = FakeServer::new();
    let a = tmpdir("tc-keep-a").join("p");
    project(&a, &[("aaaaaa", "облако")]);
    sync_of(&a, &s, "a").export_all().unwrap();

    let b = tmpdir("tc-keep-b").join("p");
    project(&b, &[("aaaaaa", "локально")]);
    s.0.lock().unwrap().fail_mkdir_paths.insert("/Кабинет/Роман/Конфликты".to_string());
    let mut sb = sync_of(&b, &s, "b");
    let res = sb.take_cloud();
    assert!(res.is_err(), "отказ копии должен вернуть ошибку");
    assert_eq!(r(&b, "Главы/aaaaaa.md"), "локально", "локальный текст не перезаписан");
    assert!(r(&b, "project.json").contains("aaaaaa"));
}

/// stats.json синхронизируется как обычный файл: статистика с другого устройства не теряется.
#[test]
fn stats_file_is_synced_between_devices() {
    let s = FakeServer::new();
    let a = tmpdir("stats-sync-a").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    w(&a, "stats.json", &serde_json::to_string(&json!({ "days": { "2026-11-10": 100 } })).unwrap());
    sync_of(&a, &s, "a").export_all().unwrap();

    let b = tmpdir("stats-sync-b").join("p");
    let mut sb = sync_of(&b, &s, "b");
    sb.import_all().unwrap();
    let days: Value = serde_json::from_str(&r(&b, "stats.json")).unwrap();
    assert_eq!(days["days"]["2026-11-10"], 100, "статистика должна прийти с другого устройства");
}

/// Порча файла состояния не должна выдаваться за «первую синхронизацию»: иначе снимок пуст
/// и возможны опасные решения (слияние/удаление). Создание FolderSync возвращает ошибку.
#[test]
fn corrupt_state_file_blocks_sync_instead_of_first_sync() {
    let s = FakeServer::new();
    let a = tmpdir("state-corrupt").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let state = a.parent().unwrap().join("bad.state");
    fs::write(&state, "{ битый").unwrap();
    let made = FolderSync::new(&a, dav_on(&s, "/Кабинет/Роман"), Some(state));
    assert!(made.is_err(), "повреждённое состояние должно блокировать синхронизацию");
}

/// Синтаксически корректный, но неподдерживаемый state (не-объект или нестроковые значения)
/// не должен приниматься за пустое/частичное состояние: конструктор возвращает ошибку,
/// байты state, локальный текст и облако не меняются, сетевых действий нет.
#[test]
fn unsupported_state_structure_blocks_sync_without_changes() {
    let s = FakeServer::new();
    let a = tmpdir("state-structure").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let dir = a.parent().unwrap().to_path_buf();
    let state_file = dir.join("struct.state");
    for raw in ["[]", "null", "\"x\"", "5", r#"{"project.json": 1}"#, r#"{"project.json": "hash", "Главы/aaaaaa.md": null}"#] {
        fs::write(&state_file, raw).unwrap();
        let log_before = s.0.lock().unwrap().log.len();
        let made = FolderSync::new(&a, dav_on(&s, "/Кабинет/Роман"), Some(state_file.clone()));
        let err = match made { Ok(_) => panic!("неподдерживаемый state принят как состояние: {raw}"), Err(e) => e };
        assert!(err.contains("неподдерживаемую структуру"), "ошибка приложения: {err}");
        assert_eq!(fs::read_to_string(&state_file).unwrap(), raw, "исходные байты state не меняются: {raw}");
        assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "текст", "локальный текст не изменён: {raw}");
        assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_none(), "облако не тронуто: {raw}");
        assert_eq!(s.0.lock().unwrap().log.len(), log_before, "конструктор не делает сетевых действий: {raw}");
    }
}

/// Поддерживаемые структуры: отсутствие файла (первая синхронизация), {} (пустое сохранённое
/// состояние, так пишет save после reset) и корректный непустой объект.
#[test]
fn supported_state_structures_load() {
    let s = FakeServer::new();
    let a = tmpdir("state-supported").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let dir = a.parent().unwrap().to_path_buf();

    let missing = dir.join("missing.state");
    match FolderSync::new(&a, dav_on(&s, "/Кабинет/Роман"), Some(missing)) {
        Ok(f) => assert!(f.state().is_empty(), "отсутствие state — пустое состояние первой синхронизации"),
        Err(e) => panic!("отсутствие state не ошибка: {e}"),
    }

    let empty = dir.join("empty.state");
    fs::write(&empty, "{}").unwrap();
    match FolderSync::new(&a, dav_on(&s, "/Кабинет/Роман"), Some(empty)) {
        Ok(f) => assert!(f.state().is_empty(), "{{}} — корректное пустое сохранённое состояние"),
        Err(e) => panic!("корректное пустое состояние должно загружаться: {e}"),
    }

    let good = dir.join("good.state");
    let hash = "a".repeat(40);
    fs::write(&good, serde_json::to_string(&json!({ "Главы/aaaaaa.md": hash })).unwrap()).unwrap();
    match FolderSync::new(&a, dav_on(&s, "/Кабинет/Роман"), Some(good)) {
        Ok(f) => assert_eq!(f.state().get("Главы/aaaaaa.md").map(|s| s.as_str()), Some(hash.as_str()), "корректный непустой state загружен"),
        Err(e) => panic!("корректный state должен загружаться: {e}"),
    }
}

/// Ошибка записи состояния не выдаётся за успешную синхронизацию.
#[test]
fn sync_reports_failed_state_save() {
    let s = FakeServer::new();
    let a = tmpdir("state-save-fail").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let state = a.parent().unwrap().join("state-later-dir");
    let mut sa = FolderSync::new(&a, dav_on(&s, "/Кабинет/Роман"), Some(state.clone())).unwrap();
    fs::create_dir(&state).unwrap(); // на месте файла состояния каталог: запись упадёт
    let res = sa.sync();
    assert!(res.is_err(), "ошибка записи состояния не должна выдаваться за успех");
    assert!(s.get("Кабинет/Роман/project.json").is_some(), "работа до сохранения состояния выполнена");
}

/// Прерывание МЕЖДУ публикацией state и обновлением cache: state новый, cache старый.
/// Новый экземпляр должен восстановиться; локальный текст и чужая версия не теряются,
/// устаревший/отсутствующий необязательный кэш не «подтверждает» удаление или перезапись.
#[test]
fn restart_after_state_saved_but_stale_cache_keeps_both_versions() {
    let s = FakeServer::new();
    let a = tmpdir("stale-cache").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let state_file = a.parent().unwrap().join("a.state");
    let cache_file = PathBuf::from(format!("{}.cache", state_file.display()));
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    let state_before = fs::read(&state_file).unwrap();
    let cache_before = fs::read(&cache_file).unwrap();
    assert!(state_before.len() > 2 && cache_before.len() > 2, "исходные state и cache записаны");

    // Обе стороны изменились: проход обновит state и cache, чужая версия уйдёт в «Конфликты».
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "чужая правка".as_bytes());
    w(&a, "Главы/aaaaaa.md", "моя правка");
    let res = sa.sync().unwrap();
    assert!(res.conflicts.contains(&"Главы/aaaaaa.md".to_string()), "конфликт зафиксирован: {:?}", res.conflicts);
    let state_after_first = fs::read(&state_file).unwrap();
    assert_ne!(state_before, state_after_first, "state обновился после прохода");

    // Моделируем прерывание: `save` публикует state ПЕРВЫМ и атомарно, затем пишет cache (ошибка кэша
    // не отменяет проход). Сбой/ошибка между ними оставляет новый state и старый cache — этот снимок
    // достижим в рабочем порядке записи.
    fs::write(&cache_file, &cache_before).unwrap();

    // НОВЫЙ экземпляр с теми же сохранёнными данными — не повтор тем же объектом.
    let state_json: Value = serde_json::from_slice(&state_after_first).unwrap();
    let mut sb = sync_of(&a, &s, "a");
    let loaded = sb.state();
    assert_eq!(loaded.get("Главы/aaaaaa.md").map(|s| s.as_str()), state_json["Главы/aaaaaa.md"].as_str(),
        "новый экземпляр загрузил state без потерь: {:?}", loaded);
    let res2 = sb.sync().unwrap();
    assert!(res2.pulled.is_empty() && res2.pushed.is_empty() && res2.removed.is_empty(),
        "устаревший кэш не должен вызывать решений: pulled={:?} pushed={:?} removed={:?}", res2.pulled, res2.pushed, res2.removed);
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "моя правка", "локальный текст сохранён");
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "моя правка".as_bytes(), "согласованная облачная версия сохранена");
    let conflicts: Vec<String> = fs::read_dir(a.join("Конфликты"))
        .map(|d| d.flatten().filter_map(|e| fs::read_to_string(e.path()).ok()).collect()).unwrap_or_default();
    assert!(conflicts.iter().any(|t| t.contains("чужая правка")), "чужая версия сохранена в «Конфликтах»: {:?}", conflicts);
    assert_eq!(fs::read(&state_file).unwrap(), state_after_first, "повтор не переписал state");

    // Отсутствующий необязательный кэш: новый экземпляр и проход тоже безопасны.
    fs::remove_file(&cache_file).unwrap();
    let mut sc = sync_of(&a, &s, "a");
    let res3 = sc.sync().unwrap();
    assert!(res3.pulled.is_empty() && res3.pushed.is_empty() && res3.removed.is_empty(),
        "без кэша решений быть не должно: pulled={:?} pushed={:?} removed={:?}", res3.pulled, res3.pushed, res3.removed);
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "моя правка", "локальный текст сохранён без кэша");
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "моя правка".as_bytes(), "облачная версия не тронута без кэша");
}

/// Ошибка чтения облачной копии не должна приводить к её удалению без сохранения чужой версии.
#[test]
fn delete_keeps_cloud_file_when_cloud_read_fails() {
    let s = FakeServer::new();
    let a = tmpdir("del-readerr").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    fs::remove_file(a.join("Главы/aaaaaa.md")).unwrap(); // автор удалил главу локально
    s.0.lock().unwrap().fail_gets = true; // облако не отдаёт файл: ошибка, а не 404
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]);
    assert!(res.is_err(), "ошибка чтения облака должна остановить удаление");
    assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_some(), "облачный файл сохранён");
}

/// Ошибка удаления в облаке не должна выдаваться за успешно выполненное удаление.
#[test]
fn delete_reports_cloud_remove_error() {
    let s = FakeServer::new();
    let a = tmpdir("del-remerr").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    fs::remove_file(a.join("Главы/aaaaaa.md")).unwrap();
    s.0.lock().unwrap().fail_deletes = true;
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]);
    assert!(res.is_err(), "ошибка удаления в облаке должна возвращаться");
    assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_some(), "файл в облаке ещё не удалён");
}

/// Чужая правка перед локальным удалением не теряется: файл возвращается из облака.
#[test]
fn local_delete_preserves_changed_cloud_version_before_removing() {
    let s = FakeServer::new();
    let a = tmpdir("del-foreign").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    fs::remove_file(a.join("Главы/aaaaaa.md")).unwrap();
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "правка с телефона".as_bytes());
    sa.push(&["Главы/aaaaaa.md".to_string()]).unwrap();
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "правка с телефона");
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "правка с телефона".as_bytes());
}

/// Неполный список облака (файл пропал из списка, но не удалён) не должен удалять локальную главу.
#[test]
fn remote_list_paginates_without_losing_files() {
    let s = FakeServer::new();
    let a = tmpdir("pages").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2"), ("cccccc", "3"), ("dddddd", "4")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().page_limit = Some(2); // сервер отдаёт по 2 записи
    let mut r = dav_on(&s, "/Кабинет/Роман");
    let items = r.list("Главы").unwrap();
    assert_eq!(items.len(), 4, "пагинация не теряет записи: {:?}", items.iter().map(|i| i.name.clone()).collect::<Vec<_>>());
}

/// Нестабильный total (сжатие) может дать неполный список, но локальные файлы не удаляются.
#[test]
fn unstable_total_does_not_delete_local_files() {
    let s = FakeServer::new();
    let a = tmpdir("shrink").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2"), ("cccccc", "3"), ("dddddd", "4"), ("eeeeee", "5"), ("ffffff", "6")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().page_limit = Some(2);
    s.0.lock().unwrap().total_shrink = true;
    let _ = sa.sync();
    for (id, text) in [("aaaaaa", "1"), ("bbbbbb", "2"), ("cccccc", "3"), ("dddddd", "4"), ("eeeeee", "5"), ("ffffff", "6")] {
        assert_eq!(fs::read_to_string(a.join(format!("Главы/{}.md", id))).unwrap(), text, "сжатие total не должно удалять главу {}", id);
    }
}

/// Дубли в списке облака не вызывают изменений и не теряют файлы.
#[test]
fn duplicate_listing_entry_is_handled_once() {
    let s = FakeServer::new();
    let a = tmpdir("dup").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().duplicate = true;
    let res = sa.sync().unwrap();
    assert!(res.pulled.is_empty() && res.pushed.is_empty(), "дубль в списке не должен вызывать изменений: {:?}", res.pulled.len() + res.pushed.len());
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "текст");
}

/// Папка пропала из списка (404 посреди обхода) — локальные файлы не удаляются.
#[test]
fn folder_gone_from_listing_does_not_delete_local_files() {
    let s = FakeServer::new();
    let a = tmpdir("folder-gone").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().dirs.remove("/Кабинет/Роман/Главы");
    let _ = sa.sync();
    assert!(a.join("Главы/aaaaaa.md").exists(), "пропажа папки из списка не должна удалять локальные файлы");
}

/// Ошибка страницы списка останавливает обход, а не «файлов нет».
#[test]
fn list_page_error_is_reported() {
    let s = FakeServer::new();
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "текст".as_bytes());
    let mut r = dav_on(&s, "/Кабинет/Роман");
    s.0.lock().unwrap().fail_list = true;
    assert!(r.list("Главы").is_err(), "ошибка страницы должна возвращаться как ошибка");
}

/// Исчезновение всего списка облака останавливает синхронизацию, ничего не удаляя.
#[test]
fn disappearing_list_stops_before_deleting_anything() {
    let s = FakeServer::new();
    let a = tmpdir("all-gone").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().hide_all_files = true;
    assert!(sa.sync().is_err(), "исчезновение всего списка останавливает синхронизацию");
    assert!(a.join("Главы/aaaaaa.md").exists(), "локальные файлы не тронуты");
}

/// Сбой прохода не портит состояние: повтор после устранения сбоя проходит.
#[test]
fn failed_pass_is_retried_and_succeeds() {
    let s = FakeServer::new();
    let a = tmpdir("retry").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    fs::remove_file(a.join("Главы/aaaaaa.md")).unwrap(); // автор удалил главу локально
    s.0.lock().unwrap().fail_gets = true;               // первый проход: ошибка чтения облака
    assert!(sa.push(&["Главы/aaaaaa.md".to_string()]).is_err(), "первый проход падает");
    assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_some(), "облако не тронуто после сбоя");
    s.0.lock().unwrap().fail_gets = false;              // сбой устранён — повтор
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]).unwrap();
    assert!(res.removed.contains(&"Главы/aaaaaa.md".to_string()), "повтор удаляет облачную копию: {:?}", res.removed);
    assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_none(), "повтор прошёл");
}

/// Недоступное облако останавливает синхронизацию; локальные файлы не трогаются.
#[test]
fn unavailable_cloud_stops_sync_without_local_changes() {
    struct Offline;
    impl crate::remote::Remote for Offline {
        fn list(&mut self, _: &str) -> R<Vec<crate::remote::Item>> { Err("Нет связи".into()) }
        fn read(&mut self, _: &str) -> R<Option<Vec<u8>>> { Err("Нет связи".into()) }
        fn write(&mut self, _: &str, _: &[u8]) -> R<()> { Err("Нет связи".into()) }
        fn remove(&mut self, _: &str) -> R<()> { Err("Нет связи".into()) }
        fn mkdir(&mut self, _: &str) -> R<()> { Err("Нет связи".into()) }
    }
    let a = tmpdir("offline").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = FolderSync::new(&a, Offline, None).unwrap();
    assert!(sa.sync().is_err(), "недоступное облако должно останавливать синхронизацию");
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "текст", "локальный файл не тронут");
}

/// Асинхронное удаление в облаке (202 + операция) подтверждается опросом статуса.
#[test]
fn async_cloud_delete_is_confirmed_by_operation() {
    let s = FakeServer::new();
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "текст".as_bytes());
    let mut r = dav_on(&s, "/Кабинет/Роман");
    s.0.lock().unwrap().async_deletes = true;
    r.remove("Главы/aaaaaa.md").unwrap();
    assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_none(), "удаление через асинхронную операцию подтверждено");
}

/// Пустая промежуточная страница при непустом total — отказ, а не «файлов нет».
#[test]
fn empty_intermediate_page_is_rejected() {
    let s = FakeServer::new();
    let a = tmpdir("page-gap").join("p");
    project(&a, &[("aaaaaa", "1"), ("bbbbbb", "2"), ("cccccc", "3"), ("dddddd", "4")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    s.0.lock().unwrap().page_limit = Some(2);
    s.0.lock().unwrap().empty_page_at = Some(2);
    let mut r = dav_on(&s, "/Кабинет/Роман");
    assert!(r.list("Главы").is_err(), "пустая промежуточная страница должна останавливать список");
}

/// Неполный список облака (файл пропал из списка, но не удалён) не должен удалять локальную главу.
#[test]
fn incomplete_listing_does_not_delete_local_chapter() {
    let s = FakeServer::new();
    let a = tmpdir("hidden-one").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    // Облако отдаёт неполный список: главы в списке нет, но прямая выдача файла работает.
    s.0.lock().unwrap().hide.insert("/Кабинет/Роман/Главы/aaaaaa.md".to_string());
    let res = sa.sync().unwrap();
    assert!(a.join("Главы/aaaaaa.md").exists(), "неполный список не должен удалять локальную главу");
    assert_eq!(fs::read_to_string(a.join("Главы/aaaaaa.md")).unwrap(), "текст");
    assert!(res.pulled.is_empty(), "ничего не должно быть удалено: {:?}", res.pulled);
}

/// Гонка создания: пока мы проверяли файл, другое устройство создало его — не затираем чужое молча.
#[test]
fn push_new_file_does_not_overwrite_concurrent_creation() {
    let s = FakeServer::new();
    let a = tmpdir("race-new").join("p");
    project(&a, &[("aaaaaa", "наш текст")]);
    let mut sa = sync_of(&a, &s, "a");
    let s2 = s.clone();
    sync_hook::set_remote_after(move || { s2.put("Кабинет/Роман/Главы/aaaaaa.md", "чужой текст".as_bytes()); });
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]).unwrap();
    assert!(res.conflicts.contains(&"Главы/aaaaaa.md".to_string()), "гонка создания должна дать конфликт");
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "наш текст".as_bytes(), "наша версия записана");
    assert!(s.names().iter().any(|n| n.contains("Конфликты") && s.get(n).as_deref() == Some("чужой текст".as_bytes())), "чужая версия сохранена: {:?}", s.names());
}

/// Неудачное локальное удаление не должно молча считаться успехом (файл занят другим процессом).
#[cfg(windows)]
#[test]
fn local_delete_failure_is_reported_not_hidden() {
    use std::os::windows::fs::OpenOptionsExt;
    let s = FakeServer::new();
    let a = tmpdir("del-lock").join("p");
    project(&a, &[("aaaaaa", "текст")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    // облако удалило главу, а локальный файл держим открытым так, что удалить его нельзя
    s.0.lock().unwrap().files.remove("/Кабинет/Роман/Главы/aaaaaa.md");
    let f = a.join("Главы/aaaaaa.md");
    let _lock = fs::OpenOptions::new().read(true).share_mode(1).open(&f).unwrap();
    let res = sa.sync();
    assert!(res.is_err(), "неудачное локальное удаление не должно молча считаться успехом: {:?}", res.as_ref().map(|r| r.pulled.clone()));
    assert!(f.exists(), "файл на месте");
    assert_eq!(fs::read_to_string(&f).unwrap(), "текст");
}

/// Папка-ссылка (junction) не должна обходиться: иначе в синхронизацию попадут файлы вне проекта.
/// Обычная структура проекта обходится по папкам; вложенная подпапка не синхронизируется.
#[test]
fn normal_structure_is_walked_by_folders() {
    let dir = tmpdir("structure").join("p");
    project(&dir, &[("aaaaaa", "текст")]);
    fs::create_dir_all(dir.join("Персонажи")).unwrap();
    fs::write(dir.join("Персонажи/p1.json"), "{}").unwrap();
    fs::create_dir_all(dir.join("Главы/подпапка")).unwrap();
    fs::write(dir.join("Главы/подпапка/x.md"), "x").unwrap();
    let local = walk_local(&dir).unwrap();
    assert!(local.contains_key("project.json"));
    assert!(local.contains_key("Главы/aaaaaa.md"));
    assert!(local.contains_key("Персонажи/p1.json"));
    assert!(!local.keys().any(|k| k.contains("подпапка")), "вложенная подпапка не синхронизируется");
}

#[cfg(windows)]
#[test]
fn walk_local_does_not_enter_linked_folder() {
    use std::process::Command;
    let base = tmpdir("walk-link");
    let dir = base.join("p");
    project(&dir, &[("aaaaaa", "текст")]);
    // Внешний каталог с файлом, на который указывает junction вместо папки «Главы».
    let outside = base.join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.md"), "внешний файл").unwrap();
    fs::remove_dir_all(dir.join("Главы")).unwrap();
    let st = Command::new("cmd").args(["/c", "mklink", "/J"]).arg(dir.join("Главы")).arg(&outside).status().unwrap();
    assert!(st.success(), "не удалось создать junction");
    let local = walk_local(&dir).unwrap();
    assert!(local.keys().all(|k| !k.contains("secret.md")), "walk_local зашёл в папку-ссылку: {:?}", local.keys().collect::<Vec<_>>());
}

#[test]
fn dictionary_words_survive_project_conflict() {
    let local = r#"{"name":"A","chapters":[],"words":["один","два"]}"#.as_bytes();
    let remote = r#"{"name":"A","chapters":[],"words":["два","три"]}"#.as_bytes();
    let m = merge_meta_words(local, remote).unwrap();
    let v: Value = serde_json::from_slice(&m).unwrap();
    assert_eq!(v["words"], json!(["один", "два", "три"]));
    assert!(merge_meta_words(local, local).is_none());
    assert!(merge_meta_words(b"{}", remote).is_none());
}

#[test]
fn push_uploads_and_deletes() {
    let s = FakeServer::new();
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "1")]);
    let mut sa = sync_of(&a, &s, "a");
    sa.export_all().unwrap();
    w(&a, "Главы/aaaaaa.md", "1 2");
    let res = sa.push(&["Главы/aaaaaa.md".to_string(), "kabinet.lock".to_string()]).unwrap();
    assert_eq!(res.pushed, vec!["Главы/aaaaaa.md".to_string()]);
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), b"1 2");
    fs::remove_file(a.join("Главы/aaaaaa.md")).unwrap();
    let res = sa.push(&["Главы/aaaaaa.md".to_string()]).unwrap();
    assert_eq!(res.removed.len(), 1);
    assert!(s.get("Кабинет/Роман/Главы/aaaaaa.md").is_none());
}

#[test]
fn replace_all_moves_foreign_files_to_conflicts() {
    let s = FakeServer::new();
    s.put("Кабинет/Роман/project.json", r#"{"name":"чужой","chapters":[]}"#.as_bytes());
    s.put("Кабинет/Роман/Главы/qqqqqq.md", "чужая глава".as_bytes());
    let a = tmpdir("a").join("p");
    project(&a, &[("aaaaaa", "моя")]);
    let mut sa = sync_of(&a, &s, "a");
    assert_eq!(sa.replace_all().unwrap(), 1);
    assert!(s.get("Кабинет/Роман/Главы/qqqqqq.md").is_none());
    assert!(s.names().iter().any(|n| n.contains("Конфликты/") && n.contains("(было в папке)")));
    assert_eq!(s.get("Кабинет/Роман/Главы/aaaaaa.md").unwrap(), "моя".as_bytes());
}

#[test]
fn image_folders_keep_syncable_path_filters() {
    for folder in ["Картинки", "Изображения"] {
        assert!(is_syncable(&format!("{folder}/abcdef.png")));
        assert!(!is_syncable(&format!("{folder}/.hidden.png")));
        assert!(!is_syncable(&format!("{folder}/abcdef.png.tmp")));
        assert!(!is_syncable(&format!("{folder}/nested/abcdef.png")));
    }
}

#[test]
fn added_tauri_image_survives_export_import_and_incremental_sync() {
    let s = FakeServer::new();
    let base = tmpdir("image-roundtrip");
    let a = base.join("a");
    project(&a, &[("aaaaaa", "текст")]);
    let source = base.join("source.png");
    let bytes = b"\x89PNG\r\n\x1a\n\x00\xff";
    fs::write(&source, bytes).unwrap();
    let file = crate::store::add_image(&a, &source).unwrap();
    let rel = format!("Картинки/{file}");
    let expected = crate::store::read_image(&a, &file).unwrap();
    assert!(walk_local(&a).unwrap().contains_key(&rel));
    let mut sa = sync_of(&a, &s, "image-a");
    assert!(sa.export_all().unwrap().contains(&rel));
    assert_eq!(s.get(&format!("Кабинет/Роман/{rel}")).unwrap(), bytes);
    let b = base.join("b");
    let mut sb = sync_of(&b, &s, "image-b");
    assert!(sb.import_all().unwrap().contains(&rel));
    assert_eq!(crate::store::read_image(&b, &file).unwrap(), expected);
    let updated = b"\x89PNG\r\n\x1a\n\x00\xfe\x01";
    fs::write(a.join(&rel), updated).unwrap();
    assert!(sa.push(&[rel.clone()]).unwrap().pushed.contains(&rel));
    assert!(sb.sync().unwrap().pulled.contains(&rel));
    assert_eq!(fs::read(b.join(&rel)).unwrap(), updated);
    assert_eq!(crate::store::read_image(&b, &file).unwrap(), crate::store::read_image(&a, &file).unwrap());
}

#[test]
fn both_image_folders_preserve_distinct_files_with_the_same_name() {
    let s = FakeServer::new();
    let base = tmpdir("image-compat");
    let a = base.join("a");
    project(&a, &[("aaaaaa", "текст")]);
    for folder in ["Картинки", "Изображения"] { fs::create_dir_all(a.join(folder)).unwrap(); }
    fs::write(a.join("Картинки/abcdef.png"), b"\x00\xfftauri").unwrap();
    fs::write(a.join("Изображения/abcdef.png"), b"\x00\xfeexisting").unwrap();
    let mut sa = sync_of(&a, &s, "compat-a");
    sa.export_all().unwrap();
    let b = base.join("b");
    let mut sb = sync_of(&b, &s, "compat-b");
    sb.import_all().unwrap();
    for folder in ["Картинки", "Изображения"] {
        let rel = format!("{folder}/abcdef.png");
        assert_eq!(fs::read(b.join(&rel)).unwrap(), fs::read(a.join(&rel)).unwrap());
        assert_eq!(s.get(&format!("Кабинет/Роман/{rel}")).unwrap(), fs::read(a.join(&rel)).unwrap());
    }
    let res = sb.sync().unwrap();
    assert!(res.conflicts.is_empty() && res.pulled.is_empty() && res.pushed.is_empty());
}

#[test]
fn conflict_copy_uses_chapter_title_from_project_json_with_fallback() {
    let s = FakeServer::new();
    let a = tmpdir("title-a").join("p");
    fs::create_dir_all(a.join("Главы")).unwrap();
    fs::write(a.join("project.json"), r#"{"name":"Роман","chapters":[{"id":"aaaaaa","title":"Пролог"}]}"#).unwrap();
    fs::write(a.join("Главы/aaaaaa.md"), "начало").unwrap();
    let mut sa = sync_of(&a, &s, "title-a");
    sa.export_all().unwrap();

    fs::write(a.join("Главы/aaaaaa.md"), "локальная версия").unwrap();
    s.put("Кабинет/Роман/Главы/aaaaaa.md", "облачная версия".as_bytes());
    let res = sa.sync().unwrap();
    assert!(res.conflicts.contains(&"Главы/aaaaaa.md".to_string()));
    let names: Vec<String> = fs::read_dir(a.join("Конфликты")).unwrap().flatten()
        .map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert!(names.iter().any(|n| n.contains("Пролог") && n.contains("(с другого устройства)")),
        "в имени конфликтной копии должно быть название главы: {names:?}");

    // Если в project.json нет записи для файла — fallback на stem (id)
    fs::write(a.join("Главы/bbbbbb.md"), "без записи").unwrap();
    sa.push(&["Главы/bbbbbb.md".to_string()]).unwrap();
    fs::write(a.join("Главы/bbbbbb.md"), "локально").unwrap();
    s.put("Кабинет/Роман/Главы/bbbbbb.md", "в облаке".as_bytes());
    sa.sync().unwrap();
    let names_after: Vec<String> = fs::read_dir(a.join("Конфликты")).unwrap().flatten()
        .map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert!(names_after.iter().any(|n| n.contains("bbbbbb") && n.contains("(с другого устройства)")),
        "без записи в project.json остаётся id файла: {names_after:?}");
}
