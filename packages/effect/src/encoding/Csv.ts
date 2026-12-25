/**
 * Encodes and decodes CSV streams, with optional schema transformations.
 *
 * **Details**
 *
 * Follows RFC 4180 with a configurable delimiter. Cells are strings, and
 * whitespace and empty cells are kept as they are. Quoted fields can contain
 * delimiters, line breaks and doubled quotes. Decoders accept LF, CRLF and CR
 * line endings and strip a leading BOM. The raw decoders can read a null marker
 * as `null`. Schema adapters convert cells to and from typed values.
 *
 * @stability unstable
 * @since 4.1.0
 */
import * as Arr from "../Array.ts"
import * as Cause from "../Cause.ts"
import * as Channel from "../Channel.ts"
import * as Data from "../Data.ts"
import * as Effect from "../Effect.ts"
import { identity, memoize } from "../Function.ts"
import * as InternalAnnotations from "../internal/schema/annotations.ts"
import * as Predicate from "../Predicate.ts"
import * as Pull from "../Pull.ts"
import type * as Record from "../Record.ts"
import * as Result from "../Result.ts"
import * as Schema from "../Schema.ts"
import * as SchemaAST from "../SchemaAST.ts"
import * as SchemaIssue from "../SchemaIssue.ts"
import * as SchemaTransformation from "../SchemaTransformation.ts"

const CsvErrorTypeId = "~effect/encoding/Csv/CsvError"

/**
 * A CSV decoding failure.
 *
 * **Details**
 *
 * `record` is one-based and counts the header row and blank lines. `line` is
 * the one-based physical line where the record starts. `column` is the
 * one-based cell index of a syntax error, and `undefined` otherwise.
 *
 * @stability unstable
 * @category errors
 * @since 4.1.0
 */
export class CsvError extends Data.TaggedError("CsvError")<{
  readonly kind: "Syntax" | "RecordSize" | "Header"
  readonly message: string
  readonly record: number
  readonly line: number
  readonly column?: number | undefined
}> {
  /**
   * Identifies CSV errors across module instances.
   *
   * @stability unstable
   * @since 4.1.0
   */
  readonly [CsvErrorTypeId] = CsvErrorTypeId
}

/**
 * Checks whether a value is a `CsvError`.
 *
 * @stability unstable
 * @category guards
 * @since 4.1.0
 */
export const isCsvError = (u: unknown): u is CsvError => Predicate.hasProperty(u, CsvErrorTypeId)

/**
 * A record as an array of string cells.
 *
 * @stability unstable
 * @category models
 * @since 4.1.0
 */
export type Row = ReadonlyArray<string>

/**
 * A place in a CSV byte stream where a record starts.
 *
 * **Details**
 *
 * `offset` is the zero-based byte offset, including a leading BOM. `record` and
 * `line` are the one-based record and physical line numbers, counted as in
 * `CsvError`. A position is plain data, so it can be stored as JSON.
 *
 * @see decodeWithPosition
 * @stability unstable
 * @category models
 * @since 4.2.3
 */
export interface Position {
  readonly offset: number
  readonly record: number
  readonly line: number
}

/**
 * A row with its record number, starting line and the position after it.
 *
 * **Details**
 *
 * `record` and `line` are counted as in `CsvError`. `next` is where decoding
 * resumes after this row.
 *
 * @see decodeWithPosition
 * @stability unstable
 * @category models
 * @since 4.2.3
 */
export interface PositionedRow<Cell extends string | null = string> {
  readonly cells: ReadonlyArray<Cell>
  readonly record: number
  readonly line: number
  readonly next: Position
}

/**
 * CSV decoding options.
 *
 * **Details**
 *
 * - `delimiter`: a single character other than a quote or line break. Defaults
 *   to `","`.
 * - `escape`: defaults to a quote, so doubled quotes decode as one quote.
 *   A custom escape must be one character other than the delimiter or a line
 *   break. It is literal unless immediately followed by a quote inside a
 *   quoted field. With a custom escape, doubled quotes are invalid and a
 *   quoted field cannot end with the escape character.
 * - `maxRecordSize`: the maximum record length in UTF-16 code units, including
 *   quotes and delimiters but not the record separator. Defaults to 1 MiB;
 *   `Infinity` disables the limit.
 * - `ignoreEmptyLines`: skips records with no characters. Defaults to `false`,
 *   where an empty line is a record with one empty cell.
 * - `headers`: uses the first record as unique field names and emits the
 *   remaining records as objects of the same width. Defaults to `false`.
 *
 * Invalid options throw when the channel is created.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.0
 */
export interface DecodeOptions {
  readonly delimiter?: string | undefined
  readonly escape?: string | undefined
  readonly maxRecordSize?: number | undefined
  readonly ignoreEmptyLines?: boolean | undefined
  readonly headers?: boolean | undefined
}

/**
 * Options for decoding CSV records without a schema.
 *
 * **Details**
 *
 * - `nullMarker`: decodes unquoted cells equal to this text as `null`. Quoted
 *   cells and header names are always strings. Use `""` for the default
 *   PostgreSQL CSV format, or the text given to its `NULL` option. Cannot
 *   contain the delimiter, a quote or a line break. Disabled by default.
 *
 * **Gotchas**
 *
 * With `nullMarker: ""`, an empty line is a record with one `null` cell unless
 * `ignoreEmptyLines` is set.
 *
 * @stability unstable
 * @category configuration
 * @since 4.2.3
 */
export interface DecodeRecordOptions extends DecodeOptions {
  readonly nullMarker?: string | undefined
}

/**
 * CSV encoding options.
 *
 * **Details**
 *
 * - `delimiter`: a single character other than a quote or line break. Defaults
 *   to `","`.
 * - `newline`: the record separator written after every record. Defaults to
 *   `"\r\n"`.
 * - `columns`: encodes object records by these keys, in order. Missing or
 *   `undefined` values become empty cells.
 * - `headers`: writes `columns` as the first record, even for an empty stream.
 *   Requires `columns`.
 *
 * Invalid options throw when the channel is created.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.0
 */
export interface EncodeOptions {
  readonly delimiter?: string | undefined
  readonly newline?: "\n" | "\r\n" | undefined
  readonly columns?: ReadonlyArray<string> | undefined
  readonly headers?: boolean | undefined
}

/**
 * Schema decoding options.
 *
 * **Details**
 *
 * By default the schema is wrapped in `Schema.toCodecStringTree`, so columns
 * can use schemas such as `Schema.Number`, `Schema.Boolean` or `Schema.Date`.
 * With header records, an empty cell for a property that is optional in the
 * encoded schema is decoded as a missing key. Set `disableCodecs` to decode
 * with the schema exactly as given. `nullMarker` is not supported.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.0
 */
export interface DecodeSchemaOptions extends DecodeOptions {
  readonly nullMarker?: undefined
  readonly disableCodecs?: boolean | undefined
}

/**
 * Schema encoding options.
 *
 * **Details**
 *
 * By default the schema is wrapped in `Schema.toCodecStringTree`, so every
 * column encodes to a string; set `disableCodecs` to encode with the schema
 * exactly as given. `columns` defaults to the encoded keys of a struct schema
 * and is required for other object schemas. Tuple and array schemas write
 * cells by position and use `columns` only as header names. Every column must
 * encode to a string, otherwise the channel throws when it is created.
 *
 * @stability unstable
 * @category configuration
 * @since 4.1.0
 */
export type EncodeSchemaOptions<S extends Schema.Constraint> = Omit<EncodeOptions, "columns"> & {
  readonly columns?:
    | (S["Encoded"] extends ReadonlyArray<unknown> ? ReadonlyArray<string>
      : ReadonlyArray<
        S["Encoded"] extends infer E ? E extends unknown ? Extract<keyof E, string> : never : never
      >)
    | undefined
  readonly disableCodecs?: boolean | undefined
}

const defaultMaxRecordSize = 1024 * 1024

const checkDelimiter = (delimiter: string): string => {
  if (delimiter.length !== 1 || delimiter === "\"" || delimiter === "\r" || delimiter === "\n") {
    throw new Error(`Csv: delimiter must be one character other than a quote or line break, got ${delimiter}`)
  }
  return delimiter
}

const QUOTE = 34
const CR = 13
const LF = 10

// Parser states. QUOTE_IN_QUOTED follows a quote inside a quoted field, which
// either closes the field or, by default, starts an escaped quote.
// ESCAPE_IN_QUOTED follows a custom escape that may precede a quote.
const FIELD_START = 0
const UNQUOTED = 1
const QUOTED = 2
const QUOTE_IN_QUOTED = 3
const ESCAPE_IN_QUOTED = 4

interface Parsed {
  readonly cells: ReadonlyArray<string | null>
  readonly record: number
  readonly line: number
}

class Parser {
  readonly delimiter: number
  readonly escape: string
  readonly maxRecordSize: number
  readonly ignoreEmptyLines: boolean
  readonly nullMarker: string | undefined

  state = FIELD_START
  // The partial field, carried across chunks.
  field = ""
  cells: Array<string | null> = []
  // The size of the current record before the current chunk.
  size = 0
  record = 1
  line = 1
  recordLine = 1
  started = false
  // A CR ended the previous record, so a leading LF completes a CRLF.
  skipLF = false
  // Quoted content ended with a CR, so a leading LF does not start a new line.
  quotedCR = false

  constructor(
    delimiter: string,
    escape: string,
    maxRecordSize: number,
    ignoreEmptyLines: boolean,
    nullMarker: string | undefined
  ) {
    this.escape = escape
    this.delimiter = delimiter.charCodeAt(0)
    this.maxRecordSize = maxRecordSize
    this.ignoreEmptyLines = ignoreEmptyLines
    this.nullMarker = nullMarker
  }

  fail(kind: "Syntax" | "RecordSize", message: string): CsvError {
    return new CsvError({
      kind,
      message,
      record: this.record,
      line: this.recordLine,
      column: kind === "Syntax" ? this.cells.length + 1 : undefined
    })
  }

  checkSize(size: number): void {
    if (size > this.maxRecordSize) {
      throw this.fail("RecordSize", `CSV record exceeds maxRecordSize of ${this.maxRecordSize}`)
    }
  }

  // A record that is already too large reports its size, not the syntax error.
  failSyntax(size: number, message: string): CsvError {
    this.checkSize(size)
    return this.fail("Syntax", message)
  }

  endRecord(size: number, out: Array<Parsed>): void {
    this.checkSize(size)
    if (size > 0 || !this.ignoreEmptyLines) {
      out.push({ cells: this.cells, record: this.record, line: this.recordLine })
    }
    this.cells = []
    this.size = 0
    this.record++
  }

  countLines(text: string, start: number, end: number): void {
    for (let i = start; i < end; i++) {
      const c = text.charCodeAt(i)
      if (c === CR) this.line++
      else if (c === LF && !(i === start ? this.quotedCR : text.charCodeAt(i - 1) === CR)) this.line++
    }
    if (end > start) this.quotedCR = text.charCodeAt(end - 1) === CR
  }

  feed(text: string, out: Array<Parsed>): void {
    const length = text.length
    const delimiter = this.delimiter
    let i = 0
    if (length > 0 && !this.started) {
      this.started = true
      if (text.charCodeAt(0) === 0xFEFF) i = 1
    }
    // The current record starts at `start` in this chunk, so its size at `i`
    // is `this.size + i - start`.
    let start = i
    let state = this.state
    let field = this.field
    while (i < length) {
      if (state === FIELD_START) {
        if (this.skipLF) {
          this.skipLF = false
          if (text.charCodeAt(i) === LF) {
            start = ++i
            continue
          }
        }
        if (text.charCodeAt(i) === QUOTE) {
          state = QUOTED
          this.quotedCR = false
          i++
          continue
        }
        state = UNQUOTED
      }
      if (state === UNQUOTED) {
        let j = i
        let c = 0
        while (j < length) {
          c = text.charCodeAt(j)
          if (c === delimiter || c === CR || c === LF || c === QUOTE) break
          j++
        }
        if (j > i) field = field === "" ? text.slice(i, j) : field + text.slice(i, j)
        if (j === length) {
          i = j
          break
        }
        if (c === QUOTE) {
          throw this.failSyntax(this.size + j - start, "Unexpected quote in an unquoted field")
        }
        this.cells.push(field === this.nullMarker ? null : field)
        field = ""
        state = FIELD_START
        i = j + 1
        if (c !== delimiter) {
          this.endRecord(this.size + j - start, out)
          this.line++
          this.recordLine = this.line
          this.skipLF = c === CR
          start = i
        }
        continue
      }
      if (state === QUOTED) {
        const end = text.indexOf("\"", i)
        const j = end === -1 ? length : end
        if (j > i) {
          this.countLines(text, i, j)
          // Defer a possible escape until the next character, even across chunks.
          if (this.escape !== "\"" && text[j - 1] === this.escape) {
            field += text.slice(i, j - 1)
            state = ESCAPE_IN_QUOTED
            i = j
            continue
          }
          field += text.slice(i, j)
        }
        if (end === -1) {
          i = j
          break
        }
        state = QUOTE_IN_QUOTED
        i = j + 1
        continue
      }
      if (state === ESCAPE_IN_QUOTED) {
        state = QUOTED
        if (text.charCodeAt(i) === QUOTE) {
          field += "\""
          i++
        } else {
          field += this.escape
        }
        continue
      }
      // QUOTE_IN_QUOTED
      const c = text.charCodeAt(i)
      if (c === QUOTE && this.escape === "\"") {
        field += "\""
        state = QUOTED
        this.quotedCR = false
        i++
      } else if (c === delimiter || c === CR || c === LF) {
        this.cells.push(field)
        field = ""
        state = FIELD_START
        i++
        if (c !== delimiter) {
          this.endRecord(this.size + i - 1 - start, out)
          this.line++
          this.recordLine = this.line
          this.skipLF = c === CR
          start = i
        }
      } else {
        throw this.failSyntax(this.size + i - start, "Expected a delimiter or line break after a closing quote")
      }
    }
    this.state = state
    this.field = field
    this.size += length - start
    this.checkSize(this.size)
  }

  end(out: Array<Parsed>): void {
    if (this.state === QUOTED || this.state === ESCAPE_IN_QUOTED) {
      throw this.fail("Syntax", "Unterminated quoted field")
    }
    if (this.size > 0 || this.cells.length > 0) {
      this.cells.push(this.state !== QUOTE_IN_QUOTED && this.field === this.nullMarker ? null : this.field)
      this.field = ""
      this.state = FIELD_START
      this.endRecord(this.size, out)
    }
  }
}

// Validates the options once, when the channel is created.
const parserFactory = (options: DecodeRecordOptions | undefined) => {
  const delimiter = checkDelimiter(options?.delimiter ?? ",")
  const escape = options?.escape ?? "\""
  if (escape.length !== 1 || escape === delimiter || escape === "\r" || escape === "\n") {
    throw new Error(`Csv: escape must be one character other than the delimiter or a line break, got ${escape}`)
  }
  const maxRecordSize = options?.maxRecordSize ?? defaultMaxRecordSize
  if (!(maxRecordSize > 0)) {
    throw new Error(`Csv: maxRecordSize must be positive, got ${maxRecordSize}`)
  }
  const nullMarker = options?.nullMarker
  if (nullMarker !== undefined && (nullMarker.includes(delimiter) || /["\r\n]/.test(nullMarker))) {
    throw new Error(`Csv: nullMarker cannot contain the delimiter, a quote or a line break, got ${nullMarker}`)
  }
  const ignoreEmptyLines = options?.ignoreEmptyLines === true
  return <P extends Parser>(
    Class: new(
      delimiter: string,
      escape: string,
      maxRecordSize: number,
      ignoreEmptyLines: boolean,
      nullMarker: string | undefined
    ) => P
  ): P => new Class(delimiter, escape, maxRecordSize, ignoreEmptyLines, nullMarker)
}

interface Decoded {
  readonly value: ReadonlyArray<string | null> | Record.ReadonlyRecord<string, string | null>
  readonly record: number
  readonly line: number
  // Only set when width errors are kept.
  readonly error?: CsvError
}

const decodeRecords = <IE, Done>(options: DecodeRecordOptions | undefined, keepWidthErrors = false): Channel.Channel<
  Arr.NonEmptyReadonlyArray<Decoded>,
  IE | CsvError,
  Done,
  Arr.NonEmptyReadonlyArray<string>,
  IE,
  Done
> => {
  const makeParser = parserFactory(options)
  const nullMarker = options?.nullMarker
  const useHeaders = options?.headers === true
  return Channel.fromTransform((upstream, _scope) =>
    Effect.sync(() => {
      const parser = makeParser(Parser)
      let headers: Row | undefined
      // Plain assignment is faster than `Object.fromEntries`, but a `__proto__`
      // header would set the prototype instead of a property.
      let assignable = false
      let next: Pull.Pull<never, CsvError, Done> | undefined

      const toRecord = (row: Parsed): Decoded => {
        if (!useHeaders) return { value: row.cells, record: row.record, line: row.line }
        if (row.cells.length !== headers!.length) {
          const error = new CsvError({
            kind: "Header",
            message: `Expected ${headers!.length} cells, got ${row.cells.length}`,
            record: row.record,
            line: row.line,
            column: undefined
          })
          if (keepWidthErrors) return { value: row.cells, record: row.record, line: row.line, error }
          throw error
        }
        if (!assignable) {
          return {
            value: Object.fromEntries(headers!.map((name, i) => [name, row.cells[i]])),
            record: row.record,
            line: row.line
          }
        }
        const value: globalThis.Record<string, string | null> = {}
        for (let i = 0; i < headers!.length; i++) value[headers![i]] = row.cells[i]
        return { value, record: row.record, line: row.line }
      }

      const emit = (
        run: (out: Array<Parsed>) => void
      ): Pull.Pull<Arr.NonEmptyReadonlyArray<Decoded>, IE | CsvError, Done> => {
        const rows: Array<Parsed> = []
        const out: Array<Decoded> = []
        try {
          run(rows)
        } catch (error) {
          if (!isCsvError(error)) throw error
          next = Effect.fail(error)
        }
        try {
          for (const row of rows) {
            if (useHeaders && headers === undefined) {
              // Only a cell equal to the marker is null, so this restores its name.
              headers = row.cells.map((cell) => cell ?? nullMarker!)
              if (new Set(headers).size !== headers.length) {
                throw new CsvError({
                  kind: "Header",
                  message: "Duplicate header name",
                  record: row.record,
                  line: row.line,
                  column: undefined
                })
              }
              assignable = !headers.includes("__proto__")
            } else {
              out.push(toRecord(row))
            }
          }
        } catch (error) {
          if (!isCsvError(error)) throw error
          // The failing row precedes any parser error in the input.
          next = Effect.fail(error)
        }
        return Arr.isArrayNonEmpty(out) ? Effect.succeed(out) : pull
      }

      const pull: Pull.Pull<Arr.NonEmptyReadonlyArray<Decoded>, IE | CsvError, Done> = Effect.suspend(() => {
        if (next !== undefined) return next
        return Pull.matchEffect(upstream, {
          onSuccess: (texts) =>
            emit((out) => {
              for (const text of texts) parser.feed(text, out)
            }),
          onFailure: Effect.failCause,
          onDone: (value) => {
            next = Cause.done(value)
            return emit((out) => parser.end(out))
          }
        })
      })
      return pull
    })
  )
}

interface Decoder<Input> {
  <IE = never, Done = unknown>(
    options: DecodeOptions & { readonly headers: true; readonly nullMarker?: undefined }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Record.ReadonlyRecord<string, string>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Input>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(
    options?: DecodeOptions & { readonly headers?: false | undefined; readonly nullMarker?: undefined }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Row>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Input>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(options?: DecodeOptions & { readonly nullMarker?: undefined }): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Row | Record.ReadonlyRecord<string, string>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Input>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(options: DecodeRecordOptions & { readonly headers: true }): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Record.ReadonlyRecord<string, string | null>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Input>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(
    options: DecodeRecordOptions & { readonly headers?: false | undefined }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<ReadonlyArray<string | null>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Input>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(options?: DecodeRecordOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<ReadonlyArray<string | null> | Record.ReadonlyRecord<string, string | null>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Input>,
    IE,
    Done
  >
}

/**
 * Creates a channel that parses text chunks into CSV records.
 *
 * **Details**
 *
 * Records are arrays of cells, or objects keyed by the first record when
 * `headers` is `true`. Parser state is created per channel run.
 *
 * **Example** (Parsing header records)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const records = Stream.make("name,city\nAlice,\"San\nFrancisco\"\n").pipe(
 *   Stream.pipeThroughChannel(Csv.decodeString({ headers: true })),
 *   Stream.runCollect
 * )
 * await Effect.runPromise(records) // => [{ name: "Alice", city: "San\nFrancisco" }]
 * ```
 *
 * **Example** (Distinguishing nulls from empty strings)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const records = Stream.make("Alice,,\"\"\n").pipe(
 *   Stream.pipeThroughChannel(Csv.decodeString({ nullMarker: "" })),
 *   Stream.runCollect
 * )
 * await Effect.runPromise(records) // => [["Alice", null, ""]]
 * ```
 *
 * @see decode
 * @see decodeSchemaString
 * @stability unstable
 * @category decoding
 * @since 4.1.0
 */
export const decodeString: Decoder<string> =
  (<IE, Done>(options?: DecodeRecordOptions) =>
    Channel.map(decodeRecords<IE, Done>(options), Arr.map((record) => record.value))) as any

/**
 * Creates a channel that parses UTF-8 byte chunks into CSV records.
 *
 * @see decodeString
 * @stability unstable
 * @category decoding
 * @since 4.1.0
 */
export const decode: Decoder<Uint8Array> =
  (<IE, Done>(options?: DecodeRecordOptions) =>
    Channel.pipeTo(Channel.decodeText<IE, Done>("utf-8", { ignoreBOM: true }), decodeString<IE, Done>(options))) as any

interface PositionParsed extends Parsed {
  readonly nextLine: number
}

class PositionParser extends Parser {
  override endRecord(size: number, out: Array<PositionParsed>): void {
    const { cells, line, record, recordLine } = this
    const length = out.length
    super.endRecord(size, out)
    if (out.length > length) out[length] = { cells, record, line: recordLine, nextLine: line + 1 }
  }
}

/**
 * Creates a channel that parses UTF-8 byte chunks into CSV rows with positions
 * to resume from.
 *
 * **When to use**
 *
 * Use to import a large file in batches. Store `next` of the last processed
 * row, then read the file from `next.offset` and pass `next` as `from`.
 *
 * **Details**
 *
 * `from` is the position of the first input byte. Positions and `CsvError`
 * locations continue from it, and a BOM is only stripped at offset `0`. The
 * header is emitted as an ordinary row, because a resumed input does not
 * contain it. With `nullMarker`, unquoted header cells equal to it are also
 * `null`.
 *
 * **Gotchas**
 *
 * A position does not store the options, so pass the same ones when resuming.
 *
 * When the last record has no line break, its `next` is the end of the input.
 * If the file grows later, resuming there reads the added line break as an
 * empty record.
 *
 * **Example** (Resuming from a stored position)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const file = new TextEncoder().encode("id,name\n1,Zoë\n2,Bob\n")
 *
 * const batch = await Effect.runPromise(Stream.make(file).pipe(
 *   Stream.pipeThroughChannel(Csv.decodeWithPosition()),
 *   Stream.take(2),
 *   Stream.runCollect
 * ))
 * const from = batch[1].next
 * from // => { offset: 15, record: 3, line: 3 }
 *
 * const rest = await Effect.runPromise(Stream.make(file.subarray(from.offset)).pipe(
 *   Stream.pipeThroughChannel(Csv.decodeWithPosition({ from })),
 *   Stream.runCollect
 * ))
 * rest.map((row) => row.cells) // => [["2", "Bob"]]
 * ```
 *
 * @see decode
 * @stability unstable
 * @category decoding
 * @since 4.2.3
 */
export const decodeWithPosition: {
  <IE = never, Done = unknown>(
    options?: DecodeOptions & {
      readonly headers?: false | undefined
      readonly nullMarker?: undefined
      readonly from?: Position | undefined
    }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<PositionedRow>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(
    options?: DecodeRecordOptions & {
      readonly headers?: false | undefined
      readonly from?: Position | undefined
    }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<PositionedRow<string | null>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done
  >
} = <IE, Done>(
  options?: DecodeRecordOptions & { readonly from?: Position | undefined }
): Channel.Channel<
  Arr.NonEmptyReadonlyArray<PositionedRow<any>>,
  IE | CsvError,
  Done,
  Arr.NonEmptyReadonlyArray<Uint8Array>,
  IE,
  Done
> => {
  type Output = PositionedRow<string | null>
  const makeParser = parserFactory(options)
  const from = options?.from
  return Channel.fromTransform((upstream, _scope) =>
    Effect.sync(() => {
      const parser = makeParser(PositionParser)
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
      // The offset of the current chunk.
      let position = 0
      if (from !== undefined) {
        position = from.offset
        parser.started = position > 0
        parser.record = from.record
        parser.line = parser.recordLine = from.line
      }
      // The last line found in the bytes, and its offset.
      let line = parser.line
      let lineStart = position
      // The input so far ends with a CR, which is held as an LF may complete it.
      let heldCR = false
      let next: Pull.Pull<never, CsvError, Done> | undefined

      const push = (out: Array<Output>, row: Parsed, offset: number, nextLine: number) => {
        out.push({
          cells: row.cells,
          record: row.record,
          line: row.line,
          next: { offset, record: row.record + 1, line: nextLine }
        })
      }

      const feed = (bytes: Uint8Array, out: Array<Output>) => {
        const length = bytes.length
        if (length === 0) return
        const rows: Array<PositionParsed> = []
        const text = (heldCR ? "\r" : "") + decoder.decode(bytes, { stream: true })
        let i = 0
        // Line breaks are never part of a multi-byte UTF-8 sequence, so the
        // parser's line numbers can be located in the bytes.
        const seek = (target: number) => {
          while (line < target) {
            if (!heldCR) {
              while (i < length && bytes[i] !== LF && bytes[i] !== CR) i++
              if (i === length) return
              heldCR = bytes[i++] === CR
              if (heldCR && i === length) return
            }
            if (heldCR && bytes[i] === LF) i++
            heldCR = false
            line++
            lineStart = position + i
          }
        }
        try {
          parser.feed(bytes[length - 1] === CR ? text.slice(0, -1) : text, rows)
        } finally {
          for (const row of rows) {
            seek(row.nextLine)
            push(out, row, lineStart, row.nextLine)
          }
        }
        seek(Infinity)
        position += length
      }

      const end = (out: Array<Output>) => {
        const rows: Array<PositionParsed> = []
        parser.feed((heldCR ? "\r" : "") + decoder.decode(), rows)
        parser.end(rows)
        // At most one record is left. Without a line break, the line number
        // does not advance.
        for (const row of rows) push(out, row, position, parser.line)
      }

      const emit = (
        run: (out: Array<Output>) => void
      ): Pull.Pull<Arr.NonEmptyReadonlyArray<Output>, IE | CsvError, Done> => {
        const out: Array<Output> = []
        try {
          run(out)
        } catch (error) {
          if (!isCsvError(error)) throw error
          next = Effect.fail(error)
        }
        return Arr.isArrayNonEmpty(out) ? Effect.succeed(out) : pull
      }

      const pull: Pull.Pull<Arr.NonEmptyReadonlyArray<Output>, IE | CsvError, Done> = Effect.suspend(() => {
        if (next !== undefined) return next
        return Pull.matchEffect(upstream, {
          onSuccess: (chunks) =>
            emit((out) => {
              for (const bytes of chunks) feed(bytes, out)
            }),
          onFailure: Effect.failCause,
          onDone: (value) => {
            next = Cause.done(value)
            return emit(end)
          }
        })
      })
      return pull
    })
  )
}

// Rewrites the chunk index at the head of each top-level issue path to the
// record number, keeping the rest of the issue unchanged.
const rebaseIssue = (error: Schema.SchemaError, record: (index: number) => number): Schema.SchemaError => {
  const issue = error.issue
  if (issue._tag !== "Composite") return error
  return new Schema.SchemaError(
    new SchemaIssue.Composite(
      issue.ast,
      Arr.map(issue.issues, (issue) =>
        issue._tag === "Pointer" && typeof issue.path[0] === "number"
          ? new SchemaIssue.Pointer([record(issue.path[0]), ...issue.path.slice(1)], issue.issue)
          : issue),
      issue.input,
      { reportInput: "input" in issue }
    )
  )
}

// Derived codecs are new ASTs, and schema parsers are cached per AST, so they
// are memoized to avoid recompiling parsers for every channel.
const stringTreeCodecs = new WeakMap<Schema.Constraint, Schema.Constraint>()
const arrayCodecs = new WeakMap<Schema.Constraint, Schema.Constraint>()

// The schema used for CSV cells. `toCodecStringTree` keeps the decoded type and
// services and only changes the encoded side, which is treated as unknown here.
const toCodec = <S extends Schema.Constraint>(schema: S, disableCodecs: boolean | undefined): S => {
  if (disableCodecs === true) return schema
  let codec = stringTreeCodecs.get(schema)
  if (codec === undefined) {
    codec = Schema.toCodecStringTree(schema)
    stringTreeCodecs.set(schema, codec)
  }
  return codec as S
}

const toArrayCodec = <S extends Schema.Constraint>(codec: S): Schema.NonEmptyArray<S> => {
  let array = arrayCodecs.get(codec)
  if (array === undefined) {
    array = Schema.NonEmptyArray(codec)
    arrayCodecs.set(codec, array)
  }
  return array as Schema.NonEmptyArray<S>
}

// CSV cannot tell an empty cell from a missing one, so empty cells of optional
// properties are decoded as missing keys. Each union member gets its own copy of
// the row, before either its properties or its index signatures run.
const prepareHeader = SchemaAST.applyToSelfOrLastLinkEncoding((ast) => {
  if (SchemaAST.isUnion(ast) || SchemaAST.isSuspend(ast)) return ast.recur(prepareHeader)
  if (!SchemaAST.isObjects(ast)) return ast
  const keys = ast.propertySignatures.flatMap(({ name, type }) =>
    typeof name === "string" && SchemaAST.isOptional(SchemaAST.toEncoded(type)) ? [name] : []
  )
  if (keys.length === 0) return ast
  const input = Schema.declare(Predicate.isObject, {
    // A one-member union describes the row by its discriminants, as union errors do.
    expected: new SchemaAST.Union([ast]).getExpected(InternalAnnotations.getExpected),
    // Keep the original discriminants visible to the union parser.
    [InternalAnnotations.SENTINELS_ANNOTATION_KEY]: SchemaAST.collectSentinels(SchemaAST.toCandidate(ast))
  })
  return SchemaAST.decodeTo(
    input.ast,
    ast,
    SchemaTransformation.transform({
      decode: (row) => {
        let copy: typeof row | undefined
        for (const key of keys) {
          if (row[key] === "") {
            copy ??= { ...row }
            delete copy[key]
          }
        }
        return copy ?? row
      },
      encode: identity
    })
  )
})

const headerCodec = memoize(<S extends Schema.Constraint>(codec: S): S => {
  const ast = prepareHeader(codec.ast)
  return ast === codec.ast ? codec : Schema.make<S>(ast)
})

// The codec for one record. Throws when a column does not encode to a string.
const recordCodec = <S extends Schema.Constraint>(schema: S, options: DecodeSchemaOptions | undefined): S => {
  const codec = toCodec(schema, options?.disableCodecs)
  checkCells(SchemaAST.toEncoded(codec.ast), undefined)
  return options?.headers === true && options.disableCodecs !== true ? headerCodec(codec) : codec
}

const isStringLeaf = (ast: SchemaAST.AST): boolean => {
  switch (ast._tag) {
    case "String":
    case "TemplateLiteral":
      return true
    case "Literal":
      return typeof ast.literal === "string"
    case "Enum":
      return ast.enums.every(([, value]) => typeof value === "string")
    case "Union":
      return ast.types.every((type) => type._tag === "Undefined" || isStringLeaf(type))
    default:
      return false
  }
}

const resolveSuspend = (ast: SchemaAST.AST): SchemaAST.AST =>
  SchemaAST.isSuspend(ast) ? resolveSuspend(ast.thunk()) : ast

// Throws unless every selected cell of an encoded struct or tuple is a string.
const checkCells = (ast: SchemaAST.AST, columns: ReadonlyArray<string> | undefined): void => {
  ast = resolveSuspend(ast)
  const check = (name: string, type: SchemaAST.AST) => {
    if (!isStringLeaf(type)) {
      throw new Error(
        `Csv: ${name} encodes to ${type._tag}, not a string. ` +
          "Encode it as a single cell with a transformation, such as SchemaGetter.split for arrays"
      )
    }
  }
  if (SchemaAST.isObjects(ast)) {
    for (const ps of ast.propertySignatures) {
      if (typeof ps.name === "string" && (columns === undefined || columns.includes(ps.name))) {
        check(`column ${JSON.stringify(ps.name)}`, ps.type)
      }
    }
    for (const is of ast.indexSignatures) check("index signature", is.type)
  } else if (SchemaAST.isArrays(ast)) {
    ast.elements.forEach((type, i) => check(`column ${i + 1}`, type))
    for (const type of ast.rest) check("rest element", type)
  } else if (SchemaAST.isUnion(ast)) {
    for (const type of ast.types) checkCells(type, columns)
  } else {
    throw new Error(
      `Csv: cannot verify string cells for ${ast._tag}. ` +
        "Encode it as a flat struct or tuple with a transformation"
    )
  }
}

/**
 * Creates a channel that parses CSV text and decodes each record with a schema.
 *
 * **Details**
 *
 * With `headers: true` the schema receives objects keyed by header name;
 * otherwise it receives arrays of cells. Columns that do not encode to a string,
 * such as arrays or nested structs, throw when the channel is created. Each
 * chunk is decoded in one pass. Schema failures are `SchemaError`s whose issue
 * paths start with the record number.
 *
 * **Example** (Decoding renamed headers)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const Person = Schema.Struct({
 *   name: Schema.String,
 *   age: Schema.Number
 * }).pipe(Schema.encodeKeys({ name: "Full Name", age: "Age (years)" }))
 *
 * const people = Stream.make("Full Name,Age (years)\nAlice,32").pipe(
 *   Stream.pipeThroughChannel(Csv.decodeSchemaString(Person)({ headers: true })),
 *   Stream.runCollect
 * )
 * await Effect.runPromise(people) // => [{ name: "Alice", age: 32 }]
 * ```
 *
 * **Example** (Transforming positional records into objects)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema, SchemaGetter, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const Person = Schema.Tuple([Schema.String, Schema.Number]).pipe(
 *   Schema.decodeTo(Schema.Struct({ name: Schema.String, age: Schema.Number }), {
 *     decode: SchemaGetter.transform(([name, age]) => ({ name, age })),
 *     encode: SchemaGetter.transform(({ name, age }) => [name, age] as const)
 *   })
 * )
 *
 * const people = Stream.make("Alice,32").pipe(
 *   Stream.pipeThroughChannel(Csv.decodeSchemaString(Person)()),
 *   Stream.runCollect
 * )
 * await Effect.runPromise(people) // => [{ name: "Alice", age: 32 }]
 * ```
 *
 * @see decodeSchema
 * @see decodeSchemaStringResult
 * @see encodeSchemaString
 * @stability unstable
 * @category decoding
 * @since 4.1.0
 */
export const decodeSchemaString =
  <S extends Schema.Constraint>(schema: S) =>
  <IE = never, Done = unknown>(options?: DecodeSchemaOptions, parseOptions?: SchemaAST.ParseOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<S["Type"]>,
    IE | CsvError | Schema.SchemaError,
    Done,
    Arr.NonEmptyReadonlyArray<string>,
    IE,
    Done,
    S["DecodingServices"]
  > => {
    const decode = Schema.decodeUnknownEffect(toArrayCodec(recordCodec(schema, options)), parseOptions)
    return Channel.mapEffect(decodeRecords<IE, Done>(options), (records) =>
      Effect.mapError(
        decode(Arr.map(records, (record) => record.value)),
        (error) => rebaseIssue(error, (index) => records[index].record)
      ))
  }

/**
 * Creates a channel that parses UTF-8 CSV and decodes each record with a schema.
 *
 * @see decodeSchemaResult
 * @see decodeSchemaString
 * @stability unstable
 * @category decoding
 * @since 4.1.0
 */
export const decodeSchema =
  <S extends Schema.Constraint>(schema: S) =>
  <IE = never, Done = unknown>(options?: DecodeSchemaOptions, parseOptions?: SchemaAST.ParseOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<S["Type"]>,
    IE | CsvError | Schema.SchemaError,
    Done,
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done,
    S["DecodingServices"]
  > =>
    Channel.pipeTo(
      Channel.decodeText<IE, Done>("utf-8", { ignoreBOM: true }),
      decodeSchemaString(schema)<IE, Done>(options, parseOptions)
    )

/**
 * The result of decoding one CSV record, with its position in the input.
 *
 * **Details**
 *
 * `record` is the 1-based record number, counting the header record. `line` is
 * the 1-based line the record starts on. The failure is a `CsvError` when the
 * record does not have one cell per header, or a `SchemaError` when the schema
 * rejects it.
 *
 * @see decodeSchemaResult
 * @see decodeSchemaStringResult
 * @stability unstable
 * @category models
 * @since 4.2.3
 */
export interface RecordResult<A> {
  readonly record: number
  readonly line: number
  readonly result: Result.Result<A, CsvError | Schema.SchemaError>
}

/**
 * Creates a channel that decodes each CSV text record to a `RecordResult`, so
 * that invalid records do not fail the channel.
 *
 * **When to use**
 *
 * Use to import valid records while counting or reporting the rejected ones.
 *
 * **Details**
 *
 * Records with the wrong number of cells for the header, and records the schema
 * rejects, become failed results. Schema issue paths are relative to the
 * record.
 *
 * **Gotchas**
 *
 * Syntax errors, duplicate headers and records over `maxRecordSize` still fail
 * the channel.
 *
 * **Example** (Reporting rejected records)
 *
 * ```ts import.meta.vitest
 * import { Effect, Result, Schema, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const Person = Schema.Struct({ name: Schema.String, age: Schema.Number })
 *
 * const people = Stream.make("name,age\nAlice,32\nBob\nCarol,unknown").pipe(
 *   Stream.pipeThroughChannel(Csv.decodeSchemaStringResult(Person)({ headers: true })),
 *   Stream.map(({ line, result }) =>
 *     Result.isSuccess(result) ? result.success.name : `line ${line}: ${result.failure._tag}`
 *   ),
 *   Stream.runCollect
 * )
 * await Effect.runPromise(people) // => ["Alice", "line 3: CsvError", "line 4: SchemaError"]
 * ```
 *
 * @see decodeSchemaResult
 * @see decodeSchemaString
 * @stability unstable
 * @category decoding
 * @since 4.2.3
 */
export const decodeSchemaStringResult =
  <S extends Schema.Constraint>(schema: S) =>
  <IE = never, Done = unknown>(options?: DecodeSchemaOptions, parseOptions?: SchemaAST.ParseOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<RecordResult<S["Type"]>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<string>,
    IE,
    Done,
    S["DecodingServices"]
  > => {
    const decode = Schema.decodeUnknownEffect(recordCodec(schema, options), parseOptions)
    return Channel.mapEffect(decodeRecords<IE, Done>(options, true), (records) =>
      Effect.forEach(
        records,
        ({ error, line, record, value }): Effect.Effect<RecordResult<S["Type"]>, never, S["DecodingServices"]> =>
          error === undefined
            ? Effect.map(Effect.result(decode(value)), (result) => ({ record, line, result }))
            : Effect.succeed({ record, line, result: Result.fail(error) }),
        { concurrency: parseOptions?.concurrency }
      ))
  }

/**
 * Creates a channel that decodes each UTF-8 CSV record to a `RecordResult`, so
 * that invalid records do not fail the channel.
 *
 * @see decodeSchema
 * @see decodeSchemaStringResult
 * @stability unstable
 * @category decoding
 * @since 4.2.3
 */
export const decodeSchemaResult =
  <S extends Schema.Constraint>(schema: S) =>
  <IE = never, Done = unknown>(options?: DecodeSchemaOptions, parseOptions?: SchemaAST.ParseOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<RecordResult<S["Type"]>>,
    IE | CsvError,
    Done,
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done,
    S["DecodingServices"]
  > =>
    Channel.pipeTo(
      Channel.decodeText<IE, Done>("utf-8", { ignoreBOM: true }),
      decodeSchemaStringResult(schema)<IE, Done>(options, parseOptions)
    )

const textEncoder = new TextEncoder()

const makeWriter = (options: EncodeOptions | undefined) => {
  const delimiter = checkDelimiter(options?.delimiter ?? ",")
  const newline = options?.newline ?? "\r\n"
  if (newline !== "\n" && newline !== "\r\n") {
    throw new Error(`Csv: newline must be "\\n" or "\\r\\n", got ${JSON.stringify(newline)}`)
  }
  const columns = options?.columns
  if (options?.headers === true && columns === undefined) {
    throw new Error("Csv: headers requires columns")
  }
  // Characters that require a cell to be quoted.
  const special = new RegExp(`[${delimiter.replace(/[\\\]^-]/g, "\\$&")}"\\r\\n]`)
  const cell = (value: unknown): string => {
    if (value === undefined) return ""
    if (typeof value !== "string") throw new TypeError(`Csv: expected a string cell, got ${typeof value}`)
    // A leading BOM is quoted so that decoders do not strip it.
    return special.test(value) || value.charCodeAt(0) === 0xFEFF
      ? "\"" + value.replaceAll("\"", "\"\"") + "\""
      : value
  }
  const write = (cells: ReadonlyArray<unknown>): string => {
    // A single empty cell is quoted so that it is not read back as an empty line.
    if (cells.length === 1 && (cells[0] === "" || cells[0] === undefined)) return "\"\"" + newline
    let line = cell(cells[0])
    for (let i = 1; i < cells.length; i++) line += delimiter + cell(cells[i])
    return line + newline
  }
  const header = options?.headers === true ? write(columns!) : undefined
  const writeRecord = (value: unknown): string => {
    if (Array.isArray(value)) return write(value)
    if (columns === undefined) throw new TypeError("Csv: encoding object records requires columns")
    const record = value as Record.ReadonlyRecord<string, unknown>
    return write(columns.map((key) => Object.hasOwn(record, key) ? record[key] : undefined))
  }
  return { header, writeRecord }
}

const encodeRecords = <A, IE, Done>(options: EncodeOptions | undefined): Channel.Channel<
  Arr.NonEmptyReadonlyArray<string>,
  IE,
  Done,
  Arr.NonEmptyReadonlyArray<A>,
  IE,
  Done
> => {
  const { header, writeRecord } = makeWriter(options)
  return Channel.fromTransform((upstream, _scope) =>
    Effect.sync(() => {
      let pending = header
      const pull: Pull.Pull<Arr.NonEmptyReadonlyArray<string>, IE, Done> = Effect.suspend(() => {
        if (pending !== undefined) {
          const text = pending
          pending = undefined
          return Effect.succeed(Arr.of(text))
        }
        return Effect.flatMap(upstream, (records) => Effect.sync(() => Arr.map(records, writeRecord)))
      })
      return pull
    })
  )
}

/**
 * Creates a channel that writes CSV records as text, one string per record.
 *
 * **Details**
 *
 * Without `columns`, records are arrays of cells. With `columns`, records are
 * objects encoded by those keys. A non-string cell is a defect.
 *
 * **Example** (Writing header records)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const csv = Stream.make({ name: "Smith, Charlie", city: "London" }).pipe(
 *   Stream.pipeThroughChannel(Csv.encodeString({ columns: ["name", "city"], headers: true })),
 *   Stream.runCollect,
 *   Effect.map((parts) => parts.join(""))
 * )
 * await Effect.runPromise(csv) // => 'name,city\r\n"Smith, Charlie",London\r\n'
 * ```
 *
 * @see encode
 * @see encodeSchemaString
 * @stability unstable
 * @category encoding
 * @since 4.1.0
 */
export const encodeString: {
  <IE = never, Done = unknown>(options: EncodeOptions & { readonly columns: ReadonlyArray<string> }): Channel.Channel<
    Arr.NonEmptyReadonlyArray<string>,
    IE,
    Done,
    Arr.NonEmptyReadonlyArray<Record.ReadonlyRecord<string, string | undefined>>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(
    options?: EncodeOptions & { readonly columns?: undefined; readonly headers?: false | undefined }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<string>,
    IE,
    Done,
    Arr.NonEmptyReadonlyArray<Row>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(options?: EncodeOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<string>,
    IE,
    Done,
    Arr.NonEmptyReadonlyArray<Row | Record.ReadonlyRecord<string, string | undefined>>,
    IE,
    Done
  >
} = <IE, Done>(options?: EncodeOptions) => encodeRecords<unknown, IE, Done>(options)

/**
 * Creates a channel that writes CSV records as UTF-8 bytes, one byte array per
 * input chunk.
 *
 * @see encodeString
 * @stability unstable
 * @category encoding
 * @since 4.1.0
 */
export const encode: {
  <IE = never, Done = unknown>(options: EncodeOptions & { readonly columns: ReadonlyArray<string> }): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done,
    Arr.NonEmptyReadonlyArray<Record.ReadonlyRecord<string, string | undefined>>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(
    options?: EncodeOptions & { readonly columns?: undefined; readonly headers?: false | undefined }
  ): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done,
    Arr.NonEmptyReadonlyArray<Row>,
    IE,
    Done
  >
  <IE = never, Done = unknown>(options?: EncodeOptions): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE,
    Done,
    Arr.NonEmptyReadonlyArray<Row | Record.ReadonlyRecord<string, string | undefined>>,
    IE,
    Done
  >
} = <IE, Done>(options?: EncodeOptions) =>
  Channel.map(encodeRecords<unknown, IE, Done>(options), (texts) => Arr.of(textEncoder.encode(texts.join(""))))

// Struct schemas encode by their encoded keys in declaration order. Tuple and
// array schemas encode by position. Other schemas, including records with
// index signatures, need explicit columns.
const schemaColumns = (
  ast: SchemaAST.AST,
  options: Pick<EncodeOptions, "columns" | "headers"> | undefined
): ReadonlyArray<string> | undefined => {
  if (options?.columns !== undefined) {
    checkCells(ast, options.columns)
    return options.columns
  }
  if (SchemaAST.isObjects(ast) && ast.indexSignatures.length === 0) {
    const columns = ast.propertySignatures.flatMap((ps) => typeof ps.name === "string" ? [ps.name] : [])
    checkCells(ast, columns)
    return columns
  }
  if (SchemaAST.isArrays(ast)) {
    if (options?.headers === true) throw new Error("Csv: headers for tuple or array schemas require columns")
    checkCells(ast, undefined)
    return undefined
  }
  throw new Error(`Csv: columns are required to encode ${ast._tag} schemas`)
}

const encodeSchemaRecords = <S extends Schema.Constraint, IE, Done>(
  schema: S,
  options: EncodeSchemaOptions<S> | undefined
): Channel.Channel<
  Arr.NonEmptyReadonlyArray<string>,
  IE | Schema.SchemaError,
  Done,
  Arr.NonEmptyReadonlyArray<S["Type"]>,
  IE,
  Done,
  S["EncodingServices"]
> => {
  const codec = toCodec(schema, options?.disableCodecs)
  const columns = schemaColumns(SchemaAST.toEncoded(codec.ast), options)
  const writer = encodeRecords<S["Encoded"], IE | Schema.SchemaError, Done>({ ...options, columns })
  const encode = Schema.encodeEffect(toArrayCodec(codec))
  const firstRecord = options?.headers === true ? 2 : 1
  const values = Channel.fromTransform((
    upstream: Pull.Pull<Arr.NonEmptyReadonlyArray<S["Type"]>, IE, Done>,
    _scope
  ) =>
    Effect.sync(() => {
      let record = firstRecord
      return Effect.flatMap(upstream, (chunk) => {
        const first = record
        record += chunk.length
        return Effect.mapError(encode(chunk), (error) => rebaseIssue(error, (index) => first + index))
      })
    })
  )
  return Channel.pipeTo(values, writer)
}

/**
 * Creates a channel that encodes values with a schema and writes them as CSV
 * text, one string per record.
 *
 * **Details**
 *
 * Columns default to the encoded keys of a struct schema, including keys
 * renamed with `Schema.encodeKeys`. Missing or `undefined` values become empty
 * cells. Schema failures are `SchemaError`s whose issue paths start with the
 * output record number, counting the header row.
 *
 * **Example** (Encoding renamed headers)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema, Stream } from "effect"
 * import { Csv } from "effect/encoding"
 *
 * const Person = Schema.Struct({
 *   name: Schema.String,
 *   age: Schema.Number,
 *   joined: Schema.Date
 * }).pipe(Schema.encodeKeys({ name: "Full Name", age: "Age (years)" }))
 *
 * const csv = await Effect.runPromise(
 *   Stream.make({ name: "Alice", age: 32, joined: new Date(0) }).pipe(
 *     Stream.pipeThroughChannel(Csv.encodeSchemaString(Person)({ headers: true, newline: "\n" })),
 *     Stream.runCollect,
 *     Effect.map((parts) => parts.join(""))
 *   )
 * )
 * csv.split("\n") // => ["Full Name,Age (years),joined", "Alice,32,1970-01-01T00:00:00.000Z", ""]
 * ```
 *
 * @see decodeSchemaString
 * @see encodeSchema
 * @stability unstable
 * @category encoding
 * @since 4.1.0
 */
export const encodeSchemaString =
  <S extends Schema.Constraint>(schema: S) =>
  <IE = never, Done = unknown>(options?: EncodeSchemaOptions<S>): Channel.Channel<
    Arr.NonEmptyReadonlyArray<string>,
    IE | Schema.SchemaError,
    Done,
    Arr.NonEmptyReadonlyArray<S["Type"]>,
    IE,
    Done,
    S["EncodingServices"]
  > => encodeSchemaRecords(schema, options)

/**
 * Creates a channel that encodes values with a schema and writes them as UTF-8
 * CSV bytes.
 *
 * **Gotchas**
 *
 * When the bytes stream an HTTP response body, for example through
 * `HttpApiSchema.StreamUint8Array`, an encoding failure ends the body; it
 * cannot change a status that was already sent.
 *
 * @see encodeSchemaString
 * @stability unstable
 * @category encoding
 * @since 4.1.0
 */
export const encodeSchema =
  <S extends Schema.Constraint>(schema: S) =>
  <IE = never, Done = unknown>(options?: EncodeSchemaOptions<S>): Channel.Channel<
    Arr.NonEmptyReadonlyArray<Uint8Array>,
    IE | Schema.SchemaError,
    Done,
    Arr.NonEmptyReadonlyArray<S["Type"]>,
    IE,
    Done,
    S["EncodingServices"]
  > =>
    Channel.map(
      encodeSchemaRecords<S, IE, Done>(schema, options),
      (texts) => Arr.of(textEncoder.encode(texts.join("")))
    )
