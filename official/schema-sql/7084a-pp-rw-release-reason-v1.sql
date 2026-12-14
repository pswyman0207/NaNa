-- 7084a: not_submitted must write reason_code (t2790u opt1)
-- DROP old 3-arg overload so callers cannot leave reason null.
DROP FUNCTION IF EXISTS local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION local_sandbox.website_pp_rw_release_v1(
  share uuid,
  worker_id uuid,
  token uuid,
  reason text DEFAULT 'RW_RELEASE_UNSUBMITTED'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  w local_sandbox.website_pp_rw_work_v1%ROWTYPE;
  code text := left(coalesce(nullif(btrim(reason), ''), 'RW_RELEASE_UNSUBMITTED'), 80);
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
  RETURN jsonb_build_object('recorded',true,'knownNotSubmitted',true,'reason_code',code);
END
$function$;

ALTER FUNCTION local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid, text) OWNER TO website_app_owner;
REVOKE ALL ON FUNCTION local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION local_sandbox.website_pp_rw_release_v1(uuid, uuid, uuid, text) TO website_app_owner;
