# 0085 · Import a restricted SVG symbol into the Mimic

**Status** Done

**Dependencies** [0081](0081-mimic-workspace.md), [0082](0082-mimic-equipment.md), [0083](0083-mimic-presentation-bindings.md), and [0084](0084-mimic-operator-controls.md).

## Description

A Mimic author can use project-specific instrument and equipment artwork. Saved scenes need a predictable format that keeps imported SVG within static drawing and supports repeated placements.

## Goal

Import and manage a reusable static symbol library in the editor and from Python. Place one symbol at different sizes and colors and use the existing Live and Playback presentation bindings.

## Proposed approach

### Restricted SVG import

Accept a UTF-8 SVG file of at most 32 KiB, including an optional initial UTF-8 BOM. Decode strictly. Use inert browser XML parsing and the Python standard-library XML parser after a bounded lexical check. Allow an optional ordinary XML 1.0 declaration at the beginning with UTF-8 encoding if declared, comments, and XML whitespace. In the lexical check, skip comments and reject any other declaration opener, any entity reference and any processing instruction after the initial XML declaration before handing the markup to a parser. Never mount, fetch, preview or serialize the parsed node tree. Use it only to read and validate scalar fields. Reject malformed XML in both clients.

Require one root `svg` with a four-number `viewBox`. Accept the standard SVG default namespace on the root or a wholly namespace-free drawing. Reject prefixes and further namespace declarations, including unused foreign namespaces or attributes. Bound coordinates and viewBox values to ±16,384. The viewBox widths are between 0.001 and 16,384. Optional root `width` and `height` can use positive unitless or pixel values and are discarded after validation. Support untransformed `g` groups and these leaf elements.

| Element | Geometry |
| --- | --- |
| `path` | A path beginning with a move, with bounded SVG commands `M L H V C S Q T A Z` or their relative lowercase forms. |
| `line` | Two endpoints. |
| `polyline`, `polygon` | Ordered point pairs, with at least two for a line and three for a polygon. |
| `rect` | A position and positive dimensions, with optional nonnegative corner radii. |
| `circle`, `ellipse` | A center and positive radius or radii. |

Parse finite ASCII SVG decimals with conventional sign, optional leading or trailing decimal point and exponent. Normalize tokens to the existing Mimic decimal string grammar without serializing floating-point values. Paths accept whitespace and conventional comma separators and permit a leading sign to separate adjacent operands. Validate command arity and expand repeated operand groups, including the lines implied after a move. Arc radii are nonnegative, with separate flags `0` or `1`. Cap paths at 128 normalized commands each and polygons or polylines at 128 points. Reject malformed lists, implicit packed arc flags and repeated commas. Bound the original tree to 128 elements, six levels below the root and at most 64 drawable leaves. Require at least one drawable leaf.

Allow inherited `fill`, `stroke`, `stroke-width` and `fill-rule` on the root, groups and leaves. Paints are three- or six-digit hexadecimal colors, `none`, or `currentColor`. Normalize short hex to six digits. Use SVG defaults of black fill, no stroke, width one and nonzero fill rule. Stroke width is 0–64. Fill rules are `nonzero` and `evenodd`. Flatten the groups back to front by resolving only these inherited presentation fields. Disallow other attributes and elements, including style rules, transforms, IDs, references, links, images, fonts, text, filters, event handlers and animation. Report the first unsupported feature or invalid coordinate clearly. Include a small usable import sample in the workflow guide.

### Saved library and placement

Add an optional ordered `symbols` library to the version-1 Mimic scene. Each entry has a unique stable ID, display name, normalized viewBox and a typed list of leaf shapes. Keep explicit effective paint and geometry fields. Store decimal strings and the normalized command and point data, never imported XML or browser nodes. Allow at most 32 symbols and at most 32 KiB of compact normalized UTF-8 JSON per symbol, within the existing 256 KiB scene limit. Enforce an expanded rendering limit across all placements of 4,096 drawable leaves and 16,384 path commands or point entries. Count each placement, including duplicates and hidden items. Validate the same schema, references, paint and numeric limits on saved-file Open and on remote model attachment. A malformed or dangling symbol scene is rejected on Open and shown as unavailable in an observer with the rest of the run still usable.

Add an artboard item kind `symbol`, with the existing stable item ID, name, integer box and layer order plus `symbol_id` and a literal six-digit `tint`. Reuse one library definition across placements. Draw normalized geometry with SVG elements and fixed attribute names created through the DOM API. Build `d` and point attributes from validated tokens. Keep the viewBox's original origin and use centered aspect-ratio fitting within the item box. The instance's tint supplies `currentColor` for its own fill or stroke. Fixed colors keep their authored values. Make the tint available to the existing `color` binding. Reuse existing position and visibility bindings, with authoring handles on the base box. The symbol adds artwork alone and uses the same layer and hit-test behavior as other Mimic items, including when it covers an existing control.

Use the shared [Mimic renderer](../src/bin/server/mimic/view.js) for preview, editor runs and standalone observers. Build nodes only from the normalized schema before applying placement and binding state. Neither browser nor Python changes executable model features or submits SVG to execution. Keep the [native companion](../src/bin/rt-sym-observe-native.rs)'s existing Mimic validator dependency chain available when adding browser assets. Native hosts continue to use their current observation UI. [Equipment symbols](../docs/graphical-editor.md#equipment-symbols-and-tags)

### Authoring and Python

Add a **Symbols** section to the Mimic palette with **Import SVG**, a selectable library and a preview of the selected symbol, plus **Place symbol** and **Remove symbol**. Derive the default display name from the chosen file name and use a stable unique ID. Preview a successfully imported definition with the same normalized renderer used for placements. Import adds one library entry and is one Undo operation. Placement, resizing, tint changes and deletion use the existing artboard and Undo paths. Refuse removing a symbol while instances reference it and show their count. After removing the placements, the author can remove and Undo the unused library entry. Preserve other placements and the diagram when editing a library or placing its artwork. Fence a delayed file read by current document and authoring context. A failed, canceled or over-limit import leaves the previous scene and Undo history intact.

Provide `Diagram.import_mimic_svg(svg, *, symbol_id, name)` for an existing artboard, accepting UTF-8 bytes or Unicode text. Validate and append one symbol through the same limits and reject a duplicate ID without replacement. Python authors can append placements and remove unused entries through detached `Diagram.mimic` and `set_mimic`. Document the accepted XML and shape subset, numeric grammar, inheritance, and the exact size and rendering limits. Browser and Python use the same normalized geometry so either can resave the file.

## Acceptance criteria

- [x] In real Chrome at desktop and 320 CSS px, import a multi-shape equipment SVG with a nonzero or negative viewBox origin, grouped curves and mixed fixed and `currentColor` paint. Preview, place and reuse it in two differently sized nonmatching boxes, retaining its proportions and origin. For a viewBox of (−20, −10, 100, 50), assert centered artwork areas of 100 × 50 and 50 × 25 units in 100 × 100 and 50 × 100 item boxes. Bind a tint to an exact output and compare draft, Live and Playback colors in owner and observer. Test move, resize, placement deletion, attempted removal while in use and Undo of both placement and unused library removal. Check that covering a Mimic command with placed artwork cannot activate it.
- [x] Import the same file with public Python, compare the normalized symbols and placements after browser and Python Save/Open, and verify exact decimal strings and inherited versus overridden paint. Use a shared coverage corpus for supported geometry and path commands, separator and numeric forms, invalid dimensions, radius, stroke, path command and viewBox errors. Exercise malformed and non-UTF-8 input and both sides of the file, library, element, depth, path, point, normalized byte and expanded placement limits. One reused library entry cannot circumvent the rendering cap. Check atomic rejection, duplicate IDs, structural history and stale imports across document replacement.
- [x] Exercise forbidden active or unsupported SVG features, including declarations, entity syntax, script or event content, links, foreign namespaces, reference paints and unknown attributes. Try both file import and a crafted saved-model structure. Verify the preview, owner run and standalone observer make no extra external requests and create only validated safe drawing elements. Invalid saved scenes leave their prior draft or independent trace available. Verify existing static and built-in Mimic scenes and the native companion's HTTP asset chain.

## Verification

Chrome at 1,280 and 320 CSS px imported, reused, tinted and resized the same valve artwork while preserving its negative viewBox origin and the two reference fit areas. Live and Playback shared the intended tints with the observer. Layering the symbol above a command prevented activation. Library removal, Undo, stale import and invalid saved-scene checks preserved the relevant prior state.

Chrome and Python agreed on 720 XML sources, including 355 valid imports, and checks covered 1,822 saved cases and 45 budget boundaries. A scene of 256 repeated placements reached the 4,096-leaf and 16,384-command or point limits and kept its colors correct over eight frame transitions. Unsupported input produced no external loads in the tested views. The native companion's module chain and C host observation also passed.

The focused Node and Python checks and both real Chrome workflows passed on independent rerun. Independent review approved the frozen implementation. The locked build, 260 Rust tests including native C and WebAssembly, 147 Node tests, 85 Python tests, benchmark validation and nine matched CPU and Metal comparisons passed.
