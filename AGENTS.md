# DoPDF

Client-side PDF tool app: 39 tools, Vite + React + TS, everything in the browser, no backend. Deliverable is the static bundle in `dist/` (Vercel).

## Where things live

| Folder | What it holds |
|---|---|
| `src/` | the app: `tools/` (one component per tool + `registry.ts` manifest), `lib/` (PDF helpers, worker client, docx pipeline), `components/`, `pages/`, `workers/` |
| `docs/specs/` | design docs — the "what and why" before work starts |
| `docs/plans/` | implementation plans — inspection + step order per feature |
| `_shared/` | factory: invariants that must never regress, repo conventions |
| `_tools/` | scripts the workflow calls: `links.py` checks every link and input path |
| `_archive/` | superseded docs, kept for history |

## Route by what just happened

| If | Go to | Then stop at |
|---|---|---|
| adding or changing a tool | [CONTEXT.md](CONTEXT.md) → the matching process card | the check the card names |
| touching PDF internals (redact, docx, imposition, text extraction) | [_shared/invariants.md](_shared/invariants.md) | the invariant holds in your change |
| starting a new feature | write `docs/specs/<date>-<slug>.md`, then `docs/plans/<date>-<slug>.md` | plan approved in the doc |
| continuing from a previous agent | [docs/journal.md](docs/journal.md) latest entry | you know the current state |
| asked for status | [docs/journal.md](docs/journal.md) | report what the latest entry says |
| something broke | [CONTEXT.md](CONTEXT.md) effects index | the process card that owns it |

## Commands

```bash
npm run dev        # http://localhost:5173
npm run build      # static bundle in dist/
npm run typecheck  # tsc --noEmit
npm test           # vitest run
python -I _tools/links.py .   # every markdown link and input path resolves
```

## The one rule

A change is not done until `npm run typecheck` and `npm test` pass, and any invariant you touched still holds. Conventional commits, push to `main` directly, `git pull --rebase` first.

## Read AGENTS.md first

Other agent entry files are one-line pointers here, never copies: `CLAUDE.md` holds `@AGENTS.md`.
