/* Testes da sincronização Bluetooth (Saúde 0x0509 e Sono 0x0504).
   Executar:  node --test tests/ble-sync.test.mjs

   Cada cenário roda num processo isolado (tests/ble-sync-runner.mjs), porque o
   módulo BLE mantém temporizadores vivos depois da sincronização. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const runner = fileURLToPath(new URL('./ble-sync-runner.mjs', import.meta.url));
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const fonte = html.slice(html.indexOf('ETAPA 1 — Integração BLE'), html.indexOf('BLE.getDeviceHistoryPollInterval'));

test('enviarComandoEAguardarFim existe, limpa o buffer e segue a assinatura pedida', () => {
  const fonte = html.slice(html.indexOf('ETAPA 1 — Integração BLE'), html.indexOf('BLE.getDeviceHistoryPollInterval'));
  assert.match(fonte, /async function enviarComandoEAguardarFim\(\s*characteristicCmd,\s*bytesComando,\s*timeoutMs\s*=\s*6000/, 'assinatura da função auxiliar');
  assert.match(fonte, /rxBuffer\s*=\s*\[\s*\];[\s\S]{0,400}write\.call\(characteristicCmd/, 'limpa o rxBuffer antes de escrever');
  assert.match(fonte, /getUint8\(0\)\s*===\s*0x05\s*&&\s*\w+\.getUint8\(1\)\s*===\s*0x80/, 'aguarda o sinal 0x05 0x80 em be940001');
});
test('o listener de be940003 apenas acumula bytes: não fatia nem limita o rxBuffer', () => {
  const i = html.indexOf('function onDataNotification(event) {');
  const corpo = html.slice(i, html.indexOf('\n      }', i));   // a função inteira (sem o fechamento)
  assert.match(corpo, /event\.target !== BLE\.dataChar\) return;/, 'só aceita notificações de be940003');
  assert.match(corpo, /buffer\.push\(data\.getUint8\(i\)\)/, 'todos os bytes entram no buffer');
  // Dentro do listener o rxBuffer só é LIDO (para escolher o destino) e receive push.
  // Nenhum corte, fatia, limite de tamanho ou reinicialização durante a transferência.
  assert.doesNotMatch(corpo, /rxBuffer\s*=|rxBuffer\.(splice|slice|length\s*=)|rxBuffer\.length\s*>/, 'nenhum corte ou limite no rxBuffer');
  assert.match(corpo, /capturingSport \? sportBuffer : rxBuffer/, 'fora do modo esportivo os bytes vão para o rxBuffer');
});

function rodar(nome) {
  return execFileSync(process.execPath, [runner, nome], { encoding: 'utf8', timeout: 110000 });
}
test('ordem ao sincronizar: Saúde (0x0509) → 300 ms → Sono (0x0504) → bateria, cada etapa após o 0x05 0x80', () => { const saida = rodar('ordem ao sincronizar: Saúde (0x0509) → 300 ms → Sono (0x0504) → bateria, cada etapa após o 0x05 0x80'); assert.match(saida, /OK/, saida); });
test('rajada rápida: 100% dos registros de Saúde e dos blocos de Sono são capturados', () => { const saida = rodar('rajada rápida: 100% dos registros de Saúde e dos blocos de Sono são capturados'); assert.match(saida, /OK/, saida); });
test('rajada longa (vários segundos): nada é cortado e a próxima etapa espera o sinal', () => { const saida = rodar('rajada longa (vários segundos): nada é cortado e a próxima etapa espera o sinal'); assert.match(saida, /OK/, saida); });
test('sem o sinal 0x05 0x80, a espera estoura em 6000 ms e libera a fila', () => { const saida = rodar('sem o sinal 0x05 0x80, a espera estoura em 6000 ms e libera a fila'); assert.match(saida, /OK/, saida); });
test('atraso do sinal: o fim só é processado quando o 0x05 0x80 chega de fato', () => { const saida = rodar('atraso do sinal: o fim só é processado quando o 0x05 0x80 chega de fato'); assert.match(saida, /OK/, saida); });
test('o Sono não herda dados de Saúde: cada etapa extrai só o seu próprio rxBuffer', () => { const saida = rodar('o Sono não herda dados de Saúde: cada etapa extrai só o seu próprio rxBuffer'); assert.match(saida, /OK/, saida); });
test('sinal 0x05 0x80 adiantado: últimos pacotes de be940003 chegam DEPOIS do sinal e ainda assim são capturados', () => { const saida = rodar('sinal 0x05 0x80 adiantado: últimos pacotes de be940003 chegam DEPOIS do sinal e ainda assim são capturados'); assert.match(saida, /OK/, saida); });
test('a bateria é consultada ao final e o percentual é atualizado', () => { const saida = rodar('a bateria é consultada ao final e o percentual é atualizado'); assert.match(saida, /OK/, saida); });
