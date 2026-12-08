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

test('the report form files an issue, is off without a token, and is limited per visitor', async () => {
  await withServer({}, async ({ call }) => {
    assert.equal((await (await call('/api/config', { headers: pass })).json()).issues, null);
    assert.equal((await call('/api/issues', { method: 'POST', headers: pass, body: { title: 'Meter froze', details: 'x' } })).status, 503);
  });
  const { createIssueReporter } = await import('../server/issues.js');
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, init, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ number: 7, html_url: 'https://github.com/o/r/issues/7' }) }; };
  const issues = createIssueReporter({ token: 'tok', repo: 'o/r', fetchImpl });
  let clock = 5_000_000;
  await withServer({ issues, now: () => clock }, async ({ call }) => {
    const post = (body, ip = '4.4.4.4') => call('/api/issues', { method: 'POST', headers: { ...pass, 'x-forwarded-for': ip }, body });
    assert.equal((await call('/api/issues', { method: 'POST', body: { title: 'Meter froze', details: 'x' } })).status, 401, 'needs the passcode');
    assert.deepEqual((await (await call('/api/config', { headers: pass })).json()).issues, { listUrl: 'https://github.com/o/r/issues' });
    const short = await post({ title: 'hi', details: 'too short a title' });
    assert.equal(short.status, 400);
    assert.match((await short.json()).error, /at least 3 characters/);
    assert.equal((await post({ title: '   ', details: 'no title' })).status, 400);
    assert.equal((await post({ title: 'Meter froze', details: '' })).status, 400);
    assert.equal(sent.length, 0);
    const ok = await post({ kind: 'bug', title: 'Meter froze   mid-call', details: 'Picked Priya.\nHey @octocat look', name: 'Sam' });
    assert.equal(ok.status, 201);
    assert.deepEqual(await ok.json(), { number: 7, url: 'https://github.com/o/r/issues/7' });
    assert.equal(sent[0].url, 'https://api.github.com/repos/o/r/issues');
    assert.equal(sent[0].init.headers.Authorization, 'Bearer tok');
    assert.equal(sent[0].body.title, '[Bug] Meter froze mid-call');
    assert.deepEqual(sent[0].body.labels, ['bug']);
    assert.ok(sent[0].body.body.includes('Reported by: Sam'));
    assert.ok(!sent[0].body.body.includes('@octocat'), 'mentions are defused');
    for (let i = 0; i < 4; i++) assert.equal((await post({ title: 'Another one', details: 'd' })).status, 201);
    assert.equal((await post({ title: 'One too many', details: 'd' })).status, 429);
    assert.equal((await post({ title: 'Someone else', details: 'd' }, '5.5.5.5')).status, 201);
    clock += 61 * 60 * 1000;
    assert.equal((await post({ title: 'An hour later', details: 'd' })).status, 201);
  });
});

test('a report GitHub refuses comes back as an error, not a crash', async () => {
  const { createIssueReporter } = await import('../server/issues.js');
  const issues = createIssueReporter({ token: 'bad', repo: 'o/r', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: 'Bad credentials' }) }) });
  await withServer({ issues }, async ({ call }) => {
    const res = await call('/api/issues', { method: 'POST', headers: pass, body: { title: 'Meter froze', details: 'd' } });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /Bad credentials/);
  });
});

test('text chat starts without a phone or a public address, and messages go to the call manager', async () => {
  await withServer({}, async ({ call }) => {
    assert.equal((await call('/api/calls', { method: 'POST', headers: pass, body: { profileId: 'dana-whitlock', mode: 'text' } })).status, 400);
    assert.equal((await (await call('/api/config', { headers: pass })).json()).textChat, false);
  });
  const sent = [];
  const manager = {
    startCall: async (args) => ({ id: 'c1', mode: args.mode, status: 'in-progress' }),
    sendMessage: async (id, text) => { sent.push([id, text]); return { id, turns: [{ role: 'rep', text }] }; },
    handleWebhook: () => true, get: () => null, endCall: async () => ({}), subscribe: () => () => {},
  };
  await withServer({ textChatEnabled: true, isReady: () => false, manager }, async ({ call }) => {
    const started = await call('/api/calls', { method: 'POST', headers: pass, body: { profileId: 'dana-whitlock', mode: 'text' } });
    assert.equal(started.status, 201, 'no public address needed');
    assert.equal((await started.json()).mode, 'text');
    assert.equal((await call('/api/calls/c1/messages', { method: 'POST', body: { text: 'hi' } })).status, 401);
    const res = await call('/api/calls/c1/messages', { method: 'POST', headers: pass, body: { text: 'Hello there' } });
    assert.equal(res.status, 200);
    assert.deepEqual(sent, [['c1', 'Hello there']]);
  });
});
