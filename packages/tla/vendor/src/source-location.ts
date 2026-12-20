import type { SourceLocation, SourceRange } from "./ast";

export interface PositionTable {
  readonly module: string;
  readonly lines: Int32Array;
  readonly columns: Int32Array;
  readonly endColumns: Int32Array;
}

export class TokenLocation implements SourceLocation {
  readonly line: number;
  readonly column: number;
  readonly #table: PositionTable;
  #startToken: number;
  #endToken: number;

  constructor(line: number, column: number, table: PositionTable, startToken = -1, endToken = -1) {
    this.line = line;
    this.column = column;
    this.#table = table;
    this.#startToken = startToken;
    this.#endToken = endToken;
  }

  get table() {
    return this.#table;
  }

  get startToken() {
    return this.#startToken;
  }

  get endToken() {
    return this.#endToken;
  }

  get range(): SourceRange | undefined {
    const table = this.#table;
    const start = this.#startToken;
    const end = this.#endToken;
    return end < 0
      ? undefined
      : {
          module: table.module,
          start: { line: table.lines[start], column: table.columns[start] },
          end: { line: table.lines[end], column: table.endColumns[end] },
        };
  }

  setRange(startToken: number, endToken: number) {
    this.#startToken = startToken;
    this.#endToken = endToken;
  }

  toJSON() {
    return { line: this.line, column: this.column, range: this.range };
  }
}

export class TokenRange implements SourceRange {
  readonly module: string;
  readonly #table: PositionTable;
  readonly #startToken: number;
  readonly #endToken: number;

  constructor(module: string, table: PositionTable, startToken: number, endToken: number) {
    this.module = module;
    this.#table = table;
    this.#startToken = startToken;
    this.#endToken = endToken;
  }

  get table() {
    return this.#table;
  }

  get startToken() {
    return this.#startToken;
  }

  get endToken() {
    return this.#endToken;
  }

  get start(): SourceLocation {
    const table = this.#table;
    return { line: table.lines[this.#startToken], column: table.columns[this.#startToken] };
  }

  get end(): SourceLocation {
    const table = this.#table;
    return { line: table.lines[this.#endToken], column: table.endColumns[this.#endToken] };
  }

  toJSON() {
    return { module: this.module, start: this.start, end: this.end };
  }
}

export const withRangeStart = (range: SourceRange, start: SourceLocation): SourceRange => ({
  module: range.module,
  start,
  end: range.end,
});

export const withRangeEnd = (range: SourceRange, end: SourceLocation): SourceRange => ({
  module: range.module,
  start: range.start,
  end,
});
