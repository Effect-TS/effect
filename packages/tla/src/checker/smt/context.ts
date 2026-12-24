import {
  formatName,
  getTlaName,
  isPlainStrLitSymbol,
  KNOWN_TLA_NAMES,
  NATIVE_OPERATORS,
  replaceTokens,
  TLA_PREFIX
} from "./format.ts"

interface LetScope {
  depth: number
  names: Array<number>
}

const getLetNames = (tokens: Array<string>, start: number) => {
  const names: Array<number> = []
  let position = start
  let depth = 0
  do {
    const token = tokens[position]
    if (token === "(") {
      depth++
      if (depth === 2) names.push(position + 1)
    } else if (token === ")") {
      depth--
    }
    position++
  } while (depth > 0)
  return { names, end: position - 1 }
}

export interface Identifier {
  base: string
  salt: number
  name: string
}

const getSaltedName = (base: string, salt: number) => (salt === 0 ? base : `${base}_${salt}`)

export const createContext = () => {
  const salts = new Map<string, number>()
  const names = new Set<string>()
  const adjoin = (raw: string): Identifier => {
    const base = formatName(raw)
    let salt = (salts.get(base) ?? -1) + 1
    let name = getSaltedName(base, salt)
    while (names.has(name)) {
      salt++
      name = getSaltedName(base, salt)
    }
    return { base, salt, name }
  }
  const enter = (identifier: Identifier) => {
    const previous = salts.get(identifier.base)
    salts.set(identifier.base, identifier.salt)
    names.add(identifier.name)
    return () => {
      names.delete(identifier.name)
      if (previous === undefined) salts.delete(identifier.base)
      else salts.set(identifier.base, previous)
    }
  }
  const adjoinPermanent = (raw: string): Identifier => {
    const base = formatName(raw)
    let salt = (salts.get(base) ?? -1) + 1
    let name = salt === 0 ? base : `${base}_${salt}`
    while (names.has(name)) {
      salt++
      name = `${base}_${salt}`
    }
    salts.set(base, salt)
    names.add(name)
    return { base, salt, name }
  }
  return { names, salts, adjoin, adjoinPermanent, enter }
}

const isWhitespaceCode = (code: number) =>
  code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11

const stripSuffix = (raw: string): string => {
  const hash = raw.lastIndexOf("#")
  if (hash === -1 || hash === raw.length - 1) return raw
  for (let i = hash + 1; i < raw.length; i++) {
    const c = raw.charCodeAt(i)
    if (c < 48 || c > 57) return raw
  }
  let end = hash
  const colon = raw.lastIndexOf(":", hash - 1)
  if (colon !== -1 && colon < hash - 1) {
    let isAllWord = true
    for (let i = colon + 1; i < hash; i++) {
      const c = raw.charCodeAt(i)
      if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95)) {
        isAllWord = false
        break
      }
    }
    if (isAllWord) end = colon
  }
  return raw.slice(0, end)
}

export interface SmtPrinter {
  (line: string): string
  canUsePreResolved: (boundNames: ReadonlyArray<string>) => boolean
}

const EMPTY_DECLARED = new Map<string, Identifier>()

export const preResolveStaticFormula = (
  formula: string
): { resolved: string; boundNames: Array<string> } => {
  const printer = createPrinter(EMPTY_DECLARED)
  const resolved = printer(formula)
  const boundNames: Array<string> = []
  const seen = new Set<string>()
  const len = resolved.length
  let pos = resolved.indexOf("(forall (")
  for (const kw of ["(forall (", "(exists ("]) {
    pos = resolved.indexOf(kw)
    while (pos !== -1) {
      let i = pos + kw.length
      while (i < len) {
        while (i < len && isWhitespaceCode(resolved.charCodeAt(i))) i++
        if (i >= len || resolved.charCodeAt(i) !== 40) break
        i++
        while (i < len && isWhitespaceCode(resolved.charCodeAt(i))) i++
        const start = i
        while (i < len) {
          const ch = resolved.charCodeAt(i)
          if (isWhitespaceCode(ch) || ch === 40 || ch === 41) break
          i++
        }
        const name = resolved.slice(start, i)
        if (!seen.has(name)) {
          seen.add(name)
          boundNames.push(name)
        }
        while (i < len && resolved.charCodeAt(i) !== 41) i++
        if (i < len) i++
      }
      pos = resolved.indexOf(kw, pos + kw.length)
    }
  }
  return { resolved, boundNames }
}

export const createPrinter = (declared: Map<string, Identifier>): SmtPrinter => {
  const context = createContext()
  const names = context.names
  const salts = context.salts
  const tokTexts: Array<string> = []
  const tokStarts: Array<number> = []
  const tokEnds: Array<number> = []
  const tokReps: Array<string | undefined> = []
  const scopeDepths: Array<number> = []
  const scopeExitStarts: Array<number> = []
  const exitNames: Array<string> = []
  const exitBases: Array<string> = []
  const exitPrevSalts: Array<number | undefined> = []
  const exitStacks: Array<Array<string>> = []
  const exitBuckets: Array<number> = []
  const printed = new Map(NATIVE_OPERATORS)
  const printedFirstChar = new Uint8Array(128)
  for (const key of printed.keys()) {
    if (key.length > 0) {
      const c = key.charCodeAt(0)
      printedFirstChar[c < 127 ? c : 127]++
    }
  }
  const renameFirstChar = new Uint8Array(128)
  let hasNonSmtPrint = false
  let hasNonTlaSmtPrint = false
  let hasCustomTlaPrint = false
  const TLA_TINT_PREFIX = `${TLA_PREFIX}TInt`
  const noLetRenames = new Map<string, Array<string>>()

  const resolveNoLet = (line: string): string => {
    const len = line.length
    const renames = noLetRenames
    if (renames.size > 0) renames.clear()
    const canHitPrinted = hasNonSmtPrint || hasNonTlaSmtPrint || hasCustomTlaPrint || line.includes(TLA_TINT_PREFIX)
    let hasSmtRename = false
    scopeDepths.length = 0
    scopeExitStarts.length = 0
    exitNames.length = 0
    exitBases.length = 0
    exitPrevSalts.length = 0
    exitStacks.length = 0
    exitBuckets.length = 0

    let out = ""
    let lastEnd = 0
    let depth = 0
    let i = 0

    const bindRaw = (varStart: number, varEnd: number) => {
      const raw = line.slice(varStart, varEnd)
      const rawLen = varEnd - varStart
      if (!hasSmtRename && rawLen >= 5 && raw.startsWith("smt__")) hasSmtRename = true
      let base: string
      if (rawLen === 1) {
        const ch = raw.charCodeAt(0)
        base = (ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90) ? `smt__${raw}` : formatName(raw)
      } else {
        base = formatName(stripSuffix(raw))
      }
      let salt = (salts.get(base) ?? -1) + 1
      let name = salt === 0 ? base : `${base}_${salt}`
      while (names.has(name)) {
        salt++
        name = `${base}_${salt}`
      }
      let stack = renames.get(raw)
      if (stack === undefined) {
        stack = [name]
        renames.set(raw, stack)
      } else {
        stack.push(name)
      }
      const prevSalt = salts.get(base)
      salts.set(base, salt)
      names.add(name)
      const c0 = rawLen > 0 ? raw.charCodeAt(0) : 0
      const bucket = c0 < 127 ? c0 : 127
      renameFirstChar[bucket]++
      exitNames.push(name)
      exitBases.push(base)
      exitPrevSalts.push(prevSalt)
      exitStacks.push(stack)
      exitBuckets.push(bucket)
      if (name !== raw) {
        out += line.slice(lastEnd, varStart) + name
        lastEnd = varEnd
      }
    }

    while (i < len) {
      const c = line.charCodeAt(i)
      if (isWhitespaceCode(c)) {
        i++
        continue
      }
      if (c === 40) {
        depth++
        i++
        let j = i
        while (j < len && isWhitespaceCode(line.charCodeAt(j))) j++
        const c1 = line.charCodeAt(j)
        if (
          (c1 === 102 && line.startsWith("forall", j)) ||
          (c1 === 101 && line.startsWith("exists", j))
        ) {
          let k = j + 6
          if (k < len && (isWhitespaceCode(line.charCodeAt(k)) || line.charCodeAt(k) === 40)) {
            while (k < len && isWhitespaceCode(line.charCodeAt(k))) k++
            if (k < len && line.charCodeAt(k) === 40) {
              scopeDepths.push(depth)
              scopeExitStarts.push(exitNames.length)
              k++
              for (;;) {
                while (k < len && isWhitespaceCode(line.charCodeAt(k))) k++
                if (k >= len || line.charCodeAt(k) !== 40) break
                k++
                while (k < len && isWhitespaceCode(line.charCodeAt(k))) k++
                const varStart = k
                if (k < len && line.charCodeAt(k) === 124) {
                  const close = line.indexOf("|", k + 1)
                  k = close !== -1 ? close + 1 : k + 1
                } else {
                  while (k < len) {
                    const ch = line.charCodeAt(k)
                    if (isWhitespaceCode(ch) || ch === 40 || ch === 41 || ch === 124) break
                    k++
                  }
                }
                bindRaw(varStart, k)
                while (k < len && isWhitespaceCode(line.charCodeAt(k))) k++
                while (k < len) {
                  const ch = line.charCodeAt(k)
                  if (isWhitespaceCode(ch) || ch === 40 || ch === 41) break
                  k++
                }
                while (k < len && isWhitespaceCode(line.charCodeAt(k))) k++
                if (k < len && line.charCodeAt(k) === 41) k++
              }
              if (k < len && line.charCodeAt(k) === 41) k++
              i = k
              continue
            }
          }
        }
        continue
      }
      if (c === 41) {
        const topIdx = scopeDepths.length - 1
        if (topIdx >= 0 && scopeDepths[topIdx] === depth) {
          scopeDepths.pop()
          const exitStart = scopeExitStarts.pop() ?? 0
          for (let e = exitNames.length - 1; e >= exitStart; e--) {
            exitStacks[e].pop()
            names.delete(exitNames[e])
            renameFirstChar[exitBuckets[e]]--
            const prev = exitPrevSalts[e]
            if (prev === undefined) salts.delete(exitBases[e])
            else salts.set(exitBases[e], prev)
          }
          exitNames.length = exitStart
          exitBases.length = exitStart
          exitPrevSalts.length = exitStart
          exitStacks.length = exitStart
          exitBuckets.length = exitStart
        }
        depth--
        i++
        continue
      }
      const start = i
      if (c === 124) {
        const close = line.indexOf("|", i + 1)
        if (close !== -1) {
          i = close + 1
          if (renameFirstChar[124] > 0 || printedFirstChar[124] > 0) {
            const tok = line.slice(start, i)
            let rep: string | undefined
            if (renameFirstChar[124] > 0) {
              const st = renames.get(tok)
              if (st !== undefined && st.length > 0) rep = st[st.length - 1]
            }
            if (rep === undefined && printedFirstChar[124] > 0) rep = printed.get(tok)
            if (rep !== undefined && rep !== tok) {
              out += line.slice(lastEnd, start) + rep
              lastEnd = i
            }
          }
          continue
        }
        i++
        continue
      }
      i++
      while (i < len) {
        const ch = line.charCodeAt(i)
        if (isWhitespaceCode(ch) || ch === 40 || ch === 41 || ch === 124) break
        i++
      }
      const bucket = c < 127 ? c : 127
      const isSmtPrefixed = c === 115 &&
        i - start >= 5 &&
        line.charCodeAt(start + 1) === 109 &&
        line.charCodeAt(start + 2) === 116 &&
        line.charCodeAt(start + 3) === 95 &&
        line.charCodeAt(start + 4) === 95
      const hasRename = renameFirstChar[bucket] > 0 && (hasSmtRename || !isSmtPrefixed)
      const maybePrinted = canHitPrinted &&
        printedFirstChar[bucket] > 0 &&
        (hasNonSmtPrint ||
          hasNonTlaSmtPrint ||
          (hasCustomTlaPrint
            ? isSmtPrefixed && i - start > 12 && line.startsWith(TLA_PREFIX, start)
            : isSmtPrefixed &&
              i - start > 16 &&
              line.charCodeAt(start + 12) === 84 &&
              line.charCodeAt(start + 13) === 73 &&
              line.startsWith(TLA_TINT_PREFIX, start)))
      if (hasRename || maybePrinted) {
        const tok = line.slice(start, i)
        let rep: string | undefined
        let bound = false
        if (hasRename) {
          const st = renames.get(tok)
          if (st !== undefined && st.length > 0) {
            rep = st[st.length - 1]
            bound = true
          }
        }
        if (!bound && maybePrinted) rep = printed.get(tok)
        if (rep !== undefined && rep !== tok) {
          out += line.slice(lastEnd, start) + rep
          lastEnd = i
        }
      }
    }
    if (exitNames.length > 0) {
      for (let e = exitNames.length - 1; e >= 0; e--) {
        exitStacks[e].pop()
        names.delete(exitNames[e])
        renameFirstChar[exitBuckets[e]]--
        const prev = exitPrevSalts[e]
        if (prev === undefined) salts.delete(exitBases[e])
        else salts.set(exitBases[e], prev)
      }
    }
    return lastEnd === 0 ? line : out + line.slice(lastEnd)
  }

  const resolve = (line: string) => {
    if (line.charCodeAt(1) === 100 && line.startsWith("(declare-fun ")) {
      let end = 13
      const len = line.length
      while (end < len && !isWhitespaceCode(line.charCodeAt(end))) end++
      if (end > 13) {
        const declaration = line.slice(13, end)
        if (
          declaration.charCodeAt(5) === 84 &&
          (KNOWN_TLA_NAMES.has(declaration) || isPlainStrLitSymbol(declaration)) &&
          !names.has(declaration) &&
          !salts.has(declaration)
        ) {
          salts.set(declaration, 0)
          names.add(declaration)
          return line
        }
        const name = declaration.charCodeAt(5) === 84 ? getTlaName(declaration) : undefined
        const identifier = name === undefined ? declared.get(declaration) : context.adjoin(`TLA__${name}`)
        if (identifier === undefined) {
          names.add(declaration)
          return line
        }
        salts.set(identifier.base, identifier.salt)
        names.add(identifier.name)
        if (identifier.name === declaration) return line
        printed.set(declaration, identifier.name)
        if (declaration.length > 0) {
          const c0 = declaration.charCodeAt(0)
          printedFirstChar[c0 < 127 ? c0 : 127]++
        }
        if (!declaration.startsWith("smt__")) hasNonSmtPrint = true
        else if (!declaration.startsWith(TLA_PREFIX)) hasNonTlaSmtPrint = true
        else hasCustomTlaPrint = true
        return `(declare-fun ${identifier.name}${line.slice(end)}`
      }
    }
    if (!line.includes("(let")) {
      if (!line.includes("(forall") && !line.includes("(exists")) {
        if (!hasNonSmtPrint) {
          if (!hasNonTlaSmtPrint) {
            if (!hasCustomTlaPrint) {
              return line.includes(TLA_TINT_PREFIX)
                ? replaceTokens(line, printed, TLA_TINT_PREFIX)
                : line
            }
            return replaceTokens(line, printed, TLA_PREFIX)
          }
          return replaceTokens(line, printed, "smt__")
        }
        return replaceTokens(line, printed)
      }
      return resolveNoLet(line)
    }
    tokTexts.length = 0
    tokStarts.length = 0
    tokEnds.length = 0
    const len = line.length
    let i = 0
    while (i < len) {
      const c = line.charCodeAt(i)
      if (isWhitespaceCode(c)) {
        i++
        continue
      }
      if (c === 40) {
        tokTexts.push("(")
        tokStarts.push(i)
        tokEnds.push(++i)
        continue
      }
      if (c === 41) {
        tokTexts.push(")")
        tokStarts.push(i)
        tokEnds.push(++i)
        continue
      }
      if (c === 124) {
        const start = i
        const close = line.indexOf("|", i + 1)
        if (close !== -1) {
          i = close + 1
          tokTexts.push(line.slice(start, i))
          tokStarts.push(start)
          tokEnds.push(i)
          continue
        }
        i++
        continue
      }
      const start = i++
      while (i < len) {
        const ch = line.charCodeAt(i)
        if (isWhitespaceCode(ch) || ch === 40 || ch === 41 || ch === 124) break
        i++
      }
      tokTexts.push(line.slice(start, i))
      tokStarts.push(start)
      tokEnds.push(i)
    }

    const tokCount = tokTexts.length
    tokReps.length = tokCount
    for (let idx = 0; idx < tokCount; idx++) tokReps[idx] = undefined
    let repCount = 0
    const renames = new Map<string, Array<string>>()
    scopeDepths.length = 0
    scopeExitStarts.length = 0
    exitNames.length = 0
    exitBases.length = 0
    exitPrevSalts.length = 0
    exitStacks.length = 0
    let lets: Map<number, LetScope> | undefined

    const bindName = (index: number) => {
      const raw = tokTexts[index]
      const identifier = context.adjoin(stripSuffix(raw))
      let stack = renames.get(raw)
      if (stack === undefined) {
        stack = [identifier.name]
        renames.set(raw, stack)
      } else {
        stack.push(identifier.name)
      }
      const prevSalt = salts.get(identifier.base)
      salts.set(identifier.base, identifier.salt)
      names.add(identifier.name)
      exitNames.push(identifier.name)
      exitBases.push(identifier.base)
      exitPrevSalts.push(prevSalt)
      exitStacks.push(stack)
      tokReps[index] = identifier.name
      repCount++
    }

    let position = 0
    let depth = 0
    while (position < tokCount) {
      const token = tokTexts[position]
      if (token === "(") {
        const nextTok = tokTexts[position + 1]
        if (nextTok === "let") {
          const found = getLetNames(tokTexts, position + 2)
          if (lets === undefined) lets = new Map()
          lets.set(found.end, { depth: depth + 1, names: found.names })
        } else if (
          (nextTok === "forall" || nextTok === "exists") &&
          tokTexts[position + 2] === "("
        ) {
          depth++
          scopeDepths.push(depth)
          scopeExitStarts.push(exitNames.length)
          position += 3
          while (tokTexts[position] === "(") {
            bindName(position + 1)
            position += 4
          }
          position++
          continue
        }
        depth++
      } else if (token === ")") {
        const topIdx = scopeDepths.length - 1
        if (topIdx >= 0 && scopeDepths[topIdx] === depth) {
          scopeDepths.pop()
          const exitStart = scopeExitStarts.pop() ?? 0
          for (let e = exitNames.length - 1; e >= exitStart; e--) {
            exitStacks[e].pop()
            names.delete(exitNames[e])
            const prev = exitPrevSalts[e]
            if (prev === undefined) salts.delete(exitBases[e])
            else salts.set(exitBases[e], prev)
          }
          exitNames.length = exitStart
          exitBases.length = exitStart
          exitPrevSalts.length = exitStart
          exitStacks.length = exitStart
        }
        depth--
      } else if (renames.size > 0) {
        const renameStack = renames.get(token)
        if (renameStack !== undefined && renameStack.length > 0) {
          tokReps[position] = renameStack[renameStack.length - 1]
          repCount++
        }
      }
      if (lets !== undefined) {
        const letScope = lets.get(position)
        if (letScope !== undefined) {
          scopeDepths.push(letScope.depth)
          scopeExitStarts.push(exitNames.length)
          for (let idx = letScope.names.length - 1; idx >= 0; idx--) {
            bindName(letScope.names[idx])
          }
        }
      }
      position++
    }
    if (repCount === 0) {
      if (!hasNonSmtPrint && !line.includes("smt__")) return line
      return replaceTokens(line, printed)
    }
    let out = ""
    let lastEnd = 0
    for (let idx = 0; idx < tokCount; idx++) {
      const rep = tokReps[idx] ?? printed.get(tokTexts[idx])
      if (rep !== undefined) {
        out += line.slice(lastEnd, tokStarts[idx]) + rep
        lastEnd = tokEnds[idx]
      }
    }
    return out + line.slice(lastEnd)
  }

  const canUsePreResolved = (boundNames: ReadonlyArray<string>): boolean => {
    if (hasNonSmtPrint || hasNonTlaSmtPrint || hasCustomTlaPrint) return false
    for (let i = 0; i < boundNames.length; i++) {
      if (names.has(boundNames[i]) || salts.has(boundNames[i])) return false
    }
    return true
  }

  return Object.assign(resolve, { canUsePreResolved })
}
