# Inventário estático de elementos interativos

Gerado por `node scripts/audit-interactive.mjs --write`. **Análise estática: não prova comportamento.** Elementos criados em tempo de execução e delegação de eventos exigem revisão manual (ver `docs/AUDIT.md`).

| Situação estática | Quantidade |
|---|---:|
| LIGADO (id referenciado em script) | 76 |
| LINK/NAVEGAÇÃO | 10 |
| LIGADO (data-atributo usado em script) | 5 |
| NATIVO (submit de formulário) | 3 |
| DESATIVADO (sem implementação; aviso visível) | 2 |
| NATIVO (details/summary) | 1 |
| **Total de elementos** | **97** |

## Elementos sem ligação estática (para revisão)

Nenhum.
