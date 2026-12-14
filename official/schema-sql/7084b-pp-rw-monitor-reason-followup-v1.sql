-- 7084b monitor: reason_label + later_succeeded(30m) followup_note (t2790u opt5)
-- 7083 monitor: per-account quota + delivery-issue alerts + hide pre-2026-12-04 Asia/Macau backlog.
-- Extends website_ops_monitor_status_v1 and website_pp_rw_monitor_status_v1 (CREATE OR REPLACE).
-- No mutate. Phone last-4 only. Apply as postgres / SET ROLE website_app_owner.
-- authorized_by: pt2763u (+ t2764u floor label; t2765u/t2766u cutoff)

BEGIN;
SET LOCAL ROLE website_app_owner;
SET LOCAL search_path TO '';

CREATE OR REPLACE FUNCTION local_sandbox.website_pp_rw_monitor_status_v1()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  prepare_ms bigint := 180000;
  photo_ms bigint := 600000;
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  cutoff timestamptz := (timestamp '2026-12-04' AT TIME ZONE 'Asia/Macau');
  cutoff_ms bigint := (extract(epoch from cutoff) * 1000)::bigint;
  wall timestamp := timezone('UTC', clock_timestamp()) + interval '8 hours';
  hours int := extract(hour from wall)::int;
  minutes int := extract(minute from wall)::int;
  dow int := extract(dow from wall)::int;
  date_str text := to_char(wall, 'YYYY-MM-DD');
  holiday_name text;
  is_weekend boolean;
  is_off_day boolean;
  window_open boolean;
  day_type text;
  window_note text;
  overdue jsonb := '[]'::jsonb;
  stuck jsonb := '[]'::jsonb;
  failures jsonb := '[]'::jsonb;
BEGIN
  PERFORM local_sandbox.website_broadcast_authority_console_v1();

  holiday_name := CASE date_str
    WHEN '2026-01-01' THEN '元旦'
    WHEN '2026-02-17' THEN '農曆正月初一'
    WHEN '2026-02-18' THEN '農曆正月初二'
    WHEN '2026-02-19' THEN '農曆正月初三'
    WHEN '2026-04-03' THEN '耶穌受難日'
    WHEN '2026-04-06' THEN '復活節前日的補假'
    WHEN '2026-04-07' THEN '清明節的補假'
    WHEN '2026-05-01' THEN '勞動節'
    WHEN '2026-05-25' THEN '佛誕節的補假'
    WHEN '2026-06-19' THEN '端午節'
    WHEN '2026-09-28' THEN '中秋節翌日的補假'
    WHEN '2026-10-01' THEN '中華人民共和國國慶日'
    WHEN '2026-10-02' THEN '國慶日翌日'
    WHEN '2026-10-19' THEN '重陽節的補假'
    WHEN '2026-11-02' THEN '追思節'
    WHEN '2026-12-08' THEN '聖母無原罪瞻禮'
    WHEN '2026-12-21' THEN '澳門特別行政區成立紀念日的補假'
    WHEN '2026-12-22' THEN '冬至'
    WHEN '2026-12-24' THEN '聖誕節前日'
    WHEN '2026-12-25' THEN '聖誕節'
    WHEN '2027-01-01' THEN '元旦'
    WHEN '2027-02-08' THEN '農曆正月初三'
    WHEN '2027-02-09' THEN '農曆正月初一的補假'
    WHEN '2027-02-10' THEN '農曆正月初二的補假'
    WHEN '2027-03-26' THEN '耶穌受難日'
    WHEN '2027-03-29' THEN '復活節前日的補假'
    WHEN '2027-04-05' THEN '清明節'
    WHEN '2027-05-03' THEN '勞動節的補假'
    WHEN '2027-05-13' THEN '佛誕節'
    WHEN '2027-06-09' THEN '端午節'
    WHEN '2027-09-16' THEN '中秋節翌日'
    WHEN '2027-10-01' THEN '中華人民共和國國慶日'
    WHEN '2027-10-04' THEN '國慶日翌日的補假'
    WHEN '2027-10-08' THEN '重陽節'
    WHEN '2027-11-02' THEN '追思節'
    WHEN '2027-12-08' THEN '聖母無原罪瞻禮'
    WHEN '2027-12-20' THEN '澳門特別行政區成立紀念日'
    WHEN '2027-12-22' THEN '冬至'
    WHEN '2027-12-24' THEN '聖誕節前日'
    WHEN '2027-12-27' THEN '聖誕節的補假'
    ELSE NULL
  END;

  is_weekend := (dow = 0 OR dow = 6);
  is_off_day := is_weekend OR holiday_name IS NOT NULL;
  window_open := CASE
    WHEN is_off_day THEN (hours >= 10 OR (hours = 0 AND minutes <= 30))
    ELSE hours >= 9
  END;
  day_type := CASE
    WHEN holiday_name IS NOT NULL THEN 'rest_day_holiday'
    WHEN is_weekend THEN 'rest_day_weekend'
    ELSE 'weekday'
  END;
  window_note := CASE
    WHEN window_open AND is_off_day THEN '休息日，聯絡時段開緊'
    WHEN window_open THEN '平日，聯絡時段開緊'
    WHEN is_off_day AND hours < 10 THEN '休息日，約 10:00 再開'
    WHEN is_off_day THEN '休息日，聯絡時段關'
    WHEN hours < 9 THEN '平日，約 09:00 再開'
    ELSE '平日，聯絡時段關'
  END;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.due_macau), '[]'::jsonb)
  INTO overdue
  FROM (
    SELECT
      coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(s.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      to_char(to_timestamp(s.due_ms / 1000.0) AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS due_macau,
      greatest(0, ((now_ms - s.due_ms) / 1000)::int) AS age_sec,
      CASE WHEN NOT window_open THEN '等窗開' ELSE '可 claim' END AS status_label,
      window_open AS claimable
    FROM local_sandbox.website_pp_rw_state_v1 s
    LEFT JOIN local_sandbox.character_records c ON c.account_id = s.account_id AND c.character_id = s.character_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = s.account_id
    WHERE s.due_ms < now_ms
      AND s.due_ms >= cutoff_ms
      AND s.active_share_id IS NULL
      AND b.status = 'active'
      AND b.verification_kind = 'whatsapp_linked_device'
  ) x;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.started_macau), '[]'::jsonb)
  INTO stuck
  FROM (
    SELECT
      coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(w.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      CASE w.phase
        WHEN 'claimed' THEN '準備中'
        WHEN 'generating' THEN '出相中'
        WHEN 'generated' THEN '出文字中'
        WHEN 'sending' THEN '等回報'
        WHEN 'unknown' THEN '異常未知'
        ELSE left(w.phase, 32)
      END AS step_label,
      w.phase AS phase_raw,
      to_char(w.created_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS started_macau,
      greatest(0, extract(epoch from (clock_timestamp() - w.created_at))::int) AS duration_sec
    FROM local_sandbox.website_pp_rw_work_v1 w
    LEFT JOIN local_sandbox.character_records c ON c.account_id = w.account_id AND c.character_id = w.character_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = w.account_id
    WHERE w.finished_at IS NULL
      AND w.created_at >= cutoff
      AND w.phase IN ('claimed','generating','generated','sending','unknown')
      AND (
        (w.phase IN ('claimed','sending','unknown') AND w.created_at < clock_timestamp() - make_interval(secs => (prepare_ms/1000)::int))
        OR
        (w.phase IN ('generating','generated') AND w.created_at < clock_timestamp() - make_interval(secs => (photo_ms/1000)::int))
      )
  ) x;

  SELECT coalesce(jsonb_agg(row_to_json(x)::jsonb ORDER BY x.finished_macau DESC), '[]'::jsonb)
  INTO failures
  FROM (
    SELECT
      coalesce(nullif(c.config->>'userDisplayName',''), nullif(c.config->>'characterName',''), left(w.account_id::text, 8)) AS nickname,
      CASE WHEN b.peer_ref ~ '[0-9]{4}' THEN right(regexp_replace(coalesce(b.peer_ref,''), '\D', '', 'g'), 4) ELSE NULL END AS phone_last4,
      to_char(w.finished_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS') AS finished_macau,
      CASE w.phase
        WHEN 'failed' THEN '失敗'
        WHEN 'unknown' THEN '結果不明'
        WHEN 'cancelled' THEN '已取消'
        WHEN 'not_submitted' THEN '未提交'
        WHEN 'empty_reply' THEN '空回覆'
        WHEN 'partial' THEN '部分完成'
        ELSE left(w.phase, 32)
      END AS outcome_label,
      left(regexp_replace(coalesce(w.reason_code, ''), '(token|secret|password|dsn|peer_ref)=?\S*', '[redacted]', 'gi'), 80) AS reason_short,
      CASE coalesce(w.reason_code, '')
        WHEN '' THEN '未有原因碼'
        WHEN 'SERVICE_DRAINING' THEN '服務重啟／收束中'
        WHEN 'SCHEDULER_DRAINING' THEN '排程收束中'
        WHEN 'WA_NOT_READY' THEN 'WhatsApp 未就緒'
        WHEN 'CLAIM_NOT_DUE' THEN '未到主動時間'
        WHEN 'BUSY_RETRY_LATER' THEN '資料庫忙，稍後再試'
        WHEN 'WA_SERVICE_BUSY' THEN '服務忙'
        WHEN 'WA_SERVICE_UNAVAILABLE' THEN '服務暫時不可用'
        WHEN 'RW_RELEASE_UNSUBMITTED' THEN '未提交（已釋放）'
        WHEN 'RW_CONTEXT_READ_FAILED' THEN '讀上下文失敗'
        WHEN 'PROVIDER_OUTCOME_UNKNOWN' THEN '平台結果不明'
        WHEN 'NEWS_FORCE_SEND_NO_MID' THEN '新聞已送但無回執'
        WHEN 'DISPATCH_OUTCOME_UNKNOWN' THEN '派送結果不明'
        WHEN 'GENERATION_REFUSED' THEN '生成被拒'
        ELSE left(regexp_replace(coalesce(w.reason_code,''), '(token|secret|password|dsn|peer_ref)=?\S*', '[redacted]', 'gi'), 80)
      END AS reason_label,
      EXISTS (
        SELECT 1
        FROM local_sandbox.website_pp_rw_work_v1 s
        WHERE s.account_id = w.account_id
          AND s.finished_at IS NOT NULL
          AND s.finished_at > w.finished_at
          AND s.finished_at <= w.finished_at + interval '30 minutes'
          AND (
            s.phase = 'accepted'
            OR (s.provider_submitted IS TRUE AND s.dispatch_submitted IS TRUE AND s.phase NOT IN ('failed','cancelled','not_submitted','unknown'))
          )
      ) AS later_succeeded,
      (
        SELECT to_char(s.finished_at AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS')
        FROM local_sandbox.website_pp_rw_work_v1 s
        WHERE s.account_id = w.account_id
          AND s.finished_at IS NOT NULL
          AND s.finished_at > w.finished_at
          AND s.finished_at <= w.finished_at + interval '30 minutes'
          AND (
            s.phase = 'accepted'
            OR (s.provider_submitted IS TRUE AND s.dispatch_submitted IS TRUE AND s.phase NOT IN ('failed','cancelled','not_submitted','unknown'))
          )
        ORDER BY s.finished_at ASC
        LIMIT 1
      ) AS later_success_macau,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM local_sandbox.website_pp_rw_work_v1 s
          WHERE s.account_id = w.account_id
            AND s.finished_at IS NOT NULL
            AND s.finished_at > w.finished_at
            AND s.finished_at <= w.finished_at + interval '30 minutes'
            AND (
              s.phase = 'accepted'
              OR (s.provider_submitted IS TRUE AND s.dispatch_submitted IS TRUE AND s.phase NOT IN ('failed','cancelled','not_submitted','unknown'))
            )
        ) THEN '其後已成功'
        ELSE NULL
      END AS followup_note
    FROM local_sandbox.website_pp_rw_work_v1 w
    LEFT JOIN local_sandbox.character_records c ON c.account_id = w.account_id AND c.character_id = w.character_id
    LEFT JOIN local_sandbox.website_wa_bindings b ON b.account_id = w.account_id
    WHERE w.finished_at IS NOT NULL
      AND w.finished_at >= cutoff
      AND w.finished_at > clock_timestamp() - interval '24 hours'
      AND w.phase IN ('failed','unknown','cancelled','not_submitted','empty_reply','partial')
    ORDER BY w.finished_at DESC
    LIMIT 50
  ) x;

  RETURN jsonb_build_object(
    'kind', 'pp_rw_monitor_status_v1',
    'atMacau', to_char(clock_timestamp() AT TIME ZONE 'Asia/Macau', 'YYYY-MM-DD HH24:MI:SS'),
    'timeZone', 'Asia/Macau',
    'monitorCutoffMacau', '2026-12-04 00:00:00',
    'contactWindow', jsonb_build_object(
      'open', window_open,
      'dayType', day_type,
      'bankHolidayName', holiday_name,
      'note', window_note,
      'hours', hours,
      'minutes', minutes,
      'date', date_str
    ),
    'overdueCount', jsonb_array_length(overdue),
    'stuckCount', jsonb_array_length(stuck),
    'overdue', overdue,
    'stuck', stuck,
    'recentFailures', failures,
    'thresholds', jsonb_build_object(
      'prepareMs', prepare_ms,
      'photoMs', photo_ms,
      'note', 'prepare/text ~3min; photo generating ~10min；只顯示 2026-12-04 起'
    )
  );
END
$function$;

ALTER FUNCTION local_sandbox.website_pp_rw_monitor_status_v1() OWNER TO website_app_owner;
REVOKE ALL ON FUNCTION local_sandbox.website_pp_rw_monitor_status_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION local_sandbox.website_pp_rw_monitor_status_v1() TO website_appearance_operator, website_app_owner;

COMMIT;
