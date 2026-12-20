"""Check the built Pages artifact without a server or network requests."""

import json
import re
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

from mkdocs.config import load_config


ROOT = Path(__file__).resolve().parents[1]
CONFIG = load_config(config_file=str(ROOT / "mkdocs.yml"))
BASE = urlsplit(CONFIG["site_url"])
REPO_FILES = urlsplit(f"{CONFIG['repo_url']}/blob/main/")
CYRILLIC = re.compile(
    r"[\u0400-\u052f\u1c80-\u1c8f\u2de0-\u2dff\ua640-\ua69f\ufe2e-\ufe2f\U0001e030-\U0001e08f]"
)


class Page(HTMLParser):
    def __init__(self, file):
        super().__init__()
        self.anchors = set()
        self.links = []
        self.in_config = False
        self.feed(file.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.in_config = tag == "script" and attrs.get("id") == "__config"
        if "id" in attrs:
            self.anchors.add(attrs["id"])
        url = attrs.get("href") or attrs.get("src")
        if url:
            self.links.append((tag, url))

    def handle_data(self, data):
        if self.in_config:
            self.links.append(("worker", json.loads(data)["search"]))
            self.in_config = False


def check(site):
    pages = {path.relative_to(site).as_posix(): Page(path) for path in site.rglob("*.html")}

    def resolve(source, tag, href):
        url = urlsplit(urljoin(BASE.geturl() + source, href))
        path = unquote(url.path)
        if url.netloc != BASE.netloc:
            if tag != "a":
                raise SystemExit(f"{source}: external asset {href}")
            if url.netloc == REPO_FILES.netloc and path.startswith(REPO_FILES.path):
                target = (ROOT / path.removeprefix(REPO_FILES.path)).resolve()
                if not target.is_relative_to(ROOT) or not target.is_file():
                    raise SystemExit(f"{source}: missing repository target {href}")
            return None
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
    linked = set().union(*(page.links for page in pages.values()))
    stylesheet = "assets/site.css"
    css = (site / stylesheet).read_text(encoding="utf-8")
    for url in re.findall(r"\burl\(([^)]+)\)", css):
        linked.add(resolve(stylesheet, "css", url.strip().strip("\"'")))
    index = json.loads((site / "search/search_index.json").read_text(encoding="utf-8"))
    if index["config"]["lang"] != ["en"]:
        raise SystemExit("Search requires the bundled English index")
    indexed = {resolve("", "search", row["location"]) for row in index["docs"]}
    guides = set(pages) - {"404.html"}
    missing = guides - (indexed & pages["index.html"].links)
    if missing:
        raise SystemExit(f"Not reachable from both navigation and search: {sorted(missing)}")
    examples = {path.name for path in (ROOT / "examples").glob("*.json")}
    if examples != {path.name for path in (site / "examples").glob("*.json")}:
        raise SystemExit("Example downloads differ from the repository's JSON files")
    for name in examples:
        if (ROOT / "examples" / name).read_bytes() != (site / "examples" / name).read_bytes():
            raise SystemExit(f"Example differs from source: {name}")
    generated = {"404.html", "search/search_index.json", "sitemap.xml", "sitemap.xml.gz"}
    for file in site.rglob("*"):
        if not file.is_file():
            continue
        path = file.relative_to(site).as_posix()
        if path not in linked and path not in generated:
            raise SystemExit(f"Unreferenced file: {path}")
        if file.suffix not in {".html", ".css", ".js", ".json", ".svg", ".xml"}:
            continue
        text = file.read_text(encoding="utf-8")
        if file.suffix == ".json":
            text = json.dumps(json.loads(text), ensure_ascii=False)
        elif file.suffix in {".html", ".svg", ".xml"}:
            text = unescape(text)
        if CYRILLIC.search(text):
            raise SystemExit(f"Non-English script in {path}")
        if file.suffix in {".js", ".css"} and "sourceMappingURL=" in text:
            raise SystemExit(f"Unexpected source map reference: {path}")
    print(f"Checked {len(guides)} pages, {len(index['docs'])} search results "
          f"and {len(examples)} downloads under {BASE.path}")


if __name__ == "__main__":
    check(ROOT / CONFIG["site_dir"])
