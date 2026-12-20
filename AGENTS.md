# Working on rt-sym

## Workspace

Use a separate Git worktree for every new session. Reuse the worktree already attached to the session when one exists. Otherwise, create and attach a worktree before editing files. Run subsequent commands and make changes in that worktree.

## Repository records

Write all repository documentation and project records in English, including design notes, task files, commit messages, and pull request text. Use plain, factual language.

Land documentation and task updates directly on local `main` from the session worktree. Pull requests are optional for features, for example when reviewers need to compare a layout change. A reviewer can also review the local diff.

Start with the [product design](docs/design.md) and the [pilot experiment](docs/pilot.md). Keep agreed behavior, implementation proposals, and open questions distinct. When a decision changes, update the relevant design passage and any affected task.

Track work in [tasks/](tasks/README.md), with one Markdown file per task. Follow the naming and status conventions there. For work covered by an existing task, update that file as its status or acceptance criteria change.

## Working from a ticket

The primary agent acts as team lead. Choose a ticket whose prerequisites are met, coordinate the handoffs, and keep the task record and final checks together.

1. Delegate the technical approach for a new or materially revised ticket to the [architect](.codex/agents/architect.toml). The architect compares viable solutions and writes the proposed approach and technical acceptance checks in the ticket.
2. Use a [specialist](.codex/agents/specialist.toml) when a specific question needs domain evidence, such as a numerical reference value. The architect or reviewer uses that evidence in their decision.
3. Assign implementation to the [coder](.codex/agents/coder.toml). The coder works against the ticket and returns the changes and verification results.
4. Assign the resulting diff to a separate [reviewer](.codex/agents/reviewer.toml). The reviewer checks the acceptance criteria and reports findings. The lead marks the ticket done after the checks pass and the findings are addressed.

## Verification

Use `http://127.0.0.1:61575/editor` for local browser previews so browser permissions carry over between builds. Start the server with `cargo run --locked --bin rt-sym-server -- --listen 127.0.0.1:61575`. Reuse the running preview when it serves the current build. Restart only a preview you own with no active user run. If the port is occupied by another service, report the conflict before changing the browser address. Automated tests can still use isolated ephemeral ports.

For documentation changes, resolve relative links from each changed file and run `git diff --cached --check` on the staged changes. When documenting a numerical result, check it against the equations and initial conditions in the example.

Build the Rust library and server with `cargo build --locked` and run the Rust tests with `cargo test --locked`. Run the [Python client tests](docs/python-client.md#run-the-client-tests) against the built server. The [pilot checks](docs/pilot.md#pilot-checks) describe the behavior future editor and Python tests should exercise.

Verify observer changes in a real browser using the [browser observer check](docs/browser-observer.md#verify-in-a-browser).

Run the editor model tests with `node --test tests/editor_model.mjs` and verify browser changes with the [graphical editor workflow](docs/graphical-editor.md).

Run the standalone C host tests with `cargo test --locked --test standalone_export` on macOS or Linux. See the [native export workflow](docs/standalone-export.md) for toolchain requirements and the pilot host.

Run the [large-model benchmark](docs/large-model-performance.md#reproduce) against a locked release server. Its matched Metal comparison requires local GPU access on Apple Silicon macOS.
Run its validation tests with `python3 -m unittest discover -s tests -p test_large_model_benchmark.py`.
