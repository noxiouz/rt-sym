"""Check the saved pump drives and a fresh import against the simulation server."""

import math
import unittest

from rt_sym import Client, Diagram
from test_python_client import ROOT, server


MODEL = ROOT / "examples" / "pump_drive.json"


class TestPumpDrive(unittest.TestCase):
    def test_startup_and_nonlatched_failure(self):
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(Diagram.load(MODEL), 1 / 64, solver="rk4")
            run.advance(64)
            rows = run.samples().samples
            self.assertEqual(len(rows), 65)
            for index, row in enumerate(rows):
                with self.subTest(index=index):
                    self.assertEqual(row.time, index / 64)
                    self.assertEqual(row.signal("Command", "y"), 1)
                    speed = row.signal("Drive A", "speed")
                    self.assertAlmostEqual(speed, 20 * (1 - math.exp(-row.time / 0.25)), delta=2e-6)
                    self.assertEqual(speed >= 10, index >= 12)
                    self.assertEqual(row.signal(("Drive A", "At speed"), "y"), int(index >= 12))
                    self.assertEqual(row.signal("Drive A", "running"), int(index >= 20))
                    self.assertEqual(row.signal("Drive A", "start_failed"), 0)
                    self.assertEqual(row.signal("Drive B", "speed"), 0)
                    self.assertEqual(row.signal("Drive B", "running"), 0)
                    self.assertEqual(row.signal("Drive B", "start_failed"), int(index >= 32))

            run.edit_parameter("Command", "value", 0)
            self.assertEqual(run.advance(1).signal("Drive B", "start_failed"), 0)

    def test_exact_threshold_arms_timer_but_speed_must_stay_high(self):
        diagram = Diagram.load(MODEL)
        diagram.subsystem_graph("Pump drive").set_initial_state("Shaft", "n", 10)
        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(diagram, 1 / 64, solver="rk4")
            run.advance(8)
            rows = run.samples().samples
            for drive in ("Drive A", "Drive B"):
                self.assertEqual(rows[0].signal(drive, "speed"), 10)
                self.assertEqual(rows[0].signal((drive, "At speed"), "y"), 1)
            for previous, row in zip(rows, rows[1:]):
                self.assertGreater(row.signal("Drive A", "speed"), 10)
                self.assertLess(row.signal("Drive B", "speed"), previous.signal("Drive B", "speed"))
            self.assertEqual([row.signal("Drive A", "running") for row in rows], [0] * 8 + [1])
            self.assertEqual([row.signal("Drive B", "running") for row in rows], [0] * 9)

    def test_withdraw_command_before_deadline_and_restart(self):
        with server() as endpoint:
            client = Client(base_url=endpoint)
            diagram = Diagram.load(MODEL)
            baseline = client.create_run(diagram, 1 / 64, solver="rk4")
            baseline.advance(64)
            expected = baseline.samples().samples

            run = client.create_run(diagram, 1 / 64, solver="rk4")
            run.advance(31)
            run.edit_parameter("Command", "value", 0)
            run.advance(33)
            rows = run.samples().samples
            self.assertEqual(rows[:32], expected[:32])
            self.assertEqual([row.signal("Command", "y") for row in rows[32:]], [0] * 33)
            self.assertEqual([row.signal("Drive B", "start_failed") for row in rows], [0] * 65)

            run.edit_parameter("Command", "value", 1)
            run.restart()
            run.advance(64)
            restarted = run.samples().samples
            self.assertEqual([(row.time, row.signals) for row in restarted],
                             [(row.time, row.signals) for row in expected])

    def test_import_with_staggered_starts(self):
        diagram = Diagram()
        diagram.import_definition(MODEL, "Pump drive")
        diagram.add_starter("Source", "constant")
        diagram.root.add_instance("On", "Source", parameters={"value": 1})
        diagram.root.add_instance("Later", "Source", parameters={"value": 0})
        for name, command in (("First", "On"), ("Second", "Later")):
            diagram.root.add_instance(name, "Pump drive")
            diagram.root.connect(("On", "y"), (name, "available"))
            diagram.root.connect((command, "y"), (name, "cmd"))

        with server() as endpoint:
            run = Client(base_url=endpoint).create_run(diagram, 1 / 64, solver="rk4")
            run.advance(32)
            run.edit_parameter("Later", "value", 1)
            run.advance(32)
            rows = run.samples().samples
            self.assertEqual(len(rows), 65)
            for name, start in (("First", 0), ("Second", 32)):
                for row in rows:
                    with self.subTest(drive=name, index=row.index):
                        age = max(0, row.index - start)
                        speed = 20 * (1 - math.exp(-(age / 64) / 0.25))
                        self.assertAlmostEqual(row.signal(name, "speed"), speed, delta=2e-6)
                        self.assertEqual(row.signal(name, "running"), int(age >= 20))
                        self.assertEqual(row.signal(name, "start_failed"), 0)
