-- ============================================================================
-- MIGRATION 2026-12-09: retire the 'faculty' and 'viewer' account roles
-- Account roles are now: super_admin, admin, guard.
-- (Directory person types — student / faculty / staff / visitor — are NOT
--  affected; this only concerns login accounts in public.profiles.)
--
-- Run AFTER 20261208_rbac_super_admin.sql, in Supabase Dashboard -> SQL Editor.
-- Idempotent. No account or record is deleted.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Existing faculty / viewer accounts are kept but DEACTIVATED as 'guard'.
--    They cannot sign in until an admin reviews and re-activates them, so no
--    one silently gains scanner/gate access. Each change is audit-logged.
-- ----------------------------------------------------------------------------
WITH retired AS (
  SELECT id, role AS previous_role, active AS previously_active
  FROM public.profiles
  WHERE role IN ('faculty', 'viewer')
  FOR UPDATE
),
changed AS (
  UPDATE public.profiles p
     SET role = 'guard', active = FALSE
    FROM retired r
   WHERE p.id = r.id
  RETURNING p.id
)
INSERT INTO public.audit_logs (actor_role, action, target_type, target_id, details)
SELECT 'system',
       'user.role_retired',
       'profile',
       r.id::text,
       jsonb_build_object(
         'previous_role', r.previous_role,
         'previously_active', r.previously_active,
         'new_role', 'guard',
         'active', false,
         'migration', '20261209_retire_faculty_viewer_roles'
       )
FROM retired r
JOIN changed c ON c.id = r.id;

-- ----------------------------------------------------------------------------
-- 2. Only the three remaining roles are allowed in profiles.role
-- ----------------------------------------------------------------------------
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check CHECK (role IN ('super_admin', 'admin', 'guard'));

-- ----------------------------------------------------------------------------
-- 3. New sign-ups start DEACTIVATED (no access) instead of as 'viewer'.
--    Accounts created through Users page / create-super-admin script are
--    activated with their intended role by the server right after creation.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, role, active)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(NEW.raw_user_meta_data->>'full_name', ''), NEW.email),
    'guard',
    FALSE
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- Role of the caller, NULL when signed out or deactivated. SECURITY DEFINER so
-- it can read profiles from inside the profiles RLS policy without recursion.
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid() AND active = TRUE LIMIT 1;
$$;

-- ----------------------------------------------------------------------------
-- 4. RLS: "any signed-in user may read" was the viewer tier. Reads now require
--    an ACTIVE account with a role, so self-registered or deactivated accounts
--    cannot pull the directory/logs straight from the REST API.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Profiles readable by authenticated users" ON public.profiles;
DROP POLICY IF EXISTS "Profiles readable by active users" ON public.profiles;
CREATE POLICY "Profiles readable by active users" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR (SELECT public.current_user_role()) IS NOT NULL);

DROP POLICY IF EXISTS "Students readable by authenticated users" ON public.students;
DROP POLICY IF EXISTS "Students readable by active users" ON public.students;
CREATE POLICY "Students readable by active users" ON public.students
  FOR SELECT TO authenticated USING ((SELECT public.current_user_role()) IS NOT NULL);

DROP POLICY IF EXISTS "Students editable by admin or faculty" ON public.students;
DROP POLICY IF EXISTS "Students editable by admin or super_admin" ON public.students;
CREATE POLICY "Students editable by admin or super_admin" ON public.students
  FOR ALL TO authenticated
  USING ((SELECT public.current_user_role()) IN ('super_admin', 'admin'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('super_admin', 'admin'));

DROP POLICY IF EXISTS "Vehicles readable by authenticated users" ON public.vehicles;
DROP POLICY IF EXISTS "Vehicles readable by active users" ON public.vehicles;
CREATE POLICY "Vehicles readable by active users" ON public.vehicles
  FOR SELECT TO authenticated USING ((SELECT public.current_user_role()) IS NOT NULL);

DROP POLICY IF EXISTS "Gates readable by authenticated users" ON public.gates;
DROP POLICY IF EXISTS "Gates readable by active users" ON public.gates;
CREATE POLICY "Gates readable by active users" ON public.gates
  FOR SELECT TO authenticated USING ((SELECT public.current_user_role()) IS NOT NULL);

DROP POLICY IF EXISTS "Logs readable by authenticated users" ON public.access_logs;
DROP POLICY IF EXISTS "Logs readable by active users" ON public.access_logs;
CREATE POLICY "Logs readable by active users" ON public.access_logs
  FOR SELECT TO authenticated USING ((SELECT public.current_user_role()) IS NOT NULL);

DROP POLICY IF EXISTS "Presence readable by authenticated users" ON public.student_presence;
DROP POLICY IF EXISTS "Presence readable by active users" ON public.student_presence;
CREATE POLICY "Presence readable by active users" ON public.student_presence
  FOR SELECT TO authenticated USING ((SELECT public.current_user_role()) IS NOT NULL);

DROP POLICY IF EXISTS "Gate actions readable by authenticated users" ON public.gate_actions;
DROP POLICY IF EXISTS "Gate actions readable by active users" ON public.gate_actions;
CREATE POLICY "Gate actions readable by active users" ON public.gate_actions
  FOR SELECT TO authenticated USING ((SELECT public.current_user_role()) IS NOT NULL);

COMMIT;

-- Check afterwards (should list only super_admin / admin / guard):
--   SELECT role, active, count(*) FROM public.profiles GROUP BY 1, 2 ORDER BY 1, 2;
