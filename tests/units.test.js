import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVerdict, clampLevel, STOP_WORD, saysStopWord } from '../server/levels.js';
import { normalizeNumber, parseAllowlist, maskNumber } from '../server/phone.js';
import { parseProfile, loadProfiles, withVoiceProvider, loadBasePrompt, assemblePrompt, cleanBasePrompt, extractPlaybook, publicProfile } from '../server/profiles.js';
import { extractRulebook } from '../server/judge.js';
import { buildAssistant } from '../server/vapi.js';

test('verdict comes from start vs final level', () => {
  assert.deepEqual(computeVerdict(4, 2), { verdict: 'calmed', change: -2 });
  assert.deepEqual(computeVerdict(4, 6), { verdict: 'escalated', change: 2 });
  assert.deepEqual(computeVerdict(3, 3), { verdict: 'held', change: 0 });
  assert.equal(computeVerdict(3, 'x').verdict, 'unknown');
  assert.equal(clampLevel(9), 6);
  assert.equal(clampLevel(0), 1);
});

test('phone numbers normalise to E.164', () => {
  assert.equal(normalizeNumber('(902) 555-0123'), '+19025550123');
  assert.equal(normalizeNumber('1-902-555-0123'), '+19025550123');
  assert.equal(normalizeNumber('+1 902 555 0123'), '+19025550123');
  assert.equal(normalizeNumber('555-0123'), null);
  assert.equal(normalizeNumber(''), null);
  assert.equal(normalizeNumber(undefined), null);
});

test('allowlist drops junk and duplicates; mask hides all but four digits', () => {
  assert.deepEqual(parseAllowlist('+19025550123, 9025550123,nope,,+17825550999'), ['+19025550123', '+17825550999']);
  assert.deepEqual(parseAllowlist(''), []);
  assert.equal(maskNumber('+19025550123'), '••• ••• 0123');
});

test('profile parsing requires the key fields', () => {
  const p = parseProfile('---\nid: a\nname: A B\ncard_line: Line\nstarting_level: 3\n---\n## Who you are\nText');
  assert.equal(p.startingLevel, 3);
  assert.equal(p.body, '## Who you are\nText');
  assert.throws(() => parseProfile('no frontmatter'));
  assert.throws(() => parseProfile('---\nid: a\nname: A\ncard_line: L\n---\nbody'));
});

test('the real prompt files load and assemble with no slots or human notes left', () => {
  const profiles = loadProfiles();
  assert.equal(profiles.length, 5);
  const base = loadBasePrompt();
  for (const p of profiles) {
    const prompt = assemblePrompt(base, p);
    assert.ok(!prompt.includes('{{'), 'no unfilled slot');
    assert.ok(!prompt.includes('<!--'), 'no HTML comments');
    assert.ok(!/PROPOSED|DRAFT/.test(prompt), 'no status markers');
    assert.ok(prompt.includes(`You are ${p.name}`));
    assert.ok(prompt.includes(`"${STOP_WORD}"`), 'the prompt names the kill word the server enforces');
    assert.ok(p.soreSpot.length > 10 && p.softSpot.length > 10, `${p.id} has sore and soft spots`);
    assert.ok(p.wants.length > 10, `${p.id} says what they want`);
    assert.ok(p.repOffer.length > 10, `${p.id} has a sample offer for the rep`);
    assert.ok(!assemblePrompt(base, p).includes(p.repOffer), 'the sample offer is not sent to the caller agent');
    assert.ok(p.voiceProvider && p.voiceId, `${p.id} has a voice`);
    assert.ok(p.startingLevel >= 2 && p.startingLevel <= 5, 'nobody starts at 1 or 6');
  }
  assert.deepEqual(Object.keys(publicProfile(profiles[0])).sort(), ['cardLine', 'id', 'name', 'repOffer', 'softSpot', 'soreSpot', 'startingLevel', 'startingLevelName', 'wants']);
});

test('the playbook is read from the trigger tables in the base prompt', () => {
  const pb = extractPlaybook(cleanBasePrompt(loadBasePrompt()));
  assert.equal(pb.calming.length, 9);
  assert.equal(pb.escalating.length, 9);
  assert.equal(pb.calming[1].behaviour, 'Acknowledges the feeling');
  assert.ok(pb.escalating.some((t) => t.behaviour === 'Tells you to calm down' && t.example.includes('calm down')));
  for (const t of [...pb.calming, ...pb.escalating]) assert.ok(t.behaviour && t.example && !t.behaviour.includes('---'));
});

test('the judge rulebook covers levels, triggers and endings but not voice rules', () => {
  const rb = extractRulebook(cleanBasePrompt(loadBasePrompt()));
  assert.ok(rb.startsWith('## Anger levels'));
  assert.ok(rb.includes('Calming triggers') && rb.includes('Escalating triggers') && rb.includes('Resolution rules'));
  assert.ok(!rb.includes('## Voice rules'));
});

test('assistant waits for the rep, carries the secret, and can hang up', () => {
  const [p] = loadProfiles();
  const a = buildAssistant({ profile: p, systemPrompt: 'PROMPT', webhookUrl: 'https://x.example/webhook/vapi/s', webhookSecret: 's', model: 'claude-sonnet-4-6', maxDurationSeconds: 420 });
  assert.equal(a.firstMessageMode, 'assistant-waits-for-user');
  assert.equal(a.firstMessage, undefined);
  assert.equal(a.server.headers['X-Vapi-Secret'], 's');
  assert.equal(a.model.messages[0].content, 'PROMPT');
  assert.deepEqual(a.model.tools, [{ type: 'endCall' }]);
  assert.ok(a.serverMessages.includes('end-of-call-report') && a.serverMessages.includes('transcript'));
  assert.ok(a.name.length <= 40);
  assert.equal(a.voice.provider, 'cartesia');
  assert.equal(a.voice.fallbackPlan, undefined);
});

test('VOICE_PROVIDER=11labs swaps every caller to ElevenLabs with their own voice as fallback', () => {
  for (const p of loadProfiles()) {
    assert.equal(withVoiceProvider(p, ''), p, 'unset leaves the profile alone');
    const e = withVoiceProvider(p, '11labs');
    const a = buildAssistant({ profile: e, systemPrompt: 'P', webhookUrl: 'https://x.example/h', webhookSecret: 's', model: 'm', maxDurationSeconds: 420 });
    assert.equal(a.voice.provider, '11labs');
    assert.equal(a.voice.voiceId, p.elevenLabsVoiceId);
    assert.ok(a.voice.speed >= 0.7 && a.voice.speed <= 1.2);
    assert.deepEqual(a.voice.fallbackPlan.voices, [{ provider: 'cartesia', voiceId: p.voiceId, model: 'sonic-3' }]);
  }
});

test('the kill word is spotted anywhere in a line, in any case', () => {
  assert.equal(STOP_WORD, 'papaya');
  for (const line of ['papaya', 'Okay, PAPAYA.', 'two papayas please']) assert.ok(saysStopWord(line), line);
  for (const line of ['', null, 'pay up', 'papa ya']) assert.ok(!saysStopWord(line), String(line));
});
