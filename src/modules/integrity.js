/* ============================================================================
   Loop · Camada central de integridade de dados
   Versão: loop-integrity@1
   Fonte modular (src/modules/integrity.js). O conteúdo é injetado no
   index.html por scripts/sync-inline-modules.mjs (script id="loop-integrity-module").

   Regras gerais:
   - "ausente" nunca é convertido em zero;
   - medição, recebimento, sincronização e processamento são horários distintos;
   - valores fora de faixa são rejeitados com motivo explícito;
   - valores plausíveis, porém atípicos, são marcados como "suspeitos" e não
     viram referência silenciosamente;
   - nenhuma função daqui grava ou inventa dados.
   ============================================================================ */
(function (global) {
  'use strict';

  var VERSION = 'loop-integrity@1';
  var DAY_MS = 86400000;
  var SCHEMA_VERSION = 2;
  var TIME_MIN = Date.UTC(2000, 0, 1);
  var TIME_MAX = Date.UTC(2100, 0, 1);

  // Limites fisiológicos usados apenas para validação de dados.
  // Eles NÃO são metas, nem faixas de normalidade clínica.
  var LIMITS = Object.freeze({
    hrv: Object.freeze({ min: 1, max: 500, suspectMax: 300 }),
    rhr: Object.freeze({ min: 20, max: 250, suspectMin: 30, suspectMax: 120 }),
    fc: Object.freeze({ min: 30, max: 250 }),
    spo2: Object.freeze({ min: 50, max: 100 }),
    temperatura: Object.freeze({ min: 30, max: 45 }),
    estresse: Object.freeze({ min: 0, max: 100 }),
    sleepHours: Object.freeze({ min: 0, max: 16 }),
    deepSleep: Object.freeze({ min: 0, max: 16 }),
    awakenings: Object.freeze({ min: 0, max: 100, integer: true }),
    score: Object.freeze({ min: 0, max: 100, integer: true }),
    coverage: Object.freeze({ min: 0, max: 1 })
  });

  function number(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value.trim()) return null;
    var text = value.trim().replace(',', '.');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
    var result = Number(text);
    return Number.isFinite(result) ? result : null;
  }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
  function round(value, digits) {
    var factor = Math.pow(10, digits === undefined ? 2 : digits);
    return Math.round(value * factor) / factor;
  }

  /* Classifica um número segundo regras explícitas.
     status: missing | invalid | suspect | valid. */
  function classify(value, rules) {
    var n = number(value);
    var cfg = rules || {};
    if (value === null || value === undefined || value === '') {
      return { value: null, status: 'missing', reason: 'valor ausente' };
    }
    if (n === null) return { value: null, status: 'invalid', reason: 'valor não numérico' };
    if (cfg.integer && !Number.isInteger(n)) return { value: n, status: 'invalid', reason: 'valor fracionário não permitido' };
    if (cfg.min !== undefined && n < cfg.min) return { value: n, status: 'invalid', reason: 'abaixo do mínimo ' + cfg.min };
    if (cfg.max !== undefined && n > cfg.max) return { value: n, status: 'invalid', reason: 'acima do máximo ' + cfg.max };
    if (cfg.suspectMin !== undefined && n < cfg.suspectMin) return { value: n, status: 'suspect', reason: 'abaixo da faixa plausível' };
    if (cfg.suspectMax !== undefined && n > cfg.suspectMax) return { value: n, status: 'suspect', reason: 'acima da faixa plausível' };
    return { value: n, status: 'valid', reason: '' };
  }

  function validateHrv(value) {
    var result = classify(value, LIMITS.hrv);
    if (result.status === 'missing') result.reason = 'VFC ausente';
    else if (result.status === 'invalid' && result.value === 0) result.reason = 'VFC igual a zero não é uma leitura válida';
    return result;
  }
  function validateRhr(value) {
    var result = classify(value, LIMITS.rhr);
    if (result.status === 'missing') result.reason = 'FCR ausente';
    return result;
  }
  function validateFc(value) { return classify(value, LIMITS.fc); }
  function validateSpo2(value) { return classify(value, LIMITS.spo2); }
  function validHrv(value) { return validateHrv(value).status === 'valid'; }
  function validRhr(value) { return validateRhr(value).status === 'valid'; }

  /* Timestamps aceitam Date, epoch ms e ISO. Rejeitam datas impossíveis.
     O resultado distingue horário da medição dos demais carimbos. */
  function timestamp(value) {
    var ms = null;
    if (value instanceof Date) ms = value.getTime();
    else if (typeof value === 'number') ms = value;
    else if (typeof value === 'string' && value.trim()) ms = new Date(value).getTime();
    if (!Number.isFinite(ms)) return { status: 'invalid', ms: null, reason: 'data inválida' };
    if (ms < TIME_MIN || ms > TIME_MAX) return { status: 'invalid', ms: ms, reason: 'data fora da faixa aceita' };
    return { status: 'valid', ms: ms, reason: '' };
  }

  function pad(value) { return String(value).padStart(2, '0'); }

  /* Dia civil no fuso local do dispositivo. Opcionalmente recebe o deslocamento
     em minutos (o mesmo de Date#getTimezoneOffset) para reprocessar registros
     com o fuso em que foram medidos. */
  function dayKey(value, timezoneOffsetMinutes) {
    var ms = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : new Date(value).getTime());
    if (!Number.isFinite(ms)) return null;
    var offset = number(timezoneOffsetMinutes);
    var date = offset === null ? new Date(ms) : new Date(ms - offset * 60000);
    if (Number.isNaN(date.getTime())) return null;
    if (offset === null) return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate());
  }

  function dayBounds(dia) {
    var parts = String(dia || '').split('-');
    var year = Number(parts[0]), month = Number(parts[1]), day = Number(parts[2]);
    if (!(year >= 2000 && year <= 2100) || !(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return null;
    var start = new Date(year, month - 1, day).getTime();
    var end = new Date(year, month - 1, day + 1).getTime();
    if (!Number.isFinite(start) || !(end > start)) return null;
    return { start: start, end: end };
  }

  function provenance(values) {
    var v = values || {};
    return {
      source: v.source || 'unknown',
      method: v.method || 'unknown',
      measuredAt: v.measuredAt === undefined ? null : v.measuredAt,
      receivedAt: v.receivedAt === undefined ? null : v.receivedAt,
      syncedAt: v.syncedAt === undefined ? null : v.syncedAt,
      processedAt: v.processedAt === undefined ? null : v.processedAt,
      estimated: Boolean(v.estimated),
      device: v.device || null
    };
  }

  /* Validade de um snapshot exibido. Não recalcula nada: apenas informa se o
     número salvo pode ser mostrado como atual. */
  function snapshotState(stored, computed, storedVersion, currentVersion) {
    if (stored === null || stored === undefined) return { state: 'missing', usable: false, reason: 'sem pontuação salva' };
    var score = number(stored);
    if (score === null || score < 0 || score > 100) return { state: 'invalid', usable: false, reason: 'pontuação salva inválida' };
    if (!storedVersion || !currentVersion || storedVersion !== currentVersion) {
      return { state: 'version_mismatch', usable: false, reason: 'pontuação salva por outra versão da fórmula' };
    }
    if (number(computed) === null) return { state: 'unavailable', usable: false, reason: 'fórmula atual não pode recalcular com os dados disponíveis' };
    if (round(score, 0) !== round(number(computed), 0)) {
      return { state: 'mismatch', usable: false, reason: 'pontuação salva difere do recálculo atual' };
    }
    return { state: 'current', usable: true, reason: '' };
  }

  function coverageState(value, minimum) {
    var n = number(value);
    var min = number(minimum);
    if (n === null) return { value: null, state: 'unknown', sufficient: null, reason: 'cobertura não informada' };
    if (n < 0 || n > 1) return { value: n, state: 'invalid', sufficient: false, reason: 'cobertura fora de 0–100%' };
    var sufficient = n >= (min === null ? 0.5 : min);
    return { value: n, state: sufficient ? 'sufficient' : 'insufficient', sufficient: sufficient, reason: sufficient ? '' : 'cobertura abaixo do mínimo' };
  }

  /* Validação de uma linha de métricas antes de salvar/sincronizar/calcular. */
  function validateMetric(row, options) {
    var source = row || {};
    var opts = options || {};
    var issues = [];
    var normal = {};
    var saved = validateHrv(source.hrv_ms);
    normal.hrv_ms = saved.status === 'valid' ? saved.value : null;
    if (saved.status === 'invalid') issues.push({ field: 'hrv_ms', severity: 'error', code: 'hrv_invalid', message: saved.reason });
    if (saved.status === 'suspect') issues.push({ field: 'hrv_ms', severity: 'warning', code: 'hrv_suspect', message: saved.reason });

    var rhr = validateRhr(source.rhr_bpm);
    normal.rhr_bpm = rhr.status === 'valid' ? rhr.value : null;
    if (rhr.status === 'invalid') issues.push({ field: 'rhr_bpm', severity: 'error', code: 'rhr_invalid', message: rhr.reason });
    if (rhr.status === 'suspect') issues.push({ field: 'rhr_bpm', severity: 'warning', code: 'rhr_suspect', message: rhr.reason });

    normal.score = null;
    var score = classify(source['sleep_%'], LIMITS.score);
    if (score.status === 'valid') normal.score = score.value;
    else if (score.status === 'invalid') issues.push({ field: 'sleep_%', severity: 'error', code: 'score_invalid', message: score.reason });

    ['sleep_hours', 'deep_sleep'].forEach(function (field) {
      var value = number(source[field]);
      normal[field] = value === null || value < 0 || value > 24 ? null : value;
      if (value !== null && (value < 0 || value > 24)) issues.push({ field: field, severity: 'error', code: 'sleep_field_invalid', message: field + ' fora de 0–24 h' });
    });
    var awake = classify(source.awakenings, LIMITS.awakenings);
    normal.awakenings = awake.status === 'valid' ? awake.value : null;
    if (awake.status === 'invalid') issues.push({ field: 'awakenings', severity: 'error', code: 'awakenings_invalid', message: awake.reason });

    var sleepHr = validateFc(source.sleep_hr_bpm);
    normal.sleep_hr_bpm = sleepHr.status === 'valid' ? sleepHr.value : null;
    if (sleepHr.status === 'invalid') issues.push({ field: 'sleep_hr_bpm', severity: 'error', code: 'sleep_hr_invalid', message: sleepHr.reason });

    var spo2 = validateSpo2(source.spo2_avg);
    normal.spo2_avg = spo2.status === 'valid' ? spo2.value : null;
    if (spo2.status === 'invalid') issues.push({ field: 'spo2_avg', severity: 'error', code: 'spo2_invalid', message: spo2.reason });

    if (normal.deep_sleep !== null && normal.sleep_hours !== null && normal.deep_sleep > normal.sleep_hours) {
      issues.push({ field: 'deep_sleep', severity: 'error', code: 'deep_over_total', message: 'sono profundo maior que o total' });
      normal.deep_sleep = null;
    }

    var recorded = timestamp(source.recorded_at || source.date || source.recorded_on);
    var createdAt = timestamp(source.created_at || source.synced_at);
    var receivedAt = timestamp(source.received_at);
    normal.provenance = provenance({
      source: opts.source || source.source || 'manual',
      method: opts.method || source.method || 'unknown',
      measuredAt: recorded.status === 'valid' ? recorded.ms : null,
      receivedAt: receivedAt.status === 'valid' ? receivedAt.ms : null,
      syncedAt: createdAt.status === 'valid' ? createdAt.ms : null,
      processedAt: Date.now(),
      estimated: Boolean(source.estimated || source.fromBle === false && opts.estimated),
      device: source.device || null
    });

    var quality = issues.some(function (i) { return i.severity === 'error'; }) ? 'invalid'
      : issues.some(function (i) { return i.severity === 'warning'; }) ? 'suspect'
      : Object.keys(normal).some(function (key) { return normal[key] !== null && key !== 'provenance'; }) ? 'valid' : 'empty';

    return {
      ok: quality !== 'invalid',
      quality: quality,
      data: normal,
      issues: issues,
      recordedAt: recorded.status === 'valid' ? recorded.ms : null,
      day: recorded.status === 'valid' ? dayKey(recorded.ms, opts.timezoneOffsetMinutes) : null
    };
  }

  /* Validação de sono com janela, estágios e coerência. Não altera a
     interpretação dos códigos de estágio da pulseira. */
  function validateSleep(row) {
    var base = validateMetric(row);
    var issues = base.issues.slice();
    var start = timestamp(row && row.sleep_start);
    var end = timestamp(row && row.sleep_end);
    var duration = null;
    if (start.status === 'valid' && end.status === 'valid') {
      duration = (end.ms - start.ms) / 3600000;
      if (duration <= 0) { duration += 24; } // atravessa a meia-noite
      if (duration < 0 || duration > 24) issues.push({ field: 'sleep_end', severity: 'error', code: 'sleep_window_invalid', message: 'janela de sono inválida' });
      var declared = number(row && row.sleep_hours);
      if (declared !== null && duration > 0 && Math.abs(duration - declared) > 1.5) {
        issues.push({ field: 'sleep_hours', severity: 'warning', code: 'sleep_duration_mismatch', message: 'duração difere da janela em mais de 1,5 h' });
      }
    }
    var coverage = coverageState(row && row.sleep_coverage, 0.5);
    if (coverage.state === 'invalid') issues.push({ field: 'sleep_coverage', severity: 'error', code: 'coverage_invalid', message: coverage.reason });
    var estimated = Boolean(row && (row.sleep_estimated === true || row.estimated === true));
    var deep = number(row && row.deep_sleep);
    var total = number(row && row.sleep_hours);
    if (deep !== null && total !== null && total > 0 && deep / total > 0.6) {
      issues.push({ field: 'deep_sleep', severity: 'warning', code: 'deep_ratio_suspect', message: 'proporção de sono profundo atípica' });
    }
    var hasError = issues.some(function (i) { return i.severity === 'error'; });
    return {
      ok: !hasError,
      quality: hasError ? 'invalid' : estimated ? 'estimated' : coverage.state === 'insufficient' ? 'incomplete' : issues.length ? 'suspect' : 'valid',
      data: base.data,
      issues: issues,
      coverage: coverage,
      estimated: estimated,
      windowHours: duration === null ? null : round(duration, 2),
      crossesMidnight: start.status === 'valid' && end.status === 'valid' && dayKey(start.ms) !== dayKey(end.ms)
    };
  }

  /* Saúde bruta da pulseira. HRV 0 vira ausente; não apaga a leitura de FC/SpO2. */
  function validateHealthRecord(record, receivedAt) {
    var source = record || {};
    var issues = [];
    var at = timestamp(source.timestamp);
    if (at.status !== 'valid') return { ok: false, data: null, issues: [{ field: 'timestamp', severity: 'error', code: 'timestamp_invalid', message: at.reason }] };
    var fc = validateFc(source.fc);
    if (fc.status === 'invalid') issues.push({ field: 'fc', severity: 'error', code: 'fc_invalid', message: fc.reason });
    var spo2 = validateSpo2(source.spo2);
    if (spo2.status === 'invalid') issues.push({ field: 'spo2', severity: 'warning', code: 'spo2_invalid', message: spo2.reason });
    var hrv = validateHrv(source.hrv);
    if (hrv.status === 'invalid') issues.push({ field: 'hrv', severity: 'warning', code: 'hrv_invalid', message: hrv.reason });
    var temp = classify(source.temperatura, LIMITS.temperatura);
    if (temp.status === 'invalid') issues.push({ field: 'temperatura', severity: 'warning', code: 'temp_invalid', message: temp.reason });
    var stress = classify(source.estresse, LIMITS.estresse);
    if (stress.status === 'invalid') issues.push({ field: 'estresse', severity: 'warning', code: 'stress_invalid', message: stress.reason });
    return {
      ok: !issues.some(function (i) { return i.severity === 'error'; }),
      data: {
        timestamp: at.ms, fc: fc.status === 'valid' ? fc.value : null,
        spo2: spo2.status === 'valid' ? spo2.value : null,
        hrv: hrv.status === 'valid' ? hrv.value : null,
        temperatura: temp.status === 'valid' ? temp.value : null,
        estresse: stress.status === 'valid' ? stress.value : null
      },
      issues: issues,
      receivedAt: timestamp(receivedAt).ms
    };
  }

  /* União sem perda: duplicata exata é ignorada; conflito no mesmo id/tempo é
     resolvido pelo maior updatedAt (ou revisão), com o conflito registrado. */
  function mergeRecords(existing, incoming, key, options) {
    var opts = options || {};
    var map = new Map();
    var conflicts = [];
    function stamp(item) { return number(item && (item.updated_at || item.updatedAt || item.receivedAt)) || 0; }
    (existing || []).forEach(function (item) { if (item && item[key] !== undefined) map.set(String(item[key]), item); });
    (incoming || []).forEach(function (item) {
      if (!item || item[key] === undefined) return;
      var id = String(item[key]);
      var previous = map.get(id);
      if (!previous) { map.set(id, item); return; }
      if (JSON.stringify(previous) === JSON.stringify(item)) return;
      if (stamp(item) >= stamp(previous)) { map.set(id, item); conflicts.push({ key: id, resolution: 'incoming', previous: previous, incoming: item }); }
      else conflicts.push({ key: id, resolution: 'existing', previous: previous, incoming: item });
    });
    return { records: Array.from(map.values()), conflicts: conflicts };
  }

  /* Envelope versionado para armazenamento local. Mantém compatibilidade:
     valores antigos sem envelope são lidos como schemaVersion 1. */
  function readEnvelope(raw, fallback) {
    if (!raw || typeof raw !== 'object') return { data: fallback, schemaVersion: 1, migrated: false, raw: raw };
    if (raw.__loopEnvelope === true) {
      return { data: raw.data, schemaVersion: raw.schemaVersion || 1, savedAt: raw.savedAt || null, migrated: false };
    }
    return { data: raw, schemaVersion: 1, migrated: true };
  }
  function writeEnvelope(data) {
    return { __loopEnvelope: true, schemaVersion: SCHEMA_VERSION, savedAt: Date.now(), data: data };
  }

  function qualityLabel(state) {
    var labels = {
      valid: 'Dados válidos', suspect: 'Dados suspeitos', estimated: 'Dados estimados',
      incomplete: 'Dados incompletos', unavailable: 'Dados indisponíveis',
      stale: 'Dados desatualizados', provisional: 'Dados provisórios',
      disconnected: 'Pulseira desconectada', syncing: 'Sincronizando',
      error: 'Erro de sincronização', empty: 'Sem dados'
    };
    return labels[state] || 'Qualidade não informada';
  }

  /* Texto exibido ao usuário deve passar por textContent; quando for
     inevitável montar HTML, use escapeHtml. Não há sanitizador de HTML rico. */
  function sanitizeText(value, max) {
    var text = value === null || value === undefined ? '' : String(value);
    return text.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
  }
  function escapeHtml(value) {
    return sanitizeText(value, 2000).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function selfTest() {
    var tests = [
      ['VFC zero é inválida', validateHrv(0).status === 'invalid'],
      ['VFC ausente é ausente', validateHrv(null).status === 'missing'],
      ['VFC 60 é válida', validateHrv(60).status === 'valid'],
      ['VFC 400 é suspeita', validateHrv(400).status === 'suspect'],
      ['FCR 0 é inválida', validateRhr(0).status === 'invalid'],
      ['SpO2 0 é inválida', validateSpo2(0).status === 'invalid'],
      ['Data inválida é rejeitada', timestamp('2026-02-31T99:00:00Z').status === 'invalid'],
      ['Texto numérico com vírgula', number('8,5') === 8.5],
      ['Dia local consistente', dayKey(new Date(2026, 4, 6, 12).getTime()) === '2026-05-06'],
      ['Sono profundo > total é inválido', validateSleep({ sleep_hours: 7, deep_sleep: 8, awakenings: 1 }).ok === false],
      ['Sono atravessando a meia-noite', validateSleep({ sleep_hours: 8, deep_sleep: 1, awakenings: 1, sleep_start: new Date(2026, 4, 6, 23).toISOString(), sleep_end: new Date(2026, 4, 7, 7).toISOString() }).crossesMidnight === true],
      ['Cobertura ausente não é zero', coverageState(null).state === 'unknown'],
      ['Snapshot de versão anterior não é atual', snapshotState(80, 80, 'v1', 'v2').usable === false],
      ['Snapshot atual é reutilizável', snapshotState(80, 80, 'v2', 'v2').usable === true],
      ['Escape de HTML', escapeHtml('<img src=x onerror=1>') === '&lt;img src=x onerror=1&gt;'],
      ['VFC zero não vira número em métrica', validateMetric({ hrv_ms: 0 }).data.hrv_ms === null],
      ['Registro saudável mantém FC ao perder VFC', validateHealthRecord({ timestamp: Date.now(), fc: 70, spo2: 97, hrv: 0 }).data.fc === 70],
      ['Conflito mantém a versão mais nova', mergeRecords([{ id: 'a', updated_at: 2, v: 'novo' }], [{ id: 'a', updated_at: 1, v: 'antigo' }], 'id').records[0].v === 'novo']
    ];
    return tests.map(function (t) { return { test: t[0], passed: Boolean(t[1]) }; });
  }

  var api = Object.freeze({
    VERSION: VERSION, SCHEMA_VERSION: SCHEMA_VERSION, LIMITS: LIMITS, DAY_MS: DAY_MS,
    number: number, clamp: clamp, round: round, classify: classify,
    validateHrv: validateHrv, validateRhr: validateRhr, validateFc: validateFc, validateSpo2: validateSpo2,
    validHrv: validHrv, validRhr: validRhr,
    timestamp: timestamp, dayKey: dayKey, dayBounds: dayBounds, provenance: provenance,
    snapshotState: snapshotState, coverageState: coverageState,
    validateMetric: validateMetric, validateSleep: validateSleep, validateHealthRecord: validateHealthRecord,
    mergeRecords: mergeRecords, readEnvelope: readEnvelope, writeEnvelope: writeEnvelope,
    qualityLabel: qualityLabel, sanitizeText: sanitizeText, escapeHtml: escapeHtml, selfTest: selfTest
  });

  (global || {}).LoopIntegrity = api;
  if (!global) return api;
})(
  typeof window !== 'undefined' ? window : globalThis
);
