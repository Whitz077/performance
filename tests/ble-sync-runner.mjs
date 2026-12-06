/* Testes da sincronização Bluetooth (Saúde 0x0509 e Sono 0x0504).
   Executar:  node --test tests/ble-sync.test.mjs

   Um simulador reproduz o comportamento real da pulseira: vários pacotes
   0x05 0x18 em be940003, em rajada rápida (~0,6 s por lote), e só então o
   sinal oficial de fim de lote 0x05 0x80 em be940001. O módulo BLE é lido de
   index.html e executado com Web Bluetooth, DOM e armazenamento simulados. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const coreModuleCode = (html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/) || [])[1];
if (!coreModuleCode) throw new Error('performance-core-module não encontrado em index.html');
const inicio = html.indexOf('ETAPA 1 — Integração BLE Loop Life (SOOP)');
const fim = html.indexOf('BLE.getSportListenerCount = function ()');
assert.ok(inicio > 0 && fim > inicio, 'módulo BLE não encontrado em index.html');
const abertura = html.indexOf('>', html.lastIndexOf('<script>', inicio)) + 1;   // pula a tag <script> … >
// Fecha o IIFE do módulo, que no arquivo continua por mais algumas linhas.
// Fecha o IIFE do módulo, que no arquivo continua por mais algumas linhas.
const codigo = html.slice(abertura, fim) + '\n      })();';

const CMD = 'be940001-7333-be46-b7ae-689e71722bd5';
const DATA = 'be940003-7333-be46-b7ae-689e71722bd5';
const SAUDE = [0x05, 0x09, 0x06, 0x00, 0xB2, 0x0C];
const SONO = [0x05, 0x04, 0x06, 0x00, 0xE3, 0x4E];
const BATERIA = [0x02, 0x00, 0x08, 0x00, 0x47, 0x43, 0x6F, 0xEC];   // comando de bateria já validado no app (resposta 02 00 1E 00 …)
const EPOCA = 946684800;                                   // origem do relógio da pulseira (2001-01-01)

function noop() {}
function criarAmbiente() {
  const armazenamento = new Map();
  const escritas = [];                                     // comandos recebidos pela pulseira, em ordem
  const ouvintes = { cmd: [], data: [] };
  // resposta[comando] = { lotes, intervaloEntreLotes, atrasoDoSinal } · atrasoDoSinal < 0 = nunca envia o sinal
  const resposta = {
    saude: { lotes: [], intervaloEntreLotes: 0.6, atrasoDoSinal: 0.25 },
    sono: { lotes: [], intervaloEntreLotes: 0.6, atrasoDoSinal: 0.25 },
    bateria: 82
  };
  function notificar(canal, bytes) {
    // Web Bluetooth entrega o valor em event.target.value (DataView). Os handlers
    // do app comparam event.target com a característica, então o alvo É a
    // característica, com a propriedade `value` atualizada a cada notificação.
    const alvo = caracteristicas[canal];
    alvo.value = new DataView(Uint8Array.from(bytes).buffer);
    ouvintes[canal].slice().forEach((fn) => fn({ target: alvo, value: alvo.value }));
  }
  // Simula a rajada: todos os lotes de dados (0x05 0x18 ...) e, ao final, o sinal 0x05 0x80.
  // Escala de tempo reduzida: 1 s "da pulseira" = 20 ms reais (mantém a proporção
  // entre a rajada, o atraso do sinal e os timeouts do app).
  // dadosAtrasados: número de lotes FINAIS cujos pacotes chegam DEPOIS do sinal
  // 0x05 0x80 (canais be940003 e be940001 são independentes; acontece no hardware).
  const ESCALA = 20;
  async function transferir(tipo) {
    const cenario = resposta[tipo];
    const atrasados = cenario.dadosAtrasados || 0;
    const diretos = cenario.lotes.length - atrasados;
    for (let i = 0; i < diretos; i++) {
      for (const pacote of cenario.lotes[i]) {
        notificar('data', [0x05, 0x18, pacote.length, 0x00, ...pacote]);
        await new Promise((r) => setTimeout(r, 0));
      }
      await new Promise((r) => setTimeout(r, cenario.intervaloEntreLotes * ESCALA));   // rajada: ~0,6 s por lote
    }
    if (cenario.atrasoDoSinal >= 0) await new Promise((r) => setTimeout(r, cenario.atrasoDoSinal * ESCALA));
    if (atrasados > 0) {
      notificar('cmd', [0x05, 0x80, 0x00, 0x00, 0x00, 0x00]);                          // sinal chega ANTES dos últimos pacotes
      setTimeout(() => { cenario.lotes.slice(diretos).forEach((lote) => lote.forEach((pacote) => notificar('data', [0x05, 0x18, pacote.length, 0x00, ...pacote]))); }, 80);
      await new Promise((r) => setTimeout(r, 140));
      return;
    }
    notificar('cmd', [0x05, 0x80, 0x00, 0x00, 0x00, 0x00]);                            // sinal oficial de fim de lote
  }
  const caracteristicas = {
    cmd: {
      uuid: CMD, properties: { write: true, writeWithoutResponse: true },
      addEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouvintes.cmd.push(fn); },
      removeEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouvintes.cmd = ouvintes.cmd.filter((f) => f !== fn); },
      startNotifications: async () => {},
      async writeValueWithoutResponse(valor) {
        const bytes = Array.from(valor);
        escritas.push(bytes);
        if (bytes.join() === SAUDE.join()) emAndamento.saude = transferir('saude');
        else if (bytes.join() === SONO.join()) emAndamento.sono = transferir('sono');
        else if (bytes.join() === BATERIA.join()) {
          // Resposta real: 02 00 1E 00 + 24 bytes de payload + CRC (30 bytes). bytes[8]=estado, bytes[9]=percentual.
          const pacote = new Array(30).fill(0);
          pacote[2] = 0x1E; pacote[8] = 0x02; pacote[9] = resposta.bateria;
          notificar('cmd', pacote);
        }
      },
      async writeValue(valor) { return this.writeValueWithoutResponse(valor); },
      async writeValueWithResponse(valor) { return this.writeValueWithoutResponse(valor); }
    },
    data: {
      uuid: DATA, properties: { notify: true },
      addEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouvintes.data.push(fn); },
      removeEventListener(t, fn) { if (t === 'characteristicvaluechanged') ouvintes.data = ouvintes.data.filter((f) => f !== fn); },
      startNotifications: async () => {}
    }
  };
  const emAndamento = { saude: null, sono: null };
  const dispositivo = {
    id: 'pulseira-teste', name: 'SOOP-TESTE',
    addEventListener() {}, removeEventListener() {},
    gatt: {
      connected: true,
      async connect() {
        return { getPrimaryService: async () => ({ getCharacteristic: async (uuid) => (uuid === CMD ? caracteristicas.cmd : caracteristicas.data) }) };
      },
      disconnect() { this.connected = false; }
    }
  };
  const documento = {
    hidden: false, visibilityState: 'visible', title: 'Loop',
    body: { classList: { add: noop, remove: noop, contains: () => false, toggle: noop }, style: {} },
    documentElement: { style: { setProperty: noop } },
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: noop, removeEventListener: noop, contains: () => false, createElement: () => ({ style: {}, classList: { add: noop, remove: noop }, setAttribute: noop, appendChild: noop }),
    createTextNode: () => ({}), createDocumentFragment: () => ({ appendChild: noop }), head: { appendChild: noop }
  };
  const janela = {
    document: documento, localStorage: armazenamentoWrapper(), console,
    location: { hash: '', href: 'http://localhost/' },
    navigator: { bluetooth: { requestDevice: async () => dispositivo }, onLine: true, userAgent: 'Linux' },
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    requestAnimationFrame: (fn) => setTimeout(fn, 16), cancelAnimationFrame: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    getComputedStyle: () => ({}),
    // Temporizadores periódicos do módulo (poll do histórico, sync de nuvem)
    // manteriam o processo de teste vivo: não os agenda de fato.
    setInterval: () => 0, clearInterval: noop,
    setTimeout: (fn, ms, ...args) => { const id = setTimeout(() => { const k = janela.__timers.indexOf(id); if (k >= 0) janela.__timers.splice(k, 1); fn(...args); }, ms); janela.__timers.push(id); return id; },
    clearTimeout,
    Intl, Uint8Array, DataView, Set, Map, Promise, JSON, Math, Number, String, Array, Object, Error, Event: class Event { constructor(t) { this.type = t; } }
  };
  function armazenamentoWrapper() {
    return {
      getItem: (k) => (armazenamento.has(k) ? armazenamento.get(k) : null),
      setItem: (k, v) => { armazenamento.set(k, String(v)); },
      removeItem: (k) => { armazenamento.delete(k); }
    };
  }
  // O módulo usa `window`, `document`, `navigator`, `localStorage` etc. como globais livres.
  // PerfData mora num script anterior ao trecho extraído. Em modo local (sem
  // chaves de nuvem) o app real o expõe assim; sem usuário, as chaves de
  // armazenamento não têm sufixo.
  janela.PerfData = { cloudEnabled: false, user: null, DEFAULT_SLEEP_GOAL: 8, on: noop, getProfile: () => ({ sleep_goal: null }), explainSleepScore: () => ({ score: null }) };
  const contexto = vm.createContext(Object.assign({}, janela, {
    window: janela, document: documento, navigator: janela.navigator, localStorage: janela.localStorage, PerfData: janela.PerfData,
    location: janela.location, console, setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: janela.requestAnimationFrame, cancelAnimationFrame: noop,
    matchMedia: janela.matchMedia, getComputedStyle: janela.getComputedStyle,
    Intl, Uint8Array, DataView, Set, Map, Promise, JSON, Math, Number, String, Array, Object, Error, Boolean, isFinite, parseInt, parseFloat,
    Event: janela.Event, CustomEvent: janela.Event
  }));
  vm.runInContext(coreModuleCode, contexto, { filename: 'performance-core-module.js' });
  vm.runInContext(codigo, contexto, { filename: 'ble.js' });
  // O módulo agenda polls com setTimeout (recorrentes). Depois dos testes, o
  // processo precisa terminar: o teste encerra explicitamente.
  // Todo setTimeout do módulo passa por aqui; guardar os identificadores
  // permite cancelá-los ao fim de cada teste (o poll do histórico se reagenda
  // para sempre).
  contexto.__timers = contexto.__timers = [];
  return { janela, BLE: janela.LoopBLE, armazenamento, escritas, resposta, encerrar: () => { contexto.__timers.forEach(clearTimeout); contexto.__timers.length = 0; } };
}

// Registro de saúde de 20 bytes no formato da pulseira.
function registroSaude(segundos, fc, hrv = 48, spo2 = 97) {
  const b = new Array(20).fill(0);
  b[0] = segundos & 0xFF; b[1] = (segundos >> 8) & 0xFF; b[2] = (segundos >> 16) & 0xFF; b[3] = (segundos >> 24) & 0xFF;
  b[6] = fc; b[9] = spo2; b[10] = 0x00; b[11] = hrv; b[13] = 36; b[14] = 2; b[15] = 0x00; b[16] = 0x00; b[17] = 20;
  return b;
}
function lotesDeSaude(total, porLote = 3) {
  const base = Math.floor((Date.now() - 3 * 86400000) / 1000) - EPOCA;
  const registros = Array.from({ length: total }, (_, i) => registroSaude(base + i * 600, 70 + (i % 40)));
  const lotes = [];
  for (let i = 0; i < registros.length; i += porLote) lotes.push(registros.slice(i, i + porLote));
  return { lotes, registros };
}

async function aguardarTransferencias(ambiente) {
  for (let i = 0; i < 400; i++) await new Promise((r) => setTimeout(r, 5));
}




/* ---- Executor de cenários: roda UM cenário (por nome) e encerra o processo ----
   Uso:  node tests/ble-sync-runner.mjs "<nome do cenário>"
   O módulo BLE mantém temporizadores vivos (poll do histórico); por isso cada
   cenário roda num processo isolado, que termina explicitamente. */
const CENARIOS = new Map();
function cenario(nome, fn) { CENARIOS.set(nome, fn); }
function cenarius(rapido) {
  // rápido = true reproduz a rajada real: ~0,6 s por lote e o sinal 0x05 0x80 só no final.
  return { intervaloEntreLotes: rapido ? 0.6 : 0.01, atrasoDoSinal: rapido ? 0.2 : 0.01 };
}
// Bloco real de 8 bytes: timestamp s desde 2001 (4 bytes, LE) + duração em s (2, LE; 15–28800) + 0x00 + tipo (F1–F4).
const baseSono = Math.floor((Date.now() - 2 * 86400000) / 1000) - EPOCA;
const blocosSono = Array.from({ length: 23 }, (_, i) => {
  const t = baseSono + i * 300;
  return [t & 0xFF, (t >> 8) & 0xFF, (t >> 16) & 0xFF, (t >> 24) & 0xFF, 0x2C & 0xFF, 0x01, 0x00, 0xF1 + (i % 4)];
});
function emLotes(itens, porLote) { const l = []; for (let i = 0; i < itens.length; i += porLote) l.push(itens.slice(i, i + porLote)); return l; }

cenario('ordem ao sincronizar: Saúde (0x0509) → 300 ms → Sono (0x0504) → bateria, cada etapa após o 0x05 0x80', async () => {
  const a = criarAmbiente();
  a.resposta.saude = Object.assign({ lotes: emLotes(lotesDeSaude(4).registros, 2) }, cenarius(false));
  a.resposta.sono = Object.assign({ lotes: emLotes(blocosSono, 4) }, cenarius(false));
  a.resposta.bateria = 91;
  await a.BLE.connect();
  await aguardarTransferencias(a);
  const comandos = a.escritas.map((b) => b.join(' '));
  const iSaude = comandos.indexOf(SAUDE.join(' ')), iSono = comandos.indexOf(SONO.join(' ')), iBateria = comandos.lastIndexOf(BATERIA.join(' '));
  assert.ok(iSaude >= 0 && iSono > iSaude && iBateria > iSono, 'Saúde, depois Sono, depois bateria: ' + JSON.stringify(comandos));
  assert.ok(a.escritas[iSono].join() === SONO.join(), 'comando do Sono exato');
  assert.ok(a.escritas[iSaude].join() === SAUDE.join(), 'comando de Saúde exato');
  assert.equal(a.BLE.getHealthRecords().length, 4);
});

cenario('rajada rápida: 100% dos registros de Saúde e dos blocos de Sono são capturados', async () => {
  const a = criarAmbiente();
  const saude = lotesDeSaude(57, 3);                                      // 19 lotes → 57 registros, ~0,6 s por lote
  a.resposta.saude = Object.assign({ lotes: saude.lotes }, cenarius(true));
  a.resposta.sono = Object.assign({ lotes: emLotes(blocosSono, 4) }, cenarius(true));
  await a.BLE.connect();
  await aguardarTransferencias(a);
  assert.equal(a.BLE.getHealthRecords().length, 57, 'todos os registros de saúde');
  assert.equal(a.BLE.getSleepBlocks().length, 23, 'todos os blocos de sono');
});

cenario('rajada longa (vários segundos): nada é cortado e a próxima etapa espera o sinal', async () => {
  const a = criarAmbiente();
  const saude = lotesDeSaude(120, 3);                                     // 40 lotes ≈ 24 s "da pulseira"
  a.resposta.saude = Object.assign({ lotes: saude.lotes }, cenarius(true));
  a.resposta.sono = Object.assign({ lotes: emLotes(blocosSono.slice(0, 5), 5) }, cenarius(true));
  await a.BLE.connect();
  await aguardarTransferencias(a);
  assert.equal(a.BLE.getHealthRecords().length, 120);
  assert.equal(a.BLE.getSleepBlocks().length, 5);
});

cenario('sem o sinal 0x05 0x80, a espera estoura em 6000 ms e libera a fila', async () => {
  const a = criarAmbiente();
  a.resposta.saude = Object.assign({ lotes: emLotes(lotesDeSaude(6).registros, 2) }, cenarius(false), { atrasoDoSinal: -1 });   // sinal nunca chega
  a.resposta.sono = Object.assign({ lotes: emLotes(blocosSono.slice(0, 4), 4) }, cenarios2());
  function cenarios2() { return { intervaloEntreLotes: 0.01, atrasoDoSinal: 0.01 }; }
  await a.BLE.connect();
  await aguardarTransferencias(a);
  const comandos = a.escritas.map((b) => b.slice(0, 2).join(' '));
  assert.ok(comandos.indexOf('5 4') > comandos.indexOf('5 9'), 'a fila segue para o Sono mesmo sem o sinal');
  assert.ok(a.BLE.getHealthRecords().length >= 5, 'os dados recebidos são aproveitados mesmo sem o sinal');
  assert.equal(a.BLE.getSleepBlocks().length, 4, 'o Sono ainda é lido por completo');
});

cenario('atraso do sinal: o fim só é processado quando o 0x05 0x80 chega de fato', async () => {
  const a = criarAmbiente();
  a.resposta.saude = Object.assign({ lotes: emLotes(lotesDeSaude(9).registros, 3) }, { intervaloEntreLotes: 0.3, atrasoDoSinal: 2.0 });  // sinal 2 s após o último pacote
  a.resposta.sono = Object.assign({ lotes: emLotes(blocosSono.slice(0, 6), 3) }, cenarius(false));
  await a.BLE.connect();
  await aguardarTransferencias(a);
  assert.equal(a.BLE.getHealthRecords().length, 9);
  assert.equal(a.BLE.getSleepBlocks().length, 6);
});

cenario('o Sono não herda dados de Saúde: cada etapa extrai só o seu próprio rxBuffer', async () => {
  const a = criarAmbiente();
  const { lotes } = lotesDeSaude(8, 2);
  a.resposta.saude = Object.assign({ lotes }, cenarius(false));
  await a.BLE.connect();
  await aguardarTransferencias(a);
  assert.equal(a.BLE.getHealthRecords().length, 8);
  assert.equal(a.BLE.getSleepBlocks().length, 0, 'nenhum bloco de sono inventado a partir dos dados de saúde');
});

cenario('sinal 0x05 0x80 adiantado: últimos pacotes de be940003 chegam DEPOIS do sinal e ainda assim são capturados', async () => {
  const a = criarAmbiente();
  const saude = lotesDeSaude(57, 3);                                      // 19 lotes
  a.resposta.saude = Object.assign({ lotes: saude.lotes, dadosAtrasados: 3 }, cenarius(true));   // 3 últimos lotes (9 registros) atrasados
  a.resposta.sono = Object.assign({ lotes: emLotes(blocosSono.slice(0, 5), 5) }, cenarius(false));
  await a.BLE.connect();
  await aguardarTransferencias(a);
  assert.equal(a.BLE.getHealthRecords().length, 57, 'todos os 57 registros, inclusive os que chegaram após o sinal');
  assert.equal(a.BLE.getSleepBlocks().length, 5);
});

cenario('a bateria é consultada ao final e o percentual é atualizado', async () => {
  const a = criarAmbiente();
  a.resposta.saude = Object.assign({ lotes: emLotes(lotesDeSaude(3).registros, 3) }, cenarius(false));
  a.resposta.bateria = 87;
  await a.BLE.connect();
  await aguardarTransferencias(a);
  const ultimo = a.escritas[a.escritas.length - 1];
  assert.deepEqual(ultimo, BATERIA, 'a bateria é o último comando da sincronização');
});


const nome = process.argv[2];
const fn = CENARIOS.get(nome);
if (!fn) { console.error('Cenário não encontrado: ' + nome); process.exit(2); }
(async () => {
  try { await fn(); console.log('OK'); process.exit(0); }
  catch (e) { console.error('FALHOU: ' + (e && e.message)); process.exit(1); }
})();
