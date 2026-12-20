"""Preview and import revised definitions through the public Diagram API."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import MappingProxyType

from rt_sym import Diagram, Graph


ROOT = Path(__file__).resolve().parents[1]
STATION = ROOT / "examples" / "three_reservoir_station.json"
ASSEMBLY = "Pump assembly"
RENAME = {"Pump": "Pump v2", ASSEMBLY: "Pump assembly v2"}


def preview(destination, source, selected=ASSEMBLY, rename=None):
    rows = destination.preview_definition_import(source, selected, rename=rename)
    return {row["source_id"]: row for row in rows}


class TestDefinitionImportPreview(unittest.TestCase):
    def test_changed_curve_reaches_both_wrappers_and_requires_a_parent_rename(self):
        model = Diagram()
        model.import_definition(STATION, ASSEMBLY)
        model.root.add_instance("a / b", ASSEMBLY, parameters={"r": 2})
        model.import_definition(model, ASSEMBLY, rename={ASSEMBLY: "Independent"})
        model.root.add_instance("a.b", "Independent")
        model.import_definition(model, ASSEMBLY, rename={ASSEMBLY: "Unused"})
        before = model.to_dict()

        data = Diagram.load(STATION).to_dict()
        curve = data["definitions"]["Pump"]
        prior = curve["source"]
        curve["source"] += " / 2"
        revision = Diagram.from_dict(data)
        rows = preview(model, revision)
        self.assertEqual(rows["Pump"]["uses"], [("a / b", "Pump curve"), ("a.b", "Pump curve")])
        self.assertEqual(rows["Pump"]["unplaced"], [("Unused", "Pump curve")])
        self.assertFalse(rows["Pump"]["truncated"])
        self.assertEqual(rows["Pump"]["changes"], [
            {"id": "Pump", "path": ("source", 0), "old": prior, "new": curve["source"]}])
        self.assertEqual(rows["Pump"]["status"], "definition conflict")
        self.assertEqual(rows[ASSEMBLY]["status"], "reuse")

        partial = {"Pump": "Pump v2"}
        rows = preview(model, revision, rename=partial)
        self.assertEqual(rows["Pump"]["status"], "add")
        self.assertEqual(rows[ASSEMBLY]["status"], "definition conflict")
        self.assertEqual(rows[ASSEMBLY]["changes"], [
            {"id": ASSEMBLY, "path": ("graph", "instances", "Pump curve", "definition"),
             "old": "Pump", "new": "Pump v2"}])
        with self.assertRaisesRegex(ValueError, "definition conflict.*Pump assembly"):
            model.import_definition(revision, ASSEMBLY, rename=partial)
        self.assertEqual(model.to_dict(), before)

        with TemporaryDirectory() as directory:
            incoming = Path(directory) / "revised.json"
            revision.save(incoming)
            rows = preview(model, incoming, rename=RENAME)
            self.assertEqual([row["id"] for row in rows.values() if row["status"] == "reuse"],
                             ["Constant", "Head difference", "Positive comparison"])
            self.assertEqual(rows["Pump"]["changes"][0]["id"], "Pump")
            self.assertEqual(model.to_dict(), before)
            self.assertEqual(model.import_definition(incoming, ASSEMBLY, rename=RENAME), tuple(RENAME.values()))
            self.assertEqual(model.to_dict()["root"], before["root"])
            model.root.add_instance("new", "Pump assembly v2")
            path = Path(directory) / "both.json"
            model.save(path)
            model = Diagram.load(path)
        result = model.to_dict()
        for name, definition in before["definitions"].items():
            self.assertEqual(result["definitions"][name], definition)
        expected = data["definitions"][ASSEMBLY]
        expected["graph"]["instances"]["Pump curve"]["definition"] = "Pump v2"
        self.assertEqual(result["definitions"]["Pump assembly v2"], expected)
        self.assertEqual(result["definitions"]["Pump v2"], curve)
        for layout in (result["layout"], result["layout"]["compact"]):
            self.assertEqual(layout["subsystems"]["Pump assembly v2"], layout["subsystems"][ASSEMBLY])
        rows = preview(model, revision, rename=RENAME)
        self.assertTrue(all(row["status"] == "reuse" for row in rows.values()))
        self.assertEqual(rows["Pump"]["target_uses"]["uses"], [("new", "Pump curve")])
        self.assertEqual(model.import_definition(revision, ASSEMBLY, rename=RENAME), ())
        self.assertEqual(model.to_dict(), result)
        self.assertEqual(revision.to_dict()["definitions"][ASSEMBLY]["graph"]["instances"]["Pump curve"]["definition"],
                         "Pump")

    def test_layout_only_changes_and_a_stale_destination(self):
        model = Diagram()
        model.import_definition(STATION, ASSEMBLY)
        data = model.to_dict()
        layout = data["layout"]
        layout["compact"]["subsystems"][ASSEMBLY]["Pump curve"]["x"] += 1
        self.assertEqual(preview(model, Diagram.from_dict(data))[ASSEMBLY]["status"], "compact layout conflict")
        layout["subsystems"][ASSEMBLY]["Head rise"]["y"] += 1
        revised = Diagram.from_dict(data)
        row = preview(model, revised)[ASSEMBLY]
        self.assertEqual(row["status"], "full layout conflict")
        self.assertEqual([change["path"] for change in row["changes"]],
                         [("layout", "full", "Head rise", "y"), ("layout", "compact", "Pump curve", "x")])
        rename = {ASSEMBLY: "Spare"}
        self.assertEqual(preview(model, revised, rename=rename)[ASSEMBLY]["status"], "add")
        model.import_definition(model, ASSEMBLY, rename=rename)
        before = model.to_dict()
        with self.assertRaisesRegex(ValueError, "full layout conflict.*Spare"):
            model.import_definition(revised, ASSEMBLY, rename=rename)
        changes = preview(model, revised, rename=rename)[ASSEMBLY]["changes"]
        self.assertEqual([change["id"] for change in changes], [ASSEMBLY, ASSEMBLY, "Spare", "Spare"])
        self.assertEqual(model.to_dict(), before)

    def test_differences_are_detached_and_preserve_missing_null_and_line_numbers(self):
        model = Diagram()
        model.add_equation("K", "x' = u\ny = x", inputs=["u"], outputs=["y"], initial_state={"x": 1})
        before = model.to_dict()
        before["definitions"]["K"]["metadata"] = {"gone": None, "list": [True, {"a": 1}]}
        model = Diagram.from_dict(before)
        after = model.to_dict()
        after["definitions"]["K"].update(source="x' = u\ny = 2*x\n", initial_state={"x": 0},
                                          outputs=["y", "z"], metadata={"added": None, "list": [1]})
        incoming = Diagram.from_dict(after)
        changes = {c["path"]: c for c in preview(model, incoming, "K")["K"]["changes"]}
        self.assertEqual(changes[("source", 1)]["new"], "y = 2*x")
        self.assertEqual(changes[("source", 2)]["new"], "")
        self.assertNotIn(("source", 0), changes)
        self.assertEqual(changes[("initial_state", "x")]["old"], 1)
        self.assertEqual(changes[("outputs", 1)]["new"], "z")
        self.assertIs(changes[("metadata", "list", 0)]["old"], True)
        self.assertIsNone(changes[("metadata", "gone")]["old"])
        self.assertNotIn("new", changes[("metadata", "gone")])
        self.assertNotIn("old", changes[("metadata", "added")])
        changes[("metadata", "list", 1)]["old"]["a"] = 99
        self.assertEqual(model.to_dict(), before)
        self.assertEqual(incoming.to_dict(), after)

    def test_simultaneous_renames_preserve_instance_aliases_and_metadata(self):
        source = Diagram()
        source.add_starter("A", "constant")
        graph = Graph()
        graph.add_instance("A", "A")
        source.add_subsystem("B", graph, inputs={}, outputs={"A": ("A", "y")})
        data = source.to_dict()
        parent = data["definitions"]["B"]
        placed = parent["graph"]["instances"]
        parent["metadata"] = placed["duplicate"] = placed["A"]
        source = Diagram.from_dict(data)
        rename = MappingProxyType({"A": "B", "B": "__proto__"})
        empty = Diagram().to_dict()
        empty["root"]["instances"] = empty["definitions"]
        model = Diagram.from_dict(empty)
        self.assertEqual(model.import_definition(source, "B", rename=rename), ("B", "__proto__"))
        self.assertEqual(model.to_dict()["root"], empty["root"])
        copied = model.to_dict()["definitions"]["__proto__"]
        self.assertEqual(copied["metadata"], placed["A"])
        self.assertEqual(copied["bindings"], parent["bindings"])
        self.assertEqual([item["definition"] for item in copied["graph"]["instances"].values()], ["B", "B"])
        self.assertEqual(source.to_dict(), data)
        self.assertEqual(model.import_definition(source, "B", rename=rename), ())

    def test_invalid_mapping_and_unresolved_references_are_atomic(self):
        model = Diagram()
        model.root.add_instance("old", "Spare")
        graph = Graph()
        graph.add_instance("old", "Pending")
        model.add_subsystem("Unplaced", graph, inputs={}, outputs={})
        before = model.to_dict()
        source = Diagram.load(STATION)
        for rename in ([], {"outside": "other"}, {"Pump": None}, {"Pump": "\ufeff "}, {"Pump": "\ud800"},
                       {"Pump": "Constant"}, {"Pump": "same", ASSEMBLY: "same"},
                       {"Pump": "Spare"}, {"Pump": "Pending"}):
            for action in (model.preview_definition_import, model.import_definition):
                with self.subTest(rename=rename, action=action), self.assertRaises(ValueError):
                    action(source, ASSEMBLY, rename=rename)
                self.assertEqual(model.to_dict(), before)
        source.add_starter("Spare", "constant")
        self.assertEqual(model.import_definition(source, "Spare"), ("Spare",))

    def test_renaming_does_not_bypass_project_variable_checks(self):
        source = ROOT / "tests" / "fixtures" / "project_variables.json"
        model = Diagram()
        name = "gain/β[1]"
        rename = {"K": name, "Shared": "Shared v2"}
        model.set_project_variable(name, 2)
        self.assertEqual(preview(model, source, "Shared", rename)["K"]["id"], name)
        model.set_project_variable(name, 3)
        before = model.to_dict()
        for action in (model.preview_definition_import, model.import_definition):
            with self.assertRaisesRegex(ValueError, "project variable value conflicts"):
                action(source, "Shared", rename=rename)
        self.assertEqual(model.to_dict(), before)

    def test_path_limits_do_not_misclassify_unvisited_graphs_as_unused(self):
        model = Diagram()
        model.add_starter("K", "constant")
        previous = "K"
        for level in range(15):
            graph = Graph()
            graph.add_instance("a", previous)
            graph.add_instance("b", previous)
            previous = str(level)
            model.add_subsystem(previous, graph, inputs={}, outputs={})
        model.root.add_instance("a", previous)
        model.root.add_instance("z", "Later")
        model.add_subsystem("Later", graph, inputs={}, outputs={})
        rows = preview(model, model, "Later")
        self.assertEqual(len(rows["K"]["uses"]), 512)
        self.assertTrue(rows["K"]["truncated"])
        self.assertTrue(rows["Later"]["truncated"])
        self.assertEqual(rows["13"]["unplaced"], [])
