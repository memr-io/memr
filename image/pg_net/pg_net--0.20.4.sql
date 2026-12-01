-- A stub, not pg_net. Hosted memr.io makes HTTP calls from the database (pg_net) to wake its Edge Functions: emails,
-- embeddings, pictures. Self-hosted has none of those functions; the Rust service does that work itself. The hosted
-- migrations still `create extension pg_net`, and their kick functions check that it exists, so it must be creatable.
-- Those functions also need vault secrets before they would ever call net.http_post, and self-hosted has none, so
-- they return early. If anything does reach this, it fails loudly instead of silently doing nothing.
create schema if not exists net;

create function net.http_post(
  url text,
  body jsonb default '{}'::jsonb,
  params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb,
  timeout_milliseconds integer default 5000
) returns bigint language plpgsql as $$
begin
  raise exception 'pg_net is not available in a self-hosted memr install';
end
$$;
