/* Testes da camada de integridade, sono, recuperação, futebol e proteções BLE.
   Dados SINTÉTICOS. Não representam validação física nem precisão clínica. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ROOT, createContext, loadModules, run, assertAll, htmlSource
} from './module-loader.mjs';

const context = loadModules();
const I = context.window.LoopIntegrity;
const Sleep = context.window.PerformanceSleep;
const Recovery = context.window.PerformanceRecovery;
const Football = context.window.LoopFootballLoad;
const Guard = context.window.LoopBleGuard;
const DAY = 86400000;

test('módulos-fonte estão sincronizados com o index.html', () => {
  const html = htmlSource();
  for (const file of ['src/modules/integrity.js', 'src/modules/ble-guard.js', 'src/modules/football-load.js', 'src/modules/performance-core.js']) {
    const code = readFileSync(new URL(file, ROOT), 'utf8').trim();
    assert.ok(html.includes(code.slice(0, 200)), 'módulo ausente no HTML: ' + file);
  }
});

test('integridade: autotestes', () => {
  const total = assertAll(assert, I, 'LoopIntegrity');
  assert.ok(total >= 15);
});

test('VFC zero é ausência e não referência', () => {
  assert.equal(I.validateHrv(0).status, 'invalid');
  assert.equal(I.validateHrv(null).status, 'missing');
  assert.equal(I.validateMetric({ hrv_ms: 0 }).data.hrv_ms, null);
  assert.equal(I.validateHrv(60).status, 'valid');
  assert.equal(I.validateHrv(400).status, 'suspect');
});

test('datas: medição, sincronização e dia civil são tratadas separadamente', () => {
  assert.equal(I.timestamp('2026-02-31T99:00:00Z').status, 'invalid');
  const provenance = I.provenance({ measuredAt: 1000, receivedAt: 2000, syncedAt: 3000, processedAt: 4000 });
  assert.deepEqual(Object.keys(provenance).filter((k) => /At$/.test(k)).length, 4);
  assert.equal(I.dayKey(new Date(2026, 4, 6, 23, 59).getTime()), '2026-05-06');
  assert.equal(I.dayKey(new Date(2026, 4, 7, 0, 1).getTime()), '2026-05-07');
  assert.equal(I.dayBounds('2026-13-01'), null);
});

test('sono: autotestes, ausência ≠ zero e versão da fórmula', () => {
  const total = assertAll(assert, Sleep, 'PerformanceSleep');
  assert.ok(total >= 18);
  assert.equal(Sleep.VERSION, 'performance-sleep@2');
  const base = { sleep_hours: 8, deep_sleep: 1.76, awakenings: 0, sleep_hr_bpm: 50, rhr_bpm: 50, spo2_avg: 97 };
  assert.equal(Sleep.explain(base, 8).score, 100);
  assert.equal(Sleep.explain(Object.assign({}, base, { spo2_avg: null }), 8).score, null, 'ausência de SpO2 não vira 0');
  assert.equal(Sleep.explain(Object.assign({}, base, { sleep_coverage: 0.2 }), 8).score, null, 'cobertura baixa bloqueia');
  assert.equal(Sleep.explain(Object.assign({}, base, { sleep_estimated: true }), 8).estimated, true);
  assert.equal(Sleep.explain(Object.assign({}, base, { sleep_hours: 0 }), 8).score, null);
  assert.equal(Sleep.explain(Object.assign({}, base, { rem_sleep: 9 }), 8).score, null);
  assert.equal(Sleep.explain(Object.assign({}, base, { sleep_start: new Date(2026, 4, 6, 23).toISOString(), sleep_end: new Date(2026, 4, 7, 7).toISOString() }), 8).windowHours, 8);
});

function recoveryHistory(values = {}) {
  const anchor = new Date(2026, 5, 20, 8).getTime();
  const previous = [];
  for (let i = 10; i >= 1; i--) {
    previous.push({
      id: 'h' + i,
      recorded_at: new Date(anchor - i * DAY).toISOString(),
      hrv_ms: values.hrv === undefined ? 60 : values.hrv,
      rhr_bpm: values.rhr === undefined ? 50 : values.rhr,
      'sleep_%': 80
    });
  }
  const current = { id: 'today', recorded_at: new Date(anchor).toISOString(), hrv_ms: 60, rhr_bpm: 50, 'sleep_%': 80 };
  return { previous, current };
}

test('recuperação: autotestes e estados de linha de base', () => {
  const total = assertAll(assert, Recovery, 'PerformanceRecovery');
  assert.ok(total >= 12);
  const { previous, current } = recoveryHistory();
  assert.equal(Recovery.VERSION, 'performance-recovery@2');
  assert.equal(Recovery.explain(previous, current).score, 80);
  assert.equal(Recovery.explain([previous[0]], current).score, null, 'um registro não vira pontuação normal');
  assert.equal(Recovery.explain([previous[0]], current).baseline.state, 'insufficient');
  assert.equal(Recovery.explain([previous[0]], current).provisional, true);
  const ancient = previous.map((m) => Object.assign({}, m, { recorded_at: new Date(new Date(m.recorded_at).getTime() - 60 * DAY).toISOString() }));
  const old = Recovery.explain(ancient, current);
  assert.equal(old.score, null);
  assert.equal(old.baseline.state, 'none');
  assert.equal(old.baseline.excludedOld, 10);
});

test('recuperação: HRV zero, componente ausente e outlier não geram falsa normalidade', () => {
  const { previous, current } = recoveryHistory();
  const zero = Recovery.explain(previous, Object.assign({}, current, { hrv_ms: 0 }));
  assert.equal(zero.score, null);
  assert.ok(zero.missing.includes('hrv'));
  const noSleep = Recovery.explain(previous, Object.assign({}, current, { 'sleep_%': null }));
  assert.equal(noSleep.score, null, 'sem sono não redistribui pesos');
  assert.equal(noSleep.components.length, 3);
  assert.ok(noSleep.effectiveWeights.sleep === undefined);
  const withOutlier = previous.slice();
  withOutlier[0] = Object.assign({}, withOutlier[0], { hrv_ms: 400 });
  const outlierInfo = Recovery.explain(withOutlier, current);
  assert.ok(Math.abs(outlierInfo.score - 80) <= 15, 'MAD limita o efeito de um outlier');
});

test('sono e recuperação não misturam snapshot antigo com valor atual', () => {
  assert.equal(I.snapshotState(80, 80, 'v1', 'v2').usable, false);
  assert.equal(I.snapshotState(80, 90, 'v2', 'v2').usable, false);
  assert.equal(I.snapshotState(80, 80, 'v2', 'v2').usable, true);
  assert.equal(I.qualityLabel('estimated'), 'Dados estimados');
});

test('futebol: carga externa só existe quando registrada manualmente', () => {
  assertAll(assert, Football, 'LoopFootballLoad');
  const onlyHr = Football.build({ type: 'futebol', fcMedia: 170, rpe: 7, inicio: 0, fim: 90 * 60000 });
  assert.equal(onlyHr.categories.external.available, false);
  assert.equal(onlyHr.externalMeasuredAutomatically, false);
  assert.equal(onlyHr.categories.perceived.value, 630);
  const manual = Football.build({ type: 'jogo', externalLoad: { sprints: 12, distanceKm: 8.2 }, rpe: 8, inicio: 0, fim: 90 * 60000 });
  assert.equal(manual.categories.external.source, 'manual');
  assert.equal(manual.categories.external.values.sprints, 12);
  assert.equal(manual.categories.cardiovascular.available, false);
  assert.equal(Football.build({ type: 'recuperacao' }).categories.perceived.available, false);
});

test('BLE: quadro válido, CRC inválido, fragmentação e concatenação', () => {
  function frame(cmd, sub, payload) {
    const body = [cmd, sub, 0, 0].concat(payload);
    body[2] = (body.length + 2) & 0xFF;
    body[3] = (body.length + 2) >> 8;
    const crc = Guard.crc16(body, 0, body.length);
    return body.concat([crc & 0xFF, crc >> 8]);
  }
  const ok = frame(0x05, 0x18, [1, 2, 3]);
  assert.equal(Guard.validateFrame(ok).ok, true);
  const corrupt = ok.slice(); corrupt[4] ^= 0x0F;
  assert.equal(Guard.validateFrame(corrupt).code, 'crc_mismatch');
  assert.equal(Guard.validateFrame([1, 2, 3]).code, 'too_short');
  assert.equal(Guard.validateFrame([1, 2, 0xFF, 0xFF, 0, 0]).code, 'too_large');
  const buffer = Guard.createFrameBuffer();
  assert.equal(buffer.push(ok.slice(0, 5)).accepted.length, 0, 'fragmento fica pendente');
  const fed = buffer.push(ok.slice(5).concat(ok, corrupt));
  assert.equal(fed.accepted.length, 2, 'concatenação separada e corrupção descartada');
  assert.ok(fed.invalid >= 1);
  const stats = buffer.stats();
  assert.ok(stats.received >= ok.length * 2);
  assert.ok(stats.droppedBytes >= 1);
});

test('BLE: fila de comandos evita ACK antigo, aplica timeout e cancela', async () => {
  const sent = [];
  const queue = Guard.createCommandQueue({ timeoutMs: 30, send: (bytes, item) => sent.push(item.token) });
  queue.enqueue({ bytes: [1, 2], expectedAck: [0x01, 0x0C], label: 'novo' });
  assert.equal(queue.ack([0x05, 0x80]), false, 'ACK de outra operação não confirma');
  assert.equal(queue.ack([0x01, 0x0C]), true);
  assert.equal(sent.length, 1);

  let rejected = 0;
  queue.enqueue({ bytes: [3], expectedAck: [9], reject: () => { rejected++; } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(rejected, 1, 'timeout rejeita e libera a fila');

  const cancelled = Guard.createCommandQueue({ send: () => {} });
  let rejects = 0;
  for (let i = 0; i < 3; i++) cancelled.enqueue({ bytes: [i], reject: () => { rejects++; } });
  assert.equal(cancelled.cancel(), 3);
  assert.equal(rejects, 3, 'ativo e pendentes são rejeitados');
});
