-- #973 / #1261: one immediate Safety/Ops hold per (vehicle, reason). No backfill:
-- no ACTIVE rows in the authoritative table means no operational hold, not "documents ready".
BEGIN;

CREATE TABLE IF NOT EXISTS vehicle_operational_block (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id            UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  block_reason          TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'ACTIVE',
  applied_by_user_id    UUID REFERENCES users(id) ON DELETE RESTRICT,
  applied_by_service_id TEXT,
  effective_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_reason_note   TEXT,
  lifted_at             TIMESTAMPTZ,
  lifted_by_user_id     UUID REFERENCES users(id) ON DELETE RESTRICT,
  lifted_by_service_id  TEXT,
  lift_reason_note      TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT vehicle_operational_block_reason_check
    CHECK (block_reason IN ('SAFETY_HOLD', 'OWNERSHIP_DISPUTE', 'STOLEN_REPORTED', 'REGULATORY_HOLD')),
  CONSTRAINT vehicle_operational_block_status_check CHECK (status IN ('ACTIVE', 'LIFTED')),
  CONSTRAINT vehicle_operational_block_applied_actor_xor
    CHECK ((applied_by_user_id IS NOT NULL) <> (applied_by_service_id IS NOT NULL)),
  CONSTRAINT vehicle_operational_block_applied_reason_note_length_check
    CHECK (applied_reason_note IS NULL OR length(applied_reason_note) <= 512),
  CONSTRAINT vehicle_operational_block_lift_reason_note_length_check
    CHECK (lift_reason_note IS NULL OR length(lift_reason_note) <= 512),
  CONSTRAINT vehicle_operational_block_lifecycle_check CHECK (
    (status = 'ACTIVE' AND effective_at IS NOT NULL AND lifted_at IS NULL
      AND lifted_by_user_id IS NULL AND lifted_by_service_id IS NULL AND lift_reason_note IS NULL)
    OR
    (status = 'LIFTED' AND effective_at IS NOT NULL AND lifted_at IS NOT NULL
      AND lifted_at >= effective_at AND ((lifted_by_user_id IS NOT NULL) <> (lifted_by_service_id IS NOT NULL)))
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS vehicle_operational_block_one_active_per_reason_uq
  ON vehicle_operational_block (vehicle_id, block_reason) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_vehicle_operational_block_vehicle_status
  ON vehicle_operational_block (vehicle_id, status);

CREATE OR REPLACE FUNCTION vehicle_operational_block_guard_immutability()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.vehicle_id, NEW.block_reason, NEW.applied_by_user_id, NEW.applied_by_service_id,
         NEW.effective_at, NEW.applied_reason_note, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.vehicle_id, OLD.block_reason, OLD.applied_by_user_id, OLD.applied_by_service_id,
         OLD.effective_at, OLD.applied_reason_note, OLD.created_at) THEN
    RAISE EXCEPTION 'vehicle block application is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'LIFTED' AND
     ROW(NEW.status, NEW.lifted_at, NEW.lifted_by_user_id, NEW.lifted_by_service_id, NEW.lift_reason_note)
     IS DISTINCT FROM
     ROW(OLD.status, OLD.lifted_at, OLD.lifted_by_user_id, OLD.lifted_by_service_id, OLD.lift_reason_note) THEN
    RAISE EXCEPTION 'lifted vehicle block is terminal' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vehicle_operational_block_guard_immutability ON vehicle_operational_block;
CREATE TRIGGER trg_vehicle_operational_block_guard_immutability BEFORE UPDATE ON vehicle_operational_block
  FOR EACH ROW EXECUTE FUNCTION vehicle_operational_block_guard_immutability();
DROP TRIGGER IF EXISTS trg_vehicle_operational_block_updated_at ON vehicle_operational_block;
CREATE TRIGGER trg_vehicle_operational_block_updated_at BEFORE UPDATE ON vehicle_operational_block
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;
