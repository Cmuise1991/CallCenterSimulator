// Everything about a call in progress: starting it, taking Vapi's webhooks, keeping the
// live anger level, and producing the result when it ends. No HTTP in here, so it is testable.

import crypto from 'node:crypto';
import { clampLevel, computeVerdict, levelName, saysStopWord } from './levels.js';

const ACTIVE = new Set(['starting', 'queued', 'ringing', 'in-progress']);
const TRACK_DEBOUNCE_MS = 500;
const MAX_STEP = 2;            // the meter never jumps more than the sore/soft spot allows
const REPORT_GRACE_MS = 8000;
const TEXT_IDLE_MS = 10 * 60 * 1000; // a text chat nobody has typed in for this long is closed
const TEXT_MESSAGE_MAX = 600;
const TEXT_REP_TURNS_MAX = 40;  // how long to wait for the end-of-call webhook before using the fallback

export class CallError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createCallManager({ vapi, judge, buildAssistantFor, phoneNumberId, chat = null, textPromptFor = null, persist = () => {}, log = () => {}, now = () => Date.now(), timers = { setTimeout, clearTimeout } }) {
  const calls = new Map();        // our id -> call
  const byVapiId = new Map();     // vapi call id -> our id
  const subscribers = new Map();  // our id -> Set<fn>

  const emit = (call) => {
    const snap = snapshot(call);
    for (const fn of subscribers.get(call.id) ?? []) {
      try { fn(snap); } catch (err) { log('subscriber failed', err.message); }
    }
  };

  function snapshot(call) {
    return {
      id: call.id,
      mode: call.mode,
      profile: call.profilePublic,
      number: call.numberMasked,
      status: call.status,
      endedReason: call.endedReason,
      createdAt: call.createdAt,
      connectedAt: call.connectedAt,
      endedAt: call.endedAt,
      startLevel: call.startLevel,
      level: call.level,
      levelName: levelName(call.level),
      lastTrigger: call.history.at(-1) ?? null,
      history: call.history,
      turns: call.turns,
      resultStatus: call.resultStatus,
      result: call.result,
      error: call.error,
    };
  }

  // Only one voice call at a time (one phone number, one room). Text chats do not count: they
  // use no phone line, so several people can type at once.
  function activeCall() {
    for (const c of calls.values()) if (c.mode !== 'text' && ACTIVE.has(c.status)) return c;
    return null;
  }

  async function startCall({ profile, profilePublic, number, numberMasked, mode = 'phone' }) {
    if (mode === 'text') {
      if (!chat || !textPromptFor) throw new CallError(400, 'Text chat is not set up on this server.');
    } else if (activeCall()) {
      throw new CallError(409, 'A call is already in progress. End it before starting another.');
    }
    const call = {
      id: crypto.randomUUID(),
      mode, // 'phone' rings a number; 'web' is taken in the browser
      vapiCallId: null,
      controlUrl: null,
      profile,
      profilePublic,
      numberMasked,
      status: 'starting',
      endedReason: null,
      createdAt: now(),
      connectedAt: null,
      endedAt: null,
      startLevel: profile.startingLevel,
      level: profile.startingLevel,
      history: [{ t: 0, level: profile.startingLevel, direction: 'none', trigger: 'Call starts' }],
      turns: [],
      resultStatus: 'none',
      result: null,
      error: null,
      // internal
      tracking: false, trackDirty: false, trackTimer: null, finalized: false, graceTimer: null,
      systemPrompt: null, replying: false, idleTimer: null, // text chat only
      levelBeforeRepTurn: [], // level when each rep turn began, so a turn is never counted twice
    };
    calls.set(call.id, call);
    if (mode === 'text') {
      // Nothing to dial: the chat is open as soon as it exists, waiting for the rep's greeting.
      call.systemPrompt = textPromptFor(profile);
      call.status = 'in-progress';
      call.connectedAt = now();
      touchText(call);
      emit(call);
      return snapshot(call);
    }
    let webCall = null;
    try {
      const assistant = buildAssistantFor(profile);
      const created = mode === 'web'
        ? await vapi.createWebCall({ assistant })
        : await vapi.createCall({ assistant, phoneNumberId, customerNumber: number });
      if (mode === 'web') {
        webCall = { id: created.id, webCallUrl: created.webCallUrl ?? created.transport?.callUrl };
        if (!webCall.webCallUrl) throw new Error('Vapi did not return a room for the browser to join');
      }
      call.vapiCallId = created.id;
      call.controlUrl = created.monitor?.controlUrl ?? null;
      call.status = created.status ?? 'queued';
      byVapiId.set(created.id, call.id);
    } catch (err) {
      call.status = 'failed';
      call.error = err.message;
      call.endedAt = now();
      log('call failed to start', err.message);
      throw new CallError(502, `The call could not be started: ${err.message}`);
    }
    emit(call);
    // The room address goes to the page once, in this reply only.
    return webCall ? { ...snapshot(call), webCall } : snapshot(call);
  }

  // ---- Text chat ----
  function touchText(call) {
    timers.clearTimeout(call.idleTimer);
    call.idleTimer = timers.setTimeout(() => finalize(call, { endedReason: 'text-chat-idle' }), TEXT_IDLE_MS);
  }

  // The rep typed a message: record it, get the customer's reply, and end if they hung up.
  async function sendMessage(id, text) {
    const call = calls.get(id);
    if (!call) throw new CallError(404, 'No such call.');
    if (call.mode !== 'text') throw new CallError(400, 'This call is not a text chat.');
    if (call.finalized || !ACTIVE.has(call.status)) throw new CallError(409, 'This chat has ended.');
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!clean) throw new CallError(400, 'Type a message first.');
    if (clean.length > TEXT_MESSAGE_MAX) throw new CallError(400, `Keep each message under ${TEXT_MESSAGE_MAX} characters.`);
    if (call.replying) throw new CallError(409, 'Wait for the customer to answer.');
    if (call.levelBeforeRepTurn.length >= TEXT_REP_TURNS_MAX) {
      finalize(call, { endedReason: 'text-chat-too-long' });
      throw new CallError(409, 'This chat has reached its length limit and has ended.');
    }

    if (saysStopWord(clean)) {
      // The kill word ends the chat here; the customer is not asked for a reply.
      addTurn(call, 'rep', clean);
      call.stopped = true;
      finalize(call, {});
      return snapshot(call);
    }

    call.replying = true;
    touchText(call);
    const turnsBefore = call.turns.length;
    addTurn(call, 'rep', clean);
    emit(call);
    try {
      const reply = await chat.reply({ systemPrompt: call.systemPrompt, turns: call.turns.map((t) => ({ ...t })) });
      if (call.finalized) return snapshot(call); // ended from the page while the reply was on its way
      if (reply.text) addTurn(call, 'customer', reply.text);
      touchText(call);
      if (reply.ended) finalize(call, { endedReason: 'assistant-ended-call' });
      else emit(call);
      return snapshot(call);
    } catch (err) {
      log('text chat reply failed', err.message);
      // Take the unanswered message back out so the rep can send it again.
      if (!call.finalized && call.turns.length === turnsBefore + 1 && call.turns.at(-1).role === 'rep') {
        call.turns.pop();
        call.levelBeforeRepTurn.pop();
        emit(call);
      }
      throw new CallError(502, 'The customer did not answer. Send your message again.');
    } finally {
      call.replying = false;
    }
  }

  function applyStatus(call, status, endedReason) {
    if (!status || call.status === 'ended' || call.status === 'failed') return;
    if (status === 'in-progress' && !call.connectedAt) call.connectedAt = now();
    call.status = ACTIVE.has(status) || status === 'ended' ? status : call.status;
    if (status === 'ended') {
      call.endedAt = call.endedAt ?? now();
      call.endedReason = endedReason ?? call.endedReason;
      // Give the end-of-call report a moment to arrive; if it does not, finish without it.
      if (!call.finalized && !call.graceTimer) {
        call.graceTimer = timers.setTimeout(() => finalize(call, {}), REPORT_GRACE_MS);
      }
    }
  }

  function addTurn(call, role, text) {
    const clean = String(text ?? '').trim();
    if (!clean) return;
    if (!call.connectedAt) call.connectedAt = now();
    const last = call.turns.at(-1);
    if (last && last.role === role) last.text = `${last.text} ${clean}`;
    else {
      call.turns.push({ role, text: clean, t: Math.round((now() - call.connectedAt) / 1000) });
      if (role === 'rep') call.levelBeforeRepTurn.push(call.level);
    }
    scheduleTrack(call);
  }

  function scheduleTrack(call) {
    if (!judge || call.finalized) return;
    if (!call.turns.some((t) => t.role === 'rep')) return; // nothing to judge until the rep speaks
    if (call.tracking) { call.trackDirty = true; return; }
    timers.clearTimeout(call.trackTimer);
    call.trackTimer = timers.setTimeout(() => runTrack(call), TRACK_DEBOUNCE_MS);
  }

  async function runTrack(call) {
    if (call.finalized) return;
    call.tracking = true;
    call.trackDirty = false;
    // Judge the latest rep turn against the level the customer was at when that turn began.
    // Re-judging the same turn (more words arrive, the customer replies) then replaces the
    // earlier reading instead of stacking a second move on top of it.
    const repTurn = call.levelBeforeRepTurn.length;
    const previousLevel = call.levelBeforeRepTurn[repTurn - 1] ?? call.level;
    const turnsAtStart = call.turns.length;
    try {
      const out = await judge.trackLevel({ profile: call.profile, turns: call.turns.map((t) => ({ ...t })), previousLevel });
      if (!call.finalized) {
        const bounded = Math.min(previousLevel + MAX_STEP, Math.max(previousLevel - MAX_STEP, out.level));
        const level = clampLevel(bounded) ?? previousLevel;
        // Drop any earlier reading for this same rep turn, then record the new one.
        if (call.history.at(-1).repTurn === repTurn) call.history.pop();
        const before = call.level;
        call.level = level;
        if (level !== previousLevel) {
          call.history.push({
            t: call.connectedAt ? Math.round((now() - call.connectedAt) / 1000) : 0,
            level,
            direction: level > previousLevel ? 'up' : 'down',
            trigger: out.trigger || (level > previousLevel ? 'Escalated' : 'Calmed'),
            repTurn,
          });
        }
        if (level !== before) emit(call);
      }
    } catch (err) {
      log('live tracking failed (call continues)', err.message);
    } finally {
      call.tracking = false;
      if (!call.finalized && (call.trackDirty || call.turns.length !== turnsAtStart)) scheduleTrack(call);
    }
  }

  function transcriptText(call, fallbackTranscript) {
    if (call.turns.length) return call.turns.map((t) => `${t.role === 'rep' ? 'REP' : 'CUSTOMER'}: ${t.text}`).join('\n');
    // Vapi labels its own transcript "User:" (the person called) and "AI:" (the assistant).
    return String(fallbackTranscript ?? '').replace(/^User:/gm, 'REP:').replace(/^AI:/gm, 'CUSTOMER:').trim();
  }

  async function finalize(call, { transcript: reportTranscript, endedReason } = {}) {
    if (call.finalized) return;
    call.finalized = true;
    timers.clearTimeout(call.graceTimer);
    timers.clearTimeout(call.trackTimer);
    timers.clearTimeout(call.idleTimer);
    call.status = 'ended';
    call.endedAt = call.endedAt ?? now();
    call.endedReason = call.stopped ? 'stop-word' : endedReason ?? call.endedReason;

    const transcript = transcriptText(call, reportTranscript);
    const repSpoke = /^REP:/m.test(transcript);
    const base = {
      profileId: call.profile.id,
      profileName: call.profile.name,
      startLevel: call.startLevel,
      endedReason: call.endedReason,
      durationSeconds: call.connectedAt ? Math.max(0, Math.round((call.endedAt - call.connectedAt) / 1000)) : 0,
      liveHistory: call.history,
    };

    if (!repSpoke || !judge) {
      call.result = { ...base, verdict: 'incomplete', change: 0, finalLevel: call.level, peakLevel: call.level, ending: 'incomplete', timeline: [], calmingTriggers: [], escalatingTriggers: [], summary: repSpoke ? 'The call ended but it could not be scored.' : 'The call ended before the rep said anything, so there is nothing to score.', didWell: '', doDifferently: '' };
      call.resultStatus = 'ready';
      emit(call); persist(snapshot(call), transcript);
      return;
    }

    call.resultStatus = 'pending';
    emit(call);
    try {
      const s = await judge.scoreCall({ profile: call.profile, transcript });
      call.level = s.final_level;
      call.result = {
        ...base,
        ...computeVerdict(call.startLevel, s.final_level),
        finalLevel: s.final_level,
        peakLevel: s.peak_level,
        ending: s.ending,
        timeline: s.timeline,
        calmingTriggers: s.calming_triggers_hit,
        escalatingTriggers: s.escalating_triggers_hit,
        summary: s.summary,
        didWell: s.did_well,
        doDifferently: s.do_differently,
      };
      call.resultStatus = 'ready';
    } catch (err) {
      log('scoring failed, using the live meter reading', err.message);
      // The live meter's last reading still gives an honest headline.
      call.result = { ...base, ...computeVerdict(call.startLevel, call.level), finalLevel: call.level, peakLevel: Math.max(...call.history.map((h) => h.level)), ending: 'incomplete', timeline: [], calmingTriggers: [], escalatingTriggers: [], summary: 'The detailed review could not be produced, so this result uses the live meter reading from the call.', didWell: '', doDifferently: '' };
      call.resultStatus = 'ready';
    }
    emit(call);
    persist(snapshot(call), transcript);
  }

  function hangUpOnStopWord(call) {
    call.stopped = true;
    log('stop word heard, ending the call', call.id);
    if (!call.controlUrl) return log('no control address yet, so the call could not be ended from here', call.id);
    Promise.resolve(vapi.endCall(call.controlUrl)).catch((err) => log('ending the call on the stop word failed', err.message));
  }

  // One Vapi server message. Returns true if it belonged to a call we know.
  function handleWebhook(message) {
    const call = calls.get(byVapiId.get(message?.call?.id));
    if (!call) return false;
    if (!call.controlUrl && message.call?.monitor?.controlUrl) call.controlUrl = message.call.monitor.controlUrl;

    switch (message.type) {
      case 'status-update':
        applyStatus(call, message.status, message.endedReason);
        emit(call);
        break;
      case 'transcript':
      case 'transcript[transcriptType="final"]':
        // The kill word hangs up as soon as it is heard, even in a half-finished transcript.
        if (!call.stopped && saysStopWord(message.transcript)) hangUpOnStopWord(call);
        if (message.transcriptType && message.transcriptType !== 'final') break;
        addTurn(call, message.role === 'assistant' || message.role === 'bot' ? 'customer' : 'rep', message.transcript);
        emit(call);
        break;
      case 'end-of-call-report':
        finalize(call, { transcript: message.artifact?.transcript ?? message.transcript, endedReason: message.endedReason });
        break;
      default:
        break;
    }
    return true;
  }

  // Safety net for a missed webhook: ask Vapi directly.
  async function refreshFromVapi(id) {
    const call = calls.get(id);
    if (!call || !call.vapiCallId || call.finalized) return;
    const remote = await vapi.getCall(call.vapiCallId);
    if (!call.controlUrl && remote.monitor?.controlUrl) call.controlUrl = remote.monitor.controlUrl;
    const before = call.status;
    applyStatus(call, remote.status, remote.endedReason);
    if (remote.status === 'ended' && !call.turns.length && (remote.artifact?.transcript || remote.transcript)) {
      await finalize(call, { transcript: remote.artifact?.transcript ?? remote.transcript, endedReason: remote.endedReason });
    } else if (call.status !== before) {
      emit(call);
    }
  }

  async function endCall(id) {
    const call = calls.get(id);
    if (!call) throw new CallError(404, 'No such call.');
    if (!ACTIVE.has(call.status)) return snapshot(call);
    if (call.mode === 'text') {
      finalize(call, { endedReason: 'customer-ended-call' });
      return snapshot(call);
    }
    if (!call.controlUrl && call.mode === 'web') {
      // The browser never got into the room (microphone refused, network), so no webhook has
      // arrived and there is nothing to hang up. Close it here so the next call can start.
      call.finalized = true;
      call.status = 'failed';
      call.error = 'The call did not connect in the browser.';
      call.endedAt = now();
      emit(call);
      return snapshot(call);
    }
    if (!call.controlUrl) throw new CallError(409, 'The call has not connected yet, so it cannot be ended from here. Hang up the phone.');
    await vapi.endCall(call.controlUrl);
    return snapshot(call);
  }

  return {
    startCall,
    sendMessage,
    handleWebhook,
    refreshFromVapi,
    endCall,
    get: (id) => (calls.has(id) ? snapshot(calls.get(id)) : null),
    activeIds: () => [...calls.values()].filter((c) => !c.finalized && c.vapiCallId).map((c) => c.id),
    subscribe(id, fn) {
      if (!calls.has(id)) return null;
      if (!subscribers.has(id)) subscribers.set(id, new Set());
      subscribers.get(id).add(fn);
      return () => subscribers.get(id)?.delete(fn);
    },
  };
}
