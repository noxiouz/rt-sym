"""Prepare public documentation from the repository's Markdown and Material theme."""

import re
from pathlib import Path
from posixpath import relpath
from urllib.parse import quote, unquote, urlsplit

from markdown.extensions import Extension
from markdown.treeprocessors import Treeprocessor
from mkdocs.exceptions import PluginError
from mkdocs.structure.files import File


class RepositoryLinks(Extension, Treeprocessor):
    def extendMarkdown(self, md):
        # After inline Markdown links are parsed, before MkDocs resolves local URLs.
        md.treeprocessors.register(self, "repository-links", 1)

    def run(self, root):
        docs = Path(self.site.docs_dir)
        source = Path(self.page.file.src_uri)
        for link in root.iter("a"):
            url = urlsplit(link.get("href", ""))
            if url.scheme or url.netloc or not url.path or url.path.startswith("/"):
                continue
            target = (docs / source.parent / unquote(url.path)).resolve()
            if target.is_relative_to(docs):
                continue
            if not target.is_relative_to(docs.parent) or not target.is_file():
                raise PluginError(f"{source}: invalid repository link {url.path}")

            path = target.relative_to(docs.parent).as_posix()
            if target.parent == docs.parent / "examples" and target.suffix == ".json":
                if not self.files.get_file_from_path(path):
                    self.files.append(File.generated(self.site, path, abs_src_path=str(target)))
                destination = quote(relpath(path, source.parent))
                link.set("href", url._replace(path=destination).geturl())
                link.set("download", target.name)
            else:
                # Keep the formatted label without linking to private source files.
                link.tag = "span"
                link.attrib.clear()


links = RepositoryLinks()


def on_config(config):
    config.markdown_extensions.append(links)


def on_files(files, config):
    # The search worker bundles English. Other languages require extra scripts.
    for asset in list(files):
        if asset.src_dir not in config.theme.dirs:
            continue
        path = asset.src_uri
        if (
            path == "assets/images/favicon.png"
            or path.startswith("assets/javascripts/lunr/")
            or path.startswith(("assets/javascripts/", "assets/stylesheets/")) and path.endswith(".map")
        ):
            files.remove(asset)
        elif path.startswith("assets/javascripts/") and path.endswith(".min.js"):
            asset.content_string = re.sub(
                r"\n//# sourceMappingURL=[^/\n]+\.map\s*\Z", "\n", asset.content_string
            )


def on_pre_page(page, config, files):
    links.page, links.site, links.files = page, config, files


def on_page_markdown(markdown, page, config, files):
    if page.is_homepage:
        page.meta["hide"] = ["toc"]
