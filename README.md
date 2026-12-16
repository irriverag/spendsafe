# Spendsafe

A budgeting app for students managing money on their own for the first time. It runs entirely on your Windows laptop: a small server that only answers to your own computer, one local database file, and plain web pages. Its main number is **safe to spend**: what you can spend today without missing a bill before your next payday.

Your money data never leaves this computer. The only thing that goes online is the optional AI helper, which talks to Claude. While **Private mode** is on (the default), Claude sees only your questions and store names, never an amount, a date, a balance or an account name.

## Set it up with Claude Code (recommended)

You need Windows 10 or 11 and [Claude Code](https://claude.com/claude-code), signed in.

1. **Get Spendsafe.** On the GitHub page, click **Code**, then **Download ZIP**, and extract it. Or run `git clone https://github.com/irriverag/spendsafe.git`.
2. **Open that folder in Claude Code.** In the Claude desktop app, go to the **Code** tab and choose the folder. Or open a terminal in the folder and run `claude`.
3. **Say "Build Spendsafe".**

Claude checks your computer, installs what Spendsafe needs (offering to install Node.js if it's missing), runs the self-test, asks whether you want the demo semester or an empty budget, and starts the app. It asks before each command. If it has to install Node.js, restart Claude Code afterwards and say "Build Spendsafe" again.

If the check says `AI: off`, run `claude auth login` in a terminal to turn on the AI helper. Everything else works without it; only suggested categories, Ask your money and Explain need it.

Another AI coding agent, such as Codex, can do the same setup: it follows `AGENTS.md`.

## Set it up by hand

You need Windows 10 or 11 and [Node.js](https://nodejs.org) 22.13 or newer (the LTS download is fine). Open a terminal in the Spendsafe folder (in File Explorer, click the address bar, type `cmd`, press Enter) and run these one at a time.

1. `node --version` should print `v22.13` or higher. If it doesn't, install Node.js, then open a new terminal.
2. `npm install` downloads what Spendsafe uses.
3. `npm test` runs the self-test. The last lines must say `fail 0`. If they don't, stop and ask for help.
4. `npm run check` should print `OK: Spendsafe is ready`, then either `AI: Claude Code signed in` or `AI: off (sign in to Claude Code to turn on AI features)`. AI off is fine. If it says the port is in use, Spendsafe is probably already running.
5. Optional: `npm run demo` fills the app with a made-up semester so you can look around. Skip this to start with your own empty budget.
6. Double-click `start.cmd`, or run `npm start` and open `http://127.0.0.1:4380` yourself. The first time, answer a few questions and you're set.

To stop Spendsafe, close its window or press Ctrl+C.

## Using it

- **Home** shows safe to spend, your budgets, upcoming bills, and the Ask box ("how much did I spend on coffee last month?"). Press **N** anywhere to add a spend, income or transfer in a few seconds.
- **Transactions** lists everything, and lets you fix or delete a row.
- **Budgets** sets monthly limits by category, and keeps your bills and repeating bills.
- **Repeating bills** (on the Budgets page) are rent, phone and subscriptions that come back on a schedule. Spendsafe adds each one to your transactions on its due date while it's running, or the next time it starts. Until then, safe to spend sets aside the ones paid from checking or cash; card ones count toward the card instead. If you delete an added transaction, it doesn't come back.
- **Settings** has Private mode, your keep-aside amount, what was sent to Claude, backup and restore, and delete everything.

Numbers always come from this computer. Claude only picks which question to look up and, with Private mode off, rewords the answer. Any number it adds that the app didn't calculate is thrown away.

## Your data

Everything is in the `data` folder next to this file. It is never uploaded and never committed to git. **Settings, Download a backup** saves a copy as a file you can restore later. Treat that file like your bank statements.

To see exactly what has been sent to Claude, open **Settings, What was sent**. Every request the app makes while you use it is listed there, in every mode. The one exception is `npm run check`, which sends a single made-up store name ("Corner Cafe") to test the sign-in and is not listed.

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | Self-test. Must end with `fail 0`. |
| `npm run check` | Checks the data folder and port, and whether Claude is signed in. |
| `npm run demo` | Replaces the data with a made-up demo semester. |
| `npm start` or `start.cmd` | Runs Spendsafe on 127.0.0.1, port 4380. |

## For developers

Read `spec.md`, then `AGENTS.md` for the rules every change follows (money in whole cents, local dates, nothing loaded from the internet, the AI only through `src/ai/`).
