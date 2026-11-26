# Working on rt-sym

## Workspace

Use a separate Git worktree for every new session. Reuse the worktree already attached to the session when one exists. Otherwise, create and attach a worktree before editing files. Run subsequent commands and make changes in that worktree.

## Repository records

Write all repository documentation and project records in English, including design notes, task files, commit messages, and pull request text.

Start with the [product design](docs/design.md) and the [pilot experiment](docs/pilot.md). Keep agreed behavior, implementation proposals, and open questions distinct. When a decision changes, update the relevant design passage and any affected task.

Track work in [tasks/](tasks/README.md), with one Markdown file per task. Follow the naming and status conventions there. For work covered by an existing task, update that file as its status or acceptance criteria change.

## Verification

For documentation changes, resolve relative links from each changed file and run `git diff --cached --check` on the staged changes. When documenting a numerical result, check it against the equations and initial conditions in the example.

When implementation lands, record its runnable build and test commands here. The [pilot checks](docs/pilot.md#pilot-checks) describe the behavior future editor and Python tests should exercise.
