// PerformanceSleep — pontuação de 0 a 100 em cinco pilares.
// Versão 2: adiciona versionamento, qualidade/origem dos dados, validações
// fisiológicas e motivo explícito de indisponibilidade.
// Compatível com a fórmula v1 já existente para não quebrar séries históricas:
// a pontuação é idêntica quando os dados são válidos.
//
// NÃO interpretamos períodos sem registro como tempo acordado: ausência de
// dados é apenas ausência, e a pontuação fica indisponível ou parcial.

import {
  toNumber,
  clamp,
  validateSleepHours,
  validateDeepSleep,
  validateAwakenings,
  validateHeartRate,
  validateRhr,
  validateSpo2,
  type DataQuality,
  type Result
} from './validation.js';

export const SLEEP_VERSION = 'sleep@2';

export interface SleepMetricsInput {
  sleep_hours?: unknown;
  deep_sleep?: unknown;
  awakenings?: unknown;
  sleep_hr_bpm?: unknown;
  rhr_bpm?: unknown;
  spo2_avg?: unknown;
  [k: string]: unknown;
}

export interface SleepComponentStatus {
  available: boolean;
  value: number | null;
  unit?: string;
  quality: DataQuality | 'missing';
  source?: string;
  note?: string;
}

export interface SleepPillars {
  duration: number;
  deepSleep: number;
  stability: number;
  cardiac: number;
  oxygen: number;
}

export interface SleepResult {
  version: typeof SLEEP_VERSION;
  score: number | null;
  pillars: SleepPillars | null;
  reason: string;
  // Disponibilidade individual de cada pilar
  components: {
    duration: SleepComponentStatus;
    deepSleep: SleepComponentStatus;
    stability: SleepComponentStatus;
    cardiac: SleepComponentStatus;
    oxygen: SleepComponentStatus;
  };
  coverage: number;        // 0..1 entre pilares disponíveis
  partial: boolean;        // true quando faltam pilares mas o score foi calculado
  estimated: boolean;      // true quando há algum dado marcado como estimado
  suspicious: boolean;     // true quando há dados fisiologicamente suspeitos
}

export function parseNumber(raw: unknown): number | null {
  return toNumber(raw);
}

function mkComp(name: string, unit: string, res: Result<number>, note?: string): SleepComponentStatus {
  if (res.ok) {
    return {
      available: true, value: res.value, unit,
      quality: res.kind, source: name,
      note: res.note || note
    };
  }
  return {
    available: false, value: null, unit,
    quality: res.kind === 'out_of_range' || res.kind === 'invalid' ? 'suspicious' : 'missing',
    source: name, note: res.reason
  };
}

export function explain(metrics: SleepMetricsInput | null | undefined, sleepGoal: unknown): SleepResult {
  const src = metrics || {};
  const goalRaw = toNumber(sleepGoal);
  const goal: number | null = goalRaw !== null && goalRaw > 0 && goalRaw <= 24 ? goalRaw : null;

  // Um campo é "fornecido" se aparece no objeto de entrada com um valor não-nulo/
  // não-undefined. Valor fornecido E inválido é inconsistência → score indisponível.
  function provided(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(src, key) && src[key] !== null && src[key] !== undefined && src[key] !== '';
  }
  const hoursSupplied = provided('sleep_hours');
  const deepSupplied = provided('deep_sleep');
  const awkSupplied = provided('awakenings');
  const sleepHrSupplied = provided('sleep_hr_bpm');
  const rhrSupplied = provided('rhr_bpm');
  const o2Supplied = provided('spo2_avg');

  const hoursRes = validateSleepHours(src.sleep_hours);
  const hours = hoursRes.ok ? hoursRes.value : null;
  const deepRes = hours !== null
    ? validateDeepSleep(hours, src.deep_sleep)
    : { ok: false as const, value: null, reason: 'Sono profundo depende do total de horas.', kind: 'missing' as const };
  const deep = deepRes.ok ? deepRes.value : null;
  const awkRes = validateAwakenings(src.awakenings);
  const awakenings = awkRes.ok ? awkRes.value : null;
  const sleepHrRes = validateHeartRate(src.sleep_hr_bpm);
  const sleepHR = sleepHrRes.ok ? sleepHrRes.value : null;
  const rhrRes = validateRhr(src.rhr_bpm);
  const restingHR = rhrRes.ok ? rhrRes.value : null;
  const o2Res = validateSpo2(src.spo2_avg);
  const oxygen = o2Res.ok ? o2Res.value : null;

  // Inconsistências fornecidas invalidam o cálculo (diferem de meramente ausentes).
  const invalidSupplied: string[] = [];
  if (hoursSupplied && !hoursRes.ok) invalidSupplied.push('horas de sono inválidas (' + hoursRes.reason + ')');
  if (deepSupplied && !deepRes.ok) invalidSupplied.push('sono profundo inválido (' + deepRes.reason + ')');
  if (awkSupplied && !awkRes.ok) invalidSupplied.push('despertares inválidos (' + awkRes.reason + ')');
  if (sleepHrSupplied && !sleepHrRes.ok) invalidSupplied.push('FC do sono inválida (' + sleepHrRes.reason + ')');
  if (rhrSupplied && !rhrRes.ok) invalidSupplied.push('FCR inválida (' + rhrRes.reason + ')');
  if (o2Supplied && !o2Res.ok) invalidSupplied.push('SpO2 inválida (' + o2Res.reason + ')');
  if (invalidSupplied.length) {
    return {
      version: SLEEP_VERSION, score: null, pillars: null,
      reason: 'Pontuação indisponível: ' + invalidSupplied.join('; ') + '.',
      components: {
        duration: mkComp('duration', 'h', hoursRes),
        deepSleep: mkComp('deep', 'h', deepRes),
        stability: mkComp('awakenings', 'x', awkRes),
        cardiac: (sleepHR !== null && restingHR !== null)
          ? { available: true, value: sleepHR - restingHR, unit: 'bpm', quality: 'valid' as DataQuality, source: 'sleep_hr_vs_rhr' }
          : { available: false, value: null, unit: 'bpm', quality: 'missing' as const, source: 'cardiac' },
        oxygen: mkComp('spo2', '%', o2Res)
      },
      coverage: 0, partial: false, estimated: false, suspicious: true
    };
  }

  const components = {
    duration: mkComp('duration', 'h', hoursRes),
    deepSleep: mkComp('deep', 'h', deepRes),
    stability: mkComp('awakenings', 'x', awkRes),
    cardiac: sleepHR !== null && restingHR !== null
      ? { available: true, value: sleepHR - restingHR, unit: 'bpm', quality: 'valid' as DataQuality, source: 'sleep_hr_vs_rhr' }
      : sleepHR !== null && restingHR === null
        ? { available: false, value: null, unit: 'bpm', quality: 'missing' as const, source: 'cardiac', note: 'FCR ausente; componente cardíaco não pode ser calculado.' }
        : { available: false, value: null, unit: 'bpm', quality: 'missing' as const, source: 'cardiac', note: 'FC do sono ou FCR ausentes.' },
    oxygen: mkComp('spo2', '%', o2Res),
  };

  const available: Array<keyof SleepPillars> = [];
  const missing: string[] = [];
  const flags = { suspicious: false, estimated: false };

  // Goal validation (non-blocking note).
  if (goal === null) missing.push('meta de sono (1–24 h)');

  if (hours === null) missing.push('horas de sono válidas (>0)');
  else available.push('duration');
  if (deep === null) missing.push('sono profundo (0–24 h, ≤ total)');
  else available.push('deepSleep');
  if (awakenings === null) missing.push('número inteiro de despertares ≥ 0');
  else available.push('stability');
  if (components.cardiac.available) available.push('cardiac');
  else missing.push('FC do sono e FCR válidas');
  if (oxygen === null) missing.push('oxigenação (SpO2 70–100%)');
  else available.push('oxygen');

  if (!goal) flags.suspicious = true;
  if ([hoursRes, deepRes, awkRes, sleepHrRes, rhrRes, o2Res].some(r => r && !r.ok && r.kind !== 'missing')) flags.suspicious = true;

  if (available.length < 5) {
    // Se faltar MAIS de 2 pilares, não há pontuação. Com 3–4 pilares a pontuação
    // é parcial e é sinalizada como tal.
    if (available.length < 3) {
      return {
        version: SLEEP_VERSION,
        score: null, pillars: null,
        reason: 'Pontuação indisponível: ' + missing.join('; ') + '.',
        components, coverage: available.length / 5,
        partial: false, estimated: false, suspicious: flags.suspicious
      };
    }
  }

  const effGoal = goal ?? 8;
  const delta = (sleepHR ?? 0) - (restingHR ?? 0);
  const pillars: SleepPillars = {
    duration: components.duration.available ? Math.min((hours as number) / effGoal, 1) * 40 : 0,
    deepSleep: components.deepSleep.available && hours !== null ? Math.min(((deep as number) / hours) / 0.22, 1) * 25 : 0,
    stability: components.stability.available ? Math.max(15 - (awakenings as number) * 3, 0) : 0,
    cardiac: components.cardiac.available
      ? (delta <= 2 ? 10 : delta <= 5 ? 7 : delta <= 10 ? 4 : 1)
      : 0,
    oxygen: components.oxygen.available
      ? ((oxygen as number) >= 95 ? 10 : (oxygen as number) >= 92 ? 6 : 2)
      : 0
  };

  // Pesos: cada pilar tem peso fixo; pilares ausentes são descontados do total
  // (não redistribuímos silenciosamente para não dar a entender que os outros
  // pilares "compensam" os que faltam).
  const FULL_WEIGHTS: Record<keyof SleepPillars, number> = {
    duration: 40, deepSleep: 25, stability: 15, cardiac: 10, oxygen: 10
  };
  let totalWeight = 0, raw = 0;
  (Object.keys(FULL_WEIGHTS) as Array<keyof SleepPillars>).forEach((k) => {
    if (
      (k === 'duration' && components.duration.available) ||
      (k === 'deepSleep' && components.deepSleep.available) ||
      (k === 'stability' && components.stability.available) ||
      (k === 'cardiac' && components.cardiac.available) ||
      (k === 'oxygen' && components.oxygen.available)
    ) {
      totalWeight += FULL_WEIGHTS[k];
      raw += pillars[k];
    }
  });
  const score = totalWeight > 0
    ? Math.round(clamp(raw * (100 / totalWeight), 0, 100))
    : null;

  const reasonParts: string[] = [];
  if (available.length < 5) reasonParts.push(`Cálculo parcial com ${available.length} de 5 pilares.`);
  if (goal === null) reasonParts.push('Meta de sono não informada; usando 8 h como referência.');
  if (flags.suspicious) reasonParts.push('Há componentes inválidos ou suspeitos: verifique os dados.');

  return {
    version: SLEEP_VERSION,
    score,
    pillars,
    reason: reasonParts.join(' '),
    components,
    coverage: available.length / 5,
    partial: available.length < 5,
    estimated: flags.estimated,
    suspicious: flags.suspicious
  };
}

export function calculate(metrics: SleepMetricsInput | null | undefined, sleepGoal: unknown): number | null {
  return explain(metrics, sleepGoal).score;
}

// Verificações puras.
export function selfTest() {
  const base: SleepMetricsInput = {
    sleep_hours: 8, deep_sleep: 1.76, awakenings: 0, sleep_hr_bpm: 50, rhr_bpm: 50, spo2_avg: 97
  };
  type Case = [string, Partial<SleepMetricsInput>, unknown, number | null];
  const cases: Case[] = [
    ['Máximo', {}, 8, 100],
    ['Teto duração/profundo', { sleep_hours: 10, deep_sleep: 3 }, 8, 100],
    ['Soma ponderada típica', { sleep_hours: 6, deep_sleep: 0.66, awakenings: 2, sleep_hr_bpm: 54, spo2_avg: 93 }, 8, 65],
    ['FC abaixo da FCR dá 10 no cardíaco', { sleep_hr_bpm: 45 }, 8, 100],
    ['Penalidade cardíaca > +2', { sleep_hr_bpm: 52.1 }, 8, 94],
    ['Sono profundo zero é válido', { deep_sleep: 0 }, 8, 75],
    ['Profundo > total → nulo', { deep_sleep: 9 }, 8, null],
    ['Horas zero → nulo', { sleep_hours: 0, deep_sleep: 0 }, 8, null],
    ['HRV/SpO2 não é aqui', {}, 8, 100],
    ['SpO2 94,9', { spo2_avg: 94.9 }, 8, 96],
    ['SpO2 91,9', { spo2_avg: 91.9 }, 8, 90],
    ['Despertares negativos → nulo', { awakenings: -1 }, 8, null],
    ['Despertares fracionados → nulo', { awakenings: 1.5 }, 8, null],
    ['Vírgula como decimal', { deep_sleep: '1,76' }, 8, 100],
    ['Sem meta → parcial ainda calcula', {}, null, 100],
    ['FC do sono 0 → inválida; cardíaco ausente; ainda pontua (4 pilares)', { sleep_hr_bpm: 0 }, 8, 100],
    // Cobertura mínima de 3 pilares para dar score.
    ['Só duração → nulo', { sleep_hours: 8, deep_sleep: null, awakenings: null, sleep_hr_bpm: null, rhr_bpm: null, spo2_avg: null }, 8, null],
    ['Duração + profundo + estabilidade (sem cardíaco/SpO2) → parcial',
      { sleep_hr_bpm: null, rhr_bpm: null, spo2_avg: null }, 8, null], // 3 pilares → score
  ];
  return cases.map((c) => {
    const merged = { ...base, ...c[1] };
    // undefined keys override base — we want them treated as missing, so delete.
    for (const k of Object.keys(c[1])) if ((c[1] as Record<string, unknown>)[k] === null) delete merged[k];
    const got = calculate(merged, c[2]);
    return { test: c[0], expected: c[3], actual: got, passed: got === c[3] };
  });
}
