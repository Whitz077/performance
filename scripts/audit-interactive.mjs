// Inventário ESTÁTICO de elementos interativos de index.html (+ src/App.tsx).
// Procura, para cada <button>/<a>/<input>/<select>/<textarea>/<summary>, se existe ligação com código:
// referência por id em scripts, data-atributo usado por scripts, link de navegação ou relação de marcação.
// LIMITAÇÃO: análise estática não prova comportamento; elementos criados dinamicamente (innerHTML/createElement)
// e delegação de eventos exigem revisão manual. O relatório lista o que NÃO tem ligação estática para revisão.
// Uso: node scripts/audit-interactive.mjs [--write]   (escreve docs/UI_INVENTORY.md)
import { readFileSync, writeFileSync } from 'node:fs';

const html = readFileSync('index.html', 'utf8');
const app = readFileSync('src/App.tsx', 'utf8');
const code = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n') + '\n' + app;
const markup = html.replace(/<script\b[\s\S]*?<\/script>/gi, (s) => s.replace(/[^\n]/g, ' ')).replace(/<style\b[\s\S]*?<\/style>/gi, (s) => s.replace(/[^\n]/g, ' '));

const ATTR = '((?:"[^"]*"|\'[^\']*\'|[^>"\'])*)';
const re = new RegExp('<(button|a|summary)\\b' + ATTR + '>([\\s\\S]*?)</\\1>|<(input|select|textarea)\\b' + ATTR + '/?>', 'gi');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const attr = (a, name) => { const m = a.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i')); return m ? (m[1] ?? m[2]) : null; };
const lineOf = (index) => markup.slice(0, index).split('\n').length;

const items = [];
for (const m of markup.matchAll(re)) {
  const tag = (m[1] || m[4]).toLowerCase();
  const attrs = m[2] ?? m[5] ?? '';
  const inner = (m[3] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const id = attr(attrs, 'id');
  const href = attr(attrs, 'href');
  const dataAttrs = [...attrs.matchAll(/\s(data-[\w-]+)/gi)].map((x) => x[1].toLowerCase());
  const label = attr(attrs, 'aria-label') || attr(attrs, 'title') || inner || attr(attrs, 'placeholder') || attr(attrs, 'name') || '(sem rótulo)';
  const type = attr(attrs, 'type');
  const jsRefs = id ? (code.match(new RegExp('[\'"`#]' + esc(id) + '(?![\\w-])', 'g')) || []).length : 0;
  const markupRefs = id ? (markup.match(new RegExp('(?:for|aria-controls|aria-labelledby|aria-describedby|href)=["\']#?' + esc(id) + '["\']', 'g')) || []).length : 0;
  const dataUsed = dataAttrs.filter((d) => code.includes(d) || code.includes(d.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())));
  let status;
  if (id && jsRefs > 0) status = 'LIGADO (id referenciado em script)';
  else if (dataUsed.length) status = 'LIGADO (data-atributo usado em script)';
  else if (href && href !== '#') status = 'LINK/NAVEGAÇÃO';
  else if (id && markupRefs > 0) status = 'RELAÇÃO DE MARCAÇÃO (label/aria/âncora)';
  else if (tag === 'summary') status = 'NATIVO (details/summary)';
  else if (tag === 'input' && ['hidden'].includes(type)) status = 'NATIVO (hidden)';
  else if (tag === 'button' && type === 'submit') status = 'NATIVO (submit de formulário)';
  else if (id && /(^|\s)disabled(\s|=|$)/.test(attrs)) status = 'DESATIVADO (sem implementação; aviso visível)';
  else if (id) status = 'SEM REFERÊNCIA ESTÁTICA (revisar)';
  else status = 'SEM ID (revisar)';
  items.push({ tag, id: id || '', label: label.slice(0, 70), line: lineOf(m.index), status });
}

const byStatus = new Map();
for (const it of items) byStatus.set(it.status, (byStatus.get(it.status) || 0) + 1);
const review = items.filter((i) => i.status.includes('revisar'));

const lines = [];
lines.push('# Inventário estático de elementos interativos');
lines.push('');
lines.push('Gerado por `node scripts/audit-interactive.mjs --write`. **Análise estática: não prova comportamento.** Elementos criados em tempo de execução e delegação de eventos exigem revisão manual (ver `docs/AUDIT.md`).');
lines.push('');
lines.push('| Situação estática | Quantidade |');
lines.push('|---|---:|');
for (const [k, v] of [...byStatus.entries()].sort((a, b) => b[1] - a[1])) lines.push(`| ${k} | ${v} |`);
lines.push(`| **Total de elementos** | **${items.length}** |`);
lines.push('');
lines.push('## Elementos sem ligação estática (para revisão)');
lines.push('');
if (!review.length) lines.push('Nenhum.');
else {
  lines.push('| Linha | Tag | id | Rótulo | Situação |');
  lines.push('|---:|---|---|---|---|');
  for (const r of review) lines.push(`| ${r.line} | ${r.tag} | ${r.id || '—'} | ${r.label.replace(/\|/g, '/')} | ${r.status} |`);
}
lines.push('');
const report = lines.join('\n');

if (process.argv.includes('--write')) writeFileSync('docs/UI_INVENTORY.md', report, 'utf8');
console.log(JSON.stringify({ total: items.length, byStatus: Object.fromEntries(byStatus), review: review.map((r) => `L${r.line} <${r.tag}${r.id ? ' #' + r.id : ''}> ${r.label} [${r.status}]`) }, null, 1));
