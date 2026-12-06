import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  explain, calculate, RECOVERY_VERSION, baselineRecords, stats, scoreFromZ,
  WINDOW_DAYS, MIN_WINDOW_RECORDS, MIN_TOTAL_HISTORY
} from '../src/lib/recovery';
const fromZ = scoreFromZ;
import type { MetricRecord } from '../src/lib/recovery';

const DAY = 86_400_000;
const zero = Date.UTC(2026, 0, 1);
function rec(off: number, v: Partial<MetricRecord> = {}): MetricRecord {
  return { id: 'r' + off, recorded_at: new Date(zero + off * DAY).toISOString(), ...v };
}

describe('recovery@2 — rejeita "80 falso"', () => {
  const today = rec(60, { hrv_ms: 55, rhr_bpm: 51, 'sleep_%': 85 });

  it('VERSION é recovery@2', () => assert.equal(RECOVERY_VERSION, 'recovery@2'));
  it('sem histórico → null', () => assert.equal(calculate(null, null), null));
  it('um único registro → null (NÃO 80)', () => {
    const r = explain([today], today);
    assert.equal(r.score, null);
    assert.equal(r.sufficient, false);
    assert.equal(r.baselineSource, 'current');
    assert.match(r.reason, /Sem hist[oó]rico anterior/);
  });
  it('2 registros anteriores (< MIN_TOTAL_HISTORY = 3) → null', () => {
    const hist = [rec(0, { hrv_ms: 50, rhr_bpm: 52 }), rec(1, { hrv_ms: 52, rhr_bpm: 51 }), today];
    const r = explain(hist, today);
    assert.equal(r.sufficient, false);
    assert.equal(r.score, null);
    assert.equal(r.baselineSource, 'fallback');
  });
  it('≥ MIN_WINDOW_RECORDS na janela de 30 dias → pontua', () => {
    const hist: MetricRecord[] = [];
    for (let i = 0; i < 6; i++) hist.push(rec(54 + i, { hrv_ms: 50 + (i % 5), rhr_bpm: 50 + (i % 3) }));
    hist.push(today);
    const r = explain(hist, today);
    assert.equal(r.baselineSource, 'window');
    assert.equal(r.sufficient, true);
    assert.ok(typeof r.score === 'number' && r.score >= 0 && r.score <= 100);
  });
  it('HRV=0 é descartada (não entra como componente)', () => {
    const hist: MetricRecord[] = [];
    for (let i = 0; i < 6; i++) hist.push(rec(54 + i, { hrv_ms: 50, rhr_bpm: 50 }));
    const todayZero = rec(60, { hrv_ms: 0, rhr_bpm: 51, 'sleep_%': 80 });
    hist.push(todayZero);
    const r = explain(hist, todayZero);
    const hrv = r.components?.find(c => c.key === 'hrv');
    assert.equal(hrv?.available, false);
  });
  it('HRV=3 ms é inválida (suspeita fisiológica)', () => {
    const hist: MetricRecord[] = [];
    for (let i = 0; i < 6; i++) hist.push(rec(54 + i, { hrv_ms: 50, rhr_bpm: 50 }));
    const bad = rec(60, { hrv_ms: 3, rhr_bpm: 51, 'sleep_%': 80 });
    hist.push(bad);
    const r = explain(hist, bad);
    const hrv = r.components?.find(c => c.key === 'hrv');
    assert.equal(hrv?.available, false);
  });
  it('só pontuação de sono sem HRV/FCR → score null', () => {
    const hist = [rec(0, { 'sleep_%': 70 }), rec(1, { 'sleep_%': 72 }), rec(2, { 'sleep_%': 71 }), today];
    const r = explain(hist, today);
    assert.equal(r.score, null);
    assert.match(r.reason, /Baseline insuficiente/);
  });
  it('zona verde/amarela/vermelha', () => {
    assert.equal(fromZ(0, true) >= 67, true);       // z=0 → 80 → verde
    assert.equal(fromZ(-3, true) < 34, true);      // -3 desvios → 35 → amarelo? Na verdade 80-45=35, que é amarelo (≥34)
    assert.equal(fromZ(-5, true), 0);              // satura em 0
  });
  it('stats com piso HRV de 3 ms e FCR de 1 bpm', () => {
    const s = stats([50, 51, 50, 52], 'hrv');
    assert.ok(s); assert.ok(s.sdUsed >= 3);
    const r = stats([50, 51, 50, 52], 'rhr');
    assert.ok(r); assert.ok(r.sdUsed >= 1);
  });
  it('constantes de janela não foram alteradas', () => {
    assert.equal(WINDOW_DAYS, 30);
    assert.equal(MIN_WINDOW_RECORDS, 5);
    assert.equal(MIN_TOTAL_HISTORY, 3);
  });
  it('baselineRecords separa corretamente janela/fallback/current', () => {
    const today = rec(100);
    const w = [];
    for (let i = 0; i < 6; i++) w.push(rec(94 + i, { hrv_ms: 50, rhr_bpm: 50 }));
    const b1 = baselineRecords(w, today);
    assert.equal(b1.source, 'window');
    const b2 = baselineRecords([rec(0), rec(1), rec(2)], today);
    assert.equal(b2.source, 'fallback');
    assert.equal(b2.sufficient, true);   // 3 ≥ MIN_TOTAL_HISTORY
    const b3 = baselineRecords([], today);
    assert.equal(b3.source, 'current');
    assert.equal(b3.sufficient, false);
  });
});
