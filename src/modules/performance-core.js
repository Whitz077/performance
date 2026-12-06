/* ============================================================================
   Loop · Núcleo de bem-estar: Sono e Recuperação
   Fonte modular (src/modules/performance-core.js). Injetado no index.html pelo
   script scripts/sync-inline-modules.mjs (id="performance-core-module").

   Importante: estas pontuações são índices internos do aplicativo, derivados de
   dados de um wearable de consumo. Não são diagnóstico, não foram validadas
   clinicamente e não equivalem a métricas de fabricantes como a WHOOP.
   ============================================================================ */
(function (global) {
  'use strict';

  var I = global.LoopIntegrity || null;
  var DAY_MS = 86400000;

  function number(value) {
    if (I && typeof I.number === 'function') return I.number(value);
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value.trim()) return null;
    var text = value.trim().replace(',', '.');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
    var result = Number(text);
    return Number.isFinite(result) ? result : null;
  }
  function clamp(value, min, max) { return Math.min(Math.max(value, min), max); }
  function round(value, digits) { var f = Math.pow(10, digits === undefined ? 1 : digits); return Math.round(value * f) / f; }
  function median(values) {
    if (!values.length) return null;
    var ordered = values.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(ordered.length / 2);
    return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
  }

  /* ==========================================================================
     SONO · performance-sleep@2
     Pontuação 0–100 com cinco pilares de pesos fixos:
       duração 40 · sono profundo 25 · estabilidade 15 · cardíaco 10 · oxigenação 10
     Nenhum peso é redistribuído. Se algum pilar obrigatório estiver ausente ou
     inválido, a pontuação é indisponível — ausência não vira zero.
     ========================================================================== */
  var Sleep = (function () {
    var VERSION = 'performance-sleep@2';
    var FORMULA = '40·duração + 25·profundo + 15·estabilidade + 10·cardíaco + 10·oxigenação';
    var PILLARS = Object.freeze({
      duration: Object.freeze({ key: 'duration', label: 'Duração', weight: 40 }),
      deepSleep: Object.freeze({ key: 'deepSleep', label: 'Sono profundo', weight: 25 }),
      stability: Object.freeze({ key: 'stability', label: 'Estabilidade', weight: 15 }),
      cardiac: Object.freeze({ key: 'cardiac', label: 'Cardíaco', weight: 10 }),
      oxygen: Object.freeze({ key: 'oxygen', label: 'Oxigenação', weight: 10 })
    });

    function availabilityOf(source) {
      var rhr = number(source && source.rhr_bpm);
      return {
        duration: number(source && source.sleep_hours) !== null,
        deepSleep: number(source && source.deep_sleep) !== null,
        stability: number(source && source.awakenings) !== null,
        cardiac: number(source && source.sleep_hr_bpm) !== null && rhr !== null,
        oxygen: number(source && source.spo2_avg) !== null
      };
    }

    function explain(metrics, sleepGoal, options) {
      var source = metrics || {};
      var opts = options || {};
      var coverageInfo = I ? I.coverageState(source.sleep_coverage, opts.minCoverage === undefined ? 0.5 : opts.minCoverage)
        : { value: null, state: 'unknown', sufficient: null, reason: 'cobertura não informada' };
      var estimated = Boolean(source.sleep_estimated === true || source.estimated === true);
      var available = availabilityOf(source);
      var missing = [];
      var issues = [];
      var hours = number(source.sleep_hours);
      var goal = number(sleepGoal);
      var deep = number(source.deep_sleep);
      var awakenings = number(source.awakenings);
      var sleepHR = number(source.sleep_hr_bpm);
      var restingHR = number(source.rhr_bpm);
      var oxygen = number(source.spo2_avg);

      if (goal === null || goal <= 0 || goal > 24) { missing.push('meta de sono maior que zero'); issues.push({ code: 'goal_invalid', severity: 'error', message: 'meta de sono ausente ou fora de 0–24 h' }); }
      if (hours === null || hours <= 0 || hours > 24) { missing.push('horas de sono maiores que zero'); issues.push({ code: 'hours_invalid', severity: 'error', message: 'horas de sono ausentes ou fora de 0–24 h' }); }
      else if (hours > 16) issues.push({ code: 'hours_suspect', severity: 'warning', message: 'duração de sono acima de 16 h é atípica' });
      if (deep === null || deep < 0 || deep > 24) { missing.push('horas de sono profundo'); issues.push({ code: 'deep_invalid', severity: 'error', message: 'sono profundo ausente ou fora de 0–24 h' }); }
      if (awakenings === null || awakenings < 0 || !Number.isInteger(awakenings) || awakenings > 100) { missing.push('número inteiro de despertares'); issues.push({ code: 'awakenings_invalid', severity: 'error', message: 'despertares ausentes, fracionários ou fora de 0–100' }); }
      else if (awakenings > 20) issues.push({ code: 'awakenings_suspect', severity: 'warning', message: 'número de despertares atípico' });
      if (sleepHR === null || sleepHR < 30 || sleepHR > 250) { missing.push('FC do sono entre 30 e 250 bpm'); issues.push({ code: 'sleep_hr_invalid', severity: 'error', message: 'FC do sono ausente ou fora de 30–250 bpm' }); }
      if (restingHR === null || restingHR < 20 || restingHR > 250) { missing.push('FCR entre 20 e 250 bpm'); issues.push({ code: 'rhr_invalid', severity: 'error', message: 'FCR ausente ou fora de 20–250 bpm' }); }
      if (oxygen === null || oxygen < 50 || oxygen > 100) { missing.push('oxigenação entre 50% e 100%'); issues.push({ code: 'spo2_invalid', severity: 'error', message: 'oxigenação ausente ou fora de 50–100%' }); }

      // Coerência entre total, estágios e janela.
      if (deep !== null && hours !== null && deep > hours) {
        missing.push('sono profundo coerente com o total');
        issues.push({ code: 'deep_over_total', severity: 'error', message: 'sono profundo não pode superar o total dormido' });
      }
      var rem = number(source.rem_sleep);
      var light = number(source.light_sleep);
      if (rem !== null && hours !== null && (rem < 0 || rem > hours)) issues.push({ code: 'rem_invalid', severity: 'error', message: 'REM fora da duração total' });
      if (light !== null && hours !== null && (light < 0 || light > hours)) issues.push({ code: 'light_invalid', severity: 'error', message: 'sono leve fora da duração total' });
      if (deep !== null && rem !== null && hours !== null && deep + rem > hours + 0.01) issues.push({ code: 'stages_over_total', severity: 'error', message: 'profundo + REM superam o total dormido' });
      var start = I ? I.timestamp(source.sleep_start) : { status: 'invalid', ms: null };
      var end = I ? I.timestamp(source.sleep_end) : { status: 'invalid', ms: null };
      var windowHours = null;
      if (start.status === 'valid' && end.status === 'valid') {
        windowHours = (end.ms - start.ms) / 3600000;
        if (windowHours <= 0) windowHours += 24; // atravessa a meia-noite
        if (!(windowHours > 0) || windowHours > 24) issues.push({ code: 'window_invalid', severity: 'error', message: 'janela de sono inválida' });
        else if (hours !== null && Math.abs(windowHours - hours) > 1.5) issues.push({ code: 'window_mismatch', severity: 'warning', message: 'janela de sono difere da duração em mais de 1,5 h' });
      }
      if (coverageInfo.state === 'invalid') issues.push({ code: 'coverage_invalid', severity: 'error', message: coverageInfo.reason });
      if (coverageInfo.state === 'insufficient') issues.push({ code: 'coverage_insufficient', severity: 'error', message: 'cobertura do sono abaixo de 50%; a pontuação não é calculada' });

      var hasError = issues.some(function (i) { return i.severity === 'error'; });
      if (hasError) {
        return {
          version: VERSION, formula: FORMULA, score: null, pillars: null,
          available: available, missing: missing, issues: issues,
          coverage: coverageInfo, estimated: estimated,
          windowHours: windowHours === null ? null : round(windowHours, 2),
          quality: 'unavailable', provisional: true,
          reason: 'Pontuação de sono indisponível: ' + (issues.filter(function (i) { return i.severity === 'error'; }).map(function (i) { return i.message; }).join('; ')) + '.'
        };
      }

      var delta = sleepHR - restingHR;
      var pillars = {
        duration: Math.min(hours / goal, 1) * PILLARS.duration.weight,
        deepSleep: Math.min((deep / hours) / 0.22, 1) * PILLARS.deepSleep.weight,
        stability: Math.max(PILLARS.stability.weight - awakenings * 3, 0),
        cardiac: delta <= 2 ? 10 : delta <= 5 ? 7 : delta <= 10 ? 4 : 1,
        oxygen: oxygen >= 95 ? 10 : oxygen >= 92 ? 6 : 2
      };
      var total = pillars.duration + pillars.deepSleep + pillars.stability + pillars.cardiac + pillars.oxygen;
      var score = Math.max(0, Math.min(100, Math.round(total)));
      var warnings = issues.filter(function (i) { return i.severity === 'warning'; });
      var notes = [];
      if (warnings.length) notes.push('Atenção: ' + warnings.map(function (i) { return i.message; }).join('; ') + '.');
      if (coverageInfo.state === 'unknown') notes.push('Cobertura do sono não informada; ela não foi assumida como 100%.');
      if (estimated) notes.push('Os dados foram marcados como estimados, não como medição validada.');
      return {
        version: VERSION, formula: FORMULA,
        score: score, pillars: pillars,
        available: available, missing: [], issues: issues,
        coverage: coverageInfo, estimated: estimated,
        windowHours: windowHours === null ? null : round(windowHours, 2),
        quality: estimated ? 'estimated' : warnings.length ? 'suspect' : 'valid',
        provisional: estimated || warnings.length > 0,
        reason: notes.join(' ')
      };
    }

    function calculate(metrics, sleepGoal, options) { return explain(metrics, sleepGoal, options).score; }

    function selfTest() {
      var base = { sleep_hours: 8, deep_sleep: 1.76, awakenings: 0, sleep_hr_bpm: 50, rhr_bpm: 50, spo2_avg: 97 };
      var tests = [
        ['Todos os pilares completos', {}, 8, 100],
        ['Soma ponderada e arredondamento final', { sleep_hours: 6, deep_sleep: 0.66, awakenings: 2, sleep_hr_bpm: 54, spo2_avg: 93 }, 8, 65],
        ['FC em +2 não penaliza', { sleep_hr_bpm: 52 }, 8, 100],
        ['FC acima de +2 penaliza', { sleep_hr_bpm: 52.1 }, 8, 97],
        ['SpO2 em 95 não penaliza', { spo2_avg: 95 }, 8, 100],
        ['Sono profundo zero é válido', { deep_sleep: 0 }, 8, 75],
        ['Sem meta é indisponível', {}, null, null],
        ['Horas zero são ausência', { sleep_hours: 0, deep_sleep: 0 }, 8, null],
        ['Profundo maior que total é inválido', { deep_sleep: 9 }, 8, null],
        ['SpO2 acima de 100 é inválida', { spo2_avg: 100.1 }, 8, null],
        ['SpO2 ausente não vira zero', { spo2_avg: null }, 8, null],
        ['Despertares fracionários são inválidos', { awakenings: 1.5 }, 8, null],
        ['Despertares ausentes são ausência', { awakenings: '' }, 8, null],
        ['Números com vírgula', { sleep_hours: '8', deep_sleep: '1,76', awakenings: '0', spo2_avg: '97,5' }, '8', 100],
        ['VFC não participa do sono', { hrv_ms: 0 }, 8, 100],
        ['Cobertura baixa bloqueia pontuação', { sleep_coverage: 0.2 }, 8, null],
        ['Cobertura desconhecida não vira 100%', {}, 8, 100],
        ['Estimado é sinalizado', { sleep_estimated: true }, 8, 100],
        ['REM coerente é aceito', { rem_sleep: 1.5 }, 8, 100],
        ['REM maior que total é rejeitado', { rem_sleep: 9 }, 8, null]
      ];
      return tests.map(function (test) {
        var source = Object.assign({}, base, test[1]);
        var info = explain(source, test[2]);
        var actual = info.score;
        var passed = actual === test[3];
        if (test[1].sleep_estimated && !info.provisional) passed = false;
        if (test[1].sleep_coverage === undefined && info.coverage.state !== 'unknown') passed = false;
        return { test: test[0], expected: test[3], actual: actual, passed: passed };
      });
    }

    return Object.freeze({
      VERSION: VERSION, FORMULA: FORMULA, PILLARS: PILLARS,
      explain: explain, calculate: calculate, number: number, availabilityOf: availabilityOf, selfTest: selfTest
    });
  })();

  /* ==========================================================================
     RECUPERAÇÃO · performance-recovery@2
     Regras de referência (explícitas e conservadoras):
       - janela: somente os 30 dias civis anteriores ao dia avaliado;
       - mínimo: 5 registros válidos e 7 dias cobertos na janela;
       - dados fora da janela NÃO são usados como fallback silencioso;
       - VFC zero é ausência; valores suspeitos não entram na referência;
       - estatística robusta: mediana + MAD (com piso de 3 ms / 1 bpm);
       - pontuação = 80 + 15·z na direção favorável, limitada a 0–100;
       - pesos fixos 50% VFC, 25% FCR, 25% sono; sem redistribuição. Se um
         componente obrigatório não tiver base válida, a pontuação fica
         indisponível com motivo explícito.
     ========================================================================== */
  var Recovery = (function () {
    var VERSION = 'performance-recovery@2';
    var FORMULA = '80 + 15·z_normalizado · pesos fixos VFC 50% + FCR 25% + sono 25%';
    var WINDOW_DAYS = 30;
    var MIN_WINDOW_RECORDS = 5;
    var MIN_WINDOW_SPAN_DAYS = 7;
    var MAX_AGE_DAYS = 30;
    var Z_BASE = 80;
    var Z_FACTOR = 15;
    var Z_MIN = 0;
    var Z_MAX = 100;
    var Z_CLAMP = 4;
    var SD_FLOOR = Object.freeze({ hrv: 3.0, rhr: 1.0 });
    var WEIGHTS = Object.freeze({ hrv: 0.5, rhr: 0.25, sleep: 0.25 });
    var ZONES = Object.freeze({
      green: { label: 'Verde', color: '#1aec03', min: 67 },
      yellow: { label: 'Amarelo', color: '#ffde02', min: 34 },
      red: { label: 'Vermelho', color: '#ca031b', min: 0 }
    });

    function timestamp(metric) {
      if (I) {
        var parsed = I.timestamp(metric && (metric.recorded_at || metric.recorded_on));
        return parsed.status === 'valid' ? parsed.ms : null;
      }
      var time = metric && metric.recorded_at ? new Date(metric.recorded_at).getTime() : NaN;
      return Number.isFinite(time) ? time : null;
    }
    function currentHrv(metric) {
      if (I) {
        var v = I.validateHrv(metric && metric.hrv_ms);
        return { value: v.status === 'valid' ? v.value : null, state: v.status, reason: v.reason };
      }
      var n = number(metric && metric.hrv_ms);
      return { value: n !== null && n > 0 && n <= 500 ? n : null, state: 'unknown', reason: '' };
    }
    function currentRhr(metric) {
      if (I) {
        var v = I.validateRhr(metric && metric.rhr_bpm);
        return { value: v.status === 'valid' ? v.value : null, state: v.status, reason: v.reason };
      }
      var n = number(metric && metric.rhr_bpm);
      return { value: n !== null && n >= 20 && n <= 250 ? n : null, state: 'unknown', reason: '' };
    }
    function currentSleep(metric) {
      var n = number(metric && metric['sleep_%']);
      if (n === null || !Number.isInteger(n) || n < 0 || n > 100) return { value: null, state: n === null ? 'missing' : 'invalid', reason: n === null ? 'pontuação de sono ausente' : 'pontuação de sono fora de 0–100' };
      return { value: n, state: 'valid', reason: '' };
    }

    function mean(values) { return values.reduce(function (s, v) { return s + v; }, 0) / values.length; }

    /* Estatística robusta: mediana e MAD. O MAD evita que uma única leitura
       anormal domine a referência; o piso evita Z-scores explosivos. */
    function stats(values, key) {
      var clean = (values || []).filter(function (v) { return Number.isFinite(v); });
      if (!clean.length) return null;
      var center = median(clean);
      var deviations = clean.map(function (v) { return Math.abs(v - center); });
      var mad = median(deviations);
      var robustSd = mad * 1.4826;
      var floor = SD_FLOOR[key];
      var sdUsed = Math.max(robustSd, floor === undefined ? 0 : floor);
      var average = mean(clean);
      var sampleSd = 0;
      if (clean.length > 1) sampleSd = Math.sqrt(clean.reduce(function (s, v) { return s + Math.pow(v - average, 2); }, 0) / (clean.length - 1));
      var outliers = clean.filter(function (v) { return Math.abs(v - center) > 3.5 * sdUsed; }).length;
      return { n: clean.length, mean: average, median: center, sd: sampleSd, mad: mad, sdUsed: sdUsed, floored: robustSd < (floor || 0), outliers: outliers };
    }
    function zScore(value, baseline) {
      if (!baseline || !Number.isFinite(value) || !(baseline.sdUsed > 0)) return null;
      return clamp((value - baseline.median) / baseline.sdUsed, -Z_CLAMP, Z_CLAMP);
    }
    function fromZ(z, higherIsBetter) {
      if (!Number.isFinite(z)) return null;
      var favorable = higherIsBetter ? z : -z;
      return clamp(Z_BASE + favorable * Z_FACTOR, Z_MIN, Z_MAX);
    }
    function zoneOf(score) {
      if (!Number.isFinite(score)) return null;
      if (score >= ZONES.green.min) return 'green';
      if (score >= ZONES.yellow.min) return 'yellow';
      return 'red';
    }

    /* Referência estritamente anterior ao dia avaliado, dentro de 30 dias.
       Sem fallback para registros antigos: histórico curto é "insufficient". */
    function baselineRecords(history, current, options) {
      var now = timestamp(current);
      if (now === null) return { records: [], prior: 0, excludedOld: 0, state: 'invalid', provisional: false, source: 'none', withinWindow: 0, spanDays: 0, reason: 'data do registro atual inválida' };
      var dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
      var limit = dayStart.getTime() - MAX_AGE_DAYS * DAY_MS;
      var seen = Object.create(null);
      var valid = [];
      var excludedOld = 0, sameDay = 0, future = 0, invalid = 0;
      (history || []).forEach(function (m) {
        if (!m || (current && m.id !== undefined && m.id === current.id)) return;
        var time = timestamp(m);
        if (time === null) { invalid += 1; return; }
        if (time > now) { future += 1; return; }
        if (time >= dayStart.getTime()) { sameDay += 1; return; }
        if (time < limit) { excludedOld += 1; return; }
        var key = String(m.id === undefined ? time : m.id);
        if (seen[key]) return;
        seen[key] = true;
        valid.push({ metric: m, time: time });
      });
      valid.sort(function (a, b) { return a.time - b.time; });
      var spanDays = valid.length > 1 ? (valid[valid.length - 1].time - valid[0].time) / DAY_MS : 0;
      var state = 'usable';
      var reason = '';
      if (valid.length === 0) { state = 'none'; reason = 'nenhum registro anterior dentro da janela de 30 dias'; }
      else if (valid.length < MIN_WINDOW_RECORDS) { state = 'insufficient'; reason = 'apenas ' + valid.length + ' registro(s) anteriores; mínimo ' + MIN_WINDOW_RECORDS; }
      else if (spanDays < MIN_WINDOW_SPAN_DAYS) { state = 'insufficient'; reason = 'histórico abrange ' + round(spanDays, 1) + ' dia(s); mínimo ' + MIN_WINDOW_SPAN_DAYS; }
      return {
        records: valid.map(function (v) { return v.metric; }),
        prior: valid.length, excludedOld: excludedOld, sameDay: sameDay, future: future, invalid: invalid,
        state: state, usable: state === 'usable', provisional: false,
        source: state === 'usable' ? 'window' : 'insufficient',
        withinWindow: valid.length,
        spanDays: round(spanDays, 1),
        windowDays: WINDOW_DAYS,
        reason: reason
      };
    }

    function component(key, label, current, baseline, higherIsBetter) {
      var base = {
        key: key, label: label, weight: WEIGHTS[key], available: false,
        current: current.value, z: null, score: null, baseline: baseline,
        weightEffective: 0, status: 'unavailable', reason: ''
      };
      if (current.value === null) { base.reason = current.reason || 'medição atual ausente'; base.status = current.state === 'invalid' ? 'invalid' : 'missing'; return base; }
      if (!baseline || !baseline.usable) { base.reason = baseline ? baseline.reason : 'linha de base indisponível'; base.status = 'baseline_insufficient'; return base; }
      if (baseline.n < MIN_WINDOW_RECORDS) { base.reason = 'série válida insuficiente (' + baseline.n + ')'; base.status = 'baseline_insufficient'; return base; }
      var z = zScore(current.value, baseline);
      if (z === null) { base.reason = 'não foi possível calcular o desvio'; base.status = 'baseline_insufficient'; return base; }
      base.available = true; base.z = round(z, 2); base.score = round(fromZ(z, higherIsBetter), 1);
      base.weightEffective = WEIGHTS[key]; base.status = 'available';
      return base;
    }

    function explain(history, currentMetric, options) {
      var opts = options || {};
      var current = currentMetric || (history && history[0]) || null;
      if (!current) {
        return {
          version: VERSION, formula: FORMULA, score: null, zone: null, zoneLabel: null, color: null,
          provisional: true, baselineRecords: 0, baselineSource: 'none', baseline: { state: 'none', usable: false }, withinWindow: 0,
          components: null, availableComponents: [], missing: ['registro'], reason: 'Nenhum registro disponível.',
          snapshot: { state: 'missing', usable: false, reason: 'sem registro' }
        };
      }
      if (timestamp(current) === null) {
        return {
          version: VERSION, formula: FORMULA, score: null, zone: null, zoneLabel: null, color: null,
          provisional: true, baselineRecords: 0, baselineSource: 'none', baseline: { state: 'invalid', usable: false }, withinWindow: 0,
          components: null, availableComponents: [], missing: ['data válida'], reason: 'A data do registro é inválida; a recuperação não pode ser calculada.',
          snapshot: { state: 'invalid', usable: false, reason: 'data inválida' }
        };
      }

      var baseline = baselineRecords(history, current, opts);
      var hrvCurrent = currentHrv(current);
      var rhrCurrent = currentRhr(current);
      var sleepCurrent = currentSleep(current);
      var hrvValues = baseline.records.map(function (m) { return currentHrv(m).value; }).filter(function (v) { return v !== null; });
      var rhrValues = baseline.records.map(function (m) { return currentRhr(m).value; }).filter(function (v) { return v !== null; });
      var hrvBaseline = stats(hrvValues, 'hrv');
      var rhrBaseline = stats(rhrValues, 'rhr');
      if (hrvBaseline) hrvBaseline.usable = baseline.usable && hrvBaseline.n >= MIN_WINDOW_RECORDS;
      if (rhrBaseline) rhrBaseline.usable = baseline.usable && rhrBaseline.n >= MIN_WINDOW_RECORDS;

      var hrvComponent = component('hrv', 'VFC', hrvCurrent, hrvBaseline, true);
      var rhrComponent = component('rhr', 'FCR', rhrCurrent, rhrBaseline, false);
      var sleepComponent = {
        key: 'sleep', label: 'Sono', weight: WEIGHTS.sleep, available: sleepCurrent.value !== null,
        current: sleepCurrent.value, z: null, score: sleepCurrent.value,
        baseline: null, weightEffective: sleepCurrent.value !== null ? WEIGHTS.sleep : 0,
        status: sleepCurrent.value !== null ? 'available' : sleepCurrent.state,
        reason: sleepCurrent.value === null ? sleepCurrent.reason : 'pontuação de sono do registro; não usa linha de base'
      };
      var components = [hrvComponent, rhrComponent, sleepComponent];
      var available = components.filter(function (c) { return c.available; });
      var missing = components.filter(function (c) { return !c.available; }).map(function (c) { return c.key; });
      var stored = number(current.recovery_pct);
      var snapshot = I ? I.snapshotState(stored, null, opts.storedVersion, VERSION) : { state: 'unknown', usable: false, reason: '' };

      var baseResult = {
        version: VERSION, formula: FORMULA,
        baselineRecords: baseline.prior, baselineSource: baseline.state,
        baseline: {
          state: baseline.state, usable: baseline.usable, records: baseline.prior, spanDays: baseline.spanDays,
          windowDays: WINDOW_DAYS, excludedOld: baseline.excludedOld, sameDay: baseline.sameDay,
          future: baseline.future, invalid: baseline.invalid, reason: baseline.reason
        },
        withinWindow: baseline.withinWindow,
        components: components,
        availableComponents: available.map(function (c) { return c.key; }),
        missing: missing,
        weights: WEIGHTS,
        effectiveWeights: available.reduce(function (acc, c) { acc[c.key] = c.weight; return acc; }, {}),
        sleepVersionUnknown: true,
        provisional: true
      };

      if (available.length !== components.length) {
        var reasons = components.filter(function (c) { return !c.available; }).map(function (c) { return c.label + ': ' + c.reason; });
        return Object.assign(baseResult, {
          score: null, zone: null, zoneLabel: null, color: null, snapshot: snapshot,
          reason: 'Recuperação indisponível. ' + reasons.join('; ') + '. A pontuação não é calculada nem redistribuída sem base suficiente.'
        });
      }

      var raw = components.reduce(function (sum, c) { return sum + c.score * c.weight; }, 0);
      var score = Math.round(clamp(raw, 0, 100));
      var zone = ZONES[zoneOf(score)];
      var notes = [];
      if (baseline.state !== 'usable') notes.push('Linha de base insuficiente: ' + baseline.reason + '.');
      if (hrvBaseline && hrvBaseline.outliers) notes.push(hrvBaseline.outliers + ' leitura(s) atípica(s) da VFC não dominam a referência (mediana/MAD).');
      if (rhrBaseline && rhrBaseline.outliers) notes.push(rhrBaseline.outliers + ' leitura(s) atípica(s) de FCR não dominam a referência (mediana/MAD).');
      notes.push('Índice informativo interno; não é diagnóstico nem validação fisiológica.');
      return Object.assign(baseResult, {
        score: score,
        zone: zoneOf(score), zoneLabel: zone.label, color: zone.color,
        provisional: false,
        stored: stored,
        snapshot: snapshot,
        reason: notes.join(' ')
      });
    }

    function calculate(history, currentMetric, options) { return explain(history, currentMetric, options).score; }

    function selfTest() {
      var today = new Date(2026, 4, 20, 8).getTime();
      function rec(dayOffset, values) { return Object.assign({ id: 'r' + dayOffset, recorded_at: new Date(today + dayOffset * DAY_MS).toISOString() }, values); }
      function validHistory() { var out = []; for (var i = -10; i <= -1; i++) out.push(rec(i, { hrv_ms: 60, rhr_bpm: 50, 'sleep_%': 80 })); return out; }
      var current = { id: 'today', recorded_at: new Date(today).toISOString(), hrv_ms: 60, rhr_bpm: 50, 'sleep_%': 80 };
      var history = validHistory();
      var good = explain(history, current);
      var noHrv = explain(history, Object.assign({}, current, { hrv_ms: 0 }));
      var shortHistory = explain(history.slice(0, 3), current);
      var oldHistory = history.map(function (m) { return Object.assign({}, m, { recorded_at: new Date(today - 60 * DAY_MS).toISOString() }); });
      var zeroBaseline = explain(oldHistory, current);
      var noSleep = explain(history, Object.assign({}, current, { 'sleep_%': null }));
      var outlier = history.slice(); outlier[0] = Object.assign({}, outlier[0], { hrv_ms: 400 });
      var outlierInfo = explain(outlier, current);
      var tests = [
        ['Base suficiente calcula 80 quando tudo está na mediana', good.score === 80],
        ['Base suficiente é sinalizada', good.baseline.state === 'usable' && good.baseline.records === 10],
        ['VFC zero é ausência, não referência', noHrv.score === null && noHrv.missing.indexOf('hrv') >= 0],
        ['Histórico curto não calcula pontuação', shortHistory.score === null && shortHistory.baseline.state === 'insufficient'],
        ['Dados antigos não viram fallback', zeroBaseline.score === null && zeroBaseline.baseline.state === 'none'],
        ['Sono ausente não é redistribuído', noSleep.score === null && noSleep.missing.indexOf('sleep') >= 0],
        ['Sem score não há zona', good.score !== null ? (noSleep.zone === null) : true],
        ['Pesos fixos somam 1', WEIGHTS.hrv + WEIGHTS.rhr + WEIGHTS.sleep === 1],
        ['Um outlier não domina a mediana', Math.abs(outlierInfo.score - good.score) <= 15],
        ['VFC zero não aparece na linha de base', explain(history.concat([rec(-11, { hrv_ms: 0, rhr_bpm: 50 })]), current).score !== null],
        ['Pontuação sempre dentro de 0–100', [good, outlierInfo].every(function (x) { return x.score === null || (x.score >= 0 && x.score <= 100); })],
        ['Versão exposta', VERSION === 'performance-recovery@2'],
        ['Motivo presente quando indisponível', typeof shortHistory.reason === 'string' && shortHistory.reason.length > 0],
        ['Snapshot divergente é detectado', I ? I.snapshotState(90, good.score, VERSION, VERSION).usable === false : true]
      ];
      return tests.map(function (t) { return { test: t[0], passed: Boolean(t[1]) }; });
    }

    return Object.freeze({
      VERSION: VERSION, FORMULA: FORMULA, ZONES: ZONES, WEIGHTS: WEIGHTS,
      WINDOW_DAYS: WINDOW_DAYS, MIN_WINDOW_RECORDS: MIN_WINDOW_RECORDS,
      MIN_WINDOW_SPAN_DAYS: MIN_WINDOW_SPAN_DAYS, MAX_AGE_DAYS: MAX_AGE_DAYS,
      SD_FLOOR: SD_FLOOR, Z_BASE: Z_BASE, Z_FACTOR: Z_FACTOR, Z_MIN: Z_MIN, Z_MAX: Z_MAX,
      explain: explain, calculate: calculate, zoneOf: zoneOf, fromZ: fromZ, stats: stats,
      baselineRecords: baselineRecords, selfTest: selfTest
    });
  })();

  global.PerformanceSleep = Sleep;
  global.PerformanceRecovery = Recovery;
})(typeof window !== 'undefined' ? window : globalThis);
