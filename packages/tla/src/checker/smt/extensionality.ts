import {
  CAP,
  CUP,
  FUN_SET,
  getClosing,
  INT_RANGE,
  SEQ,
  SET_MINUS,
  SUBSET,
  TLA_PREFIX,
  TRIG_EQ,
  UNION
} from "./format.ts"

export type Polarity = "Positive" | "Negative" | "Neither"

const UNRESOLVED_TRIGGER = "?trigger"

const SET_HEADS = new Set([UNION, SUBSET, CUP, CAP, SET_MINUS, INT_RANGE, FUN_SET, SEQ])

const isAllDigits = (s: string, start: number, end: number): boolean => {
  if (start >= end) return false
  for (let i = start; i < end; i++) {
    const c = s.charCodeAt(i)
    if (c < 48 || c > 57) return false
  }
  return true
}

const isSetTerm = (text: string): boolean => {
  const len = text.length
  if (len < 13) return false
  const start = text.charCodeAt(0) === 40 ? 1 : 0
  if (text.charCodeAt(start) !== 115 || !text.startsWith(TLA_PREFIX, start)) return false
  let end = start + TLA_PREFIX.length
  while (end < len) {
    const c = text.charCodeAt(end)
    if (c <= 32 || c === 40 || c === 41) break
    end++
  }
  const head = start === 0 && end === len ? text : text.slice(start, end)
  if (SET_HEADS.has(head)) return true
  const tailStart = TLA_PREFIX.length
  const ch = head.charCodeAt(tailStart)
  if (ch === 83) {
    // SetEnum__\d+, SetSt__flatnd__\d+, SetOf__\d+__flatnd__\d+
    if (head.startsWith("SetEnum__", tailStart)) {
      return isAllDigits(head, tailStart + 9, head.length)
    }
    if (head.startsWith("SetSt__flatnd__", tailStart)) {
      return isAllDigits(head, tailStart + 15, head.length)
    }
    if (head.startsWith("SetOf__", tailStart)) {
      const fIdx = head.indexOf("__flatnd__", tailStart + 7)
      return (
        fIdx !== -1 &&
        isAllDigits(head, tailStart + 7, fIdx) &&
        isAllDigits(head, fIdx + 10, head.length)
      )
    }
    return false
  }
  if (ch === 80) {
    // Product__\d+
    return head.startsWith("Product__", tailStart) && isAllDigits(head, tailStart + 9, head.length)
  }
  if (ch === 82) return head.startsWith("RecordSet", tailStart)
  if (ch === 33) return head.startsWith("!RecordSet", tailStart)
  return false
}

export const resolveTriggers = (text: string, isTriggered: boolean): string => {
  const start = text.indexOf(`(${UNRESOLVED_TRIGGER} `)
  if (start === -1) return text
  const triggeredStart = start + UNRESOLVED_TRIGGER.length + 2
  const triggeredEnd = getClosing(text, triggeredStart) + 1
  const keptEnd = getClosing(text, triggeredEnd + 1) + 1
  const chosen = isTriggered
    ? text.slice(triggeredStart, triggeredEnd)
    : text.slice(triggeredEnd + 1, keptEnd)
  return text.slice(0, start) + chosen + resolveTriggers(text.slice(keptEnd + 1), isTriggered)
}

export const getEquality = (
  left: string,
  right: string,
  polarity: Polarity | undefined,
  isNegated: boolean,
  setTrigger?: string
) => {
  const kept = isNegated ? `(distinct ${left} ${right})` : `(= ${left} ${right})`
  if (polarity === undefined || (setTrigger === undefined && !isSetTerm(left) && !isSetTerm(right))) {
    return kept
  }
  const triggered = `(${setTrigger ?? TRIG_EQ} ${left} ${right})`
  const text = isNegated ? `(not ${triggered})` : triggered
  return polarity === (isNegated ? "Positive" : "Negative")
    ? `(${UNRESOLVED_TRIGGER} ${text} ${kept})`
    : text
}
