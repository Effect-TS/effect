# Binary format reference

`schemaBinaryReference.json` contains complete frames emitted by `main` at
`ddc5b589c6cb1e77b9e0ea6deaf8b9279b2d7050`. It is a frozen compatibility contract,
not a snapshot to update when an optimization changes the output.

`SchemaBinaryCompatibility.test.ts` checks exact encoding and decoding of these
reference bytes through ordinary and strict codecs, direct encoders, connection
encoders, batches, parsers, and streaming channels. It tests default and
fingerprint modes, plus connection dictionaries through the connection encoder
and parser for supported cases. Channels do not expose dictionary mode. Fragmented
input splits frame headers and payloads across reads.

The corpus in `schemaBinaryCases.ts` covers:

- Numeric representation boundaries, negative zero, non-finite numbers, arbitrary
  bigints, fixed-width integers, UTF-8 strings, symbols, literals, enums, and JSON.
- Empty and optional fields, explicit field IDs at every tag byte-width boundary, records with sorted keys,
  `__proto__`, fixed fields with additional keys, tuples and rest elements, tagged
  and untagged unions, and recursive structures.
- Packed arrays with required or optional numeric elements, numeric representation changes, array-length boundaries,
  repeated struct rows, optional-field masks, the 30-field row limit, repeated
  strings, string arrays, and record keys within rows.
- Every native declaration supported by the binary compiler, plus containers
  encoded through schema transformations, checks, and a seeded nested corpus.
- Empty, small, and 16 KiB byte arrays, including the large-payload writing path.

Existing `SchemaBinary.test.ts` tests complement this corpus with malformed-input
rejection, schema evolution, validation behavior, and error handling. A finite
corpus cannot prove compatibility for every possible schema and value. Add a
reference case before optimizing a format path that is not represented here.

## Extending the corpus

Generate new cases with the pinned reference source, never with the implementation
being optimized. Existing reference entries must remain unchanged. Do not move
the reference commit as part of a performance change.

From the repository root:

```sh
mkdir -p tmp/schema-binary-reference/main
git archive ddc5b589c6cb1e77b9e0ea6deaf8b9279b2d7050 packages/effect/src packages/effect/package.json | tar -x -C tmp/schema-binary-reference/main
mkdir -p tmp/schema-binary-reference/main/packages/effect/test/encoding/fixtures
cp packages/effect/test/encoding/fixtures/schemaBinaryCases.ts packages/effect/test/encoding/fixtures/generateSchemaBinaryReference.ts tmp/schema-binary-reference/main/packages/effect/test/encoding/fixtures/
node tmp/schema-binary-reference/main/packages/effect/test/encoding/fixtures/generateSchemaBinaryReference.ts > tmp/schema-binary-reference/reference.json
```

The generator verifies every source file and the package manifest against the pinned commit and checks
that fixture inputs satisfy their schemas. The archive command supplies the entire reference source tree;
imports resolve against that tree. Dependencies resolve from the repository's
installed `node_modules`.

Review the generated JSON against the checked-in file before copying it into
place. For additional cases, verify that every previous entry is identical. Run:

```sh
pnpm test --run packages/effect/test/encoding/SchemaBinaryCompatibility.test.ts packages/effect/test/encoding/SchemaBinary.test.ts
```

Every optimization pass must pass this check before its performance gain can be
accepted. A mismatch means investigating or rejecting the candidate, not updating
the expected bytes.
