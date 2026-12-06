// PerformanceRecovery — pontuação 0–100 baseada em HRV (RMSSD), FCR e pontuação do sono.
// Versão 2: corrige bugs críticos da v1:
//   • HRV = 0 NÃO é uma leitura válida.
//   • Valores fisiologicamente suspeitos são rejeitados (HRV < 5 ou > 250 ms, FCR fora de 30–120).
//   • Ausência de baseline NÃO gera 80 ("recuperação falsa"); retorna null com motivo.
//   • Baseline é classificada como: ausente | provisória (1 registro) | insuficiente
//     (< MIN_WINDOW e fallback < MIN_TOTAL) | fallback (histórico antigo) | window.
//   • Z-score, piso de desvio-padrão e pesos são mantidos, mas a redistribuição é
//     evitada quando o componente não tem baseline (HRV/FCR): só o sono não
//     sustenta a pontuação.
//   • Versionamento explícito, origem de cada componente e motivo de indisponibilidade.
//
// NÃO declara validação biológica: a recuperação é experimental e deve ser
// interpretada como uma normalização do histórico pessoal.

import {
  toNumber, clamp, parseTimestamp, dayKey,
  validateHrv, validateRhr, validateSleepPercent,
  type DataQuality, type Result
} from './validation.js';

export const RECOVERY_VERSION = 'recovery@2';

export const WINDOW_DAYS = 30;
export const MIN_WINDOW_RECORDS = 5;
export const MIN_TOTAL_HISTORY = 3;       // menos que isso → indisponível, não 80
export const DAY_MS = 86_400_000;
export const Z_BASE = 80;
export const Z_FACTOR = 15;
export const Z_MIN = 0;
export const Z_MAX = 100;
export const SD_FLOOR = Object.freeze({ hrv: 3.0, rhr: 1.0 });
// Pesos originais; não redistribuímos silenciosamente além do teto.
export const WEIGHTS = Object.freeze({ hrv: 0.5, rhr: 0.25, sleep: 0.25 });
export const ZONES = Object.freeze({
  green:  { label: 'Verde',    color: '#1aec03', min: 67 },
  yellow: { label: 'Amarelo',  color: '#ffde02', min: 34 },
  red:    { label: 'Vermelho', color: '#ca031b', min: 0 }
});

export interface BaselineInfo {
  records: MetricRecord[];
  source: 'none' | 'current' | 'fallback' | 'window' | 'insufficient';
  withinWindow: number;
  nValidHrv: number;
  nValidRhr: number;
  sufficientForHrv: boolean;
  sufficientForRhr: boolean;
  sufficientForHrvRhr: boolean;
  note?: string;
  // Registros descartados ao montar a linha de base (auditável).
  audit?: { excludedSameDay: number; duplicates: number; invalidTimestamp: number };
}

export interface MetricRecord {
  id?: unknown;
  recorded_at?: unknown;
  hrv_ms?: unknown;
  rhr_bpm?: unknown;
  'sleep_%'?: unknown;
  sleep_percent?: unknown;
  [k: string]: unknown;
}

export interface ComponentInfo {
  key: 'hrv' | 'rhr' | 'sleep';
  label: string;
  available: boolean;
  value: number | null;
  weight: number;
  score: number | null;
  z: number | null;
  quality: DataQuality | 'missing' | 'baseline_insufficient' | 'invalid';
  baselineN: number;
  baselineSource?: BaselineInfo['source'];
  baselineMean?: number;
  baselineSdUsed?: number;
  reason?: string;
  note?: string;
}

export interface RecoveryResult {
  version: typeof RECOVERY_VERSION;
  score: number | null;
  zone: keyof typeof ZONES | null;
  zoneLabel: string | null;
  color: string | null;
  provisional: boolean;     // existe mas é provisório (baseline insuficiente)
  sufficient: boolean;      // baseline suficiente para ser interpretado
  baselineRecords: number;
  baselineSource: BaselineInfo['source'];
  withinWindow: number;
  components: ComponentInfo[] | null;
  reason: string;
  confidence: number;       // fração dos pesos disponíveis (0..1)
  rawWeighted: number | null;
}

export function parseNumber(v: unknown): number | null { return toNumber(v); }

function validHrvWrap(v: unknown): Result<number> { return validateHrv(v); }
function validRhrWrap(v: unknown): Result<number> { return validateRhr(v); }
function validSleepWrap(v: unknown): Result<number> { return validateSleepPercent(v); }

function mean(values: number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

export interface Stats {
  n: number;
  mean: number;
  sd: number;
  sdUsed: number;
  floored: boolean;
}

export function stats(values: Array<number | null>, key: 'hrv' | 'rhr'): Stats | null {
  const clean = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!clean.length) return null;
  const avg = mean(clean);
  let variance = 0;
  if (clean.length > 1) {
    variance = clean.reduce((s, v) => s + Math.pow(v - avg, 2), 0) / (clean.length - 1);
  }
  const sd = Math.sqrt(variance);
  const floor = SD_FLOOR[key];
  return {
    n: clean.length, mean: avg, sd,
    sdUsed: Math.max(sd, floor),
    floored: sd < floor
  };
}

export function zScore(value: number, baseline: Stats | null): number {
  if (!baseline || !(baseline.sdUsed > 0) || !Number.isFinite(value)) return 0;
  return (value - baseline.mean) / baseline.sdUsed;
}

export function scoreFromZ(z: number, higherIsBetter: boolean): number {
  const favorable = higherIsBetter ? z : -z;
  return clamp(Z_BASE + favorable * Z_FACTOR, Z_MIN, Z_MAX);
}

export function zoneOf(score: number | null): keyof typeof ZONES | null {
  if (score === null || !Number.isFinite(score)) return null;
  if (score >= ZONES.green.min) return 'green';
  if (score >= ZONES.yellow.min) return 'yellow';
  return 'red';
}

export function recordTs(m: MetricRecord | null | undefined): number | null {
  if (!m) return null;
  return parseTimestamp(m.recorded_at);
}

// Seleciona os registros de baseline.
// Regras:
//  - Apenas registros ESTRITAMENTE anteriores ao dia corrente.
//  - Primeiro tenta a janela de WINDOW_DAYS; se houver ao menos MIN_WINDOW_RECORDS ali, usa ela.
//  - Caso contrário, usa todo o histórico anterior; se ele tiver ao menos MIN_TOTAL_HISTORY, usa.
//  - Se não houver nenhum anterior: source='current' (só o próprio dia) → sem baseline.
function countValid(records: MetricRecord[], key: 'hrv' | 'rhr'): number {
  let n = 0;
  for (const m of records) {
    const raw = key === 'hrv' ? m.hrv_ms : m.rhr_bpm;
    const res = key === 'hrv' ? validHrvWrap(raw) : validRhrWrap(raw);
    if (res.ok) n++;
  }
  return n;
}

export function baselineRecords(history: MetricRecord[] | null | undefined, current: MetricRecord | null): BaselineInfo {
  const now = current ? recordTs(current) : null;
  if (now === null) {
    return { records: [], source: 'none', withinWindow: 0, nValidHrv: 0, nValidRhr: 0,
      sufficientForHrv: false, sufficientForRhr: false, sufficientForHrvRhr: false,
      note: 'Registro atual sem timestamp válido.' };
  }
  const currId = current ? (current as MetricRecord).id : undefined;
  // Linha de base = apenas dados históricos ELEGÍVEIS: nunca o próprio dia avaliado (nem registros anteriores do
  // mesmo dia civil local), sem duplicatas (mesmo id ou mesmo instante) e com data válida.
  const currentDay = dayKey(now);
  const audit = { excludedSameDay: 0, duplicates: 0, invalidTimestamp: 0 };
  const seen = new Set<string>();
  const eligible: MetricRecord[] = [];
  for (const m of history || []) {
    const t = recordTs(m);
    if (t === null) { audit.invalidTimestamp++; continue; }
    if (currId !== undefined && m.id !== undefined && String(m.id) === String(currId)) continue;
    if (t >= now) continue;
    if (dayKey(t) === currentDay) { audit.excludedSameDay++; continue; }
    const idKey = m.id !== undefined && m.id !== null ? 'id:' + String(m.id) : 'ts:' + t;
    const tsKey = 'ts:' + t;
    if (seen.has(idKey) || seen.has(tsKey)) { audit.duplicates++; continue; }
    seen.add(idKey); seen.add(tsKey);
    eligible.push(m);
  }
  const prior = eligible.sort((a, b) => (recordTs(a) as number) - (recordTs(b) as number));

  const build = (list: MetricRecord[], src: BaselineInfo['source'], note?: string): BaselineInfo => {
    const recent = list.filter((m) => now - (recordTs(m) as number) <= WINDOW_DAYS * DAY_MS);
    const nH = countValid(list, 'hrv');
    const nR = countValid(list, 'rhr');
    // Suficiência por componente: a janela de 30 dias precisa de ≥MIN_WINDOW_RECORDS
    // válidos para o componente; o fallback para histórico total precisa de
    // ≥MIN_TOTAL_HISTORY válidos.
    const nHRecent = countValid(recent, 'hrv');
    const nRRecent = countValid(recent, 'rhr');
    const sH = src === 'window'
      ? nHRecent >= MIN_WINDOW_RECORDS
      : nH >= MIN_TOTAL_HISTORY;
    const sR = src === 'window'
      ? nRRecent >= MIN_WINDOW_RECORDS
      : nR >= MIN_TOTAL_HISTORY;
    return {
      records: list, source: src, withinWindow: recent.length, audit,
      nValidHrv: nH, nValidRhr: nR,
      sufficientForHrv: sH, sufficientForRhr: sR, sufficientForHrvRhr: sH && sR,
      note
    };
  };

  if (!prior.length) {
    return { records: [], source: 'current', withinWindow: 0, nValidHrv: 0, nValidRhr: 0,
      sufficientForHrv: false, sufficientForRhr: false, sufficientForHrvRhr: false,
      note: 'Sem histórico anterior; só existe o dia corrente.', audit };
  }
  const recent = prior.filter((m) => now - (recordTs(m) as number) <= WINDOW_DAYS * DAY_MS);
  if (recent.length >= MIN_WINDOW_RECORDS) return build(recent, 'window');
  if (prior.length >= MIN_TOTAL_HISTORY) {
    return build(prior, 'fallback',
      `Histórico curto na janela de ${WINDOW_DAYS} dias (${recent.length} < ${MIN_WINDOW_RECORDS}); usando ${prior.length} registros anteriores disponíveis.`);
  }
  return build(prior, 'insufficient',
    `Histórico insuficiente: ${prior.length} registro(s) anterior(es), menos que ${MIN_TOTAL_HISTORY}.`);
}

function componentHrv(currentValue: number, baseline: BaselineInfo, currentQuality: DataQuality, note?: string): ComponentInfo {
  const base = baseline.sufficientForHrv
    ? stats(baseline.records.map((m) => {
        const r = validHrvWrap(m.hrv_ms);
        return r.ok ? r.value : null;
      }), 'hrv')
    : null;
  if (!baseline.sufficientForHrv) {
    return {
      key: 'hrv', label: 'VFC', available: true, value: currentValue,
      weight: WEIGHTS.hrv, score: null, z: null,
      quality: 'baseline_insufficient', baselineN: baseline.nValidHrv,
      baselineSource: baseline.source,
      reason: 'VFC disponível no dia, mas o histórico anterior tem ' + baseline.nValidHrv + ' registro(s) válidos — o mínimo são ' + MIN_TOTAL_HISTORY + ' (ou ' + MIN_WINDOW_RECORDS + ' na janela de ' + WINDOW_DAYS + ' dias).'
    };
  }
  const z = base ? zScore(currentValue, base) : 0;
  return {
    key: 'hrv', label: 'VFC', available: true, value: currentValue,
    weight: WEIGHTS.hrv, score: scoreFromZ(z, true), z, quality: currentQuality,
    baselineN: base?.n ?? 0, baselineSource: baseline.source,
    baselineMean: base?.mean, baselineSdUsed: base?.sdUsed, note
  };
}

function componentRhr(currentValue: number, baseline: BaselineInfo, currentQuality: DataQuality): ComponentInfo {
  const base = baseline.sufficientForRhr
    ? stats(baseline.records.map((m) => {
        const r = validRhrWrap(m.rhr_bpm);
        return r.ok ? r.value : null;
      }), 'rhr')
    : null;
  if (!baseline.sufficientForRhr) {
    return {
      key: 'rhr', label: 'FCR', available: true, value: currentValue,
      weight: WEIGHTS.rhr, score: null, z: null,
      quality: 'baseline_insufficient', baselineN: baseline.nValidRhr,
      baselineSource: baseline.source,
      reason: 'FCR disponível no dia, mas o histórico anterior tem ' + baseline.nValidRhr + ' registro(s) válidos.'
    };
  }
  const z = base ? zScore(currentValue, base) : 0;
  return {
    key: 'rhr', label: 'FCR', available: true, value: currentValue,
    weight: WEIGHTS.rhr, score: scoreFromZ(z, false), z, quality: currentQuality,
    baselineN: base?.n ?? 0, baselineSource: baseline.source,
    baselineMean: base?.mean, baselineSdUsed: base?.sdUsed
  };
}

function componentSleep(currentValue: number): ComponentInfo {
  return {
    key: 'sleep', label: 'Sono', available: true, value: currentValue,
    weight: WEIGHTS.sleep, score: clamp(currentValue, 0, 100), z: null,
    quality: 'valid', baselineN: 0
  };
}

export function explain(history: MetricRecord[] | null | undefined, currentMetric: MetricRecord | null): RecoveryResult {
  const current = currentMetric || (history && history[0]) || null;
  const noCurrent: RecoveryResult = {
    version: RECOVERY_VERSION,
    score: null, zone: null, zoneLabel: null, color: null,
    provisional: true, sufficient: false, baselineRecords: 0,
    baselineSource: 'none', withinWindow: 0, components: null,
    reason: 'Nenhum registro disponível.', confidence: 0, rawWeighted: null
  };
  if (!current) return noCurrent;

  const baseline = baselineRecords(history || [], current);
  const components: ComponentInfo[] = [];
  const reasons: string[] = [];
  if (baseline.audit) {
    const a = baseline.audit; const parts: string[] = [];
    if (a.excludedSameDay) parts.push(a.excludedSameDay + ' registro(s) do próprio dia excluído(s) da linha de base');
    if (a.duplicates) parts.push(a.duplicates + ' duplicado(s) ignorado(s)');
    if (a.invalidTimestamp) parts.push(a.invalidTimestamp + ' com data inválida ignorado(s)');
    if (parts.length) reasons.push(parts.join('; ') + '.');
  }

  // HRV — sempre adicionamos o componente (disponível ou não) para transparência.
  const hrvRes = validHrvWrap(current.hrv_ms);
  if (hrvRes.ok) {
    components.push(componentHrv(hrvRes.value, baseline, hrvRes.kind, hrvRes.note));
    if (hrvRes.kind === 'suspicious' && hrvRes.note) reasons.push(hrvRes.note);
  } else if (current.hrv_ms !== undefined && current.hrv_ms !== null && current.hrv_ms !== '') {
    const reason = (hrvRes as { ok: false; reason: string }).reason;
    components.push({
      key: 'hrv', label: 'VFC', available: false, value: null, weight: WEIGHTS.hrv,
      score: null, z: null, quality: 'invalid', baselineN: baseline.nValidHrv,
      baselineSource: baseline.source, reason: `VFC descartada (${String(current.hrv_ms)} ms): ${reason}`
    });
    reasons.push(`VFC descartada (${String(current.hrv_ms)} ms): ${reason}`);
  }

  // FCR
  const rhrRes = validRhrWrap(current.rhr_bpm);
  if (rhrRes.ok) {
    components.push(componentRhr(rhrRes.value, baseline, rhrRes.kind));
  } else if (current.rhr_bpm !== undefined && current.rhr_bpm !== null && current.rhr_bpm !== '') {
    const reason = (rhrRes as { ok: false; reason: string }).reason;
    components.push({
      key: 'rhr', label: 'FCR', available: false, value: null, weight: WEIGHTS.rhr,
      score: null, z: null, quality: 'invalid', baselineN: baseline.nValidRhr,
      baselineSource: baseline.source, reason: `FCR descartada (${String(current.rhr_bpm)} bpm): ${reason}`
    });
  }

  // Sono
  const sleepRaw = current['sleep_%'] ?? current.sleep_percent;
  const sleepRes = validSleepWrap(sleepRaw);
  if (sleepRes.ok) components.push(componentSleep(sleepRes.value));

  const availableComponents = components.filter((c) => c.available);
  if (!availableComponents.length) {
    return {
      ...noCurrent,
      baselineSource: baseline.source, withinWindow: baseline.withinWindow,
      baselineRecords: baseline.records.length,
      reason: 'Nenhum componente válido (VFC, FCR ou pontuação do sono) no registro atual.',
      provisional: !baseline.sufficientForHrvRhr,
      sufficient: false
    };
  }

  const weighted: Array<{ w: number; s: number }> = [];
  for (const c of components) {
    if (c.available && c.score !== null && c.score !== undefined) weighted.push({ w: c.weight, s: c.score });
  }
  const totalWeight = weighted.reduce((acc, x) => acc + x.w, 0);

  const hasHrv = components.some((c) => c.key === 'hrv' && c.available);
  const hasRhr = components.some((c) => c.key === 'rhr' && c.available);
  const hrvReady = components.some((c) => c.key === 'hrv' && c.available && c.score !== null);
  const rhrReady = components.some((c) => c.key === 'rhr' && c.available && c.score !== null);
  const needsBaseline = hasHrv || hasRhr;
  const hrvRhrReady = (!hasHrv || hrvReady) && (!hasRhr || rhrReady);

  let score: number | null = null;
  let rawWeighted: number | null = null;
  let provisional = false;
  let sufficient = true;

  if (baseline.source === 'none' || baseline.source === 'current' || baseline.source === 'insufficient') {
    sufficient = false;
    provisional = true;
  }

  if (needsBaseline && !hrvRhrReady) {
    // Há VFC/FCR mas sem baseline estatístico suficiente. O sono sozinho não
    // sustenta a pontuação — devolvemos null com motivo explícito.
    sufficient = false;
    provisional = true;
    score = null;
    reasons.push('Baseline insuficiente para VFC/FCR: pontuação indisponível até acumular histórico válido.');
  } else if (totalWeight > 0) {
    rawWeighted = weighted.reduce((acc, x) => acc + x.s * x.w, 0) / totalWeight;
    score = Math.round(clamp(rawWeighted, 0, 100));
  }

  const zone = zoneOf(score);
  const zoneInfo = zone ? ZONES[zone] : null;

  if (baseline.note) reasons.push(baseline.note);
  const allKeys: Array<[ComponentInfo['key'], string]> = [['hrv','VFC'],['rhr','FCR'],['sleep','Sono']];
  const missingLabels = allKeys.filter(([k]) => !components.find((c) => c.key === k)).map(([,n]) => n);
  if (missingLabels.length) reasons.push('Componentes em falta: ' + missingLabels.join(', ') + '.');
  if (baseline.source === 'fallback' && baseline.sufficientForHrvRhr) {
    reasons.push(`Histórico curto: usando ${baseline.records.length} registros anteriores (${baseline.withinWindow} na janela de ${WINDOW_DAYS} dias).`);
  }

  const confidence = totalWeight;
  return {
    version: RECOVERY_VERSION,
    score, zone, zoneLabel: zoneInfo?.label ?? null, color: zoneInfo?.color ?? null,
    provisional, sufficient,
    baselineRecords: baseline.records.length,
    baselineSource: baseline.source, withinWindow: baseline.withinWindow,
    components, reason: reasons.join(' ').trim(),
    confidence, rawWeighted
  };
}

export function calculate(history: MetricRecord[] | null | undefined, current: MetricRecord | null): number | null {
  return explain(history, current).score;
}

export function selfTest() {
  const zero = Date.UTC(2026, 0, 1);
  function rec(offsetDays: number, v: Partial<MetricRecord>): MetricRecord {
    return { id: 'r' + offsetDays, recorded_at: new Date(zero + offsetDays * DAY_MS).toISOString(), ...v };
  }
  const today = rec(60, { hrv_ms: 55, rhr_bpm: 51, 'sleep_%': 85 });
  const windowSix = Array.from({ length: 6 }, (_, i) => rec(54 + i, { hrv_ms: 50 + (i % 5), rhr_bpm: 50 + (i % 3) })).concat(today);
  const currentOnly = [today];
  const twoOld = [rec(0, { hrv_ms: 50, rhr_bpm: 52 }), rec(1, { hrv_ms: 52, rhr_bpm: 51 }), today];
  const zeroHrvToday = [rec(58, { hrv_ms: 50, rhr_bpm: 52 }), rec(59, { hrv_ms: 51, rhr_bpm: 51 }), rec(60, { hrv_ms: 0, rhr_bpm: 51, 'sleep_%': 80 })];

  const tests: Array<[string, boolean]> = [
    ['Sem histórico → null', explain([], null).score === null],
    ['Um único registro → score null (não 80)', calculate(currentOnly, today) === null],
    ['Baseline só de 2 registros (< MIN_TOTAL_HISTORY=3) → score null',
      explain(twoOld, today).provisional === true && explain(twoOld, today).sufficient === false && explain(twoOld, today).score === null],
    ['Janela com ≥ 5 → pontua', explain(windowSix, today).score !== null && explain(windowSix, today).sufficient === true],
    ['HRV=0 é inválido e não entra como componente',
      explain(zeroHrvToday, zeroHrvToday[2]).components!.findIndex((c) => c.key === 'hrv' && c.available) === -1],
    ['Zonas verde/amarelo/vermelho existem', zoneOf(80) === 'green' && zoneOf(50) === 'yellow' && zoneOf(20) === 'red'],
    ['Score satura em 0 e 100', scoreFromZ(10, true) === 100 && scoreFromZ(-10, true) === 0],
  ];
  return tests.map(([t, p]) => ({ test: t, passed: Boolean(p) }));
}
