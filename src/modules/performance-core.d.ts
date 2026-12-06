/* Contratos de tipos do núcleo de bem-estar (src/modules/performance-core.js).
   Implementação preservada em JavaScript; este arquivo define o contrato
   usado pelo TypeScript e pelo `tsc --noEmit`. */

export type SleepQuality = 'valid' | 'suspect' | 'estimated' | 'unavailable';

export interface SleepIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface SleepAvailability {
  duration: boolean;
  deepSleep: boolean;
  stability: boolean;
  cardiac: boolean;
  oxygen: boolean;
}

export interface SleepPillars {
  duration: number;
  deepSleep: number;
  stability: number;
  cardiac: number;
  oxygen: number;
}

export interface SleepCoverage {
  value: number | null;
  state: 'unknown' | 'invalid' | 'sufficient' | 'insufficient';
  sufficient: boolean | null;
  reason: string;
}

export interface SleepExplanation {
  version: string;
  formula: string;
  score: number | null;
  pillars: SleepPillars | null;
  available: SleepAvailability;
  missing: string[];
  issues: SleepIssue[];
  coverage: SleepCoverage;
  estimated: boolean;
  windowHours: number | null;
  quality: SleepQuality;
  provisional: boolean;
  reason: string;
}

export interface SleepOptions {
  minCoverage?: number;
}

export type RecoveryZone = 'green' | 'yellow' | 'red';

export interface ComponentBaseline {
  n: number;
  mean: number;
  median: number;
  sd: number;
  mad: number;
  sdUsed: number;
  floored: boolean;
  outliers: number;
  usable?: boolean;
}

export interface RecoveryComponent {
  key: 'hrv' | 'rhr' | 'sleep';
  label: string;
  weight: number;
  available: boolean;
  current: number | null;
  z: number | null;
  score: number | null;
  baseline: ComponentBaseline | null;
  weightEffective: number;
  status: string;
  reason: string;
}

export interface RecoveryBaselineInfo {
  state: 'usable' | 'insufficient' | 'none' | 'invalid';
  usable: boolean;
  records: number;
  spanDays: number;
  windowDays: number;
  excludedOld: number;
  sameDay: number;
  future: number;
  invalid: number;
  reason: string;
}

export interface RecoveryExplanation {
  version: string;
  formula: string;
  score: number | null;
  zone: RecoveryZone | null;
  zoneLabel: string | null;
  color: string | null;
  provisional: boolean;
  baselineRecords: number;
  baselineSource: string;
  baseline: RecoveryBaselineInfo;
  withinWindow: number;
  components: RecoveryComponent[] | null;
  availableComponents: string[];
  missing: string[];
  weights: Record<string, number>;
  effectiveWeights: Record<string, number>;
  sleepVersionUnknown: boolean;
  stored?: number | null;
  snapshot: { state: string; usable: boolean; reason: string };
  reason: string;
}

export interface RecoveryOptions {
  storedVersion?: string;
}

export interface SleepApi {
  VERSION: string;
  FORMULA: string;
  PILLARS: Record<string, { key: string; label: string; weight: number }>;
  explain(metrics: unknown, sleepGoal: unknown, options?: SleepOptions): SleepExplanation;
  calculate(metrics: unknown, sleepGoal: unknown, options?: SleepOptions): number | null;
  number(value: unknown): number | null;
  availabilityOf(source: unknown): SleepAvailability;
  selfTest(): Array<{ test: string; expected?: unknown; actual?: unknown; passed: boolean }>;
}

export interface RecoveryApi {
  VERSION: string;
  FORMULA: string;
  WINDOW_DAYS: number;
  MIN_WINDOW_RECORDS: number;
  MIN_WINDOW_SPAN_DAYS: number;
  MAX_AGE_DAYS: number;
  Z_BASE: number;
  Z_FACTOR: number;
  Z_MIN: number;
  Z_MAX: number;
  Z_CLAMP: number;
  SD_FLOOR: Record<string, number>;
  WEIGHTS: Record<string, number>;
  ZONES: Record<RecoveryZone, { label: string; color: string; min: number }>;
  explain(history: unknown, currentMetric: unknown, options?: RecoveryOptions): RecoveryExplanation;
  calculate(history: unknown, currentMetric: unknown, options?: RecoveryOptions): number | null;
  baselineRecords(history: unknown, current: unknown, options?: RecoveryOptions): RecoveryBaselineInfo & { prior: number };
  stats(values: Array<number | null>, key: string): ComponentBaseline | null;
  zScore(value: number, baseline: ComponentBaseline | null): number | null;
  fromZ(z: number, higherIsBetter: boolean): number | null;
  zoneOf(score: number | null): RecoveryZone | null;
  timestamp(metric: unknown): number | null;
  currentHrv(metric: unknown): { value: number | null; state: string; reason: string };
  currentRhr(metric: unknown): { value: number | null; state: string; reason: string };
  currentSleep(metric: unknown): { value: number | null; state: string; reason: string };
  selfTest(): Array<{ test: string; passed: boolean }>;
}

declare global {
  // eslint-disable-next-line no-var
  var PerformanceSleep: SleepApi | undefined;
  // eslint-disable-next-line no-var
  var PerformanceRecovery: RecoveryApi | undefined;
}
