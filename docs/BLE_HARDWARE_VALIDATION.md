# BLE — protocolo, estado dos testes e roteiro de validação no hardware

> **Aviso de escopo.** Todos os testes automatizados deste repositório são **simulados** (relógio, GATT e pulseira fictícios, dados sintéticos). Eles provam que o *software* se comporta corretamente diante das entradas descritas; **não provam** funcionamento na Loop Life VWAR real nem no iOS. A seção "Roteiro" lista o que ainda precisa ser executado fisicamente.

## Identificação (informada pelo usuário)

| Item | Valor |
|---|---|
| Nome BLE | `SOOP EECB` |
| Serviço | `be940000-7333-be46-b7ae-689e71722bd5` |
| Característica de comando | `be940001-7333-be46-b7ae-689e71722bd5` |
| Característica de dados | `be940003-7333-be46-b7ae-689e71722bd5` |

Fonte única: `BLE_IDS` em `src/lib/ble/protocol.ts` (teste `identificação BLE em produção coincide…`).

## Formato do pacote

```
[CMD][SUBCMD][LEN_L][LEN_H][PAYLOAD…][CRC_L][CRC_H]
```
`LEN` = tamanho **total** (cabeçalho de 4 bytes + payload + CRC de 2). CRC = CRC‑16/CCITT‑FALSE (poly `0x1021`, init `0xFFFF`, sem reflexão, xorout 0) sobre os bytes `[0 … LEN‑3]`, little‑endian.

## Comandos (todos com LEN e CRC verificados por teste)

| Comando | Bytes | Situação |
|---|---|---|
| Bateria | `02 1B 06 00 9C 70` | **Confirmado** (informado pelo usuário) |
| Histórico de saúde | `05 09 06 00 B2 0C` | **Confirmado** |
| Histórico de sono | `05 04 06 00 E3 4E` | **Confirmado** |
| Intervalo 1 min | `01 0C 08 00 01 01 48 66` | **Confirmado** |
| Intervalo 2 min | `01 0C 08 00 01 02 2B 56` | **Confirmado** |
| Intervalo 10 min | `01 0C 08 00 01 0A 23 D7` | **Confirmado** |
| ACK dos intervalos | `01 0C 07 00 00 FF 71` | Observado |
| Bateria **legada em produção** | `02 00 08 00 47 43 6F EC` | **Divergente** — ver abaixo |
| Pausar / Continuar atividade | — | **Não confirmado: não implementado** (botões desativados) |

### ⚠ Divergência do comando de bateria
O app já enviava `02 00 08 00 47 43 6F EC` (resposta esperada pelo parser: `02 00 1E 00 …`, 30 bytes) **antes** desta auditoria; o comando confirmado informado é `02 1B 06 00 9C 70`. Ambos são pacotes estruturalmente válidos (LEN e CRC corretos), mas **não há evidência no repositório de qual deles a VWAR responde**. Por isso o comando em produção **não foi alterado** (regra: não alterar comando sem evidência e teste). Resolver no roteiro, passo 2.

## O que está unificado em produção (e o que ainda não)

| Parte | Estado |
|---|---|
| CRC‑16, `isValidFrame`, comandos de intervalo, ACK, identificação | **Única implementação**: `src/lib/ble/protocol.ts` → bundle `performance-core-module` → `window.LoopBLEProtocol`. O módulo `LoopBLE` apenas a consome (teste `fonte única da verdade…`). |
| Comando de intervalo (0x010C) | Passa pela `CommandQueue` oficial: um comando em voo, timeout individual (8 s), ACK associado ao comando, descarte de ACK tardio (pausa de 1,5 s pós‑timeout), rejeição em desconexão. |
| Notificações do canal de comando | Se há comando em voo, o pacote é validado (LEN+CRC) e entregue à fila; desconexão/ conexão chamam `onDisconnect/onConnect`. |
| Sincronização de histórico (0x0509 / 0x0504) | **Ainda no caminho legado** (`enviarComandoEAguardarFim` + `rxBuffer`, fim = `0x05 0x80`). O próprio código documenta que o campo de tamanho do cabeçalho `05 18` não é confiável nesses fluxos; migrar para o `FrameParser` exige evidência de hardware. Coberto por 10 testes simulados (`ble-sync`). |
| Fluxo esportivo (be940003) | **Ainda no caminho legado** (`drainSportFrames` já usa o `isValidFrame` oficial para delimitar pacotes). Sem testes automatizados de ponta a ponta. |
| Bateria | Caminho legado, comando divergente (acima). |
| Máquina de estados de conexão | Continua baseada nas flags `BLE.connected/connecting`; não há máquina de estados formal em produção. |

## Testes automatizados (simulados)

* `tests/ble-protocol.test.ts` (37 testes): CRC, framing, comandos confirmados, parser (byte a byte, concatenado, lixo, CRC inválido, truncado, LEN impossível, buffer limitado, propriedade com fragmentação aleatória determinística, estresse de 5 000 pacotes) e fila (3+ comandos, **regressão do travamento**, um único em voo, timeout, ACK tardio, ACK errado/dados, falha de escrita, `write()` pendurado, desconexão, reconexão, cancelamento, fila cheia, estresse determinístico de 60 comandos).
* `tests/bundle-parity.test.ts`: o **bundle de produção** é executado e comparado com a fonte TS (CRC, parser, comandos, Sono, Recuperação).
* `tests/ble-sync.test.mjs` (10) e `tests/interval-mode.test.mjs` (12): executam o módulo `LoopBLE` **de produção** (com o bundle real do núcleo) contra um Bluetooth simulado.
* Diagnóstico em campo: `LoopBLE.getDiagnostics()` devolve estado da fila, contadores e eventos (`sent/acked/timeout/late_ack/write_failed/disconnected`) **sem bytes de payload**.

### Bug de fila reproduzido e corrigido
`CommandQueue.tick()` mantinha `busy` ligado e, ao chegar o ACK **antes** de o `write()` resolver, o re‑`tick` agendado retornava cedo; depois, `if (!current && !next.timer)` nunca disparava (o timer já existia) → a fila parava com comandos pendentes. Reproduzido antes da correção (só o comando 1 escrito, 2 pendentes). Agora a progressão depende exclusivamente de `settle()`.

## Limitações conhecidas (software)
* ACK tardio é descartado apenas durante a pausa pós‑timeout; depois dela, um ACK atrasado de um comando do **mesmo tipo** é indistinguível (o ACK não carrega identificador).
* Pausa/continuar permanecem sem comando confirmado.
* iOS/Bluefy: nenhum teste executado.

## Roteiro de validação física (a executar com a VWAR; marcar resultado e anexar `LoopBLE.getDiagnostics()`)

| # | Passo | Resultado esperado | Registrar |
|---|---|---|---|
| 1 | Conectar (nome `SOOP EECB`), listar serviço e características, assinar notificações em `be940001` e `be940003` | Descoberta completa, sem erro | ☐ Android/Chrome ☐ iOS/Bluefy |
| 2 | Enviar bateria **confirmada** `02 1B 06 00 9C 70` e a **legada** `02 00 08 00 47 43 6F EC`; copiar o hex das respostas | Descobrir qual responde e com qual formato; então alinhar o parser e remover o outro | hex enviado/recebido |
| 3 | Intervalo 1, 2 e 10 min: enviar, esperar `01 0C 07 00 00 FF 71` em ≤ 8 s; coletar 30 min de leituras e medir o intervalo real entre `timestamp` | ACK + cadência real = 1 / 2 / 10 min | cadência medida |
| 4 | Sem resposta: afastar a pulseira durante o comando | UI mostra erro, fila volta a `idle`, nada é gravado como confirmado | `queueState` |
| 5 | Histórico saúde + sono, duas vezes seguidas, com reconexão entre elas | Sem registros duplicados em `loop_health_records`/`loop_sleep_blocks` | contagens |
| 6 | Iniciar e finalizar atividade (cada modalidade usada) | `startConfirmedAt` preenchido só com confirmação real; sessão persiste após recarregar | estado da sessão |
| 7 | Desconectar/reconectar durante a atividade | Estado "interrompida", dados preservados | estado |
| 8 | Repetir 1–5 no iOS (Bluefy) | Mesmo comportamento | ☐ |

Enquanto esses passos não forem preenchidos, **nenhuma funcionalidade BLE deve ser considerada validada no hardware** por este repositório.
