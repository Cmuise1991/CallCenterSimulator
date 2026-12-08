// The HTTP layer. Built as a function so tests can run it with fake dependencies.

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { CallError } from './calls.js';
import { IssueError } from './issues.js';
import { LEVELS } from './levels.js';
import { maskNumber } from './phone.js';
import { publicProfile } from './profiles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  // Fail closed when nothing is configured: empty never matches.
  return y.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Passcode lockout: after this many wrong guesses in a row, that visitor is refused for a while,
// even with the right passcode, so the passcode cannot be found by trying them all.
export const MAX_WRONG_GUESSES = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_TRACKED_VISITORS = 5000;

// Report form: each visitor, and the page as a whole, can only file so many issues, so the
// public repo cannot be flooded through it.
export const REPORTS_PER_VISITOR_PER_HOUR = 5;
export const REPORTS_PER_DAY = 40;

// The server sits behind a tunnel, so every request arrives from localhost. The tunnel
// (Cloudflare or Tailscale) puts the real visitor last in X-Forwarded-For; earlier entries
// can be made up by the visitor, so only the last one is used.
function visitorKey(req) {
  const forwarded = String(req.get('x-forwarded-for') ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  return forwarded.at(-1) || req.socket?.remoteAddress || 'unknown';
}

export function createApp({ manager, profiles, allowedNumbers, passcode, webhookSecret, playbook = { calming: [], escalating: [] }, webCallsEnabled = false, textChatEnabled = false, issues = null, isReady = () => true, log = () => {}, now = () => Date.now() }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // --- Vapi webhook: authenticated by the shared secret, never by the passcode ---
  app.post(['/webhook/vapi', '/webhook/vapi/:secret'], (req, res) => {
    const ok = safeEqual(req.get('x-vapi-secret'), webhookSecret) || safeEqual(req.params.secret, webhookSecret);
    if (!ok) return res.status(403).json({ error: 'forbidden' });
    const message = req.body?.message;
    res.json({}); // answer first; Vapi does not wait on our processing
    try {
      if (message?.type) manager.handleWebhook(message);
    } catch (err) {
      log('webhook handling failed', err.message);
    }
  });

  // --- Everything under /api needs the page passcode ---
  const api = express.Router();
  const guesses = new Map(); // visitor -> { wrong, lastWrongAt, lockedUntil }
  api.use((req, res, next) => {
    const key = visitorKey(req);
    const entry = guesses.get(key);
    if (entry?.lockedUntil > now()) {
      const minutes = Math.ceil((entry.lockedUntil - now()) / 60000);
      res.set('Retry-After', String(Math.ceil((entry.lockedUntil - now()) / 1000)));
      return res.status(429).json({ error: `Too many wrong passcodes. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    }
    if (safeEqual(req.get('x-passcode') ?? req.query.p, passcode)) {
      guesses.delete(key);
      return next();
    }
    // Old wrong guesses stop counting once a full lockout period has passed without another.
    const wrong = (entry && now() - entry.lastWrongAt < LOCKOUT_MS ? entry.wrong : 0) + 1;
    const locked = wrong >= MAX_WRONG_GUESSES;
    if (guesses.size >= MAX_TRACKED_VISITORS && !guesses.has(key)) {
      for (const [k, e] of guesses) if (!(e.lockedUntil > now()) && now() - e.lastWrongAt >= LOCKOUT_MS) guesses.delete(k);
      if (guesses.size >= MAX_TRACKED_VISITORS) guesses.delete(guesses.keys().next().value);
    }
    guesses.set(key, { wrong: locked ? 0 : wrong, lastWrongAt: now(), lockedUntil: locked ? now() + LOCKOUT_MS : 0 });
    if (locked) log(`passcode lockout for ${key} after ${MAX_WRONG_GUESSES} wrong guesses`);
    res.status(401).json({ error: 'Wrong passcode.' });
  });

  api.get('/config', (req, res) => {
    res.json({
      ready: isReady(),
      levels: LEVELS,
      profiles: profiles.map(publicProfile),
      playbook,
      webCalls: webCallsEnabled,
      textChat: textChatEnabled,
      issues: issues ? { listUrl: issues.listUrl } : null,
      numbers: allowedNumbers.map((n, i) => ({ id: i, label: maskNumber(n) })),
    });
  });

  api.post('/calls', async (req, res) => {
    const profile = profiles.find((p) => p.id === req.body?.profileId);
    // The browser only ever sends an index into the allowlist, never a phone number.
    const numberId = req.body?.numberId;
    const number = Number.isInteger(numberId) ? allowedNumbers[numberId] : undefined;
    const mode = ['web', 'text'].includes(req.body?.mode) ? req.body.mode : 'phone';
    // Voice calls need the public address for Vapi's webhooks; a text chat does not.
    if (mode !== 'text' && !isReady()) return res.status(503).json({ error: 'The server is still starting up. Try again in a few seconds.' });
    if (!profile) return res.status(400).json({ error: 'Pick a caller.' });
    if (mode === 'web' && !webCallsEnabled) return res.status(400).json({ error: 'Browser calls are not set up on this server.' });
    if (mode === 'text' && !textChatEnabled) return res.status(400).json({ error: 'Text chat is not set up on this server.' });
    if (mode === 'phone' && !number) return res.status(400).json({ error: 'Pick a phone number from the list.' });
    try {
      const where = { web: 'This browser', text: 'Text chat' };
      const call = await manager.startCall(mode === 'phone'
        ? { profile, profilePublic: publicProfile(profile), mode, number, numberMasked: maskNumber(number) }
        : { profile, profilePublic: publicProfile(profile), mode, numberMasked: where[mode] });
      res.status(201).json(call);
    } catch (err) {
      res.status(err instanceof CallError ? err.status : 500).json({ error: err.message });
    }
  });

  api.get('/calls/:id', (req, res) => {
    const call = manager.get(req.params.id);
    if (!call) return res.status(404).json({ error: 'No such call.' });
    res.json(call);
  });

  // Text chat: one typed message from the rep; the reply comes back in the call state.
  api.post('/calls/:id/messages', async (req, res) => {
    try {
      res.json(await manager.sendMessage(req.params.id, req.body?.text));
    } catch (err) {
      res.status(err instanceof CallError ? err.status : 500).json({ error: err instanceof CallError ? err.message : 'The message could not be sent.' });
    }
  });

  api.post('/calls/:id/end', async (req, res) => {
    try {
      res.json(await manager.endCall(req.params.id));
    } catch (err) {
      res.status(err instanceof CallError ? err.status : 502).json({ error: err.message });
    }
  });

  // Report form -> a GitHub issue on the project's repo.
  const reportTimes = []; // { at, key } for the last day
  api.post('/issues', async (req, res) => {
    if (!issues) return res.status(503).json({ error: 'The report form is not set up on this server.' });
    const key = visitorKey(req);
    const t = now();
    while (reportTimes.length && t - reportTimes[0].at > 24 * 3600 * 1000) reportTimes.shift();
    const mine = reportTimes.filter((r) => r.key === key && t - r.at < 3600 * 1000).length;
    if (mine >= REPORTS_PER_VISITOR_PER_HOUR) return res.status(429).json({ error: 'You have sent a lot of reports in the last hour. Try again later.' });
    if (reportTimes.length >= REPORTS_PER_DAY) return res.status(429).json({ error: 'The report form has reached its limit for today. Try again tomorrow.' });
    try {
      const filed = await issues.submit(req.body ?? {});
      reportTimes.push({ at: t, key });
      res.status(201).json(filed);
    } catch (err) {
      if (!(err instanceof IssueError) || err.status !== 400) log('report failed', err.message);
      res.status(err instanceof IssueError ? err.status : 500).json({ error: err instanceof IssueError ? err.message : 'The report could not be sent.' });
    }
  });

  // Live updates: every change is pushed as the full call state.
  api.get('/calls/:id/events', (req, res) => {
    const current = manager.get(req.params.id);
    if (!current) return res.status(404).json({ error: 'No such call.' });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const send = (state) => res.write(`data: ${JSON.stringify(state)}\n\n`);
    send(current);
    const unsubscribe = manager.subscribe(req.params.id, send);
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
    req.on('close', () => { clearInterval(heartbeat); unsubscribe?.(); });
  });

  app.use('/api', api);
  app.use(express.static(path.join(__dirname, '..', 'public')));
  return app;
}
