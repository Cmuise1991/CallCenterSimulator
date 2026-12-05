// The HTTP layer. Built as a function so tests can run it with fake dependencies.

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { CallError } from './calls.js';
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

// The server sits behind a tunnel, so every request arrives from localhost. The tunnel
// (Cloudflare or Tailscale) puts the real visitor last in X-Forwarded-For; earlier entries
// can be made up by the visitor, so only the last one is used.
function visitorKey(req) {
  const forwarded = String(req.get('x-forwarded-for') ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  return forwarded.at(-1) || req.socket?.remoteAddress || 'unknown';
}

export function createApp({ manager, profiles, allowedNumbers, passcode, webhookSecret, playbook = { calming: [], escalating: [] }, webCallsEnabled = false, isReady = () => true, log = () => {}, now = () => Date.now() }) {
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
      numbers: allowedNumbers.map((n, i) => ({ id: i, label: maskNumber(n) })),
    });
  });

  api.post('/calls', async (req, res) => {
    if (!isReady()) return res.status(503).json({ error: 'The server is still starting up. Try again in a few seconds.' });
    const profile = profiles.find((p) => p.id === req.body?.profileId);
    // The browser only ever sends an index into the allowlist, never a phone number.
    const numberId = req.body?.numberId;
    const number = Number.isInteger(numberId) ? allowedNumbers[numberId] : undefined;
    const web = req.body?.mode === 'web';
    if (!profile) return res.status(400).json({ error: 'Pick a caller.' });
    if (web && !webCallsEnabled) return res.status(400).json({ error: 'Browser calls are not set up on this server.' });
    if (!web && !number) return res.status(400).json({ error: 'Pick a phone number from the list.' });
    try {
      const call = await manager.startCall(web
        ? { profile, profilePublic: publicProfile(profile), mode: 'web', numberMasked: 'This browser' }
        : { profile, profilePublic: publicProfile(profile), mode: 'phone', number, numberMasked: maskNumber(number) });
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

  api.post('/calls/:id/end', async (req, res) => {
    try {
      res.json(await manager.endCall(req.params.id));
    } catch (err) {
      res.status(err instanceof CallError ? err.status : 502).json({ error: err.message });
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
