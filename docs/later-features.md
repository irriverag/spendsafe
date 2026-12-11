### Rules you must not break

-   `data/` holds my real financial data. Never open, print, copy, upload or commit anything in it, and never run a command that would. Tests use in-memory databases or the demo data only.
-   Use `npm.cmd`, never `npm`. Never change the execution policy.
-   The app's AI provider stays Claude. Do not add Gemini or any other cloud AI service or API keys. The only other provider allowed is Ollama on localhost (feature 16).
-   Don't loosen `src/ai/allowlist.mjs` or `src/ai/claude.mjs`. Any new AI feature adds its own allowlist entry, and its tests must prove nothing with a number in it reaches Claude while Private mode is on.
-   Money stays in integer cents; dates stay local YYYY-MM-DD strings (`src/dates.mjs`).
-   Nothing in `public/` may load from the internet. Copy any library into `public/vendor/`.
-   Database changes must migrate existing `data/spendsafe.db` without losing anything. Test every migration on a database built from the demo data, never on real data.
-   The demo values in `AGENTS.md` (safe to spend $1,445.22 on 2026-12-14, unbilled card $106.31) must keep passing. If a feature changes them on purpose, ask me first.

### How to work

-   One feature per branch off main, and one conversation per feature. Don't carry a feature's context into the next one.
-   Before building, provide a 2-3 line plan and wait for my go. After that, work without stopping for each step: failing test first, then the code, then `npm.cmd test` until it ends with "fail 0".
-   Add the feature to `spec.md` in the same branch, push it, and open a PR into main. Do not merge; I review and merge.
-   Then start a separate reviewer agent with the `review-pr.md` workflow. Fix what it finds, then tell me the PR is ready.
-   When you need to understand existing code, send a read-only subagent to answer the specific question.
-   Run two features in parallel only when approved and they touch different files. Never parallel: database changes, core logic (`src/money.mjs`, `src/api.mjs`), or the same table. Never more than two at once.
-   In each plan, mark the feature "high-risk" (database, `src/money.mjs`, CSV import, `src/ai/`) or "low-risk" so I can pick the model.
-   Ask me before installing a package, deleting files, or changing an existing rule.
-   Do not build an API-key sign-in mode.

### Later features, in order

1.  **Bank file import (CSV):** upload a bank's export file, map its columns once (remembered per bank), preview, then save, with duplicates flagged. Start with Chase checking and Chase credit card. Card payments show up in both files and must be marked as transfers, not counted twice. Card and account numbers in a file are dropped, keeping at most the last four digits. Ask for a sample export with the names and amounts changed; never ask for or read a real one.
2.  **Recurring items:** rent, phone and subscriptions added automatically on their date. Unpaid upcoming ones count as bills in safe-to-spend.
3.  **Credit card coach:** track statement balance, due date and utilization percentage. Remind to pay in full, and show what carrying the balance would cost in interest at the APR entered. Reuse the card statements already entered for safe-to-spend.
4.  **Savings goals:** a target and a date become an amount per paycheck. Include a starter emergency-fund goal. Planned savings replace the single keep-aside amount in the safe-to-spend formula; keep keep-aside working when there are no goals.
5.  **App lock:** an optional passphrase on open, with auto-lock after inactivity.
6.  **Encryption at rest:** encrypt `data/spendsafe.db` with a key derived from the app-lock passphrase. Propose SQLCipher or Node's built-in crypto, explain the trade-offs, and wait for my pick. Include a tested way to encrypt my existing file and a warning that a forgotten passphrase means lost data, so backups matter.
7.  **Monthly check-in:** a short recap of top categories, the change from last month and one suggestion, built from local templates. With Private mode off, Claude may reword it, using the existing check that drops any number the code didn't calculate.
8.  **Explain this:** click a term (APR, utilization, overdraft, subsidized loan) for a plain explanation from a local glossary, filled with my own numbers. Claude is asked only for a term missing from the glossary, and only the term is sent.
9.  **Bills calendar:** a month view of due dates, with in-app and Windows desktop notifications while the app is running.
10. **Subscription finder:** spot repeating charges and show their monthly total.
11. **Paycheck estimator:** hours x hourly rate gives expected pay for an hourly campus job, used as the expected amount of the next paycheck.
12. **Semester view:** spread lump sums, like an aid refund, across the months they have to cover.
13. **Reports:** spending by category, month over month, and income against spending, with CSV export. Draw charts with plain CSS or SVG, or a library copied into `public/vendor/`.
14. **Roommate splits:** split a shared charge and track who owes whom.
15. **Student loans:** record each loan with its type and the rate entered. Estimate the payment after graduation and explain interest that builds while in school.
16. **Offline mode:** the same AI module pointed at Ollama on localhost instead of Claude, chosen in Settings. Claude stays the default. Same allowlist, same tests.
17. **Detailed answers (Private mode off only):** Claude also gets the transactions behind an answer (store, date, amount), capped at 50 rows, so it can answer "what were my biggest food purchases?" Notes and account names are still never sent.
18. **Multi-step assistant (Private mode off only):** read-only access to transactions and budgets over several steps, proposing budget changes I approve or undo. Do this last, and only if I say so. It needs its own design first.
