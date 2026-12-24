# Schema code generation

These fixtures measure the optimizations introduced in PR #11812 and the
representation-based implementation. They provide a baseline for simplifying
the compiler without losing the performance gains.

Every scenario runs with both `SchemaJITCompiler` (runtime compilation) and
`SchemaAOTCompiler` (generated modules). Schemas, inputs, compilation and parser
creation happen before timing. Each operation validates or decodes one input,
rotating through 16 deterministic inputs. Decoding uses `decodeUnknownExit`;
boolean validation uses `is`.

| Family     | Scenarios                                       | What they exercise                                                                                                                                                                                                          |
| ---------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unions`   | `nullable`, `literals`, `large-literals`        | Nested optional/nullable primitive unions, plus literal unions on both sides of the four-value cutoff for direct comparisons. The first field is optional, so the required-field object optimization cannot contribute.     |
| `checks`   | `numeric`, `upper-bounds`, `length`, `pattern`  | Direct numeric comparisons and integer/finite checks, upper bounds including `NaN` and negative infinity, string-length checks, and a 64-character hexadecimal regular expression. These schemas have no unions or objects. |
| `enums`    | `small-enum`, `large-enum`                      | Three distinct string values with a duplicate alias, and eight distinct values. Small enum guards use direct comparisons; decoding and larger enums retain Set lookups.                                                     |
| `structs`  | `prefix`, `prefix-large`                        | Eight or 24 leading required fields, an optional field, and a trailing required field. Uses `optionalKey` and no filters to isolate object construction.                                                                    |
| `records`  | `record-8`, `record-256`                        | Guards for unconstrained string-key records at two sizes.                                                                                                                                                                   |
| `controls` | `optional-first`, `record-256-decode`, `custom` | A struct with no required prefix, record decoding that still copies values, and an unrecognized custom filter that must retain runtime checking.                                                                            |
| `errors`   | `numeric-invalid`                               | A fractional number rejected by the integer check, including the detailed decoding failure path.                                                                                                                            |

Each factory checks every input before timing. Workers validate the last result
again after timing. Successful decodes must preserve the complete value; struct
cases also check key order. Invalid decodes must contain ordinary failures and
no defects. AOT source generation runs once per revision per run in a separate
process. Fresh measurement workers load that prepared module, so its compiler
is not loaded by the measurement process.

For early feedback while editing:

```sh
pnpm runtimeperf-compare schema-codegen --preset smoke --implementation effect-jit --quick --list
pnpm runtimeperf-compare schema-codegen --preset smoke --implementation effect-jit --quick
```

The `smoke` preset selects nullable validation, numeric and length validation,
large-struct decoding, large-record validation, and the custom-filter control.
It includes both compilers unless narrowed with `--implementation`.
Quick runs use three rounds with 100 ms measurement and 100 ms warmup by
default. Their results are preliminary; confirm changes with the full suite.

Run the suite:

```sh
pnpm runtimeperf schema-codegen
```

Compare the current working tree with `HEAD`, using five paired rounds with
300 ms measurement and 100 ms warmup per worker:

```sh
pnpm runtimeperf-compare schema-codegen
```

The comparison copies the same fixtures into both revisions and alternates
their order in fresh Node processes. Reports include raw measurements, resolved
commits, the working-tree hash, and statistical classifications. They are saved
under `tmp/runtimeperf/results/`.

Progress and completed-case results appear during the run. Failures and
interruptions preserve partial reports. To investigate only uncertain results
from an earlier comparison, run fresh measurements with:

```sh
pnpm runtimeperf-compare --from-report tmp/runtimeperf/results/<report>.json --status inconclusive
```

The report supplies the selection, not old timings or revision settings.
See the [tool guide](../../README.md#progress-partial-reports-and-reruns) for
partial-report fields, additional selectors, and runner timing diagnostics.

For a later simplification, use the committed optimization baseline as `--base`
and leave the head as the working tree. For example, after committing that
baseline as `HEAD`:

```sh
pnpm runtimeperf-compare schema-codegen --fail-on-regression
```

Select a smaller family or a specific scenario when investigating a change:

```sh
pnpm runtimeperf-compare schema-codegen --family checks
pnpm runtimeperf-compare schema-codegen --family controls
pnpm runtimeperf-compare schema-codegen-nullable-is
pnpm runtimeperf schema-codegen --implementation effect-aot
```

The reported `size` describes the scenario's scale: input length, property count,
number of checks, or number of distinct enum values. Input rotation and public
parser calls are included in each timing.
These cases measure steady-state behavior, not schema construction or compiler
startup. Compare revisions using the same operation and environment; a single
run is not evidence of improvement.
