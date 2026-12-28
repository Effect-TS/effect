import * as Console from "../../Console.ts"
import * as Effect from "../../Effect.ts"
import type * as TestReporter from "../runner/TestReporter.ts"
import type * as TestRunner from "../runner/TestRunner.ts"

// Where the text of a run goes: `line` writes text for good, and a live
// printer draws what is running beneath it, again on each `line` and
// `redraw`
export interface Printer {
  readonly style: TestReporter.Style
  // how wide the rules and code frames of the end of a run are
  readonly columns: Effect.Effect<number>
  readonly line: (text: string) => Effect.Effect<void>
  readonly redraw: Effect.Effect<void> | undefined
  // removes what is running, for good
  readonly close: Effect.Effect<void>
}

// What workers write (`TestRunner.RunOptions.onOutput`), as whole lines, so
// a live frame is never torn. With `"all"`, each line is printed as it
// arrives: on `printer`, in groups under a dim header naming where they come
// from, written again only when the source changes or something else was
// printed in between; or, for `jsonl`, to the console's stderr as they are.
// A line is printed once it ends, or when its file ends (`flush`). With
// `"failed"`, the last lines of each file are kept until it ends (`take`),
// and printed by the caller only when it failed. Returns `printer` with the
// header forgotten on each line of its own.
const sourceOf = (output: TestRunner.Output): string => `${output.stream}:${output.job ?? ""}`

// How many lines of a file's output are kept to print when it fails
const keptLines = 50

// An unterminated line cannot grow without bound. Keep the tail for a
// failure. In streaming mode emit long lines in pieces without dropping text.
// Each UTF-16 code unit costs at most three UTF-8 bytes.
const maxUnits = 4096
// A short slice can otherwise keep its entire original buffer reachable.
const copy = (text: string): string => text.split("").join("")
const tail = (line: string): string => {
  if (line.length <= maxUnits) return copy(line)
  const start = line.length - maxUnits + 1
  return "…" + copy(line.slice(start + (isLowSurrogate(line.charCodeAt(start)) ? 1 : 0)))
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

// The output a file wrote while it ran, in the order its lines arrived
interface Kept {
  readonly name: string
  // the last `keptLines` lines
  readonly lines: Array<string>
  // how many lines it wrote in all
  count: number
  // the start of a line not ended yet, by stream
  readonly pending: Map<string, string>
}

const pushLine = (kept: Kept, line: string): void => {
  kept.count++
  kept.lines.push(tail(line.endsWith("\r") ? line.slice(0, -1) : line))
  if (kept.lines.length > keptLines) kept.lines.shift()
}

// The output of a file under one dim header naming it, with a trailing
// partial line as a line of its own
const renderKept = (kept: Kept, style: TestReporter.Style): string | undefined => {
  for (const text of kept.pending.values()) pushLine(kept, text)
  kept.pending.clear()
  if (kept.count === 0) return undefined
  const omitted = kept.count > kept.lines.length ? ` (last ${kept.lines.length} of ${kept.count} lines)` : ""
  return [style.dim(`output | ${kept.name}${omitted}`), ...kept.lines].join("\n")
}

export const makeKeptOutput = (printer: Printer) => {
  const files = new Map<number, Kept>()
  return {
    printer,
    write: (output: TestRunner.Output) =>
      Effect.sync(() => {
        // what a worker writes while it runs no file is dropped
        if (output.job === undefined) return
        let kept = files.get(output.job)
        if (kept === undefined) {
          kept = { name: output.file ?? output.id ?? String(output.job), lines: [], count: 0, pending: new Map() }
          files.set(output.job, kept)
        }
        const text = `${kept.pending.get(output.stream) ?? ""}${output.text}`
        // Only split lines that can survive this write. Still count the
        // omitted prefix, including empty lines, for the failure header.
        let start = text.length
        for (let i = 0; i <= keptLines; i++) {
          start = start === 0 ? -1 : text.lastIndexOf("\n", start - 1)
          if (start < 0) break
        }
        for (let i = 0; i <= start; i++) {
          if (text.charCodeAt(i) === 10) kept.count++
        }
        const lines = text.slice(start + 1).split("\n")
        const rest = lines.pop()!
        if (rest.length === 0) kept.pending.delete(output.stream)
        // A trailing CR can be half of a CRLF split across writes. It must
        // not displace a character from the retained tail.
        else kept.pending.set(output.stream, rest.endsWith("\r") ? tail(rest.slice(0, -1)) + "\r" : tail(rest))
        for (const line of lines) pushLine(kept, line)
      }),
    flush: (_job?: number): Effect.Effect<void> => Effect.void,
    // the output of a file that ended, rendered when it failed, and forgotten
    take: (job: number, failed: boolean): string | undefined => {
      const kept = files.get(job)
      files.delete(job)
      return kept === undefined || !failed ? undefined : renderKept(kept, printer.style)
    },
    // the output of every file still running, rendered, and forgotten
    takeAll: (): ReadonlyArray<string> => {
      const blocks: Array<string> = []
      for (const kept of files.values()) {
        const block = renderKept(kept, printer.style)
        if (block !== undefined) blocks.push(block)
      }
      files.clear()
      return blocks
    }
  }
}

export const makeOutput = (printer: Printer, jsonl: boolean) => {
  // the start of a line not ended yet, by source
  const pending = new Map<string, { readonly output: TestRunner.Output; readonly text: string }>()
  // the source whose header is the last thing printed
  let source: string | undefined
  const print = (output: TestRunner.Output, lines: ReadonlyArray<string>): Effect.Effect<void> => {
    if (lines.length === 0) return Effect.void
    if (jsonl) return Effect.forEach(lines, (line) => Console.error(line), { discard: true })
    const key = sourceOf(output)
    const name = output.file ?? output.id
    const header = key === source
      ? []
      : [printer.style.dim(name === undefined ? output.stream : `${output.stream} | ${name}`)]
    source = key
    return printer.line([...header, ...lines].join("\n"))
  }
  const flushWhere = (keep: (output: TestRunner.Output) => boolean) =>
    Effect.suspend(() => {
      const flushed: Array<Effect.Effect<void>> = []
      for (const [key, { output, text }] of pending) {
        if (!keep(output)) continue
        pending.delete(key)
        flushed.push(print(output, [text]))
      }
      return Effect.all(flushed, { discard: true })
    })
  return {
    printer: {
      ...printer,
      line: (text: string) =>
        Effect.suspend(() => {
          source = undefined
          return printer.line(text)
        })
    } satisfies Printer,
    write: (output: TestRunner.Output) =>
      Effect.suspend(() => {
        const key = sourceOf(output)
        const lines = `${pending.get(key)?.text ?? ""}${output.text}`.split("\n")
        let rest = lines.pop()!
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].endsWith("\r")) lines[i] = lines[i].slice(0, -1)
        }
        while (rest.length > maxUnits && !(rest.length === maxUnits + 1 && rest.endsWith("\r"))) {
          const end = isLowSurrogate(rest.charCodeAt(maxUnits)) ? maxUnits - 1 : maxUnits
          lines.push(rest.slice(0, end))
          rest = rest.slice(end)
        }
        if (rest.length === 0) pending.delete(key)
        else pending.set(key, { output: { ...output, text: "" }, text: copy(rest) })
        return print(output, lines)
      }),
    // what is left of the lines of a file, or of every file
    flush: (job?: number) => flushWhere((output) => job === undefined || output.job === job),
    take: (_job: number, _failed: boolean): string | undefined => undefined,
    takeAll: (): ReadonlyArray<string> => []
  }
}
