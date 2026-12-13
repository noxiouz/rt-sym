# 0051 · Use the block library from Python

**Status** Done

**Dependencies** [0009](0009-python-client.md), [0015](0015-block-library-panel.md), [0034](0034-mux-demux-vector-wires.md), and [0047](0047-library-sections.md).

## Description

Python can reuse any definition already in a loaded diagram. To build from a starter today, callers supply its operation, declarations and defaults. [Current Python authoring](../docs/python-client.md#reuse-a-saved-definition)

## Goal

Discover, inspect and place the same starters and reusable document definitions in Python and the browser. [Starter declarations](../docs/design.md#starter-block-declarations)

## Proposed approach

Keep one ordered JSON catalog in the Python package and explicitly include it in the wheel. Python reads it offline with the standard library. The server embeds the same file as a static editor asset. Separate tables would let defaults drift. Use the catalog for browser labels, count controls, ordinary placement and insertion on a branch. Keep icons and authoring forms in the editor.

Expose detached declarations by section, kind and exact ID. Apply the editor's section normalization without editing the document. Include unused definitions and empty standard sections. A starter creates a new named version-1 definition with optional changes to declared parameter and state defaults. Reject duplicate names and invalid options before insertion. `Graph.add_instance` reuses a definition with optional instance overrides. Scope count and Mux/Demux width default to 2 and accept integers from 1 through 1,000. Generate numbered ports in numerical order. Keep low-level builders and existing equation, Transfer Function and Sampled Signal builders and forms.

Illustrative API

```python
d = Diagram.load("examples/dc_motor.json")
d.library.entries(section="Basic")
d.library.get("definition", "Speed control")
d.add_starter("meter_gain", "gain", parameters={"gain": 2})
d.root.add_instance("meter", "meter_gain", parameters={"gain": 3})
```

## Acceptance criteria

- [x] From a wheel installed outside the checkout, list sections and starters offline and verify detached declarations. Compare the installed and served catalog and every default browser placement. Compare Scope, Mux and Demux at sizes 1, 12 and 1,000, including ordered ports. Invalid sizes, options and duplicate definition names leave the model unchanged.
- [x] Reuse `Speed control` from the saved motor with its original inputs. At RK4 index 384 both outputs are within 1e−12 A of 0.3623003697046538 A. Round-trip definitions and sections through Chrome, including punctuation and a starter/document ID collision. Verify separate defaults and overrides, and unchanged low-level builders and browser authoring. [Motor reference](../docs/dc-motor.md#headless-verification)

## Verification

- The isolated Python 3.9 wheel worked offline and contained the same catalog bytes served to Chrome. All 15 browser defaults and all 3,000 configurable declarations matched the previous editor declarations. Chrome checked ordered ports at sizes 1, 12 and 1,000 and one-lane branch insertion. Invalid options left the draft unchanged. [Python library workflow](../docs/python-client.md#browse-the-block-library)
- Chrome round trips preserved exact IDs, custom sections, and the distinction between definition defaults and instance overrides. Both motor speed controllers matched for all 385 RK4 samples and produced 0.3623003697046538 A at index 384. The locked build, formatting, strict Clippy, 78 JavaScript, 145 Rust, 43 Python and three benchmark validation tests passed.
