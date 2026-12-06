import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { compileInlineCore } from '../scripts/sync-core-inline.mjs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('index.html: todas as tags <script> estão balanceadas e sem erro de sintaxe', () => {
  const opens = (html.match(/<script\b[^>]*>/gi) || []).length;
  const closes = (html.match(/<\/script>/gi) || []).length;
  assert.equal(opens, closes, `Tags <script> desbalanceadas: ${opens} aberturas vs ${closes} fechamentos`);

  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  let inlineCount = 0;
  let externalCount = 0;
  while ((match = re.exec(html)) !== null) {
    const attrs = match[1];
    if (/\bsrc\s*=/.test(attrs)) {
      externalCount += 1;
      continue;
    }
    inlineCount += 1;
    const startLine = html.slice(0, match.index).split('\n').length;
    assert.doesNotThrow(() => {
      new vm.Script(match[2], { filename: `index.html:script#${inlineCount}@L${startLine}` });
    }, `Erro de sintaxe no script inline #${inlineCount} (linha ${startLine})`);
  }
  assert.ok(inlineCount >= 10, `Esperava ao menos 10 scripts inline, encontrou ${inlineCount}`);
  assert.ok(externalCount >= 3, `Esperava ao menos 3 scripts externos (Tailwind, Supabase, App.tsx), encontrou ${externalCount}`);
});

test('index.html: contém todos os módulos críticos de boot e domínio', () => {
  const required = [
    'window.PERFORMANCE_ELITE_SUPABASE',
    '<script id="performance-core-module">',
    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
    'window.PerfData = (function ()',
    'BOOTSTRAP DA APLICAÇÃO',
    'window.LoopBLE = window.LoopBLE ||',
    'window.LoopEffort = (function ()',
    'window.LoopActivities = {',
    'window.LoopSport = {',
    '<script id="loop-strain-module">',
    '<script id="loop-my-dashboard">',
    '<script type="module" src="/src/App.tsx">',
  ];
  for (const token of required) {
    assert.ok(html.includes(token), `Trecho obrigatório ausente em index.html: ${token}`);
  }
});

test('index.html: performance-core-module expõe PerformanceSleep e PerformanceRecovery e passa selfTest', () => {
  const match = html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/);
  assert.ok(match, 'script#performance-core-module não encontrado');

  const win = {};
  const ctx = vm.createContext({ window: win, globalThis: win, console });
  vm.runInContext(match[1], ctx);

  const sleep = win.PerformanceSleep;
  const recovery = win.PerformanceRecovery;
  assert.ok(sleep && typeof sleep.calculate === 'function' && typeof sleep.explain === 'function' && typeof sleep.number === 'function');
  assert.ok(recovery && typeof recovery.calculate === 'function' && typeof recovery.explain === 'function' && typeof recovery.zoneOf === 'function');
  assert.equal(typeof recovery.fromZ, 'function', 'alias fromZ preservado');
  assert.equal(sleep.VERSION, 'sleep@2');
  assert.equal(recovery.VERSION, 'recovery@2');

  const sleepChecks = sleep.selfTest();
  assert.ok(sleepChecks.length >= 15);
  for (const r of sleepChecks) {
    assert.equal(r.passed, true, `PerformanceSleep.selfTest falhou: ${r.test} (esperado=${r.expected}, obtido=${r.actual})`);
  }

  const recoveryChecks = recovery.selfTest();
  assert.ok(recoveryChecks.length >= 7);
  for (const r of recoveryChecks) {
    assert.equal(r.passed, true, `PerformanceRecovery.selfTest falhou: ${r.test}`);
  }
});

test('index.html: window.PerfData inicializa sem erro e emite evento auth quando deslogado', async () => {
  const coreMatch = html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/);
  const perfStart = html.indexOf('window.PerfData = (function ()');
  const perfScriptOpen = html.lastIndexOf('<script>', perfStart) + '<script>'.length;
  const perfScriptClose = html.indexOf('</script>', perfStart);
  assert.ok(coreMatch && perfStart > 0 && perfScriptClose > perfStart);

  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const win = {
    PERFORMANCE_ELITE_SUPABASE: { url: 'https://example.supabase.co', publishableKey: 'pk_test' },
    supabase: {
      createClient: () => ({
        auth: {
          getSession: async () => ({ data: { session: null }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        },
      }),
    },
    addEventListener: () => {},
    setTimeout,
  };
  const ctx = vm.createContext({
    window: win,
    globalThis: win,
    localStorage,
    location: { href: 'https://example.test/index.html' },
    URL,
    console,
    crypto: globalThis.crypto,
  });
  vm.runInContext(coreMatch[1], ctx);
  // Em browsers, propriedades de window também ficam visíveis como globais.
  ctx.PerformanceSleep = win.PerformanceSleep;
  ctx.PerformanceRecovery = win.PerformanceRecovery;
  vm.runInContext(html.slice(perfScriptOpen, perfScriptClose), ctx);

  assert.ok(win.PerfData && typeof win.PerfData.init === 'function');
  const authEvents = [];
  win.PerfData.on('auth', (ev) => authEvents.push(ev));
  await win.PerfData.init();
  assert.equal(win.PerfData.isReady, true);
  assert.equal(authEvents.length, 1);
  assert.equal(authEvents[0].user, null);
  assert.equal(authEvents[0].mode, 'cloud');
});

test('núcleo inline: geração determinística e sincronizada com src/lib (o bundle publicado = compilação das fontes)', async () => {
  const a = await compileInlineCore();
  const b = await compileInlineCore();
  assert.equal(a, b, 'a compilação não é determinística');
  const embedded = html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/)[1];
  const normalizado = embedded.split('\n').map((l) => l.replace(/^ {4}/, '')).join('\n').trim();
  assert.equal(normalizado, a.trim(), 'index.html desatualizado: execute node scripts/sync-core-inline.mjs');
  assert.doesNotThrow(() => execFileSync(process.execPath, ['scripts/sync-core-inline.mjs', '--check'], { cwd: new URL('..', import.meta.url).pathname, stdio: 'pipe' }));
});

test('fonte única da verdade: nenhuma implementação paralela de Sono, Recuperação, CRC, framing ou ACK fora do bundle gerado', () => {
  const fora = html.replace(/<script id="performance-core-module">[\s\S]*?<\/script>/, '');
  assert.doesNotMatch(fora, /window\.PerformanceSleep\s*=/);
  assert.doesNotMatch(fora, /window\.PerformanceRecovery\s*=/);
  assert.doesNotMatch(fora, /function crc16\s*\(/, 'CRC duplicado fora do protocolo oficial');
  assert.doesNotMatch(fora, /function isValidFrame\s*\(/, 'validação de frame duplicada');
  assert.doesNotMatch(fora, /\?\s*0x1021\s*:\s*0|\^\s*0x1021/, 'implementação de CRC (polinômio 0x1021) fora do protocolo oficial');
  assert.doesNotMatch(fora, /measurementAckWaiter|beginMeasurementAckWait/, 'waiter de ACK paralelo à fila oficial');
  assert.match(fora, /var Protocol = window\.LoopBLEProtocol;/);
  assert.match(fora, /var crc16 = Protocol\.crc16;/);
  assert.match(fora, /new Protocol\.CommandQueue\(/);
  // Dentro do bundle há exatamente uma definição de cada.
  const core = html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/)[1];
  assert.equal((core.match(/function crc16\s*\(/g) || []).length, 1);
  assert.equal((core.match(/function isValidFrame\s*\(/g) || []).length, 1);
  assert.equal((core.match(/\bFrameParser\s*=\s*class\b|class FrameParser\b/g) || []).length, 1);
  assert.equal((core.match(/\bCommandQueue\s*=\s*class\b|class CommandQueue\b/g) || []).length, 1);
});

test('identificação BLE em produção coincide com a do protocolo oficial (serviço e características)', () => {
  const win = {};
  vm.runInContext(html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/)[1], vm.createContext({ window: win, console, setTimeout, clearTimeout }));
  const ids = win.LoopBLEProtocol.BLE_IDS;
  assert.equal(ids.service, 'be940000-7333-be46-b7ae-689e71722bd5');
  assert.equal(ids.commandCharacteristic, 'be940001-7333-be46-b7ae-689e71722bd5');
  assert.equal(ids.dataCharacteristic, 'be940003-7333-be46-b7ae-689e71722bd5');
  for (const uuid of [ids.service, ids.commandCharacteristic, ids.dataCharacteristic]) assert.ok(html.includes(uuid), 'UUID ausente em index.html: ' + uuid);
});

test('Pausar/Continuar: comando BLE NÃO confirmado → botões permanecem desativados, sem handler e com aviso visível', () => {
  assert.match(html, /<button id="btn-sport-pause" type="button" disabled /);
  assert.match(html, /<button id="btn-sport-resume" type="button" disabled /);
  assert.match(html, /Pausar e continuar estão desativados por falta de validação física\./);
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  assert.doesNotMatch(scripts, /btn-sport-pause|btn-sport-resume/, 'um handler foi ligado a um comando BLE não confirmado');
});

test('ordem de carga: o núcleo (Sono, Recuperação, protocolo BLE) é definido ANTES de qualquer script que o consuma', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((m) => ({ attrs: m[1], body: m[2] }));
  const core = scripts.findIndex((s) => /id="performance-core-module"/.test(s.attrs));
  assert.ok(core >= 0);
  const consumers = scripts.map((s, i) => ({ i, uses: /window\.LoopBLEProtocol|PerformanceSleep\.|PerformanceRecovery\./.test(s.body) && i !== core })).filter((x) => x.uses);
  assert.ok(consumers.length >= 3, 'consumidores esperados: PerfData, bootstrap, BLE');
  for (const c of consumers) assert.ok(core < c.i, 'script #' + c.i + ' consome o núcleo antes de ele ser definido');
  const supabase = scripts.findIndex((s) => /supabase-js/.test(s.attrs));
  const perf = scripts.findIndex((s) => s.body.includes('window.PerfData = (function'));
  assert.ok(supabase >= 0 && supabase < perf, 'supabase-js deve carregar antes de PerfData');
  const boot = scripts.findIndex((s) => s.body.includes('BOOTSTRAP DA APLICAÇÃO'));
  assert.ok(perf >= 0 && perf < boot, 'PerfData deve existir antes do bootstrap (que chama PerfData.init)');
});
