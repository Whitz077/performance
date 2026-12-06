/* Auditoria ESTÁTICA do esquema Supabase (public/schema.sql) e das chamadas do app.
   Isto NÃO prova o isolamento em um Postgres real: para isso execute supabase/tests/rls_isolation.sql
   em um banco descartável (ver docs/SECURITY.md). Aqui garantimos que o esquema declarado contém as
   proteções e que o frontend não usa segredos nem consultas sem filtro de dono. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const raw = readFileSync(new URL('../public/schema.sql', import.meta.url), 'utf8');
const sql = raw.replace(/--.*$/gm, '');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const EXPECTED_TABLES = ['loop_health_records', 'loop_sleep_blocks', 'metrics', 'profiles'];
const tables = [...sql.matchAll(/create table if not exists public\.(\w+)/g)].map((m) => m[1]).sort();
const policies = [...sql.matchAll(/create policy "([^"]+)" on public\.(\w+)\s+for (select|insert|update|delete)([^;]*);/g)]
  .map((m) => ({ name: m[1], table: m[2], cmd: m[3], body: m[4].replace(/\s+/g, ' ').trim() }));

test('as tabelas auditadas são exatamente as esperadas', () => {
  assert.deepEqual(tables, EXPECTED_TABLES);
});

test('RLS habilitado em TODAS as tabelas', () => {
  for (const t of EXPECTED_TABLES) assert.match(sql, new RegExp('alter table public\\.' + t + '\\s+enable row level security'), t + ' sem RLS');
  const loop = sql.match(/alter table public\.loop_health_records enable row level security;\s*alter table public\.loop_sleep_blocks enable row level security;/);
  assert.ok(loop);
});

test('o papel anon não tem privilégios em nenhuma tabela', () => {
  for (const t of EXPECTED_TABLES) {
    const revoked = new RegExp('revoke all on table [^;]*public\\.' + t + '[^;]* from anon').test(sql);
    assert.ok(revoked, t + ': falta "revoke all … from anon"');
  }
  assert.doesNotMatch(sql, /grant [^;]* to anon/i);
  assert.doesNotMatch(sql, /grant [^;]* to public/i);
});

test('todas as políticas são "to authenticated" e filtram pelo dono com auth.uid()', () => {
  assert.ok(policies.length >= 14, 'políticas encontradas: ' + policies.length);
  for (const p of policies) {
    assert.match(p.body, /\bto authenticated\b/, p.name + ': sem "to authenticated"');
    assert.doesNotMatch(p.body, /\b(to anon|to public)\b/, p.name);
    assert.doesNotMatch(p.body, /\b(using|with check)\s*\(\s*true\s*\)/i, p.name + ': política permissiva');
    const ownerColumn = p.table === 'profiles' ? 'id' : 'user_id';
    assert.match(p.body, new RegExp('\\(select auth\\.uid\\(\\)\\) = ' + ownerColumn + '\\b'), p.name + ': sem filtro de dono');
  }
});

test('INSERT e UPDATE sempre têm WITH CHECK (não é possível gravar/mover linhas para outra conta)', () => {
  for (const p of policies.filter((x) => x.cmd === 'insert' || x.cmd === 'update')) assert.match(p.body, /with check/, p.name);
  for (const p of policies.filter((x) => x.cmd === 'update')) assert.match(p.body, /using/, p.name);
});

test('cada tabela tem políticas de leitura, inserção e atualização; metrics e histórico Loop também de exclusão', () => {
  const has = (table, cmd) => policies.some((p) => p.table === table && p.cmd === cmd);
  for (const t of EXPECTED_TABLES) for (const cmd of ['select', 'insert', 'update']) assert.ok(has(t, cmd), t + ' sem política ' + cmd);
  for (const t of ['metrics', 'loop_health_records', 'loop_sleep_blocks']) assert.ok(has(t, 'delete'), t + ' sem política delete');
  assert.equal(has('profiles', 'delete'), false, 'perfil só é removido em cascata com a conta (auth.users)');
});

test('idempotência no banco: histórico Loop tem chave primária (user_id, instante) e o app usa upsert com ignoreDuplicates na mesma chave', () => {
  assert.match(sql, /loop_health_records[\s\S]*?primary key \(user_id, timestamp\)/);
  assert.match(sql, /loop_sleep_blocks[\s\S]*?primary key \(user_id, inicio\)/);
  assert.match(html, /'loop_health_records', 'user_id,timestamp'/);
  assert.match(html, /'loop_sleep_blocks', 'user_id,inicio'/);
  assert.match(html, /\{ onConflict: entry\[1\], ignoreDuplicates: true \}/);
});

test('restrições de integridade do servidor estão presentes (faixas fisiológicas e FKs com cascade)', () => {
  assert.match(sql, /hrv_ms numeric\(6,2\) check \(hrv_ms between 0 and 500\)/);
  assert.match(sql, /rhr_bpm numeric\(5,2\) check \(rhr_bpm between 20 and 250\)/);
  assert.match(sql, /\"sleep_%\" smallint check/);
  assert.equal([...sql.matchAll(/references auth\.users\(id\) on delete cascade/g)].length, 4, 'as 4 tabelas apagam com a conta');
});

test('frontend: nenhum segredo de servidor; apenas a chave publicável', () => {
  assert.doesNotMatch(html, /service_role/i);
  assert.doesNotMatch(html, /sb_secret_/i);
  assert.doesNotMatch(html, /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, 'JWT embutido no código');
  assert.match(html, /publishableKey: 'sb_publishable_/);
});

test('frontend: toda escrita/exclusão em tabelas de dados filtra também por user_id (defesa em profundidade além do RLS)', () => {
  const ops = [...html.matchAll(/client\.from\('(metrics|profiles)'\)\.(update|delete)\(/g)];
  assert.ok(ops.length >= 2);
  for (const m of ops) {
    const trecho = html.slice(m.index, m.index + 220);
    assert.match(trecho, /\.eq\('(user_id|id)', ctx\.id\)/, 'sem filtro de dono em: ' + trecho.slice(0, 90));
  }
});

test('frontend: troca/saída de conta isola o cache local por usuário', () => {
  assert.match(html, /const CACHE_PREFIX = 'performance-elite\.user\.v1\.'/);
  assert.match(html, /memory = nextId \? loadData\(nextId\) : emptyData\(\)/);
  assert.match(html, /epoch \+= 1;\s*syncTask = null;/);
});
