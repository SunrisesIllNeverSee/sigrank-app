#!/usr/bin/env bash
# Disposable local PostgreSQL only. Never connects to production.
set -euo pipefail
export PATH="${PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}:$PATH"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
D="$(mktemp -d)"
PORT="${PGPORT_TEST:-55446}"
trap 'pg_ctl -D "$D/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$D"' EXIT
initdb -D "$D/data" -U postgres -A trust >/dev/null
pg_ctl -D "$D/data" -o "-p $PORT -k $D -c listen_addresses=" -l "$D/log" -w start >/dev/null
q() { psql -X -q -v ON_ERROR_STOP=1 -h "$D" -p "$PORT" -U postgres "$@"; }
q <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE TABLE public.exchange_signals(id text PRIMARY KEY, status text, visibility text, current_revision int);
CREATE TABLE public.exchange_signal_revisions(signal_id text REFERENCES public.exchange_signals(id), revision int, published_at timestamptz, canonical_document jsonb);
ALTER TABLE public.exchange_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_signal_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_read_published_signals ON public.exchange_signals FOR SELECT USING (status IN ('published','paused','closed','expired','withdrawn') AND visibility = 'public');
CREATE POLICY public_read_published_revisions ON public.exchange_signal_revisions FOR SELECT USING (published_at IS NOT NULL);
GRANT SELECT ON public.exchange_signals,public.exchange_signal_revisions TO anon,authenticated,service_role;
INSERT INTO public.exchange_signals VALUES ('public','published','public',2),('private','published','private',1),('draft','draft','public',1),('participants','published','participants_only',1),('publisher','published','publisher_visible',1);
INSERT INTO public.exchange_signal_revisions
SELECT id,1,now(),'{"participation":{"visibility":"public"}}' FROM public.exchange_signals;
UPDATE public.exchange_signal_revisions SET canonical_document='{"participation":{"visibility":"private"}}' WHERE signal_id='public' AND revision=1;
INSERT INTO public.exchange_signal_revisions VALUES ('public',2,now(),'{"participation":{"visibility":"public"}}'),('public',3,now(),'{"participation":{"visibility":"public"}}'),('public',0,NULL,'{"participation":{"visibility":"public"}}');
SQL
M="$ROOT/supabase/migrations/20261201224906_exchange_signal_revision_visibility.sql"
q -f "$M"
q -f "$M"
for role in anon authenticated service_role; do
  expected=1; if [ "$role" = service_role ]; then expected=8; fi
  got="$(q -At -c "SET ROLE $role; SELECT count(*) FROM public.exchange_signal_revisions;")"
  test "$got" = "$expected" || { echo "$role expected $expected got $got"; exit 1; }
  if [ "$role" != service_role ]; then
    got="$(q -At -c "SET ROLE $role; SELECT signal_id || ':' || revision FROM public.exchange_signal_revisions;")"
    test "$got" = "public:2"
  fi
  echo "$role PASS"
done
echo "Exchange revision RLS PASS (including idempotent reapply)"

