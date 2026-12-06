/* Carregador comum para testar o código que roda no index.html.
   Os dados usados nos testes são SINTÉTICOS. Nenhum resultado aqui valida o
   hardware ou a precisão fisiológica dos algoritmos.

   IMPORTANTE: os módulos são extraídos do PRÓDUTO (index.html), não dos
   arquivos-fonte. Assim o código testado é exatamente o código publicado. */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const ROOT = new URL('../', import.meta.url);
export function htmlSource() { return readFileSync(new URL('index.html', ROOT), 'utf8'); }
export function sourceOf(file) { return readFileSync(new URL(file, ROOT), 'utf8'); }

export function inlineScript(id) {
  const html = htmlSource();
  const match = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)<\\/script>'));
  if (!match) throw new Error('script#' + id + ' não encontrado');
  return match[1];
}

export function functionBlock(name, endMarker) {
  const html = htmlSource();
  const start = html.indexOf(name);
  if (start < 0) throw new Error(name + ' não encontrado');
  const end = endMarker ? html.indexOf(endMarker, start) : html.indexOf('\n    })();', start) + '\n    })();'.length;
  if (end <= start) throw new Error('fim de ' + name + ' não encontrado');
  return html.slice(start, endMarker ? end + endMarker.length : end);
}

export function createContext(extra = {}) {
  const store = new Map();
  const listeners = Object.create(null);
  const window = {
    addEventListener(name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
    removeEventListener(name, fn) { listeners[name] = (listeners[name] || []).filter((f) => f !== fn); },
    dispatchEvent(event) { (listeners[event.type] || []).slice().forEach((fn) => fn(event)); return true; }
  };
  const context = vm.createContext(Object.assign({
    window,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)); },
      removeItem: (key) => { store.delete(key); },
      clear: () => store.clear()
    },
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Promise,
    Uint8Array,
    DataView,
    ArrayBuffer,
    setTimeout,
    clearTimeout,
    Event: class Event { constructor(type) { this.type = type; } }
  }, extra));
  context.window.localStorage = context.localStorage;
  return context;
}

export function run(context, code, filename = 'module.js') {
  return vm.runInContext(code, context, { filename });
}

/* Módulos do PRODUTO, na ordem de dependência.
   integrity → ble-guard → football-load → performance-core. */
export const PRODUCTION_MODULE_IDS = [
  'loop-integrity-module',
  'loop-ble-guard-module',
  'loop-football-module',
  'performance-core-module'
];

export function loadModules(ids = PRODUCTION_MODULE_IDS, context = createContext()) {
  ids.forEach((id) => run(context, inlineScript(id), id + ' (index.html)'));
  return context;
}

export function loadLoopModules(options = {}) {
  const context = createContext(options.extra);
  // A camada de integridade roda imediatamente antes do motor de esforço no
  // aplicativo real; o mesmo vale no teste.
  run(context, inlineScript('loop-integrity-module'), 'loop-integrity-module (index.html)');
  run(context, functionBlock('window.LoopEffort = (function () {'), 'LoopEffort');
  run(context, inlineScript('loop-strain-module'), 'loop-strain-module (index.html)');
  return context;
}

export function assertAll(assert, suite, label) {
  const results = suite.selfTest();
  assert.ok(results.length > 0, label + ' deve ter verificações');
  for (const result of results) assert.equal(result.passed, true, label + ' · ' + result.test);
  return results.length;
}

export function syntheticDay({ day = '2026-06-06', fc = 130, minutes = 1440, startMinute = 0, step = 1 } = {}) {
  const base = new Date(2026, 5, 6).getTime();
  const records = [];
  for (let m = startMinute; m < startMinute + minutes; m += step) {
    records.push({ timestamp: base + m * 60000, fc, spo2: 97, hrv: 55, temperatura: 36.4, estresse: 10 });
  }
  return { day, start: base, end: base + 24 * 3600000, records };
}
