# 0062 · Share adjustable project variables

**Status** Open

**Dependencies** [0009](0009-python-client.md), [0018](0018-compiled-numeric-slots.md), [0052](0052-import-saved-block.md), [0056](0056-webassembly-export.md), and [0061](0061-disable-block.md).

## Description

Tuning a value shared by several blocks currently requires separate overrides. [Model authoring](../docs/design.md#authoring-a-model)

## Goal

Declare one named scalar in a project, bind it explicitly to block parameters, and adjust it in the draft and during a paused run.

## Proposed approach

Add optional project declarations and explicit per-placement parameter references to the saved model. Use the executable feature gate from [0061](0061-disable-block.md) for both. A parameter uses its numeric setting or one named source. Sharing a parameter name alone has no effect. Edit the project list and attach or clear a source from the browser or Python. Use exact names and finite values. Report missing references and refuse deletion while used. For saved definition import, require matching referenced declarations in the destination and report missing or conflicting values.

At compile time resolve consumers and effective values. Keep a mapping from each project variable to the affected slots and reuse the numeric stepping plan. Generated constants would prevent runtime tuning. A paused edit validates all proposed consumer values together, refreshes the live observation and commits the change atomically. Preserve accepted trace rows. A global is read-only in a run when a consumer's parameter is fixed by the compiled plan. Direct edits of a bound consumer identify its source. Restart uses the current runtime values. Export resolves the saved values through the same compiler.

## Acceptance criteria

- [ ] Bind two Gain placements to a variable with punctuation in its name. Edit it at pause through the browser and Python. Both live values change at the same boundary and the accepted row stays intact. Continue and Restart. Check a literal Gain remains independent, and a bound child in a reused definition resolves correctly in both occurrences.
- [ ] Share one variable across both limits of a Saturation. Update it from 1 to 2 and observe both limits become 2 atomically. On a separate fixture with a literal upper limit of 1, reject the same update of a bound lower limit and keep all consumers at their old values. Verify compile-only consumers, invalid names or references, Save/Open, imported references, and matching results from native and Wasm exports of the saved model.
- [ ] Open a legacy diagram and save it without adding a variable. It stays version 1. A reader from 0061 rejects the saved bound model before evaluating the original numeric settings.
