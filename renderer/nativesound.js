// Звук клавиш через системный вывод (Rust) на настольных ОС (macOS, Windows, Linux).
// WebView может усыплять Web Audio, поэтому щелчки заранее рендерятся здесь (те же профили, что и в sounds.js)
// и отправляются в Rust как PCM16. При любой ошибке звук возвращается на Web Audio.

const KINDS = ['key', 'space', 'backspace', 'enter'];
const KEY_NOTES = [110.0, 130.81, 146.83, 164.81, 196.0, 220.0]; // та же пентатоника, что в sounds.js
const KEY_VARIANTS = KEY_NOTES.length * 2; // 6 нот × 2 микро-вариации = 12
const OTHER_VARIANTS = 6;
const HEADROOM = 0.5; // запас +6 дБ в PCM16 (в Rust компенсируется * 2.0)
const RATE = 44100;
const SECONDS = 0.6;

export function isMac(nav = typeof navigator !== 'undefined' ? navigator : null) {
  return !!nav && /Mac/i.test(String(nav.platform || nav.userAgent || '')) && !/iPhone|iPad|Android/i.test(String(nav.userAgent || ''));
}

export function isDesktopPlatform(api, nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (api && ['darwin', 'win32', 'linux'].includes(api.platform)) return true;
  if (api && api.platform === 'android') return false;
  const ua = String((nav && (nav.userAgent || nav.platform)) || '');
  return !/Android|iPhone|iPad/i.test(ua) && isMac(nav);
}

/** Float32 [-1..1] -> base64 PCM16 little-endian. */
export function pcm16Base64(data) {
  const bytes = new Uint8Array(data.length * 2);
  const dv = new DataView(bytes.buffer);
  for (let i = 0; i < data.length; i++) {
    const v = Math.max(-1, Math.min(1, data[i]));
    dv.setInt16(i * 2, Math.round(v * 32767), true);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function scaleSamples(data, factor) {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] * factor;
  return out;
}

/** Какие записи пользователя идут в банк: null — синтез. */
export function pickUserBuffers(list, sel) {
  if (!list || !list.length || !sel || sel === 'default') return null;
  const items = sel === '*' ? list : list.filter((x) => x.file === sel);
  return items.length ? items.slice(0, 32) : null;
}

export function createNativeSound(sounds, api) {
  const ok = isDesktopPlatform(api) && api && typeof api.soundNativeInit === 'function' && typeof OfflineAudioContext !== 'undefined';
  let ready = false;
  let dead = !ok;
  let timer = 0;
  let gen = 0;
  let started = false;
  let deviceHooked = false;
  const have = new Set();

  function hookDeviceChange() {
    if (deviceHooked || !ok || typeof api.soundNativeReset !== 'function') return;
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (!md || typeof md.addEventListener !== 'function') return;
    deviceHooked = true;
    md.addEventListener('devicechange', () => {
      if (dead || !started) return;
      Promise.resolve(api.soundNativeReset()).catch(() => {});
    });
  }

  async function renderSynth(kind) {
    const name = sounds.profile;
    const fn = sounds[`_${kind}_${name}`] || sounds[`_${kind}_typewriter`] || sounds._key_typewriter;
    const count = kind === 'key' ? KEY_VARIANTS : OTHER_VARIANTS;
    const out = [];
    for (let i = 0; i < count; i++) {
      const oc = new OfflineAudioContext(1, Math.round(RATE * SECONDS), RATE);
      const master = oc.createGain();
      master.gain.value = HEADROOM;
      master.connect(oc.destination);
      const noise = oc.createBuffer(1, RATE, RATE);
      const d = noise.getChannelData(0);
      for (let k = 0; k < RATE; k++) d[k] = Math.random() * 2 - 1;
      const fake = Object.create(sounds);
      fake.ctx = oc;
      fake.master = master;
      fake.noise = noise;
      if (kind === 'key') {
        const note = KEY_NOTES[Math.floor(i / 2)];
        fake._nextNote = () => note;
      }
      fn.call(fake, 0.002);
      const buf = await oc.startRendering();
      out.push([buf.sampleRate, pcm16Base64(buf.getChannelData(0))]);
    }
    return out;
  }

  async function build() {
    const my = ++gen;
    for (const kind of KINDS) {
      const user = pickUserBuffers(sounds.keyBuf[kind], sounds.keySel[kind]);
      const variants = user
        ? user.map((x) => [x.buffer.sampleRate, pcm16Base64(scaleSamples(x.buffer.getChannelData(0), HEADROOM))])
        : await renderSynth(kind);
      if (my !== gen || dead) return;
      const r = await api.soundNativeBank(kind, variants);
      if (r && r.ok === false) throw new Error(r.error || 'bank');
      have.add(kind);
    }
  }

  async function start() {
    if (dead || started) return;
    started = true;
    hookDeviceChange();
    try {
      const r = await api.soundNativeInit();
      if (!r || r.ok === false) throw new Error((r && r.error) || 'init');
      await build();
      ready = !dead;
    } catch {
      dead = true; ready = false;
    }
  }

  return {
    /** Запустить (лениво, при первом включении звука). */
    start,
    /** Профиль или записи изменились — пересобрать банк. */
    dirty() {
      if (dead || !started) return;
      clearTimeout(timer);
      timer = setTimeout(() => { build().catch(() => { dead = true; ready = false; }); }, 400);
    },
    /** true, если звук ушёл в Rust. */
    play(kind, volume) {
      if (dead) return false;
      if (!started) { start(); return false; }
      if (!ready || !have.has(kind)) return false;
      try {
        Promise.resolve(api.soundNativePlay(kind, volume)).then((r) => {
          if (r && r.ok === false) { dead = true; ready = false; }
        }, () => { dead = true; ready = false; });
      } catch { dead = true; ready = false; return false; }
      return true;
    },
    get active() { return ready && !dead; },
  };
}
