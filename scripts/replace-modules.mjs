import { readFileSync, writeFileSync } from 'node:fs';

const html = readFileSync('index.html', 'utf8');
const lines = html.split('\n');

const start = 1882;            // window.PerformanceSleep = ...
const end = 2227;              // })(); do PerformanceRecovery

if (!lines[start - 1].includes('window.PerformanceSleep = (function ()')) {
  throw new Error('Linha ' + start + ' inesperada: ' + lines[start - 1]);
}
if (!lines[end - 1].trim().endsWith('})();')) {
  throw new Error('Linha ' + end + ' inesperada: ' + lines[end - 1]);
}

// ---- IIFE do Sleep (versão 2) ----
const sleepJs = `    window.PerformanceSleep = (function () {
      'use strict';
      var VERSION = 'sleep@2';

      function toNumber(raw) {
        if (raw === null || raw === undefined || raw === '') return null;
        if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
        if (typeof raw !== 'string') return null;
        var t = raw.trim().replace(',', '.');
        if (!/^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)$/.test(t)) return null;
        var n = Number(t);
        return Number.isFinite(n) ? n : null;
      }
      function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

      function validateHours(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'Horas de sono ausentes.', kind:'missing' };
        if (n <= 0 || n > 24) return { ok:false, reason:'Horas de sono fora de 0–24h.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validateInt(v, lo, hi, label) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:label + ' ausente.', kind:'missing' };
        if (!Number.isInteger(n) || n < lo || n > hi) return { ok:false, reason:label + ' fora do intervalo.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validateFc(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'FC ausente.', kind:'missing' };
        if (n < 30 || n > 250) return { ok:false, reason:'FC fora de 30–250 bpm.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validateRhr(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'FCR ausente.', kind:'missing' };
        if (n < 30 || n > 120) return { ok:false, reason:'FCR fora de 30–120 bpm.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validateO2(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'SpO2 ausente.', kind:'missing' };
        if (n < 70 || n > 100) return { ok:false, reason:'SpO2 fora de 70–100%.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validateDeep(hours, v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'Sono profundo ausente.', kind:'missing' };
        if (n < 0 || n > 24) return { ok:false, reason:'Sono profundo fora de 0–24h.', kind:'out_of_range' };
        if (hours !== null && n > hours + 0.01) return { ok:false, reason:'Sono profundo não pode exceder o total.', kind:'invalid' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validateGoal(v) {
        var n = toNumber(v);
        if (n === null || n <= 0 || n > 24) return null;
        return n;
      }
      function mkComp(unit, res, sourceName) {
        if (res.ok) return { available:true, value:res.value, unit:unit, quality:res.kind, source:sourceName, note:res.note };
        return { available:false, value:null, unit:unit,
          quality: (res.kind === 'out_of_range' || res.kind === 'invalid') ? 'suspicious' : 'missing',
          source:sourceName, note:res.reason };
      }

      function explain(metrics, sleepGoal) {
        var src = metrics || {};
        var goal = validateGoal(sleepGoal);
        var hoursRes = validateHours(src.sleep_hours);
        var hours = hoursRes.ok ? hoursRes.value : null;
        var deepRes = hours !== null ? validateDeep(hours, src.deep_sleep) : { ok:false, reason:'Sono profundo depende do total.', kind:'missing' };
        var deep = deepRes.ok ? deepRes.value : null;
        var awkRes = validateInt(src.awakenings, 0, 100, 'Despertares');
        var awk = awkRes.ok ? awkRes.value : null;
        var sleepHrRes = validateFc(src.sleep_hr_bpm);
        var sleepHr = sleepHrRes.ok ? sleepHrRes.value : null;
        var rhrRes = validateRhr(src.rhr_bpm);
        var rhr = rhrRes.ok ? rhrRes.value : null;
        var o2Res = validateO2(src.spo2_avg);
        var o2 = o2Res.ok ? o2Res.value : null;

        var components = {
          duration: mkComp('h', hoursRes, 'duration'),
          deepSleep: mkComp('h', deepRes, 'deep'),
          stability: mkComp('x', awkRes, 'awakenings'),
          cardiac: (sleepHr !== null && rhr !== null)
            ? { available:true, value:sleepHr - rhr, unit:'bpm', quality:'valid', source:'sleep_hr_vs_rhr' }
            : { available:false, value:null, unit:'bpm', quality:'missing', source:'cardiac', note:'FC do sono e/ou FCR ausentes.' },
          oxygen: mkComp('%', o2Res, 'spo2')
        };
        var available = [];
        var missing = [];
        if (hours !== null) available.push('duration'); else missing.push('horas de sono válidas (>0)');
        if (deep !== null) available.push('deepSleep'); else missing.push('sono profundo (≤ total)');
        if (awk !== null) available.push('stability'); else missing.push('nº de despertares inteiro ≥0');
        if (components.cardiac.available) available.push('cardiac'); else missing.push('FC do sono e FCR válidas');
        if (o2 !== null) available.push('oxygen'); else missing.push('SpO2 70–100%');

        var suspicious = !goal;
        [hoursRes, deepRes, awkRes, sleepHrRes, rhrRes, o2Res].forEach(function(r) { if (r && !r.ok && r.kind !== 'missing') suspicious = true; });

        if (available.length < 3) {
          return {
            version: VERSION, score:null, pillars:null,
            reason:'Pontuação indisponível: ' + missing.join('; ') + '.',
            components:components, coverage: available.length / 5,
            partial:false, estimated:false, suspicious:suspicious
          };
        }
        var effGoal = goal || 8;
        var delta = (sleepHr || 0) - (rhr || 0);
        var pillars = {
          duration: hours !== null ? Math.min(hours / effGoal, 1) * 40 : 0,
          deepSleep: (deep !== null && hours !== null) ? Math.min((deep / hours) / 0.22, 1) * 25 : 0,
          stability: awk !== null ? Math.max(15 - awk * 3, 0) : 0,
          cardiac: components.cardiac.available ? (delta <= 2 ? 10 : delta <= 5 ? 7 : delta <= 10 ? 4 : 1) : 0,
          oxygen: o2 !== null ? (o2 >= 95 ? 10 : o2 >= 92 ? 6 : 2) : 0
        };
        var W = { duration:40, deepSleep:25, stability:15, cardiac:10, oxygen:10 };
        var totalWeight = 0, raw = 0;
        Object.keys(W).forEach(function(k){
          var has;
          switch (k) {
            case 'duration': has = components.duration.available; break;
            case 'deepSleep': has = components.deepSleep.available; break;
            case 'stability': has = components.stability.available; break;
            case 'cardiac': has = components.cardiac.available; break;
            case 'oxygen': has = components.oxygen.available; break;
          }
          if (has) { totalWeight += W[k]; raw += pillars[k]; }
        });
        var score = totalWeight > 0 ? Math.round(clamp(raw * (100 / totalWeight), 0, 100)) : null;
        var reasons = [];
        if (available.length < 5) reasons.push('Cálculo parcial com ' + available.length + ' de 5 pilares.');
        if (goal === null) reasons.push('Meta de sono não informada; usando 8 h como referência.');
        if (suspicious) reasons.push('Há componentes inválidos ou suspeitos: verifique os dados.');
        return {
          version: VERSION, score:score, pillars:pillars, reason:reasons.join(' '),
          components:components, coverage: available.length / 5,
          partial: available.length < 5, estimated:false, suspicious:suspicious
        };
      }

      function calculate(metrics, goal) { return explain(metrics, goal).score; }
      function number(v) { return toNumber(v); }

      function selfTest() {
        var base = { sleep_hours:8, deep_sleep:1.76, awakenings:0, sleep_hr_bpm:50, rhr_bpm:50, spo2_avg:97 };
        var cases = [
          ['Máximo', {}, 8, 100],
          ['Teto duração/profundo', { sleep_hours:10, deep_sleep:3 }, 8, 100],
          ['Soma ponderada típica', { sleep_hours:6, deep_sleep:0.66, awakenings:2, sleep_hr_bpm:54, spo2_avg:93 }, 8, 65],
          ['FC abaixo da FCR', { sleep_hr_bpm:45 }, 8, 100],
          ['Penalidade >+2', { sleep_hr_bpm:52.1 }, 8, 94],
          ['Sono profundo zero é válido', { deep_sleep:0 }, 8, 75],
          ['Profundo > total → nulo', { deep_sleep:9 }, 8, null],
          ['Horas zero → nulo', { sleep_hours:0, deep_sleep:0 }, 8, null],
          ['SpO2 94,9', { spo2_avg:94.9 }, 8, 96],
          ['SpO2 91,9', { spo2_avg:91.9 }, 8, 90],
          ['Despertares negativos → nulo', { awakenings:-1 }, 8, null],
          ['Despertares fracionados → nulo', { awakenings:1.5 }, 8, null],
          ['Vírgula decimal', { deep_sleep:'1,76' }, '8', 100],
          ['Sem meta → parcial ainda calcula', {}, null, 100],
          ['FC do sono 0 → inválida', { sleep_hr_bpm:0 }, 8, 100]
        ];
        return cases.map(function(c) {
          var merged = Object.assign({}, base, c[1]);
          var actual = calculate(merged, c[2]);
          return { test:c[0], expected:c[3], actual:actual, passed: actual === c[3] };
        });
      }

      return Object.freeze({ VERSION:VERSION, calculate:calculate, explain:explain, number:number, toNumber:toNumber, selfTest:selfTest });
    })();
`;

// ---- IIFE da Recuperação (versão 2) ----
const recoveryJs = `    /* ==================================================================
       Recuperação (normalização pessoal por Z-score; NÃO é validação clínica).
       Versão recovery@2:
         • HRV zero é inválida.
         • Valores fisiologicamente suspeitos são rejeitados.
         • Ausência de baseline NÃO gera 80 ("recuperação falsa").
         * Baseline tem estados: none | current | fallback | window;
           somente window ou fallback com ≥MIN_TOTAL_HISTORY sustentam o score.
         * Quando HRV/FCR existem mas não têm baseline, o score fica indisponível
           (em vez de devolver 80 por default).
         * Versionamento explícito; componentes trazem sua origem e qualidade.
       ================================================================== */
    window.PerformanceRecovery = (function () {
      'use strict';

      var VERSION = 'recovery@2';
      var WINDOW_DAYS = 30;
      var MIN_WINDOW_RECORDS = 5;
      var MIN_TOTAL_HISTORY = 3;
      var DAY_MS = 86400000;
      var Z_BASE = 80;
      var Z_FACTOR = 15;
      var Z_MIN = 0;
      var Z_MAX = 100;
      var SD_FLOOR = Object.freeze({ hrv: 3.0, rhr: 1.0 });
      var WEIGHTS = Object.freeze({ hrv: 0.5, rhr: 0.25, sleep: 0.25 });
      var ZONES = Object.freeze({
        green:  { label: 'Verde',    color: '#1aec03', min: 67 },
        yellow: { label: 'Amarelo',  color: '#ffde02', min: 34 },
        red:    { label: 'Vermelho', color: '#ca031b', min: 0 }
      });

      function toNumber(raw) { return window.PerformanceSleep.toNumber(raw); }
      function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
      function parseTimestamp(raw) {
        if (raw === null || raw === undefined || raw === '') return null;
        if (raw instanceof Date) return isFinite(raw.getTime()) ? raw.getTime() : null;
        if (typeof raw === 'number') return isFinite(raw) && raw > 0 ? raw : null;
        if (typeof raw === 'string') {
          if (/^\\d+$/.test(raw)) { var nn = Number(raw); return isFinite(nn) && nn > 0 ? nn : null; }
          var t = Date.parse(raw); return isFinite(t) ? t : null;
        }
        return null;
      }
      function validHrv(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'VFC ausente.', kind:'missing' };
        if (!isFinite(n) || n <= 0 || n > 500) return { ok:false, reason:'VFC fora do intervalo (0 < RMSSD ≤ 500 ms).', kind:'out_of_range' };
        if (n < 5) return { ok:false, reason:'VFC fisiologicamente suspeita (<5 ms).', kind:'invalid' };
        if (n > 250) return { ok:true, value:n, kind:'suspicious', note:'VFC >250 ms: possível erro de sensor.' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validRhr(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'FCR ausente.', kind:'missing' };
        if (n < 30 || n > 120) return { ok:false, reason:'FCR fora de 30–120 bpm.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function validSleep(v) {
        var n = toNumber(v);
        if (n === null) return { ok:false, reason:'Pontuação do sono ausente.', kind:'missing' };
        if (n < 0 || n > 100) return { ok:false, reason:'Pontuação do sono fora 0–100.', kind:'out_of_range' };
        return { ok:true, value:n, kind:'valid' };
      }
      function mean(arr) { return arr.reduce(function(s,v){return s+v;},0) / arr.length; }
      function stats(values, key) {
        var clean = values.filter(function(x){ return typeof x === 'number' && isFinite(x); });
        if (!clean.length) return null;
        var avg = mean(clean), variance = 0;
        if (clean.length > 1) {
          variance = clean.reduce(function(s,v){ return s + Math.pow(v - avg, 2); }, 0) / (clean.length - 1);
        }
        var sd = Math.sqrt(variance);
        var floor = SD_FLOOR[key];
        return { n: clean.length, mean: avg, sd: sd, sdUsed: floor !== undefined ? Math.max(sd, floor) : sd, floored: floor !== undefined && sd < floor };
      }
      function zScore(value, base) {
        if (!base || !(base.sdUsed > 0) || !isFinite(value)) return 0;
        return (value - base.mean) / base.sdUsed;
      }
      function fromZ(z, higherIsBetter) {
        var f = higherIsBetter ? z : -z;
        return clamp(Z_BASE + f * Z_FACTOR, Z_MIN, Z_MAX);
      }
      function zoneOf(score) {
        if (score === null || !isFinite(score)) return null;
        if (score >= ZONES.green.min) return 'green';
        if (score >= ZONES.yellow.min) return 'yellow';
        return 'red';
      }
      function recordTs(m) { return m ? parseTimestamp(m.recorded_at) : null; }

      function baselineRecords(history, current) {
        var now = current ? recordTs(current) : null;
        if (now === null) return { records:[], source:'none', withinWindow:0, sufficient:false, note:'Registro atual sem timestamp válido.' };
        var currId = current ? current.id : undefined;
        var prior = (history || []).filter(function(m) {
          var t = recordTs(m);
          if (!t) return false;
          if (currId !== undefined && m.id !== undefined && String(m.id) === String(currId)) return false;
          return t < now;
        }).sort(function(a,b){ return recordTs(a) - recordTs(b); });
        if (!prior.length) return { records:[], source:'current', withinWindow:0, sufficient:false, note:'Sem histórico anterior; só existe o dia corrente.' };
        var recent = prior.filter(function(m){ return now - recordTs(m) <= WINDOW_DAYS * DAY_MS; });
        if (recent.length >= MIN_WINDOW_RECORDS) {
          return { records:recent, source:'window', withinWindow:recent.length, sufficient:true };
        }
        if (prior.length >= MIN_TOTAL_HISTORY) {
          return { records:prior, source:'fallback', withinWindow:recent.length, sufficient:true,
            note:'Histórico curto na janela de ' + WINDOW_DAYS + ' dias (' + recent.length + ' < ' + MIN_WINDOW_RECORDS + '); usando ' + prior.length + ' registro(s) anteriores.' };
        }
        return { records:prior, source:'fallback', withinWindow:recent.length, sufficient:false,
          note:'Histórico insuficiente: ' + prior.length + ' registro(s) anterior(es), menos que ' + MIN_TOTAL_HISTORY + '.' };
      }

      function explain(history, currentMetric) {
        var current = currentMetric || (history && history[0]) || null;
        if (!current) {
          return { version:VERSION, score:null, zone:null, zoneLabel:null, color:null,
            provisional:true, sufficient:false, baselineRecords:0, baselineSource:'none', withinWindow:0,
            components:null, reason:'Nenhum registro disponível.', confidence:0, rawWeighted:null };
        }
        var baseline = baselineRecords(history || [], current);
        var components = [];
        var reasons = [];

        var hrvRes = validHrv(current.hrv_ms);
        if (hrvRes.ok) {
          if (baseline.sufficient) {
            var hs = stats(baseline.records.map(function(m){ var r = validHrv(m.hrv_ms); return r.ok ? r.value : null; }), 'hrv');
            var z = baseline.sufficient && hs ? zScore(hrvRes.value, hs) : 0;
            components.push({ key:'hrv', label:'VFC', available:true, value:hrvRes.value, weight:WEIGHTS.hrv,
              score:fromZ(z, true), z:z, quality:hrvRes.kind, baselineN: hs ? hs.n : 0,
              baselineSource: baseline.source, baselineMean: hs ? hs.mean : null, baselineSdUsed: hs ? hs.sdUsed : null });
          } else {
            components.push({ key:'hrv', label:'VFC', available:true, value:hrvRes.value, weight:WEIGHTS.hrv,
              score:null, z:null, quality:'baseline_insufficient', baselineN: baseline.records.length,
              baselineSource: baseline.source, reason:'Sem baseline suficiente para VFC.' });
          }
          if (hrvRes.kind === 'suspicious' && hrvRes.note) reasons.push(hrvRes.note);
        } else if (current.hrv_ms !== undefined && current.hrv_ms !== null && current.hrv_ms !== '') {
          reasons.push('VFC descartada (' + String(current.hrv_ms) + ' ms): ' + hrvRes.reason);
        }

        var rhrRes = validRhr(current.rhr_bpm);
        if (rhrRes.ok) {
          if (baseline.sufficient) {
            var rs = stats(baseline.records.map(function(m){ var r = validRhr(m.rhr_bpm); return r.ok ? r.value : null; }), 'rhr');
            var rz = baseline.sufficient && rs ? zScore(rhrRes.value, rs) : 0;
            components.push({ key:'rhr', label:'FCR', available:true, value:rhrRes.value, weight:WEIGHTS.rhr,
              score:fromZ(rz, false), z:rz, quality:rhrRes.kind, baselineN: rs ? rs.n : 0,
              baselineSource: baseline.source, baselineMean: rs ? rs.mean : null, baselineSdUsed: rs ? rs.sdUsed : null });
          } else {
            components.push({ key:'rhr', label:'FCR', available:true, value:rhrRes.value, weight:WEIGHTS.rhr,
              score:null, z:null, quality:'baseline_insufficient', baselineN: baseline.records.length,
              baselineSource: baseline.source, reason:'Sem baseline suficiente para FCR.' });
          }
        }

        var sleepRes = validSleep(current['sleep_%']);
        if (sleepRes.ok) {
          components.push({ key:'sleep', label:'Sono', available:true, value:sleepRes.value, weight:WEIGHTS.sleep,
            score:clamp(sleepRes.value, 0, 100), z:null, quality:'valid', baselineN:0 });
        }

        if (!components.length) {
          return { version:VERSION, score:null, zone:null, zoneLabel:null, color:null,
            provisional:!baseline.sufficient, sufficient:false,
            baselineRecords: baseline.records.length, baselineSource: baseline.source, withinWindow: baseline.withinWindow,
            components:components, reason:'Nenhum componente válido (VFC, FCR ou pontuação do sono).', confidence:0, rawWeighted:null };
        }

        var weighted = [];
        components.forEach(function(c){ if (c.score !== null && c.score !== undefined) weighted.push({ w:c.weight, s:c.score }); });
        var totalWeight = weighted.reduce(function(a,x){ return a + x.w; }, 0);
        var needsBaseline = components.some(function(c){ return c.key === 'hrv' || c.key === 'rhr'; });
        var hrvRhrReady = components.filter(function(c){ return c.key === 'hrv' || c.key === 'rhr'; }).every(function(c){ return c.score !== null; });

        var score = null;
        var rawWeighted = null;
        var provisional = !baseline.sufficient;
        var sufficient = baseline.sufficient;

        if (baseline.note) reasons.push(baseline.note);

        if (needsBaseline && !hrvRhrReady) {
          // Não devolve 80 "de saudável". Se o sono é o único com score e não
          // temos baseline para HRV/FCR, o resultado é nulo com motivo.
          if (totalWeight < 0.25 || components.length === 1 && components[0].key === 'sleep') {
            reasons.push('Baseline insuficiente para VFC/FCR: pontuação indisponível.');
          } else {
            // Caso raro: se o usuário tem baseline mas um dos componentes HRV/FCR
            // está faltando, calculamos ponderando apenas os componentes prontos,
            // marcando como provisório.
            rawWeighted = weighted.reduce(function(a,x){ return a + x.s * x.w; }, 0) / totalWeight;
            score = Math.round(clamp(rawWeighted, 0, 100));
            provisional = true; sufficient = false;
            reasons.push('Baseline insuficiente para um ou mais componentes: pontuação provisória.');
          }
        } else if (totalWeight > 0) {
          rawWeighted = weighted.reduce(function(a,x){ return a + x.s * x.w; }, 0) / totalWeight;
          score = Math.round(clamp(rawWeighted, 0, 100));
        }

        var zone = zoneOf(score);
        var zi = zone ? ZONES[zone] : null;
        if (components.length < 3) reasons.push('Componentes em falta: ' + [['hrv','VFC'],['rhr','FCR'],['sleep','Sono']].filter(function(k){ return !components.some(function(c){ return c.key === k[0]; }); }).map(function(k){ return k[1]; }).join(', ') + '.');

        return {
          version:VERSION, score:score, zone:zone, zoneLabel: zi ? zi.label : null, color: zi ? zi.color : null,
          provisional:provisional, sufficient:sufficient,
          baselineRecords: baseline.records.length, baselineSource: baseline.source, withinWindow: baseline.withinWindow,
          components:components, reason: reasons.join(' ').trim(), confidence: totalWeight, rawWeighted: rawWeighted
        };
      }

      function calculate(history, current) { return explain(history, current).score; }

      function selfTest() {
        var base = Date.UTC(2026, 0, 1);
        function rec(off, v) { return Object.assign({ id:'r'+off, recorded_at: new Date(base + off*DAY_MS).toISOString() }, v || {}); }
        var today = rec(60, { hrv_ms:55, rhr_bpm:51, 'sleep_%':85 });
        var full = Array.from({length:6}, function(_,i){ return rec(54+i, { hrv_ms:50 + (i%5), rhr_bpm:50 + (i%3) }); }).concat(today);
        var currentOnly = [today];
        var twoOld = [rec(0, { hrv_ms:50, rhr_bpm:52 }), rec(1, { hrv_ms:52, rhr_bpm:51 }), today];
        var zeroHrv = [rec(58, { hrv_ms:50, rhr_bpm:52 }), rec(59, { hrv_ms:51, rhr_bpm:51 }), rec(60, { hrv_ms:0, rhr_bpm:51, 'sleep_%':80 })];
        var onlySleep = [rec(0, { 'sleep_%': 70 }), rec(1, { 'sleep_%': 72 }), today];
        var tests = [
          ['Sem histórico → null', explain([], null).score === null],
          ['Um único registro → null (não 80)', calculate(currentOnly, today) === null],
          ['2 registros anteriores (< MIN_TOTAL_HISTORY=3) → null',
            explain(twoOld, today).sufficient === false && explain(twoOld, today).score === null],
          ['Janela com ≥ 5 → pontua normalmente', explain(full, today).score !== null && explain(full, today).sufficient === true],
          ['HRV=0 é inválida e não entra como componente',
            explain(zeroHrv, zeroHrv[2]).components.every(function(c){ return c.key !== 'hrv' || !c.available; })],
          ['Só sono sem baseline de HRV/FCR → score null',
            explain(onlySleep, today).score === null],
          ['Zonas', zoneOf(80) === 'green' && zoneOf(50) === 'yellow' && zoneOf(20) === 'red'],
          ['Score satura 0–100', fromZ(10, true) === 100 && fromZ(-10, true) === 0],
          ['VFC >250 é suspeita mas entra', validHrv(260).ok && validHrv(260).kind === 'suspicious'],
          ['VFC <5 é rejeitada', !validHrv(3).ok]
        ];
        return tests.map(function(t){ return { test:t[0], passed:Boolean(t[1]) }; });
      }

      return Object.freeze({
        VERSION:VERSION, calculate:calculate, explain:explain, zoneOf:zoneOf,
        ZONES:ZONES, WEIGHTS:WEIGHTS, WINDOW_DAYS:WINDOW_DAYS,
        MIN_WINDOW_RECORDS:MIN_WINDOW_RECORDS, MIN_TOTAL_HISTORY:MIN_TOTAL_HISTORY, SD_FLOOR:SD_FLOOR,
        Z_BASE:Z_BASE, Z_FACTOR:Z_FACTOR, Z_MIN:Z_MIN, Z_MAX:Z_MAX,
        validHrv:validHrv, validRhr:validRhr, validSleep:validSleep,
        parseTimestamp:parseTimestamp, baselineRecords:baselineRecords,
        stats:stats, zScore:zScore, fromZ:fromZ, selfTest:selfTest
      });
    })();
`;

const replacement = (sleepJs + '\n\n' + recoveryJs).split('\n');

const before = lines.slice(0, start - 1);
const after = lines.slice(end);
const out = before.concat(replacement).concat(after);

writeFileSync('index.html', out.join('\n'), 'utf8');
console.log('OK: bloco', start, '-', end, 'substituído.', 'Arquivo final tem', out.length, 'linhas.');
