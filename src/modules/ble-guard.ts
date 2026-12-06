/* ============================================================================
   Loop · Proteções de transporte BLE (funções puras)
   Versão: loop-ble-guard@2

   Este módulo NÃO altera o protocolo da pulseira. Ele oferece peças testáveis
   para enquadramento/CRC, fila de comandos e máquina de estados, que são
   conectadas ao transporte real sem inventar comandos ou pacotes.

   Correções da v2 (fila de comandos):
     • O temporizador de timeout é armado ANTES do envio e pertence ao item,
       não à fila. Na v1 o temporizador era armado DEPOIS do envio e ficava
       apenas um por fila: um ACK síncrono durante o `send()` cancelava o
       temporizador do item seguinte, que ficava sem timeout e travava a fila.
     • O ACK só confirma o comando ativo se corresponder: pelo `expectedAck`
       informado ou, na ausência dele, pelo par CMD/SUBCMD do comando enviado
       (protocolo YCBT: [CMD][SUBCMD][LEN][PAYLOAD][CRC]). ACK antigo não
       confirma comando novo.
     • ACK inesperado é contabilizado e NÃO confirma nada.
     • `cancel()` e `failActive()` limpam o temporizador do item afetado.
   ============================================================================ */

export type Bytes = number[];

export interface FrameCheck {
  ok: boolean;
  code?: 'not_bytes' | 'too_short' | 'invalid_length' | 'too_large' | 'length_mismatch' | 'crc_mismatch';
  reason?: string;
  bytes?: Bytes;
  length?: number;
  command?: number;
  subcommand?: number;
  payload?: Bytes;
  declared?: number;
  actual?: number;
  expected?: number;
}

export interface QueueItem {
  bytes: Bytes;
  expectedAck: Bytes | null;
  label: string;
  token: number;
  resolve?: (value: { token: number; ack: Bytes }) => void;
  reject?: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout> | null;
  sentAt?: number;
}

export interface QueueOptions {
  timeoutMs?: number;
  maxPending?: number;
  send?: (bytes: Bytes, item: QueueItem) => unknown;
  onError?: (info: { token: number; label: string; reason: string }) => void;
  onUnexpectedAck?: (info: { bytes: Bytes; expected: string }) => void;
  /* Janela de quarentena após um timeout.
     O ACK do intervalo (010C070000FF71) é byte a byte IDÊNTICO para os
     comandos de 1, 2 e 10 minutos: o protocolo não carrega número de
     sequência. Portanto, um ACK atrasado de um comando que expirou é
     indistinguível do ACK do comando seguinte e poderia confirmá-lo por
     engano. Depois de um timeout a fila fica em quarentena e recusa
     confirmar o próximo comando durante esta janela, dando tempo de o ACK
     antigo chegar e ser descartado. */
  quarantineMs?: number;
}

export type ConnectionStateName =
  | 'disconnected' | 'connecting' | 'discovering' | 'subscribing'
  | 'ready' | 'syncing' | 'reconnecting' | 'error';

export const BLE_GUARD_VERSION = 'loop-ble-guard@2';
export const MAX_FRAME = 8192;

export const STATES: readonly ConnectionStateName[] = [
  'disconnected', 'connecting', 'discovering', 'subscribing',
  'ready', 'syncing', 'reconnecting', 'error'
];

export const TRANSITIONS: Readonly<Record<ConnectionStateName, readonly ConnectionStateName[]>> = {
  disconnected: ['connecting'],
  connecting: ['discovering', 'error', 'disconnected'],
  discovering: ['subscribing', 'error', 'disconnected'],
  subscribing: ['ready', 'error', 'disconnected'],
  ready: ['syncing', 'reconnecting', 'disconnected', 'error'],
  syncing: ['ready', 'error', 'reconnecting', 'disconnected'],
  reconnecting: ['connecting', 'disconnected', 'error'],
  error: ['connecting', 'disconnected']
};

export function asBytes(value: unknown): Bytes | null {
  if (value instanceof Uint8Array) return Array.from(value);
  if (Array.isArray(value)) return value.slice();
  if (value && typeof value === 'object' && (value as ArrayBufferView).buffer instanceof ArrayBuffer) {
    const view = value as ArrayBufferView;
    return Array.from(new Uint8Array(view.buffer, view.byteOffset || 0, view.byteLength || view.buffer.byteLength));
  }
  return null;
}

/* CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, sem reflexão, xorout 0. */
export function crc16(bytes: Bytes, start = 0, end = bytes.length): number | null {
  if (!bytes) return null;
  const from = start === undefined ? 0 : start;
  const to = end === undefined ? bytes.length : end;
  if (from < 0 || to > bytes.length || from > to) return null;
  let crc = 0xFFFF;
  for (let i = from; i < to; i++) {
    crc ^= (bytes[i] << 8) & 0xFFFF;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xFFFF;
    }
  }
  return crc;
}

/* Layout YCBT: [CMD][SUBCMD][LEN_L][LEN_H][PAYLOAD...][CRC_L][CRC_H]
   LEN é o comprimento TOTAL do quadro (cabeçalho 4 + payload + CRC 2). */
export function validateFrame(frame: unknown): FrameCheck {
  const bytes = asBytes(frame);
  if (!bytes) return { ok: false, code: 'not_bytes', reason: 'entrada não é uma sequência de bytes' };
  if (bytes.length < 6) return { ok: false, code: 'too_short', reason: 'quadro menor que o cabeçalho + CRC' };
  const declared = bytes[2] | (bytes[3] << 8);
  if (declared < 6) return { ok: false, code: 'invalid_length', declared, reason: 'tamanho declarado menor que 6' };
  if (declared > MAX_FRAME) return { ok: false, code: 'too_large', declared, reason: 'quadro acima do limite' };
  if (declared !== bytes.length) {
    return { ok: false, code: 'length_mismatch', declared, actual: bytes.length, reason: 'tamanho declarado difere do recebido' };
  }
  const expected = bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8);
  const actual = crc16(bytes, 0, bytes.length - 2);
  if (actual === null || actual !== expected) {
    return { ok: false, code: 'crc_mismatch', expected, actual: actual ?? undefined, reason: 'CRC inválido' };
  }
  return {
    ok: true, bytes, length: bytes.length,
    command: bytes[0], subcommand: bytes[1], payload: bytes.slice(4, -2)
  };
}

export interface FrameBufferOptions {
  maxBytes?: number;
  maxFrame?: number;
}

/* No protocolo YCBT observado, o byte de classe/comando ocupa a nibble
   alta zerada (0x01 comando, 0x02 bateria, 0x03/0x04 confirmação/encerramento,
   0x05 dados, 0x07 …). Um byte com nibble alta diferente não pode iniciar um
   quadro válido: descarta-se na hora em vez de esperar um comprimento
   declarado que nunca virá. */
export function isPlausibleHeader(byte: number): boolean {
  return Number.isFinite(byte) && byte >= 0x01 && byte <= 0x0F;
}

export interface FrameBufferStats {
  received: number;
  accepted: number;
  incomplete: number;
  invalid: number;
  droppedBytes: number;
  droppedFrames: number;
  pending: number;
}

export interface PushResult {
  accepted: FrameCheck[];
  pending: number;
  invalid: number;
}

/* Acumulador para notificações fragmentadas e pacotes concatenados. */
export class FrameBuffer {
  maxBytes: number;
  maxFrame: number;
  buffer: Bytes = [];
  received = 0;
  accepted = 0;
  invalid = 0;
  droppedBytes = 0;
  droppedFrames = 0;

  constructor(options: FrameBufferOptions = {}) {
    this.maxBytes = options.maxBytes || 65536;
    this.maxFrame = options.maxFrame || MAX_FRAME;
  }

  push(chunk: unknown): PushResult {
    const bytes = asBytes(chunk);
    if (!bytes) return { accepted: [], pending: this.buffer.length, invalid: this.invalid };
    this.received += bytes.length;
    for (let i = 0; i < bytes.length; i++) this.buffer.push(bytes[i]);
    if (this.buffer.length > this.maxBytes) {
      const excess = this.buffer.length - this.maxBytes;
      this.buffer.splice(0, excess);
      this.droppedBytes += excess;
    }
    const accepted: FrameCheck[] = [];
    let guard = 0;
    while (this.buffer.length >= 6 && guard++ < 10000) {
      if (!isPlausibleHeader(this.buffer[0])) {
        // Byte que não pode iniciar um quadro: descarta e ressincroniza.
        this.buffer.shift(); this.invalid += 1; this.droppedBytes += 1; this.droppedFrames += 1;
        continue;
      }
      const declared = this.buffer[2] | (this.buffer[3] << 8);
      if (declared < 6 || declared > this.maxFrame) {
        this.buffer.shift(); this.invalid += 1; this.droppedBytes += 1; this.droppedFrames += 1;
        continue;
      }
      if (this.buffer.length < declared) break; // aguarda mais dados
      const candidate = this.buffer.slice(0, declared);
      const check = validateFrame(candidate);
      if (!check.ok) {
        // Reenquadramento conservador: descarta um byte e procura o próximo
        // cabeçalho válido. Nunca "conserta" bytes de payload.
        this.buffer.shift(); this.invalid += 1; this.droppedBytes += 1; this.droppedFrames += 1;
        continue;
      }
      this.buffer.splice(0, declared);
      accepted.push(check);
      this.accepted += 1;
    }
    return { accepted, pending: this.buffer.length, invalid: this.invalid };
  }

  stats(): FrameBufferStats {
    return {
      received: this.received, accepted: this.accepted, incomplete: this.buffer.length,
      invalid: this.invalid, droppedBytes: this.droppedBytes, droppedFrames: this.droppedFrames,
      pending: this.buffer.length
    };
  }

  reset(): this {
    this.buffer = [];
    return this;
  }
}

/* Fila serial de comandos. Um comando por vez. */
export class CommandQueue {
  timeoutMs: number;
  maxPending: number;
  quarantineMs: number;
  send: ((bytes: Bytes, item: QueueItem) => unknown) | null;
  onError: (info: { token: number; label: string; reason: string }) => void;
  onUnexpectedAck: (info: { bytes: Bytes; expected: string }) => void;
  pending: QueueItem[] = [];
  active: QueueItem | null = null;
  nextToken = 1;
  cancelled = false;
  unexpectedAcks = 0;
  sent = 0;
  private draining = false;
  private quarantinedUntil = 0;

  constructor(options: QueueOptions = {}) {
    this.timeoutMs = options.timeoutMs || 6000;
    this.maxPending = options.maxPending || 8;
    this.quarantineMs = options.quarantineMs === undefined ? this.timeoutMs : options.quarantineMs;
    this.send = typeof options.send === 'function' ? options.send : null;
    this.onError = typeof options.onError === 'function' ? options.onError : () => {};
    this.onUnexpectedAck = typeof options.onUnexpectedAck === 'function' ? options.onUnexpectedAck : () => {};
  }

  /* Verdadeiro enquanto um ACK antigo (de comando expirado) ainda poderia
     chegar e ser confundido com o ACK do comando ativo. */
  inQuarantine(): boolean {
    return Date.now() < this.quarantinedUntil;
  }

  enqueue(command: { bytes: unknown; expectedAck?: unknown; label?: string; resolve?: QueueItem['resolve']; reject?: QueueItem['reject'] }): number {
    if (this.cancelled) throw new Error('Fila cancelada.');
    const bytes = asBytes(command.bytes);
    if (!bytes) throw new Error('Comando sem bytes.');
    if (this.pending.length >= this.maxPending) throw new Error('Fila de comandos cheia.');
    const expectedAck = command.expectedAck ? asBytes(command.expectedAck) : null;
    const item: QueueItem = {
      bytes, expectedAck, label: command.label || '',
      token: this.nextToken++, resolve: command.resolve, reject: command.reject, timer: null
    };
    this.pending.push(item);
    this.drain();
    return item.token;
  }

  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      // Laço: cada item pode ser concluído (ACK) durante o envio do anterior.
      while (this.active === null && this.pending.length > 0) {
        const item = this.pending.shift() as QueueItem;
        this.active = item;
        if (!this.send) { this.fail(item, 'transporte indisponível'); continue; }
        item.sentAt = Date.now();
        // O timeout é armado ANTES do envio e pertence a este item. Assim um
        // ACK síncrono durante o send() não cancela o timeout de outro item.
        item.timer = setTimeout(() => {
          this.fail(item, `timeout de ${this.timeoutMs} ms`);
        }, this.timeoutMs);
        try {
          const result = this.send(item.bytes, item);
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            (result as Promise<unknown>).catch((error: unknown) => {
              this.fail(item, error instanceof Error ? error.message : String(error));
            });
          }
          this.sent += 1;
        } catch (error) {
          this.fail(item, error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private fail(item: QueueItem | null, error: unknown): void {
    if (!item || this.active !== item) return;
    this.clearTimer(item);
    this.active = null;
    const message = error && (error as Error).message ? (error as Error).message : String(error || 'falha');
    // Timeout abre a quarentena: um ACK tardio do item que expirou não pode
    // confirmar o item seguinte.
    if (/timeout/i.test(message)) {
      this.quarantinedUntil = Date.now() + this.quarantineMs;
    }
    try { this.onError({ token: item.token, label: item.label, reason: message }); } catch { /* observabilidade não pode quebrar a fila */ }
    try { if (typeof item.reject === 'function') item.reject(new Error(message)); } catch { /* idem */ }
    this.drain();
  }

  /* Confirma o comando ativo. Só confirma quando o ACK corresponde:
     - `expectedAck` informado: igualdade byte a byte;
     - sem `expectedAck`: o par CMD/SUBCMD do comando enviado (protocolo YCBT).
     ACK inesperado é contabilizado e NÃO confirma o comando ativo. */
  ack(bytes: unknown): boolean {
    const data = asBytes(bytes);
    if (!this.active || !data) return false;
    const item = this.active;
    if (this.inQuarantine()) {
      // ACK tardio de comando expirado: descartado, não confirma nada.
      this.unexpectedAcks += 1;
      try { this.onUnexpectedAck({ bytes: data, expected: 'descartado (quarentena)' }); } catch { /* idem */ }
      return false;
    }
    let matches = false;
    let expectedLabel = '';
    if (item.expectedAck) {
      expectedLabel = item.expectedAck.join(',');
      matches = item.expectedAck.join(',') === data.join(',');
    } else if (data.length >= 2 && item.bytes.length >= 2) {
      expectedLabel = `${item.bytes[0]},${item.bytes[1]}`;
      matches = data[0] === item.bytes[0] && data[1] === item.bytes[1];
    }
    if (!matches) {
      this.unexpectedAcks += 1;
      try { this.onUnexpectedAck({ bytes: data, expected: expectedLabel }); } catch { /* idem */ }
      return false;
    }
    this.clearTimer(item);
    this.active = null;
    try { if (typeof item.resolve === 'function') item.resolve({ token: item.token, ack: data }); } catch { /* idem */ }
    this.drain();
    return true;
  }

  private clearTimer(item: QueueItem): void {
    if (item.timer) { clearTimeout(item.timer); item.timer = null; }
  }

  failActive(error: unknown): void {
    this.fail(this.active, error);
  }

  cancel(error?: unknown): number {
    this.cancelled = true;
    const message = error && (error as Error).message ? (error as Error).message : 'operação cancelada';
    const all = (this.active ? [this.active] : []).concat(this.pending);
    this.active = null;
    this.pending = [];
    all.forEach((item) => {
      this.clearTimer(item);
      try { if (typeof item.reject === 'function') item.reject(new Error(message)); } catch { /* idem */ }
    });
    return all.length;
  }

  state(): { active: { token: number; label: string } | null; pending: number; cancelled: boolean; unexpectedAcks: number; sent: number } {
    return {
      active: this.active ? { token: this.active.token, label: this.active.label } : null,
      pending: this.pending.length, cancelled: this.cancelled,
      unexpectedAcks: this.unexpectedAcks, sent: this.sent
    };
  }
}

export interface ConnectionStateSnapshot {
  state: ConnectionStateName;
  at: number;
  from?: ConnectionStateName;
}

export class ConnectionState {
  value: ConnectionStateName;
  history: ConnectionStateSnapshot[] = [];
  private listeners: Array<(next: ConnectionStateName, previous: ConnectionStateName) => void> = [];

  constructor(initial: ConnectionStateName = 'disconnected') {
    this.value = STATES.indexOf(initial) >= 0 ? initial : 'disconnected';
    this.history = [{ state: this.value, at: Date.now() }];
  }

  can(next: ConnectionStateName): boolean {
    return (TRANSITIONS[this.value] || []).indexOf(next) >= 0;
  }

  transition(next: ConnectionStateName): boolean {
    if (next === this.value) return true;
    if (!this.can(next)) return false;
    const previous = this.value;
    this.value = next;
    this.history.push({ state: next, at: Date.now(), from: previous });
    this.listeners.slice().forEach((fn) => { try { fn(next, previous); } catch { /* observabilidade */ } });
    return true;
  }

  subscribe(fn: (next: ConnectionStateName, previous: ConnectionStateName) => void): () => void {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter((item) => item !== fn); };
  }
}

export interface BleGuardApi {
  VERSION: string;
  STATES: readonly ConnectionStateName[];
  TRANSITIONS: Readonly<Record<ConnectionStateName, readonly ConnectionStateName[]>>;
  MAX_FRAME: number;
  crc16: (bytes: Bytes, start?: number, end?: number) => number | null;
  validateFrame: (frame: unknown) => FrameCheck;
  createFrameBuffer: (options?: FrameBufferOptions) => FrameBuffer;
  createCommandQueue: (options?: QueueOptions) => CommandQueue;
  createConnectionState: (initial?: ConnectionStateName) => ConnectionState;
  selfTest: () => Array<{ test: string; passed: boolean }>;
}

export function createBleGuard(): BleGuardApi {
  function frame(cmd: number, sub: number, payload: Bytes): Bytes {
    const body: Bytes = [cmd, sub, 0, 0].concat(payload);
    const total = body.length + 2;
    body[2] = total & 0xFF;
    body[3] = (total >> 8) & 0xFF;
    const crc = crc16(body, 0, body.length) as number;
    return body.concat([crc & 0xFF, (crc >> 8) & 0xFF]);
  }

  const selfTest = () => {
    const valid = frame(0x05, 0x18, [1, 2, 3]);
    const check = validateFrame(valid);
    const corrupt = valid.slice(); corrupt[4] ^= 0xFF;
    const fb = new FrameBuffer();
    const first = fb.push(valid.slice(0, 4));
    const second = fb.push(valid.slice(4).concat(valid));
    const state = new ConnectionState();

    // Fila: três comandos em sequência, cada um confirmado pelo próprio ACK.
    const acks: number[][] = [];
    const queue = new CommandQueue({ timeoutMs: 500, send: (bytes) => { acks.push(bytes); } });
    const resolved: number[] = [];
    const t1 = queue.enqueue({ bytes: [0x01, 0x0C, 0x08, 0x00, 0x01, 0x01], label: 'cmd1', resolve: (r) => resolved.push(r.token) });
    const t2 = queue.enqueue({ bytes: [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02], label: 'cmd2', resolve: (r) => resolved.push(r.token) });
    const t3 = queue.enqueue({ bytes: [0x01, 0x0C, 0x08, 0x00, 0x01, 0x0A], label: 'cmd3', resolve: (r) => resolved.push(r.token) });
    const sentBeforeAck = acks.length;

    // ACK com CMD/SUBCMD iguais confirma o comando ativo.
    const ackOk = queue.ack([0x01, 0x0C, 0x07, 0x00, 0x00]);
    const afterFirst = queue.state();
    // ACK de outro CMD não pode confirmar o comando pendente.
    const ackWrong = queue.ack([0x09, 0x99, 0x07, 0x00, 0x00]);
    const afterWrong = queue.state();

    return [
      { test: 'CRC do quadro válido', passed: check.ok === true },
      { test: 'CRC inválido é rejeitado', passed: validateFrame(corrupt).code === 'crc_mismatch' },
      { test: 'Fragmentação mantém pendência', passed: first.accepted.length === 0 && first.pending === 4 },
      { test: 'Pacotes concatenados são separados', passed: second.accepted.length === 2 },
      { test: 'Comprimento acima do limite é rejeitado', passed: validateFrame([1, 2, 0xFF, 0xFF, 0, 0]).code === 'too_large' },
      { test: 'Máquina de estados recusa salto inválido', passed: state.transition('ready') === false && state.transition('connecting') === true },
      { test: 'Cancelamento limpa a fila', passed: new CommandQueue().cancel() === 0 },
      { test: 'Fila envia um comando por vez', passed: sentBeforeAck === 1 && acks[0][5] === 0x01 },
      { test: 'ACK confirma o comando ativo', passed: ackOk === true && afterFirst.active?.token === t2 },
      { test: 'ACK divergente não confirma', passed: ackWrong === false && afterWrong.active?.token === t2 },
      { test: 'Comandos seguintes permanecem na fila', passed: afterWrong.pending === 1 },
      { test: 'Token único por comando', passed: t1 !== t2 && t2 !== t3 }
    ];
  };

  return Object.freeze({
    VERSION: BLE_GUARD_VERSION, STATES, TRANSITIONS, MAX_FRAME,
    crc16, validateFrame,
    createFrameBuffer: (options?: FrameBufferOptions) => new FrameBuffer(options || {}),
    createCommandQueue: (options?: QueueOptions) => new CommandQueue(options || {}),
    createConnectionState: (initial?: ConnectionStateName) => new ConnectionState(initial),
    selfTest
  });
}

/* Instalação automática quando carregado como script no navegador. */
declare const window: { LoopBleGuard?: BleGuardApi } | undefined;
declare const globalThis: { LoopBleGuard?: BleGuardApi };
const target: { LoopBleGuard?: BleGuardApi } =
  (typeof window !== 'undefined' && window) ||
  (typeof globalThis !== 'undefined' ? globalThis : ({} as { LoopBleGuard?: BleGuardApi }));
target.LoopBleGuard = createBleGuard();
