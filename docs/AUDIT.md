# Auditoria técnica — Performance / Loop

Relatório honesto do estado do projeto após esta rodada. Documentos complementares: [`ALGORITHMS.md`](ALGORITHMS.md), [`BLE_HARDWARE_VALIDATION.md`](BLE_HARDWARE_VALIDATION.md), [`SECURITY.md`](SECURITY.md), [`UI_INVENTORY.md`](UI_INVENTORY.md).

> O workspace desta auditoria **não é um repositório Git** (sem `.git`): não foi possível criar branch nem commits. Todas as alterações estão em arquivos, não versionadas.

## Resultados reais da última execução (`npm run ci` + extras)

| Verificação | Resultado |
|---|---|
| `npm run check:core` (bundle inline = compilação de `src/lib`) | OK (10 scripts inline válidos) |
| `npm run typecheck` (`src` **e** testes TS) | OK, 0 erros |
| `npm test` — Node (`tests/*.test.mjs`) | **90 testes, 90 aprovados, 0 reprovados** |
| `npm test` — TypeScript (`tests/*.test.ts`) | **120 testes, 120 aprovados, 0 reprovados** |
| `npm run build` | OK — `dist/index.html` 935,52 kB (gzip 241,35 kB) |
| `npm run test:coverage` (linhas, módulos `src/lib`) | `protocol.ts` 100 % · `recovery.ts` 92,4 % · `sleep.ts` 91,4 % · `validation.ts` 91,2 % |
| `npm run audit:deps` | 0 vulnerabilidades (high+, produção) |
| Teste de carga do artefato | `vite preview` → `GET /` HTTP 200; 11/11 scripts inline de `dist` com sintaxe válida; ordem de carga verificada por teste |
| Isolamento RLS em Postgres real | **NÃO executado** (sem Postgres no ambiente) |
| Testes no hardware VWAR / iOS | **NÃO executados** |
| Testes de interface / ponta a ponta no navegador | **NÃO existem** |

A cobertura mede só os módulos TypeScript; os módulos inline de `index.html` (Esforço, Strain, esportivo, PerfData, dashboard) são exercitados por testes que executam o código de produção em `vm`, mas sem métrica de cobertura. Cobertura não é usada como prova de qualidade.

## Arquitetura e fonte única da verdade

| Peça | Antes | Agora |
|---|---|---|
| Sono, Recuperação | Cópia inline em `index.html` ≠ módulos TS testados; gerada por script com **números de linha fixos** (que já derrubou o site) | `src/lib/*.ts` → `scripts/sync-core-inline.mjs` (esbuild, determinístico, valida a sintaxe de todos os `<script>`) → `<script id="performance-core-module">`. `prebuild` e CI falham se estiver desatualizado. Teste de **paridade** executa o bundle de produção e o compara com a fonte em ~850 entradas. |
| CRC, framing, ACK, comandos de intervalo | Duplicados em `index.html` + waiter de ACK paralelo | **Uma** implementação (`protocol.ts`), consumida via `window.LoopBLEProtocol`; teste proíbe cópias fora do bundle. |
| Fila de comandos | Testada em TS, **não usada** em produção; continha bug de travamento | Máquina de estados corrigida e **usada** pelo comando de intervalo em produção. |
| Script frágil `replace-modules.mjs` | Presente | **Removido.** |
| Esforço/Strain, esportivo, PerfData, dashboard | Inline (≈ 9,5 mil linhas, sem tipos) | Inalterados em estrutura: implementação única, mas **não modularizada nem tipada** (limitação). |

## Inventário de funcionalidades

Inventário estático completo dos 90 elementos interativos em [`UI_INVENTORY.md`](UI_INVENTORY.md) (análise estática: não prova comportamento; elementos criados dinamicamente exigem revisão manual).

| Recurso | Arquivo | Estado |
|---|---|---|
| CRC / framing / parser incremental BLE | `protocol.ts` | **FUNCIONAL E TESTADO** (simulado). Em produção só valida pacotes do canal de comando; histórico e esportivo seguem no caminho legado. |
| Fila de comandos BLE (ACK, timeout, desconexão, cancelamento) | `protocol.ts` | **FUNCIONAL E TESTADO** (simulado, 18 cenários + estresse determinístico) |
| Intervalo de medição 1/2/10 min (Modo Sono/Dia) | `index.html` (LoopBLE) | **IMPLEMENTADO, MAS NÃO VALIDADO** no hardware nesta auditoria (12 testes simulados passam; comandos informados como confirmados) |
| Sincronização de histórico saúde/sono | `index.html` (LoopBLE) | **PARCIALMENTE FUNCIONAL**: 10 testes simulados passam, mas fora da fila/parser oficiais |
| Bateria | `index.html` (LoopBLE) | **IMPLEMENTADO, MAS NÃO VALIDADO** — comando legado diverge do confirmado (ver BLE doc) |
| Atividade esportiva (iniciar, monitorar, finalizar, recuperar sessão) | `index.html` (LoopSport) | **IMPLEMENTADO, MAS NÃO VALIDADO** — já distingue solicitado × confirmado (`iniciando`, `sem_confirmacao`, `startConfirmedAt`), mas **sem testes automatizados** |
| Pausar / Continuar atividade | `index.html` | **NÃO IMPLEMENTADO** — desativados, sem handler, aviso visível; teste impede ligar comando inventado |
| Pontuação de Sono | `sleep.ts` | **FUNCIONAL E TESTADO** |
| Recuperação | `recovery.ts` | **FUNCIONAL E TESTADO** |
| Esforço do Dia (0–21), TRIMP, carga manual/RPE | `index.html` | **FUNCIONAL E TESTADO** (48 testes, código de produção). Modelo proprietário, K **não calibrado** |
| Qualidade dos parâmetros do Esforço (medida/estimada/padrão/ausente) | `index.html` | **FUNCIONAL E TESTADO** (novo) |
| Persistência local por conta, fila de pendências, sync Supabase | `index.html` (PerfData) | **IMPLEMENTADO, MAS NÃO VALIDADO** (boot testado; conflitos, offline e troca de conta **sem testes**) |
| Editor "Personalizar" da dashboard | `App.tsx`, `index.html` | **IMPLEMENTADO, MAS NÃO VALIDADO** (sem teste de UI) |
| Gráficos e demais cartões da dashboard | `index.html` | **NÃO AUDITADO item a item** — origem de cada gráfico não foi rastreada nesta rodada |
| RLS / isolamento por conta | `schema.sql` | **IMPLEMENTADO, MAS NÃO VALIDADO** (estático aprovado; isolamento real preparado, não executado) |
| Exportação de dados, relatórios, alertas configuráveis | — | **NÃO IMPLEMENTADO** (não existem; nada foi inventado) |
| Sprints, acelerações, saltos, impactos, mudanças de direção | — | **NÃO IMPLEMENTADO** — o hardware atual não os fornece; não são inferidos da FC |
| Carga muscular manual (séries × reps × carga, sRPE) | `index.html` | **FUNCIONAL E TESTADO**, reportada **separada** do Esforço |

## Bugs encontrados

| # | Onde | Causa | Impacto | Correção | Teste de regressão |
|---|---|---|---|---|---|
| 1 | `protocol.ts` `CommandQueue.tick` | `busy` ativo quando o ACK chega antes de o `write()` resolver; re‑`tick` retorna; `!next.timer` nunca dispara | **Fila parava para sempre** (reproduzido: só o comando 1 saía) | Máquina de estados; progressão apenas por `settle()` | `REGRESSÃO do travamento…` |
| 2 | script de substituição de módulos | Âncora errada + números de linha fixos | **Site não carregava** (PerfData e `</script>` apagados; TS cru em JS) | Geração por esbuild + validação; script removido | `index-html-integrity` (balanceamento, sintaxe, ordem de carga, núcleo sincronizado) |
| 3 | `recovery.ts` `baselineRecords` | Incluía registros do mesmo dia, duplicatas e datas inválidas; "suficiente" contava registros, não valores válidos | Base contaminada / nota com base inexistente | Elegibilidade estrita + suficiência por componente | 9 testes `linha de base elegível…` |
| 4 | `sleep.ts` | Normalizava pesos (nota com 3–4 pilares) e assumia 8 h sem meta | Nota parcial parecia completa e alimentava a Recuperação | Nota só com 5 pilares; estimativa parcial separada; `goalSource` | `pontuação parcial nunca parece completa`, `meta de sono` |
| 5 | `protocol.ts` `FrameParser` | Lista de bytes iniciais **presumida** (`0x01–0x07`) | Pacotes válidos com outro primeiro byte seriam descartados | Ressincronização só por LEN + CRC | `aceita pacote cujo primeiro byte não está em nenhuma lista presumida` |
| 6 | `index.html` BLE | CRC/`isValidFrame`/ACK duplicados e waiter paralelo | Divergência possível, código não testado em produção | Consumo de `LoopBLEProtocol` | `fonte única da verdade…` |
| 7 | `LoopStrain` | FCR **estimada** (percentil 5) e FC máx. padrão entravam sem sinalização | Estimativa apresentada como medida | `record.qualidade` + rótulo "provisório" + motivos na UI | 6 testes de qualidade |
| 8 | Rótulo do Esforço | "Edwards … AU" para cálculo por reserva de FC | Nomenclatura incorreta | "Edwards adaptado (zonas por reserva)" | `Interface do Esforço…` |
| 9 | `selfTest` de Recuperação/Sono | Verificações com `\|\| true` e valores esperados errados | Autotestes que **sempre passavam** | Removidos; valores fixos verificados | `selfTest embutido`, paridade |
| 10 | `schema.sql` | `anon` sem revogação em `profiles`/`metrics`; sem política de exclusão no histórico Loop | Defesa em profundidade ausente; sem direito de exclusão | Endurecimento não destrutivo | `schema-rls.test.mjs` |
| 11 | Testes `interval-mode` | Procuravam bytes literais no texto do módulo | Teste frágil / fraco | Executa o bundle real e compara os bytes | `os dois comandos 0x010C…` |

## Pendências

**Bloqueadores para "padrão‑ouro"**
1. Validar BLE na VWAR real (e iOS) — roteiro em `BLE_HARDWARE_VALIDATION.md`; resolver a divergência do comando de bateria.
2. Executar `supabase/tests/rls_isolation.sql` em Postgres real (CI já tem o job; promover a obrigatório após o 1º verde).
3. Testes de interface/ponta a ponta no navegador (nenhum existe) — incluindo fluxo de atividade, recarga, persistência e dashboard.

**Alta prioridade**
4. Testes automatizados do fluxo esportivo (`LoopSport`): início sem pulseira, desconexão, dados duplicados/atrasados, fechar e reabrir.
5. Migrar a sincronização de histórico e o fluxo esportivo para o `FrameParser`/fila oficiais (requer evidência de hardware sobre o campo de tamanho do cabeçalho `05 18`).
6. Empacotar `supabase-js`/Tailwind via Vite (SRI/CSP); revisar `innerHTML` do cartão "Horas vs. necessário".
7. Testes de persistência: conflitos, offline, troca de usuário, recuperação após falha de escrita.
8. Rastrear a origem de cada gráfico/indicador da dashboard.

**Melhorias futuras**
9. Modularizar/tipar Esforço, Strain e esportivo (hoje inline, sem tipos). 10. Exportação de dados e exclusão pela interface. 11. Calibração de K e da FC máxima com dados reais; ACWR/monotonia só com ressalvas (não são previsores de lesão). 12. Estado de conexão BLE como máquina de estados formal. 13. Remover o barril não usado `src/lib/index.ts` e as funções de `validation.ts` ainda não consumidas pela produção.

## Limitações
* **Código:** parte da lógica segue inline e sem tipos; apenas o comando de intervalo usa a fila oficial; ACK tardio indistinguível após a pausa de 1,5 s.
* **Hardware:** nenhuma afirmação sobre a VWAR é validada; sem sensores de movimento não existem métricas neuromusculares.
* **Validação externa:** escores de sono, recuperação e esforço são modelos próprios sem validação científica; K e FC máxima padrão (197 bpm) são provisórios.

## Veredito

**PARCIALMENTE APROVADO.**

O que está comprovado por execução: o protocolo e a fila BLE (simulados) estão corretos e agora **são o código executado em produção** para CRC/ACK/intervalo; Sono, Recuperação e a qualidade do Esforço tratam ausência, parcialidade e estimativa de forma explícita; o bundle publicado é reproduzível e idêntico à fonte testada; o esquema de segurança tem as proteções declaradas; pipeline, typecheck, 210 testes e build passam. O que **impede** classificação superior: nada foi validado no hardware, o isolamento RLS não foi executado em banco real, não há testes de interface/E2E, o fluxo esportivo e a persistência/offline não têm testes, e parte relevante da lógica continua inline.
