# Segurança — auditoria do banco, sessão e frontend

## Tabelas e políticas auditadas (`public/schema.sql`)

| Tabela | RLS | SELECT | INSERT | UPDATE | DELETE | `anon` |
|---|---|---|---|---|---|---|
| `profiles` | sim | próprio (`auth.uid() = id`) | próprio, `with check` | próprio, `using` + `with check` | — (remoção em cascata com a conta) | revogado |
| `metrics` | sim | próprio (`user_id`) | `with check` | `using` + `with check` | próprio | revogado |
| `loop_health_records` | sim | próprio | `with check` | `using` + `with check` | próprio (**novo**) | revogado |
| `loop_sleep_blocks` | sim | próprio | `with check` | `using` + `with check` | próprio (**novo**) | revogado |

Todas as políticas são `to authenticated` e usam `(select auth.uid())`. Chaves primárias do histórico da pulseira — `(user_id, timestamp)` e `(user_id, inicio)` — tornam a gravação **idempotente**; o app usa `upsert … ignoreDuplicates` nas mesmas chaves. Restrições `check` limitam faixas fisiológicas; todas as FKs são `on delete cascade` (exclusão da conta apaga os dados).

### Endurecimento aplicado (não destrutivo, reexecutável)
1. `revoke all … from anon` em `profiles` e `metrics` (as tabelas do Loop já tinham).
2. Políticas/`grant delete` para o dono apagar o próprio histórico da pulseira.
Reversão documentada no próprio `schema.sql`.

## Verificações

| Verificação | Onde | Situação |
|---|---|---|
| RLS ligado, políticas `to authenticated`, filtro de dono, `with check`, sem `using (true)`, sem grants a `anon`/`public` | `tests/schema-rls.test.mjs` (11 testes) | **Executada e aprovada** — *análise estática do SQL* |
| Frontend sem `service_role`, sem JWT embutido, só chave publicável; toda escrita/exclusão filtra também por dono; cache local por usuário e reset na troca de conta | idem | **Executada e aprovada** (estática) |
| **Isolamento real entre contas (leitura/escrita/exclusão/inserção em nome de outro, `anon`)** | `supabase/tests/rls_isolation.sql` + job `rls-isolation` do CI (Postgres 15 + `auth_stub.sql`) | **Preparada, NÃO executada** (sem Postgres no ambiente da auditoria). O job é informativo (`continue-on-error`) até a primeira execução verde. |
| Dependências de produção | `npm run audit:deps` | **0 vulnerabilidades** (high+) na execução registrada |

> A existência de RLS **não** é tratada como prova de segurança: o teste de autorização negativa acima precisa rodar em um Postgres real antes de se declarar o isolamento comprovado.

## Riscos residuais (não resolvidos)

| Risco | Gravidade | Detalhe / próximo passo |
|---|---|---|
| Bibliotecas de CDN **flutuantes e sem SRI** (`supabase-js@2`, `@tailwindcss/browser@4`) | Alta | Uma versão comprometida seria executada com acesso à sessão. Tentativa de fixar versão + SRI **não foi possível** sem alterar bytes (o jsDelivr minifica o URL padrão e desaconselha SRI nele). Solução recomendada: empacotar `supabase-js` e Tailwind via Vite (dependências npm) — mudança maior, pendente. |
| Sem Content‑Security‑Policy | Média | O app depende de scripts inline; uma CSP útil exige migrar os módulos inline (ver Arquitetura em `AUDIT.md`). |
| Sessão do Supabase em `localStorage` (padrão do `supabase-js`) | Média | Um XSS exporia o token. Mitigação depende de CSP/saneamento. |
| `innerHTML` com concatenação (3 pontos dinâmicos) | Média | `mountAuth` e a lista de pré‑requisitos usam apenas texto constante; o cartão "Horas vs. necessário" monta marcação com valores calculados e **não foi revisado integralmente**. |
| Validação de entrada somente no cliente + `check` do banco | Média | Não há funções de borda; as restrições SQL cobrem faixas, não coerência entre campos. |
| Registros brutos da pulseira aceitam `fc = 0` | Baixa | Preservados para auditoria; descartados nos cálculos (FC 0 é "sem sinal"). |

## Logs
`LoopBLE.getDiagnostics()` registra apenas códigos e contagens (sem bytes de payload fisiológico). O app ainda imprime no console o hex da resposta de bateria (`[LoopBLE] Resposta de bateria`), que não contém dados pessoais.
