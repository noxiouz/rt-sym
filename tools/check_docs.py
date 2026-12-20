"""Check the built Pages artifact without a server or network requests."""

import json
import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

import yaml


ROOT = Path(__file__).resolve().parents[1]
CONFIG = yaml.safe_load((ROOT / "mkdocs.yml").read_text(encoding="utf-8"))
BASE = urlsplit(CONFIG["site_url"])


class Page(HTMLParser):
    def __init__(self, file):
        super().__init__()
        self.anchors = set()
        self.links = []
        self.feed(file.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.anchors.add(attrs["id"])
        url = attrs.get("href") or attrs.get("src")
        if url:
            self.links.append((tag, url))


def check(site):
    pages = {path.relative_to(site).as_posix(): Page(path) for path in site.rglob("*.html")}

    def resolve(source, tag, href):
        url = urlsplit(urljoin(BASE.geturl() + source, href))
        if url.netloc != BASE.netloc:
            if tag != "a":
                raise SystemExit(f"{source}: external asset {href}")
            return None
        path = unquote(url.path)
        if not path.startswith(BASE.path):
            raise SystemExit(f"{source}: outside {BASE.path}: {href}")
        target = path[len(BASE.path):]
        if path.endswith("/"):
            target += "index.html"
        if not (site / target).is_file():
            raise SystemExit(f"{source}: missing target {href}")
        if url.fragment and target in pages and unquote(url.fragment) not in pages[target].anchors:
            raise SystemExit(f"{source}: missing anchor {href}")
        return target

    for source, page in pages.items():
        page.links = {resolve(source, tag, href) for tag, href in page.links}
    stylesheet = "assets/site.css"
    css = (site / stylesheet).read_text(encoding="utf-8")
    for url in re.findall(r"\burl\(([^)]+)\)", css):
        resolve(stylesheet, "css", url.strip().strip("\"'"))
    index = json.loads((site / "search/search_index.json").read_text(encoding="utf-8"))
    indexed = {resolve("", "search", row["location"]) for row in index["docs"]}
    guides = set(pages) - {"404.html"}
    missing = guides - (indexed & pages["index.html"].links)
    if missing:
        raise SystemExit(f"Not reachable from both navigation and search: {sorted(missing)}")
    for example in (site / "examples").glob("*.json"):
        if example.read_bytes() != (ROOT / "examples" / example.name).read_bytes():
            raise SystemExit(f"Example differs from source: {example.name}")
    print(f"Checked {len(guides)} pages and {len(index['docs'])} search results under {BASE.path}")


if __name__ == "__main__":
    check(ROOT / CONFIG["site_dir"])
