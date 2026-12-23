import type { Locus } from "./obligations/expression.ts"

export class TlaError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause })
    this.name = "TlaError"
  }
}

export interface SyntaxFailure {
  reason: string
  line: number
  column: number
  isEnd: boolean
  proof?: { stop: { line: number; column: number }; exception: string; printed: string } | undefined
}

export interface SanyError {
  location: string
  message: string
}

interface SanyReport {
  errors: Array<SanyError>
  warnings: Array<SanyError>
  isFatal: boolean
  parseError?: string | undefined
}

export class TlaSyntaxError extends TlaError {
  failure: SyntaxFailure | undefined
  sany: SanyReport | undefined

  constructor(message: string, cause?: unknown, failure?: SyntaxFailure, sany?: SanyReport) {
    super(message, cause)
    this.name = "TlaSyntaxError"
    this.failure = failure
    this.sany = sany
  }
}

interface TlapmReport {
  failure?: string | undefined
  exception?: string | undefined
  locus?: Locus | undefined
}

export class TlaProofError extends TlaError {
  failure: string | undefined
  exception: string
  locus: Locus | undefined

  constructor(message: string, report: TlapmReport = {}) {
    super(message)
    this.locus = report.locus
    this.name = "TlaProofError"
    this.failure = report.exception === undefined ? (report.failure ?? message) : undefined
    this.exception = report.exception ?? `Failure(${JSON.stringify(this.failure)})`
  }
}

export class TlapmBugError extends TlaProofError {
  constructor(exception = "Assert_failure") {
    super("Oops, this seems to be a bug in TLAPM.", { exception })
  }
}

export class TlaProverError extends TlaError {
  constructor(message: string, cause?: unknown) {
    super(message, cause)
    this.name = "TlaProverError"
  }
}

export class TlaUnsupportedError extends TlaError {
  constructor(message: string, cause?: unknown) {
    super(message, cause)
    this.name = "TlaUnsupportedError"
  }
}
