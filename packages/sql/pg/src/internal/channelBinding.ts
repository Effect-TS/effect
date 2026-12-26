import { Buffer } from "node:buffer"
import { createHash } from "node:crypto"
import type { TLSSocket } from "node:tls"

// DER object identifiers, in hex, to the digest `tls-server-end-point` uses for
// them. RFC 5929 replaces MD5 and SHA-1 with SHA-256.
const digests: Record<string, string | undefined> = {
  // RSA PKCS#1 v1.5
  "2a864886f70d010104": "sha256",
  "2a864886f70d010105": "sha256",
  "2a864886f70d01010b": "sha256",
  "2a864886f70d01010c": "sha384",
  "2a864886f70d01010d": "sha512",
  "2a864886f70d01010e": "sha224",
  // ECDSA
  "2a8648ce3d0401": "sha256",
  "2a8648ce3d040301": "sha224",
  "2a8648ce3d040302": "sha256",
  "2a8648ce3d040303": "sha384",
  "2a8648ce3d040304": "sha512",
  // Plain hashes, named by RSA-PSS parameters
  "2b0e03021a": "sha256",
  "608648016503040201": "sha256",
  "608648016503040202": "sha384",
  "608648016503040203": "sha512",
  "608648016503040204": "sha224"
}

const rsaPss = "2a864886f70d01010a"

// Bounds of the contents of the DER element at `offset`. Certificates come from
// a completed handshake, so OpenSSL has already checked their structure.
const element = (der: Buffer, offset: number): { readonly start: number; readonly end: number } => {
  let start = offset + 2
  let length = der[offset + 1]
  if (length > 0x7f) {
    const size = length & 0x7f
    length = der.readUIntBE(start, size)
    start += size
  }
  return { start, end: start + length }
}

const signatureDigest = (certificate: Buffer): string | undefined => {
  const tbsCertificate = element(certificate, element(certificate, 0).start)
  const algorithm = element(certificate, tbsCertificate.end)
  const oid = element(certificate, algorithm.start)
  const name = certificate.toString("hex", oid.start, oid.end)
  if (name !== rsaPss) return digests[name]
  const parameters = element(certificate, oid.end)
  // The hash is the optional [0] parameter and defaults to SHA-1
  if (parameters.start === parameters.end || certificate[parameters.start] !== 0xa0) return "sha256"
  const hash = element(certificate, element(certificate, element(certificate, parameters.start).start).start)
  return digests[certificate.toString("hex", hash.start, hash.end)]
}

/**
 * The RFC 5929 `tls-server-end-point` data for the server's certificate, or
 * `undefined` when its signature algorithm has no single digest (Ed25519).
 */
export const tlsServerEndPoint = (socket: TLSSocket): Uint8Array | undefined => {
  const raw: Uint8Array | undefined = socket.getPeerCertificate()?.raw
  if (raw === undefined) return undefined
  // Deno returns a plain Uint8Array
  const certificate = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  const digest = signatureDigest(certificate)
  return digest === undefined ? undefined : createHash(digest).update(certificate).digest()
}
