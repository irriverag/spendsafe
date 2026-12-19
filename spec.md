# Spendsafe — Spec

Spendsafe is a budgeting app for students managing money on their own for the first time. It runs entirely on the student's Windows laptop: a Node.js server on 127.0.0.1, one local SQLite file, and plain HTML pages. The only thing that goes online is the AI helper's calls to Claude, and while **Private mode** is on (the default) those calls carry only the student's questions and store names.

The source of this spec is the "Student Finance Tracker — Feature Plan" doc. Features planned for later are listed in "Later features (backlog)" below.

## Constraints

| Constraint | Value |
| --- | --- |
| Deadline | About one week |
| Builder | One person, using Claude Code or Codex |
| Platform | Windows 10/11 only |
| Hardware | Must run on a ThinkPad T480 (no graphics card) |
| Node.js | 22.13 or newer (built-in `node:sqlite` without a flag) |
| AI | Claude through the student's own Claude Code sign-in (Claude Agent SDK). No API key. |
| Setup | Open the folder in Claude Code or Codex and type "Build Spendsafe"; the agent follows `AGENTS.md` |
| Demo | Made-up semester in `data-demo/`; graders watch the demo but won't run it |

Spendsafe is now a personal project; the class version is finished.

## Design principles

1. **Private by default.** Private mode is on out of the box: financial data stays on localhost and Claude sees only questions and store names. Every feature except the AI works with Wi-Fi off.
2. **Logging takes seconds.** A purchase goes in under 5 seconds.
3. **Plain language.** "Money you can spend this week," not "discretionary allocation."
4. **Teach in context.** Explain a term where it shows up, using the student's own numbers.
5. **No shame.** Overspending shows as a fact plus a next step, never a red scolding.
6. **The AI never invents numbers.** Code does every calculation; Claude only picks a function, sorts and phrases.

## Core features (first version)

| Feature | What it does |
| --- | --- |
| First-run setup | 6–8 plain questions: how you get paid (paycheck, family support, semester refund) and how often (weekly, every 2 weeks, twice a month, monthly, or no set schedule), last payday, dorm with meal plan or apartment, credit card yes/no and what is owed on it now, a keep-aside amount (default $0). Builds starter accounts and budgets. |
| Demo mode | Loads the made-up semester; one click clears it. |
| Accounts | Checking, savings, credit card, cash, and a meal plan tracked in dining dollars, entered by hand. The student names each account; Spendsafe never asks for account or card numbers. |
| Quick-add | Amount, store name, category (suggested from the store), optional note. Keyboard shortcut; recent categories first. Kinds: spend, income, transfer. Paying a card bill is a transfer from checking to the card, so it isn't counted as spending. |
| Budgets | A monthly limit per category. |
| Safe to spend | One headline number, with a plain breakdown of the math (rules below). |
| Home screen | Safe-to-spend, each category against its budget this month, upcoming bills, and the unbilled card line. |
| Transactions | List with edit and delete. |

## Added after the first version

| Feature | What it does |
| --- | --- |
| Repeating bills (recurring items) | Rent, phone and subscriptions that come back on a schedule. Spend only; income stays in income sources and expected income. Each item has a name, an amount, a category, an account (checking, cash or a credit card), a schedule and a start date. Schedules are weekly, every 2 weeks, twice a month (the 1st and the 15th) and monthly. The first due date is the start date (for twice a month, the first 1st or 15th on or after it), and the start date can't be in the past (nothing is back-filled). Weekly and every-2-weeks count from the start date in steps of 7 or 14 days. Monthly uses the start date's day of the month, clamped to the month's last day, and never drifts: a 31st start gives Feb 28, then Mar 31. On each due date Spendsafe adds one spend transaction on the item's account (store = the item's name, no note), while it is running or the next time it starts, so a due date missed while the app was closed is still added once. Each due date is added only once: if you delete an added transaction, it stays deleted. When you add an item, Spendsafe asks whether to replace an unpaid bill with the same name, as long as the item first falls due on or before that bill's due date (otherwise the bill could be skipped, so both are kept); it never guesses that two entries match. You can change the amount on the Budgets page. To change the schedule or start date, delete the item and add it again. Deleting an item keeps the transactions it already added. |

### Safe-to-spend rules

```
safe to spend = spendable balance − unpaid bills due before next income − keep-aside amount
```

- **Spendable balance:** checking plus cash. Savings, the meal plan and credit cards don't count.
- **Account balance:** an account's balance is its opening amount plus everything dated on or after its opening date. Earlier entries still count in budgets and answers but don't move the balance.
- **Next income, with a schedule:** each income source has a schedule (weekly, biweekly, semimonthly, monthly) and a last payday; the app projects the next payday. Semimonthly means the 1st and the 15th. Monthly means the same day of the month as the last payday (clamped to the month's last day).
- **Next income, no schedule:** the student adds expected money by hand, with a date and amount.
- **Several sources:** the next income is the soonest one, from any source, strictly after today.
- **Nothing expected:** count bills over the next 30 days and add the note "No money is expected, so this has to last."
- **Bills:** unpaid bills (entered by hand) and credit card statements. A bill counts if it is still unpaid and its due date is before the next income date. Overdue bills count too: the money is still owed until the bill is marked paid.
- **Credit cards:** card spending counts when the bill is paid. The statement balance (entered by hand, with its due date and closing date) becomes a bill on its due date. The closing date is required: the app never guesses it. A payment to the card (a transfer into it) made after the statement closed pays that statement down, oldest statement first, so paying early never counts twice.
- **Repeating bills:** each due date of a repeating bill paid from checking or cash counts as a bill until it is added as a transaction on its due date; card ones count as card spending once added.
- **Card purchases in budgets:** category budgets count each card purchase on the day it was made.
- **Unbilled card spending:** under the headline, show "Card spending not on a bill yet: $X", where X = what is owed on the card minus what is still due on the latest statement, never below $0.
- **Keep-aside amount:** one number from setup, default $0.
- **Money is integer cents everywhere.** Dates are local calendar dates as `YYYY-MM-DD` strings.

## AI features

Claude plans and the laptop answers: Claude decides what to do, local code does it with the real numbers.

| Feature | What it does | What Claude sees (Private mode on) |
| --- | --- | --- |
| Auto-categorize | Suggests a category from the store name typed in quick-add ("Joe's Coffee" → Coffee and snacks). The student confirms; corrections become local rules, so rules run first and Claude only handles new stores. | The store name and the category list. |
| Ask your money | Chat box. Claude replies with a function call such as `spendingByCategory("eating-out", "2026-11")`; local code runs it and fills the function's answer template. Functions and templates: `config/ask-functions.json`. | The question, the current month, the category list and the function list. Never the result. |
| Monthly check-in (stretch) | Short recap: top categories, change from last month, one suggestion. | Nothing; local templates build it. |
| Explain this (stretch) | Click a term (APR, utilization, overdraft) for an explanation with the student's own numbers. | Only the term, if the local glossary lacks it. |

### Private mode

- **On (default):** as in the table.
- **Off (Settings, after a screen listing exactly what will be sent):** Claude also gets the result of each Ask your money call (for example "$214.50 on food in November") and the monthly totals, so answers read naturally, follow-ups work, and Claude writes the monthly check-in.
- **Explain with Claude (per answer):** with Private mode off, an answer has a button that sends just that one result for a fuller explanation. It is not offered with Private mode on, because a result holds amounts and dates.
- **Never sent, in any mode:** account numbers, the transaction notes field, the full transaction history.
- **What was sent:** a screen listing every request made to Claude, in every mode. The one exception is `npm run check`, which sends a single made-up store name to test the sign-in.

### AI guardrails

- All AI calls go through `src/ai/`. Requests are built from an allowlist of fields and anything else is rejected. With Private mode off, a second, larger allowlist adds query results and monthly totals.
- Claude runs through the Claude Agent SDK on the student's Claude Code sign-in. Every built-in tool is off, each call is one turn, the working folder is an empty temporary folder, and the answer is JSON checked with Zod before anything runs.
- Claude can only name a function from the list; the server validates the name and arguments. It never writes SQL or touches the database.
- Every number shown comes from local code.
- No investment advice or product recommendations.
- If Claude Code isn't signed in or there's no internet, AI features grey out and the rest works.
- Students should check the model-training choice in their Claude privacy settings.
- Anthropic's terms require API-key sign-in for apps offered to other people. Each student running their own copy fits the class project; a product would switch the AI module to an API key.
- **Codex (day-6 extra, first thing to drop):** a Codex adapter behind the same interface, run from an empty temporary folder because Codex can read files. Without it, Codex-only users get greyed-out AI features.

## Privacy and security requirements

- **Localhost only:** the server binds to 127.0.0.1, never 0.0.0.0.
- **Host header check:** reject requests whose Host isn't `127.0.0.1:<port>` or `localhost:<port>` (blocks DNS rebinding).
- **One way out:** the only outbound connection is the AI module. All scripts, styles, fonts and chart files are served from `public/`; a Content-Security-Policy allows only the app itself. A test fails if any other code calls an outside host.
- **Allowlisted requests:** a test feeds the AI module a transaction and fails if an amount, date, balance, account name or note appears in a Private-mode request.
- **No credentials in the app:** Claude Code handles sign-in; the app never sees or stores it.
- **One local data file:** `data/spendsafe.db`, git-ignored.
- **The student owns the data:** backup and restore to a file they choose, the What was sent log, and a "delete all my data" button.

## Not in scope

Bank linking or feeds; importing bank export files; cloud sync, online accounts, a mobile app; investment, crypto or credit-score tracking; receipt or screenshot scanning; several users on one server; semester view, app lock, encryption at rest (see Later features (backlog)).

**Failure even if it technically works:** logging takes more effort than a spreadsheet; the app nags or shames; the AI states a number the code didn't calculate; an amount, date, balance or account detail reaches Claude while Private mode is on, or Private mode turns off without the student choosing it.

## Later features (backlog)

None of these is built yet.

### Next

1. **Credit card coach (not built yet).** Tracks the statement balance, due date and utilization percentage; reminds the student to pay in full; shows what carrying the balance would cost in interest. Uses the card statements; credit limit and APR become optional fields the student enters, never guessed. Plain words, no shaming, no product advice.
2. **Savings goals (not built yet).** A target plus a date becomes an amount per paycheck, with a starter emergency-fund goal. Replaces the single keep-aside amount in safe to spend; the existing keep-aside amount is moved into a goal so nobody's number changes. Paychecks are counted from the existing income schedules.

### Later

3. **Bills calendar (not built yet).** Month view of due dates, with in-app and desktop notifications while the app is running (browser Notification API only, nothing online).
4. **Subscription finder (not built yet).** Spots repeating charges and shows their monthly total. Works on manual entries plus repeating bills, since bank import was cut.
5. **Paycheck estimator (not built yet).** Hours times hourly rate for campus jobs; can feed an income source's typical amount.
6. **Student loans (not built yet).** Each loan with its type and the rate the student enters; estimates the payment after graduation and explains in-school interest. Plain-language explanation, no advice.
7. **Roommate splits (not built yet).** Splits a shared charge and tracks who owes whom.
8. **Reports (not built yet).** Spending by category month over month, income vs spending, CSV export. Charts are served from `public/vendor/`, nothing from a CDN.

### Cut from the first version, still to come

All not built yet.

- **Bank CSV import:** Chase checking and Chase card first, column mapping, duplicate flags, card payments marked as transfers.
- **Semester view:** spreads lump sums like an aid refund.
- **App lock:** optional passphrase plus auto-lock.
- **Encryption at rest:** SQLCipher or Node crypto on the data file; check what works with `node:sqlite` first.
- **Monthly check-in and Explain this:** the stretch goals above that were never built.

### Later AI features

Not built yet. Each one sends Claude more, so each sits behind Private mode being off and goes through the allowlist and the What was sent log.

- The transactions behind an answer, with a row cap.
- A multi-step assistant that proposes budget changes the student approves or undoes.
- A fully offline mode using Ollama on localhost.
- An API-key mode, for if Spendsafe is ever offered to other people.

## Repo layout

- `spec.md` (this file), `AGENTS.md` ("Build Spendsafe" steps and dev rules), `CLAUDE.md` (imports `AGENTS.md`)
- `config/categories.json`, `config/ask-functions.json`: shared lists
- `src/`: server and logic modules (see the implementation plan)
- `public/`: plain HTML, CSS and JavaScript, no build step
- `test/*.test.mjs`: `npm test` must end with `fail 0`
- `data/` (real data, git-ignored), `data-demo/demo-semester.json` (made-up semester)
- `scripts/`: demo generator, prototypes
- `start.cmd`: launches the app and opens the browser
