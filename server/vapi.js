// Thin wrapper around the Vapi REST API, plus the per-call (transient) assistant.

const VAPI_BASE = 'https://api.vapi.ai';

// Provider-specific voice settings.
function voiceFor(provider, voiceId, speed) {
  if (provider === 'cartesia') return { provider, voiceId, model: 'sonic-3' };
  if (provider === '11labs') {
    // Lower stability lets the voice swing with the caller's mood instead of reading evenly.
    return { provider, voiceId, model: 'eleven_turbo_v2_5', stability: 0.4, similarityBoost: 0.75, ...(speed ? { speed } : {}) };
  }
  return { provider, voiceId };
}

// The whole assistant is sent with each call, so prompts/ stays the single source of truth
// and nothing has to be kept in sync in the Vapi dashboard.
export function buildAssistant({ profile, systemPrompt, webhookUrl, webhookSecret, model, maxDurationSeconds }) {
  return {
    name: `Sim - ${profile.name}`.slice(0, 40),
    // The customer stays silent until the rep greets them.
    firstMessageMode: 'assistant-waits-for-user',
    model: {
      provider: 'anthropic',
      model,
      temperature: 0.8,
      maxTokens: 220,
      messages: [{ role: 'system', content: systemPrompt }],
      tools: [{ type: 'endCall' }],
    },
    voice: {
      ...voiceFor(profile.voiceProvider, profile.voiceId, profile.voiceSpeed),
      // If the main voice provider fails mid-call, Vapi switches to this one.
      ...(profile.fallbackVoiceProvider && profile.fallbackVoiceId
        ? { fallbackPlan: { voices: [voiceFor(profile.fallbackVoiceProvider, profile.fallbackVoiceId)] } }
        : {}),
    },
    transcriber: { provider: 'deepgram', model: 'nova-3', language: 'en' },
    // A transient assistant gets no org credential attached, so the secret travels as a header.
    server: { url: webhookUrl, headers: { 'X-Vapi-Secret': webhookSecret } },
    serverMessages: ['status-update', 'transcript', 'end-of-call-report'],
    backgroundSound: 'off',
    silenceTimeoutSeconds: 30,
    maxDurationSeconds,
    endCallPhrases: ['stopping the simulation'],
    // Voicemail detection stays off on purpose: a rep's scripted greeting sounds like a
    // recorded message and could get the call hung up. The prompt handles real voicemail.
    metadata: { profileId: profile.id },
  };
}

export function createVapiClient({ apiKey, publicKey = '', fetchImpl = fetch }) {
  async function request(method, pathname, body, key = apiKey) {
    const res = await fetchImpl(`${VAPI_BASE}${pathname}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
    if (!res.ok) {
      const detail = json?.message ? [].concat(json.message).join('; ') : text.slice(0, 300);
      const err = new Error(`Vapi ${method} ${pathname} failed (${res.status}): ${detail}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  return {
    createCall: ({ assistant, phoneNumberId, customerNumber }) =>
      request('POST', '/call', { assistant, phoneNumberId, customer: { number: customerNumber } }),
    // A browser call. Vapi only accepts its public key here. The call is still created by the
    // server so the prompt and the webhook secret never reach the page; the page is handed the
    // room address and joins it.
    createWebCall: ({ assistant }) => request('POST', '/call/web', { assistant }, publicKey),
    getCall: (id) => request('GET', `/call/${id}`),
    // Live call control: ask Vapi to hang up a call in progress.
    async endCall(controlUrl) {
      const res = await fetchImpl(controlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'end-call' }),
      });
      if (!res.ok) throw new Error(`Vapi end-call failed (${res.status})`);
    },
  };
}
