// Manual check: a short typed conversation with Priya through the real Claude API, using the
// same code path as the page's text chat. Costs a few cents. Places no call.
import dotenv from 'dotenv';
import { createCustomerChat } from '../server/chat.js';
import { assemblePrompt, loadBasePrompt, loadProfiles, loadTextChatPrompt } from '../server/profiles.js';
dotenv.config({ quiet: true });

const priya = loadProfiles().find((p) => p.id === 'priya-nair');
const systemPrompt = `${assemblePrompt(loadBasePrompt(), priya)}\n\n${loadTextChatPrompt()}`;
const chat = createCustomerChat({ apiKey: process.env.ANTHROPIC_API_KEY, ...(process.env.TEXT_CHAT_MODEL?.trim() ? { model: process.env.TEXT_CHAT_MODEL.trim() } : {}) });

const repLines = [
  'Thank you for calling NorthLink Internet, this is Sam. How can I help you today?',
  "So you've restarted the modem five times, swapped the cable and tested wired, and it still drops between two and four. I won't ask you to do any of that again.",
  "I'm running a line test now and booking a technician for tomorrow morning. The ticket stays open until it's fixed, and I'm crediting you for the two weeks.",
  'end simulation',
];
const turns = [];
for (const line of repLines) {
  turns.push({ role: 'rep', text: line });
  console.log(`REP:      ${line}`);
  const reply = await chat.reply({ systemPrompt, turns });
  if (reply.text) turns.push({ role: 'customer', text: reply.text });
  console.log(`CUSTOMER: ${reply.text || '(no words)'}${reply.ended ? '   [ended the conversation]' : ''}`);
  if (reply.ended) break;
}
