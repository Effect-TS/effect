# SchemaBinary runtime benchmarks

Run the suite from the repository root:

```sh
pnpm runtimeperf schema-binary
```

Select a group to shorten the run:

```sh
pnpm runtimeperf schema-binary --family validation
pnpm runtimeperf schema-binary --family initialization
pnpm runtimeperf schema-binary --family excess-properties
pnpm runtimeperf schema-binary --family formats
pnpm runtimeperf schema-binary --family streaming
pnpm runtimeperf schema-binary --family integers
pnpm runtimeperf schema-binary --family number-arrays
pnpm runtimeperf schema-binary --family specialization-controls
pnpm runtimeperf schema-binary --family specialization-setup
```

The suite replaces `benchmark/schema/SchemaBinary.ts` and
`benchmark/schema/SchemaBinaryIntegers.ts`. All their payloads, format
comparisons, integer ranges, wire modes, frame and array cases, and stream
feed shapes are registered in `runtimeperf/config.json`.

## Focused validation cases

Encode and decode are measured separately for a scalar, a small struct, a
32-field struct, a struct with additional record keys, and a recursive tree.
Additional small-struct cases exercise a custom check and a number/string
transformation. Checked fixtures reject invalid values in both directions
before timing; transformed fixtures verify the decoded values and compare their
bytes with an explicit string-field schema.
Each case rotates through 16 values. Repeated-operation cases prepare the
codec and parsers before timing. First-use cases create a fresh schema and
codec and perform their first encode or decode inside the measured operation.
They include schema construction and parser initialization, using an already
loaded module. Strict encode cases use `onExcessProperty: "error"` with valid
inputs to measure the required validation pass.

## Migrated format and stream cases

The specialization controls activate a plain binary codec before
measuring ordinary schema parsing and whole-object-check fallback. They also measure
encoding and decoding through JIT and AOT parent schemas. The AOT fixture generates its module
in a separate process before installation, outside the measured operation.
The setup group separates ordinary first parsing after activation from creating
a fresh small binary codec without parsing a value.

The number-arrays group measures arrays of 32 and 1024 numbers stored as
eight-byte floating-point values. It compares ordinary codec operations with
the direct encoder and reusable parser. Each operation processes one complete
array and rotates through 16 inputs; parsers are prepared before timing.
Additional controls cover fingerprint frames and arrays using variable-length
integers or the compact decimal encoding. Optional numeric elements retain
writer validation because schema encoding can leave holes in the array.

The formats group compares SchemaBinary default and fingerprint modes with
Effect JSON codecs and protobufjs. It includes a small record, nested data,
collections, records with 128 and 512 keys, 200 rows, and a 256 KiB blob nested
inside two structs. Each operation processes one payload. Protobuf descriptor
construction and encode adapters are prepared outside the measurement.

The streaming group compares reusable SchemaBinary parsers, Protobuf delimited
decoding, and NDJSON channels. Single-frame, batch, and fragmented cases retain
the original inputs. Fragments split after the first byte. The `size` metadata
records frames per operation, which is one for single and fragmented cases,
32 for ordinary batches, and 200 for the single-row batch. Reported `ns/op`
measures the entire feed operation. Divide by the number of frames for
`ns/frame`.

NDJSON runs its in-memory stream synchronously with `Effect.runSync`, matching
the synchronous harness. The former standalone script used `Effect.runPromise`.
The new measurements include channel execution and collection with synchronous
completion. They should be measured afresh alongside the other formats. Each
NDJSON operation runs the channel again, while SchemaBinary reuses its parser.

## Migrated integer cases

The integers group retains 256 deterministic packets for each of the small
and full-range inputs. It compares `Schema.Int`, `Schema.Number`, and explicit
fixed-width schemas in default and fingerprint mode. Each operation processes
all 256 packets, either as separate frames or as one array frame. Divide
`ns/op` by 256 for `ns/packet`.

All entry points use the ordinary schema parser before writing and after reading.
There are no Binary-specific parser registrations or temporary field slots.
The writer skips redundant type
checks but retains integer and fixed-width range checks required by the wire
format. The harness controls warmup, rounds, and registration order.

## Size reports

Print raw, gzip, and zstd sizes for the original payload and stream cases, plus
integer packet sizes:

```sh
pnpm --dir packages/effect exec node runtimeperf/suites/schema-binary/sizes.mts
```

JSON sizes count UTF-8 bytes. Compression runs separately from the throughput
measurements.

## Revision comparisons

Compare the current working tree against `HEAD`:

```sh
pnpm runtimeperf-compare schema-binary
pnpm runtimeperf-compare schema-binary --family validation
```

The comparison harness includes the Effect binary, fingerprint, JSON, and
NDJSON implementations. Protobufjs is an external reference in format runs.
For a binary-only comparison, add `--implementation effect`. Use paired
revision comparisons to assess source changes. Cross-format results are
diagnostic. Absolute rates depend on the runtime and machine.
