Read GLOSSARY.md and DECISIONS.md before you change behaviour. README.md has the setup and what each folder is for. Run `npm ci` first in a new checkout or worktree.

## Rules
- Keep it simple. Change only what the task needs.
- No comments in code. Use a clearer name, a test, or an entry in DECISIONS.md.
- No new documents. Plans, specs, reviews and research go in `local/`, which git ignores. In a worktree, use the main checkout's `local/`.
- When a decision changes, rewrite its entry in DECISIONS.md.
- A separate test agent writes and changes all tests. The agent that writes the code may only run them.
- Unit tests are `*.test.ts` beside the code. Tests of the built product are `*.test.mjs` in `tests/`, in `tests/browser/` when they need Firefox, and in `tests/app/` when they need the Mac app.
- `scripts/check-rules.mjs` holds which folder may import from which.
- GitHub Issues hold bugs and ideas, not plans.
- One branch per task, deleted after the merge.

## Commands
- `npm run check` after every change: rules, types, unit and Rust tests.
- `npm test` before a pull request: everything, built and run in temporary copies, so `dist/` stays as it is.
- `npm run build && npm run test:app` when the app changes. It opens a window, so `npm test` leaves it out.
- `COMPANION_PORT=43200 npm test` when another test run is going, then 43300 and so on. A run uses the four ports after that number.
