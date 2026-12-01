-- What the Rust tests do not touch directly: that the database image really provides what the hosted migrations lean on,
-- at the versions hosted runs. Raises (and stops) on the first thing that is wrong. Run by db/test.sh.
\set ON_ERROR_STOP on
set client_min_messages = warning;
do $$
declare q bigint; got int; vec real[] := array_fill(0.1::real, array[384]); d float8;
begin
  -- versions: the same as hosted memr.io (bump the image and hosted together)
  assert (select extversion from pg_extension where extname = 'vector') = '0.8.2',  'pgvector must be 0.8.2';
  -- upstream pg_cron v1.6.4 reports extension version 1.6; Supabase labels the same schema 1.6.4 (its own upgrade script
  -- says "1.6 and 1.6.4 are schema-identical")
  assert (select extversion from pg_extension where extname = 'pg_cron') in ('1.6', '1.6.4'), 'pg_cron must be 1.6 (release 1.6.4)';
  assert (select extversion from pg_extension where extname = 'pgmq') = '1.5.1',    'pgmq must be 1.5.1';
  assert exists (select 1 from pg_extension where extname = 'pgcrypto'),             'pgcrypto missing';
  assert current_setting('shared_preload_libraries') like '%pg_cron%',               'pg_cron must be preloaded';
  assert current_setting('server_version') like '17.%',                               'PostgreSQL 17';
  assert current_setting('jit') = 'off',                                              'JIT is removed from the image and must be off';
  assert current_setting('search_path') like '%extensions%',                         'postgres role needs the extensions schema on its search_path';

  -- roles the migrations and row-level security name
  assert (select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) = 3, 'roles missing';
  assert (select rolbypassrls from pg_roles where rolname = 'service_role'),          'service_role must bypass RLS';
  assert not (select rolbypassrls from pg_roles where rolname = 'authenticated'),     'authenticated must not bypass RLS';

  -- pgmq: the embedding queue is a real queue (hosted triggers enqueue on every write)
  perform pgmq.create('image_check');
  q := pgmq.send('image_check', '{"hello": "world"}'::jsonb);
  select count(*) into got from pgmq.read('image_check', 30, 1);
  assert got = 1, 'pgmq read';
  assert pgmq.delete('image_check', q), 'pgmq delete';
  perform pgmq.drop_queue('image_check');

  -- pgvector: the vector type and cosine distance (384 dimensions, as hosted embeddings)
  d := (vec::extensions.vector(384) <=> array_fill(0.2::real, array[384])::extensions.vector(384));
  assert abs(d) < 1e-6, 'identical directions must have cosine distance 0';

  -- pg_cron: schedulable (the hosted migrations schedule jobs; selfhost.sql removes them)
  perform cron.schedule('image-check', '* * * * *', 'select 1');
  assert exists (select 1 from cron.job where jobname = 'image-check'), 'cron.schedule';
  perform cron.unschedule('image-check');
  assert not exists (select 1 from cron.job where jobname like 'memr-%'), 'hosted memr-* jobs must have been removed (selfhost.sql)';
end $$;

-- pg_net is a stub: reaching it fails loudly...
do $$ begin
  begin perform net.http_post('http://127.0.0.1/'); raise exception 'the stub should have raised';
  exception when others then assert sqlerrm like '%not available in a self-hosted memr install%', sqlerrm; end;
end $$;

-- ...and the hosted functions that would call it never get that far: no vault, so they return at once, doing nothing.
select private.email_kick(), private.embedding_kick(), private.pictures_kick(false), private.pictures_kick(true);
select private.rate_prune();
\echo image ok: pgvector 0.8.2, pg_cron 1.6, pgmq 1.5.1, pgcrypto, roles, search_path, stub pg_net
