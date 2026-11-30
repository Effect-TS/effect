import assert from "node:assert/strict"
import { cases, LargeRow, largeRowProtobufFixture, largeRows, streamBatchSize } from "./data.ts"
import { prepareStream } from "./prepare.ts"

const fixtures = [
  ...cases.map((fixture) => ({ ...fixture, values: Array.from({ length: streamBatchSize }, () => fixture.value) })),
  { schema: LargeRow, values: largeRows, protobuf: largeRowProtobufFixture }
]
const streamCase = (index: number, formatName: string) => () => {
  const fixture = fixtures[index]
  const format = prepareStream(fixture.schema, fixture.values, fixture.protobuf).formats.find((f) =>
    f.name === formatName
  )!
  return {
    run: format.decode,
    validate: (result: unknown) => assert.deepStrictEqual(result, format.expected())
  }
}

export const smallRecordBinarySingle = streamCase(0, "SchemaBinary parser / single frame")
export const smallRecordBinaryBatch = streamCase(0, "SchemaBinary parser / batch")
export const smallRecordBinaryFragmented = streamCase(0, "SchemaBinary parser / fragmented")
export const smallRecordFingerprintSingle = streamCase(0, "SchemaBinary fingerprint / single frame")
export const smallRecordFingerprintBatch = streamCase(0, "SchemaBinary fingerprint / batch")
export const smallRecordFingerprintFragmented = streamCase(0, "SchemaBinary fingerprint / fragmented")
export const smallRecordProtobufBatch = streamCase(0, "Protobuf decodeDelimited / batch")
export const smallRecordNdjsonSingle = streamCase(0, "NDJSON Channel / single frame")
export const smallRecordNdjsonBatch = streamCase(0, "NDJSON Channel / batch")
export const smallRecordNdjsonFragmented = streamCase(0, "NDJSON Channel / fragmented")
export const nestedPayloadBinarySingle = streamCase(1, "SchemaBinary parser / single frame")
export const nestedPayloadBinaryBatch = streamCase(1, "SchemaBinary parser / batch")
export const nestedPayloadBinaryFragmented = streamCase(1, "SchemaBinary parser / fragmented")
export const nestedPayloadFingerprintSingle = streamCase(1, "SchemaBinary fingerprint / single frame")
export const nestedPayloadFingerprintBatch = streamCase(1, "SchemaBinary fingerprint / batch")
export const nestedPayloadFingerprintFragmented = streamCase(1, "SchemaBinary fingerprint / fragmented")
export const nestedPayloadProtobufBatch = streamCase(1, "Protobuf decodeDelimited / batch")
export const nestedPayloadNdjsonSingle = streamCase(1, "NDJSON Channel / single frame")
export const nestedPayloadNdjsonBatch = streamCase(1, "NDJSON Channel / batch")
export const nestedPayloadNdjsonFragmented = streamCase(1, "NDJSON Channel / fragmented")
export const collectionsBinarySingle = streamCase(2, "SchemaBinary parser / single frame")
export const collectionsBinaryBatch = streamCase(2, "SchemaBinary parser / batch")
export const collectionsBinaryFragmented = streamCase(2, "SchemaBinary parser / fragmented")
export const collectionsFingerprintSingle = streamCase(2, "SchemaBinary fingerprint / single frame")
export const collectionsFingerprintBatch = streamCase(2, "SchemaBinary fingerprint / batch")
export const collectionsFingerprintFragmented = streamCase(2, "SchemaBinary fingerprint / fragmented")
export const collectionsProtobufBatch = streamCase(2, "Protobuf decodeDelimited / batch")
export const collectionsNdjsonSingle = streamCase(2, "NDJSON Channel / single frame")
export const collectionsNdjsonBatch = streamCase(2, "NDJSON Channel / batch")
export const collectionsNdjsonFragmented = streamCase(2, "NDJSON Channel / fragmented")
export const record128BinarySingle = streamCase(3, "SchemaBinary parser / single frame")
export const record128BinaryBatch = streamCase(3, "SchemaBinary parser / batch")
export const record128BinaryFragmented = streamCase(3, "SchemaBinary parser / fragmented")
export const record128FingerprintSingle = streamCase(3, "SchemaBinary fingerprint / single frame")
export const record128FingerprintBatch = streamCase(3, "SchemaBinary fingerprint / batch")
export const record128FingerprintFragmented = streamCase(3, "SchemaBinary fingerprint / fragmented")
export const record128ProtobufBatch = streamCase(3, "Protobuf decodeDelimited / batch")
export const record128NdjsonSingle = streamCase(3, "NDJSON Channel / single frame")
export const record128NdjsonBatch = streamCase(3, "NDJSON Channel / batch")
export const record128NdjsonFragmented = streamCase(3, "NDJSON Channel / fragmented")
export const record512BinarySingle = streamCase(4, "SchemaBinary parser / single frame")
export const record512BinaryBatch = streamCase(4, "SchemaBinary parser / batch")
export const record512BinaryFragmented = streamCase(4, "SchemaBinary parser / fragmented")
export const record512FingerprintSingle = streamCase(4, "SchemaBinary fingerprint / single frame")
export const record512FingerprintBatch = streamCase(4, "SchemaBinary fingerprint / batch")
export const record512FingerprintFragmented = streamCase(4, "SchemaBinary fingerprint / fragmented")
export const record512ProtobufBatch = streamCase(4, "Protobuf decodeDelimited / batch")
export const record512NdjsonSingle = streamCase(4, "NDJSON Channel / single frame")
export const record512NdjsonBatch = streamCase(4, "NDJSON Channel / batch")
export const record512NdjsonFragmented = streamCase(4, "NDJSON Channel / fragmented")
export const rows200BinarySingle = streamCase(5, "SchemaBinary parser / single frame")
export const rows200BinaryBatch = streamCase(5, "SchemaBinary parser / batch")
export const rows200BinaryFragmented = streamCase(5, "SchemaBinary parser / fragmented")
export const rows200FingerprintSingle = streamCase(5, "SchemaBinary fingerprint / single frame")
export const rows200FingerprintBatch = streamCase(5, "SchemaBinary fingerprint / batch")
export const rows200FingerprintFragmented = streamCase(5, "SchemaBinary fingerprint / fragmented")
export const rows200ProtobufBatch = streamCase(5, "Protobuf decodeDelimited / batch")
export const rows200NdjsonSingle = streamCase(5, "NDJSON Channel / single frame")
export const rows200NdjsonBatch = streamCase(5, "NDJSON Channel / batch")
export const rows200NdjsonFragmented = streamCase(5, "NDJSON Channel / fragmented")
export const singleRows200BinarySingle = streamCase(6, "SchemaBinary parser / single frame")
export const singleRows200BinaryBatch = streamCase(6, "SchemaBinary parser / batch")
export const singleRows200BinaryFragmented = streamCase(6, "SchemaBinary parser / fragmented")
export const singleRows200FingerprintSingle = streamCase(6, "SchemaBinary fingerprint / single frame")
export const singleRows200FingerprintBatch = streamCase(6, "SchemaBinary fingerprint / batch")
export const singleRows200FingerprintFragmented = streamCase(6, "SchemaBinary fingerprint / fragmented")
export const singleRows200ProtobufBatch = streamCase(6, "Protobuf decodeDelimited / batch")
export const singleRows200NdjsonSingle = streamCase(6, "NDJSON Channel / single frame")
export const singleRows200NdjsonBatch = streamCase(6, "NDJSON Channel / batch")
export const singleRows200NdjsonFragmented = streamCase(6, "NDJSON Channel / fragmented")
