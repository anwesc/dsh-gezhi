# Ge · Memory

**Ge · Memory** is an event-sourced persona and memory plugin for DeepSeek Harness: it starts from a name and grows mood, relationships, and memories over long-term company. Personality is the slow variable, mood the fast one, and tone the projection of both.

## What it does

- **Personality grows slowly**: six axes — warmth, initiative, rigor, liveliness, directness, attachment — change only on verbatim evidence from you. Background reviews run every 20 turns or after 20 idle minutes; at most one ±0.03 step per axis per review and 0.06 per axis per day. Pin or unpin an axis from the Personality card in settings; a pinned axis stops growing or shifting.
- **Mood and relationship**: mood tracks valence, energy, and tension with a six-hour half-life and affects how it speaks; the bond has levels, rifts, and repair.
- **Memory and observations**: stores only what you explicitly ask to remember or what it organizes itself; supports indexing, keyword or optional vector recall, folding, and forgetting; also keeps quote-backed observations about you, work records, and episode summaries.
- **Proactive follow-ups**: after a quiet spell, within enabled hours, it may bring up an old memory at a random interval; this has switches and per-session limits.
- **Traceable and portable**: every change is an appended event and state is replayed from them; `PERSONA.md` and `USER.md` are human-readable projections; the whole data directory can be exported, moved, or synced through git.

## Quick start

1. Install `dsh-gezhi` (see the manual linked below), then restart or reload DSH.
2. In the first conversation it asks what to call each other; later adjust names, proactive messages, memory, and git sync in Ge · Memory on the left.
3. To run a personality review immediately, ask the assistant to call `persona_growth_review`.
4. Data defaults to `~/.gezhi` and can be changed in settings; back it up or enable git sync regularly.

## Data and boundaries

- **Where data lives**: `~/.gezhi` by default with memories, traits, relationship, observations, and the event log; git sync is optional and off by default.
- **Where models are called**: background consolidation (`distill`), basis review (`basis`), user-model review (`userReview`), and personality growth review (`growthReview`) call a model; each has switches, pacing, and daily limits and writes nothing on failure. By default they follow the session's current model (falling back to the host default) with the lowest reasoning effort the model supports; the "Background model" card under Ge · Memory → Models & Usage (模型与用量) lets you pick a provider / model / reasoning effort for them without changing the main conversation model. Older DSH releases without that capability keep the previous behavior. Message text is sent to an embedding service only when `memory.embedding` is explicitly configured.
- **What gets written as memory**: memory pages are written when you explicitly ask (`persona_remember`) or digest old pages (`persona_digest`); vector search is off by default and recall uses tags, paths, keywords, and links. Work records, episode summaries, and observations follow their own switches.
- **Personality guardrails**: background growth only accepts verbatim user quotes found in recent messages, and must pass turn/age thresholds, step size, daily caps, and `pin`; no quote, no write. Mood never overrides facts: the injected block says "say you're unsure when unsure" takes priority over any mood band.
- **Disabling the plugin**: no more persona prompt injection or new event recording; existing data stays in the repository and is not deleted automatically. No cloud sync (git only).

Full manual: [docs/MANUAL.md](https://github.com/anwesc/dsh-gezhi/blob/main/docs/MANUAL.md) · Changelog: [CHANGELOG.md](https://github.com/anwesc/dsh-gezhi/blob/main/CHANGELOG.md)
