# Compiler rebuild comparison

The `compiler-rebuild` suite measures 28 public SchemaParser cases with the
interpreter, selective JIT and generated AOT modules. Nineteen cases also run
against `z.compile(schema, { strict: true })`. Eleven representative cases run
against Valibot and Zod with `{ jitless: true }`. The fixture families name the
execution mode. Cases cover simple and nested Structs, Arrays, tuples, Records, transformed Record
keys, anyOf/oneOf Unions, transformations, middleware, recursive and suspended
schemas, Declarations, construction, and successful and failing validation.

The Effect tuple has a trailing element after its rest element, Zod compilation
does not support recursive schemas or `z.xor`, and Zod has no equivalent
decoding middleware. Those four cases intentionally have no Zod fixture. Zod
compilation only accelerates forward parsing, so the encode case measures its
documented runtime fallback. Zod parsing stands in for Effect construction
because Zod has no separate constructor operation. Valibot parsing with defaults
is used for the same comparison.

```sh
pnpm runtimeperf-compare compiler-rebuild --base schema-compiler
pnpm runtimeperf-compare compiler-rebuild --base main --family interpreted
pnpm runtimeperf compiler-rebuild
```

The first command compares the current working tree with the archived compiler
branch. The second isolates changes to interpreted parsing against main. Schema
and parser construction are outside the steady-state measurements. AOT fixtures
generate their version-specific module in a separate process before loading it.

The standard paired harness records five alternating rounds, validates every
fixture before and after measurement, uses a common batch within each pair, and
reports bootstrap confidence intervals. Cross-mode rankings are descriptive;
the paired base/head comparison is the regression evidence.

## Compare decoding and encoding

The `codec` preset measures both directions of the same 32-field Struct. Decoding
converts strings to numbers with `Schema.NumberFromString`. Encoding converts
the numbers back to strings. Each case checks every output field. The existing
`compiler-rebuild-encode` scenario covers an object with unchanged values.

The `codec-errors` preset changes only the last field, `v31`. Decoding receives
the number `31` where a string is required. Encoding receives the string `"31"`
where a number is required. Each operation converts 31 fields before failing.
The timed call includes throwing and catching the error. Validation outside
the timer checks that its cause is a Schema issue with the expected field path
and message. An unrelated exception fails the benchmark.

Each preset selects two cases per Effect execution mode. Start with one mode
for quick feedback and run all three to confirm a change.

```sh
pnpm runtimeperf-compare compiler-rebuild --preset codec --family interpreted --quick
pnpm runtimeperf-compare compiler-rebuild --preset codec-errors --family jit --quick
pnpm runtimeperf-compare compiler-rebuild --preset codec
pnpm runtimeperf-compare compiler-rebuild --preset codec-errors
```

## Retained heap and first use

For a current cross-library comparison of retained heap, V8 code memory, peak
RSS and preparation CPU, run:

```sh
node packages/effect/runtimeperf/suites/compiler-rebuild/run-resources.mts \
  tmp/schema-compiler-resources.json 5 100,500
node packages/effect/runtimeperf/suites/compiler-rebuild/report-resources.mts \
  tmp/schema-compiler-resources.json
```

Each sample runs in a fresh process. The report calculates median per-schema
slopes between 100 and 500 distinct schemas, which removes fixed module and
lazy initialization costs. Fixture inputs are released before retained-memory
measurement. Preparation CPU includes adapter creation and first use; AOT also
includes loading and installing the generated module. AOT source generation is
reported separately because it runs at build time. Hot synchronous CPU is
already represented by the normal runtime measurements.

The older Effect-only probe below remains available for comparisons with its
existing archived results.

The standalone cost probe accepts a checkout root, mode, operation, shape and
schema count. Run several fresh processes per combination and alternate the
checkout order. Supported modes are `interpreted`, `jit` and `aot`; operations
are `decode`, `invalid`, `is` and `make`; shapes are `struct`, `array`, `transform`
and `default`.

```sh
node --expose-gc packages/effect/runtimeperf/suites/compiler-rebuild/costs.mts heap "$PWD" jit decode struct 500
node --expose-gc packages/effect/runtimeperf/suites/compiler-rebuild/costs.mts cold "$PWD" jit decode struct 500
```

Heap measurements exclude schema construction and module imports, and retain
both schema objects and public parser functions. They include operation setup
and first use. Forced GC removes transient parse output and issues. The AOT
generator runs in a separate process, so its retained heap is not attributed to
the runtime application.

First-use measurements include constructing a fresh schema, installing its
compiler when requested, creating a public parser and calling it. They exclude
module imports and AOT source generation. Repeated shapes can benefit from V8's
source cache, so this is not process startup latency. Treat these timing probes
as exploratory, separately from the paired throughput results.
