import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function carregarModulo() {
  const core = (html.match(/<script id="performance-core-module">([\s\S]*?)<\/script>/) || [])[1];
  const rec = (html.match(/<script id="loop-recovery-detail">([\s\S]*?)<\/script>/) || [])[1];
  assert.ok(core, 'performance-core-module não encontrado');
  assert.ok(rec, 'loop-recovery-detail não encontrado');
  const win = {};
  const ctx = vm.createContext({ window: win, globalThis: win, console });
  vm.runInContext(core, ctx);
  vm.runInContext(rec, ctx);
  return { detail: win.LoopRecoveryDetail, PR: win.PerformanceRecovery, PS: win.PerformanceSleep };
}

test('HTML da página de detalhes de Recuperação: português, loopo.png, 7 dias, sem Respiratory Rate e com Tendências da Semana', () => {
  const start = html.indexOf('<div id="recovery-detail-page"');
  const end = html.indexOf('<!-- ============ PÁGINA: ESFORÇO DO DIA', start);
  assert.ok(start > 0 && end > start, '#recovery-detail-page não encontrado em index.html');
  const section = html.slice(start, end);

  assert.match(section, /src="\/images\/loopo\.png"/, 'logo dentro do anel deve ser /images/loopo.png');
  assert.match(section, /id="rdp-back"/, 'botão voltar');
  assert.match(section, /id="rdp-info-btn"/, 'botão (i) de informações');
  assert.match(section, /id="rdp-info-panel"/, 'painel informativo do botão (i)');
  assert.match(section, /id="rdp-score-ring"/, 'anel grande central');
  assert.match(section, />Recuperação</, 'legenda Recuperação dentro do anel');
  assert.match(section, /Variabilidade da FC/, 'linha VFC em português');
  assert.match(section, /FC de Repouso/, 'linha FCR em português');
  assert.match(section, /Desempenho do Sono/, 'linha Desempenho do Sono em português');
  assert.match(section, /vs\. últimos 7 dias/, 'legenda deve indicar últimos 7 dias');

  // Seção Tendências da Semana e os 4 gráficos solicitados
  assert.match(section, />Tendências da Semana</, 'título Tendências da Semana presente');
  assert.match(section, /id="rdp-trend-recovery"[\s\S]*?>Recuperação<[\s\S]*?id="rdp-chart-recovery"/, 'card e gráfico de Recuperação');
  assert.match(section, /id="rdp-trend-hrv"[\s\S]*?>Variabilidade da FC<[\s\S]*?id="rdp-chart-hrv"/, 'card e gráfico de Variabilidade da FC');
  assert.match(section, /id="rdp-trend-rhr"[\s\S]*?>FC de Repouso<[\s\S]*?id="rdp-chart-rhr"/, 'card e gráfico de FC de Repouso');
  assert.match(section, /id="rdp-trend-sleep"[\s\S]*?>Desempenho do sono<[\s\S]*?id="rdp-chart-sleep"/, 'card e gráfico de Desempenho do sono');

  assert.doesNotMatch(section, /30 dias<\/span>|last 30 days/i, 'legenda inferior não pode dizer 30 dias');
  assert.doesNotMatch(section, /respiratory|respirat[oó]ri/i, 'não deve exibir Respiratory Rate');
  assert.doesNotMatch(section, /WHOOP|RECOVERY|HEART RATE VARIABILITY|RESTING HEART RATE|SLEEP PERFORMANCE/);
});

test('Cenário da foto: 55% (amarelo), VFC 43 vs 46 (▼ laranja), FCR 59 vs 60 (▼ verde), Sono 92% vs 87% (▲ verde)', () => {
  const { detail } = carregarModulo();
  const base = new Date(2026, 4, 15, 12, 0, 0); // 15/05/2026
  const pad = (n) => String(n).padStart(2, '0');
  const key = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

  const metricas = [];
  for (let i = 1; i <= 7; i++) {
    const d = new Date(2026, 4, 15 - i, 12, 0, 0);
    metricas.push({
      id: 'd-' + i,
      recorded_on: key(d),
      recorded_at: d.toISOString(),
      hrv_ms: 46,
      rhr_bpm: 60,
      'sleep_%': 87,
    });
  }
  const dia8 = new Date(2026, 4, 7, 12, 0, 0);
  metricas.push({
    id: 'd-8',
    recorded_on: key(dia8),
    recorded_at: dia8.toISOString(),
    hrv_ms: 200,
    rhr_bpm: 35,
    'sleep_%': 10,
  });
  metricas.push({
    id: 'hoje',
    recorded_on: key(base),
    recorded_at: base.toISOString(),
    hrv_ms: 43,
    rhr_bpm: 59,
    'sleep_%': 92,
    recovery_pct: 55,
  });

  const r = detail.compute(base, { metricas, hoje: base, perfil: { sleep_goal: 8 }, noiteDoDia: () => null, bleHoje: null });
  assert.equal(r.rotuloDia, 'Hoje');
  assert.equal(r.score, 55);
  assert.equal(r.zoneKey, 'yellow');
  assert.equal(r.zone.color, '#ffde02');

  assert.equal(r.metrics.hrv.value, 43);
  assert.equal(r.metrics.hrv.avg, 46);
  assert.equal(r.metrics.hrv.daysInAvg, 7);
  assert.equal(r.metrics.hrv.direction, 'down');
  assert.equal(r.metrics.hrv.sentiment, 'warn');

  assert.equal(r.metrics.rhr.value, 59);
  assert.equal(r.metrics.rhr.avg, 60);
  assert.equal(r.metrics.rhr.direction, 'down');
  assert.equal(r.metrics.rhr.sentiment, 'good');

  assert.equal(r.metrics.sleep.value, 92);
  assert.equal(r.metrics.sleep.avg, 87);
  assert.equal(r.metrics.sleep.direction, 'up');
  assert.equal(r.metrics.sleep.sentiment, 'good');
});

test('Tendências da Semana: retorna exatamente 7 dias em ordem cronológica com siglas em português, zonas e resumos', () => {
  const { detail } = carregarModulo();
  // Quarta-feira 15/07/2026 → janela Qui 9, Sex 10, Sáb 11, Dom 12, Seg 13, Ter 14, Qua 15 (igual à foto!)
  const base = new Date(2026, 6, 15, 12, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const key = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

  const serieFoto = [
    { day: 9, rec: 77, hrv: 48, rhr: 58, sleep: 88 },
    { day: 10, rec: 79, hrv: 48, rhr: 57, sleep: 90 },
    { day: 11, rec: 56, hrv: 44, rhr: 61, sleep: 82 },
    { day: 12, rec: 61, hrv: 45, rhr: 60, sleep: 85 },
    { day: 13, rec: 72, hrv: 46, rhr: 59, sleep: 89 },
    { day: 14, rec: 63, hrv: 46, rhr: 60, sleep: 88 },
    { day: 15, rec: 55, hrv: 43, rhr: 59, sleep: 92 },
  ];
  const metricas = serieFoto.map((it) => {
    const d = new Date(2026, 6, it.day, 12, 0, 0);
    return {
      id: 'jul-' + it.day,
      recorded_on: key(d),
      recorded_at: d.toISOString(),
      recovery_pct: it.rec,
      hrv_ms: it.hrv,
      rhr_bpm: it.rhr,
      'sleep_%': it.sleep,
    };
  });

  const r = detail.compute(base, { metricas, hoje: base, perfil: { sleep_goal: 8 }, noiteDoDia: () => null, bleHoje: null });
  assert.equal(r.trends.days.length, 7);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.weekday), ['Qui', 'Sex', 'Sáb', 'Dom', 'Seg', 'Ter', 'Qua']);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.dayNumber), [9, 10, 11, 12, 13, 14, 15]);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.recovery), [77, 79, 56, 61, 72, 63, 55]);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.zoneKey), ['green', 'green', 'yellow', 'yellow', 'green', 'yellow', 'yellow']);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.hrv), [48, 48, 44, 45, 46, 46, 43]);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.rhr), [58, 57, 61, 60, 59, 60, 59]);
  assert.deepEqual(Array.from(r.trends.days, (x) => x.sleep), [88, 90, 82, 85, 89, 88, 92]);

  // Apenas o dia selecionado (Qua 15) vem marcado com isSelected = true
  assert.deepEqual(Array.from(r.trends.days, (x) => x.isSelected), [false, false, false, false, false, false, true]);

  // Ao selecionar Sáb 11 mantendo janelaBase em Qua 15, a janela de 7 dias permanece 9..15 e o destaque muda para índice 2
  const sab11 = new Date(2026, 6, 11, 12, 0, 0);
  const rSab = detail.compute(sab11, { metricas, hoje: base, janelaBase: base, perfil: { sleep_goal: 8 }, noiteDoDia: () => null, bleHoje: null });
  assert.equal(rSab.score, 56);
  assert.deepEqual(Array.from(rSab.trends.days, (x) => x.dayNumber), [9, 10, 11, 12, 13, 14, 15]);
  assert.deepEqual(Array.from(rSab.trends.days, (x) => x.isSelected), [false, false, true, false, false, false, false]);

  // Resumos estatísticos da semana
  assert.equal(r.trends.summary.recovery.count, 7);
  assert.equal(r.trends.summary.recovery.min, 55);
  assert.equal(r.trends.summary.recovery.max, 79);
  assert.equal(r.trends.summary.hrv.min, 43);
  assert.equal(r.trends.summary.hrv.max, 48);
  assert.equal(r.trends.summary.sleep.min, 82);
  assert.equal(r.trends.summary.sleep.max, 92);
});

test('Setas: FCR acima da média é laranja (▲ warn), valores iguais não mostram seta, HRV=0 é descartado', () => {
  const { detail } = carregarModulo();
  const base = new Date(2026, 4, 15, 12, 0, 0);
  const ontem = new Date(2026, 4, 14, 12, 0, 0);
  const metricas = [
    { id: 'd1', recorded_on: '2026-05-14', recorded_at: ontem.toISOString(), hrv_ms: 50, rhr_bpm: 55, 'sleep_%': 80 },
    { id: 'd0', recorded_on: '2026-05-15', recorded_at: base.toISOString(), hrv_ms: 0, rhr_bpm: 62, 'sleep_%': 80, recovery_pct: 28 },
  ];
  const r = detail.compute(base, { metricas, hoje: base, perfil: { sleep_goal: 8 }, noiteDoDia: () => null, bleHoje: null });
  assert.equal(r.score, 28);
  assert.equal(r.zoneKey, 'red');
  assert.equal(r.metrics.hrv.value, null, 'HRV=0 não é válido');
  assert.equal(r.metrics.hrv.direction, null);
  assert.equal(r.metrics.rhr.direction, 'up');
  assert.equal(r.metrics.rhr.sentiment, 'warn', 'FCR maior que a média é desfavorável (laranja)');
  assert.equal(r.metrics.sleep.direction, null, '80% vs 80% não exibe seta');
});

test('Dia anterior selecionado mostra dd/mm no título e legenda, e sem dados retorna score null', () => {
  const { detail } = carregarModulo();
  const hoje = new Date(2026, 4, 15, 12, 0, 0);
  const diaAnterior = new Date(2026, 4, 10, 12, 0, 0);
  const r = detail.compute(diaAnterior, { metricas: [], hoje, perfil: {}, noiteDoDia: () => null, bleHoje: null });
  assert.equal(r.ehHoje, false);
  assert.equal(r.rotuloDia, '10/05');
  assert.equal(r.score, null);
  assert.equal(r.zoneKey, null);
  assert.equal(r.metrics.hrv.value, null);
  assert.equal(r.metrics.rhr.value, null);
  assert.equal(r.metrics.sleep.value, null);
  assert.equal(r.trends.summary.recovery.count, 0);
});
