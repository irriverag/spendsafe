### Goal
Create a new feature in a separate conversation, test-first, and prepare it for review.

### Before you start
Read [spec.md](../../spec.md) and [docs/later-features.md](../../docs/later-features.md).

### Instructions

1.  **Plan the feature.** Provide a 2-3 line plan for a feature from the "Later features" list in [docs/later-features.md](../../docs/later-features.md). Explicitly state if it is high-risk (database, `src/money.mjs`, CSV import, `src/ai/`) or low-risk, and wait for the user's go.

2.  **Follow the process.** Once approved, follow the "How to work" section in [docs/later-features.md](../../docs/later-features.md): failing test, code, and `npm.cmd test` until it finishes with "fail 0". Then update [spec.md](../../spec.md), push the branch, and open a PR.

3.  **Run the reviewer.** In the PR, run the reviewer agent using the `review-pr.md` workflow and fix its findings before presenting the PR to the user.

    > [!IMPORTANT]
    > Do NOT merge the PR. The user reviews and merges.

4.  **Finish.** Present the final PR to the user and mark the step as done.
