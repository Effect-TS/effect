import { type Doc, format, renderDoc, text } from "../obligations/format.ts"

type Sexp = string | Array<Sexp>

const parseSexp = (command: string): Sexp => {
  const tokens = command.match(/\|[^|]*\||[()]|[^\s()|]+/g) ?? []
  const stack: Array<Array<Sexp>> = [[]]
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === "(") {
      stack.push([])
      continue
    }
    if (token === ")") {
      const done = stack.pop() ?? []
      stack.at(-1)?.push(done)
      continue
    }
    stack.at(-1)?.push(token)
  }
  return stack[0][0]
}

const printFlat = (sexp: Sexp): string => typeof sexp === "string" ? sexp : `(${sexp.map(printFlat).join(" ")})`
const printSexpr = (...docs: Array<Doc>): Doc => [format("@[<hov2>("), docs, format("@])")]
const printBox = (doc: Doc) => format("@[<hov0>%a@]", doc)
const printSpaced = (docs: Array<Doc>) => docs.flatMap((doc, index) => (index === 0 ? [doc] : [format("@ "), doc]))

const getList = (sexp: Sexp | undefined) => (Array.isArray(sexp) ? sexp : [])
const printAttributes = (attributes: Array<Sexp>): Array<Doc> =>
  attributes.flatMap((attribute, index) => {
    if (index % 2 === 1) return []
    const value = attributes[index + 1] ?? ""
    return attribute === ":pattern"
      ? [[text(":pattern "), printSexpr(printSpaced(getList(value).map(printTerm)))]]
      : [text(`${printFlat(attribute)} ${printFlat(value)}`)]
  })

const printTerm = (sexp: Sexp): Doc => printBox(printExpression(sexp))
const printExpression = (sexp: Sexp): Doc => {
  if (typeof sexp === "string") return text(sexp)
  const head = printFlat(sexp[0])
  const args = sexp.slice(1)
  if (head === "forall" || head === "exists") {
    return printSexpr(
      text(head),
      format("@ "),
      printSexpr(printSpaced(getList(args[0]).map((binding) => text(printFlat(binding))))),
      format("@ "),
      printTerm(args[1])
    )
  }
  if (head === "let") {
    return printSexpr(
      text("let "),
      printSexpr(
        printSpaced(
          getList(args[0]).map((binding) => {
            const parts = getList(binding)
            return [text(`(${printFlat(parts[0])} `), printExpression(parts[1]), text(")")]
          })
        )
      ),
      format("@ "),
      printTerm(args[1])
    )
  }
  if (head === "!") {
    return printSexpr(
      text("!"),
      format("@ "),
      printTerm(args[0]),
      format("@ "),
      printSpaced(printAttributes(args.slice(1)))
    )
  }
  return printSexpr(text(head), format("@ "), printSpaced(args.map(printTerm)))
}
export const layOutCommand = (command: string) => {
  const sexp = getList(parseSexp(command))
  const head = sexp[0]
  if (head === "declare-fun") {
    return renderDoc(
      printSexpr(
        text(`declare-fun ${printFlat(sexp[1])} (`),
        printSpaced(getList(sexp[2]).map((sort) => text(printFlat(sort)))),
        text(`) ${printFlat(sexp[3])}`)
      )
    )
  }
  if (head === "assert") {
    return renderDoc(printSexpr(text("assert"), format("@ "), printTerm(sexp[1])))
  }
  return command
}
