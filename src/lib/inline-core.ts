// Ponto de entrada para gerar o bundle inline síncrono (script#performance-core-module)
// de index.html a partir da fonte única de verdade em src/lib/.
import {
  parseTimestamp,
  validateHrv,
  validateRhr,
  validateSleepPercent,
} from './validation.js';
import * as Sleep from './sleep.js';
import * as Recovery from './recovery.js';
import * as Protocol from './ble/protocol.js';

const sleepApi = Object.freeze({
  VERSION: Sleep.SLEEP_VERSION,
  calculate: Sleep.calculate,
  explain: Sleep.explain,
  number: Sleep.parseNumber,
  toNumber: Sleep.parseNumber,
  selfTest: Sleep.selfTest,
});

const recoveryApi = Object.freeze({
  VERSION: Recovery.RECOVERY_VERSION,
  calculate: Recovery.calculate,
  explain: Recovery.explain,
  zoneOf: Recovery.zoneOf,
  ZONES: Recovery.ZONES,
  WEIGHTS: Recovery.WEIGHTS,
  WINDOW_DAYS: Recovery.WINDOW_DAYS,
  MIN_WINDOW_RECORDS: Recovery.MIN_WINDOW_RECORDS,
  MIN_TOTAL_HISTORY: Recovery.MIN_TOTAL_HISTORY,
  SD_FLOOR: Recovery.SD_FLOOR,
  Z_BASE: Recovery.Z_BASE,
  Z_FACTOR: Recovery.Z_FACTOR,
  Z_MIN: Recovery.Z_MIN,
  Z_MAX: Recovery.Z_MAX,
  validHrv: validateHrv,
  validRhr: validateRhr,
  validSleep: validateSleepPercent,
  parseTimestamp,
  baselineRecords: Recovery.baselineRecords,
  stats: Recovery.stats,
  zScore: Recovery.zScore,
  scoreFromZ: Recovery.scoreFromZ,
  fromZ: Recovery.scoreFromZ,
  selfTest: Recovery.selfTest,
});

// Protocolo BLE oficial (parser, CRC, fila de comandos, comandos confirmados) consumido pelo módulo
// LoopBLE de index.html. Não há outra implementação de CRC/framing/ACK em produção.
const bleApi = Object.freeze({ ...Protocol });

const root = (typeof window !== 'undefined' ? window : globalThis) as unknown as {
  PerformanceSleep?: typeof sleepApi;
  PerformanceRecovery?: typeof recoveryApi;
  LoopBLEProtocol?: typeof bleApi;
};

root.PerformanceSleep = sleepApi;
root.PerformanceRecovery = recoveryApi;
root.LoopBLEProtocol = bleApi;
