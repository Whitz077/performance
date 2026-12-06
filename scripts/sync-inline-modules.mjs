#!/usr/bin/env node
/* Injeta os módulos-fonte no index.html único.
   Uso: node scripts/sync-inline-modules.mjs [--check]
   --check não grava: falha se o HTML estiver fora de sincronia. */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const htmlPath = root + 'index.html';
const modules = [
  { id: 'loop-integrity-module', file: 'src/modules/integrity.js' },
  { id: 'loop-ble-guard-module', file: 'src/modules/ble-guard.js' },
  { id: 'loop-football-module', file: 'src/modules/football-load.js' },
  { id: 'performance-core-module', file: 'src/modules/performance-core.js' }
];
const check = process.argv.includes('--check');
let html = readFileSync(htmlPath, 'utf8');
const original = html;
const missing = [];

function readModule(file) {
  return readFileSync(root + file, 'utf8').replace(/\s+$/, '');
}

function scriptBlock(id, code) {
  return `<script id="${id}">\n${code}\n</script>`;
}

function replaceInline(id, code, beforeMarker) {
  const pattern = new RegExp(`<script id="${id}">[\\s\\S]*?<\\/script>`);
  if (pattern.test(html)) {
    html = html.replace(pattern, () => scriptBlock(id, code));
    return;
  }
  if (!beforeMarker || html.indexOf(beforeMarker) < 0) {
    missing.push(id + ' (marcador não encontrado)');
    return;
  }
  html = html.replace(beforeMarker, () => scriptBlock(id, code) + '\n' + beforeMarker);
}

// Migração única do bloco original (configuração + Sono + Recuperação).
const legacyStart = html.indexOf('<script>\n    // Public browser key only.');
if (legacyStart >= 0 && html.indexOf('id="performance-core-module"') < 0) {
  const legacyEnd = html.indexOf('</script>', legacyStart);
  const legacyInner = html.slice(legacyStart + '<script>'.length, legacyEnd);
  const cut = legacyInner.indexOf('    window.PerformanceSleep = (function () {');
  if (cut < 0) throw new Error('PerformanceSleep não encontrado no bloco legado.');
  const config = legacyInner.slice(0, cut);
  const block = scriptBlock('loop-integrity-module', readModule('src/modules/integrity.js')) + '\n' +
    `<script>${config}</script>\n` +
    scriptBlock('performance-core-module', readModule('src/modules/performance-core.js'));
  html = html.slice(0, legacyStart) + block + html.slice(legacyEnd + '</script>'.length);
}

const anchor = html.indexOf('<script id="loop-integrity-module">') >= 0
  ? '<script id="loop-integrity-module">'
  : '<script>\n    // Public browser key only.';
for (const mod of modules) replaceInline(mod.id, readModule(mod.file), anchor);

if (missing.length) {
  console.error('Módulos sem ponto de injeção: ' + missing.join(', '));
  process.exit(1);
}
if (check) {
  if (html !== original) {
    console.error('index.html está fora de sincronia com src/modules. Rode: npm run sync:modules');
    process.exit(1);
  }
  console.log('Módulos inline sincronizados.');
  process.exit(0);
}
if (html !== original) {
  writeFileSync(htmlPath, html);
  console.log('index.html atualizado com ' + modules.length + ' módulos.');
} else {
  console.log('index.html já estava sincronizado.');
}
