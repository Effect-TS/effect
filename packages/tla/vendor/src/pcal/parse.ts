import { PcalError, PcalRuntimeError, PcalBugError } from "../errors";
import {
  clonePcalExpr,
  createNormalizedPcalExpr,
  createPcalBase,
  getElement,
  getPcalLocation,
  getPcalTokenAt,
  getSubstitutedPcalExpr,
  isOneTokenPcalExpr,
  normalizePcalExpr,
  PCAL_TOKEN,
  prependPcalExpr,
  stepPcalCoord,
  substitutePcalExprs,
  type PcalAlgorithm,
  type PcalAssign,
  type PcalCall,
  type PcalClause,
  type PcalExpr,
  type PcalLabeledStmt,
  type PcalLabelEither,
  type PcalLabelIf,
  type PcalLhs,
  type PcalMacro,
  type PcalMacroCall,
  type PcalParams,
  type PcalProcedure,
  type PcalProcess,
  type PcalPVarDecl,
  type PcalSingleAssign,
  type PcalStmt,
  type PcalVarDecl,
  type PcalWith,
  createPcalExpr,
  createPcalParams,
  createPcalToken,
} from "./ast";
import {
  createPcalTokenizerState,
  getPcalAlgorithmToken,
  peekPcalReader,
  tokenizePcalExpr,
  type PcalCharReader,
  type PcalTokenizerState,
} from "./tokenize";

export interface PcalSession {
  params: PcalParams;
  tokenizer: PcalTokenizerState;
  lookahead: { tokens: string[]; columns: number[]; lines: number[] };
  lastToken: { column: number; line: number };
  isInMacro: boolean;
  log: (line: string) => void;
}

export const createPcalSession = (log: (line: string) => void): PcalSession => ({
  params: createPcalParams(),
  tokenizer: createPcalTokenizerState(),
  lookahead: {
    tokens: Array.from({ length: 10 }, () => ""),
    columns: Array.from({ length: 10 }, () => 0),
    lines: Array.from({ length: 10 }, () => 0),
  },
  lastToken: { column: 0, line: 0 },
  isInMacro: false,
  log,
});

export interface PcalParseResult {
  ast: PcalAlgorithm;
  shouldOmitPC: boolean;
  hasDefaultInitialization: boolean;
}

const createDefaultVarInit = () =>
  createNormalizedPcalExpr([[createPcalToken("defaultInitValue", 0, 0)]]);

const getUnion = (first: string[], second: string[]) => [
  ...first,
  ...second.filter((name, index) => !first.includes(name) && second.indexOf(name) === index),
];

const isDisjoint = (first: string[], second: string[]) =>
  !second.some((name) => first.includes(name));

const copyInto = (source: string[], target: string[]) => {
  target.splice(0, target.length, ...source);
};

export const parsePcalAlgorithm = (
  session: PcalSession,
  reader: PcalCharReader,
  isFairAlgorithm: boolean,
): PcalParseResult => {
  const params = session.params;
  const lookahead = session.lookahead;
  const lastToken = session.lastToken;
  let lookaheadSize = 0;
  const addedLabels: string[] = [];
  const addedLabelsLocs: string[] = [];
  let nextLabelNum = 1;
  const allLabels = new Set<string>();
  let hasLabel = false;
  let hasDefaultInitialization = false;
  let currentProcedure: string | undefined;
  const procedures: PcalProcedure[] = [];
  let isCSyntax = false;
  let plusLabels: string[] = [];
  let minusLabels: string[] = [];
  let proceduresCalled: string[] = [];
  let isGotoUsed = false;
  let isGotoDoneUsed = false;
  let shouldOmitPC = params.inputVersionNumber >= 1500;

  const createParsingError = (message: string) =>
    new PcalError(`${message}\n    line ${lastToken.line}, column ${lastToken.column}`);

  const getAlgToken = () => {
    if (lookaheadSize === 0) {
      peekPcalReader(reader);
      lastToken.column = reader.vcolumn + 1;
      lastToken.line = reader.line + 1;
      return getPcalAlgorithmToken(session.tokenizer, reader);
    }
    lastToken.column = lookahead.columns[0] + 1;
    lastToken.line = lookahead.lines[0] + 1;
    const result = lookahead.tokens[0];
    for (let index = 1; index < lookaheadSize; index++) {
      lookahead.tokens[index - 1] = lookahead.tokens[index];
      lookahead.columns[index - 1] = lookahead.columns[index];
      lookahead.lines[index - 1] = lookahead.lines[index];
    }
    lookaheadSize -= 1;
    return result;
  };

  const peekAtAlgToken = (tokenNumber: number) => {
    while (lookaheadSize < tokenNumber) {
      const size = lookaheadSize;
      if (peekPcalReader(reader) === "\t") {
        throw new PcalError(
          `Premature end of file, perhaps because of unclosed comment, near\n    line ${lookahead.lines[size] + 1}, column ${lookahead.columns[size] + 1}`,
        );
      }
      lookahead.columns[size] = reader.vcolumn;
      lookahead.lines[size] = reader.line;
      lookahead.tokens[size] = getPcalAlgorithmToken(session.tokenizer, reader);
      lookaheadSize += 1;
    }
    return lookahead.tokens[tokenNumber - 1];
  };

  const peekPastAlgToken = (tokenNumber: number) => {
    if (tokenNumber < lookaheadSize) {
      throw new PcalBugError(
        "ParseAlgorithm.PeekPastAlgToken called to peek after a token\n    it has already peeked at",
      );
    }
    while (tokenNumber > lookaheadSize) {
      lookahead.tokens[lookaheadSize] = getPcalAlgorithmToken(session.tokenizer, reader);
      lookaheadSize += 1;
    }
    return peekPcalReader(reader);
  };

  const getExpr = (isDefineBlock = false) => {
    if (lookaheadSize !== 0) {
      throw new PcalBugError("ParseAlgorithm: GetExpr called after lookahead");
    }
    const result = tokenizePcalExpr(session.tokenizer, reader, isDefineBlock);
    lookahead.tokens[0] = session.tokenizer.delimiter;
    lookahead.columns[0] = session.tokenizer.delimiterCol;
    lookahead.lines[0] = session.tokenizer.delimiterLine;
    lookaheadSize = 1;
    return result;
  };

  const mustGobbleThis = (expected: string, alternate?: string) => {
    const token = getAlgToken();
    if (token !== expected && token !== alternate) {
      throw createParsingError(`Expected "${expected}" but found "${token}"`);
    }
  };

  const gobbleThis = (expected: string, alternate?: string) => {
    if (expected === ";") {
      const next = peekAtAlgToken(1);
      const endings = "end begin else elsif or do macro procedure process fair define } {";
      if (endings.split(" ").includes(next)) return;
      const statements = "if either while with call return goto print assert skip";
      if (statements.split(" ").includes(next)) {
        throw new PcalError(
          `Missing \`;' before line ${lookahead.lines[0] + 1}, column ${lookahead.columns[0] + 1}`,
        );
      }
    }
    mustGobbleThis(expected, alternate);
  };

  const gobbleEqualOrIf = () => {
    const token = getAlgToken();
    if (token === "=") return true;
    if (token === "\\in" || token === "∈") return false;
    throw createParsingError(`Expected "=" or "\\in"  but found "${token}"`);
  };

  const gobbleCommaOrSemicolon = () => gobbleThis(peekAtAlgToken(1) === "," ? "," : ";");

  const gobbleBeginOrLeftBrace = () => gobbleThis(isCSyntax ? "{" : "begin");

  const gobbleEndOrRightBrace = (name: string) => {
    if (isCSyntax) {
      gobbleThis("}");
      return;
    }
    gobbleThis("end");
    gobbleThis(name);
  };

  const gobbleVariables = () => {
    if (peekAtAlgToken(1) === "variables") mustGobbleThis("variables");
    else gobbleThis("variable");
  };

  const getVarDecl = () => {
    const declaration: PcalVarDecl = {
      ...createPcalBase(),
      kind: "VarDecl",
      var: getAlgToken(),
      col: lastToken.column,
      line: lastToken.line,
      isEq: true,
      val: createDefaultVarInit(),
    };
    if (!["=", "\\in", "∈"].includes(peekAtAlgToken(1))) {
      hasDefaultInitialization = true;
      return declaration;
    }
    declaration.isEq = gobbleEqualOrIf();
    declaration.val = getExpr();
    if (declaration.val.tokens.length === 0) throw new PcalRuntimeError("NullPointerException");
    return declaration;
  };

  const getVarDecls = () => {
    gobbleVariables();
    const result: PcalVarDecl[] = [];
    const ends = ["begin", "{", "procedure", "process", "fair", "define", "macro"];
    while (!ends.includes(peekAtAlgToken(1))) {
      result.push(getVarDecl());
      gobbleCommaOrSemicolon();
    }
    return result;
  };

  const getPVarDecl = () => {
    const declaration: PcalPVarDecl = {
      ...createPcalBase(),
      kind: "PVarDecl",
      var: getAlgToken(),
      col: lastToken.column,
      line: lastToken.line,
      val: createDefaultVarInit(),
    };
    if (peekAtAlgToken(1) !== "=") {
      hasDefaultInitialization = true;
      return declaration;
    }
    gobbleThis("=");
    declaration.val = getExpr();
    if (declaration.val.tokens.length === 0) throw new PcalRuntimeError("NullPointerException");
    return declaration;
  };

  const getPVarDecls = () => {
    gobbleVariables();
    const result: PcalPVarDecl[] = [];
    while (!(peekAtAlgToken(1) === "begin" || peekAtAlgToken(1) === "{")) {
      result.push(getPVarDecl());
      gobbleCommaOrSemicolon();
    }
    return result;
  };

  const isLabelNext = () => {
    const keywords =
      "while if assert print else elsif either or end with when await skip call return goto";
    if (keywords.split(" ").includes(peekAtAlgToken(1))) return false;
    const rest = peekPcalReader(reader);
    return rest.length > 0 && rest[0] === ":" && !(rest.length > 1 && rest[1] === "=");
  };

  const getLabel = () => {
    if (!isLabelNext()) return "";
    const label = getAlgToken();
    if (session.isInMacro) throw createParsingError("A label may not appear in a macro.");
    if (label === "Done") throw createParsingError("Cannot use `Done' as a label.");
    if (label === "Error") throw createParsingError("Cannot use `Error' as a label.");
    gobbleThis(":");
    hasLabel = true;
    allLabels.add(label);
    const modifier = peekAtAlgToken(1);
    if (modifier !== "+" && modifier !== "-") return label;
    gobbleThis(modifier);
    (modifier === "+" ? plusLabels : minusLabels).push(label);
    shouldOmitPC = false;
    return label;
  };

  const getStmtSeq = (): PcalStmt[] => {
    const result: PcalStmt[] = [];
    const isEnd = (token: string) =>
      (!isCSyntax && ["end", "else", "elsif", "or"].includes(token)) ||
      (isCSyntax && token === "}");
    while (!isEnd(peekAtAlgToken(1))) result.push(...getCStmt());
    if (isCSyntax && result.length === 0) throw createParsingError("Empty statement list");
    return result;
  };

  const getCStmtSeq = (label: string) => {
    mustGobbleThis("{");
    const result = getStmtSeq();
    gobbleThis("}");
    gobbleThis(";");
    if (label !== "") {
      if (result[0].lbl !== "") throw new PcalError("Duplicate labeling of statement", result[0]);
      result[0].lbl = label;
    }
    return result;
  };

  const getCStmt = () => {
    const label = getLabel();
    if (isCSyntax && peekAtAlgToken(1) === "{") return getCStmtSeq(label);
    const statement = getStmt();
    statement.lbl = label;
    return [statement];
  };

  const getStmt = (): PcalStmt => {
    const next = peekAtAlgToken(1);
    if (next === "if") return getIf(0);
    if (next === "either") return getEither();
    if (next === "with") return getWith(0);
    if (next === "when" || next === "await") {
      mustGobbleThis(next);
      const col = lastToken.column;
      const line = lastToken.line;
      const exp = getExpr();
      if (exp.tokens.length === 0) throw new PcalRuntimeError("NullPointerException");
      gobbleThis(";");
      return { ...createPcalBase(), kind: "When", col, line, exp };
    }
    if (next === "print" || next === "assert") {
      mustGobbleThis(next);
      const col = lastToken.column;
      const line = lastToken.line;
      const exp = getExpr();
      if (exp.tokens.length === 0)
        throw createParsingError(`Empty expression in ${next} statement at `);
      gobbleThis(";");
      return {
        ...createPcalBase(),
        kind: next === "print" ? "PrintS" : "Assert",
        col,
        line,
        exp,
      };
    }
    if (next === "skip") {
      mustGobbleThis("skip");
      const skip: PcalStmt = {
        ...createPcalBase(),
        kind: "Skip",
        col: lastToken.column,
        line: lastToken.line,
      };
      gobbleThis(";");
      return skip;
    }
    if (next === "call") return getCallOrCallReturnOrCallGoto();
    if (next === "return") {
      mustGobbleThis("return");
      const result: PcalStmt = {
        ...createPcalBase(),
        kind: "Return",
        col: lastToken.column,
        line: lastToken.line,
        from: currentProcedure,
      };
      gobbleThis(";");
      return result;
    }
    if (next === "goto") {
      mustGobbleThis("goto");
      const col = lastToken.column;
      const line = lastToken.line;
      const target = getAlgToken();
      isGotoUsed = true;
      if (target === "Done" || target === '"Done"') isGotoDoneUsed = true;
      gobbleThis(";");
      return { ...createPcalBase(), kind: "Goto", col, line, to: target };
    }
    if (next === "while") return getWhile();
    if (peekPastAlgToken(1)[0] === "(") return getMacroCall();
    return getAssign();
  };

  const getWhile = (): PcalStmt => {
    mustGobbleThis("while");
    const col = lastToken.column;
    const line = lastToken.line;
    if (isCSyntax) gobbleThis("(");
    const test = getExpr();
    if (isCSyntax) gobbleThis(")");
    if (test.tokens.length === 0) throw createParsingError("Empty while test at ");
    if (!isCSyntax) gobbleThis("do");
    const unlabDo = isCSyntax ? getCStmt() : getStmtSeq();
    if (!isCSyntax) {
      gobbleThis("end");
      gobbleThis("while");
      gobbleThis(";");
    }
    if (unlabDo.length === 0) throw createParsingError("Missing body of while statement at");
    return { ...createPcalBase(), kind: "While", col, line, test, unlabDo, labDo: [] };
  };

  const getIf = (depth: number): PcalLabelIf => {
    mustGobbleThis(depth === 0 ? "if" : "elsif");
    const result: PcalLabelIf = {
      ...createPcalBase(),
      kind: "LabelIf",
      col: lastToken.column,
      line: lastToken.line,
      test: createPcalExpr(),
      unlabThen: [],
      labThen: [],
      unlabElse: [],
      labElse: [],
    };
    if (isCSyntax) gobbleThis("(");
    result.test = getExpr();
    if (isCSyntax) gobbleThis(")");
    if (result.test.tokens.length === 0) throw createParsingError("Empty if test at ");
    if (!isCSyntax) gobbleThis("then");
    result.unlabThen = isCSyntax ? getCStmt() : getStmtSeq();
    const next = peekAtAlgToken(1);
    if (next === "else") {
      mustGobbleThis("else");
      result.unlabElse = isCSyntax ? getCStmt() : getStmtSeq();
    }
    if (!isCSyntax && next === "elsif") result.unlabElse = [getIf(depth + 1)];
    if (!isCSyntax && !["else", "elsif", "end"].includes(next)) {
      throw createParsingError('Expecting "else", "elsif", or "end"');
    }
    if (!isCSyntax && depth === 0) {
      gobbleThis("end");
      gobbleThis("if");
      gobbleThis(";");
    }
    if (result.unlabElse.length === 0) {
      getElement(result.unlabThen, result.unlabThen.length - 1);
    }
    return result;
  };

  const getEither = () => {
    mustGobbleThis("either");
    const result: PcalLabelEither = {
      ...createPcalBase(),
      kind: "LabelEither",
      col: lastToken.column,
      line: lastToken.line,
      clauses: [],
    };
    for (;;) {
      const clause: PcalClause = {
        ...createPcalBase(),
        kind: "Clause",
        unlabOr: isCSyntax ? getCStmt() : getStmtSeq(),
        labOr: [],
      };
      if (clause.unlabOr.length === 0) {
        throw new PcalError("`either' statement with empty `or' clause", result);
      }
      result.clauses.push(clause);
      if (peekAtAlgToken(1) !== "or") break;
      mustGobbleThis("or");
    }
    if (!isCSyntax) {
      mustGobbleThis("end");
      gobbleThis("either");
      gobbleThis(";");
    }
    if (result.clauses.length === 1) throw new PcalError("`either' statement has no `or'", result);
    return result;
  };

  const getWith = (depth: number): PcalWith => {
    if (depth === 0) {
      gobbleThis("with");
      if (isCSyntax) gobbleThis("(");
    }
    const result: PcalWith = {
      ...createPcalBase(),
      kind: "With",
      col: lastToken.column,
      line: lastToken.line,
      var: getAlgToken(),
      isEq: true,
      exp: createPcalExpr(),
      Do: [],
    };
    result.isEq = gobbleEqualOrIf();
    result.exp = getExpr();
    if (!isCSyntax || peekAtAlgToken(1) !== ")") gobbleCommaOrSemicolon();
    if (result.exp.tokens.length === 0) throw createParsingError("Empty with expression at ");
    const isBlockBody = !isCSyntax && peekAtAlgToken(1) === "do";
    const isBraceBody = isCSyntax && peekAtAlgToken(1) === ")";
    if (isBlockBody) gobbleThis("do");
    if (isBraceBody) mustGobbleThis(")");
    result.Do = isBlockBody ? getStmtSeq() : isBraceBody ? getCStmt() : [getWith(depth + 1)];
    if (isBlockBody) {
      gobbleThis("end");
      gobbleThis("with");
      gobbleThis(";");
    }
    if (result.Do.length === 0) throw new PcalError("Missing body of with statement", result);
    return result;
  };

  const getSingleAssign = (): PcalSingleAssign => {
    const col = lookahead.columns[0] + 1;
    const line = lookahead.lines[0] + 1;
    const lhs: PcalLhs = {
      ...createPcalBase(),
      kind: "Lhs",
      col,
      line,
      var: getAlgToken(),
      sub: getExpr(),
    };
    gobbleThis(":=", "≔");
    const rhs = getExpr();
    if (rhs.tokens.length === 0)
      throw createParsingError("Empty right-hand side of assignment at ");
    return { ...createPcalBase(), kind: "SingleAssign", col, line, lhs, rhs };
  };

  const getAssign = () => {
    const result: PcalAssign = {
      ...createPcalBase(),
      kind: "Assign",
      col: lookahead.columns[0] + 1,
      line: lookahead.lines[0] + 1,
      ass: [getSingleAssign()],
    };
    while (peekAtAlgToken(1) === "||" || peekAtAlgToken(1) === "‖") {
      getAlgToken();
      // HACK: ParseAlgorithm.GetAssign replaces a later assignment's error with its own.
      try {
        result.ass.push(getSingleAssign());
      } catch (error) {
        if (!(error instanceof PcalError)) throw error;
        throw createParsingError("Bad assignment statement at ");
      }
    }
    gobbleThis(";");
    return result;
  };

  const getCallArgs = () => {
    const args: PcalExpr[] = [];
    if (peekPastAlgToken(0)[0] !== ")") {
      for (;;) {
        const innerArgument = getExpr();
        args.push(innerArgument);
        if (innerArgument.tokens.length === 0)
          throw createParsingError("Empty argument in call statement at ");
        if (peekAtAlgToken(1) === ")") break;
        gobbleThis(",");
      }
    }
    gobbleThis(")");
    gobbleThis(";");
    return args;
  };

  const getCall = () => {
    mustGobbleThis("call");
    const result: PcalCall = {
      ...createPcalBase(),
      kind: "Call",
      col: lastToken.column,
      line: lastToken.line,
      returnTo: "",
      to: getAlgToken(),
      args: [],
    };
    gobbleThis("(");
    result.args = getCallArgs();
    if (!proceduresCalled.includes(result.to)) proceduresCalled.push(result.to);
    return result;
  };

  const getCallOrCallReturnOrCallGoto = (): PcalStmt => {
    const call = getCall();
    if (peekAtAlgToken(1) === "return") {
      mustGobbleThis("return");
      gobbleThis(";");
      return {
        ...createPcalBase(),
        kind: "CallReturn",
        col: call.col,
        line: call.line,
        to: call.to,
        from: currentProcedure,
        args: call.args,
      };
    }
    if (peekAtAlgToken(1) !== "goto") return call;
    mustGobbleThis("goto");
    const result: PcalStmt = {
      ...createPcalBase(),
      kind: "CallGoto",
      col: call.col,
      line: call.line,
      to: call.to,
      after: getAlgToken(),
      args: call.args,
    };
    isGotoUsed = true;
    if (result.to === "Done" || result.to === '"Done"') isGotoDoneUsed = true;
    gobbleThis(";");
    return result;
  };

  const getMacroCall = () => {
    const result: PcalMacroCall = {
      ...createPcalBase(),
      kind: "MacroCall",
      name: getAlgToken(),
      col: lastToken.column,
      line: lastToken.line,
      args: [],
    };
    mustGobbleThis("(");
    result.args = getCallArgs();
    return result;
  };

  const getMacro = (macros: PcalMacro[]) => {
    session.isInMacro = true;
    mustGobbleThis("macro");
    const result: PcalMacro = {
      ...createPcalBase(),
      kind: "Macro",
      col: lastToken.column,
      line: lastToken.line,
      name: getAlgToken(),
      params: [],
      body: [],
    };
    gobbleThis("(");
    while (peekAtAlgToken(1) !== ")") {
      if (result.params.length > 0) gobbleThis(",");
      result.params.push(getAlgToken());
    }
    mustGobbleThis(")");
    gobbleBeginOrLeftBrace();
    result.body = getStmtSeq();
    gobbleEndOrRightBrace("macro");
    if (peekAtAlgToken(1) === ";") getAlgToken();
    expandMacrosInStmtSeq(result.body, macros);
    session.isInMacro = false;
    return result;
  };

  const getProcedure = () => {
    gobbleThis("procedure");
    const result: PcalProcedure = {
      ...createPcalBase(),
      kind: "Procedure",
      col: lastToken.column,
      line: lastToken.line,
      name: getAlgToken(),
      minusLabels: [],
      plusLabels: [],
      proceduresCalled: [],
      params: [],
      decls: [],
      body: [],
    };
    currentProcedure = result.name;
    plusLabels = [];
    minusLabels = [];
    proceduresCalled = [];
    gobbleThis("(");
    while (peekAtAlgToken(1) !== ")") {
      if (result.params.length > 0) gobbleThis(",");
      result.params.push(getPVarDecl());
    }
    mustGobbleThis(")");
    if (!(peekAtAlgToken(1) === "begin" || peekAtAlgToken(1) === "{")) {
      result.decls = getPVarDecls();
    }
    gobbleBeginOrLeftBrace();
    result.body = getStmtSeq();
    gobbleEndOrRightBrace("procedure");
    if (peekAtAlgToken(1) === ";") getAlgToken();
    currentProcedure = undefined;
    result.plusLabels = plusLabels;
    result.minusLabels = minusLabels;
    result.proceduresCalled = proceduresCalled;
    return result;
  };

  const getProcess = (): PcalProcess => {
    gobbleThis("process");
    const col = lastToken.column;
    const line = lastToken.line;
    if (isCSyntax) gobbleThis("(");
    const name = getAlgToken();
    const isEq = gobbleEqualOrIf();
    const id = getExpr();
    plusLabels = [];
    minusLabels = [];
    proceduresCalled = [];
    if (isCSyntax) gobbleThis(")");
    if (id.tokens.length === 0) throw createParsingError("Empty process id at ");
    const decls = peekAtAlgToken(1) === "begin" || peekAtAlgToken(1) === "{" ? [] : getVarDecls();
    gobbleBeginOrLeftBrace();
    const body = getStmtSeq();
    gobbleEndOrRightBrace("process");
    if (peekAtAlgToken(1) === ";") getAlgToken();
    return {
      ...createPcalBase(),
      kind: "Process",
      col,
      line,
      name,
      fairness: 0,
      minusLabels,
      plusLabels,
      proceduresCalled,
      isEq,
      id,
      decls,
      body,
    };
  };

  const getUnusedLabel = (): string => {
    const label = `${params.labelRoot}${nextLabelNum}`;
    nextLabelNum += 1;
    return allLabels.has(label) ? getUnusedLabel() : label;
  };

  const ensureLabel = (statement: PcalStmt) => {
    if (statement.lbl !== "") return;
    statement.lbl = getUnusedLabel();
    addedLabels.push(statement.lbl);
    addedLabelsLocs.push(getPcalLocation(statement));
  };

  const addLabels = (
    stmts: PcalStmt[],
    isFirstLabeled: boolean,
    isInWith: boolean,
    inAssigned: string[],
    outAssigned: string[],
  ): boolean => {
    copyInto(inAssigned, outAssigned);
    let isNextLabeled = isFirstLabeled;
    let hasStepLabel = false;
    const startStep = (statement: PcalStmt) => {
      ensureLabel(statement);
      hasStepLabel = true;
      outAssigned.length = 0;
    };
    for (const innerStatement of stmts) {
      if (innerStatement.lbl !== "") {
        hasStepLabel = true;
        outAssigned.length = 0;
        if (isInWith) throw new PcalError("Label in `with' statement", innerStatement);
      }
      if (isNextLabeled) {
        if (isInWith) {
          throw new PcalError(
            "Statement follows `call' or `return' inside a `with' statement.",
            innerStatement,
          );
        }
        startStep(innerStatement);
        isNextLabeled = false;
      }
      switch (innerStatement.kind) {
        case "LabelIf": {
          const thenAssigned: string[] = [];
          const elseAssigned: string[] = [];
          const isThenLabeled = addLabels(
            innerStatement.unlabThen,
            false,
            isInWith,
            outAssigned,
            thenAssigned,
          );
          isNextLabeled =
            addLabels(innerStatement.unlabElse, false, isInWith, outAssigned, elseAssigned) ||
            isThenLabeled;
          copyInto(getUnion(thenAssigned, elseAssigned), outAssigned);
          continue;
        }
        case "LabelEither": {
          const eitherAssigned: string[] = [];
          for (const clause of innerStatement.clauses) {
            const orAssigned: string[] = [];
            isNextLabeled =
              addLabels(clause.unlabOr, false, isInWith, outAssigned, orAssigned) || isNextLabeled;
            copyInto(getUnion(orAssigned, eitherAssigned), eitherAssigned);
          }
          copyInto(eitherAssigned, outAssigned);
          continue;
        }
        case "While":
          if (isInWith) throw new PcalError("`while' inside a `with' statement", innerStatement);
          startStep(innerStatement);
          addLabels(innerStatement.unlabDo, false, false, outAssigned, []);
          isNextLabeled = false;
          continue;
        case "With": {
          const withAssigned: string[] = [];
          isNextLabeled = addLabels(
            innerStatement.Do,
            false,
            true,
            isInWith ? [...inAssigned] : [],
            withAssigned,
          );
          copyInto(withAssigned, outAssigned);
          if (!isInWith && !isDisjoint(inAssigned, outAssigned)) startStep(innerStatement);
          continue;
        }
      }
      const isCall = innerStatement.kind === "Call" || innerStatement.kind === "CallGoto";
      const isReturn = innerStatement.kind === "Return" || innerStatement.kind === "CallReturn";
      const assigned =
        innerStatement.kind === "Assign"
          ? getUnion(
              [],
              innerStatement.ass.map((assign) => assign.lhs.var),
            )
          : isCall || isReturn
            ? [
                "stack",
                ...(isReturn || innerStatement.to === currentProcedure
                  ? procedures.flatMap((procedure) =>
                      [...procedure.params, ...procedure.decls].map(
                        (declaration) => declaration.var,
                      ),
                    )
                  : []),
              ]
            : [];
      isNextLabeled = isCall || isReturn || innerStatement.kind === "Goto";
      if (isDisjoint(outAssigned, assigned)) {
        copyInto(getUnion(outAssigned, assigned), outAssigned);
        continue;
      }
      if (isInWith) {
        throw new PcalError(
          innerStatement.kind === "Assign"
            ? "Second assignment to same variable inside a `with' statement"
            : "Call or return makes second assignment to a variable inside a `with' statement",
          innerStatement,
        );
      }
      startStep(innerStatement);
      copyInto(assigned, outAssigned);
    }
    return hasStepLabel || isNextLabeled;
  };

  const fixStmtSeq = (stmts: PcalStmt[]) => {
    const split = (sequence: PcalStmt[]) => {
      const index = sequence.findIndex((statement) => statement.lbl !== "");
      const unlabeled = index === -1 ? sequence : sequence.slice(0, index);
      fixStmtSeq(unlabeled);
      return { unlabeled, labeled: makeLabeledStmts(index === -1 ? [] : sequence.slice(index)) };
    };
    for (const statement of stmts) {
      switch (statement.kind) {
        case "LabelIf": {
          const thenParts = split(statement.unlabThen);
          statement.unlabThen = thenParts.unlabeled;
          statement.labThen = thenParts.labeled;
          const elseParts = split(statement.unlabElse);
          statement.unlabElse = elseParts.unlabeled;
          statement.labElse = elseParts.labeled;
          continue;
        }
        case "LabelEither":
          for (const clause of statement.clauses) {
            const parts = split(clause.unlabOr);
            clause.unlabOr = parts.unlabeled;
            clause.labOr = parts.labeled;
          }
          continue;
        case "While": {
          const parts = split(statement.unlabDo);
          statement.unlabDo = parts.unlabeled;
          statement.labDo = parts.labeled;
        }
      }
    }
  };

  const makeLabeledStmts = (stmts: PcalStmt[]) => {
    const result: PcalLabeledStmt[] = [];
    for (const statement of stmts) {
      if (statement.lbl === "" && result.length > 0) {
        result[result.length - 1].stmts.push(statement);
        continue;
      }
      if (statement.lbl === "") {
        throw new PcalBugError("Failure of assertion: Missing Label in MakeLabeledStmtSeq");
      }
      result.push({
        ...createPcalBase(),
        kind: "LabeledStmt",
        col: statement.col,
        line: statement.line,
        macroCol: statement.macroCol,
        macroLine: statement.macroLine,
        label: statement.lbl,
        stmts: [statement],
      });
    }
    for (const labeled of result) fixStmtSeq(labeled.stmts);
    return result;
  };

  const classifyStmt = (stmts: PcalStmt[], index: number): number => {
    const node = stmts[index];
    switch (node.kind) {
      case "LabelIf": {
        const thenClass = classifyStmtSeq(node.unlabThen);
        for (const statement of node.labThen) classifyStmtSeq(statement.stmts);
        const elseClass = classifyStmtSeq(node.unlabElse);
        for (const statement of node.labElse) classifyStmtSeq(statement.stmts);
        const isLabeled = node.labThen.length > 0 || node.labElse.length > 0;
        if (isLabeled || thenClass === 2 || elseClass === 2) return 2;
        stmts[index] = {
          ...createPcalBase(),
          kind: "If",
          test: node.test,
          Then: node.unlabThen,
          Else: node.unlabElse,
        };
        return thenClass + elseClass > 0 ? 1 : 0;
      }
      case "LabelEither": {
        const eitherClass = node.clauses.reduce((result, clause) => {
          const unlabeledClass = Math.max(result, classifyStmtSeq(clause.unlabOr));
          for (const statement of clause.labOr) classifyStmtSeq(statement.stmts);
          return clause.labOr.length > 0 ? 2 : unlabeledClass;
        }, 0);
        if (eitherClass === 2) return 2;
        stmts[index] = {
          ...createPcalBase(),
          kind: "Either",
          ors: node.clauses.map((clause) => clause.unlabOr),
        };
        return eitherClass;
      }
      case "With": {
        const withClass = classifyStmtSeq(node.Do);
        if (withClass === 2) {
          throw new PcalError(
            `with statement at ${getPcalLocation(node)} contains a labeled statement`,
          );
        }
        return withClass;
      }
      case "While":
        if (index !== 0) {
          throw new PcalBugError(
            "ParseAlgorithm.ClassifyStmtSeq encountered `while' not at beginning of StmtSeq.",
          );
        }
        classifyStmtSeq(node.unlabDo);
        for (const statement of node.labDo) classifyStmtSeq(statement.stmts);
        return 0;
      case "Call":
        return stmts[index + 1]?.kind === "Return" ? 0 : 1;
      case "Return":
      case "CallReturn":
        if (currentProcedure === undefined) {
          throw new PcalError(`return statement not in a procedure at ${getPcalLocation(node)}`);
        }
        return 1;
      case "Goto":
      case "CallGoto":
        return 1;
      case "Assign":
      case "When":
      case "PrintS":
      case "Assert":
      case "Skip":
      case "MacroCall":
        return 0;
      default:
        throw new PcalBugError(
          `ParseAlgorithm.ClassifyStmtSeq encountered the unexpected statement type ${node.kind}`,
        );
    }
  };

  const classifyStmtSeq = (stmts: PcalStmt[]): number => {
    for (let index = 0; index < stmts.length; index++) {
      const stmtClass = classifyStmt(stmts, index);
      if (stmtClass === 0) continue;
      if (index === stmts.length - 1) return stmtClass;
      throw new PcalBugError(
        `Translator discovered later than it should have  that\n  Statement at ${getPcalLocation(stmts[index + 1])} must have a label`,
      );
    }
    return 0;
  };

  const makeLabeledStmtSeq = (stmts: PcalStmt[]) => {
    addLabels(stmts, true, false, [], []);
    const result = makeLabeledStmts(stmts);
    for (const statement of result) classifyStmtSeq(statement.stmts);
    return result;
  };

  const substituteInStmt = (
    innerStatement: PcalStmt,
    args: PcalExpr[],
    names: string[],
    macroLine: number,
    macroCol: number,
  ): PcalStmt => {
    const substitute = (expression: PcalExpr) => getSubstitutedPcalExpr(expression, args, names);
    const substituteAll = (stmts: PcalStmt[]) =>
      stmts.map((inner) => substituteInStmt(inner, args, names, macroLine, macroCol));
    const substituteLabeled = (stmts: PcalLabeledStmt[]) =>
      stmts.map((inner): PcalLabeledStmt => ({
        ...createPcalBase(),
        kind: "LabeledStmt",
        label: inner.label,
        stmts: inner.stmts.map((labeled) => substituteInStmt(labeled, args, names, -1, 0)),
      }));
    const base = {
      ...createPcalBase(),
      col: innerStatement.col,
      line: innerStatement.line,
      macroCol: macroLine > 0 ? macroCol : innerStatement.macroCol,
      macroLine: macroLine > 0 ? macroLine : innerStatement.macroLine,
    };
    switch (innerStatement.kind) {
      case "Assign":
        return {
          ...base,
          kind: "Assign",
          ass: innerStatement.ass.map((assign) =>
            substituteInSingleAssign(assign, args, names, macroLine, macroCol),
          ),
        };
      case "If":
        return {
          ...base,
          kind: "If",
          test: substitute(innerStatement.test),
          Then: substituteAll(innerStatement.Then),
          Else: substituteAll(innerStatement.Else),
        };
      case "Either":
        return { ...base, kind: "Either", ors: innerStatement.ors.map(substituteAll) };
      case "With":
        return {
          ...base,
          kind: "With",
          var: innerStatement.var,
          isEq: innerStatement.isEq,
          exp: substitute(innerStatement.exp),
          Do: substituteAll(innerStatement.Do),
        };
      case "When":
      case "Assert":
      case "PrintS":
        return { ...base, kind: innerStatement.kind, exp: substitute(innerStatement.exp) };
      case "Skip":
        return {
          ...base,
          kind: "Skip",
          macroCol: macroLine > 0 ? macroCol : 0,
          macroLine: macroLine > 0 ? macroLine : -1,
        };
      case "While":
        return {
          ...base,
          kind: "While",
          test: substitute(innerStatement.test),
          unlabDo: substituteAll(innerStatement.unlabDo),
          labDo: substituteLabeled(innerStatement.labDo),
        };
      case "LabelIf":
        return {
          ...base,
          kind: "LabelIf",
          test: substitute(innerStatement.test),
          unlabThen: substituteAll(innerStatement.unlabThen),
          labThen: substituteLabeled(innerStatement.labThen),
          unlabElse: substituteAll(innerStatement.unlabElse),
          labElse: substituteLabeled(innerStatement.labElse),
        };
      case "LabelEither":
        return {
          ...base,
          kind: "LabelEither",
          clauses: innerStatement.clauses.map((clause): PcalClause => ({
            ...createPcalBase(),
            kind: "Clause",
            labOr: substituteLabeled(clause.labOr),
            unlabOr: substituteAll(clause.unlabOr),
          })),
        };
      case "Call":
        return {
          ...base,
          kind: "Call",
          to: innerStatement.to,
          returnTo: innerStatement.returnTo,
          args: substitutePcalExprs(innerStatement.args, args, names),
        };
      case "Return":
        return { ...base, kind: "Return", from: innerStatement.from };
      case "CallReturn":
        return {
          ...base,
          kind: "CallReturn",
          to: innerStatement.to,
          from: innerStatement.from,
          args: substitutePcalExprs(innerStatement.args, args, names),
        };
      case "CallGoto":
        return {
          ...base,
          kind: "CallGoto",
          to: innerStatement.to,
          after: innerStatement.after,
          args: substitutePcalExprs(innerStatement.args, args, names),
        };
      case "Goto":
        return { ...base, kind: "Goto", to: innerStatement.to };
      default:
        throw new PcalBugError(
          `Found unexpected statement type in macro at${getPcalLocation(innerStatement)}`,
        );
    }
  };

  const substituteInSingleAssign = (
    assign: PcalSingleAssign,
    args: PcalExpr[],
    names: string[],
    macroLine: number,
    macroCol: number,
  ) => {
    const rhs = getSubstitutedPcalExpr(assign.rhs, args, names);
    const lhs: PcalLhs = {
      ...createPcalBase(),
      kind: "Lhs",
      var: assign.lhs.var,
      sub:
        assign.lhs.sub.tokens.length === 0
          ? assign.lhs.sub
          : getSubstitutedPcalExpr(assign.lhs.sub, args, names),
    };
    const result: PcalSingleAssign = {
      ...createPcalBase(),
      kind: "SingleAssign",
      col: assign.col,
      line: assign.line,
      macroCol: macroLine > 0 ? macroCol : assign.macroCol,
      macroLine: macroLine > 0 ? macroLine : assign.macroLine,
      lhs,
      rhs,
    };
    const index = names.indexOf(lhs.var);
    if (index === -1) return result;
    const argument = args[index];
    const varToken = getPcalTokenAt(argument, { line: 0, item: 0 });
    if (varToken.type !== PCAL_TOKEN.ident) {
      throw new PcalError(
        `Macro expansion substitutes \`${varToken.string}' for assignment variable\n    at ${getPcalLocation(result)}`,
      );
    }
    lhs.var = varToken.string;
    if (stepPcalCoord(argument, { line: 0, item: 0 }, 1) === undefined) return result;
    const copy = clonePcalExpr(argument);
    copy.tokens[0].splice(0, 1);
    normalizePcalExpr(copy);
    if (lhs.sub.tokens.length === 0) lhs.sub = copy;
    else prependPcalExpr(lhs.sub, copy, 0);
    return result;
  };

  const expandMacrosInStmtSeq = (stmts: PcalStmt[], macros: PcalMacro[]) => {
    const expanded = stmts.flatMap((node) => {
      switch (node.kind) {
        case "LabelIf":
          expandMacrosInStmtSeq(node.unlabThen, macros);
          expandMacrosInStmtSeq(node.unlabElse, macros);
          return [node];
        case "LabelEither":
          for (const clause of node.clauses) expandMacrosInStmtSeq(clause.unlabOr, macros);
          return [node];
        case "With":
          expandMacrosInStmtSeq(node.Do, macros);
          return [node];
        case "While":
          expandMacrosInStmtSeq(node.unlabDo, macros);
          return [node];
        case "MacroCall":
          return expandMacroCall(node, macros);
        default:
          return [node];
      }
    });
    stmts.splice(0, stmts.length, ...expanded);
  };

  const expandMacroCall = (call: PcalMacroCall, macros: PcalMacro[]) => {
    const definition = macros.findLast((macro) => macro.name === call.name);
    if (definition === undefined) {
      throw new PcalError(`Macro ${call.name} undefined,\n    at ${getPcalLocation(call)}`);
    }
    if (definition.params.length !== call.args.length) {
      throw new PcalError(
        `Macro ${call.name} called with wrong number of arguments at \n    ${getPcalLocation(call)}`,
      );
    }
    const result = definition.body.map((statement) =>
      substituteInStmt(statement, call.args, definition.params, call.line, call.col),
    );
    if (result.length > 0) result[0].lbl = call.lbl;
    return result;
  };

  const checkForDuplicateMacros = (macros: PcalMacro[]) => {
    for (let index = 0; index < macros.length; index++) {
      const name = macros[index].name;
      for (let other = index + 1; other < macros.length; other++) {
        if (name === macros[other].name) {
          throw new PcalError(`Multiple definitions of macro name \`${name}'`);
        }
      }
    }
  };

  const checkBody = (body: PcalStmt[]) => {
    if (body.length === 0) return;
    const keepPC = () => {
      shouldOmitPC = false;
    };
    const labeled = body[0];
    if (body.length > 1 || labeled.kind !== "LabeledStmt") return keepPC();
    if (labeled.stmts.length === 0) return;
    const whileStmt = labeled.stmts[0];
    if (labeled.stmts.length > 1 || whileStmt.kind !== "While") return keepPC();
    if (!isOneTokenPcalExpr(whileStmt.test) || whileStmt.test.tokens[0][0].string !== "TRUE") {
      return keepPC();
    }
    if (whileStmt.labDo.length > 0) shouldOmitPC = false;
    const hasLabeled = whileStmt.unlabDo.some((statement) =>
      ["LabelIf", "LabelEither", "LabeledStmt"].includes(statement.kind),
    );
    if (hasLabeled) shouldOmitPC = false;
  };

  const throwAddedLabels = (): never => {
    const header =
      addedLabels.length > 1
        ? "Missing labels at the following locations:"
        : "Missing label at the following location:";
    throw new PcalError([header, ...addedLabelsLocs].join("\n     "));
  };

  const fixProcedures = (macros: PcalMacro[]) => {
    for (const procedure of procedures) {
      currentProcedure = procedure.name;
      expandMacrosInStmtSeq(procedure.body, macros);
      procedure.body = makeLabeledStmtSeq(procedure.body);
    }
  };

  const parse = (): PcalAlgorithm => {
    if (isFairAlgorithm && getAlgToken() !== "algorithm") {
      throw createParsingError("`--fair' not followed by `algorithm'");
    }
    const name = getAlgToken();
    isCSyntax = peekAtAlgToken(1) === "{";
    if (isCSyntax) mustGobbleThis("{");
    const decls =
      peekAtAlgToken(1) === "variable" || peekAtAlgToken(1) === "variables" ? getVarDecls() : [];
    let defs = createPcalExpr();
    if (peekAtAlgToken(1) === "define") {
      mustGobbleThis("define");
      if (isCSyntax) gobbleThis("{");
      defs = getExpr(true);
      gobbleEndOrRightBrace("define");
      gobbleThis(";");
    }
    const macros: PcalMacro[] = [];
    while (peekAtAlgToken(1) === "macro") macros.push(getMacro(macros));
    while (peekAtAlgToken(1) === "procedure") {
      procedures.push(getProcedure());
      shouldOmitPC = false;
    }
    const isMultiprocess =
      (peekAtAlgToken(1) === "fair" &&
        (peekAtAlgToken(2) === "process" ||
          (peekAtAlgToken(2) === "+" && peekAtAlgToken(3) === "process"))) ||
      peekAtAlgToken(1) === "process";
    if (isMultiprocess) {
      const procs: PcalProcess[] = [];
      while (peekAtAlgToken(1) === "fair" || peekAtAlgToken(1) === "process") {
        const isFair = peekAtAlgToken(1) === "fair";
        if (isFair) mustGobbleThis("fair");
        const isStronglyFair = isFair && peekAtAlgToken(1) === "+";
        if (isStronglyFair) mustGobbleThis("+");
        const fairness =
          isStronglyFair || (!isFair && params.fairnessOption === "sf")
            ? 2
            : isFair || params.fairnessOption === "wf"
              ? 1
              : 0;
        procs.push({ ...getProcess(), fairness });
      }
      gobbleEndOrRightBrace("algorithm");
      checkForDuplicateMacros(macros);
      for (const proc of procs) {
        expandMacrosInStmtSeq(proc.body, macros);
        proc.body = makeLabeledStmtSeq(proc.body);
        checkBody(proc.body);
      }
      fixProcedures(macros);
      if (addedLabels.length > 0) {
        if (!params.labelFlag) throwAddedLabels();
        session.log("Labels added.");
      }
      if (isGotoDoneUsed || isGotoUsed) shouldOmitPC = false;
      return {
        ...createPcalBase(),
        kind: "Multiprocess",
        name,
        decls,
        defs,
        prcds: procedures,
        procs,
      };
    }
    if (params.inputVersionNumber === 1500 && peekAtAlgToken(1) === "fair") {
      gobbleThis("fair");
      if (peekAtAlgToken(1) === "+") gobbleThis("+");
      params.fairnessOption = "wf";
    }
    if (isFairAlgorithm) {
      if (!["", "wf", "wfNext"].includes(params.fairnessOption)) {
        session.log(`Warning: Option \`${params.fairnessOption}' specified for --fair algorithm.`);
      }
      params.fairnessOption = "wf";
    }
    gobbleBeginOrLeftBrace();
    const body = getStmtSeq();
    checkForDuplicateMacros(macros);
    expandMacrosInStmtSeq(body, macros);
    fixProcedures(macros);
    if (isCSyntax) gobbleThis("}");
    gobbleEndOrRightBrace("algorithm");
    const labeledBody = makeLabeledStmtSeq(body);
    if (addedLabels.length > 0) {
      if (hasLabel && !params.labelFlag) throwAddedLabels();
      session.log("Labels added.");
    }
    if (isGotoUsed || isGotoDoneUsed) shouldOmitPC = false;
    checkBody(labeledBody);
    return {
      ...createPcalBase(),
      kind: "Uniprocess",
      name,
      decls,
      defs,
      prcds: procedures,
      body: labeledBody,
    };
  };

  // HACK: getAlgorithm turns any RuntimeException into a parsing error at the last token.
  try {
    const ast = parse();
    return { ast, shouldOmitPC, hasDefaultInitialization };
  } catch (error) {
    if (!(error instanceof PcalRuntimeError)) throw error;
    throw createParsingError("Unknown error at or before");
  }
};
