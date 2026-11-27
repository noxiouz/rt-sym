"""CLI validation tests for the large-model benchmark, including Python -O."""

import json
import os
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
BENCHMARK = ROOT / "examples/large_model/benchmark.py"
ROW = (0.25,) * 9
SAMPLES = 1001


class TraceValidationTests(unittest.TestCase):
    def check_cli(self, reference, data, error=None):
        with TemporaryDirectory() as directory:
            output = Path(directory)
            (output / "reference.json").write_text(json.dumps({"samples": reference}))
            candidate = output / "candidate.f32"
            candidate.write_bytes(data)
            environment = dict(os.environ, PYTHONPATH=str(ROOT / "python"))
            environment.pop("PYTHONOPTIMIZE", None)
            for flags in ([], ["-O"]):
                with self.subTest(flags=flags, error=error):
                    result = subprocess.run(
                        [sys.executable, *flags, str(BENCHMARK), "verify",
                         str(output), str(candidate)],
                        env=environment, capture_output=True, text=True, check=False,
                    )
                    if error is None:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertEqual(json.loads(result.stdout)["max_error_by_channel"], [0] * 9)
                    else:
                        self.assertEqual(result.returncode, 1, result.stderr)
                        self.assertIn(error, result.stderr)

    def test_valid_trace_passes(self):
        self.check_cli([ROW] * SAMPLES, struct.pack("<9f", *ROW) * SAMPLES)

    def test_reference_rejects_wrong_shape_and_nonfinite_data(self):
        baseline = [ROW] * SAMPLES
        packed = struct.pack("<9f", *ROW) * SAMPLES
        self.check_cli(baseline[:-1], packed, "reference trace must contain exactly 1001 samples")
        broken = baseline.copy()
        broken[417] = ROW[:-1]
        self.check_cli(broken, packed, "reference trace at index 417 must contain exactly 9 values")
        broken[417] = (*ROW[:3], float("nan"), *ROW[4:])
        self.check_cli(broken, packed, "reference trace at index 417, column 3 must be a finite number")

    def test_candidate_rejects_wrong_length_and_nonfinite_or_inaccurate_data(self):
        reference = [ROW] * SAMPLES
        packed = struct.pack("<9f", *ROW) * SAMPLES
        self.check_cli(reference, packed[:-36], "expected 36036")
        broken = bytearray(packed)
        struct.pack_into("<f", broken, (417 * 9 + 3) * 4, float("inf"))
        self.check_cli(reference, broken, "candidate trace at index 417, column 3 must be a finite number")
        self.check_cli(reference, bytes(len(packed)), "above the 0.001 limit")


if __name__ == "__main__":
    unittest.main()
