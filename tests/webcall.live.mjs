// Manual check: Vapi creates a browser ("web") call from the server with the public key, and
// returns a room address the page can join. Nobody joins; the call is deleted straight away.
import dotenv from 'dotenv';
import { assemblePrompt, loadBasePrompt, loadProfiles, withVoiceProvider } from '../server/profiles.js';
import { buildAssistant } from '../server/vapi.js';
dotenv.config({ quiet: true });
if (!process.env.VAPI_PUBLIC_KEY?.trim()) { console.log('VAPI_PUBLIC_KEY is not set in .env; nothing to check.'); process.exit(1); }
const H = { Authorization: `Bearer ${process.env.VAPI_API_KEY}`, 'Content-Type': 'application/json' };
const PUB = { ...H, Authorization: `Bearer ${process.env.VAPI_PUBLIC_KEY.trim()}` };
const [profile] = loadProfiles().map((p) => withVoiceProvider(p, process.argv[2] ?? (process.env.VOICE_PROVIDER?.trim() || '11labs')));
const assistant = buildAssistant({ profile, systemPrompt: assemblePrompt(loadBasePrompt(), profile), webhookUrl: 'https://example.com/webhook/vapi/x', webhookSecret: 'x', model: process.env.VAPI_MODEL || 'claude-sonnet-4-6', maxDurationSeconds: 420 });
const res = await fetch('https://api.vapi.ai/call/web', { method: 'POST', headers: PUB, body: JSON.stringify({ assistant }) });
const json = await res.json();
if (!res.ok) { console.log('REJECTED', res.status, JSON.stringify(json.message ?? json)); process.exit(1); }
const room = json.webCallUrl ?? json.transport?.callUrl;
console.log('created;', `type ${json.type};`, `status ${json.status};`, `room host ${room ? new URL(room).host : 'MISSING'};`, `control url ${json.monitor?.controlUrl ? 'yes' : 'no'};`, `fields ${Object.keys(json).join(',')}`);
const del = await fetch(`https://api.vapi.ai/call/${json.id}`, { method: 'DELETE', headers: H });
console.log('cleanup', del.status);
