import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  toNumber, toInteger, parseTimestamp, validateHeartRate, validateRhr,
  validateHrv, validateSpo2, validateSleepHours, validateDeepSleep,
  validateAwakenings, validateSleepPercent, validateRpe, validateId,
  validateCoverage, sortUniqueTimestamps, dayKey
} from '../src/lib/validation';

describe('validation.toNumber / toInteger', () => {
  it('aceita número finito', () => assert.equal(toNumber(42), 42));
  it('rejeita NaN/Infinity', () => { assert.equal(toNumber(NaN), null); assert.equal(toNumber(Infinity), null); });
  it('rejeita string não numérica', () => assert.equal(toNumber('abc'), null));
  it('aceita vírgula como decimal', () => assert.equal(toNumber('1,76'), 1.76));
  it('nulo/vazio → null (ausência ≠ zero)', () => {
    assert.equal(toNumber(null), null); assert.equal(toNumber(''), null); assert.equal(toNumber(undefined), null);
  });
  it('toInteger rejeita fracionário', () => {
    assert.equal(toInteger('2.5'), null); assert.equal(toInteger(3), 3);
  });
});

describe('validation.validateHeartRate', () => {
  it('0 bpm é inválido (sinal sem trava do sensor)', () => assert.equal(validateHeartRate(0).ok, false));
  it('29 e 251 fora da faixa', () => { assert.equal(validateHeartRate(29).ok, false); assert.equal(validateHeartRate(251).ok, false); });
  it('75 válido', () => { const r = validateHeartRate(75); assert.equal(r.ok, true); assert.equal(r.value, 75); });
});

describe('validation.validateRhr', () => {
  it('0 inválido', () => assert.equal(validateRhr(0).ok, false));
  it('121 inválido', () => assert.equal(validateRhr(121).ok, false));
  it('50 válido', () => assert.equal(validateRhr(50).ok, true));
});

describe('validation.validateHrv', () => {
  it('0 é inválido (RMSSD zero é bio impossível)', () => assert.equal(validateHrv(0).ok, false));
  it('3 ms é suspeito/invalid', () => assert.equal(validateHrv(3).ok, false));
  it('260 ms é suspeito mas aceito com flag', () => {
    const r = validateHrv(260); assert.equal(r.ok, true); assert.equal(r.kind, 'suspicious');
  });
  it('50 ms válido', () => assert.equal(validateHrv(50).ok, true));
  it('501 ms inválido', () => assert.equal(validateHrv(501).ok, false));
});

describe('validation.validateSpo2', () => {
  it('97 válido', () => assert.equal(validateSpo2(97).ok, true));
  it('0 inválido', () => assert.equal(validateSpo2(0).ok, false));
  it('69 inválido', () => assert.equal(validateSpo2(69).ok, false));
});

describe('validation sono', () => {
  it('validateSleepHours rejeita 0', () => assert.equal(validateSleepHours(0).ok, false));
  it('validateDeepSleep rejeita profundo > total', () => assert.equal(validateDeepSleep(7, 8).ok, false));
  it('validateAwakenings rejeita negativo', () => assert.equal(validateAwakenings(-1).ok, false));
  it('validateSleepPercent 0-100', () => { assert.equal(validateSleepPercent(101).ok, false); assert.equal(validateSleepPercent(50).ok, true); });
});

describe('validation RPE', () => {
  it('7 válido', () => assert.equal(validateRpe(7).ok, true));
  it('11 inválido', () => assert.equal(validateRpe(11).ok, false));
});

describe('validation timestamps', () => {
  it('parseTimestamp ISO', () => assert.equal(typeof parseTimestamp('2026-04-15T10:00:00Z'), 'number'));
  it('não aceita números negativos', () => assert.equal(parseTimestamp(-1), null));
  it('dayKey', () => assert.equal(dayKey(new Date(2026, 3, 15, 14, 0).getTime()), '2026-04-15'));
});

describe('validation util', () => {
  it('validateCoverage clamp 0-1', () => { assert.equal(validateCoverage(30, 60), 0.5); assert.equal(validateCoverage(0, 60), 0); });
  it('sortUniqueTimestamps remove duplicatas', () => {
    const a = sortUniqueTimestamps([{t: 2}, {t: 1}, {t: 2}, {t: 3}]);
    assert.deepEqual(a.map(x => x.t), [1, 2, 3]);
  });
  it('validateId', () => { assert.equal(validateId('abc-1.2_x'), 'abc-1.2_x'); assert.equal(validateId('ab/../../c'), null); });
});
