"""Exercise portable scenarios offline, over HTTP and from the command line."""

import io
import json
import math
import os
import subprocess
import sys
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from rt_sym import Client, Diagram, ExperimentPlan, ProtocolError, Scenario
from rt_sym.scenario import main
from test_python_client import ROOT, server

EXAMPLES = ROOT / "examples"
STANDBY = {"instance": ["Station control"], "member": "standby_run"}
FAULT = {"instance": ["Station control"], "member": "primary_fault"}
LEVEL = {"instance": ["Source reservoir"], "member": "h"}


def station(solver="rk4", recoveries=(0.999, 1, 1.001)):
    baseline = ExperimentPlan.load(EXAMPLES / "three_reservoir_station_experiment.json")
    cases = []
    for recovery in recoveries:
        plan = baseline.to_dict()
        plan["writes"][1]["time"] = recovery
        cases.append({"name": f"Recovery {recovery} s", "experiment": plan})
    settings = {"solver": solver, "events": True, "record_states": True,
                "step_size": 1 / 64, "end_time": 4, "max_steps": 512}
    if solver == "dopri5":
        settings.update(step_size=0.125, adaptive={
            "min_step": 1e-6, "max_step": 0.125, "abs_tol": 1e-9, "rel_tol": 1e-9,
        })
    return {
        "kind": "rt-sym-scenario", "version": 1, "settings": settings, "cases": cases,
        "model": Diagram.load(EXAMPLES / "three_reservoir_station.json").to_dict(),
        "checks": [{"name": "Standby pulse", "kind": "min_high", "signal": STANDBY, "seconds": 0.1}],
    }


def command(path, *args):
    return subprocess.run(
        [sys.executable, "-W", "error", "-m", "rt_sym.scenario", path, *args],
        capture_output=True, timeout=60,
    )


class TestScenarioFile(unittest.TestCase):
    def test_round_trip_detaches_the_model_settings_plans_and_checks(self):
        document = station("dopri5")
        document["cases"][0]["name"] = "💧" * 40
        original = json.loads(json.dumps(document))
        scenario = Scenario.from_dict(document)
        document["model"]["mimic"].clear()
        document["settings"]["adaptive"].clear()
        document["cases"][0]["experiment"]["alarms"].clear()
        scenario.to_dict()["checks"][0]["signal"]["instance"].clear()
        self.assertEqual(scenario.to_dict(), original)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "scenario.json"
            scenario.save(path)
            self.assertEqual(Scenario.load(path).to_dict(), original)
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), original)

    def test_invalid_documents_and_limits(self):
        data = station()
        case, check = data["cases"][0], data["checks"][0]
        invalid = [
            {"version": True}, {"kind": "rt-sym-experiment"}, {"controller": "unused"},
            {"model": {}}, {"model": {**data["model"], "metadata": 10 ** 400}},
            {"cases": []}, {"checks": []}, {"cases": [case, case]},
            {"checks": [check, check]}, {"cases": [{**case, "name": " "}]},
            {"cases": [{**case, "experiment": {}}]},
            {"cases": [{**case, "name": str(index)} for index in range(17)]},
            {"checks": [{**check, "name": str(index)} for index in range(33)]},
        ]
        for changes in ({"solver": "bad"}, {"events": False}, {"record_states": 1},
                        {"adaptive": {}}, {"solver": "dopri5"}, {"solver": "dopri5", "adaptive": {}},
                        {"end_time": 0}, {"end_time": math.inf}, {"max_steps": True}, {"max_steps": 10001},
                        {"step_size": -1}, {"step_size": math.nan}, {"unknown": 0}):
            invalid.append({"settings": {**data["settings"], **changes}})
        for changes in ({"seconds": 0}, {"seconds": math.inf}, {"name": "💧" * 41}, {"kind": "unknown"},
                        {"signal": {**STANDBY, "instance": []}}, {"signal": {**STANDBY, "lane": 2}},
                        {"signal": {**STANDBY, "member": "y" * 65536}}, {"kind": "response"}):
            invalid.append({"checks": [{**check, **changes}]})
        for bounds in ({}, {"min": None}, {"min": 2, "max": 1}, {"max": True}):
            invalid.append({"checks": [{"name": "level", "kind": "range", "signal": LEVEL, **bounds}]})
        for index, fields in enumerate(invalid):
            with self.subTest(index=index), self.assertRaises(ValueError):
                Scenario.from_dict({**data, **fields})
        with TemporaryDirectory() as directory:
            path = Path(directory) / "scenario.json"
            encoded = json.dumps(data).encode()
            huge = encoded.replace(b'"step_size": 0.015625', b'"step_size": ' + b'9' * 400)
            for content in (b"\xff", b'{"version":1,' + encoded[1:], huge, encoded.ljust(2 * 1024 * 1024 + 1)):
                path.write_bytes(content)
                with self.assertRaises(ValueError):
                    Scenario.load(path)

    def test_cli_protects_input_and_rejects_bad_files(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "scenario.json"
            Scenario.from_dict(station()).save(path)
            original = path.read_bytes()
            aliases = [path]
            if os.name == "posix":
                aliases += [path.with_suffix(".link"), path.with_suffix(".symlink")]
                os.link(path, aliases[1])
                aliases[2].symlink_to(path)
            for alias in aliases:
                result = command(path, "--base-url", "http://127.0.0.1:0", "--report", alias)
                self.assertEqual(result.returncode, 2)
                self.assertIn(b"separate", result.stderr)
                self.assertEqual(path.read_bytes(), original)
            path.write_text("{}", encoding="utf-8")
            result = command(path, "--base-url", "http://127.0.0.1:0")
            self.assertEqual(result.returncode, 2)
            self.assertNotIn(b"Traceback", result.stderr)

    def test_malformed_nested_model_is_an_input_error(self):
        data = station()
        model = data["model"]
        model["definitions"]["Pump"]["parameters"] = None
        invalid_reference = {
            "version": 2, "required_features": ["project_variables"], "project_variables": {"v": 0},
            "definitions": {}, "root": {"instances": {"c": {"definition": [], "parameter_refs": {"k": "v"}}},
                                         "connections": []},
        }
        with TemporaryDirectory() as directory:
            path = Path(directory) / "bad-model.json"
            for malformed in (invalid_reference, model):
                data["model"] = malformed
                with self.assertRaises(ValueError):
                    Scenario.from_dict(data)
                path.write_text(json.dumps(data), encoding="utf-8")
                result = command(path, "--base-url", "http://127.0.0.1:0")
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn(b"model", result.stderr)
                self.assertNotIn(b"Traceback", result.stderr)


class TestScenarioClient(unittest.TestCase):
    def assert_frame(self, run, row):
        signal = row["signal"]
        key = (signal["instance"], signal["member"])
        frame = run.frame(generation=0, index=row["index"], signals=[key])
        self.assertEqual((frame.index, frame.time, frame.signal(*key).value),
                         (row["index"], row["time"], row["value"]))

    def test_replay_after_restart_and_inspect_standby_edges(self):
        for solver, rise in (("rk4", 64), ("dopri5", 8)):
            with self.subTest(solver=solver), TemporaryDirectory() as directory:
                path = Path(directory) / "pulse.json"
                report_path = Path(directory) / "report.txt"
                scenario = Scenario.from_dict(station(solver))
                scenario.save(path)
                with server() as endpoint:
                    reports = Client(base_url=endpoint).run_scenario(scenario)
                    result = command(path, "--base-url", endpoint, "--report", report_path)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertEqual(result.stderr, b"")
                self.assertEqual(result.stdout, "".join(report["text"] for report in reports).encode())
                self.assertEqual(report_path.read_bytes(), result.stdout)
                self.assertEqual([report["checks"][0]["status"] for report in reports],
                                 ["not_exercised", "not_exercised", "fail"])

                socket = Path(directory) / "s" if os.name == "posix" else None
                with server(tcp=socket is None, socket_path=socket) as endpoint:
                    args = ("--socket-path", socket) if socket else ("--base-url", endpoint)
                    client = Client(base_url=endpoint, socket_path=socket)
                    reopened = Scenario.load(path)
                    report, run = client.inspect_case(reopened, 2)
                    self.assertEqual(run.snapshot().mode, "paused")
                    self.assertEqual(report, reports[2])
                    check, = report["checks"]
                    self.assertEqual((check["activations"], check["violations"]), (1, 1))
                    violation = check["first_violation"]
                    self.assertAlmostEqual(violation["duration"], 0.001)
                    for key, index, time, value in (("origin", rise, 1, 1), ("failure", rise + 1, 1.001, 0)):
                        row = violation[key]
                        self.assertEqual((row["index"], row["time"], row["value"]), (index, time, value))
                        self.assert_frame(run, row)
                    edges = [(record.kind, record.index, record.time) for record in run.observer().journal().records
                             if record.alarm == "Standby pump running"]
                    self.assertEqual(edges, [("alarm_raised", rise, 1), ("alarm_cleared", rise + 1, 1.001)])
                    replay = command(path, *args, "--report", report_path)
                    self.assertEqual(replay.returncode, 1, replay.stderr)
                    self.assertEqual(report_path.read_bytes(), result.stdout)
                    for token in (run.credential, run.observer().credential, "run_id", "http://", str(directory)):
                        self.assertNotIn(token, json.dumps(report) + path.read_text() + report_path.read_text())
                    short = reopened.to_dict()
                    short["cases"].pop()
                    Scenario.from_dict(short).save(path)
                    self.assertEqual(command(path, *args).returncode, 3)

    def test_source_level_and_inclusive_response_deadline(self):
        data = station(recoveries=(2.5,))
        data["settings"].update(end_time=120, max_steps=10_000)
        response = {"kind": "response", "trigger": FAULT, "signal": STANDBY}
        data["checks"] = [
            {"name": "Source level", "kind": "range", "signal": LEVEL, "min": 0},
            {**response, "name": "Early", "seconds": 0.25},
            {**response, "name": "On time", "seconds": 0.5},
        ]
        with server() as endpoint:
            report, run = Client(base_url=endpoint).inspect_case(Scenario.from_dict(data), 0)
            self.assertEqual((report["end_time"], report["complete"]), (120, True))
            level, early, on_time = report["checks"]
            self.assertEqual((level["status"], early["status"], on_time["status"]), ("fail", "fail", "pass"))
            excursion = level["first_violation"]
            self.assertEqual(excursion["origin"]["index"], 6044)
            self.assertGreater(excursion["origin"]["value"], 0)
            self.assertEqual(excursion["failure"]["index"], 6045)
            self.assertAlmostEqual(excursion["failure"]["time"], 94.4207477383, delta=1e-8)
            self.assertAlmostEqual(excursion["failure"]["value"], -0.0001725021, delta=1e-8)
            missed = early["first_violation"]
            self.assertEqual(missed["deadline"], 0.75)
            self.assertEqual(missed["origin"]["time"], 0.5)
            self.assertEqual(missed["origin"]["signal"], FAULT)
            self.assertEqual(missed["failure"]["signal"], STANDBY)
            for violation in (excursion, missed):
                self.assert_frame(run, violation["origin"])
                self.assert_frame(run, violation["failure"])

    def test_incomplete_coverage_takes_precedence_over_proven_failures(self):
        data = station(recoveries=(1,))
        data["checks"].append({"name": "Level", "kind": "range", "signal": LEVEL, "min": 0})
        with TemporaryDirectory() as directory, server() as endpoint:
            path = Path(directory) / "station.json"
            args = ("--base-url", endpoint)
            Scenario.from_dict(data).save(path)
            self.assertEqual(command(path, *args).returncode, 0)
            data["checks"][1]["min"] = 3
            data["settings"]["max_steps"] = 1
            Scenario.from_dict(data).save(path)
            result = command(path, *args)
            self.assertEqual(result.returncode, 2)
            self.assertIn(b"fail", result.stdout)
            self.assertIn(b"step_limit", result.stdout)
            data["settings"]["max_steps"] = 512
            data["checks"][0]["signal"] = {**STANDBY, "member": "missing"}
            Scenario.from_dict(data).save(path)
            result = command(path, *args)
            self.assertEqual(result.returncode, 2)
            self.assertIn(b"inconclusive", result.stdout)

            # A short pulse is proven, then a second high remains open at the horizon.
            data = station(recoveries=(1.001,))
            writes = data["cases"][0]["experiment"]["writes"]
            writes.append({**writes[0], "time": 1.25})
            data["settings"]["end_time"] = 1.8
            scenario = Scenario.from_dict(data)
            scenario.save(path)
            report, = Client(base_url=endpoint).run_scenario(scenario)
            self.assertTrue(report["complete"])
            check, = report["checks"]
            self.assertEqual((check["status"], check["activations"], check["violations"]), ("fail", 2, 1))
            self.assertTrue(check["reason"])
            self.assertEqual(command(path, *args).returncode, 2)

    def test_invalid_index_and_incomplete_reply_do_not_run_or_pass(self):
        scenario = Scenario.from_dict(station())
        client = Client(base_url="http://127.0.0.1:0")
        with patch.object(client._transport, "request", return_value={"report": {}}) as request:
            for index in (-1, 3, True, 0.5, "0"):
                with self.assertRaises(ValueError):
                    client.inspect_case(scenario, index)
            request.assert_not_called()
            with self.assertRaises(ProtocolError):
                client.run_scenario(scenario)
            self.assertEqual(request.call_count, 1)

    def test_compact_check_at_the_byte_limit_survives_load_save_and_upload(self):
        data = station(recoveries=(1,))
        signal = {"instance": ["Station control"], "member": ""}
        data["checks"] = [{"kind": "range", "name": "Level", "signal": signal, "min": 0}]
        size = len(json.dumps(data["checks"], separators=(",", ":")).encode())
        signal["member"] = "x" * (64 * 1024 - size)
        with TemporaryDirectory() as directory, server() as endpoint:
            path = Path(directory) / "boundary.json"
            path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
            scenario = Scenario.load(path)
            scenario.save(path)
            report, = Client(base_url=endpoint).run_scenario(Scenario.load(path))
            self.assertEqual(report["checks"][0]["status"], "inconclusive")
            signal["member"] += "x"
            with self.assertRaisesRegex(ValueError, "64 KiB"):
                Scenario.from_dict(data)

    def test_contradictory_success_is_a_protocol_error(self):
        data = station(recoveries=(1,))
        scenario = Scenario.from_dict(data)
        result = {"check": data["checks"][0], "status": "not_exercised", "activations": 0, "violations": 0}
        report = {"case_index": 0, "name": data["cases"][0]["name"], "settings": data["settings"],
                  "stop_reason": "time_reached", "complete": True, "end_time": 4, "sample_count": 257,
                  "checks": [result], "text": "Incomplete\n"}
        client = Client(base_url="http://127.0.0.1:0")
        with patch.object(client._transport, "request") as request, TemporaryDirectory() as directory:
            for change in (
                {"sample_count": 1}, {"sample_count": 514}, {"end_time": 0},
                {"sample_count": 2, "end_time": 1, "complete": False, "stop_reason": "step_limit",
                 "reason": "budget", "checks": [{**result, "status": "inconclusive", "reason": "budget"}]},
                {"checks": [{**result, "status": "pass"}]}, {"checks": [{**result, "activations": 1}]},
                {"checks": [{**result, "status": "inconclusive"}]},
                {"checks": [{**result, "status": "fail", "activations": 1, "violations": 1}]},
            ):
                request.return_value = {"report": {**report, **change}}
                with self.subTest(change=change), self.assertRaises(ProtocolError):
                    client.run_scenario(scenario)
            bound = {"kind": "range", "name": "Level", "min": 0, "signal": LEVEL}
            partial = {**result, "check": bound, "status": "pass", "activations": 256}
            request.return_value = {"report": {**report, "checks": [partial]}}
            with self.assertRaises(ProtocolError):
                client.run_scenario(Scenario.from_dict({**data, "checks": [bound]}))

            path = Path(directory) / "scenario.json"
            output = Path(directory) / "result.txt"
            scenario.save(path)
            request.return_value = {"report": {**report, "sample_count": 1, "end_time": 0,
                                               "checks": [{**result, "status": "pass"}]}}
            args = ["scenario", str(path), "--base-url", "http://127.0.0.1:0", "--report", str(output)]
            with patch("rt_sym.scenario.Client", return_value=client), patch.object(sys, "argv", args):
                with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                    main()
                self.assertEqual(error.exception.code, 2)
                self.assertFalse(output.exists())
