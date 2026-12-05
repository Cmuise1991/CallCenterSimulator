import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { loadProfiles } from '../server/profiles.js';

async function withServer(overrides, fn) {
  const started = [];
  const handled = [];
  const manager = {
    startCall: async (args) => { started.push(args); return { id: 'c1', status: 'queued' }; },
    handleWebhook: (m) => { handled.push(m); return true; },
    get: (id) => (id === 'c1' ? { id: 'c1', status: 'queued' } : null),
    endCall: async () => ({ id: 'c1', status: 'ended' }),
    subscribe: () => () => {},
  };
  const app = createApp({ manager, profiles: loadProfiles(), allowedNumbers: ['+19025550123', '+17825550999'], passcode: 'open-sesame', webhookSecret: 'hook-secret', ...overrides });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = 'GET', body, headers = {} } = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  try { await fn({ call, started, handled }); } finally { server.close(); }
}

const pass = { 'x-passcode': 'open-sesame' };

test('the API refuses requests without the passcode', async () => {
  await withServer({}, async ({ call }) => {
    assert.equal((await call('/api/config')).status, 401);
    assert.equal((await call('/api/config', { headers: { 'x-passcode': 'wrong' } })).status, 401);
    assert.equal((await call('/api/calls', { method: 'POST', body: { profileId: 'dana-whitlock', numberId: 0 } })).status, 401);
  });
});

test('an empty passcode setting never lets anyone in', async () => {
  await withServer({ passcode: '' }, async ({ call }) => {
    assert.equal((await call('/api/config', { headers: { 'x-passcode': '' } })).status, 401);
  });
});

test('config lists callers and masked numbers, never real numbers or prompts', async () => {
  await withServer({}, async ({ call }) => {
    const res = await call('/api/config', { headers: pass });
    const text = await res.text();
    const json = JSON.parse(text);
    assert.equal(json.profiles.length, 5);
    assert.deepEqual(json.numbers, [{ id: 0, label: '••• ••• 0123' }, { id: 1, label: '••• ••• 0999' }]);
    assert.ok(!text.includes('9025550123'));
    assert.ok(!text.includes('Sore spot'));
  });
});

test('a call can only go to a number on the allowlist, chosen by index', async () => {
  await withServer({}, async ({ call, started }) => {
    const post = (body) => call('/api/calls', { method: 'POST', headers: pass, body });
    assert.equal((await post({ profileId: 'dana-whitlock', numberId: 5 })).status, 400);
    assert.equal((await post({ profileId: 'dana-whitlock', numberId: null })).status, 400);
    assert.equal((await post({ profileId: 'dana-whitlock', numberId: '+15551234567' })).status, 400);
    assert.equal((await post({ profileId: 'dana-whitlock' })).status, 400);
    assert.equal((await post({ profileId: 'nobody', numberId: 0 })).status, 400);
    assert.equal(started.length, 0);
    assert.equal((await post({ profileId: 'marcus-bellamy', numberId: 1 })).status, 201);
    assert.equal(started[0].number, '+17825550999');
    assert.equal(started[0].profile.id, 'marcus-bellamy');
  });
});

test('calls are refused until the public address is ready', async () => {
  await withServer({ isReady: () => false }, async ({ call }) => {
    assert.equal((await call('/api/calls', { method: 'POST', headers: pass, body: { profileId: 'dana-whitlock', numberId: 0 } })).status, 503);
  });
});

test('the webhook needs the secret, by header or by path', async () => {
  await withServer({}, async ({ call, handled }) => {
    const body = { message: { type: 'status-update', call: { id: 'v' }, status: 'ringing' } };
    assert.equal((await call('/webhook/vapi', { method: 'POST', body })).status, 403);
    assert.equal((await call('/webhook/vapi/wrong', { method: 'POST', body })).status, 403);
    assert.equal((await call('/webhook/vapi', { method: 'POST', body, headers: pass })).status, 403);
    assert.equal(handled.length, 0);
    assert.equal((await call('/webhook/vapi', { method: 'POST', body, headers: { 'x-vapi-secret': 'hook-secret' } })).status, 200);
    assert.equal((await call('/webhook/vapi/hook-secret', { method: 'POST', body })).status, 200);
    assert.equal(handled.length, 2);
  });
});

test('unknown calls return 404', async () => {
  await withServer({}, async ({ call }) => {
    assert.equal((await call('/api/calls/nope', { headers: pass })).status, 404);
    assert.equal((await call('/api/calls/c1', { headers: pass })).status, 200);
  });
});

test('browser calls need no phone number, and are refused when not set up', async () => {
  await withServer({}, async ({ call, started }) => {
    assert.equal((await call('/api/calls', { method: 'POST', headers: pass, body: { profileId: 'dana-whitlock', mode: 'web' } })).status, 400);
    assert.equal(started.length, 0);
    assert.equal((await (await call('/api/config', { headers: pass })).json()).webCalls, false);
  });
  await withServer({ webCallsEnabled: true }, async ({ call, started }) => {
    assert.equal((await call('/api/calls', { method: 'POST', headers: pass, body: { profileId: 'dana-whitlock', mode: 'web' } })).status, 201);
    assert.equal(started[0].mode, 'web');
    assert.equal(started[0].number, undefined);
    assert.equal((await (await call('/api/config', { headers: pass })).json()).webCalls, true);
  });
});

test('five wrong passcodes lock that visitor out, even with the right one, until the time is up', async () => {
  let clock = 1_000_000;
  await withServer({ now: () => clock }, async ({ call }) => {
    const from = (ip, passcode) => call('/api/config', { headers: { 'x-passcode': passcode, 'x-forwarded-for': `9.9.9.9, ${ip}` } });
    for (let i = 0; i < 4; i++) assert.equal((await from('1.1.1.1', 'nope')).status, 401);
    assert.equal((await from('1.1.1.1', 'open-sesame')).status, 200, 'a right passcode before the fifth miss clears the count');
    for (let i = 0; i < 5; i++) assert.equal((await from('1.1.1.1', 'nope')).status, 401);
    const locked = await from('1.1.1.1', 'open-sesame');
    assert.equal(locked.status, 429);
    assert.match((await locked.json()).error, /15 minutes/);
    assert.equal((await from('2.2.2.2', 'open-sesame')).status, 200, 'other visitors are not affected');
    clock += 14 * 60 * 1000;
    assert.equal((await from('1.1.1.1', 'open-sesame')).status, 429);
    clock += 61 * 1000;
    assert.equal((await from('1.1.1.1', 'open-sesame')).status, 200);
  });
});

test('wrong guesses spaced further apart than the lockout period do not add up', async () => {
  let clock = 1_000_000;
  await withServer({ now: () => clock }, async ({ call }) => {
    const guess = () => call('/api/config', { headers: { 'x-passcode': 'nope', 'x-forwarded-for': '3.3.3.3' } });
    for (let i = 0; i < 8; i++) { assert.equal((await guess()).status, 401); clock += 16 * 60 * 1000; }
  });
});
