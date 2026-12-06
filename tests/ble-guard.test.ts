import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBleGuard, crc16, validateFrame, FrameBuffer, CommandQueue, ConnectionState,
  type Bytes,
} from '../src/modules/ble-guard';

// Comandos CONFIRMADOS no hardware Loop Life VWAR (não inventados).
export const CMD_INTERVAL_1MIN = [0x01, 0x0C, 0x08, 0x00, 0x01, 0x01, 0x48, 0x66];
export const CMD_INTERVAL_2MIN = [0x01, 0x0C, 0x08, 0x00, 0x01, 0x02, 0x2B, 0x56];
export const CMD_INTERVAL_10MIN = [0x01, 0x0C, 0x08, 0x00, 0x01, 0x0A, 0x23, 0xD7];
export const CMD_BATTERY = [0x02, 0x1B, 0x06, 0x00, 0x9C, 0x70];
export const CMD_HEALTH_HISTORY = [0x05, 0x09, 0x06, 0x00, 0xB2, 0x0C];
export const CMD_SLEEP_HISTORY = [0x05, 0x04, 0x06, 0x00, 0xE3, 0x4E];
export const ACK_INTERVAL = [0x01, 0x0C, 0x07, 0x00, 0x00, 0xFF, 0x71];

describe('BLE guard · CRC-16/CCITT-FALSE', () => {
  it('confere com o comando de 1 minuto confirmado no hardware', () => {
    const body = CMD_INTERVAL_1MIN.slice(0, 6);
    const expected = CMD_INTERVAL_1MIN[6] | (CMD_INTERVAL_1MIN[7] << 8);
    assert.equal(crc16(body), expected);
  });
  it('confere com o ACK observado (010C070000FF71)', () => {
    const body = ACK_INTERVAL.slice(0, 5);
    const expected = ACK_INTERVAL[5] | (ACK_INTERVAL[6] << 8);
    assert.equal(crc16(body), expected);
  });
  it('confere com o comando de bateria confirmado', () => {
    const body = CMD_BATTERY.slice(0, 4);
    const expected = CMD_BATTERY[4] | (CMD_BATTERY[5] << 8);
    assert.equal(crc16(body), expected);
  });
  it('confere com os comandos de histórico confirmados', () => {
    for (const cmd of [CMD_HEALTH_HISTORY, CMD_SLEEP_HISTORY]) {
      const body = cmd.slice(0, 4);
      const expected = cmd[4] | (cmd[5] << 8);
      assert.equal(crc16(body), expected, 'CRC do comando ' + cmd.map((b) => b.toString(16)).join(' '));
    }
  });
  it('rejeita faixa inválida', () => {
    assert.equal(crc16([1, 2, 3], 0, 10), null);
    assert.equal(crc16([1, 2, 3], 5, 1), null);
  });
});

describe('BLE guard · validação de quadro', () => {
  it('aceita o ACK confirmado', () => {
    const r = validateFrame(ACK_INTERVAL);
    assert.equal(r.ok, true);
    assert.equal(r.command, 0x01);
    assert.equal(r.subcommand, 0x0C);
    assert.deepEqual(r.payload, [0x00]);
  });
  it('rejeita CRC corrompido', () => {
    const bad = ACK_INTERVAL.slice(); bad[4] ^= 0xFF;
    assert.equal(validateFrame(bad).code, 'crc_mismatch');
  });
  it('rejeita quadro curto', () => {
    assert.equal(validateFrame([0x01, 0x0C, 0x07]).code, 'too_short');
  });
  it('rejeita tamanho declarado diferente do recebido', () => {
    const bad = ACK_INTERVAL.slice(); bad[2] = 0x09;
    assert.equal(validateFrame(bad).code, 'length_mismatch');
  });
  it('rejeita quadro acima do limite', () => {
    assert.equal(validateFrame([1, 2, 0xFF, 0xFF, 0, 0]).code, 'too_large');
  });
  it('rejeita entrada que não é byte array', () => {
    assert.equal(validateFrame('não sou um quadro').code, 'not_bytes');
  });
});

describe('BLE guard · FrameBuffer (parser incremental)', () => {
  it('reassembla quadro fragmentado', () => {
    const fb = new FrameBuffer();
    const r1 = fb.push(ACK_INTERVAL.slice(0, 3));
    assert.equal(r1.accepted.length, 0);
    assert.equal(r1.pending, 3);
    const r2 = fb.push(ACK_INTERVAL.slice(3));
    assert.equal(r2.accepted.length, 1);
    assert.equal(r2.pending, 0);
  });
  it('separa pacotes concatenados', () => {
    const fb = new FrameBuffer();
    const r = fb.push(ACK_INTERVAL.concat(ACK_INTERVAL));
    assert.equal(r.accepted.length, 2);
  });
  it('descarta lixo e ressincroniza', () => {
    const fb = new FrameBuffer();
    const r = fb.push([0x55, 0xAA, 0x00].concat(ACK_INTERVAL));
    assert.equal(r.accepted.length, 1);
    assert.ok(fb.stats().invalid >= 1);
  });
  it('conta erro de CRC sem entregar o quadro', () => {
    const fb = new FrameBuffer();
    const bad = ACK_INTERVAL.slice(); bad[4] ^= 0xFF;
    const r = fb.push(bad);
    assert.equal(r.accepted.length, 0);
    assert.ok(fb.stats().invalid >= 1);
  });
  it('não entrega payload corrompido como válido', () => {
    const fb = new FrameBuffer();
    const bad = ACK_INTERVAL.slice(); bad[5] ^= 0x01;
    fb.push(bad);
    assert.equal(fb.stats().accepted, 0);
  });
  it('limita o buffer acumulado', () => {
    const fb = new FrameBuffer({ maxBytes: 64 });
    fb.push(new Array(200).fill(0x00));
    assert.ok(fb.stats().pending <= 64);
  });
});

describe('BLE guard · CommandQueue (progressão, ACK, timeout)', () => {
  it('envia três comandos em sequência, um por vez', () => {
    const sent: Bytes[] = [];
    const q = new CommandQueue({ timeoutMs: 1000, send: (b) => { sent.push(b); } });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min' });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min' });
    q.enqueue({ bytes: CMD_INTERVAL_10MIN, label: '10min' });
    assert.equal(sent.length, 1, 'apenas um comando deve estar em voo');
    assert.deepEqual(sent[0], CMD_INTERVAL_1MIN);
    assert.equal(q.state().pending, 2);
  });

  it('avança para o próximo comando após o ACK', () => {
    const sent: Bytes[] = [];
    const done: string[] = [];
    const q = new CommandQueue({ timeoutMs: 1000, send: (b) => { sent.push(b); } });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min', resolve: () => done.push('1min') });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min', resolve: () => done.push('2min') });
    assert.equal(q.ack(ACK_INTERVAL), true);
    assert.deepEqual(done, ['1min']);
    assert.equal(sent.length, 2, 'o segundo comando deve ter sido enviado');
    assert.deepEqual(sent[1], CMD_INTERVAL_2MIN);
  });

  it('ACK antigo não confirma comando novo', () => {
    const q = new CommandQueue({ timeoutMs: 1000, send: () => {} });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min' });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min' });
    assert.equal(q.ack(ACK_INTERVAL), true);           // confirma o 1min
    // ACK de um comando que não é o ativo (CMD/SUBCMD diferentes)
    assert.equal(q.ack([0x05, 0x18, 0x07, 0x00, 0x00]), false);
    assert.equal(q.state().active?.label, '2min', 'o comando ativo não pode ser trocado');
    assert.equal(q.state().unexpectedAcks, 1);
  });

  it('expectedAck faz correspondência exata', () => {
    const q = new CommandQueue({ timeoutMs: 1000, send: () => {} });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, expectedAck: ACK_INTERVAL, label: '1min' });
    assert.equal(q.ack([0x01, 0x0C, 0x07, 0x00, 0x01]), false, 'payload diferente não confirma');
    assert.equal(q.ack(ACK_INTERVAL), true);
  });

  it('ACK síncrono durante o envio não trava a fila (regressão)', async () => {
    // Cenário que quebrava a v1: o ACK chegava dentro do próprio send().
    const sent: Bytes[] = [];
    const resolved: string[] = [];
    const q: CommandQueue = new CommandQueue({
      timeoutMs: 60,
      send: (b) => {
        sent.push(b);
        // ACK síncrono, como um transporte em cache poderia responder.
        if (b[5] === 0x01) q.ack(ACK_INTERVAL);
      },
    });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min', resolve: () => resolved.push('1min') });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min', resolve: () => resolved.push('2min') });
    assert.deepEqual(resolved, ['1min'], 'o primeiro comando deve ser confirmado');
    assert.equal(sent.length, 2, 'o segundo comando deve ter sido enviado apesar do ACK síncrono');
    assert.equal(q.state().active?.label, '2min');
    // O comando ativo precisa ter timeout próprio: sem ACK ele deve falhar.
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(q.state().active, null, 'o comando ativo deve expirar por timeout');
  });

  it('timeout individual libera a fila para o próximo comando', async () => {
    const sent: Bytes[] = [];
    const errors: string[] = [];
    const q = new CommandQueue({
      timeoutMs: 40,
      send: (b) => { sent.push(b); },
      onError: (info) => errors.push(info.label + ': ' + info.reason),
    });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min', reject: (e) => errors.push('reject:' + e.message) });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min' });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(sent.length, 2, 'o segundo comando deve ser enviado após o timeout do primeiro');
    assert.ok(errors.some((e) => e.includes('timeout')), 'o timeout deve ser reportado');
  });

  it('ACK atrasado depois do timeout não confirma o comando seguinte (quarentena)', async () => {
    // O ACK do intervalo é byte a byte idêntico para 1, 2 e 10 minutos: o
    // protocolo não tem número de sequência. A garantia vem da quarentena
    // aberta pelo timeout.
    const q = new CommandQueue({ timeoutMs: 60, quarantineMs: 400, send: () => {} });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min', reject: () => {} });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min' });
    // Espera o timeout do 1º comando (60 ms), sem chegar ao timeout do 2º.
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(q.inQuarantine(), true, 'o timeout deve abrir a quarentena');
    assert.equal(q.state().active?.label, '2min', 'o 2º comando deve estar em voo');
    // ACK atrasado do 1min chega quando o 2min já está ativo: não pode confirmar.
    assert.equal(q.ack(ACK_INTERVAL), false);
    assert.equal(q.state().active?.label, '2min');
    assert.equal(q.state().unexpectedAcks, 1);
  });

  it('após a quarentena o ACK volta a confirmar o comando ativo', async () => {
    const q = new CommandQueue({ timeoutMs: 30, quarantineMs: 50, send: () => {} });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min', reject: () => {} });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(q.inQuarantine(), false, 'a quarentena expira');
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min' });
    assert.equal(q.state().active?.label, '2min');
    assert.equal(q.ack(ACK_INTERVAL), true);
    assert.equal(q.state().active, null);
  });

  it('cancelamento rejeita pendências e impede novos envios', () => {
    const q = new CommandQueue({ timeoutMs: 1000, send: () => {} });
    let rejected = false;
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min', reject: () => { rejected = true; } });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN, label: '2min' });
    const count = q.cancel('desconectado');
    assert.ok(count >= 1);
    assert.equal(rejected, true);
    assert.equal(q.state().cancelled, true);
    assert.throws(() => q.enqueue({ bytes: CMD_INTERVAL_1MIN }), /cancelada/i);
  });

  it('falha do transporte libera o item e reporta o erro', () => {
    const errors: string[] = [];
    const q = new CommandQueue({
      timeoutMs: 1000,
      send: () => { throw new Error('característica sem escrita'); },
      onError: (info) => errors.push(info.reason),
    });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN, label: '1min' });
    assert.equal(q.state().active, null);
    assert.ok(errors.some((e) => e.includes('escrita')));
  });

  it('fila cheia é rejeitada explicitamente', () => {
    const q = new CommandQueue({ timeoutMs: 1000, maxPending: 1, send: () => {} });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN });
    q.enqueue({ bytes: CMD_INTERVAL_2MIN });
    assert.throws(() => q.enqueue({ bytes: CMD_INTERVAL_10MIN }), /cheia/i);
  });

  it('não envia comando duplicado', () => {
    const sent: Bytes[] = [];
    const q = new CommandQueue({ timeoutMs: 1000, send: (b) => { sent.push(b); } });
    q.enqueue({ bytes: CMD_INTERVAL_1MIN });
    q.ack(ACK_INTERVAL);
    q.ack(ACK_INTERVAL); // ACK duplicado não pode reenviar
    assert.equal(sent.length, 1);
  });
});

describe('BLE guard · máquina de estados de conexão', () => {
  it('segue o fluxo permitido', () => {
    const s = new ConnectionState();
    assert.equal(s.transition('connecting'), true);
    assert.equal(s.transition('discovering'), true);
    assert.equal(s.transition('subscribing'), true);
    assert.equal(s.transition('ready'), true);
    assert.equal(s.transition('syncing'), true);
    assert.equal(s.transition('ready'), true);
  });
  it('recusa salto inválido', () => {
    const s = new ConnectionState();
    assert.equal(s.transition('ready'), false);
    assert.equal(s.value, 'disconnected');
  });
  it('registra histórico', () => {
    const s = new ConnectionState();
    s.transition('connecting');
    s.transition('discovering');
    assert.equal(s.history.length, 3);
    assert.equal(s.history[2].from, 'connecting');
  });
  it('permite cancelar inscrição de listener', () => {
    const s = new ConnectionState();
    let calls = 0;
    const off = s.subscribe(() => { calls += 1; });
    s.transition('connecting');
    off();
    s.transition('discovering');
    assert.equal(calls, 1);
  });
});

describe('BLE guard · autoteste embutido', () => {
  it('todos os cenários internos passam', () => {
    const results = createBleGuard().selfTest();
    assert.ok(results.length >= 12);
    for (const r of results) assert.equal(r.passed, true, r.test);
  });
});
