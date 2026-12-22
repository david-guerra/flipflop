Read GLOSSARY.md and DECISIONS.md before you change behaviour.

## Rules
- Keep it simple. Change only what the task needs.
- No comments in code. Use a clearer name, a test, or an entry in DECISIONS.md.
- No new documents. Plans, specs, reviews and research go in `local/`, which git ignores. In a worktree, use the main checkout's `local/`.
- When a decision changes, rewrite its entry in DECISIONS.md.
- A separate test agent writes and changes all tests. The agent that writes the code may only run them.
- GitHub Issues hold bugs and ideas, not plans.
- One branch per task, deleted after the merge.

## Commands
- `npm run check` after every change: rules, types, unit and Rust tests.
- `npm test` before a pull request: builds once, then runs everything.
- `COMPANION_PORT=43200 npm test` when another test run is using the default port.
