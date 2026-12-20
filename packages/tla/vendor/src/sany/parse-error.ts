import { createSanyLexer, escapeLexeme, getKind, type SanyToken } from "./lexer";
import { SANY_OPERATOR_SYNONYMS } from "../tlc/jar-data";

type Predicate = (state: ParserState) => boolean;

interface AnalyzedUnit {
  analysis?: Analysis;
}

interface TokensUnit extends AnalyzedUnit {
  type: "tokens";
  kinds: Set<number>;
}

interface CallUnit extends AnalyzedUnit {
  type: "call";
  name: string;
}

interface SequenceUnit extends AnalyzedUnit {
  type: "sequence";
  units: Unit[];
}

interface ChoiceUnit extends AnalyzedUnit {
  type: "choice";
  alternatives: SequenceUnit[];
}

interface RepeatUnit extends AnalyzedUnit {
  type: "zeroOrMore" | "oneOrMore" | "optional";
  body: SequenceUnit;
}

interface ActionUnit extends AnalyzedUnit {
  type: "action";
  run: (state: ParserState) => string | undefined;
}

interface LookaheadUnit extends AnalyzedUnit {
  type: "lookahead";
  amount: number;
  expansion: SequenceUnit | undefined;
  semantic: Predicate | undefined;
}

type Unit =
  | TokensUnit
  | CallUnit
  | SequenceUnit
  | ChoiceUnit
  | RepeatUnit
  | ActionUnit
  | LookaheadUnit;

type Part = Unit | string;

interface SyntaxNode {
  kind: string;
  heirs: SyntaxNode[];
  first: SanyToken;
  last: SanyToken;
}

interface Frame {
  heirs: SyntaxNode[];
  node: SyntaxNode | undefined;
}

interface Production {
  message: string | undefined;
  body: SequenceUnit;
  exit: ((frame: Frame, state: ParserState) => string | void) | undefined;
}

interface Operator {
  name: string;
  low: number;
  high: number;
  isLeftAssociative: boolean;
  fix: "prefix" | "postfix" | "infix" | "nfix";
}

interface StackElement {
  node: SyntaxNode;
  operator: Operator | undefined;
}

interface Analysis {
  first: Set<number>;
  isNullable: boolean;
  hasSemanticStart: boolean;
}

interface LookaheadCall {
  generation: number;
  first: SanyToken;
  amount: number;
}

interface StackMessage {
  name: string;
  token: SanyToken;
}

interface Junction {
  kind: number;
  column: number;
}

interface LookaheadOptions {
  amount?: number;
  expansion?: Part[];
  semantic?: Predicate;
}

interface ParserState {
  readToken: () => SanyToken;
  lexicalError: string | undefined;
  token: SanyToken;
  generation: number;
  failedSwitchGeneration: number;
  scanPosition: SanyToken;
  lastPosition: SanyToken;
  remaining: number;
  isLookingAhead: boolean;
  isRescanning: boolean;
  farthestRescan: number;
  calls: Map<SequenceUnit, LookaheadCall[]>;
  expecting: string;
  messages: StackMessage[];
  pushedErrors: string[];
  moduleName: string | undefined;
  junctions: Junction[];
  frames: Frame[];
  operatorStacks: StackElement[][];
  lastOperator: Operator | undefined;
  proofLevels: number[];
  isTerminalProof: boolean;
  fairnessHook: SyntaxNode | undefined;
  isFairnessParenthesized: boolean[];
  report: string | undefined;
}

type ScanResult = "matched" | "failed" | "done";

const UNBOUNDED_AMOUNT = 2147483647;
const EOF = getKind("EOF");
const IDENTIFIER = getKind("IDENTIFIER");
const DEFBREAK = getKind("DEFBREAK");

const getKindRange = (first: string, last: string) =>
  Array.from(
    { length: getKind(last) - getKind(first) + 1 },
    (_element, offset) => getKind(first) + offset,
  );

const OPERATOR_KINDS = new Set(getKindRange("op_57", "op_119"));
const INFIX_KINDS = new Set(getKindRange("op_1", "op_119"));
const POSTFIX_KINDS = new Set(getKindRange("op_57", "op_70"));
const FIELD_NAME_KINDS = new Set([
  ...getKindRange("ACTION", "EXCEPT"),
  getKind("EXTENDS"),
  ...getKindRange("IF", "SF"),
  getKind("STATE"),
  ...getKindRange("THEN", "WITH"),
  getKind("US"),
  ...getKindRange("op_112", "op_116"),
]);

const createOperators = (
  fix: Operator["fix"],
  low: number,
  high: number,
  isLeftAssociative: boolean,
  ...names: string[]
) => names.map((name): [string, Operator] => [name, { name, low, high, isLeftAssociative, fix }]);

const CANONICAL_OPERATORS = new Map([
  ...createOperators("postfix", 160, 160, true, "["),
  ...createOperators("postfix", 150, 150, false, "'", "^+", "^*", "^#"),
  ...createOperators("prefix", 120, 120, false, "-."),
  ...createOperators("prefix", 80, 80, false, "SUBSET", "UNION"),
  ...createOperators("prefix", 90, 90, false, "DOMAIN"),
  ...createOperators("prefix", 40, 150, false, "[]", "<>", "ENABLED", "UNCHANGED"),
  ...createOperators("prefix", 40, 40, true, "\\lnot"),
  ...createOperators("nfix", 100, 130, true, "\\times"),
  ...createOperators("infix", 140, 140, false, "^", "^^"),
  ...createOperators("infix", 130, 130, false, "/", "//", "\\oslash", "\\div"),
  ...createOperators(
    "infix",
    130,
    130,
    true,
    "*",
    "&&",
    "&",
    "**",
    "\\odot",
    "\\otimes",
    "\\star",
    "\\o",
    "\\bigcirc",
    "\\bullet",
  ),
  ...createOperators("infix", 110, 110, true, "-", "--", "\\ominus"),
  ...createOperators("infix", 100, 110, true, "|", "||", "%%"),
  ...createOperators("infix", 100, 110, false, "%"),
  ...createOperators("infix", 100, 100, true, "+", "++", "\\oplus"),
  ...createOperators("infix", 90, 140, false, "\\wr"),
  ...createOperators(
    "infix",
    90,
    130,
    true,
    "$$",
    "$",
    "??",
    "##",
    "\\uplus",
    "\\sqcap",
    "\\sqcup",
  ),
  ...createOperators("infix", 90, 130, false, "!!"),
  ...createOperators("infix", 90, 90, false, "...", ".."),
  ...createOperators("infix", 80, 80, true, "\\intersect", "\\union"),
  ...createOperators("infix", 80, 80, false, "\\"),
  ...createOperators("infix", 70, 70, false, "<:", ":>"),
  ...createOperators("infix", 60, 60, true, "@@"),
  ...createOperators("infix", 50, 140, true, "\\cdot"),
  ...createOperators(
    "infix",
    50,
    50,
    false,
    "=",
    "/=",
    "<",
    ">",
    "\\in",
    "\\notin",
    "\\leq",
    "\\geq",
    "\\subseteq",
    "\\subset",
    "\\supseteq",
    "\\supset",
    "\\sqsubseteq",
    "\\sqsubset",
    "\\sqsupseteq",
    "\\sqsupset",
    "\\prec",
    "\\preceq",
    "\\succ",
    "\\succeq",
    "\\sim",
    "\\simeq",
    "\\approx",
    "\\cong",
    "\\asymp",
    "\\doteq",
    "\\propto",
    "\\ll",
    "\\gg",
    "|-",
    "|=",
    "-|",
    "=|",
    ":=",
    "::=",
  ),
  ...createOperators("infix", 30, 30, true, "\\land", "\\lor"),
  ...createOperators("infix", 20, 20, false, "~>", "\\equiv", "-+->"),
  ...createOperators("infix", 10, 10, false, "=>"),
]);

const OPERATORS = new Map([
  ...CANONICAL_OPERATORS,
  ...SANY_OPERATOR_SYNONYMS.flatMap((synonyms) =>
    synonyms
      .slice(1)
      .map((synonym): [string, Operator | undefined] => [
        synonym,
        CANONICAL_OPERATORS.get(synonyms[0]),
      ]),
  ),
]);
const FCN_OPERATOR = OPERATORS.get("[");
const VOID_OPERATOR: Operator = {
  name: "$$_void",
  low: 0,
  high: 0,
  isLeftAssociative: false,
  fix: "infix",
};

const tokens = (kinds: Iterable<number>): TokensUnit => ({ type: "tokens", kinds: new Set(kinds) });
const toUnit = (part: Part): Unit => {
  if (typeof part !== "string") return part;
  return part.startsWith("<") ? tokens([getKind(part.slice(1, -1))]) : { type: "call", name: part };
};
const sequence = (...parts: Part[]): SequenceUnit => ({
  type: "sequence",
  units: parts.map(toUnit),
});
const choice = (...alternatives: Part[]): ChoiceUnit => ({
  type: "choice",
  alternatives: alternatives.map((alternative) =>
    typeof alternative !== "string" && alternative.type === "sequence"
      ? alternative
      : sequence(alternative),
  ),
});
const repeat =
  (type: RepeatUnit["type"]) =>
  (...parts: Part[]): RepeatUnit => ({ type, body: sequence(...parts) });
const zeroOrMore = repeat("zeroOrMore");
const oneOrMore = repeat("oneOrMore");
const optional = repeat("optional");
const action = (run: (state: ParserState) => string | undefined | void): ActionUnit => ({
  type: "action",
  run: (state) => run(state) ?? undefined,
});
const expect = (expecting: string) =>
  action((state) => {
    state.expecting = expecting;
  });
const lookahead = (options: LookaheadOptions): LookaheadUnit => ({
  type: "lookahead",
  amount: options.amount ?? (options.expansion ? UNBOUNDED_AMOUNT : 0),
  expansion: options.expansion && sequence(...options.expansion),
  semantic: options.semantic,
});

const getNext = (state: ParserState, token: SanyToken) => {
  if (token.next === undefined) token.next = state.readToken();
  return token.next;
};

const getToken = (state: ParserState, index: number) => {
  let token = state.isLookingAhead ? state.scanPosition : state.token;
  for (let count = 0; count < index; count++) token = getNext(state, token);
  return token;
};

const isNextKind = (...names: string[]) => {
  const kinds = names.map(getKind);
  return (state: ParserState) => kinds.includes(getToken(state, 1).kind);
};

const isAboveCurrent = (state: ParserState, column = getToken(state, 1).beginColumn) => {
  const junction = state.junctions.at(-1);
  return junction === undefined || junction.column < column;
};

const isNewBullet = (state: ParserState) => {
  const token = getToken(state, 1);
  const junction = state.junctions.at(-1);
  return junction?.column === token.beginColumn && junction.kind === token.kind;
};

const isCaseSeparator = (state: ParserState) =>
  isNextKind("CASESEP")(state) && isAboveCurrent(state);

const setFieldName = (state: ParserState) => {
  const token = getToken(state, 1);
  if (FIELD_NAME_KINDS.has(token.kind)) token.kind = IDENTIFIER;
};

const formatLocation = (state: ParserState, first: SanyToken, last = first) =>
  `line ${first.beginLine}, col ${first.beginColumn} to line ${last.beginLine}, col ${last.beginColumn + last.image.length - 1} of module ${state.moduleName}`;

const createNode = (kind: string, heirs: SyntaxNode[]) => ({
  kind,
  heirs,
  first: heirs[0].first,
  last: heirs[heirs.length - 1].last,
});

const getHeir = (state: ParserState, offset: number) => {
  const heirs = state.frames[state.frames.length - 1].heirs;
  return heirs[heirs.length - offset];
};

const getOperatorStack = (state: ParserState) =>
  state.operatorStacks[state.operatorStacks.length - 1];

const isTighter = (left: Operator, right: Operator) => left.low > right.high;
const isLooser = (left: Operator, right: Operator) => left.high < right.low;

const getMixfix = (operator: Operator) =>
  operator.fix === "prefix" ? operator : OPERATORS.get(`${operator.name}.`);

const reducePostfix = (stack: StackElement[], top: number) => {
  const operand = stack[top - 2].node;
  const postfix = stack[top - 1];
  stack.splice(top - 2, 2, {
    node:
      postfix.operator === FCN_OPERATOR
        ? createNode("FcnAppl", [operand, ...postfix.node.heirs])
        : createNode("PostfixExpr", [operand, postfix.node]),
    operator: undefined,
  });
};

const reduceOperator = (stack: StackElement[], operator: Operator) => {
  const top = stack.length - 1;
  if (operator.fix !== "infix" && operator.fix !== "nfix") {
    stack.splice(top - 2, 2, {
      node: createNode("PrefixExpr", [stack[top - 2].node, stack[top - 1].node]),
      operator: undefined,
    });
    return;
  }
  const left = stack[top - 3].node;
  const isTimes = operator.fix === "nfix";
  stack.splice(top - 3, 3, {
    node: createNode(isTimes ? "Times" : "InfixExpr", [
      ...(isTimes && left.kind === "Times" ? left.heirs : [left]),
      stack[top - 2].node,
      stack[top - 1].node,
    ]),
    operator: undefined,
  });
};

const reduceStack = (state: ParserState): string | undefined => {
  const stack = getOperatorStack(state);
  const top = stack.length - 1;
  const right = stack[top];
  const middle = stack[top - 1];
  const left = stack[top - 2];
  if (right.operator === undefined || right.operator.fix === "prefix") return undefined;
  if (middle.operator?.fix === "postfix") {
    reducePostfix(stack, top);
    return reduceStack(state);
  }
  if (middle.operator !== undefined) {
    const mixfix = getMixfix(right.operator);
    return mixfix !== undefined && isTighter(middle.operator, mixfix)
      ? `\n  Precedence conflict between ops ${middle.operator.name} in block ${formatLocation(state, middle.node.first, middle.node.last)} and ${mixfix.name}.`
      : undefined;
  }
  if (left === undefined) return undefined;
  if (left.operator === undefined) {
    return `Expression at location ${formatLocation(state, left.node.first, left.node.last)} and expression at location ${formatLocation(state, middle.node.first, middle.node.last)} follow each other without any intervening operator.`;
  }
  if (right.operator.fix === "postfix") {
    if (isLooser(left.operator, right.operator)) return undefined;
    if (!isTighter(left.operator, right.operator)) {
      return `Precedence conflict between ops ${left.operator.name} in block ${formatLocation(state, right.node.first, right.node.last)} and ${right.operator.name}.`;
    }
    reduceOperator(stack, left.operator);
    return reduceStack(state);
  }
  const mixfix = getMixfix(left.operator);
  const operator =
    mixfix !== undefined && (top === 2 || stack[top - 3].operator !== undefined)
      ? mixfix
      : left.operator;
  if (isLooser(operator, right.operator)) return undefined;
  if (
    !isTighter(operator, right.operator) &&
    !(operator === right.operator && operator.isLeftAssociative)
  ) {
    return `\n  Precedence conflict between ops ${operator.name} in block ${formatLocation(state, left.node.first, left.node.last)} and ${right.operator.name}.`;
  }
  if (operator.fix !== "postfix") {
    reduceOperator(stack, operator);
    return reduceStack(state);
  }
  const location = formatLocation(state, left.node.first, left.node.last);
  if (left.node.first.beginLine < middle.node.first.beginLine && right.operator.name === "=") {
    return `\n  *** Hint *** You may have mistyped ==\n  Illegal combination of operators ${operator.name} in block ${location} and =.`;
  }
  return right.operator === VOID_OPERATOR
    ? `\n Error following expression at  ${location}, missing operator or separator.`
    : `\n  Illegal combination of operators ${operator.name} in block ${location} and ${right.operator.name}.`;
};

const pushOnStack = (isOperator: (node: SyntaxNode) => boolean) =>
  action((state) => {
    const stack = getOperatorStack(state);
    const node = getHeir(state, 1);
    if (!isOperator(node)) {
      stack.push({ node, operator: undefined });
      return undefined;
    }
    stack.push({ node, operator: state.lastOperator });
    return stack.length === 1 ? undefined : reduceStack(state);
  });
const PUSH_OPERAND = pushOnStack(() => false);
const PUSH_OPERATOR = pushOnStack(() => true);

const SET_LAST_OPERATOR = action((state) => {
  state.lastOperator = OPERATORS.get(state.token.image);
});

const isUnprefixedId = (node: SyntaxNode) =>
  node.kind === "GeneralId" && node.heirs[0].kind !== "IdPrefix";

// Deviation from SANY: TLAplusParser#isLabel takes A!B!lbl(x) for a label, its bug tlaplus/tlaplus#885.
const isLabel = (node: SyntaxNode) =>
  isUnprefixedId(node) ||
  (node.kind === "OpApplication" &&
    isUnprefixedId(node.heirs[0]) &&
    node.heirs[1].heirs.every((argument, index) => index % 2 === 0 || isUnprefixedId(argument)));

const rejectAtLabel = (state: ParserState, node: SyntaxNode) => {
  const isApplication = node.kind === "OpApplication";
  const parameter = isApplication
    ? node.heirs[1].heirs
        .filter((argument, index) => index % 2 === 1 && argument.kind === "GeneralId")
        .map((argument) => argument.heirs[argument.heirs.length - 1])
        .find((argumentId) => argumentId.first.image === "@")
    : undefined;
  if (parameter !== undefined) {
    return `The @ symbol has special syntactic meaning and cannot be used as a label parameter at ${formatLocation(state, parameter.first, parameter.last)}.`;
  }
  const generalId = isApplication ? node.heirs[0] : node;
  const name = generalId.heirs[generalId.heirs.length - 1];
  return name.first.image === "@"
    ? `The @ symbol has special syntactic meaning and cannot be used as a label name at ${formatLocation(state, name.first, name.last)}.`
    : undefined;
};

const rejectAtField = (state: ParserState) =>
  state.token.image === "@"
    ? `The @ symbol has special syntactic meaning and cannot be used as a record field selector at ${formatLocation(state, state.token)}.`
    : undefined;

const getMisindentedNode = (state: ParserState, node: SyntaxNode): SyntaxNode | undefined => {
  for (const child of node.heirs) {
    if (child.kind === "Junctions") continue;
    if (!isAboveCurrent(state, child.first.beginColumn)) return child;
    const misindented = getMisindentedNode(state, child);
    if (misindented !== undefined) return misindented;
  }
  return undefined;
};

const belchDef = (state: ParserState) => {
  const stops = ["EOF", "THEOREM", "PROPOSITION", "ASSUMPTION", "END_MODULE"].map(getKind);
  const isKind = (token: SanyToken, ...names: string[]) =>
    names.some((name) => token.kind === getKind(name));
  const isOperator = (token: SanyToken | undefined): token is SanyToken =>
    token !== undefined && OPERATOR_KINDS.has(token.kind);
  let previous: SanyToken | undefined = state.token;
  let current = getNext(state, previous);
  previous.next = undefined;
  let next = getNext(state, current);
  current.next = previous;
  while (!stops.includes(next.kind) && !isKind(current, "THEOREM", "PROPOSITION")) {
    if (isKind(current, "DEF")) {
      let head: SanyToken | undefined = previous;
      if (isKind(head, "RBR", "RSB")) {
        let depth = 1;
        while (head.next !== undefined) {
          head = head.next;
          if (isKind(head, "LBR", "LSB") && depth === 1) break;
          if (isKind(head, "LBR", "LSB") && depth > 1) depth--;
          if (isKind(head, "RBR", "RSB")) depth++;
        }
        if (head.next === undefined) head = undefined;
        else if (head.next.kind === IDENTIFIER) head = head.next;
      } else if (head.kind === IDENTIFIER) {
        const operator = head.next;
        if (
          isOperator(operator) &&
          !POSTFIX_KINDS.has(operator.kind) &&
          (!INFIX_KINDS.has(operator.kind) || operator.next?.kind === IDENTIFIER)
        ) {
          if (operator.next?.kind === getKind("SUBSTITUTE")) head = previous;
          else head = INFIX_KINDS.has(operator.kind) ? operator.next : operator;
        }
      } else if (isOperator(head)) head = head.next;
      if (head !== undefined && head.next?.kind !== DEFBREAK) {
        head.next = {
          kind: DEFBREAK,
          image: "Beginning of definition",
          beginLine: head.beginLine,
          beginColumn: head.beginColumn,
          next: head.next,
        };
      }
      break;
    }
    previous = current;
    current = next;
    next = getNext(state, current);
    current.next = previous;
  }
  while (previous !== undefined) {
    current.next = next;
    next = current;
    current = previous;
    previous = current.next;
  }
  current.next = next;
};

const matchFcnConst = (state: ParserState) => {
  let token = getToken(state, 1);
  if (token.kind === getKind("LAB")) {
    let depth = 1;
    let hasAt = false;
    while (depth !== 0) {
      token = getNext(state, token);
      if (token.kind === getKind("LAB")) depth++;
      if (token.kind === getKind("RAB")) depth--;
      if (token.kind === IDENTIFIER && token.image === "@") hasAt = true;
      if (token.kind === EOF) return false;
    }
    if (hasAt) return false;
    return getNext(state, token).kind === getKind("IN");
  }
  if (token.kind !== IDENTIFIER || token.image === "@") return false;
  token = getNext(state, token);
  while (token.kind === getKind("COMMA")) {
    token = getNext(state, token);
    if (token.kind !== IDENTIFIER || token.image === "@") return false;
    token = getNext(state, token);
  }
  return token.kind === getKind("IN");
};

const getStepLevel = (token: SanyToken) => {
  // Deviation from SANY: TLAplusParser#getLevel reads the level with Integer.parseInt, so a step level past 2147483647 throws NumberFormatException; tla-ts checks the level.
  if (token.image[1] === "*") return -1;
  return token.image[1] === "+" ? -2 : Number.parseInt(token.image.slice(1));
};

const getProofLevel = (state: ParserState) => state.proofLevels.at(-1) ?? -1;

const beginsProof = (state: ParserState) => {
  const token = getToken(state, 1);
  if (token.image.length < 2) return false;
  if (token.image[1] === "*") return state.proofLevels.length === 0;
  if (token.image[1] === "+") return true;
  if (
    isNextKind(
      "ProofStepLexeme",
      "BareLevelLexeme",
      "UnnumberedStepLexeme",
      "ProofStepDotLexeme",
    )(state)
  ) {
    if (state.proofLevels.length === 0) return true;
    return getProofLevel(state) >= 0 && getStepLevel(token) > getProofLevel(state);
  }
  return isNextKind("BY", "PROOF", "OBVIOUS", "OMITTED")(state);
};

const isCorrectLevel = (state: ParserState, token: SanyToken) => {
  const level = getStepLevel(token);
  const depth = state.proofLevels.length - 1;
  const outerLevel = state.proofLevels[depth - 1] ?? -1;
  const isFirstStep = state.proofLevels[depth] < 0;
  if (isFirstStep) state.proofLevels[depth] = level < 0 ? outerLevel + 1 : level;
  if (level === -1) return true;
  if (level === -2) return isFirstStep;
  return isFirstStep ? level > outerLevel : state.proofLevels[depth] === level;
};

const checkStepLevel = (problem: string) =>
  action((state) =>
    isCorrectLevel(state, state.token)
      ? undefined
      : `${formatLocation(state, state.token)}: ${problem}`,
  );

const PREFIX_OPERATOR = tokens(
  [
    "op_26",
    "op_29",
    "op_58",
    "CASESEP",
    "op_61",
    "op_112",
    "op_113",
    "op_114",
    "op_115",
    "op_116",
  ].map(getKind),
);
const NONEXP_PREFIX_OPERATOR = tokens([...PREFIX_OPERATOR.kinds, getKind("op_76")]);
const INFIX_OPERATOR = tokens(INFIX_KINDS);
const POSTFIX_OPERATOR = tokens(POSTFIX_KINDS);
const STEP_START = tokens(
  [
    "ProofStepLexeme",
    "ProofImplicitStepLexeme",
    "ProofStepDotLexeme",
    "BareLevelLexeme",
    "UnnumberedStepLexeme",
  ].map(getKind),
);

// SANY's generated parser has a separate lookahead site at each use.
const getPrefixOperators = () =>
  zeroOrMore(
    lookahead({ expansion: [choice(PREFIX_OPERATOR, "<op_77>")], semantic: isAboveCurrent }),
    choice("PrefixOp", "InfixOp"),
    PUSH_OPERATOR,
  );
const getOperand = () =>
  choice(
    sequence(
      lookahead({ expansion: ["OpenStart"], semantic: isAboveCurrent }),
      "OpenExpression",
      PUSH_OPERAND,
    ),
    sequence(lookahead({ semantic: isAboveCurrent }), "ExtendableExpr"),
  );

const getUseItem = () =>
  choice(sequence("<MODULE>", expect("identifier"), "Identifier"), "Expression");

const getAssumeProveItem = () =>
  choice(
    sequence(
      lookahead({
        semantic: (state) =>
          isNextKind("ASSUME", "BOXASSUME")(state) ||
          (getToken(state, 2).kind === getKind("COLONCOLON") &&
            [getKind("ASSUME"), getKind("BOXASSUME")].includes(getToken(state, 3).kind)),
      }),
      "AssumeProve",
    ),
    "NewSymb",
    "Expression",
  );

const getJunctionList = () => [
  "JuncItem",
  zeroOrMore(lookahead({ semantic: isNewBullet }), "JuncItem"),
];

const setFieldNameExpecting = (expecting: string) =>
  action((state) => {
    state.expecting = expecting;
    setFieldName(state);
  });

const setTerminalProof = (isTerminalProof: boolean) =>
  action((state) => {
    state.isTerminalProof = isTerminalProof;
  });

const definition = (expecting: string, ...parts: Part[]) =>
  sequence(
    ...parts.slice(0, -1),
    expect("=="),
    "<DEF>",
    action((state) => {
      belchDef(state);
      state.expecting = expecting;
    }),
    parts[parts.length - 1],
  );

const production = (
  message: string | undefined,
  parts: Part[],
  exit?: Production["exit"],
): Production => ({
  message,
  body: sequence(...parts),
  exit,
});

const PRODUCTIONS: Record<string, Production> = {
  CompilationUnit: production(undefined, [action(belchDef), optional("Prelude"), "Module"]),
  Prelude: production(undefined, [
    "<BEGIN_PRAGMA>",
    zeroOrMore(choice("<NUMBER>", "<IDENTIFIER>")),
  ]),
  Module: production("Module definition", [
    expect("---- MODULE"),
    "BeginModule",
    expect("EXTENDS clause or module body"),
    "Extends",
    expect("Module body"),
    "Body",
    expect("==== or more Module body"),
    "EndModule",
  ]),
  BeginModule: production("Begin module", [
    expect("---- MODULE (beginning of module)"),
    choice("<_BM0>", "<_BM1>", "<_BM2>"),
    setFieldNameExpecting("Identifier"),
    "Identifier",
    action((state) => {
      state.moduleName ??= state.token.image;
      state.expecting = "----";
    }),
    "<SEPARATOR>",
  ]),
  EndModule: production(undefined, ["<END_MODULE>"]),
  Extends: production("Extends", [
    optional(
      "<EXTENDS>",
      setFieldNameExpecting("Identifier"),
      "Identifier",
      expect("comma or module body"),
      zeroOrMore("<COMMA>", setFieldNameExpecting("Identifier"), "Identifier"),
    ),
  ]),
  Body: production("Module body", [
    expect("LOCAL, INSTANCE, PROOF, ASSUMPTION, THEOREM, RECURSIVE, declaration, or definition"),
    zeroOrMore(
      choice(
        "<SEPARATOR>",
        "VariableDeclaration",
        "ParamDeclaration",
        sequence(lookahead({ amount: 2 }), "OperatorOrFunctionDefinition"),
        "Recursive",
        sequence(lookahead({ amount: 2 }), "Instance"),
        sequence(lookahead({ amount: 2 }), "Assumption"),
        sequence(lookahead({ amount: 2 }), "Theorem"),
        sequence(lookahead({ amount: 1 }), "Module", action(belchDef)),
        sequence(
          lookahead({
            semantic: (state) =>
              (isNextKind("USE")(state) && getToken(state, 2).kind !== getKind("ONLY")) ||
              isNextKind("HIDE")(state),
          }),
          "UseOrHideOrBy",
        ),
      ),
    ),
  ]),
  VariableDeclaration: production("variable declaration", [
    "<VARIABLE>",
    expect("Identifier"),
    "Identifier",
    expect("comma or module body"),
    zeroOrMore("<COMMA>", expect("Identifier"), "Identifier"),
  ]),
  ParamDeclaration: production("Parameter declaration", [
    expect("CONSTANT"),
    "ParamSubDecl",
    expect("Identifier, operator or _"),
    "ConstantDeclarationItems",
    expect(","),
    zeroOrMore("<COMMA>", expect("Identifier, operator or _"), "ConstantDeclarationItems"),
  ]),
  ParamSubDecl: production("Parameter declaration item", ["<CONSTANT>"]),
  Recursive: production("Recursive", [
    expect("RECURSIVE"),
    "<RECURSIVE>",
    expect("Identifier, operator or _"),
    "ConstantDeclarationItems",
    expect(","),
    zeroOrMore(
      "<COMMA>",
      expect("Identifier, operator or _"),
      "ConstantDeclarationItems",
      expect("`,' or `)'"),
    ),
  ]),
  ConstantDeclarationItems: production("Constant declaration items", [
    expect("Identifier, _ or prefix op"),
    choice(
      sequence(
        "Identifier",
        expect("(, comma, or Module Body"),
        optional(
          lookahead({ amount: 2 }),
          "<LBR>",
          expect("_"),
          "<US>",
          expect("comma or )"),
          zeroOrMore("<COMMA>", expect("_"), "<US>", expect("comma or )")),
          "<RBR>",
        ),
      ),
      sequence("NonExpPrefixOp", expect("_"), "<US>"),
      sequence(
        "<US>",
        expect("prefix or postfix operator"),
        choice(sequence("InfixOp", expect("_"), "<US>"), "PostfixOp"),
      ),
    ),
  ]),
  OperatorOrFunctionDefinition: production("Definition", [
    expect("LOCAL, Identifier or Operator Symbol"),
    optional("<LOCAL>"),
    "<DEFBREAK>",
    expect("LOCAL, Identifier or Operator Symbol"),
    choice(
      definition(
        "Expression",
        lookahead({ expansion: ["<IDENTIFIER>", "<LSB>"] }),
        "Identifier",
        expect("["),
        "<LSB>",
        expect("Identifier"),
        "QuantBound",
        expect("COMMA or ]"),
        zeroOrMore("<COMMA>", expect("Identifier"), "QuantBound"),
        "<RSB>",
        "Expression",
      ),
      definition(
        "Expression",
        lookahead({ expansion: ["<IDENTIFIER>", POSTFIX_OPERATOR] }),
        "PostfixLHS",
        "Expression",
      ),
      definition(
        "Expression",
        lookahead({ expansion: ["<IDENTIFIER>", INFIX_OPERATOR] }),
        "InfixLHS",
        "Expression",
      ),
      definition(
        "Expression or Instance",
        lookahead({ expansion: ["<IDENTIFIER>", choice("<LBR>", "<DEF>")] }),
        "IdentLHS",
        choice("Expression", "Instantiation"),
      ),
      definition("Expression", "PrefixLHS", "Expression"),
    ),
  ]),
  IdentifierTuple: production("Identifier tuple", [
    "<LAB>",
    expect("Identifier or >>"),
    optional(
      "Identifier",
      expect("COMMA or >>"),
      zeroOrMore("<COMMA>", expect("COMMA or >>"), "Identifier", expect("COMMA or >>")),
    ),
    "<RAB>",
  ]),
  IdentLHS: production("Identifier LHS", [
    "Identifier",
    expect("( or =="),
    optional(
      "<LBR>",
      expect("Identifier Declaration, prefix op, _ or )"),
      choice("IdentDecl", "SomeFixDecl"),
      expect("COMMA or )"),
      zeroOrMore(
        "<COMMA>",
        expect("Identifier Declaration, prefix op or _"),
        choice("IdentDecl", "SomeFixDecl"),
        expect("COMMA or )"),
      ),
      "<RBR>",
    ),
  ]),
  PrefixLHS: production("Prefix LHS", [NONEXP_PREFIX_OPERATOR, expect("Identifier"), "Identifier"]),
  InfixLHS: production("Infix LHS", ["Identifier", INFIX_OPERATOR, "Identifier"]),
  PostfixLHS: production("Postfix LHS", ["Identifier", POSTFIX_OPERATOR]),
  IdentDecl: production("Identifier Declation", [
    "Identifier",
    expect("( or ..."),
    optional(
      "<LBR>",
      expect("_"),
      "<US>",
      expect("COMMA or )"),
      zeroOrMore("<COMMA>", expect("_"), "<US>", expect("COMMA or )")),
      "<RBR>",
    ),
  ]),
  SomeFixDecl: production("Op. Symbol Declaration", [
    choice(
      sequence("NonExpPrefixOp", expect("_"), "<US>"),
      sequence(
        "<US>",
        expect("infix or postfix operator"),
        choice(sequence("InfixOp", expect("_"), "<US>"), "PostfixOp"),
      ),
    ),
  ]),
  Instance: production("Instance", [
    expect("LOCAL or instance"),
    optional("<LOCAL>"),
    "Instantiation",
    expect("COMMA or Module Body"),
  ]),
  Instantiation: production("NonLocalInstance", [
    "<INSTANCE>",
    setFieldNameExpecting("Module identifier"),
    "Identifier",
    expect("WITH or another definition."),
    optional(
      "<WITH>",
      expect(""),
      "Substitution",
      expect(""),
      zeroOrMore(lookahead({ amount: 3 }), "<COMMA>", expect(""), "Substitution", expect("")),
    ),
  ]),
  Substitution: production("Substitution", [
    choice("Identifier", "NonExpPrefixOp", "InfixOp", "PostfixOp"),
    expect("<-"),
    "<SUBSTITUTE>",
    expect("Expression or Op. Symbol"),
    "OpOrExpr",
  ]),
  PrefixOp: production(undefined, [PREFIX_OPERATOR, SET_LAST_OPERATOR]),
  NonExpPrefixOp: production(undefined, [NONEXP_PREFIX_OPERATOR, SET_LAST_OPERATOR]),
  InfixOp: production("Infix Op", [INFIX_OPERATOR, SET_LAST_OPERATOR]),
  PostfixOp: production(undefined, [POSTFIX_OPERATOR, SET_LAST_OPERATOR]),
  Identifier: production(undefined, [
    "<IDENTIFIER>",
    action((state) =>
      state.token.image === "@"
        ? `The @ symbol has special syntactic meaning and cannot be used as an ordinary declared identifier at line ${state.token.beginLine}, column ${state.token.beginColumn}.`
        : undefined,
    ),
  ]),
  ExprIdentifier: production(undefined, ["<IDENTIFIER>"]),
  Assumption: production("Assumption", [
    expect("ASSUM..."),
    choice("<ASSUMPTION>", "<ASSUME>"),
    optional(lookahead({ amount: 2 }), optional("<DEFBREAK>"), "Identifier", expect("=="), "<DEF>"),
    action((state) => {
      belchDef(state);
      state.expecting = "Expression";
    }),
    "Expression",
  ]),
  AssumeProve: production("Assume-Prove", [
    choice(
      sequence("Identifier", "<COLONCOLON>", "AssumeProve"),
      sequence(
        choice("<ASSUME>", "<BOXASSUME>"),
        expect("Expression, Declaration, or AssumeProve"),
        getAssumeProveItem(),
        expect("PROVE or `,'"),
        zeroOrMore(
          "<COMMA>",
          expect("Expression, Declaration, or AssumeProve"),
          getAssumeProveItem(),
          expect("PROVE or `,'"),
        ),
        choice("<PROVE>", "<BOXPROVE>"),
        expect("Expression"),
        "Expression",
      ),
    ),
  ]),
  NewSymb: production("NEW symbol declaration", [
    expect("NEW, CONSTANT, VARIABLE, STATE, ACTION, or TEMPORAL"),
    choice(
      sequence(
        lookahead({ amount: 2 }),
        choice(sequence(lookahead({ amount: 2 }), "<NEW>", "<CONSTANT>"), "<NEW>", "<CONSTANT>"),
        expect("Constant declaration"),
        choice(
          sequence(
            lookahead({ amount: 2 }),
            "IdentDecl",
            optional(
              "<IN>",
              action((state) => {
                const declaration = getHeir(state, 2);
                return declaration.heirs.length > 1
                  ? `declared symbol with arguments before \\in at ${formatLocation(state, declaration.first, declaration.last)}`
                  : undefined;
              }),
              expect("Expression"),
              "Expression",
            ),
          ),
          "SomeFixDecl",
        ),
      ),
      sequence(
        lookahead({ amount: 2 }),
        optional("<NEW>"),
        "<VARIABLE>",
        expect("Identifier"),
        "Identifier",
      ),
      sequence(
        lookahead({ amount: 2 }),
        optional("<NEW>"),
        choice("<STATE>", "<ACTION>", "<TEMPORAL>"),
        expect("Declaration"),
        choice("IdentDecl", "SomeFixDecl"),
      ),
    ),
  ]),
  MaybeBound: production("Domain binding", [optional("<IN>", expect("Expression"), "Expression")]),
  Theorem: production("Theorem", [
    expect("THEOREM, PROPOSITION"),
    choice("<THEOREM>", "<PROPOSITION>"),
    expect("Identifier, Assume-Prove or Expression"),
    optional(lookahead({ amount: 2 }), "Identifier", expect("=="), "<DEF>"),
    action(belchDef),
    choice(
      sequence(
        lookahead({ amount: 3 }),
        lookahead({ semantic: isNextKind("ASSUME", "BOXASSUME") }),
        "AssumeProve",
      ),
      "Expression",
    ),
    optional(lookahead({ semantic: beginsProof }), "Proof"),
  ]),
  Proof: production("Proof", [
    action((state) => {
      state.proofLevels.push(-1);
    }),
    choice(
      sequence(
        lookahead({
          semantic: (state) => isNextKind("BY")(state) || getToken(state, 2).kind === getKind("BY"),
        }),
        "UseOrHideOrBy",
      ),
      sequence(lookahead({ amount: 2 }), optional("<PROOF>"), choice("<OBVIOUS>", "<OMITTED>")),
      sequence(
        optional(lookahead({ amount: 2 }), "<PROOF>"),
        zeroOrMore(
          lookahead({ semantic: (state) => getToken(state, 2).kind !== getKind("QED") }),
          "Step",
          expect("a proof step"),
        ),
        "QEDStep",
      ),
    ),
    action((state) => {
      state.proofLevels.pop();
    }),
  ]),
  UseOrHideOrBy: production("UseOrHideOrBy", [
    choice(
      sequence(optional("<PROOF>"), "<BY>", setTerminalProof(true), optional("<ONLY>")),
      sequence("<USE>", setTerminalProof(false), optional("<ONLY>")),
      sequence("<HIDE>", setTerminalProof(false)),
    ),
    expect("an expression, `MODULE' or `DEF'"),
    optional(
      getUseItem(),
      zeroOrMore(
        "<COMMA>",
        expect("MODULE or expression"),
        getUseItem(),
        action((state) => {
          state.expecting = state.isTerminalProof
            ? "comma, DEF, or [.]"
            : "comma, DEF, or proof step";
        }),
      ),
    ),
    optional(
      "<DF>",
      expect("MODULE or expression"),
      getUseItem(),
      zeroOrMore(
        "<COMMA>",
        expect("MODULE or expression"),
        getUseItem(),
        action((state) => {
          state.expecting = state.isTerminalProof ? "comma or [.]" : "comma or proof step";
        }),
      ),
    ),
    action((state) => {
      if (state.isTerminalProof) state.expecting = "[.]";
    }),
  ]),
  QEDStep: production("QED step", [
    expect("Step number"),
    STEP_START,
    checkStepLevel("QED step's number has bad level."),
    expect("QED"),
    "<QED>",
    optional(lookahead({ semantic: beginsProof }), "Proof"),
  ]),
  Step: production("Step", [
    expect("Step number"),
    STEP_START,
    checkStepLevel("step's number has bad level."),
    expect("proof step"),
    choice(
      sequence(lookahead({ semantic: isNextKind("USE", "HIDE") }), "UseOrHideOrBy"),
      sequence(lookahead({ semantic: isNextKind("INSTANCE") }), "Instantiation"),
      sequence(lookahead({ semantic: isNextKind("DEFBREAK", "DEFINE") }), "DefStep"),
      "HaveStep",
      "TakeStep",
      "WitnessStep",
      "PickStep",
      "CaseStep",
      "AssertStep",
    ),
    optional(
      lookahead({ semantic: beginsProof }),
      action((state) => {
        const step = getHeir(state, 1);
        return ["PickStep", "CaseStep", "AssertStep"].includes(step.kind)
          ? undefined
          : `${formatLocation(state, step.first, step.last)}: proof of step that does not take a proof.`;
      }),
      "Proof",
    ),
  ]),
  DefStep: production("DefStep", [
    optional("<DEFINE>"),
    oneOrMore(lookahead({ amount: 2 }), "OperatorOrFunctionDefinition"),
  ]),
  HaveStep: production("HaveStep", ["<HAVE>", expect("expression"), "Expression"]),
  TakeStep: production("TakeStep", [
    "<TAKE>",
    expect("identifier"),
    choice(
      sequence(
        lookahead({
          expansion: [
            choice(
              sequence("<IDENTIFIER>", zeroOrMore("<COMMA>", "<IDENTIFIER>"), "<IN>"),
              "<LAB>",
            ),
          ],
        }),
        "QuantBound",
        expect("comma or step"),
        zeroOrMore(
          "<COMMA>",
          expect("identifier or tuple of identifiers"),
          "QuantBound",
          expect("comma or proof step"),
        ),
      ),
      sequence(
        "Identifier",
        expect("comma or proof step"),
        zeroOrMore("<COMMA>", expect("identifier"), "Identifier", expect("comma or proof step")),
      ),
    ),
  ]),
  WitnessStep: production("WitnessStep", [
    "<WITNESS>",
    expect("expression"),
    "Expression",
    zeroOrMore("<COMMA>", expect("expression"), "Expression", expect("comma or colon")),
  ]),
  PickStep: production("PickStep", [
    "<PICK>",
    expect("identifier"),
    choice(
      sequence(
        lookahead({
          expansion: ["<IDENTIFIER>", zeroOrMore("<COMMA>", "<IDENTIFIER>"), "<COLON>"],
        }),
        "Identifier",
        expect("comma, or colon"),
        zeroOrMore("<COMMA>", expect("identifier"), "Identifier", expect("comma or colon")),
      ),
      sequence(
        "QuantBound",
        expect("comma or colon"),
        zeroOrMore(
          "<COMMA>",
          expect("identifier or tuple of identifiers"),
          "QuantBound",
          expect("comma or colon"),
        ),
      ),
    ),
    "<COLON>",
    expect("expression"),
    "Expression",
  ]),
  CaseStep: production("CaseStep", ["<CASE>", expect("expression"), "Expression"]),
  AssertStep: production("AssertStep", [
    optional("<SUFFICES>", expect("expression or ASSUME/PROVE")),
    choice(
      "Expression",
      sequence(lookahead({ semantic: isNextKind("ASSUME", "BOXASSUME") }), "AssumeProve"),
    ),
  ]),
  ParenthesesExpression: production(undefined, [
    choice("ParenExpr", "BraceCases", "SBracketCases", "TupleOrAction", "FairnessExpr"),
  ]),
  OpenExpression: production(undefined, [
    choice("SomeQuant", "SomeTQuant", "IfThenElse", "Case", "LetIn", "UnboundOrBoundChoose"),
  ]),
  String: production("String", ["<STRING_LITERAL>"]),
  Number: production(undefined, [
    "<NUMBER_LITERAL>",
    optional(lookahead({ amount: 2 }), "<DOT>", "<NUMBER_LITERAL>"),
  ]),
  OpArgs: production("Optional Arguments", [
    "<LBR>",
    "OpOrExpr",
    zeroOrMore("<COMMA>", "OpOrExpr"),
    "<RBR>",
  ]),
  OpOrExpr: production(
    undefined,
    [
      choice(
        sequence(
          lookahead({
            amount: 2,
            expansion: [
              choice(NONEXP_PREFIX_OPERATOR, INFIX_OPERATOR, POSTFIX_OPERATOR),
              tokens(
                [
                  "COMMA",
                  "RBR",
                  "DEFBREAK",
                  "LOCAL",
                  "INSTANCE",
                  "THEOREM",
                  "ASSUME",
                  "END_MODULE",
                  "SEPARATOR",
                  "_BM0",
                  "ASSUMPTION",
                  "CONSTANT",
                  "VARIABLE",
                  "RECURSIVE",
                ].map(getKind),
              ),
            ],
            semantic: isAboveCurrent,
          }),
          choice(
            "NonExpPrefixOp",
            sequence(
              "InfixOp",
              action((state) =>
                state.token.image === "\\X" || state.token.image === "\\times"
                  ? `${formatLocation(state, state.token)}: \\X may not be used as an infix operator.`
                  : undefined,
              ),
            ),
            "PostfixOp",
          ),
        ),
        sequence(lookahead({ expansion: ["<LAMBDA>"], semantic: isAboveCurrent }), "Lambda"),
        "Expression",
      ),
    ],
    (frame) => {
      frame.node = frame.heirs[0];
    },
  ),
  ParenExpr: production(undefined, ["<LBR>", "Expression", "<RBR>"]),
  SomeQuant: production("Quantified form", [
    choice("<EXISTS>", "<FORALL>"),
    choice(
      sequence(
        lookahead({
          expansion: ["<IDENTIFIER>", zeroOrMore("<COMMA>", "<IDENTIFIER>"), "<COLON>"],
        }),
        "Identifier",
        zeroOrMore("<COMMA>", "Identifier"),
      ),
      sequence("QuantBound", zeroOrMore("<COMMA>", "QuantBound")),
    ),
    "<COLON>",
    "Expression",
  ]),
  SomeTQuant: production("Bound Quantified Expression", [
    choice("<T_EXISTS>", "<T_FORALL>"),
    "Identifier",
    zeroOrMore("<COMMA>", "Identifier"),
    "<COLON>",
    "Expression",
  ]),
  QuantBound: production("Quant Bound", [
    choice(
      "IdentifierTuple",
      sequence("Identifier", zeroOrMore("<COMMA>", "Identifier", expect(", or \\in"))),
    ),
    "<IN>",
    "Expression",
  ]),
  BraceCases: production("Some { } form", [
    "<LBC>",
    optional(
      choice(
        sequence(
          lookahead({ semantic: matchFcnConst }),
          choice("IdentifierTuple", "Identifier"),
          expect("\\in"),
          "<IN>",
          "Expression",
          expect("':', ',' or '}'"),
          optional(choice(sequence("<COLON>", "Expression"), oneOrMore("<COMMA>", "Expression"))),
        ),
        sequence(
          lookahead({ expansion: [choice("IdentifierTuple", "<IDENTIFIER>"), "<COMMA>"] }),
          "Expression",
          zeroOrMore("<COMMA>", "Expression"),
        ),
        sequence(
          lookahead({ expansion: [choice("IdentifierTuple", "<IDENTIFIER>"), "<COLON>"] }),
          "Expression",
          "<COLON>",
          "QuantBound",
          zeroOrMore("<COMMA>", "QuantBound"),
        ),
        sequence(
          "Expression",
          optional(
            choice(
              sequence(
                "<COLON>",
                action((state) => {
                  const expression = getHeir(state, 2);
                  return expression.kind === "InfixExpr" &&
                    expression.heirs[1].first.image === "\\in"
                    ? `Form {a \\in b : c \\in d }, at line ${state.token.beginLine}, is not allowed`
                    : undefined;
                }),
                "QuantBound",
                zeroOrMore("<COMMA>", "QuantBound"),
              ),
              oneOrMore("<COMMA>", "Expression"),
            ),
          ),
        ),
      ),
    ),
    "<RBC>",
  ]),
  SBracketCases: production("Some [] Form", [
    "<LSB>",
    choice(
      sequence(
        lookahead({ semantic: matchFcnConst }),
        "QuantBound",
        zeroOrMore("<COMMA>", "QuantBound"),
        "<MAPTO>",
        "Expression",
        "<RSB>",
      ),
      sequence(
        lookahead({ expansion: ["<IDENTIFIER>", "<MAPTO>"] }),
        "FieldVal",
        zeroOrMore("<COMMA>", "FieldVal"),
        "<RSB>",
      ),
      sequence(
        lookahead({
          semantic: (state) =>
            getToken(state, 2).kind === getKind("MAPTO") &&
            FIELD_NAME_KINDS.has(getToken(state, 1).kind),
        }),
        action((state) => {
          getToken(state, 1).kind = IDENTIFIER;
        }),
        "FieldVal",
        zeroOrMore("<COMMA>", "FieldVal"),
        "<RSB>",
      ),
      sequence(
        lookahead({ expansion: ["<IDENTIFIER>", "<COLON>"] }),
        "FieldSet",
        zeroOrMore("<COMMA>", "FieldSet"),
        "<RSB>",
      ),
      sequence(
        "Expression",
        choice(
          sequence(
            zeroOrMore("<COMMA>", "Expression"),
            "<RSB>",
            action((state) => {
              const frame = state.frames[state.frames.length - 1];
              frame.node = createNode("FcnAppl", frame.heirs);
              state.lastOperator = FCN_OPERATOR;
            }),
          ),
          sequence("<ARROW>", "Expression", "<RSB>"),
          sequence("<EXCEPT>", "ExceptSpec", zeroOrMore("<COMMA>", "ExceptSpec"), "<RSB>"),
          sequence("<ARSB>", "ReducedExpression"),
        ),
      ),
    ),
  ]),
  FieldVal: production("Field Value", ["Identifier", "<MAPTO>", "Expression"]),
  FieldSet: production("Field Set", ["Identifier", "<COLON>", "Expression"]),
  ExceptSpec: production("Except Spec", [
    "<BANG>",
    oneOrMore("ExceptComponent", expect("= or ,")),
    "<EQUALS>",
    "Expression",
  ]),
  ExceptComponent: production("Except Component", [
    choice(
      sequence("<DOT>", action(setFieldName), "ExprIdentifier", action(rejectAtField)),
      sequence("<LSB>", "Expression", zeroOrMore("<COMMA>", "Expression"), "<RSB>"),
    ),
  ]),
  TupleOrAction: production("Some << -- >> or >>_ Form", [
    "<LAB>",
    optional("Expression", zeroOrMore("<COMMA>", "Expression")),
    choice("<RAB>", sequence("<ARAB>", "ReducedExpression")),
  ]),
  NoOpExtension: production(undefined, [
    "ExprIdentifier",
    optional(lookahead({ amount: 2 }), "OpArgs"),
    choice(
      sequence("<BANG>", "NoOpExtension"),
      action((state) => {
        state.fairnessHook = state.frames.at(-1)?.heirs.find((heir) => heir.kind === "OpArgs");
      }),
    ),
  ]),
  ReducedExpression: production("restricted form of expression", [
    choice("NoOpExtension", "ParenExpr", "BraceCases", "SBracketCases", "TupleOrAction"),
  ]),
  FairnessExpr: production(
    "Fairness Expression",
    [
      action((state) => {
        state.fairnessHook = undefined;
        state.isFairnessParenthesized.push(false);
      }),
      choice("<WF>", "<SF>"),
      "ReducedExpression",
      optional(
        lookahead({ amount: 2 }),
        "<LBR>",
        "Expression",
        "<RBR>",
        action((state) => {
          state.isFairnessParenthesized[state.isFairnessParenthesized.length - 1] = true;
        }),
      ),
    ],
    (frame, state) => {
      const token = frame.heirs[0].first;
      if (state.isFairnessParenthesized.pop()) return;
      if (state.fairnessHook === undefined) {
        return `Ill-structured fairness expression at line ${token.beginLine}, column ${token.beginColumn}`;
      }
      if (state.fairnessHook.heirs.length !== 3) {
        state.pushedErrors.push(
          `Error in fairness expression at ${token.beginLine}: ${token.beginColumn}\n`,
        );
      }
    },
  ),
  IfThenElse: production("IF THEN ELSE", [
    "<IF>",
    "Expression",
    "<THEN>",
    "Expression",
    "<ELSE>",
    "Expression",
  ]),
  Case: production("CASE Expression", [
    "<CASE>",
    "CaseArm",
    zeroOrMore(
      lookahead({
        semantic: (state) => isCaseSeparator(state) && getToken(state, 2).kind !== getKind("OTHER"),
      }),
      "<CASESEP>",
      "CaseArm",
    ),
    optional(lookahead({ semantic: isCaseSeparator }), "<CASESEP>", "OtherArm"),
  ]),
  CaseArm: production("Case Arm", ["Expression", "<ARROW>", "Expression"]),
  OtherArm: production("Case Other Arm", ["<OTHER>", "<ARROW>", "Expression"]),
  LetIn: production("Case Other Arm", ["<LET>", "LetDefinitions", "<LETIN>", "Expression"]),
  LetDefinitions: production("Let Definitions", [
    oneOrMore(choice("OperatorOrFunctionDefinition", "Recursive")),
  ]),
  Junctions: production("AND-OR Junction", [
    action((state) => {
      const token = getToken(state, 1);
      state.junctions.push({ kind: token.kind, column: token.beginColumn });
    }),
    choice(
      sequence(lookahead({ expansion: ["<OR>"] }), ...getJunctionList()),
      sequence(lookahead({ expansion: ["<AND>"] }), ...getJunctionList()),
    ),
    action((state) => {
      state.junctions.pop();
    }),
  ]),
  JuncItem: production("Junction Item", [choice("<OR>", "<AND>"), "Expression"], (frame, state) => {
    const item = getMisindentedNode(state, frame.heirs[1]);
    return (
      item &&
      `Item at ${formatLocation(state, item.first, item.last)} is not properly indented inside conjunction or  disjunction list item at ${formatLocation(state, frame.heirs[0].first, frame.heirs[1].last)}`
    );
  }),
  UnboundOrBoundChoose: production("(Un)Bounded Choose", [
    "<CHOOSE>",
    choice("Identifier", "IdentifierTuple"),
    "MaybeBound",
    "<COLON>",
    "Expression",
  ]),
  Lambda: production("Lambda", [
    "<LAMBDA>",
    expect("Identifier"),
    "Identifier",
    expect("`,' or `:'"),
    zeroOrMore("<COMMA>", expect("Identifier"), "Identifier", expect("`,' or `:'")),
    "<COLON>",
    expect("Expression"),
    "Expression",
  ]),
  Expression: production(
    "Expression",
    [
      action((state) => {
        state.operatorStacks.push([]);
      }),
      getPrefixOperators(),
      getOperand(),
    ],
    (frame, state) => {
      const stack = getOperatorStack(state);
      stack.push({ node: frame.heirs[0], operator: VOID_OPERATOR });
      const message = reduceStack(state);
      frame.node = stack[0].node;
      state.operatorStacks.pop();
      return message;
    },
  ),
  ExtendableExpr: production("ExtendableExpr", [
    choice(
      sequence(
        lookahead({
          expansion: [choice("<AND>", "<OR>")],
          semantic: (state) => {
            const top = state.operatorStacks.at(-1)?.at(-1);
            return (
              top === undefined || (top.operator !== undefined && top.operator.fix !== "postfix")
            );
          },
        }),
        "Junctions",
      ),
      "ParenthesesExpression",
      "PrimitiveExp",
    ),
    PUSH_OPERAND,
    zeroOrMore(
      choice(
        sequence(
          lookahead({ expansion: ["PostfixOp"], semantic: isAboveCurrent }),
          "PostfixOp",
          PUSH_OPERATOR,
        ),
        sequence(
          lookahead({ expansion: ["<DOT>"], semantic: isAboveCurrent }),
          "<DOT>",
          action(setFieldName),
          lookahead({ semantic: isAboveCurrent }),
          "ExprIdentifier",
          action(rejectAtField),
          action((state) => {
            const stack = getOperatorStack(state);
            if (stack[stack.length - 1].operator !== undefined) reducePostfix(stack, stack.length);
            stack[stack.length - 1] = {
              node: createNode("RecordComponent", [
                stack[stack.length - 1].node,
                getHeir(state, 2),
                getHeir(state, 1),
              ]),
              operator: undefined,
            };
          }),
        ),
        sequence(
          lookahead({ expansion: ["<LSB>"], semantic: isAboveCurrent }),
          expect("function argument"),
          "SBracketCases",
          pushOnStack((node) => node.kind === "FcnAppl"),
        ),
      ),
    ),
    optional(
      choice(
        sequence(
          lookahead({ expansion: ["InfixOp"], semantic: isAboveCurrent }),
          "InfixOp",
          PUSH_OPERATOR,
          getPrefixOperators(),
          getOperand(),
        ),
        sequence(
          lookahead({ expansion: ["<COLONCOLON>"], semantic: isAboveCurrent }),
          "<COLONCOLON>",
          action((state) => {
            const stack = getOperatorStack(state);
            const label = stack[stack.length - 1].node;
            if (!isLabel(label)) {
              return `\`::' at ${formatLocation(state, state.token)} does not follow a label.`;
            }
            stack.pop();
            return rejectAtLabel(state, label);
          }),
          "Expression",
          action((state) => {
            const stack = getOperatorStack(state);
            const labeled = getHeir(state, 1);
            const operator = stack.at(-1)?.operator;
            if (
              (labeled.kind === "InfixExpr" || labeled.kind === "PostfixExpr") &&
              operator !== undefined &&
              state.lastOperator !== undefined &&
              !isLooser(operator, state.lastOperator)
            ) {
              const label = getHeir(state, 3);
              return `Removing label at ${formatLocation(state, label.first, label.last)} would change expression parsing.`;
            }
            stack.push({
              node: createNode("Label", [getHeir(state, 3), getHeir(state, 2), labeled]),
              operator: undefined,
            });
            return undefined;
          }),
        ),
      ),
    ),
  ]),
  PrimitiveExp: production(
    "Primitive expression",
    [
      choice(
        sequence(lookahead({ expansion: ["String"], semantic: isAboveCurrent }), "String"),
        sequence(
          lookahead({ expansion: ["<NUMBER_LITERAL>"], semantic: isAboveCurrent }),
          "Number",
        ),
        sequence(
          choice(
            "ExprIdentifier",
            sequence(
              choice("<ProofStepLexeme>", "<ProofImplicitStepLexeme>"),
              action((state) => {
                if (getProofLevel(state) < 0 && state.proofLevels.length <= 1)
                  return `${formatLocation(state, state.token)}: Step number used outside proof.`;
                return state.token.image[1] === "+"
                  ? `${formatLocation(state, state.token)}: <+> step number used in an expression.`
                  : undefined;
              }),
            ),
            "InfixOp",
            "PostfixOp",
            sequence(lookahead({ expansion: ["<op_76>"] }), "NonExpPrefixOp"),
          ),
          optional(lookahead({ amount: 2 }), "OpArgs"),
          zeroOrMore("BangExt"),
        ),
      ),
    ],
    (frame) => {
      const heirs = frame.heirs;
      const head = heirs[0];
      if (head.kind === "String" || head.kind === "Number") {
        frame.node = head;
        return;
      }
      const opArgs = heirs[1]?.kind === "OpArgs" ? heirs[1] : undefined;
      const bangs = heirs.slice(opArgs === undefined ? 1 : 2);
      if (bangs.length === 0) {
        const generalId = createNode("GeneralId", [head]);
        frame.node =
          opArgs === undefined ? generalId : createNode("OpApplication", [generalId, opArgs]);
        return;
      }
      const elements = [
        createNode(
          "IdPrefixElement",
          opArgs === undefined ? [head, bangs[0].heirs[0]] : [head, opArgs, bangs[0].heirs[0]],
        ),
      ];
      for (let index = 0; index < bangs.length - 1; index++) {
        elements.push(
          createNode("IdPrefixElement", [
            ...bangs[index].heirs.slice(1),
            bangs[index + 1].heirs[0],
          ]),
        );
      }
      const last = bangs[bangs.length - 1].heirs;
      const generalId = createNode("GeneralId", [createNode("IdPrefix", elements), last[1]]);
      frame.node =
        last.length === 2 ? generalId : createNode("OpApplication", [generalId, last[2]]);
    },
  ),
  BangExt: production("Bang Extension", [
    "<BANG>",
    choice(
      sequence(
        choice(
          sequence(
            lookahead({
              expansion: ["Identifier"],
              semantic: (state) => getToken(state, 1).image !== "@",
            }),
            "Identifier",
          ),
          "NonExpPrefixOp",
          "InfixOp",
          "PostfixOp",
        ),
        optional(lookahead({ amount: 2 }), "OpArgs"),
      ),
      "OpArgs",
      "StructOp",
    ),
  ]),
  StructOp: production(
    "StructOp",
    [
      expect("`<<' , `>>' , `:' , `@' , or number"),
      choice(
        "<LAB>",
        "<RAB>",
        "<COLON>",
        "Number",
        sequence(
          lookahead({ semantic: (state) => getToken(state, 1).image === "@" }),
          "<IDENTIFIER>",
        ),
      ),
    ],
    (frame, state) => {
      const number = frame.heirs[0];
      return number.kind === "Number" && number.heirs.length > 1
        ? `Illegal structural term at ${formatLocation(state, number.first, number.last)}`
        : undefined;
    },
  ),
  OpenStart: production(undefined, [
    choice(
      "<CASE>",
      "<CHOOSE>",
      "<EXISTS>",
      "<FORALL>",
      "<IF>",
      "<LET>",
      "<T_EXISTS>",
      "<T_FORALL>",
    ),
  ]),
};

const analyze = (unit: Unit): Analysis => {
  if (unit.analysis) return unit.analysis;
  const analysis = { first: new Set<number>(), isNullable: true, hasSemanticStart: false };
  const add = (inner: Unit) => {
    const innerAnalysis = analyze(inner);
    for (const kind of innerAnalysis.first) analysis.first.add(kind);
    analysis.hasSemanticStart ||= innerAnalysis.hasSemanticStart;
    return innerAnalysis.isNullable;
  };
  if (unit.type === "tokens") {
    analysis.first = unit.kinds;
    analysis.isNullable = false;
  } else if (unit.type === "call") {
    Object.assign(analysis, analyze(PRODUCTIONS[unit.name].body));
  } else if (unit.type === "lookahead") {
    analysis.hasSemanticStart = unit.semantic !== undefined;
  } else if (unit.type === "sequence") {
    const head = unit.units[0];
    analysis.hasSemanticStart = head?.type === "lookahead" && head.semantic !== undefined;
    analysis.isNullable = unit.units.every(
      (inner, index) => (index === 0 && inner.type === "lookahead") || add(inner),
    );
  } else if (unit.type === "choice") {
    analysis.isNullable = unit.alternatives.map(add).some(Boolean);
  } else if (unit.type !== "action") {
    analysis.isNullable = add(unit.body) || unit.type !== "oneOrMore";
  }
  unit.analysis = analysis;
  return analysis;
};

const evaluateSemantic = (state: ParserState, semantic: Predicate) => {
  state.isLookingAhead = true;
  const isPassed = semantic(state);
  state.isLookingAhead = false;
  return isPassed;
};

const scanToken = (state: ParserState, kinds: Set<number>): ScanResult => {
  if (state.scanPosition === state.lastPosition) {
    state.remaining--;
    state.lastPosition = getNext(state, state.scanPosition);
  }
  state.scanPosition = getNext(state, state.scanPosition);
  if (state.isRescanning) {
    let position = 0;
    let token: SanyToken | undefined = state.token;
    while (token !== undefined && token !== state.scanPosition) {
      position++;
      token = token.next;
    }
    if (token !== undefined && position < 100)
      state.farthestRescan = Math.max(state.farthestRescan, position);
  }
  if (!kinds.has(state.scanPosition.kind)) return "failed";
  return state.remaining === 0 && state.scanPosition === state.lastPosition ? "done" : "matched";
};

const scan = (state: ParserState, unit: Unit): ScanResult => {
  if (unit.type === "tokens") return scanToken(state, unit.kinds);
  if (unit.type === "call") return scan(state, PRODUCTIONS[unit.name].body);
  if (unit.type === "action") return "matched";
  if (unit.type === "lookahead") {
    return unit.semantic === undefined || evaluateSemantic(state, unit.semantic)
      ? "matched"
      : "failed";
  }
  if (unit.type === "sequence") {
    for (const [index, inner] of unit.units.entries()) {
      if (index === 0 && inner.type === "lookahead") continue;
      const result = scan(state, inner);
      if (result !== "matched") return result;
    }
    return "matched";
  }
  const start = state.scanPosition;
  if (unit.type === "choice") {
    for (const alternative of unit.alternatives) {
      const head = alternative.units[0];
      const isPassed =
        head?.type !== "lookahead" ||
        head.semantic === undefined ||
        evaluateSemantic(state, head.semantic);
      const result = isPassed ? scan(state, alternative) : "failed";
      if (result !== "failed") return result;
      state.scanPosition = start;
    }
    return "failed";
  }
  const first = scan(state, unit.body);
  if (first === "failed") {
    state.scanPosition = start;
    return unit.type === "oneOrMore" ? "failed" : "matched";
  }
  if (first === "done" || unit.type === "optional") return first;
  for (;;) {
    const iterationStart = state.scanPosition;
    const result = scan(state, unit.body);
    if (result === "done") return result;
    if (result === "failed") {
      state.scanPosition = iterationStart;
      return "matched";
    }
  }
};

const scanAhead = (state: ParserState, amount: number, expansion: SequenceUnit) => {
  state.remaining = amount;
  state.scanPosition = state.token;
  state.lastPosition = state.token;
  const isMatched = scan(state, expansion) !== "failed";
  const call = {
    generation: state.generation + amount - state.remaining,
    first: state.token,
    amount,
  };
  const chain = state.calls.get(expansion) ?? [];
  const staleIndex = chain.findIndex((saved) => saved.generation <= state.generation);
  if (staleIndex === -1) chain.push(call);
  else chain[staleIndex] = call;
  state.calls.set(expansion, chain);
  return isMatched;
};

const decide = (state: ParserState, alternatives: SequenceUnit[]) =>
  alternatives.findIndex((alternative) => {
    const head = alternative.units[0];
    const explicit = head?.type === "lookahead" ? head : undefined;
    const amount = explicit?.amount ?? 1;
    const expansion = explicit?.expansion ?? alternative;
    const semantic = explicit?.semantic;
    if (amount === 0 || analyze(expansion).isNullable)
      return semantic === undefined || semantic(state);
    if (amount === 1 && semantic === undefined && !analyze(expansion).hasSemanticStart) {
      if (analyze(expansion).first.has(getToken(state, 1).kind)) return true;
      state.failedSwitchGeneration = state.generation;
      return false;
    }
    return scanAhead(state, amount, expansion) && (semantic === undefined || semantic(state));
  });

const getEncountered = (state: ParserState) => {
  state.isRescanning = true;
  for (const [expansion, chain] of state.calls) {
    for (const call of chain.filter((saved) => saved.generation > state.generation)) {
      state.remaining = call.amount;
      state.scanPosition = call.first;
      state.lastPosition = call.first;
      if (scan(state, expansion) === "done") break;
    }
  }
  state.isRescanning = false;
  const length = Math.max(
    state.failedSwitchGeneration === state.generation ? 1 : 0,
    state.farthestRescan,
  );
  const images: string[] = [];
  const next = getNext(state, state.token);
  let token = next;
  for (let index = 0; index < length; index++) {
    if (token.kind === EOF) {
      images.push("<EOF>");
      break;
    }
    images.push(token.image);
    if (index < length - 1) token = getNext(state, token);
  }
  return `Encountered "${images.join(" ")}" at line ${next.beginLine}, column ${next.beginColumn} and token "${escapeLexeme(state.token.image)}" `;
};

const recordParseException = (state: ParserState, message?: string) => {
  const expecting = state.expecting === "" ? "" : `Was expecting "${state.expecting}"\n`;
  const stack = state.messages
    .slice(-5)
    .reverse()
    .map(
      (entry) =>
        `${entry.name} starting at line ${entry.token.beginLine}, column ${entry.token.beginColumn}.\n`,
    )
    .join("");
  state.report = `${expecting}${message ?? getEncountered(state)}\n\nResidual stack trace follows:\n${stack}`;
  return false;
};

const consume = (state: ParserState, kinds: Set<number>) => {
  const next = getNext(state, state.token);
  if (!kinds.has(next.kind)) {
    state.failedSwitchGeneration = state.generation;
    return recordParseException(state);
  }
  state.token = next;
  state.generation++;
  state.frames[state.frames.length - 1].heirs.push({
    kind: "token",
    heirs: [],
    first: next,
    last: next,
  });
  return true;
};

const parseProduction = (state: ParserState, name: string) => {
  const innerProduction = PRODUCTIONS[name];
  if (innerProduction.message !== undefined) {
    state.messages.push({ name: innerProduction.message, token: getToken(state, 1) });
    state.expecting = "";
  }
  const frame: Frame = { heirs: [], node: undefined };
  state.frames.push(frame);
  if (!parse(state, innerProduction.body)) return false;
  state.frames.pop();
  if (innerProduction.message !== undefined) {
    state.messages.pop();
    state.expecting = "";
  }
  const message = innerProduction.exit?.(frame, state);
  if (typeof message === "string") return recordParseException(state, message);
  const node = frame.node ?? (frame.heirs.length === 0 ? undefined : createNode(name, frame.heirs));
  if (node !== undefined) state.frames.at(-1)?.heirs.push(node);
  return true;
};

const parse = (state: ParserState, unit: Unit): boolean => {
  if (unit.type === "tokens") return consume(state, unit.kinds);
  if (unit.type === "call") return parseProduction(state, unit.name);
  if (unit.type === "action") {
    const message = unit.run(state);
    return message === undefined || recordParseException(state, message);
  }
  if (unit.type === "lookahead")
    return unit.semantic === undefined || unit.semantic(state) || recordParseException(state);
  if (unit.type === "sequence") {
    return unit.units.every(
      (inner, index) => (index === 0 && inner.type === "lookahead") || parse(state, inner),
    );
  }
  if (unit.type === "choice") {
    const index = decide(state, unit.alternatives);
    return index === -1 ? recordParseException(state) : parse(state, unit.alternatives[index]);
  }
  if (unit.type === "oneOrMore" && !parse(state, unit.body)) return false;
  if (unit.type === "optional") return decide(state, [unit.body]) === -1 || parse(state, unit.body);
  while (decide(state, [unit.body]) === 0) {
    if (!parse(state, unit.body)) return false;
  }
  return true;
};

export const getSanyParseError = (source: string) => {
  const readToken = createSanyLexer(source);
  const start: SanyToken = { kind: EOF, image: "", beginLine: 0, beginColumn: 0, next: undefined };
  const state: ParserState = {
    readToken: () => {
      const token = readToken();
      if ("kind" in token) return token;
      state.lexicalError ??=
        token.message.includes("EOF") && token.beginLine !== token.endLine
          ? `Lexical {error: EOF reached, possibly open comment starting around line ${token.beginLine}`
          : token.message;
      return { ...start, next: undefined };
    },
    lexicalError: undefined,
    token: start,
    generation: 0,
    failedSwitchGeneration: -1,
    scanPosition: start,
    lastPosition: start,
    remaining: 0,
    isLookingAhead: false,
    isRescanning: false,
    farthestRescan: 0,
    calls: new Map(),
    expecting: "nothing",
    messages: [],
    pushedErrors: [],
    moduleName: undefined,
    junctions: [],
    frames: [],
    operatorStacks: [],
    lastOperator: undefined,
    proofLevels: [],
    isTerminalProof: false,
    fairnessHook: undefined,
    isFairnessParenthesized: [],
    report: undefined,
  };
  const isParsed = parse(state, { type: "call", name: "CompilationUnit" });
  if (state.lexicalError !== undefined) return state.lexicalError;
  const errors = [
    ...state.pushedErrors,
    ...(isParsed || state.report === undefined ? [] : [`***Parse Error***\n${state.report}`]),
  ];
  return errors.length === 0 ? undefined : errors.join("\n");
};
