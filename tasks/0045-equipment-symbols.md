# 0045 · Show equipment symbols and tags on diagram blocks

**Status** Open

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0024](0024-copy-paste-blocks.md), [0042](0042-compact-diagram.md), and [0043](0043-find-diagram-instances.md).

## Description

Compact generic symbols cannot tell a pump from a gate valve or identify a particular piece of equipment. [Reusable definitions and instances](../docs/design.md#authoring-a-model)

## Goal

Show familiar equipment symbols and short tags on existing blocks and subsystems while retaining their full names.

## Proposed approach

Choose **Default**, **Pump**, or **Gate valve** in the draft inspector for all uses of a definition. Set an optional tag such as `P-101` or `XV-12` on a placed instance. Inner tags follow their shared graph. Per-occurrence overrides would require another hierarchy of edits. Give independently tagged equipment its own placement.

Save optional version-1 `appearance.symbol` on definitions and `appearance.tag` on instances. Allow fixed symbols and trimmed single-line tags up to 24 characters. Ignore invalid appearance on Open. Use Compact's existing label space, zoom threshold and visibility toggle. Keep names and tags in the inspector and on hover and focus. Find by tag lists all matching instance paths, including duplicate tags.

A paste inherits the shared symbol and clears tags on copied placements. Tags inside a referenced subsystem stay with that shared graph. Grouping carries tags with moved blocks. Record symbol and tag edits as layout-independent, visual-only Undo actions. Save both through the existing Python JSON round trip. Use built-in artwork and preserve executable IDs, wiring, traces and native behavior. Live status is a separate feature.

## Acceptance criteria

- [ ] In Chrome, use 12 separate Sine → Gain pairs as pump → valve symbols with distinct tags. Set each shared symbol once. Check Compact at 100% and below its label threshold in draft and run, with keyboard inspection and exact Find jumps at desktop and narrow widths. Duplicate a tag and verify both links. Check unchanged card positions and attached wires.
- [ ] Check the shared inner tag through two subsystem occurrences, paste, grouping and Undo/Redo. Round-trip Save JSON through Python and reopen with both layouts intact. An old file and invalid appearance values open with defaults. Compare accepted traces and standalone outputs with and without appearance, and verify visual edits preserve the retained Scope.
