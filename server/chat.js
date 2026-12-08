// Text chat: the customer played by Claude directly, for people who would rather type than
// talk. Same prompt as the voice caller plus prompts/text-chat.md; no Vapi involved.

import Anthropic from '@anthropic-ai/sdk';

export const CHAT_MODEL = 'claude-sonnet-5-5';

const END_TOOL = {
  name: 'end_call',
  description: 'Ends the conversation. Use it after your last line: the good ending, the bad ending, or the stop phrase.',
  input_schema: { type: 'object', properties: {} },
};
// The voice caller hangs up on this phrase too (endCallPhrases in vapi.js).
const STOP_REPLY = /stopping the simulation/i;

// The conversation so far, as Claude messages: the rep is the user, the customer the assistant.
export function toMessages(turns) {
  return turns.map((t) => ({ role: t.role === 'rep' ? 'user' : 'assistant', content: t.text }));
}

export function createCustomerChat({ apiKey, model = CHAT_MODEL, client = new Anthropic({ apiKey }) }) {
  return {
    // Returns the customer's next line and whether they ended the conversation.
    async reply({ systemPrompt, turns }) {
      const response = await client.messages.create({
        model,
        // The limit covers the model's thinking as well as the reply. At 400 a reply was cut
        // off mid-sentence (issue #24); the prompt keeps replies short, not this number.
        max_tokens: 4000,
        output_config: { effort: 'low' },
        system: systemPrompt,
        messages: toMessages(turns),
        tools: [END_TOOL],
      });
      if (response.stop_reason === 'max_tokens') throw new Error('the customer\'s reply was cut off');
      const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').replace(/\s+/g, ' ').trim();
      const ended = response.content.some((b) => b.type === 'tool_use' && b.name === END_TOOL.name) || STOP_REPLY.test(text);
      if (!text && !ended) throw new Error(`the customer gave no reply (${response.stop_reason})`);
      return { text, ended };
    },
  };
}
