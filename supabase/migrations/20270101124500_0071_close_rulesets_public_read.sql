-- 0071_close_rulesets_public_read.sql
--
-- Access correction only: public.rulesets was readable without signing in.
-- No row, column, weight, formula or threshold changes here.
--
-- Nothing legitimate used that access. No app code, view, function, foreign
-- key, trigger, publication or scheduled job reads the table; scoring reads its
-- rules from the application code. service_role and postgres keep access.
--
-- ruleset_versions is a separate table and is not touched.
--
-- Rollback (restores exactly the access that existed before):
--   GRANT SELECT ON public.rulesets TO anon, authenticated;
--   CREATE POLICY p_rulesets_public_select ON public.rulesets
--     FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS p_rulesets_public_select ON public.rulesets;
REVOKE SELECT ON public.rulesets FROM anon, authenticated;
