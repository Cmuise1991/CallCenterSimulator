# Customer profiles

One file per caller. The web page lists these five; the presenter picks one, and the server feeds
it into the base prompt (`../customer.md`).

- The frontmatter is for the server and the web page: `name` fills `{{caller_name}}`,
  `starting_level` fills `{{starting_level}}`, `card_line` is the one-line story on the card,
  `voice` describes the voice wanted;
  `voice_provider` and `voice_id` are what Vapi actually uses (`voice_name` is only a label).
  `elevenlabs_voice_id` is the ElevenLabs voice, which the server uses by default; the
  `voice_id` voice is then the fallback if ElevenLabs fails. `VOICE_PROVIDER=cartesia` in `.env`
  uses `voice_id` directly. `voice_speed`
  (0.7 to 1.2) sets the pace of the ElevenLabs voice.
- `rep_offer` is a sample line the rep can say to offer the fix. It is shown on the page's cheat
  sheet and is never sent to the caller agent.
- Everything below the frontmatter fills `{{profile}}`.
- All five are customers of the same made-up company, NorthLink Internet, so the rep answers the
  same way every time.

| File | Caller | Starts at | Story |
|---|---|---|---|
| `01-dana-whitlock.md` | Dana Whitlock | 1 Calm | Café owner, three days without internet. Calm until one wrong word; every trigger moves her up two levels |
| `02-walter-pruitt.md` | Walter Pruitt | 2 Irritated | Retired, bill jumped with no warning |
| `03-priya-nair.md` | Priya Nair | 3 Frustrated | Works from home, connection drops every afternoon |
| `04-marcus-bellamy.md` | Marcus Bellamy | 5 Hostile | Cancelled months ago, now in collections |
| `05-colette-arsenault.md` | Colette Arsenault | 4 Angry | Cut off by mistake, child's exam is today |
