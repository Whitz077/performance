import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { crc16, isValidFrame, FrameParser, CommandQueue, ConnectionStateMachine } from '../src/lib/ble/protocol';

// Pacote de exemplo conhecido (comando set-interval 1 min do próprio app).
const CMD_1MIN = new Uint8Array([0x01, 0x0C, 0x08, 0x00, 0x01, 0x01, 0x48, 0x66]);
const CMD_1MIN_ACK = new Uint8Array([0x01, 0x0C, 0x07, 0x00, 0x00, 0xFF, 0x71]);

// Monta um frame conforme o protocolo da pulseira:
// [0x01][cmd][LEN_LO][LEN_HI][payload...][CRC_LO][CRC_HI]
// onde LEN é o comprimento TOTAL do frame (incluindo cabeçalho de 4 e CRC de 2).
function frameFor(cmd: number, payload: number[]): Uint8Array {
  const total = 4 + payload.length + 2;
  const body = new Uint8Array(4 + payload.length);
  body[0] = 0x01; body[1] = cmd;
  body[2] = total & 0xFF; body[3] = (total >> 8) & 0xFF;
  body.set(payload, 4);
  const crc = crc16(body);
  const out = new Uint8Array(total);
  out.set(body, 0);
  out[body.length] = crc & 0xFF; out[body.length + 1] = (crc >> 8) & 0xFF;
  return out;
}

describe('BLE protocol — CRC e framing', () => {
  it('CRC-16/CCITT confere com CMD_1MIN', () => {
    const body = CMD_1MIN.slice(0, 6);
    const expected = CMD_1MIN[6] | (CMD_1MIN[7] << 8);
    assert.equal(crc16(body), expected);
  });
  it('ACK válido é reconhecido', () => {
    assert.equal(isValidFrame(CMD_1MIN_ACK), true);
  });
  it('pacote com CRC corrompido é inválido', () => {
    const bad = new Uint8Array(CMD_1MIN_ACK); bad[6] ^= 0xFF;
    assert.equal(isValidFrame(bad), false);
  });
  it('pacote curto é inválido', () => {
    assert.equal(isValidFrame(new Uint8Array([0x01, 0x0C])), false);
  });
});

describe('FrameParser — incremental / fragmentado', () => {
  it('entrega um frame completo de uma vez', () => {
    const frames: any[] = [];
    const p = new FrameParser(f => frames.push(f));
    p.feed(CMD_1MIN_ACK);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].cmd, 0x0C);
    // O ACK do firmware traz 1 byte de payload (0x00), não zero.
    assert.equal(frames[0].length, 1);
    assert.deepEqual(Array.from(frames[0].payload), [0x00]);
  });
  it('lida com fragmentos e reconstrói', () => {
    const frames: any[] = [];
    const p = new FrameParser(f => frames.push(f));
    const full = frameFor(0x0C, [0x00]);
    p.feed(full.slice(0, 3));
    assert.equal(frames.length, 0);
    p.feed(full.slice(3));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].cmd, 0x0C);
  });
  it('lida com pacotes concatenados', () => {
    const frames: any[] = [];
    const p = new FrameParser(f => frames.push(f));
    const a = frameFor(0x0C, [0x00]);
    const b = frameFor(0x09, [0xB2, 0x0C]);
    const concat = new Uint8Array(a.length + b.length);
    concat.set(a, 0); concat.set(b, a.length);
    p.feed(concat);
    assert.equal(frames.length, 2);
  });
  it('ressincroniza após byte de lixo', () => {
    const frames: any[] = [];
    const p = new FrameParser(f => frames.push(f));
    const garbage = new Uint8Array([0x55, 0xAA, 0x00]);
    const good = CMD_1MIN_ACK;
    const all = new Uint8Array(garbage.length + good.length);
    all.set(garbage, 0); all.set(good, garbage.length);
    p.feed(all);
    assert.equal(frames.length, 1);
    const s = p.getStats();
    assert.ok(s.resyncs > 0);
    assert.equal(s.frames, 1);
    assert.equal(s.crcErrors, 0);
  });
  it('contabiliza erros de CRC', () => {
    const frames: any[] = [];
    const p = new FrameParser(f => frames.push(f));
    const bad = new Uint8Array(CMD_1MIN_ACK); bad[4] ^= 0x01;
    p.feed(bad);
    assert.equal(frames.length, 0);
    assert.ok(p.getStats().crcErrors >= 1);
  });
});

describe('CommandQueue — serialização, ACK, timeout', () => {
  it('envia um comando e resolve com o frame do ACK', async () => {
    let sent: Uint8Array | null = null;
    const q = new CommandQueue(async bytes => { sent = bytes; });
    const ack = { cmd: 0x0C, payload: new Uint8Array(0), length: 0, raw: CMD_1MIN_ACK, receivedAt: Date.now() };
    const pending = q.send(CMD_1MIN);
    // Simula ACK chegando logo após envio.
    queueMicrotask(() => void q.handleIncoming(ack));
    const out = await pending;
    assert.ok(out); assert.equal(out.cmd, 0x0C);
    assert.ok(sent);
  });
  it('resolve null no timeout', async () => {
    const q = new CommandQueue(async () => {}, 10);
    const out = await q.send(CMD_1MIN);
    assert.equal(out, null);
  });
  it('não confirma comando novo com ACK antigo', async () => {
    const sentLog: Uint8Array[] = [];
    const q = new CommandQueue(async bytes => { sentLog.push(bytes); }, 200);
    const p1 = q.send(CMD_1MIN);
    // Chega um ACK que não corresponde (cmd diferente)
    const wrongAck = { cmd: 0x0B, payload: new Uint8Array(), length: 0, raw: new Uint8Array([0x01,0x0B,0x00,0x00,0x00,0x00,0x00,0x00]), receivedAt: Date.now() };
    const matched = await q.handleIncoming(wrongAck);
    assert.equal(matched, false);
    // Envia o ACK correto;
    const correctAck = { cmd: 0x0C, payload: new Uint8Array(), length: 0, raw: CMD_1MIN_ACK, receivedAt: Date.now() };
    await q.handleIncoming(correctAck);
    assert.ok(await p1);
  });
  it('cancelAll rejeita pendências', async () => {
    const q = new CommandQueue(async () => {}, 60_000);
    const p1 = q.send(CMD_1MIN);
    q.cancelAll();
    await assert.rejects(p1, /Cancelled/);
  });
});

describe('ConnectionStateMachine', () => {
  it('transiciona e notifica', () => {
    const sm = new ConnectionStateMachine();
    const events: string[] = [];
    sm.on(s => events.push(s));
    assert.equal(sm.get(), 'idle');
    sm.set('connecting'); sm.set('ready');
    assert.deepEqual(events, ['connecting', 'ready']);
    sm.reset();
    assert.equal(sm.get(), 'idle');
  });
});
