/* Contratos de tipos da camada de integridade (src/modules/integrity.js).
   A implementação continua em JavaScript puro para preservar exatamente o
   comportamento já validado; este arquivo define o contrato usado pelo
   TypeScript e pelo `tsc --noEmit`. */

export type DataStatus = 'missing' | 'invalid' | 'suspect' | 'valid';

export interface Classified {
  value: number | null;
  status: DataStatus;
  reason: string;
}

export interface TimestampResult {
  status: 'valid' | 'invalid';
  ms: number | null;
  reason: string;
}

export interface CoverageState {
  value: number | null;
  state: 'unknown' | 'invalid' | 'sufficient' | 'insufficient';
  sufficient: boolean | null;
  reason: string;
}

export interface Provenance {
  source: string;
  method: string;
  measuredAt: number | null;
  receivedAt: number | null;
  syncedAt: number | null;
  processedAt: number | null;
  estimated: boolean;
  device: string | null;
}

export interface Issue {
  field: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface MetricData {
  hrv_ms: number | null;
  rhr_bpm: number | null;
  score: number | null;
  sleep_hours: number | null;
  deep_sleep: number | null;
  awakenings: number | null;
  sleep_hr_bpm: number | null;
  spo2_avg: number | null;
  provenance: Provenance;
}

export interface MetricValidation {
  ok: boolean;
  quality: 'valid' | 'suspect' | 'invalid' | 'empty';
  data: MetricData;
  issues: Issue[];
  recordedAt: number | null;
  day: string | null;
}

export interface SleepValidation {
  ok: boolean;
  quality: 'valid' | 'suspect' | 'invalid' | 'estimated' | 'incomplete';
  data: MetricData;
  issues: Issue[];
  coverage: CoverageState;
  estimated: boolean;
  windowHours: number | null;
  crossesMidnight: boolean;
}

export interface HealthValidation {
  ok: boolean;
  data: {
    timestamp: number;
    fc: number | null;
    spo2: number | null;
    hrv: number | null;
    temperatura: number | null;
    estresse: number | null;
  } | null;
  issues: Issue[];
  receivedAt: number | null;
}

export interface MergeConflict {
  key: string;
  resolution: 'incoming' | 'existing';
  previous: unknown;
  incoming: unknown;
}

export interface MergeResult<T = Record<string, unknown>> {
  records: T[];
  conflicts: MergeConflict[];
}

export interface Envelope<T = unknown> {
  __loopEnvelope?: boolean;
  schemaVersion?: number;
  savedAt?: number;
  data?: T;
}

export interface SnapshotState {
  state: 'missing' | 'invalid' | 'version_mismatch' | 'unavailable' | 'mismatch' | 'current';
  usable: boolean;
  reason: string;
}

export interface IntegrityApi {
  VERSION: string;
  SCHEMA_VERSION: number;
  DAY_MS: number;
  LIMITS: Record<string, Record<string, number | boolean>>;
  number(value: unknown): number | null;
  clamp(value: number, min: number, max: number): number;
  round(value: number, digits?: number): number;
  classify(value: unknown, rules?: Record<string, number | boolean>): Classified;
  validateHrv(value: unknown): Classified;
  validateRhr(value: unknown): Classified;
  validateFc(value: unknown): Classified;
  validateSpo2(value: unknown): Classified;
  validHrv(value: unknown): boolean;
  validRhr(value: unknown): boolean;
  timestamp(value: unknown): TimestampResult;
  dayKey(value: unknown, timezoneOffsetMinutes?: unknown): string | null;
  dayBounds(dia: unknown): { start: number; end: number } | null;
  provenance(values?: Record<string, unknown>): Provenance;
  snapshotState(stored: unknown, computed: unknown, storedVersion?: unknown, currentVersion?: unknown): SnapshotState;
  coverageState(value: unknown, minimum?: unknown): CoverageState;
  validateMetric(row: unknown, options?: Record<string, unknown>): MetricValidation;
  validateSleep(row: unknown): SleepValidation;
  validateHealthRecord(record: unknown, receivedAt?: unknown): HealthValidation;
  mergeRecords<T>(existing: T[], incoming: T[], key: string, options?: Record<string, unknown>): MergeResult<T>;
  readEnvelope<T>(raw: unknown, fallback: T): { data: T; schemaVersion: number; savedAt: number | null; migrated: boolean };
  writeEnvelope<T>(data: T): Envelope<T>;
  qualityLabel(state: string): string;
  sanitizeText(value: unknown, max?: number): string;
  escapeHtml(value: unknown): string;
  selfTest(): Array<{ test: string; passed: boolean }>;
}

declare global {
  // eslint-disable-next-line no-var
  var LoopIntegrity: IntegrityApi | undefined;
}
