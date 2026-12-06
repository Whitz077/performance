/* Contratos de tipos da carga esportiva (src/modules/football-load.js).
   Implementação preservada em JavaScript; este arquivo define o contrato
   usado pelo TypeScript e pelo `tsc --noEmit`. */

export interface LoadCategoryBase {
  available: boolean;
  value: number | null;
  reason: string;
}

export interface PerceivedLoad extends LoadCategoryBase {
  unit?: string;
  rpe?: number;
  minutes?: number | null;
  method?: string;
  source?: string;
}

export interface CardiovascularLoad extends LoadCategoryBase {
  unit?: string;
  method?: string;
  source?: string;
  coverage?: number | null;
  estimated?: boolean;
}

export interface NeuromuscularLoad extends LoadCategoryBase {
  series?: number;
  volumeKg?: number;
  unit?: string;
  source?: string;
}

export interface ExternalField {
  key: string;
  label: string;
  unit?: string;
}

export interface ExternalLoad {
  available: boolean;
  source: 'manual';
  measuredAutomatically: false;
  values: Record<string, number | null> | null;
  availableFields: string[];
  fields: ExternalField[];
  issues: Array<{ field: string; code: string; message: string }>;
  reason: string;
}

export interface FootballLoadReport {
  version: string;
  ok: boolean;
  reason?: string;
  type?: string;
  typeLabel?: string;
  durationMin?: number | null;
  categories: {
    cardiovascular: CardiovascularLoad;
    perceived: PerceivedLoad;
    neuromuscular: NeuromuscularLoad;
    external: ExternalLoad;
  } | null;
  available?: string[];
  externalMeasuredAutomatically?: boolean;
  notes?: string[];
}

export interface FootballLoadApi {
  VERSION: string;
  ACTIVITY_TYPES: Record<string, { key: string; label: string; category: string }>;
  EXTERNAL_FIELDS: ExternalField[];
  activityType(type: unknown): { key: string; label: string; category: string };
  externalLoad(activity: unknown): ExternalLoad;
  perceivedLoad(activity: unknown): PerceivedLoad;
  cardiovascularLoad(activity: unknown): CardiovascularLoad;
  neuromuscularLoad(activity: unknown): NeuromuscularLoad;
  build(activity: unknown): FootballLoadReport;
  selfTest(): Array<{ test: string; passed: boolean }>;
}

declare global {
  // eslint-disable-next-line no-var
  var LoopFootballLoad: FootballLoadApi | undefined;
}
