# 0084 · Use live buttons and switches on the Mimic

**Status** Open

**Dependencies** [0065](0065-operator-controls.md), [0078](0078-model-time-playback.md), and [0082](0082-mimic-equipment.md).

## Description

A Mimic can show equipment and alarms. The run owner also needs deliberate on-screen controls for selected settings.

## Goal

Place labelled push buttons and two-position switches alongside process graphics and operate them from a confirmed Live owner session.

## Proposed approach

Reference an existing saved authorized switch capability by its stable operator-control ID. A Mimic button chooses one absolute position of that capability and a two-position switch exposes both. Reuse the established parameter/project-variable owner picker and control authoring form. The Mimic inspector can attach an existing capability or create one and its placement as a single draft edit. A Python helper uses the same saved capability and placement schema. Shared panel and Mimic controls attached to one capability both reflect the server's confirmed setting and readback. One deliberate pointer or keyboard activation produces one absolute command. Holding a key generates no repeat commands. Model-generated timed pulses and command bindings are outside this increment.

Use the existing [operator control API](../docs/http-api.md#saved-operator-controls), including its expected generation, revision, exact attempt receipt and server validation of saved positions. Keep credentials in the current editor session. Observer and Playback views show labelled read-only controls. Playback can display an associated recorded measurement, such as an opening output, while the actual control remains disabled and live setting readback stays hidden. Capture the capability identity and exact semantic assignment including owner and permitted positions at bind time. Deleting, retargeting or editing the positions detaches affected placements until explicitly reattached. Reject duplicate or ambiguous identities on read and prevent a reused ID from silently adopting different assignment data. Undo or redo restores the instrument and binding together. Keep pending and uncertain write status separate from the accepted measurement and allow the same existing retry. Binding-driven movement or visibility cannot actuate a control. Review deletion of a capability referenced by multiple items and preserve the unbound state until the user reattaches it.

## Acceptance criteria

- [ ] Author a station Enable switch and two absolute valve-position buttons in Chrome. Use the mouse and keyboard to submit actions in Live. A separate panel showing the same capabilities agrees with the confirmed value. On a paused run compare the confirmed setting, accepted measurement and next accepted sample. The batch continues when a command is accepted during execution.
- [ ] Test stale revision, freeze blocker, incompatible owner, out-of-grid or wrong-kind values, lost response and retry, and Restart while a write is in flight. Check that delayed responses and pending feedback cannot rewrite another generation or control.
- [ ] Switch to Playback and attach a standalone observer. Mouse, keyboard and programmatic activation through the rendered UI produce no write request. A request with an observer credential still receives the existing forbidden response. Round-trip the capability and exact placements in browser and Python. Delete and recreate an instrument with the same ID and changed assignment, alter position values, retarget an instrument and load duplicate IDs. Verify unavailable placements with no write on Save/Open. Undo restores the earlier valid instrument and assignment, and Redo detaches them again. Hold Enter or Space and verify one request for one deliberate activation.
