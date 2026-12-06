// PARIDADE bundle × fonte: o código que roda em produção (bundle compilado em index.html) é executado em um
// contexto isolado e comparado, entrada a entrada, com os módulos TypeScript testados. Entradas SINTÉTICAS e
// determinísticas (seed fixa). Se alguém editar o bundle à mão ou esquecer de regenerá-lo, este teste falha.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as Sleep from '../src/lib/sleep';
import * as Recovery from '../src/lib/recovery';
import * as Protocol from '../src/lib/ble/protocol';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = (html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/) as RegExpMatchArray)[1];
const win: Record<string, any> = {};
vm.runInContext(source, vm.createContext({ window: win, console, setTimeout, clearTimeout }));

function prng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const same = (a: unknown, b: unknown) => assert.equal(JSON.stringify(a), JSON.stringify(b));

describe('bundle de produção ≡ módulos testados', () => {
  it('expõe exatamente a mesma API pública do protocolo BLE', () => {
    assert.deepEqual(Object.keys(win.LoopBLEProtocol).sort(), Object.keys(Protocol).sort());
    assert.equal(win.LoopBLEProtocol.BLE_VERSION, Protocol.BLE_VERSION);
  });
  it('CRC-16, validação de pacote e parser: resultados idênticos em 300 entradas aleatórias', () => {
    const rnd = prng(1);
    for (let i = 0; i < 300; i++) {
      const bytes = Array.from({ length: Math.floor(rnd() * 40) }, () => Math.floor(rnd() * 256));
      assert.equal(win.LoopBLEProtocol.crc16(bytes), Protocol.crc16(bytes));
      assert.equal(win.LoopBLEProtocol.isValidFrame(bytes), Protocol.isValidFrame(bytes));
      const frame = Protocol.buildFrame(Math.floor(rnd() * 8), Math.floor(rnd() * 256), bytes);
      assert.equal(win.LoopBLEProtocol.isValidFrame(frame), true);
      const out: string[] = [], ref: string[] = [];
      const stream = [...bytes.slice(0, 3), ...frame, ...frame];
      const a = new win.LoopBLEProtocol.FrameParser((f: Protocol.Frame) => out.push(Array.from(f.raw).join(',')));
      const b = new Protocol.FrameParser((f) => ref.push(Array.from(f.raw).join(',')));
      for (let p = 0; p < stream.length; p += 5) { a.feed(stream.slice(p, p + 5)); b.feed(stream.slice(p, p + 5)); }
      assert.deepEqual(out, ref);
      assert.deepEqual({ ...a.getStats() }, { ...b.getStats() });
    }
  });
  it('comandos confirmados e ACK idênticos', () => {
    same(win.LoopBLEProtocol.COMMANDS, Protocol.COMMANDS);
    same(win.LoopBLEProtocol.MEASUREMENT_INTERVAL_COMMANDS, Protocol.MEASUREMENT_INTERVAL_COMMANDS);
    same(win.LoopBLEProtocol.MEASUREMENT_ACK, Protocol.MEASUREMENT_ACK);
    same(win.LoopBLEProtocol.BLE_IDS, Protocol.BLE_IDS);
  });
  it('PerformanceSleep.explain: idêntico em 400 entradas (válidas, ausentes e inválidas)', () => {
    const rnd = prng(2);
    const pick = (opts: unknown[]) => opts[Math.floor(rnd() * opts.length)];
    for (let i = 0; i < 400; i++) {
      const m: Record<string, unknown> = {
        sleep_hours: pick([8, 6.5, 0, -1, 25, '7,5', null, undefined, 'x']), deep_sleep: pick([1.5, 0, 9, null, '0,9', -2]),
        awakenings: pick([0, 3, 1.5, -1, null, '2']), sleep_hr_bpm: pick([50, 0, 300, 61.2, null]),
        rhr_bpm: pick([48, 0, 130, null]), spo2_avg: pick([97, 93, 91.9, 100.1, null, 0])
      };
      const goal = pick([8, 7.5, null, 0, 30, '8']);
      const opt = pick([{}, { goalSource: 'default' }]);
      same(win.PerformanceSleep.explain(m, goal, opt), Sleep.explain(m, goal, opt as Sleep.SleepExplainOptions));
      assert.equal(win.PerformanceSleep.calculate(m, goal), Sleep.calculate(m, goal));
    }
    same(win.PerformanceSleep.selfTest(), Sleep.selfTest());
  });
  it('PerformanceRecovery.explain: idêntico em 150 históricos aleatórios (inclui datas inválidas, duplicatas e valores impossíveis)', () => {
    const rnd = prng(3);
    const day = 86_400_000, t0 = Date.UTC(2026, 0, 1, 12);
    for (let i = 0; i < 150; i++) {
      const n = Math.floor(rnd() * 14);
      const hist = Array.from({ length: n }, (_, k) => ({
        id: rnd() < 0.1 ? 'dup' : 'r' + k,
        recorded_at: rnd() < 0.08 ? 'invalida' : new Date(t0 + Math.floor(rnd() * 40) * day + Math.floor(rnd() * 3) * 600000).toISOString(),
        hrv_ms: rnd() < 0.2 ? 0 : 30 + rnd() * 50, rhr_bpm: rnd() < 0.15 ? 5 : 45 + rnd() * 15, 'sleep_%': rnd() < 0.3 ? null : Math.round(rnd() * 100)
      }));
      const current = { id: 'cur', recorded_at: new Date(t0 + 45 * day).toISOString(), hrv_ms: 20 + rnd() * 80, rhr_bpm: 40 + rnd() * 30, 'sleep_%': Math.round(rnd() * 100) };
      same(win.PerformanceRecovery.explain([...hist, current], current), Recovery.explain([...hist, current], current));
    }
    same(win.PerformanceRecovery.selfTest(), Recovery.selfTest());
  });
});
