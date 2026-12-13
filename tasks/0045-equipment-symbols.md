# 0045 · Show equipment symbols and tags on diagram blocks

**Status** Done

**Dependencies** [0021](0021-save-diagram-layout.md), [0022](0022-draft-undo-redo.md), [0024](0024-copy-paste-blocks.md), [0042](0042-compact-diagram.md), and [0043](0043-find-diagram-instances.md).

## Description

Compact generic symbols cannot tell a pump from a gate valve or identify a particular piece of equipment. [Reusable definitions and instances](../docs/design.md#authoring-a-model)

## Goal

Show familiar equipment symbols and short tags on existing blocks and subsystems while retaining their full names.

## Proposed approach

Choose **Default**, **Pump**, or **Gate valve** in the draft inspector for all uses of a definition. Set an optional tag such as `P-101` or `XV-12` on a placed instance. Inner tags follow their shared graph. Per-occurrence overrides would require another hierarchy of edits. Give independently tagged equipment its own placement.

Save optional version-1 `appearance.symbol` on definitions and `appearance.tag` on instances. Allow fixed symbols and trimmed single-line tags up to 24 characters. Ignore invalid appearance on Open. With labels enabled at 75% zoom or higher, Compact shows the tag in its label slot or the existing name if untagged. Otherwise show the icon alone. Keep names and tags in the inspector and on hover and focus. Find by tag lists all matching instance paths, including duplicate tags.

A paste inherits the shared symbol and clears tags on copied placements. Tags inside a referenced subsystem stay with that shared graph. Grouping carries tags with moved blocks. Record symbol and tag edits as layout-independent, visual-only Undo actions. Save both through the existing Python JSON round trip. Use built-in artwork and preserve executable IDs, wiring, traces and native behavior. Live status is a separate feature.

## Acceptance criteria

- [x] In Chrome, use 12 Sine → Gain pairs reusing one Sine and one Gain document definition. Set each shared symbol once. Check tags, untagged names, the zoom threshold and the label toggle in draft and run, with keyboard inspection and Find at desktop and narrow widths. Duplicate a tag and verify both links. Check unchanged positions and wires.
- [x] Check shared inner tags, paste, grouping, Undo/Redo, Python round trip with both layouts, and invalid metadata. Verify symbol and tag survive ordinary equation, Transfer Function and Sampled Signal edits. Compare traces and standalone outputs with and without appearance. Visual-only edits preserve the retained Scope. Executable edits keep existing invalidation.

## Verification

- Chrome checks on 12 Sine → Gain pairs at desktop and 390 CSS px verified shared symbols, labels at the zoom threshold, exact duplicate-tag links and keyboard identity. Geometry and wire attachments stayed fixed. The inspector accepted 24 Unicode characters and rejected 25.
- Shared inner tags, grouping, paste and visual Undo/Redo behaved as specified. Python preserved appearance and both layouts. Open ignored invalid recognized metadata, and equation, Transfer Function and Sampled Signal edits preserved existing appearance.
- Appearance left 501 timestamps and 24 signals per sample identical in before/after comparisons for each solver through HTTP and a native C host. Visual edits and their Undo/Redo preserved the motor Scope baseline, all 3,073 samples and the signal pin. An executable parameter edit invalidated the retained Scope. The locked build, formatting, strict Clippy, 65 JavaScript, 145 Rust, 39 Python and three benchmark validation tests passed. [Equipment workflow](../docs/graphical-editor.md#equipment-symbols-and-tags)
