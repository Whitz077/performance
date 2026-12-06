-- Teste de ISOLAMENTO REAL das políticas RLS (autorização NEGATIVA incluída).
-- NÃO é executado pelo CI automático: exige um Postgres com o esquema Supabase (schema `auth`) e o arquivo
-- public/schema.sql aplicado. Rode em um banco DESCARTÁVEL (Supabase local `supabase start` ou branch):
--     psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_isolation.sql
-- Tudo roda dentro de uma transação que termina em ROLLBACK (nada é persistido).
begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'a@isolamento.invalid'),
  ('00000000-0000-0000-0000-0000000000b1', 'b@isolamento.invalid')
on conflict (id) do nothing;

create or replace function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  set local role authenticated;
end $$;

-- A grava os próprios dados.
select pg_temp.act_as('00000000-0000-0000-0000-0000000000a1');
insert into public.profiles (id) values ('00000000-0000-0000-0000-0000000000a1');
insert into public.metrics (id, user_id, hrv_ms, rhr_bpm) values ('11111111-1111-1111-1111-1111111111a1', '00000000-0000-0000-0000-0000000000a1', 55, 50);
insert into public.loop_health_records (user_id, timestamp, fc) values ('00000000-0000-0000-0000-0000000000a1', 1760000000000, 60);
insert into public.loop_sleep_blocks (user_id, inicio, fim, duracao_seg, tipo) values ('00000000-0000-0000-0000-0000000000a1', 1760000000000, 1760000600000, 600, 241);

-- B não enxerga, não altera, não apaga e não insere em nome de A.
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-0000000000b1');
do $$
declare n int;
begin
  select count(*) into n from public.profiles;            if n <> 0 then raise exception 'FALHA: B leu perfil de A (%)', n; end if;
  select count(*) into n from public.metrics;             if n <> 0 then raise exception 'FALHA: B leu métricas de A (%)', n; end if;
  select count(*) into n from public.loop_health_records; if n <> 0 then raise exception 'FALHA: B leu saúde de A (%)', n; end if;
  select count(*) into n from public.loop_sleep_blocks;   if n <> 0 then raise exception 'FALHA: B leu sono de A (%)', n; end if;

  update public.metrics set hrv_ms = 1 where id = '11111111-1111-1111-1111-1111111111a1';
  get diagnostics n = row_count;                          if n <> 0 then raise exception 'FALHA: B atualizou métrica de A'; end if;
  delete from public.metrics where id = '11111111-1111-1111-1111-1111111111a1';
  get diagnostics n = row_count;                          if n <> 0 then raise exception 'FALHA: B apagou métrica de A'; end if;
  delete from public.loop_health_records where user_id = '00000000-0000-0000-0000-0000000000a1';
  get diagnostics n = row_count;                          if n <> 0 then raise exception 'FALHA: B apagou saúde de A'; end if;

  begin
    insert into public.metrics (user_id, hrv_ms) values ('00000000-0000-0000-0000-0000000000a1', 40);
    raise exception 'FALHA: B inseriu métrica em nome de A';
  exception when insufficient_privilege or check_violation then null;  -- esperado: violação de RLS
  end;
  begin
    update public.loop_sleep_blocks set user_id = '00000000-0000-0000-0000-0000000000b1';  -- tentar "roubar" a linha
    get diagnostics n = row_count; if n <> 0 then raise exception 'FALHA: B moveu bloco de sono de A'; end if;
  exception when insufficient_privilege or check_violation then null;
  end;
end $$;

-- anon não tem acesso a nada.
reset role;
set local role anon;
do $$
begin
  begin perform 1 from public.metrics limit 1; raise exception 'FALHA: anon leu metrics';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.loop_health_records limit 1; raise exception 'FALHA: anon leu loop_health_records';
  exception when insufficient_privilege then null; end;
end $$;

-- A ainda enxerga e pode apagar o PRÓPRIO histórico (direito de exclusão).
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-0000000000a1');
do $$
declare n int;
begin
  select count(*) into n from public.metrics;             if n <> 1 then raise exception 'FALHA: A deveria ver 1 métrica, viu %', n; end if;
  delete from public.loop_health_records where user_id = auth.uid();
  get diagnostics n = row_count;                          if n <> 1 then raise exception 'FALHA: A não conseguiu apagar o próprio histórico'; end if;
end $$;

reset role;
select 'RLS: isolamento entre contas verificado (autorização positiva e negativa)' as resultado;
rollback;
