# Large coupled model performance

The editor and Python client run diagrams on the server's CPU. There is no GPU setting. For one benchmark, we implemented the same chain of 256 coupled masses on the CPU and on an Apple GPU using Metal.

In the [Apple M6 comparison](#matched-compact-cpu-and-metal), the SIMD CPU completed 1,000 steps in 0.06058 ms and Metal took 0.75065 ms. These are warm medians for that chain. The Metal prototype cannot run arbitrary diagrams.

## Workload and accuracy

This benchmark advances one open chain of 256 identical PI-controlled masses. Adjacent masses share a 0.5 N/m spring. Each axis has mass 1 kg, damping 3 N·s/m, and a 1 N/m spring to ground. Both ends of a coupling read the same accepted position snapshot. There is no spring beyond either end of the chain.

For axis `i`, let `q` be position, `v` velocity and `z` the integral of the position error. The first-order system is

```text
e_i  = r_i - q_i
q'_i = v_i
v'_i = 2*e_i + z_i - 3*v_i - q_i + 0.5*sum(q_j - q_i for adjacent j)
z'_i = e_i
```

All 768 continuous states start at zero. Every axis holds the command `((i mod 13) - 6) / 6` from time zero. Each backend takes 1,000 forward Euler steps of 0.001 s. The observation contract is `(q,v,z)` for axes 0, 128 and 255 at all 1,001 accepted indices including zero. The server uses its usual float64 representable elapsed time. Compact paths use the same fixed index grid with a float32 interval. The trace layout identifies the times as `index / 1000` s.

[The model builder](../examples/large_model/benchmark.py) authors a single version-1 graph through the public Python API. Each axis has a command source, error sum, PI instance and plant. The three reusable plant definitions cover the two endpoints and the interior. The PI expands to a proportional gain, an integrator and a sum. The full graph expands to 1,536 executable blocks, with 256 PI subsystem instances and 768 states. There are 1,792 leaf outputs and 256 exposed aliases for a total of 2,048 named signals in the server's accepted samples.

The independent float64 reference integrates the physical equations directly with RK4. It uses eight substeps per accepted interval and checks against sixteen. The predeclared maximum allowed errors at every selected accepted index are 0.001 m for position, 0.002 m/s for velocity and 0.001 m·s for the integral. The benchmark checks each trajectory against the same reference and verifies that its selected channels have nonzero excursions.

The coupling check changes only axis 0's command from −1 m to 0 m and verifies that the position of axis 1 changes by more than 0.001 m at one second. The perturbed trajectory uses its own independent reference.

## Reproduce

Run from the repository root on Apple Silicon macOS with the Rust and Swift/Metal toolchains. The scripts require Python 3.9 or newer and use the repository package and Python standard library.

```sh
out=$(mktemp -d)
export PYTHONPATH=python
export PYTHONDONTWRITEBYTECODE=1

cargo build --locked --release --bin rt-sym-server
swiftc -O -whole-module-optimization -module-cache-path "$out/swift-cache" \
  examples/large_model/compact.swift -o "$out/compact"

python3 examples/large_model/benchmark.py prepare "$out"
python3 examples/large_model/benchmark.py server "$out" --profile
run_compact() {
  iteration=$1
  shift
  for mode in "$@"; do
    "$out/compact" "$mode" "$out/reference-input.f32" "$out/$mode-$iteration.f32" \
      examples/large_model/chain.metal 31 > "$out/$mode-$iteration.json" || return 1
  done
}
run_compact 1 cpu-scalar cpu-simd metal &&
run_compact 2 cpu-simd metal cpu-scalar &&
run_compact 3 metal cpu-scalar cpu-simd &&
python3 examples/large_model/benchmark.py verify "$out" \
  "$out"/cpu-scalar-*.f32 "$out"/cpu-simd-*.f32 "$out"/metal-*.f32
```

Run the commands sequentially on an otherwise idle machine. The benchmark uses standard HTTP over a real loopback TCP listener and uses the documented API directly to count raw HTTP body bytes. Transport timing excludes server process startup and starts before encoding the submission body, ending after decoding and projecting every sample. The measured upload phase includes the round trip through model validation, compilation and initialization. The stepping phase includes the start acknowledgement, scheduling, creating accepted records and polling for the completion receipt. Retrieval includes server serialization, local transfer, client decoding and projecting the selected channels. The server stores its full named snapshots. The benchmark fetches pages of at most 32 samples and keeps only the nine requested values on the client. Body sizes exclude HTTP headers and protocol framing.

The server run uses a freshly started process for the first measurement and creates three new runs in that same process for repeat measurements. Each run recompiles the model and owns one chain and trace. The four runs are bounded, and the script terminates the child process after the fourth run to release server-side traces. Perturbation and optional profiling each use a separate child. Profiling times are excluded from the measurement table. On macOS, `--profile` uses `sample` at 1 ms intervals for separate stepping and retrieval windows.

The [compact executable](../examples/large_model/compact.swift) takes the same contiguous 1,024-byte input in all three modes. Each trial returns the same 36,036-byte contract as host-owned float32 data with time implicit in the accepted index. For the cold measurement the timer starts immediately before reading that file in a new process and ends when the first host trace is ready. It excludes executable launch and verification file output. Metal cold time includes querying the device and creating the queue, loading shader source, compiling it at runtime, creating the compute pipeline and running the first trial. It does not attempt to purge system caches. For warm trials the input is already in memory and the Metal pipeline stays resident. Both paths allocate and prepare buffers and copy out the result on each run. Each mode measures one cold and thirty warm executions per process, and verifies that its warm results match its first trace byte for byte.

The SIMD CPU updates eight positions at a time, using shifted neighboring values and double-buffered positions. The [Metal kernel](../examples/large_model/chain.metal) uses one 256-lane threadgroup. Each lane owns one axis, and the group synchronizes before and after writing each new position. The Metal JIT uses safe math and precise floating-point functions. Shared buffers use unified memory. The timings still include copying command bytes into the shared buffer, allocating output, encoding and submitting the dispatch, synchronization and copying the result into host-owned data. GPU command timestamps are a device-side subset of the dispatch-and-wait interval.

The output directory contains both models, RK4 traces, raw per-run timing JSON, float32 traces and optional stack profiles. Run outside a sandbox that hides the Metal device. On the measurement host, a runtime-compiled one-lane probe read back `42.0` from Apple M6 shared memory when given normal local GPU access. The sandboxed probe could not obtain a device.

## Results on Apple M6

Mac mini Mac18,5 with Apple M6, 12 CPU cores (2 Super, 4 Performance and 6 Efficiency), 12 GPU cores, 32 GiB unified memory, and macOS 27.2.1 (26B131). The server used Cargo 1.99.1 and rustc 1.99.1 (LLVM 23.1.1) for `aarch64-apple-darwin`, with the default locked release profile. The compact executable used Swift 6.4.2 with `-O -whole-module-optimization`. The benchmark client and RK4 used CPython 3.9.6.

### Trajectory checks

The eight- and sixteen-substep RK4 traces agreed within `5.00e-15` over all nine channels. The peak absolute values confirm dynamics for all selected channels.

| Axis | Peak position (m) | Peak velocity (m/s) | Peak integral (m·s) |
| --- | ---: | ---: | ---: |
| 0 | 0.445915 | 0.571705 | 0.816615 |
| 128 | 0.373062 | 0.479091 | 0.680122 |
| 255 | 0.147128 | 0.187933 | 0.272575 |

Raising axis 0's command by 1 m moved axis 1 from −0.373528 m to −0.360352 m at 1 s in the release server, a change of **0.013176 m**. The RK4 reference change was 0.013201 m. The perturbed server trace also passed the three error limits.

| Path | Precision | Maximum position error (m) | Maximum velocity error (m/s) | Maximum integral error (m·s) |
| --- | --- | ---: | ---: | ---: |
| Release server | float64 | 0.000126841 | 0.000478706 | 0.000272800 |
| Compact scalar CPU | float32 | 0.000126805 | 0.000478795 | 0.000272927 |
| Compact SIMD CPU | float32 | 0.000126805 | 0.000478795 | 0.000272927 |
| Compact Metal | float32 | 0.000126805 | 0.000478795 | 0.000272867 |
| Acceptance limit | | 0.001 | 0.002 | 0.001 |

### Generic release server over TCP

All times are wall-clock seconds. The warm runs used the same process and submitted a fresh model each time.

| Trial | Client encode (s) | Upload and compile (s) | Step, record and poll (s) | Retrieve, decode and select (s) | Total (s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 0.00133 | 0.00467 | 0.62895 | 1.45538 | 2.09034 |
| Warm 1 | 0.00126 | 0.00381 | 0.63764 | 1.44779 | 2.09049 |
| Warm 2 | 0.00125 | 0.00369 | 0.63623 | 1.47742 | 2.11859 |
| Warm 3 | 0.00154 | 0.00366 | 0.63087 | 1.47658 | 2.11265 |

The warm median was **2.11265 s**, with 1.47658 s in retrieval, about 70% of the total. Within retrieval, the median over warm runs was 0.15555 s for request through raw response receipt, including server serialization and loopback transfer, and 1.07521 s for the client's JSON decoder. The remainder includes client selection, page bookkeeping and object cleanup. These nested timers are wall times and cannot split server serialization from loopback transport on their own.

Each submission sent a 219,511-byte model body including the step size. The start command sent 14 bytes. Responses returned 170 bytes for creation, 354,925 bytes for starting and polling, and **138,613,745 bytes** across 32 trace pages. The trace transferred 2,050,048 named signal records to deliver the nine selected values at 1,001 indices. The server's accepted samples contain all 2,048 signal values and retain a derivative vector internally. Step acknowledgements carry named state and live signal values. The compact trace instead returns 9,009 values in 36,036 bytes and uses the fixed index grid for time.

The stepping profile showed allocator and free leaves, temporary input-map construction, B-tree work, cloning qualified names, `CompiledDiagram::evaluate_sample` and equation evaluation. In one 1 ms profile the top-of-stack counts included 64 in the tiny allocator, 50 in free, 23 in `evaluate_sample`, and 9 in the equation evaluator. These are sampled stack leaves, not disjoint stage durations. The solver builds a snapshot for the derivative query and then another for acceptance. The server also yields between groups of 32 steps. The retrieval profile showed Serde string and number formatting, buffer copies, and socket writes. This supports separating numerical execution and name/allocation work during stepping from serialization and decoding during retrieval. The separately profiled process reported a 421 MiB peak footprint during retrieval of one run on this host. The first and repeated measurement process retained a maximum of four runs before exit.

### Selected trace delivery over TCP

Run the paired trace comparison with a locked release server and the same model and RK4 reference. The comparison requires Python and Rust.

```sh
out=$(mktemp -d)
export PYTHONPATH=python
export PYTHONDONTWRITEBYTECODE=1
cargo build --locked --release --bin rt-sym-server
python3 examples/large_model/benchmark.py prepare "$out"
python3 examples/large_model/benchmark.py projection "$out"
```

The comparison uses the same loopback TCP connection and completed run for both read paths in each pair. The first pair starts with a fresh server process. Three warm pairs submit fresh runs to that process. Read order alternates between the full GET and the selected POST. Retrieval starts before building the first request and ends after the client has decoded and extracted the nine values and times at all 1,001 indices. Each mode's end-to-end time adds its own retrieval time to the shared submission and stepping time once. Accuracy checks run outside those timers.

On the Apple M6 host and toolchain above, each mode used 32 requests per pair. The numbers count HTTP bodies, excluding headers and framing.

| Read | Request bytes | Response bytes | Named records |
| --- | ---: | ---: | ---: |
| Full | 0 | 138,613,745 | 2,050,048 |
| Selected | 13,435 | 675,662 | 9,009 |

| Pair | First read | Shared submit and step (s) | Full retrieve (s) | Selected retrieve (s) | Full total (s) | Selected total (s) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| First | Full | 0.71558 | 1.69351 | 0.01304 | 2.40909 | 0.72862 |
| Warm 1 | Selected | 0.64041 | 1.72423 | 0.02024 | 2.36464 | 0.66065 |
| Warm 2 | Full | 0.71478 | 1.74404 | 0.01347 | 2.45882 | 0.72826 |
| Warm 3 | Selected | 0.64522 | 1.61310 | 0.02106 | 2.25832 | 0.66628 |
| Warm median | | 0.64522 | 1.72423 | 0.02024 | 2.36464 | 0.66628 |

Selected responses used 0.487% of the full response bytes. Warm median retrieval was 85.2 times as fast. The decoded float64 times and selected values matched bit for bit between routes at every index. Both routes met the RK4 tolerances above, with peak errors of 0.000126841 m in position, 0.000478706 m/s in velocity, and 0.000272800 m·s in the integral. The benchmark saves all pair measurements in `projection.json`.

### Compiled numeric slots over TCP

This comparison uses the selected-trace server at commit `0e38de5` as the baseline and the [numeric slot implementation](../tasks/0018-compiled-numeric-slots.md) built from the worktree for ticket 0018 as the candidate. Both use the locked default release profile, with Cargo and rustc 1.99.1 and CPython 3.9.6 on the Apple M6 host described above.

```sh
out=$(mktemp -d)
export PYTHONPATH=python
export PYTHONDONTWRITEBYTECODE=1
git worktree add --detach "$out/baseline" 0e38de5
CARGO_TARGET_DIR="$out/baseline-target" cargo build --manifest-path "$out/baseline/Cargo.toml" \
  --locked --release --bin rt-sym-server
cargo build --locked --release --bin rt-sym-server
python3 examples/large_model/benchmark.py prepare "$out"
python3 examples/large_model/benchmark.py compare "$out" \
  --baseline "$out/baseline-target/release/rt-sym-server" \
  --candidate target/release/rt-sym-server
```

Both versions use the same prepared model and reference. Each process starts fresh for its first trial and creates a new run for each of three warm trials. One run is measured at a time, with version order alternating within each pair. Each version reads both routes from its completed run, with route order alternating across pairs. Batch timing includes scheduling and receipt polling. Retrieval includes request preparation, transfer, JSON decoding, and extraction of the nine trajectories. Each total includes the shared encoding, upload, and batch time plus the corresponding route's retrieval time. A separate read hashes the ordered full response bodies outside the timers.

| Pair | Version | Encode (s) | Upload and initialize (s) | Batch (s) | Full retrieve (s) | Selected retrieve (s) | Full total (s) | Selected total (s) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| First | Baseline | 0.00408 | 0.01033 | 0.66636 | 1.65245 | 0.01494 | 2.33323 | 0.69572 |
| First | Candidate | 0.00175 | 0.00457 | 0.12167 | 1.85487 | 0.01063 | 1.98286 | 0.13862 |
| Warm 1 | Candidate | 0.00134 | 0.00429 | 0.11796 | 1.53556 | 0.01280 | 1.65915 | 0.13639 |
| Warm 1 | Baseline | 0.00131 | 0.00373 | 0.63985 | 1.54919 | 0.01886 | 2.19408 | 0.66375 |
| Warm 2 | Baseline | 0.00130 | 0.00370 | 0.64109 | 1.61228 | 0.01320 | 2.25837 | 0.65929 |
| Warm 2 | Candidate | 0.00132 | 0.00393 | 0.11585 | 1.69813 | 0.01023 | 1.81922 | 0.13131 |
| Warm 3 | Candidate | 0.00134 | 0.00407 | 0.11469 | 1.59601 | 0.01275 | 1.71611 | 0.13285 |
| Warm 3 | Baseline | 0.00167 | 0.00380 | 0.63955 | 1.74287 | 0.01922 | 2.38790 | 0.66424 |
| Warm median | Baseline | 0.00131 | 0.00373 | 0.63985 | 1.61228 | 0.01886 | 2.25837 | 0.66375 |
| Warm median | Candidate | 0.00134 | 0.00407 | 0.11585 | 1.59601 | 0.01275 | 1.71611 | 0.13285 |

Warm median batch time fell 81.9%, and warm median total time to the selected trace fell 80.0%. Both builds returned 32 full pages at 0 request body bytes and 138,613,745 response body bytes, and 32 selected pages at 13,435 request body bytes and 675,662 response body bytes. The full page bodies matched across all four pairs, with the same 1,001 times and indices and the same ordered 2,048 named outputs per index, including aliases. The SHA-256 digest of the length-prefixed full bodies was `bcd91c65ede7fb745d8abcfd4199c039bb83ac858563db9a085b94ee28cdd164`. The 9,009 selected records matched the full pages bit for bit and met the RK4 tolerances above. Raw trial data is saved in `comparison.json`.

### Matched compact CPU and Metal

All times are milliseconds to a host-owned compact trace. The cold columns show the three new processes in execution-order index. Warm medians and ranges use 90 runs per mode across those processes. Modes ran in rotated order, with one chain in flight.

| Executor | Cold process totals (ms) | Warm process medians (ms) | Pooled warm median (ms) | Warm range (ms) |
| --- | --- | --- | ---: | --- |
| Scalar CPU | 0.622, 0.290, 0.290 | 0.434, 0.246, 0.239 | 0.24650 | 0.23879–0.50238 |
| SIMD CPU | 0.151, 0.127, 0.104 | 0.087, 0.061, 0.059 | **0.06058** | 0.05850–0.09188 |
| Metal | 27.570, 22.985, 22.397 | 0.751, 0.745, 0.744 | **0.75065** | 0.52575–0.97142 |

| Warm median phase (ms) | Scalar CPU | SIMD CPU | Metal |
| --- | ---: | ---: | ---: |
| Input packing and buffer preparation | 0.00083 | 0.00054 | 0.01344 |
| Simulation, including submission and synchronization where applicable | 0.24517 | 0.05958 | 0.72885 |
| Host-owned result copy | 0.00052 | 0.00050 | 0.00673 |

For Metal, the warm median was 0.00531 ms to encode and submit and 0.72398 ms to wait after submission. The command's GPU timestamp duration had a 0.48788 ms median and a 0.36600–0.48858 ms range. These are nested measurements and separate medians need not add to the total. Cold device/queue setup took 20.50–25.42 ms in the three measured processes. Shader loading and runtime compilation took 0.283–0.343 ms and pipeline setup took 0.280–0.296 ms with the system cache in place. The first exploratory full-kernel launch took 86.01 ms, including 39.21 ms for shader loading/compilation and 11.42 ms for pipeline setup. The process-cold measurements therefore do not establish an uncached startup guarantee.

Consecutive accepted steps are dependent. Neighbor calculations within one step can run concurrently. This Metal prototype uses one 256-lane workgroup for the whole chain and puts a barrier before and after publishing each accepted position. The single workgroup limits how much of the 12-core GPU can be kept busy, and all 1,000 steps pay the synchronization cost. The results apply to this chain, dispatch design and trace contract.

## Decision

Use CPU execution for the measured workload. On the matched compact contract, a 10% improvement over the SIMD CPU would require a warm median at or below **0.0545 ms**. Metal measured **0.75065 ms**, about 12.4 times the SIMD CPU median. It also missed the cold gate in each measured process. The warm result remains decisive across the observed ranges even against the scalar CPU.

The roughly two-second generic HTTP run and the sub-millisecond compact run have different data and execution contracts. The compact rewrite removes graph dispatch, named snapshot bookkeeping and HTTP/JSON. Those differences cannot be attributed to GPU hardware. For reducing the measured server wait, the results support investigating selective trace delivery and then the generic CPU evaluator's allocation and snapshot costs.
