# pgmq 1.5.1 (vendored)

`pgmq.control` and `pgmq--1.5.1.sql` are the unmodified extension files from pgmq 1.5.1, the version hosted memr.io runs
(taken from `public.ecr.aws/supabase/postgres:17.12.0.000`). pgmq is pure SQL here (no compiled library), so it is
copied as is. Upstream: https://github.com/pgmq/pgmq (PostgreSQL License). Vendored so the image builds offline and
reproducibly; bump together with hosted.
