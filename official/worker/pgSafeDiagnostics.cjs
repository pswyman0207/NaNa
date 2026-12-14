'use strict';
// Diagnostic-only literal allowlists, catalog snapshot 2026-11-16.
// Never return SQL, arguments, detail, message, unknown identifiers or user values.
const constraintsByTable=new Map(Object.entries({
  "website_chat_operations": [
    "website_chat_operations_approved_memory_version_check",
    "website_chat_operations_check1",
    "website_chat_operations_config_version_check",
    "website_chat_operations_epoch_check",
    "website_chat_operations_generation_diagnostic_check",
    "website_chat_operations_operation_kind_check",
    "website_chat_operations_status_check",
    "website_delivery_lineage",
    "website_operation_appearance_envelope_check",
    "website_operation_member_profile_v1",
    "website_operation_payload_ready",
    "website_operation_payload_type",
    "website_operation_voice_envelope_check",
    "website_real_transport_receipt_shape"
  ],
  "website_quota_reservations": [
    "website_quota_reservations_approved_memory_version_check",
    "website_quota_reservations_attempt_id_check",
    "website_quota_reservations_audio_units_check",
    "website_quota_reservations_check",
    "website_quota_reservations_check1",
    "website_quota_reservations_check2",
    "website_quota_reservations_config_version_check",
    "website_quota_reservations_content_digest_check",
    "website_quota_reservations_entitlement_version_check",
    "website_quota_reservations_epoch_check",
    "website_quota_reservations_intent_digest_check",
    "website_quota_reservations_operation_id_check",
    "website_quota_reservations_photo_units_check",
    "website_quota_reservations_plan_kind_check",
    "website_quota_reservations_policy_version_check",
    "website_quota_reservations_provenance_check",
    "website_quota_reservations_reserve_day_check",
    "website_quota_reservations_reserved_at_check",
    "website_quota_reservations_text_units_check",
    "website_quota_reservations_unit_rule_version_check"
  ],
  "website_quota_runtime_reservations": [
    "website_quota_runtime_reserv_dispatch_entitlement_version_check",
    "website_quota_runtime_reserv_original_entitlement_version_check",
    "website_quota_runtime_reservation_dispatch_policy_version_check",
    "website_quota_runtime_reservation_original_policy_version_check",
    "website_quota_runtime_reservations_account_id_check",
    "website_quota_runtime_reservations_attempt_id_check",
    "website_quota_runtime_reservations_audio_units_check",
    "website_quota_runtime_reservations_check",
    "website_quota_runtime_reservations_check1",
    "website_quota_runtime_reservations_check2",
    "website_quota_runtime_reservations_check3",
    "website_quota_runtime_reservations_check4",
    "website_quota_runtime_reservations_check5",
    "website_quota_runtime_reservations_check6",
    "website_quota_runtime_reservations_dispatch_digest_check",
    "website_quota_runtime_reservations_dispatch_token_check",
    "website_quota_runtime_reservations_intent_digest_check",
    "website_quota_runtime_reservations_manifest_check",
    "website_quota_runtime_reservations_operation_id_check",
    "website_quota_runtime_reservations_operation_kind_check",
    "website_quota_runtime_reservations_phase_check",
    "website_quota_runtime_reservations_photo_units_check",
    "website_quota_runtime_reservations_protocol_check",
    "website_quota_runtime_reservations_reserved_at_check",
    "website_quota_runtime_reservations_send_token_check",
    "website_quota_runtime_reservations_session_login_check",
    "website_quota_runtime_reservations_text_units_check",
    "website_quota_runtime_reservations_unit_rule_version_check",
    "website_quota_runtime_reservations_worker_instance_check"
  ],
  "website_quota_runtime_units": [
    "website_quota_runtime_units_account_id_check",
    "website_quota_runtime_units_attempt_id_check",
    "website_quota_runtime_units_check",
    "website_quota_runtime_units_check1",
    "website_quota_runtime_units_check2",
    "website_quota_runtime_units_check3",
    "website_quota_runtime_units_check4",
    "website_quota_runtime_units_check5",
    "website_quota_runtime_units_check6",
    "website_quota_runtime_units_check7",
    "website_quota_runtime_units_operation_id_check",
    "website_quota_runtime_units_ordinal_check",
    "website_quota_runtime_units_reserved_at_check",
    "website_quota_runtime_units_resource_check",
    "website_quota_runtime_units_state_check",
    "website_quota_runtime_units_terminal_digest_check",
    "website_quota_runtime_units_terminal_event_id_check",
    "website_quota_runtime_units_terminal_proof_digest_check",
    "website_quota_runtime_units_terminal_reason_check",
    "website_quota_runtime_units_unknown_digest_check",
    "website_quota_runtime_units_unknown_event_id_check"
  ],
  "website_quota_units": [
    "website_quota_units_charged_at_check",
    "website_quota_units_charged_day_check",
    "website_quota_units_check",
    "website_quota_units_check1",
    "website_quota_units_check2",
    "website_quota_units_check3",
    "website_quota_units_check4",
    "website_quota_units_check5",
    "website_quota_units_ordinal_check",
    "website_quota_units_released_at_check",
    "website_quota_units_reserve_day_check",
    "website_quota_units_reserved_at_check",
    "website_quota_units_resource_check",
    "website_quota_units_state_check",
    "website_quota_units_terminal_digest_check",
    "website_quota_units_terminal_event_id_check",
    "website_quota_units_terminal_proof_digest_check",
    "website_quota_units_terminal_reason_check",
    "website_quota_units_unknown_at_check",
    "website_quota_units_unknown_digest_check",
    "website_quota_units_unknown_event_id_check"
  ]
}).map(([table,names])=>[table,new Set(names)]));
const operations=new Map(Object.entries({
  "website_begin_appearance_delivery_operation": "appearance_delivery_begin",
  "website_read_appearance_delivery_operation": "appearance_delivery_read",
  "website_store_appearance_delivery_generation": "appearance_generation_store",
  "website_store_appearance_delivery_diagnostic": "appearance_diagnostic_store",
  "website_begin_appearance_dispatch": "appearance_dispatch_begin",
  "website_cancel_appearance_delivery_operation": "appearance_delivery_cancel",
  "website_wa_resolve_real_route": "wa_route_resolve"
}));
const operationCodes=new Set([...operations.values(),'proactive_accept_generation','other_native_query']);
function queryOperationOf(sql){
 if(typeof sql!=='string')return 'other_native_query';
 // Only match the known parameterized SELECT shape; no free-form SQL is emitted.
 const m=/^select local_sandbox\.([a-z_]+)\((?:\$\d+(?:::jsonb)?(?:,\s*\$\d+(?:::jsonb)?)*)?\) as state$/.exec(sql);
 return m&&operations.get(m[1])||'other_native_query';
}
function pgIdentityOf(e){
 const names=e?.schema==='local_sandbox'&&typeof e?.table==='string'?constraintsByTable.get(e.table):null;
 return {pgTable:names?e.table:null,pgConstraint:names&&names.has(e.constraint)?e.constraint:null};
}
function safeDiagnosticFields(e){
 const names=typeof e?.pgTable==='string'?constraintsByTable.get(e.pgTable):null;
 return {pgTable:names?e.pgTable:null,pgConstraint:names&&names.has(e.pgConstraint)?e.pgConstraint:null,queryOperation:operationCodes.has(e?.queryOperation)?e.queryOperation:null};
}
module.exports={queryOperationOf,pgIdentityOf,safeDiagnosticFields};
