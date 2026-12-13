-- Used unchanged by /readyz and the migration replay gate. Compare complete PG16
-- catalog renderings: a correctly named but weakened CHECK must not admit traffic.
SELECT EXISTS (
  SELECT FROM pg_class b
  WHERE b.oid = to_regclass('public.vehicle_operational_block') AND b.relkind = 'r'
    AND NOT b.relrowsecurity
    AND has_schema_privilege(current_user, b.relnamespace, 'USAGE')
    -- Exactly the two columns read by EXISTS ACTIVE. Column-level SELECT is enough;
    -- checking table ownership or the migrator's privileges would miss a broken app role.
    AND (SELECT count(*) FROM pg_attribute a
         WHERE a.attrelid = b.oid AND a.attname IN ('vehicle_id', 'status') AND NOT a.attisdropped
           AND has_column_privilege(current_user, b.oid, a.attnum, 'SELECT')) = 2
    AND NOT EXISTS (
      SELECT FROM (VALUES
        ('id', 'uuid', true), ('vehicle_id', 'uuid', true), ('block_reason', 'text', true),
        ('status', 'text', true), ('applied_by_user_id', 'uuid', false),
        ('applied_by_service_id', 'text', false), ('effective_at', 'timestamp with time zone', true),
        ('applied_reason_note', 'text', false), ('lifted_at', 'timestamp with time zone', false),
        ('lifted_by_user_id', 'uuid', false), ('lifted_by_service_id', 'text', false),
        ('lift_reason_note', 'text', false), ('created_at', 'timestamp with time zone', true),
        ('updated_at', 'timestamp with time zone', true)
      ) AS required(col, sql_type, not_null)
      WHERE NOT EXISTS (
        SELECT FROM pg_attribute a WHERE a.attrelid = b.oid AND a.attname = required.col
          AND NOT a.attisdropped AND format_type(a.atttypid, a.atttypmod) = required.sql_type
          AND a.attnotnull = required.not_null
      )
    )
    AND EXISTS (
      SELECT FROM pg_constraint k WHERE k.conrelid = b.oid AND k.contype = 'p'
        AND k.conname = 'vehicle_operational_block_pkey' AND pg_get_constraintdef(k.oid) = 'PRIMARY KEY (id)'
    )
    AND NOT EXISTS (
      SELECT FROM (VALUES
        ('status_check', $$CHECK ((status = ANY (ARRAY['ACTIVE'::text, 'LIFTED'::text])))$$),
        ('reason_check', $$CHECK ((block_reason = ANY (ARRAY['SAFETY_HOLD'::text, 'OWNERSHIP_DISPUTE'::text, 'STOLEN_REPORTED'::text, 'REGULATORY_HOLD'::text])))$$),
        ('applied_actor_xor', 'CHECK (((applied_by_user_id IS NOT NULL) <> (applied_by_service_id IS NOT NULL)))'),
        ('applied_reason_note_length_check', 'CHECK (((applied_reason_note IS NULL) OR (length(applied_reason_note) <= 512)))'),
        ('lift_reason_note_length_check', 'CHECK (((lift_reason_note IS NULL) OR (length(lift_reason_note) <= 512)))'),
        ('lifecycle_check',
          $$CHECK ((((status = 'ACTIVE'::text) AND (effective_at IS NOT NULL) AND (lifted_at IS NULL)$$
          || ' AND (lifted_by_user_id IS NULL) AND (lifted_by_service_id IS NULL) AND (lift_reason_note IS NULL))'
          || $$ OR ((status = 'LIFTED'::text) AND (effective_at IS NOT NULL) AND (lifted_at IS NOT NULL)$$
          || ' AND (lifted_at >= effective_at) AND ((lifted_by_user_id IS NOT NULL) <> (lifted_by_service_id IS NOT NULL)))))')
      ) AS required(suffix, definition)
      WHERE NOT EXISTS (
        SELECT FROM pg_constraint k WHERE k.conrelid = b.oid AND k.contype = 'c' AND k.convalidated
          AND k.conname = 'vehicle_operational_block_' || required.suffix
          AND pg_get_constraintdef(k.oid) = required.definition
      )
    )
    AND NOT EXISTS (
      SELECT FROM (VALUES
        ('vehicle_id', 'public.vehicles'), ('applied_by_user_id', 'public.users'), ('lifted_by_user_id', 'public.users')
      ) AS required(col, target)
      WHERE NOT EXISTS (
        SELECT FROM pg_constraint k
        JOIN pg_attribute src ON src.attrelid = k.conrelid AND k.conkey = ARRAY[src.attnum]
        JOIN pg_attribute dst ON dst.attrelid = k.confrelid AND k.confkey = ARRAY[dst.attnum]
        WHERE k.conrelid = b.oid AND k.contype = 'f' AND k.convalidated AND k.confdeltype = 'r'
          AND k.conname = 'vehicle_operational_block_' || required.col || '_fkey'
          AND src.attname = required.col AND k.confrelid = to_regclass(required.target) AND dst.attname = 'id'
      )
    )
    AND EXISTS (
      SELECT FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
      WHERE i.indrelid = b.oid AND idx.relname = 'vehicle_operational_block_one_active_per_reason_uq'
        AND i.indisunique AND i.indisvalid AND i.indisready AND i.indnkeyatts = 2
        AND pg_get_indexdef(idx.oid, 1, true) = 'vehicle_id' AND pg_get_indexdef(idx.oid, 2, true) = 'block_reason'
        AND pg_get_expr(i.indpred, i.indrelid) = $$(status = 'ACTIVE'::text)$$
    )
    AND NOT EXISTS (
      SELECT FROM (VALUES
        ('trg_vehicle_operational_block_guard_immutability', 'public.vehicle_operational_block_guard_immutability()'),
        ('trg_vehicle_operational_block_updated_at', 'public.set_updated_at()')
      ) AS required(name, func)
      WHERE NOT EXISTS (
        SELECT FROM pg_trigger t WHERE t.tgrelid = b.oid AND t.tgname = required.name
          AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A') AND t.tgtype = 19 -- BEFORE UPDATE FOR EACH ROW
          AND t.tgfoid = to_regprocedure(required.func)
      )
    )
)
