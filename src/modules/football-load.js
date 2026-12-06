/* ============================================================================
   Loop · Carga no futebol (estrutura de dados e derivação conservadora)
   Versão: loop-football-load@1

   Princípios:
   - carga externa (sprints, acelerações, desacelerações, mudanças de direção,
     saltos, contatos) só existe quando registrada manualmente;
   - NUNCA é inferida da frequência cardíaca;
   - carga cardiovascular só é informada quando o motor de esforço fornecer a
     metodologia e a carga; não é convertida para outra escala;
   - carga percebida = duração (min) × RPE CR10 (Foster sRPE), com origem clara;
   - carga neuromuscular é relatada apenas como marcador de volume/força
     registrado, sem alegar medição de potência ou GPS.
   ============================================================================ */
(function (global) {
  'use strict';

  var VERSION = 'loop-football-load@1';
  var EXTERNAL_FIELDS = Object.freeze([
    Object.freeze({ key: 'sprints', label: 'Sprints', unit: 'contagem' }),
    Object.freeze({ key: 'accelerations', label: 'Acelerações', unit: 'contagem' }),
    Object.freeze({ key: 'decelerations', label: 'Desacelerações', unit: 'contagem' }),
    Object.freeze({ key: 'changesOfDirection', label: 'Mudanças de direção', unit: 'contagem' }),
    Object.freeze({ key: 'jumps', label: 'Saltos', unit: 'contagem' }),
    Object.freeze({ key: 'contacts', label: 'Contatos', unit: 'contagem' }),
    Object.freeze({ key: 'distanceKm', label: 'Distância', unit: 'km' })
  ]);
  var ACTIVITY_TYPES = Object.freeze({
    futebol: Object.freeze({ key: 'futebol', label: 'Futebol', categories: ['cardiovascular', 'perceived', 'neuromuscular'] }),
    jogo: Object.freeze({ key: 'jogo', label: 'Jogo', categories: ['cardiovascular', 'perceived', 'neuromuscular'] }),
    tecnico: Object.freeze({ key: 'tecnico', label: 'Treino técnico', categories: ['perceived', 'neuromuscular'] }),
    tatico: Object.freeze({ key: 'tatico', label: 'Treino tático', categories: ['perceived', 'neuromuscular'] }),
    corrida: Object.freeze({ key: 'corrida', label: 'Corrida', categories: ['cardiovascular', 'perceived'] }),
    forca: Object.freeze({ key: 'forca', label: 'Força', categories: ['perceived', 'neuromuscular'] }),
    recuperacao: Object.freeze({ key: 'recuperacao', label: 'Recuperação', categories: [] }),
    manual: Object.freeze({ key: 'manual', label: 'Atividade manual', categories: ['perceived'] })
  });
  var TYPE_ALIASES = Object.freeze({ academia: 'forca', musculacao: 'forca', futebol: 'futebol', corrida: 'corrida', recuperacao: 'recuperacao', tecnico: 'tecnico', tatico: 'tatico', jogo: 'jogo' });

  function number(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value.trim()) return null;
    var text = value.trim().replace(',', '.');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
    var result = Number(text);
    return Number.isFinite(result) ? result : null;
  }
  function durationMinutes(activity) {
    var start = number(activity && activity.inicio);
    var end = number(activity && activity.fim);
    if (start === null || end === null || end <= start) return null;
    return Math.round((end - start) / 60000);
  }
  function activityType(type) {
    var key = String(type || 'manual').toLowerCase();
    return ACTIVITY_TYPES[TYPE_ALIASES[key] || key] || ACTIVITY_TYPES.manual;
  }

  /* Carga externa registrada manualmente. Cada campo é validado e recebe
     source: 'manual'. Campos ausentes permanecem indisponíveis — nunca zero. */
  function externalLoad(activity) {
    var raw = activity && activity.externalLoad;
    var values = {};
    var available = [];
    var issues = [];
    if (raw === null || raw === undefined) {
      return { available: false, source: 'manual', values: null, fields: EXTERNAL_FIELDS, reason: 'Carga externa não registrada. Nenhum valor é inferido da FC.' };
    }
    EXTERNAL_FIELDS.forEach(function (field) {
      var value = number(raw[field.key]);
      if (raw[field.key] === null || raw[field.key] === undefined || raw[field.key] === '') { values[field.key] = null; return; }
      if (value === null || value < 0 || value > 100000) { values[field.key] = null; issues.push({ field: field.key, code: 'invalid', message: field.label + ' inválido' }); return; }
      values[field.key] = value;
      available.push(field.key);
    });
    return {
      available: available.length > 0,
      source: 'manual',
      measuredAutomatically: false,
      values: available.length ? values : null,
      availableFields: available,
      fields: EXTERNAL_FIELDS,
      issues: issues,
      reason: available.length ? 'Valores informados manualmente; a pulseira não os mediu.' : 'Nenhum campo de carga externa válido foi informado.'
    };
  }

  function perceivedLoad(activity) {
    var rpe = number(activity && activity.rpe);
    var minutes = durationMinutes(activity);
    if (rpe === null || rpe < 0 || rpe > 10) return { available: false, value: null, source: 'manual', reason: 'RPE CR10 ausente ou inválido' };
    if (minutes === null || minutes <= 0) return { available: false, value: null, source: 'manual', reason: 'duração da atividade indisponível' };
    return { available: true, value: Math.round(rpe * minutes * 10) / 10, unit: 'UA (RPE × min)', rpe: rpe, minutes: minutes, method: 'Foster sRPE', source: 'manual', reason: '' };
  }

  function cardiovascularLoad(activity) {
    var effort = activity && activity.esforco;
    if (!effort || typeof effort !== 'object') return { available: false, value: null, reason: 'Sem registro cardiovascular do motor de esforço' };
    var carga = number(effort.L);
    if (carga === null) return { available: false, value: null, reason: 'Carga bruta do esforço ausente' };
    return {
      available: true, value: carga, unit: 'min × intensidade (escala do LoopEffort)',
      method: effort.versao || 'loop-effort', source: effort.modo || 'unknown',
      coverage: number(effort.cobertura), estimated: effort.modo === 'estimativa_rpe',
      reason: ''
    };
  }

  function neuromuscularLoad(activity) {
    var exercises = Array.isArray(activity && activity.exercicios) ? activity.exercicios : [];
    if (!exercises.length) return { available: false, value: null, reason: 'Sem exercícios registrados' };
    var series = 0, volume = 0;
    exercises.forEach(function (ex) {
      var s = number(ex && ex.series);
      var r = number(ex && ex.repeticoes);
      var kg = number(ex && ex.cargaKg);
      if (s === null || s <= 0) return;
      series += s;
      if (r !== null && r > 0 && kg !== null && kg > 0) volume += s * r * kg;
    });
    if (!(series > 0)) return { available: false, value: null, reason: 'Séries inválidas' };
    return { available: true, series: series, volumeKg: Math.round(volume * 10) / 10, unit: 'séries / kg·repetições', source: 'manual', reason: 'Indicador de volume registrado; não mede potência neuromuscular.' };
  }

  function build(activity) {
    if (!activity || typeof activity !== 'object') return { version: VERSION, ok: false, reason: 'Atividade ausente', categories: null };
    var type = activityType(activity.type);
    var categories = {
      cardiovascular: cardiovascularLoad(activity),
      perceived: perceivedLoad(activity),
      neuromuscular: neuromuscularLoad(activity),
      external: externalLoad(activity)
    };
    var available = Object.keys(categories).filter(function (key) { return categories[key].available; });
    return {
      version: VERSION, ok: true, type: type.key, typeLabel: type.label,
      durationMin: durationMinutes(activity), categories: categories, available: available,
      externalMeasuredAutomatically: false,
      notes: [
        'Carga externa nunca é deduzida da frequência cardíaca.',
        'Categorias indisponíveis não são preenchidas com zero.',
        'Carga cardiovascular usa a metodologia informada pelo motor de esforço, sem conversão para outra escala.'
      ]
    };
  }

  function selfTest() {
    var base = { type: 'futebol', inicio: 1000, fim: 1000 + 90 * 60000, rpe: 7 };
    var tests = [
      ['RPE × duração calcula carga percebida', perceivedLoad(base).value === 630],
      ['Atividade sem RPE não tem carga percebida', perceivedLoad({ inicio: 0, fim: 60000 }).available === false],
      ['Carga externa ausente não é zero', externalLoad(base).available === false && externalLoad(base).values === null],
      ['Carga externa manual é identificada', externalLoad({ externalLoad: { sprints: 4 } }).source === 'manual'],
      ['FC não gera carga externa', externalLoad({ fcMedia: 160 }).available === false],
      ['Cardiovascular usa carga bruta do motor', cardiovascularLoad({ esforco: { L: 20, versao: 'loop-esforco@1' } }).value === 20],
      ['Ausência de exercícios não vira zero', neuromuscularLoad({}).available === false],
      ['Tipo academia mapeia para força', build({ type: 'academia', rpe: 5, inicio: 0, fim: 600000 }).type === 'forca'],
      ['Recuperação não alega carga externa', build({ type: 'recuperacao' }).categories.external.available === false],
      ['Versão exposta', VERSION === 'loop-football-load@1']
    ];
    return tests.map(function (t) { return { test: t[0], passed: Boolean(t[1]) }; });
  }

  global.LoopFootballLoad = Object.freeze({
    VERSION: VERSION, ACTIVITY_TYPES: ACTIVITY_TYPES, EXTERNAL_FIELDS: EXTERNAL_FIELDS,
    activityType: activityType, externalLoad: externalLoad, perceivedLoad: perceivedLoad,
    cardiovascularLoad: cardiovascularLoad, neuromuscularLoad: neuromuscularLoad,
    build: build, selfTest: selfTest
  });
})(typeof window !== 'undefined' ? window : globalThis);
