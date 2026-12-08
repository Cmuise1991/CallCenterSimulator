# The Angry Line: customer call simulator

A training demo for handling angry customers. You pick one of five AI callers on a web page, and
the AI phones you (or talks through your browser, or chats by text). You answer as the support rep
for a made-up company, NorthLink Internet. The caller gets angrier or calmer depending on how you
treat them. The page shows a live anger meter and captions during the call, and a scored result at
the end.

## What you need

- **Node.js 20 or newer** and **git**.
- **A Vapi account** (vapi.ai). Vapi places the calls and runs the caller's voice.
- **A phone number imported into Vapi**, for example one from Twilio. The server will not start
  without its Vapi id, even if you only plan to use browser calls or text chat.
- **An Anthropic API key**. It drives the anger meter, the final score, and text chat.
- **cloudflared** installed, unless you already have a public HTTPS address for your machine.
  Vapi has to reach your server over the internet to report what is said on the call.
- Optional: an **ElevenLabs API key** linked in the Vapi dashboard under Integrations, for the
  better voices. Without one, set `VOICE_PROVIDER=cartesia` (see below).

Calls and AI usage are billed to your own Vapi, Anthropic and ElevenLabs accounts.

## Download and install

```bash
git clone https://github.com/Cmuise1991/CallCenterSimulator.git
cd CallCenterSimulator
npm install
```

## Configure

Copy the example settings file and fill it in. The file `.env` holds your keys and is never
committed.

```bash
cp .env.example .env
```

Required settings (the server refuses to start without these):

| Setting | What to put there |
|---|---|
| `VAPI_API_KEY` | Your private API key from the Vapi dashboard |
| `VAPI_PHONE_NUMBER_ID` | The id Vapi shows for your imported phone number |
| `VAPI_WEBHOOK_SECRET` | Any long random string you make up |
| `PAGE_PASSCODE` | The passcode people type to get into the page |
| `ALLOWED_NUMBERS` | Phone numbers the app may call, comma-separated, like `+19025550123`. Only add people who agreed to be called |

Recommended settings:

| Setting | What it turns on |
|---|---|
| `ANTHROPIC_API_KEY` | The live anger meter, the scored result, and text chat |
| `VAPI_PUBLIC_KEY` | Calls taken in the browser with a microphone (the public key from the same Vapi page) |
| `PORT` | The port to listen on, for example `3017` |
| `VOICE_PROVIDER` | Leave empty for ElevenLabs voices, or set to `cartesia` if you have no ElevenLabs key in Vapi |
| `PUBLIC_BASE_URL` | Your own public HTTPS address, if you have one. Leave empty to get a temporary one automatically |
| `GITHUB_TOKEN` | Shows the "Report an issue" tab. A fine-grained token for one repo with Issues read and write |

`.env.example` explains every setting, including the ones not listed here.

## Run

```bash
npm start
```

The server prints its addresses when it starts. With `PUBLIC_BASE_URL` empty it opens a temporary
Cloudflare tunnel and prints an `https://…trycloudflare.com` address, which changes on every
restart and can take a minute to start working.

Open the page, type your passcode, pick a caller, and choose how to take the call:

- **Phone**: the AI rings one of the allowed numbers.
- **This browser (microphone)**: needs `VAPI_PUBLIC_KEY` and an `https` address (or `localhost`),
  because browsers block the microphone on plain `http`.
- **Text chat**: type instead of talking. Needs `ANTHROPIC_API_KEY`.

Say or type **"papaya"** at any time to end the call on the spot. The page also has an End call
button, and a Cheat sheet tab with what to say.

To keep it running in the background:

```bash
npm install -g pm2
pm2 start server/index.js --name call-simulator --cwd "$PWD" --time
pm2 logs call-simulator
```

## Check that it works

```bash
npm test                          # unit tests; no network, no cost
node tests/assistant.live.mjs     # asks Vapi to validate all five callers; places no call
node tests/chat.live.mjs          # a short real text chat; costs a few cents
```

## Common problems

- **"Missing in .env: …" and the server exits.** Fill in the settings it names.
- **The call never connects, or the meter never moves.** Vapi cannot reach your server. Check the
  public address printed at start-up opens in a browser, then restart and try again.
- **"Couldn't Find 11labs Voice".** No working ElevenLabs key is linked in Vapi. Link one, or set
  `VOICE_PROVIDER=cartesia`.
- **The browser call option is missing.** `VAPI_PUBLIC_KEY` is not set.
- **Locked out of the page.** Five wrong passcodes lock that visitor out for 15 minutes.
  Restarting the server clears it.
- **Changed a caller or a setting and nothing happened.** Files in `prompts/` and `.env` are read
  at start-up. Restart the server.
- **A second call will not start.** Only one voice call runs at a time. Text chats are not limited.

## Where things are

| Path | What it is |
|---|---|
| `prompts/` | The callers and how they behave. Edit these to change a caller |
| `server/` | The Node.js server |
| `public/` | The web page |
| `tests/` | Unit tests (`*.test.js`) and manual checks against the real services (`*.live.mjs`) |
