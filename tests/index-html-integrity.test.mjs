import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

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
