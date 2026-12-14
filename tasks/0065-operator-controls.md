# 0065 · Adjust a running model from the operator panel

**Status** Open

**Dependencies** [0007](0007-run-lifecycle.md), [0062](0062-project-variables.md), [0063](0063-subsystem-parameters.md), and [0064](0064-operator-panel.md).

## Description

An operator wants to adjust a command or gain while watching the model respond on the same panel.

## Goal

Add an adjustable knob and a two-position switch to the saved panel. A browser run owner can apply their settings at accepted boundaries while the run continues.

## Proposed approach

Bind each control to one qualified runtime-adjustable parameter, exposed subsystem parameter or project variable. Author the label and finite knob limits and increment or the switch’s two finite values. Use the same identity and invalidation rules as instrument bindings. Disallow binding structural parameters or targets with read-only effective values.

Use the server’s run lock between accepted steps to validate and apply one absolute setting atomically. Interrupting the batch with Pause can discard its remaining step budget. Keep the existing paused parameter endpoint and make boundary updates a distinct owner operation. Commit knob gestures at release or keyboard confirmation.

Give the owner effective setting readback and idempotent receipts keyed by run, generation and request ID, with the resulting revision, accepted index, time and value. Require an expected settings revision for writes. An expired or superseded request cannot be applied as new. On a lost reply, reconcile from the receipt or read back the current setting without claiming the lost write succeeded. Leave past accepted samples intact. Observer links and browsers attached to Python-owned runs show the panel controls read-only. [Running an experiment](../docs/design.md#running-an-experiment)

## Acceptance criteria

- [ ] Provide a runnable example with a switch setting a command to 0 or 2 and a knob changing gain from 1 to 3. At the following accepted samples observe output 0 → 2 → 6 with a lamp turning on at 3 and a gauge displaying the same result. Verify keyboard interaction and Save/Open.
- [ ] During an active batch verify the acknowledged boundary, preserved budget and earlier rows, and the first new row using the changed setting. Check paused updates separately. Lose a reply to a gain edit with zero input. Recover the setting and receipt despite the unchanged signal. Retry after a newer setting and after Restart. No duplicate or stale change is applied.
- [ ] In the same panel exercise a shared project variable and a scoped subsystem parameter with an unaffected sibling override. Reject a disallowed value or stale binding without partial changes. Observer and Python-owned browser views cannot mutate the model.
