/* Executor dos cenários do intervalo inteligente.
   Uso:  node tests/interval-mode-runner.mjs <cenário> [HH:MM ...]
   Roda UM cenário com relógio e Bluetooth simulados e encerra explicitamente
   (o módulo BLE mantém temporizadores vivos). Imprime "RESULTADO {json}". */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const coreModuleCode = (html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/) || [])[1];
if (!coreModuleCode) throw new Error('performance-core-module não encontrado em index.html');
const ini = html.indexOf('ETAPA 1 — Integração BLE Loop Life (SOOP)');
const abertura = html.indexOf('>', html.lastIndexOf('<script>', ini)) + 1;
// Vai até o fim do IIFE do módulo (inclui o render inicial do cartão).
const fimModulo = html.indexOf('\n    })();', abertura);
const codigo = html.slice(abertura, fimModulo) + '\n    })();';
const CMD = 'be940001-7333-be46-b7ae-689e71722bd5', DATA = 'be940003-7333-be46-b7ae-689e71722bd5';
const SAUDE = [0x05, 0x09, 0x06, 0x00, 0xB2, 0x0C], SONO = [0x05, 0x04, 0x06, 0x00, 0xE3, 0x4E];
const BATERIA = [0x02, 0x00, 0x08, 0x00, 0x47, 0x43, 0x6F, 0xEC];
const COMANDO_INTERVALO = [0x01, 0x0C, 0x08, 0x00, 0x01];        // prefixo dos comandos de intervalo (byte 5 = minutos)
const ACK_INTERVALO = [0x01, 0x0C, 0x07, 0x00, 0x00, 0xFF, 0x71];   // resposta da pulseira ao 0x010C
let responderAck = true;

function noop() {}
function criar(horas, armazenamento, conectado = true) {
  const escritas = [], ouv = { cmd: [], data: [] }, nos = { elementos: {} };
  let relogio = 0;
  function notificar(canal, bytes) {
    const alvo = nos.elementos[canal];
    alvo.value = new DataView(Uint8Array.from(bytes).buffer);
    ouv[canal].slice().forEach((fn) => fn({ target: alvo, value: alvo.value }));
  }
  async function transferir() {
    notificar('data', [0x05, 0x18, 20, 0x00, ...new Array(20).fill(0).map((_, i) => (i === 6 ? 72 : i === 9 ? 97 : i === 13 ? 36 : 0))]);
    await new Promise((r) => setTimeout(r, 5));
    notificar('cmd', [0x05, 0x80, 0, 0, 0, 0]);
  }
  const chars = {
    cmd: { uuid: CMD, properties: { write: true, writeWithoutResponse: true },
      addEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouv.cmd.push(fn); },
      removeEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouv.cmd = ouv.cmd.filter((f) => f !== fn); },
      startNotifications: async () => {},
      async writeValueWithoutResponse(valor) {
        const b = Array.from(valor);
        escritas.push(b);
        if (b.join() === SAUDE.join() || b.join() === SONO.join()) return transferir();
        if (b.join() === BATERIA.join()) { const p = new Array(30).fill(0); p[2] = 0x1E; p[8] = 2; p[9] = 85; notificar('cmd', p); }
        if (b.slice(0, 5).join() === COMANDO_INTERVALO.join() && responderAck) {
          setTimeout(() => notificar('cmd', ACK_INTERVALO), 5);        // a pulseira confirma o novo intervalo
        }
      } },
    data: { uuid: DATA, properties: { notify: true },
      addEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouv.data.push(fn); },
      removeEventListener() {}, startNotifications: async () => {} }
  };
  nos.elementos.cmd = chars.cmd; nos.elementos.data = chars.data;
  const dispositivo = { id: 'pulseira', name: 'SOOP-TESTE', addEventListener() {}, removeEventListener() {},
    gatt: { connected: true, async connect() { return { getPrimaryService: async () => ({ getCharacteristic: async (u) => (u === CMD ? chars.cmd : chars.data) }) }; }, disconnect() { this.connected = false; } } };
  // DOM mínimo: o módulo só precisa dos elementos do cartão de intervalo.
  function elemento(id) {
    if (!nos[id]) {
      const classe = { add: noop, remove: noop, toggle: noop, contains: () => false };
      nos[id] = { id, textContent: '', hidden: false, disabled: false, value: '', classList: classe, style: {}, dataset: {},
        setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, addEventListener(t, fn) { (nos[id]._ouv ||= {})[t] = fn; }, appendChild: noop, replaceChildren: noop, focus: noop, click() { if (nos[id]._ouv && nos[id]._ouv.click) nos[id]._ouv.click(); } };
    }
    return nos[id];
  }
  const documento = { hidden: false, title: 'Loop', body: { classList: { add: noop, remove: noop, contains: () => false, toggle: noop }, style: {} },
    documentElement: { style: { setProperty: noop } },
    getElementById: (id) => (String(id).startsWith('interval-mode') || String(id).startsWith('btn-interval-mode') ? elemento(id) : null),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop, contains: () => false,
    createElement: () => elemento('tmp' + Math.random()), createTextNode: () => ({}), createDocumentFragment: () => ({ appendChild: noop }), head: { appendChild: noop } };
  // Relógio simulado: "agora" é hoje no horário pedido (fuso local).
  const [h, m] = horas;
  const base = new Date(); base.setHours(h, m, 0, 0);
  // O relógio simulado ANDA com o tempo real (só o deslocamento muda): o módulo
  // compara Date.now() para estabilizar o buffer e precisa ver o tempo passar.
  const deslocamento = base.getTime() - Date.now();
  class DataSimulada extends Date {
    constructor(...a) { if (a.length === 0) super(Date.now() + deslocamento + relogio); else super(...a); }
    static now() { return Date.now() + deslocamento + relogio; }
  }
  const jan = { document: documento, console: { log: noop, info: noop, warn: noop, error: noop }, location: { hash: '#sincronizar', href: 'http://localhost/' },
    navigator: conectado ? { bluetooth: { requestDevice: async () => dispositivo }, onLine: true, userAgent: 'Linux' } : { onLine: true, userAgent: 'Linux' },
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    requestAnimationFrame: (fn) => setTimeout(fn, 16), cancelAnimationFrame: noop, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({}), setInterval: () => 0, clearInterval: noop, setTimeout, clearTimeout,
    Intl, Uint8Array, DataView, Set, Map, Promise, JSON, Math, Number, String, Array, Object, Error, Boolean, isFinite, parseInt, parseFloat,
    Event: class Event { constructor(t) { this.type = t; } } };
  jan.PerfData = { cloudEnabled: false, user: null, DEFAULT_SLEEP_GOAL: 8, on: () => () => {}, getProfile: () => ({ sleep_goal: null }), explainSleepScore: () => ({ score: null }) };
  jan.localStorage = armazenamento;
  const ctx = vm.createContext(Object.assign({}, jan, { window: jan, document: documento, navigator: jan.navigator, localStorage: armazenamento, PerfData: jan.PerfData,
    location: jan.location, console: jan.console, setTimeout, clearTimeout, setInterval, clearInterval, Date: DataSimulada,
    requestAnimationFrame: jan.requestAnimationFrame, cancelAnimationFrame: noop, matchMedia: jan.matchMedia, getComputedStyle: jan.getComputedStyle,
    Intl, Uint8Array, DataView, Set, Map, Promise, JSON, Math, Number, String, Array, Object, Error, Boolean, isFinite, parseInt, parseFloat, Event: jan.Event }));
  vm.runInContext(coreModuleCode, ctx, { filename: 'performance-core-module.js' });
  vm.runInContext(codigo, ctx, { filename: 'ble.js' });
  return { BLE: jan.LoopBLE, jan, escritas, documento, elemento, avancar: (n) => { relogio += n; }, base };
}
function armazenamentoNovo() {
  const mapa = new Map();
  return { getItem: (k) => (mapa.has(k) ? mapa.get(k) : null), setItem: (k, v) => { mapa.set(k, String(v)); }, removeItem: (k) => { mapa.delete(k); }, _mapa: mapa };
}
async function esperar(ms) { for (let i = 0; i < ms / 10; i++) await new Promise((r) => setTimeout(r, 10)); }
function comandosIntervalo(escritas) {
  return escritas.filter((b) => b.slice(0, 5).join() === COMANDO_INTERVALO.join()).map((b) => [b[5] === 0x02 ? 'sono_2min' : b[5] === 0x0A ? '10min' : 'dia_1min', b]);
}
function estado(env, arm) {
  const salvo = JSON.parse(arm.getItem('vwar_interval_mode') || 'null');
  return { modo: salvo ? salvo.modo : null, ativadoEm: salvo ? salvo.ativadoEm : null, badge: env.elemento('interval-mode-badge').textContent,
    meta: env.elemento('interval-mode-meta').textContent, botoesDesabilitados: Boolean(env.elemento('btn-interval-mode-sleep').disabled), comandos0x010C: comandosIntervalo(env.escritas) };
}
function resultado(obj) { console.log('RESULTADO ' + JSON.stringify(obj)); }
const cena = process.argv[2];
const horas = process.argv.slice(3).map((s) => s.split(':').map(Number));
const SAIR = (code) => process.exit(code);

const CENARIOS = {
  async auto([hora]) {
    const arm = armazenamentoNovo(); const env = criar(hora, arm);
    await env.BLE.connect(); await esperar(400);
    resultado(Object.assign(estado(env, arm), { modo: estado(env, arm).modo }));
  },
  async auto2([h1, h2]) {
    const arm = armazenamentoNovo(); const env = criar(h1, arm);
    await env.BLE.connect(); await esperar(400);
    // segunda sincronização ("Sincronizar Agora") em outro horário: simula a virada do relógio
    const [H, M] = h2; const alvo = new Date(env.base); alvo.setHours(H, M, 0, 0);
    env.avancar(alvo.getTime() - env.base.getTime());
    await env.BLE.requestDeviceHistory(); await esperar(400);
    resultado({ comandos0x010C: comandosIntervalo(env.escritas), modo: (JSON.parse(arm.getItem('vwar_interval_mode') || '{}')).modo });
  },
  async manual([hora]) {
    const arm = armazenamentoNovo(); const env = criar(hora, arm);
    await env.BLE.connect(); await esperar(400);
    const antes = (JSON.parse(arm.getItem('vwar_interval_mode') || '{}')).modo;
    env.elemento('btn-interval-mode-sleep').click(); await esperar(150);
    const sono = estado(env, arm);
    const depoisSono = Object.assign(sono, { feedbackOk: env.elemento('interval-mode-feedback').textContent.includes('ativado') });
    env.elemento('btn-interval-mode-day').click(); await esperar(150);
    resultado({ antes, depoisSono, depoisDia: estado(env, arm) });
  },
  async desconectado([hora]) {
    const arm = armazenamentoNovo(); const env = criar(hora, arm, false);
    // sem conectar: o card deve mostrar o estado salvo (aqui, nenhum) na carga
    await esperar(50);
    resultado(estado(env, arm));
  },
  async semack([hora]) {
    // a pulseira não confirma: o app deve manter o modo anterior e avisar
    responderAck = false;
    const arm = armazenamentoNovo(); const env = criar(hora, arm);
    await env.BLE.connect(); await esperar(400);
    resultado(Object.assign(estado(env, arm), { feedback: env.elemento('interval-mode-feedback').textContent }));
  },
  async persistencia([hora]) {
    const arm = armazenamentoNovo(); const env = criar(hora, arm);
    await env.BLE.connect(); await esperar(400);
    const primeiro = estado(env, arm);
    // "recarrega": novo contexto sobre o MESMO localStorage
    const env2 = criar(hora, arm);
    env2.BLE.connected = false;
    await esperar(50);
    resultado(Object.assign(primeiro, { modoRecarregado: (JSON.parse(arm.getItem('vwar_interval_mode') || '{}')).modo, badgeRecarregado: env2.elemento('interval-mode-badge').textContent }));
  }
};

const fn = CENARIOS[cena];
if (!fn) { console.error('Cenário não encontrado: ' + cena); SAIR(2); }
(async () => {
  try { await fn(horas); SAIR(0); }
  catch (e) { console.error('FALHOU: ' + (e && e.stack || e)); SAIR(1); }
})();
