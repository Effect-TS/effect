import type { Bound, Defn, Expr, Field, Hyp, Selector, Sequent } from "./expression.ts"
import { shiftExpr } from "./substitution.ts"

const isEqualExprList = (left: Array<Expr>, right: Array<Expr>, delta: number, depth: number): boolean => {
  const len = left.length
  if (len !== right.length) return false
  for (let i = 0; i < len; i++) {
    if (!isEqualExprShifted(left[i], right[i], delta, depth)) return false
  }
  return true
}

const isEqualOptional = (
  left: Expr | undefined,
  right: Expr | undefined,
  delta: number,
  depth: number
): boolean =>
  left !== undefined && right !== undefined
    ? isEqualExprShifted(left, right, delta, depth)
    : left === undefined && right === undefined

const isEqualFields = (left: Array<Field>, right: Array<Field>, delta: number, depth: number): boolean => {
  const leftLen = left.length
  const rightLen = right.length
  if (leftLen <= 8 && rightLen <= 8) {
    // Check if there are duplicate names only if lengths differ or on mismatch.
    if (leftLen === rightLen) {
      let sameOrder = true
      for (let i = 0; i < leftLen; i++) {
        if (left[i].name !== right[i].name) {
          sameOrder = false
          break
        }
      }
      if (sameOrder) {
        // Verify unique names only when small? Wait: duplicate names overwrite earlier ones in Map!
        let hasDup = false
        for (let i = 0; i < leftLen && !hasDup; i++) {
          const n = left[i].name
          for (let j = i + 1; j < leftLen; j++) {
            if (left[j].name === n) {
              hasDup = true
              break
            }
          }
        }
        if (!hasDup) {
          for (let i = 0; i < leftLen; i++) {
            if (!isEqualExprShifted(left[i].value, right[i].value, delta, depth)) return false
          }
          return true
        }
      }
    }
  }
  const leftMap = new Map<string, Expr>()
  for (let i = 0; i < leftLen; i++) leftMap.set(left[i].name, left[i].value)
  const rightMap = new Map<string, Expr>()
  for (let i = 0; i < rightLen; i++) rightMap.set(right[i].name, right[i].value)
  if (leftMap.size !== rightMap.size) return false
  for (const [name, value] of leftMap) {
    const other = rightMap.get(name)
    if (!other || !isEqualExprShifted(value, other, delta, depth)) return false
  }
  return true
}

const isEqualBounds = (left: Array<Bound>, right: Array<Bound>, delta: number, depth: number): boolean => {
  const len = left.length
  if (len !== right.length) return false
  for (let i = 0; i < len; i++) {
    const lb = left[i]
    const rb = right[i]
    if (lb.level !== rb.level || lb.domain.kind !== rb.domain.kind) return false
    if (
      lb.domain.kind === "Domain" &&
      (rb.domain.kind !== "Domain" ||
        !isEqualExprShifted(lb.domain.expression, rb.domain.expression, delta, depth))
    ) {
      return false
    }
  }
  return true
}

const isEqualSelectors = (
  left: Array<Selector>,
  right: Array<Selector>,
  delta: number,
  depth: number
): boolean => {
  const len = left.length
  if (len !== right.length) return false
  for (let i = 0; i < len; i++) {
    const ls = left[i]
    const rs = right[i]
    if (ls.kind !== rs.kind) return false
    switch (ls.kind) {
      case "Number":
        if (rs.kind !== "Number" || ls.value !== rs.value) return false
        break
      case "Instance":
        if (rs.kind !== "Instance" || !isEqualExprList(ls.args, rs.args, delta, depth)) {
          return false
        }
        break
      case "Label":
        if (
          rs.kind !== "Label" ||
          ls.label !== rs.label ||
          !isEqualExprList(ls.args, rs.args, delta, depth)
        ) {
          return false
        }
        break
      default:
        break
    }
  }
  return true
}

const isEqualDefnShifted = (left: Defn, right: Defn, delta: number, depth: number): boolean => {
  if ((left.kind === "Operator" || left.kind === "Bpragma") && right.kind === left.kind) {
    return isEqualExprShifted(left.body, right.body, delta, depth)
  }
  if (left.kind === "Instance" && right.kind === "Instance") {
    const leftArgs = left.instance.args
    const rightArgs = right.instance.args
    if (leftArgs.length !== rightArgs.length || left.instance.module !== right.instance.module) {
      return false
    }
    for (let i = 0; i < leftArgs.length; i++) {
      if (leftArgs[i] !== rightArgs[i]) return false
    }
    const leftSubstitutions = left.instance.substitutions.map((entry): Field => ({
      name: entry.name,
      value: entry.expression
    }))
    const rightSubstitutions = right.instance.substitutions.map((entry): Field => ({
      name: entry.name,
      value: entry.expression
    }))
    return isEqualFields(leftSubstitutions, rightSubstitutions, delta, depth + leftArgs.length)
  }
  return false
}

export const isEqualHypShifted = (
  left: Hyp,
  right: Hyp,
  deltaRight: number,
  depth = 0
): boolean => {
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case "Fresh":
      return (
        right.kind === "Fresh" &&
        left.level === right.level &&
        left.shape === right.shape &&
        isEqualOptional(left.domain, right.domain, deltaRight, depth)
      )
    case "Flex":
      return true
    case "Defn":
      return (
        right.kind === "Defn" &&
        isEqualDefnShifted(left.definition, right.definition, deltaRight, depth) &&
        left.isLocal === right.isLocal
      )
    case "Fact":
      return (
        right.kind === "Fact" &&
        isEqualExprShifted(left.expression, right.expression, deltaRight, depth)
      )
  }
}

const isEqualSequentShifted = (
  left: Sequent,
  right: Sequent,
  delta: number,
  depth: number
): boolean => {
  const lc = left.context
  const rc = right.context
  const len = lc.length
  if (len !== rc.length) return false
  for (let i = 0; i < len; i++) {
    if (!isEqualHypShifted(lc[i], rc[i], delta, depth + i)) return false
  }
  return isEqualExprShifted(left.active, right.active, delta, depth + len)
}

export const isEqualExprShifted = (
  left: Expr,
  right: Expr,
  deltaRight: number,
  depth = 0
): boolean => {
  while (left.kind === "Parens") left = left.expression
  while (right.kind === "Parens") right = right.expression
  if (deltaRight === 0 && left === right) return true
  if (
    deltaRight !== 0 &&
    right.kind === "Apply" &&
    (right.operator.kind === "Lambda" || right.operator.kind === "Apply" || right.args.length === 0)
  ) {
    return isEqualExprShifted(left, shiftExpr(deltaRight, right), 0, depth)
  }
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case "Ix": {
      const rIdx = (right as Extract<Expr, { kind: "Ix" }>).index
      return left.index === (rIdx > depth ? rIdx + deltaRight : rIdx)
    }
    case "Opaque":
      return left.name === (right as Extract<Expr, { kind: "Opaque" }>).name
    case "Internal":
      return left.builtin === (right as Extract<Expr, { kind: "Internal" }>).builtin
    case "Lambda": {
      const r = right as Extract<Expr, { kind: "Lambda" }>
      return (
        left.params.length === r.params.length &&
        isEqualExprShifted(left.body, r.body, deltaRight, depth + left.params.length)
      )
    }
    case "Apply": {
      const r = right as Extract<Expr, { kind: "Apply" }>
      return (
        left.args.length === r.args.length &&
        isEqualExprShifted(left.operator, r.operator, deltaRight, depth) &&
        isEqualExprList(left.args, r.args, deltaRight, depth)
      )
    }
    case "Sequent":
      return isEqualSequentShifted(
        left.sequent,
        (right as Extract<Expr, { kind: "Sequent" }>).sequent,
        deltaRight,
        depth
      )
    case "Bang": {
      const r = right as Extract<Expr, { kind: "Bang" }>
      return (
        isEqualExprShifted(left.expression, r.expression, deltaRight, depth) &&
        isEqualSelectors(left.selectors, r.selectors, deltaRight, depth)
      )
    }
    case "With":
      return isEqualExprShifted(
        left.expression,
        (right as Extract<Expr, { kind: "With" }>).expression,
        deltaRight,
        depth
      )
    case "Let": {
      const r = right as Extract<Expr, { kind: "Let" }>
      const len = left.definitions.length
      if (len !== r.definitions.length) return false
      for (let i = 0; i < len; i++) {
        if (!isEqualDefnShifted(left.definitions[i], r.definitions[i], deltaRight, depth + i)) {
          return false
        }
      }
      return isEqualExprShifted(left.body, r.body, deltaRight, depth + len)
    }
    case "If": {
      const r = right as Extract<Expr, { kind: "If" }>
      return (
        isEqualExprShifted(left.condition, r.condition, deltaRight, depth) &&
        isEqualExprShifted(left.consequent, r.consequent, deltaRight, depth) &&
        isEqualExprShifted(left.alternative, r.alternative, deltaRight, depth)
      )
    }
    case "List": {
      const r = right as Extract<Expr, { kind: "List" }>
      return left.bullet === r.bullet && isEqualExprList(left.items, r.items, deltaRight, depth)
    }
    case "Quant": {
      const r = right as Extract<Expr, { kind: "Quant" }>
      return (
        left.quantifier === r.quantifier &&
        isEqualBounds(left.bounds, r.bounds, deltaRight, depth) &&
        isEqualExprShifted(left.body, r.body, deltaRight, depth + left.bounds.length)
      )
    }
    case "Tquant": {
      const r = right as Extract<Expr, { kind: "Tquant" }>
      if (left.quantifier !== r.quantifier || left.names.length !== r.names.length) return false
      for (let i = 0; i < left.names.length; i++) {
        if (left.names[i] !== r.names[i]) return false
      }
      return isEqualExprShifted(left.body, r.body, deltaRight, depth + left.names.length)
    }
    case "Choose": {
      const r = right as Extract<Expr, { kind: "Choose" }>
      return (
        isEqualOptional(left.domain, r.domain, deltaRight, depth) &&
        isEqualExprShifted(left.body, r.body, deltaRight, depth + 1)
      )
    }
    case "SetSt": {
      const r = right as Extract<Expr, { kind: "SetSt" }>
      return (
        isEqualExprShifted(left.domain, r.domain, deltaRight, depth) &&
        isEqualExprShifted(left.body, r.body, deltaRight, depth + 1)
      )
    }
    case "SetOf": {
      const r = right as Extract<Expr, { kind: "SetOf" }>
      return (
        isEqualBounds(left.bounds, r.bounds, deltaRight, depth) &&
        isEqualExprShifted(left.element, r.element, deltaRight, depth + left.bounds.length)
      )
    }
    case "SetEnum":
    case "Tuple": {
      const r = right as Extract<Expr, { kind: "SetEnum" | "Tuple" }>
      return isEqualExprList(left.elements, r.elements, deltaRight, depth)
    }
    case "Arrow": {
      const r = right as Extract<Expr, { kind: "Arrow" }>
      return (
        isEqualExprShifted(left.domain, r.domain, deltaRight, depth) &&
        isEqualExprShifted(left.range, r.range, deltaRight, depth)
      )
    }
    case "Fcn": {
      const r = right as Extract<Expr, { kind: "Fcn" }>
      return (
        isEqualBounds(left.bounds, r.bounds, deltaRight, depth) &&
        isEqualExprShifted(left.body, r.body, deltaRight, depth + left.bounds.length)
      )
    }
    case "FcnApp": {
      const r = right as Extract<Expr, { kind: "FcnApp" }>
      return (
        left.args.length === r.args.length &&
        isEqualExprShifted(left.function, r.function, deltaRight, depth) &&
        isEqualExprList(left.args, r.args, deltaRight, depth)
      )
    }
    case "Product":
      return isEqualExprList(
        left.factors,
        (right as Extract<Expr, { kind: "Product" }>).factors,
        deltaRight,
        depth
      )
    case "Rect":
    case "Record":
      return isEqualFields(
        left.fields,
        (right as Extract<Expr, { kind: "Rect" | "Record" }>).fields,
        deltaRight,
        depth
      )
    case "Except": {
      const r = right as Extract<Expr, { kind: "Except" }>
      if (
        left.specs.length !== r.specs.length ||
        !isEqualExprShifted(left.function, r.function, deltaRight, depth)
      ) {
        return false
      }
      for (let i = 0; i < left.specs.length; i++) {
        const ls = left.specs[i]
        const rs = r.specs[i]
        if (ls.trail.length !== rs.trail.length) return false
        for (let j = 0; j < ls.trail.length; j++) {
          const lp = ls.trail[j]
          const rp = rs.trail[j]
          if (lp.kind !== rp.kind) return false
          if (lp.kind === "Dot") {
            if (lp.field !== (rp as Extract<typeof rp, { kind: "Dot" }>).field) return false
          } else if (
            !isEqualExprShifted(
              lp.expression,
              (rp as Extract<typeof rp, { kind: "Apply" }>).expression,
              deltaRight,
              depth
            )
          ) {
            return false
          }
        }
        if (!isEqualExprShifted(ls.value, rs.value, deltaRight, depth)) return false
      }
      return true
    }
    case "Dot": {
      const r = right as Extract<Expr, { kind: "Dot" }>
      return (
        left.field === r.field &&
        isEqualExprShifted(left.expression, r.expression, deltaRight, depth)
      )
    }
    case "Sub":
    case "Tsub": {
      const r = right as Extract<Expr, { kind: "Sub" | "Tsub" }>
      return (
        left.modal === r.modal &&
        isEqualExprShifted(left.action, r.action, deltaRight, depth) &&
        isEqualExprShifted(left.subscript, r.subscript, deltaRight, depth)
      )
    }
    case "Fair": {
      const r = right as Extract<Expr, { kind: "Fair" }>
      return (
        left.fairness === r.fairness &&
        isEqualExprShifted(left.subscript, r.subscript, deltaRight, depth) &&
        isEqualExprShifted(left.action, r.action, deltaRight, depth)
      )
    }
    // Deviation from tlapm: comparing only the first CASE arm can discharge a false obligation.
    case "Case": {
      const r = right as Extract<Expr, { kind: "Case" }>
      if (left.arms.length !== r.arms.length) return false
      for (let i = 0; i < left.arms.length; i++) {
        if (
          !isEqualExprShifted(left.arms[i].condition, r.arms[i].condition, deltaRight, depth) ||
          !isEqualExprShifted(left.arms[i].body, r.arms[i].body, deltaRight, depth)
        ) {
          return false
        }
      }
      return isEqualOptional(left.other, r.other, deltaRight, depth)
    }
    case "String":
      return left.value === (right as Extract<Expr, { kind: "String" }>).value
    case "Num": {
      const r = right as Extract<Expr, { kind: "Num" }>
      return left.integer === r.integer && left.fraction === r.fraction
    }
    case "At":
      return left.isExcept === (right as Extract<Expr, { kind: "At" }>).isExcept
  }
}

export const isEqualExpr = (left: Expr, right: Expr): boolean => isEqualExprShifted(left, right, 0, 0)
