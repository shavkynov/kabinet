'use strict';

// Карта кода: разделы и функции с номерами строк. Нужна, чтобы не читать большие файлы целиком.
// npm run map            всё
// npm run map -- app     только файлы, в имени которых есть "app"

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const filter = process.argv[2];

function listDir(rel, { recursive = false, exts = ['.js'], skip = () => false } = {}) {
  const base = path.join(root, rel);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const ent of fs.readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const sub = rel === '.' ? ent.name : `${rel}/${ent.name}`;
    if (ent.isDirectory()) {
      if (recursive) out.push(...listDir(sub, { recursive, exts, skip }));
    } else if (exts.some((e) => ent.name.endsWith(e)) && !skip(sub, ent.name)) {
      out.push(sub);
    }
  }
  return out;
}

const files = [
  ...listDir('src', { recursive: true, exts: ['.js'] }),
  ...listDir('renderer', { exts: ['.js'], skip: (_p, n) => n === 'app.gen.js' }),
  ...listDir('renderer/app', { exts: ['.js'] }),
  'renderer/style.css', 'renderer/index.html',
  ...listDir('desktop', { exts: ['.js', '.cjs'] }),
  ...listDir('desktop/core/src', { exts: ['.rs'], skip: (_p, n) => n.endsWith('_tests.rs') }),
  ...listDir('desktop/src-tauri/src', { exts: ['.rs'], skip: (_p, n) => n.endsWith('_tests.rs') }),
  ...listDir('mobile', { exts: ['.js'] }),
  ...listDir('mobile/shim', { exts: ['.js'] }),
].filter((f) => !filter || f.includes(filter));

for (const f of files) {
  const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
  console.log(`\n== ${f} (${lines.length} строк)`);
  lines.forEach((line, i) => {
    let m;
    if ((m = line.match(/^\/\/ -{3,} (.+?) -{3,}/)) || (m = line.match(/^\/\* -{3,} (.+?) -{3,} \*\//))) console.log(`${i + 1}: ## ${m[1]}`);
    else if (f.endsWith('.rs') && (m = line.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)/))) console.log(`${i + 1}:   ${m[1]}`);
    else if (!f.endsWith('.rs') && (m = line.match(/^(?:export )?(?:async )?function ([A-Za-z0-9_]+)/))) console.log(`${i + 1}:   ${m[1]}`);
    else if ((m = line.match(/^handle\('([^']+)'/))) console.log(`${i + 1}:   ipc ${m[1]}`);
    else if (f.endsWith('.html') && (m = line.match(/<(?:div|aside|section|dialog)[^>]*\bid="([^"]+)"/))) console.log(`${i + 1}:   #${m[1]}`);
  });
}
