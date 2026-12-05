# Customer profiles

One file per caller. The web page lists these five; the presenter picks one, and the server feeds
it into the base prompt (`../customer.md`).

- The frontmatter is for the server and the web page: `name` fills `{{caller_name}}`,
  `starting_level` fills `{{starting_level}}`, `card_line` is the one-line story on the card,
  `voice` describes the voice wanted;
  `voice_provider` and `voice_id` are what Vapi actually uses (`voice_name` is only a label).
- `rep_offer` is a sample line the rep can say to offer the fix. It is shown on the page's cheat
  sheet and is never sent to the caller agent.
- Everything below the frontmatter fills `{{profile}}`.
- All five are customers of the same made-up company, NorthLink Internet, so the rep answers the
  same way every time.

| File | Caller | Starts at | Story |
|---|---|---|---|
| `01-dana-whitlock.md` | Dana Whitlock | 4 Angry | Café owner, three days without internet |
| `02-walter-pruitt.md` | Walter Pruitt | 2 Irritated | Retired, bill jumped with no warning |
| `03-priya-nair.md` | Priya Nair | 3 Frustrated | Works from home, connection drops every afternoon |
| `04-marcus-bellamy.md` | Marcus Bellamy | 5 Hostile | Cancelled months ago, now in collections |
| `05-colette-arsenault.md` | Colette Arsenault | 4 Angry | Cut off by mistake, child's exam is today |
