// Protocolo YCBT / Loop Life VWAR — ÚNICA implementação oficial de framing, CRC,
// parser incremental, fila de comandos com ACK e diagnóstico.
// É compilada para o bundle inline de index.html (src/lib/inline-core.ts) e exposta como
// window.LoopBLEProtocol: o código testado é o mesmo código executado em produção.
//
// Formato do pacote (confirmado no hardware):
//   [CMD][SUBCMD][LEN_L][LEN_H][PAYLOAD...][CRC_L][CRC_H]
//   LEN = comprimento TOTAL (cabeçalho de 4 bytes + payload + CRC de 2 bytes).
//   CRC = CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) sobre os bytes [0 .. LEN-3], little-endian.
//
// Este módulo NÃO inventa comandos: só contém os comandos confirmados no hardware pelo usuário.

export const BLE_VERSION = 'loop-ble@3';

export const BLE_IDS = Object.freeze({
  deviceName: 'SOOP EECB',
  service: 'be940000-7333-be46-b7ae-689e71722bd5',
  commandCharacteristic: 'be940001-7333-be46-b7ae-689e71722bd5',
  dataCharacteristic: 'be940003-7333-be46-b7ae-689e71722bd5'
});

export type Bytes = ArrayLike<number>;
export const HEADER_BYTES = 4;
export const CRC_BYTES = 2;
export const MIN_FRAME_BYTES = HEADER_BYTES + CRC_BYTES;

// ---------------------------------------------------------------- comandos confirmados
export interface KnownCommand {
  readonly name: string;
  readonly bytes: readonly number[];
  // 'confirmed': confirmado no hardware pelo usuário. 'in-production-unverified': usado pelo app
  // antes desta auditoria, estruturalmente válido (LEN/CRC), sem confirmação registrada.
  readonly status: 'confirmed' | 'in-production-unverified';
  readonly note?: string;
}

export const COMMANDS = Object.freeze({
  battery: { name: 'Bateria', bytes: [0x02, 0x1B, 0x06, 0x00, 0x9C, 0x70], status: 'confirmed' },
  healthHistory: { name: 'Histórico de saúde', bytes: [0x05, 0x09, 0x06, 0x00, 0xB2, 0x0C], status: 'confirmed' },
  sleepHistory: { name: 'Histórico de sono', bytes: [0x05, 0x04, 0x06, 0x00, 0xE3, 0x4E], status: 'confirmed' },
  interval1Min: { name: 'Intervalo 1 min', bytes: [0x01, 0x0C, 0x08, 0x00, 0x01, 0x01, 0x48, 0x66], status: 'confirmed' },
  interval2Min: { name: 'Intervalo 2 min', bytes: [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02, 0x2B, 0x56], status: 'confirmed' },
  interval10Min: { name: 'Intervalo 10 min', bytes: [0x01, 0x0C, 0x08, 0x00, 0x01, 0x0A, 0x23, 0xD7], status: 'confirmed' }
} satisfies Record<string, KnownCommand>);

// Comando de bateria que o app já enviava ANTES da auditoria (index.html). Diverge do confirmado
// acima (02 1B 06 00 9C 70). Ambos têm LEN/CRC válidos; qual deles a VWAR responde corretamente
// só pode ser decidido no hardware (ver docs/BLE_HARDWARE_VALIDATION.md). Preservado sem alteração.
export const LEGACY_BATTERY_COMMAND_IN_PRODUCTION: KnownCommand = Object.freeze({
  name: 'Bateria (legado em produção)',
  bytes: [0x02, 0x00, 0x08, 0x00, 0x47, 0x43, 0x6F, 0xEC],
  status: 'in-production-unverified',
  note: 'Resposta esperada pelo parser do app: 02 00 1E 00 … (30 bytes).'
});

export const MEASUREMENT_INTERVAL_COMMANDS: Readonly<Record<number, readonly number[]>> = Object.freeze({
  1: COMMANDS.interval1Min.bytes,
  2: COMMANDS.interval2Min.bytes,
  10: COMMANDS.interval10Min.bytes
});

// ACK observado para os comandos de intervalo (0x010C).
export const MEASUREMENT_ACK: readonly number[] = Object.freeze([0x01, 0x0C, 0x07, 0x00, 0x00, 0xFF, 0x71]);

// ---------------------------------------------------------------- CRC e framing
export function crc16(bytes: Bytes, start = 0, end = bytes.length): number {
  let crc = 0xFFFF;
  for (let i = start; i < end; i++) {
    crc ^= (bytes[i] & 0xFF) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc;
}

export function isValidFrame(bytes: Bytes, offset = 0, length?: number): boolean {
  const total = length === undefined ? bytes.length - offset : length;
  const end = offset + total;
  if (!Number.isInteger(total) || !Number.isInteger(offset) || offset < 0) return false;
  if (total < MIN_FRAME_BYTES || end > bytes.length) return false;
  const declared = (bytes[offset + 2] & 0xFF) | ((bytes[offset + 3] & 0xFF) << 8);
  if (declared !== total) return false;
  const received = (bytes[end - 2] & 0xFF) | ((bytes[end - 1] & 0xFF) << 8);
  return crc16(bytes, offset, end - 2) === received;
}

export interface Frame {
  readonly cmd: number;      // byte 0
  readonly subcmd: number;   // byte 1
  readonly payload: Uint8Array;
  readonly length: number;   // tamanho do payload
  readonly totalLength: number;
  readonly raw: Uint8Array;
  readonly receivedAt: number;
}

function toFrame(raw: Uint8Array, receivedAt: number): Frame {
  const payload = raw.slice(HEADER_BYTES, raw.length - CRC_BYTES);
  return { cmd: raw[0], subcmd: raw[1], payload, length: payload.length, totalLength: raw.length, raw, receivedAt };
}

// Interpreta EXATAMENTE um pacote completo; devolve null se o tamanho ou o CRC forem inválidos.
export function parseFrame(bytes: Bytes, receivedAt: number = Date.now()): Frame | null {
  if (!isValidFrame(bytes)) return null;
  return toFrame(Uint8Array.from(Array.prototype.slice.call(bytes) as number[]), receivedAt);
}

export function buildFrame(cmd: number, subcmd: number, payload: Bytes = []): Uint8Array {
  const total = MIN_FRAME_BYTES + payload.length;
  if (total > 0xFFFF) throw new RangeError('Pacote maior que 65535 bytes.');
  const out = new Uint8Array(total);
  out[0] = cmd & 0xFF; out[1] = subcmd & 0xFF; out[2] = total & 0xFF; out[3] = (total >> 8) & 0xFF;
  for (let i = 0; i < payload.length; i++) out[HEADER_BYTES + i] = payload[i] & 0xFF;
  const crc = crc16(out, 0, total - CRC_BYTES);
  out[total - 2] = crc & 0xFF; out[total - 1] = (crc >> 8) & 0xFF;
  return out;
}

export function isMeasurementAckBytes(bytes: Bytes): boolean {
  if (!bytes || bytes.length !== MEASUREMENT_ACK.length || !isValidFrame(bytes)) return false;
  for (let i = 0; i < MEASUREMENT_ACK.length; i++) if (bytes[i] !== MEASUREMENT_ACK[i]) return false;
  return true;
}
export function isMeasurementAckFrame(frame: Frame): boolean { return isMeasurementAckBytes(frame.raw); }

// ---------------------------------------------------------------- diagnóstico (sem dados sensíveis)
export type DiagnosticValue = string | number | boolean;
export interface DiagnosticEntry { readonly at: number; readonly scope: string; readonly code: string; readonly detail?: Readonly<Record<string, DiagnosticValue>>; }

// Registra apenas códigos e contagens (nunca bytes de payload fisiológico).
export class DiagnosticLog {
  private list: DiagnosticEntry[] = [];
  private tally: Record<string, number> = {};
  constructor(private readonly max = 200) {}
  add(scope: string, code: string, detail?: Record<string, DiagnosticValue>): void {
    const clean: Record<string, DiagnosticValue> = {};
    if (detail) for (const k of Object.keys(detail)) { const v = detail[k]; clean[k] = typeof v === 'string' ? v.slice(0, 80) : v; }
    this.list.push({ at: Date.now(), scope, code, detail: detail ? clean : undefined });
    if (this.list.length > this.max) this.list.splice(0, this.list.length - this.max);
    const key = scope + ':' + code;
    this.tally[key] = (this.tally[key] || 0) + 1;
  }
  entries(): readonly DiagnosticEntry[] { return this.list.slice(); }
  counts(): Readonly<Record<string, number>> { return Object.assign({}, this.tally); }
  clear(): void { this.list = []; this.tally = {}; }
}

// ---------------------------------------------------------------- parser incremental
export interface ParserStats {
  totalBytes: number; frames: number; crcErrors: number; badLength: number;
  resyncs: number; droppedBytes: number; bufferOverflows: number; bufferLength: number;
}

// Reassembla fragmentos, separa pacotes concatenados e ressincroniza após lixo, SEM lista de bytes
// iniciais presumida: um candidato só é aceito se LEN e CRC fecharem.
export class FrameParser {
  private buf: number[] = [];
  private readonly maxFrameBytes: number;
  private readonly maxBuffer: number;
  private readonly now: () => number;
  private readonly counters = { totalBytes: 0, frames: 0, crcErrors: 0, badLength: 0, resyncs: 0, droppedBytes: 0, bufferOverflows: 0 };

  constructor(private readonly onFrame: (frame: Frame) => void, options: { maxFrameBytes?: number; now?: () => number } = {}) {
    this.maxFrameBytes = options.maxFrameBytes ?? 512;
    this.maxBuffer = this.maxFrameBytes * 4;
    this.now = options.now ?? (() => Date.now());
  }

  feed(chunk: Bytes): void {
    for (let i = 0; i < chunk.length; i++) this.buf.push(chunk[i] & 0xFF);
    this.counters.totalBytes += chunk.length;
    if (this.buf.length > this.maxBuffer) {
      const drop = this.buf.length - this.maxBuffer;
      this.buf.splice(0, drop);
      this.counters.droppedBytes += drop; this.counters.bufferOverflows++;
    }
    this.process();
  }

  private drop(n: number, reason: 'crc' | 'length' | 'resync'): void {
    this.buf.splice(0, n);
    this.counters.droppedBytes += n; this.counters.resyncs++;
    if (reason === 'crc') this.counters.crcErrors++;
    else if (reason === 'length') this.counters.badLength++;
  }

  private findValidFrom(from: number): number {
    for (let k = from; k + MIN_FRAME_BYTES <= this.buf.length; k++) {
      const L = this.buf[k + 2] | (this.buf[k + 3] << 8);
      if (L >= MIN_FRAME_BYTES && L <= this.maxFrameBytes && k + L <= this.buf.length && isValidFrame(this.buf, k, L)) return k;
    }
    return -1;
  }

  private process(): void {
    while (this.buf.length >= MIN_FRAME_BYTES) {
      const L = this.buf[2] | (this.buf[3] << 8);
      if (L < MIN_FRAME_BYTES || L > this.maxFrameBytes) { this.drop(1, 'length'); continue; }
      if (this.buf.length >= L) {
        if (isValidFrame(this.buf, 0, L)) {
          const raw = Uint8Array.from(this.buf.slice(0, L));
          this.buf.splice(0, L);
          this.counters.frames++;
          this.onFrame(toFrame(raw, this.now()));
        } else {
          this.drop(1, 'crc');
        }
        continue;
      }
      // Candidato incompleto: se já existe um pacote válido adiante, o início era lixo.
      const next = this.findValidFrom(1);
      if (next > 0) { this.drop(next, 'resync'); continue; }
      return; // aguarda mais bytes
    }
  }

  reset(): void { this.buf = []; }
  getStats(): ParserStats { return Object.assign({ bufferLength: this.buf.length }, this.counters); }
}

// ---------------------------------------------------------------- fila de comandos (máquina de estados)
export type QueueErrorCode = 'cancelled' | 'disconnected' | 'write_failed' | 'not_connected' | 'queue_full';
export class QueueError extends Error {
  readonly code: QueueErrorCode;
  constructor(code: QueueErrorCode, message: string) { super(message); this.name = 'QueueError'; this.code = code; }
}

export type QueueState = 'idle' | 'writing' | 'awaiting_ack' | 'holding' | 'disconnected';
export interface QueueEvent { type: 'sent' | 'acked' | 'timeout' | 'late_ack' | 'write_failed' | 'cancelled' | 'disconnected' | 'rejected'; cmd?: number; subcmd?: number; ms?: number; }
export interface SendOptions { ackPredicate?: (frame: Frame) => boolean; timeoutMs?: number; }
export interface QueueOptions {
  defaultTimeoutMs?: number;   // orçamento total (escrita + ACK) por comando
  postTimeoutGapMs?: number;   // pausa após timeout: ACK tardio do mesmo comando é descartado, não confirma o próximo
  maxPending?: number;
  onEvent?: (event: QueueEvent) => void;
}
export interface QueueStats { sent: number; acked: number; timeouts: number; lateAcks: number; writeFailures: number; cancelled: number; disconnects: number; }

interface QueueItem {
  payload: Uint8Array; timeoutMs: number; ack: (f: Frame) => boolean;
  resolve: (f: Frame | null) => void; reject: (e: Error) => void;
}
interface ActiveCommand { item: QueueItem; phase: 'writing' | 'awaiting_ack'; early: Frame | null; timer: ReturnType<typeof setTimeout> | null; startedAt: number; }

// Regras:
//  • um único comando em voo; ordem FIFO;
//  • o próximo comando é liberado SOMENTE por settle() (ACK, timeout, erro, cancelamento ou desconexão),
//    nunca por flags auxiliares — por isso um ACK que chega antes de o write() resolver não trava a fila;
//  • timeout individual, com pausa (hold) antes do próximo para descartar ACK tardio do mesmo comando;
//  • ACK padrão = mesmo CMD/SUBCMD e payload ≤ 1 byte (dados fisiológicos nunca confirmam comandos);
//  • send() resolve com o Frame do ACK, ou null em timeout; rejeita com QueueError em cancelamento,
//    desconexão, falha de escrita, fila cheia ou envio sem conexão.
export class CommandQueue {
  private items: QueueItem[] = [];
  private active: ActiveCommand | null = null;
  private connected = true;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdKey: string | null = null;
  private pumpScheduled = false;
  private readonly defaultTimeoutMs: number;
  private readonly postTimeoutGapMs: number;
  private readonly maxPending: number;
  private readonly onEvent?: (event: QueueEvent) => void;
  private readonly counters: QueueStats = { sent: 0, acked: 0, timeouts: 0, lateAcks: 0, writeFailures: 0, cancelled: 0, disconnects: 0 };

  constructor(private readonly sender: (bytes: Uint8Array) => Promise<void> | void, options: QueueOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 8000;
    this.postTimeoutGapMs = options.postTimeoutGapMs ?? 1500;
    this.maxPending = options.maxPending ?? 16;
    this.onEvent = options.onEvent;
  }

  private emit(event: QueueEvent): void {
    if (!this.onEvent) return;
    try { this.onEvent(event); } catch { /* observador não pode derrubar a fila */ }
  }

  private static key(cmd: number, subcmd: number): string { return cmd + ':' + subcmd; }

  send(payload: Bytes, options: SendOptions = {}): Promise<Frame | null> {
    if (!this.connected) { this.emit({ type: 'rejected' }); return Promise.reject(new QueueError('not_connected', 'Pulseira desconectada.')); }
    if (this.items.length >= this.maxPending) { this.emit({ type: 'rejected' }); return Promise.reject(new QueueError('queue_full', 'Fila de comandos cheia.')); }
    const bytes = Uint8Array.from(Array.prototype.slice.call(payload) as number[]);
    const cmd = bytes[0], subcmd = bytes[1];
    return new Promise<Frame | null>((resolve, reject) => {
      this.items.push({
        payload: bytes,
        timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
        ack: options.ackPredicate ?? ((f: Frame) => f.cmd === cmd && f.subcmd === subcmd && f.length <= 1),
        resolve, reject
      });
      this.schedulePump();
    });
  }

  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    Promise.resolve().then(() => { this.pumpScheduled = false; this.pump(); });
  }

  private pump(): void {
    if (this.active || !this.connected || this.holdTimer !== null) return;
    const item = this.items.shift();
    if (!item) return;
    const act: ActiveCommand = { item, phase: 'writing', early: null, timer: null, startedAt: Date.now() };
    this.active = act;
    act.timer = setTimeout(() => this.onTimeout(act), item.timeoutMs);
    this.counters.sent++;
    this.emit({ type: 'sent', cmd: item.payload[0], subcmd: item.payload[1] });
    let written: Promise<void>;
    try { written = Promise.resolve(this.sender(Uint8Array.from(item.payload))); } catch (error) { written = Promise.reject(error); }
    written.then(
      () => {
        if (this.active !== act) return;                       // já encerrado (timeout/cancelamento/desconexão)
        if (act.early) { this.settle(act, { frame: act.early }); return; }
        act.phase = 'awaiting_ack';
      },
      (error: unknown) => {
        if (this.active !== act) return;
        this.counters.writeFailures++;
        this.emit({ type: 'write_failed', cmd: item.payload[0], subcmd: item.payload[1] });
        this.settle(act, { error: new QueueError('write_failed', error instanceof Error ? error.message : 'Falha ao escrever na pulseira.') });
      }
    );
  }

  private settle(act: ActiveCommand, outcome: { frame?: Frame; error?: QueueError; timeout?: boolean }): void {
    if (this.active !== act) return;
    if (act.timer !== null) clearTimeout(act.timer);
    this.active = null;
    const { item } = act;
    if (outcome.error) item.reject(outcome.error);
    else if (outcome.timeout) item.resolve(null);
    else { this.counters.acked++; this.emit({ type: 'acked', cmd: item.payload[0], subcmd: item.payload[1], ms: Date.now() - act.startedAt }); item.resolve(outcome.frame ?? null); }
    this.schedulePump();
  }

  private onTimeout(act: ActiveCommand): void {
    if (this.active !== act) return;
    this.counters.timeouts++;
    this.emit({ type: 'timeout', cmd: act.item.payload[0], subcmd: act.item.payload[1], ms: Date.now() - act.startedAt });
    this.settle(act, { timeout: true });
    if (this.postTimeoutGapMs > 0) {
      this.holdKey = CommandQueue.key(act.item.payload[0], act.item.payload[1]);
      this.holdTimer = setTimeout(() => { this.holdTimer = null; this.holdKey = null; this.schedulePump(); }, this.postTimeoutGapMs);
    }
  }

  // Entrega à fila um pacote recebido. true = confirmou o comando em voo.
  handleIncoming(frame: Frame): boolean {
    if (this.holdKey !== null && CommandQueue.key(frame.cmd, frame.subcmd) === this.holdKey) {
      this.counters.lateAcks++; this.emit({ type: 'late_ack', cmd: frame.cmd, subcmd: frame.subcmd });
      return false;
    }
    const act = this.active;
    if (!act) return false;
    let matches = false;
    try { matches = Boolean(act.item.ack(frame)); } catch { matches = false; }
    if (!matches) return false;
    if (act.phase === 'writing') { if (!act.early) act.early = frame; return true; }
    this.settle(act, { frame });
    return true;
  }

  private clearHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null; this.holdKey = null;
  }

  private rejectAll(code: QueueErrorCode, message: string): void {
    const error = new QueueError(code, message);
    const waiting = this.items; this.items = [];
    for (const it of waiting) it.reject(error);
    if (this.active) this.settle(this.active, { error });
    this.clearHold();
  }

  cancelAll(reason = 'Operação cancelada.'): void {
    const had = this.items.length + (this.active ? 1 : 0);
    if (had) { this.counters.cancelled += had; this.emit({ type: 'cancelled' }); }
    this.rejectAll('cancelled', reason);
  }

  onDisconnect(reason = 'Pulseira desconectada.'): void {
    this.connected = false; this.counters.disconnects++;
    this.emit({ type: 'disconnected' });
    this.rejectAll('disconnected', reason);
  }

  onConnect(): void { this.connected = true; this.schedulePump(); }

  pending(): number { return this.items.length + (this.active ? 1 : 0); }
  getState(): QueueState {
    if (!this.connected) return 'disconnected';
    if (this.active) return this.active.phase;
    return this.holdTimer !== null ? 'holding' : 'idle';
  }
  getStats(): Readonly<QueueStats> { return Object.assign({}, this.counters); }
}
