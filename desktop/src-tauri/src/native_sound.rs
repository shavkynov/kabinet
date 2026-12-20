//! Звук клавиш через системный аудиовывод (CoreAudio на macOS), в обход Web Audio окна.
//!
//! Зачем. Окно на macOS (WKWebView) усыпляет Web Audio при сворачивании и простое: контекст приходится
//! пересоздавать, и первые щелчки после паузы пропадают. Системный вывод из Rust окну не подчиняется.
//!
//! Как. Синтез звуков остаётся в окне: оно один раз рендерит варианты каждого звука в PCM и присылает сюда
//! (`set_bank`), а на каждое нажатие отправляет лёгкую команду «играй» (`play`). Если вывода нет или он
//! сломался, `init`/`play` возвращают ошибку, и окно остаётся на Web Audio.
//!
//! На других системах модуль не подключается к устройству: `init` возвращает «не поддерживается».

use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::Duration;

pub const KINDS: [&str; 4] = ["key", "space", "backspace", "enter"];
const MAX_VARIANTS: usize = 32;
const MAX_SAMPLES: usize = 48_000 * 2; // две секунды: звуки клавиш короче
/// Окно масштабирует PCM16 на 0.5 при рендере/загрузке (запас +6 дБ против клиппинга пиков),
/// а здесь уровень возвращается в 1:1 внутри f32-микшера.
const HEADROOM_GAIN: f32 = 2.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Variant {
    pub rate: u32,
    pub samples: Vec<i16>,
}

pub fn kind_index(kind: &str) -> Option<usize> {
    KINDS.iter().position(|k| *k == kind)
}

/// PCM 16 бит, little-endian, моно, в base64.
pub fn decode_variant(rate: u64, b64: &str) -> Result<Variant, String> {
    use base64::Engine;
    if !(8_000..=192_000).contains(&rate) {
        return Err(format!("Недопустимая частота: {}", rate));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.as_bytes())
        .map_err(|e| format!("Звук не разобран: {}", e))?;
    if bytes.is_empty() || bytes.len() % 2 != 0 || bytes.len() / 2 > MAX_SAMPLES {
        return Err("Недопустимая длина звука.".to_string());
    }
    let samples = bytes.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
    Ok(Variant { rate: rate as u32, samples })
}

pub struct Bank {
    kinds: [Vec<Variant>; 4],
    note_idx: usize,
}

impl Default for Bank {
    fn default() -> Self {
        Self {
            kinds: Default::default(),
            note_idx: 2,
        }
    }
}

impl Bank {
    pub fn set(&mut self, kind: usize, mut variants: Vec<Variant>) {
        variants.truncate(MAX_VARIANTS);
        self.kinds[kind] = variants;
        if kind == 0 {
            self.note_idx = 2;
        }
    }
    pub fn pick(&mut self, kind: usize, rnd: u64) -> Option<&Variant> {
        let list = &self.kinds[kind];
        if list.is_empty() {
            return None;
        }
        // Синтезированный банк клавиш: 6 нот пентатоники × 2 микро-вариации.
        // Повторяем плавный шаг _nextNote() из renderer/sounds.js.
        if kind == 0 && list.len() == 12 {
            const STEPS: [isize; 7] = [-2, -1, -1, 0, 1, 1, 2];
            let step = STEPS[(rnd % 7) as usize];
            let mut next = self.note_idx as isize + step;
            if next < 0 { next = -next; }
            if next >= 6 { next = 10 - next; }
            self.note_idx = next.clamp(0, 5) as usize;
            let take = ((rnd >> 3) & 1) as usize;
            return Some(&list[self.note_idx * 2 + take]);
        }
        Some(&list[(rnd % list.len() as u64) as usize])
    }
}

pub(crate) enum Msg {
    Bank(usize, Vec<Variant>),
    Play(usize, f32),
    Reopen,
}

#[derive(Default)]
pub struct NativeSound {
    tx: Mutex<Option<Sender<Msg>>>,
}

impl NativeSound {
    /// Открывает вывод. Повторный вызов при живом выводе ничего не делает.
    pub fn init(&self) -> Result<(), String> {
        let mut guard = self.tx.lock().map_err(|_| "Внутренняя ошибка звука.".to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let (tx, rx) = mpsc::channel::<Msg>();
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
        engine::spawn(rx, ready_tx);
        match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => { *guard = Some(tx); Ok(()) }
            Ok(Err(e)) => Err(e),
            Err(_) => Err("Системный вывод звука не ответил.".to_string()),
        }
    }

    pub fn set_bank(&self, kind: &str, variants: Vec<Variant>) -> Result<(), String> {
        let k = kind_index(kind).ok_or_else(|| format!("Неизвестный вид звука: {}", kind))?;
        self.send(Msg::Bank(k, variants))
    }

    pub fn play(&self, kind: &str, volume: f32) -> Result<(), String> {
        let k = kind_index(kind).ok_or_else(|| format!("Неизвестный вид звука: {}", kind))?;
        self.send(Msg::Play(k, volume.clamp(0.0, 1.0)))
    }

    pub fn reopen(&self) -> bool {
        self.send(Msg::Reopen).is_ok()
    }

    fn send(&self, msg: Msg) -> Result<(), String> {
        let mut guard = self.tx.lock().map_err(|_| "Внутренняя ошибка звука.".to_string())?;
        let Some(tx) = guard.as_ref() else { return Err("Системный звук не запущен.".to_string()) };
        if tx.send(msg).is_err() {
            *guard = None; // поток вывода завершился: окну надо вернуться к Web Audio
            return Err("Системный звук остановился.".to_string());
        }
        Ok(())
    }
}

fn xorshift(state: &mut u64) -> u64 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    x
}

#[cfg(target_os = "macos")]
mod engine {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    use rodio::{OutputStream, OutputStreamHandle, Source};
    use std::sync::mpsc::{Receiver, SyncSender};

    fn open() -> Result<(OutputStream, OutputStreamHandle), String> {
        OutputStream::try_default().map_err(|e| format!("Нет системного вывода звука: {}", e))
    }

    pub(super) fn spawn(rx: Receiver<Msg>, ready: SyncSender<Result<(), String>>) {
        std::thread::Builder::new()
            .name("kabinet-native-sound".into())
            .spawn(move || {
                // OutputStream нельзя передавать между потоками: он открывается и живёт только здесь.
                let mut out = match open() {
                    Ok(o) => { let _ = ready.send(Ok(())); Some(o) }
                    Err(e) => { let _ = ready.send(Err(e)); return; }
                };
                let mut bank = Bank::default();
                let mut rng: u64 = 0x9E37_79B9_7F4A_7C15 ^ std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1) | 1;
                while let Ok(msg) = rx.recv() {
                    match msg {
                        Msg::Bank(k, v) => bank.set(k, v),
                        Msg::Reopen => {
                            out = open().ok();
                        }
                        Msg::Play(k, volume) => {
                            let rnd = xorshift(&mut rng);
                            let Some(v) = bank.pick(k, rnd) else { continue };
                            if out.is_none() {
                                out = open().ok();
                            }
                            let Some((_, handle)) = &out else { continue };
                            let gain = volume * volume * HEADROOM_GAIN;
                            let src = SamplesBuffer::new(1, v.rate, v.samples.clone()).amplify(gain).convert_samples::<f32>();
                            if handle.play_raw(src).is_err() {
                                out = open().ok();
                                if let Some((_, h)) = &out {
                                    let retry = SamplesBuffer::new(1, v.rate, v.samples.clone()).amplify(gain).convert_samples::<f32>();
                                    if h.play_raw(retry).is_err() { out = None; }
                                }
                            }
                        }
                    }
                }
            })
            .ok();
    }
}

#[cfg(not(target_os = "macos"))]
mod engine {
    use super::*;
    use std::sync::mpsc::{Receiver, SyncSender};

    pub(super) fn spawn(_rx: Receiver<Msg>, ready: SyncSender<Result<(), String>>) {
        let _ = ready.send(Err("Системный звук поддерживается только на macOS.".to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    fn b64(samples: &[i16]) -> String {
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn decodes_pcm16_little_endian() {
        let v = decode_variant(44_100, &b64(&[0, 1, -1, i16::MAX, i16::MIN])).unwrap();
        assert_eq!(v, Variant { rate: 44_100, samples: vec![0, 1, -1, i16::MAX, i16::MIN] });
    }

    #[test]
    fn rejects_bad_input() {
        assert!(decode_variant(44_100, "это не base64!").is_err());
        assert!(decode_variant(44_100, "").is_err(), "пустой звук");
        assert!(decode_variant(44_100, &base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3])).is_err(), "нечётная длина");
        assert!(decode_variant(100, &b64(&[1])).is_err(), "частота вне диапазона");
        assert!(decode_variant(44_100, &b64(&vec![0i16; MAX_SAMPLES + 1])).is_err(), "слишком длинный");
    }

    #[test]
    fn bank_picks_within_variants_and_limits_count() {
        let mut bank = Bank::default();
        assert!(bank.pick(0, 7).is_none());
        let many: Vec<Variant> = (0..100).map(|i| Variant { rate: 44_100, samples: vec![i as i16] }).collect();
        bank.set(0, many);
        let mut seen = std::collections::HashSet::new();
        for r in 0..1000 { seen.insert(bank.pick(0, r).unwrap().samples[0]); }
        assert_eq!(seen.len(), MAX_VARIANTS);
        assert!(bank.pick(1, 3).is_none(), "другие виды не затронуты");
    }

    #[test]
    fn kinds_are_known() {
        assert_eq!(kind_index("key"), Some(0));
        assert_eq!(kind_index("enter"), Some(3));
        assert_eq!(kind_index("chime"), None);
    }

    #[test]
    fn without_output_everything_fails_cleanly_so_the_window_keeps_web_audio() {
        let s = NativeSound::default();
        assert!(s.play("key", 0.5).is_err(), "без init играть нельзя");
        assert!(s.set_bank("key", vec![]).is_err());
        #[cfg(not(target_os = "macos"))]
        assert!(s.init().is_err());
        assert!(s.play("нет такого", 0.5).is_err());
    }

    #[test]
    fn bank_picks_pentatonic_step_for_12_key_variants() {
        let mut bank = Bank::default();
        let vars: Vec<Variant> = (0..12).map(|i| Variant { rate: 44_100, samples: vec![i as i16] }).collect();
        bank.set(0, vars);
        let mut prev_note: Option<isize> = None;
        let mut seen_notes = std::collections::HashSet::new();
        for r in 0..80u64 {
            let v = bank.pick(0, r.wrapping_mul(2654435761)).unwrap().samples[0];
            let note = (v / 2) as isize;
            assert!((0..6).contains(&note));
            if let Some(p) = prev_note {
                assert!((note - p).abs() <= 2, "шаг по пентатонике не должен превышать 2 ступеней: {} -> {}", p, note);
            }
            seen_notes.insert(note);
            prev_note = Some(note);
        }
        assert!(seen_notes.len() >= 4, "должны звучать разные ноты гаммы");
    }

    #[test]
    fn xorshift_changes_state_and_never_sticks_at_zero() {
        let mut s = 1u64;
        let a = xorshift(&mut s);
        let b = xorshift(&mut s);
        assert_ne!(a, b);
        assert_ne!(s, 0);
    }
}
