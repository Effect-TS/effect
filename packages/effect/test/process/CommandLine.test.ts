import { describe, it } from "@effect/vitest"
import { Redacted, Result } from "effect"
import { CommandLine } from "effect/process"
import { Assert } from "effect/testing"

const failure = <A>(result: Result.Result<A, CommandLine.CommandLineError>): CommandLine.CommandLineError => {
  if (Result.isSuccess(result)) Assert.fail(`expected a failure, got ${JSON.stringify(result.success)}`)
  return result.failure
}

// A template whose text is one part, written without template escapes.
const template = (text: string) =>
  CommandLine.template(Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray)

describe("CommandLine", () => {
  describe("quote", () => {
    it("quotes for POSIX shells", () => {
      const cases: Array<[CommandLine.Word, string]> = [
        ["plain", "plain"],
        ["path/to.file:1,2@x+y-z_", "path/to.file:1,2@x+y-z_"],
        ["", "''"],
        ["a b", "'a b'"],
        ["it's", "'it'\\''s'"],
        ["a\\b", "'a'\\\\'b'"],
        ["=ls", "'=ls'"],
        ["%self", "'%self'"],
        ["{a,b}", "'{a,b}'"],
        ["~", "'~'"],
        ["#x", "'#x'"],
        ["$HOME", "'$HOME'"],
        ["a\nb", "'a\nb'"],
        [Redacted.make("a b"), "'a b'"]
      ]
      for (const [input, expected] of cases) {
        Assert.strictEquals(Result.getOrThrow(CommandLine.quote(input)), expected, String(input))
      }
      Assert.strictEquals(failure(CommandLine.quote("a\0b")).reason, "NulCharacter")
    })

    it("quotes for PowerShell", () => {
      const cases: Array<[string, string]> = [
        ["plain", "'plain'"],
        ["", "''"],
        ["it's", "'it''s'"],
        ["x\u2019; y\u2018", "'x\u2019\u2019; y\u2018\u2018'"],
        ["\u201A\u201B", "'\u201A\u201A\u201B\u201B'"],
        ["$env:HOME `n", "'$env:HOME `n'"]
      ]
      for (const [input, expected] of cases) {
        Assert.strictEquals(Result.getOrThrow(CommandLine.quote(input, { format: "powershell" })), expected, input)
      }
    })

    it("quotes Windows arguments", () => {
      const cases: Array<[string, string]> = [
        ["plain", "plain"],
        ["a\\b", "a\\b"],
        ["", "\"\""],
        ["a b", "\"a b\""],
        ["a\tb", "\"a\tb\""],
        ["a\"b", "\"a\\\"b\""],
        ["a\\\"b", "\"a\\\\\\\"b\""],
        ["a b\\", "\"a b\\\\\""],
        ["a b\\\\", "\"a b\\\\\\\\\""]
      ]
      for (const [input, expected] of cases) {
        Assert.strictEquals(Result.getOrThrow(CommandLine.quote(input, { format: "windows" })), expected, input)
      }
    })
  })

  describe("join", () => {
    it("joins a program and its arguments", () => {
      const args = ["git", "commit", "-m", "fix: don't"]
      Assert.strictEquals(Result.getOrThrow(CommandLine.join(args)), "git commit -m 'fix: don'\\''t'")
      Assert.strictEquals(
        Result.getOrThrow(CommandLine.join(args, { format: "powershell" })),
        "& 'git' 'commit' '-m' 'fix: don''t'"
      )
      Assert.strictEquals(
        Result.getOrThrow(CommandLine.join(args, { format: "windows" })),
        "git commit -m \"fix: don't\""
      )
      Assert.strictEquals(Result.getOrThrow(CommandLine.join([])), "")
      for (const program of ["time", "nocorrect", "in"]) {
        Assert.strictEquals(Result.getOrThrow(CommandLine.join([program, "x"])), `'${program}' x`)
      }
      const error = failure(CommandLine.join(["echo", "a\0b"]))
      Assert.equals([error.reason, error.message], ["NulCharacter", "Argument 1 contains a NUL character"])
    })

    it("quotes Windows program names without backslash escapes", () => {
      const cases: Array<[string, string]> = [
        ["C:\\Program Files\\app.exe", "\"C:\\Program Files\\app.exe\""],
        ["C:\\tools\\", "C:\\tools\\"],
        ["", "\"\""]
      ]
      for (const [program, expected] of cases) {
        Assert.strictEquals(Result.getOrThrow(CommandLine.join([program], { format: "windows" })), expected)
      }
      Assert.strictEquals(failure(CommandLine.join(["a\"b"], { format: "windows" })).reason, "InvalidArgument")
    })

    it("rejects the argument --% for PowerShell", () => {
      const error = failure(CommandLine.join(["node", "a", "--%"], { format: "powershell" }))
      Assert.equals([error.reason, error.message], [
        "InvalidArgument",
        "Argument 2 is \"--%\", which PowerShell drops when it calls a program"
      ])
      Assert.strictEquals(Result.getOrThrow(CommandLine.quote("--%", { format: "powershell" })), "'--%'")
    })
  })

  describe("display", () => {
    it("masks Redacted words, escapes control characters and accepts any input", () => {
      const words = ["curl", "-H", Redacted.make("Authorization: hunter2"), "a\nb\u001b[2J\0"]
      Assert.strictEquals(CommandLine.display(words), "curl -H <redacted> 'a\\nb\\u001b[2J\\u0000'")
      Assert.strictEquals(
        CommandLine.display(words, { format: "powershell" }),
        "& 'curl' '-H' <redacted> 'a\\nb\\u001b[2J\\u0000'"
      )
      Assert.strictEquals(CommandLine.display(["a\"b", "c d"], { format: "windows" }), "\"a\\\"b\" \"c d\"")
      Assert.strictEquals(CommandLine.display([]), "")
      Assert.strictEquals(CommandLine.display(["if", "x"]), "'if' x")
    })
  })

  describe("template", () => {
    it("removes POSIX quotes and escapes", () => {
      const cases: Array<[string, Array<string>]> = [
        ["", []],
        ["  a \t b  ", ["a", "b"]],
        ["a 'b c' d", ["a", "b c", "d"]],
        ["a \"b \\\"c\\\" \\$d \\\\ \\x\"", ["a", "b \"c\" $d \\ \\x"]],
        ["a\\ b", ["a b"]],
        ["'' \"\"", ["", ""]],
        ["a''b", ["ab"]],
        ["a\\\nb", ["ab"]],
        ["'a\nb' \"c\nd\"", ["a\nb", "c\nd"]],
        ["'$HOME' \\$HOME \"cost$\" cost$", ["$HOME", "$HOME", "cost$", "cost$"]],
        ["find . -exec rm {} \\;", ["find", ".", "-exec", "rm", "{}", ";"]],
        ["env FOO=bar --x=1 a#b x~ '!'", ["env", "FOO=bar", "--x=1", "a#b", "x~", "!"]],
        ["'FOO=bar' cmd", ["FOO=bar", "cmd"]],
        ["a\0b c", ["a\0b", "c"]]
      ]
      for (const [line, expected] of cases) {
        Assert.equals(Result.getOrThrow(template(line)), expected, line)
      }
    })

    it("rejects syntax that needs a shell", () => {
      const cases: Array<[string, CommandLine.CommandLineError["reason"]]> = [
        ["a | b", "UnsupportedSyntax"],
        ["a && b", "UnsupportedSyntax"],
        ["a; b", "UnsupportedSyntax"],
        ["a >f", "UnsupportedSyntax"],
        ["(a)", "UnsupportedSyntax"],
        ["echo $HOME", "UnsupportedSyntax"],
        ["echo ${x}", "UnsupportedSyntax"],
        ["echo $(id)", "UnsupportedSyntax"],
        ["echo `id`", "UnsupportedSyntax"],
        ["echo \"a $x\"", "UnsupportedSyntax"],
        ["echo $'a'", "UnsupportedSyntax"],
        ["ls *.txt", "UnsupportedSyntax"],
        ["curl x?a=1", "UnsupportedSyntax"],
        ["ls [ab]", "UnsupportedSyntax"],
        ["cd ~", "UnsupportedSyntax"],
        ["echo #x", "UnsupportedSyntax"],
        ["echo {a,b}", "UnsupportedSyntax"],
        ["echo a{1..3}", "UnsupportedSyntax"],
        ["=ls", "UnsupportedSyntax"],
        ["FOO=bar cmd", "UnsupportedSyntax"],
        ["FOO+=bar cmd", "UnsupportedSyntax"],
        ["'open", "UnterminatedQuote"],
        ["a \"b", "UnterminatedQuote"],
        ["a\\", "InvalidEscape"]
      ]
      for (const [line, reason] of cases) {
        Assert.strictEquals(failure(template(line)).reason, reason, line)
      }
    })

    it("splits the text and keeps values literal", () => {
      const message = "fix: a b; $HOME"
      Assert.equals(
        Result.getOrThrow(CommandLine.template`git commit -m ${message} "two words" 'it''s'`),
        ["git", "commit", "-m", message, "two words", "its"]
      )
      Assert.equals(
        Result.getOrThrow(CommandLine.template`docker run
          --rm ${"img"}`),
        ["docker", "run", "--rm", "img"]
      )
      Assert.equals(Result.getOrThrow(CommandLine.template`if true`), ["if", "true"])
    })

    it("joins values with the surrounding argument", () => {
      const cases: Array<[Result.Result<Array<CommandLine.Word>, CommandLine.CommandLineError>, Array<string>]> = [
        [CommandLine.template`--x=${1} ${true}`, ["--x=1", "true"]],
        [CommandLine.template`"${"a"} ${"b"}"`, ["a b"]],
        [CommandLine.template`'${"$x"}'-y`, ["$x-y"]],
        [CommandLine.template`cost $${5}`, ["cost", "$5"]],
        [CommandLine.template`a ${""}`, ["a", ""]],
        [CommandLine.template`a ${"b\0"}`, ["a", "b\0"]]
      ]
      for (const [result, expected] of cases) {
        Assert.equals(Result.getOrThrow(result), expected)
      }
    })

    it("adds one argument per array element", () => {
      Assert.equals(Result.getOrThrow(CommandLine.template`ls ${["-l", "a b"]} x`), ["ls", "-l", "a b", "x"])
      Assert.equals(Result.getOrThrow(CommandLine.template`ls ${[]} x`), ["ls", "x"])
      Assert.equals(Result.getOrThrow(CommandLine.template`ls ${["a"]}`), ["ls", "a"])
      for (const result of [CommandLine.template`--x=${["a"]}`, CommandLine.template`${["a"]}b`]) {
        Assert.strictEquals(failure(result).reason, "UnsupportedSyntax")
      }
    })

    it("makes arguments with Redacted values Redacted", () => {
      const password = Redacted.make("hunter2")
      const words = Result.getOrThrow(CommandLine.template`psql "--password=${password}" ${[password]} -h db`)
      Assert.strictEquals(words.length, 5)
      Assert.isTrue(Redacted.isRedacted(words[1]))
      Assert.strictEquals(Redacted.value(words[1] as Redacted.Redacted<string>), "--password=hunter2")
      Assert.strictEquals(words[2], password)
      Assert.strictEquals(CommandLine.display(words), "psql <redacted> <redacted> -h db")
      Assert.strictEquals(Result.getOrThrow(CommandLine.join(words)), "psql '--password=hunter2' hunter2 -h db")
    })

    it("rejects an unclosed quote around a value and invalid escapes", () => {
      const invalidEscape = Object.assign(["echo \\unicode"], { raw: ["echo \\unicode"] })
      invalidEscape[0] = undefined as unknown as string
      const cases: Array<[Result.Result<Array<CommandLine.Word>, CommandLine.CommandLineError>, string]> = [
        [CommandLine.template`echo "${"a"}`, "UnterminatedQuote"],
        [CommandLine.template(invalidEscape as unknown as TemplateStringsArray), "InvalidEscape"]
      ]
      for (const [result, reason] of cases) {
        Assert.strictEquals(failure(result).reason, reason)
      }
    })
  })
})
