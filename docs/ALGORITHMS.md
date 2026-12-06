# Algoritmos — fórmulas, versões e limites

Todos os escores abaixo são **modelos próprios e heurísticos**. Não são medições clínicas, não foram validados contra padrão‑ouro e **não equivalem** a nenhum produto de terceiros. Os testes automatizados usam dados **sintéticos** e provam o comportamento do software, não a precisão fisiológica.

## Sono — `sleep@2` (`src/lib/sleep.ts`)

```
duração      = min(horas / meta, 1) × 40
profundo     = min((profundo / horas) / 0,22, 1) × 25      (0,22 = referência heurística)
estabilidade = max(15 − 3 × despertares, 0)                 (peso 15)
cardíaco     = 10 se (FC do sono − FCR) ≤ 2 · 7 se ≤ 5 · 4 se ≤ 10 · 1 se maior   (peso 10)
oxigênio     = 10 se SpO₂ ≥ 95 · 6 se ≥ 92 · 2 se menor                            (peso 10)
nota         = round(soma)  — somente com os 5 pilares válidos e meta configurada
```
Idêntica à v1 quando os dados são completos (histórico salvo permanece comparável). Mudanças da v2:

* **Sem normalização de pesos para gerar a nota.** Pilares ausentes ⇒ `score = null`. Com ≥ 3 pilares expõe‑se `partialEstimate` (normalizada, *não salva*, *não usada na Recuperação*) e a razão lista o que falta.
* **Sem meta individual ⇒ nota indisponível.** A interface pode passar a referência de 8 h explicitamente (`goalSource: 'default'`); o resultado a identifica ("Meta padrão de 8 h").
* Valor **fornecido e inválido** (FC 0 bpm, profundo > total, SpO₂ > 100, despertares fracionários…) ⇒ nota indisponível (`suspicious`). Valor **ausente** nunca vira zero.
* Faixas: horas 0–24 (>0); FC do sono 30–250; FCR 30–120; SpO₂ 70–100; despertares inteiros 0–100.
* Ausência de registro nunca é interpretada como tempo acordado.

## Recuperação — `recovery@2` (`src/lib/recovery.ts`)

* Entradas: **RMSSD** (`hrv_ms`, ms), FCR (`rhr_bpm`), nota de sono salva (`sleep_%`).
* Validação: RMSSD 0 < x ≤ 500; < 5 ms rejeitado; > 250 ms aceito **com ressalva** (`suspicious`). FCR 30–120.
* **Linha de base elegível**: somente registros anteriores ao instante avaliado, **nunca do mesmo dia civil local**, sem duplicatas (mesmo `id` ou mesmo instante) e com data válida; descartes são contados e explicados em `reason`.
* Janela: 30 dias; usa a janela se houver ≥ 5 registros nela; senão todo o histórico anterior, se houver ≥ 3. A **suficiência é por componente**, contando apenas valores *válidos* de VFC/FCR (registros numerosos com VFC inválida não criam base).
* `z = (valor − média) / max(dp, piso)`; piso do desvio‑padrão: 3,0 ms (VFC) e 1,0 bpm (FCR). Escore do componente = `clamp(80 + 15 × z_favorável, 0, 100)` (VFC maior é melhor; FCR menor é melhor); sono entra como a própria nota.
* Pesos: VFC 0,50 · FCR 0,25 · Sono 0,25. Média ponderada arredondada.
* **Sem base ⇒ `score = null`** (nunca 80 "neutro"). Sono sozinho não sustenta a nota. `confidence` (soma dos pesos usados) e `provisional/sufficient` são separados da pontuação. Zonas: verde ≥ 67, amarelo 34–66, vermelho ≤ 33.
* Não é diagnóstico nem determinação de prontidão.

## Esforço e carga (`index.html`: `LoopEffort`, `LoopStrain`)

**Carga cardiovascular diária (TRIMP de Banister, por reserva de FC)**
```
HRR       = (FC − FCR) / (FCmáx − FCR)          (limitado a 0–1)
TRIMP/min = HRR × A × e^(B × HRR)               M: A=0,64 B=1,92 · F: A=0,86 B=1,67
carga     = Σ minutos × TRIMP/min               apenas com HRR ≥ 0,50 (abaixo da Zona 1 contribui 0)
```
Zonas por reserva: 50/60/70/80/90 %. A soma `edwards` do registro (minutos × número da zona, zonas por reserva) é uma **adaptação estilo Edwards, não o Edwards clássico** (que usa zonas de % da FCmáx). Cada instante é integrado **uma única vez** (união de pulseira e atividades; manual só preenche o que a pulseira não observou).

**Pontuação proprietária 0–21:** `21 × (1 − e^(−carga / K))`, com `K` de referência = TRIMP de 60 min a 85 % da reserva (≈ 166,9 para coeficientes masculinos), que faz 60 min na Zona 4 ≈ 13,3. **K não está calibrado** (`calibrado: false`); a nota da tela pede revisão após 2–4 semanas de dados reais. Não é equivalente matemático a nenhum outro produto.

**Qualidade dos parâmetros (`record.qualidade`)** — nada entra silenciosamente:

| Campo | Valores |
|---|---|
| `fcRepouso` | `medida` (métrica do dia / noite) · `medida_noite_anterior` · **`estimada`** (percentil 5 das leituras do dia) · `ausente` (pontuação `null`) |
| `fcMaxima` | `individual` · **`padrao_provisorio`** (197 bpm até haver medição individual) |
| `escalaK` | `definida_pelo_usuario` · `referencia_nao_calibrada` |
| `provisorio` / `motivosProvisorio` | exibidos no anel ("provisório"), no detalhe e no `aria-label` |

**Carga percebida (RPE, CR10) — `LoopEffort`**: `I = w·Cn + (1−w)·RPE/10`, `L = T·I`, nota `21 × (1 − e^(−L/K))` (K de esforço = 60). Modos: `hibrido` (cobertura de FC ≥ mínimo e RPE), `estimativa_rpe` (cobertura insuficiente: `L = duração × RPE/10`, marcado incompleto), `pendente_rpe`, `sem_dados`. Atividade manual entra na carga diária convertida por `TRIMP_eq = L × K_dia / K_esforço` (preserva a pontuação, **não** a grandeza física), só nos minutos não observados pela pulseira e só com RPE.

**Carga neuromuscular:** *não há sensores no hardware atual*. Sprints, acelerações, saltos, impactos e mudanças de direção **não são medidos nem inferidos** da FC. O app reporta apenas volume manual de força (séries × repetições × carga) e sRPE (RPE × minutos), **separados** do Esforço.

## Versionamento
`sleep@2`, `recovery@2`, `loop-ble@3`, `loop-strain@2`, `loop-esforco@1`. Mudança de fórmula ⇒ nova versão; o núcleo inline é gerado por `npm run sync:core` e o `prebuild` falha se estiver desatualizado.
