-- ============================================================================
-- MIGRATION 2026-12-08: RBAC hardening, Super Admin, audit log, settings, indexes
-- Safe to run on an existing database: idempotent, preserves all records.
-- Run in Supabase Dashboard -> SQL Editor (as the postgres role).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. FIX PRIVILEGE ESCALATION IN handle_new_user()
--    Old trigger copied `role` from raw_user_meta_data, which the USER controls
--    at sign-up (supabase.auth.signUp({ options: { data: { role: 'super_admin' }}})).
--    It also ran on every auth.users UPDATE and overwrote admin-assigned roles.
--    New trigger: role always starts as 'viewer' and is never touched on UPDATE.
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
    'viewer',
    TRUE
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. PROFILES: role changes only through the server (service_role) or SQL editor
--    Old policy let any 'admin' UPDATE any profile, including setting
--    their own role to 'super_admin'.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Profiles updatable by super_admin and admin" ON public.profiles;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_sign_in_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.guard_profile_privileges()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- service_role (server API) and direct SQL (postgres) are trusted.
  IF COALESCE(
       NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
       current_setting('request.jwt.claim.role', true)
     ) IN ('authenticated', 'anon') THEN
    IF NEW.role IS DISTINCT FROM OLD.role OR NEW.active IS DISTINCT FROM OLD.active THEN
      RAISE EXCEPTION 'Role and status changes must go through the administration API';
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_privileges ON public.profiles;
CREATE TRIGGER trg_guard_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileges();

REVOKE EXECUTE ON FUNCTION public.guard_profile_privileges() FROM PUBLIC, anon, authenticated;

-- Users may update their own display name only (role/active blocked by trigger)
DROP POLICY IF EXISTS "Profiles self update" ON public.profiles;
CREATE POLICY "Profiles self update" ON public.profiles
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- current_user_role(): make SECURITY DEFINER + STABLE so RLS checks are cheap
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
-- 3. AUDIT LOG (administrative actions) — readable by super_admin only
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_email TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON public.audit_logs(action, created_at DESC);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Audit logs readable by super_admin" ON public.audit_logs;
CREATE POLICY "Audit logs readable by super_admin" ON public.audit_logs
  FOR SELECT TO authenticated USING (public.current_user_role() = 'super_admin');
-- No INSERT/UPDATE/DELETE policies: only the server (service_role) writes, nobody edits.

-- ----------------------------------------------------------------------------
-- 4. SYSTEM SETTINGS (key/value, super_admin managed through the API)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.system_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Settings readable by authenticated" ON public.system_settings;
CREATE POLICY "Settings readable by authenticated" ON public.system_settings
  FOR SELECT TO authenticated USING (true);

INSERT INTO public.system_settings (key, value) VALUES
  ('scanner', '{"cooldownMs": 3000, "minLength": 4, "maxInterKeyMs": 35, "terminator": "enter_or_tab", "formats": ["code_128","code_39","qr_code","ean_13","ean_8","upc_a","upc_e","itf","codabar","data_matrix"]}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 5. PERFORMANCE INDEXES (dashboard counts filter by direction/result + time)
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_access_logs_direction_time ON public.access_logs(direction, scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_access_logs_result_time ON public.access_logs(result, scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_students_status ON public.students(status);
CREATE INDEX IF NOT EXISTS idx_students_created_at ON public.students(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vehicles_created_at ON public.vehicles(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

-- ----------------------------------------------------------------------------
-- 6. SUPER ADMIN PROMOTION (SQL editor / service_role ONLY — never exposed)
--    Usage:  SELECT public.promote_to_super_admin('you@pup.edu.ph');
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.promote_to_super_admin(p_email TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  SELECT id INTO v_id FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'No auth user with email %', p_email;
  END IF;

  INSERT INTO public.profiles (id, full_name, role, active, email)
  VALUES (v_id, p_email, 'super_admin', TRUE, p_email)
  ON CONFLICT (id) DO UPDATE SET role = 'super_admin', active = TRUE, email = EXCLUDED.email;

  INSERT INTO public.audit_logs (actor_id, actor_role, action, target_type, target_id, details)
  VALUES (NULL, 'system', 'user.promote_super_admin', 'profile', v_id::TEXT, jsonb_build_object('email', p_email, 'via', 'sql'));

  RETURN 'Promoted ' || p_email || ' to super_admin';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promote_to_super_admin(TEXT) FROM PUBLIC, anon, authenticated;

-- Backfill profile emails for the user-management screen
UPDATE public.profiles p SET email = u.email
FROM auth.users u WHERE u.id = p.id AND p.email IS DISTINCT FROM u.email;

-- ----------------------------------------------------------------------------
-- 7. process_gate_scan: also match rfid_uid for keyboard-emulating RFID
--    readers, and deny plate scans for expired vehicle passes.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_gate_scan(
  p_credential TEXT,
  p_type TEXT,
  p_gate_code TEXT,
  p_direction TEXT,
  p_device_event_id TEXT DEFAULT NULL,
  p_scanned_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_gate RECORD;
  v_student RECORD;
  v_vehicle RECORD;
  v_last_scan TIMESTAMPTZ;
  v_result TEXT;
  v_denial_reason TEXT := NULL;
  v_log_id UUID;
  v_event_id TEXT;
  v_norm_credential TEXT;
BEGIN
  -- Normalize credential
  v_norm_credential := UPPER(TRIM(p_credential));

  -- 1. Find gate
  SELECT * INTO v_gate FROM public.gates WHERE gate_code = p_gate_code AND active = TRUE LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'action', 'KEEP_CLOSED',
      'reason', 'INVALID_OR_INACTIVE_GATE'
    );
  END IF;

  -- 2. Find person by credential. The declared type decides the FIRST column
  --    tried; every credential column is then checked, so keyboard-emulating
  --    RFID readers (sent as 'barcode') also match rfid_uid.
  IF LOWER(p_type) = 'rfid' THEN
    SELECT * INTO v_student FROM public.students WHERE rfid_uid = v_norm_credential LIMIT 1;
  ELSE
    SELECT * INTO v_student FROM public.students WHERE qr_code = v_norm_credential LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    SELECT * INTO v_student FROM public.students WHERE student_number = v_norm_credential LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    SELECT * INTO v_student FROM public.students
    WHERE rfid_uid = v_norm_credential OR qr_code = v_norm_credential LIMIT 1;
  END IF;

  -- Check if credential corresponds to vehicle plate number directly
  IF NOT FOUND THEN
    SELECT * INTO v_vehicle FROM public.vehicles WHERE UPPER(REPLACE(plate_number, ' ', '')) = UPPER(REPLACE(v_norm_credential, ' ', '')) AND is_active = TRUE LIMIT 1;
    IF FOUND THEN
      SELECT * INTO v_student FROM public.students WHERE id = v_vehicle.student_id LIMIT 1;
    END IF;
  ELSE
    -- Try finding associated vehicle for this student
    SELECT * INTO v_vehicle FROM public.vehicles WHERE student_id = v_student.id AND is_active = TRUE LIMIT 1;
  END IF;

  -- 3. Validate student existence and active status
  IF v_student.id IS NULL THEN
    v_result := 'denied';
    v_denial_reason := 'CREDENTIAL_NOT_FOUND';
  ELSIF v_student.status <> 'active' THEN
    v_result := 'denied';
    v_denial_reason := 'STUDENT_' || UPPER(v_student.status);
  ELSIF v_vehicle.id IS NOT NULL AND v_vehicle.valid_until IS NOT NULL AND v_vehicle.valid_until < CURRENT_DATE
        AND v_norm_credential = UPPER(REPLACE(v_vehicle.plate_number, ' ', '')) THEN
    v_result := 'denied';
    v_denial_reason := 'VEHICLE_PASS_EXPIRED';
  ELSE
    -- 4. Check for duplicate scan cooldown (prevent double tap within 3.5 seconds)
    SELECT scanned_at INTO v_last_scan
    FROM public.access_logs
    WHERE student_id = v_student.id
      AND gate_id = v_gate.id
      AND scanned_at >= (p_scanned_at - INTERVAL '3.5 seconds')
    ORDER BY scanned_at DESC
    LIMIT 1;

    IF FOUND THEN
      v_result := 'duplicate';
      v_denial_reason := 'DUPLICATE_SCAN_COOLDOWN';
    ELSE
      v_result := 'allowed';
    END IF;
  END IF;

  -- Generate device event id if null
  v_event_id := COALESCE(p_device_event_id, v_gate.gate_code || '-' || EXTRACT(EPOCH FROM p_scanned_at)::BIGINT || '-' || SUBSTRING(gen_random_uuid()::TEXT FROM 1 FOR 6));

  -- 5. Insert Access Log (Idempotent using device_event_id)
  INSERT INTO public.access_logs (
    student_id,
    vehicle_id,
    gate_id,
    direction,
    credential_type,
    credential_value,
    result,
    denial_reason,
    device_event_id,
    scanned_at,
    created_at
  ) VALUES (
    v_student.id,
    v_vehicle.id,
    v_gate.id,
    LOWER(p_direction),
    LOWER(p_type),
    v_norm_credential,
    v_result,
    v_denial_reason,
    v_event_id,
    p_scanned_at,
    NOW()
  )
  ON CONFLICT (device_event_id) DO NOTHING
  RETURNING id INTO v_log_id;

  -- 6. If authorized, atomically update student_presence
  IF v_result = 'allowed' THEN
    INSERT INTO public.student_presence (
      student_id,
      current_status,
      last_gate_id,
      last_scan_at,
      updated_at
    ) VALUES (
      v_student.id,
      CASE WHEN LOWER(p_direction) = 'entry' THEN 'inside' ELSE 'outside' END,
      v_gate.id,
      p_scanned_at,
      NOW()
    )
    ON CONFLICT (student_id) DO UPDATE SET
      current_status = EXCLUDED.current_status,
      last_gate_id = EXCLUDED.last_gate_id,
      last_scan_at = EXCLUDED.last_scan_at,
      updated_at = NOW();
  END IF;

  -- 7. Update gate heartbeat
  UPDATE public.gates SET last_seen_at = NOW() WHERE id = v_gate.id;

  -- Return structured response
  RETURN jsonb_build_object(
    'allowed', (v_result = 'allowed'),
    'action', CASE WHEN v_result = 'allowed' THEN 'OPEN' ELSE 'KEEP_CLOSED' END,
    'result', v_result,
    'reason', v_denial_reason,
    'student', CASE WHEN v_student.id IS NOT NULL THEN jsonb_build_object(
      'id', v_student.id,
      'studentNumber', v_student.student_number,
      'fullName', v_student.first_name || ' ' || COALESCE(v_student.middle_name || ' ', '') || v_student.last_name,
      'personType', COALESCE(v_student.person_type, 'student'),
      'department', v_student.department,
      'course', v_student.course,
      'yearLevel', v_student.year_level,
      'status', v_student.status
    ) ELSE NULL END,
    'vehicle', CASE WHEN v_vehicle.id IS NOT NULL THEN jsonb_build_object(
      'plateNumber', v_vehicle.plate_number,
      'brandModel', v_vehicle.brand_model,
      'type', v_vehicle.vehicle_type
    ) ELSE NULL END,
    'gate', jsonb_build_object(
      'code', v_gate.gate_code,
      'name', v_gate.gate_name,
      'direction', p_direction
    ),
    'deviceEventId', v_event_id,
    'timestamp', p_scanned_at
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.process_gate_scan(TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_gate_scan(TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

COMMIT;
