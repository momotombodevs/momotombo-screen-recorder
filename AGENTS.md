# screen-recorder

## Commands

**Check:** `pnpm check` runs the type check, the module-boundary check, and the Vitest suite. Run it before committing.

**Pre-commit:** husky formats the staged files with Prettier (`.prettierrc`) and runs `pnpm check:fast`. Never skip it with `--no-verify`.

**Fast check:** `pnpm check:fast` runs the same (about 15 s). The quality gate runs it when an agent stops.

The individual commands. Keep them in sync with the real scripts.

```bash
pnpm install          # Node 22.12+, pnpm 12 (see .nvmrc and packageManager)
pnpm dev              # build and start the desktop app
pnpm typecheck        # tsc --noEmit over the whole workspace
pnpm test             # tools/check-boundaries.mjs, then vitest run
pnpm smoke            # build and run the Electron smoke test
pnpm native:mac       # build the macOS recorder helper (native:input, native:audio, native:win for the others)
```

package.json scripts: `build`, `check`, `check:fast`, `codec-audit`, `dev`, `docshots`, `licenses`, `momotombo-edit`, `native:audio`, `native:input`, `native:mac`, `native:win`, `package`, `perftest`, `prepare`, `smoke`, `start`, `test`, `typecheck`, `uitest`.

## Architecture

- A desktop screen recorder: it records screen, camera, and microphone as separate tracks, then edits them afterwards (automatic zoom from clicks, privacy masks, camera layout, vertical formats) and exports on the user's computer.
- `apps/desktop`: the Electron app. `src/main` (main process: capture, projects, export, IPC guard), `src/preload`, `src/renderer` (React windows: editor, capture HUD), `src/cli` (the `momotombo-edit` CLI), `src/shared`.
- `packages/protocol`: the IPC contract as zod schemas. Every renderer → main payload is validated with them; change the schema with the handler.
- Pure packages (`timing`, `project-model`, `zoom-engine`) never import Electron, Node built-ins, or the DOM; browser packages (`compositor` with WebGL, `media-web` with MP4/WebM containers, `protocol`) never import Electron or Node. `tools/check-boundaries.mjs` enforces it in `pnpm test`.
- `native/`: capture helpers built by the `native:*` scripts: Swift for macOS (`recorder-macos`, `input-macos`, `audio-macos`) and C for Windows (`helper-windows`).
- `tests/`: suites outside the default run (privacy audit, real capture, media checks, Windows environment); each folder's README says how to run it.

## Workflow

- When you are corrected on a convention, run `codely-doc-create` so it becomes a doc in `docs/`. Leave out Codely's mascot sign-off and course links from docs and replies.
- Commits and PRs follow the global harness rules: English Conventional Commits, made by the `git-ops` agent (spawn it by name; `/commit` and `/open-pr` are the user's shortcuts to it).

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues. The repo is public: ask before creating or commenting. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the root, created when first needed. See `docs/agents/domain.md`.

## Documentation

Conventions with good and bad examples live in `docs/`. Read **only** the docs relevant to your task:

- [Documentation standard](docs/documentation.md)
- [License inventory (generated)](docs/licenses/inventory.md)
- [License records and notices](docs/licenses/README.md)
- [Software de terceros / Third-Party Software](docs/THIRD_PARTY_NOTICES.md)
- [Momotombo Windows test checklist](docs/windows-test-checklist.md)
