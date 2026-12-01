/**
 * Returns the credentials of an `Authorization` header using `scheme`.
 *
 * RFC 9110, Section 11.1: schemes are case-insensitive and credentials follow 1*SP.
 * https://www.rfc-editor.org/rfc/rfc9110.html#section-11.1
 *
 * @internal
 */
export const getCredential = (authorization: string | undefined, scheme: string): string | undefined => {
  const schemeLength = scheme.length
  if (
    authorization === undefined ||
    authorization.length <= schemeLength ||
    authorization.charCodeAt(schemeLength) !== 32 ||
    authorization.slice(0, schemeLength).toLowerCase() !== scheme.toLowerCase()
  ) {
    return undefined
  }
  let credentialStart = schemeLength + 1
  while (authorization.charCodeAt(credentialStart) === 32) {
    credentialStart++
  }
  return credentialStart === authorization.length ? undefined : authorization.slice(credentialStart)
}
