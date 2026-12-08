import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallManager, CallError } from '../server/calls.js';

const profile = { id: 'dana', name: 'Dana Whitlock', startingLevel: 4, soreSpot: 's', softSpot: 't' };
const profilePublic = { id: 'dana', name: 'Dana Whitlock', startingLevel: 4 };

// Timers run only when the test says so.
function fakeTimers() {
  const pending = new Map(); let n = 0;
  return {
    setTimeout: (fn) => { pending.set(++n, fn); return n; },
    clearTimeout: (id) => pending.delete(id),
    async flush() { for (const [id, fn] of [...pending]) { pending.delete(id); await fn(); } },
    size: () => pending.size,
  };
}

function setup({ track = [], score, createCall } = {}) {
  const timers = fakeTimers();
  const saved = [];
  const trackCalls = [];
  const vapi = {
    createCall: createCall ?? (async () => ({ id: 'vapi-1', status: 'queued', monitor: { controlUrl: 'https://ctl/1' } })),
    getCall: async () => ({ status: 'ended', endedReason: 'customer-ended-call', artifact: { transcript: 'User: Hello\nAI: Finally.' } }),
    ended: [],
    async endCall(url) { this.ended.push(url); },
  };
  const judge = {
    async trackLevel(input) { trackCalls.push(input); return track.shift() ?? { level: input.previousLevel, direction: 'none', trigger: '' }; },
    scoreCall: score ?? (async () => ({ final_level: 2, peak_level: 5, ending: 'good', timeline: [], calming_triggers_hit: ['Apologised'], escalating_triggers_hit: [], summary: 'S', did_well: 'W', do_differently: 'D' })),
  };
  let clock = 1000;
  const manager = createCallManager({ vapi, judge, phoneNumberId: 'pn', buildAssistantFor: () => ({}), persist: (s, t) => saved.push({ s, t }), timers, now: () => (clock += 1000) });
  return { manager, timers, vapi, saved, trackCalls };
}

const msg = (type, extra = {}) => ({ type, call: { id: 'vapi-1' }, ...extra });
const start = (m) => m.startCall({ profile, profilePublic, number: '+19025550123', numberMasked: '••• ••• 0123' });

test('a call starts at the profile level and only one runs at a time', async () => {
  const { manager } = setup();
  const call = await start(manager);
  assert.equal(call.status, 'queued');
  assert.equal(call.level, 4);
  assert.equal(call.history.length, 1);
  await assert.rejects(() => start(manager), (e) => e instanceof CallError && e.status === 409);
});

test('a Vapi failure is reported and does not block the next call', async () => {
  let fail = true;
  const { manager } = setup({ createCall: async () => { if (fail) throw new Error('bad voice'); return { id: 'vapi-1', status: 'queued' }; } });
  await assert.rejects(() => start(manager), (e) => e.status === 502 && /bad voice/.test(e.message));
  fail = false;
  assert.equal((await start(manager)).status, 'queued');
});

test('final transcripts become turns; partials and unknown calls are ignored', async () => {
  const { manager } = setup();
  const { id } = await start(manager);
  assert.equal(manager.handleWebhook({ type: 'transcript', call: { id: 'someone-else' }, transcript: 'x' }), false);
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'partial', transcript: 'Thanks for' }));
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'Thanks for calling.' }));
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'How can I help?' }));
  manager.handleWebhook(msg('transcript', { role: 'assistant', transcriptType: 'final', transcript: 'Finally, a human.' }));
  const turns = manager.get(id).turns;
  assert.deepEqual(turns.map((t) => [t.role, t.text]), [['rep', 'Thanks for calling. How can I help?'], ['customer', 'Finally, a human.']]);
});

test('the live meter follows the judge but never jumps more than two levels', async () => {
  const { manager, timers, trackCalls } = setup({ track: [{ level: 1, direction: 'down', trigger: 'Apologised' }] });
  const { id } = await start(manager);
  const seen = [];
  manager.subscribe(id, (s) => seen.push(s.level));
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: "I'm so sorry about that." }));
  await timers.flush();
  const state = manager.get(id);
  assert.equal(state.level, 2, 'bounded to two below 4');
  assert.deepEqual(state.lastTrigger, { t: state.lastTrigger.t, level: 2, direction: 'down', trigger: 'Apologised', repTurn: 1 });
  assert.equal(trackCalls[0].previousLevel, 4);
  assert.ok(seen.includes(2));
});

test('re-judging the same rep turn replaces the reading instead of stacking', async () => {
  const { manager, timers, trackCalls } = setup({ track: [
    { level: 5, direction: 'up', trigger: 'Flat greeting' },
    { level: 5, direction: 'up', trigger: 'Flat greeting, asked to repeat' },
    { level: 4, direction: 'none', trigger: '' },
    { level: 3, direction: 'down', trigger: 'Apologised' },
  ] });
  const { id } = await start(manager);
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'Yeah?' }));
  await timers.flush();
  assert.equal(manager.get(id).level, 5);
  // the customer replies: same rep turn is judged again, from the same baseline of 4
  manager.handleWebhook(msg('transcript', { role: 'assistant', transcriptType: 'final', transcript: 'Are you serious?' }));
  await timers.flush();
  let state = manager.get(id);
  assert.equal(trackCalls[1].previousLevel, 4, 'baseline is the level before the rep turn, not the current level');
  assert.equal(state.level, 5, 'not 6');
  assert.equal(state.history.length, 2, 'one entry for the turn, not two');
  assert.equal(state.history[1].trigger, 'Flat greeting, asked to repeat');
  // judged a third time, the judge changes its mind: the move is withdrawn
  manager.handleWebhook(msg('transcript', { role: 'assistant', transcriptType: 'final', transcript: 'Hello?' }));
  await timers.flush();
  state = manager.get(id);
  assert.equal(state.level, 4);
  assert.equal(state.history.length, 1);
  // a new rep turn starts from the current level
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: "I'm sorry." }));
  await timers.flush();
  state = manager.get(id);
  assert.equal(trackCalls[3].previousLevel, 4);
  assert.equal(state.level, 3);
  assert.equal(state.history.length, 2);
});

test('a judge failure during the call changes nothing', async () => {
  const { manager, timers, trackCalls } = setup();
  const { id } = await start(manager);
  trackCalls.push = () => { throw new Error('judge down'); }; // the next trackLevel call throws
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'Hello.' }));
  await timers.flush();
  const state = manager.get(id);
  assert.equal(state.level, 4);
  assert.equal(state.status, 'queued');
  assert.equal(state.history.length, 1);
});

test('the end-of-call report produces a scored result with a code-computed verdict', async () => {
  const { manager, saved } = setup();
  const { id } = await start(manager);
  manager.handleWebhook(msg('status-update', { status: 'in-progress' }));
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'Thanks for calling NorthLink.' }));
  manager.handleWebhook(msg('transcript', { role: 'assistant', transcriptType: 'final', transcript: 'Three days!' }));
  manager.handleWebhook(msg('end-of-call-report', { endedReason: 'assistant-ended-call', artifact: { transcript: 'ignored when turns exist' } }));
  await new Promise((r) => setImmediate(r));
  const state = manager.get(id);
  assert.equal(state.status, 'ended');
  assert.equal(state.resultStatus, 'ready');
  assert.equal(state.result.verdict, 'calmed');
  assert.equal(state.result.change, -2);
  assert.equal(state.result.finalLevel, 2);
  assert.equal(state.result.ending, 'good');
  assert.deepEqual(state.result.calmingTriggers, ['Apologised']);
  assert.equal(saved.length, 1);
  assert.match(saved[0].t, /^REP: Thanks for calling NorthLink\.\nCUSTOMER: Three days!$/);
  // a duplicate report must not score twice
  manager.handleWebhook(msg('end-of-call-report', {}));
  await new Promise((r) => setImmediate(r));
  assert.equal(saved.length, 1);
});

test('a call nobody answered is incomplete, not scored', async () => {
  let scored = 0;
  const { manager } = setup({ score: async () => { scored++; return {}; } });
  const { id } = await start(manager);
  manager.handleWebhook(msg('end-of-call-report', { endedReason: 'customer-did-not-answer', artifact: { transcript: '' } }));
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.get(id).result.verdict, 'incomplete');
  assert.equal(scored, 0);
});

test('if scoring fails the result falls back to the live meter reading', async () => {
  const { manager, timers } = setup({ track: [{ level: 5, direction: 'up', trigger: 'Said calm down' }], score: async () => { throw new Error('boom'); } });
  const { id } = await start(manager);
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'You need to calm down.' }));
  await timers.flush();
  manager.handleWebhook(msg('end-of-call-report', { endedReason: 'customer-ended-call' }));
  await new Promise((r) => setImmediate(r));
  const { result } = manager.get(id);
  assert.equal(result.verdict, 'escalated');
  assert.equal(result.finalLevel, 5);
});

test('a missed webhook is recovered by asking Vapi, using its transcript', async () => {
  const { manager, saved } = setup();
  const { id } = await start(manager);
  await manager.refreshFromVapi(id);
  await new Promise((r) => setImmediate(r));
  const state = manager.get(id);
  assert.equal(state.status, 'ended');
  assert.equal(state.resultStatus, 'ready');
  assert.match(saved[0].t, /^REP: Hello\nCUSTOMER: Finally\.$/);
});

test('ending a call uses the control address; an ended status with no report still finishes', async () => {
  const { manager, vapi, timers } = setup();
  const { id } = await start(manager);
  await manager.endCall(id);
  assert.deepEqual(vapi.ended, ['https://ctl/1']);
  manager.handleWebhook(msg('status-update', { status: 'ended', endedReason: 'assistant-ended-call-after-message-spoken' }));
  assert.equal(manager.get(id).resultStatus, 'none');
  await timers.flush(); // the grace period runs out with no report
  assert.equal(manager.get(id).resultStatus, 'ready');
  assert.equal((await start(manager)).status, 'queued', 'a new call can start afterwards');
});

test('a browser call is created as a web call and hands the room to the page once', async () => {
  const { manager, vapi } = setup();
  vapi.createWebCall = async ({ assistant }) => { vapi.webAssistant = assistant; return { id: 'vapi-web', status: 'queued', webCallUrl: 'https://room.example/abc' }; };
  const started = await manager.startCall({ profile, profilePublic, mode: 'web', numberMasked: 'This browser' });
  assert.equal(started.mode, 'web');
  assert.deepEqual(started.webCall, { id: 'vapi-web', webCallUrl: 'https://room.example/abc' });
  assert.ok(vapi.webAssistant, 'the same assistant is sent');
  assert.equal(manager.get(started.id).webCall, undefined, 'later reads do not repeat the room address');
  // Webhooks drive it exactly like a phone call.
  manager.handleWebhook({ type: 'status-update', status: 'in-progress', call: { id: 'vapi-web' } });
  assert.equal(manager.get(started.id).status, 'in-progress');
});

test('a browser call that never connected can be closed so the next one can start', async () => {
  const { manager, vapi } = setup();
  vapi.createWebCall = async () => ({ id: 'vapi-web', status: 'queued', webCallUrl: 'https://room.example/abc' });
  const started = await manager.startCall({ profile, profilePublic, mode: 'web', numberMasked: 'This browser' });
  const ended = await manager.endCall(started.id);
  assert.equal(ended.status, 'failed');
  assert.deepEqual(manager.activeIds(), []);
  await start(manager); // no 409
});

function textSetup({ replies = [], track = [] } = {}) {
  const timers = fakeTimers();
  const saved = [];
  const seen = [];
  const chat = { async reply(input) { seen.push(input); const r = replies.shift(); if (r instanceof Error) throw r; return r ?? { text: 'Fine.', ended: false }; } };
  const judge = {
    async trackLevel(input) { return track.shift() ?? { level: input.previousLevel, direction: 'none', trigger: '' }; },
    async scoreCall() { return { final_level: 2, peak_level: 4, ending: 'good', timeline: [], calming_triggers_hit: [], escalating_triggers_hit: [], summary: 'S', did_well: 'W', do_differently: 'D' }; },
  };
  const vapi = { createCall: async () => ({ id: 'vapi-1', status: 'queued', monitor: { controlUrl: 'https://ctl/1' } }), getCall: async () => ({}), endCall: async () => {} };
  let clock = 1000;
  const manager = createCallManager({ vapi, judge, phoneNumberId: 'pn', buildAssistantFor: () => ({}), chat, textPromptFor: (p) => `PROMPT for ${p.name}`, persist: (s, t) => saved.push({ s, t }), timers, now: () => (clock += 1000) });
  const open = () => manager.startCall({ profile, profilePublic, mode: 'text', numberMasked: 'Text chat' });
  return { manager, timers, saved, seen, open };
}

test('a text chat is live at once, sends the whole conversation to the customer, and records the reply', async () => {
  const { manager, seen, open } = textSetup({ replies: [{ text: 'Three days. Three days with no internet.', ended: false }, { text: 'Okay. Thank you.', ended: false }] });
  const call = await open();
  assert.equal(call.mode, 'text');
  assert.equal(call.status, 'in-progress');
  const after = await manager.sendMessage(call.id, '  Thanks for calling NorthLink,   this is Sam.  ');
  assert.deepEqual(after.turns.map((t) => [t.role, t.text]), [['rep', 'Thanks for calling NorthLink, this is Sam.'], ['customer', 'Three days. Three days with no internet.']]);
  assert.equal(seen[0].systemPrompt, 'PROMPT for Dana Whitlock');
  await manager.sendMessage(call.id, 'I am sorry about that.');
  assert.deepEqual(seen[1].turns.map((t) => t.role), ['rep', 'customer', 'rep']);
});

test('a text chat ends when the customer hangs up, and is scored like a call', async () => {
  const { manager, saved, open } = textSetup({ replies: [{ text: 'Thanks, Sam. Goodbye.', ended: true }] });
  const call = await open();
  await manager.sendMessage(call.id, 'A technician will be there at nine tomorrow.');
  await new Promise((r) => setImmediate(r));
  const done = manager.get(call.id);
  assert.equal(done.status, 'ended');
  assert.equal(done.resultStatus, 'ready');
  assert.equal(done.result.verdict, 'calmed');
  assert.match(saved[0].t, /^REP: A technician/);
  await assert.rejects(manager.sendMessage(call.id, 'Hello?'), (e) => e.status === 409);
});

test('a failed reply takes the message back out so it can be sent again', async () => {
  const { manager, open } = textSetup({ replies: [new Error('overloaded'), { text: 'Finally.', ended: false }] });
  const call = await open();
  await assert.rejects(manager.sendMessage(call.id, 'Hello, this is Sam.'), (e) => e.status === 502);
  assert.equal(manager.get(call.id).turns.length, 0);
  const after = await manager.sendMessage(call.id, 'Hello, this is Sam.');
  assert.deepEqual(after.turns.map((t) => t.text), ['Hello, this is Sam.', 'Finally.']);
});

test('text chats do not block voice calls or each other, and close when idle or ended', async () => {
  const { manager, timers, open } = textSetup();
  const a = await open();
  const b = await open();
  await start(manager); // a phone call can still start
  await assert.rejects(manager.sendMessage(a.id, ''), (e) => e.status === 400);
  await assert.rejects(manager.sendMessage(a.id, 'x'.repeat(601)), (e) => e.status === 400);
  await assert.rejects(manager.sendMessage('nope', 'hi'), (e) => e.status === 404);
  assert.equal((await manager.endCall(b.id)).status, 'ended');
  await timers.flush(); // the idle timer fires for the chat nobody typed in
  assert.equal(manager.get(a.id).status, 'ended');
  assert.equal(manager.get(a.id).result.verdict, 'incomplete');
});

test('text chat is refused when the server has no chat set up', async () => {
  const { manager } = setup();
  await assert.rejects(manager.startCall({ profile, profilePublic, mode: 'text', numberMasked: 'Text chat' }), (e) => e.status === 400);
});

test('the kill word hangs up a voice call as soon as it is heard, even mid-sentence', async () => {
  const { manager, vapi } = setup();
  const { id } = await start(manager);
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'final', transcript: 'The papayas are lovely this year' }));
  assert.deepEqual(vapi.ended, ['https://ctl/1']);
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'partial', transcript: 'papaya' }));
  assert.equal(vapi.ended.length, 1, 'it only hangs up once');
  manager.handleWebhook(msg('end-of-call-report', { endedReason: 'assistant-ended-call', artifact: { transcript: 'User: Papaya' } }));
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.get(id).endedReason, 'stop-word');
});

test('a partial transcript with the kill word hangs up before the final one arrives', async () => {
  const { manager, vapi } = setup();
  await start(manager);
  manager.handleWebhook(msg('transcript', { role: 'user', transcriptType: 'partial', transcript: 'okay PAPAYA' }));
  assert.equal(vapi.ended.length, 1);
});

test('the kill word ends a text chat without asking the customer for a reply', async () => {
  const { manager, seen, open } = textSetup();
  const call = await open();
  const after = await manager.sendMessage(call.id, 'Papaya!');
  assert.equal(after.status, 'ended');
  assert.equal(after.endedReason, 'stop-word');
  assert.equal(seen.length, 0);
  await assert.rejects(manager.sendMessage(call.id, 'Hello?'), (e) => e.status === 409);
});
