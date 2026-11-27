-- ============================================================================
-- CLOUD CONTROLLER (PLUS B EDITION) HARDWARE TELEMETRY & COMMAND QUEUE
-- Run this in Supabase SQL Editor if upgrading an existing database:
-- https://supabase.com/dashboard/project/tofarumlqlkpwlrfzhwt/sql/new
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.hardware_controllers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial TEXT UNIQUE NOT NULL,
  controller_id TEXT,
  gate_code TEXT DEFAULT 'GATE-01',
  protocol_mode TEXT DEFAULT 'http',
  ip_address TEXT,
  mac_address TEXT,
  firmware_ver TEXT,
  status_hex TEXT DEFAULT '00',
  input_hex TEXT DEFAULT '0000',
  temp1 NUMERIC,
  hum1 NUMERIC,
  temp2 NUMERIC,
  hum2 NUMERIC,
  last_heartbeat_at TIMESTAMPTZ DEFAULT NOW(),
  raw_telemetry JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hardware_controllers_gate ON public.hardware_controllers(gate_code);
CREATE INDEX IF NOT EXISTS idx_hardware_controllers_hb ON public.hardware_controllers(last_heartbeat_at DESC);

CREATE TABLE IF NOT EXISTS public.hardware_commands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gate_code TEXT NOT NULL DEFAULT 'GATE-01',
  controller_serial TEXT,
  command_type TEXT NOT NULL DEFAULT 'open',
  relay_index INTEGER NOT NULL DEFAULT 0,
  acs_res TEXT DEFAULT '1',
  duration_sec INTEGER DEFAULT 1,
  payload_json JSONB,
  source TEXT DEFAULT 'system',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'acked', 'failed', 'expired')),
  ack_message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  dispatched_at TIMESTAMPTZ,
  acked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_hardware_commands_status ON public.hardware_commands(status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_hardware_commands_gate ON public.hardware_commands(gate_code, created_at DESC);

ALTER TABLE public.hardware_controllers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hardware_commands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Hardware controllers readable by authenticated users" ON public.hardware_controllers;
CREATE POLICY "Hardware controllers readable by authenticated users" ON public.hardware_controllers
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Hardware commands readable by authenticated users" ON public.hardware_commands;
CREATE POLICY "Hardware commands readable by authenticated users" ON public.hardware_commands
  FOR SELECT TO authenticated USING (true);

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.hardware_controllers;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.hardware_commands;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
