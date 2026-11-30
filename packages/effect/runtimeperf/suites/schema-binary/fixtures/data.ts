import * as Schema from "effect/Schema"
import protobuf, { type Message, type Type } from "protobufjs"

const streamBatchSize = 32
const repeatedRecordStreamSize = 200

const SmallRecord = Schema.Struct({
  id: Schema.Number,
  active: Schema.Boolean,
  score: Schema.Number,
  retryCount: Schema.Number,
  region: Schema.String,
  verified: Schema.Boolean
})

const LineItem = Schema.Struct({
  sku: Schema.String,
  quantity: Schema.Number,
  unitPrice: Schema.Number
})

const NestedPayload = Schema.Struct({
  orderId: Schema.String,
  customer: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    email: Schema.String
  }),
  shipping: Schema.Struct({
    street: Schema.String,
    city: Schema.String,
    postalCode: Schema.String,
    country: Schema.String
  }),
  lines: Schema.Array(LineItem),
  metadata: Schema.Struct({
    source: Schema.String,
    campaign: Schema.String,
    priority: Schema.Boolean
  })
})

const Collections = Schema.Struct({
  tags: Schema.Array(Schema.String),
  metrics: Schema.Record(Schema.String, Schema.Number),
  samples: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number, Schema.Boolean])),
  buckets: Schema.Array(Schema.Array(Schema.Number))
})

const LargeRow = Schema.Struct({
  transactionIdentifier: Schema.String,
  customerIdentifier: Schema.String,
  productDescription: Schema.String,
  fulfillmentLocation: Schema.String,
  quantityPurchased: Schema.Number,
  unitPriceInCents: Schema.Number,
  discountInBasisPoints: Schema.Number,
  requiresManualReview: Schema.Boolean
})

const LargePayload = Schema.Array(LargeRow)

const largeRows = Array.from({ length: repeatedRecordStreamSize }, (_, index) => ({
  transactionIdentifier: `transaction-${index.toString().padStart(4, "0")}`,
  customerIdentifier: `customer-${index % 37}`,
  productDescription: `Product ${index % 19} with a repeated descriptive field value`,
  fulfillmentLocation: ["London", "New York", "Singapore", "Sydney"][index % 4]!,
  quantityPurchased: index % 9 + 1,
  unitPriceInCents: 500 + index % 73 * 25,
  discountInBasisPoints: index % 5 * 125,
  requiresManualReview: index % 17 === 0
}))

// A blob two struct levels deep, like an RPC envelope.
const BlobEnvelope = Schema.Struct({
  id: Schema.String,
  tag: Schema.String,
  payload: Schema.Struct({ name: Schema.String, data: Schema.Uint8Array })
})

const blob = new Uint8Array(256 * 1024).map((_, index) => (index * 31 + 7) & 0xFF)

const metrics = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`metric-${index}`, index * 1.25]))

const protobufRoot = protobuf.parse(`
  syntax = "proto3";

  message SmallRecord {
    double id = 1;
    bool active = 2;
    double score = 3;
    double retryCount = 4;
    string region = 5;
    bool verified = 6;
  }

  message LineItem {
    string sku = 1;
    double quantity = 2;
    double unitPrice = 3;
  }

  message Customer {
    string id = 1;
    string name = 2;
    string email = 3;
  }

  message Shipping {
    string street = 1;
    string city = 2;
    string postalCode = 3;
    string country = 4;
  }

  message Metadata {
    string source = 1;
    string campaign = 2;
    bool priority = 3;
  }

  message NestedPayload {
    string orderId = 1;
    Customer customer = 2;
    Shipping shipping = 3;
    repeated LineItem lines = 4;
    Metadata metadata = 5;
  }

  message Sample {
    double first = 1;
    double second = 2;
    bool third = 3;
  }

  message Bucket {
    repeated double values = 1;
  }

  message Collections {
    repeated string tags = 1;
    map<string, double> metrics = 2;
    repeated Sample samples = 3;
    repeated Bucket buckets = 4;
  }

  message NumberMap {
    map<string, double> values = 1;
  }

  message LargeRow {
    string transactionIdentifier = 1;
    string customerIdentifier = 2;
    string productDescription = 3;
    string fulfillmentLocation = 4;
    double quantityPurchased = 5;
    double unitPriceInCents = 6;
    double discountInBasisPoints = 7;
    bool requiresManualReview = 8;
  }

  message LargePayload {
    repeated LargeRow values = 1;
  }

  message BlobPayload {
    string name = 1;
    bytes data = 2;
  }

  message BlobEnvelope {
    string id = 1;
    string tag = 2;
    BlobPayload payload = 3;
  }
`).root

interface ProtobufFixture {
  readonly type: Type
  readonly encodeInput: (value: unknown) => object
  readonly decodeOutput: (message: Message) => unknown
}

const protobufObject = <T extends object>(type: Type, message: Message): T =>
  type.toObject(message, { arrays: true, defaults: true, objects: true }) as T

const directProtobufFixture = (name: string): ProtobufFixture => {
  const type = protobufRoot.lookupType(name)
  return {
    type,
    encodeInput: (value) => value as object,
    decodeOutput: (message) => protobufObject(type, message)
  }
}

const collectionsProtobufType = protobufRoot.lookupType("Collections")
const numberMapProtobufType = protobufRoot.lookupType("NumberMap")
const largePayloadProtobufType = protobufRoot.lookupType("LargePayload")

const collectionsProtobufFixture: ProtobufFixture = {
  type: collectionsProtobufType,
  encodeInput: (value) => {
    const collections = value as (typeof Collections)["Type"]
    return {
      tags: collections.tags,
      metrics: collections.metrics,
      samples: collections.samples.map(([first, second, third]) => ({ first, second, third })),
      buckets: collections.buckets.map((values) => ({ values }))
    }
  },
  decodeOutput: (message) => {
    const collections = protobufObject<{
      readonly tags: ReadonlyArray<string>
      readonly metrics: Readonly<Record<string, number>>
      readonly samples: ReadonlyArray<{ readonly first: number; readonly second: number; readonly third: boolean }>
      readonly buckets: ReadonlyArray<{ readonly values: ReadonlyArray<number> }>
    }>(collectionsProtobufType, message)
    return {
      tags: collections.tags,
      metrics: collections.metrics,
      samples: collections.samples.map((sample) => [sample.first, sample.second, sample.third]),
      buckets: collections.buckets.map((bucket) => bucket.values)
    }
  }
}

const numberMapProtobufFixture: ProtobufFixture = {
  type: numberMapProtobufType,
  encodeInput: (value) => ({ values: value }),
  decodeOutput: (message) =>
    protobufObject<{ readonly values: Readonly<Record<string, number>> }>(numberMapProtobufType, message).values
}

const largePayloadProtobufFixture: ProtobufFixture = {
  type: largePayloadProtobufType,
  encodeInput: (value) => ({ values: value }),
  decodeOutput: (message) =>
    protobufObject<{ readonly values: ReadonlyArray<(typeof LargeRow)["Type"]> }>(largePayloadProtobufType, message)
      .values
}

const largeRowProtobufFixture = directProtobufFixture("LargeRow")

// protobufjs decodes `bytes` as a Node Buffer; view it as a plain Uint8Array.
const asUint8Array = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)

const blobEnvelopeProtobufType = protobufRoot.lookupType("BlobEnvelope")

const blobEnvelopeProtobufFixture: ProtobufFixture = {
  type: blobEnvelopeProtobufType,
  encodeInput: (value) => value as object,
  decodeOutput: (message) => {
    const envelope = protobufObject<typeof BlobEnvelope.Type>(blobEnvelopeProtobufType, message)
    return { ...envelope, payload: { ...envelope.payload, data: asUint8Array(envelope.payload.data) } }
  }
}

const cases = [
  {
    name: "small record",
    schema: SmallRecord,
    value: {
      id: 42,
      active: true,
      score: 98.5,
      retryCount: 2,
      region: "eu-west-1",
      verified: false
    },
    protobuf: directProtobufFixture("SmallRecord")
  },
  {
    name: "nested payload",
    schema: NestedPayload,
    value: {
      orderId: "order-2026-000184",
      customer: {
        id: "customer-91",
        name: "Ada Lovelace",
        email: "ada@example.com"
      },
      shipping: {
        street: "12 Analytical Engine Way",
        city: "London",
        postalCode: "SW1A 1AA",
        country: "GB"
      },
      lines: [
        { sku: "widget-blue", quantity: 2, unitPrice: 12.5 },
        { sku: "adapter-pro", quantity: 1, unitPrice: 48 },
        { sku: "cable-2m", quantity: 3, unitPrice: 8.25 }
      ],
      metadata: {
        source: "partner-api",
        campaign: "summer-2026",
        priority: true
      }
    },
    protobuf: directProtobufFixture("NestedPayload")
  },
  {
    name: "collections",
    schema: Collections,
    value: {
      tags: Array.from({ length: 24 }, (_, index) => `tag-${index}`),
      metrics: Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`metric-${index}`, index * 1.25])),
      samples: Array.from({ length: 48 }, (_, index) => [index, index / 10, index % 3 === 0] as const),
      buckets: Array.from({ length: 8 }, (_, bucket) => Array.from({ length: 16 }, (_, index) => bucket * 100 + index))
    },
    protobuf: collectionsProtobufFixture
  },
  {
    name: "index signatures / 128 keys",
    schema: Schema.Record(Schema.String, Schema.Number),
    value: metrics(128),
    protobuf: numberMapProtobufFixture
  },
  {
    name: "index signatures / 512 keys",
    schema: Schema.Record(Schema.String, Schema.Number),
    value: metrics(512),
    protobuf: numberMapProtobufFixture
  },
  {
    name: "200-row array payload",
    schema: LargePayload,
    value: largeRows,
    protobuf: largePayloadProtobufFixture
  }
] as const

// Single-value only: streams of 256 KiB frames would dominate the run.
const blobCases = [
  {
    name: "256 KiB blob / two levels deep",
    schema: BlobEnvelope,
    value: { id: "request-7", tag: "Upload", payload: { name: "blob.bin", data: blob } },
    protobuf: blobEnvelopeProtobufFixture
  }
] as const

export { blobCases, cases, LargeRow, largeRowProtobufFixture, largeRows, streamBatchSize }
export type { ProtobufFixture }
