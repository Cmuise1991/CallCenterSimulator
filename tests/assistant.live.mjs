// Manual check: Vapi accepts the assistant we send for every caller. Creates each one as a
// saved assistant to trigger Vapi's validation, then deletes it. No call is placed.
// `node tests/assistant.live.mjs cartesia` checks the fallback voices instead.
import dotenv from 'dotenv';
import { assemblePrompt, loadBasePrompt, loadProfiles, withVoiceProvider } from '../server/profiles.js';
import { buildAssistant } from '../server/vapi.js';
dotenv.config({ quiet: true });
const H = { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' };
const base = loadBasePrompt();
for (const profile of loadProfiles().map((p) => withVoiceProvider(p, process.argv[2] ?? (process.env.VOICE_PROVIDER?.trim() || '11labs')))) {
  const body = buildAssistant({ profile, systemPrompt: assemblePrompt(base, profile), webhookUrl: 'https://example.com/webhook/vapi/x', webhookSecret: 'x', model: process.env.VAPI_MODEL || 'claude-sonnet-4-6', maxDurationSeconds: 420 });
  const res = await fetch('https://api.vapi.ai/assistant', { method: 'POST', headers: H, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) { console.log(profile.id, 'REJECTED', res.status, JSON.stringify(json.message)); continue; }
  const del = await fetch(`https://api.vapi.ai/assistant/${json.id}`, { method: 'DELETE', headers: H });
  console.log(profile.id, 'accepted;', `voice ${json.voice?.provider}/${json.voice?.voiceId};`, `cleanup ${del.status}`);
}
