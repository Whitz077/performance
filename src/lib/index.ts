// Biblioteca central de algoritmos e protocolos do Loop.
// Módulos puros (sem dependência de DOM/Web Bluetooth) — podem ser executados
// em Node para testes ou reutilizados em outros contextos.
export * as Validation from './validation.js';
export * as Sleep from './sleep.js';
export * as Recovery from './recovery.js';
export * as BLEProtocol from './ble/protocol.js';

export { SLEEP_VERSION } from './sleep.js';
export { RECOVERY_VERSION } from './recovery.js';
export { BLE_VERSION } from './ble/protocol.js';
