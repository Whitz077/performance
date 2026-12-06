// Camada central de validação de dados fisiológicos e estruturais.
// Todos os validadores retornam null quando o valor é inválido/AUSENTE,
// ou o número normalizado (clampado) quando válido.
// Nunca convertemos undefined/null/"" em zero: ausência ≠ zero.

export type DataQuality = 'valid' | 'estimated' | 'provisional' | 'suspicious';
export type Result<T> =
  | { ok: true; value: T; kind: DataQuality; note?: string }
  | { ok: false; value: null; reason: string; kind: 'missing' | 'invalid' | 'out_of_range' };

// ---- Números e strings ----
export function toNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const txt = raw.trim().replace(',', '.');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(txt)) return null;
  const n = Number(txt);
  return Number.isFinite(n) ? n : null;
}

export function toInteger(raw: unknown): number | null {
  const n = toNumber(raw);
  if (n === null) return null;
  if (!Number.isInteger(n)) return null;
  return n;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// ---- Timestamps ----
export function parseTimestamp(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 && raw < 4_102_444_800_000 ? raw : null;
  }
  if (typeof raw === 'string') {
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0 && n < 4_102_444_800_000) return n;
    }
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : null;
  }
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export function dayKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---- Frequência cardíaca ----
// 0 bpm vindo da pulseira é sinal inválido/sem trava do sensor — NUNCA é válido.
export function validateHeartRate(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'FC ausente ou não numérica.', kind: 'missing' };
  if (!Number.isFinite(n) || n < 30 || n > 250) {
    return { ok: false, value: null, reason: 'FC fora do intervalo fisiológico (30–250 bpm).', kind: 'out_of_range' };
  }
  return { ok: true, value: n, kind: 'valid' };
}

// FC de repouso: faixa fisiológica aceitável 30–120 bpm.
export function validateRhr(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'FCR ausente.', kind: 'missing' };
  if (n < 30 || n > 120) {
    return { ok: false, value: null, reason: 'FCR fora do intervalo 30–120 bpm.', kind: 'out_of_range' };
  }
  return { ok: true, value: n, kind: 'valid' };
}

// ---- HRV (RMSSD) ----
// Zero é inválido: RMSSD zero é biologicamente impossível em vida.
// Faixa de repouso humano adulto tipicamente 10–120 ms; valores até 250 podem
// ocorrer em atletas muito treinados ou pós-sono profundo. Valores acima disso
// ou abaixo de 5 são suspeitos (erro do sensor / protocolo incorreto).
export function validateHrv(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'VFC (RMSSD) ausente.', kind: 'missing' };
  if (!Number.isFinite(n) || n <= 0 || n > 500) {
    return { ok: false, value: null, reason: 'VFC fora do intervalo (0 < RMSSD ≤ 500 ms).', kind: 'out_of_range' };
  }
  if (n < 5) return { ok: false, value: null, reason: 'VFC fisiologicamente suspeita (< 5 ms).', kind: 'invalid' };
  if (n > 250) return { ok: true, value: n, kind: 'suspicious', note: 'VFC acima de 250 ms: possível erro de sensor, mantida com ressalva.' };
  return { ok: true, value: n, kind: 'valid' };
}

// ---- SpO2 ----
export function validateSpo2(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'SpO2 ausente.', kind: 'missing' };
  if (n < 70 || n > 100) return { ok: false, value: null, reason: 'SpO2 fora do intervalo 70–100%.', kind: 'out_of_range' };
  return { ok: true, value: n, kind: 'valid' };
}

// ---- Sono ----
export function validateSleepHours(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'Horas de sono ausentes.', kind: 'missing' };
  if (n <= 0 || n > 24) return { ok: false, value: null, reason: 'Horas de sono fora de 0–24h.', kind: 'out_of_range' };
  return { ok: true, value: n, kind: 'valid' };
}

export function validateAwakenings(raw: unknown): Result<number> {
  const n = toInteger(raw);
  if (n === null) return { ok: false, value: null, reason: 'Nº de despertares ausente.', kind: 'missing' };
  if (n < 0 || n > 100) return { ok: false, value: null, reason: 'Nº de despertares fora de 0–100.', kind: 'out_of_range' };
  return { ok: true, value: n, kind: 'valid' };
}

export function validateDeepSleep(hours: number | null, deepRaw: unknown): Result<number> {
  const n = toNumber(deepRaw);
  if (n === null) return { ok: false, value: null, reason: 'Sono profundo ausente.', kind: 'missing' };
  if (n < 0 || n > 24) return { ok: false, value: null, reason: 'Sono profundo fora de 0–24h.', kind: 'out_of_range' };
  if (hours !== null && n > hours + 0.01) {
    return { ok: false, value: null, reason: 'Sono profundo não pode exceder o total.', kind: 'invalid' };
  }
  return { ok: true, value: n, kind: 'valid' };
}

export function validateSleepPercent(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'Pontuação do sono ausente.', kind: 'missing' };
  if (n < 0 || n > 100) return { ok: false, value: null, reason: 'Pontuação do sono fora de 0–100.', kind: 'out_of_range' };
  return { ok: true, value: n, kind: 'valid' };
}

// ---- RPE ----
export function validateRpe(raw: unknown): Result<number> {
  const n = toNumber(raw);
  if (n === null) return { ok: false, value: null, reason: 'RPE ausente.', kind: 'missing' };
  if (n < 0 || n > 10) return { ok: false, value: null, reason: 'RPE deve estar entre 0 e 10 (CR10).', kind: 'out_of_range' };
  return { ok: true, value: n, kind: 'valid' };
}

// ---- Identificadores ----
export function validateId(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s || s.length > 128) return null;
  // Não permite caracteres de controle ou barras/ponto-evírgulas que possam
  // ser usados como injeção em chaves de armazenamento.
  if (!/^[A-Za-z0-9_.\-:@]+$/.test(s)) return null;
  return s;
}

// ---- Cobertura ----
export function validateCoverage(validMs: number, totalMs: number): number {
  if (!(totalMs > 0)) return 0;
  return clamp(validMs / totalMs, 0, 1);
}

// Remoção de duplicatas e fora-de-ordem em séries temporais.
export function sortUniqueTimestamps<T extends { t: number }>(samples: T[]): T[] {
  const sorted = samples.slice().sort((a, b) => a.t - b.t);
  const out: T[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (!last || last.t !== s.t) out.push(s);
  }
  return out;
}
