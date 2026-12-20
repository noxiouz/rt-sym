# 0112 · Make the documentation useful to public readers

**Status** Done

**Dependencies** [0110](0110-pump-tank-example.md) and [0111](0111-documentation-site.md).

## Description

The public site links to private source files and suggests readers can run a model on Pages. Setup comes before the first result. At 360 CSS px the block table pushes descriptions off screen. Search excerpts, dense outlines and faint copy controls make the reference harder to use.

GitHub rejected Pages setup on the private repository with HTTP 422 under the current plan. The owner approved a separate public repository for the generated English site only.

## Goal

Let anyone understand a [worked model](../docs/hydraulics.md) and find a block or API call. Make clear when the reader needs a [simulation server](../docs/design.md#simulation-server-and-clients) or source access.

## Proposed approach

- Review the English across all 20 guides. Lead with the task, use the actual control names and put short examples before implementation details. Keep technical limits, commands, identifiers and working anchors intact. On the [overview](../docs/index.md), name the tank, show the result and give each navigation choice one destination. Drop its redundant outline.
- Start the [walkthrough](../docs/getting-started.md) with the diagram or trace, expected levels and a public JSON download. Readers can compare the results without installing anything. Give readers with a running server a direct path to the example. Label loopback addresses and separate checkout instructions that require repository access. Pages hosts the guide only.
- Keep relative Markdown links useful on GitHub. Remove the public source button. In the [build hook](../tools/docs.py), validate repository targets and render private references as plain text, preserving inline formatting. This avoids dead links and copying private files. Retain the existing example downloads. Update the [authoring guide](../docs/documentation.md) and [artifact checks](../tools/check_docs.py) accordingly.
- Put each [block](../docs/blocks.md) beside its exact starter ID and behavior before the screenshot. Use wrapping Markdown entries or a compact responsive table. Keep one source for both layouts. Explain `add_starter` and `add_instance` together before the [Python lookup details](../docs/python-client.md#browse-the-block-library).
- Keep Material, the teal palette and local assets. Improve heading hierarchy, spacing in long outlines, copy controls and code contrast. Shorten search excerpts while retaining the matched term and section link. Prefer scoped styles over replacing search or duplicating content.
- Build for `https://noxiouz.github.io/rt-sym-docs/`. Keep the English search worker and index. Exclude unused language bundles under `assets/javascripts/lunr/` and vendor source maps from the clean build. Check the final output before copying it into the separate public `noxiouz/rt-sym-docs` repository. Keep `noxiouz/rt-sym` private and its history, source tree and workflow files out of the public repository.

## Acceptance criteria

- [x] Without source access or a running server, follow the first example, download the model and compare 2 and 4 m² tanks. At 4 s the levels are approximately 1.95021 and 1.77687 m. Separately verify the editor and Python steps against a running server.
- [x] At desktop, 360 and 320 CSS px, see the first hydraulic ID and its behavior before scrolling past a screenshot. Read all 27 starter IDs without horizontal panning. Keep the diagram legible and long code locally scrollable.
- [x] Use the keyboard to search for `add_starter`, follow the result to a visible heading and copy a snippet. Verify visible focus and readable navigation. Aim for at least 4.5:1 contrast for ordinary text and 3:1 for copy icons at rest.
- [x] Run the strict build and artifact checks at the configured site path. Verify navigation, search and fragments across 20 guides, all 12 byte-identical JSON downloads, valid Markdown source links and no public links to private repository pages. Check that the artifact contains only intended documentation assets and examples.
- [x] Before publishing, check filenames and generated content for Cyrillic text and the owner-excluded product name, including case variants, decoded search data and the compressed sitemap. Review images for English-only labels. Stop on a match. Verify that unused language bundles and source maps are absent and local English search works with external assets blocked.
- [x] Compare the proposed public files with the verified static output. Confirm the source repository stays private. After deployment, open the public `/rt-sym-docs/` homepage and refresh `/rt-sym-docs/getting-started/` directly without signing in. Test search, navigation and the pump and tank download from the published site.

## Verification

- Built both site paths in strict mode. Checked 20 guides, 218 search entries, 12 model downloads, local anchors and the English search worker. Reviewed the two screenshots and scanned the source tree and output, including decoded text and the compressed sitemap. No excluded text, private source links or unused language bundles appeared in the public build.
- Reviewed the tutorial, catalog, search and Python reference at desktop and phone widths. The catalog fits all 27 identifiers at 320 and 360 CSS px. The text and copy icon colors give contrast ratios of 14.72:1 on white and 7.11:1 on the code background. Keyboard activation showed the copy confirmation. The browser test could not independently read the copied text.
- Repeated both runs in the editor and Python. The tabulated levels at 1, 2 and 4 seconds agree with the analytical solution to the displayed precision. The library example produced a gain output of 6. The Rust, standalone host, WebAssembly, Python, editor and benchmark checks passed.
- Published [the generated site](https://noxiouz.github.io/rt-sym-docs/) in [a separate signed commit](https://github.com/noxiouz/rt-sym-docs/commit/81abfc5f5e84b19530cfef9b0e2c7d8f07950715). The source repository remains private. All 48 files fetched over anonymous HTTPS matched the build byte for byte, including all 12 original JSON files. Opened the homepage, reloaded the nested tutorial, opened the tank model and used keyboard search for `add_starter` to reach the Python section.
