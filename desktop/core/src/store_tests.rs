mod tests {
    use super::super::*;

    #[test]
    fn words_like_js() {
        assert_eq!(count_words("Привет, мир! Что-то 12 и don't"), 6);
        assert_eq!(count_words(""), 0);
        assert_eq!(count_words("a - b"), 2);
    }

    #[test]
    fn chars_like_js() {
        assert_eq!(count_chars("# Заголовок\n\nТекст *курсив*\n---\n> цитата"), 27);
        assert_eq!(count_chars("a\\*b"), 2); // как в JS: экранирование снимается, затем убираются знаки разметки
    }

    #[test]
    fn titles_and_ids() {
        assert!(valid_id("abc123"));
        assert!(!valid_id("ABC123"));
        assert!(is_auto_title("Глава 12"));
        assert!(!is_auto_title("Глава"));
        assert_eq!(safe_folder_name("a/b:c").unwrap(), "a-b-c");
        assert_eq!(safe_folder_name("con").unwrap(), "_con");
    }

    #[test]
    fn project_roundtrip_keeps_unknown_fields() {
        let dir = std::env::temp_dir().join(format!("kab-rs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let proj = create_project(&dir, "Книга", None).unwrap();
        assert_eq!(proj["chapters"].as_array().unwrap().len(), 1);
        let mut meta = load_meta(&dir).unwrap();
        meta.insert("futureField".into(), json!({ "a": 1 }));
        meta.get_mut("chapters").unwrap()[0].as_object_mut().unwrap().insert("future".into(), json!("x"));
        save_meta(&dir, &meta).unwrap();
        let added = add_chapter(&dir, None).unwrap();
        let id = added["id"].as_str().unwrap().to_string();
        write_chapter(&dir, &id, "Текст").unwrap();
        assert_eq!(read_chapter(&dir, &id).unwrap(), "Текст");
        let again = load_meta(&dir).unwrap();
        assert_eq!(again["futureField"]["a"], 1);
        assert_eq!(again["chapters"][0]["future"], "x");
        let after = delete_chapter(&dir, &id).unwrap();
        assert_eq!(after["trash"].as_array().unwrap().len(), 1);
        let tid = after["trash"][0]["tid"].as_str().unwrap().to_string();
        restore_trash(&dir, &tid).unwrap();
        assert_eq!(read_chapter(&dir, &id).unwrap(), "Текст");
        assert_eq!(load_meta(&dir).unwrap()["chapters"].as_array().unwrap().len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }
}

mod meta_race_tests {
    use super::super::*;
    use crate::foldersync::FolderSync;
    use crate::remote::{Item, Remote};
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Barrier};
    use std::thread;
    use std::time::Duration;

    const LOCAL_TITLE: &str = "Локальное переименование во время синхронизации";
    const CLOUD_TITLE: &str = "Переименование с другого устройства";
    const LOCAL_GOAL: i64 = 123;
    /// Таймаут — страховка от бесконечного зависания, а не доказательство порядка.
    /// Порядок доказывается каналами/барьерами и контрольным чтением файла между шагами.
    const TIMEOUT: Duration = Duration::from_secs(10);

    struct TempProject(PathBuf);

    impl TempProject {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "kabinet-meta-race-{}-{:016x}",
                std::process::id(),
                rand::random::<u64>()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempProject {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Подставная папка. Для проверок правила (B2–B4) в ней есть точки прохода:
    /// `wait_on_read_project` — проход ждёт здесь, пока локальная команда не завершится;
    /// `signal_on_write_chapter` — проход сообщает здесь, что project.json уже записан.
    #[derive(Default)]
    struct HookRemote {
        files: BTreeMap<String, Vec<u8>>,
        wait_on_read_project: Option<Arc<Barrier>>,
        wait_fired: bool,
        signal_on_write_chapter: Option<Arc<Barrier>>,
        signal_fired: bool,
    }

    impl Remote for HookRemote {
        fn list(&mut self, rel: &str) -> R<Vec<Item>> {
            let prefix = if rel.is_empty() { String::new() } else { format!("{rel}/") };
            let mut entries = BTreeMap::new();
            for (path, bytes) in &self.files {
                let Some(tail) = path.strip_prefix(&prefix) else { continue };
                if tail.is_empty() {
                    continue;
                }
                let (name, dir) = match tail.split_once('/') {
                    Some((name, _)) => (name, true),
                    None => (tail, false),
                };
                entries.entry(name.to_string()).or_insert_with(|| Item {
                    name: name.to_string(),
                    dir,
                    size: if dir { -1 } else { bytes.len() as i64 },
                    mtime: 0,
                });
            }
            Ok(entries.into_values().collect())
        }

        fn read(&mut self, rel: &str) -> R<Option<Vec<u8>>> {
            if rel == "project.json" {
                if let Some(barrier) = self.wait_on_read_project.take() {
                    self.wait_fired = true;
                    barrier.wait();
                }
            }
            Ok(self.files.get(rel).cloned())
        }

        fn write(&mut self, rel: &str, bytes: &[u8]) -> R<()> {
            if rel.starts_with("Главы/") {
                if let Some(barrier) = self.signal_on_write_chapter.take() {
                    self.signal_fired = true;
                    barrier.wait();
                }
            }
            self.files.insert(rel.to_string(), bytes.to_vec());
            Ok(())
        }

        fn remove(&mut self, rel: &str) -> R<()> {
            self.files.remove(rel);
            Ok(())
        }

        fn mkdir(&mut self, _rel: &str) -> R<()> {
            Ok(())
        }
    }

    fn remote_meta(remote: &HookRemote) -> Value {
        serde_json::from_slice(remote.files.get("project.json").unwrap()).unwrap()
    }

    fn conflicts_text(dir: &Path) -> Vec<String> {
        fs::read_dir(dir.join("Конфликты"))
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter_map(|e| fs::read_to_string(e.path()).ok())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Проект с одной главой, выгруженный в подставную папку.
    fn setup(remote: HookRemote) -> (TempProject, String, FolderSync<HookRemote>) {
        let project = TempProject::new();
        let view = create_project(&project.0, "Meta race", None).unwrap();
        let first = view["chapters"][0]["id"].as_str().unwrap().to_string();
        write_chapter(&project.0, &first, "base first chapter").unwrap();
        let mut sync = FolderSync::new(&project.0, remote, None).unwrap();
        sync.export_all().unwrap();
        (project, first, sync)
    }

    /// Облако переименовало первую главу.
    fn cloud_rename(sync: &mut FolderSync<HookRemote>) {
        let mut cloud = remote_meta(&sync.remote);
        cloud["chapters"][0]["title"] = json!(CLOUD_TITLE);
        let bytes = serde_json::to_vec_pretty(&cloud).unwrap();
        sync.remote.files.insert("project.json".into(), bytes);
    }

    /// ОСНОВНАЯ РЕГРЕССИЯ (красная на текущем коде, зелёная после lock-based исправления).
    /// Настоящая команда `rename_chapter` читает мету, проход скачивает облачный project.json,
    /// затем команда сохраняет прочитанную ранее устаревшую копию. Это НЕ безопасная
    /// последовательная правка: облачная версия обязана остаться доступной.
    #[test]
    fn real_rename_during_sync_keeps_both_versions() {
        let (project, first, mut sync) = setup(HookRemote::default());
        cloud_rename(&mut sync);

        let (loaded_tx, loaded_rx) = mpsc::channel::<()>();
        let (resume_tx, resume_rx) = mpsc::channel::<()>();
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let fired = Arc::new(AtomicBool::new(false));

        let dir = project.0.clone();
        let first2 = first.clone();
        let f = fired.clone();
        let command = thread::spawn(move || {
            // Точка между чтением меты и её сохранением. Замка sync_save_lock команда здесь НЕ держит.
            meta_hook::set(move || {
                f.store(true, Ordering::SeqCst);
                loaded_tx.send(()).expect("тест: канал loaded недоступен");
                resume_rx
                    .recv_timeout(TIMEOUT)
                    .expect("тест: локальная команда ждала разрешения дольше таймаута");
            });
            let result = rename_chapter(&dir, &first2, LOCAL_TITLE);
            done_tx.send(()).ok();
            result.unwrap();
        });

        // 1) дождаться, что команда прочитала мету (иначе — понятная ошибка, а не зависание)
        loaded_rx
            .recv_timeout(TIMEOUT)
            .expect("тест: локальная команда не прочитала мету вовремя");
        // 2) пока команда ждёт, проход скачивает облачный project.json
        sync.sync().unwrap();
        // 3) доказательство порядка: на диске уже облачная версия, а команда ещё не сохранила
        assert_eq!(
            load_meta(&project.0).unwrap()["chapters"][0]["title"],
            CLOUD_TITLE,
            "проход должен записать облачную версию до сохранения локальной команды"
        );
        // 4) отпустить сохранение
        resume_tx.send(()).expect("тест: канал resume недоступен");
        // 5) дождаться завершения команды
        done_rx
            .recv_timeout(TIMEOUT)
            .expect("тест: локальная команда не завершилась вовремя");
        command.join().unwrap();

        assert!(fired.load(Ordering::SeqCst), "тестовая точка не сработала");

        // СОХРАННОСТЬ: своя правка в живой мете, облачная версия доступна в «Конфликты»
        let local = load_meta(&project.0).unwrap();
        assert_eq!(
            local["chapters"][0]["title"], LOCAL_TITLE,
            "локальная правка должна остаться в живой мете"
        );
        assert!(
            conflicts_text(&project.0).iter().any(|t| t.contains(CLOUD_TITLE)),
            "облачная версия не должна теряться молча (ожидается копия в «Конфликты»)"
        );

        // 2-й проход: ничего не теряется
        sync.sync().unwrap();
        let local2 = load_meta(&project.0).unwrap();
        assert_eq!(local2["chapters"][0]["title"], LOCAL_TITLE);
        assert!(conflicts_text(&project.0).iter().any(|t| t.contains(CLOUD_TITLE)));
    }

    /// ПРАВИЛО (разные поля, порядок «локальная команда раньше прохода»): обе стороны изменились
    /// с момента прошлой синхронизации → конфликт; своя правка в живой мете, облачная версия целиком
    /// доступна в «Конфликты»; второй проход ничего не теряет.
    #[test]
    fn goal_before_pass_keeps_cloud_title_in_conflicts() {
        let barrier = Arc::new(Barrier::new(2));
        let mut remote = HookRemote::default();
        remote.wait_on_read_project = Some(barrier.clone());
        let (project, first, mut sync) = setup(remote);
        cloud_rename(&mut sync);
        let finished = Arc::new(AtomicBool::new(false));

        let dir = project.0.clone();
        let first2 = first.clone();
        let b = barrier.clone();
        let f = finished.clone();
        let command = thread::spawn(move || {
            set_chapter_goal(&dir, &first2, Some(&json!(LOCAL_GOAL))).unwrap();
            b.wait();
            f.store(true, Ordering::SeqCst);
        });
        sync.sync().unwrap();
        command.join().unwrap();

        assert!(sync.remote.wait_fired, "точка ожидания прохода не сработала");
        assert!(finished.load(Ordering::SeqCst), "локальная команда не завершилась");

        let local = load_meta(&project.0).unwrap();
        assert_eq!(local["chapters"][0]["goal"], json!(LOCAL_GOAL), "локальная правка другого поля не применилась");
        assert_ne!(local["chapters"][0]["title"], CLOUD_TITLE, "облачный title не должен молча попасть в живую мету");
        assert!(
            conflicts_text(&project.0).iter().any(|t| t.contains(CLOUD_TITLE)),
            "облачная версия должна оставаться доступной в «Конфликты»"
        );

        sync.sync().unwrap();
        let local2 = load_meta(&project.0).unwrap();
        assert_eq!(local2["chapters"][0]["goal"], json!(LOCAL_GOAL));
        assert!(conflicts_text(&project.0).iter().any(|t| t.contains(CLOUD_TITLE)));
        assert_eq!(remote_meta(&sync.remote)["chapters"][0]["title"], local2["chapters"][0]["title"]);
    }

    /// ПРАВИЛО (одно поле, порядок «локальная команда раньше прохода»): обе версии поля остаются
    /// доступными — своя в живой мете, чужая в «Конфликты».
    #[test]
    fn rename_before_pass_keeps_both_titles_accessible() {
        let barrier = Arc::new(Barrier::new(2));
        let mut remote = HookRemote::default();
        remote.wait_on_read_project = Some(barrier.clone());
        let (project, first, mut sync) = setup(remote);
        cloud_rename(&mut sync);

        let dir = project.0.clone();
        let first2 = first.clone();
        let b = barrier.clone();
        let command = thread::spawn(move || {
            rename_chapter(&dir, &first2, LOCAL_TITLE).unwrap();
            b.wait();
        });
        sync.sync().unwrap();
        command.join().unwrap();

        assert!(sync.remote.wait_fired, "точка ожидания прохода не сработала");
        let local = load_meta(&project.0).unwrap();
        assert_eq!(local["chapters"][0]["title"], LOCAL_TITLE, "своя версия остаётся в живой мете");
        assert!(
            conflicts_text(&project.0).iter().any(|t| t.contains(CLOUD_TITLE)),
            "чужая версия того же поля должна оставаться доступной в «Конфликты»"
        );

        sync.sync().unwrap();
        assert_eq!(load_meta(&project.0).unwrap()["chapters"][0]["title"], LOCAL_TITLE);
        assert!(conflicts_text(&project.0).iter().any(|t| t.contains(CLOUD_TITLE)));
    }

    /// ПРАВИЛО (разные поля, безопасная последовательная правка): команда читает УЖЕ актуальную
    /// (скачанную) мету и сохраняет обе правки. Здесь нет конфликта и нет потери.
    #[test]
    fn goal_after_pull_keeps_cloud_title() {
        let barrier = Arc::new(Barrier::new(2));
        let (project, first, mut sync) = setup(HookRemote::default());
        // взводим сигнал ПОСЛЕ export_all, иначе барьер сработает на выгрузке проекта
        sync.remote.signal_on_write_chapter = Some(barrier.clone());
        cloud_rename(&mut sync);
        write_chapter(&project.0, &first, "local chapter edit").unwrap(); // push главы после project.json

        let dir = project.0.clone();
        let first2 = first.clone();
        let b = barrier.clone();
        let command = thread::spawn(move || {
            b.wait(); // ждём, пока проход запишет облачный project.json
            set_chapter_goal(&dir, &first2, Some(&json!(LOCAL_GOAL))).unwrap();
        });
        let mut sync = thread::spawn(move || {
            sync.sync().unwrap();
            sync
        })
        .join()
        .unwrap();
        command.join().unwrap();

        assert!(sync.remote.signal_fired, "точка сигнала прохода не сработала");
        let local = load_meta(&project.0).unwrap();
        assert_eq!(local["chapters"][0]["title"], CLOUD_TITLE, "облачная правка другого поля должна примениться");
        assert_eq!(local["chapters"][0]["goal"], json!(LOCAL_GOAL), "локальная правка после pull должна примениться");

        sync.sync().unwrap();
        let local2 = load_meta(&project.0).unwrap();
        assert_eq!(local2["chapters"][0]["title"], CLOUD_TITLE);
        assert_eq!(remote_meta(&sync.remote)["chapters"][0]["title"], CLOUD_TITLE);
        assert_eq!(remote_meta(&sync.remote)["chapters"][0]["goal"], json!(LOCAL_GOAL));
    }
}

mod meta_copy_collision_tests {
    use super::super::*;
    use chrono::TimeZone;

    fn conflict_texts(dir: &Path) -> Vec<String> {
        fs::read_dir(dir.join(crate::syncguard::CONFLICT_DIR))
            .map(|d| d.flatten().filter_map(|e| fs::read_to_string(e.path()).ok()).collect())
            .unwrap_or_default()
    }

    /// Две РАЗНЫЕ чужие версии project.json, вытесненные в одну секунду, обе должны остаться в «Конфликтах».
    #[test]
    fn two_foreign_metas_archived_in_one_second_are_both_kept() {
        let dir = std::env::temp_dir().join(format!("kabinet-meta-copy-{}-{:x}", std::process::id(), rand::random::<u64>()));
        create_project(&dir, "Copy", None).unwrap();
        crate::syncguard::set_test_now(Some(chrono::Local.with_ymd_and_hms(2026, 11, 14, 12, 0, 0).single().unwrap()));
        for word in ["foreign-one", "foreign-two"] {
            let meta = load_meta(&dir).unwrap();
            let mut foreign: Value = serde_json::from_slice(&fs::read(meta_path(&dir)).unwrap()).unwrap();
            foreign["remoteOnly"] = json!(word);
            fs::write(meta_path(&dir), serde_json::to_vec_pretty(&foreign).unwrap()).unwrap();
            save_meta(&dir, &meta).unwrap();
        }
        let all = conflict_texts(&dir).join("\n");
        crate::syncguard::set_test_now(None);
        let _ = fs::remove_dir_all(&dir);
        assert!(all.contains("foreign-one"), "первая чужая версия project.json затёрта второй копией с тем же именем");
        assert!(all.contains("foreign-two"), "вторая чужая версия project.json потеряна");
    }

    #[test]
    fn rename_project_changes_only_the_name() {
        let d = std::env::temp_dir().join(format!("kab-ren-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let p = create_project(&d, "Старое", None).unwrap();
        assert_eq!(p["name"], json!("Старое"));
        let r = rename_project(&d, "  Новое   имя ").unwrap();
        assert_eq!(r["name"], json!("Новое имя"));
        assert!(d.exists(), "папка не переименована");
        assert!(rename_project(&d, "   ").is_err(), "пустое название не принимается");
        assert_eq!(open_project(&d).unwrap()["name"], json!("Новое имя"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn read_image_falls_back_to_legacy_folder() {
        let d = std::env::temp_dir().join(format!("kab-img-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        create_project(&d, "Img", None).unwrap();
        let legacy = d.join("Изображения");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("oldimg01.png"), b"\x89PNG").unwrap();
        let data_url = read_image(&d, "oldimg01.png").unwrap();
        assert!(data_url.as_str().unwrap().starts_with("data:image/png;base64,"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn custom_icons_and_svg_icon_upload_persist() {
        let base = std::env::temp_dir().join(format!("kab-cicons-rs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let d = base.join("p");
        create_project(&d, "Иконки", None).unwrap();

        std::fs::create_dir_all(&base).unwrap();
        let svg = base.join("mark.svg");
        std::fs::write(&svg, b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>").unwrap();
        assert!(add_image(&d, &svg).is_err());
        let icon_file = add_icon_image(&d, &svg).unwrap();
        assert!(icon_file.ends_with(".svg"));
        assert!(read_image(&d, &icon_file).unwrap().as_str().unwrap().starts_with("data:image/svg+xml;base64,"));

        let note = add_item(&d, "note", None).unwrap();
        let nid = note["id"].as_str().unwrap();
        let img_icon = format!("img:{}", icon_file);
        let v1 = set_item_icon(&d, "note", nid, Some(&json!(img_icon))).unwrap();
        assert_eq!(v1["notes"][0]["icon"], json!(img_icon));

        let v2 = set_custom_icons(&d, &json!([img_icon, "🐺", "🐺", "too long string over limit"])).unwrap();
        assert_eq!(v2["customIcons"], json!([img_icon, "🐺"]));
        assert_eq!(open_project(&d).unwrap()["customIcons"], json!([img_icon, "🐺"]));

        // группы заметок
        let v3 = add_note_group(&d, "Идеи").unwrap();
        assert_eq!(v3["noteGroups"], json!(["Идеи"]));
        let n2 = add_item_in_group(&d, "note", None, Some("Идеи")).unwrap();
        let n2id = n2["id"].as_str().unwrap();
        assert_eq!(n2["project"]["notes"].as_array().unwrap().iter().find(|n| n["id"] == n2id).unwrap()["group"], json!("Идеи"));
        let v4 = rename_note_group(&d, "Идеи", "Сюжет").unwrap();
        assert_eq!(v4["noteGroups"], json!(["Сюжет"]));
        let v5 = set_item_group(&d, "note", nid, Some(&json!("Сюжет"))).unwrap();
        assert_eq!(v5["notes"].as_array().unwrap().iter().find(|n| n["id"] == nid).unwrap()["group"], json!("Сюжет"));
        let v6 = delete_note_group(&d, "Сюжет").unwrap();
        assert_eq!(v6["noteGroups"], json!([]));
        assert_eq!(v6["notes"][0]["group"], Value::Null);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn conflicts_sample_and_forward_compat_roundtrip() {
        let base = std::env::temp_dir().join(format!("kab-v1-compat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (dir, proj) = create_sample_project(&base, false).unwrap();
        assert_eq!(proj["chapters"].as_array().unwrap().len(), 1);
        assert_eq!(proj["characters"].as_array().unwrap().len(), 1);
        assert_eq!(proj["places"].as_array().unwrap().len(), 1);
        assert_eq!(proj["notes"].as_array().unwrap().len(), 1);

        // конфликты: list, read, restore, delete, защита от ../
        let cdir = dir.join("Конфликты");
        std::fs::create_dir_all(&cdir).unwrap();
        std::fs::write(cdir.join("2026-12-31 Глава 1.md"), "Текст конфликта").unwrap();
        assert_eq!(conflicts_list(&dir).unwrap(), vec!["2026-12-31 Глава 1.md".to_string()]);
        assert!(conflicts_read(&dir, "../evil.md").is_err());
        let rd = conflicts_read(&dir, "2026-12-31 Глава 1.md").unwrap();
        assert_eq!(rd["text"], json!("Текст конфликта"));
        assert_eq!(rd["isMarkdown"], json!(true));
        let restored = conflicts_restore(&dir, "2026-12-31 Глава 1.md").unwrap();
        assert_eq!(restored["kind"], json!("chapter"));
        assert_eq!(restored["project"]["chapters"].as_array().unwrap().len(), 2);
        assert_eq!(conflicts_delete(&dir, "2026-12-31 Глава 1.md").unwrap(), true);
        assert!(conflicts_list(&dir).unwrap().is_empty());

        // прямая совместимость version > 1 и неизвестных полей
        let ch_id = proj["chapters"][0]["id"].as_str().unwrap().to_string();
        let meta_path = dir.join("project.json");
        let mut raw: Value = serde_json::from_str(&std::fs::read_to_string(&meta_path).unwrap()).unwrap();
        raw["version"] = json!(2);
        raw["futureFeature"] = json!({ "enabled": true });
        raw["chapters"][0]["sceneMood"] = json!("storm");
        std::fs::write(&meta_path, serde_json::to_string_pretty(&raw).unwrap()).unwrap();

        let opened = open_project(&dir).unwrap();
        assert_eq!(opened["newerVersion"], json!(true));
        rename_chapter(&dir, &ch_id, "Обновлённая сцена").unwrap();
        let after: Value = serde_json::from_str(&std::fs::read_to_string(&meta_path).unwrap()).unwrap();
        assert_eq!(after["version"], json!(2));
        assert_eq!(after["futureFeature"], json!({ "enabled": true }));
        assert_eq!(after["chapters"][0]["sceneMood"], json!("storm"));

        let merged = crate::foldersync::merge_meta(
            br#"{"app":"kabinet","version":1,"name":"P","chapters":[]}"#,
            br#"{"app":"kabinet","version":2,"name":"P","chapters":[],"futureTop":99}"#,
        ).unwrap();
        let mv: Value = serde_json::from_slice(&merged).unwrap();
        assert_eq!(mv["version"], json!(2));
        assert_eq!(mv["futureTop"], json!(99));
        let _ = std::fs::remove_dir_all(&base);
    }
}
