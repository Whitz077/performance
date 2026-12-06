#!/usr/bin/env node
/* ============================================================================
   Gerador oficial dos módulos inline do index.html.

   Fonte única de verdade: src/modules/*
     • src/modules/ble-guard.ts        → TypeScript (compilado com esbuild)
     • src/modules/integrity.js        → JavaScript
     • src/modules/performance-core.js → JavaScript
     • src/modules/football-load.js   → JavaScript

   O resultado é injetado no index.html como <script id="...">. O mesmo
   artefato injetado é o que os testes carregam (tests/module-loader.mjs),
   garantindo que o código testado é EXATAMENTE o código publicado.

   Uso:
     node scripts/sync-inline-modules.mjs           # grava
     node scripts/sync-inline-modules.mjs --check   # falha se estiver fora de sincronia
   ============================================================================ */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const htmlPath = root + 'index.html';

/* Ordem importa: integridade antes do núcleo (o núcleo usa LoopIntegrity). */
const MODULES = [
  { id: 'loop-integrity-module', file: 'src/modules/integrity.js' },
  { id: 'loop-ble-guard-module', file: 'src/modules/ble-guard.ts' },
  { id: 'loop-football-module', file: 'src/modules/football-load.js' },
  { id: 'performance-core-module', file: 'src/modules/performance-core.js' }
];

const check = process.argv.includes('--check');

async function compileModule(file) {
  const source = readFileSync(root + file, 'utf8');
  if (!file.endsWith('.ts')) return source.replace(/\s+$/, '');
  const result = await build({
    stdin: {
      contents: source,
      sourcefile: file,
      loader: 'ts',
      resolveDir: root
    },
    bundle: false,
    write: false,
    format: 'iife',
    target: ['es2020'],
    charset: 'utf8',
    legalComments: 'none',
    banner: { js: `/* Gerado de ${file} por scripts/sync-inline-modules.mjs */` }
  });
  return result.outputFiles[0].text.replace(/\s+$/, '').replace(/<\/script/gi, '<\\/script');
}

function scriptBlock(id, code) {
  return `<script id="${id}">\n${code}\n</script>`;
}

function replaceInline(html, id, code, anchor) {
  const pattern = new RegExp(`<script id="${id}">[\\s\\S]*?<\\/script>`);
  if (pattern.test(html)) return html.replace(pattern, () => scriptBlock(id, code));
  if (!anchor || html.indexOf(anchor) < 0) {
    throw new Error(`Módulo ${id}: ponto de injeção não encontrado.`);
  }
  return html.replace(anchor, () => scriptBlock(id, code) + '\n' + anchor);
}

async function main() {
  let html = readFileSync(htmlPath, 'utf8');
  const original = html;

  // 1) Remove qualquer versão anterior dos módulos inline.
  for (const mod of MODULES) {
    const pattern = new RegExp(`<script id="${mod.id}">[\\s\\S]*?<\\/script>\\n?`, 'g');
    html = html.replace(pattern, '');
  }

  // 2) Migração única do bloco legado: a configuração do Supabase fica no
  //    próprio script e o núcleo antigo (PerformanceSleep/PerformanceRecovery)
  //    sai de lá, porque agora vem de src/modules/performance-core.js.
  const legacyStart = html.indexOf('<script>\n    // Public browser key only.');
  if (legacyStart >= 0) {
    const legacyEnd = html.indexOf('</script>', legacyStart);
    if (legacyEnd > legacyStart) {
      const legacyInner = html.slice(legacyStart + '<script>'.length, legacyEnd);
      const cut = legacyInner.indexOf('    window.PerformanceSleep = (function () {');
      if (cut >= 0) {
        const config = legacyInner.slice(0, cut);
        html = html.slice(0, legacyStart) + `<script>${config}</script>` + html.slice(legacyEnd + '</script>'.length);
      }
    }
  }

  // 3) Insere os módulos na ordem de dependência, imediatamente antes do
  //    bloco de configuração (que é o início do código da aplicação).
  const anchor = '<script>\n    // Public browser key only.';
  const anchorAt = html.indexOf(anchor);
  if (anchorAt < 0) {
    throw new Error('Âncora de injeção não encontrada (bloco de configuração do Supabase).');
  }
  const blocks = [];
  for (const mod of MODULES) {
    blocks.push(scriptBlock(mod.id, await compileModule(mod.file)));
  }
  html = html.slice(0, anchorAt) + blocks.join('\n') + '\n' + html.slice(anchorAt);

  if (check) {
    if (html !== original) {
      console.error('index.html está fora de sincronia com src/modules. Rode: npm run sync:modules');
      process.exit(1);
    }
    console.log('Módulos inline sincronizados com src/modules (' + MODULES.length + ' módulos).');
    return;
  }
  if (html !== original) {
    writeFileSync(htmlPath, html);
    console.log('index.html atualizado com ' + MODULES.length + ' módulos.');
  } else {
    console.log('index.html já estava sincronizado.');
  }
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
