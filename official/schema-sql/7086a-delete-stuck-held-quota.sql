-- 7086a: sealed-test one-time DELETE of stuck held runtime quota units (+ orphan reservations)
-- authorized_by pt2804u / pt2805u. Skip active_share / charged / waived.
-- FK order: units first (refs reservations), then reservations with no remaining children.
-- Triggers: reservation DELETE blocked only if prebind/absence/retired; candidates have none.

SET LOCAL ROLE website_app_owner;

CREATE TEMP TABLE _7086a_held_targets ON COMMIT DROP AS
SELECT u.account_id, u.operation_id, u.attempt_id, u.resource, u.ordinal
FROM local_sandbox.website_quota_runtime_units u
LEFT JOIN local_sandbox.website_quota_hold_charges ch
  ON ch.account_id=u.account_id AND ch.operation_id=u.operation_id AND ch.attempt_id=u.attempt_id
 AND ch.resource=u.resource AND ch.ordinal=u.ordinal
LEFT JOIN local_sandbox.website_quota_hold_waivers wv
  ON wv.account_id=u.account_id AND wv.operation_id=u.operation_id AND wv.attempt_id=u.attempt_id
 AND wv.resource=u.resource AND wv.ordinal=u.ordinal
LEFT JOIN local_sandbox.website_pp_rw_state_v1 st
  ON st.account_id=u.account_id
WHERE u.state='held'
  AND ch.operation_id IS NULL
  AND wv.operation_id IS NULL
  AND (st.active_share_id IS DISTINCT FROM u.operation_id);

DO $$
DECLARE
  n_units integer;
  n_res integer;
BEGIN
  SELECT count(*) INTO n_units FROM _7086a_held_targets;
  IF n_units = 0 THEN
    RAISE NOTICE '7086a: no held targets';
    RETURN;
  END IF;

  DELETE FROM local_sandbox.website_quota_runtime_units u
  USING _7086a_held_targets t
  WHERE u.account_id=t.account_id
    AND u.operation_id=t.operation_id
    AND u.resource=t.resource
    AND u.ordinal=t.ordinal
    AND u.state='held';

  GET DIAGNOSTICS n_units = ROW_COUNT;

  WITH doomed AS (
    SELECT DISTINCT t.account_id, t.operation_id, t.attempt_id
    FROM _7086a_held_targets t
    WHERE NOT EXISTS (
      SELECT 1 FROM local_sandbox.website_quota_runtime_units u
      WHERE u.account_id=t.account_id AND u.operation_id=t.operation_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM local_sandbox.website_quota_hold_charges ch
      WHERE ch.account_id=t.account_id AND ch.operation_id=t.operation_id AND ch.attempt_id=t.attempt_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM local_sandbox.website_quota_hold_waivers wv
      WHERE wv.account_id=t.account_id AND wv.operation_id=t.operation_id AND wv.attempt_id=t.attempt_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM local_sandbox.website_generation_execution_bindings_v1 b
      WHERE b.account_id=t.account_id AND b.operation_id=t.operation_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM local_sandbox.website_generation_binding_absence_fences_v1 f
      WHERE f.account_id=t.account_id AND f.operation_id=t.operation_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM local_sandbox.website_generated_execution_retirements_v1 r
      WHERE r.account_id=t.account_id AND r.operation_id=t.operation_id
    )
  )
  DELETE FROM local_sandbox.website_quota_runtime_reservations r
  USING doomed d
  WHERE r.account_id=d.account_id AND r.operation_id=d.operation_id AND r.attempt_id=d.attempt_id;

  GET DIAGNOSTICS n_res = ROW_COUNT;
  RAISE NOTICE '7086a deleted units=% reservations=%', n_units, n_res;
END $$;

RESET ROLE;
