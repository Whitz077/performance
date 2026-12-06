/* Testes do Esforço do Dia (Loop Strain).
   Executar:  node --test tests/loop-strain.test.mjs
   Os módulos são lidos direto de index.html (o app é um único arquivo) e
   executados em um contexto sem DOM, com localStorage simulado. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function modulo(id) {
  const m = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'));
  assert.ok(m, 'script#' + id + ' não encontrado em index.html');
  return m[1];
}
const inicioEsforco = html.indexOf('window.LoopEffort = (function () {');
assert.ok(inicioEsforco > 0, 'LoopEffort não encontrado em index.html');
const fimEsforco = html.indexOf('\n    })();', inicioEsforco);
assert.ok(fimEsforco > inicioEsforco, 'fim do LoopEffort não encontrado');
const esforco = html.slice(inicioEsforco, fimEsforco + '\n    })();'.length);

function criarArmazenamento() {
  const dados = new Map();
  return {
    getItem: (k) => (dados.has(k) ? dados.get(k) : null),
    setItem: (k, v) => { dados.set(k, String(v)); },
    removeItem: (k) => { dados.delete(k); }
  };
}

function carregar() {
  const armazenamento = criarArmazenamento();
  const ouvintes = {};
  const window = {
    addEventListener(nome, fn) { (ouvintes[nome] ||= []).push(fn); },
    dispatchEvent(evento) { (ouvintes[evento.type] || []).forEach((fn) => fn(evento)); return true; }
  };
  const contexto = vm.createContext({
    window, localStorage: armazenamento, console,
    Event: class Event { constructor(type) { this.type = type; } }
  });
  vm.runInContext(esforco, contexto);
  vm.runInContext(modulo('loop-strain-module'), contexto);
  return { S: window.LoopStrain, E: window.LoopEffort, window, armazenamento, ouvintes };
}

const T0 = new Date(2026, 3, 15).getTime();           // 15/04/2026 00:00 no fuso local
const FIM_DO_DIA = T0 + 24 * 3600000;
const DIA = new Date(T0).getFullYear() + '-04-15';
function medicoes(inicioMin, n, fc) {
  const saida = [];
  for (let i = 0; i < n; i++) saida.push({ timestamp: T0 + (inicioMin + i) * 60000, fc });
  return saida;
}
function fontes(extra) {
  return Object.assign({ saude: [], sessoes: [], atividades: [], noites: [], metricas: [{ recorded_on: DIA, rhr_bpm: 45 }] }, extra);
}

test('LoopEffort e LoopStrain carregam sem DOM e expõem a API necessária', () => {
  const { S, E } = carregar();
  assert.equal(typeof E.analyze, 'function', 'o Esforço por atividade continua disponível (paralelo)');
  assert.equal(S.VERSION, 'loop-strain@2');
  assert.equal(S.MAX_SCORE, 21);
  ['computeDay', 'refresh', 'getDay', 'listDays', 'reprocessarHistorico', 'getParams', 'setParams', 'selfTest', 'cargaMuscular'].forEach((nome) => {
    assert.equal(typeof S[nome], 'function', nome);
  });
});

test('Cenários do cálculo (LoopStrain.selfTest)', async (t) => {
  const { S } = carregar();
  const resultados = S.selfTest();
  assert.ok(resultados.length >= 20, 'a bateria deve cobrir todos os cenários pedidos');
  for (const r of resultados) await t.test(r.test, () => assert.equal(r.passed, true, r.test));
});

test('Persistência: grava pontuação, carga, zonas, amostras, atividades, parâmetros e versão', () => {
  const { S, armazenamento } = carregar();
  S.setParams({ fcMaxima: 195 });                       // reserva = 195 − 45 = 150 bpm → 165 bpm = 80% (Zona 4)
  const sessao = { id: 'a', sportLabel: 'Futebol', inicio: T0 + 600 * 60000, fim: T0 + 660 * 60000, hr: [] };
  for (let s = 0; s < 3600000; s += 5000) sessao.hr.push([T0 + 600 * 60000 + s, 165]);   // 1 leitura a cada 5 s por 60 min
  const rec = S.refresh(DIA, { sources: fontes({ sessoes: [sessao], saude: medicoes(0, 1440, 95) }), now: FIM_DO_DIA });
  const salvos = JSON.parse(armazenamento.getItem('loop_strain_days_v1'));
  assert.equal(salvos[DIA].pontuacao, rec.pontuacao);
  for (const campo of ['pontuacao', 'cargaTrimp', 'zonasMin', 'amostras', 'atividades', 'parametros', 'versao', 'curva', 'cobertura']) {
    assert.ok(salvos[DIA][campo] !== undefined, 'campo ausente no registro: ' + campo);
  }
  assert.equal(salvos[DIA].versao, S.VERSION);
  assert.ok(rec.pontuacao > 0 && rec.pontuacao <= 21);
  assert.equal(rec.atividades.length, 1);
  assert.equal(rec.atividades[0].membros[0].nome, 'Futebol');
  assert.ok(Math.abs(rec.zonasMin.z4 - 60) < 0.05, '60 minutos em Zona 4');
  assert.equal(S.getDay(DIA).dia, DIA);
  assert.equal(S.listDays().join(','), DIA);
  assert.equal(salvos[DIA].calibrado, false, 'a escala nasce marcada como não calibrada');
});

test('Reprocessar usa os parâmetros novos e não altera os dados originais', () => {
  const { S, armazenamento } = carregar();
  const fontesOriginais = fontes({ saude: medicoes(600, 60, 150) });
  const antes = JSON.stringify(fontesOriginais);
  S.refresh(DIA, { sources: fontesOriginais, now: FIM_DO_DIA });
  const masculino = S.getDay(DIA).pontuacao;
  const parametros = S.setParams({ coeficientes: 'F', fcMaxima: 190 });
  assert.equal(parametros.coeficientes, 'F');
  assert.equal(parametros.fcMaxima, 190);
  assert.equal(parametros.fcMaximaFonte, 'usuario');
  assert.equal(S.reprocessarHistorico({ sources: fontesOriginais, now: FIM_DO_DIA + 86400000 }), 1);
  const feminino = S.getDay(DIA);
  assert.ok(feminino.pontuacao > 0);
  assert.ok(feminino.parametros.A === 0.86 && feminino.parametros.B === 1.67 && feminino.parametros.fcMaxima === 190);
  assert.notEqual(feminino.pontuacao, masculino, 'o histórico recalculado reflete os parâmetros novos');
  assert.equal(JSON.stringify(fontesOriginais), antes, 'medições e sessões originais intactas');
  assert.ok(armazenamento.getItem('loop_strain_params_v1'), 'parâmetros individuais persistidos');
});

test('Parâmetros inválidos são limitados aos intervalos permitidos', () => {
  const { S } = carregar();
  const p = S.setParams({ fcMaxima: 500, K: -3, coeficientes: 'X' });
  assert.equal(p.fcMaxima, 250);
  assert.equal(p.K, 20);
  assert.equal(p.coeficientes, 'M');
  const vazio = S.setParams({ fcMaxima: null, K: null });
  assert.equal(vazio.fcMaxima, S.FC_MAX_PADRAO);
  assert.equal(vazio.fcMaximaFonte, 'padrao');
  assert.equal(vazio.KFonte, 'referencia');
});

test('Dias sem nenhum dado não são gravados', () => {
  const { S, armazenamento } = carregar();
  const rec = S.refresh(DIA, { sources: fontes({}), now: FIM_DO_DIA });
  assert.equal(rec.pontuacao, null);
  assert.equal(armazenamento.getItem('loop_strain_days_v1'), null);
  assert.equal(S.reprocessarHistorico({ sources: fontes({}), now: FIM_DO_DIA }), 0);
});

test('Atividades de recuperação não entram como esforço', () => {
  const { S, window } = carregar();
  window.LoopActivities = { list: () => [], info: (tipo) => ({ massagem: { nome: 'Massagem', cat: 'recuperacao' }, corrida: { nome: 'Corrida', cat: 'esforco' } }[tipo] || null) };
  const atividades = [
    { type: 'massagem', inicio: T0 + 300 * 60000, fim: T0 + 320 * 60000 },
    { type: 'corrida', inicio: T0 + 600 * 60000, fim: T0 + 660 * 60000 }
  ];
  const rec = S.computeDay(DIA, { now: FIM_DO_DIA, sources: fontes({ atividades, saude: medicoes(600, 60, 150) }) });
  assert.equal(rec.atividades.length, 1);
  assert.equal(rec.atividades[0].membros[0].nome, 'Corrida');
});

test('Dia inválido retorna nulo', () => {
  const { S } = carregar();
  assert.equal(S.computeDay('2026-13-40', { now: FIM_DO_DIA, sources: fontes({}) }), null);
});

test('Interface: o anel do painel, a página de detalhes e os parâmetros estão ligados ao módulo', () => {
  const ids = ['energy-score-ring', 'energy-score-progress', 'energy-score-value', 'energy-score-description',
    'strain-detail-page', 'strain-score-value', 'strain-curve', 'strain-zones', 'strain-sources', 'strain-muscular',
    'strain-params', 'strain-reprocess', 'form-strain-settings', 'input-strain-fcmax', 'input-strain-sexo', 'input-strain-k'];
  for (const id of ids) assert.ok(html.includes('id="' + id + '"'), 'falta o elemento #' + id);
  assert.match(html, /function renderMetrics\(\) \{[\s\S]{0,120}LoopStrain\.ui\.renderDashboard/, 'renderMetrics não atualiza o Esforço do Dia');
  assert.match(html, /window\.LoopActivities = \{/, 'lista de atividades não exposta');
  assert.doesNotMatch(html, /stroke-dasharray="94 100"/, 'o anel não pode continuar com o 94% estático');
  const pagina = html.match(/<div id="strain-detail-page"[\s\S]*?<\/details>/)[0];
  for (const texto of ['Evolução durante o dia', 'Tempo em cada zona', 'Carga acumulada', 'Cobertura dos dados', 'Última atualização', 'O que contribuiu']) {
    assert.ok(pagina.includes(texto), 'a página deve apresentar: ' + texto);
  }
});

test('Qualidade dos parâmetros: FCR medida + FC máxima e K do usuário → NÃO provisório', () => {
  const { S } = carregar();
  S.setParams({ fcMaxima: 195, K: 150 });
  const r = S.computeDay(DIA, { now: FIM_DO_DIA, sources: fontes({ saude: medicoes(600, 60, 150) }) });
  assert.equal(r.parametros.fcRepousoFonte, 'metrica');
  const q = r.qualidade;
  assert.equal(q.fcRepouso, 'medida');
  assert.equal(q.fcMaxima, 'individual');
  assert.equal(q.escalaK, 'definida_pelo_usuario');
  assert.equal(q.provisorio, false);
  assert.equal(q.motivosProvisorio.length, 0);
});

test('Qualidade dos parâmetros: FC máxima padrão (197) e K de referência são identificados como provisórios', () => {
  const { S } = carregar();
  const r = S.computeDay(DIA, { now: FIM_DO_DIA, sources: fontes({ saude: medicoes(600, 60, 150) }) });
  assert.equal(r.qualidade.fcMaxima, 'padrao_provisorio');
  assert.equal(r.qualidade.escalaK, 'referencia_nao_calibrada');
  assert.equal(r.qualidade.provisorio, true);
  assert.ok(r.qualidade.motivosProvisorio.some((m) => /FC máxima padrão de 197 bpm/.test(m)));
  assert.ok(r.qualidade.motivosProvisorio.some((m) => /não calibrada/.test(m)));
});

test('FCR ESTIMADA (percentil das leituras) é sinalizada como estimada e provisória, nunca como medida', () => {
  const { S } = carregar();
  S.setParams({ fcMaxima: 195, K: 150 });
  const leituras = medicoes(0, 180, 70).concat(medicoes(600, 60, 150));
  const r = S.computeDay(DIA, { now: FIM_DO_DIA, sources: fontes({ metricas: [], saude: leituras }) });
  assert.equal(r.parametros.fcRepousoFonte, 'estimada');
  assert.equal(r.qualidade.fcRepouso, 'estimada');
  assert.equal(r.qualidade.provisorio, true);
  assert.ok(r.qualidade.motivosProvisorio.some((m) => /ESTIMADA/.test(m)));
});

test('FCR da noite anterior é marcada como tal (medida, mas de outro dia)', () => {
  const { S } = carregar();
  S.setParams({ fcMaxima: 195, K: 150 });
  const r = S.computeDay(DIA, { now: FIM_DO_DIA, sources: fontes({ metricas: [], noites: [{ fim: T0 - 3600000, fcRepouso: 52 }], saude: medicoes(600, 60, 150) }) });
  assert.equal(r.qualidade.fcRepouso, 'medida_noite_anterior');
  assert.equal(r.qualidade.provisorio, true);
});

test('Sem FCR utilizável a pontuação fica indisponível (null), não é calculada com valor inventado', () => {
  const { S } = carregar();
  const r = S.computeDay(DIA, { now: FIM_DO_DIA, sources: fontes({ metricas: [], saude: medicoes(600, 10, 120) }) });
  assert.equal(r.qualidade.fcRepouso, 'ausente');
  assert.equal(r.pontuacao, null);
  assert.match(r.motivo, /FC de repouso indisponível/);
});

test('Interface do Esforço exibe "provisório" e a qualidade dos parâmetros a partir de rec.qualidade', () => {
  assert.match(html, /\(provisório\)/);
  assert.match(html, /linhaParametros\(lista, 'Qualidade dos parâmetros'/);
  assert.match(html, /ESTIMADA \(percentil 5 das leituras do dia; não é medição\)/);
  assert.match(html, /'Edwards adaptado \(zonas por reserva\) '/, 'rótulo não pode chamar de Edwards clássico um cálculo por reserva de FC');
  assert.doesNotMatch(html, /'Edwards ' \+ S\.formatar/);
});
