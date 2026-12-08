// The Angry Line — page logic. The server pushes the full call state on every change;
// this file only renders it.

const $ = (id) => document.getElementById(id);
const COLORS = ['', 'var(--l1)', 'var(--l2)', 'var(--l3)', 'var(--l4)', 'var(--l5)', 'var(--l6)'];

const state = { passcode: sessionStorage.getItem('passcode') || '', config: null, profileId: null, call: null, web: null, stream: null, clockTimer: null, liveSince: null, lastLevel: null };

function setView(name) { document.body.dataset.view = name; window.scrollTo({ top: 0 }); }
function setLevel(n) { document.body.dataset.level = String(n || 0); }
function levelName(n) { return state.config?.levels.find((l) => l.level === n)?.name ?? ''; }
function el(tag, className, text) { const e = document.createElement(tag); if (className) e.className = className; if (text != null) e.textContent = text; return e; }

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, { ...options, headers: { 'Content-Type': 'application/json', 'x-passcode': state.passcode, ...(options.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(body.error || `Request failed (${res.status})`); err.status = res.status; throw err; }
  return body;
}

// ---------- 1. Gate ----------
async function unlock() {
  state.config = await api('/config');
  sessionStorage.setItem('passcode', state.passcode);
  renderSetup();
  setLevel(0);
  setView('setup');
}

$('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  state.passcode = $('passcode').value;
  $('gate-error').textContent = '';
  try { await unlock(); } catch (err) { $('gate-error').textContent = err.status === 401 ? 'That passcode is not right.' : err.message; }
});

// ---------- 2. Setup ----------
function renderSetup() {
  const grid = $('caller-grid');
  grid.replaceChildren();
  state.config.profiles.forEach((p, i) => {
    const card = el('button', 'caller');
    card.type = 'button';
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', 'false');
    card.dataset.id = p.id;
    card.style.setProperty('--c', COLORS[p.startingLevel]);
    card.append(el('span', 'caller-index', `Line 0${i + 1}`), el('span', 'caller-name', p.name), el('span', 'caller-line', p.cardLine));
    const level = el('span', 'caller-level');
    const pips = el('span', 'pips');
    for (let n = 1; n <= 6; n++) pips.append(el('span', n <= p.startingLevel ? 'pip on' : 'pip'));
    level.append(pips, el('span', 'caller-level-name', `Starts ${p.startingLevelName}`));
    card.append(level);
    card.addEventListener('click', () => selectProfile(p.id));
    grid.append(card);
  });

  const select = $('number-select');
  select.replaceChildren();
  // 'web' takes the call in this browser; a number id rings that phone.
  if (state.config.webCalls) { const o = el('option', '', 'This browser (microphone)'); o.value = 'web'; select.append(o); }
  if (state.config.textChat) { const o = el('option', '', 'Text chat (type instead of talking)'); o.value = 'text'; select.append(o); }
  state.config.numbers.forEach((n) => { const o = el('option', '', `Phone ${n.label}`); o.value = n.id; select.append(o); });
  const saved = localStorage.getItem('target');
  if (saved !== null && [...select.options].some((o) => o.value === saved)) select.value = saved;

  // The trigger lists come from the same prompt the caller is given.
  const moves = (id, list) => {
    $(id).replaceChildren(...(list || []).map((t) => {
      const li = el('li');
      li.append(el('span', 'move-what', t.behaviour), el('span', 'move-say', t.example));
      return li;
    }));
  };
  moves('calming-moves', state.config.playbook?.calming);
  moves('escalating-moves', state.config.playbook?.escalating);

  // One hint card per caller: what sets them off, what wins them over, what to offer.
  const hints = $('hint-grid');
  hints.replaceChildren();
  state.config.profiles.forEach((p) => {
    const card = el('div', 'hint');
    card.style.setProperty('--c', COLORS[p.startingLevel]);
    const row = (cls, label, text) => { const r = el('div', `hint-row ${cls}`); r.append(el('span', 'hint-label', label), el('p', '', sentence(text))); return r; };
    card.append(
      el('span', 'hint-name', p.name),
      el('span', 'hint-line', `${p.cardLine} · starts ${p.startingLevelName}`),
      row('hint-sore', 'Ticks them off', p.soreSpot),
      row('hint-soft', 'Wins them over', p.softSpot),
      row('hint-fix', 'The fix to offer', p.wants),
      row('hint-say', 'Say something like', p.repOffer ? `“${p.repOffer}”` : ''),
    );
    hints.append(card);
  });
  // The report form only shows when the server can file issues.
  const reports = state.config.issues;
  $('tab-report').hidden = !reports;
  $('report-btn').hidden = !reports;
  if (reports) $('report-list').href = reports.listUrl;
  setTab('call');
  selectProfile(null);
}

function sentence(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; }

function setTab(name) {
  document.querySelector('.view-setup').dataset.tab = name;
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
$('sheet-link').addEventListener('click', () => { setTab('sheet'); window.scrollTo({ top: 0 }); });

function selectProfile(id) {
  state.profileId = id;
  const p = state.config.profiles.find((x) => x.id === id);
  document.querySelectorAll('.caller').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.id === id)));
  setLevel(p ? p.startingLevel : 0);
  $('call-btn').disabled = !p;
  $('call-btn-label').textContent = p ? `Put ${p.name.split(' ')[0]} through` : 'Pick a caller';
  $('setup-error').textContent = '';
  $('brief').hidden = !p;
  if (p) {
    $('brief-title').textContent = `Caller brief · ${p.name}`;
    $('brief-wants').textContent = sentence(p.wants);
    $('brief-soft').textContent = sentence(p.softSpot);
    $('brief-sore').textContent = sentence(p.soreSpot);
    $('brief-offer').textContent = p.repOffer ? `“${p.repOffer}”` : '';
  }
}

$('number-select').addEventListener('change', (e) => localStorage.setItem('target', e.target.value));

$('call-btn').addEventListener('click', async () => {
  const target = $('number-select').value;
  const web = target === 'web';
  const text = target === 'text';
  $('call-btn').disabled = true;
  $('call-btn-label').textContent = web || text ? 'Connecting…' : 'Dialling…';
  try {
    if (web) await checkMicrophone(); // ask before the call exists, so a refusal costs nothing
    const body = web || text ? { profileId: state.profileId, mode: target } : { profileId: state.profileId, numberId: Number(target) };
    const call = await api('/calls', { method: 'POST', body: JSON.stringify(body) });
    openCall(call);
    if (web) joinWebCall(call);
  } catch (err) {
    $('setup-error').textContent = err.message;
    selectProfile(state.profileId);
  }
});

// ---------- Calls taken in the browser ----------
async function checkMicrophone() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('The microphone only works on a secure (https) address. Open this page from its https address.');
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
  } catch {
    throw new Error('This page needs the microphone. Allow it in the browser, then try again.');
  }
}

// The server has already created the call; the page only joins its audio room.
async function joinWebCall(call) {
  try {
    const { default: Vapi } = await import('./vendor/vapi-web.js');
    const vapi = new Vapi('');
    vapi.on('error', (e) => console.warn('web call', e));
    state.web = vapi;
    await vapi.reconnect(call.webCall);
  } catch (err) {
    console.warn('could not join the call', err);
    leaveWebCall();
    // Tell the server, so the call is closed and the result screen says why.
    api(`/calls/${call.id}/end`, { method: 'POST' }).catch(() => {});
  }
}

function leaveWebCall() {
  const vapi = state.web;
  state.web = null;
  if (vapi) Promise.resolve().then(() => vapi.stop()).catch(() => {});
}

// ---------- 3. Live ----------
function openCall(call) {
  state.lastLevel = null;
  state.liveSince = null;
  const EMPTY = { web: 'Greet the customer out loud. They will not speak until you do.', text: 'Type your greeting in the chat box at the bottom right. The customer will not write until you do.' };
  const empty = el('p', 'captions-empty', EMPTY[call.mode] ?? 'Answer the phone and greet the customer. They will not speak until you do.');
  empty.id = 'captions-empty';
  $('captions').replaceChildren(empty);
  $('trigger-chip').hidden = true;
  $('end-btn').disabled = false;
  $('end-btn').textContent = 'End call';
  $('live-clock').textContent = '0:00';
  buildMeter();
  openChat(call);
  setView('live');
  render(call);
  startPolling(call.id);
  clearInterval(state.clockTimer);
  state.clockTimer = setInterval(tick, 500);
}

// The page asks the server for the call's state a little over once a second. (Server-sent
// events would be neater, but Cloudflare quick tunnels do not pass them through.)
function startPolling(id) {
  stopPolling();
  let busy = false;
  state.stream = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { render(await api(`/calls/${id}`)); } catch { /* a missed poll is fine; the next one catches up */ }
    busy = false;
  }, 800);
}
function stopPolling() { clearInterval(state.stream); state.stream = null; }

function buildMeter() {
  const meter = $('meter');
  meter.replaceChildren();
  state.config.levels.forEach((l) => {
    const seg = el('div', 'seg');
    seg.dataset.level = l.level;
    seg.style.setProperty('--c', COLORS[l.level]);
    seg.append(el('span', '', String(l.level)), el('span', '', l.name));
    meter.append(seg);
  });
}

const TEXT_STATUS_TEXT = { 'in-progress': 'Live in the chat' };
const WEB_STATUS_TEXT = { starting: 'Connecting…', queued: 'Connecting…', ringing: 'Connecting…' };
const STATUS_TEXT = { starting: 'Dialling…', queued: 'Dialling…', ringing: 'Ringing. Pick up the phone.', 'in-progress': 'Live on the line', ended: 'Call ended', failed: 'Call failed' };

function render(call) {
  state.call = call;
  if (call.status === 'ended' || call.status === 'failed') return renderEnded(call);

  $('live-name').textContent = call.profile.name;
  $('live-line').textContent = call.profile.cardLine;
  $('live-status').textContent = (call.mode === 'web' && WEB_STATUS_TEXT[call.status]) || (call.mode === 'text' && TEXT_STATUS_TEXT[call.status]) || STATUS_TEXT[call.status] || call.status;
  $('live-status').classList.toggle('pulse', call.status === 'in-progress');
  if (call.status === 'in-progress' && !state.liveSince) state.liveSince = Date.now();

  setLevel(call.level);
  $('meter-number').textContent = call.level;
  $('meter-name').textContent = call.levelName;
  document.querySelectorAll('.seg').forEach((seg) => {
    const n = Number(seg.dataset.level);
    seg.classList.toggle('active', n === call.level);
    seg.classList.toggle('below', n < call.level);
  });

  if (state.lastLevel !== null && call.level !== state.lastLevel) {
    const panel = document.querySelector('.meter-panel');
    panel.classList.remove('bump'); void panel.offsetWidth; panel.classList.add('bump');
    if (call.level > state.lastLevel) { document.body.classList.remove('shake'); void document.body.offsetWidth; document.body.classList.add('shake'); }
    const chip = $('trigger-chip');
    const t = call.lastTrigger;
    if (t) {
      chip.className = `trigger-chip ${t.direction === 'up' ? 'up' : 'down'}`;
      chip.textContent = `${t.direction === 'up' ? '▲' : '▼'} ${t.trigger}`;
      chip.hidden = false;
    }
  }
  state.lastLevel = call.level;

  renderCaptions(call);
  renderChat(call);
}

function renderCaptions(call) {
  const box = $('captions');
  if (!call.turns.length) return;
  $('captions-empty')?.remove();
  const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  call.turns.forEach((turn, i) => {
    let row = box.children[i];
    if (!row) {
      row = el('div', `turn ${turn.role}`);
      row.append(el('span', 'turn-who', turn.role === 'rep' ? 'You' : call.profile.name.split(' ')[0]), el('p', 'turn-text', ''));
      box.append(row);
    }
    const text = row.querySelector('.turn-text');
    if (text.textContent !== turn.text) text.textContent = turn.text;
  });
  if (stick) box.scrollTop = box.scrollHeight;
}

function tick() {
  if (!state.liveSince) return;
  const s = Math.floor((Date.now() - state.liveSince) / 1000);
  $('live-clock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

$('end-btn').addEventListener('click', async () => {
  if (!state.call) return;
  $('end-btn').disabled = true;
  $('end-btn').textContent = 'Ending…';
  const web = state.call.mode === 'web';
  try { await api(`/calls/${state.call.id}/end`, { method: 'POST' }); }
  catch (err) { if (!web) { $('live-status').textContent = err.message; $('end-btn').disabled = false; $('end-btn').textContent = 'End call'; } }
  // Leaving the room ends a browser call even if the request above did not get through.
  if (web) leaveWebCall();
});

// ---------- 4. Result ----------
const HEADLINES = {
  calmed: (n) => ['You talked ', n, ' down.'],
  escalated: (n) => ['You made ', n, ' angrier.'],
  held: (n) => ['', n, ' did not budge.'],
  incomplete: () => ['The call ended ', 'early', '.'],
  unknown: () => ['The call ', 'ended', '.'],
};

function renderEnded(call) {
  clearInterval(state.clockTimer);
  leaveWebCall();
  $('chat').hidden = true;
  setView('result');
  if (call.status === 'failed') {
    stopPolling();
    showResult({ verdict: 'unknown', startLevel: call.startLevel, finalLevel: call.startLevel, summary: call.error || 'The call could not be placed.', liveHistory: [], timeline: [], calmingTriggers: [], escalatingTriggers: [], didWell: '', doDifferently: '' }, call);
    return;
  }
  if (call.resultStatus !== 'ready') { $('result-wait').hidden = false; $('result-body').hidden = true; setLevel(call.level); return; }
  stopPolling();
  showResult(call.result, call);
}

function fillList(id, items, emptyText) {
  const list = $(id);
  list.replaceChildren();
  if (!items?.length) return list.append(el('li', 'none', emptyText));
  items.forEach((t) => list.append(el('li', '', t)));
}

function showResult(r, call) {
  $('result-wait').hidden = true;
  $('result-body').hidden = false;
  setLevel(r.finalLevel);
  const first = call.profile.name.split(' ')[0];

  const [a, b, c] = (HEADLINES[r.verdict] ?? HEADLINES.unknown)(first);
  $('verdict').replaceChildren(document.createTextNode(a), el('em', '', b), document.createTextNode(c));
  const mins = Math.floor((r.durationSeconds || 0) / 60), secs = (r.durationSeconds || 0) % 60;
  $('result-eyebrow').textContent = `Result · ${call.profile.name}${r.durationSeconds ? ` · ${mins}:${String(secs).padStart(2, '0')}` : ''}`;

  $('shift-from-num').textContent = r.startLevel; $('shift-from-num').style.setProperty('--c', COLORS[r.startLevel]);
  $('shift-from-name').textContent = levelName(r.startLevel);
  $('shift-to-num').textContent = r.finalLevel; $('shift-to-num').style.setProperty('--c', COLORS[r.finalLevel]);
  $('shift-to-name').textContent = levelName(r.finalLevel);
  drawChart(r);

  $('summary').textContent = r.summary || '';
  fillList('calming-list', r.calmingTriggers, 'Nothing you said brought them down.');
  fillList('escalating-list', r.escalatingTriggers, 'Nothing you said set them off.');
  $('did-well').textContent = r.didWell || '';
  $('did-well-box').hidden = !r.didWell;
  $('do-differently').textContent = r.doDifferently || '';
  document.querySelector('.takeaways').hidden = !r.didWell && !r.doDifferently;
  document.querySelector('.takeaway-next').hidden = !r.doDifferently;

  const moments = $('moments');
  moments.replaceChildren();
  (r.timeline || []).forEach((m) => {
    const li = el('li', 'moment');
    const lvl = el('span', 'moment-level', String(m.level_after));
    lvl.style.setProperty('--c', COLORS[m.level_after]);
    lvl.append(el('small', '', m.effect === 'up' ? '▲' : '▼'));
    const body = el('div');
    body.append(el('p', 'moment-quote', `“${m.rep_said}”`), el('p', 'moment-trigger', m.trigger));
    li.append(lvl, body);
    moments.append(li);
  });
  $('moments-box').hidden = !(r.timeline || []).length;
}

// A step line of the anger level across the call, from the live meter's history.
function drawChart(r) {
  const box = $('shift-chart');
  box.replaceChildren();
  const pts = [...(r.liveHistory || [])];
  if (pts.length < 2 && r.startLevel === r.finalLevel) return;
  const end = Math.max(r.durationSeconds || 0, ...pts.map((p) => p.t), 1);
  if (!pts.length) pts.push({ t: 0, level: r.startLevel });
  if (pts.at(-1).level !== r.finalLevel) pts.push({ t: end, level: r.finalLevel });
  const W = 600, H = 96, pad = 8;
  const x = (t) => pad + (t / end) * (W - pad * 2);
  const y = (l) => H - pad - ((l - 1) / 5) * (H - pad * 2);
  let d = `M ${x(0)} ${y(pts[0].level)}`;
  for (let i = 1; i < pts.length; i++) d += ` H ${x(pts[i].t)} V ${y(pts[i].level)}`;
  d += ` H ${x(end)}`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Anger level over the call, from ${r.startLevel} to ${r.finalLevel}`);
  for (let l = 1; l <= 6; l++) {
    const g = document.createElementNS(ns, 'line');
    g.setAttribute('x1', pad); g.setAttribute('x2', W - pad); g.setAttribute('y1', y(l)); g.setAttribute('y2', y(l));
    g.setAttribute('stroke', '#2a313a'); g.setAttribute('stroke-width', '1'); g.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(g);
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d); path.setAttribute('fill', 'none'); path.setAttribute('stroke', '#f3ece0');
  path.setAttribute('stroke-width', '3'); path.setAttribute('stroke-linejoin', 'round'); path.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(path);
  box.append(svg);
}

$('again-btn').addEventListener('click', () => {
  $('chat').hidden = true;
  stopPolling();
  state.call = null;
  renderSetup();
  setView('setup');
});

// ---------- Text chat ----------
function openChat(call) {
  const on = call.mode === 'text';
  $('chat').hidden = !on;
  if (!on) return;
  $('chat-title').textContent = call.profile.name;
  $('chat-log').replaceChildren(el('p', 'chat-empty', 'Greet the customer the way you would answer the phone. They are waiting for you.'));
  $('chat-error').textContent = '';
  $('chat-input').value = '';
  $('chat-input').placeholder = 'Type your greeting…';
  setChatBusy(false);
  setTimeout(() => $('chat-input').focus(), 50);
}

function setChatBusy(busy) {
  state.chatBusy = busy;
  $('chat-send').disabled = busy;
  $('chat-log').querySelector('.chat-typing')?.remove();
  if (busy) {
    const typing = el('div', 'bubble customer chat-typing');
    typing.append(el('span'), el('span'), el('span'));
    $('chat-log').append(typing);
    $('chat-log').scrollTop = $('chat-log').scrollHeight;
  }
}

function renderChat(call) {
  if (call.mode !== 'text' || !call.turns.length) return;
  const log = $('chat-log');
  log.querySelector('.chat-empty')?.remove();
  const typing = log.querySelector('.chat-typing');
  const bubbles = [...log.querySelectorAll('.bubble:not(.chat-typing)')];
  while (bubbles.length > call.turns.length) bubbles.pop().remove(); // an unanswered message was taken back
  let changed = false;
  call.turns.forEach((turn, i) => {
    let b = bubbles[i];
    if (!b) { b = el('div', `bubble ${turn.role}`); log.insertBefore(b, typing ?? null); changed = true; }
    if (b.textContent !== turn.text) { b.textContent = turn.text; changed = true; }
  });
  if (changed) log.scrollTop = log.scrollHeight;
  $('chat-input').placeholder = 'Type your reply…';
}

async function sendChat() {
  const input = $('chat-input');
  const text = input.value.trim();
  if (!text || state.chatBusy || !state.call) return;
  $('chat-error').textContent = '';
  input.value = '';
  // Show the message straight away; the server's copy replaces it when the reply arrives.
  $('chat-log').querySelector('.chat-empty')?.remove();
  $('chat-log').append(el('div', 'bubble rep', text));
  setChatBusy(true);
  try {
    const call = await api(`/calls/${state.call.id}/messages`, { method: 'POST', body: JSON.stringify({ text }) });
    setChatBusy(false);
    render(call);
  } catch (err) {
    setChatBusy(false);
    $('chat-error').textContent = err.message;
    if (!input.value) input.value = text; // give the message back so it can be sent again
    [...$('chat-log').querySelectorAll('.bubble.rep')].at(-1)?.remove();
  }
  input.focus();
}

$('chat-form').addEventListener('submit', (e) => { e.preventDefault(); sendChat(); });
$('chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });

// ---------- Report an issue ----------
$('report-btn').addEventListener('click', () => { stopPolling(); state.call = null; renderSetup(); setView('setup'); setTab('report'); });

$('report-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = $('report-submit');
  $('report-error').textContent = '';
  $('report-done').hidden = true;
  button.disabled = true;
  button.textContent = 'Sending…';
  try {
    const filed = await api('/issues', { method: 'POST', body: JSON.stringify({ kind: $('report-kind').value, title: $('report-title').value, details: $('report-details').value, name: $('report-name').value }) });
    const done = $('report-done');
    const link = el('a', 'link', `report #${filed.number}`);
    link.href = filed.url; link.target = '_blank'; link.rel = 'noopener';
    done.replaceChildren('Thank you. Your report was filed as ', link, '.');
    done.hidden = false;
    $('report-title').value = '';
    $('report-details').value = '';
  } catch (err) {
    $('report-error').textContent = err.message;
  }
  button.disabled = false;
  button.textContent = 'Send report';
});

// ---------- start ----------
if (state.passcode) unlock().catch(() => { state.passcode = ''; sessionStorage.removeItem('passcode'); setView('gate'); });
