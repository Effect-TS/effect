import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path, Stdio } from "effect"
import { Argument, CliConfig, Command, Flag, GlobalFlag } from "effect/cli"
import * as Completions from "effect/cli/Completions"
import * as Bash from "effect/cli/internal/completions/bash"
import { fromCommand } from "effect/cli/internal/completions/descriptor"
import * as Fish from "effect/cli/internal/completions/fish"
import * as PowerShell from "effect/cli/internal/completions/powershell"
import * as Zsh from "effect/cli/internal/completions/zsh"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import { Assert, TestConsole, TestTerminal } from "effect/testing"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ComprehensiveCli } from "../fixtures/ComprehensiveCli.ts"

// ---------------------------------------------------------------------------
// Shared test fixtures
// ---------------------------------------------------------------------------

const simpleCmd = Command.make("greet", {
  name: Argument.String("name").pipe(
    Argument.withDescription("Name to greet")
  ),
  loud: Flag.Boolean("loud").pipe(
    Flag.withAlias("l"),
    Flag.withDescription("Shout the greeting")
  ),
  times: Flag.Int("times").pipe(
    Flag.withDescription("Repeat count"),
    Flag.withDefault(1)
  )
}).pipe(Command.withDescription("Greet someone"))

const withSubcommands = (() => {
  const start = Command.make("start", {
    port: Flag.Int("port").pipe(
      Flag.withAlias("p"),
      Flag.withDescription("Port number")
    ),
    daemon: Flag.Boolean("daemon").pipe(
      Flag.withDescription("Run as daemon")
    )
  }).pipe(Command.withDescription("Start the server"))

  const stop = Command.make("stop", {
    force: Flag.Boolean("force").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Force stop")
    )
  }).pipe(Command.withDescription("Stop the server"))

  return Command.make("server", {
    verbose: Flag.Boolean("verbose").pipe(Flag.withAlias("v")),
    config: Flag.String("config")
  }).pipe(
    Command.withDescription("Server management"),
    Command.withSubcommands([start, stop])
  )
})()

const withChoices = Command.make("deploy", {
  env: Flag.Literals("env", ["dev", "staging", "prod"]).pipe(
    Flag.withDescription("Target environment")
  ),
  region: Argument.Literals("region", ["us-east", "eu-west", "ap-south"]).pipe(
    Argument.withDescription("Deployment region")
  )
}).pipe(Command.withDescription("Deploy application"))

const trickyValues = [
  "it's-fine",
  "node:20",
  "with space",
  "(whoami)",
  "#tag",
  "$HOME",
  "back\\slash",
  `say"hi"`,
  "a*b",
  "a;b",
  "~x",
  "foo'",
  "a!b",
  "\u{1F680}"
]

const withTrickyChoices = Command.make("deploy", {
  mode: Flag.Literals("mode", trickyValues).pipe(
    Flag.withDescription("Deploy mode")
  ),
  target: Argument.Literals("target", ["o'clock", "a:b", "{x,y}", "a\u{1F600}b"]).pipe(
    Argument.withDescription("Deployment target")
  )
}).pipe(Command.withDescription("Deploy application"))

const withPaths = Command.make("process", {
  input: Flag.File("input").pipe(Flag.withDescription("Input file")),
  outDir: Flag.Directory("output-dir").pipe(Flag.withDescription("Output directory")),
  source: Argument.File("source", { mustExist: false }).pipe(
    Argument.withDescription("Source file")
  )
}).pipe(Command.withDescription("Process files"))

const withOptionalDirectoryAndSubcommands = Command.make("example", {
  directory: Argument.Directory("directory").pipe(
    Argument.withDescription("Directory to start in"),
    Argument.optional
  )
}).pipe(
  Command.withSubcommands([
    Command.make("serve").pipe(Command.withDescription("Start the server"))
  ])
)

const nested3Levels = (() => {
  const leaf = Command.make("action", {
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDescription("Dry run mode"))
  }).pipe(Command.withDescription("Perform action"))

  const mid = Command.make("sub").pipe(
    Command.withSubcommands([leaf])
  )

  return Command.make("top").pipe(
    Command.withSubcommands([mid])
  )
})()

const emptyCmd = Command.make("noop").pipe(
  Command.withDescription("Does nothing")
)

const withColonSubcommand = Command.make("tool").pipe(
  Command.withSubcommands([
    Command.make("test:unit").pipe(Command.withDescription("Run unit tests")),
    Command.make("build")
  ])
)

const leaf = (name: string, flag: string): Completions.CommandDescriptor => ({
  name,
  description: undefined,
  flags: [{ name: flag, aliases: [], description: undefined, type: { _tag: "Boolean" } }],
  arguments: [],
  subcommands: []
})

const choicesHelperSource = (script: string): string => {
  const start = script.indexOf("_deploy--choices()")
  const end = script.indexOf("\n}\n", start)
  return script.slice(start, end + 2)
}

const linesWith = (script: string, needle: string): string =>
  script.split("\n").filter((line) => line.includes(needle)).map((line) => line.trim()).join("\n")

/** `script` arguments that run `command` on a pseudo-terminal. */
const scriptArgs = (command: string): Array<string> =>
  process.platform === "linux" ? ["-qec", command, "/dev/null"] : ["-q", "/dev/null", ...command.split(" ")]

const hasBash = spawnSync("bash", ["--noprofile", "--norc", "-c", "complete -F _x x && compgen -W x"]).status === 0
const hasReadline = hasBash &&
  spawnSync("script", scriptArgs("bash --noprofile --norc -c true")).status === 0

/**
 * Type `line`, a tab and Enter into interactive Bash in a directory of
 * `process` fixtures, and return the arguments the command receives.
 */
const replayBashCompletion = (
  line: string,
  descriptor: Completions.CommandDescriptor = fromCommand(withPaths)
): Array<string> => {
  const directory = mkdtempSync(join(tmpdir(), "effect-cli-bash-"))
  try {
    mkdirSync(join(directory, "project files"))
    writeFileSync(join(directory, "project.txt"), "")
    writeFileSync(join(directory, "report data.txt"), "")
    writeFileSync(join(directory, "report.txt"), "")
    writeFileSync(
      join(directory, "rc.bash"),
      [
        Bash.generate(descriptor.name, descriptor),
        `${descriptor.name}() { printf '<%s>\\n' "$@"; }`,
        `PS1='$ ' TMOUT=1`
      ].join("\n")
    )
    // Ctrl-D exits, or ends a quote left open; TMOUT exits once input runs out.
    return spawnSync("script", scriptArgs("bash --noprofile --rcfile rc.bash -i"), {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, HOME: directory },
      input: `${line}\t\n\x04exit\n`,
      timeout: 10_000
    }).stdout
      .split(/\r?\n/)
      .flatMap((text) => text.startsWith("<") && text.endsWith(">") ? [text.slice(1, -1).replace(directory, "~")] : [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// Bash completions
// ---------------------------------------------------------------------------

describe("Bash completions", () => {
  it("completes the active positional argument instead of always using the first", () => {
    const descriptor: Completions.CommandDescriptor = {
      name: "tool",
      description: undefined,
      flags: [
        {
          name: "verbose",
          aliases: ["v"],
          description: undefined,
          type: { _tag: "Boolean" }
        },
        {
          name: "format",
          aliases: ["f"],
          description: undefined,
          type: { _tag: "Choice", values: ["json", "text"] }
        }
      ],
      arguments: [
        {
          name: "source",
          description: undefined,
          required: true,
          variadic: false,
          type: { _tag: "Choice", values: ["one"] }
        },
        {
          name: "target",
          description: undefined,
          required: true,
          variadic: false,
          type: { _tag: "Choice", values: ["two"] }
        }
      ],
      subcommands: []
    }
    const script = Bash.generate("tool", descriptor)

    Assert.includes(script, `for ((i = _command_index + 1; i < cword; i++)); do`)
    Assert.includes(script, `--verbose|-v|--no-verbose) ;;`)
    Assert.includes(script, `--format|-f) _skip_next=1 ;;`)
    Assert.includes(script, `--format=*|-f=*) ;;`)
    Assert.includes(script, `0)\n      _tool--choices "$cur" "$_comp_word" 'one'`)
    Assert.includes(script, `1)\n      _tool--choices "$cur" "$_comp_word" 'two'`)
  })

  it("generates completion function for root command", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "_greet()")
    Assert.includes(script, "complete -F _greet greet")
    Assert.includes(script, `_init_completion -n "$COMP_WORDBREAKS" || return`)
  })

  it("includes subcommand names in word list", () => {
    const desc = fromCommand(withSubcommands)
    const script = Bash.generate("server", desc)
    Assert.includes(script, "start)")
    Assert.includes(script, "stop)")
  })

  it("does not dispatch subcommands from flag values", () => {
    const desc = fromCommand(withSubcommands)
    const script = Bash.generate("server", desc)
    Assert.includes(
      script,
      `for ((i = _command_index + 1; i < cword; i++)); do
    if (( _skip_next )); then
      _skip_next=0
      continue
    fi
    case "\${words[i]}" in
      --config) _skip_next=1 ;;
      --config=*) ;;
      start)`
    )
  })

  it("includes long flag names with -- prefix", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "--loud")
    Assert.includes(script, "--times")
  })

  it("includes short flag aliases", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "-l")
  })

  it("generates --no-<flag> for boolean flags", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "--no-loud")
  })

  it.skipIf(!hasReadline)("completes paths containing spaces as one argument", () => {
    Assert.equals(replayBashCompletion("process --input report\\ d"), ["--input", "report data.txt"])
    Assert.equals(replayBashCompletion("process --output-dir pro"), ["--output-dir", "project files"])
  })

  it.skipIf(!hasReadline)("keeps an expandable or quoted directory as typed", () => {
    Assert.equals(replayBashCompletion("process --input $HOME/report\\ d"), ["--input", "~/report data.txt"])
    Assert.equals(replayBashCompletion(`process --input "./"rep`), ["--input", "./report"])
  })

  it.skipIf(!hasReadline)("completes subcommand names containing a colon", () => {
    Assert.equals(replayBashCompletion("tool test:u", fromCommand(withColonSubcommand)), ["test:unit"])
  })

  it("inlines choice values for choice flags", () => {
    const desc = fromCommand(withChoices)
    const script = Bash.generate("deploy", desc)
    Assert.includes(script, `_deploy--choices "$cur" "$_comp_word" 'dev' 'staging' 'prod'`)
  })

  it("quotes choice values instead of exposing them to compgen -W re-expansion", () => {
    const script = Bash.generate("deploy", fromCommand(withTrickyChoices))
    expect(linesWith(script, `_deploy--choices "$cur"`)).toMatchInlineSnapshot(`
      "_deploy--choices "$cur" "$_comp_word" 'it'\\''s-fine' 'node:20' 'with space' '(whoami)' '#tag' '$HOME' 'back\\slash' 'say"hi"' 'a*b' 'a;b' '~x' 'foo'\\''' 'a!b' '🚀'
      _deploy--choices "$cur" "$_comp_word" 'o'\\''clock' 'a:b' '{x,y}' 'a😀b'"
    `)
    Assert.notIncludes(script, `compgen -W 'it`)
  })

  it("splits words on whitespace only, so a value holding a word-break character stays one word", () => {
    const script = Bash.generate("deploy", fromCommand(withTrickyChoices))
    Assert.includes(script, `_init_completion -n "$COMP_WORDBREAKS" || return`)
  })

  it("emits the choice helper", () => {
    const script = Bash.generate("deploy", fromCommand(withTrickyChoices))
    expect(choicesHelperSource(script)).toMatchInlineSnapshot(`
      "_deploy--choices()
      {
        local _cur="$1" _word="$2"; shift 2

        local _head="\${_cur%"$_word"}"
        local _open=""
        case "$_head" in
          *\\') _open="'" ;;
          *\\") _open='"' ;;
        esac

        local _prefix="$_cur" _committed="$_head"
        _prefix=\${_prefix//\\\\/}; _prefix=\${_prefix//\\"/}; _prefix=\${_prefix//\\'/}
        _committed=\${_committed//\\\\/}; _committed=\${_committed//\\"/}; _committed=\${_committed//\\'/}

        COMPREPLY=()
        local _choice _rest _match
        for _choice in "$@"; do
          [[ "$_choice" == "$_prefix"* ]] || continue
          _rest="\${_choice#"$_committed"}"
          case "$_open" in
            "'")
              if [[ "$_head" == "'" ]]; then
                _match=\${_rest//\\'/\\'\\\\\\'\\'}
              else
                [[ "$_rest" == *\\'* ]] && continue
                _match="$_rest"
              fi
              ;;
            '"')
              _match="\${_rest//\\\\/\\\\\\\\}"
              _match="\${_match//\\$/\\\\$}"
              _match="\${_match//\\\`/\\\\\\\`}"
              _match="\${_match//\\"/\\\\\\"}"
              ;;
            *)
              printf -v _match '%q' "$_rest"
              [[ -z "$_head" && "$_match" == '~'* ]] && _match="\\\\$_match"
              ;;
          esac
          [[ -n "$_open" && "$_match" == *"$_open" ]] && _match+="$_open"
          COMPREPLY+=("$_match")
        done
      }"
    `)
  })

  it("generates separate functions for nested subcommands", () => {
    const desc = fromCommand(withSubcommands)
    const script = Bash.generate("server", desc)
    Assert.includes(script, "_server()")
    Assert.includes(script, "_server_start()")
    Assert.includes(script, "_server_stop()")
    Assert.includes(script, `_server_start "$i"`)
  })

  it("handles commands with no subcommands", () => {
    const desc = fromCommand(emptyCmd)
    const script = Bash.generate("noop", desc)
    Assert.includes(script, "_noop()")
    Assert.includes(script, "complete -F _noop noop")
  })

  it("generates deeply nested functions", () => {
    const desc = fromCommand(nested3Levels)
    const script = Bash.generate("top", desc)
    Assert.includes(script, "_top()")
    Assert.includes(script, "_top_sub()")
    Assert.includes(script, "_top_sub_action()")
  })

  it("wraps script in begin/end markers", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "###-begin-greet-completions-###")
    Assert.includes(script, "###-end-greet-completions-###")
  })

  it("groups flag aliases for used-flag filtering", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "--loud|-l|--no-loud) _used_0=1 ;;")
    Assert.includes(script, "--times) _used_1=1 ;;")
    Assert.includes(script, `[[ -n "$_used_0" ]] || _filtered_flags+=" --loud -l --no-loud"`)
    Assert.includes(script, `[[ -n "$_used_1" ]] || _filtered_flags+=" --times"`)
    // Uses _filtered_flags instead of a static word list
    Assert.includes(script, "compgen -W \"$_filtered_flags\"")
  })

  it("does not generate flag groups for commands with no flags", () => {
    const desc = fromCommand(emptyCmd)
    const script = Bash.generate("noop", desc)
    Assert.notIncludes(script, "_used_0")
    Assert.notIncludes(script, "_filtered_flags")
  })

  it("uses no bash 4 syntax, so the script runs on the bash macOS ships", () => {
    const script = Bash.generate("comprehensive", fromCommand(ComprehensiveCli))
    Assert.notIncludes(script, "local -A")
    Assert.notIncludes(script, "declare -A")
  })

  it("includes inline _init_completion fallback", () => {
    const desc = fromCommand(simpleCmd)
    const script = Bash.generate("greet", desc)
    Assert.includes(script, "if ! type _init_completion &>/dev/null; then")
    Assert.includes(script, "COMPREPLY=()")
    Assert.includes(script, `if [[ "$_line" == [[:blank:]]* ]]; then`)
    Assert.includes(script, "((_i == COMP_CWORD)) && cword=$_j")
    Assert.includes(script, `cur="\${words[cword]}"`)
  })
})

// ---------------------------------------------------------------------------
// Zsh completions
// ---------------------------------------------------------------------------

describe("Zsh completions", () => {
  it("generates _arguments specs for flags", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "_arguments")
    Assert.includes(script, "--loud")
    Assert.includes(script, "--times")
  })

  it("includes flag descriptions in specs", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "Shout the greeting")
    Assert.includes(script, "Repeat count")
  })

  it("includes subcommand descriptions with _describe", () => {
    const desc = fromCommand(withSubcommands)
    const script = Zsh.generate("server", desc)
    Assert.includes(script, "_describe")
    Assert.includes(script, "Start the server")
    Assert.includes(script, "Stop the server")
  })

  it("escapes colons in subcommand names for _describe", () => {
    const script = Zsh.generate("tool", fromCommand(withColonSubcommand))
    Assert.includes(script, `'test\\:unit:Run unit tests'`)
  })

  it("generates --no-<flag> for boolean flags", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "--no-loud")
  })

  it("uses _files for file-type flags", () => {
    const desc = fromCommand(withPaths)
    const script = Zsh.generate("process", desc)
    Assert.includes(script, "_files")
  })

  it("uses _directories for directory-type flags", () => {
    const desc = fromCommand(withPaths)
    const script = Zsh.generate("process", desc)
    Assert.includes(script, "_directories")
  })

  it("inlines choice values with (val1 val2) syntax", () => {
    const desc = fromCommand(withChoices)
    const script = Zsh.generate("deploy", desc)
    Assert.includes(script, "(dev staging prod)")
  })

  it("generates handler functions for nested subcommands", () => {
    const desc = fromCommand(withSubcommands)
    const script = Zsh.generate("server", desc)
    Assert.includes(script, "_server()")
    Assert.includes(script, "_server_start()")
    Assert.includes(script, "_server_stop()")
  })

  it("generates argument specs for positional arguments", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "Name to greet")
  })

  it("generates choice argument completions", () => {
    const desc = fromCommand(withChoices)
    const script = Zsh.generate("deploy", desc)
    Assert.includes(script, "(us-east eu-west ap-south)")
  })

  it("escapes choice values for both the spec quoting and the action list re-parse", () => {
    const script = Zsh.generate("deploy", fromCommand(withTrickyChoices))
    expect(linesWith(script, ":value:(")).toMatchInlineSnapshot(
      `"'(--mode)--mode[Deploy mode]:value:(it\\'\\''s-fine node\\:20 with\\ space \\(whoami\\) \\#tag \\$HOME back\\\\slash say\\"hi\\" a\\*b a\\;b \\~x foo\\'\\'' a\\!b \\🚀)'"`
    )
    expect(linesWith(script, "Deployment target")).toMatchInlineSnapshot(
      `"':Deployment target:(o\\'\\''clock a\\:b \\{x,y\\} a\\😀b)'"`
    )
  })

  it("escapes a closing bracket in flag descriptions", () => {
    const cmd = Command.make("deploy", {
      level: Flag.Literals("level", ["debug", "info"]).pipe(Flag.withDescription("Log level [info]"))
    })
    const script = Zsh.generate("deploy", fromCommand(cmd))
    Assert.includes(script, `'(--level)--level[Log level [info\\]]:value:(debug info)'`)
  })

  it("uses alternative argument sets for positional arguments and subcommands", () => {
    const desc = fromCommand(withOptionalDirectoryAndSubcommands)
    const script = Zsh.generate("example", desc)

    Assert.includes(
      script,
      `    -
    parent-arguments
    ':Directory to start in:_directories'
    -
    subcommands
    '1:command:->command'
    '*::arg:->args'`
    )
    Assert.notIncludes(
      script,
      `    ':Directory to start in:_directories'
    '1:command:->command'`
    )
  })

  it("starts with #compdef directive", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.isTrue(script.startsWith("#compdef greet"))
  })

  it("wraps script in begin/end markers", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "###-begin-greet-completions-###")
    Assert.includes(script, "###-end-greet-completions-###")
  })

  it("declares state machine locals for commands with subcommands", () => {
    const desc = fromCommand(withSubcommands)
    const script = Zsh.generate("server", desc)
    Assert.includes(script, "local context state state_descr line")
    Assert.includes(script, "typeset -A opt_args")
  })

  it("does not declare state machine locals for leaf commands", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.notIncludes(script, "local context state state_descr line")
    Assert.notIncludes(script, "typeset -A opt_args")
  })

  it("uses specs array instead of line continuations", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "local -a specs")
    Assert.includes(script, "specs=(")
    Assert.includes(script, "_arguments \"${specs[@]}\"")
  })

  it("generates exclusion groups for flag aliases", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    // --loud, -l, and --no-loud should share an exclusion group
    Assert.includes(script, "'(--loud -l --no-loud)--loud[Shout the greeting]'")
    Assert.includes(script, "'(--loud -l --no-loud)-l[Shout the greeting]'")
    Assert.includes(script, "'(--loud -l --no-loud)--no-loud[Disable loud]'")
  })

  it("generates exclusion group for flags without aliases", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    // --times has no alias, exclusion group is just (--times)
    Assert.includes(script, "'(--times)--times[Repeat count]:integer:'")
  })

  it("uses Disable description for boolean negation", () => {
    const desc = fromCommand(simpleCmd)
    const script = Zsh.generate("greet", desc)
    Assert.includes(script, "--no-loud[Disable loud]")
  })
})

// ---------------------------------------------------------------------------
// Fish completions
// ---------------------------------------------------------------------------

describe("Fish completions", () => {
  it("scopes nested completions by the full command path", () => {
    const descriptor: Completions.CommandDescriptor = {
      name: "tool",
      description: undefined,
      flags: [],
      arguments: [],
      subcommands: [
        {
          name: "alpha",
          description: undefined,
          flags: [],
          arguments: [],
          subcommands: [leaf("common", "alpha-only")]
        },
        { name: "beta", description: undefined, flags: [], arguments: [], subcommands: [leaf("common", "beta-only")] }
      ]
    }
    const lines = Fish.generate("tool", descriptor).split("\n")
    const alphaOnly = lines.find((line) => line.includes("-l alpha-only"))!
    const betaOnly = lines.find((line) => line.includes("-l beta-only"))!

    Assert.includes(alphaOnly, "__fish_seen_subcommand_from alpha; and __fish_seen_subcommand_from common")
    Assert.includes(betaOnly, "__fish_seen_subcommand_from beta; and __fish_seen_subcommand_from common")
  })

  it("generates complete commands for root subcommands", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    Assert.includes(script, "complete -c server")
    Assert.includes(script, "-a 'start'")
    Assert.includes(script, "-a 'stop'")
  })

  it("generates complete commands for flags with -l and -s", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    Assert.includes(script, "-l loud")
    Assert.includes(script, "-s l")
    Assert.includes(script, "-l times")
  })

  it("generates --no-<flag> for boolean flags", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    Assert.includes(script, "-l no-loud")
  })

  it("uses -r -F for file-type flags", () => {
    const desc = fromCommand(withPaths)
    const script = Fish.generate("process", desc)
    Assert.includes(script, "-r -F")
  })

  it("uses -r -f -a for choice flags", () => {
    const desc = fromCommand(withChoices)
    const script = Fish.generate("deploy", desc)
    Assert.includes(script, "-r -f -a 'dev staging prod'")
  })

  it("escapes choice values for both the string quoting and the expansion of the -a list", () => {
    const script = Fish.generate("deploy", fromCommand(withTrickyChoices))
    expect(linesWith(script, "-r -f -a")).toMatchInlineSnapshot(`
      "complete -c deploy -n 'begin; not __fish_contains_opt mode; or contains -- (commandline -poc)[-1] --mode; end' -l mode -d 'Deploy mode' -r -f -a 'it\\\\\\'s-fine node\\\\:20 with\\\\ space \\\\(whoami\\\\) \\\\#tag \\\\$HOME back\\\\\\\\slash say\\\\"hi\\\\" a\\\\*b a\\\\;b \\\\~x foo\\\\\\' a\\\\!b \\\\🚀'
      complete -c deploy -r -f -a 'o\\\\\\'clock a\\\\:b \\\\{x,y\\\\} a\\\\😀b' -d 'Deployment target'"
    `)
  })

  it("escapes backslashes in descriptions before quotes", () => {
    const trailingBackslash = Command.make("deploy", {
      mode: Flag.Literals("mode", ["a"]).pipe(Flag.withDescription("Path like C:\\"))
    })
    const script = Fish.generate("deploy", fromCommand(trailingBackslash))
    Assert.includes(script, `-d 'Path like C:\\\\'`)
  })

  it("uses -n conditions for nested subcommand flags", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    Assert.includes(script, "__fish_seen_subcommand_from start")
    Assert.includes(script, "__fish_seen_subcommand_from stop")
  })

  it("includes descriptions with -d flag", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    Assert.includes(script, "-d 'Start the server'")
    Assert.includes(script, "-d 'Stop the server'")
  })

  it("handles deeply nested command paths", () => {
    const desc = fromCommand(nested3Levels)
    const script = Fish.generate("top", desc)
    Assert.includes(script, "__fish_seen_subcommand_from action")
    Assert.includes(script, "-l dry-run")
  })

  it("handles commands with no flags", () => {
    const desc = fromCommand(emptyCmd)
    const script = Fish.generate("noop", desc)
    Assert.includes(script, "###-begin-noop-completions-###")
    Assert.includes(script, "###-end-noop-completions-###")
  })

  it("uses __fish_use_subcommand for root level", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    Assert.includes(script, "__fish_use_subcommand")
  })

  it("wraps script in begin/end markers", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    Assert.includes(script, "###-begin-greet-completions-###")
    Assert.includes(script, "###-end-greet-completions-###")
  })

  it("generates used-flag dedup conditions", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    // --loud is boolean with alias -l — gets dedup condition on the -l entry
    Assert.includes(script, "not __fish_contains_opt -s l loud no-loud")
    const lines = script.split("\n")
    const timesLongEntry = lines.find((l) => l.includes("-l times"))!
    Assert.includes(
      timesLongEntry,
      "-n 'begin; not __fish_contains_opt times; or contains -- (commandline -poc)[-1] --times; end'"
    )
    const timesArgEntry = lines.find((l) => l.includes("-a '--times'"))!
    Assert.includes(timesArgEntry, "not __fish_contains_opt times")
  })

  it("combines subcommand and dedup conditions", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    // daemon is boolean — gets subcommand + dedup condition on -l entry
    Assert.includes(script, "__fish_seen_subcommand_from start; and not __fish_contains_opt daemon no-daemon")
    const lines = script.split("\n")
    const portLongEntry = lines.find((l) => l.includes("-l port"))!
    Assert.includes(
      portLongEntry,
      "-n '__fish_seen_subcommand_from start; and begin; not __fish_contains_opt -s p port; or contains -- (commandline -poc)[-1] --port -p; end'"
    )
    const portArgEntry = lines.find((l) => l.includes("-a '--port'"))!
    Assert.includes(portArgEntry, "not __fish_contains_opt -s p port")
  })

  it("root-level subcommands use __fish_use_subcommand without child guard", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    // Root-level subcommands only need __fish_use_subcommand (it already
    // returns false once any subcommand is entered)
    Assert.includes(script, "-n '__fish_use_subcommand' -f -a 'start'")
    Assert.includes(script, "-n '__fish_use_subcommand' -f -a 'stop'")
  })

  it("guards nested child subcommands against re-offering", () => {
    const desc = fromCommand(nested3Levels)
    const script = Fish.generate("top", desc)
    // sub's child "action" should be guarded
    Assert.includes(
      script,
      "__fish_seen_subcommand_from sub; and not __fish_seen_subcommand_from action"
    )
  })

  it("uses Disable description for boolean negation", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    Assert.includes(script, "-l no-loud")
    Assert.includes(script, "-d 'Disable loud'")
  })

  it("suppresses default file completion for commands without path arguments", () => {
    const desc = fromCommand(withSubcommands)
    const script = Fish.generate("server", desc)
    // Root level: bare -f entry to suppress file listing
    Assert.includes(script, "complete -c server -n '__fish_use_subcommand' -f")
    // Leaf subcommand "start" has no path-type args — gets a bare -f entry
    Assert.includes(script, "complete -c server -n '__fish_seen_subcommand_from start' -f")
  })

  it("adds -a entries for flags so they appear on bare TAB", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    const lines = script.split("\n")
    // --loud appears as an -a entry guarded by "not string match" and dedup
    const loudArg = lines.find((l) => l.includes("-a '--loud'"))
    Assert.defined(loudArg)
    Assert.includes(loudArg!, "not string match -q -- \"-*\" (commandline -ct)")
    Assert.includes(loudArg!, "not __fish_contains_opt")
    // --times also appears as an -a entry
    const timesArg = lines.find((l) => l.includes("-a '--times'"))
    Assert.defined(timesArg)
    Assert.includes(timesArg!, "not string match -q -- \"-*\" (commandline -ct)")
    // Boolean negation also gets an -a entry
    const noLoudArg = lines.find((l) => l.includes("-a '--no-loud'"))
    Assert.defined(noLoudArg)
  })

  it("bare-TAB -a entries use double quotes around glob pattern to avoid nested single-quote errors", () => {
    const desc = fromCommand(simpleCmd)
    const script = Fish.generate("greet", desc)
    const lines = script.split("\n")
    const argEntries = lines.filter((l) => /\s-a\s+'--/.test(l))
    Assert.greaterThan(argEntries.length, 0)
    for (const line of argEntries) {
      // The -n condition must use double quotes around -* so it doesn't
      // break the outer single-quoted string (Fish glob parse error).
      Assert.includes(line, "\"-*\"", `bare-TAB entry should use double-quoted glob pattern: ${line}`)
      Assert.notIncludes(line, "'-*'", `bare-TAB entry must NOT use single-quoted glob pattern: ${line}`)
    }
  })

  it("does not suppress file completion for commands with path arguments", () => {
    const desc = fromCommand(withPaths)
    const script = Fish.generate("process", desc)
    // "process" has a path-type positional arg — should NOT get a bare -f entry
    const lines = script.split("\n")
    const bareSuppression = lines.some((line) =>
      // Match bare -f (file suppression) lines that don't have -l, -a, -r, -F
      /^complete -c process( -n '[^']*')? -f$/.test(line)
    )
    Assert.isFalse(bareSuppression, "Commands with path arguments should not suppress file completion")
  })
})

// ---------------------------------------------------------------------------
// PowerShell completions
// ---------------------------------------------------------------------------

describe("PowerShell completions", () => {
  it("registers a native completer with a context per subcommand path", () => {
    const script = PowerShell.generate("top", fromCommand(nested3Levels))
    Assert.includes(script, `Register-ArgumentCompleter -Native -CommandName 'top'`)
    Assert.includes(script, `['sub'] = @{`)
    Assert.includes(script, `['sub action'] = @{`)
    Assert.includes(script, `@{ name = 'action'; description = 'Perform action' }`)
  })

  it("emits flag forms, choice values and path types", () => {
    const simple = PowerShell.generate("greet", fromCommand(simpleCmd))
    Assert.includes(
      linesWith(simple, "name = 'loud'"),
      `forms = @('--loud', '-l'); takesValue = $false`
    )
    Assert.includes(linesWith(simple, "name = 'times'"), `forms = @('--times'); takesValue = $true`)

    const choices = PowerShell.generate("deploy", fromCommand(withChoices))
    Assert.includes(choices, `values = @('dev', 'staging', 'prod')`)
    Assert.includes(choices, `values = @('us-east', 'eu-west', 'ap-south')`)

    const paths = PowerShell.generate("process", fromCommand(withPaths))
    Assert.includes(paths, `pathType = 'file'`)
    Assert.includes(paths, `pathType = 'directory'`)
    Assert.includes(paths, `[System.Management.Automation.CompletionCompleters]::CompleteFilename($typed)`)
    Assert.includes(paths, `$entry.pathType -eq 'directory' -and $file.ResultType -ne 'ProviderContainer'`)
  })

  it("offers only positional values after --", () => {
    const script = PowerShell.generate("server", fromCommand(withSubcommands))
    Assert.includes(script, `if ($endOfOptions) { $position++; continue }`)
    Assert.includes(script, `if ($word -ceq '--') { $endOfOptions = $true; continue }`)
    Assert.includes(script, `if (-not $endOfOptions) {`)
  })

  it("does not treat an option as a pending flag value", () => {
    const script = PowerShell.generate("server", fromCommand(withSubcommands))
    Assert.match(script, /if \(\$flag\.takesValue\) \{\s+if \(-not \$isOption\) \{ continue \}/)
    Assert.includes(script, "if ($null -ne $pending -and $pending.takesValue -and -not $typedIsOption) {")
  })

  it("completes a negative number as a value, not a flag", () => {
    const script = PowerShell.generate("server", fromCommand(withSubcommands))
    Assert.notIncludes(script, "$typed.StartsWith('-')")
    Assert.includes(script, "if ($typedIsOption) {")
  })

  it("offers option-shaped choices only where the CLI reads them as values", () => {
    const script = PowerShell.generate("server", fromCommand(withSubcommands))
    Assert.includes(script, "& $optionLike $value")
  })

  it("tracks used flags case-sensitively", () => {
    const script = PowerShell.generate("server", fromCommand(withSubcommands))
    Assert.notIncludes(script, "$used = @{}")
    Assert.includes(script, "$used = [hashtable]::new([System.StringComparer]::Ordinal)")
  })

  it("emits non-ASCII text as [char] code units", () => {
    const script = PowerShell.generate("deploy", fromCommand(withTrickyChoices))
    Assert.notMatch(script, /[^\n\x20-\x7e]/)
    Assert.includes(script, `('a' + [char]0xD83D + [char]0xDE00 + 'b')`)
  })

  it("preserves line breaks in choice values", () => {
    const cmd = Command.make("tool", { mode: Flag.Literals("mode", ["line\nbreak"]) })
    const script = PowerShell.generate("tool", fromCommand(cmd))
    Assert.includes(script, `values = @(('line' + [char]0x000A + 'break'))`)
  })

  it("escapes values for single-quoted PowerShell literals", () => {
    const script = PowerShell.generate("deploy", fromCommand(withTrickyChoices))
    Assert.includes(script, `'it''s-fine'`)
    Assert.includes(script, `'foo'''`)
    Assert.includes(script, `'o''clock'`)
    Assert.includes(script, `'$HOME'`)
  })

  it("keeps case-distinct subcommand contexts and emits a repeated path once", () => {
    const script = PowerShell.generate("tool", {
      name: "tool",
      description: undefined,
      flags: [],
      arguments: [],
      subcommands: [leaf("config", "lower"), leaf("config", "lower"), leaf("Config", "upper")]
    })
    Assert.strictEquals((script.match(/\['config'\] = @\{/g) ?? []).length, 1)
    Assert.strictEquals((script.match(/\['Config'\] = @\{/g) ?? []).length, 1)
    Assert.strictEquals((script.match(/forms = @\('--lower'\)/g) ?? []).length, 1)
    Assert.strictEquals((script.match(/forms = @\('--upper'\)/g) ?? []).length, 1)
  })
})

// ---------------------------------------------------------------------------
// Completions dispatcher
// ---------------------------------------------------------------------------

describe("Completions", () => {
  it("dispatches to bash generator", () => {
    const desc = fromCommand(simpleCmd)
    const script = Completions.generate("greet", "bash", desc)
    Assert.includes(script, "complete -F _greet greet")
  })

  it("dispatches to zsh generator", () => {
    const desc = fromCommand(simpleCmd)
    const script = Completions.generate("greet", "zsh", desc)
    Assert.includes(script, "#compdef greet")
  })

  it("dispatches to fish generator", () => {
    const desc = fromCommand(simpleCmd)
    const script = Completions.generate("greet", "fish", desc)
    Assert.includes(script, "complete -c greet")
  })

  it("dispatches to powershell generator", () => {
    const desc = fromCommand(simpleCmd)
    const script = Completions.generate("greet", "powershell", desc)
    Assert.includes(script, `Register-ArgumentCompleter -Native -CommandName 'greet'`)
  })

  it("derives a zsh script from a Command tree without running its handlers", () => {
    const handler = () => {
      throw new Error("command handler should not run")
    }
    const cli = Command.make("server", {}, handler).pipe(
      Command.withSubcommands([
        Command.make("start", { port: Flag.Int("port") }, handler)
      ])
    )

    const descriptor = Completions.fromCommand(cli)
    Assert.equals(descriptor.subcommands.map((subcommand) => subcommand.name), ["start"])

    const script = Completions.generate("server", "zsh", descriptor)
    Assert.includes(script, "#compdef server")
    Assert.includes(script, "_server_start()")
    Assert.includes(script, "--port")
  })
})

// ---------------------------------------------------------------------------
// Integration tests with ComprehensiveCli
// ---------------------------------------------------------------------------

describe("Completions integration", () => {
  it("generates valid bash script for ComprehensiveCli", () => {
    const desc = fromCommand(ComprehensiveCli)
    const script = Bash.generate("mycli", desc)

    // Root command
    Assert.includes(script, "_mycli()")
    Assert.includes(script, "complete -F _mycli mycli")

    // Global flags
    Assert.includes(script, "--debug")
    Assert.includes(script, "-d")
    Assert.includes(script, "--quiet")
    Assert.includes(script, "-q")
    Assert.includes(script, "--config")
    Assert.includes(script, "--no-debug")
    Assert.includes(script, "--no-quiet")

    // Subcommands
    Assert.includes(script, "_mycli_admin()")
    Assert.includes(script, "_mycli_copy()")
    Assert.includes(script, "_mycli_build()")
    Assert.includes(script, "_mycli_git()")

    // Nested subcommands
    Assert.includes(script, "_mycli_admin_users()")
    Assert.includes(script, "_mycli_admin_config()")
    Assert.includes(script, "_mycli_git_clone()")
    Assert.includes(script, "_mycli_git_add()")
    Assert.includes(script, "_mycli_git_status()")

    // Deeply nested
    Assert.includes(script, "_mycli_admin_users_list()")
    Assert.includes(script, "_mycli_admin_users_create()")
    Assert.includes(script, "_mycli_admin_config_set()")
    Assert.includes(script, "_mycli_admin_config_get()")
  })

  it("generates valid zsh script for ComprehensiveCli", () => {
    const desc = fromCommand(ComprehensiveCli)
    const script = Zsh.generate("mycli", desc)

    // Zsh directives
    Assert.includes(script, "#compdef mycli")
    Assert.includes(script, "_arguments")
    Assert.includes(script, "_describe")

    // Root function
    Assert.includes(script, "_mycli()")

    // Global flags with descriptions
    Assert.includes(script, "--debug")
    Assert.includes(script, "Enable debug logging")
    Assert.includes(script, "--quiet")

    // Subcommand functions
    Assert.includes(script, "_mycli_admin()")
    Assert.includes(script, "_mycli_copy()")
    Assert.includes(script, "_mycli_build()")
    Assert.includes(script, "_mycli_git()")

    // Nested subcommand functions
    Assert.includes(script, "_mycli_admin_users()")
    Assert.includes(script, "_mycli_git_clone()")

    // File/directory completions
    Assert.includes(script, "_files")
  })

  it("generates valid fish script for ComprehensiveCli", () => {
    const desc = fromCommand(ComprehensiveCli)
    const script = Fish.generate("mycli", desc)

    // Fish complete commands
    Assert.includes(script, "complete -c mycli")

    // Root subcommands
    Assert.includes(script, "-a 'admin'")
    Assert.includes(script, "-a 'copy'")
    Assert.includes(script, "-a 'build'")
    Assert.includes(script, "-a 'git'")

    // Root flags
    Assert.includes(script, "-l debug")
    Assert.includes(script, "-s d")
    Assert.includes(script, "-l quiet")
    Assert.includes(script, "-s q")
    Assert.includes(script, "-l no-debug")
    Assert.includes(script, "-l no-quiet")

    // Descriptions
    Assert.includes(script, "-d 'Administrative commands'")
    Assert.includes(script, "-d 'Build the project'")

    // Nested subcommand conditions
    Assert.includes(script, "__fish_use_subcommand")
    Assert.includes(script, "__fish_seen_subcommand_from admin")
    Assert.includes(script, "__fish_seen_subcommand_from git")
  })
})

describe("Flags with an optional value", () => {
  it("do not take the next word as the flag value", () => {
    const descriptor = fromCommand(Command.make("app", {
      watch: Flag.Literals("watch", ["first-failure", "until-done"]).pipe(
        Flag.withAlias("w"),
        Flag.withDescription("Watch mode"),
        Flag.withOptionalValue("first-failure")
      ),
      file: Argument.Literals("file", ["one", "two"])
    }))

    const bash = Bash.generate("app", descriptor)
    Assert.notIncludes(bash, "--watch|-w)\n")
    Assert.includes(bash, "--watch|-w) ;;")
    Assert.includes(
      Zsh.generate("app", descriptor),
      `'(--watch -w)--watch=-[Watch mode]::value:(first-failure until-done)'`
    )
    Assert.notIncludes(Fish.generate("app", descriptor), "-a 'first-failure until-done'")
    Assert.includes(PowerShell.generate("app", descriptor), "optionalValue = $true;")
  })
})

const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]).status === 0

/** Complete `line` with the generated PowerShell script and return the completion texts. */
const replayPowerShell = (descriptor: Completions.CommandDescriptor, line: string): Array<string> => {
  const directory = mkdtempSync(join(tmpdir(), "effect-cli-pwsh-"))
  try {
    const file = join(directory, "replay.ps1")
    writeFileSync(
      file,
      [
        PowerShell.generate("app", descriptor),
        `$line = '${line.replace(/'/g, "''")}'`,
        `(TabExpansion2 -inputScript $line -cursorColumn $line.Length).CompletionMatches | ForEach-Object { $_.CompletionText }`
      ].join("\n")
    )
    return execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", file], { cwd: directory, encoding: "utf8" })
      .split(/\r?\n/)
      .filter((text) => text !== "")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe("Boolean flags with a custom or disabled negation", () => {
  it("advertise the configured negation name and never the default --no-<flag> form", () => {
    const descriptor = fromCommand(Command.make("app", {
      unsafe: Flag.Boolean("unsafe").pipe(
        Flag.withDescription("Allow unsafe operations"),
        Flag.withoutNegation
      ),
      validate: Flag.Boolean("validate").pipe(
        Flag.withDescription("Validate functions"),
        Flag.withNegation("skip-validate")
      )
    }))

    for (const shell of ["bash", "zsh", "fish", "powershell"] as const) {
      const script = Completions.generate("app", shell, descriptor)
      Assert.includes(script, "--unsafe", shell)
      Assert.notIncludes(script, "no-unsafe", shell)
      Assert.includes(script, "skip-validate", shell)
      Assert.notIncludes(script, "no-validate", shell)
    }
  })

  it.skipIf(!hasPwsh)("PowerShell replay resolves a custom negation before a conflicting alias", () => {
    const descriptor = fromCommand(Command.make("app", {
      validate: Flag.Boolean("validate").pipe(Flag.withNegation("skip")),
      force: Flag.String("force").pipe(Flag.withAlias("skip"))
    }))

    // The parser reads --skip as validate=false, so validate is used and
    // --skip does not wait for a value for force.
    const completions = replayPowerShell(descriptor, "app --skip ")
    Assert.contains(completions, "--force")
    Assert.notContains(completions, "--validate")
  }, 20_000)
})

describe("Repeatable flags", () => {
  const descriptor = Completions.fromCommand(Command.make("app", {
    tag: Flag.String("tag").pipe(Flag.withAlias("t"), Flag.atLeast(1)),
    pair: Flag.String("pair").pipe(Flag.between(1, 2)),
    label: Flag.String("label").pipe(Flag.atMost(1)),
    env: Flag.KeyValuePair("env").pipe(Flag.optional),
    verbose: Flag.Boolean("verbose"),
    source: Flag.String("repo").pipe(Flag.atLeast(1), Flag.orElse(() => Flag.String("file"))),
    target: Flag.String("url").pipe(Flag.orElse(() => Flag.String("host").pipe(Flag.atLeast(1))))
  }))

  it("are flags that accept more than one occurrence", () => {
    Assert.equals(descriptor.flags.map((flag) => [flag.name, flag.repeatable === true]), [
      ["tag", true],
      ["pair", true],
      ["label", false],
      ["env", true],
      ["verbose", false],
      ["repo", true],
      ["file", false],
      ["url", false],
      ["host", true]
    ])
  })

  it("stay offered after they are used", () => {
    const zsh = Completions.generate("app", "zsh", descriptor)
    Assert.includes(zsh, "'*--tag:value:'")
    Assert.includes(zsh, "'*-t:value:'")
    Assert.includes(zsh, "'(--label)--label:value:'")

    const bash = Completions.generate("app", "bash", descriptor)
    Assert.strictEquals(linesWith(bash, `_filtered_flags+=" --tag -t"`), `_filtered_flags+=" --tag -t"`)
    Assert.match(linesWith(bash, `_filtered_flags+=" --label"`), /^\[\[ -n "\$_used_\d+" \]\] \|\| /)

    const fish = Completions.generate("app", "fish", descriptor).split("\n")
    const tagEntries = fish.filter((line) => line.includes("-l tag") || line.includes("-a '--tag'"))
    Assert.strictEquals(tagEntries.length, 2)
    for (const entry of tagEntries) Assert.notIncludes(entry, "__fish_contains_opt")
    const labelEntries = fish.filter((line) => line.includes("-l label") || line.includes("-a '--label'"))
    Assert.strictEquals(labelEntries.length, 2)
    for (const entry of labelEntries) Assert.includes(entry, "__fish_contains_opt")

    const powershell = Completions.generate("app", "powershell", descriptor)
    Assert.includes(linesWith(powershell, "name = 'tag'"), "repeatable = $true;")
    Assert.notIncludes(linesWith(powershell, "name = 'label'"), "repeatable")
  })

  it.skipIf(!hasPwsh)("PowerShell replay offers a repeatable flag again", () => {
    const completions = replayPowerShell(descriptor, "app --tag x --label y -")
    Assert.contains(completions, "--tag")
    Assert.notContains(completions, "--label")
  }, 20_000)
})

describe("Built-in global flags", () => {
  const CliTestLayer = Layer.mergeAll(
    TestConsole.layer,
    FileSystem.layerNoop({}),
    Path.layer,
    TestTerminal.layer(),
    Stdio.layerTest({}),
    Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => Effect.die("Not implemented"))
    )
  )

  it.effect("--completions offers the active CliConfig.builtIns on every command", () =>
    Effect.gen(function*() {
      const app = Command.make("demo").pipe(Command.withSubcommands([Command.make("sub")]))
      yield* Command.runWith(app, { version: "0.0.0" })(["--completions", "bash"]).pipe(
        Effect.provide(CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Completions] }))
      )
      const script = (yield* TestConsole.logLines).join("\n")
      const root = script.indexOf("_demo()")
      const sub = script.indexOf("_demo_sub()")
      for (const section of [script.slice(root, sub), script.slice(sub)]) {
        Assert.includes(section, "--help")
        Assert.includes(section, "--completions")
        Assert.notIncludes(section, "--version")
      }
    }).pipe(Effect.provide(CliTestLayer)))

  it("offers a global flag spelling only where the parser resolves it to that flag", () => {
    const tag = Flag.String("tag").pipe(Flag.optional)
    const release = Command.make("release", {
      version: Flag.String("version"),
      cache: Flag.String("cache"),
      tag
    }).pipe(Command.withGlobalFlags([
      GlobalFlag.Setting("cache")({
        flag: Flag.Boolean("cache").pipe(Flag.withNegation("x"), Flag.withDefault(true))
      }),
      GlobalFlag.Setting("source")({
        flag: Flag.String("file").pipe(Flag.orElse(() => Flag.String("url")), Flag.optional)
      }),
      GlobalFlag.Setting("tag")({ flag: tag })
    ]))
    const app = Command.make("app", {
      verbose: Flag.Boolean("verbose").pipe(Flag.withAlias("v")),
      debug: Flag.Boolean("debug").pipe(Flag.withHidden)
    }).pipe(Command.withSubcommands([release]))

    const root = Completions.fromCommand(app, { builtIns: [GlobalFlag.Help, GlobalFlag.Version] })
    const forms = (descriptor: Completions.CommandDescriptor) =>
      descriptor.flags.map((flag) => [flag.name, flag.aliases, flag.negation, flag.short] as const)

    // --verbose takes -v from the built-in --version flag at the root.
    Assert.equals(forms(root), [
      ["verbose", ["v"], undefined, undefined],
      ["help", ["h"], undefined, undefined],
      ["version", [], undefined, undefined]
    ])

    // Local --version leaves the built-in -v and --no-version available.
    // Local --cache leaves only the global flag's negation, --x.
    const releaseDesc = root.subcommands[0]
    Assert.equals(forms(releaseDesc), [
      ["version", [], undefined, undefined],
      ["cache", [], undefined, undefined],
      ["tag", [], undefined, undefined],
      ["help", ["h"], undefined, undefined],
      ["v", [], "no-version", true],
      ["x", [], false, undefined],
      ["file", [], undefined, undefined],
      ["url", [], undefined, undefined]
    ])

    for (const shell of ["bash", "zsh", "fish", "powershell"] as const) {
      const script = Completions.generate("release", shell, releaseDesc)
      Assert.match(script, shell === "fish" ? /-s v\b/ : /(?<![-\w])-v\b/, shell)
      Assert.notMatch(script, shell === "fish" ? /-l v\b/ : /--v\b/, shell)
    }
  })
})

const hasZsh = spawnSync("zsh", ["--version"]).status === 0

describe("Renamed executables", () => {
  const descriptor = Completions.fromCommand(
    Command.make("app", { rootOnly: Flag.Boolean("root-only") }).pipe(
      Command.withSubcommands([
        Command.make("sub").pipe(
          Command.withSubcommands([
            Command.make("leaf", { leafOnly: Flag.Boolean("leaf-only") })
          ])
        )
      ])
    )
  )

  it.skipIf(!hasBash)("Bash offers root and nested subcommand candidates under the executable name", () => {
    const script = Completions.generate("company-app", "bash", descriptor)
    const output = execFileSync("bash", [
      "--noprofile",
      "--norc",
      "-c",
      [
        `eval "$1"`,
        `[[ "$(complete -p company-app)" =~ -F[[:space:]]+([^[:space:]]+) ]] || exit 1`,
        `handler="\${BASH_REMATCH[1]}"`,
        `for line in "company-app --" "company-app sub leaf --"; do`,
        `  read -ra COMP_WORDS <<< "$line"`,
        `  COMP_CWORD=$(( \${#COMP_WORDS[@]} - 1 ))`,
        `  COMP_LINE="$line"`,
        `  COMPREPLY=()`,
        `  "$handler" "\${COMP_WORDS[0]}" "\${COMP_WORDS[COMP_CWORD]}" "\${COMP_WORDS[COMP_CWORD-1]}" || exit $?`,
        `  printf '%s\\n' "---" "\${COMPREPLY[@]}"`,
        `done`
      ].join("\n"),
      "bash",
      script
    ], { encoding: "utf8" })

    const sections = output.split("---\n").slice(1)
    Assert.strictEquals(sections.length, 2)
    Assert.includes(sections[0], "--root-only")
    Assert.includes(sections[1], "--leaf-only")
  })

  it.skipIf(!hasZsh)("Zsh offers root and nested subcommand candidates across repeated autoloaded requests", () => {
    const directory = mkdtempSync(join(tmpdir(), "effect-cli-zsh-"))
    try {
      writeFileSync(join(directory, "_company-app"), Completions.generate("company-app", "zsh", descriptor))
      const output = execFileSync("zsh", [
        "-fc",
        [
          `fpath=("$1" $fpath)`,
          `autoload -Uz compinit`,
          `compinit -D -i`,
          `_arguments() {`,
          `  if [[ "$1" == "-C" && \${#words} -gt 2 ]]; then`,
          `    state=args`,
          `    words=("\${words[@]:1}")`,
          `    return`,
          `  fi`,
          `  print -rl -- "$@"`,
          `}`,
          `for line in "company-app --" "company-app --" "company-app sub leaf --"; do`,
          `  words=(\${=line})`,
          `  print -r -- "---"`,
          `  "\${_comps[company-app]}" || exit $?`,
          `done`
        ].join("\n"),
        "zsh",
        directory
      ], { encoding: "utf8" })

      const sections = output.split("---\n").slice(1)
      Assert.strictEquals(sections.length, 3)
      Assert.includes(sections[0], "--root-only")
      Assert.includes(sections[1], "--root-only")
      Assert.includes(sections[2], "--leaf-only")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
