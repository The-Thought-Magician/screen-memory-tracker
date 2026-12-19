# Screen Memory Tracker

Records what happens on a Windows laptop's two monitors and turns the day into a searchable memory: a timeline, focus metrics, daily digests, open promises and an ask box that answers from your own history.

A Node agent in WSL takes a tick every 2 minutes and captures both screens when they change.
Every 15 active minutes it sends the new frames to `claude -p` (Sonnet 5.5) and stores the resulting activity cards in Neon Postgres.
Screenshots stay on the laptop for 30 days.
The dashboard runs on Vercel behind an owner-only passkey; questions are answered on the laptop through a Redis relay, so the ask box works only while the laptop is awake.

See `docs/design.md` for how it works and `docs/research/` for why.

## Limits

- Windows 11 with WSL2 only.
- Uses your Claude subscription through `claude -p`, so it shares your usage limits.
- There is no privacy filter: everything on screen, including secrets, is sent to Claude and stored.
