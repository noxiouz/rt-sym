# 0051 · Use the block library from Python

**Status** Open

**Dependencies** [0009](0009-python-client.md), [0015](0015-block-library-panel.md), [0034](0034-mux-demux-vector-wires.md), and [0047](0047-library-sections.md).

## Description

Python can reuse any definition already in a loaded diagram. To build from a starter today, callers supply its operation, declarations and defaults. [Current Python authoring](../docs/python-client.md#reuse-a-saved-definition)

## Goal

Discover, inspect and place the same starters and reusable document definitions in Python and the browser. [Starter declarations](../docs/design.md#starter-block-declarations)

## Proposed approach

Store starter definitions, labels, sections and count options in one JSON catalog packaged with Python and embedded in the editor server. Maintaining separate tables could make identical selections produce different models. Load the packaged resource offline in Python. The editor uses the same catalog and combines it with the current document's reusable definitions and section assignments.

Expose detached library entries by section and exact ID, with separate starter and definition kinds. A starter can create a named document definition with its own defaults. Placing a document definition reuses its ID, with optional instance overrides. Keep the current low-level builders. Scope channel count and Mux/Demux width use the same defaults and bounds as the editor. Equation, Transfer Function and Sampled Signal authoring retain their builders and forms.

Illustrative API

```python
d = Diagram.load("examples/dc_motor.json")
d.library.entries(section="Basic")
d.library.get("definition", "Speed control")
d.add_starter("meter_gain", "gain", parameters={"gain": 2})
d.root.add_instance("meter", "meter_gain", parameters={"gain": 3})
```

## Acceptance criteria

- [ ] From an installed Python wheel outside the checkout, list starters offline, inspect detached declarations and build definitions. Compare the installed and served catalog, all default browser placements, and nondefault Scope and vector sizes. Invalid sizes leave the model unchanged.
- [ ] Inspect and reuse `Speed control` from the saved motor with its original inputs. Match its original accepted output through a headless run. Round-trip definitions and sections through Chrome, including punctuation and a starter/document ID collision. Verify separate defaults and overrides and unchanged low-level API behavior. [Motor reference](../docs/dc-motor.md#headless-verification)
