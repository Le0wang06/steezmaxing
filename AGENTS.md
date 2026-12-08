# steezmaxing studio: agents and ownership

steezmaxing is built like a small indie studio. A Game Director sets the vision, a Technical Director (agent 00) owns the architecture and integration, and specialist agents each own one system. This file says who owns what and how they work together. Read it, then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md), [docs/INTERFACES.md](docs/INTERFACES.md) and [docs/PERFORMANCE_BUDGET.md](docs/PERFORMANCE_BUDGET.md) before changing anything.

## The team and what each owns

| # | Role | Owns (edit freely) | Docs it keeps current |
|---|---|---|---|
| Director | Game Director (a person) | vision, gameplay calls, what ships | |
| 00 | Technical Director | `src/core/`, `src/main.ts`, `AGENTS.md`, `package.json` dependencies, `tsconfig.json`, `vite.config.ts`, `index.html` structure | ARCHITECTURE, INTERFACES, PERFORMANCE_BUDGET |
| 01 | Geospatial data | `src/geospatial/`, `tools/mountain-importer/`, `public/globe/mountains.json` | MOUNTAINS |
| 02 | Terrain engine | `src/terrain/` | the terrain part of RENDERING |
| 03 | Environment | `src/environment/` | |
| 04 | Snowboard physics | `src/physics/`, `tools/physics/` | PHYSICS |
| 05 | Character and animation | `src/character/`, `tools/character/`, `public/models/`, `studio.html` | CHARACTER, MOVEMENT, ART |
| 06 | Camera and controls | `src/camera/` | the controls part of GAMEPLAY |
| 07 | Graphics and rendering | `src/rendering/` | RENDERING |
| 08 | UI and UX | `src/ui/`, `src/globe/`, `src/styles.css`, `public/globe/` textures | GLOBE |
| 09 | Audio and effects | `src/effects/` | |
| 10 | Game systems and backend | `src/gameplay/`, `server/` (when it exists) | GAMEPLAY |
| 11 | Performance | `src/performance/`, `tests/e2e/perf.spec.ts` | PERFORMANCE_BUDGET measurements |
| 12 | QA and playtesting | `playwright.config.ts`, shared test helpers and fixtures, cross-system tests in `tests/` | |

Each agent writes the unit tests for its own system in `tests/unit/`, named after the system or file they test. QA owns the shared test setup and the tests that span systems.

A file outside your folder is someone else's. If your work needs a change there, either:

- the Technical Director authorizes it in your brief (named file, named change), or
- you describe the change you need in your report, and the owner or the Technical Director makes it.

Shared contracts live in `src/core/interfaces.ts`. Only agent 00 edits that file.

## Working rules

1. **One worktree per agent.** Work on your own branch in your own git worktree. Never commit to `main`, never push, never merge. The Technical Director merges, checks and pushes.
2. **Few, meaningful commits.** Commit once per finished milestone of your work (about 3 to 5 per brief), never once per small edit. Before a long or risky step, make a checkpoint commit, because a session can end without warning and uncommitted work is lost. The Technical Director squashes each agent's branch into one commit and pushes a whole phase at once.
3. **Use the contracts, not each other's internals.** Read other systems only through `src/core/interfaces.ts` and the exports named in INTERFACES. If another system isn't there yet, use a small mock that follows the contract.
4. **Nothing fake.** Never report a feature as done unless it is built and tested. No placeholder results, no made-up numbers. A measurement says what was measured, on what machine, at which preset, and how many runs.
5. **Look at what you made.** Visual work is done only after you have viewed your own stills or recording. Say what you looked at.
6. **Keep every check green.** Run these before every report: `npm run typecheck`, `npx vitest run` and `npm run build` (no chunk-size warning). Also run the Playwright suite on your own port (`STEEZ_PORT=<port> npx playwright test`). If you touch anything the rider rides on, also run `npm run check:mountains` (55/55).
7. **Dependencies.**
   - No new runtime dependency without the Technical Director's yes.
   - Build-time tools may be added as devDependencies; name them, with their licence, in your report.
   - Never install anything system-wide.
8. **Licences.**
   - Every asset and dataset needs a licence that allows a public, possibly commercial, game: CC0, CC-BY or ODbL with attribution, MIT, Apache-2.0 or BSD.
   - Open the licence page yourself and record the source and licence in `docs/ART.md` (art and audio) or `docs/MOUNTAINS.md` (data).
   - Never use files taken from commercial games.
9. **Privacy.** No personal names, emails or account details in code, commits, docs or assets. Never read `.env` files, SSH keys, keychains or CLI credentials.
10. **Ports.**
    - Agent NN runs its dev server and Playwright on port 52NN: 5201 for agent 01, 5212 for agent 12.
    - The Technical Director uses 5186 and 5200.
    - Never stop a process you didn't start.

## How a piece of work runs

1. Read the docs above and the code you own.
2. Look at how others solved the problem (papers, open-source projects, talks), and note what you take and from where.
3. Write a short plan: the smallest version that works, how you'll test it, and what could go wrong.
4. Build that smallest version, test it, measure it, commit.
5. Improve it, re-test, commit.
6. Document it: how it works, its public interface and how to use it, its limits, and how other systems connect to it.

## Report format

End every piece of work with a report to the Technical Director:

- what changed and why;
- the numbers, before and after;
- the checks you ran and their results;
- the paths to your stills or recordings;
- any edits outside your folder;
- any interface change you need;
- what still looks or feels wrong;
- what you would do next.

## Order of work

| Phase | Agents | Goal |
|---|---|---|
| 0 Foundation | 00 | this file, the contracts, one folder per system |
| 1 Feel | 01, 02, 04, 05, 06, 11 | real data in, physics that feels right, a better rider, smooth frames |
| 2 Look and sound | 03, 07, 08, 09 | resort environment, graphics, interface, audio and effects |
| 3 Game systems | 10 | ghosts, replays, time trials, progression; a backend only once the riding is fun |
| 4 Optimization | 11 | profiling, loading and memory, running continuously from phase 1 |
| 5 Quality | 12 | test suites and release checks, running continuously |

The first rule of the roadmap: one real mountain, one snowboarder, good controls and fun downhill movement come before multiplayer, accounts or customization.
