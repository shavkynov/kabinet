use super::*;
use crate::testutil::tmpdir;

fn write_mini_ru_dict(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(
        dir.join("ru.aff"),
        "SET UTF-8\nTRY еиаостнрвклмпдуяьыбгзчйжхшюцщэфъё\nSFX A Y 1\nSFX A 0 а .\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("ru.dic"),
        "7\nпривет\nмир/A\nзеленый\nчёрный\nкто-то\nдом/A\nмашина\n",
    )
    .unwrap();
}

#[test]
fn offline_spell_checks_utf16_custom_yo_and_unloads() {
    let tmp = tmpdir("offline-spell");
    let res = tmp.join("res");
    let dicts = res.join("dictionaries");
    write_mini_ru_dict(&dicts);

    let resolved = resolve_dict_dir(None, &tmp.join("data"), Some(&res));
    assert_eq!(resolved, dicts);

    let svc = OfflineSpell::new(resolved);
    assert!(svc.has_any_dict());
    assert!(svc.has_lang("ru"));
    assert!(!svc.has_lang("en"));

    let custom = vec!["Дракон".to_string(), "Илья Муромец".to_string()];
    let paras = vec![
        "😀 Првиет черный мир! Илья кто-то дом https://example.com/првиет".to_string(),
        "Дракон зеленый v2 СССР.".to_string(),
    ];
    let cancel = AtomicBool::new(false);
    let issues = svc.check_paragraphs(&paras, "ru", &custom, &cancel, &|_, _| {}).unwrap();
    assert_eq!(issues.len(), 1, "должна остаться только опечатка Првиет: {:?}", issues);
    assert_eq!(issues[0]["text"], json!("Првиет"));
    assert_eq!(issues[0]["para"], json!(0));
    // "😀 " занимает 2 (сурогатная пара) + 1 = 3 UTF-16 code units
    assert_eq!(issues[0]["offset"], json!(3));
    assert_eq!(issues[0]["length"], json!(6));
    assert_eq!(issues[0]["kind"], json!("spelling"));

    // Выгрузка при простое срабатывает корректно
    assert!(!svc.unload_if_idle(Duration::from_secs(60)));
    assert!(svc.unload_if_idle(Duration::from_secs(0)));
    assert!(!svc.unload_if_idle(Duration::from_secs(0)));
}

#[test]
fn offline_spell_respects_cancel() {
    let tmp = tmpdir("offline-spell-cancel");
    write_mini_ru_dict(&tmp);
    let svc = OfflineSpell::new(tmp);
    let cancel = AtomicBool::new(true);
    let res = svc.check_paragraphs(&["Првиет".to_string()], "ru", &[], &cancel, &|_, _| {});
    assert!(res.is_err());
}

#[test]
fn offline_spell_morphology_prefixes_and_fast_suggest() {
    let tmp = tmpdir("offline-spell-morph");
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::write(
        tmp.join("ru.aff"),
        "SET UTF-8\nTRY еиаостнрвклмпдуяьыбгзчйжхшюцщэфъё\nSFX A Y 1\nSFX A 0 а .\n",
    )
    .unwrap();
    std::fs::write(
        tmp.join("ru.dic"),
        "14\nпривет\nчёрный\nтёплый\nзеленый\nзелёный\nпредвидение\nзакрывший\nвесёлой\nмолотым\nголовы\nмессенджер/A\nмир\nвчера\nвстретил\n",
    )
    .unwrap();

    let svc = OfflineSpell::new(tmp);
    let cancel = AtomicBool::new(false);
    let paras = vec![
        // -нье, -вши, полу-, свеже-, пол-, е→ё, дефисный префикс, extra-лексика
        "Черный теплый зеленый предвиденье закрывши полувеселой свежемолотым полголовы тёмно-зелёный мессенджере.".to_string(),
        // Реальная опечатка + быстрое исправление + проверка середины предложения (proper name)
        "Вчера Иванка встретил Првиет мир!".to_string(),
    ];
    let issues = svc.check_paragraphs(&paras, "ru", &[], &cancel, &|_, _| {}).unwrap();
    let bad: Vec<&str> = issues.iter().filter_map(|x| x["text"].as_str()).collect();
    assert_eq!(bad, vec!["Иванка", "Првиет"], "получено: {:?}", bad);
    // Для настоящей опечатки fast_suggest должен сразу вернуть "Привет" без медленного suggest()
    assert!(issues[1]["replacements"].as_array().unwrap().iter().any(|v| v == "Привет"));
    assert!(is_mid_sentence_proper(&paras[1], paras[1].find("Иванка").unwrap(), "Иванка"));
    assert!(!is_mid_sentence_proper("Иванка дома.", 0, "Иванка"));

    // Ленивый подбор вариантов по запросу
    let sugg = svc.suggest_word("мессенжир", "ru").unwrap();
    assert!(!sugg.is_empty() || svc.suggest_word("Првиет", "ru").unwrap().iter().any(|w| w == "Привет"));
    assert!(svc.suggest_word("Првиет", "ru").unwrap().iter().any(|w| w == "Привет"));
    assert!(svc.suggest_word("", "ru").unwrap().is_empty());
}

#[test]
fn offline_spell_flags_lowercase_sentence_start_without_false_positives() {
    let tmp = tmpdir("offline-spell-caps");
    write_mini_ru_dict(&tmp);
    std::fs::write(
        tmp.join("ru.dic"),
        "16\nпривет\nмир/A\nзеленый\nчёрный\nкто-то\nдом/A\nмашина\nон\nона\nушел\nсказал\nкак\nдела\nи\nпункт\nпервый\n",
    )
    .unwrap();
    let svc = OfflineSpell::new(tmp);
    let cancel = AtomicBool::new(false);

    let paras = vec![
        "случайно встретил. а он ушел!".to_string(),
        "привет! как дела? он ушел. она сказала.".to_string(),
        "— Привет! — сказал он. — как дела?".to_string(),
        "«Привет?» — сказал он. Он (о чудо!) ушел… и не вернулся.".to_string(),
        "А. С. он т. е. мир см. дом 1. первый пункт;".to_string(),
        "…и он ушел.".to_string(),
        "iPhone работает.".to_string(),
        "первый пункт;".to_string(),
        "првиет мир.".to_string(),
    ];
    // Используем простой словарь с кастомным набором известных слов, чтобы сосредоточиться на регистре
    let custom: Vec<String> = [
        "случайно", "встретил", "он", "ушел", "привет", "как", "дела", "она", "сказала",
        "сказал", "чудо", "вернулся", "не", "мир", "см", "дом", "первый", "пункт",
        "работает", "о", "и", "а", "iPhone",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let issues = svc.check_paragraphs(&paras, "ru", &custom, &cancel, &|_, _| {}).unwrap();
    let caps: Vec<(usize, &str, &str)> = issues
        .iter()
        .filter(|x| x["ruleId"] == json!("OFFLINE_UPPERCASE_SENTENCE_START"))
        .map(|x| (
            x["para"].as_u64().unwrap() as usize,
            x["text"].as_str().unwrap(),
            x["replacements"][0].as_str().unwrap(),
        ))
        .collect();
    assert_eq!(
        caps,
        vec![
            (0, "случайно", "Случайно"),
            (0, "а", "А"),
            (1, "привет", "Привет"),
            (1, "как", "Как"),
            (1, "он", "Он"),
            (1, "она", "Она"),
            (2, "как", "Как"),
        ],
        "unexpected caps issues: {:?}",
        issues
    );
    // Для опечатки в начале предложения замена сразу начинается с заглавной, без дубля правила регистра
    let spell: Vec<&Value> = issues.iter().filter(|x| x["ruleId"] == json!("OFFLINE_SPELL")).collect();
    assert_eq!(spell.len(), 1);
    assert_eq!(spell[0]["text"], json!("првиет"));
    assert!(spell[0]["replacements"].as_array().unwrap().iter().any(|v| v == "Привет"));
}

#[test]
fn offline_spell_flags_repeated_words_and_unpaired_punctuation() {
    let tmp = tmpdir("offline-spell-repeats-punct");
    write_mini_ru_dict(&tmp);
    let svc = OfflineSpell::new(tmp);
    let cancel = AtomicBool::new(false);

    let custom: Vec<String> = [
        "Он", "он", "пошел", "в", "дом", "ха", "да", "тук",
        "Первый", "абзац", "Второй", "привет", "пункт", "лишняя", "текст",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    let paras = vec![
        "Он он пошел в\u{00a0}в дом, но ха ха и тук тук, да, да.".to_string(),
        "Первый (незакрытая скобка.".to_string(),
        "Закрывающая лишняя) и смайл :) ок.".to_string(),
        "«Первый абзац цитаты.".to_string(),
        "Второй абзац» и «норм».".to_string(),
        "1) пункт.".to_string(),
        "«Многоабзацная 1.".to_string(),
        "«Многоабзацная 2».".to_string(),
        "«Незакрытая перед пустым.".to_string(),
        "".to_string(),
        "Лишняя» кавычка.".to_string(),
    ];

    let issues = svc.check_paragraphs(&paras, "ru", &custom, &cancel, &|_, _| {}).unwrap();

    let repeats: Vec<(usize, &str, &str)> = issues
        .iter()
        .filter(|x| x["ruleId"] == json!("OFFLINE_REPEATED_WORD"))
        .map(|x| (
            x["para"].as_u64().unwrap() as usize,
            x["text"].as_str().unwrap(),
            x["replacements"][0].as_str().unwrap(),
        ))
        .collect();
    assert_eq!(
        repeats,
        vec![(0, "Он он", "Он"), (0, "в\u{00a0}в", "в")],
        "unexpected repeats: {:?}",
        repeats
    );

    let punct: Vec<(usize, &str, &str)> = issues
        .iter()
        .filter(|x| x["ruleId"] == json!("OFFLINE_UNPAIRED_PUNCT"))
        .map(|x| (
            x["para"].as_u64().unwrap() as usize,
            x["text"].as_str().unwrap(),
            x["message"].as_str().unwrap(),
        ))
        .collect();
    assert_eq!(
        punct,
        vec![
            (1, "(", "Незакрытая скобка."),
            (2, ")", "Лишняя закрывающая скобка."),
            (8, "«", "Незакрытая кавычка."),
            (10, "»", "Лишняя закрывающая кавычка."),
        ],
        "unexpected punct issues: {:?}",
        punct
    );
}

#[test]
fn offline_spell_flags_basic_punctuation_and_commas() {
    let tmp = tmpdir("offline-spell-basic-punct");
    write_mini_ru_dict(&tmp);
    std::fs::write(tmp.join("en.aff"), "SET UTF-8\n").unwrap();
    std::fs::write(tmp.join("en.dic"), "3\nHello\nworld\nopen\n").unwrap();
    let svc = OfflineSpell::new(tmp);
    let cancel = AtomicBool::new(false);

    let custom: Vec<String> = [
        "Привет", "мир", "Я", "хотел", "пойти", "но", "устал", "сказал", "что",
        "ушел", "потому", "для", "того", "чтобы", "одно", "не", "дом", "вот",
        "красный", "синий", "цвета", "три", "а", "именно", "текст", "тут",
        "hello", "world",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    let paras = vec![
        "Привет , мир..".to_string(),
        "Он ушел,, потому что устал.".to_string(),
        "Я хотел пойти но устал.".to_string(),
        "Он сказал что дом тут.".to_string(),
        "Три цвета а именно красный и синий.".to_string(),
        "Числа 1,5 и 3.14, время 10:30, многоточие... Разве?! И одно но для того чтобы не потому что.".to_string(),
        "[Незакрытая и “незакрытая.".to_string(),
        "Он ушел домой потому что устал.".to_string(),
        "Привет,мир и Привет ,мир. Hello!World".to_string(),
    ];

    let issues = svc.check_paragraphs(&paras, "ru", &custom, &cancel, &|_, _| {}).unwrap();
    let rules: Vec<(usize, &str, &str)> = issues
        .iter()
        .map(|x| (
            x["para"].as_u64().unwrap() as usize,
            x["ruleId"].as_str().unwrap(),
            x["text"].as_str().unwrap(),
        ))
        .collect();

    assert!(rules.contains(&(0, "OFFLINE_PUNCT_SPACE_BEFORE", " ,")), "got {:?}", rules);
    assert!(rules.contains(&(0, "OFFLINE_DOUBLE_PUNCT", "..")), "got {:?}", rules);
    assert!(rules.contains(&(1, "OFFLINE_DOUBLE_PUNCT", ",,")), "got {:?}", rules);
    assert!(!issues.iter().any(|x| x["para"] == json!(1) && x["ruleId"] == json!("OFFLINE_RU_COMMA_BEFORE")), "got {:?}", rules);
    assert!(rules.contains(&(2, "OFFLINE_RU_COMMA_BEFORE", "пойти но")), "got {:?}", rules);
    assert!(rules.contains(&(3, "OFFLINE_RU_COMMA_BEFORE", "сказал что")), "got {:?}", rules);
    assert!(rules.contains(&(4, "OFFLINE_RU_COMMA_BEFORE", "цвета а именно")), "got {:?}", rules);
    assert!(!issues.iter().any(|x| x["para"] == json!(5) && x["kind"] == json!("punctuation")), "false positive on para 5: {:?}", rules);
    assert!(rules.contains(&(6, "OFFLINE_UNPAIRED_PUNCT", "[")), "got {:?}", rules);
    assert!(rules.contains(&(6, "OFFLINE_UNPAIRED_PUNCT", "“")), "got {:?}", rules);
    assert!(rules.contains(&(7, "OFFLINE_RU_COMMA_BEFORE", "домой потому что")), "got {:?}", rules);
    assert!(rules.contains(&(8, "OFFLINE_PUNCT_SPACE_AFTER", ",м")), "got {:?}", rules);
    assert!(rules.contains(&(8, "OFFLINE_PUNCT_SPACE_AFTER", "!W")), "got {:?}", rules);
    let both_space = issues
        .iter()
        .find(|x| x["para"] == json!(8) && x["ruleId"] == json!("OFFLINE_PUNCT_SPACE_BEFORE"))
        .unwrap();
    assert_eq!(both_space["replacements"][0], json!(", "));

    // В английском режиме парные “...” допустимы, а непарная “ ловится
    let en_issues = svc
        .check_paragraphs(&["Hello “world” and “open".to_string()], "en", &custom, &cancel, &|_, _| {})
        .unwrap();
    let en_unpaired: Vec<&str> = en_issues
        .iter()
        .filter(|x| x["ruleId"] == json!("OFFLINE_UNPAIRED_PUNCT"))
        .map(|x| x["text"].as_str().unwrap())
        .collect();
    assert_eq!(en_unpaired, vec!["“"]);

    // Пробелы внутри скобок/кавычек и вокруг русского тире (без ложных срабатываний на EN и числах)
    let extra_paras = vec![
        "( привет ) и « мир ».".to_string(),
        "дом—мир и дом— мир и дом —мир.".to_string(),
        "—Привет! И числа 10—20 и (текст).".to_string(),
    ];
    let extra = svc.check_paragraphs(&extra_paras, "ru", &custom, &cancel, &|_, _| {}).unwrap();
    let extra_rules: Vec<(usize, &str, &str, &str)> = extra
        .iter()
        .filter(|x| matches!(x["ruleId"].as_str(), Some("OFFLINE_PUNCT_SPACE_INSIDE" | "OFFLINE_DASH_SPACING")))
        .map(|x| (
            x["para"].as_u64().unwrap() as usize,
            x["ruleId"].as_str().unwrap(),
            x["text"].as_str().unwrap(),
            x["replacements"][0].as_str().unwrap(),
        ))
        .collect();
    assert!(extra_rules.contains(&(0, "OFFLINE_PUNCT_SPACE_INSIDE", "( ", "(")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(0, "OFFLINE_PUNCT_SPACE_INSIDE", " )", ")")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(0, "OFFLINE_PUNCT_SPACE_INSIDE", "« ", "«")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(0, "OFFLINE_PUNCT_SPACE_INSIDE", " »", "»")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(1, "OFFLINE_DASH_SPACING", "—", " — ")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(1, "OFFLINE_DASH_SPACING", "—", " —")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(1, "OFFLINE_DASH_SPACING", "—", "— ")), "got {:?}", extra_rules);
    assert!(extra_rules.contains(&(2, "OFFLINE_DASH_SPACING", "—", "— ")), "got {:?}", extra_rules);
    assert_eq!(extra_rules.iter().filter(|x| x.0 == 2).count(), 1, "10—20 and (текст) must not trigger: {:?}", extra_rules);

    let en_dash = svc
        .check_paragraphs(&["Hello—world".to_string()], "en", &custom, &cancel, &|_, _| {})
        .unwrap();
    assert!(!en_dash.iter().any(|x| x["ruleId"] == json!("OFFLINE_DASH_SPACING")));
}
