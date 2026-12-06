// Compila src/lib/inline-core.ts com esbuild (IIFE ES2020) e atualiza
// <script id="performance-core-module"> em index.html.
// Antes de gravar, valida a sintaxe JS de TODOS os <script> inline de index.html.
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const START_TAG = '<script id="performance-core-module">';
const END_TAG = '</script>';

export async function compileInlineCore() {
  const result = await build({
    entryPoints: ['src/lib/inline-core.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    target: ['es2020'],
    platform: 'browser',
    charset: 'utf8',
    legalComments: 'none',
    banner: {
      js: '/* Gerado de src/lib/inline-core.ts (validation + sleep + recovery) via scripts/sync-core-inline.mjs */',
    },
  });
  const code = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').trimEnd();
  // Confirma sintaxe válida isoladamente.
  new vm.Script(code, { filename: 'performance-core-module.js' });
  return code;
}

export function verifyAllInlineScripts(html) {
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  let count = 0;
  while ((match = re.exec(html)) !== null) {
    const attrs = match[1];
    if (/\bsrc\s*=/.test(attrs)) continue;
    count += 1;
    const startLine = html.slice(0, match.index).split('\n').length;
    new vm.Script(match[2], { filename: `index.html:script#${count}@L${startLine}` });
  }
  return count;
}

async function main() {
  const html = readFileSync('index.html', 'utf8');
  const start = html.indexOf(START_TAG);
  if (start < 0) {
    throw new Error(`Marcador ${START_TAG} não encontrado em index.html.`);
  }
  const end = html.indexOf(END_TAG, start + START_TAG.length);
  if (end < 0) {
    throw new Error(`Fechamento ${END_TAG} não encontrado para ${START_TAG}.`);
  }

  const code = await compileInlineCore();
  const indented = code
    .split('\n')
    .map((line) => (line ? '    ' + line : ''))
    .join('\n');
  const nextHtml =
    html.slice(0, start) +
    START_TAG +
    '\n' +
    indented +
    '\n  ' +
    END_TAG +
    html.slice(end + END_TAG.length);

  const count = verifyAllInlineScripts(nextHtml);
  if (process.argv.includes('--check')) {
    if (nextHtml !== html) {
      console.error('index.html está desatualizado em relação a src/lib/inline-core.ts. Execute: node scripts/sync-core-inline.mjs');
      process.exit(1);
    }
    console.log(`OK: performance-core-module sincronizado (${count} scripts inline válidos).`);
    return;
  }

  writeFileSync('index.html', nextHtml, 'utf8');
  console.log(`OK: performance-core-module atualizado (${code.length} bytes; ${count} scripts inline validados).`);
}

import { pathToFileURL } from 'node:url';

// Só executa como CLI (permite importar compileInlineCore nos testes).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((err) => {
  console.error(err);
  process.exit(1);
});
