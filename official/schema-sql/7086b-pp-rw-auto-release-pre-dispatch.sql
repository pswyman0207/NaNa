-- 7086b: auto-release pre-dispatch quota on proactive fail / not_submitted
-- authorized_by pt2804u. PROVIDER_OUTCOME_UNKNOWN stays held (wait receipt).
-- Same semantic as fence / cancel pre-dispatch: unit released + reservation cancelled.

SET LOCAL ROLE website_app_owner;

CREATE OR REPLACE FUNCTION local_sandbox.website_pp_rw_record_outcome_v1(share uuid, worker_id uuid, token uuid, svc text, nf text, ef text, ph text, reason text, sql_state text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  w local_sandbox.website_pp_rw_work_v1%ROWTYPE;
  st local_sandbox.website_pp_rw_state_v1%ROWTYPE;
  ms bigint := floor(extract(epoch from clock_timestamp())*1000)::bigint;
  result jsonb;
  cooldown_ms bigint;
  r local_sandbox.website_quota_runtime_reservations%ROWTYPE;
  event_id uuid;
  dig text;
  op_id uuid;
  prior_status text;
  prior_phase text;
BEGIN
  PERFORM local_sandbox.website_pp_rw_authority_v1();
  IF reason IS NULL OR reason NOT IN (
    'TEXT_FORMAT_EXHAUSTED','WORLD_ASSOCIATION_MISMATCH','CONTEXT_CHECK_REQUIRED',
    'PROVIDER_OUTCOME_UNKNOWN','GENERATION_REFUSED','TECHNICAL_ACCEPTANCE_FAILED',
    'GENERATION_RESULT_CONFLICT'
  ) THEN
    RAISE EXCEPTION USING errcode='22023', message='PP_RW_OUTCOME_INVALID';
  END IF;

  SELECT * INTO w FROM local_sandbox.website_pp_rw_work_v1
   WHERE share_id=share AND instance=worker_id AND claim_token=token FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode='42501', message='PP_RW_OWNED_CLAIM_REQUIRED';
  END IF;
  SELECT * INTO st FROM local_sandbox.website_pp_rw_state_v1 WHERE state_id=w.state_id FOR UPDATE;

  cooldown_ms := CASE
    WHEN reason IN ('GENERATION_REFUSED') THEN 7200000
    ELSE 3600000
  END;

  UPDATE local_sandbox.website_pp_rw_work_v1
  SET phase = CASE WHEN reason='PROVIDER_OUTCOME_UNKNOWN' THEN 'unknown' ELSE 'failed' END,
      reason_code = reason,
      finished_at = clock_timestamp(),
      outcome_receipt = jsonb_build_object('reason', reason, 'sqlState', sql_state)
  WHERE share_id=share;

  -- Match cancel/release: free the share and advance slot so the next claim INSERT cannot 23505.
  UPDATE local_sandbox.website_pp_rw_state_v1
  SET active_share_id = NULL,
      slot = slot + 1,
      last_chat_ms = greatest(last_chat_ms, ms),
      interval_ms = greatest(cooldown_ms, 4500000),
      updated_at = clock_timestamp()
  WHERE state_id = w.state_id AND active_share_id = share;

  -- 7086b: if never dispatched, release held quota (same as native_cancelled_pre_dispatch).
  -- Do not auto-release PROVIDER_OUTCOME_UNKNOWN (already dispatched / wait receipt).
  IF reason IS DISTINCT FROM 'PROVIDER_OUTCOME_UNKNOWN' THEN
    op_id := coalesce(w.native_operation_id, share);
    SELECT * INTO r
      FROM local_sandbox.website_quota_runtime_reservations
     WHERE account_id = w.account_id AND operation_id = op_id
     FOR UPDATE;
    IF FOUND AND r.dispatch_token IS NULL AND r.phase IN ('reserved','prepared') THEN
      SELECT o.status INTO prior_status
        FROM local_sandbox.website_chat_operations o
       WHERE o.account_id = w.account_id AND o.operation_id = op_id;
      prior_phase := r.phase;
      event_id := pg_catalog.gen_random_uuid();
      dig := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.jsonb_build_array('quota_native_cancel_v1', w.account_id, r.operation_id, r.attempt_id, event_id)::text,
        'UTF8')), 'hex');
      UPDATE local_sandbox.website_quota_runtime_reservations
         SET phase = 'cancelled',
             closed_at = greatest(clock_timestamp(), reserved_at)
       WHERE account_id = w.account_id AND operation_id = op_id;
      PERFORM 1 FROM local_sandbox.website_quota_runtime_units
       WHERE account_id = w.account_id AND operation_id = op_id
       ORDER BY resource, ordinal FOR UPDATE;
      UPDATE local_sandbox.website_quota_runtime_units
         SET state = 'released',
             terminal_event_id = event_id,
             terminal_digest = dig,
             terminal_reason = 'native_cancelled_pre_dispatch',
             terminal_proof_digest = dig,
             released_at = greatest(clock_timestamp(), reserved_at, unknown_at)
       WHERE account_id = w.account_id AND operation_id = op_id AND state = 'held';
      UPDATE local_sandbox.website_chat_operations
         SET status = 'cancelled'
       WHERE account_id = w.account_id AND operation_id = op_id
         AND status IN ('generating','generated','sending_test','unknown');
      PERFORM local_sandbox.proactive_cancel_provenance_v1(
        w.account_id, r.operation_id, r.attempt_id, event_id,
        'quota_runtime_fence', coalesce(prior_status, 'generating'), prior_phase);
    END IF;
  END IF;

  result := jsonb_build_object(
    'recorded', true, 'persisted', true, 'phase',
    CASE WHEN reason='PROVIDER_OUTCOME_UNKNOWN' THEN 'unknown' ELSE 'failed' END,
    'reason', reason, 'persistence', 'work_outcome'
  );
  RETURN result;
END
$function$;

ALTER FUNCTION local_sandbox.website_pp_rw_record_outcome_v1(uuid, uuid, uuid, text, text, text, text, text, text) OWNER TO website_app_owner;
GRANT EXECUTE ON FUNCTION local_sandbox.website_pp_rw_record_outcome_v1(uuid, uuid, uuid, text, text, text, text, text, text) TO website_app_owner;
GRANT EXECUTE ON FUNCTION local_sandbox.website_pp_rw_record_outcome_v1(uuid, uuid, uuid, text, text, text, text, text, text) TO website_wa_transport;

CREATE OR REPLACE FUNCTION local_sandbox.website_pp_rw_release_v1(share uuid, worker_id uuid, token uuid, reason text DEFAULT 'RW_RELEASE_UNSUBMITTED'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  w local_sandbox.website_pp_rw_work_v1%ROWTYPE;
  code text := left(coalesce(nullif(btrim(reason), ''), 'RW_RELEASE_UNSUBMITTED'), 80);
  r local_sandbox.website_quota_runtime_reservations%ROWTYPE;
  event_id uuid;
  dig text;
  op_id uuid;
  prior_status text;
  prior_phase text;
BEGIN
  PERFORM local_sandbox.website_pp_rw_authority_v1();
  SELECT * INTO w FROM local_sandbox.website_pp_rw_work_v1
   WHERE share_id=share AND instance=worker_id AND claim_token=token FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode='42501', message='PP_RW_OWNED_CLAIM_REQUIRED';
  END IF;
  IF w.provider_submitted OR w.dispatch_submitted OR w.phase='unknown' THEN
    RAISE EXCEPTION USING errcode='42501', message='PP_RW_UNKNOWN_PRESERVED';
  END IF;
  UPDATE local_sandbox.website_pp_rw_work_v1
  SET phase='not_submitted',
      reason_code=code,
      finished_at=clock_timestamp()
  WHERE share_id=share;
  UPDATE local_sandbox.website_pp_rw_state_v1
  SET active_share_id=NULL, slot=slot+1, updated_at=clock_timestamp()
  WHERE state_id=w.state_id AND active_share_id=share;

  -- 7086b: not_submitted is always pre-dispatch; release held quota if still reserved/prepared.
  op_id := coalesce(w.native_operation_id, share);
  SELECT * INTO r
    FROM local_sandbox.website_quota_runtime_reservations
   WHERE account_id = w.account_id AND operation_id = op_id
   FOR UPDATE;
  IF FOUND AND r.dispatch_token IS NULL AND r.phase IN ('reserved','prepared') THEN
    SELECT o.status INTO prior_status
      FROM local_sandbox.website_chat_operations o
     WHERE o.account_id = w.account_id AND o.operation_id = op_id;
    prior_phase := r.phase;
    event_id := pg_catalog.gen_random_uuid();
    dig := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.jsonb_build_array('quota_native_cancel_v1', w.account_id, r.operation_id, r.attempt_id, event_id)::text,
      'UTF8')), 'hex');
    UPDATE local_sandbox.website_quota_runtime_reservations
       SET phase = 'cancelled',
           closed_at = greatest(clock_timestamp(), reserved_at)
     WHERE account_id = w.account_id AND operation_id = op_id;
    PERFORM 1 FROM local_sandbox.website_quota_runtime_units
     WHERE account_id = w.account_id AND operation_id = op_id
     ORDER BY resource, ordinal FOR UPDATE;
    UPDATE local_sandbox.website_quota_runtime_units
       SET state = 'released',
           terminal_event_id = event_id,
           terminal_digest = dig,
           terminal_reason = 'native_cancelled_pre_dispatch',
           terminal_proof_digest = dig,
           released_at = greatest(clock_timestamp(), reserved_at, unknown_at)
     WHERE account_id = w.account_id AND operation_id = op_id AND state = 'held';
    UPDATE local_sandbox.website_chat_operations
       SET status = 'cancelled'
     WHERE account_id = w.account_id AND operation_id = op_id
       AND status IN ('generating','generated','sending_test','unknown');
    PERFORM local_sandbox.proactive_cancel_provenance_v1(
      w.account_id, r.operation_id, r.attempt_id, event_id,
      'quota_runtime_fence', coalesce(prior_status, 'generating'), prior_phase);
  END IF;

  RETURN jsonb_build_object('recorded',true,'knownNotSubmitted',true,'reason_code',code);
END
$function$;

ALTER FUNCTION local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid, text) OWNER TO website_app_owner;
GRANT EXECUTE ON FUNCTION local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid, text) TO website_app_owner;
GRANT EXECUTE ON FUNCTION local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid, text) TO website_wa_transport;

RESET ROLE;

