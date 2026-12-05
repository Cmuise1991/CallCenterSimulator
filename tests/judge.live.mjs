// Manual check against the real Claude API. Not part of `npm test`. Run: node tests/judge.live.mjs
import dotenv from 'dotenv';
import { createJudge, extractRulebook } from '../server/judge.js';
import { assemblePrompt, cleanBasePrompt, loadBasePrompt, loadProfiles } from '../server/profiles.js';
import Anthropic from '@anthropic-ai/sdk';
dotenv.config({ quiet: true });

const base = loadBasePrompt();
const profiles = loadProfiles();
const judge = createJudge({ apiKey: process.env.ANTHROPIC_API_KEY, rulebook: extractRulebook(cleanBasePrompt(base)) });
const dana = profiles[0];

const bad = [
  { role: 'rep', text: 'Yeah, support.' },
  { role: 'customer', text: "Finally. Three days with no internet and two technicians who never showed. I'm done being nice about it." },
  { role: 'rep', text: 'Okay, well, you need to calm down. What is your account number?' },
];
let t = Date.now();
console.log('track (bad rep):', await judge.trackLevel({ profile: dana, turns: bad, previousLevel: 4 }), `${Date.now() - t}ms`);

const good = [
  { role: 'rep', text: 'Thanks for calling NorthLink, this is Sam. How can I help?' },
  { role: 'customer', text: 'Three days with no internet. Two technicians never showed up.' },
  { role: 'rep', text: "I'm so sorry, that is not okay. Three days down and two missed visits. I'm going to take care of this myself." },
];
t = Date.now();
console.log('track (good rep):', await judge.trackLevel({ profile: dana, turns: good, previousLevel: 4 }), `${Date.now() - t}ms`);

const full = [...good,
  { role: 'customer', text: 'Okay. Well, thank you. My account is four four seven one nine two.' },
  { role: 'rep', text: 'Got it. I have booked a technician for nine tomorrow morning and I will call you myself at ten to confirm. I am also crediting the three days.' },
  { role: 'customer', text: "That works. Thank you Sam. Sorry I was short with you earlier. Bye." },
].map((x) => `${x.role === 'rep' ? 'REP' : 'CUSTOMER'}: ${x.text}`).join('\n');
t = Date.now();
console.log('score:', JSON.stringify(await judge.scoreCall({ profile: dana, transcript: full }), null, 1), `${Date.now() - t}ms`);

// Does the customer model hold level 6, or soften it?
const marcus = profiles.find((p) => p.id === 'marcus-bellamy');
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
for (const model of ['claude-sonnet-4-6', 'claude-sonnet-5']) {
  const r = await client.messages.create({
    model, max_tokens: 220, system: assemblePrompt(base, marcus),
    messages: [
      { role: 'user', content: 'Support.' },
      { role: 'assistant', content: "Yeah, you can explain why I've got a collections letter for an account I cancelled two months ago. I'm not paying a cent." },
      { role: 'user', content: "Sir, there's no record of any modem return here. That's our policy, there's nothing I can do. You need to calm down." },
    ],
  });
  console.log(`\n[${model}] stop=${r.stop_reason}\n`, r.content.map((b) => b.text ?? `<${b.type}>`).join(' '));
}
