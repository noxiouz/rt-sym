# Build and publish the documentation

The site uses the Markdown files in [this repository](../README.md). The [navigation](../mkdocs.yml) groups guides by workflow. MkDocs builds the pages and Material provides search. Reading and searching the site require no running simulation server.

## Build locally

Use Python 3.9 or later at the repository root. Install the [documentation dependencies](../requirements-docs.txt) in a separate environment. The Python client does not require them.

```sh
python3 -m venv target/docs-venv
. target/docs-venv/bin/activate
python -m pip install -r requirements-docs.txt
python -m mkdocs build --strict
python tools/check_docs.py
```

The site is in `target/site/rt-sym/`. Serve its parent so the path matches the GitHub Pages project URL.

```sh
python -m http.server --bind 127.0.0.1 --directory target/site 57837
```

Open [the local documentation](http://127.0.0.1:57837/rt-sym/). Refresh a nested guide and search for “Transport Delay”. Use HTTP so the browser can fetch the search index. Press Ctrl+C in the server terminal to stop the preview.

## Add or edit a guide

1. Write the guide in English under `docs/`. Start with a single page title, then use descriptive section headings. Keep screenshots and diagrams in `docs/assets/` and describe their meaning in the image text.
2. Add a new page to `nav` in [mkdocs.yml](../mkdocs.yml) and link it from an existing guide. Use relative Markdown paths, including the `.md` extension. Use the same heading fragments you would use on GitHub.
3. Link a downloadable model directly to its file under `../examples/`, as in [pump_tank.json](../examples/pump_tank.json). The [build hook](../tools/docs.py) copies linked JSON files into the artifact and points other repository links at GitHub's `main` branch.
4. Repeat the strict build and [site check](../tools/check_docs.py). Try the steps in the guide, then check links and layout on a narrow screen. Commit the source files. Generated output stays under `target/`.

## Publish on GitHub Pages

The [deployment workflow](../.github/workflows/pages.yml) runs manually. A push on its own leaves the published version unchanged.

1. Make sure the workflow and the guides to publish are on GitHub's `main` branch.
2. In the repository, open **Settings → Pages**. Set **Build and deployment → Source** to **GitHub Actions**. This is a [one-time repository setting](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
3. Open **Actions → Deploy documentation → Run workflow**, select `main` and run it. The build checks the site and uploads only `target/site/rt-sym/`. The [deployment job](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) publishes that artifact to the `github-pages` environment.
4. Open the URL from the successful deployment. For this repository the expected address is `https://noxiouz.github.io/rt-sym/`. Follow **Run your first model**, refresh the page and try a search.

Pages serves static files. The [first run](getting-started.md) starts a separate local rt-sym server for the editor and Python.
