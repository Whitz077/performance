import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { explain, calculate, SLEEP_VERSION } from '../src/lib/sleep';

describe('sleep@2 — básico', () => {
  const base = { sleep_hours: 8, deep_sleep: 1.76, awakenings: 0, sleep_hr_bpm: 50, rhr_bpm: 50, spo2_avg: 97 };

  it('VERSION é sleep@2', () => assert.equal(SLEEP_VERSION, 'sleep@2'));
  it('cenário perfeito dá 100', () => assert.equal(calculate(base, 8), 100));
  it('sono perfeito de 10h com profundo 3h teto 100', () => assert.equal(calculate({ ...base, sleep_hours: 10, deep_sleep: 3 }, 8), 100));
  it('cenário típico 6h conforme documentado → 65', () => {
    assert.equal(calculate({ ...base, sleep_hours: 6, deep_sleep: 0.66, awakenings: 2, sleep_hr_bpm: 54, spo2_avg: 93 }, 8), 65);
  });
  it('sono profundo zero é válido (dá 75, não nulo)', () => assert.equal(calculate({ ...base, deep_sleep: 0 }, 8), 75));
  it('horas zero fornecido → nulo (valor inválido)', () => assert.equal(calculate({ ...base, sleep_hours: 0, deep_sleep: 0 }, 8), null));
  it('profundo > total → nulo (inconsistência fornecida)', () => assert.equal(calculate({ ...base, deep_sleep: 9 }, 8), null));
  it('FC do sono 0 fornecida → nulo (valor inválido)', () => {
    const r = explain({ ...base, sleep_hr_bpm: 0 }, 8);
    assert.equal(r.score, null);
    assert.equal(r.suspicious, true);
  });
  it('SpO2 94,9 → zona intermediária (6 pts de oxigênio)', () => {
    assert.equal(calculate({ ...base, spo2_avg: 94.9 }, 8), 96);
  });
  it('SpO2 91,9 → zona inferior (2 pts de oxigênio) com peso 10', () => {
    assert.equal(calculate({ ...base, spo2_avg: 91.9 }, 8), 92);
  });
  it('despertares negativos fornecidos → nulo', () => assert.equal(calculate({ ...base, awakenings: -1 }, 8), null));
  it('apenas duração (sem profundo/estab/cardiaco/o2) → nulo (cobertura < 3 pilares)', () => {
    const r = explain({ sleep_hours: 8 }, 8);
    assert.equal(r.score, null);
  });
  it('vírgula como decimal', () => {
    assert.equal(calculate({ ...base, deep_sleep: '1,76', spo2_avg: '97,5' }, 8), 100);
  });
  it('sem meta ainda calcula com 8h padrão (parcial)', () => {
    const r = explain(base, null);
    assert.equal(r.score, 100);
    assert.equal(r.partial, false);
    assert.match(r.reason, /Meta de sono não informada/);
  });
  it('coverage é fração de pilares disponíveis', () => {
    const r = explain({ ...base, spo2_avg: null }, 8);
    assert.ok(r.coverage >= 0.79 && r.coverage <= 0.81);
  });
});
