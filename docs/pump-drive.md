# Pump drive startup

The [saved diagram](../examples/pump_drive.json) sends the same start command to two copies of **Pump drive**. **Enable A** is 1, so Drive A accelerates. **Enable B** is 0, so Drive B stays still and reports a failed start while the command remains on.

## Compare both drives in Chrome

1. Start the [editor](graphical-editor.md) and use **Open JSON** to load `examples/pump_drive.json`. Select **Runge–Kutta 4**, set **Step (s)** to `0.015625` and leave **Locate events** off.
2. Choose **Create run** and open the **Speed (turns/s)** and **Status** Scope tabs. Leave **Follow editor** on. To watch the startup slowly, choose **Step interval** under **Simulation speed**, enter `50` ms and choose **Apply**. Set **Steps** to `64` and choose **Start / continue**. The target duration is 3.2 seconds for one second of model time. **Max** gives the same samples without pacing.
3. In the editor, [seek in Playback](graphical-editor.md#play-back-accepted-frames) to `0.3125` s and then `0.5` s. At each time, step back one sample with the left arrow on the scrubber to compare the readings. Some status curves overlap. Select individual channels in Scope to separate them.

| Index | Time (s) | A speed (turns/s) | A running | B start_failed |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 | 0 |
| 11 | 0.171875 | 9.943368 | 0 | 0 |
| 12 | 0.1875 | 10.552668 | 0 | 0 |
| 19 | 0.296875 | 13.900344 | 0 | 0 |
| 20 | 0.3125 | 14.269903 | 1 | 0 |
| 31 | 0.484375 | 17.118726 | 1 | 0 |
| 32 | 0.5 | 17.293294 | 1 | 1 |
| 64 | 1 | 19.633687 | 1 | 1 |

Drive A's `start_failed`, Drive B's `speed` and Drive B's `running` stay at zero.

Select **Drive A** and choose **Open subsystem**. **Shaft** starts at `n = 0` and publishes `speed = n` in turns/s. Its equation is `n' = (20 * cmd * available - n) / 0.25`. With both inputs at 1 the exact speed is `20 * (1 - exp(-t / 0.25))`.

**At speed** first sees at least 10 turns/s at index 12. **Confirm running** starts its [on-delay timer](design.md#sampled-control-blocks) at that accepted sample and turns on eight steps later, after 0.125 s. **Start failed** times `cmd AND NOT running` independently for 0.5 s. The indication clears when the timer samples a false input. These illustrative settings describe shaft speed and startup logic. They do not predict hydraulic flow or specify motor protection.

## Cancel a start and restart

Return to the root diagram, choose **Go Live**, then **Return to draft** and **Create run** with the same settings. Advance 31 steps. While paused, change **Command**'s `value` to `0` and advance 33 more steps. Index 31 retains the original command. At index 32 the timer samples the withdrawn command and cancels the failure. Drive B's `start_failed` stays at zero through index 64.

**Restart** retains paused parameter edits. Set **Command** back to `1` before choosing **Restart**, then advance 64 steps to reproduce the table.

## Reproduce the rows from Python

Install the [Python client](python-client.md) and leave the server running. From the repository root, use its printed address in this example.

```python
from rt_sym import Client, Diagram

client = Client(base_url="http://127.0.0.1:8080")
model = Diagram.load("examples/pump_drive.json")
run = client.create_run(model, step_size=1 / 64, solver="rk4")
run.advance(64)
rows = run.samples().samples
for index in (0, 11, 12, 19, 20, 31, 32, 64):
    row = rows[index]
    print(index, row.time, round(row.signal("Drive A", "speed"), 6),
          row.signal("Drive A", "running"), row.signal("Drive B", "start_failed"))
```

## Reuse the drive

In a blank diagram, choose [Import definition](graphical-editor.md#import-a-saved-definition), open the same JSON file, select **Pump drive** and choose **Import**. Place it twice. Connect a Constant of 1 to both `cmd` inputs and use separate Constants of 1 and 0 for the two `available` inputs. Each placement has its own speed and timers.

In Python, start with `diagram = Diagram()` and call `diagram.import_definition("examples/pump_drive.json", "Pump drive")`. The [staggered start test](../tests/test_python_pump_drive.py) places two available drives and starts the second half a second after the first.
