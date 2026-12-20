import ts from "@typescript/typescript6"
import { methodBody, statements, unsupported } from "./interpreter.ts"

// Track total writes and the result for one universally chosen index.
// Both retaining and combining a late failure preserve a terminal state.
export const recordExit = (record: ts.Block, binding: ts.Expression) => {
  if (
    !ts.isCallExpression(binding) || binding.expression.getText() !== "iterateConcurrentImpl" ||
    binding.arguments.length !== 1 || !ts.isObjectLiteralExpression(binding.arguments[0])
  ) return unsupported(binding)
  const step = methodBody(binding.arguments[0].properties, "step", "state,_,exit,index")
  const [attempt] = record.statements
  if (record.statements.length !== 1 || !ts.isTryStatement(attempt) || attempt.finallyBlock) return unsupported(record)
  const failure = "exit._tag === \"Failure\""
  const lowerStep = statements({
    condition(node) {
      switch (node.getText()) {
        case failure:
          return "bad"
        case "state.out":
          return "!discard"
        default:
          return unsupported(node)
      }
    },
    operation(node) {
      switch (node.getText()) {
        case "return exit":
          return "terminal = true;"
        case "state.out[index] = exit.value":
          return `{
          writes++
          if (watched) {
            if (written) fault = true
            written = true
            result = payload
          }
        }`
        default:
          return unsupported(node)
      }
    }
  })
  // Late cause aggregation is outside the observation. Check both
  // branches before projecting it away, including the failure filter.
  const [decision] = attempt.tryBlock.statements
  if (
    attempt.tryBlock.statements.length !== 1 || !ts.isIfStatement(decision) ||
    decision.expression.getText() !== "!terminal" || !ts.isBlock(decision.thenStatement) ||
    decision.thenStatement.statements.length !== 1 ||
    decision.thenStatement.statements[0].getText() !== "terminal = step(state, item, exit, i) ?? undefined"
  ) {
    return unsupported(attempt)
  }
  const late = decision.elseStatement
  if (
    !late || !ts.isIfStatement(late) || late.expression.getText() !== failure ||
    late.elseStatement || !ts.isBlock(late.thenStatement) || late.thenStatement.statements.length !== 2 ||
    late.thenStatement.statements[0].getText() !==
      "const reasons = exit.cause.reasons.filter((reason) => reason._tag !== \"Interrupt\")" ||
    late.thenStatement.statements[1].getText() !== "if (reasons.length > 0) failCause(causeFromReasons(reasons))"
  ) {
    return unsupported(decision)
  }
  return `function record(bad: boolean, watched: boolean) {
    settled++
    if (${decision.expression.getText()}) ${lowerStep(step)}
  }`
}
