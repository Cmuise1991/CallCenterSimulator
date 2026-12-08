# 15.17_customerCallSimulator

## What this is

"The Angry Line": a class-presentation demo on handling abuse from angry customers. The presenter
picks one of five AI callers on a web page; the AI phones a classmate, who answers as the support
rep for a made-up company (NorthLink Internet). The caller gets angrier or calmer depending on how
the rep handles them. The page shows a live anger meter and captions during the call, and a scored
result afterwards.

Status: **built; two real test calls placed on 2026-12-02.** The call, meter and scoring worked
server-side; the page did not update (fixed, not yet re-tested by Chad).

## Tech stack

- Node.js 20, Express 5, ES modules. No build step.
- Static front end in `public/` (plain HTML, CSS, JS).
- Vapi places the call. The assistant is sent inline with every call (a "transient" assistant),
  so nothing has to be kept in sync in the Vapi dashboard.
- Customer model: `claude-sonnet-4-6` through Vapi (override with `VAPI_MODEL`). Voices: ElevenLabs
  `eleven_turbo_v2_5`, falling back to Cartesia `sonic-3` (`VOICE_PROVIDER=cartesia` uses Cartesia only).
- Calls can also be taken in the browser (Vapi web call) when `VAPI_PUBLIC_KEY` is set. The page
  uses Vapi's web SDK, bundled once into `public/vendor/vapi-web.js` (`npm run vendor`).
- Text chat: the rep can type to the caller instead of talking. This runs on our own Claude key
  (`claude-sonnet-5-5`, override with `TEXT_CHAT_MODEL`) with no Vapi involved.
- A dedicated Twilio number (`TWILIO_PHONE_NUMBER` in `.env`), imported into Vapi, used only for this.
- Claude API (our own key) for the judge: `claude-haiku-5-5` drives the live meter,
  `claude-sonnet-5-5` scores the call at the end.

## Layout

| Path | Purpose |
|---|---|
| `00_brain/` | Obsidian vault: the project's memory (decisions, design notes, daily log) |
| `prompts/customer.md` | Base customer prompt, source of truth, with `{{caller_name}}`, `{{starting_level}}`, `{{profile}}` slots |
| `prompts/text-chat.md` | Addition to the customer prompt for typed conversations |
| `prompts/profiles/` | The five callers. Frontmatter holds name, card line, starting level, voice, and `rep_offer` (sample fix line for the cheat sheet; not sent to the agent) |
| `server/index.js` | Entry point: reads `.env`, wires everything, opens the tunnel |
| `server/app.js` | HTTP routes: `/api/*` (passcode), `/webhook/vapi` (secret), static files |
| `server/calls.js` | Call state: start, Vapi webhooks, live level, final result |
| `server/judge.js` | Claude calls: live level tracking and end-of-call scoring |
| `server/vapi.js` | Vapi REST wrapper and the per-call assistant definition |
| `server/profiles.js` | Loads prompts and assembles the system prompt |
| `server/chat.js` | Text chat: asks Claude for the customer's next typed reply |
| `server/issues.js` | Report form: turns a classmate's report into a GitHub issue on the project's repo |
| `server/phone.js`, `levels.js`, `tunnel.js` | Number allowlist, level names and verdict rule, Cloudflare quick tunnel |
| `public/` | The page: passcode, caller cards and brief, cheat sheet tab, report-an-issue tab, live meter, text chat box, result |
| `tests/*.test.js` | Unit tests (`npm test`) |
| `tests/*.live.mjs` | Manual checks that hit real APIs (cost a few cents, place no calls) |
| `data/calls/` | One JSON per finished call, with transcript and result (gitignored) |

## How a call flows

1. Page `POST /api/calls` with a profile id and either an index into the allowlist (never a phone
   number) or `mode: "web"` for a call in the browser.
2. Server builds the prompt from `prompts/`, sends Vapi `POST /call` with the inline assistant.
   For a browser call it sends `POST /call/web` instead and passes the room address back; the
   page joins it with the microphone. Everything after this is the same for both.
3. Vapi posts `status-update`, `transcript` and `end-of-call-report` to `/webhook/vapi/<secret>`.
4. After each turn the judge (Haiku) re-reads the transcript and sets the meter level.
   The voice agent never waits on this; if it fails the call carries on.
5. Page polls `GET /api/calls/:id` every 0.8 seconds and re-renders from the full state.
6. On the end-of-call report the judge (Sonnet) scores the transcript. The headline
   (calmed / escalated / held) is computed in code from start level vs final level.
7. If a webhook is missed, a 5-second poll of Vapi's call record finishes the call instead.

A text chat (`mode: "text"`) skips Vapi. The page sends each typed message to
`POST /api/calls/:id/messages`; the server adds it to the transcript, asks Claude for the
customer's reply with the same prompt plus `prompts/text-chat.md`, and returns the call state.
Steps 4 to 6 are unchanged. The customer ends the chat with an `end_call` tool.

## Commands

```bash
npm test                          # unit tests, no network
npm start                         # run in the foreground
pm2 start server/index.js --name call-simulator --cwd "$PWD" --time
pm2 logs call-simulator           # the public address is printed here at start-up
pm2 restart call-simulator        # needed after editing anything in prompts/ or .env
npm run vendor                    # rebuild public/vendor/vapi-web.js after upgrading @vapi-ai/web
node tests/webcall.live.mjs       # has Vapi create a browser call and deletes it (nobody joins)
node tests/assistant.live.mjs     # has Vapi validate all five callers' config (no call placed)
node tests/chat.live.mjs          # a short typed conversation with Priya through the real Claude API
node tests/usage.live.mjs         # what the calls have cost so far, from Vapi's records
node tests/level6.live.mjs        # text simulation of the worst-case rep vs Marcus
node tests/judge.live.mjs         # live meter + scoring against sample transcripts
```

Port: **3017** (`PORT` in `.env`).

## Gotchas

- **Public address.** Vapi must reach this server over HTTPS. The stable address is a Tailscale
  Funnel on this machine's tailnet name, port 8443, forwarding to port 3017
  (`tailscale funnel status` shows it; `tailscale funnel --https=8443 off` removes it). Put that
  address in `PUBLIC_BASE_URL`. With `PUBLIC_BASE_URL` empty the server opens a Cloudflare quick
  tunnel instead and prints a `trycloudflare.com` address that changes on every restart.
- **Cloudflare quick tunnels do not pass server-sent events.** The page hung on "Dialling" in the
  first real test because of this, so it polls instead. The `/events` route still exists but is unused.
- **The tunnel can fail to open on a restart** (`cloudflared exited early (code 1)` in the log,
  calls disabled). Seen once on 2026-12-05 after two restarts close together; restarting again fixed it.
- **A new tunnel address can take a minute to resolve**, and this machine's own DNS may cache the miss.
- **Prompts are read at start-up.** Restart after editing `prompts/`.
- **The cheat sheet reads from `prompts/`.** Trigger lists come from the two trigger tables in
  `customer.md` (`extractPlaybook`), the caller hints from each profile. Renaming those headings or
  changing the table shape breaks it; `npm test` catches that. The coaching copy (introduction,
  phrases, rebuttals, tips) is static in `public/index.html`.
- **Browser calls need `VAPI_PUBLIC_KEY`.** Vapi rejects `POST /call/web` with the private key
  (401). The server makes that request itself, so the prompt and webhook secret never reach the
  page. With the key unset, the browser option is hidden and phone calls are unaffected.
- **Browser calls need an https page.** The microphone is blocked on the plain-http Tailscale
  address; use the tunnel or `PUBLIC_BASE_URL` address (or localhost).
- **Voices.** Each profile has an ElevenLabs voice (used by default) and a Cartesia voice (the
  fallback if ElevenLabs fails; the only voice with `VOICE_PROVIDER=cartesia`). ElevenLabs needs an
  API key linked in the Vapi dashboard under Integrations; a restricted key was refused there, an
  unrestricted one worked. Without a working key Vapi rejects the voices ("Couldn't Find 11labs
  Voice"). Run `node tests/assistant.live.mjs` (or `... cartesia`) after changing any voice.
  ElevenLabs usage is billed to that ElevenLabs account. Only Marcus's Cartesia voice has been
  listened to.
- **Vapi can start rejecting a voice id that used to work.** On 2026-12-07 three Cartesia ids
  failed validation every time ("Couldn't Reach Cartesia To Validate Voice") while others passed.
- **Voicemail detection is off on purpose.** A rep's scripted greeting sounds like a recording.
- **The customer cannot stay silent** and must never write stage directions; the voice reads
  every character. Both are covered in the prompt's Voice rules.
- **Only allowlisted numbers can be called** (`ALLOWED_NUMBERS`), and only people who agreed.
- **Passcode lockout.** Five wrong passcodes in a row lock that visitor out for 15 minutes, even
  with the right one (429). Visitors are told apart by the last `X-Forwarded-For` entry, which the
  tunnel sets. A restart clears all lockouts.
- **Report form.** The "Report an issue" tab files a GitHub issue on the project's repo through
  `POST /api/issues`, so classmates need no GitHub account. It is hidden until `GITHUB_TOKEN` is
  set (a fine-grained token for that one repo with Issues read and write). Reports are public.
  Limits: 5 per visitor per hour, 40 a day in total; `@` mentions are defused.
- **One voice call at a time.** A second phone or browser call returns 409 until the first ends.
  Text chats do not count: several can run at once, alongside a voice call.
- **Text chat limits.** 600 characters a message, 40 rep messages a chat, and a chat nobody has
  typed in for 10 minutes is closed and scored. Each message costs one Claude reply plus one
  meter reading. If a reply fails, the message is taken back out so it can be sent again.
- **Claude structured output:** no `minimum`/`maximum` in schemas; thinking is disabled for the
  live meter call for speed.
- **Level 6 in text tests is demeaning but light on profanity.** If it needs to be harsher, edit the
  Level 6 section and the level 6 sample line in `prompts/customer.md`.
- The kill word is "papaya" (`STOP_WORD` in `server/levels.js`, also named in `prompts/customer.md`;
  keep the two the same). The server ends the call the moment it appears in a transcript or a typed
  message, without waiting for the customer. The page also has an End call button.

## Working style

- Build server only; no production deploy without explicit confirmation.
- `prompts/` is the source of truth for behaviour. Do not copy prompt text into code.
- Record decisions in `00_brain/` in the same pass (see below).

## Brain (`00_brain/`)

Project memory, built from jaredrhod/ai-memory-vault and scoped to this project only.

- At the start of a session, read `00_brain/VAULT-INDEX.md`, then `00_brain/Active Priorities.md`.
- When something is decided or changes, record it in the relevant note in
  `00_brain/02 - Customer Call Simulator/`, plus today's daily note in `00_brain/01 - Daily Notes/`.
- Prompts and code do not go in the vault.
- `00_brain/.ai-memory-vault/` is the upstream builder repo (its own git clone). Don't edit it.
