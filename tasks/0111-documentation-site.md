# 0111 · Build a searchable documentation site for GitHub Pages

**Status** Done

**Dependencies** [0108](0108-hydraulic-equipment.md), [0109](0109-symbol-gallery.md) and [0110](0110-pump-tank-example.md).

## Description

The [README](../README.md) links to 16 guides covering the [product](../docs/design.md), worked examples and APIs. A new user needs a short route to a first run. A returning user needs to find a block, control or API operation without knowing which file contains it.

## Goal

Generate an English static site at `/rt-sym/` from the same Markdown people read on GitHub. Support local builds, client-side search and a manual GitHub Pages deployment. Leave publication and repository settings untouched during implementation.

## Proposed approach

Pin [MkDocs 1.6.1](https://pypi.org/project/mkdocs/1.6.1/) and [Material 9.7.6](https://pypi.org/project/mkdocs-material/9.7.6/) in a separate documentation environment. Both support the local Python 3.9 toolchain. mdBook offers a compact Rust build, but requires another executable and a separate chapter list. MkDocs can build the existing `docs/` tree with explicit navigation, strict link checks, local search and a small [build hook](https://www.mkdocs.org/dev-guide/plugins/). Keep generated output in an ignored directory and documentation dependencies out of the Python client.

- Add `index.md`, `getting-started.md`, `blocks.md` and `documentation.md` under `docs/`. Group the existing guides by workflow, with an on-page outline for long references. Lead with the [pump and tank](../docs/hydraulics.md#fill-and-drain-a-tank) in the editor and headless Python. Explain that the simulation server runs separately. Link the README to the sources and document the exact local build, preview and deployment steps.
- Use the editor's colors, clear headings, local illustrations and system fonts. Keep reading, search and navigation independent of remote assets. Replace the single Mermaid fence in the [pilot](../docs/pilot.md#diagram) with one accessible local SVG showing the same six blocks and measured-position feedback. This keeps both renderings consistent without a diagram runtime.
- Keep ordinary relative Markdown links and GitHub-compatible heading IDs in source. Let MkDocs resolve guide links. At build time expose linked top-level `examples/*.json` as local downloads from the checked-in files, including [pump_tank.json](../examples/pump_tank.json). Resolve other links leaving `docs/` to the corresponding repository file on GitHub, preserving fragments. Check source targets before rewriting. Leave literal code, external URLs and loopback editor links intact. Avoid staging the repository as site content.
- Use the same strict build in a [Pages workflow](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) triggered only by `workflow_dispatch`. Upload only the static output. Keep build access read-only and grant Pages and identity-token write access only to deployment in the `github-pages` environment.

## Acceptance criteria

- [x] A clean environment produces the complete site with `mkdocs build --strict`. Verify the generated links, anchors, images and search index under `/rt-sym/`, including direct refresh of a nested guide. All 16 existing guides and four new pages are reachable. Build output stays untracked. The artifact excludes virtual environments and unrelated repository files.
- [x] At desktop and 320 CSS px, navigate by keyboard and pointer, follow a first run and search for a term within a long guide. A result reaches the matching section. Check readable diagrams, focus, navigation and local scrolling for wide code and tables without page overflow. Search and local artwork work with external assets blocked.
- [x] Verify a cross-guide fragment, a task, a source file and an example link from nested pages. Download the example and compare it to the checked-in JSON. Run both first-run paths against the local server and compare the 4 s level with 1.95021293 m at the documented RK4 settings.
- [x] Check source links, workflow syntax, manual trigger, artifact path and permissions locally. Leave Pages deployment unexecuted and explain the one-time repository setup in the guide.

## Verification

- Built the site in an isolated Python 3.9 environment with `python -m mkdocs build --strict`. The artifact check verified 20 guides and 211 search entries under `/rt-sym/`. Downloaded all 12 JSON examples over HTTP and compared them byte for byte with their sources.
- Opened all 20 guides at 320 and 1320 CSS pixels. Checked keyboard focus, compact navigation, narrow artwork, full-size screenshots, local scrolling for tables and code, cross-guide anchors, search and a direct refresh of the Transport Delay section. Search and diagrams also worked with external asset requests blocked.
- Ran the editor at real-time pace and repeated the experiment at maximum speed with twice the tank area. The Python snippet and editor both gave 1.95021293 m and 1.77686984 m at 4 s. Scope reported 1,025 samples. Checked the block catalog snippet against all 27 starter IDs.
- Verified the manual trigger, artifact path and deployment permissions locally. The Pages job was not run. The locked Rust, C host, Wasm, editor, Python and benchmark checks passed, including the matched CPU and Metal comparison.
