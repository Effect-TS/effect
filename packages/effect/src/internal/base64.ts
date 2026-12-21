/** @internal */
export interface NativeDecodeOptions {
  readonly alphabet: "base64url"
}

/**
 * Decodes `str` with native `Uint8Array.fromBase64`, falling back to `Buffer`.
 *
 * Returns `undefined` when native decoding is unavailable or skipped for a
 * short input, and `null` when native decoding rejected the input. In both
 * cases the caller's JS path produces the module's own result or error.
 *
 * Native decoding also skips ASCII whitespace and accepts missing padding, so
 * callers validate the length and padding first and pass the byte length a
 * valid input decodes to. Skipped whitespace always yields fewer bytes, so a
 * result of any other length counts as rejected.
 *
 * @internal
 */
export const decodeNative = (
  str: string,
  decodedLength: number,
  options: NativeDecodeOptions | undefined
): Uint8Array | null | undefined => {
  // Native calls cost about 1 µs on V8, while the JS path stays well below that
  // until the output outgrows V8's 64-byte on-heap typed arrays.
  if (str.length < 128) return undefined
  const NativeUint8Array = Uint8Array as {
    readonly fromBase64?: (string: string, options?: NativeDecodeOptions) => Uint8Array
  }
  if (typeof NativeUint8Array.fromBase64 !== "function") {
    const Buffer = getBuffer()
    if (Buffer === undefined) return undefined
    const encoding = options?.alphabet ?? "base64"
    const bytes = new Uint8Array(decodedLength)
    const buffer = Buffer.from(bytes.buffer)
    // `Buffer` is permissive (skips invalid chars, mixes alphabets, truncates
    // code units), so accept only input that round-trips identically.
    const canonical = options !== undefined && str.endsWith("=") ? str.slice(0, str.indexOf("=")) : str
    return buffer.write(str, encoding) === decodedLength && buffer.toString(encoding) === canonical ? bytes : null
  }
  try {
    const bytes = NativeUint8Array.fromBase64(str, options)
    return bytes.length === decodedLength ? bytes : null
  } catch {
    return null
  }
}

interface BufferLike {
  write(string: string, encoding: string): number
  toString(encoding: string): string
}

interface BufferConstructorLike {
  from(buffer: ArrayBufferLike, byteOffset?: number, length?: number): BufferLike
}

// A call, unlike the property read it wraps, can be annotated as pure, so
// bundles that never encode with `Buffer` drop these lookups.
const typedArrayGetter = <A>(name: string) =>
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), name)!.get as (this: Uint8Array) => A
const typedArrayBuffer = /* @__PURE__ */ typedArrayGetter<ArrayBufferLike>("buffer")
const typedArrayByteOffset = /* @__PURE__ */ typedArrayGetter<number>("byteOffset")
const typedArrayByteLength = /* @__PURE__ */ typedArrayGetter<number>("byteLength")

// Gate on `process.versions.node` to avoid slow browser/RN `Buffer` polyfills;
// read at call time without importing `node:buffer`.
const getBuffer = (): BufferConstructorLike | undefined => {
  const global = globalThis as {
    readonly Buffer?: BufferConstructorLike
    readonly process?: { readonly versions?: { readonly node?: unknown } }
  }
  return typeof global.process?.versions?.node === "string" && typeof global.Buffer === "function"
    ? global.Buffer
    : undefined
}

/**
 * Encodes `bytes` with `Buffer` ("base64" padded, "base64url" unpadded), or returns `undefined` if unavailable.
 *
 * @internal
 */
export const encodeBuffer = (bytes: Uint8Array, encoding: "base64" | "base64url"): string | undefined => {
  const Buffer = getBuffer()
  if (Buffer === undefined) return undefined
  const byteLength = typedArrayByteLength.call(bytes)
  if (byteLength < 32) return undefined
  return Buffer.from(typedArrayBuffer.call(bytes), typedArrayByteOffset.call(bytes), byteLength).toString(encoding)
}

/**
 * Encodes `bytes` in JavaScript with a 64-character `alphabet` and its UTF-8
 * `alphabetCodes`, appending `=` padding when `pad` is set.
 *
 * Taking the tables as parameters lets `Base64` and `Base64Url` share one
 * implementation. From 128 bytes this is about 10% slower on V8 than a
 * module-level table, but only runtimes without native `toBase64` or Node's
 * `Buffer` encode inputs that large here.
 *
 * @internal
 */
export const encodeJs = (bytes: Uint8Array, alphabet: string, alphabetCodes: Uint8Array, pad: boolean): string =>
  // Below ~128 bytes, appending to a string beats filling a byte array and
  // decoding it once. Above it, appending is several times slower.
  bytes.length < 128 ? encodeShort(bytes, alphabet, pad) : encodeLong(bytes, alphabetCodes, pad)

const encodeShort = (bytes: Uint8Array, alphabet: string, pad: boolean): string => {
  const length = bytes.length
  let result = ""
  let i: number
  for (i = 2; i < length; i += 3) {
    result += alphabet[bytes[i - 2] >> 2]
    result += alphabet[((bytes[i - 2] & 0x03) << 4) | (bytes[i - 1] >> 4)]
    result += alphabet[((bytes[i - 1] & 0x0f) << 2) | (bytes[i] >> 6)]
    result += alphabet[bytes[i] & 0x3f]
  }
  if (i === length + 1) {
    result += alphabet[bytes[i - 2] >> 2]
    result += alphabet[(bytes[i - 2] & 0x03) << 4]
    if (pad) result += "=="
  }
  if (i === length) {
    result += alphabet[bytes[i - 2] >> 2]
    result += alphabet[((bytes[i - 2] & 0x03) << 4) | (bytes[i - 1] >> 4)]
    result += alphabet[(bytes[i - 1] & 0x0f) << 2]
    if (pad) result += "="
  }
  return result
}

const encodeLong = (bytes: Uint8Array, alphabetCodes: Uint8Array, pad: boolean): string => {
  const length = bytes.length
  const rest = length % 3
  const result = new Uint8Array((length - rest) / 3 * 4 + (rest === 0 ? 0 : pad ? 4 : rest + 1))
  let i: number
  let j = 0
  for (i = 2; i < length; i += 3, j += 4) {
    result[j] = alphabetCodes[bytes[i - 2] >> 2]
    result[j + 1] = alphabetCodes[((bytes[i - 2] & 0x03) << 4) | (bytes[i - 1] >> 4)]
    result[j + 2] = alphabetCodes[((bytes[i - 1] & 0x0f) << 2) | (bytes[i] >> 6)]
    result[j + 3] = alphabetCodes[bytes[i] & 0x3f]
  }
  if (i === length + 1) {
    result[j] = alphabetCodes[bytes[i - 2] >> 2]
    result[j + 1] = alphabetCodes[(bytes[i - 2] & 0x03) << 4]
    if (pad) {
      result[j + 2] = paddingCode
      result[j + 3] = paddingCode
    }
  }
  if (i === length) {
    result[j] = alphabetCodes[bytes[i - 2] >> 2]
    result[j + 1] = alphabetCodes[((bytes[i - 2] & 0x03) << 4) | (bytes[i - 1] >> 4)]
    result[j + 2] = alphabetCodes[(bytes[i - 1] & 0x0f) << 2]
    if (pad) result[j + 3] = paddingCode
  }
  return decoder.decode(result)
}

const paddingCode = 61 // "="
const decoder = new TextDecoder()

/** @internal */
export const stripCrlf = (str: string): string =>
  str.indexOf("\n") === -1 && str.indexOf("\r") === -1 ? str : str.replace(/[\n\r]/g, "")
