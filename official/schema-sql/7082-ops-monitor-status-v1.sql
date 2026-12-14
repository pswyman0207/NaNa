-- 7082 read-only ops monitor (reply stuck + photo queue + accounts/world + WA DB heartbeat).
-- No mutate. Phone last-4 only. Apply as postgres / SET ROLE website_app_owner.

BEGIN;
SET LOCAL ROLE website_app_owner;
SET LOCAL search_path TO '';

CREATE OR REPLACE FUNCTION local_sandbox.website_ops_monitor_status_v1()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  prepare_sec int := 180;
  photo_sec int := 600;
  reply_stuck jsonb := '[]'::jsonb;
  reply_no_age_count int := 0;
  photo_queued jsonb := '[]'::jsonb;
  photo_inflight jsonb := '[]'::jsonb;
  photo_stuck jsonb := '[]'::jsonb;
  photo_failed jsonb := '[]'::jsonb;
  accounts jsonb := '[]'::jsonb;
  wa_db jsonb := '{}'::jsonb;
  photo_counts jsonb := '{}'::jsonb;
  chunk jsonb;
BEGIN
  PERFORM local_sandbox.website_broadcast_authority_console_v1();

  SELECT jsonb_build_object(
    'ready', s.ready,
    'modelReady', s.model_ready,
    'serviceRefPresent', (s.service_ref IS NOT NULL AND length(s.service_ref) > 0),
    'updatedMacau', to_char(s.updated_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS'),
    'expiresMacau', to_char(s.expires_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS'),
    'ageSec', greatest(0, extract(epoch from (clock_timestamp() - s.updated_at))::int),
    'stale', (s.updated_at < clock_timestamp() - interval '2 minutes') OR (s.ready IS NOT TRUE)
  ) INTO wa_db FROM local_sandbox.website_public_wa_service s LIMIT 1;
  IF wa_db IS NULL THEN
    wa_db := jsonb_build_object('ready', false, 'modelReady', false, 'serviceRefPresent', false, 'updatedMacau', null, 'expiresMacau', null, 'ageSec', null, 'stale', true, 'note', '搵唔到 WA 服務心跳');
  END IF;

  -- A1 human_reply open
  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC), '[]'::jsonb) INTO reply_stuck FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(hr.account_id::text, 8)) AS nickname,
      CASE WHEN hr.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(hr.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      CASE WHEN hr.reply_kind ILIKE '%voice%' OR hr.reply_kind ILIKE '%audio%' THEN '語音回覆' WHEN hr.reply_kind ILIKE '%photo%' OR hr.reply_kind ILIKE '%image%' THEN '相回覆' ELSE '文字回覆' END AS path_label,
      CASE hr.state WHEN 'not_started' THEN '未開始' WHEN 'started' THEN '進行中' WHEN 'claimed' THEN '已領取' WHEN 'generating' THEN '生成中' WHEN 'sending' THEN '發送中' WHEN 'unknown' THEN '異常未知' ELSE left(coalesce(hr.state,'?'), 32) END AS step_label,
      to_char(hr.created_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS started_macau,
      greatest(0, extract(epoch from (clock_timestamp() - hr.created_at))::int) AS age_sec,
      'human_reply' AS source
    FROM local_sandbox.website_human_reply_work hr
    LEFT JOIN local_sandbox.character_records c ON c.account_id = hr.account_id
    WHERE hr.finished_at IS NULL AND hr.created_at < clock_timestamp() - make_interval(secs => prepare_sec)
    ORDER BY hr.created_at ASC LIMIT 50
  ) x;

  -- A2 tts open
  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC), '[]'::jsonb) INTO chunk FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(t.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      '語音回覆'::text AS path_label,
      CASE t.state WHEN 'admitted' THEN '排隊中' WHEN 'started' THEN '出聲中' WHEN 'claimed' THEN '已領取' ELSE left(coalesce(t.state,'?'), 32) END AS step_label,
      to_char(coalesce(t.started_at, t.admitted_at) AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS started_macau,
      greatest(0, extract(epoch from (clock_timestamp() - coalesce(t.started_at, t.admitted_at)))::int) AS age_sec,
      'tts_pool'::text AS source
    FROM local_sandbox.website_tts_pool_work t
    LEFT JOIN local_sandbox.character_records c ON c.account_id = t.account_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = t.account_id
    WHERE t.finished_at IS NULL AND coalesce(t.started_at, t.admitted_at) < clock_timestamp() - make_interval(secs => prepare_sec)
    ORDER BY coalesce(t.started_at, t.admitted_at) ASC LIMIT 50
  ) x;
  reply_stuck := reply_stuck || coalesce(chunk, '[]'::jsonb);

  -- A3 inbound image recent open
  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC), '[]'::jsonb) INTO chunk FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(i.account_id::text, 8)) AS nickname,
      CASE WHEN i.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(i.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      '收相識別'::text AS path_label,
      CASE i.state WHEN 'not_started' THEN '未開始' WHEN 'started' THEN '識別中' WHEN 'claimed' THEN '已領取' ELSE left(coalesce(i.state,'?'), 32) END AS step_label,
      to_char(i.created_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS started_macau,
      greatest(0, extract(epoch from (clock_timestamp() - i.created_at))::int) AS age_sec,
      'incoming_image'::text AS source
    FROM local_sandbox.website_incoming_image_work_v1 i
    LEFT JOIN local_sandbox.character_records c ON c.account_id = i.account_id
    WHERE i.state NOT IN ('completed','cancelled','failed','refused')
      AND i.created_at > clock_timestamp() - interval '7 days'
      AND i.created_at < clock_timestamp() - make_interval(secs => prepare_sec)
    ORDER BY i.created_at ASC LIMIT 50
  ) x;
  reply_stuck := reply_stuck || coalesce(chunk, '[]'::jsonb);

  -- A4 chat ops with real start age, reply not completed
  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC), '[]'::jsonb) INTO chunk FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(co.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      CASE WHEN co.operation_kind = 'human_audio_v1' THEN '語音回覆' WHEN co.operation_kind = 'human_photo_v1' THEN '相回覆' WHEN co.operation_kind = 'text_v1' THEN '文字回覆' ELSE left(coalesce(co.operation_kind,'對話'), 32) END AS path_label,
      CASE co.status WHEN 'generating' THEN '生成中' WHEN 'generated' THEN '已生成未送' WHEN 'sending_test' THEN '發送中' WHEN 'unknown' THEN '異常未知' ELSE left(co.status, 32) END AS step_label,
      to_char(co.started_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS started_macau,
      greatest(0, extract(epoch from (clock_timestamp() - co.started_at))::int) AS age_sec,
      'chat_op'::text AS source
    FROM (
      SELECT co.account_id, co.operation_id, co.operation_kind, co.status,
        coalesce(hr.created_at, wt.created_at, hp.created_at) AS started_at,
        hr.finished_at AS reply_finished_at, hr.state AS reply_state
      FROM local_sandbox.website_chat_operations co
      LEFT JOIN local_sandbox.website_human_reply_work hr ON hr.account_id = co.account_id AND hr.operation_id = co.operation_id
      LEFT JOIN local_sandbox.website_world_turns_v1 wt ON wt.account_id = co.account_id AND wt.operation_id = co.operation_id
      LEFT JOIN local_sandbox.website_human_photo_work hp ON hp.account_id = co.account_id AND hp.operation_id = co.operation_id
      WHERE co.status IN ('generating','generated','sending_test','unknown')
    ) co
    LEFT JOIN local_sandbox.character_records c ON c.account_id = co.account_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = co.account_id
    WHERE co.started_at IS NOT NULL
      AND (co.reply_finished_at IS NULL OR co.reply_state IS DISTINCT FROM 'completed')
      AND co.started_at < clock_timestamp() - make_interval(secs => CASE WHEN co.operation_kind = 'human_photo_v1' THEN photo_sec ELSE prepare_sec END)
    ORDER BY co.started_at ASC LIMIT 50
  ) x;
  reply_stuck := reply_stuck || coalesce(chunk, '[]'::jsonb);

  SELECT count(*)::int INTO reply_no_age_count
  FROM local_sandbox.website_chat_operations co
  LEFT JOIN local_sandbox.website_human_reply_work hr ON hr.account_id = co.account_id AND hr.operation_id = co.operation_id
  LEFT JOIN local_sandbox.website_world_turns_v1 wt ON wt.account_id = co.account_id AND wt.operation_id = co.operation_id
  LEFT JOIN local_sandbox.website_human_photo_work hp ON hp.account_id = co.account_id AND hp.operation_id = co.operation_id
  WHERE co.status IN ('generating','generated','sending_test','unknown')
    AND coalesce(hr.created_at, wt.created_at, hp.created_at) IS NULL;

  SELECT jsonb_build_object(
    'notStarted', count(*) FILTER (WHERE state = 'not_started'),
    'prepared', count(*) FILTER (WHERE state = 'prepared'),
    'started', count(*) FILTER (WHERE state = 'started'),
    'unknown', count(*) FILTER (WHERE state = 'unknown'),
    'completed', count(*) FILTER (WHERE state = 'completed')
  ) INTO photo_counts FROM local_sandbox.website_generated_photo_work_v2;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC NULLS LAST), '[]'::jsonb) INTO photo_queued FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(w.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      '排隊'::text AS step_label, 'not_started'::text AS state_raw,
      CASE WHEN started_at IS NOT NULL THEN to_char(started_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') ELSE NULL END AS started_macau,
      CASE WHEN started_at IS NOT NULL THEN greatest(0, extract(epoch from (clock_timestamp() - started_at))::int) ELSE NULL END AS age_sec
    FROM (
      SELECT w.account_id, w.operation_id, w.state, coalesce(hp.created_at, wt.created_at) AS started_at
      FROM local_sandbox.website_generated_photo_work_v2 w
      LEFT JOIN local_sandbox.website_human_photo_work hp ON hp.account_id = w.account_id AND hp.operation_id = w.operation_id
      LEFT JOIN local_sandbox.website_world_turns_v1 wt ON wt.account_id = w.account_id AND wt.operation_id = w.operation_id
      WHERE w.state = 'not_started'
    ) w
    LEFT JOIN local_sandbox.character_records c ON c.account_id = w.account_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = w.account_id
    ORDER BY w.started_at ASC NULLS LAST LIMIT 30
  ) x;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC NULLS LAST), '[]'::jsonb) INTO photo_inflight FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(w.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      CASE w.state WHEN 'prepared' THEN '已準備' WHEN 'started' THEN '出相中' ELSE left(w.state, 32) END AS step_label,
      w.state AS state_raw,
      CASE WHEN started_at IS NOT NULL THEN to_char(started_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') ELSE NULL END AS started_macau,
      CASE WHEN started_at IS NOT NULL THEN greatest(0, extract(epoch from (clock_timestamp() - started_at))::int) ELSE NULL END AS age_sec
    FROM (
      SELECT w.account_id, w.operation_id, w.state, coalesce(hp.created_at, wt.created_at) AS started_at
      FROM local_sandbox.website_generated_photo_work_v2 w
      LEFT JOIN local_sandbox.website_human_photo_work hp ON hp.account_id = w.account_id AND hp.operation_id = w.operation_id
      LEFT JOIN local_sandbox.website_world_turns_v1 wt ON wt.account_id = w.account_id AND wt.operation_id = w.operation_id
      WHERE w.state IN ('prepared','started')
    ) w
    LEFT JOIN local_sandbox.character_records c ON c.account_id = w.account_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = w.account_id
    ORDER BY w.started_at ASC NULLS LAST LIMIT 50
  ) x;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.age_sec DESC), '[]'::jsonb) INTO photo_stuck FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(w.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      CASE w.state WHEN 'not_started' THEN '排隊過耐' WHEN 'prepared' THEN '已準備卡住' WHEN 'started' THEN '出相卡住' WHEN 'unknown' THEN '結果不明' ELSE left(w.state, 32) END AS step_label,
      w.state AS state_raw,
      to_char(started_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS started_macau,
      greatest(0, extract(epoch from (clock_timestamp() - started_at))::int) AS age_sec
    FROM (
      SELECT w.account_id, w.operation_id, w.state, coalesce(hp.created_at, wt.created_at) AS started_at
      FROM local_sandbox.website_generated_photo_work_v2 w
      LEFT JOIN local_sandbox.website_human_photo_work hp ON hp.account_id = w.account_id AND hp.operation_id = w.operation_id
      LEFT JOIN local_sandbox.website_world_turns_v1 wt ON wt.account_id = w.account_id AND wt.operation_id = w.operation_id
      WHERE w.state IN ('not_started','prepared','started','unknown')
    ) w
    LEFT JOIN local_sandbox.character_records c ON c.account_id = w.account_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = w.account_id
    WHERE w.started_at IS NOT NULL AND w.started_at < clock_timestamp() - make_interval(secs => photo_sec)
    ORDER BY w.started_at ASC LIMIT 50
  ) x;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.finished_macau DESC), '[]'::jsonb) INTO photo_failed FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(hr.account_id::text, 8)) AS nickname,
      CASE WHEN hr.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(hr.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      to_char(hr.finished_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS finished_macau,
      CASE hr.state WHEN 'failed' THEN '失敗' WHEN 'unknown' THEN '結果不明' WHEN 'refused' THEN '拒絕' ELSE left(hr.state, 32) END AS outcome_label
    FROM local_sandbox.website_human_reply_work hr
    LEFT JOIN local_sandbox.character_records c ON c.account_id = hr.account_id
    WHERE hr.finished_at IS NOT NULL AND hr.finished_at > clock_timestamp() - interval '24 hours'
      AND hr.state IN ('failed','unknown','refused')
      AND (hr.reply_kind ILIKE '%photo%' OR hr.reply_kind ILIKE '%image%' OR EXISTS (
        SELECT 1 FROM local_sandbox.website_chat_operations co
        WHERE co.account_id = hr.account_id AND co.operation_id = hr.operation_id AND co.operation_kind = 'human_photo_v1'
      ))
    ORDER BY hr.finished_at DESC LIMIT 30
  ) x;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.nickname), '[]'::jsonb) INTO accounts FROM (
    SELECT coalesce(nullif(c.config->>'userDisplayName',''), '（無名）') AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      CASE WHEN b.status = 'active' AND b.verification_kind = 'whatsapp_linked_device' THEN '已綁 · WhatsApp 已連' WHEN b.status = 'active' THEN '已綁' WHEN b.status = 'revoked' THEN '已解除' ELSE coalesce(b.status, '未知') END AS bind_label,
      coalesce(nullif(c.config->>'characterName',''), '（未命名角色）') AS character_name,
      CASE
        WHEN lower(coalesce(nullif(c.config->>'roleType',''), pb.species, '')) = 'cat' THEN '貓'
        WHEN lower(coalesce(nullif(c.config->>'roleType',''), pb.species, '')) = 'dog' THEN '狗'
        WHEN lower(coalesce(nullif(c.config->>'roleType',''), pb.species, '')) IN ('female','male','human','woman','man') THEN '人類'
        WHEN pb.species = 'cat' THEN '貓'
        WHEN pb.species = 'dog' THEN '狗'
        WHEN c.config->>'roleType' IS NOT NULL THEN '人類'
        ELSE '未知'
      END AS species_label,
      nullif(w.state #>> '{character,location,current}', '') AS location_current,
      nullif(w.state #>> '{character,activity,current}', '') AS activity_current,
      nullif(w.state #>> '{character,outfit,current}', '') AS outfit_current,
      w.revision AS world_revision,
      CASE WHEN w.updated_at IS NOT NULL THEN to_char(w.updated_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') ELSE NULL END AS world_updated_macau
    FROM local_sandbox.website_wa_bindings b
    LEFT JOIN local_sandbox.character_records c ON c.account_id = b.account_id AND c.character_id = b.character_id
    LEFT JOIN local_sandbox.pet_breeds pb ON pb.id = c.pet_breed_id
    LEFT JOIN local_sandbox.website_world_states_v1 w ON w.account_id = b.account_id AND w.character_id = b.character_id AND w.epoch = c.epoch
    WHERE b.status = 'active'
  ) x;

  RETURN jsonb_build_object(
    'kind', 'ops_monitor_status_v1',
    'atMacau', to_char(clock_timestamp() AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS'),
    'timeZone', 'Asia/Macau',
    'thresholds', jsonb_build_object('prepareSec', prepare_sec, 'photoSec', photo_sec, 'note', '文字／語音／準備 ~3 分；相 ~10 分'),
    'waDb', wa_db,
    'replyStuckCount', jsonb_array_length(reply_stuck),
    'replyStuck', reply_stuck,
    'replyNoAgeCount', reply_no_age_count,
    'photoCounts', photo_counts,
    'photoQueued', photo_queued,
    'photoInflight', photo_inflight,
    'photoStuckCount', jsonb_array_length(photo_stuck),
    'photoStuck', photo_stuck,
    'photoFailed', photo_failed,
    'accountsCount', jsonb_array_length(accounts),
    'accounts', accounts
  );
END
$function$;

ALTER FUNCTION local_sandbox.website_ops_monitor_status_v1() OWNER TO website_app_owner;
REVOKE ALL ON FUNCTION local_sandbox.website_ops_monitor_status_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION local_sandbox.website_ops_monitor_status_v1() TO website_appearance_operator, website_app_owner;

COMMIT;
