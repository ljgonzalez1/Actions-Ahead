-- Backup coordination is deliberately outside the published application tables.
-- NOTIFY is delivered only if the writing transaction commits.
CREATE TABLE IF NOT EXISTS public.backup_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  generation bigint NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'initializing',
  last_success_at timestamptz,
  last_source_lsn pg_lsn,
  last_replayed_lsn pg_lsn,
  stalled_since timestamptz,
  error_code text,
  pending_bytes bigint,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.backup_control(singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.backup_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS backup_activity_recorded_idx ON public.backup_activity (recorded_at);

CREATE OR REPLACE FUNCTION public.action_plan_backup_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- NOTIFY is transaction-aware: aborts cannot wake the backup worker.
  INSERT INTO public.backup_activity DEFAULT VALUES;
  PERFORM pg_notify('action_plan_backup_commit', 'changed');
  RETURN NULL;
END $$;

-- Register a trigger on each application table. Exclude backup control,
-- migration bookkeeping and SQL-system objects. Trigger names are fixed.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND c.relname NOT LIKE 'backup_%'
      AND c.relname NOT IN ('kysely_migration','kysely_migration_lock')
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS action_plan_backup_change ON public.%I', r.name);
    EXECUTE format('CREATE TRIGGER action_plan_backup_change AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.action_plan_backup_notify()', r.name);
  END LOOP;
END $$;

-- Durable, unique alert claims. Never publish monitoring/alert tables to a backup
-- because the subscriber must not send notifications itself.
CREATE TABLE IF NOT EXISTS public.backup_alert_claims (
  episode text NOT NULL,
  interval_number bigint NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  result text NOT NULL DEFAULT 'claimed',
  PRIMARY KEY (episode,interval_number)
);
