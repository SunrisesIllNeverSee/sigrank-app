-- Public revisions inherit the parent Signal visibility boundary.
-- Do not expose uncommitted or historically private revisions through PostgREST.
DROP POLICY IF EXISTS public_read_published_revisions ON public.exchange_signal_revisions;
CREATE POLICY public_read_published_revisions
ON public.exchange_signal_revisions FOR SELECT
USING (
  published_at IS NOT NULL
  AND canonical_document #>> '{participation,visibility}' = 'public'
  AND EXISTS (
    SELECT 1 FROM public.exchange_signals AS s
    WHERE s.id = exchange_signal_revisions.signal_id
      AND s.visibility = 'public'
      AND s.status IN ('published','paused','closed','expired','withdrawn')
      AND exchange_signal_revisions.revision <= s.current_revision
  )
);

