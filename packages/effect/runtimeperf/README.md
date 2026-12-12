# Effect Runtime Performance

This harness measures focused synchronous runtime paths in fresh Node
processes. It supports:

- focused Effect Schema diagnostics;
- native Arbitrary comparisons against equivalent fast-check v4 arbitraries;
- protobuf message codecs and OTLP serialization;
- the upstream Effect, Valibot and Zod benchmark matrix;
- paired comparisons between Git revisions or the current working tree.

Cross-library results are diagnostic. Effect base/head comparisons are the
authoritative measurement for source changes.

## Commands

Run the complete registry:

```sh
pnpm runtimeperf
```

Run the cases extracted from the `effect@beta`, Valibot and Zod adapters in
[`open-circle/schema-benchmarks`](https://github.com/open-circle/schema-benchmarks):

```sh
pnpm runtimeperf schema-benchmarks
pnpm runtimeperf-compare schema-benchmarks --base main --head HEAD
```

This suite covers every upstream timing case supported by those adapters:
schema and decoder initialization, validation, parsing and Standard Schema
with valid/invalid inputs and first/all error modes, plus BigInt codec
operations. The upstream bundle and stack reports are not throughput
benchmarks, and the adapters do not define the optional string-format cases.

Select a suite, fixture, shared scenario, tier, family or implementation:

```sh
pnpm runtimeperf schema
pnpm runtimeperf arbitrary
pnpm runtimeperf object-32-valid
pnpm runtimeperf schema/object-32-valid-effect
pnpm runtimeperf --family arrays
pnpm runtimeperf --implementation zod4
pnpm runtimeperf --implementation zod4-compiled
```

Override measurement settings:

```sh
pnpm runtimeperf object-32-valid --rounds 9 --time 500 --warmup-time 150
```

Compare Effect `HEAD` with the working tree:

```sh
pnpm runtimeperf-compare schema/object-32-valid-effect
```

Measure excess-property checking and symbol enumeration in interpreted and JIT parsers:

```sh
pnpm runtimeperf-compare schema-excess-properties
pnpm runtimeperf-compare schema-excess-properties --family jit
```

Compare explicit refs:

```sh
pnpm runtimeperf-compare schema --base main --head HEAD
```

Measure primitive unions, built-in checks, optional struct construction and
unconstrained record guards in both schema compilers:

```sh
pnpm runtimeperf-compare schema-codegen
```

The [schema-codegen suite](suites/schema-codegen/README.md) includes focused
optimization cases, fallback controls and invalid-input cases for checking
later compiler simplifications.

For [matching decode and encode cases](suites/compiler-rebuild/README.md#compare-decoding-and-encoding),
select `codec` for successful conversions or `codec-errors` for a failure in the
last field. Omit `--family` to include the interpreter and both compilers.

```sh
pnpm runtimeperf-compare compiler-rebuild --preset codec --family interpreted --quick
```

Only `--fail-on-regression` turns a statistically classified regression into a
non-zero comparison exit code. Worker, fixture, configuration and Git errors
always fail.

## Faster feedback while editing

Preview the selection before starting a run. `--list` prints the cases, worker
and preparation counts, and the configured warmup plus measurement budget. It
does not create worktrees, compile modules, or run workers. Startup, preparation,
and analysis add time to that budget; it is not a wall-clock completion estimate.

```sh
pnpm runtimeperf-compare schema-codegen --preset smoke --list
```

Use the `smoke` preset for a small representative selection from `schema-codegen`.
It covers nullable unions, numeric and length checks, large struct construction,
unconstrained records, and a custom-filter control. It contains 12 cases across
both compilers, or six when selecting one implementation:

```sh
pnpm runtimeperf-compare schema-codegen --preset smoke --implementation effect-jit --quick
```

`--quick` defaults to three rounds, 100 ms measurement and 100 ms warmup per
worker. Explicit timing options override those values. The selection is never
silently reduced by `--quick`; combine it with a preset, family, implementation,
or individual case. It works with both `runtimeperf` and `runtimeperf-compare`.

Quick results are **preliminary**, including their statistical classifications.
Use them to investigate an edit, then run a fresh full comparison before drawing
a performance conclusion. `--quick` cannot be combined with `--fail-on-regression`.
The full profile retains the configured defaults and is used when `--quick` is
absent. Both profiles use sequential workers, fresh processes, fixture validation,
and the same batch-size and ordering rules.

```sh
pnpm runtimeperf-compare schema-codegen --fail-on-regression
```

## Progress, partial reports, and reruns

Both commands print the active case and round with elapsed time to standard
error, and print each case's result as soon as its measurements finish. The
final table goes to standard output. The report path is printed at startup.

Reports are checkpointed with atomic replacement after worker results and case
completion. A late failure preserves earlier results and any measurements for
the active case. Ctrl-C or SIGTERM stops the active child process, saves an
interrupted report, and cleans up temporary artifacts and comparison worktrees.
Forced termination such as SIGKILL cannot run cleanup; the latest checkpoint
remains, potentially with `status: "running"`.

Report version 2 adds:

- `status`: `running`, `complete`, `failed`, or `interrupted`, plus `complete`;
- `profile` and `preliminary`, to distinguish quick feedback from full runs;
- `selectedTargets`, completed `results`, and `pending` raw data for an unfinished case/scenario;
- the active stage, elapsed time, and an error when one occurs;
- phase timings, worker counts, and generated-artifact hashes.

Only completed cases appear in `results`. Pending observations are preserved for
inspection and are not classified as a completed comparison.

Use a saved report to select cases for **fresh measurements**:

```sh
pnpm runtimeperf-compare --from-report tmp/runtimeperf/results/<report>.json --status regression,inconclusive
pnpm runtimeperf-compare --from-report tmp/runtimeperf/results/<report>.json --status unfinished
pnpm runtimeperf --from-report tmp/runtimeperf/results/<single-report>.json
```

The default status selection is `all`. `improvement`, `regression`, and
`inconclusive` apply to comparison reports; `unfinished` selects planned cases
without completed results. Existing version 1 reports also support rerunning
their recorded cases. Additional case/family/implementation/preset filters
intersect the report selection. A removed case is reported as an error.

`--from-report` reuses only the selection. It does **not** reuse timings, resume
partial rounds, or inherit old refs and timing settings. Comparisons still
default to current `HEAD` versus the working tree; pass `--base` and `--head`
explicitly when comparing other revisions. Reruns use the full profile unless
`--quick` is provided again. Report paths can be absolute or relative to the
repository root. Each rerun writes a new report and leaves the original intact.

## Preparation and runner overhead

Workers start in fresh Node processes. Within a run, Node can reuse the compiled
code of imported modules from a temporary directory. Calibration populates this
cache before measurement. Each revision has its own module paths. Every worker
still executes module initialization, constructs and validates its fixture, and
runs its own warmup and measurement. The cache holds no parser instances,
inputs or timing results. The runner removes its temporary cache on completion,
failure or handled interruption.

The report records the requested policy in `workerCompileCache`. It defaults to
`per-run`. Set `NODE_DISABLE_COMPILE_CACHE=1` for `disabled` when investigating
startup or checking a surprising result. If you already set `NODE_COMPILE_CACHE`,
the runner respects that directory (`inherited`) and leaves its cleanup to you.

Ahead-of-time compiler fixtures declare a preparation script. The runner invokes
it once per fixture module per revision per run. Fresh workers load that generated
module instead of compiling it again. Generated files stay inside the target
package so package imports resolve against the intended revision. No prepared
files or measured baseline timings are reused across runs.

Reports record preparation counts and hashes of the generator and generated
module. `timings.phasesMs` records worktree setup (comparisons), preparation,
calibration workers, measurement workers, and comparison cleanup. `otherMs`
accounts for work outside those phases, such as reporting and analysis.

`timings.workerMs` breaks down successful workers into fixture setup, calibration,
warmup plus measurement, and final validation. `processOverheadMs` estimates the
remaining time around successful worker invocations, including process startup
and output handling. These worker figures are **inside** the worker phase totals;
do not add them to those totals. Each measurement also retains Tinybench's
`totalTimeMs`, excluding warmup. This instrumentation runs outside the timed
benchmark callback.

Reports are written under `tmp/runtimeperf/results/`. Temporary Git worktrees
are created under `tmp/runtimeperf/worktrees/` and removed in `finally`.

## Registry

`config.json` groups fixture cases by source file. Every case records:

- tier and family;
- covered Effect AST tags;
- operation and path;
- input size;
- implementation;
- a shared scenario name for cross-library comparisons.

A suite can define `presets`, an object mapping names to arrays of case names or
shared scenario names. Selecting a scenario includes its implementations unless
another filter narrows them. For example:

```json
{
  "name": "example",
  "presets": { "smoke": ["example-small-valid", "custom-control-effect"] },
  "fixtures": []
}
```

Use `pnpm runtimeperf-compare schema-construction --preset smoke --quick` to screen construction changes
on a single literal, a composed object and a union of eight freshly built structs. See the
[construction suite](suites/schema-construction/README.md) for individual constructors and retained schemas.

The `schema` suite is Effect-only and retains targeted diagnostics for scaling,
template literals, unions, records, transformations, optional properties,
adapters, recursion and cold paths. The `schema-benchmarks` suite contains the
complete timing matrices exposed by the upstream Effect, Valibot and Zod
adapters.

The `datetime` suite is Effect-only. It measures `DateTime` construction from
numbers, ISO strings and named zones, zoned arithmetic, first access to the lazy
part caches, and cached reads over UTC, named-zone and mixed instances.

The `protobuf` suite measures `ProtobufMessage` encoding and decoding of small
messages, nested messages, packed numeric arrays, and 64 KiB byte fields. It also
covers merged unknown fields, MessageSet extensions, descriptor construction
through the first decode, malformed input, and the standalone writer through OTLP
log serialization.
Steady-state fixtures prepare descriptors and inputs outside the timed operation
and rotate through 16 inputs. Valid message and OTLP fixtures check their wire
bytes against protobufjs; unknown-field, MessageSet and error fixtures use explicit
expected results. This suite measures Effect's implementation, including when
protobufjs is used to validate its output.

```sh
pnpm runtimeperf protobuf
pnpm runtimeperf-compare protobuf
pnpm runtimeperf-compare protobuf --family packed --fail-on-regression
```

The `encoding` suite is Effect-only. It measures `Base64Url.decode` on small
inputs, an ES256 signature and a JWT payload segment, a 64 KiB input and padded
input wrapped with CRLF, plus `decodeString` on JWT claims and the failure path
for an out-of-alphabet character. Valid fixtures check their inputs against
Node's `base64url` decoder.

The `moltar-parse-safe` and `moltar-assert-loose` suites preserve Moltar's
object shape. Their valid cases reproduce the upstream timed operation; the
extra-property and invalid cases are Effect extensions. They compare
interpreted Effect, Effect JIT and AOT, Valibot, ordinary and jitless Zod where
applicable, and Zod `compile`, using the dependency versions recorded in each
report.

The `arbitrary` suite compares the native public API with direct fast-check v4 arbitraries in separate processes. It
measures derivation through the first recursive sample, steady-state recursive
sampling, optional-Struct sampling, fixed-length string generation to exercise constraint pushdown,
bounded Number generation, direct Uint8Array generation, a rare residual filter, a fixed-length unique array, and a
mixed regular expression through cold derivation, warm generation, and shrinking. It also covers literal sampling as
a runner baseline and the public `map`, `filter`, `filterMap`, and `all` combinators for tuples and records. The failure
paths include a filtered failure with rejected shrink candidates, dependent `flatMap` sampling, shrinking, replay, a
passing property, a failure that shrinks from `1000` to `1`, and replay of that failure. The
recursive distributions are implementation-defined, so the fixtures use
implementation-specific size settings and validate a comparable total node
count for the fixed seed. The bounded Number case is a throughput comparison,
not distribution parity: native selects among 64-bit IEEE-754 representations,
while the fast-check fixture uses its 64-bit `double`. Replay is an
end-to-end public API comparison, but the work is not identical: native replay
verifies the original failure and its full shrink path, while fast-check can
start directly from its recorded path.

Array cases cover passing checks and shrinking a four-command sequence while preserving an ordered pair. The latter
starts from the same explicit sequence in both engines, using a fixed seed for native generation and an example for
fast-check. Base/head validation preserves the failure without requiring identical shrunk outputs, so its timing also
reflects changes in how much of the shrink tree is explored. The runtime regression tests assert the smaller result.

The Effect-only `arbitrary-scaling` suite samples a nested repetition at every size from zero through 100.
Each measured operation rebuilds the arbitrary, so comparisons include the cost of discovering which lengths fit.
The suite also measures the first sample for a repetition that cannot fit and for groups with
sparse lengths, a missing length, or a gap of 1,024 lengths in the second group. A separate case repeatedly
samples 257-character strings with a 17-character prefix and a 240-character repetition.
Another samples at size 2,048, then times samples at size 2,047, where only the shorter alternative fits.
The record cases use exactly 4 or 512 eight-character keys and null values to exercise duplicate-key checks at each size.

The regular-expression fixtures validate the same language, and both fixed-seed warm fixtures must reach multiple
lengths and every alternative family. Their exact distributions remain implementation-defined, so cross-library
timings are diagnostic while base/head comparisons protect the cost of each implementation's established behavior.

Both engines check 100 strings using a filter that rejects empty and whitespace-only strings.
The native runner starts at size zero, so it must recover from the initial rejection to finish.
A second, Effect-only case rejects every input and verifies that the check stops after 1,001 discards
with a discard limit of 1,000. A fast-check arbitrary with an always-false filter retries indefinitely.

Zod parsing cases import `zod/v4` and call `safeParse` with `{ jitless: true }`;
its Standard Schema and codec cases use their native APIs. Valibot uses the
corresponding `is`, `safeParse` and Standard Schema APIs. The focused Effect
adapter family measures the overhead of public APIs that wrap parser issues.
The compiler comparison calls `z.compile(schema, { strict: true })` and uses
Zod's `validate` API for boolean checks. Ten representative scenarios also run
against equivalent Valibot schemas using `parse` and `is`.

## Measurement model

Each worker validates the fixture before and after measuring. The Effect
fixture calibrates one batch size that every implementation in the same
scenario uses. This keeps the enclosing loop identical across implementations;
V8 can otherwise optimize sub-10 ns callbacks differently at different batch
sizes. Each implementation executes in a separate process, with rotating order
within the scenario.

Tinybench measures one synchronous batched task. The primary process result is:

```text
nsPerOp = totalTimeMs * 1_000_000 / (task.runs * batchSize)
```

Tinybench latency statistics are retained as diagnostics and normalized by the
batch size. Independent Node processes, not Tinybench samples, are the
statistical observations.

Base/head comparisons alternate execution order by round and analyze paired
log ratios with a deterministic bootstrap. The report keeps all raw worker
results so aggregates can be recalculated.

## Fixture contract

Each configured export is a factory:

```ts
type RuntimePerfCase = {
  readonly run: () => unknown
  readonly validate: (result: unknown) => void
}

type RuntimePerfCaseFactory = () => RuntimePerfCase
```

Construct schemas, steady-state adapters and deterministic inputs in the
factory. Cold fixtures deliberately construct them inside `run`. A fixture
must measure one named operation, perform no I/O and return no Promise.

For setup shared across fresh workers, a fixture group can declare
`"prepare": "generate.mts"`, relative to the fixture module. The runner executes
`node <script> <output-file>` once and passes the absolute output path to workers
through `EFFECT_RUNTIMEPERF_PREPARED`. Fixtures must explicitly load that file.
The three ahead-of-time suites use this contract and retain a preparation
fallback for direct imports outside the runner. Preparation is outside measured
operations; cold-operation fixtures should keep their intended construction
work inside `run`.

## Validation

```sh
node --test packages/effect/runtimeperf/test/*.test.mts
pnpm exec dprint check package.json packages/effect/runtimeperf
```
