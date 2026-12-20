"""Exercise the public Python API against the built rt-sym server."""

import json
import math
import os
import queue
import socket
import stat
import subprocess
import sys
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import FrozenInstanceError
from importlib import resources
from pathlib import Path
from tempfile import TemporaryDirectory
from types import MappingProxyType
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from rt_sym import (
    Batch,
    BatchInterrupted,
    BatchSuperseded,
    BlockLibrary,
    Client,
    Diagram,
    ExperimentPlan,
    FrameReading,
    Graph,
    LibraryEntry,
    ProtocolError,
    RecordedFrame,
    RunFailed,
    ServerError,
    Snapshot,
    StarterCount,
    StepInterval,
    TraceResetError,
    TransportError,
)
from rt_sym.dc_motor import build_dc_motor
from rt_sym.pilot import build_pilot
from rt_sym.three_reservoir_station import RESERVOIRS, verify_checkpoint_branch, verify_station

ROOT = Path(__file__).resolve().parents[1]
SERVER = Path(os.environ.get("RT_SYM_SERVER", ROOT / "target" / "debug" / "rt-sym-server")).resolve()


@contextmanager
def server(*, tcp=True, socket_path=None):
    args = [str(SERVER)]
    if tcp:
        args.extend(["--listen", "127.0.0.1:0"])
    if socket_path is not None:
        args.extend(["--unix-socket", str(socket_path)])
    if not SERVER.is_file():
        raise RuntimeError("build the server first with cargo build --locked --bin rt-sym-server")
    process = subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    endpoints = queue.Queue()

    def read_endpoint():
        for _ in range(int(tcp) + int(socket_path is not None)):
            endpoints.put(process.stdout.readline().strip())

    startup = threading.Thread(target=read_endpoint, daemon=True)
    startup.start()
    try:
        endpoint = endpoints.get(timeout=10) if tcp else None
        if tcp and not endpoint.startswith("http://127.0.0.1:"):
            raise RuntimeError(f"server did not publish a TCP address: {endpoint!r}")
        if socket_path is not None:
            actual = endpoints.get(timeout=10)
            if actual != f"unix:{socket_path}":
                raise RuntimeError(f"server did not publish its socket: {actual!r}")
        yield endpoint
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        startup.join(timeout=1)
        process.stdout.close()
        process.stderr.close()


class TestBlockLibrary(unittest.TestCase):
    def test_hydraulic_starters_keep_symbols_and_independent_overrides_through_diagram_interchange(self):
        model = Diagram()
        cases = (
            ("Storage", "hydraulic_tank", "tank", {"area": 2}, {"h": 1}, {"area": 4}),
            ("Booster", "hydraulic_pump", "pump", {"shutoff_head": 4, "r": 2}, {}, {"r": 0.5}),
            ("Bypass", "hydraulic_valve", "gate_valve", {"r": 3}, {}, {"r": 1.25}),
            ("Supply pipe", "hydraulic_resistance", "hydraulic_resistance", {"r": 6}, {}, {"r": 1.5}),
        )
        for name, starter, _, parameters, initial_state, overrides in cases:
            model.add_starter(name, starter, parameters=parameters, initial_state=initial_state)
            model.root.add_instance(f"{name} / A", name, parameters=overrides)
            model.root.add_instance(f"{name} / B", name)
        saved = json.loads(json.dumps(model.to_dict()))
        self.assertEqual(saved["version"], 1)
        for name, starter, symbol, parameters, initial_state, overrides in cases:
            definition = saved["definitions"][name]
            appearance = {"starter": starter, "symbol": symbol}
            if symbol == "tank":
                appearance["binding"] = {"kind": "output", "member": "h"}
                appearance["tank_scale"] = {"minimum": "0", "maximum": "3", "unit": "m"}
            self.assertEqual(definition["appearance"], appearance)
            self.assertNotIn("hints", definition)
            self.assertEqual(definition["parameters"], parameters)
            self.assertEqual(definition["initial_state"], initial_state)
            self.assertEqual(saved["root"]["instances"][f"{name} / A"]["parameters"], overrides)
            self.assertEqual(saved["root"]["instances"][f"{name} / B"]["parameters"], {})
        self.assertEqual(Diagram.from_dict(saved).to_dict(), saved)

    def test_offline_catalog_matches_packaged_defaults_and_count_options(self):
        diagram = Diagram()
        self.assertIsInstance(diagram.library, BlockLibrary)
        self.assertEqual(diagram.library.sections(),
                         ("Basic", "Logic", "Electrical", "Hydraulics", "Servers", "Document definitions"))
        self.assertEqual(
            [entry.id for entry in diagram.library.entries(section="hydraulics", kind="starter")],
            ["hydraulic_tank", "hydraulic_pump", "hydraulic_valve", "hydraulic_resistance"],
        )
        self.assertEqual(diagram.library.entries(section="Electrical"), ())
        self.assertEqual(diagram.library.entries(section="Servers"), ())
        self.assertEqual(diagram.library.entries(kind="definition"), ())
        catalog = json.loads(resources.files("rt_sym").joinpath("block_library.json").read_text(encoding="utf-8"))
        self.assertEqual(len(diagram.library.entries(section=" BASIC ", kind="starter")), 15)
        self.assertEqual(
            [entry.id for entry in diagram.library.entries(section=" logic ", kind="starter")],
            ["logic_and", "logic_or", "logic_not", "comparison", "switch",
             "hysteresis_relay", "sr_latch", "on_delay_timer"],
        )
        entries = diagram.library.entries(kind="starter")
        self.assertEqual(len(entries), 27)
        self.assertEqual([entry.id for entry in entries], [entry["id"] for entry in catalog["starters"]])
        for row, entry in zip(catalog["starters"], entries):
            self.assertIsInstance(entry, LibraryEntry)
            self.assertEqual(entry.definition, row["definition"])
            self.assertEqual(entry.label, row["label"])
            diagram.add_starter(f"default-{entry.id}", entry.id)
            self.assertEqual(diagram.library.get("definition", f"default-{entry.id}").definition, row["definition"])
            if entry.count:
                self.assertIsInstance(entry.count, StarterCount)
                self.assertEqual((entry.count.default, entry.count.min, entry.count.max), (2, 1, 1000))
                for size in (1, 12, 1000):
                    name = f"{entry.id}-{size}"
                    diagram.add_starter(name, entry.id, **{entry.count.name: size})
                    ports = diagram.library.get("definition", name).definition[row["count"]["side"]]
                    self.assertEqual(ports, [f"{row['count']['prefix']}{i}" for i in range(1, size + 1)])
        entries[0].definition["parameters"]["value"] = 99
        self.assertEqual(diagram.library.get("starter", "constant").definition["parameters"]["value"], 1)

    def test_section_normalization_uses_exact_ids_and_does_not_edit_saved_metadata(self):
        seed = Diagram()
        seed.add_starter("gain", "gain")
        for name in ("a / unit", "b. unit", "invalid", "standard", "clear"):
            seed.add_starter(name, "constant")
        document = seed.to_dict()
        definitions = document["definitions"]
        definitions["gain"]["appearance"] = {"custom": {"parts": [1, 2]}}
        definitions["a / unit"]["library_section"] = "\ufeff Custom Drives  "
        definitions["b. unit"]["library_section"] = "cUSTOM dRIVES"
        definitions["invalid"]["library_section"] = "bad\nsection"
        definitions["standard"]["library_section"] = "eLECTRICAL"
        definitions["clear"]["library_section"] = "document DEFINITIONS"
        diagram = Diagram.from_dict(document)
        old = diagram.to_dict()
        self.assertEqual(diagram.library.sections()[-1], "Custom Drives")
        self.assertEqual(
            [entry.id for entry in diagram.library.entries(section="custom drives")],
            ["a / unit", "b. unit"],
        )
        self.assertEqual(diagram.library.get("definition", "standard").section, "Electrical")
        self.assertEqual(diagram.library.get("definition", "invalid").section, "Document definitions")
        self.assertEqual(diagram.library.get("definition", "clear").section, "Document definitions")
        with self.assertRaises(KeyError):
            diagram.library.get("starter", "Gain")
        with self.assertRaises(KeyError):
            diagram.library.get("definition", "a/unit")
        starter = diagram.library.get("starter", "gain")
        saved = diagram.library.get("definition", "gain")
        self.assertNotIn("appearance", starter.definition)
        saved.definition["appearance"]["custom"]["parts"].append(3)
        self.assertEqual(diagram.to_dict(), old)

    def test_invalid_options_are_atomic_and_instance_overrides_are_independent(self):
        diagram = Diagram()
        diagram.add_starter("gain", "gain", parameters={"gain": 2})
        diagram.add_starter("controller", "pid", parameters={"kp": 5}, initial_state={"integral": 2})
        diagram.root.add_instance("meter", "gain", parameters={"gain": 3})
        diagram.root.add_instance("other", "gain")
        before = diagram.to_dict()
        for count in (0, 1001, 1.5, 12.0, True, "12", float("inf"), None):
            for id, option in (("scope", "channels"), ("mux", "width"), ("demux", "width")):
                with self.subTest(id=id, count=count), self.assertRaises(ValueError):
                    diagram.add_starter("rejected", id, **{option: count})
        for options in (
            {"parameters": {"other": 1}}, {"initial_state": {"x": 1}}, {"channels": 1}, {"width": 1},
            {"count": 1}, {"parameters": {"gain": True}}, {"parameters": {"gain": "2"}},
            {"parameters": {"gain": float("inf")}}, {"parameters": {"gain": float("nan")}},
            {"parameters": {"gain": 10**400}}, {"parameters": {"gain": 2**53 + 1}}, {"parameters": []},
        ):
            with self.subTest(options=options), self.assertRaises(ValueError):
                diagram.add_starter("rejected", "gain", **options)
        with self.assertRaises(ValueError):
            diagram.add_starter("gain", "constant")
        with self.assertRaises(KeyError):
            diagram.add_starter("rejected", "Gain")
        self.assertEqual(diagram.to_dict(), before)
        self.assertEqual(before["root"]["instances"]["meter"]["parameters"]["gain"], 3)
        self.assertEqual(before["root"]["instances"]["other"]["parameters"], {})
        self.assertEqual(diagram.library.get("definition", "gain").definition["parameters"]["gain"], 2)
        self.assertEqual(diagram.library.get("starter", "gain").definition["parameters"]["gain"], 1)

    def test_pump_tank_example_uses_catalog_defaults_and_follows_the_level_curve(self):
        path = ROOT / "examples" / "pump_tank.json"
        starters = Diagram()
        starters.add_starter("Drive", "constant")
        starters.add_starter("Pump", "hydraulic_pump")
        starters.add_starter("Tank", "hydraulic_tank")
        starters.add_starter("Valve", "hydraulic_valve")
        starters.add_starter("Level", "scope", channels=1)
        with server() as base:
            with urlopen(f"{base}/editor/examples/pump-tank.json", timeout=5) as response:
                self.assertEqual(response.headers.get_content_type(), "application/json")
                self.assertEqual(response.read(), path.read_bytes())
            diagram = Diagram.load(path)
            saved = diagram.to_dict()
            self.assertEqual(saved["definitions"], starters.to_dict()["definitions"])
            tank = saved["root"]["instances"]["Tank"]
            self.assertEqual(tank["parameters"], {"area": 2})
            self.assertEqual(tank["initial_state"], {"h": 1})
            run = Client(base_url=base).create_run(diagram, step_size=1 / 256, solver="rk4")
            self.assertEqual(run.advance(1024).sample_count, 1025)
            for second in range(5):
                sample = run.sample(second * 256)
                self.assertEqual(sample.time, second)
                self.assertAlmostEqual(sample.signal("Tank", "h"), 2 - math.exp(-0.75 * second), delta=1e-10)

    def test_server_serves_the_packaged_catalog_and_reused_motor_controller_matches(self):
        diagram = Diagram.load(ROOT / "examples" / "dc_motor.json")
        entry = diagram.library.get("definition", "Speed control")
        self.assertEqual(entry.definition["inputs"], ["speed ref", "speed"])
        diagram.root.add_instance("Speed control replay", entry.id)
        diagram.root.connect(("Position Loop", "speed ref"), ("Speed control replay", "speed ref"))
        diagram.root.connect(("DC Motor", "speed"), ("Speed control replay", "speed"))
        with server() as base:
            with urlopen(f"{base}/editor/block-library.json", timeout=5) as response:
                self.assertEqual(response.headers.get_content_type(), "application/json")
                self.assertEqual(response.read(), resources.files("rt_sym").joinpath("block_library.json").read_bytes())
            run = Client(base_url=base).create_run(diagram, step_size=1 / 1024, solver="rk4")
            run.advance(384)
            sample = run.sample(384)
            self.assertEqual(sample.time, 0.375)
            original = sample.signal("Speed Loop", "amps ref")
            replay = sample.signal("Speed control replay", "amps ref")
            self.assertEqual(original, replay)
            self.assertAlmostEqual(original, 0.3623003697046538, delta=1e-12)


def controllers():
    diagram = Diagram()
    diagram.add_builtin("constant", "constant", parameters={"value": 1})
    diagram.add_builtin("gain", "gain", inputs=["u"], parameters={"gain": 1})
    diagram.add_builtin("integrator", "integrator", inputs=["u"], initial_state={"x": 0})
    diagram.add_equation(
        "force_probe", "y = u * scale",
        inputs=["u"], outputs=["y"], parameters={"scale": 2},
    )
    graph = Graph()
    graph.add_instance("gain", "gain")
    graph.add_instance("accumulator", "integrator", initial_state={"x": 4})
    graph.add_instance("probe", "force_probe", parameters={"scale": 3})
    graph.connect(("gain", "y"), ("accumulator", "u"))
    diagram.add_subsystem(
        "controller", graph,
        inputs={"error": [("gain", "u"), ("probe", "u")]},
        outputs={"value": ("accumulator", "y"), "probe": ("probe", "y")},
    )
    diagram.root.add_instance("source.left", "constant")
    diagram.root.add_instance("source.right", "constant")
    diagram.root.set_parameter("source.right", "value", 2)
    for side in ("left", "right"):
        diagram.root.add_instance(side, "controller")
        diagram.root.connect((f"source.{side}", "y"), (side, "error"))
    return diagram


class TestSavedDefinitionImport(unittest.TestCase):
    def source(self):
        return Diagram.load(ROOT / "examples" / "dc_motor.json")

    def test_path_import_and_both_solvers_after_the_source_is_deleted(self):
        data = self.source().to_dict()
        data["definitions"]["unrelated"] = {"kind": "subsystem", "graph": {"instances": {
            "bad": {"definition": "missing"}
        }}}
        data["root"]["instances"]["also unrelated"] = {"definition": "missing"}
        with TemporaryDirectory() as folder:
            source = Path(folder) / "original.json"
            destination = Path(folder) / "copy.json"
            data["definitions"]["unrelated"]["extra"] = "1e400"
            source.write_text(json.dumps(data).replace('"1e400"', "1e400"), encoding="utf-8")
            model = Diagram()
            self.assertEqual(model.import_definition(source, "Speed control"), ("Difference", "PID", "Speed control"))
            self.assertFalse(model.to_dict()["root"]["instances"])
            for name, value, port in (("ref", 2, "speed ref"), ("actual", .5, "speed")):
                model.add_starter(name, "constant", parameters={"value": value})
                model.root.add_instance(name, name)
                model.root.connect((name, "y"), ("controlled", port))
            model.root.add_instance("controlled", "Speed control")
            model.save(destination)
            source.unlink()
            model = Diagram.load(destination)
        with server() as endpoint:
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = Client(base_url=endpoint).create_run(model, step_size=1 / 1024, solver=solver)
                    self.assertAlmostEqual(run.sample(0).signal("controlled", "amps ref"), .45, delta=1e-12)
                    run.advance(256)
                    self.assertAlmostEqual(run.sample(256).signal("controlled", "amps ref"), 1.575, delta=1e-12)

    def test_nested_copies_exact_id_metadata_and_layout_and_reuses_unordered_keys(self):
        source = self.source()
        graph = Graph()
        graph.add_instance("first / drive", "Speed control")
        graph.add_instance("second.drive", "Speed control")
        source.add_subsystem("__proto__", graph, inputs={}, outputs={"display": ("second.drive", "amps ref")})
        data = source.to_dict()
        outer = data["definitions"]["__proto__"]
        outer["library_section"] = " hydraulics  "
        outer["appearance"] = {"symbol": "pump", "custom": {"parts": [True, 2]}}
        data["layout"]["subsystems"]["__proto__"] = {
            "first / drive": {"x": 4.5, "y": 8}, "missing": {"x": 1, "y": 1},
        }
        data["layout"]["compact"] = {"subsystems": {"__proto__": {
            "second.drive": {"x": 21, "y": 31}, "first / drive": {"x": True, "y": 2},
        }}}
        source = Diagram.from_dict(data)
        target = Diagram()
        names = target.import_definition(source, "__proto__")
        self.assertEqual(names, ("Difference", "PID", "Speed control", "__proto__"))
        result = target.to_dict()
        self.assertEqual(result["definitions"]["__proto__"]["library_section"], "Hydraulics")
        self.assertEqual(result["definitions"]["__proto__"]["graph"], outer["graph"])
        self.assertEqual(result["definitions"]["__proto__"]["appearance"], outer["appearance"])
        self.assertEqual(result["layout"]["subsystems"]["__proto__"], {"first / drive": {"x": 4.5, "y": 8}})
        self.assertEqual(result["layout"]["compact"]["subsystems"]["__proto__"], {"second.drive": {"x": 21, "y": 31}})
        reversed_outer = dict(reversed(tuple(outer.items())))
        data["definitions"]["__proto__"] = reversed_outer
        self.assertEqual(target.import_definition(Diagram.from_dict(data), "__proto__"), ())
        for wrong, expected in (([1, 2], "definition conflict"), ([2, True], "definition conflict")):
            reversed_outer["appearance"]["custom"]["parts"] = wrong
            with self.assertRaisesRegex(ValueError, expected):
                target.import_definition(Diagram.from_dict(data), "__proto__")
            self.assertEqual(target.to_dict(), result)
        self.assertEqual(source.to_dict()["definitions"]["__proto__"]["appearance"]["custom"]["parts"], [True, 2])

    def test_new_definition_does_not_inherit_discarded_positions(self):
        data = self.source().to_dict()
        data.pop("layout")
        source = Diagram.from_dict(data)
        model = Diagram().to_dict()
        for layout in (model.setdefault("layout", {}), model["layout"].setdefault("compact", {})):
            layout["subsystems"] = {"Speed control": {"Error": {"x": 321, "y": 456}},
                                    "keep": {"old": {"x": 25, "y": 3}}}
            layout["custom"] = "keep"
        target = Diagram.from_dict(model)
        self.assertEqual(len(target.import_definition(source, "Speed control")), 3)
        self.assertEqual(target.import_definition(source, "Speed control"), ())
        full = target.to_dict()["layout"]
        for layout in (full, full["compact"]):
            self.assertEqual(layout["subsystems"], {"keep": {"old": {"x": 25, "y": 3}}})
            self.assertEqual(layout["custom"], "keep")

    def test_binary64_comparison_preserves_exact_saved_values(self):
        data = Diagram().to_dict()
        definition = Diagram().library.get("starter", "constant").definition
        original = 2**53 + 1
        definition["appearance"] = {"extra": [original]}
        data["definitions"]["Pump / 配管"] = definition
        data["definitions"]["unused"] = {**definition, "note": {"huge_integer": 10**310}}
        source = Diagram.from_dict(data)
        target = Diagram()
        self.assertEqual(target.import_definition(source, "Pump / 配管"), ("Pump / 配管",))
        self.assertEqual(target.library.get("definition", "Pump / 配管").definition["appearance"]["extra"],
                         [original])
        definition["appearance"]["extra"] = [original - 1]
        self.assertEqual(target.import_definition(Diagram.from_dict(data), "Pump / 配管"), ())
        definition["appearance"]["extra"] = [10**310]
        malformed_target = Diagram.from_dict(data)
        with self.assertRaisesRegex(ValueError, "definition conflict"):
            malformed_target.import_definition(source, "Pump / 配管")
        with self.assertRaisesRegex(ValueError, "finite binary64 range"):
            target.import_definition(source, "unused")
        with TemporaryDirectory() as folder:
            path = Path(folder) / "source.json"
            path.write_text(json.dumps(source.to_dict(), ensure_ascii=False), encoding="utf-8-sig")
            self.assertEqual(target.import_definition(path, "Pump / 配管"), ())
            with self.assertRaisesRegex(ValueError, "finite binary64 range"):
                target.import_definition(path, "unused")

    def test_invalid_utf8_file_does_not_replace_id_bytes(self):
        source = Diagram()
        source.add_starter("pump / �", "constant")
        target = Diagram()
        before = target.to_dict()
        encoded = json.dumps(source.to_dict(), ensure_ascii=False).encode("utf-8")
        with TemporaryDirectory() as folder:
            path = Path(folder) / "source.json"
            path.write_bytes(encoded.replace("�".encode("utf-8"), b"\xff"))
            with self.assertRaises(UnicodeDecodeError):
                target.import_definition(path, "pump / �")
            self.assertEqual(target.to_dict(), before)

    def test_dependency_and_layout_conflicts_and_invalid_closures_are_atomic(self):
        from copy import deepcopy

        source = self.source()
        target = Diagram()
        target.import_definition(source, "Speed control")
        before = target.to_dict()
        raw = source.to_dict()
        for case in ("dependency", "layout", "missing", "cycle", "undeclared", "nonfinite",
                     "metadata", "non_utf8_metadata", "endpoint", "driver", "vector"):
            data = deepcopy(raw)
            definitions = data["definitions"]
            speed = definitions["Speed control"]
            graph = speed["graph"]
            if case == "dependency":
                definitions["PID"]["parameters"]["kp"] += 1
                expected = "definition conflict.*PID"
            elif case == "layout":
                data["layout"]["compact"] = {"subsystems": {"Speed control": {"Error": {"x": 23, "y": 11}}}}
                expected = "compact layout conflict"
            elif case == "missing":
                del definitions["PID"]
                expected = "missing definition"
            elif case == "cycle":
                graph["instances"]["PID"]["definition"] = "Speed control"
                expected = "recursive dependency"
            elif case == "undeclared":
                graph["instances"]["PID"]["initial_state"]["nope"] = 1
                expected = "undeclared initial_state"
            elif case == "nonfinite":
                graph["instances"]["PID"]["parameters"]["kp"] = float("inf")
                expected = "invalid parameters"
            elif case in ("metadata", "non_utf8_metadata"):
                bad_value = float("inf") if case == "metadata" else "\ud800"
                speed["appearance"] = {"custom": [{"extra": bad_value}]}
                expected = "invalid JSON data"
            elif case == "endpoint":
                graph["connections"][0]["source"]["port"] = "ref"
                expected = "unknown output"
            elif case == "driver":
                speed["bindings"]["inputs"]["speed ref"].append(
                    deepcopy(speed["bindings"]["inputs"]["speed ref"][0]))
                expected = "more than one driver"
            else:
                definitions["Route"] = Diagram().library.get("starter", "mux").definition
                graph["instances"]["Route"] = {"definition": "Route", "parameters": {}, "initial_state": {}}
                graph["connections"][0]["source"] = {"instance": "Route", "port": "y"}
                expected = "shape mismatch"
            with self.subTest(case=case), self.assertRaisesRegex(ValueError, expected):
                target.import_definition(Diagram.from_dict(data), "Speed control")
            self.assertEqual(target.to_dict(), before)


class PythonClientTests(unittest.TestCase):
    def test_freeze_is_controller_only_live_state_and_preserves_accepted_rows(self):
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(build_pilot(), 0.125, solver="rk4")
            before = run.advance(2)
            held = run.set_frozen("plant", True, generation=before.generation)
            self.assertEqual(held.frozen_paths, (("plant",),))
            self.assertEqual(held.time, before.time)
            after = run.advance(2)
            self.assertEqual(after.frozen_paths, held.frozen_paths)
            self.assertEqual(after.state("plant", "q"), held.state("plant", "q"))
            self.assertEqual(run.observer().snapshot().frozen_paths, held.frozen_paths)
            self.assertEqual(run.observer().sample(after.sample_count - 1).signal("plant", "q"),
                             held.signal("plant", "q"))
            released = run.set_frozen(("plant",), False, generation=after.generation)
            self.assertEqual(released.frozen_paths, ())
            self.assertEqual(released.sample_count, after.sample_count)

    def test_sampled_signal_authoring_round_trips_numeric_indices_and_overrides(self):
        model = Diagram()
        model.add_sampled_signal("command", ((index - 3, index * -7) for index in range(13)), interpolation="hold")
        model.root.add_instance("source", "command", parameters={"v10": 100, "t12": 10})
        data = model.to_dict()
        params = data["definitions"]["command"]["parameters"]
        data["definitions"]["command"]["parameters"] = dict(sorted(params.items(), reverse=True))
        with TemporaryDirectory() as root:
            path = Path(root) / "profile.json"
            Diagram.from_dict(data).save(path)
            reopened = Diagram.load(path)
        self.assertEqual(reopened.to_dict(), data)
        self.assertEqual([(params[f"t{i}"], params[f"v{i}"]) for i in (2, 10, 12)],
                         [(-1, -14), (7, -70), (9, -84)])
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(reopened, 1)
            run.advance(10)
            rows = run.observer().samples(signals=[("source", "y")]).samples
            self.assertEqual([(rows[i].time, rows[i].signal("source", "y")) for i in (7, 9, 10)],
                             [(7, 100), (9, -77), (10, -84)])
            reopened.root.set_parameter("source", "t12", 7)
            with self.assertRaisesRegex(ServerError, r"source.*effective.*row 13 \(t12\)"):
                Client(base_url=endpoint).create_run(reopened, 1)
        for points, mode, error in [
            ([], "linear", "at least one"),
            ([(0, 1)], "nearest", "interpolation"),
            ([(0,)], "linear", "row 1 requires"),
            ([(0, math.inf)], "linear", "row 1 value"),
            ([(math.nan, 1)], "hold", "row 1 time"),
            ([(False, 1)], "hold", "row 1 time"),
            ([(0, 1), (0, 2)], "linear", "row 2.*increasing"),
            ([(0, 1), (-1, 2)], "hold", "row 2.*increasing"),
            ([(2**53, 0), (2**53 + 1, 1)], "hold", "row 2.*increasing"),
        ]:
            with self.subTest(points=points, mode=mode):
                with self.assertRaisesRegex(ValueError, error):
                    Diagram().add_sampled_signal("invalid", points, interpolation=mode)

    def test_sampled_signal_modes_follow_fixed_solver_trials_and_remain_fixed_while_paused(self):
        fixture = Diagram.load(ROOT / "tests" / "fixtures" / "sampled_signal_integrator.json")
        source = ("wave", "source")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for mode, middle, euler, rk4 in [
                ("linear", 4, [0, 1, 3, 1], [0, 7/6, 19/6, 7/6]),
                ("hold", 2, [0, 1, 2, 0], [0, 1, 17/6, 5/6]),
            ]:
                model = fixture.to_dict()
                profile = Diagram()
                profile.add_sampled_signal("profile", [(0.25, 2), (0.75, 6), (1, -4)], interpolation=mode)
                model["definitions"]["profile"] = profile.to_dict()["definitions"]["profile"]
                diagram = Diagram.from_dict(model)
                for solver, integral in [("euler", euler), ("rk4", rk4)]:
                    with self.subTest(solver=solver, mode=mode):
                        quarter = client.create_run(diagram, 0.25, solver=solver)
                        quarter.advance(6)
                        rows = quarter.observer().samples(signals=[(source, "y")]).samples
                        self.assertEqual([row.time for row in rows], [0, .25, .5, .75, 1, 1.25, 1.5])
                        self.assertEqual([row.signal(source, "y") for row in rows], [2, 2, middle, 6, -4, -4, -4])
                        run = client.create_run(diagram, 0.5, solver=solver)
                        end = run.advance(3)
                        run.pause()
                        selection = [(source, "y"), ("wave", "y"), ("integral", "y"), ("other", "y")]
                        recorded = run.observer().samples(signals=selection).samples
                        self.assertEqual([row.time for row in recorded], [0, .5, 1, 1.5])
                        for index, row in enumerate(recorded):
                            self.assertEqual(row.signal(source, "y"), [2, middle, -4, -4][index])
                            self.assertEqual(row.signal("wave", "y"), row.signal(source, "y"))
                            self.assertAlmostEqual(row.signal("integral", "y"), integral[index], delta=1e-12)
                        self.assertAlmostEqual(end.state("integral", "x"), integral[-1], delta=1e-12)
                        for member in ("interpolation", "t0", "v0"):
                            with self.assertRaisesRegex(ServerError, rf"wave.*source.*{member}.*fixed") as rejected:
                                run.edit_parameter(source, member, 1)
                            self.assertEqual(rejected.exception.status, 422)
                        self.assertEqual(run.edit_parameter("other", "value", 8).signal("other", "y"), 8)
                        self.assertEqual(run.observer().samples(signals=selection).samples, recorded)
                        restarted = run.restart()
                        self.assertEqual((restarted.time, restarted.signal(source, "y"), restarted.state("integral", "x")), (0, 2, 0))

    def test_sine_source_is_sampled_at_solver_times_and_paused_edits_keep_accepted_rows(self):
        model = Diagram()
        model.add_builtin("sine", "sine", parameters={"amplitude": 3, "frequency": 1, "phase": 0, "offset": 2})
        inner = Graph()
        inner.add_instance("sine", "sine")
        model.add_subsystem("wave", inner, inputs={}, outputs={"y": ("sine", "y")})
        model.add_builtin("integrator", "integrator", inputs=["u"], initial_state={"x": 0})
        model.root.add_instance("wave", "wave")
        model.root.add_instance("integral", "integrator")
        model.root.connect(("wave", "y"), ("integral", "u"))
        fixture = Diagram.load(ROOT / "tests" / "fixtures" / "sine_integrator.json")
        self.assertEqual(model.to_dict(), fixture.to_dict())
        wave = ("wave", "sine")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver, first, edited in [("euler", 1, 0.5), ("rk4", 2, 3)]:
                with self.subTest(solver=solver):
                    quarter = client.create_run(model, 0.25, solver=solver)
                    quarter.advance(4)
                    values = quarter.observer().samples(signals=[(wave, "y")]).samples
                    self.assertEqual([sample.time for sample in values], [0, 0.25, 0.5, 0.75, 1])
                    for sample, expected in zip(values, [2, 5, 2, -1, 2]):
                        self.assertAlmostEqual(sample.signal(wave, "y"), expected, delta=1e-12)
                    run = client.create_run(model, 0.5, solver=solver)
                    first_boundary = run.advance(1)
                    self.assertEqual(first_boundary.time, 0.5)
                    self.assertAlmostEqual(first_boundary.state("integral", "x"), first, delta=1e-12)
                    self.assertAlmostEqual(first_boundary.signal(wave, "y"), 2, delta=1e-12)
                    both = run.advance(1)
                    self.assertEqual(both.time, 1)
                    self.assertAlmostEqual(both.state("integral", "x"), 2, delta=1e-12)
                    run.restart()
                    run.advance(1)
                    run.pause()
                    selection = [(wave, "y"), ("integral", "y")]
                    old = run.observer().samples(signals=selection).samples
                    changed = run.edit_parameter(wave, "phase", math.pi / 2)
                    self.assertAlmostEqual(changed.signal(wave, "y"), -1, delta=1e-12)
                    self.assertAlmostEqual(changed.state("integral", "x"), first, delta=1e-12)
                    with self.assertRaisesRegex(ServerError, r"wave.*sine.*frequency.*nonnegative") as error:
                        run.edit_parameter(wave, "frequency", -1)
                    self.assertEqual(error.exception.status, 422)
                    self.assertEqual(run.snapshot(), changed)
                    self.assertEqual(run.observer().samples(signals=selection).samples, old)
                    self.assertAlmostEqual(run.advance(1).state("integral", "x"), edited, delta=1e-12)
                    reset = run.restart()
                    self.assertEqual((reset.time, reset.signal(wave, "y"), reset.state("integral", "x")), (0, 5, 0))

    def test_sine_overflowing_phase_edit_preserves_live_values_parameters_and_trace(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "sine_integrator.json")
        data = model.to_dict()
        h = 1.5 * math.ldexp(1, 1023)
        data["definitions"]["sine"]["parameters"] = {"amplitude": h, "offset": h, "frequency": 1, "phase": -math.pi / 2}
        wave = ("wave", "sine")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    model = Diagram.from_dict(data)
                    failing = client.create_run(model, 0.5, solver=solver)
                    with self.assertRaisesRegex(RunFailed, r"wave.*sine.*non-finite"):
                        failing.advance(1)
                    self.assertEqual(failing.snapshot().time, 0)
                    self.assertEqual(failing.snapshot().state("integral", "x"), 0)
                    self.assertEqual(len(failing.samples().samples), 1)

                    run = client.create_run(model, 0.125, solver=solver)
                    run.advance(1)
                    paused = run.pause()
                    accepted = run.samples().samples
                    with self.assertRaisesRegex(ServerError, r"wave.*sine.*non-finite") as rejected:
                        run.edit_parameter(wave, "phase", math.pi / 4)
                    self.assertEqual(rejected.exception.status, 422)
                    self.assertEqual(run.snapshot(), paused)
                    self.assertEqual(run.samples().samples, accepted)
                    self.assertEqual(run.edit_parameter(wave, "frequency", 2).signal(wave, "y"), h)

    def test_vector_feedback_uses_nested_lane_aliases_and_existing_scalar_reads(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "vector_feedback.json")
        with TemporaryDirectory() as directory:
            path = Path(directory) / "vector.json"
            model.save(path)
            self.assertEqual(Diagram.load(path).to_dict(), model.to_dict())
        with server() as endpoint:
            client = Client(base_url=endpoint)
            first = [("link", "bus[1]"), (("link", "pack"), "bus[1]"),
                     (("link", "pack", "join"), "y[1]"), (("left", "lanes"), "y1"), (("right", "lanes"), "y1")]
            second = [("link", "bus[2]"), (("link", "pack"), "bus[2]"),
                      (("link", "pack", "join"), "y[2]"), (("left", "lanes"), "y2"), (("right", "lanes"), "y2")]
            expected = [(3, -2), (2.5, 3), (3.25, 2.5), (3.875, 3.25), (4.6875, 3.875)]
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = client.create_run(model, 0.25, solver=solver)
                    finished = run.advance(4)
                    self.assertEqual(finished.state("integral", "x"), expected[-1][0])
                    rows = run.observer().samples(signals=first + second).samples
                    self.assertEqual([row.time for row in rows], [0, .25, .5, .75, 1])
                    for row, (x, d) in zip(rows, expected):
                        self.assertEqual([row.signal(path, port) for path, port in first], [x] * len(first))
                        self.assertEqual([row.signal(path, port) for path, port in second], [d] * len(second))
                    reset = run.restart()
                    self.assertEqual((reset.signal("link", "bus[1]"), reset.signal("link", "bus[2]")), expected[0])
                    self.assertEqual(run.advance(1).signal("link", "bus[2]"), 3)

    def test_vector_factories_preserve_twelve_numeric_lanes_shuffled_on_disk(self):
        model = Diagram()
        model.add_mux("mux", width=12)
        model.add_demux("demux", width=12)
        model.root.add_instance("mux", "mux")
        model.root.add_instance("demux", "demux")
        model.root.connect(("mux", "y"), ("demux", "u"))
        expected = [1, 2, 3, 4, 5, 2, 7, 8, 9, 10, 11, 12]
        for index, number in enumerate(expected, 1):
            source = f"source{number}"
            if index != 6:
                model.add_builtin(source, "constant", parameters={"value": number})
                model.root.add_instance(source, source)
            model.root.connect((source, "y"), ("mux", f"u{index}"))
        data = model.to_dict()
        data["definitions"]["mux"]["inputs"].reverse()
        data["definitions"]["demux"]["outputs"].reverse()
        data["root"]["connections"].reverse()
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(Diagram.from_dict(data), 0.25, solver="rk4")
            run.advance(2)
            observer = run.observer()
            full = observer.samples().samples
            selected = observer.samples(signals=[("mux", f"y[{i}]") for i in (2, 10, 12)]).samples
            self.assertEqual(len(full), len(selected))
            for values, projection in zip(full, selected):
                self.assertEqual(values.time, projection.time)
                for index, expected_value in enumerate(expected, 1):
                    self.assertEqual(values.signal("mux", f"y[{index}]"), expected_value)
                    self.assertEqual(values.signal("demux", f"y{index}"), expected_value)
                self.assertEqual(len(projection.signals), 3)
                self.assertEqual([projection.signal("mux", f"y[{i}]") for i in (2, 10, 12)], [2, 10, 12])

    def test_vector_constructor_bounds_and_duplicate_import_keep_legacy_scalar_shapes(self):
        for width in (True, 0, 1001, 2.5, "2"):
            for factory in (Diagram().add_mux, Diagram().add_demux):
                with self.assertRaisesRegex(ValueError, "width must be an integer"):
                    factory("vector", width=width)
        model = Diagram()
        model.add_mux("mux")
        model.add_demux("demux")
        for block, field, port in [
            ("mux", "inputs", "u1"), ("mux", "outputs", "y"),
            ("demux", "inputs", "u"), ("demux", "outputs", "y2"),
        ]:
            malformed = model.to_dict()
            malformed["definitions"][block][field].append(port)
            with self.assertRaisesRegex(ValueError, rf"{block}.*repeats.*{port}"):
                Diagram.from_dict(malformed)
        with self.assertRaisesRegex(ValueError, "repeats input port"):
            model.add_builtin("bad", "mux", inputs=["u1", "u1"])
        model.add_builtin("legacy", "gain", inputs=["u","u"], outputs=["y","y"], parameters={"gain":1})
        self.assertEqual(Diagram.from_dict(model.to_dict()).to_dict(), model.to_dict())

    def test_pid_named_states_and_paused_tuning_match_both_solvers(self):
        diagram = Diagram()
        diagram.add_builtin("source", "step", parameters={"before": 1, "after": 1, "time": 0.5})
        diagram.add_builtin(
            "controller", "pid", inputs=["u"],
            parameters={"kp": 2, "ki": 1, "kd": 0.5, "tau": 0.5},
            initial_state={"integral": 0, "filter": 0},
        )
        inner = Graph()
        inner.add_instance("pid", "controller")
        diagram.add_subsystem("axis", inner, inputs={"u": [("pid", "u")]}, outputs={"y": ("pid", "y")})
        diagram.root.add_instance("source", "source")
        diagram.root.add_instance("axis", "axis")
        diagram.root.connect(("source", "y"), ("axis", "u"))
        reference = Diagram.load(ROOT / "tests" / "fixtures" / "pid_controller.json")
        self.assertEqual(diagram.to_dict(), reference.to_dict())
        controller = ("axis", "pid")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver, f1, y1, y2 in [
                ("euler", 0.5, 11 / 4, 15 / 4),
                ("rk4", 151 / 384, 1097 / 384, 570385 / 147456),
            ]:
                with self.subTest(solver=solver):
                    run = client.create_run(diagram, 0.25, solver=solver)
                    self.assertEqual(run.snapshot().signal(controller, "y"), 3.0)
                    first = run.advance(1)
                    self.assertEqual((first.time, first.state(controller, "integral")), (0.25, 0.25))
                    self.assertAlmostEqual(first.state(controller, "filter"), f1, delta=1e-12)
                    self.assertAlmostEqual(first.signal(controller, "y"), y1, delta=1e-12)
                    run.pause()
                    signals = [(controller, "y"), ("axis", "y")]
                    accepted = run.observer().samples(signals=signals).samples
                    self.assertEqual([sample.time for sample in accepted], [0, 0.25])
                    self.assertEqual(accepted[1].signal(controller, "y"), accepted[1].signal("axis", "y"))
                    edit = run.edit_parameter(controller, "ki", 3)
                    self.assertAlmostEqual(edit.signal(controller, "y"), y1 + 0.5, delta=1e-12)
                    self.assertEqual(edit.states, first.states)
                    for tau, diagnostic in [(0, "positive finite tau"), (float.fromhex("0x0.0000000000001p-1022"), "non-finite")]:
                        with self.assertRaisesRegex(ServerError, rf"axis.*pid.*tau.*{diagnostic}") as error:
                            run.edit_parameter(controller, "tau", tau)
                        self.assertEqual(error.exception.status, 422)
                    self.assertEqual(run.snapshot(), edit)
                    self.assertEqual(run.observer().samples(signals=signals).samples, accepted)
                    second = run.advance(1)
                    self.assertEqual(second.time, 0.5)
                    self.assertAlmostEqual(second.signal(controller, "y"), y2, delta=1e-12)
                    run.pause()
                    run.edit_parameter(controller, "kd", 0)
                    held = run.advance(1)
                    self.assertEqual(held.state(controller, "filter"), second.state(controller, "filter"))
                    self.assertEqual(held.signal(controller, "y"), 2 + 3 * held.state(controller, "integral"))
                    run.pause()
                    reset = run.edit_parameter(controller, "kd", 0.5)
                    self.assertAlmostEqual(reset.signal(controller, "y"),
                                           held.signal(controller, "y") + 1 - held.state(controller, "filter"))
                    restart = run.restart()
                    self.assertEqual((restart.time, restart.generation, restart.signal(controller, "y")), (0, 1, 3))
                    self.assertEqual((restart.state(controller, "integral"), restart.state(controller, "filter")), (0, 0))
                    self.assertAlmostEqual(run.advance(1).signal(controller, "y"), y1 + 0.5, delta=1e-12)

    def test_transfer_function_authoring_and_companion_response_with_both_solvers(self):
        authored = Diagram()
        authored.add_builtin("source", "constant", parameters={"value": 1})
        authored.add_transfer_function("filter", numerator=[4, 14, 14], denominator=[2, 6, 4])
        branch = Graph()
        branch.add_instance("filter", "filter")
        authored.add_subsystem("branch", branch, inputs={"u": [("filter", "u")]},
                               outputs={"y": ("filter", "y")})
        authored.root.add_instance("source", "source")
        authored.root.add_instance("channel", "branch")
        authored.root.connect(("source", "y"), ("channel", "u"))
        standard = Diagram.load(ROOT / "tests" / "fixtures" / "transfer_function.json")
        self.assertEqual(authored.to_dict(), standard.to_dict())
        path = ("channel", "filter")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver, expected in [
                ("euler", (0, 0.5, 2.5)),
                ("rk4", (31 / 384, 89 / 384, 475 / 192)),
            ]:
                with self.subTest(solver=solver):
                    run = client.create_run(authored, 0.5, solver=solver)
                    finished = run.advance(1)
                    self.assertEqual(finished.time, 0.5)
                    for member, wanted in zip(("x0", "x1"), expected[:2]):
                        self.assertAlmostEqual(finished.state(path, member), wanted, delta=1e-12)
                    samples = run.observer().samples(signals=[(path, "y"), ("channel", "y")]).samples
                    self.assertEqual([sample.time for sample in samples], [0, 0.5])
                    self.assertEqual(samples[0].signal(path, "y"), 2)
                    self.assertAlmostEqual(samples[1].signal(path, "y"), expected[2], delta=1e-12)
                    self.assertEqual(samples[1].signal(path, "y"), samples[1].signal("channel", "y"))
                    run.pause()
                    before = run.snapshot()
                    with self.assertRaisesRegex(ServerError, r'channel.*filter.*fixed for this run') as rejected:
                        run.edit_parameter(path, "b2", 0)
                    self.assertEqual(rejected.exception.status, 422)
                    self.assertEqual(run.snapshot(), before)
                    self.assertAlmostEqual(run.edit_parameter("source", "value", 2).signal(path, "y"),
                                           expected[2] + 2, delta=1e-12)

    def test_transfer_function_preserves_leading_zeros_and_numeric_state_indices(self):
        authored = Diagram()
        authored.add_builtin("source", "constant", parameters={"value": 7})
        a = [1, 2, 0, 0, 0, 0, 0, 0, 0, 3, 0, 1]
        b = [0, 1, 0, 0, 0, 0, 0, 0, 0, 4, 0, 2]
        authored.add_transfer_function("filter", numerator=b, denominator=a, initial_state={"x2": 2, "x10": 5})
        authored.root.add_instance("driver", "source")
        authored.root.add_instance("filter", "filter")
        authored.root.connect(("driver", "y"), ("filter", "u"))
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "transfer.json"
            authored.save(path)
            model = Diagram.load(path)
        self.assertEqual(model.to_dict(), authored.to_dict())
        parameters = model.to_dict()["definitions"]["filter"]["parameters"]
        self.assertEqual([parameters[f"b{i}"] for i in range(11, -1, -1)], b)
        self.assertEqual([parameters[f"a{i}"] for i in range(11, -1, -1)], a)
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(model, 0.125)
            initial = run.snapshot()
            self.assertEqual(initial.signal("filter", "y"), 13)
            self.assertEqual(initial.state("filter", "x2"), 2)
            self.assertEqual(initial.state("filter", "x10"), 5)
            self.assertEqual(run.advance(1).state("filter", "x10"), 5 - 9 / 8)

    def test_transfer_function_python_helper_rejects_invalid_lists_and_states(self):
        model = Diagram()
        for numerator, denominator, initial, error in [
            ([], [1], None, "Numerator|numerator"),
            ([1], [0, 1], None, "leading denominator"),
            ([1, 0], [1], None, "degree"),
            ([float("inf")], [1], None, "finite"),
            ([1], [1, 1], {"x1": 3}, "undeclared initial state"),
        ]:
            with self.assertRaisesRegex(ValueError, error):
                model.add_transfer_function("filter", numerator=numerator, denominator=denominator,
                                            initial_state=initial)
        self.assertEqual(model.to_dict()["definitions"], {})

    def test_unit_delay_paused_feedback_uses_the_accepted_input_and_restarts_fresh(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "unit_delay_feedback.json")
        delay = ("memory", "lag")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = client.create_run(model, 0.25, solver=solver)
                    first = run.advance(1)
                    self.assertEqual((first.time, first.signal(delay, "y"), first.state("plant", "x")),
                                     (0.25, 2, 0.25))
                    run.pause()
                    edited = run.edit_parameter("gain", "gain", 3)
                    self.assertEqual((edited.signal(delay, "y"), edited.signal("gain", "y")), (2, 6))
                    with self.assertRaisesRegex(ServerError, r'memory.*lag.*fixed for this run.*Return to the draft') as error:
                        run.edit_parameter(delay, "initial", 3)
                    self.assertEqual(error.exception.status, 422)
                    self.assertEqual(run.snapshot(), edited)
                    for position in [0.75, 1.75]:
                        self.assertEqual(run.advance(1).state("plant", "x"), position)
                    selection = [(delay, "y"), ("gain", "y"), ("plant", "y")]
                    samples = run.observer().samples(signals=selection).samples
                    self.assertEqual([s.time for s in samples], [0, 0.25, 0.5, 0.75])
                    self.assertEqual([s.signal(delay, "y") for s in samples], [1, 2, 4, 12])
                    self.assertEqual([s.signal("gain", "y") for s in samples], [2, 4, 12, 36])
                    self.assertEqual([s.signal("plant", "y") for s in samples], [0, 0.25, 0.75, 1.75])
                    restart = run.restart()
                    self.assertEqual((restart.time, restart.generation, restart.sample_count), (0, 1, 1))
                    self.assertEqual((restart.signal(delay, "y"), restart.signal("gain", "y")), (1, 3))
                    run.advance(2)
                    samples = run.observer().samples(signals=selection).samples
                    self.assertEqual([s.signal(delay, "y") for s in samples], [1, 3, 9])

    def test_unit_delay_captures_the_accepted_weighted_state(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "unit_delay_decay.json")
        with server() as endpoint:
            for solver, last in [("euler", 0.5), ("rk4", 233 / 384)]:
                with self.subTest(solver=solver):
                    run = Client(base_url=endpoint).create_run(model, 0.5, solver=solver)
                    first = run.advance(1)
                    run.advance(1)
                    samples = run.observer().samples(signals=[("lag", "y")]).samples
                    self.assertEqual([s.time for s in samples], [0, 0.5, 1])
                    self.assertEqual([s.signal("lag", "y") for s in samples[:2]], [0, 1])
                    self.assertEqual(samples[-1].signal("lag", "y"), first.state("plant", "x"))
                    self.assertAlmostEqual(samples[-1].signal("lag", "y"), last, delta=1e-12)

    def test_transport_delay_ramp_through_a_resolved_subsystem_with_both_solvers(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "transport_delay.json")
        lag = ("actuator", "lag")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            with self.assertRaisesRegex(ServerError, r'actuator.*lag.*smaller than the requested step'):
                client.create_run(model, 0.5)
            for solver, positions in (
                ("euler", [0, 0, 0, 5 / 8, 7 / 4]),
                ("rk4", [0, 0, 7 / 16, 59 / 48, 133 / 48]),
            ):
                with self.subTest(solver=solver):
                    run = client.create_run(model, 0.25, solver=solver)
                    for position in positions[1:]:
                        self.assertAlmostEqual(run.advance(1).state("plant", "x"), position)
                    samples = run.observer().samples(
                        signals=[(lag, "y"), ("actuator", "delayed")],
                    ).samples
                    self.assertEqual([sample.time for sample in samples], [0, 0.25, 0.5, 0.75, 1])
                    self.assertEqual([sample.signal(lag, "y") for sample in samples], [0, 0, 2.5, 4.5, 8.5])
                    self.assertEqual([sample.signal("actuator", "delayed") for sample in samples],
                                     [sample.signal(lag, "y") for sample in samples])

    def test_transport_delay_paused_source_edits_and_restart_keep_capture_at_accepted_boundaries(self):
        model = Diagram()
        model.add_builtin("constant", "constant", parameters={"value": 2})
        model.add_builtin("transport", "transport_delay", inputs=["u"],
                          parameters={"delay": 1, "initial": 0})
        model.root.add_instance("source", "constant")
        model.root.add_instance("lag", "transport", parameters={"delay": 0.375})
        model.root.connect(("source", "y"), ("lag", "u"))
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(model, 0.25, solver="rk4")
            before = run.advance(1)
            self.assertEqual((before.time, before.signal("lag", "y")), (0.25, 0))
            run.pause()
            samples = run.samples().samples
            edited = run.edit_parameter("source", "value", 6)
            self.assertEqual((edited.signal("source", "y"), edited.signal("lag", "y")), (6, 0))
            for member in ("delay", "initial"):
                with self.assertRaisesRegex(ServerError, r'lag.*fixed for this run.*Return to the draft'):
                    run.edit_parameter("lag", member, 0.75)
            self.assertEqual(run.snapshot(), edited)
            self.assertEqual(run.samples().samples, samples)
            for time, signal in [(0.5, 2), (0.75, 4), (1, 6)]:
                current = run.advance(1)
                self.assertEqual((current.time, current.signal("lag", "y")), (time, signal))
            self.assertEqual([sample.signal("source", "y") for sample in run.samples().samples],
                             [2, 2, 6, 6, 6])
            restart = run.restart()
            self.assertEqual((restart.time, restart.generation, restart.sample_count), (0, 1, 1))
            self.assertEqual(restart.signal("lag", "y"), 0)
            self.assertEqual(run.advance(2).signal("lag", "y"), 6)
            self.assertEqual([sample.signal("lag", "y") for sample in run.samples().samples], [0, 0, 6])

    def test_dead_zone_round_trip_and_selected_ramp_with_each_solver(self):
        data = Diagram.load(ROOT / "tests" / "fixtures" / "saturation_ramp.json").to_dict()
        data["definitions"]["limit"].update(
            operation="dead_zone", parameters={"lower": -2, "upper": 1},
        )
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "dead-zone.json"
            Diagram.from_dict(data).save(path)
            model = Diagram.load(path)
        self.assertEqual(model.to_dict(), data)
        limit = ("actuator", "limit")
        alias = ("actuator",)
        expected = [-1, 0, 0, 0, 0, 1, 2]
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = client.create_run(model, 1, solver=solver)
                    finished = run.advance(6)
                    self.assertEqual(finished.state("ramp", "x"), 3.0)
                    samples = run.observer().samples(signals=[(limit, "y"), (alias, "limited")]).samples
                    self.assertEqual([sample.time for sample in samples], list(range(7)))
                    self.assertEqual([sample.signal(limit, "y") for sample in samples], expected)
                    self.assertEqual([sample.signal(alias, "limited") for sample in samples], expected)
                    self.assertTrue(all(len(sample.signals) == 2 for sample in samples))

    def test_dead_zone_euler_edit_overflow_preserves_effective_limits_and_sampled_history(self):
        h = float.fromhex("0x1p+1023")
        model = Diagram()
        model.add_builtin("source", "constant", parameters={"value": h})
        model.add_builtin("zone", "dead_zone", inputs=["u"], parameters={"lower": -h, "upper": h})
        model.add_builtin("rate", "differentiator", inputs=["u"], parameters={})
        inner = Graph()
        inner.add_instance("limit", "zone")
        model.add_subsystem("actuator", inner, inputs={"command": [("limit", "u")]},
                            outputs={"limited": ("limit", "y")})
        for name in ("source", "actuator", "rate"):
            model.root.add_instance(name, name)
        model.root.connect(("source", "y"), ("actuator", "command"))
        model.root.connect(("actuator", "limited"), ("rate", "u"))

        limit = ("actuator", "limit")
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(model, 0.5, solver="euler")
            run.advance(1)
            run.pause()
            accepted = run.samples().samples
            self.assertEqual(accepted[-1].time, 0.5)
            self.assertEqual(accepted[-1].signal(limit, "y"), 0.0)
            edited = run.edit_parameter(limit, "upper", h / 2)
            self.assertEqual(edited.signal(limit, "y"), h / 2)
            self.assertEqual(edited.signal("rate", "y"), 0.0)
            with self.assertRaisesRegex(ServerError, r"dead_zone requires lower <= upper"):
                run.edit_parameter(limit, "lower", h)
            self.assertEqual(run.snapshot(), edited)
            self.assertEqual(run.samples().samples, accepted)
            with self.assertRaises(ServerError) as overflow:
                run.edit_parameter(limit, "upper", -h)
            self.assertIn('output ["actuator", "limit"]."y": non-finite block output',
                          str(overflow.exception))
            self.assertEqual(run.snapshot(), edited)
            self.assertEqual(run.samples().samples, accepted)
            advanced = run.advance(1)
            self.assertEqual(advanced.time, 1)
            self.assertEqual(advanced.signal(limit, "y"), h / 2)
            self.assertEqual(advanced.signal("rate", "y"), h)
            reset = run.restart()
            self.assertEqual((reset.time, reset.generation, reset.sample_count), (0, 1, 1))
            self.assertEqual(reset.signal(limit, "y"), h / 2)
            self.assertEqual(reset.signal("rate", "y"), 0.0)

    def test_dead_zone_overflowing_restart_keeps_the_accepted_run(self):
        h = float.fromhex("0x1p+1023")
        data = Diagram.load(ROOT / "tests" / "fixtures" / "dead_zone_overflow.json").to_dict()
        data["definitions"]["switch"]["parameters"] = {"time": 0.5, "before": h, "after": 0}
        data["definitions"]["limit"]["parameters"] = {"lower": -h, "upper": h}
        limit = ("actuator", "limit")
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(
                Diagram.from_dict(data), 0.5, solver="euler", record_states=True,
            )
            run.advance(1)
            run.pause()
            accepted = run.samples().samples
            projection = {"signals": [(limit, "y")], "states": [("ramp", "x")]}
            frame = run.frame(generation=0, index=1, **projection)
            live = run.edit_parameter(limit, "upper", -h)
            self.assertEqual(live.signal(limit, "y"), h)
            self.assertEqual(live.state("ramp", "x"), 0.5)
            with self.assertRaises(ServerError) as overflow:
                run.restart()
            self.assertIn('output ["actuator", "limit"]."y": non-finite block output',
                          str(overflow.exception))
            self.assertEqual(run.snapshot(), live)
            self.assertEqual(run.samples().samples, accepted)
            self.assertEqual(run.frame(generation=0, index=1, **projection), frame)

    def test_saturation_round_trip_and_selected_ramp_with_each_solver(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "saturation_ramp.json")
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "saturation.json"
            model.save(path)
            round_trip = Diagram.load(path)
        self.assertEqual(round_trip.to_dict(), model.to_dict())
        limit = ("actuator", "limit")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = client.create_run(round_trip, 1, solver=solver)
                    finished = run.advance(6)
                    self.assertEqual(finished.state("ramp", "x"), 3.0)
                    samples = run.observer().samples(signals=[(limit, "y")]).samples
                    self.assertEqual([sample.time for sample in samples], list(range(7)))
                    self.assertEqual([sample.signal(limit, "y") for sample in samples],
                                     [-1, -1, -1, 0, 1, 1, 1])
                    self.assertTrue(all(len(sample.signals) == 1 for sample in samples))

    def test_saturation_edits_validate_effective_limits_and_restore_failed_candidates(self):
        model = Diagram()
        model.add_builtin("source", "constant", parameters={"value": 4})
        model.add_builtin("limit", "saturation", inputs=["u"], parameters={"lower": -1, "upper": 1})
        model.add_builtin("rate", "differentiator", inputs=["u"], parameters={})
        model.add_builtin("integrator", "integrator", inputs=["u"], initial_state={"x": 0})
        model.add_equation("reciprocal", "y = 1/u", inputs=["u"], outputs=["y"])
        for side, overrides in (("primary", {}), ("reserve", {"lower": 2, "upper": 4})):
            graph = Graph()
            graph.add_instance("limit", "limit", parameters=overrides)
            model.add_subsystem(side, graph, inputs={"command": [("limit", "u")]},
                                outputs={"limited": ("limit", "y")})
            model.root.add_instance(side, side)
        for name, definition in (("source", "source"), ("rate", "rate"),
                                 ("guard", "reciprocal"), ("tracked", "integrator")):
            model.root.add_instance(name, definition)
        for side in ("primary", "reserve"):
            model.root.connect(("source", "y"), (side, "command"))
        for destination in ("rate", "guard", "tracked"):
            model.root.connect(("primary", "limited"), (destination, "u"))

        primary, reserve = ("primary", "limit"), ("reserve", "limit")
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(model, 0.5)
            run.advance(1)
            paused = run.pause()
            self.assertEqual(paused.time, 0.5)
            self.assertEqual(paused.state("tracked", "x"), 0.5)
            accepted = run.sample(1)
            self.assertEqual(accepted.signal(primary, "y"), 1)
            self.assertEqual(accepted.signal(reserve, "y"), 4)
            run.edit_parameter(primary, "upper", 3)
            both_edited = run.edit_parameter(primary, "lower", 2)
            self.assertEqual(both_edited.signal(primary, "y"), 3)
            self.assertEqual(both_edited.signal("rate", "y"), 0)
            with self.assertRaisesRegex(ServerError, "lower.*upper"):
                run.edit_parameter(primary, "upper", 1)
            self.assertEqual(run.snapshot(), both_edited)
            self.assertEqual(run.sample(1), accepted)
            before_failure = run.edit_parameter(primary, "lower", -1)
            with self.assertRaisesRegex(ServerError, "guard.*equation.*division by zero"):
                run.edit_parameter(primary, "upper", 0)
            self.assertEqual(run.snapshot(), before_failure)
            self.assertEqual(run.sample(1), accepted)
            continued = run.advance(1)
            self.assertEqual(continued.time, 1.0)
            self.assertEqual(continued.state("tracked", "x"), 2.0)
            self.assertEqual(continued.signal(primary, "y"), 3)
            self.assertEqual(continued.signal(reserve, "y"), 4)
            self.assertEqual(continued.signal("rate", "y"), 4)
            reset = run.restart()
            self.assertEqual((reset.time, reset.generation, reset.sample_count), (0, 1, 1))
            self.assertEqual(reset.signal(primary, "y"), 3)
            self.assertEqual(reset.signal(reserve, "y"), 4)
            self.assertEqual(reset.signal("rate", "y"), 0)

    def test_layout_survives_a_model_file_round_trip_and_parameter_edit(self):
        model = controllers().to_dict()
        model["layout"] = {
            "root": {"left": {"x": 320.5, "y": 120}, "source.left": {"x": 21, "y": 23}},
            "subsystems": {"controller": {"__proto__": {"x": 16, "y": 34},
                                          "accumulator": {"x": 17, "y": 39.75}}},
        }
        with TemporaryDirectory() as temporary:
            before = Path(temporary) / "original.json"
            after = Path(temporary) / "edited.json"
            Diagram.from_dict(model).save(before)
            edited = Diagram.load(before)
            edited.root.set_parameter("source.left", "value", 4)
            edited.save(after)
            reopened = Diagram.load(after).to_dict()
        self.assertEqual(reopened["layout"], model["layout"])
        self.assertEqual(reopened["root"]["instances"]["source.left"]["parameters"]["value"], 4)

    def test_select_fixed_step_solver_and_restart_with_effective_parameters(self):
        with server() as endpoint:
            client = Client(base_url=endpoint)
            model = Diagram()
            model.add_equation(
                "decay", "x' = -a*x\ny = a*x",
                outputs=["y"], parameters={"a": 1}, initial_state={"x": 1},
            )
            model.root.add_instance("decay", "decay")
            with patch.object(client._transport, "request", wraps=client._transport.request) as request:
                default = client.create_run(model, 1 / 16)
                self.assertNotIn("solver", request.call_args.kwargs["data"])
            explicit = client.create_run(model, 1 / 16, solver="euler")
            self.assertEqual(default.advance(16), explicit.advance(16))
            self.assertEqual(default.samples(), explicit.samples())
            self.assertEqual(explicit.snapshot().solver, "euler")
            legacy_payload = explicit._request("GET", "snapshot")
            del legacy_payload["solver"]
            self.assertEqual(Snapshot._parse(legacy_payload).solver, "euler")
            with self.assertRaises(ServerError) as invalid:
                client.create_run(model, 1 / 16, solver="unknown")
            self.assertEqual(invalid.exception.status, 422)

            run = client.create_run(model, 1 / 16, solver="rk4")
            observer = run.observer()
            self.assertEqual(run.snapshot().solver, "rk4")
            self.assertEqual(observer.snapshot().solver, "rk4")
            batch = run.start(16)
            self.assertEqual(batch.snapshot.solver, "rk4")
            completed = run.wait(batch)
            self.assertEqual(completed.solver, "rk4")
            chosen = [("decay", "y")]
            first = observer.sample(16, generation=0, signals=chosen)
            self.assertEqual(first.time, 1)
            self.assertAlmostEqual(first.signal("decay", "y"), 0.36787949045257085, delta=1e-12)
            self.assertEqual(run.pause().solver, "rk4")
            edited = run.edit_parameter("decay", "a", 2)
            self.assertEqual(edited.solver, "rk4")
            self.assertEqual(edited.signal("decay", "y"), 2 * first.signal("decay", "y"))
            self.assertEqual(observer.sample(16, signals=chosen), first)
            self.assertEqual(run.wait(batch), completed)
            continued = run.advance(2)
            self.assertEqual((continued.solver, continued.generation, continued.sample_count), ("rk4", 0, 19))
            self.assertEqual(observer.sample(16, signals=chosen), first)
            self.assertEqual(run.restart().solver, "rk4")
            restarted = run.advance(16)
            model.root.set_parameter("decay", "a", 2)
            fresh = client.create_run(model, 1 / 16, solver="rk4")
            expected = fresh.advance(16)
            self.assertEqual(restarted.signals, expected.signals)
            self.assertEqual(restarted.states, expected.states)
            self.assertEqual([sample.signals for sample in observer.samples(signals=chosen).samples],
                             [sample.signals for sample in fresh.samples(signals=chosen).samples])

    def test_terminal_example_builds_saves_reopens_and_runs_over_tcp(self):
        with TemporaryDirectory() as temporary, server() as endpoint:
            model_file = Path(temporary) / "integrator.json"
            example = subprocess.run(
                [
                    sys.executable, "-m", "rt_sym", "--base-url", endpoint,
                    "--model", str(model_file),
                ],
                cwd=ROOT, text=True, capture_output=True, check=True, timeout=15,
            )
            self.assertIn("time=3.000000000 integral=6.000000000", example.stdout)
            saved = Diagram.load(model_file)
            self.assertEqual(saved.to_dict()["version"], 1)

    def test_dc_motor_model_and_public_headless_reference_check(self):
        checked_in = ROOT / "examples" / "dc_motor.json"
        with TemporaryDirectory() as temporary, server() as endpoint:
            regenerated = Path(temporary) / "motor.json"
            command = [sys.executable, "-m", "rt_sym.dc_motor"]
            subprocess.run(
                [*command, "--write-model", str(regenerated)], cwd=ROOT, text=True,
                capture_output=True, check=True, timeout=15,
            )
            self.assertEqual(regenerated.read_bytes(), checked_in.read_bytes())
            self.assertEqual(Diagram.load(checked_in).to_dict(), build_dc_motor().to_dict())

            run = [*command, "--base-url", endpoint, "--model"]
            report = subprocess.run(
                [*run, str(checked_in)], cwd=ROOT, text=True, capture_output=True,
                check=True, timeout=30,
            )
            self.assertIn("3072 3.000000000 0.9999402185", report.stdout)
            self.assertIn("3072 3.000000000 0.9999385831", report.stdout)
            self.assertIn("Tuning preserved the accepted boundary", report.stdout)
            self.assertIn("0.359161 A to 0.270458 A", report.stdout)

            changed = Path(temporary) / "different-angle.json"
            build_dc_motor(position_kp=3).save(changed)
            failure = subprocess.run(
                [*run, str(changed)], cwd=ROOT, text=True, capture_output=True, timeout=15,
            )
            self.assertEqual(failure.returncode, 1)
            self.assertIn("euler angle at 384", failure.stderr)

    def test_pilot_terminal_workflows_use_the_configurable_server(self):
        with TemporaryDirectory() as temporary, server() as endpoint:
            model_path = Path(temporary) / "pilot.json"
            command = [
                sys.executable, "-m", "rt_sym.pilot", "--base-url", endpoint,
                "--model", str(model_path),
            ]
            report = subprocess.run(
                command, cwd=ROOT, text=True, capture_output=True, check=True, timeout=30,
            )
            self.assertIn("Initial force 2.000000000 N", report.stdout)
            self.assertIn("matched all 1,001 accepted samples", report.stdout)
            self.assertIn("Disturbance velocity after one step 0.001000000", report.stdout)
            self.assertIn("Independent PI integrals 1.000000000 and 0.000000000", report.stdout)
            self.assertIn("Restart matched a fresh tuned run", report.stdout)
            self.assertEqual(Diagram.load(model_path).to_dict(), build_pilot().to_dict())

            interactive = subprocess.run(
                [*command, "--observe"],
                input="start 1000\npause\ngain 3\ncontinue 100\nrestart\nsample 0\nquit\n",
                cwd=ROOT, text=True, capture_output=True, check=True, timeout=15,
            )
            self.assertIn(f"Open {endpoint}/observer", interactive.stdout)
            self.assertIn("running at t=", interactive.stdout)
            self.assertIn("paused at t=0.000000000 s, generation 1, 1 samples", interactive.stdout)
            self.assertIn("Generation 1, sample 0, t=0.000000000 s", interactive.stdout)

    def test_model_persistence_preserves_subsystems_bindings_and_overrides(self):
        original = controllers().to_dict()
        with TemporaryDirectory() as temporary:
            file = Path(temporary) / "controller.json"
            diagram = Diagram.from_dict(original)
            diagram.save(file)
            loaded = Diagram.load(file)
            self.assertEqual(loaded.to_dict(), original)
            loaded.subsystem_graph("controller").set_initial_state("accumulator", "x", 6)
            loaded.subsystem_graph("controller").set_parameter("probe", "scale", 5)
            loaded.save(file)
            reopened = Diagram.load(file).to_dict()
            instance = reopened["definitions"]["controller"]["graph"]["instances"]
            self.assertEqual(instance["accumulator"]["initial_state"]["x"], 6)
            self.assertEqual(instance["probe"]["parameters"]["scale"], 5)
            self.assertEqual(instance["probe"]["definition"], "force_probe")
            self.assertEqual(reopened["definitions"]["force_probe"]["source"], "y = u * scale")
            self.assertEqual(diagram.to_dict(), original)
            file.write_text('{"version":3,"definitions":{},"root":{}}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unsupported model format"):
                Diagram.load(file)

    def test_save_publishes_complete_replacements_and_preserves_prior_file_on_failure(self):
        with TemporaryDirectory() as temporary:
            file = Path(temporary) / "controller.json"
            original = Diagram()
            original.save(file)
            original_bytes = file.read_bytes()

            invalid = Diagram()
            invalid.add_builtin("\ud800", "constant", parameters={"value": 2})
            with self.assertRaises(UnicodeEncodeError):
                invalid.save(file)
            self.assertEqual(file.read_bytes(), original_bytes)

            updated = controllers()
            with patch("rt_sym.model.os.replace", side_effect=OSError("cannot publish")):
                with self.assertRaisesRegex(OSError, "cannot publish"):
                    updated.save(file)
            self.assertEqual(file.read_bytes(), original_bytes)
            self.assertEqual(list(file.parent.iterdir()), [file])

            updated.save(file)
            self.assertEqual(Diagram.load(file).to_dict(), updated.to_dict())
            self.assertEqual(list(file.parent.iterdir()), [file])

    @unittest.skipUnless(os.name == "posix", "requires POSIX file modes")
    def test_save_keeps_existing_file_permissions(self):
        with TemporaryDirectory() as temporary:
            file = Path(temporary) / "model.json"
            Diagram().save(file)
            file.chmod(0o640)
            updated = controllers()
            updated.save(file)
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o640)
            self.assertEqual(Diagram.load(file).to_dict(), updated.to_dict())

    @unittest.skipUnless(os.name == "posix", "requires local symbolic links")
    def test_save_updates_the_symlink_target_and_preserves_the_link(self):
        with TemporaryDirectory() as temporary:
            folder = Path(temporary)
            (folder / "models").mkdir()
            relative_target = Path("models/controller.json")
            target = folder / relative_target
            Diagram().save(target)
            target.chmod(0o640)
            link = folder / "current.json"
            link.symlink_to(relative_target)

            updated = controllers()
            updated.save(link)
            self.assertTrue(link.is_symlink())
            self.assertEqual(link.readlink(), relative_target)
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o640)
            self.assertEqual(Diagram.load(target).to_dict(), updated.to_dict())
            self.assertEqual(list(target.parent.iterdir()), [target])

    def test_nested_states_and_paused_edits_preserve_trace_and_other_instance(self):
        with server() as endpoint:
            client = Client(base_url=endpoint)
            diagram = controllers()
            run = client.create_run(diagram, 0.25)
            observer = run.observer()
            self.assertEqual(observer.model().to_dict(), diagram.to_dict())
            self.assertFalse(hasattr(observer, "pause"))
            initial = observer.snapshot()
            self.assertEqual(initial.signal("source.left", "y"), 1)
            self.assertEqual(initial.signal("left", "probe"), 3)
            self.assertEqual(initial.signal("right", "probe"), 6)
            self.assertEqual(initial.state(("left", "accumulator"), "x"), 4)
            self.assertEqual(initial.state(("right", "accumulator"), "x"), 4)
            reached = run.advance(2)
            self.assertEqual(reached.time, 0.5)
            self.assertEqual(reached.state(("left", "accumulator"), "x"), 4.5)
            self.assertEqual(reached.state(("right", "accumulator"), "x"), 5)
            paused = run.pause()
            edited = run.edit_parameter(("left", "gain"), "gain", 2)
            self.assertEqual(edited.time, paused.time)
            self.assertEqual(edited.states, paused.states)
            self.assertEqual(paused.signal(("left", "gain"), "y"), 1)
            self.assertEqual(edited.signal(("left", "gain"), "y"), 2)
            self.assertEqual(
                edited.signal(("right", "gain"), "y"), paused.signal(("right", "gain"), "y")
            )
            page = observer.samples(limit=3)
            self.assertEqual([sample.time for sample in page.samples], [0, 0.25, 0.5])
            self.assertEqual(page.samples[-1].signal(("left", "gain"), "y"), 1)
            self.assertEqual(observer.sample(2, generation=page.generation), page.samples[-1])
            selectors = [(("left", "gain"), "y"), ("source.left", "y")]
            projected = observer.samples(limit=3, signals=selectors)
            timeline = observer.samples(limit=3, signals=[])
            self.assertEqual(projected.cursor, page.cursor)
            self.assertEqual(timeline.cursor, page.cursor)
            for selected, empty, full in zip(projected.samples, timeline.samples, page.samples):
                self.assertEqual((selected.index, selected.generation, selected.time),
                                 (full.index, full.generation, full.time))
                self.assertEqual(empty.signals, {})
                self.assertEqual(empty.time, full.time)
                self.assertEqual(selected.signals, {
                    (("left", "gain"), "y"): full.signal(("left", "gain"), "y"),
                    (("source.left",), "y"): full.signal("source.left", "y"),
                })
            self.assertEqual(
                run.sample(2, generation=page.generation, signals=selectors), projected.samples[-1]
            )

            resumed = run.advance(2)
            self.assertEqual(resumed.time, 1)
            self.assertEqual(resumed.state(("left", "accumulator"), "x"), 5.5)
            self.assertEqual(resumed.state(("right", "accumulator"), "x"), 6)
            self.assertEqual(
                observer.sample_at_time(0.5000000001, tolerance=1e-8), page.samples[-1]
            )
            with self.assertRaises(LookupError):
                observer.sample_at_time(0.51, tolerance=1e-3)
            self.assertEqual(
                observer.sample_at_time(
                    0.5000000001, tolerance=1e-8, generation=page.generation, signals=selectors
                ),
                projected.samples[-1],
            )
            with self.assertRaises(LookupError):
                observer.sample_at_time(0.51, tolerance=1e-3, signals=selectors)
            continuation = observer.samples(page.cursor)
            self.assertEqual([sample.time for sample in continuation.samples], [0.75, 1])
            selected_continuation = observer.samples(projected.cursor, signals=selectors)
            self.assertEqual(selected_continuation.cursor, continuation.cursor)
            self.assertEqual(
                [sample.signal(("left", "gain"), "y") for sample in selected_continuation.samples],
                [2, 2],
            )
            restarted = run.restart()
            self.assertEqual(restarted.time, 0)
            self.assertEqual(restarted.state(("left", "accumulator"), "x"), 4)
            self.assertEqual(restarted.signal(("left", "gain"), "y"), 2)
            reset = observer.samples(continuation.cursor)
            self.assertTrue(reset.reset)
            self.assertEqual(reset.generation, page.generation + 1)
            self.assertEqual([sample.index for sample in reset.samples], [0])
            with self.assertRaises(TraceResetError):
                observer.sample(2, generation=page.generation)
            projected_reset = observer.samples(selected_continuation.cursor, signals=selectors)
            self.assertTrue(projected_reset.reset)
            self.assertEqual(projected_reset.cursor, reset.cursor)
            self.assertEqual((projected_reset.samples[0].index, projected_reset.samples[0].time), (0, 0))
            self.assertEqual(projected_reset.samples[0].signal(("left", "gain"), "y"), 2)
            with self.assertRaises(TraceResetError):
                observer.sample(2, generation=page.generation, signals=selectors)
            with self.assertRaises(TraceResetError):
                observer.sample_at_time(0, tolerance=0, generation=page.generation, signals=[])

    def test_client_errors_and_stopped_batch_wait(self):
        with self.assertRaises(ValueError):
            Client()
        with self.assertRaises(ValueError):
            Client(base_url="http://127.0.0.1:8080", socket_path="/tmp/unused.sock")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(controllers(), 0.25)
            with self.assertRaises(ServerError) as denied:
                client.controller(run.run_id, run.observer().credential).pause()
            self.assertEqual(denied.exception.status, 403)
            with self.assertRaises(ServerError) as invalid:
                run.edit_parameter(("left", "gain"), "missing", 1)
            self.assertEqual(invalid.exception.status, 422)
            started = run.start(10000)
            with self.assertRaises(TimeoutError):
                run.wait(started, timeout=1e-12)
            run.pause()
            with self.assertRaises(BatchInterrupted):
                run.wait(started)

    def test_wait_returns_captured_endpoint_after_edits_and_failed_restart(self):
        with server() as endpoint:
            diagram = Diagram()
            diagram.add_equation(
                "guard", "x' = 1\ny = 1/(x-offset)", outputs=["y"],
                parameters={"offset": 0}, initial_state={"x": 1},
            )
            diagram.root.add_instance("guard", "guard")
            run = Client(base_url=endpoint).create_run(diagram, 1)
            batch = run.start(1)
            before = run.wait(batch)
            self.assertEqual(before.signal("guard", "y"), 0.5)
            live = run.edit_parameter("guard", "offset", 1)
            self.assertEqual(live.time, before.time)
            self.assertEqual(live.signal("guard", "y"), 1)
            self.assertEqual(run.wait(batch), before)
            with self.assertRaisesRegex(ServerError, "division by zero"):
                run.restart()
            self.assertEqual(run.snapshot(), live)
            self.assertEqual(run.wait(batch), before)
            run.edit_parameter("guard", "offset", 0)
            self.assertEqual(run.restart().generation, before.generation + 1)
            with self.assertRaises(BatchSuperseded):
                run.wait(batch)

    def test_interrupted_batch_cannot_be_completed_by_another_controller(self):
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(controllers(), 0.25)
            other = client.controller(run.run_id, run.credential)
            old = run.start(10000)
            deadline = time.monotonic() + 10
            while other.snapshot().time <= 0:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.002)
            halted = other.pause()
            self.assertEqual(halted.generation, old.snapshot.generation)
            self.assertGreater(halted.sample_count, old.snapshot.sample_count)
            with self.assertRaises(BatchInterrupted):
                run.wait(old)
            new = other.start(10000)
            finished = other.wait(new)
            self.assertEqual(finished.generation, old.snapshot.generation)
            self.assertGreater(finished.sample_count, old.snapshot.sample_count + 10000)
            with self.assertRaises(BatchSuperseded):
                run.wait(old)

    def test_a_later_batch_failure_cannot_poison_an_earlier_wait(self):
        with server() as endpoint:
            diagram = Diagram()
            diagram.add_equation(
                "guard", "x' = rate/x", parameters={"rate": 0}, initial_state={"x": 1},
            )
            diagram.root.add_instance("guard", "guard")
            run = Client(base_url=endpoint).create_run(diagram, 1)
            original = run.start(1)
            run.wait(original)
            run.edit_parameter("guard", "rate", -1)
            replacement = run.start(1)
            with self.assertRaisesRegex(RunFailed, "division by zero"):
                run.wait(replacement)
            with self.assertRaises(BatchSuperseded):
                run.wait(original)

    def test_batch_acknowledgements_do_not_cross_independent_servers(self):
        with server() as first, server() as second:
            original = Client(base_url=first).create_run(controllers(), 0.25)
            other = Client(base_url=second).create_run(controllers(), 0.25)
            acknowledgement = original.start(1)
            own = other.start(1)
            self.assertEqual(acknowledgement.run_id, own.run_id)
            self.assertEqual(acknowledgement.batch_id, own.batch_id)
            self.assertNotEqual(acknowledgement.run_scope, own.run_scope)
            self.assertTrue(original.credential not in repr(acknowledgement))
            self.assertTrue(original.observer().credential not in repr(acknowledgement))
            with self.assertRaisesRegex(ServerError, "belongs to another run") as mismatch:
                other.wait(acknowledgement)
            self.assertEqual(mismatch.exception.status, 409)
            self.assertEqual(original.wait(acknowledgement).time, 0.25)
            self.assertEqual(other.wait(own).time, 0.25)

    def test_wait_deadline_bounds_a_drip_fed_http_response(self):
        started = Snapshot(0, "running", 0, 1, 1, None, {}, {})
        acknowledgement = Batch(1, 1, "test-scope", started)
        body = json.dumps({
            "batch_id": 1, "status": "completed", "failure": None,
            "endpoint": {
                "time": 1, "mode": "paused", "generation": 0, "sample_count": 2,
                "remaining_steps": 0, "failure": None, "state": [], "signals": [],
            },
        }).encode()
        headers = (
            b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\n"
            + f"Content-Length: {len(body)}\r\n\r\n".encode()
        )
        stopping = threading.Event()
        chunks_sent = []
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            listener.settimeout(2)

            def drip():
                with listener.accept()[0] as connection:
                    connection.settimeout(2)
                    with connection.makefile("rb") as request:
                        while request.readline() not in (b"\r\n", b""):
                            pass
                    try:
                        connection.sendall(headers)
                        for index in range(0, len(body), 5):
                            connection.sendall(body[index:index + 5])
                            chunks_sent.append(index)
                            if stopping.wait(0.025):
                                break
                    except (BrokenPipeError, ConnectionResetError):
                        pass

            worker = threading.Thread(target=drip, daemon=True)
            worker.start()
            try:
                port = listener.getsockname()[1]
                controller = Client(base_url=f"http://127.0.0.1:{port}").controller(1, "token")
                before = time.monotonic()
                with self.assertRaises(TimeoutError):
                    controller.wait(acknowledgement, timeout=0.125)
                self.assertLess(time.monotonic() - before, 0.5)
                self.assertGreater(len(chunks_sent), 1)
            finally:
                stopping.set()
                worker.join(timeout=3)

    def test_wait_reports_a_failed_endpoint_and_retains_the_last_sample(self):
        with server() as endpoint:
            diagram = Diagram()
            diagram.add_equation("guard", "x' = -1/x", initial_state={"x": 1})
            diagram.root.add_instance("guard", "guard")
            run = Client(base_url=endpoint).create_run(diagram, 1)
            with self.assertRaisesRegex(RunFailed, "division by zero"):
                run.advance(1)
            self.assertEqual(run.snapshot().time, 0)
            self.assertEqual(run.snapshot().state("guard", "x"), 1)
            self.assertEqual([sample.index for sample in run.samples().samples], [0])

    @unittest.skipUnless(os.name == "posix", "Unix-domain sockets require Unix")
    def test_unix_controller_and_tcp_observer_use_the_same_run(self):
        with TemporaryDirectory(prefix="rtsym-") as temporary:
            socket_path = Path(temporary) / "run.sock"
            with server(socket_path=socket_path) as endpoint:
                local = Client(socket_path=socket_path)
                run = local.create_run(controllers(), 0.25)
                batch = run.start(4)
                attached = run.observer()
                remote = Client(base_url=endpoint)
                reattached = remote.controller(run.run_id, run.credential)
                self.assertEqual(reattached.wait(batch).time, 1)
                observer = remote.observer(attached.run_id, attached.credential)
                self.assertEqual(observer.snapshot(), run.snapshot())
                self.assertEqual(observer.sample(4), run.sample(4))
                selectors = [("right", "value")]
                projected = run.sample(4, signals=selectors)
                self.assertEqual(projected, observer.sample(4, signals=selectors))
                self.assertEqual(projected.signals, {(("right",), "value"): 6})
                self.assertEqual(observer.snapshot().state(("right", "accumulator"), "x"), 6)
            self.assertFalse(socket_path.exists())

    @unittest.skipUnless(os.name == "posix", "Unix-domain sockets require Unix")
    def test_terminal_example_runs_over_socket_only_server(self):
        with TemporaryDirectory(prefix="rtsym-") as temporary:
            socket_path = Path(temporary) / "run.sock"
            model_path = Path(temporary) / "model.json"
            with server(tcp=False, socket_path=socket_path):
                result = subprocess.run(
                    [
                        sys.executable, "-m", "rt_sym", "--socket-path", str(socket_path),
                        "--model", str(model_path),
                    ],
                    cwd=ROOT, text=True, capture_output=True, check=True, timeout=15,
                )
                self.assertIn("time=3.000000000 integral=6.000000000", result.stdout)


class TestDisabledPlacements(unittest.TestCase):
    def test_confirmed_disabled_paths_and_readings_on_both_solvers(self):
        diagram = Diagram.load(ROOT / "tests" / "fixtures" / "disabled_branch.json")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = client.create_run(diagram, step_size=0.25, solver=solver)
                    accepted = run.advance(2)
                    self.assertEqual(accepted.disabled_paths, (
                        (("Shell", "Bypass"), "bypass"), (("Shell", "Delay"), "zero"),
                    ))
                    self.assertEqual(accepted.signal("Shell", "effective"), 3)
                    self.assertEqual(accepted.signal(("Shell", "Bypass", "Integral"), "y"), 0)
                    self.assertEqual(accepted.state(("Shell", "Bypass", "Integral"), "x"), 7)
                    self.assertEqual(accepted.signal("Shell", "active"), 8.5)

    def test_disabling_round_trips_and_imports_only_the_selected_closure(self):
        fixture = ROOT / "tests" / "fixtures" / "disabled_branch.json"
        source = Diagram.load(fixture)
        other = Diagram()
        other.import_definition(source, "Filter")
        self.assertEqual(other.to_dict()["version"], 1)
        other.import_definition(fixture, "Assembly")
        imported = other.to_dict()
        self.assertEqual(imported["version"], 2)
        self.assertEqual(imported["required_features"], ["block_disable"])
        self.assertEqual(imported["definitions"]["Assembly"]["graph"]["instances"]["Bypass"]["disabled"], "bypass")
        with TemporaryDirectory() as directory:
            saved = Path(directory) / "saved.json"
            other.save(saved)
            other = Diagram.load(saved)
        assembly = other.subsystem_graph("Assembly")
        with self.assertRaisesRegex(ValueError, "disabled mode"):
            assembly.set_disabled("Bypass", True)
        self.assertEqual(other.to_dict(), imported)
        assembly.set_disabled("Bypass", None)
        assembly.set_disabled("Delay", None)
        self.assertEqual(other.to_dict()["version"], 1)
        self.assertNotIn("required_features", other.to_dict())
        other.root.add_instance("leaf", "integral", disabled="zero")
        self.assertEqual(other.to_dict()["required_features"], ["block_disable"])

    def test_malformed_header_or_container_is_rejected_before_import(self):
        fixture = ROOT / "tests" / "fixtures" / "disabled_branch.json"
        for field in (None, [], ["block_disable", "block_disable"], ["future"]):
            with self.subTest(required_features=field):
                model = json.loads(fixture.read_text())
                model["required_features"] = field
                with self.assertRaisesRegex(ValueError, "required_features"):
                    Diagram.from_dict(model)
        other = Diagram()
        with TemporaryDirectory() as directory:
            source = Path(directory) / "source.json"
            for bad_mode in (None, True, {"zero": None}, ["zero"]):
                model = json.loads(fixture.read_text())
                model["definitions"]["Assembly"]["graph"]["instances"]["Bypass"]["disabled"] = bad_mode
                source.write_text(json.dumps(model))
                with self.assertRaisesRegex(ValueError, "disabled mode"):
                    other.import_definition(source, "Filter")
            for container in (list, tuple):
                model = json.loads(fixture.read_text())
                graph = model["definitions"]["Assembly"]["graph"]
                model["definitions"]["Assembly"]["graph"] = container((graph["instances"], graph["connections"]))
                model["version"] = 1
                del model["required_features"]
                with self.assertRaisesRegex(ValueError, "named instances"):
                    Diagram.from_dict(model)
                source.write_text(json.dumps(model))
                with self.assertRaisesRegex(ValueError, "named instances"):
                    other.import_definition(source, "Filter")
        self.assertEqual(other.to_dict(), Diagram().to_dict())


class TestProjectVariables(unittest.TestCase):
    def setUp(self):
        self.source = ROOT / "tests" / "fixtures" / "project_variables.json"
        self.diagram = Diagram.load(self.source)
        self.name = "gain/β[1]"
        self.child = "scale / β[1]"

    def test_bind_detach_and_check_unused_imports_before_publishing(self):
        self.assertEqual(self.diagram.project_variables["__proto__"], 11)
        with self.assertRaisesRegex(ValueError, "referenced"):
            self.diagram.remove_project_variable(self.name)
        graph = self.diagram.subsystem_graph("Shared")
        with self.assertRaisesRegex(ValueError, "bound to project variable"):
            graph.set_parameter(self.child, "gain", 4)
        self.diagram.detach_parameter(self.child, "gain", subsystem="Shared")
        self.assertEqual(self.diagram.to_dict()["definitions"]["Shared"]["graph"]["instances"][self.child]["parameters"]["gain"], 2)
        graph.clear_parameter(self.child, "gain")
        self.diagram.bind_parameter(self.child, "gain", "__proto__", subsystem="Shared")
        self.diagram.remove_project_variable(self.name)
        self.assertNotIn(self.name, self.diagram.project_variables)

        destination = Diagram()
        untouched = destination.to_dict()
        with self.assertRaisesRegex(ValueError, "no project variable"):
            destination.import_definition(self.source, "Shared")
        self.assertEqual(destination.to_dict(), untouched)
        destination.set_project_variable(self.name, math.nextafter(2, math.inf))
        with self.assertRaisesRegex(ValueError, "conflicts"):
            destination.import_definition(self.source, "Shared")
        destination.set_project_variable(self.name, 2)
        self.assertCountEqual(destination.import_definition(self.source, "Shared"), ("K", "Shared"))
        self.assertEqual(destination.import_definition(self.source, "Shared"), ())
        self.assertEqual(destination.project_variables, {self.name: 2})
        with self.assertRaisesRegex(ValueError, "referenced"):
            destination.remove_project_variable(self.name)

        copied = Diagram()
        copied.add_starter("K", "gain")
        imports = {"inputs":{"in":[(self.child,"u")]}, "outputs":{"out":(self.child,"y")}}
        with self.assertRaisesRegex(ValueError, "missing project variable"):
            copied.add_subsystem("Shared", Diagram.load(self.source).subsystem_graph("Shared"), **imports)
        self.assertNotIn("Shared", copied.to_dict()["definitions"])
        copied.set_project_variable(self.name, 2)
        copied.add_subsystem("Shared", Diagram.load(self.source).subsystem_graph("Shared"), **imports)
        self.assertEqual(copied.to_dict()["version"], 2)

    def test_running_and_observer_acknowledgements_use_confirmed_values(self):
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                with self.subTest(solver=solver):
                    run = client.create_run(self.diagram, step_size=0.25, solver=solver)
                    snapshot = run.snapshot()
                    self.assertEqual(snapshot.signal("arm", "out"), 6)
                    frozen = run.set_frozen("arm", True, generation=snapshot.generation)
                    blocker = frozen.project_variable_blockers[self.name]
                    self.assertEqual(blocker.instance, ("arm", self.child))
                    self.assertEqual(blocker.frozen_by, ("arm",))
                    with self.assertRaisesRegex(ServerError, "frozen placement"):
                        run.edit_project_variable(self.name, 5, generation=snapshot.generation)
                    run.set_frozen("arm", False, generation=snapshot.generation)
                    confirmed = run.edit_project_variable(self.name, 5, generation=snapshot.generation)
                    self.assertEqual(confirmed.signal("arm", "out"), 15)
                    self.assertEqual(run.observer().snapshot().project_variables[self.name], 5)
                    self.assertEqual(run.advance(2).project_variables[self.name], 5)
                    self.assertEqual(run.model().project_variables[self.name], 2)
                    self.assertEqual(run.restart().project_variables[self.name], 5)


class TestSubsystemParameters(unittest.TestCase):
    def test_author_and_detach_named_child_targets_atomically(self):
        diagram = Diagram()
        diagram.add_starter("gain", "gain", parameters={"gain": -19})
        child = Graph()
        child.add_instance("west", "gain", parameters={"gain": 11})
        child.add_instance("__proto__", "gain")
        diagram.add_subsystem("axes", child, inputs={}, outputs={}, parameters={"κ": 2},
                              parameter_bindings={"κ": [("__proto__", "gain")]})
        before = diagram.to_dict()
        self.assertEqual(before["required_features"], ["subsystem_parameters"])
        with self.assertRaisesRegex(ValueError, "existing literal"):
            diagram.bind_subsystem_parameter("axes", "κ", "west", "gain")
        self.assertEqual(diagram.to_dict(), before)
        diagram.bind_subsystem_parameter("axes", "κ", "west", "gain", replace_existing=True)
        graph = diagram.subsystem_graph("axes")
        with self.assertRaisesRegex(ValueError, "enclosing subsystem"):
            graph.set_parameter("west", "gain", 5)
        with self.assertRaisesRegex(ValueError, "child targets"):
            diagram.remove_subsystem_parameter("axes", "κ")
        diagram.detach_subsystem_parameter("axes", "κ", "__proto__", "gain")
        diagram.detach_subsystem_parameter("axes", "κ", "west", "gain")
        self.assertEqual(diagram.to_dict()["definitions"]["axes"]["graph"]["instances"]["west"]["parameters"], {})
        diagram.root.add_instance("sample", "axes", parameters={"κ": 3})
        with self.assertRaisesRegex(ValueError, "is used"):
            diagram.remove_subsystem_parameter("axes", "κ")
        diagram.root.clear_parameter("sample", "κ")
        diagram.remove_subsystem_parameter("axes", "κ")
        self.assertEqual(diagram.to_dict()["version"], 1)

    def test_authorize_forwarded_paused_edits_and_import_bound_dependencies(self):
        path = ROOT / "tests" / "fixtures" / "subsystem_parameters.json"
        model = Diagram.load(path)
        owner = "P / exposed Ω[2]"
        forwarded = ("arm", "inner . #1", "pair", "scale / β[1]")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("euler", "rk4"):
                run = client.create_run(model, 0.25, solver=solver)
                before = run.snapshot()
                bound = before.parameter(forwarded, "gain")
                self.assertEqual((bound.owner.instance, bound.owner.member), (("arm",), owner))
                self.assertEqual(bound.value, 5)
                with self.assertRaisesRegex(ServerError, "generation is required"):
                    run.edit_parameter("arm", owner, 6)
                updated = run.edit_parameter("arm", owner, 6, generation=before.generation)
                self.assertEqual(updated.signal("arm", "West"), 18)
                self.assertEqual(updated.parameter(forwarded, "gain").value, 6)
                self.assertEqual(run.observer().snapshot().parameter("arm", owner).value, 6)
                self.assertEqual(run.advance(1).parameter("arm", owner).value, 6)
                self.assertEqual(run.restart().parameter("arm", owner).value, 6)

        scoped = model.subsystem_graph("Outer")
        # Copy an owning graph into a new saved wrapper and explicitly bind a project variable to its forwarded child.
        model.add_subsystem("Library copy", scoped, inputs={"u":[("inner . #1","u")]},
                            outputs={"West":("inner . #1","West")})
        model.bind_parameter("inner . #1", "constructor", "gain/β[1]", subsystem="Library copy")
        destination = Diagram()
        with self.assertRaisesRegex(ValueError, "no project variable"):
            destination.import_definition(model, "Library copy")
        destination.set_project_variable("gain/β[1]", 11)
        self.assertIn("Library copy", destination.import_definition(model, "Library copy"))
        self.assertEqual(destination.to_dict()["required_features"], ["project_variables", "subsystem_parameters"])


class TestAdaptiveIntegration(unittest.TestCase):
    def test_run_until_typed_result_live_completion_and_selector_validation(self):
        from rt_sym import RunUntilResult, StopReason

        model = Diagram()
        model.add_equation("state", "x' = 2\ny = x", outputs=["y"], initial_state={"x": 0})
        model.add_starter("source", "constant")
        model.root.add_instance("state / [μ]", "state")
        model.root.add_instance("source", "source")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(model, 0.25, solver="rk4", events=True)
            reached = run.run_until(time=0.625, max_steps=3)
            self.assertIsInstance(reached, RunUntilResult)
            self.assertEqual(reached.stop_reason, StopReason("time_reached", "accepted"))
            self.assertEqual(reached.endpoint.signal("state / [μ]", "y"), 1.25)
            self.assertEqual(run.advance(1).time, 0.875)
            run.restart()
            with patch.object(run, "_request", wraps=run._request) as request:
                for selector in ("xy", {"x": 0, "y": 0}, ({"x": 0}, "y"), ({"x"}, "y"),
                                 (["x"],), 7, ([42], "y")):
                    with self.assertRaises(ValueError):
                        run.run_until(signal=selector, threshold=0.75)
                request.assert_not_called()
            settled = run.run_until(signal=(["state / [μ]"], "y"), threshold=0.75, locate=True)
            self.assertEqual(settled.stop_reason, StopReason("condition_met", "accepted"))
            self.assertAlmostEqual(settled.endpoint.time, 0.375, delta=1e-9)
            run.edit_parameter("source", "value", 12)
            live = run.run_until(signal=("source", "y"), threshold=12, generation=1)
            self.assertEqual(live.stop_reason, StopReason("condition_met", "live"))
            self.assertEqual(live.endpoint.signal("source", "y"), 12)
            last = run.observer().samples().samples[-1]
            self.assertEqual(last.time, settled.endpoint.time)
            self.assertNotEqual(last.signal("source", "y"), 12)
            with self.assertRaises(ServerError):
                run.run_until(time=1.0, generation=0)

    def test_event_run_observation_and_restart_are_generation_scoped(self):
        diagram = Diagram()
        diagram.add_equation("ramp", "x' = 1\ny = x", outputs=["y"], initial_state={"x": 0})
        diagram.add_starter("relay", "hysteresis_relay", parameters={"lower": -1, "upper": 0.375})
        for name in ("ramp", "relay"):
            diagram.root.add_instance(name, name)
        diagram.root.connect(("ramp", "y"), ("relay", "u"))

        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(diagram, 1, solver="rk4", events=True)
            observer = run.observer()
            self.assertTrue(observer.snapshot().events)
            self.assertEqual(run.advance(1).time, 0.375)
            trace = observer.samples()
            self.assertEqual([(row.time, row.signal("relay", "y")) for row in trace.samples],
                             [(0, 0), (0.375, 1)])
            restarted = run.restart()
            self.assertTrue(restarted.events)
            self.assertEqual(restarted.sample_count, 1)
            self.assertEqual(restarted.generation, 1)
            self.assertEqual(restarted.signal("relay", "y"), 0)
            self.assertEqual(run.advance(1).time, 0.375)
            legacy = client.create_run(diagram, 1)
            self.assertFalse(legacy.snapshot().events)
            self.assertEqual(legacy.advance(1).time, 1)
            with self.assertRaisesRegex(ValueError, "events"):
                client.create_run(diagram, 1, events=1)

    def test_adaptive_status_and_actual_sample_times_survive_python_observation(self):
        from rt_sym import AdaptiveStatus

        model = Diagram()
        model.add_equation("decay", "x' = -x\ny = x", outputs=["y"], initial_state={"x": 1})
        model.root.add_instance("decay", "decay")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(model, 0.5, solver="dopri5", max_step=1, abs_tol=1e-9, rel_tol=1e-6)
            self.assertIsInstance(run.snapshot().adaptive, AdaptiveStatus)
            self.assertIsNone(run.snapshot().adaptive.last_step)
            snapshot = run.advance(17)
            self.assertEqual(snapshot.solver, "dopri5")
            self.assertEqual(snapshot.adaptive.min_step, 1e-6)
            self.assertGreater(snapshot.adaptive.rejected_steps, 0)
            self.assertEqual(run.observer().snapshot().adaptive, snapshot.adaptive)
            trace = run.observer().samples(limit=25)
            widths = [b.time - a.time for a, b in zip(trace.samples, trace.samples[1:])]
            self.assertGreater(len({round(width, 6) for width in widths}), 3)
            self.assertEqual(widths[-1], snapshot.adaptive.last_step)
            self.assertLess(max(abs(sample.signal("decay", "y") - math.exp(-sample.time))
                                for sample in trace.samples), 1e-6)
            self.assertIsNone(run.restart().adaptive.last_step)
            self.assertIsNone(client.create_run(model, 0.5).snapshot().adaptive)


class TestSimulationSpeed(unittest.TestCase):
    def final_wait(self, run):
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            snapshot = run.observer().snapshot()
            if snapshot.pace_pending:
                self.assertEqual((snapshot.mode, snapshot.remaining_steps), ("running", 0))
                return snapshot
            time.sleep(0.005)
        self.fail("no final pacing wait appeared")

    def test_speed_settings_round_trip_and_reject_invalid_writes_before_lookup(self):
        for bad in (True, False, "500", 0, -1, 0.5, 500.0, 60_001, None):
            with self.subTest(milliseconds=bad), self.assertRaises(ValueError):
                StepInterval(bad)
        with server() as address:
            run = Client(base_url=address).create_run(build_pilot(), 0.001)
            observer = run.observer()
            legacy = observer._request("GET", "snapshot")
            self.assertNotIn("speed", legacy)
            self.assertNotIn("pace_pending", legacy)
            self.assertEqual((observer.snapshot().speed, observer.snapshot().pace_pending), ("max", False))
            with patch.object(run, "snapshot", wraps=run.snapshot) as current:
                for speed in (True, False, "1", "Max", 0, -1, 0.009, 10.01, None, [], math.nan,
                              math.inf, {"step_interval_ms": 500}):
                    with self.subTest(speed=speed), self.assertRaises(ValueError):
                        run.set_speed(speed)
                current.assert_not_called()
                for count, speed in enumerate((0.01, 0.1, 1, 2, 2.3456, 10, "max",
                                               StepInterval(1), StepInterval(60_000)), 1):
                    with self.subTest(speed=speed):
                        self.assertEqual(run.set_speed(speed).speed, speed)
                        self.assertEqual(run.set_speed(speed, generation=0).speed, speed)
                        self.assertEqual(current.call_count, count)
                        self.assertEqual(observer.snapshot().speed, speed)
                        wire = observer._request("GET", "snapshot")
                        if isinstance(speed, StepInterval):
                            self.assertEqual(wire["speed"], {"step_interval_ms": speed.milliseconds})
                        elif speed == "max":
                            self.assertNotIn("speed", wire)
                        else:
                            self.assertEqual(wire["speed"], speed)
            confirmed = observer.snapshot()
            with self.assertRaises(FrozenInstanceError):
                confirmed.speed.milliseconds = 500
            with self.assertRaises(ServerError) as rejected:
                observer._request("POST", "speed", data={"generation": 0, "speed": {"step_interval_ms": 1}})
            self.assertEqual(rejected.exception.status, 403)
            with self.assertRaises(ServerError) as stale:
                run.set_speed(StepInterval(1), generation=1)
            self.assertEqual(stale.exception.status, 409)
            bad_values = [None, True, False, 0.009, 10.01, "10", [], [1], {},
                          {"step_interval_ms": 1, "rate": 2}, {"other": 5}]
            bad_values.extend({"step_interval_ms": ms} for ms in (None, True, 0, -1, "1", 1.0, 2.5, 60_001))
            for bad in ([], [0, 1], {"speed": 1}, {"generation": 0}, {"generation": 0, "speed": "max", "extra": 0},
                        {"generation": 0, "speed": 1, "step_interval_ms": 50},
                        *({"generation": 0, "speed": value} for value in bad_values)):
                with self.subTest(bad=bad), self.assertRaises(ServerError) as rejected:
                    run._request("POST", "speed", data=bad)
                self.assertEqual(rejected.exception.status, 422)
            self.assertEqual(observer.snapshot(), confirmed)
            for bad in bad_values:
                with self.subTest(response=bad), patch.object(observer, "_request", return_value={**legacy, "speed": bad}):
                    with self.assertRaises(ProtocolError):
                        observer.snapshot()

    def test_final_wait_keeps_active_authority_and_captures_an_immutable_endpoint(self):
        model = Diagram.load(ROOT / "examples" / "operator_panel.json")
        with server() as address:
            client = Client(base_url=address)
            run = client.create_run(model, 1)
            observer = run.observer()
            run.set_speed(0.1)
            immediate = run.run_until(time=0, timeout=0.5)
            self.assertEqual(immediate.stop_reason.basis, "live")
            self.assertEqual(immediate.endpoint.sample_count, 1)
            batch = run.start(1)
            receipt_path = f"batches/{batch.batch_id}?{urlencode({'run_scope': batch.run_scope})}"
            accepted = self.final_wait(run)
            self.assertEqual((accepted.time, accepted.sample_count, accepted.speed), (1, 2, 0.1))
            receipt = observer._request("GET", receipt_path)
            self.assertEqual(receipt["status"], "active")
            self.assertIsNone(receipt["endpoint"])
            with self.assertRaises(TimeoutError):
                run.wait(batch, timeout=0.03, poll_interval=0.005)
            for conflicting in (
                lambda: run.start(1),
                lambda: run.edit_parameter(("Amplifier", "gain"), "gain", 2),
                lambda: run.edit_project_variable("Command", 2, generation=0),
            ):
                with self.assertRaises(ServerError) as conflict:
                    conflicting()
                self.assertEqual(conflict.exception.status, 409)
            separate = client.create_run(model, 0.25)
            self.assertEqual(separate.advance(1, timeout=1).time, 0.25)
            panel = run._request("GET", "panel/controls")
            run._request("POST", "panel/controls", data={
                "generation": 0, "expected_revision": panel["revision"], "request_id": "a" * 32,
                "card_id": "command-switch", "setting": {"position": "on"},
            })
            frozen = run.set_frozen("Amplifier", True, generation=0)
            self.assertTrue(frozen.pace_pending)
            self.assertEqual(frozen.signal("Amplifier", "out"), 2)
            self.assertEqual(frozen.frozen_paths, (("Amplifier",),))
            current = run.set_speed("max", generation=0)
            self.assertEqual(current.speed, "max")
            finished = run.wait(batch, timeout=2)
            self.assertEqual((finished.mode, finished.time, finished.speed), ("paused", 1, 0.1))
            self.assertFalse(finished.pace_pending)
            self.assertEqual(finished.signal("Amplifier", "out"), 0)
            self.assertEqual(finished.frozen_paths, ())
            self.assertEqual(finished.project_variables["Command"], 0)
            self.assertEqual(observer.snapshot().signal("Amplifier", "out"), 2)
            self.assertEqual(run.set_speed(10).speed, 10)
            self.assertEqual(run.wait(batch), finished)

            interval = StepInterval(60_000)
            run.set_speed(interval)
            interrupted = run._start_batch({"steps": 4, "generation": 0, "until": {"time": 1.25}})
            self.assertEqual(self.final_wait(run).time, 1.25)
            self.assertEqual(observer.sample(2, generation=0).time, 1.25)
            self.assertEqual(run.pause().time, 1.25)
            paused_path = f"batches/{interrupted.batch_id}?{urlencode({'run_scope': interrupted.run_scope})}"
            self.assertEqual(observer._request("GET", paused_path), {
                "batch_id": interrupted.batch_id, "status": "interrupted", "endpoint": None,
                "failure": None, "interrupted_at": {"generation": 0, "index": 2, "time": 1.25},
            })
            with self.assertRaises(BatchInterrupted):
                run.wait(interrupted)
            checkpoint = run.save_checkpoint("Interval", generation=0, index=2)
            superseded = run.start(1)
            self.assertEqual(self.final_wait(run).time, 2.25)
            previous = observer._request("GET", paused_path)
            self.assertEqual(previous["status"], "superseded")
            self.assertNotIn("interrupted_at", previous)
            reset = run.restart()
            self.assertEqual((reset.time, reset.generation, reset.speed), (0, 1, interval))
            with self.assertRaises(BatchSuperseded):
                run.wait(superseded)
            with self.assertRaises(ServerError) as stale:
                run.set_speed(10, generation=0)
            self.assertEqual(stale.exception.status, 409)
            self.assertEqual(observer.snapshot().speed, interval)
            run.set_speed("max")
            self.assertEqual(run.advance(1).sample_count, 2)
            branch = run.restore_checkpoint(checkpoint.checkpoint_id, attempt_id="interval")
            self.assertEqual(branch.observer().snapshot().speed, interval)
            batch = branch.start(1)
            self.assertEqual(self.final_wait(branch).time, 2.25)
            with self.assertRaises(TimeoutError):
                branch.wait(batch, timeout=0.03)
            branch.set_speed("max")
            self.assertEqual(branch.wait(batch, timeout=2).speed, interval)

    def test_failed_restart_keeps_the_current_final_wait(self):
        high = float.fromhex("0x1p+1023")
        model = Diagram.load(ROOT / "tests" / "fixtures" / "dead_zone_overflow.json").to_dict()
        model["definitions"]["switch"]["parameters"] = {"time": 0.5, "before": high, "after": 0}
        model["definitions"]["limit"]["parameters"] = {"lower": -high, "upper": high}
        with server() as address:
            run = Client(base_url=address).create_run(Diagram.from_dict(model), 0.5)
            run.advance(1)
            run.edit_parameter(("actuator", "limit"), "upper", -high)
            run.set_speed(StepInterval(5000))
            batch = run.start(1)
            accepted = self.final_wait(run)
            self.assertEqual((accepted.generation, accepted.time, accepted.sample_count), (0, 1, 3))
            with self.assertRaises(ServerError) as rejected:
                run.restart()
            self.assertEqual(rejected.exception.status, 422)
            self.assertEqual(run.snapshot(), accepted)
            run.set_speed("max")
            completed = run.wait(batch, timeout=2)
            self.assertEqual((completed.generation, completed.time, completed.speed), (0, 1, StepInterval(5000)))

    def test_live_target_and_failed_attempt_complete_without_a_charge(self):
        diagram = Diagram()
        diagram.add_equation("guard", "x' = -1/x", initial_state={"x": 1})
        diagram.root.add_instance("guard", "guard")
        with server() as address:
            run = Client(base_url=address).create_run(diagram, 1)
            for speed in (0.01, StepInterval(60_000)):
                run.set_speed(speed)
                result = run.run_until(time=0, timeout=1)
                self.assertEqual((result.stop_reason.basis, result.endpoint.speed), ("live", speed))
                with self.assertRaisesRegex(RunFailed, "division by zero"):
                    run.advance(1, timeout=1)
                current = run.snapshot()
                self.assertEqual((current.time, current.sample_count, current.pace_pending), (0, 1, False))

    def test_paced_fixed_and_adaptive_traces_match_max_with_events_and_scheduled_writes(self):
        from rt_sym import ExperimentPlan

        model = Diagram()
        model.add_equation("ramp", "x' = 100\ny = x", outputs=["y"], initial_state={"x": 0})
        model.add_equation("decay", "x' = -400*x\ny = x", outputs=["y"], initial_state={"x": 1})
        model.add_starter("source", "constant")
        model.add_starter("relay", "hysteresis_relay", parameters={"lower": -1, "upper": 0.375})
        for name in ("ramp", "decay", "source", "relay"):
            model.root.add_instance(name, name)
        model.root.connect(("ramp", "y"), ("relay", "u"))
        plan = ExperimentPlan.from_dict({
            "kind": "rt-sym-experiment", "version": 1,
            "writes": [{"time": 0.006, "target": {"kind": "parameter", "path": ["source"], "member": "value"},
                        "value": 1}],
            "alarms": [{"name": "Relay on", "signal": {"instance": ["relay"], "member": "y"}}],
        })
        with server() as address:
            client = Client(base_url=address)
            cases = (("euler", False, {}), ("rk4", True, {}),
                     ("dopri5", True, {"abs_tol": 1e-8, "rel_tol": 1e-6, "max_step": 0.02}))
            for solver, events, adaptive in cases:
                reference = None
                for speed in ("max", 0.1, 1, 2.3456, 10, StepInterval(2)):
                    with self.subTest(solver=solver, speed=speed):
                        run = client.create_run(model, 0.0125, solver=solver, events=events,
                                                experiment=plan if events else None, **adaptive)
                        run.set_speed(speed)
                        result = run.run_until(time=0.031, max_steps=200, timeout=3)
                        end = result.endpoint
                        self.assertEqual((end.time, end.speed, end.remaining_steps), (0.031, speed, 0))
                        self.assertEqual((result.stop_reason.kind, result.stop_reason.basis),
                                         ("time_reached", "accepted"))
                        samples = run.samples(limit=512).samples
                        self.assertEqual(end.sample_count, len(samples))
                        if solver == "dopri5":
                            self.assertGreater(end.adaptive.rejected_steps, 0)
                        journal = run.journal().records
                        if events:
                            self.assertEqual(end.experiment.applied_groups, 1)
                            localized = [record for record in journal if record.kind == "alarm_raised"]
                            self.assertEqual(len(localized), 1)
                            self.assertAlmostEqual(localized[0].time, 0.00375, delta=1e-9)
                            self.assertEqual([record.time for record in journal if record.kind == "schedule_applied"],
                                             [0.006])
                        observed = (samples, journal, end.states, end.adaptive, result.stop_reason)
                        if reference is None:
                            reference = observed
                        else:
                            self.assertEqual(observed, reference)


class TestRecordedFrames(unittest.TestCase):
    def test_adaptive_time_seek_preserves_adjacent_events_and_nested_vector_names(self):
        model = Diagram()
        first = 0.25
        second = math.nextafter(first, math.inf)
        model.add_starter("step", "step")
        model.add_equation("decay", "x' = -8*x\ny = x", outputs=["y"], initial_state={"x": 3})
        model.add_mux("mux", width=2)
        mux = Graph()
        mux.add_instance("lane / y", "mux")
        model.add_subsystem("pack", mux, inputs={"a": [("lane / y", "u1")],
                            "b": [("lane / y", "u2")]}, outputs={"bus": ("lane / y", "y")})
        child = Graph()
        child.add_instance("pack.μ", "pack")
        model.add_subsystem("assembly", child, inputs={"a": [("pack.μ", "a")],
                            "b": [("pack.μ", "b")]}, outputs={"bus": ("pack.μ", "bus")})
        for name, event_time in (("first", first), ("second", second)):
            model.root.add_instance(name, "step", parameters={"time": event_time, "before": 0, "after": 1})
        model.root.add_instance("decay", "decay")
        for name in ("first.axis / 1", "second.axis"):
            model.root.add_instance(name, "assembly")
            model.root.connect(("first", "y"), (name, "a"))
            model.root.connect(("second", "y"), (name, "b"))
        outputs = [
            (("first.axis / 1", "pack.μ", "lane / y"), "y[2]"),
            ("first.axis / 1", "bus[2]"),
            ("second.axis", "bus[1]"),
        ]
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(
                model, 0.5, solver="dopri5", abs_tol=1e-8, rel_tol=1e-6,
                max_step=0.5, events=True, record_states=True,
            )
            observer = run.observer()
            target = run.run_until(time=0.75, max_steps=200)
            self.assertTrue(target.endpoint.record_states)
            self.assertGreater(target.endpoint.adaptive.rejected_steps, 0)
            self.assertEqual(target.endpoint.time, 0.75)
            rows = observer.samples(signals=outputs, limit=512).samples
            self.assertEqual(len(rows), target.endpoint.sample_count)
            times = [row.time for row in rows]
            self.assertEqual(times.index(second), times.index(first) + 1)
            for time, index in [(-1, 0), (first, times.index(first)), (second, times.index(second)),
                                (0.625, max(i for i, t in enumerate(times) if t <= 0.625)),
                                (50, len(rows) - 1)]:
                with self.subTest(time=time):
                    with patch.object(observer, "_request", wraps=observer._request) as request:
                        frame = observer.frame(generation=0, time=time, signals=outputs + outputs,
                                               states=[("decay", "x")])
                        self.assertEqual(request.call_count, 1)
                    self.assertIsInstance(frame, RecordedFrame)
                    self.assertEqual((frame.index, frame.time), (index, times[index]))
                    self.assertEqual((frame.first_index, frame.first_time), (0, 0))
                    self.assertEqual((frame.last_index, frame.last_time), (len(rows) - 1, 0.75))
                    self.assertEqual(list(frame.signals), sorted(rows[index].signals))
                    self.assertEqual(
                        {key: reading.value for key, reading in frame.signals.items()}, rows[index].signals,
                    )
                    self.assertAlmostEqual(frame.state("decay", "x").value, 3 * math.exp(-8 * frame.time),
                                           delta=2e-6)
                    self.assertEqual(frame, run.frame(generation=0, index=index, signals=outputs,
                                                      states=[("decay", "x")]))
            old = observer.frame(generation=0, time=first, signals=outputs)
            with self.assertRaises(TypeError):
                old.signals[(("unknown",), "y")] = FrameReading(0)
            immediate = run.run_until(time=0.75, max_steps=1)
            self.assertEqual(immediate.stop_reason.basis, "live")
            self.assertEqual(immediate.endpoint.sample_count, len(rows))
            run.advance(1)
            extended = observer.frame(generation=0, time=first, signals=outputs)
            self.assertEqual((extended.index, extended.time, extended.signals),
                             (old.index, old.time, old.signals))
            self.assertEqual(extended.last_index, old.last_index + 1)
            self.assertEqual(observer.sample_at_time(first, tolerance=0, signals=outputs).index, old.index)

    def test_live_edits_and_thaw_leave_frames_and_disabled_reasons_intact(self):
        model = Diagram.load(ROOT / "tests" / "fixtures" / "disabled_branch.json")
        model.add_starter("read_gain", "gain", parameters={"gain": 2})
        model.root.add_instance("Follower", "read_gain")
        model.root.connect(("Source", "y"), ("Follower", "u"))
        disabled = ("Shell", "Bypass", "Integral")
        active = ("Shell", "Active", "Integral")
        selection = {"signals": [("Follower", "y"), (disabled, "y"), (("Shell", "Delay"), "y"),
                                 (("Shell", "Bypass"), "out")],
                     "states": [(active, "x"), (disabled, "x")]}
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(model, 0.25, record_states=True)
            run.set_frozen("Follower", True, generation=0)
            run.advance(1)
            before = run.frame(generation=0, index=1, **selection)
            self.assertEqual(run.frame(generation=0, time=0.125).index, 0)
            edited = run.edit_parameter("Source", "value", 5)
            self.assertEqual(edited.signal("Follower", "y"), 6)
            thawed = run.set_frozen("Follower", False, generation=0)
            self.assertEqual(thawed.signal("Follower", "y"), 10)
            self.assertEqual(run.observer().frame(generation=0, index=1, **selection), before)
            self.assertEqual(before.signal("Follower", "y"), FrameReading(6))
            self.assertEqual(before.state(active, "x"), FrameReading(7.75))
            self.assertEqual(before.signal(disabled, "y"), FrameReading(None, "inactive"))
            self.assertEqual(before.state(disabled, "x"), FrameReading(None, "inactive"))
            self.assertEqual(before.signal(("Shell", "Bypass"), "out"), FrameReading(3))
            self.assertEqual(before.signal(("Shell", "Delay"), "y"), FrameReading(0))
            plain = client.create_run(model, 0.25)
            self.assertFalse(plain.snapshot().record_states)
            frame = plain.frame(generation=0, index=0, **selection)
            self.assertEqual(frame.state(disabled, "x"), FrameReading(None, "inactive"))
            self.assertEqual(frame.state(active, "x"), FrameReading(None, "state_not_recorded"))
            self.assertEqual(plain.sample(0).signal(disabled, "y"), 0)
            self.assertEqual(plain.sample_at_time(0, tolerance=0), plain.sample(0))

    def test_wire_errors_and_restart_keep_generation_and_projection_coherent(self):
        on = {"instance": ["plant"], "member": "y"}
        state = {"instance": ["plant"], "member": "x"}
        query = {"generation": 0, "index": 1, "signals": [on], "states": [state]}
        model = Diagram()
        model.add_equation("plant", "x' = rate\ny = x + rate", outputs=["y"],
                           initial_state={"x": 3}, parameters={"rate": 2})
        model.root.add_instance("plant", "plant")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(model, 0.25, record_states=True)
            run.advance(1)
            observer = run.observer()
            url = f"{endpoint}/v1/runs/{run.run_id}/samples/frame"

            def post(data, credential=observer.credential):
                if not isinstance(data, bytes):
                    data = json.dumps(data).encode()
                headers = {"Content-Type": "application/json"}
                if credential is not None:
                    headers["Authorization"] = f"Bearer {credential}"
                try:
                    with urlopen(Request(url, data=data, headers=headers), timeout=3) as response:
                        return response.status, json.load(response)
                except HTTPError as error:
                    with error:
                        return error.code, json.load(error)

            self.assertEqual(post(query, run.credential), post(query))
            self.assertEqual(post(query, None)[0], 401)
            self.assertEqual(post(query, client.create_run(model, 0.25).credential)[0], 401)
            self.assertEqual(post(b"{")[0], 400)
            for invalid in (
                [], {}, {"generation": 0}, {"generation": None, "index": 0},
                {"generation": 0, "index": 0, "time": 0},
                {"generation": 0, "index": 0, "time": None},
                {"generation": 0, "index": -1}, {"generation": 0, "time": "0"},
                {"generation": 0, "time": False}, {"generation": 0, "index": 0, "states": None},
                {"generation": 0, "index": 0, "signals": [[["plant"], "y"]]},
            ):
                with self.subTest(invalid=invalid):
                    self.assertEqual(post(invalid)[0], 422)
            for bad in (
                {"index": 2}, {"signals": [{**on, "member": "x"}]},
                {"states": [{**state, "member": "y"}]}, {"signals": [on] * 512},
            ):
                self.assertEqual(post({**query, **bad})[0], 400)
            self.assertEqual(post({**query, "signals": [on] * 511}), post(query))
            prefix = b'{"generation":0,"index":0}'
            self.assertEqual(post(prefix.ljust(128 * 1024, b" "))[0], 200)
            status, failure = post(prefix.ljust(128 * 1024 + 1, b" "))
            self.assertEqual(status, 413)
            self.assertIn("split the projection", failure["error"])
            with self.assertRaisesRegex(ValueError, "finite"):
                observer.frame(generation=0, time=10 ** 400)

            accepted = post(query)
            run.edit_parameter("plant", "rate", 5)
            beginning = threading.Event()
            reads = []

            def read_while_restarting():
                beginning.set()
                for _ in range(16):
                    reads.append(post(query))

            thread = threading.Thread(target=read_while_restarting)
            thread.start()
            self.assertTrue(beginning.wait(3))
            run.restart()
            thread.join(3)
            self.assertEqual(len(reads), 16)
            conflict = (409, {"error": "trace generation changed", "generation": 1})
            self.assertTrue(all(result in (accepted, conflict) for result in reads))
            self.assertEqual(post({**query, "index": 99, "states": [{**state, "member": "unknown"}]}),
                             conflict)
            with self.assertRaises(TraceResetError) as stale:
                observer.frame(generation=0, index=1)
            self.assertEqual((stale.exception.requested, stale.exception.current), (0, 1))
            reset = observer.frame(generation=1, time=100, signals=[("plant", "y")], states=[("plant", "x")])
            self.assertEqual((reset.index, reset.time, reset.last_index), (0, 0, 0))
            self.assertEqual((reset.signal("plant", "y"), reset.state("plant", "x")),
                             (FrameReading(8), FrameReading(3)))


class TestMimicSvg(unittest.TestCase):
    def diagram(self):
        diagram = Diagram()
        diagram.set_mimic({"version": 1, "artboard": {"width": 320, "height": 240, "background": "#ffffff"}, "items": []})
        return diagram

    def test_shared_svg_corpus_and_exact_effective_paint(self):
        cases = json.loads((ROOT / "tests" / "fixtures" / "mimic_svg.json").read_text(encoding="utf-8"))
        diagram = self.diagram()
        for index, case in enumerate(cases):
            with self.subTest(name=case["label"]):
                if case["valid"]:
                    diagram.import_mimic_svg(case["source"], symbol_id=str(index), name="Valve / μ")
                else:
                    before = diagram.mimic
                    with self.assertRaises(ValueError):
                        diagram.import_mimic_svg(case["source"], symbol_id=str(index), name="Valve / μ")
                    self.assertEqual(diagram.mimic, before)
        definition = diagram.mimic["symbols"][0]
        self.assertEqual(definition["view_box"], ["-20", "-10", "1e2", "50"])
        path, rect, ellipse, line, polygon, polyline, circle = definition["shapes"]
        self.assertEqual((path["fill"], path["stroke"], path["stroke_width"], path["fill_rule"]),
                         ("currentColor", "#112233", "0.125", "evenodd"))
        self.assertEqual(path["commands"][:2], [["M", "0.10e1", "-0.5"], ["L", "1", "2"]])
        self.assertEqual(path["commands"][-3:], [["A", "1", "2", "30", "0", "1", "3", "4"], ["z"], ["m", "0", "0"]])
        self.assertEqual((rect["x"], rect["rx"], ellipse["fill"], line["y2"], len(polygon["points"]), polyline["stroke"], circle["fill"]),
                         ("0", "0.5", "#DDEEFF", "0", 3, "none", "#AABBCC"))
        clean = "<svg viewBox='0 0 1 1'><line/></svg>"
        for raw in (clean.encode("utf-16le"), clean.encode("utf-16be"), b"\xff", b"\xef\xbb\xbf" * 2 + clean.encode()):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                diagram.import_mimic_svg(raw, symbol_id="bad", name="Bad")
        before = diagram.mimic
        with self.assertRaisesRegex(ValueError, "Duplicate Mimic symbol ID"):
            diagram.import_mimic_svg(clean, symbol_id="0", name="Duplicate")
        self.assertEqual(diagram.mimic, before)
        crafted = diagram.to_dict()
        crafted["mimic"]["symbols"][0]["shapes"][0]["onload"] = "run()"
        with self.assertRaises(ValueError):
            Diagram.from_dict(crafted)
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "symbols.json"
            diagram.save(path)
            self.assertEqual(Diagram.load(path).mimic, diagram.mimic)

    def test_import_and_expanded_limits_leave_the_scene_intact(self):
        def svg(markup):
            return f'<svg viewBox="0 0 1 1">{markup}</svg>'

        diagram = self.diagram()
        paths = lambda count: svg('<path d="M0 0' + ' 1 1' * (count - 1) + '"/>')
        points = lambda count: svg('<polyline points="' + '0,0 ' * count + '"/>')
        depth = lambda count: svg('<g>' * count + '<line/>' + '</g>' * count)
        leaves = lambda count: svg('<line/>' * count)
        elements = lambda count: svg('<g/>' * (count - 65) + '<line/>' * 64)
        file = lambda size: svg('<line/>').ljust(size).encode()
        coordinate = ".123456789012345678901234567890"
        encoded = lambda count: svg(('<polyline points="' + (coordinate + ',' + coordinate + ' ') * count + '"/>') * 4)
        limits = [(paths(128), paths(129)), (points(128), points(129)), (depth(5), depth(6)),
                  (leaves(64), leaves(65)), (elements(128), elements(129)),
                  (file(32768), file(32769)), (encoded(110), encoded(120))]
        self.assertLess(len(encoded(120).encode()), 32768)
        for index, (within, over) in enumerate(limits):
            with self.subTest(limit=index):
                diagram.import_mimic_svg(within, symbol_id=str(index), name="Valve")
                before = diagram.mimic
                with self.assertRaises(ValueError):
                    diagram.import_mimic_svg(over, symbol_id="over", name="Valve")
                self.assertEqual(diagram.mimic, before)

        for identifier, maximum, error in (("1", 128, "16,384"), ("3", 64, "4,096")):
            scene = diagram.mimic
            scene["items"] = [{"id": str(i), "name": "Valve", "kind": "symbol", "symbol_id": identifier,
                               "x": 0, "y": 0, "width": 50, "height": 100, "tint": "#BC3200"}
                              for i in range(maximum)]
            diagram.set_mimic(scene)
            before = diagram.mimic
            scene["items"].append({**scene["items"][0], "id": "extra"})
            with self.assertRaisesRegex(ValueError, error):
                diagram.set_mimic(scene)
            self.assertEqual(diagram.mimic, before)
        for index in range(len(limits), 32):
            diagram.import_mimic_svg(leaves(1), symbol_id=str(index), name="Valve")
        before = diagram.mimic
        with self.assertRaises(ValueError):
            diagram.import_mimic_svg(leaves(1), symbol_id="duplicate", name="Valve")
        self.assertEqual(diagram.mimic, before)


class TestMimic(unittest.TestCase):
    def test_pump_diagnostics_save_exact_selectors_and_detached_rows(self):
        diagram = Diagram.load(ROOT / "examples" / "three_reservoir_station.json")
        scene = diagram.mimic
        pump, standby = [item for item in scene["items"] if item["kind"] == "pump"]
        self.assertEqual(pump["diagnostics"]["command"],
                         {"kind": "output", "path": ["Station control"], "port": "primary_run"})
        high = standby["diagnostics"]["checks"][1]
        self.assertEqual(high["source"]["path"], ["Station control", "Receiver high relay"])
        self.assertEqual(high["context"]["source"]["path"], ["Receiving reservoir"])
        self.assertEqual(high["pass_value"], 0)
        row = {"label": "Permit 🔧", "block_text": "Waiting for permissive", "pass_value": 1,
               "source": {"kind": "output", "path": ["Bay / A", "Enable.β"], "port": "y / [2]", "lane": 2},
               "when": {"value": 0}, "context": {"label": "Level", "unit": "m³"}}
        good = {"checks": [row], "command": pump["diagnostics"]["command"]}
        pump["diagnostics"] = good
        diagram.set_mimic(scene)
        saved = diagram.to_dict()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "checks.json"
            diagram.save(path)
            self.assertEqual(Diagram.load(path).to_dict(), saved)
        for invalid in (None, {"checks": []}, {"checks": [row] * 6}, {**good, "command": None},
                        {"checks": [{**row, "pass_value": True}]},
                        {"checks": [{**row, "block_text": "é" * 81}]},
                        {"checks": [{**row, "when": {"value": "0"}}]},
                        {"checks": [{**row, "context": {"label": "depth", "unit": "🔧" * 13}}]},
                        {"checks": [{**row, "source": {"kind": "state", "path": ["Bay"], "member": "h"}}]}):
            with self.subTest(invalid=invalid):
                pump["diagnostics"] = invalid
                with self.assertRaises(ValueError):
                    diagram.set_mimic(scene)
                self.assertEqual(diagram.to_dict(), saved)

    def test_saved_pump_rotation_and_custom_travel_are_bounded_and_detachable(self):
        example = Path(__file__).resolve().parents[1] / "examples" / "three_reservoir_station.json"
        diagram = Diagram.load(example)
        scene = diagram.mimic
        pump = next(item for item in scene["items"] if item["id"] == "primary-pump")
        valve = next(item for item in scene["items"] if item["id"] == "transfer-valve")
        self.assertEqual(pump["rotation"], {"mode": "running"})
        self.assertEqual(valve["travel"]["source"], {"kind": "output", "path": ["Transfer valve"], "port": "opening"})
        saved_rotation = {"mode": "shaft_turns", "rated_rpm": "1.440e3",
                          "source": {"kind": "state", "path": ["Pump / α"], "member": "turns"}}
        pump["rotation"] = saved_rotation
        travel = valve["travel"]
        valve["travel"] = {"minimum": travel["minimum"], "maximum": travel["maximum"],
                           "track": {"x": 95, "closed_y": 20, "open_y": 5}}
        diagram.set_mimic(scene)
        saved = diagram.to_dict()
        self.assertEqual(Diagram.from_dict(saved).mimic, diagram.mimic)
        for rpm in ("0.0099", "1000001", "1e309", 1440):
            pump["rotation"] = {**saved_rotation, "rated_rpm": rpm}
            with self.assertRaises(ValueError):
                diagram.set_mimic(scene)
            self.assertEqual(diagram.to_dict(), saved)
        pump["rotation"] = saved_rotation
        for track in ({"x": "5"}, {"x": 4}, {"x": 96}, {"open_y": 20}, {"transform": "rotate(45)"}):
            valve["travel"] = {**travel, "track": {"x": 5, "closed_y": 20, "open_y": 95, **track}}
            with self.assertRaises(ValueError):
                diagram.set_mimic(scene)
            self.assertEqual(diagram.to_dict(), saved)

    def test_shaft_turns_recipe_records_identical_boundary_values_on_both_solvers(self):
        diagram = Diagram()
        diagram.add_starter("RPM", "constant", parameters={"value": 720})
        diagram.add_starter("Scale", "gain", parameters={"gain": 1 / 60})
        diagram.add_starter("Turns", "integrator", initial_state={"x": 0})
        for name in ("RPM", "Scale", "Turns"):
            diagram.root.add_instance(name, name)
        diagram.root.connect(("RPM", "y"), ("Scale", "u"))
        diagram.root.connect(("Scale", "y"), ("Turns", "u"))
        with server() as endpoint:
            client = Client(base_url=endpoint)
            for solver in ("rk4", "dopri5"):
                run = client.create_run(diagram, 1 / 64, solver=solver)
                for index, (rpm, expected) in enumerate(zip((720, 1440, 0, -360), (6, 18, 18, 15)), 1):
                    run.edit_parameter(("RPM",), "value", rpm)
                    time = index / 2
                    run.run_until(time=time)
                    end = run.snapshot()
                    self.assertEqual(end.time, time)
                    self.assertAlmostEqual(end.signal(("Turns",), "y"), expected, places=10)
                    saved = run.sample(end.sample_count - 1, generation=end.generation,
                                       signals=[(("Turns",), "y"), (("RPM",), "y")])
                    self.assertAlmostEqual(saved.signal(("Turns",), "y"), expected, places=10)
                    self.assertEqual(saved.signal(("RPM",), "y"), rpm)

    def test_equipment_details_round_trip_without_changing_other_metadata(self):
        example = Path(__file__).resolve().parents[1] / "examples" / "three_reservoir_station.json"
        diagram = Diagram.load(example)
        scene = diagram.mimic
        self.assertEqual(sum(bool(item.get("details")) for item in scene["items"]), 7)
        valve = next(item for item in scene["items"] if item["id"] == "transfer-valve")
        previous_bindings = valve["bindings"]
        valve["details"] = [
            {"label": "Lane 🔧", "unit": "m³/s",
             "source": {"kind": "output", "path": ["Unit / A", "Mux"], "port": "y", "lane": 2}},
            {"label": "Recorded state", "source": {"kind": "state", "path": ["A.β"], "member": "h"}},
            {"label": "Former reading"},
        ]
        diagram.set_mimic(scene)
        expected = diagram.to_dict()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "station.json"
            diagram.save(path)
            self.assertEqual(Diagram.load(path).to_dict(), expected)
        saved_valve = next(item for item in expected["mimic"]["items"] if item["id"] == "transfer-valve")
        self.assertEqual(saved_valve["bindings"], previous_bindings)
        for invalid in (None, [*valve["details"], {"label": "Fourth"}], [{"label": "é" * 49}],
                        [{"label": "Unit", "unit": "🔧" * 13}], [{"label": "Bad source", "source": None}]):
            valve["details"] = invalid
            with self.assertRaises(ValueError):
                diagram.set_mimic(scene)
            self.assertEqual(diagram.to_dict(), expected)

    def test_place_shared_commands_and_keep_detached_proofs_from_reviving(self):
        diagram = Diagram()
        instance = "Valve / α.1 [2]"
        diagram.add_starter("constant", "constant")
        diagram.root.add_instance(instance, "constant")
        diagram.set_mimic({"version": 1, "artboard": {"width": 600, "height": 300, "background": "#ffffff"},
                           "items": []})
        target = {"kind": "parameter", "path": [instance], "member": "value"}
        card = {"id": "Exact / μ[2]", "kind": "switch", "label": "Valve", "target": target,
                "off": {"label": "Low", "value": 100000000000000020000},
                "on": {"label": "High", "value": 100000000000000000000}}
        first = {"id": "low", "name": "Lower", "kind": "button", "position": "off",
                 "x": 30, "y": 40, "width": 220, "height": 155}
        second = {"id": "switch", "name": "Valve", "kind": "switch",
                  "x": 315, "y": 40, "width": 220, "height": 155}
        diagram.set_mimic_control(first, switch=card)
        decoded = diagram.to_dict()
        decoded["operator_panel"]["cards"] = [card]
        diagram = Diagram.from_dict(decoded)
        diagram.set_mimic_control(second, switch=decoded["operator_panel"]["cards"][0])
        saved = diagram.to_dict()
        self.assertEqual(len(saved["operator_panel"]["cards"]), 1)
        self.assertEqual(saved["mimic"]["items"][0]["control"], saved["mimic"]["items"][1]["control"])
        self.assertEqual(float(saved["mimic"]["items"][0]["control"]["off"]["value"]), float(card["off"]["value"]))
        for change in ({**card, "off": {**card["off"], "value": 3}}, {**card, "on": {**card["on"], "value": True}}):
            with self.assertRaises(ValueError):
                diagram.set_mimic_control(first, switch=change)
            self.assertEqual(diagram.to_dict(), saved)
        with self.assertRaises(ValueError):
            diagram.set_mimic_control({**second, "bindings": []}, switch=card)
        self.assertEqual(diagram.to_dict(), saved)
        missing = Diagram.from_dict({**saved, "operator_panel": {"cards": []}})
        missing.set_mimic_control(first, switch=card)
        self.assertIn("control", missing.mimic["items"][0])
        self.assertNotIn("control", missing.mimic["items"][1])
        duplicate = Diagram.from_dict({**saved, "operator_panel": {"cards": [card, {"id": card["id"]}]}})
        self.assertTrue(all("control" not in item for item in duplicate.mimic["items"]))

        variable = "Valve / setting"
        diagram.set_project_variable(variable, 0)
        diagram.bind_parameter(instance, "value", variable)
        diagram.detach_parameter(instance, "value")
        self.assertTrue(all("control" not in item for item in diagram.mimic["items"]))
        zero = {**card, "id": "zero", "target": {"kind": "project_variable", "name": variable},
                "off": {"label": "Stop", "value": -0.0}, "on": {"label": "Enable", "value": 1}}
        diagram.set_mimic_control(second, switch=zero)
        self.assertEqual(diagram.mimic["items"][1]["control"]["off"]["value"], "0")
        reopened = diagram.to_dict()
        reopened["operator_panel"]["cards"][1]["off"]["value"] = -0.0
        self.assertNotIn("control", Diagram.from_dict(reopened).mimic["items"][1])
        diagram.remove_project_variable(variable)
        diagram.set_project_variable(variable, 0)
        self.assertNotIn("control", diagram.mimic["items"][1])

    def test_mimic_commands_share_authorized_receipts_but_not_accepted_history(self):
        diagram = Diagram()
        diagram.add_starter("constant", "constant", parameters={"value": 0})
        diagram.root.add_instance("Opening", "constant")
        diagram.set_mimic({"version": 1, "artboard": {"width": 320, "height": 240, "background": "#ffffff"},
                           "items": []})
        card = {"id": "intake", "kind": "switch", "label": "Intake",
                "target": {"kind": "parameter", "path": ["Opening"], "member": "value"},
                "off": {"label": "Close", "value": 0}, "on": {"label": "Open", "value": 1}}
        diagram.set_mimic_control({"id": "open", "name": "Open", "kind": "button", "position": "on",
                                   "x": 0, "y": 0, "width": 220, "height": 155}, switch=card)
        with server() as url:
            run = Client(base_url=url).create_run(diagram, .125)
            observer = run.observer()
            request = {"card_id": "intake", "setting": {"position": "on"},
                       "generation": 0, "expected_revision": 0, "request_id": "mimic-test"}
            with self.assertRaises(ServerError) as forbidden:
                observer._request("POST", "panel/controls", data=request)
            self.assertEqual(forbidden.exception.status, 403)
            acknowledged = run._request("POST", "panel/controls", data=request)
            self.assertEqual((acknowledged["revision"], acknowledged["index"], acknowledged["time"]), (1, 0, 0))
            self.assertEqual(run._request("POST", "panel/controls", data=request), acknowledged)
            reader = observer._request("GET", "panel/controls")
            self.assertNotIn("receipt", reader)
            self.assertEqual(reader["controls"][0]["value"], 1)
            self.assertEqual(run.snapshot().signal("Opening", "y"), 1)
            opening = (("Opening",), "y")
            frame = observer.frame(generation=0, index=0, signals=[opening])
            self.assertEqual(frame.signal("Opening", "y").value, 0)
            self.assertEqual(run.advance(1, timeout=1).signal("Opening", "y"), 1)
            self.assertEqual(observer.frame(generation=0, index=1, signals=[opening]).signal("Opening", "y").value, 1)

    def test_presentation_rules_keep_typed_defaults_literal_text_and_exact_source(self):
        diagram = Diagram()
        diagram.add_starter("source", "constant")
        diagram.root.add_instance("Plant / μ", "source")
        source = {"kind": "output", "path": ["Plant / μ"], "port": "y"}
        text = {"property": "text", "mode": "number", "default": "<img src=x> · Δ💧",
                "precision": 9, "unit": "m³/s", "source": source}
        color = {"property": "color", "mode": "ranges", "default": "#A0043B", "source": source,
                 "bands": [{"to": "0.0", "value": "#001122"}, {"from": "-0", "value": "#009961"}]}
        motion = {"property": "offset_y", "mode": "linear", "default": -16, "minimum": "-1e308",
                  "maximum": "1e308", "start": 4096, "end": -4096}
        visibility = {"property": "visible", "mode": "ranges", "default": False, "source": source,
                      "bands": [{"from": "5e-324", "value": True}]}
        item = {"id": "notice", "name": "Fault notice", "kind": "label",
                "x": 85, "y": 30, "width": 210, "height": 40, "text": "Plant status", "color": "#335566",
                "alignment": "left", "weight": "semibold", "font_size": 16,
                "bindings": [text, color, motion, visibility]}
        scene = {"version": 1, "artboard": {"width": 320, "height": 240, "background": "#ffffff"},
                 "items": [item]}
        diagram.set_mimic(scene)
        for bindings in ([color, color], [{**text, "precision": 10}], [{**text, "default": "\ud800"}],
                         [{**visibility, "default": 0}], [{**motion, "start": 4097}],
                         [{**color, "default": "url(https://example.invalid/)"}],
                         [{**color, "bands": [{"to": "5e-324", "value": "#123456"},
                                              {"from": "4.9e-324", "value": "#654321"},
                                              {"from": "0.3", "value": "#332211"}]}],
                         [{**color, "bands": [{"from": "-0", "to": "0.0", "value": "#123456"}]}]):
            with self.subTest(bindings=bindings), self.assertRaises(ValueError):
                diagram.set_mimic({**scene, "items": [{**item, "bindings": bindings}]})
        self.assertEqual(diagram.mimic, scene)
        with TemporaryDirectory() as temporary:
            file = Path(temporary) / "fault.json"
            diagram.save(file)
            self.assertEqual(Diagram.load(file).mimic, scene)
        diagram.set_mimic({**scene, "items": [{**item, "bindings": []}]})
        self.assertNotIn("bindings", diagram.mimic["items"][0])

    def test_process_metadata_preserves_decimal_spelling_and_qualified_bindings(self):
        diagram = Diagram()
        state = {"kind": "state", "path": ["Reservoir / A.μ", "Tank"], "member": "level"}
        output = {"kind": "output", "path": ["Pump / B"], "port": "flow", "lane": 2}
        box = {"x": 0, "y": 0, "width": 160, "height": 100}
        tank = {"id": "tank", "name": "Tank", "kind": "tank", **box,
                "minimum": "-0.0", "maximum": "5e-324", "source": state, "unit": "m³"}
        pipe = {"id": "pipe", "name": "Transfer", "kind": "pipe", **box,
                "points": [{"x": 0, "y": 0}, {"x": 90, "y": 40}, {"x": 160, "y": 100}],
                "source": output}
        lamp = {"id": "lamp", "name": "Demand", "kind": "lamp", **box,
                "mode": "threshold", "threshold": "1e-7"}
        scene = {"version": 1, "artboard": {"width": 320, "height": 240, "background": "#E4f4ee"},
                 "items": [tank, pipe, lamp]}
        diagram.set_mimic(scene)
        for maximum in ("0", "0.0", "1e309", "1e-999", "+1", "١", "1e-7\n", 1):
            with self.subTest(maximum=maximum), self.assertRaises(ValueError):
                diagram.set_mimic({**scene, "items": [{**tank, "maximum": maximum}]})
        for bad in ({**pipe, "points": [pipe["points"][0]] * 2},
                    {**pipe, "source": {**output, "lane": True}},
                    {**tank, "source": {**state, "lane": 1}},
                    {**lamp, "mode": "boolean"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                diagram.set_mimic({**scene, "items": [bad]})
        self.assertEqual(diagram.mimic, scene)
        with TemporaryDirectory() as temporary:
            saved = Path(temporary) / "transfer.json"
            diagram.save(saved)
            self.assertEqual(Diagram.load(saved).mimic, scene)

    def test_detached_replacement_and_exact_file_round_trip(self):
        item = {"id": "bay.μ", "name": "Bay title", "kind": "label",
                "x": -0.0, "y": 239, "width": 320, "height": 1, "text": '💧 "\\\u2028',
                "color": "#ABCdef", "font_size": 96.0, "alignment": "right", "weight": "semibold"}
        board = {"width": 320.0, "height": 240, "background": "#F4f7Fa"}
        source = MappingProxyType({"version": 1.0, "artboard": MappingProxyType(board),
                                   "items": [MappingProxyType(item)]})
        diagram = Diagram()
        self.assertIsNone(diagram.mimic)
        diagram.set_mimic(source)
        saved = diagram.mimic
        self.assertIs(type(saved["artboard"]["width"]), int)
        diagram.mimic["items"][0]["text"] = "detached"
        board["width"] = 321
        self.assertEqual(diagram.mimic, saved)
        self.assertEqual(diagram.to_dict()["version"], 1)
        self.assertNotIn("required_features", diagram.to_dict())
        for change in ({"x": True}, {"x": -1}, {"width": 321}, {"height": 1.1},
                       {"font_size": 9}, {"text": "\ud800"}, {"id": "\u0085\u3000"},
                       {"color": "#123456\n"}, {"width": float("inf")}, {"kind": "pump"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                diagram.set_mimic({**saved, "items": [{**item, **change}]})
            self.assertEqual(diagram.mimic, saved)
        with self.assertRaises(ValueError):
            diagram.set_mimic({**saved, "items": [item, item]})
        with self.assertRaises(ValueError):
            diagram.set_mimic({**saved, "version": 2})
        with self.assertRaises(ValueError):
            Diagram.from_dict({**diagram.to_dict(), "mimic": None})
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "test bay.json"
            diagram.save(path)
            self.assertEqual(Diagram.load(path).mimic, saved)
            diagram.set_mimic({**saved, "items": []})
            diagram.save(path)
            self.assertEqual(Diagram.load(path).mimic, {**saved, "items": []})
            diagram.set_mimic(None)
            diagram.save(path)
            self.assertNotIn("mimic", Diagram.load(path).to_dict())

    def test_item_count_and_compact_utf8_byte_cap(self):
        item = {"name": "💧", "kind": "label", "x": 0, "y": 0, "width": 1, "height": 1,
                "text": "", "color": "#123456", "font_size": 10, "alignment": "left", "weight": "normal"}
        items = [{"id": str(index), **item} for index in range(256)]
        items[0]["text"] = '"\\\u2028'
        scene = {"version": 1, "artboard": {"width": 4096, "height": 4096, "background": "#abcdef"},
                 "items": items}
        compact = json.dumps(scene, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        remaining = 256 * 1024 - len(compact)
        for label in items[1:]:
            count = min(1024, remaining)
            label["text"] = "💧" * (count // 4) + "x" * (count % 4)
            remaining -= count
        self.assertEqual(remaining, 0)
        diagram = Diagram()
        diagram.set_mimic(scene)
        items[-1]["text"] = "x"
        with self.assertRaisesRegex(ValueError, "256 KiB"):
            diagram.set_mimic(scene)
        items[-1]["text"] = ""
        with self.assertRaisesRegex(ValueError, "256 items"):
            diagram.set_mimic({**scene, "items": items + [{"id": "257", **item}]})
        self.assertEqual(diagram.mimic, scene)

    def test_upload_keeps_artboard_metadata_without_affecting_traces(self):
        diagram = build_pilot()
        self.assertIsInstance(diagram, Diagram)
        scene = {"version": 1, "artboard": {"width": 1200, "height": 720, "background": "#f4f7fa"},
                 "items": []}
        with server() as endpoint:
            client = Client(base_url=endpoint)
            without = client.create_run(diagram, 0.001, record_states=True)
            before = diagram.to_dict()
            diagram.set_mimic(scene)
            with_mimic = client.create_run(diagram, 0.001, record_states=True)
            expected = without.advance(64)
            result = with_mimic.advance(64)
            self.assertEqual(result.signals, expected.signals)
            self.assertEqual(result.states, expected.states)
            self.assertEqual(without.samples().samples, with_mimic.samples().samples)
            self.assertEqual(with_mimic.observer().model().to_dict(), {**before, "mimic": scene})
            self.assertEqual(without.observer().model().to_dict(), before)


class TestCheckpointBranches(unittest.TestCase):
    def test_adaptive_branch_replays_after_a_shortened_step(self):
        diagram = Diagram.load(ROOT / "examples" / "pumping_station.json")
        plan = ExperimentPlan.load(ROOT / "examples" / "pumping_station_experiment.json")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            source = client.create_run(
                diagram, 1 / 64, solver="dopri5", max_step=0.125,
                events=True, experiment=plan, record_states=True,
            )
            boundary = source.run_until(time=0.75).endpoint
            saved = source.save_checkpoint("Recovery μ", generation=0, index=boundary.sample_count - 1)
            shortened = source.run_until(time=0.7501).endpoint
            self.assertEqual(shortened.sample_count, boundary.sample_count + 1)
            source.save_checkpoint("Short step", generation=0, index=shortened.sample_count - 1)
            source_at_one = source.run_until(time=1).endpoint
            final = source.run_until(time=3.5).endpoint

            replay = source.restore_checkpoint(saved.checkpoint_id, attempt_id="exact")
            changed = source.restore_checkpoint(saved.checkpoint_id, attempt_id="different")
            first = replay.snapshot()
            self.assertEqual((first.time, first.trace_start_time, first.sample_count), (0.75, 0.75, 1))
            self.assertEqual(first.adaptive, boundary.adaptive)
            self.assertIsNone(first.experiment.latest)
            self.assertEqual(first.origin.source_schedule.run_id, source.run_id)
            self.assertEqual(first.origin.source_schedule.index, boundary.experiment.latest.index)
            replay.run_until(time=0.7501)
            replay.run_until(time=1)
            replay_final = replay.run_until(time=3.5).endpoint
            self.assertEqual(replay_final.adaptive, final.adaptive)
            self.assertEqual(replay_final.experiment.latest.index + saved.index,
                             final.experiment.latest.index)
            self.assertEqual(replay_final.sample_count + saved.index, final.sample_count)
            for index in range(replay_final.sample_count):
                selectors = {"signals": [("Reservoir", "h"), ("Outlet valve", "q")],
                             "states": [(("Reservoir", "Tank"), "h")]}
                original = source.frame(generation=0, index=saved.index + index, **selectors)
                actual = replay.frame(generation=0, index=index, **selectors)
                self.assertEqual((actual.time, actual.signals, actual.states),
                                 (original.time, original.signals, original.states))
            changed.edit_parameter("Outlet valve", "opening", 0.5, generation=0)
            alternate = changed.run_until(time=1).endpoint
            self.assertNotEqual(alternate.signal("Reservoir", "h"), source_at_one.signal("Reservoir", "h"))

    def test_saves_at_one_index_keep_accepted_and_live_settings_distinct(self):
        diagram = Diagram()
        diagram.add_equation("plant", "x' = 1\ny = sqrt(x-p)", outputs=["y"],
                             initial_state={"x": 1}, parameters={"p": 0})
        diagram.root.add_instance("plant.μ", "plant")
        with server() as endpoint:
            source = Client(base_url=endpoint).create_run(diagram, 0.25, record_states=True)
            source.advance(4)
            before = source.save_checkpoint("Before", generation=0, index=4)
            source.edit_parameter("plant.μ", "p", 2)
            after = source.save_checkpoint("After", generation=0, index=4)
            with self.assertRaises(ServerError):
                source.restart()
            original = source.restore_checkpoint(before.checkpoint_id, attempt_id="before")
            edited = source.restore_checkpoint(after.checkpoint_id, attempt_id="after")
            reading = edited.frame(generation=0, index=0, signals=[("plant.μ", "y")],
                                   states=[("plant.μ", "x")])
            self.assertEqual((reading.time, reading.signal("plant.μ", "y").value,
                              reading.state("plant.μ", "x").value), (1, math.sqrt(2), 2))
            self.assertEqual(original.snapshot().signal("plant.μ", "y"), math.sqrt(2))
            self.assertEqual(edited.snapshot().signal("plant.μ", "y"), 0)
            query = {"generation": 0, "parameters": [{"instance": ["plant.μ"], "member": "p"}]}
            result = edited._request("POST", "parameters/query", data=query)
            self.assertEqual(result["parameters"], [{**query["parameters"][0], "value": 2}])
            with self.assertRaises(ServerError) as denied:
                edited.observer()._request("POST", "parameters/query", data=query)
            self.assertEqual(denied.exception.status, 403)
            self.assertEqual(edited.advance(1).signal("plant.μ", "y"), 0.5)
            source.edit_parameter("plant.μ", "p", 0)
            self.assertEqual(source.restart().generation, 1)
            self.assertEqual(source.checkpoints(), (before, after))

    def test_alarm_baseline_and_last_valid_truth_survive_restore(self):
        diagram = Diagram()
        diagram.add_starter("source", "constant", parameters={"value": 1})
        diagram.root.add_instance("source", "source")
        plan = ExperimentPlan.from_dict({
            "kind": "rt-sym-experiment", "version": 1, "writes": [],
            "alarms": [{"name": "High", "signal": {"instance": ["source"], "member": "y"}}],
        })
        with server() as endpoint:
            source = Client(base_url=endpoint).create_run(diagram, 0.25, events=True, experiment=plan)
            source.advance(1)
            source.edit_parameter("source", "value", 0.5)
            saved = source.save_checkpoint("Unavailable", generation=0, index=1)
            branch = source.restore_checkpoint(saved.checkpoint_id, attempt_id="alarm")
            self.assertEqual(branch.journal().records, ())
            self.assertEqual(branch.journal().alarms[0].state, "unavailable")
            historical = branch.observer()._request("GET", "journal/alarms?generation=0&index=0")
            self.assertEqual(historical["alarms"], [{
                "name": "High", "signal": {"instance": ["source"], "member": "y"}, "state": "active",
            }])
            branch.edit_parameter("source", "value", 1)
            self.assertEqual(branch.journal().records, ())
            branch.edit_parameter("source", "value", 0)
            record, = branch.journal().records
            self.assertEqual((record.kind, record.index, record.time), ("alarm_cleared", 0, 0.25))

    def test_lost_restore_reply_retries_once_and_deleted_checkpoint_stays_deleted(self):
        diagram = Diagram()
        diagram.add_starter("source", "constant")
        diagram.root.add_instance("source", "source")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            source = client.create_run(diagram, 0.25)
            saved = source.save_checkpoint("Shared retry", generation=0, index=0)
            request = source._request
            published = []

            def lose_reply(*args, **kwargs):
                published.append(request(*args, **kwargs))
                raise TransportError("lost successful response")

            with patch.object(source, "_request", side_effect=lose_reply), self.assertRaises(TransportError):
                source.restore_checkpoint(saved.checkpoint_id, attempt_id="stable")
            retry = threading.Barrier(4)

            def restore():
                retry.wait()
                return source.restore_checkpoint(saved.checkpoint_id, attempt_id="stable")

            with ThreadPoolExecutor(max_workers=4) as workers:
                branches = list(workers.map(lambda _: restore(), range(4)))
            branch = branches[0]
            self.assertEqual({restored.run_id for restored in branches}, {published[0]["run_id"]})
            self.assertEqual({restored.credential for restored in branches}, {branch.credential})
            self.assertEqual({restored.observer().credential for restored in branches},
                             {branch.observer().credential})
            for credential in (source.credential, source.observer().credential):
                with self.assertRaises(ServerError) as denied:
                    client.observer(branch.run_id, credential).snapshot()
                self.assertEqual(denied.exception.status, 401)
            raw = source._request("GET", "checkpoints")["checkpoints"][0]
            self.assertEqual(set(raw), {"checkpoint_id", "source_run_id", "source_generation",
                                        "index", "time", "label"})
            source.delete_checkpoint(saved.checkpoint_id)
            self.assertEqual(source.checkpoints(), ())
            with self.assertRaises(ServerError) as deleted:
                source.restore_checkpoint(saved.checkpoint_id, attempt_id="stable")
            self.assertEqual(deleted.exception.status, 404)
            self.assertEqual(branch.advance(1).time, 0.25)

    def test_boundary_and_archive_rejections_preserve_the_source_and_existing_receipts(self):
        diagram = Diagram()
        diagram.add_starter("source", "constant")
        diagram.root.add_instance("source", "source")
        with server() as endpoint:
            source = Client(base_url=endpoint).create_run(diagram, 0.25)
            with self.assertRaises(ServerError) as stale:
                source.save_checkpoint("Stale", generation=1, index=0)
            self.assertEqual(stale.exception.status, 409)
            captures = [source.save_checkpoint(str(index), generation=0, index=0) for index in range(8)]
            with self.assertRaises(ServerError) as full:
                source.save_checkpoint("Ninth", generation=0, index=0)
            self.assertEqual(full.exception.status, 409)
            self.assertEqual(source.checkpoints(), tuple(captures))
            source.delete_checkpoint(captures[-1].checkpoint_id)
            replacement = source.save_checkpoint("Replacement", generation=0, index=0)
            self.assertGreater(replacement.checkpoint_id, captures[-1].checkpoint_id)
            branches = [source.restore_checkpoint(replacement.checkpoint_id, attempt_id=str(index))
                        for index in range(8)]
            self.assertEqual(len({branch.run_id for branch in branches}), 8)
            with self.assertRaises(ServerError) as attempts:
                source.restore_checkpoint(replacement.checkpoint_id, attempt_id="ninth")
            self.assertEqual(attempts.exception.status, 409)
            repeated = source.restore_checkpoint(replacement.checkpoint_id, attempt_id="0")
            self.assertEqual(repeated.run_id, branches[0].run_id)
            self.assertEqual((source.snapshot().generation, source.snapshot().time), (0, 0))


class TestExperimentPlan(unittest.TestCase):
    def test_compact_unicode_plan_replays_and_rejects_invalid_target_shapes(self):
        from rt_sym import ExperimentPlan

        name = "valve / μ"
        target = {"kind": "parameter", "path": [name], "member": "value"}
        diagram = Diagram()
        diagram.add_starter("source", "constant", parameters={"value": 2})
        diagram.root.add_instance(name, "source")
        data = {"kind": "rt-sym-experiment", "version": 1, "writes": [
            {"time": (i + 1) / 1024, "target": target, "value": 2.0 * (i % 2), "label": "💧" * 35}
            for i in reversed(range(1024))
        ]}
        plan = ExperimentPlan.from_dict(data)
        self.assertEqual(plan.to_dict()["writes"][0]["time"], 1 / 1024)
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "experiment.json"
            plan.save(path)
            self.assertLessEqual(path.stat().st_size, 256 * 1024)
            self.assertEqual(ExperimentPlan.load(path).to_dict(), plan.to_dict())
        for invalid in [[], ["parameter", [name], "value"], {"kind": "parameter", "path": [], "member": "value"}]:
            with self.assertRaises(ValueError):
                ExperimentPlan.from_dict({**data, "writes": [{"time": 0, "target": invalid, "value": 0}]})
        with server() as endpoint:
            client = Client(base_url=endpoint)
            run = client.create_run(diagram, 1, events=True, experiment=plan)
            result = run.run_until(time=1, max_steps=1024)
            self.assertEqual(result.endpoint.sample_count, 1025)
            progress = result.endpoint.experiment
            self.assertEqual(progress.applied_groups, 1024)
            self.assertEqual(progress.latest.index, 1024)
            self.assertEqual(progress.latest.writes[0].previous, 0)
            self.assertEqual(progress.latest.writes[0].value, 2)
            self.assertEqual(progress.latest.writes[0].label, "💧" * 35)

    def test_signed_zeros_are_canonical_in_plan_and_replay_only(self):
        from rt_sym import ExperimentPlan

        target = {"kind": "parameter", "path": ["source"], "member": "rate"}
        plan = ExperimentPlan.from_dict({
            "kind": "rt-sym-experiment", "version": 1,
            "writes": [{"time": -0.0, "target": target, "value": -0.0}],
        })
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "plan.json"
            plan.save(path)
            loaded = ExperimentPlan.load(path)
            for candidate in (plan, loaded):
                row = candidate.to_dict()["writes"][0]
                self.assertEqual(math.copysign(1, row["time"]), 1)
                self.assertEqual(math.copysign(1, row["value"]), 1)
        model = Diagram()
        model.add_equation("source", "y = sqrt(rate)", outputs=["y"], parameters={"rate": -0.0})
        model.root.add_instance("source", "source")
        with server() as endpoint:
            client = Client(base_url=endpoint)
            ordinary = client.create_run(model, 1).snapshot()
            self.assertEqual(math.copysign(1, ordinary.signal("source", "y")), -1)
            snapshot = client.create_run(model, 1, events=True, experiment=loaded).snapshot()
            self.assertEqual(math.copysign(1, snapshot.signal("source", "y")), 1)
            write, = snapshot.experiment.latest.writes
            self.assertEqual(math.copysign(1, write.previous), -1)
            self.assertEqual(math.copysign(1, write.value), 1)


class TestJournal(unittest.TestCase):
    def test_journal_pages_are_typed_for_both_roles_and_reset_after_restart(self):
        from rt_sym import ExperimentPlan, JournalPage, JournalRecord

        examples = Path(__file__).resolve().parents[1] / "examples"
        diagram = Diagram.load(examples / "journal_pumps.json")
        experiment = ExperimentPlan.load(examples / "journal_pumps_experiment.json")
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "experiment.json"
            experiment.save(path)
            reopened = ExperimentPlan.load(path)
            self.assertEqual(reopened.to_dict(), experiment.to_dict())
        with server() as endpoint:
            client = Client(base_url=endpoint)
            owner = client.create_run(diagram, 1, solver="rk4", events=True, experiment=reopened)
            self.assertEqual(owner.journal().records, ())
            observer = owner.observer()
            owner.run_until(time=1)
            snapshot = owner.snapshot()
            page = observer.journal(limit=4)
            self.assertIsInstance(page, JournalPage)
            self.assertEqual((page.next_sequence, page.head_sequence), (4, 11))
            self.assertIsInstance(page.records[0], JournalRecord)
            self.assertEqual(page.records[0].group.writes[0].value, 0)
            self.assertEqual(page.records[1].current.mode, "armed")
            self.assertEqual(page.records[1].current.deadline, 0.625)
            self.assertEqual(page.records[3].targets[0].instance, ("Pump / A[1]", "Fallback timer"))
            self.assertEqual(observer.journal(generation=0, sequence=4).records[-1].alarm, "Standby enabled")
            self.assertEqual([alarm.state for alarm in page.alarms], ["inactive", "inactive"])
            self.assertEqual(owner.snapshot().sample_count, snapshot.sample_count)
            owner.restart()
            changed = observer.journal(generation=0, sequence=11)
            self.assertTrue(changed.reset)
            self.assertEqual((changed.generation, changed.next_sequence), (1, 0))
            self.assertFalse(changed.records)

    def test_alarms_only_plan_and_invalid_shapes(self):
        from rt_sym import ExperimentPlan

        alarm = {"name": "🚩 exact ", "signal": {"instance": ["node"], "member": "bus[1]"}}
        plan = {"kind": "rt-sym-experiment", "version": 1, "writes": [], "alarms": [alarm]}
        self.assertEqual(ExperimentPlan.from_dict(plan).to_dict(), plan)
        for declarations in (None, [alarm, alarm], [[alarm["name"], alarm["signal"]]],
                             [{"name": "💧" * 41, "signal": alarm["signal"]}],
                             [{"name": "empty", "signal": {"instance": [], "member": "y"}}]):
            with self.subTest(declarations=declarations), self.assertRaises(ValueError):
                ExperimentPlan.from_dict({**plan, "alarms": declarations})


class TestPumpingStation(unittest.TestCase):
    def test_checked_in_station_replays_reference_outages_and_valve_edit(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from rt_sym import ExperimentPlan
        from rt_sym.pumping_station import verify_station

        examples = Path(__file__).resolve().parents[1] / "examples"
        model = Diagram.load(examples / "pumping_station.json")
        plan = ExperimentPlan.load(examples / "pumping_station_experiment.json")
        placements = model.to_dict()["root"]["instances"]
        self.assertEqual(placements["Primary pump"]["definition"], placements["Standby pump"]["definition"])
        with server() as endpoint, redirect_stdout(StringIO()) as output:
            fixed = verify_station(Client(base_url=endpoint), model, plan)
        self.assertEqual(fixed[-1].time, 3.5)
        self.assertIn("dopri5", output.getvalue())
        self.assertIn("primary resumed at 0.75 s", output.getvalue())
        self.assertIn("Valve opening 0.5", output.getvalue())


class TestThreeReservoirStation(unittest.TestCase):
    def test_three_reservoir_operator_artwork_and_checkpoint_comparison(self):
        examples = ROOT / "examples"
        diagram = Diagram.load(examples / "three_reservoir_station.json")
        baseline = ExperimentPlan.load(examples / "three_reservoir_station_experiment.json")
        scene = diagram.mimic
        self.assertEqual([symbol["id"] for symbol in scene["symbols"]], ["actuated-valve"])
        panel = {card["id"]: card for card in diagram.to_dict()["operator_panel"]["cards"]}
        for item in (item for item in scene["items"] if item["kind"] == "switch"):
            proof = item["control"]
            card = panel.pop(proof["card_id"])
            self.assertEqual(proof["target"], card["target"])
            self.assertEqual(tuple(float(proof[key]["value"]) for key in ("off", "on")),
                             tuple(card[key]["value"] for key in ("off", "on")))
        self.assertFalse(panel)
        item = next(item for item in scene["items"] if item["id"] == "transfer-valve")
        item["y"] += 1
        diagram.set_mimic(scene)
        with TemporaryDirectory() as temporary:
            file = Path(temporary) / "station.json"
            diagram.save(file)
            saved = Diagram.load(file)
            self.assertEqual(saved.mimic, scene)
        with server() as endpoint:
            report = verify_checkpoint_branch(Client(base_url=endpoint), saved, baseline)
        self.assertAlmostEqual(report.branch.reference_trip, 2.66416690490434, delta=2e-7)
        self.assertAlmostEqual(report.branch.rows[-1].signal(RESERVOIRS[1], "h"), 1.6023246519, delta=2e-7)
        self.assertAlmostEqual(report.source.rows[-1].signal(RESERVOIRS[1], "h"), 1.6303464002, delta=2e-7)
        self.assertAlmostEqual(report.branch.rows[0].signal("Transfer valve", "q"), .5048986288, delta=2e-7)
        self.assertAlmostEqual(report.live_transfer, .2524493144, delta=2e-7)
        self.assertAlmostEqual(report.branch.rows[1].signal("Transfer valve", "q"), .2530894677, delta=2e-7)

    def test_three_reservoir_station_replays_both_fault_plans(self):
        examples = ROOT / "examples"
        model = Diagram.load(examples / "three_reservoir_station.json")
        baseline = ExperimentPlan.load(examples / "three_reservoir_station_experiment.json")
        short = ExperimentPlan.load(examples / "three_reservoir_station_short_outage.json")
        with server() as endpoint:
            reports = verify_station(Client(base_url=endpoint), model, baseline, short)
        self.assertEqual([(report.plan, report.solver) for report in reports], [
            ("baseline", "rk4"), ("baseline", "dopri5"), ("short outage", "rk4"), ("short outage", "dopri5"),
        ])
        self.assertEqual(reports[0].rows[-1].index, 257)
        for report in reports[:2]:
            self.assertAlmostEqual(report.reference_trip, 3.500100503362805, delta=2e-7)
            self.assertLess(abs(report.journal[-1].time - report.reference_trip), 2e-7)
            samples = {row.time: row for row in report.rows}
            for time, levels in ((.5, (2.4159290751, 1.3457946498, .7309993804)),
                                 (1., (2.4159290751, 1.2812090498, .7616145346)),
                                 (2.5, (2.2125962707, 1.5884818377, .8552674233)),
                                 (4., (2.1114508907, 1.6303464002, .9507541735))):
                for tank, level in zip(RESERVOIRS, levels):
                    self.assertAlmostEqual(samples[time].signal(tank, "h"), level, delta=2e-7)
            for name, flow in (("Standby pump", 1.6347200253), ("Transfer valve", .5048986288),
                               ("Discharge valve", .1523229069)):
                self.assertAlmostEqual(samples[1.].signal(name, "q"), flow, delta=2e-7)
        for report in reports[2:]:
            self.assertAlmostEqual(report.reference_trip, 3.07810466146, delta=2e-7)
            restored = next(row for row in report.rows if row.time == .75)
            self.assertAlmostEqual(restored.signal("Primary pump", "q"), 1.6027990767, delta=2e-7)
            self.assertAlmostEqual(report.rows[-1].signal(RESERVOIRS[1], "h"), 1.5727558174, delta=2e-7)

    def test_three_reservoir_initial_state_edit_stays_local(self):
        model = Diagram.load(ROOT / "examples" / "three_reservoir_station.json")
        model.subsystem_graph("Reservoir C").set_initial_state("Tank", "h", .8)
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(model, 1 / 64, solver="rk4", record_states=True)
            initial = run.snapshot()
            self.assertEqual(tuple(initial.signal(tank, "h") for tank in RESERVOIRS), (2.5, 1.2, .8))
            advanced = run.advance(1)
            self.assertNotEqual(advanced.signal(RESERVOIRS[2], "h"), .8)
            for sample in (initial, advanced, run.restart()):
                for tank in RESERVOIRS:
                    self.assertEqual(sample.signal(tank, "h"), sample.state((tank, "Tank"), "h"))
            self.assertEqual(tuple(run.snapshot().signal(tank, "h") for tank in RESERVOIRS), (2.5, 1.2, .8))
