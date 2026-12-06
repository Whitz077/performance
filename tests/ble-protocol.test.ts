// Testes SIMULADOS do protocolo BLE oficial (src/lib/ble/protocol.ts).
// Não comprovam funcionamento no hardware: ver docs/BLE_HARDWARE_VALIDATION.md.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMANDS, LEGACY_BATTERY_COMMAND_IN_PRODUCTION, MEASUREMENT_ACK, MEASUREMENT_INTERVAL_COMMANDS,
  CommandQueue, DiagnosticLog, FrameParser, QueueError, buildFrame, crc16, isMeasurementAckBytes,
  isMeasurementAckFrame, isValidFrame, parseFrame, type Frame, type QueueEvent
} from '../src/lib/ble/protocol';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function prng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const intervalCmd = (n: number) => Uint8Array.from(MEASUREMENT_INTERVAL_COMMANDS[n]);
// ACK real observado (01 0C 07 00 00 FF 71) — vale para qualquer comando 0x010C.
const ackFrame = (): Frame => parseFrame(MEASUREMENT_ACK) as Frame;
// Comandos "sintéticos" 0x010C com payload distinto para rastrear ordem (SINTÉTICO: não são comandos do hardware).
const synthetic = (n: number) => buildFrame(0x01, 0x0C, [0x01, n]);

describe('CRC, framing e comandos confirmados', () => {
  it('todos os comandos confirmados têm LEN e CRC-16/CCITT-FALSE válidos', () => {
    for (const [key, cmd] of Object.entries(COMMANDS)) {
      assert.equal(isValidFrame(cmd.bytes), true, key + ' inválido');
      assert.equal(cmd.status, 'confirmed');
    }
  });
  it('bytes dos comandos confirmados são exatamente os informados', () => {
    const hex = (b: readonly number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    assert.equal(hex(COMMANDS.battery.bytes), '021B06009C70');
    assert.equal(hex(COMMANDS.healthHistory.bytes), '05090600B20C');
    assert.equal(hex(COMMANDS.sleepHistory.bytes), '05040600E34E');
    assert.equal(hex(COMMANDS.interval1Min.bytes), '010C080001014866');
    assert.equal(hex(COMMANDS.interval2Min.bytes), '010C080001022B56');
    assert.equal(hex(COMMANDS.interval10Min.bytes), '010C0800010A23D7');
    assert.equal(hex(MEASUREMENT_ACK), '010C070000FF71');
  });
  it('intervalos 1, 2 e 10 min: byte 5 carrega os minutos', () => {
    for (const minutes of [1, 2, 10]) assert.equal(MEASUREMENT_INTERVAL_COMMANDS[minutes][5], minutes);
    assert.equal(MEASUREMENT_INTERVAL_COMMANDS[5], undefined, 'nenhum intervalo não confirmado é exposto');
  });
  it('comando de bateria legado do app é estruturalmente válido mas diferente do confirmado (divergência documentada)', () => {
    assert.equal(isValidFrame(LEGACY_BATTERY_COMMAND_IN_PRODUCTION.bytes), true);
    assert.notDeepEqual([...LEGACY_BATTERY_COMMAND_IN_PRODUCTION.bytes], [...COMMANDS.battery.bytes]);
    assert.equal(LEGACY_BATTERY_COMMAND_IN_PRODUCTION.status, 'in-production-unverified');
  });
  it('ACK observado é reconhecido; ACK com CRC adulterado ou outro conteúdo não é', () => {
    assert.equal(isMeasurementAckBytes(MEASUREMENT_ACK), true);
    assert.equal(isMeasurementAckFrame(ackFrame()), true);
    const bad = [...MEASUREMENT_ACK]; bad[6] ^= 0x01;
    assert.equal(isMeasurementAckBytes(bad), false);
    assert.equal(isMeasurementAckBytes(buildFrame(0x01, 0x0C, [0x01])), false);
  });
  it('buildFrame ↔ parseFrame fazem ida e volta; LEN/CRC corrompidos são rejeitados', () => {
    const raw = buildFrame(0x05, 0x18, [1, 2, 3, 4, 5]);
    const f = parseFrame(raw) as Frame;
    assert.deepEqual([f.cmd, f.subcmd, f.length, f.totalLength], [0x05, 0x18, 5, 11]);
    assert.deepEqual([...f.payload], [1, 2, 3, 4, 5]);
    const badLen = Uint8Array.from(raw); badLen[2] = 12;
    const badCrc = Uint8Array.from(raw); badCrc[5] ^= 0xFF;
    assert.equal(parseFrame(badLen), null);
    assert.equal(parseFrame(badCrc), null);
    assert.equal(isValidFrame(raw.slice(0, 5)), false, 'pacote curto');
    assert.equal(crc16([]), 0xFFFF);
  });
  it('isValidFrame aceita subfaixa (offset + length) dentro de um buffer maior', () => {
    const a = buildFrame(1, 2, [9]), b = buildFrame(3, 4, [8, 7]);
    const buf = [0xAA, ...a, ...b];
    assert.equal(isValidFrame(buf, 1, a.length), true);
    assert.equal(isValidFrame(buf, 1 + a.length, b.length), true);
    assert.equal(isValidFrame(buf, 2, a.length), false);
  });
});

describe('FrameParser', () => {
  const collect = (opts?: { maxFrameBytes?: number }) => { const frames: Frame[] = []; return { frames, parser: new FrameParser((f) => frames.push(f), opts) }; };

  it('entrega um pacote completo', () => {
    const { frames, parser } = collect();
    parser.feed(MEASUREMENT_ACK);
    assert.equal(frames.length, 1);
    assert.deepEqual([frames[0].cmd, frames[0].subcmd, frames[0].length], [0x01, 0x0C, 1]);
  });
  it('reassembla pacote entregue byte a byte', () => {
    const { frames, parser } = collect();
    const raw = buildFrame(0x05, 0x09, Array.from({ length: 40 }, (_, i) => i));
    raw.forEach((byte, i) => { parser.feed([byte]); assert.equal(frames.length, i === raw.length - 1 ? 1 : 0); });
  });
  it('separa pacotes concatenados', () => {
    const { frames, parser } = collect();
    const a = buildFrame(1, 0x0C, [0]), b = buildFrame(5, 0x80, []), c = buildFrame(6, 0x0D, new Array(31).fill(7));
    parser.feed([...a, ...b, ...c]);
    assert.deepEqual(frames.map((f) => f.subcmd), [0x0C, 0x80, 0x0D]);
  });
  it('ressincroniza após lixo (sem presumir byte inicial) e contabiliza descarte', () => {
    const { frames, parser } = collect();
    parser.feed([0x55, 0xAA, 0x00, ...MEASUREMENT_ACK]);
    assert.equal(frames.length, 1);
    const s = parser.getStats();
    assert.equal(s.droppedBytes, 3);
    assert.ok(s.resyncs >= 1);
  });
  it('aceita pacote cujo primeiro byte não está em nenhuma lista presumida (ex.: 0x09, 0xFE)', () => {
    const { frames, parser } = collect();
    parser.feed([...buildFrame(0x09, 0x01, [1]), ...buildFrame(0xFE, 0x00, [])]);
    assert.equal(frames.length, 2);
  });
  it('CRC inválido é descartado, contado e não impede o pacote seguinte', () => {
    const { frames, parser } = collect();
    const bad = Uint8Array.from(buildFrame(2, 0, [1, 2, 3])); bad[4] ^= 0x10;
    parser.feed([...bad, ...MEASUREMENT_ACK]);
    assert.equal(frames.length, 1);
    assert.ok(parser.getStats().crcErrors >= 1);
  });
  it('pacote truncado seguido de pacote válido: o válido é recuperado', () => {
    const { frames, parser } = collect();
    const truncated = buildFrame(5, 0x18, new Array(20).fill(1)).slice(0, 10);
    parser.feed(truncated);
    parser.feed(MEASUREMENT_ACK);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].subcmd, 0x0C);
  });
  it('pacote incompleto fica em espera e nunca é emitido', () => {
    const { frames, parser } = collect();
    parser.feed(buildFrame(5, 9, new Array(30).fill(3)).slice(0, 20));
    assert.equal(frames.length, 0);
    assert.equal(parser.getStats().bufferLength, 20);
  });
  it('LEN impossível (menor que 6 ou maior que o máximo) é descartado', () => {
    const { frames, parser } = collect({ maxFrameBytes: 64 });
    parser.feed([1, 2, 0xFF, 0xFF, 9, 9, 9, ...MEASUREMENT_ACK]);
    assert.equal(frames.length, 1);
    assert.ok(parser.getStats().badLength >= 1);
  });
  it('buffer é limitado: fluxo de lixo não cresce sem limite', () => {
    const { parser } = collect({ maxFrameBytes: 32 });
    for (let i = 0; i < 200; i++) parser.feed(new Array(50).fill(0x00));
    assert.ok(parser.getStats().bufferLength <= 32 * 4);
  });
  it('PROPRIEDADE (sintético, seed fixa): qualquer fragmentação de uma sequência de pacotes válidos produz exatamente os mesmos pacotes', () => {
    const rnd = prng(20260601);
    for (let round = 0; round < 60; round++) {
      const expected: Frame[] = [];
      const stream: number[] = [];
      const count = 1 + Math.floor(rnd() * 8);
      for (let i = 0; i < count; i++) {
        const payload = Array.from({ length: Math.floor(rnd() * 60) }, () => Math.floor(rnd() * 256));
        const raw = buildFrame(Math.floor(rnd() * 8), Math.floor(rnd() * 256), payload);
        expected.push(parseFrame(raw) as Frame); stream.push(...raw);
      }
      const { frames, parser } = collect();
      for (let pos = 0; pos < stream.length;) { const n = 1 + Math.floor(rnd() * 9); parser.feed(stream.slice(pos, pos + n)); pos += n; }
      assert.equal(frames.length, expected.length, 'rodada ' + round);
      frames.forEach((f, i) => assert.deepEqual([...f.raw], [...expected[i].raw]));
      assert.equal(parser.getStats().droppedBytes, 0);
    }
  });
  it('ESTRESSE (sintético): 5000 pacotes concatenados em chunks irregulares', () => {
    const rnd = prng(7);
    const stream: number[] = [];
    for (let i = 0; i < 5000; i++) stream.push(...buildFrame(5, 0x18, [i & 255, (i >> 8) & 255, 1, 2, 3]));
    const { frames, parser } = collect();
    for (let pos = 0; pos < stream.length;) { const n = 1 + Math.floor(rnd() * 40); parser.feed(stream.slice(pos, pos + n)); pos += n; }
    assert.equal(frames.length, 5000);
    assert.equal(frames[4999].payload[0], 4999 & 255);
  });
});

describe('CommandQueue — máquina de estados', () => {
  function harness(opts: { timeoutMs?: number; gapMs?: number; ackMode?: 'after' | 'early' | 'none'; failOn?: number[]; events?: QueueEvent[] } = {}) {
    const sent: number[] = [];
    let inflight = 0, maxInflight = 0;
    const q: CommandQueue = new CommandQueue(async (bytes) => {
      sent.push(bytes[5]);
      inflight++; maxInflight = Math.max(maxInflight, inflight);
      if (opts.failOn?.includes(bytes[5])) { inflight--; throw new Error('GATT write failed'); }
      if (opts.ackMode === 'early') q.handleIncoming(ackFrame());        // ACK ANTES de o write() resolver
      await sleep(2);
      if (opts.ackMode === 'after') setTimeout(() => q.handleIncoming(ackFrame()), 3);
      inflight--;
    }, { defaultTimeoutMs: opts.timeoutMs ?? 300, postTimeoutGapMs: opts.gapMs ?? 20, onEvent: opts.events ? (e) => opts.events!.push(e) : undefined });
    return { q, sent, max: () => maxInflight };
  }
  const deadline = <T,>(p: Promise<T>, ms = 1500) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('TRAVOU: promessa não resolveu em ' + ms + ' ms')), ms))]);

  it('envia 3 comandos consecutivos em ordem, cada um confirmado pelo seu ACK', async () => {
    const h = harness({ ackMode: 'after' });
    const r = await deadline(Promise.all([h.q.send(synthetic(1)), h.q.send(synthetic(2)), h.q.send(synthetic(3))]));
    assert.deepEqual(h.sent, [1, 2, 3]);
    assert.ok(r.every((f) => f !== null));
    assert.deepEqual({ ...h.q.getStats() }, { sent: 3, acked: 3, timeouts: 0, lateAcks: 0, writeFailures: 0, cancelled: 0, disconnects: 0 });
    assert.equal(h.q.getState(), 'idle');
  });
  it('REGRESSÃO do travamento: ACK que chega antes de o write() resolver não bloqueia os próximos comandos', async () => {
    const h = harness({ ackMode: 'early' });
    const r = await deadline(Promise.all([1, 2, 3, 4, 5].map((n) => h.q.send(synthetic(n)))));
    assert.deepEqual(h.sent, [1, 2, 3, 4, 5]);
    assert.ok(r.every((f) => f !== null));
    assert.equal(h.q.pending(), 0);
  });
  it('um único comando em voo por vez, mesmo com 10 enfileirados', async () => {
    const h = harness({ ackMode: 'after' });
    await deadline(Promise.all(Array.from({ length: 10 }, (_, i) => h.q.send(synthetic(i)))), 3000);
    assert.equal(h.max(), 1);
    assert.deepEqual(h.sent, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it('timeout individual: resolve null, a fila continua e o comando seguinte é confirmado', async () => {
    const events: QueueEvent[] = [];
    const h = harness({ timeoutMs: 40, gapMs: 10, ackMode: 'none', events });
    const first = h.q.send(synthetic(1));
    const second = h.q.send(synthetic(2));
    assert.equal(await deadline(first), null);
    await sleep(30);
    assert.equal(h.q.handleIncoming(ackFrame()), true, 'o ACK agora pertence ao comando 2');
    assert.ok(await deadline(second));
    assert.deepEqual(h.sent, [1, 2]);
    assert.equal(h.q.getStats().timeouts, 1);
    assert.ok(events.some((e) => e.type === 'timeout'));
  });
  it('ACK TARDIO do comando que expirou é descartado e NÃO confirma o comando novo do mesmo tipo', async () => {
    const h = harness({ timeoutMs: 30, gapMs: 120, ackMode: 'none' });
    const first = h.q.send(synthetic(1));
    const second = h.q.send(synthetic(2), { timeoutMs: 800 });   // o comando 2 tem orçamento próprio
    assert.equal(await deadline(first), null);
    assert.equal(h.q.getState(), 'holding');
    assert.equal(h.q.handleIncoming(ackFrame()), false, 'ACK tardio descartado');
    assert.equal(h.q.getStats().lateAcks, 1);
    assert.deepEqual(h.sent, [1], 'comando 2 ainda não foi enviado durante a pausa');
    let settled = false; second.then(() => { settled = true; });
    await sleep(160);
    assert.deepEqual(h.sent, [1, 2]);
    assert.equal(settled, false, 'comando 2 segue sem confirmação até seu próprio ACK');
    assert.equal(h.q.handleIncoming(ackFrame()), true);
    assert.ok(await deadline(second));
  });
  it('ACK de outro comando e pacote de DADOS com mesmo CMD/SUBCMD não confirmam', async () => {
    const h = harness({ timeoutMs: 400, ackMode: 'none' });
    const p = h.q.send(synthetic(1));
    await sleep(15);
    assert.equal(h.q.handleIncoming(parseFrame(buildFrame(0x05, 0x80, [])) as Frame), false);
    assert.equal(h.q.handleIncoming(parseFrame(buildFrame(0x01, 0x0C, [1, 2, 3, 4, 5, 6])) as Frame), false, 'dados fisiológicos não são ACK');
    assert.equal(h.q.getState(), 'awaiting_ack');
    assert.equal(h.q.handleIncoming(ackFrame()), true);
    assert.ok(await deadline(p));
  });
  it('predicado de ACK personalizado (resposta com outro SUBCMD, ex.: bateria 02 00 …)', async () => {
    const h = harness({ timeoutMs: 400, ackMode: 'none' });
    const p = h.q.send(Uint8Array.from(COMMANDS.battery.bytes), { ackPredicate: (f) => f.cmd === 0x02 && f.length > 1 });
    await sleep(15);
    assert.equal(h.q.handleIncoming(ackFrame()), false);
    assert.equal(h.q.handleIncoming(parseFrame(buildFrame(0x02, 0x00, new Array(24).fill(1))) as Frame), true);
    assert.ok(await deadline(p));
  });
  it('falha de escrita rejeita com QueueError(write_failed) e a fila continua', async () => {
    const h = harness({ ackMode: 'after', failOn: [2] });
    const results = await deadline(Promise.allSettled([h.q.send(synthetic(1)), h.q.send(synthetic(2)), h.q.send(synthetic(3))]));
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    assert.equal(((results[1] as PromiseRejectedResult).reason as QueueError).code, 'write_failed');
    assert.equal(results[2].status, 'fulfilled');
    assert.deepEqual(h.sent, [1, 2, 3]);
  });
  it('sender que lança de forma síncrona também vira write_failed', async () => {
    const q = new CommandQueue(() => { throw new Error('boom'); }, { defaultTimeoutMs: 100 });
    await assert.rejects(q.send(synthetic(1)), (e: QueueError) => e.code === 'write_failed');
  });
  it('write() pendurado nunca bloqueia a fila para sempre (timeout libera o próximo)', async () => {
    let calls = 0;
    const q: CommandQueue = new CommandQueue((bytes) => { calls++; if (bytes[5] === 1) return new Promise<void>(() => {}); q.handleIncoming(ackFrame()); return undefined; }, { defaultTimeoutMs: 40, postTimeoutGapMs: 5 });
    const [a, b] = await deadline(Promise.all([q.send(synthetic(1)), q.send(synthetic(2))]));
    assert.equal(a, null);
    assert.ok(b);
    assert.equal(calls, 2);
  });
  it('desconexão durante o envio: pendentes rejeitam com "disconnected"; novos envios rejeitam "not_connected"', async () => {
    const h = harness({ timeoutMs: 500, ackMode: 'none' });
    const p1 = h.q.send(synthetic(1)), p2 = h.q.send(synthetic(2));
    const rejected = [p1, p2].map((p) => p.then(() => 'ok', (e: QueueError) => e.code));
    await sleep(15);
    h.q.onDisconnect();
    assert.deepEqual(await deadline(Promise.all(rejected)), ['disconnected', 'disconnected']);
    assert.equal(h.q.getState(), 'disconnected');
    await assert.rejects(h.q.send(synthetic(3)), (e: QueueError) => e.code === 'not_connected');
    assert.deepEqual(h.sent, [1], 'o comando 2 nunca foi enviado');
  });
  it('RECONEXÃO: após onConnect() a fila volta a operar normalmente e não reenvia comandos antigos', async () => {
    const h = harness({ ackMode: 'after' });
    h.q.onDisconnect();
    h.q.onConnect();
    const r = await deadline(Promise.all([h.q.send(synthetic(7)), h.q.send(synthetic(8))]));
    assert.ok(r.every(Boolean));
    assert.deepEqual(h.sent, [7, 8]);
    assert.equal(h.q.getStats().disconnects, 1);
  });
  it('desconexão durante pausa pós-timeout limpa a pausa e permite retomar', async () => {
    const h = harness({ timeoutMs: 20, gapMs: 500, ackMode: 'none' });
    assert.equal(await deadline(h.q.send(synthetic(1))), null);
    assert.equal(h.q.getState(), 'holding');
    h.q.onDisconnect(); h.q.onConnect();
    assert.equal(h.q.getState(), 'idle');
  });
  it('cancelAll rejeita ativo e pendentes com "cancelled" e a fila segue utilizável', async () => {
    const h = harness({ timeoutMs: 500, ackMode: 'none' });
    const outcomes = [1, 2, 3].map((n) => h.q.send(synthetic(n)).then(() => 'ok', (e: QueueError) => e.code));
    await sleep(10);
    h.q.cancelAll();
    assert.deepEqual(await deadline(Promise.all(outcomes)), ['cancelled', 'cancelled', 'cancelled']);
    assert.equal(h.q.pending(), 0);
    const again = h.q.send(synthetic(4));
    await sleep(10);
    h.q.handleIncoming(ackFrame());
    assert.ok(await deadline(again));
  });
  it('fila cheia rejeita com queue_full', async () => {
    const q = new CommandQueue(() => new Promise<void>(() => {}), { defaultTimeoutMs: 5000, maxPending: 2 });
    q.send(synthetic(1)).catch(() => undefined);
    await sleep(5);
    q.send(synthetic(2)).catch(() => undefined); q.send(synthetic(3)).catch(() => undefined);
    await assert.rejects(q.send(synthetic(4)), (e: QueueError) => e.code === 'queue_full');
    q.cancelAll();
  });
  it('handleIncoming sem comando em voo devolve false (notificação espontânea não vira ACK)', () => {
    const q = new CommandQueue(() => undefined);
    assert.equal(q.handleIncoming(ackFrame()), false);
  });
  it('ESTRESSE determinístico (sintético): 60 comandos com ACK antecipado/tardio/timeout/falha — todos terminam e nenhum é enviado duas vezes', async () => {
    const rnd = prng(99);
    const mode = new Map<number, 'early' | 'late' | 'timeout' | 'fail'>();
    const sent: number[] = [];
    const q: CommandQueue = new CommandQueue(async (bytes) => {
      const n = bytes[5]; sent.push(n); const m = mode.get(n)!;
      if (m === 'fail') throw new Error('x');
      if (m === 'early') q.handleIncoming(ackFrame());
      await sleep(1);
      if (m === 'late') setTimeout(() => q.handleIncoming(ackFrame()), 2);
    }, { defaultTimeoutMs: 25, postTimeoutGapMs: 3, maxPending: 100 });
    const outcomes: Array<Promise<string>> = [];
    for (let n = 0; n < 60; n++) {
      const r = rnd(); mode.set(n, r < 0.35 ? 'early' : r < 0.7 ? 'late' : r < 0.85 ? 'timeout' : 'fail');
      outcomes.push(q.send(synthetic(n)).then((f) => (f ? 'acked' : 'timeout'), (e: QueueError) => e.code));
    }
    const res = await deadline(Promise.all(outcomes), 15000);
    assert.equal(sent.length, 60);
    assert.equal(new Set(sent).size, 60, 'sem envio duplicado');
    assert.deepEqual(sent, Array.from({ length: 60 }, (_, i) => i), 'ordem preservada');
    res.forEach((outcome, n) => {
      const m = mode.get(n);
      assert.equal(outcome, m === 'fail' ? 'write_failed' : m === 'timeout' ? 'timeout' : 'acked', 'comando ' + n + ' (' + m + ')');
    });
  });
});

describe('DiagnosticLog', () => {
  it('registra códigos e contagens, limita o tamanho e trunca textos longos', () => {
    const log = new DiagnosticLog(3);
    for (let i = 0; i < 5; i++) log.add('ble', 'crc_error', { n: i, note: 'x'.repeat(200) });
    assert.equal(log.entries().length, 3);
    assert.equal(log.counts()['ble:crc_error'], 5);
    assert.equal(String(log.entries()[0].detail?.note).length, 80);
    log.clear();
    assert.equal(log.entries().length, 0);
  });
});
