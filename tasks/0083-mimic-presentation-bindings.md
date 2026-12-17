# 0083 · Bind Mimic presentation to recorded and live values

**Status** Open

**Dependencies** [0081](0081-mimic-workspace.md) and [0082](0082-mimic-equipment.md).

## Description

Status, alarm and process movement can be specific to the authored screen. Authors need controlled ways to change a label, paint, position or visibility using model data.

## Goal

Configure the same declarative presentation bindings through the editor and Python. Render them consistently with Live or Playback observations in the editor and observer.

## Proposed approach

Add a typed set of bounded bindings owned by an item. Reuse the exact source picker and the shared readback. [Saved operator panel behavior](../docs/design.md#simulation-server-and-clients) Support threshold or range choices for color, text and visibility, numeric text formatting with bounded precision and an optional fixed unit, and one clamped affine mapping per horizontal or vertical position offset. Use ordered finite thresholds, document equality at a boundary and give every rule an explicit default. Validate the supported properties by item kind and limit the number and size of rules and formatted outputs. Let the inspector preview the default and trial readings without requiring a simulation run. A binding selects only the documented presentation values through these typed operators.

Apply values through typed renderer properties. Restrict color to the project's approved literal palette or a documented hexadecimal form. Render labels as text nodes. Calculate positions from the authored placement plus bounded offsets and keep item edit handles tied to the base placement. Store authored geometry independently of runtime offsets. When the source is unbound, unavailable or stale, render the explicit fallback and a visible status where needed. A draft can choose a preview value. Reuse an exact source reading across every bound property in the same frame.

## Acceptance criteria

- [ ] Bind one placed label or equipment item to change color, text, visibility and position at distinct known input values. Test exact equality to a threshold, negative and outlying inputs, type-invalid properties, overlapping ranges, duplicate rules and the unavailable fallback. Repeat an accepted reading in the editor and observer and compare their visible cue and coordinates.
- [ ] Edit a rule using the real mouse and keyboard, undo it, then save through the browser, resave through Python and reopen. Verify the authored placement and rule definitions retain their values despite Playback movement. Check selection of the item in draft while its runtime visibility rule would hide it.
- [ ] Enter strings that resemble markup, style functions, commands and URLs. They either remain visible as text where text is allowed or fail typed validation. No new requests, model writes or extra DOM elements result. Switching frames selects all bound output from the same observation.
