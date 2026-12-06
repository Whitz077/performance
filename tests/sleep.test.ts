import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { explain, calculate, selfTest, SLEEP_VERSION, PILLAR_WEIGHTS } from '../src/lib/sleep';

const base = { sleep_hours: 8, deep_sleep: 1.76, awakenings: 0, sleep_hr_bpm: 50, rhr_bpm: 50, spo2_avg: 97 };

describe('sleep@2 — fórmula (compatível com a v1 quando os dados são completos)', () => {
  it('versão e natureza do modelo', () => {
    const r = explain(base, 8);
    assert.equal(SLEEP_VERSION, 'sleep@2');
    assert.equal(r.version, 'sleep@2');
    assert.equal(r.model, 'heuristic');
  });
  it('pesos dos cinco pilares somam 100', () => {
    assert.equal(Object.values(PILLAR_WEIGHTS).reduce((a, b) => a + b, 0), 100);
  });
  it('cenário completo = 100; teto de duração/profundo = 100', () => {
    assert.equal(calculate(base, 8), 100);
    assert.equal(calculate({ ...base, sleep_hours: 10, deep_sleep: 3 }, 8), 100);
  });
  it('soma ponderada documentada (6 h, 2 despertares, FC +4, SpO2 93) = 65', () => {
    assert.equal(calculate({ ...base, sleep_hours: 6, deep_sleep: 0.66, awakenings: 2, sleep_hr_bpm: 54, spo2_avg: 93 }, 8), 65);
  });
  it('limiares do pilar cardíaco: +2 → 10, >+2 → 7, +5 → 7, >+5 → 4, +10 → 4, >+10 → 1', () => {
    const at = (hr: number) => calculate({ ...base, sleep_hr_bpm: hr }, 8);
    assert.deepEqual([at(52), at(52.1), at(55), at(55.1), at(60), at(60.1)], [100, 97, 97, 94, 94, 91]);
  });
  it('limiares de SpO2: 95 → 10, 94,9 → 6, 92 → 6, 91,9 → 2', () => {
    const at = (v: number) => calculate({ ...base, spo2_avg: v }, 8);
    assert.deepEqual([at(95), at(94.9), at(92), at(91.9)], [100, 96, 96, 92]);
  });
  it('sono profundo = 0 é dado válido (não é ausência): nota 75', () => {
    assert.equal(calculate({ ...base, deep_sleep: 0 }, 8), 75);
  });
  it('despertares = 0 informado conta; despertares ausente NÃO vira zero', () => {
    assert.equal(calculate(base, 8), 100);
    const { awakenings: _omit, ...semAwk } = base;
    const r = explain(semAwk, 8);
    assert.equal(r.score, null);
    assert.deepEqual(r.missingPillars, ['stability']);
    assert.equal(r.components.stability.quality, 'missing');
  });
  it('vírgula decimal e textos numéricos são aceitos', () => {
    assert.equal(calculate({ ...base, sleep_hours: '8', deep_sleep: '1,76', awakenings: '0', spo2_avg: '97,5' }, '8'), 100);
  });
});

describe('sleep@2 — dados inválidos tornam a nota indisponível (nunca nota enganosa)', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['horas = 0', { sleep_hours: 0, deep_sleep: 0 }], ['sono profundo > total', { deep_sleep: 9 }],
    ['sono profundo negativo', { deep_sleep: -1 }], ['despertares negativos', { awakenings: -1 }],
    ['despertares fracionários', { awakenings: 1.5 }], ['FC do sono 0 bpm (sensor sem trava)', { sleep_hr_bpm: 0 }],
    ['FCR 0', { rhr_bpm: 0 }], ['SpO2 > 100', { spo2_avg: 100.1 }], ['texto não numérico', { sleep_hours: '8h' }]
  ];
  for (const [name, patch] of cases) {
    it(name, () => {
      const r = explain({ ...base, ...patch }, 8);
      assert.equal(r.score, null);
      assert.equal(r.partialEstimate, null);
      assert.equal(r.suspicious, true);
      assert.match(r.reason, /indisponível/);
    });
  }
});

describe('sleep@2 — pontuação parcial nunca parece completa', () => {
  it('3 pilares (sem FC do sono, FCR e SpO2): nota null, estimativa parcial separada, pilares ausentes listados', () => {
    const r = explain({ sleep_hours: 8, deep_sleep: 1.76, awakenings: 0 }, 8);
    assert.equal(r.score, null);
    assert.equal(r.pillars, null);
    assert.equal(r.partial, true);
    assert.equal(r.partialEstimate, 100);
    assert.deepEqual(r.availablePillars, ['duration', 'deepSleep', 'stability']);
    assert.deepEqual(r.missingPillars, ['cardiac', 'oxygen']);
    assert.equal(r.coverage, 0.6);
    assert.match(r.reason, /Estimativa parcial \(não salva/);
    assert.match(r.reason, /3 de 5 pilares/);
  });
  it('menos de 3 pilares: sem nota e sem estimativa', () => {
    const r = explain({ sleep_hours: 8 }, 8);
    assert.equal(r.score, null);
    assert.equal(r.partialEstimate, null);
    assert.equal(r.availablePillars.length, 1);
  });
  it('só duração + profundo + estabilidade com nota baixa: a estimativa parcial reflete os dados, não 100 artificial', () => {
    const r = explain({ sleep_hours: 4, deep_sleep: 0.2, awakenings: 4 }, 8);
    assert.equal(r.score, null);
    assert.ok(r.partialEstimate !== null && r.partialEstimate < 60, 'estimativa=' + r.partialEstimate);
  });
});

describe('sleep@2 — meta de sono', () => {
  it('sem meta configurada a nota é indisponível (não assume 8 h silenciosamente)', () => {
    for (const goal of [null, undefined, '', 0, -1, 25, 'abc']) {
      const r = explain(base, goal);
      assert.equal(r.score, null, 'meta=' + String(goal));
      assert.equal(r.goalSource, 'missing');
      assert.deepEqual(r.missingPillars, ['duration']);
      assert.match(r.reason, /meta de sono/i);
    }
  });
  it('referência padrão passada explicitamente é identificada como "default"', () => {
    const r = explain(base, 8, { goalSource: 'default' });
    assert.equal(r.score, 100);
    assert.equal(r.goalSource, 'default');
    assert.match(r.reason, /Meta padrão de 8 h/);
  });
  it('meta individual é identificada como "configured" e não gera aviso', () => {
    const r = explain(base, 7.5);
    assert.equal(r.goalSource, 'configured');
    assert.equal(r.reason, '');
  });
});

describe('sleep@2 — selfTest embutido', () => {
  it('todos os casos de selfTest passam (valores esperados fixos)', () => {
    const results = selfTest();
    assert.ok(results.length >= 30);
    for (const r of results) assert.equal(r.passed, true, r.test + ' esperado=' + r.expected + ' obtido=' + r.actual);
  });
});
