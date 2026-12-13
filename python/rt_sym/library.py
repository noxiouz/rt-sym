"""Discover starter and document block definitions without a server."""

from __future__ import annotations

import copy
import json
import math
from dataclasses import dataclass
from functools import lru_cache
from importlib import resources
from typing import Mapping, Optional


_DOCUMENT_SECTION = "Document definitions"
_LINE_BREAKS = "\r\n\v\f\u0085\u2028\u2029"
# Match JavaScript String.trim, including the BOM and excluding other C0 controls.
_TRIM = " \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


@lru_cache(maxsize=1)
def _catalog() -> dict:
    text = resources.files(__package__).joinpath("block_library.json").read_text(encoding="utf-8")
    return json.loads(text)


def _section_name(value: object) -> Optional[str]:
    if not isinstance(value, str) or any(character in value for character in _LINE_BREAKS):
        return None
    name = value.strip(_TRIM)
    return name if len(name) <= 48 else None


@dataclass(frozen=True)
class StarterCount:
    """An optional integer keyword for a starter's number of channels or lanes."""

    name: str
    label: str
    default: int
    min: int
    max: int


@dataclass(frozen=True)
class LibraryEntry:
    """A catalog item. Its editable definition dictionary is detached from the model."""

    kind: str
    id: str
    label: str
    section: str
    definition: dict
    count: Optional[StarterCount] = None


def _starter(id: str) -> dict:
    for entry in _catalog()["starters"]:
        if entry["id"] == id:
            return entry
    raise KeyError(id)


def _count_spec(entry: dict) -> Optional[StarterCount]:
    count = entry.get("count")
    if count is None:
        return None
    name = count["option"]
    return StarterCount(name, **_catalog()["counts"][name])


def _materialize_starter(entry: dict, counts: Mapping[str, int]) -> dict:
    definition = copy.deepcopy(entry["definition"])
    spec = _count_spec(entry)
    for option in counts:
        if spec is None or option != spec.name:
            raise ValueError(f"starter {entry['id']!r} does not accept {option!r}")
    if spec is not None:
        count = counts.get(spec.name, spec.default)
        if not isinstance(count, int) or isinstance(count, bool) or not spec.min <= count <= spec.max:
            raise ValueError(f"{spec.name} must be an integer from {spec.min} to {spec.max}")
        ports = entry["count"]
        definition[ports["side"]] = [f"{ports['prefix']}{index}" for index in range(1, count + 1)]
    return definition


def _starter_definition(id: str, parameters, initial_state, counts: Mapping[str, int]) -> dict:
    definition = _materialize_starter(_starter(id), counts)
    for field, label, defaults in (
        ("parameters", "parameter", parameters), ("initial_state", "initial state", initial_state),
    ):
        if defaults is None:
            continue
        if not isinstance(defaults, Mapping):
            raise ValueError(f"{field} must be a mapping")
        for name, value in defaults.items():
            if name not in definition[field]:
                raise ValueError(f"starter {id!r} has no {label} {name!r}")
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ValueError(f"{label} {name!r} must be a finite number")
            try:
                number = float(value)
            except OverflowError:
                number = math.inf
            if not math.isfinite(number):
                raise ValueError(f"{label} {name!r} must be a finite number")
            if isinstance(value, int) and value != number:
                raise ValueError(f"{label} {name!r} cannot be represented exactly as a binary64 number")
            definition[field][name] = value
    return definition


class BlockLibrary:
    """Read-only catalog view of starters and the diagram's declared definitions."""

    def __init__(self, definitions: Mapping[str, dict]) -> None:
        self._definitions = definitions

    def _named_sections(self) -> dict[str, str]:
        sections = {section.lower(): section for section in _catalog()["sections"]}
        for _, definition in self._saved():
            section = _section_name(definition.get("library_section"))
            if section:
                sections.setdefault(section.lower(), section)
        return sections

    def _saved(self) -> list[tuple[str, dict]]:
        # The browser orders IDs by their UTF-16 code units before choosing the
        # canonical spelling of a custom section.
        valid = ((name, declaration) for name, declaration in self._definitions.items()
                 if isinstance(name, str) and isinstance(declaration, dict))
        return sorted(valid, key=lambda entry: entry[0].encode("utf-16-be", errors="surrogatepass"))

    def sections(self) -> tuple[str, ...]:
        """List sections in browser order, including the empty standard sections."""
        return tuple(self._named_sections().values())

    def entries(self, *, section: Optional[str] = None, kind: Optional[str] = None) -> tuple[LibraryEntry, ...]:
        """List all entries, optionally filtered by section and/or kind."""
        if kind not in (None, "starter", "definition"):
            raise ValueError("kind must be 'starter' or 'definition'")
        selected = None
        if section is not None:
            name = _section_name(section)
            if name is None:
                raise ValueError("section must be one line of up to 48 characters")
            selected = (name or _DOCUMENT_SECTION).lower()
        found = []
        if kind != "definition":
            for entry in _catalog()["starters"]:
                if selected is None or entry["section"].lower() == selected:
                    found.append(self._starter_entry(entry))
        if kind != "starter":
            sections = self._named_sections()
            for id, definition in self._saved():
                label = self._definition_section(sections, definition)
                if selected is None or label.lower() == selected:
                    found.append(LibraryEntry("definition", id, id, label, copy.deepcopy(definition)))
        return tuple(found)

    def get(self, kind: str, id: str) -> LibraryEntry:
        """Look up one exact ID in the starter or document definition namespace."""
        if kind == "starter":
            return self._starter_entry(_starter(id))
        if kind == "definition":
            definition = self._definitions[id]
            section = self._definition_section(self._named_sections(), definition)
            return LibraryEntry(kind, id, id, section, copy.deepcopy(definition))
        raise ValueError("kind must be 'starter' or 'definition'")

    @staticmethod
    def _starter_entry(entry: dict) -> LibraryEntry:
        return LibraryEntry("starter", entry["id"], entry["label"], entry["section"],
                            _materialize_starter(entry, {}), _count_spec(entry))

    @staticmethod
    def _definition_section(sections: Mapping[str, str], definition: dict) -> str:
        name = _section_name(definition.get("library_section"))
        return sections.get(name.lower(), _DOCUMENT_SECTION) if name else _DOCUMENT_SECTION
