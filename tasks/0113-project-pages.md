# 0113 · Publish the guides from the public rt-sym repository

**Status** In progress

**Dependencies** [0111](0111-documentation-site.md) and [0112](0112-public-documentation.md).

## Description

The guides already live in `docs/`. Publishing a second copy in `rt-sym-docs` requires a separate commit and makes it easy for examples and instructions to drift. The owner approved opening `noxiouz/rt-sym` with its existing history and project records.

## Goal

Publish the [documentation](../docs/index.md) at [the project address](https://noxiouz.github.io/rt-sym/). Readers can clone the source, follow links into the repository and keep using existing bookmarks. Running a model still requires a [simulation server](../docs/design.md#simulation-server-and-clients).

## Proposed approach

- Make the existing repository public without rewriting history. Select GitHub Actions as the Pages source. Reuse the [workflow](../.github/workflows/pages.yml) and the existing `/rt-sym/` default. Publishing the checked artifact avoids committing generated HTML or maintaining a second build.
- Keep manual dispatch and deploy relevant pushes to `main`. Include guides, assets, example JSON, configuration, documentation dependencies, build and check scripts, and the workflow. Upload only `target/site/rt-sym/` after the strict build and checks pass. Keep write permissions in the deployment job.
- Update the [README](../README.md), [tutorial](../docs/getting-started.md) and [publishing instructions](../docs/documentation.md). Keep relative Markdown links in source. The [build hook](../tools/docs.py) should link validated repository files to GitHub, preserving fragments. Keep guide links, search and example downloads local to the site. Update the [checker](../tools/check_docs.py) to allow the public source links and retain checks for missing targets and external assets.
- Leave the original site intact until the new deployment passes. Then replace the old guide pages in `rt-sym-docs` with static redirects to the corresponding fixed destination. Preserve queries and fragments and provide a fallback link. Keep existing JSON URLs serving the original files so scripts can still read them.

## Acceptance criteria

- [ ] A signed-out reader can open the public repository, its history, license and source links. Existing commits remain reachable. The README points to the project site.
- [ ] A relevant push to `main` deploys successfully. Manual dispatch remains available. The strict build and artifact check cover all 20 guides, search targets and 12 byte-identical downloads at `/rt-sym/`. No generated site is committed to the source repository.
- [ ] Open the new homepage and refresh the nested tutorial without signing in. Follow a repository file link, search for `add_starter` by keyboard, reach the Python section and download [the tank example](../examples/pump_tank.json). Check the English text and links for obsolete access instructions.
- [ ] The old homepage and a nested bookmark such as `/rt-sym-docs/python-client/?h=add_starter#browse-the-block-library` reach their matching new pages without loops or lost query or fragment. All 12 old example URLs still return JSON.
