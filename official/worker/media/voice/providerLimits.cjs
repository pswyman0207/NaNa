'use strict';
// VOICE-WA-03 v6 (nocap): provider limits used by the voice line. Each number is copied from an official page;
// where no page gives a number we do not invent one (the cap is removed instead).
// GEMINI_REQUEST_MAX_BYTES: "total request size ... 20 MB" (inline data) https://ai.google.dev/gemini-api/docs/audio
// GEMINI_AUDIO_MAX_SECONDS: "maximum supported length of audio data in a single prompt is 9.5 hours" (same page).
// GEMINI_SERVER_MAX_MS: non-streaming generateContent: "the server closes the connection after 10 minutes"
//   https://ai.google.dev/gemini-api/docs/generate-content/long-decode ; X-Server-Timeout default 600s
//   https://ai.google.dev/gemini-api/docs/generate-content/flex-inference
// ASR_MAX_OUTPUT_TOKENS: gemini-3.8-flash "Output token limit 65,536" https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash
// WHATSAPP_AUDIO_MAX_BYTES: audio "16 MB" https://developers.facebook.com/docs/whatsapp/cloud-api/messages/audio-messages
// ASSISTANT_VOICE_HOOK_TIMEOUT_MS: 助手 live voiceHookTimeoutMs (websitePhoneIngress.cjs:38, websitePublicWaService.cjs:91,
//   run-worker.cjs:73) = 90000. Our whole per-note budget (queue wait + download + ASR) must finish before it.
// ASSISTANT_TEXT_MAX_CHARS: 助手 ingress accepts r.text.length<=8000 (websitePhoneIngress.cjs:69); longer text is dropped there.
const GEMINI_REQUEST_MAX_BYTES=20000000,GEMINI_AUDIO_MAX_SECONDS=9.5*3600,GEMINI_SERVER_MAX_MS=600000,ASR_MAX_OUTPUT_TOKENS=65536,WHATSAPP_AUDIO_MAX_BYTES=16000000;
// OPENAI_REQUEST_TIMEOUT_MS: official OpenAI client default — "Requests time out after 10 minutes by default"
//   https://github.com/openai/openai-node#timeouts (PM-approved v6: reply timeouts = 600 s, same as Gemini server max).
const OPENAI_REQUEST_TIMEOUT_MS=600000;
const ASSISTANT_VOICE_HOOK_TIMEOUT_MS=90000,HOOK_MARGIN_MS=2000,ASSISTANT_TEXT_MAX_CHARS=8000;
module.exports=Object.freeze({OPENAI_REQUEST_TIMEOUT_MS,GEMINI_REQUEST_MAX_BYTES,GEMINI_AUDIO_MAX_SECONDS,GEMINI_SERVER_MAX_MS,ASR_MAX_OUTPUT_TOKENS,WHATSAPP_AUDIO_MAX_BYTES,ASSISTANT_VOICE_HOOK_TIMEOUT_MS,HOOK_MARGIN_MS,ASSISTANT_TEXT_MAX_CHARS});
