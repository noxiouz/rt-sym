"""Reproduce the spring-chain model, reference, and release server measurements."""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import contextmanager
import hashlib
import http.client
import json
import math
from pathlib import Path
import statistics
import struct
import subprocess
import sys
import time
from urllib.parse import urlencode, urlsplit

from rt_sym import Diagram, Graph

AXES = 256
STEPS = 1000
STEP = 0.001
SELECTED = (0, 128, 255)
PAGE_SIZE = 32
TOLERANCES = (0.001, 0.002, 0.001)
REFERENCE = [((i % 13) - 6) / 6 for i in range(AXES)]
KEYS = [
    key for i in SELECTED for key in (
        ((f"mass{i:03}",), "q"),
        ((f"mass{i:03}",), "v"),
        ((f"pi{i:03}", "integral"), "y"),
    )
]


def diagram(reference):
    model = Diagram()
    model.add_builtin("constant", "constant", parameters={"value": 0})
    model.add_builtin("difference", "signed_sum", inputs=["r", "q"], parameters={"r": 1, "q": -1})
    model.add_builtin("gain", "gain", inputs=["u"], parameters={"gain": 2})
    model.add_builtin("integral", "integrator", inputs=["u"], initial_state={"x": 0})
    model.add_builtin("sum", "signed_sum", inputs=["p", "z"], parameters={"p": 1, "z": 1})
    pi = Graph()
    for name, definition in (("proportional", "gain"), ("integral", "integral"), ("command", "sum")):
        pi.add_instance(name, definition)
    pi.connect(("proportional", "y"), ("command", "p"))
    pi.connect(("integral", "y"), ("command", "z"))
    model.add_subsystem(
        "pi", pi, inputs={"error": [("proportional", "u"), ("integral", "u")]},
        outputs={"command": ("command", "y")},
    )

    for kind, neighbors in (
        ("left_end", ["right"]), ("middle", ["left", "right"]), ("right_end", ["left"])
    ):
        spring = " + ".join(f"({neighbor} - q)" for neighbor in neighbors)
        model.add_equation(
            kind, f"q' = v\nv' = (F - b*v - k*q + kc*({spring}))/m\nq = q\nv = v",
            inputs=["F", *neighbors], outputs=["q", "v"],
            parameters={"m": 1, "b": 3, "k": 1, "kc": 0.5}, initial_state={"q": 0, "v": 0},
        )
    for i, command in enumerate(reference):
        source, error, controller, mass = (f"{kind}{i:03}" for kind in ("r", "e", "pi", "mass"))
        kind = "left_end" if i == 0 else "right_end" if i == AXES - 1 else "middle"
        model.root.add_instance(source, "constant", parameters={"value": command})
        model.root.add_instance(error, "difference")
        model.root.add_instance(controller, "pi")
        model.root.add_instance(mass, kind)
        for driver, target in (
            ((source, "y"), (error, "r")),
            ((mass, "q"), (error, "q")),
            ((error, "y"), (controller, "error")),
            ((controller, "command"), (mass, "F")),
        ):
            model.root.connect(driver, target)
        if i:
            left = f"mass{i-1:03}"
            model.root.connect((left, "q"), (mass, "left"))
            model.root.connect((mass, "q"), (left, "right"))
    return model


def rates(states, command):
    result = [0.0] * len(states)
    for i, r in enumerate(command):
        position = 3 * i
        q, v, z = states[position:position + 3]
        elastic = 0.0
        if i > 0:
            elastic += states[position - 3] - q
        if i + 1 < AXES:
            elastic += states[position + 3] - q
        error = r - q
        result[position:position + 3] = (v, 2 * error + z - 3 * v - q + 0.5 * elastic, error)
    return result


def reference_trace(command, substeps):
    """Independent float64 RK4 from equations, without using the diagram or compact solvers."""
    states = [0.0] * (3 * AXES)
    series = [[0.0] * 9]
    h = STEP / substeps

    def offset(state, slope, scale):
        return [value + scale * derivative for value, derivative in zip(state, slope)]

    for _ in range(STEPS):
        for _ in range(substeps):
            a = rates(states, command)
            b = rates(offset(states, a, h / 2), command)
            c = rates(offset(states, b, h / 2), command)
            d = rates(offset(states, c, h), command)
            states = [
                value + h / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
                for value, k1, k2, k3, k4 in zip(states, a, b, c, d)
            ]
        series.append([states[3 * axis + member] for axis in SELECTED for member in range(3)])
    return series, states


def require(condition, message):
    if not condition:
        raise ValueError(message)


def validate_trace(trace, label):
    require(isinstance(trace, (list, tuple)) and len(trace) == STEPS + 1,
            f"{label} must contain exactly {STEPS + 1} samples")
    for index, row in enumerate(trace):
        require(isinstance(row, (list, tuple)) and len(row) == len(KEYS),
                f"{label} at index {index} must contain exactly {len(KEYS)} values")
        for column, value in enumerate(row):
            if type(value) not in (int, float) or not -sys.float_info.max <= value <= sys.float_info.max:
                raise ValueError(f"{label} at index {index}, column {column} must be a finite number")


def errors(actual, expected):
    validate_trace(actual, "candidate trace")
    validate_trace(expected, "reference trace")
    return [max(abs(a[i] - b[i]) for a, b in zip(actual, expected)) for i in range(len(KEYS))]


def checked(actual, expected):
    maxima = errors(actual, expected)
    for column, error in enumerate(maxima):
        limit = TOLERANCES[column % 3]
        if error > limit:
            raise ValueError(f"trace error for {KEYS[column]} is {error:.9g}, above the {limit:g} limit")
    return maxima


def prepare(output):
    output.mkdir(parents=True, exist_ok=True)
    changed = REFERENCE.copy()
    changed[0] += 1
    diagram(REFERENCE).save(output / "chain.json")
    diagram(changed).save(output / "axis0-plus-one.json")
    (output / "reference-input.f32").write_bytes(struct.pack(f"<{AXES}f", *REFERENCE))
    fine, baseline = reference_trace(REFERENCE, 16)
    reference, _ = reference_trace(REFERENCE, 8)
    perturbed_samples, perturbed = reference_trace(changed, 8)
    validate_trace(perturbed_samples, "perturbed reference trace")
    convergence = errors(reference, fine)
    require(max(convergence) < 1e-8, f"RK4 reference did not converge: {convergence}")
    amplitude = [max(abs(row[i]) for row in reference) for i in range(9)]
    require(min(amplitude) > 0.01, f"selected trajectories do not all move: {amplitude}")
    neighbor_effect = perturbed[3] - baseline[3]
    require(math.isfinite(neighbor_effect) and neighbor_effect > 0.001,
            f"RK4 neighbor response is too small or nonfinite: {neighbor_effect}")
    report = {"rk4_convergence_max_by_channel": convergence, "peak_by_channel": amplitude,
              "reference_neighbor_delta_at_1_s": neighbor_effect, "reference_final": reference[-1]}
    (output / "reference.json").write_text(json.dumps({"samples": reference, "perturbed_samples": perturbed_samples, **report}, indent=2))
    print(json.dumps(report, indent=2))


class Http:
    """Use the documented HTTP API directly to count exact body bytes before decoding."""
    def __init__(self, address):
        parsed = urlsplit(address)
        self.connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=120)
        self.ingress = Counter()
        self.egress = Counter()
        self.wire_time = Counter()
        self.decode_time = Counter()

    def request_bytes(self, phase, method, path, body=None, credential=None):
        headers = {}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if credential:
            headers["Authorization"] = f"Bearer {credential}"
        start = time.perf_counter()
        self.connection.request(method, path, body, headers)
        response = self.connection.getresponse()
        data = response.read()
        received = time.perf_counter()
        self.wire_time[phase] += received - start
        self.ingress[phase] += len(body or b"")
        self.egress[phase] += len(data)
        if not 200 <= response.status < 300:
            raise RuntimeError(f"{method} {path}: HTTP {response.status}: {data[:400]!r}")
        return data

    def request(self, phase, method, path, body=None, credential=None):
        data = self.request_bytes(phase, method, path, body, credential)
        received = time.perf_counter()
        result = json.loads(data)
        self.decode_time[phase] += time.perf_counter() - received
        return result


@contextmanager
def server(binary):
    # One child owns a bounded set of run traces. Stopping it reclaims all runs.
    with subprocess.Popen([str(binary), "--listen", "127.0.0.1:0"], stdout=subprocess.PIPE,
                          text=True) as process:
        try:
            address = process.stdout.readline().strip()
            if not address.startswith("http://127.0.0.1:"):
                raise RuntimeError(f"server did not publish a loopback address: {address!r}")
            yield address, process.pid
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def profile(pid, path, seconds):
    return subprocess.Popen(["sample", str(pid), str(seconds), "1", "-file", str(path)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def finish_server_run(http, model, pid, profile_dir=None):
    start = time.perf_counter()
    body = json.dumps({"model": model, "step_size": STEP}, separators=(",", ":")).encode()
    submitted = time.perf_counter()
    created = http.request("submit", "POST", "/v1/runs", body)
    compiled = time.perf_counter()
    location = f"/v1/runs/{created['run_id']}"
    measuring_step = profile(pid, profile_dir / "stepping.sample.txt", 1) if profile_dir else None
    ack = http.request("step", "POST", f"{location}/start", b'{"steps":1000}', created["controller"])
    receipt_path = f"{location}/batches/{ack['batch_id']}?" + urlencode({"run_scope": ack["run_scope"]})
    for _ in range(4800):
        receipt = http.request("step", "GET", receipt_path, credential=created["observer"])
        if receipt["status"] == "completed":
            break
        if receipt["status"] != "active":
            raise RuntimeError(f"batch failed: {receipt['status']}: {receipt['failure']}")
        time.sleep(0.025)
    else:
        raise RuntimeError("batch completion timed out")
    finished_step = time.perf_counter()
    endpoint = receipt["endpoint"]
    require(endpoint["sample_count"] == STEPS + 1, "batch receipt has an incomplete trace")
    require(len(endpoint["state"]) == 3 * AXES, "batch receipt has the wrong continuous state count")
    if measuring_step is not None and measuring_step.wait(timeout=10):
        raise RuntimeError("macOS stepping profiler failed")
    factors = {
        "json_encode_s": submitted - start,
        "upload_compile_s": compiled - submitted,
        "step_record_poll_s": finished_step - compiled,
    }
    return location, created["observer"], endpoint, start, factors


def read_server_trace(http, location, credential, endpoint, *, projected=False):
    samples = []
    times = []
    wire_records = 0
    selected = {key: column for column, key in enumerate(KEYS)}
    selectors = [{"instance": path, "member": member} for path, member in KEYS]
    signal_count = len(selectors) if projected else len(endpoint["signals"])
    phase = "projected_trace" if projected else "trace"
    for start_index in range(0, STEPS + 1, PAGE_SIZE):
        query = {"index": start_index, "limit": PAGE_SIZE, "generation": endpoint["generation"]}
        if projected:
            body = json.dumps({**query, "signals": selectors}, separators=(",", ":")).encode()
            page = http.request(phase, "POST", f"{location}/samples/query", body, credential)
        else:
            page = http.request(phase, "GET", f"{location}/samples?{urlencode(query)}",
                                credential=credential)
        require(not page["reset"] and page["generation"] == endpoint["generation"],
                f"trace reset or changed generation at index {start_index}")
        end_index = min(start_index + PAGE_SIZE, STEPS + 1)
        require(page["next_index"] == end_index and len(page["samples"]) == end_index - start_index,
                f"incomplete page starting at index {start_index}")
        for sample in page["samples"]:
            index = len(samples)
            require(sample["index"] == index, f"out-of-order accepted sample at index {index}")
            require(abs(sample["time"] - index * STEP) < 1e-12,
                    f"invalid model time at index {index}: {sample['time']}")
            times.append(sample["time"])
            values = [None] * len(KEYS)
            require(len(sample["signals"]) == signal_count, f"wrong signal count at index {index}")
            wire_records += len(sample["signals"])
            for record in sample["signals"]:
                column = selected.get((tuple(record["instance"]), record["member"]))
                if column is not None:
                    require(values[column] is None, f"duplicate selected signal at index {index}, column {column}")
                    values[column] = record["value"]
            samples.append(values)
    return times, samples, wire_records


def server_trial(address, model, expected, pid, profile_dir=None):
    http = Http(address)
    location, credential, endpoint, start, factors = finish_server_run(http, model, pid, profile_dir)
    retrieval_start = time.perf_counter()
    measuring_read = profile(pid, profile_dir / "retrieval.sample.txt", 2) if profile_dir else None
    _, samples, wire_records = read_server_trace(http, location, credential, endpoint)
    received = time.perf_counter()
    maxima = checked(samples, expected)
    if measuring_read is not None and measuring_read.wait(timeout=10):
        raise RuntimeError("macOS retrieval profiler failed")
    http.connection.close()
    factors["retrieve_decode_project_s"] = received - retrieval_start
    factors["total_s"] = received - start
    return {
        **factors, "request_body_bytes": dict(http.ingress), "response_body_bytes": dict(http.egress),
        "http_roundtrip_s": dict(http.wire_time), "client_json_decode_s": dict(http.decode_time),
        "returned_signal_records": wire_records, "signal_count": len(endpoint["signals"]),
        "state_count": len(endpoint["state"]), "max_error_by_channel": maxima,
        "final": samples[-1],
        "neighbor_at_1_s": next(state["value"] for state in endpoint["state"]
                                 if state["instance"] == ["mass001"] and state["member"] == "q"),
    }


def expanded_size(model):
    counts = Counter()
    definitions = model["definitions"]

    def visit(graph):
        for instance in graph["instances"].values():
            definition = definitions[instance["definition"]]
            if definition["kind"] == "subsystem":
                counts["subsystem_instances"] += 1
                counts["exposed_aliases"] += len(definition["outputs"])
                visit(definition["graph"])
            else:
                counts["leaf_blocks"] += 1
                counts["leaf_outputs"] += len(definition["outputs"])
                counts["states"] += len(definition["initial_state"])

    visit(model["root"])
    return dict(counts)


def run_server(binary, output, collect_profile):
    model = Diagram.load(output / "chain.json").to_dict()
    references = json.loads((output / "reference.json").read_text())
    expected = references["samples"]
    perturbed = references["perturbed_samples"]
    validate_trace(expected, "reference trace")
    validate_trace(perturbed, "perturbed reference trace")
    with server(binary.resolve()) as (address, pid):
        trials = []
        for index in range(4):
            trial = server_trial(address, model, expected, pid)
            trials.append(trial)
            print(json.dumps({"trial": index, **trial}), flush=True)
    changed = Diagram.load(output / "axis0-plus-one.json").to_dict()
    with server(binary.resolve()) as (address, pid):
        perturbation = server_trial(address, changed, perturbed, pid)
    delta = perturbation["neighbor_at_1_s"] - trials[0]["neighbor_at_1_s"]
    require(math.isfinite(delta) and delta > 0.001, f"server neighbor response is too small or nonfinite: {delta}")
    counts = expanded_size(model)
    require(all(trial["state_count"] == counts["states"] for trial in trials),
            "server continuous state count disagrees with expanded model")
    require(all(trial["signal_count"] == counts["leaf_outputs"] + counts["exposed_aliases"]
                for trial in trials), "server signal count disagrees with expanded model")
    results = {"trials": trials, "neighbor_effect_at_1_s": delta, "expanded_counts": counts,
               "perturbed_max_error_by_channel": perturbation["max_error_by_channel"]}
    if collect_profile:
        with server(binary.resolve()) as (address, pid):
            results["profiled_trial"] = server_trial(address, model, expected, pid, output)
    results["warm_median_total_s"] = statistics.median(trial["total_s"] for trial in trials[1:])
    (output / "server.json").write_text(json.dumps(results, indent=2))
    print(json.dumps({"warm_median_total_s": results["warm_median_total_s"], "neighbor_effect_at_1_s": delta}))


def projection_trial(address, model, expected, pid, projected_first, *, compare_full=False):
    http = Http(address)
    try:
        location, credential, endpoint, _, phases = finish_server_run(http, model, pid)
        shared = sum(phases.values())
        order = ("selected", "full") if projected_first else ("full", "selected")
        measurements = {}
        traces = {}
        for mode in order:
            projected = mode == "selected"
            phase = "projected_trace" if projected else "trace"
            start = time.perf_counter()
            times, samples, count = read_server_trace(
                http, location, credential, endpoint, projected=projected,
            )
            duration = time.perf_counter() - start
            measurements[mode] = {
                "retrieve_decode_project_s": duration,
                "total_s": shared + duration,
                "trace_request_body_bytes": http.ingress[phase],
                "trace_response_body_bytes": http.egress[phase],
                "returned_signal_records": count,
                "max_error_by_channel": checked(samples, expected),
            }
            traces[mode] = [struct.pack("<10d", t, *row) for t, row in zip(times, samples)]
        require(traces["full"] == traces["selected"],
                "selected trace differs from the full trace in stored times or values")
        require(measurements["selected"]["returned_signal_records"] == (STEPS + 1) * len(KEYS),
                "projected response returned the wrong number of signal records")
        result = {"order": order, "shared_submit_step_s": shared, **phases, **measurements}
        if compare_full:
            result["full_trace_sha256"] = full_trace_digest(http, location, credential, endpoint)
        return result
    finally:
        http.connection.close()


def full_trace_digest(http, location, credential, endpoint):
    """Hash the ordered full page bodies outside the measured retrieval."""
    digest = hashlib.sha256()
    for start_index in range(0, STEPS + 1, PAGE_SIZE):
        query = urlencode({"index": start_index, "limit": PAGE_SIZE, "generation": endpoint["generation"]})
        body = http.request_bytes("comparison", "GET", f"{location}/samples?{query}", credential=credential)
        digest.update(struct.pack("<Q", len(body)))
        digest.update(body)
    return digest.hexdigest()


def run_compare(baseline_binary, candidate_binary, output):
    model = Diagram.load(output / "chain.json").to_dict()
    expected = json.loads((output / "reference.json").read_text())["samples"]
    validate_trace(expected, "reference trace")
    counts = expanded_size(model)
    expected_count = (STEPS + 1) * (counts["leaf_outputs"] + counts["exposed_aliases"])
    with server(baseline_binary.resolve()) as baseline, server(candidate_binary.resolve()) as candidate:
        pairs = []
        for index in range(4):
            order = ("baseline", "candidate") if index % 2 == 0 else ("candidate", "baseline")
            pair = {"order": order}
            for version in order:
                address, pid = baseline if version == "baseline" else candidate
                pair[version] = projection_trial(
                    address, model, expected, pid, projected_first=index % 2 == 1, compare_full=True,
                )
                require(pair[version]["full"]["returned_signal_records"] == expected_count,
                        f"{version} did not preserve the full trace signal count")
                print(json.dumps({"trial": index, "version": version, **pair[version]}), flush=True)
            require(pair["baseline"]["full_trace_sha256"] == pair["candidate"]["full_trace_sha256"],
                    f"full trace bytes differ across versions in pair {index}")
            for mode in ("full", "selected"):
                for key in ("trace_request_body_bytes", "trace_response_body_bytes"):
                    require(pair["baseline"][mode][key] == pair["candidate"][mode][key],
                            f"{mode} {key} changed in pair {index}")
            pairs.append(pair)
    medians = {}
    for version in ("baseline", "candidate"):
        warm = [pair[version] for pair in pairs[1:]]
        medians[version] = {
            key: statistics.median(trial[key] for trial in warm)
            for key in ("json_encode_s", "upload_compile_s", "step_record_poll_s")
        }
        for mode in ("full", "selected"):
            medians[version][mode] = {
                key: statistics.median(trial[mode][key] for trial in warm)
                for key in ("retrieve_decode_project_s", "total_s")
            }
    (output / "comparison.json").write_text(json.dumps({"pairs": pairs, "warm_medians": medians}, indent=2))
    print(json.dumps({"warm_medians": medians}))
    require(medians["candidate"]["step_record_poll_s"] <= 0.75 * medians["baseline"]["step_record_poll_s"],
            "candidate warm batch time did not improve by at least 25%")
    require(medians["candidate"]["selected"]["total_s"] <= 0.8 * medians["baseline"]["selected"]["total_s"],
            "candidate warm time to the selected trace did not improve by at least 20%")


def run_projection(binary, output):
    model = Diagram.load(output / "chain.json").to_dict()
    expected = json.loads((output / "reference.json").read_text())["samples"]
    validate_trace(expected, "reference trace")
    with server(binary.resolve()) as (address, pid):
        pairs = []
        for index in range(4):
            pair = projection_trial(address, model, expected, pid, projected_first=index % 2 == 1)
            pairs.append(pair)
            print(json.dumps({"trial": index, **pair}), flush=True)
    medians = {
        mode: {key: statistics.median(pair[mode][key] for pair in pairs[1:])
               for key in ("retrieve_decode_project_s", "total_s")}
        for mode in ("full", "selected")
    }
    results = {"pairs": pairs, "warm_medians": medians}
    (output / "projection.json").write_text(json.dumps(results, indent=2))
    print(json.dumps({"warm_medians": medians}))
    require(all(pair["selected"]["trace_response_body_bytes"] * 100
                <= pair["full"]["trace_response_body_bytes"] for pair in pairs),
            "the projected trace uses more than 1% of the full response bytes")
    require(medians["selected"]["retrieve_decode_project_s"] * 2
            <= medians["full"]["retrieve_decode_project_s"],
            "the projected warm median retrieval uses more than half the full time")


def verify(paths, output):
    expected = json.loads((output / "reference.json").read_text())["samples"]
    validate_trace(expected, "reference trace")
    byte_count = (STEPS + 1) * struct.calcsize("<9f")
    for trace in paths:
        data = trace.read_bytes()
        require(len(data) == byte_count, f"{trace} has {len(data)} bytes, expected {byte_count}")
        values = list(struct.iter_unpack("<9f", data))
        print(json.dumps({"trace": str(trace), "max_error_by_channel": checked(values, expected),
                          "final": values[-1]}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(required=True, dest="action")
    commands.add_parser("prepare").add_argument("output", type=Path)
    measure = commands.add_parser("server")
    measure.add_argument("output", type=Path)
    measure.add_argument("--binary", type=Path, default=Path("target/release/rt-sym-server"))
    measure.add_argument("--profile", action="store_true")
    projection = commands.add_parser("projection")
    projection.add_argument("output", type=Path)
    projection.add_argument("--binary", type=Path, default=Path("target/release/rt-sym-server"))
    comparison = commands.add_parser("compare")
    comparison.add_argument("output", type=Path)
    comparison.add_argument("--baseline", type=Path, required=True)
    comparison.add_argument("--candidate", type=Path, default=Path("target/release/rt-sym-server"))
    validation = commands.add_parser("verify")
    validation.add_argument("output", type=Path)
    validation.add_argument("traces", type=Path, nargs="+")
    args = parser.parse_args()
    try:
        if args.action == "prepare":
            prepare(args.output)
        elif args.action == "server":
            run_server(args.binary, args.output, args.profile)
        elif args.action == "projection":
            run_projection(args.binary, args.output)
        elif args.action == "compare":
            run_compare(args.baseline, args.candidate, args.output)
        else:
            verify(args.traces, args.output)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"benchmark: {error}\n")
