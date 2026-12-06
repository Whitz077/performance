/* Testes do intervalo inteligente da pulseira (Modo Sono 2 min / Modo Dia 1 min).
   Executar:  node --test tests/interval-mode.test.mjs

   Cada cenário roda num processo isolado (tests/interval-mode-runner.mjs), com
   relógio e Bluetooth simulados. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const runner = fileURLToPath(new URL('./interval-mode-runner.mjs', import.meta.url));
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ble = html.slice(html.indexOf('ETAPA 1 — Integração BLE'), html.indexOf('BLE.getSportListenerCount'));

function rodar(nome, args = []) {
  return execFileSync(process.execPath, [runner, nome, ...args], { encoding: 'utf8', timeout: 60000 });
}
function json(saida) {
  const linha = saida.split('\n').find((l) => l.startsWith('RESULTADO '));
  assert.ok(linha, 'saída sem resultado: ' + saida);
  return JSON.parse(linha.slice('RESULTADO '.length));
}

test('os dois comandos 0x010C são frames válidos (comprimento + CRC16) e estão no código', () => {
  const crc16 = (b) => { let c = 0xFFFF; for (const x of b) { c ^= x << 8; for (let k = 0; k < 8; k++) c = ((c << 1) ^ ((c & 0x8000) ? 0x1021 : 0)) & 0xFFFF; } return c; };
  const ok = (b) => b.length === (b[2] | (b[3] << 8)) && crc16(b.slice(0, -2)) === (b[b.length - 2] | (b[b.length - 1] << 8));
  const sono = [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02, 0x2B, 0x56], dia = [0x01, 0x0C, 0x08, 0x00, 0x01, 0x01, 0x48, 0x66];
  assert.ok(ok(sono) && ok(dia), 'CRC16 correto');
  // Os bytes agora vêm do protocolo oficial (src/lib/ble/protocol.ts) compilado no bundle de produção:
  // executamos o bundle real e comparamos, em vez de procurar texto literal.
  const win = {};
  vm.runInContext(html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/)[1], vm.createContext({ window: win, console, setTimeout, clearTimeout }));
  assert.deepEqual([...win.LoopBLEProtocol.MEASUREMENT_INTERVAL_COMMANDS[2]], sono, 'comando do Modo Sono (bundle de produção)');
  assert.deepEqual([...win.LoopBLEProtocol.MEASUREMENT_INTERVAL_COMMANDS[1]], dia, 'comando do Modo Dia (bundle de produção)');
  assert.deepEqual([...win.LoopBLEProtocol.MEASUREMENT_INTERVAL_COMMANDS[10]], [0x01, 0x0C, 0x08, 0x00, 0x01, 0x0A, 0x23, 0xD7], 'comando de 10 min');
  assert.match(ble, /Protocol\.MEASUREMENT_INTERVAL_COMMANDS\[2\]/, 'o módulo BLE consome o protocolo oficial');
  assert.doesNotMatch(ble, /\[0x01, 0x0C, 0x08, 0x00, 0x01, 0x0[12], 0x[0-9A-F]{2}, 0x[0-9A-F]{2}\]/, 'sem cópia literal dos comandos no módulo BLE');
  assert.match(ble, /vwar_interval_mode/, 'chave do localStorage');
});

test('regra automática: janela noturna (21:00–05:00) → Modo Sono 2 min', () => {
  const r = json(rodar('auto', ['23:30']));
  assert.deepEqual(r.comandos0x010C, [['sono_2min', [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02, 0x2B, 0x56]]]);
  assert.equal(r.modo, 'sono_2min');
  assert.ok(r.ativadoEm);
  assert.match(r.badge, /Modo Sono Ativo • 2 min/);
});

test('regra automática: a partir das 05:00 → Modo Dia 1 min', () => {
  const r = json(rodar('auto', ['14:00']));
  assert.deepEqual(r.comandos0x010C, [['dia_1min', [0x01, 0x0C, 0x08, 0x00, 0x01, 0x01, 0x48, 0x66]]]);
  assert.equal(r.modo, 'dia_1min');
  assert.match(r.badge, /Modo Dia Ativo • 1 min/);
});

test('limites da janela: 20:59 → Dia · 21:00 → Sono · 04:59 → Sono · 05:00 → Dia', () => {
  for (const [hora, esperado] of [['20:59', 'dia_1min'], ['21:00', 'sono_2min'], ['04:59', 'sono_2min'], ['05:00', 'dia_1min']]) {
    const r = json(rodar('auto', [hora]));
    assert.equal(r.modo, esperado, hora + ' → ' + esperado);
  }
});

test('o modo se mantém: sincronizar de novo no mesmo período NÃO reenvia o comando', () => {
  const r = json(rodar('auto2', ['22:00', '22:30']));
  assert.deepEqual(r.comandos0x010C, [['sono_2min', [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02, 0x2B, 0x56]]], 'um único envio');
  assert.equal(r.modo, 'sono_2min');
});

test('virada do dia: sincronizar às 23:00 e de novo às 06:00 troca Sono → Dia', () => {
  const r = json(rodar('auto2', ['23:00', '06:00']));
  assert.deepEqual(r.comandos0x010C.map((c) => c[0]), ['sono_2min', 'dia_1min']);
});

test('troca manual: botões enviam os comandos exatos e salvam o modo com o horário', () => {
  const r = json(rodar('manual', ['20:00']));
  assert.equal(r.antes, 'dia_1min', 'às 20:00 o automático escolhe Dia');
  assert.deepEqual(r.depoisSono.comandos0x010C.at(-1), ['sono_2min', [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02, 0x2B, 0x56]]);
  assert.equal(r.depoisSono.modo, 'sono_2min');
  assert.equal(r.depoisSono.feedbackOk, true);
  assert.deepEqual(r.depoisDia.comandos0x010C.at(-1), ['dia_1min', [0x01, 0x0C, 0x08, 0x00, 0x01, 0x01, 0x48, 0x66]]);
  assert.equal(r.depoisDia.modo, 'dia_1min');
});

test('sem pulseira conectada: botões ficam desabilitados e nada é enviado', () => {
  const r = json(rodar('desconectado', ['23:00']));
  assert.equal(r.comandos0x010C.length, 0);
  assert.equal(r.botoesDesabilitados, true);
  assert.equal(r.modo, null);
  assert.match(r.badge, /não definido/i);
});

test('persistência: o modo sobrevive ao recarregar (lido de vwar_interval_mode)', () => {
  const r = json(rodar('persistencia', ['23:00']));
  assert.equal(r.modoRecarregado, 'sono_2min');
  assert.equal(r.badgeRecarregado, r.badge);
  assert.ok(r.ativadoEm > 0);
});

test('o card Intervalo Inteligente está SOMENTE na aba Advanced (fora de Status)', () => {
  const advanced = html.indexOf('id="device-settings-page"');
  const fimAdvanced = html.indexOf('id="history-panel"', advanced);
  const card = html.indexOf('id="interval-mode-card"');
  assert.ok(card > advanced && card < fimAdvanced, 'o card fica dentro do painel Advanced');
  for (const id of ['interval-mode-badge', 'interval-mode-meta', 'btn-interval-mode-sleep', 'btn-interval-mode-day', 'interval-mode-feedback']) {
    const pos = html.indexOf('id="' + id + '"');
    assert.ok(pos > advanced && pos < fimAdvanced, '#' + id + ' dentro de Advanced');
    assert.equal(html.split('id="' + id + '"').length - 1, 1, '#' + id + ' aparece uma única vez (não há cópia em Status)');
  }
  assert.match(html, /Ativar Modo Sono \(2 min\)/);
  assert.match(html, /Ativar Modo Dia \(1 min\)/);
  const painelStatus = html.slice(html.indexOf('id="device-tab-status-panel"'), advanced);
  assert.doesNotMatch(painelStatus, /interval-mode|Intervalo inteligente/, 'nada do intervalo inteligente em Status');
});

test('a opção "Economia de bateria" foi removida da aba Advanced', () => {
  assert.doesNotMatch(html, /Economia de bateria/i);
  for (const id of ['device-power-saving-toggle', 'device-power-saving-thumb', 'device-measurement-interval', 'device-measurement-current', 'device-settings-heading']) {
    assert.equal(html.includes('id="' + id + '"'), false, '#' + id + ' ainda existe');
  }
  const advanced = html.slice(html.indexOf('id="device-settings-page"'), html.indexOf('id="history-panel"'));
  assert.doesNotMatch(advanced, /role="switch"/, 'nenhum interruptor de economia de bateria');
});

test('sem o ACK da pulseira o modo NÃO é gravado (o app não afirma o que não confirmou)', () => {
  const r = json(rodar('semack', ['23:00']));
  assert.deepEqual(r.comandos0x010C.map((c) => c[0]), ['sono_2min'], 'o comando foi enviado');
  assert.equal(r.modo, null, 'nada gravado em vwar_interval_mode');
  assert.match(r.badge, /não definido/i);
});
