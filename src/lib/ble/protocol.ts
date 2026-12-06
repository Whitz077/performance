// LoopBLE protocol — parsing, framing, command queue and CRC.
// Puro, sem dependência de Web Bluetooth: os dados chegam via feed() e os
// comandos saem por uma fila serializada, com confirmação por ACK.
//
// Estado da conexão é uma máquina de estados explícita.
// O parser é incremental e tolera fragmentos e pacotes concatenados.
// CRC-16/CCITT-FALSE (0x1021, init 0xFFFF) conforme usado no hardware.

export const BLE_VERSION = 'loop-ble@2';

export type ConnectionState =
  | 'idle'
  | 'connecting'
  | 'discovering'
  | 'ready'
  | 'syncing'
  | 'disconnecting'
  | 'error';

export interface Frame {
  cmd: number;
  payload: Uint8Array;
  length: number;
  raw: Uint8Array;
  receivedAt: number;
}

export interface QueueItem {
  id: number;
  payload: Uint8Array;
  ackPredicate?: (frame: Frame) => boolean;
  timeoutMs: number;
  sentAt: number | null;
  resolve: (f: Frame | null) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

// ---- CRC-16/CCITT-FALSE ----
export function crc16(bytes: Uint8Array | Array<number>, start = 0, end = bytes.length): number {
  let crc = 0xFFFF;
  for (let i = start; i < end; i++) {
      crc ^= (bytes[i] << 8) & 0xFFFF;
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
      }
  }
  return crc;
}

// ---- Frame validation ----
// Layout (conforme o firmware da pulseira):
//   byte[0]  : classe/marcador (0x01 comando, 0x02 bateria, 0x03/0x04/0x05/0x07 respostas/eventos)
//   byte[1]  : comando (ex.: 0x0C para o comando de intervalo)
//   byte[2..3] : comprimento TOTAL do frame em bytes (uint16 LE), incluindo
//                cabeçalho (4 bytes) e CRC (2 bytes). Mínimo 6.
//   byte[4..total-3] : payload
//   byte[total-2..total-1] : CRC-16/CCITT-FALSE (uint16 LE) calculado sobre bytes 0..total-3.
export function isValidFrame(bytes: Uint8Array, offset = 0, length?: number): boolean {
  const end = offset + (length ?? bytes.length - offset);
  const total = end - offset;
  if (total < 6) return false;
  if (end > bytes.length) return false;
  const L = bytes[offset + 2] | (bytes[offset + 3] << 8);
  if (L !== total || L < 6) return false;
  const crcReceived = bytes[end - 2] | (bytes[end - 1] << 8);
  return crc16(bytes, offset, end - 2) === crcReceived;
}

// ---- Parser incremental ----
export class FrameParser {
  private buffer: number[] = [];
  private stats = {
    totalBytes: 0,
    frames: 0,
    crcErrors: 0,
    truncated: 0,
    oversize: 0,
    resyncs: 0
  };
  // onFrame is called for every successfully verified frame.
  constructor(private onFrame: (frame: Frame) => void, private maxFrameBytes = 2048) {}

  feed(chunk: Array<number> | Uint8Array): void {
    for (let i = 0; i < chunk.length; i++) {
      this.buffer.push(chunk[i] & 0xFF);
    }
    this.stats.totalBytes += chunk.length;
    this.process();
  }

  private process() {
    while (this.buffer.length >= 6) {
      // Resync: procura o byte de sincronismo 0x01 (comando) ou 0x03/0x04/0x05/0x07 (respostas)
      const lead = this.buffer[0];
      if (lead !== 0x01 && lead !== 0x03 && lead !== 0x04 && lead !== 0x05 && lead !== 0x07 && lead !== 0x02 && lead !== 0x06) {
        this.buffer.shift();
        this.stats.resyncs++;
        continue;
      }
      const L = this.buffer[2] | (this.buffer[3] << 8); // comprimento TOTAL
      if (L < 6 || L > this.maxFrameBytes) {
        // Pacote impossivelmente pequeno ou grande: descarta 1 byte e ressincroniza.
        this.buffer.shift();
        this.stats.oversize++;
        this.stats.resyncs++;
        continue;
      }
      if (this.buffer.length < L) {
        this.stats.truncated++;
        return; // aguarda mais dados
      }
      const arr = new Uint8Array(this.buffer.slice(0, L));
      if (!isValidFrame(arr)) {
        this.buffer.shift();
        this.stats.crcErrors++;
        this.stats.resyncs++;
        continue;
      }
      const cmd = arr[1];
      const payload = arr.slice(4, L - 2);
      this.onFrame({
        cmd,
        payload,
        length: payload.length,
        raw: arr,
        receivedAt: Date.now()
      });
      this.buffer.splice(0, L);
      this.stats.frames++;
    }
  }

  reset(): void { this.buffer = []; }
  getStats() { return { ...this.stats, bufferLength: this.buffer.length }; }
}

// ---- Fila de comandos com confirmação ----
export class CommandQueue {
  private queue: QueueItem[] = [];
  private busy = false;
  private nextId = 1;
  private current: QueueItem | null = null;
  // O consumidor deve implementar o envio real (GATT write). Retorna promise
  // que é resolvida quando o ACK chega ou null em timeout.
  constructor(
    private sender: (bytes: Uint8Array) => Promise<void> | void,
    private defaultTimeoutMs = 8000
  ) {}

  private enqueue(item: Omit<QueueItem, 'id' | 'sentAt' | 'timer' | 'resolve' | 'reject'>): Promise<Frame | null> {
    return new Promise<Frame | null>((resolve, reject) => {
      const it: QueueItem = {
        id: this.nextId++,
        sentAt: null,
        resolve,
        reject,
        payload: item.payload,
        ackPredicate: item.ackPredicate,
        timeoutMs: item.timeoutMs
      };
      this.queue.push(it);
      void this.tick();
    });
  }

  send(payload: Uint8Array, opts?: { ackPredicate?: (frame: Frame) => boolean; timeoutMs?: number }): Promise<Frame | null> {
    return this.enqueue({
      payload: Uint8Array.from(payload),
      ackPredicate: opts?.ackPredicate,
      timeoutMs: opts?.timeoutMs ?? this.defaultTimeoutMs
    });
  }

  async handleIncoming(frame: Frame): Promise<boolean> {
    if (!this.current) return false;
    const expectedCmd = this.current.payload[1];
    const pred = this.current.ackPredicate ?? defaultAckFor(expectedCmd);
    let matches = false;
    try { matches = Boolean(pred(frame)); } catch (_) { matches = false; }
    if (!matches) return false;
    if (this.current.timer) clearTimeout(this.current.timer);
    const done = this.current;
    this.current = null;
    done.resolve(frame);
    queueMicrotask(() => void this.tick());
    return true;
  }

  cancelAll(reason = 'Cancelled'): void {
    const err = new Error(reason);
    for (const q of this.queue) q.reject(err);
    this.queue = [];
    if (this.current) {
      if (this.current.timer) clearTimeout(this.current.timer);
      this.current.reject(err);
      this.current = null;
    }
  }

  private async tick() {
    if (this.busy || this.current) return;
    const next = this.queue.shift();
    if (!next) return;
    this.busy = true;
    this.current = next;
    next.sentAt = Date.now();
    next.timer = setTimeout(() => {
      const item = this.current;
      this.current = null;
      if (item) item.resolve(null);
      this.busy = false;
      void this.tick();
    }, next.timeoutMs);
    try {
      await this.sender(next.payload);
    } catch (e) {
      if (this.current === next) {
        if (next.timer) clearTimeout(next.timer);
        this.current = null;
      }
      next.reject(e instanceof Error ? e : new Error(String(e)));
    } finally {
      this.busy = false;
    }
    // Se o ACK ainda não chegou, deixamos o timer seguir; não dispara o próximo.
    if (!this.current && !next.timer) void this.tick();
  }

  pending(): number { return this.queue.length + (this.current ? 1 : 0); }
}

// Wraps a single-predicate ACK: por padrão, o ACK do comando é um frame cujo
// comando bate e cujo payload tem 0 ou 1 byte (confirmação simples, sem dados).
// Ex.: MEASUREMENT_ACK tem 1 byte de payload (0x00) e é reconhecido como ACK.
function defaultAckFor(cmd: number): (frame: Frame) => boolean {
  return (frame) => frame.cmd === cmd && frame.length <= 1;
}

// ---- Connection state machine ----
export class ConnectionStateMachine {
  private state: ConnectionState = 'idle';
  private listeners: Array<(s: ConnectionState, meta?: Record<string, unknown>) => void> = [];
  constructor(initial: ConnectionState = 'idle') { this.state = initial; }
  get(): ConnectionState { return this.state; }
  on(cb: (s: ConnectionState, meta?: Record<string, unknown>) => void): () => void {
    this.listeners.push(cb);
    return () => { this.listeners = this.listeners.filter((l) => l !== cb); };
  }
  set(next: ConnectionState, meta?: Record<string, unknown>) {
    if (next === this.state) return;
    this.state = next;
    this.listeners.slice().forEach((l) => l(next, meta));
  }
  reset() { this.set('idle'); }
}
