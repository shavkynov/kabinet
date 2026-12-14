'use strict';

// Быстрая проверка проекта одной командой: npm run check
// Синтаксис всех файлов, совпадение id в разметке и коде, повторные функции, тесты.

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
require('./concat').buildApp();
let failed = 0;
const fail = (msg) => { failed += 1; console.error(`✗ ${msg}`); };

function walkFiles(dir, { recursive = true, exts = ['.js', '.cjs'] } = {}) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (recursive) out.push(...walkFiles(p, { recursive, exts }));
    } else if (exts.some((e) => ent.name.endsWith(e))) {
      out.push(p);
    }
  }
  return out;
}

function syntax(file, asModule) {
  let target = file;
  if (asModule) {
    target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kab-')), `${path.basename(file, path.extname(file))}.mjs`);
    fs.copyFileSync(file, target);
  }
  const r = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
  if (r.status !== 0) fail(`синтаксис ${path.relative(root, file)}\n${r.stderr}`);
}

for (const p of walkFiles(path.join(root, 'src'))) syntax(p, false);
for (const p of walkFiles(path.join(root, 'scripts'), { recursive: false })) syntax(p, false);
for (const p of walkFiles(path.join(root, 'desktop'), { recursive: false })) syntax(p, false);
for (const p of [...walkFiles(path.join(root, 'mobile'), { recursive: false }), ...walkFiles(path.join(root, 'mobile', 'shim'))]) {
  const code = fs.readFileSync(p, 'utf8');
  syntax(p, /^\s*(?:import|export)\b/m.test(code));
}
const rdir = path.join(root, 'renderer');
const modules = fs.readdirSync(rdir).filter((f) => f.endsWith('.js'));
for (const f of modules) syntax(path.join(rdir, f), true);

// id в коде должны быть в index.html и не повторяться
const html = fs.readFileSync(path.join(rdir, 'index.html'), 'utf8');
const ids = new Set();
for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
  if (ids.has(m[1])) fail(`renderer/index.html: повторяющийся id="#${m[1]}"`);
  ids.add(m[1]);
}
const mdir = path.join(root, 'mobile');
const appDir = path.join(rdir, 'app');
const appParts = fs.readdirSync(appDir).filter((f) => f.endsWith('.js')).sort();
const idFiles = [
  ...modules.filter((f) => f !== 'app.gen.js').map((f) => path.join(rdir, f)),
  ...appParts.map((f) => path.join(appDir, f)),
  ...fs.readdirSync(mdir).filter((f) => f.endsWith('.js')).map((f) => path.join(mdir, f)),
];
for (const file of idFiles) {
  const code = fs.readFileSync(file, 'utf8');
  const used = new Set([...code.matchAll(/(?:\$|querySelector|getElementById)\(\s*['"]#([A-Za-z][\w-]*)['"]\s*\)/g)].map((m) => m[1]));
  for (const id of used) if (!ids.has(id)) fail(`${path.relative(root, file)}: в index.html нет #${id}`);
}

// каждый api.метод(), который зовёт окно, реально определён на window.kabinet в desktop/bridge.src.js
const bridgePath = path.join(root, 'desktop', 'bridge.src.js');
const bridgeCtx = {
  require: Module.createRequire(bridgePath),
  window: { addEventListener: () => {} },
  document: { addEventListener: () => {}, documentElement: { getAttribute: () => 'false' } },
  navigator: { platform: 'MacIntel' },
  CustomEvent: class {},
  console, setTimeout, clearTimeout, Uint8Array, atob: () => '',
};
vm.runInNewContext(fs.readFileSync(bridgePath, 'utf8'), bridgeCtx, { filename: bridgePath });
const bridgeMethods = new Set(Object.keys(bridgeCtx.window.kabinet || {}));
for (const f of modules) {
  if (f === 'app.gen.js') continue;
  const code = fs.readFileSync(path.join(rdir, f), 'utf8');
  for (const m of code.matchAll(/\bapi\.([A-Za-z0-9_]+)\(/g)) if (!bridgeMethods.has(m[1])) fail(`${f}: в bridge.src.js нет api.${m[1]}`);
}
for (const f of appParts) {
  const code = fs.readFileSync(path.join(appDir, f), 'utf8');
  for (const m of code.matchAll(/\bapi\.([A-Za-z0-9_]+)\(/g)) if (!bridgeMethods.has(m[1])) fail(`renderer/app/${f}: в bridge.src.js нет api.${m[1]}`);
}

// структура renderer/app/: уникальные префиксы NN-, последний файл 99-boot.js
const seenPrefixes = new Map();
for (const f of appParts) {
  if (!/^\d\d-.+\.js$/.test(f)) fail(`renderer/app/${f}: имя должно начинаться с двузначного префикса NN-`);
  const p = f.slice(0, 2);
  seenPrefixes.set(p, [...(seenPrefixes.get(p) || []), f]);
}
for (const [p, list] of seenPrefixes) if (list.length > 1) fail(`renderer/app: дублирующийся префикс ${p}: ${list.join(', ')}`);
if (appParts.at(-1) !== '99-boot.js') fail(`renderer/app: последним файлом должен быть 99-boot.js (сейчас ${appParts.at(-1) || '?'})`);

// одинаковые функции верхнего уровня в app.js: вторая молча затирает первую
const app = fs.readFileSync(path.join(rdir, 'app.gen.js'), 'utf8');
const seen = new Map();
for (const m of app.matchAll(/^(?:async )?function ([A-Za-z0-9_]+)/gm)) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
for (const [name, n] of seen) if (n > 1) fail(`app: функция ${name} объявлена ${n} раза (части renderer/app/)`);

// версия должна совпадать во всех манифестах и lock-файлах (пакеты, Tauri, Rust и Android)
const rootVer = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const rootLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const mobLock = JSON.parse(fs.readFileSync(path.join(root, 'mobile', 'package-lock.json'), 'utf8'));
const cargoLock = fs.readFileSync(path.join(root, 'desktop', 'Cargo.lock'), 'utf8');
const lockPkg = (name) => (new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${name}"\\r?\\nversion = "([^"]+)"`).exec(cargoLock) || [])[1];
const verChecks = [
  ['package-lock.json (version)', rootLock.version],
  ['package-lock.json (packages[""])', rootLock.packages && rootLock.packages[''] && rootLock.packages[''].version],
  ['mobile/package.json', JSON.parse(fs.readFileSync(path.join(root, 'mobile', 'package.json'), 'utf8')).version],
  ['mobile/package-lock.json (version)', mobLock.version],
  ['mobile/package-lock.json (packages[""])', mobLock.packages && mobLock.packages[''] && mobLock.packages[''].version],
  ['desktop/src-tauri/tauri.conf.json', JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8')).version],
  ['desktop/core/Cargo.toml', (/^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(root, 'desktop', 'core', 'Cargo.toml'), 'utf8')) || [])[1]],
  ['desktop/src-tauri/Cargo.toml', (/^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(root, 'desktop', 'src-tauri', 'Cargo.toml'), 'utf8')) || [])[1]],
  ['desktop/Cargo.lock (kabinet-core)', lockPkg('kabinet-core')],
  ['desktop/Cargo.lock (kabinet-tauri)', lockPkg('kabinet-tauri')],
];
for (const [rel, ver] of verChecks) {
  if (ver !== rootVer) fail(`версия в ${rel} (${ver || '?'}) не совпадает с package.json (${rootVer})`);
}

const tests = fs.readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.js')).map((f) => path.join(root, 'test', f));
const t = spawnSync(process.execPath, ['--test', ...tests], { encoding: 'utf8' });
const pass = /(?:#|ℹ) pass (\d+)/.exec(t.stdout);
const bad = /(?:#|ℹ) fail (\d+)/.exec(t.stdout);
if (t.status !== 0 || (bad && bad[1] !== '0')) fail(`тесты не прошли\n${t.stdout.split('\n').filter((l) => /not ok|Error/.test(l)).join('\n')}`);
else console.log(`тесты: ${pass ? pass[1] : '?'} пройдено`);

if (failed) {
  console.error(`\nПроблем: ${failed}`);
  process.exit(1);
}
console.log('✓ всё в порядке');
