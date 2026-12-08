# Spendsafe — instructions for coding agents

Spendsafe is a local budgeting app for students. Read `spec.md` before changing anything. This file has two parts: setting Spendsafe up for a user, and working on its code.

## Part 1: "Build Spendsafe"

When the user says **"Build Spendsafe"** (or "Set up Spendsafe"), set up the app that is already in this folder. Do not write or change application code during setup. Ask before each command, and explain each step in one plain sentence.

1. **Check the platform.** Spendsafe supports Windows 10/11 only. On anything else, stop and say so.
2. **Check Node.js.** Run `node --version`. It must be 22.13 or newer. If Node is missing or older, offer to run `winget install OpenJS.NodeJS.LTS`, then ask the user to open a new terminal and say "Build Spendsafe" again.
3. **Install.** Run `npm install`.
4. **Self-test.** Run `npm test`. The output must end with `fail 0`. If it doesn't, stop, show the failing test names, and don't continue.
5. **Check.** Run `npm run check`. It prints `OK: Spendsafe is ready` plus the AI status (Claude Code signed in, or AI features off). AI off is fine; tell the user the AI features need Claude Code signed in.
6. **Demo or empty.** Ask whether to start with the demo semester or empty. For the demo, run `npm run demo`.
7. **Start.** Run `start.cmd`. It opens http://127.0.0.1:4380.
8. **Finish** with two sentences: Private mode is on, so Claude only ever sees questions and store names; and they can check what was sent under Settings → What was sent.

During setup, never:
- read, print or copy anything in `data/`
- ask for bank, card or account numbers, or any password
- change files outside this folder, except installing Node.js with the user's approval

## Part 2: Working on Spendsafe

Read `spec.md`, then the implementation plan in `docs/superpowers/plans/`. Work task by task, test first.

### Rules that apply to every change

- **Money is integer cents** (`amountCents`). Never floats. Format as dollars only for display.
- **Dates are local calendar dates** as `YYYY-MM-DD` strings. Never `new Date()` arithmetic on local time; use the helpers in `src/dates.mjs`.
- **The server binds to 127.0.0.1** and rejects any Host header other than `127.0.0.1:<port>` or `localhost:<port>`.
- **Nothing in `public/` loads from the internet.** Copy any library into `public/vendor/`.
- **Only `src/ai/` talks to an AI service**, and only through `buildRequest()` in `src/ai/allowlist.mjs`. Never put an amount, transaction date, balance, account name or note into a Private-mode request.
- **Claude runs with no tools**, `maxTurns: 1`, `settingSources: []`, from an empty temporary folder, with a JSON schema. Validate every answer with Zod before acting on it.
- **The AI never produces a number shown to the user.** Numbers come from `src/money.mjs` and `src/queries.mjs`.
- **Never commit `data/`** or any real export or statement.
- **Windows only:** use `node:path` for paths; scripts are `.cmd`.

### Commands

| Command | What it does |
| --- | --- |
| `npm test` | All tests (`node --test`). Must end with `fail 0`. |
| `npm run check` | Startup checks and AI status |
| `npm run demo` | Replace the data with the demo semester |
| `npm start` / `start.cmd` | Run the server on 127.0.0.1:4380 |
| `npm run demo:generate` | Rebuild `data-demo/demo-semester.json` (deterministic) |
| `npm run prototype:claude` | Day-1 timing and tools-off check for Claude calls |

### Demo values tests can rely on

With `data-demo/demo-semester.json` loaded and today = 2026-12-14:
- safe to spend = **$1,445.22** (144522 cents); next income 2026-12-18; bill counted: bus ticket $45.00; keep-aside $50.00
- card spending not on a bill yet = **$106.31** (10631 cents)
- checking = $1,539.38, cash = $0.84
