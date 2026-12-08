// Entry point: read .env, wire the pieces together, start listening.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { createCallManager } from './calls.js';
import { createCustomerChat } from './chat.js';
import { createIssueReporter } from './issues.js';
import { createJudge, extractRulebook } from './judge.js';
import { parseAllowlist } from './phone.js';
import { assemblePrompt, cleanBasePrompt, extractPlaybook, loadBasePrompt, loadProfiles, loadTextChatPrompt, withVoiceProvider } from './profiles.js';
import { startQuickTunnel } from './tunnel.js';
import { buildAssistant, createVapiClient } from './vapi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

const log = (...args) => console.log(new Date().toISOString(), ...args);
const env = process.env;

const required = ['VAPI_API_KEY', 'VAPI_PHONE_NUMBER_ID', 'VAPI_WEBHOOK_SECRET', 'PAGE_PASSCODE', 'ALLOWED_NUMBERS'];
const missing = required.filter((k) => !env[k]?.trim());
if (missing.length) {
  console.error(`Missing in .env: ${missing.join(', ')}`);
  process.exit(1);
}

const port = Number(env.PORT) || 3017;
const allowedNumbers = parseAllowlist(env.ALLOWED_NUMBERS);
if (!allowedNumbers.length) {
  console.error('ALLOWED_NUMBERS has no valid phone numbers. Use the form +19025550123, comma-separated.');
  process.exit(1);
}

// Prompts are read once at start-up. Restart the server after editing anything in prompts/.
const profiles = loadProfiles().map((p) => withVoiceProvider(p, env.VOICE_PROVIDER?.trim() || '11labs'));
const basePrompt = loadBasePrompt();
for (const p of profiles) {
  assemblePrompt(basePrompt, p); // fail now, not mid-demo, if a slot is unfilled
  if (!p.voiceProvider || !p.voiceId) { console.error(`Profile "${p.id}" has no voice_provider / voice_id.`); process.exit(1); }
}

let publicUrl = env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || null;

const judge = env.ANTHROPIC_API_KEY?.trim()
  ? createJudge({ apiKey: env.ANTHROPIC_API_KEY.trim(), rulebook: extractRulebook(cleanBasePrompt(basePrompt)) })
  : null;
if (!judge) log('ANTHROPIC_API_KEY is not set: calls will work, but there will be no live meter and no scoring.');

// Text chat (typing instead of talking) runs on our own Claude key, so it needs the same key.
const textChatPrompt = loadTextChatPrompt();
const chat = env.ANTHROPIC_API_KEY?.trim()
  ? createCustomerChat({ apiKey: env.ANTHROPIC_API_KEY.trim(), ...(env.TEXT_CHAT_MODEL?.trim() ? { model: env.TEXT_CHAT_MODEL.trim() } : {}) })
  : null;

log(chat ? 'Text chat is on' : 'ANTHROPIC_API_KEY is not set: text chat is switched off.');

const dataDir = path.join(ROOT, 'data', 'calls');
fs.mkdirSync(dataDir, { recursive: true });
const persist = (state, transcript) => {
  const stamp = new Date(state.createdAt).toISOString().replace(/[:.]/g, '-');
  fs.writeFile(path.join(dataDir, `${stamp}_${state.profile.id}.json`), JSON.stringify({ ...state, transcript }, null, 2), (err) => {
    if (err) log('could not save the call record', err.message);
  });
};

const vapiPublicKey = env.VAPI_PUBLIC_KEY?.trim() || '';
if (!vapiPublicKey) log('VAPI_PUBLIC_KEY is not set: phone calls work, but calls in the browser are switched off.');
const vapi = createVapiClient({ apiKey: env.VAPI_API_KEY.trim(), publicKey: vapiPublicKey });
const manager = createCallManager({
  vapi,
  judge,
  phoneNumberId: env.VAPI_PHONE_NUMBER_ID.trim(),
  chat,
  textPromptFor: (profile) => `${assemblePrompt(basePrompt, profile)}\n\n${textChatPrompt}`,
  persist,
  log,
  buildAssistantFor: (profile) => buildAssistant({
    profile,
    systemPrompt: assemblePrompt(basePrompt, profile),
    // The secret is sent both as a header and in the path; either one is accepted.
    webhookUrl: `${publicUrl}/webhook/vapi/${env.VAPI_WEBHOOK_SECRET.trim()}`,
    webhookSecret: env.VAPI_WEBHOOK_SECRET.trim(),
    model: env.VAPI_MODEL?.trim() || 'claude-sonnet-4-6',
    maxDurationSeconds: Number(env.MAX_CALL_SECONDS) || 420,
  }),
});

// The report form files issues on the project's GitHub repo. Off until a token is set.
const issueRepo = env.GITHUB_REPO?.trim() || 'Cmuise1991/CallCenterSimulator';
const issues = env.GITHUB_TOKEN?.trim() ? createIssueReporter({ token: env.GITHUB_TOKEN.trim(), repo: issueRepo }) : null;
log(issues ? `Report form files issues on ${issueRepo}` : 'GITHUB_TOKEN is not set: the report form is switched off.');

const app = createApp({
  manager,
  profiles,
  playbook: extractPlaybook(cleanBasePrompt(basePrompt)),
  allowedNumbers,
  webCallsEnabled: Boolean(vapiPublicKey),
  textChatEnabled: Boolean(chat),
  issues,
  passcode: env.PAGE_PASSCODE.trim(),
  webhookSecret: env.VAPI_WEBHOOK_SECRET.trim(),
  isReady: () => Boolean(publicUrl),
  log,
});

// Safety net for missed webhooks: check on any unfinished call every few seconds.
setInterval(() => {
  for (const id of manager.activeIds()) manager.refreshFromVapi(id).catch((err) => log('status check failed', err.message));
}, 5000).unref();

app.listen(port, async () => {
  log(`Customer Call Simulator listening on http://localhost:${port}`);
  log(`Voices: ${[...new Set(profiles.map((p) => p.voiceProvider))].join(', ')}`);
  log(`${profiles.length} callers loaded, ${allowedNumbers.length} number(s) on the allowlist`);
  if (publicUrl) return log(`Public address (from .env): ${publicUrl}`);
  try {
    const tunnel = await startQuickTunnel({ port, binary: env.CLOUDFLARED_BIN?.trim() || 'cloudflared', log });
    publicUrl = tunnel.url;
    log(`Public address (temporary tunnel): ${publicUrl}`);
    process.on('exit', tunnel.stop);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  } catch (err) {
    log(`No public address: ${err.message}. Set PUBLIC_BASE_URL in .env. Calls are disabled until then.`);
  }
});
