/* Testes do esforço por atividade (LoopEffort) e do motor diário (LoopStrain).
   Todas as leituras são SINTÉTICAS e identificadas como tal. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineScript, loadLoopModules } from './module-loader.mjs';

const context = loadLoopModules();
const E = context.window.LoopEffort;
const S = context.window.LoopStrain;
const T0 = new Date(2026, 5, 6).getTime();
const DAY = '2026-06-06';
const DAY_MS = 86400000;

function samples(start, count, fc, stepMs = 5000) {
  const out = [];
  for (let i = 0; i < count; i++) out.push({ t: start + i * stepMs, fc });
  return out;
}
function sources(extra = {}) {
  return Object.assign({ saude: [], sessoes: [], atividades: [], noites: [], metricas: [{ recorded_on: DAY, rhr_bpm: 45 }] }, extra);
}

test('LoopEffort: versão, nomenclatura e escala proprietária', () => {
  assert.equal(E.VERSION, 'loop-esforco@2');
  const analysis = E.analyze(samples(T0 + 60 * 60000, 360, 150), T0 + 60 * 60000, T0 + 120 * 60000);
  const record = E.compute(analysis, 5);
  assert.equal(record.versao, 'loop-esforco@2');
  assert.equal(record.formulaVersao, 'edwards-adaptado@2');
  assert.equal(record.escalaProprietaria, true);
  assert.match(record.metodo.cardiovascular, /Edwards adaptado/);
  assert.match(record.metodo.score, /não é Strain da WHOOP/);
  assert.ok(record.pontuacao >= 0 && record.pontuacao <= 21);
});

test('LoopEffort: sem RPE é pendente, não zero', () => {
  const inicio = T0 + 60 * 60000;
  const analysis = E.analyze(samples(inicio, 360, 150), inicio, inicio + 30 * 60000);
  const record = E.compute(analysis, null);
  assert.equal(record.modo, 'pendente_rpe');
  assert.equal(record.pontuacao, null);
  assert.equal(record.L, null);
  assert.equal(record.incompleto, true);
});

test('LoopEffort: FC zero/inválida não conta e pico isolado é filtrado', () => {
  const inicio = T0 + 60 * 60000;
  const data = samples(inicio, 120, 140);
  data.push({ t: inicio + 5 * 60000, fc: 0 });
  data.push({ t: inicio + 6 * 60000, fc: 250 });
  const analysis = E.analyze(data, inicio, inicio + 120 * 60000);
  const record = E.compute(analysis, 4);
  assert.ok(analysis.invalid >= 1);
  assert.ok(record.pontuacao >= 0 && record.pontuacao <= 21);
  const spike = samples(inicio, 3, 100);
  spike[1].fc = 190;
  assert.equal(E.analyze(spike, inicio, inicio + 60000).spikes, 1);
});

test('LoopEffort: propriedades com 300 sessões aleatórias sintéticas', () => {
  for (let run = 0; run < 300; run++) {
    const minutes = 1 + Math.floor(Math.random() * 720);
    const count = Math.max(2, Math.floor(minutes * 12));
    const fc = 30 + Math.floor(Math.random() * 210);
    const inicio = T0 + Math.floor(Math.random() * 20) * 60000;
    const analysis = E.analyze(samples(inicio, count, fc, 5000), inicio, inicio + minutes * 60000);
    const record = E.compute(analysis, Math.random() < 0.2 ? null : Math.random() * 10);
    assert.ok(record.pontuacao === null || (record.pontuacao >= 0 && record.pontuacao <= 21));
    assert.ok(record.cobertura >= 0 && record.cobertura <= 1);
    assert.equal(Number.isNaN(record.L), false);
  }
});

test('LoopStrain: FCR zero/inválida não é usada como referência', () => {
  const start = T0 + 600 * 60000;
  const rec = S.computeDay(DAY, {
    now: T0 + DAY_MS,
    sources: sources({
      saude: Array.from({ length: 60 }, (_, i) => ({ timestamp: start + i * 60000, fc: 150 })),
      metricas: [{ recorded_on: DAY, rhr_bpm: 0 }]
    })
  });
  assert.equal(rec.pontuacao, null);
  assert.equal(rec.parametros.fcrUtilizavel, false);
  assert.equal(rec.parametros.fcRepousoFonte, 'ausente');
  assert.match(rec.motivo, /FCR|FC de repouso|indisponível/i);
});

test('LoopStrain: FCR medida permite cálculo e fica registrada com procedência', () => {
  const start = T0 + 600 * 60000;
  const rec = S.computeDay(DAY, {
    now: T0 + DAY_MS,
    sources: sources({ saude: Array.from({ length: 60 }, (_, i) => ({ timestamp: start + i * 60000, fc: 150 })) })
  });
  assert.ok(rec.pontuacao > 0);
  assert.equal(rec.parametros.fcRepousoFonte, 'metrica');
  assert.equal(rec.parametros.fcRepousoEstimada, false);
  assert.equal(rec.parametros.fcrUtilizavel, true);
  assert.equal(rec.formulaVersao, 'trimp-banister@3');
});

test('LoopStrain: noite antiga (>3 dias) não é usada silenciosamente', () => {
  const start = T0 + 600 * 60000;
  const rec = S.computeDay(DAY, {
    now: T0 + DAY_MS,
    sources: sources({
      saude: Array.from({ length: 60 }, (_, i) => ({ timestamp: start + i * 60000, fc: 150 })),
      metricas: [],
      noites: [{ fim: T0 - 5 * DAY_MS, fcRepouso: 45 }]
    })
  });
  assert.equal(rec.parametros.fcRepousoFonte, 'ausente');
  assert.equal(rec.pontuacao, null);
});

test('LoopStrain: FCR estimada exige cobertura alta e é sinalizada como estimativa', () => {
  const low = S.computeDay(DAY, {
    now: T0 + DAY_MS,
    sources: sources({
      metricas: [],
      saude: Array.from({ length: 150 }, (_, i) => ({ timestamp: T0 + (300 + i) * 60000, fc: 120 + (i % 3) }))
    })
  });
  assert.equal(low.parametros.fcRepousoFonte, 'ausente', '2,5 h não bastam para estimar FCR');

  const high = S.computeDay(DAY, {
    now: T0 + DAY_MS,
    sources: sources({
      metricas: [],
      saude: Array.from({ length: 400 }, (_, i) => ({ timestamp: T0 + (300 + i) * 60000, fc: i < 390 ? 90 : 150 }))
    })
  });
  assert.equal(high.parametros.fcRepousoFonte, 'estimada');
  assert.equal(high.parametros.fcRepousoEstimada, true);
  assert.equal(high.parametros.fcRepousoConfiavel, false);
  assert.ok(high.pontuacao !== null);
  assert.equal(high.estimado, true);
  assert.match(high.motivo, /estimulada|estimada/i);
});

test('LoopStrain: reserva de FC implausível bloqueia o cálculo', () => {
  const params = S.setParams({ fcMaxima: 100 });
  S.setParams({ K: params.K });
  const start = T0 + 600 * 60000;
  const rec = S.computeDay(DAY, {
    now: T0 + DAY_MS,
    sources: sources({
      metricas: [{ recorded_on: DAY, rhr_bpm: 80 }],
      saude: Array.from({ length: 60 }, (_, i) => ({ timestamp: start + i * 60000, fc: 95 }))
    })
  });
  assert.equal(rec.pontuacao, null);
  assert.equal(rec.parametros.reservaFc, 20);
  assert.match(rec.motivo, /Reserva de FC implausível/);
  S.setParams({ fcMaxima: null, K: null });
});

test('LoopStrain: sessão que atravessa a meia-noite é recortada por dia', () => {
  const sessionStart = T0 - 60 * 60000;              // 23:00 do dia anterior
  const sessionEnd = T0 + 60 * 60000;                // 01:00 do dia avaliado
  const hr = [];
  for (let ms = 0; ms <= 120 * 60000; ms += 5000) hr.push([sessionStart + ms, 150]);
  const sessao = { id: 'meia-noite', sportLabel: 'Futebol', inicio: sessionStart, fim: sessionEnd, hr };
  const dayOne = S.computeDay(DAY, { now: T0 + DAY_MS, sources: sources({ sessoes: [sessao] }) });
  const previousDay = S.computeDay('2026-06-05', { now: T0 + DAY_MS, sources: sources({ sessoes: [sessao] }) });
  assert.equal(dayOne.atividades.length, 1);
  assert.equal(previousDay.atividades.length, 1);
  assert.ok(dayOne.atividades[0].duracaoMin <= 60.1, 'não inclui a hora do dia anterior');
  assert.ok(previousDay.atividades[0].duracaoMin <= 60.1, 'não inclui a hora do dia seguinte');
  assert.ok(dayOne.zonasMin.z1 + dayOne.zonasMin.z2 + dayOne.zonasMin.z3 + dayOne.zonasMin.z4 + dayOne.zonasMin.z5 <= 60.5);
});

test('LoopStrain: parâmetros versionados e registro legível', () => {
  const params = S.getParams();
  assert.equal(params.paramsVersion, 2);
  assert.equal(params.formulaVersion, 'trimp-banister@3');
  assert.equal(S.VERSION, 'loop-strain@3');
  assert.equal(S.getDay(DAY), S.getDay(DAY));
});

test('LoopStrain: estresse — 20 mil leituras em um dia sem travar', () => {
  const readings = [];
  for (let i = 0; i < 20000; i++) readings.push({ timestamp: T0 + i * 4000, fc: 90 + (i % 80) });
  const started = Date.now();
  const rec = S.computeDay(DAY, { now: T0 + DAY_MS, sources: sources({ saude: readings }) });
  const elapsed = Date.now() - started;
  assert.ok(rec.pontuacao === null || (rec.pontuacao >= 0 && rec.pontuacao <= 21));
  assert.equal(Number.isNaN(rec.cargaTrimp), false);
  assert.ok(elapsed < 8000, 'processamento levou ' + elapsed + ' ms');
});
