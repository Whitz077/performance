// PerformanceSleep — pontuação 0–100 em cinco pilares. MODELO PRÓPRIO E HEURÍSTICO (sleep@2):
// não é medição clínica nem validada contra polissonografia.
//
// Fórmula (idêntica à v1 quando todos os dados são válidos, preservando o histórico salvo):
//   duração   = min(horas / meta, 1) × 40
//   profundo  = min((profundo / horas) / 0,22, 1) × 25     (0,22 = referência heurística de fração de sono profundo)
//   estabilidade = max(15 − 3 × despertares, 0)
//   cardíaco  = 10 se (FC do sono − FCR) ≤ 2; 7 se ≤ 5; 4 se ≤ 10; senão 1
//   oxigênio  = 10 se SpO₂ ≥ 95; 6 se ≥ 92; senão 2
//   nota      = round(soma)  — SOMENTE com os 5 pilares válidos e meta configurada.
//
// Regras de integridade:
//  • Dado ausente nunca vira zero; dado fornecido e inválido (ex.: FC 0, profundo > total) torna a nota indisponível.
//  • Pesos NÃO são redistribuídos para produzir a nota: com pilares ausentes a nota é null e, havendo ≥ 3 pilares,
//    expõe-se `partialEstimate` (normalizada, marcada como parcial, nunca salva nem usada na Recuperação).
//  • Sem meta individual a nota fica indisponível; a interface pode passar a referência padrão de 8 h
//    explicitamente com goalSource = 'default', e o resultado a identifica como tal.
//  • Ausência de registro nunca é interpretada como tempo acordado.

import {
  toNumber, clamp,
  validateSleepHours, validateDeepSleep, validateAwakenings,
  validateHeartRate, validateRhr, validateSpo2,
  type DataQuality, type Result
} from './validation.js';

export const SLEEP_VERSION = 'sleep@2';
export const MIN_PILLARS_FOR_PARTIAL_ESTIMATE = 3;
export const PILLAR_WEIGHTS = Object.freeze({ duration: 40, deepSleep: 25, stability: 15, cardiac: 10, oxygen: 10 });

export type PillarKey = keyof typeof PILLAR_WEIGHTS;
export type GoalSource = 'configured' | 'default' | 'missing';

export interface SleepMetricsInput {
  sleep_hours?: unknown; deep_sleep?: unknown; awakenings?: unknown;
  sleep_hr_bpm?: unknown; rhr_bpm?: unknown; spo2_avg?: unknown;
  [k: string]: unknown;
}
export interface SleepExplainOptions { goalSource?: 'configured' | 'default'; }

export interface SleepComponentStatus {
  available: boolean; value: number | null; unit?: string;
  quality: DataQuality | 'missing'; source?: string; note?: string;
}
export type SleepPillars = Record<PillarKey, number>;

export interface SleepResult {
  version: typeof SLEEP_VERSION;
  model: 'heuristic';
  score: number | null;
  partialEstimate: number | null;     // normalizada, NÃO salva; só com ≥ 3 pilares
  pillars: SleepPillars | null;       // somente quando a nota existe
  availablePillars: PillarKey[];
  missingPillars: PillarKey[];
  goal: number | null;
  goalSource: GoalSource;
  reason: string;
  components: Record<PillarKey, SleepComponentStatus>;
  coverage: number;                   // fração de pilares disponíveis (0..1)
  partial: boolean;
  estimated: boolean;
  suspicious: boolean;
}

export function parseNumber(raw: unknown): number | null { return toNumber(raw); }

function mkComp(name: string, unit: string, res: Result<number>): SleepComponentStatus {
  if (res.ok) return { available: true, value: res.value, unit, quality: res.kind, source: name, note: res.note };
  return { available: false, value: null, unit, quality: res.kind === 'missing' ? 'missing' : 'suspicious', source: name, note: res.reason };
}

const LABELS: Record<PillarKey, string> = {
  duration: 'duração', deepSleep: 'sono profundo', stability: 'despertares', cardiac: 'FC do sono × FCR', oxygen: 'oxigenação'
};

export function explain(metrics: SleepMetricsInput | null | undefined, sleepGoal: unknown, options: SleepExplainOptions = {}): SleepResult {
  const src = metrics || {};
  const goalRaw = toNumber(sleepGoal);
  const goal: number | null = goalRaw !== null && goalRaw > 0 && goalRaw <= 24 ? goalRaw : null;
  const goalSource: GoalSource = goal === null ? 'missing' : (options.goalSource ?? 'configured');

  const supplied = (key: string): boolean =>
    Object.prototype.hasOwnProperty.call(src, key) && src[key] !== null && src[key] !== undefined && src[key] !== '';

  const hoursRes = validateSleepHours(src.sleep_hours);
  const hours = hoursRes.ok ? hoursRes.value : null;
  const deepRes: Result<number> = hours !== null
    ? validateDeepSleep(hours, src.deep_sleep)
    : { ok: false, value: null, reason: 'Sono profundo depende do total de horas.', kind: 'missing' };
  const awkRes = validateAwakenings(src.awakenings);
  const sleepHrRes = validateHeartRate(src.sleep_hr_bpm);
  const rhrRes = validateRhr(src.rhr_bpm);
  const o2Res = validateSpo2(src.spo2_avg);

  const hoursV = hoursRes.ok ? hoursRes.value : null;
  const deepV = deepRes.ok ? deepRes.value : null;
  const awkV = awkRes.ok ? awkRes.value : null;
  const sleepHr = sleepHrRes.ok ? sleepHrRes.value : null;
  const rhr = rhrRes.ok ? rhrRes.value : null;
  const o2V = o2Res.ok ? o2Res.value : null;

  const durationComp: SleepComponentStatus = goal === null
    ? { available: false, value: hoursV, unit: 'h', quality: 'missing', source: 'duration', note: 'Meta de sono não configurada.' }
    : mkComp('duration', 'h', hoursRes);
  const components: Record<PillarKey, SleepComponentStatus> = {
    duration: durationComp,
    deepSleep: mkComp('deep', 'h', deepRes),
    stability: mkComp('awakenings', 'x', awkRes),
    cardiac: sleepHr !== null && rhr !== null
      ? { available: true, value: sleepHr - rhr, unit: 'bpm', quality: 'valid', source: 'sleep_hr_vs_rhr' }
      : { available: false, value: null, unit: 'bpm', quality: sleepHrRes.ok || rhrRes.ok || supplied('sleep_hr_bpm') || supplied('rhr_bpm') ? 'suspicious' : 'missing', source: 'cardiac', note: 'FC do sono e FCR válidas são necessárias.' },
    oxygen: mkComp('spo2', '%', o2Res)
  };

  const keys = Object.keys(PILLAR_WEIGHTS) as PillarKey[];
  const availablePillars = keys.filter((k) => components[k].available);
  const missingPillars = keys.filter((k) => !components[k].available);
  const coverage = availablePillars.length / keys.length;

  // Valores FORNECIDOS porém inválidos tornam a nota indisponível (não são tratados como ausentes).
  const invalidSupplied: string[] = [];
  const check = (key: string, res: Result<number>, label: string) => { if (supplied(key) && !res.ok) invalidSupplied.push(label + ' inválido(a): ' + res.reason); };
  check('sleep_hours', hoursRes, 'horas de sono'); check('deep_sleep', deepRes, 'sono profundo');
  check('awakenings', awkRes, 'despertares'); check('sleep_hr_bpm', sleepHrRes, 'FC do sono');
  check('rhr_bpm', rhrRes, 'FCR'); check('spo2_avg', o2Res, 'SpO2');
  const suspicious = invalidSupplied.length > 0;

  const base = { version: SLEEP_VERSION as typeof SLEEP_VERSION, model: 'heuristic' as const, goal, goalSource, components, coverage, availablePillars, missingPillars, estimated: false, suspicious };

  if (suspicious) {
    return { ...base, score: null, partialEstimate: null, pillars: null, partial: false,
      reason: 'Pontuação indisponível: ' + invalidSupplied.join('; ') + '.' };
  }

  // Estimativa parcial: normalização explícita, identificada, nunca salva.
  let partialEstimate: number | null = null;
  const pillars: SleepPillars = {
    duration: availablePillars.includes('duration') && hoursV !== null && goal !== null ? Math.min(hoursV / goal, 1) * PILLAR_WEIGHTS.duration : 0,
    deepSleep: availablePillars.includes('deepSleep') && deepV !== null && hoursV !== null ? Math.min((deepV / hoursV) / 0.22, 1) * PILLAR_WEIGHTS.deepSleep : 0,
    stability: awkV !== null ? Math.max(15 - awkV * 3, 0) : 0,
    cardiac: sleepHr !== null && rhr !== null ? (() => { const d = sleepHr - rhr; return d <= 2 ? 10 : d <= 5 ? 7 : d <= 10 ? 4 : 1; })() : 0,
    oxygen: o2V !== null ? (o2V >= 95 ? 10 : o2V >= 92 ? 6 : 2) : 0
  };

  if (missingPillars.length > 0) {
    if (availablePillars.length >= MIN_PILLARS_FOR_PARTIAL_ESTIMATE) {
      const weight = availablePillars.reduce((s, k) => s + PILLAR_WEIGHTS[k], 0);
      const raw = availablePillars.reduce((s, k) => s + pillars[k], 0);
      partialEstimate = Math.round(clamp(raw * (100 / weight), 0, 100));
    }
    const parts = ['Pontuação indisponível: faltam ' + missingPillars.map((k) => LABELS[k]).join(', ') + ' (' + availablePillars.length + ' de 5 pilares disponíveis).'];
    if (goal === null) parts.push('Configure a meta de sono para calcular a duração.');
    if (partialEstimate !== null) parts.push('Estimativa parcial (não salva, não usada na Recuperação): ' + partialEstimate + ' com ' + availablePillars.length + ' de 5 pilares.');
    return { ...base, score: null, partialEstimate, pillars: null, partial: true, reason: parts.join(' ') };
  }

  const total = keys.reduce((s, k) => s + pillars[k], 0);
  const reasons: string[] = [];
  if (goalSource === 'default') reasons.push('Meta padrão de ' + goal + ' h (sem meta individual): a duração usa essa referência.');
  return { ...base, score: Math.round(clamp(total, 0, 100)), partialEstimate: null, pillars, partial: false, reason: reasons.join(' ') };
}

export function calculate(metrics: SleepMetricsInput | null | undefined, sleepGoal: unknown): number | null {
  return explain(metrics, sleepGoal).score;
}

// Verificações puras (console: PerformanceSleep.selfTest()). Cada caso compara com valor esperado fixo.
export function selfTest(): Array<{ test: string; expected: number | null; actual: number | null; passed: boolean }> {
  const base: SleepMetricsInput = { sleep_hours: 8, deep_sleep: 1.76, awakenings: 0, sleep_hr_bpm: 50, rhr_bpm: 50, spo2_avg: 97 };
  type Case = [string, Partial<Record<keyof SleepMetricsInput, unknown>>, unknown, number | null];
  const cases: Case[] = [
    ['Todos os pilares completos', {}, 8, 100],
    ['Teto de duração e sono profundo', { sleep_hours: 10, deep_sleep: 3 }, 8, 100],
    ['Soma ponderada, arredondamento final', { sleep_hours: 6, deep_sleep: 0.66, awakenings: 2, sleep_hr_bpm: 54, spo2_avg: 93 }, 8, 65],
    ['FC do sono abaixo da FCR', { sleep_hr_bpm: 45 }, 8, 100],
    ['FC em +2', { sleep_hr_bpm: 52 }, 8, 100],
    ['FC acima de +2', { sleep_hr_bpm: 52.1 }, 8, 97],
    ['FC em +5', { sleep_hr_bpm: 55 }, 8, 97],
    ['FC acima de +5', { sleep_hr_bpm: 55.1 }, 8, 94],
    ['FC em +10', { sleep_hr_bpm: 60 }, 8, 94],
    ['FC acima de +10', { sleep_hr_bpm: 60.1 }, 8, 91],
    ['Oxigenação em 95', { spo2_avg: 95 }, 8, 100],
    ['Oxigenação em 94,9', { spo2_avg: 94.9 }, 8, 96],
    ['Oxigenação em 92', { spo2_avg: 92 }, 8, 96],
    ['Oxigenação abaixo de 92', { spo2_avg: 91.9 }, 8, 92],
    ['Penalidade máxima por despertares', { awakenings: 50 }, 8, 85],
    ['Sono profundo zero é um dado válido', { deep_sleep: 0 }, 8, 75],
    ['Sem meta: nota indisponível (não assume 8 h)', {}, null, null],
    ['Meta zero', {}, 0, null],
    ['Sem despertares informados', { awakenings: '' }, 8, null],
    ['Total de sono zero', { sleep_hours: 0, deep_sleep: 0 }, 8, null],
    ['Sono profundo maior que total', { deep_sleep: 9 }, 8, null],
    ['Números com vírgula', { sleep_hours: '8', deep_sleep: '1,76', awakenings: '0', spo2_avg: '97,5' }, '8', 100],
    ['Texto não numérico', { sleep_hours: '8h' }, 8, null],
    ['Valor ausente não vira zero', { spo2_avg: null }, 8, null],
    ['Oxigenação acima de 100', { spo2_avg: 100.1 }, 8, null],
    ['Despertares negativos', { awakenings: -1 }, 8, null],
    ['Despertares fracionários', { awakenings: 1.5 }, 8, null],
    ['Sono profundo negativo', { deep_sleep: -1 }, 8, null],
    ['FC do sono 0 bpm (sensor sem trava) é inválida', { sleep_hr_bpm: 0 }, 8, null],
    ['Pilares ausentes: nota indisponível (não redistribui pesos)', { sleep_hr_bpm: null, rhr_bpm: null, spo2_avg: null }, 8, null],
    ['Limite inferior da escala', { sleep_hours: 0.01, deep_sleep: 0, awakenings: 10, sleep_hr_bpm: 70, spo2_avg: 90 }, 24, 3]
  ];
  return cases.map((c) => {
    const merged: Record<string, unknown> = { ...base, ...c[1] };
    for (const k of Object.keys(c[1])) if ((c[1] as Record<string, unknown>)[k] === null) delete merged[k];
    const actual = calculate(merged, c[2]);
    return { test: c[0], expected: c[3], actual, passed: actual === c[3] };
  });
}
