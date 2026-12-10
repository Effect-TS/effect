import * as Option from "../../Option.ts"

export const coffeeContentType = "message/coffeepot"
export const teaContentType = "message/teapot"

const token = "[!#$%&'*+.^_`|~0-9A-Za-z-]+"
const quoted = "\"((?:[^\"\\\\\x00-\x08\x0a-\x1f\x7f]|\\\\[\x09\x20-\x7e\x80-\xff])*)\""
const qvalue = "(?:0(?:\\.[0-9]{0,3})?|1(?:\\.0{0,3})?)"

export const isToken = new RegExp(`^${token}$`)
export const isQuality = new RegExp(`^${qvalue}$`)
export const isUri = /^[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/
export const unquote = (value: string): string => value.replace(/\\(.)/gs, "$1")

export const additionParameter = new RegExp(
  `[ \\t]*;[ \\t]*(${token})(?:[ \\t]*=[ \\t]*(?:(${token})|${quoted}))?`,
  "y"
)
export const additionName = new RegExp(token, "y")

export const variantStart = new RegExp(`^\\{[ \\t]*${quoted}(?:[ \\t]+(${qvalue}))?`)
export const variantAttribute = new RegExp(
  `[ \\t]*\\{[ \\t]*(${token})(?:[ \\t]((?:[^{}"\\r\\n]|${quoted})*))?\\}`,
  "y"
)

// A comma can occur inside either a quoted parameter or an Alternates attribute.
export const list = (header: string): Option.Option<Array<string>> => {
  const members: Array<string> = []
  let start = 0
  let quoted = false
  let depth = 0
  for (let index = 0; index < header.length; index++) {
    const character = header[index]
    if (character === "\r" || character === "\n") return Option.none()
    if (quoted && character === "\\") {
      index++
      if (header[index] === "\r" || header[index] === "\n") return Option.none()
    } else if (character === "\"") {
      quoted = !quoted
    } else if (!quoted) {
      if (character === "{") depth++
      if (character === "}" && --depth < 0) return Option.none()
      if (character === "," && depth === 0) {
        members.push(header.slice(start, index).trim())
        start = index + 1
      }
    }
  }
  if (quoted || depth !== 0) return Option.none()
  members.push(header.slice(start).trim())
  return Option.some(members)
}
