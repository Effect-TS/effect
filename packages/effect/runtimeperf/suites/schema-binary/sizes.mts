import { gzipSync, zstdCompressSync } from "node:zlib"
import { printTable } from "../../utils.mts"
import { blobCases, cases, LargeRow, largeRows, largeRowProtobufFixture, streamBatchSize } from "./fixtures/data.ts"
import { integerSizes } from "./fixtures/integers.ts"
import { prepare, prepareStream } from "./fixtures/prepare.ts"

const printRows = (rows) => printTable(Object.keys(rows[0]), rows.map(Object.values))

const sizes = (encoded: Uint8Array) => ({
  "Raw bytes": encoded.length,
  "gzip -6 bytes": gzipSync(encoded).length,
  "zstd bytes": zstdCompressSync(encoded).length
})

printRows([...cases, ...blobCases].flatMap((fixture) =>
  prepare(fixture.schema, fixture.value, fixture.protobuf).formats.map((format) => ({
    Case: fixture.name,
    Format: format.name,
    ...sizes(format.encoded)
  }))
))

const streams = [
  ...cases.map((fixture) => ({
    ...fixture,
    values: Array.from({ length: streamBatchSize }, () => fixture.value)
  })),
  { name: "200 single-row frames", schema: LargeRow, values: largeRows, protobuf: largeRowProtobufFixture }
]
printRows(streams.flatMap((fixture) =>
  prepareStream(fixture.schema, fixture.values, fixture.protobuf).sizes.map((format) => ({
    Case: fixture.name,
    Format: format.name,
    Frames: format.frames,
    "Bytes / frame": format.encoded.length / format.frames,
    ...sizes(format.encoded)
  }))
))

printRows(integerSizes())
