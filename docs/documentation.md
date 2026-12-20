# Build and publish the documentation

The [documentation site](index.md) is built from the guides and examples in [noxiouz/rt-sym](https://github.com/noxiouz/rt-sym). You can preview the site, search the guides and download examples without a simulation server. To run a model, follow the [first tutorial](getting-started.md).

## Build locally

From the repository root, install the [documentation dependencies](../requirements-docs.txt) in a separate Python 3.9 or later environment. The simulation client does not need them.

```sh
python3 -m venv target/docs-venv
. target/docs-venv/bin/activate
python -m pip install -r requirements-docs.txt
python -m mkdocs build --strict
python tools/check_docs.py
```

The build writes to `target/site/rt-sym/`. Serve its parent directory so nested links resolve under the same `/rt-sym/` path as on GitHub Pages.

```sh
python -m http.server --bind 127.0.0.1 --directory target/site 57837
```

Open [the local preview](http://127.0.0.1:57837/rt-sym/). Refresh a nested guide and search for “Transport Delay”. The browser needs HTTP to load the search index. Press Ctrl+C in the server terminal to stop the preview.

## Add or edit a guide

1. Write in English under `docs/`. Begin with the task and the expected result. Describe any prerequisites before the reader needs them.
2. Use one page title and descriptive section headings. Keep screenshots and diagrams in `docs/assets/` and describe their meaning in the image text.
3. Add each new page to `nav` in [mkdocs.yml](../mkdocs.yml) and link to it from an existing guide. Use relative Markdown paths with the `.md` extension and GitHub-compatible heading fragments.
4. Link downloadable models directly to the JSON files in `../examples/`, as in [pump_tank.json](../examples/pump_tank.json). The [build hook](../tools/docs.py) copies these files into the site. Links to other repository files, such as [the build manifest](../Cargo.toml), open on GitHub.
5. Repeat the strict build and [site check](../tools/check_docs.py). Try the example, check the layout on a narrow screen and commit the source files. Leave the generated site under `target/`.

## Publish on GitHub Pages

Pushing changes to guides, site assets, example JSON files or the documentation build to `main` starts [Deploy documentation](https://github.com/noxiouz/rt-sym/actions/workflows/pages.yml). The [workflow](../.github/workflows/pages.yml) builds the site in strict mode, checks links, search entries and downloads, then publishes only `target/site/rt-sym/`.

After the deployment succeeds, open the [tutorial](getting-started.md) at `https://noxiouz.github.io/rt-sym/getting-started/` and refresh it. Search for `add_starter`, follow the Python result and download [the pump and tank model](../examples/pump_tank.json). These checks should work while signed out.

### Publishing from the source repository

Maintainers can republish the current version from **Actions → Deploy documentation → Run workflow**. Select `main`, start the run and open the URL in the deployment summary.

For initial setup, select **GitHub Actions** under **Settings → Pages → Build and deployment → Source**. See [GitHub's Pages workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) for the deployment permissions.
