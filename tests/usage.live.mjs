// Manual check: what the calls have cost so far, read from Vapi's call records. Places no call.
// ElevenLabs' own credit balance is not visible from here; this only counts the characters
// Vapi sent to ElevenLabs.
import dotenv from 'dotenv';
dotenv.config({ quiet: true });
const H = { Authorization: `Bearer ${process.env.VAPI_API_KEY}` };

const calls = await (await fetch('https://api.vapi.ai/call?limit=100', { headers: H })).json();
let total = 0;
const voice = {};
for (const c of calls) {
  total += c.cost ?? 0;
  for (const x of c.costs ?? []) {
    if (x.type !== 'voice') continue;
    const p = x.voice?.provider ?? 'unknown';
    voice[p] ??= { calls: 0, characters: 0, cost: 0 };
    voice[p].calls += 1;
    voice[p].characters += x.characters ?? 0;
    voice[p].cost += x.cost ?? 0;
  }
}
const first = calls.at(-1)?.createdAt?.slice(0, 10);
console.log(`${calls.length} calls on Vapi since ${first}; total Vapi cost $${total.toFixed(2)}`);
for (const [p, v] of Object.entries(voice)) console.log(`voice ${p}: ${v.calls} calls, ${v.characters} characters, $${v.cost.toFixed(2)} on the Vapi bill`);

// Vapi's own balance, if the API exposes it.
const org = await fetch('https://api.vapi.ai/org', { headers: H });
const body = await org.json().catch(() => null);
const found = {};
const walk = (o, pre = '') => {
  if (!o || typeof o !== 'object') return;
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object') walk(v, `${pre}${k}.`);
    else if (/credit|balance|plan|concurrency|minutes/i.test(k)) found[pre + k] = v;
  }
};
(Array.isArray(body) ? body : [body]).forEach((o) => walk(o));
console.log(`Vapi /org ${org.status}:`, JSON.stringify(found));
