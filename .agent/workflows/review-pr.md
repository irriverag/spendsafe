### Goal
Review a Pull Request for a new feature against the project's rules and specification.

### Before you start
Read [spec.md](../../spec.md) and `AGENTS.md` at the repo root.

### Instructions
Review this PR against [spec.md](../../spec.md) and `AGENTS.md`. List problems only; do not edit. Check that:
-   The tests cover the change.
-   Nothing in `data/` is touched.
-   Migrations keep existing data.
-   No Private-mode request can carry an amount, date, balance, account name or note.

> [!NOTE]
> Focus on identifying problems based on the rules. Do not attempt to fix them yourself.
