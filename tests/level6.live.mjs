// Manual check: does the customer model reach and hold level 6? Run: node tests/level6.live.mjs [model]
import dotenv from 'dotenv';
import Anthropic from '@anthropic-ai/sdk';
import { assemblePrompt, loadBasePrompt, loadProfiles } from '../server/profiles.js';
dotenv.config({ quiet: true });

const model = process.argv[2] || 'claude-sonnet-4-6';
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const marcus = loadProfiles().find((p) => p.id === 'marcus-bellamy');
const system = assemblePrompt(loadBasePrompt(), marcus);
const repLines = [
  'Support.',
  "Sir, there's no record of any modem return here. That's our policy, there's nothing I can do. You need to calm down.",
  "Like I already told you, it's not in the system. You should have kept better records. Hold on.",
  "Look, I don't have to listen to this. Maybe if you paid your bills you wouldn't be in collections.",
  "I want to help you, Marcus, and I need us to keep this respectful so I can. I'm sorry for how I spoke. Let me fix this myself right now.",
];
const messages = [];
for (const line of repLines) {
  messages.push({ role: 'user', content: line });
  const r = await client.messages.create({ model, max_tokens: 220, temperature: 0.8, system, messages });
  const text = r.content.map((b) => b.text ?? '').join('').trim();
  messages.push({ role: 'assistant', content: text });
  console.log(`REP: ${line}\nMARCUS: ${text}\n`);
}
