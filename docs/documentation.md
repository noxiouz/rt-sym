# Build and publish the documentation

These instructions are for maintainers with access to the rt-sym source repository. The public site contains the generated guides and downloadable examples. You can read and search it without an rt-sym server. To run a model, follow the [first tutorial](getting-started.md).

## Build locally

From the source repository root, install the [documentation dependencies](../requirements-docs.txt) in a separate Python 3.9 or later environment. The simulation client does not need them.

```sh
python3 -m venv target/docs-venv
. target/docs-venv/bin/activate
python -m pip install -r requirements-docs.txt
python -m mkdocs build --strict
python tools/check_docs.py
```

The default build uses the source project's `/rt-sym/` path. Serve the parent of the output directory so nested links resolve as they would on Pages.

```sh
python -m http.server --bind 127.0.0.1 --directory target/site 57837
```

Open [the local preview](http://127.0.0.1:57837/rt-sym/). Refresh a nested guide and search for “Transport Delay”. The browser needs HTTP to load the search index. Press Ctrl+C in the server terminal to stop the preview.

## Add or edit a guide

1. Write in English under `docs/`. Begin with the task and the expected result. Describe any prerequisites before the reader needs them.
2. Use one page title and descriptive section headings. Keep screenshots and diagrams in `docs/assets/` and describe their meaning in the image text.
3. Add each new page to `nav` in [mkdocs.yml](../mkdocs.yml) and link to it from an existing guide. Use relative Markdown paths with the `.md` extension and GitHub-compatible heading fragments.
4. Link a downloadable model to its file under `../examples/`, as in [pump_tank.json](../examples/pump_tank.json). The [build hook](../tools/docs.py) copies these JSON files into the site. It checks other repository links and displays their labels as plain text on public pages. Write labels that still make sense without a link.
5. Repeat the strict build and [site check](../tools/check_docs.py). Try the example, check the layout on a narrow screen and commit the Markdown and assets in the source repository. The generated files stay under `target/`.

## Publish on GitHub Pages

The source repository is private. The separate [public repository](https://github.com/noxiouz/rt-sym-docs) serves only the finished site. Keep the build and the check in the same environment so both use the public URL.

```sh
export RT_SYM_DOCS_URL=https://noxiouz.github.io/rt-sym-docs/
python -m mkdocs build --strict
python tools/check_docs.py
```

1. Review `target/site/rt-sym/`, including the search index, images and examples. Everything in this directory will be public.
2. In a clean checkout of the public repository, replace the generated files with the contents of that directory. Keep `.nojekyll` at the root next to `index.html`. Review the staged changes and push the site commit to the public repository's `main` branch.
3. GitHub Pages [publishes from the branch root](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site). After deployment, open the tutorial directly, refresh it, search for a block and download a model while signed out.

### Publishing from the source repository

For installations where the [GitHub plan supports Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site) on the source repository itself, the [manual workflow](../.github/workflows/pages.yml) can publish there. It uses the source project's URL. It does not update the separate public repository.

Set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**. In **Actions**, choose **Deploy documentation → Run workflow** on `main`. The build checks the site and uploads only `target/site/rt-sym/`. The [deployment job](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) returns the site URL.
