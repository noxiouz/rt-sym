# 0108 · Place hydraulic equipment with symbols and physical parameters

**Status** Done

**Dependencies** [0045](0045-equipment-symbols.md), [0046](0046-live-symbol-states.md), [0051](0051-python-block-library.md), [0073](0073-hydraulic-block-library.md), [0088](0088-tank-level-icons.md) and [0106](0106-narrow-inspector.md).

## Description

The [hydraulic equations](../docs/design.md#hydraulic-equation-templates) already work. In a blank diagram the library shows a pump, but placing it loses the symbol. In Compact several different blocks read “hydrauli…”. The inspector offers `r` without explaining its meaning or unit.

## Goal

Choose equipment by sight, see its defaults before placing it, then adjust a particular unit without opening its equation. Keep the equations editable and the same definitions usable from Python.

## Proposed approach

Use the four existing [catalog](../python/rt_sym/block_library.json) entries. In **Blocks → Hydraulics** give each starter one responsive button with a clear symbol, name and compact summary. Keep search, keyboard placement and reuse of document definitions. Distinguish starters from saved definitions in search. Show a saved definition's own symbol and avoid advertising starter defaults on it. Keep other sections compact.

| Starter | Definition `appearance.symbol` | Defaults to show |
| --- | --- | --- |
| Tank | `tank` | Surface area 1 m², initial level 0.5 m |
| Pump | `pump` | Shutoff head 3 m, resistance 1 s/m² |
| Adjustable valve | `gate_valve` | Resistance 2 s/m², forward flow only |
| Linear resistance | `hydraulic_resistance` | Resistance 2 s/m², bidirectional flow |

Read the numbers from the definition. Keep short labels, units and flow hints on the catalog entry. Seed only a reference such as `appearance.starter` alongside the symbol in new definitions. This lets browser and Python copies retain hints after a rename or numeric edit. Accept hints only for a known marked equation with exact catalog source, ordered inputs and outputs, and matching parameter and initial-state key sets. Missing catalog data or a mismatch falls back to ordinary equation fields. Never infer equipment from names, section, matching source alone or a chosen icon. Leave old documents alone.

In the draft Inspector put matching instance parameters and initial state before Appearance. Reuse the existing numeric controls, default placeholders, override clearing, binding ownership and runtime restrictions. Pair physical captions and units with exact member names, including initial `h`. Keep **Edit definition** available. In Compact with Names enabled, favor an explicit tag, then a short caption for matching generated IDs such as `Pump` and `Pump 2` for `hydraulic_pump` and `hydraulic_pump_2`. Keep custom names and exact IDs on focus, hover, in Inspector and in saved files. Do not generate tags.

Use one symbol renderer for the library, insertion preview, Full type row and Compact. Reuse the existing resistance zigzag. Replace the starter-only lookup and Full's tank-only special case. Keep fallback glyphs, comparison text, terminal geometry and tank fill intact. Refresh in place on symbol and binding changes. The icon gallery is separate.

Treat state support as an explicit capability of Tank, Pump and Gate valve. The current non-valve reading fallback assumes a pump. A static symbol must skip state controls, status badges, readings and Playback requests even with a retained binding. Preserve dormant binding and scale metadata across symbol switches. Keep Tank's exact output `h` and 0–3 m display range. Pump and valve produce flow `q` in m³/s. Leave them unbound with neutral artwork and **Unknown** in Inspector. Keep library and draft art neutral and configured run indicators including unknown and stale readings. No extra outputs, new solver operations or changes to Mimic.

## Acceptance criteria

- [x] From a blank editor at desktop, 677 and 320 CSS px, find all four cards by section and search. Verify readable defaults, visible focus and no horizontal overflow. Place by keyboard and pointer. Check symbols in Full, Compact with Names on and off, saved entries and a Linear resistance wire insertion preview. Two fresh pumps have distinct readable captions. A tag takes precedence.
- [x] Edit and clear overrides, reuse a definition, then change its numeric defaults. Verify the hints and independent values. Change source or declarations, undo and redo. Stale hints disappear and the authored equation and appearance survive Save/Open. Open an unmarked lookalike and confirm it acquires neither hints nor a symbol.
- [x] Run the [tank loop](../docs/hydraulics.md#fill-and-drain-a-tank) with area 2 m² and initial level 1 m. One 0.5 s Euler step gives 1.375 m. Verify tank fill in Live and Playback. Neither 0 nor 1 m³/s triggers a pump or valve state. Switch a bound symbol to resistance and back. Verify no static status or equipment projection, then restored binding and live behavior.
- [x] Cover catalog copies, hint eligibility and static symbols in [editor tests](../tests/editor_model.mjs). Verify all four through [Python](../tests/test_python_client.py) with custom IDs, overrides and browser interchange. The [hydraulic numerical tests](../tests/hydraulic_starters.rs) pass unchanged.

## Verification

In the in-app browser the four Hydraulics cards fit in one row at 1180 px and two columns at 677 px. At 320 × 568 all four were visible above the authoring tools. Checked search, keyboard and pointer placement, tab order across 520 and 521 px, both diagram modes, short captions and tags, saved definitions and a Linear resistance insertion preview.

Two placements shared a pump definition. Setting the default resistance to 1.75 preserved an override of 2.5. Clearing a head override restored 3 m. Editing the source removed physical captions. Undo restored them and Redo removed them again. The installed Python package read the browser file with all six placements, the edited equation and the tag intact. An older pump opened with plain fields and its original glyph. Independent review verified the executable catalog data, unusual IDs and cross-language round trips.

After switching Tank to Linear resistance and back, the inspector restored output `h` and the 0–3 m range. With area 2 m² and initial level 1 m, one 0.5 s Euler step showed 1.375 m and 45.83% fill. Playback at index zero showed 1 m and 33.33%. Go Live restored 1.375 m. At both 0 and 1 m³/s the unbound pump and valve stayed neutral. A Python RK4 run with a 1/256 s step reached 1.95021293 m at 4 s, within 1e-10 m of the analytic solution before rounding.

Locked debug and release builds, 292 Rust tests including opt-in Wasm checks, the standalone C host, 194 Node tests, 116 Python client tests and three benchmark validation tests passed. All nine scalar, SIMD and Metal benchmark outputs passed verification.
