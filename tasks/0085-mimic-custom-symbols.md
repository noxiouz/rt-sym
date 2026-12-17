# 0085 · Import a restricted SVG symbol into the Mimic

**Status** Open

**Dependencies** [0081](0081-mimic-workspace.md), [0082](0082-mimic-equipment.md), and [0083](0083-mimic-presentation-bindings.md).

## Description

A project can have its own instrument and equipment shapes. Saved examples opened by other users need a small, predictable rendering format for custom symbols.

## Goal

Import, place and reuse static SVG geometry through the editor and Python, with the same visual and binding behavior as built-in symbols.

## Proposed approach

Import a single SVG file with a finite positive `viewBox`. Convert an explicit subset of geometry into validated item data before adding it to the saved symbol library. Allow paths, lines, polylines, polygons, rectangles, circles and ellipses with bounded coordinates, path commands, stroke widths and literal colors. Define a limited inheritance rule for `currentColor`, so one placed instance can use a saved or bound paint. Keep the same artboard bounds, placement fields and read-only renderer as the built-in symbols. Reuse a symbol ID across placed items. Set concrete limits on XML and normalized bytes, node count, path length and symbol count within the envelope from 0081.

Validate the XML and reject active or unsupported features, including document types, processing instructions other than the XML declaration, foreign namespaces, scripts, event attributes, style rules, references, external images or fonts, links and animation. Use an allowlist for elements, attributes and parsed values. Render the saved normalized geometry by constructing SVG elements and attributes through the renderer. Run the same geometry validation during model Open and remote observer attachment. The preview uses the renderer and normalized data. Keeping only validated geometry in the saved file avoids having to retain or insert imported markup. SVG import and Python helpers should agree on accepted inputs and persistence. Keep unsupported files out of the model with actionable validation messages. [Equipment symbols](../docs/graphical-editor.md#equipment-symbols-and-tags)

## Acceptance criteria

- [ ] Import a multi-shape equipment symbol, place two instances with independent sizes and colors, and bind one instance's paint to a signal. Verify its outline, relative proportions and colors in draft, Live and Playback at two viewport sizes. Remove and undo a library or placement edit while maintaining references.
- [ ] Import the same accepted file through Python and the browser, resave both and compare normalized geometry, symbol IDs and placements. Test invalid coordinate, viewBox, path, depth, element count and payload limits and verify no partial library update.
- [ ] Load test assets containing active SVG features, unknown attributes, foreign namespaces and external references through import and a crafted saved model. Observe explicit rejection or the defined unavailable symbol placeholder, with no extra requests or executed content in editor preview, editor run or standalone observer.
