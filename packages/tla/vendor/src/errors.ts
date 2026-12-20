import type ts from "@typescript/typescript6";
import type { SourceRange } from "./ast";
import type { Locus } from "./obligations/expression";

// V8 words a stack overflow without the period that Bun's JavaScriptCore ends it with.
export const isStackOverflow = (error: unknown) =>
  (error instanceof RangeError && /^Maximum call stack size exceeded\.?$/.test(error.message)) ||
  (error instanceof SyntaxError && error.message.endsWith(": Stack overflow"));

export const getErrorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : undefined;

export class TlaError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "TlaError";
  }
}

export interface SyntaxFailure {
  reason: string;
  line: number;
  column: number;
  isEnd: boolean;
  proof?: { stop: { line: number; column: number }; exception: string; printed: string };
}

export interface SanyError {
  location: string;
  message: string;
}

// SANY drops an error it already has only when the codes match too, so two errors can share text.
export interface CodedSanyError extends SanyError {
  code?: string;
}

interface SanyReport {
  errors: SanyError[];
  warnings: SanyError[];
  isFatal: boolean;
  parseError?: string;
}

export class TlaSyntaxError extends TlaError {
  failure: SyntaxFailure | undefined;
  sany: SanyReport | undefined;

  constructor(message: string, cause?: unknown, failure?: SyntaxFailure, sany?: SanyReport) {
    super(message, cause);
    this.name = "TlaSyntaxError";
    this.failure = failure;
    this.sany = sany;
  }
}

export class TlaSanyFatalError extends TlaSyntaxError {
  location: string | undefined;
  parseError: string | undefined;

  constructor(message: string, location: string | undefined, parseError?: string) {
    super(message);
    this.location = location;
    this.parseError = parseError;
  }
}

export class TlaMissingModuleError extends TlaSanyFatalError {
  constructor(name: string, importer: string | undefined, location: string | undefined) {
    super(`Cannot find source file for module ${name} imported in module ${importer}.`, location);
  }
}

interface SanyErrorOptions {
  isFatal?: boolean;
  parseError?: string;
  warnings?: SanyError[];
}

export const createSanyError = (errors: SanyError[], options: SanyErrorOptions = {}) =>
  new TlaSyntaxError(
    errors.map((error) => `${error.location}\n\n${error.message}`).join("\n\n"),
    undefined,
    undefined,
    {
      errors,
      warnings: options.warnings ?? [],
      isFatal: options.isFatal ?? false,
      parseError: options.parseError,
    },
  );

export const createMissingModuleError = (name: string, importer: string | undefined) =>
  createSanyError(
    [
      {
        location: `In module ${importer}`,
        message: `Cannot find source file for module ${name} imported in module ${importer}.`,
      },
    ],
    { isFatal: true },
  );

export const formatSanyWarnings = (warnings: SanyError[]) =>
  `*** Warnings: ${warnings.length}\n\n${warnings.map((warning) => `${warning.location}\n\n${warning.message}\n\n\n`).join("\n")}`;

export const formatRange = (range: SourceRange) =>
  `line ${range.start.line}, col ${range.start.column} to line ${range.end.line}, col ${range.end.column} of module ${range.module}`;

export const createSemanticError = (message: string, range: SourceRange) =>
  createSanyError([{ location: formatRange(range), message }]);

interface TlapmReport {
  failure?: string;
  exception?: string;
  locus?: Locus;
}

export class TlaProofError extends TlaError {
  failure: string | undefined;
  exception: string;
  locus: Locus | undefined;

  constructor(message: string, report: TlapmReport = {}) {
    super(message);
    this.locus = report.locus;
    this.name = "TlaProofError";
    this.failure = report.exception === undefined ? (report.failure ?? message) : undefined;
    this.exception = report.exception ?? `Failure(${JSON.stringify(this.failure)})`;
  }
}

export class TlapmBugError extends TlaProofError {
  constructor(exception = "Assert_failure") {
    super("Oops, this seems to be a bug in TLAPM.", { exception });
  }
}

export class TlaProverError extends TlaError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "TlaProverError";
  }
}

export class TlaMethodError extends TlaProverError {
  readonly locus: Locus | undefined;

  constructor(message: string, locus: Locus | undefined) {
    super(message);
    this.name = "TlaMethodError";
    this.locus = locus;
  }
}

export class TlaZenonError extends TlaError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "TlaZenonError";
  }
}

type IsabelleException = "ERROR" | "TERM" | "TYPE" | "THM" | "Interrupt";

// Not an Error, so V8 captures no stack trace: Isabelle's tactics raise these millions of times per proof.
export class TlaIsabelleError {
  readonly name = "TlaIsabelleError";
  readonly exception: IsabelleException;
  readonly message: string;

  constructor(exception: IsabelleException, message: string) {
    this.exception = exception;
    this.message = message;
  }
}

export const isIsabelleError = (error: unknown, exception: IsabelleException): boolean =>
  error instanceof TlaIsabelleError && error.exception === exception;

export class TlaUnsupportedError extends TlaError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "TlaUnsupportedError";
  }
}

export class SmtUnsupportedError extends TlaError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "SmtUnsupportedError";
  }
}

export class SmtCanceledError extends TlaError {
  constructor() {
    super("the SMT solver was canceled");
    this.name = "SmtCanceledError";
  }
}

export class SmtMemoryOutError extends TlaError {
  constructor() {
    super("out of memory");
    this.name = "SmtMemoryOutError";
  }
}

// V8's limits of 2^30 BigInt bits, 2^29 - 24 chars and 2^27 elements, where Z3 under 1 GB runs out of memory.
const V8_SIZE_LIMIT_MESSAGES = new Set([
  "Maximum BigInt size exceeded",
  "Invalid string length",
  "Invalid array length",
]);

export const toSmtMemoryOutError = (error: unknown) =>
  error instanceof RangeError && V8_SIZE_LIMIT_MESSAGES.has(error.message)
    ? new SmtMemoryOutError()
    : error;

export class SmtRewriterCanceledError extends SmtCanceledError {
  constructor() {
    super();
    this.name = "SmtRewriterCanceledError";
  }
}

export class SmtSatCanceledError extends SmtCanceledError {
  constructor() {
    super();
    this.name = "SmtSatCanceledError";
  }
}

export class SmtTacticError extends TlaError {
  constructor(message: string) {
    super(message);
    this.name = "SmtTacticError";
  }
}

export class SmtDefaultError extends TlaError {
  constructor(message: string) {
    super(message);
    this.name = "SmtDefaultError";
  }
}

export class SmtInvariantError extends TlaError {
  constructor(message: string) {
    super(message);
    this.name = "SmtInvariantError";
  }
}

export class NlsatUnsupportedError extends TlaError {
  constructor(reason: string) {
    super(`nlsat does not implement ${reason}`);
    this.name = "NlsatUnsupportedError";
  }
}

export class PddMemoryOutError extends TlaError {
  constructor() {
    super("the pdd manager ran out of nodes");
    this.name = "PddMemoryOutError";
  }
}

export interface SmtPosition {
  line: number;
  column: number;
}

export class SmtParseError extends TlaError {
  line: number;
  column: number;

  constructor(message: string, position: SmtPosition) {
    super(message);
    this.name = "SmtParseError";
    this.line = position.line;
    this.column = position.column;
  }
}

export class TlaTypeScriptError extends TlaError {
  constructor(message: string, node?: ts.Node, start = node?.getStart() ?? 0) {
    const sourceFile = node?.getSourceFile();
    const position = sourceFile?.getLineAndCharacterOfPosition(start);
    super(
      sourceFile === undefined || position === undefined
        ? message
        : `${sourceFile.fileName}:${position.line + 1}:${position.character + 1} ${message}`,
    );
    this.name = "TlaTypeScriptError";
  }
}

export class TlaStrippingError extends TlaTypeScriptError {
  code: string;
  reason: string;
  fileName: string;
  start: number;
  end: number;
  constructor(code: string, reason: string, node: ts.Node, start: number, end: number) {
    super(`SyntaxError [${code}]: ${reason}`, node);
    this.name = "TlaStrippingError";
    this.code = code;
    this.reason = reason;
    this.fileName = node.getSourceFile().fileName;
    this.start = start;
    this.end = end;
  }
}

export interface TypelessModule {
  path: string;
  manifest: string;
}

export class TlaLinkError extends TlaTypeScriptError {
  stderr: string;
  typelessModules: readonly TypelessModule[];
  constructor(message: string, stderr: string, typelessModules: readonly TypelessModule[]) {
    super(message);
    this.name = "TlaLinkError";
    this.stderr = stderr;
    this.typelessModules = typelessModules;
  }
}

export class TlaCommonJsLoadError extends TlaTypeScriptError {
  constructor(message: string) {
    super(message);
    this.name = "TlaCommonJsLoadError";
  }
}

export class TlaGraphError extends TlaError {
  constructor(message: string) {
    super(message);
    this.name = "TlaGraphError";
  }
}

export class TlaInvariantError extends TlaError {
  constructor(message: string) {
    super(message);
    this.name = "TlaInvariantError";
  }
}
