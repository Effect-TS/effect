import { describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as PlatformError from "effect/PlatformError"
import { ChildProcess, ChildProcessSpawner, CommandLine } from "effect/process"
import * as Redacted from "effect/Redacted"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import { Assert } from "effect/testing"

const MockExecutorLayer = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(Effect.fnUntraced(function*(command) {
    // For piped commands, flatten to get the first command info
    let cmd = command
    while (cmd._tag === "PipedCommand") {
      cmd = cmd.left
    }
    const executable = cmd._tag === "StandardCommand"
      ? cmd.command
      : "templated"
    const output = new TextEncoder().encode(`mock output for ${executable}`)
    let isReferenced = true
    const reref = Effect.sync(() => {
      if (!isReferenced) {
        isReferenced = true
      }
    })
    return ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(12345),
      stdin: Sink.forEach<Uint8Array, void, never, never>((_chunk) => Effect.void),
      stdout: Stream.fromIterable([output]),
      stderr: Stream.fromIterable([new TextEncoder().encode("")]),
      all: Stream.fromIterable([output]),
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
      exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.sync(() => {
        if (isReferenced) {
          isReferenced = false
        }
        return reref
      })
    })
  }))
)

describe("ChildProcess", () => {
  describe("make", () => {
    it("template literal form should create a standard command", () => {
      const cmd = ChildProcess.make`echo hello`
      Assert.ok(ChildProcess.isStandardCommand(cmd))
      Assert.strictEquals(cmd.command, "echo")
      Assert.equals(cmd.args, ["hello"])
    })

    it("preserves astral Unicode escapes in template arguments", () => {
      const cmd = ChildProcess.make`echo \u{1F600} tail`
      Assert.ok(ChildProcess.isStandardCommand(cmd))
      Assert.equals(cmd.args, ["😀", "tail"])
    })

    it("array form should create a standard command", () => {
      const cmd = ChildProcess.make("node", ["--version"])
      Assert.strictEquals(cmd._tag, "StandardCommand")
      Assert.isTrue(ChildProcess.isStandardCommand(cmd))
      Assert.strictEquals(cmd.command, "node")
      Assert.equals(cmd.args, ["--version"])
    })

    it("options form should pass options to templated command", () => {
      const cmd = ChildProcess.make({ cwd: "/tmp" })`ls -la`
      Assert.ok(ChildProcess.isStandardCommand(cmd))
      Assert.strictEquals(cmd.options.cwd, "/tmp")
    })

    it("template form groups quoted words and keeps values literal", () => {
      const message = "fix: a | b"
      const token = Redacted.make("hunter2")
      const cmd = ChildProcess.make`git commit -m ${message} "two words" ${token} "--user=${token}"`
      Assert.ok(ChildProcess.isStandardCommand(cmd))
      Assert.strictEquals(cmd.command, "git")
      Assert.equals(cmd.args.slice(0, 5), ["commit", "-m", message, "two words", token])
      Assert.isTrue(Redacted.isRedacted(cmd.args[5]))
      Assert.strictEquals(Redacted.value(cmd.args[5] as Redacted.Redacted<string>), "--user=hunter2")
    })

    it("template form throws for shell syntax", () => {
      Assert.throws(() => ChildProcess.make`ls | wc`, CommandLine.CommandLineError)
      Assert.throws(() => ChildProcess.make`echo $HOME`, CommandLine.CommandLineError)
      Assert.throws(() => ChildProcess.make`echo "open`, CommandLine.CommandLineError)
      Assert.throws(() => ChildProcess.make`${Redacted.make("program")} arg`, CommandLine.CommandLineError)
      Assert.throws(() => ChildProcess.prefix`time |`, CommandLine.CommandLineError)
    })

    it("template form with the shell option keeps the script as written", () => {
      const cmd = ChildProcess.make({ shell: true })`echo $HOME | wc -c`
      Assert.ok(ChildProcess.isStandardCommand(cmd))
      Assert.strictEquals(cmd.command, "echo $HOME | wc -c")
      Assert.equals(cmd.args, [])
      Assert.throws(() => ChildProcess.make({ shell: true })`echo ${"value"}`, CommandLine.CommandLineError)
    })

    it("array form with options should work", () => {
      const cmd = ChildProcess.make("git", ["status"], { cwd: "/app" })
      Assert.strictEquals(cmd._tag, "StandardCommand")
      Assert.strictEquals(cmd.command, "git")
      Assert.equals(cmd.args, ["status"])
      Assert.strictEquals(cmd.options.cwd, "/app")
    })
  })

  describe("spawn", () => {
    it.effect("should spawn a templated command", () =>
      Effect.gen(function*() {
        const cmd = ChildProcess.make`echo hello`
        const handle = yield* cmd
        Assert.strictEquals(handle.pid, ChildProcessSpawner.ProcessId(12345))
      }).pipe(Effect.provide(MockExecutorLayer)))

    it.effect("should spawn a standard command", () =>
      Effect.gen(function*() {
        const cmd = ChildProcess.make("node", ["--version"])
        const handle = yield* cmd
        Assert.strictEquals(handle.pid, ChildProcessSpawner.ProcessId(12345))
      }).pipe(Effect.provide(MockExecutorLayer)))

    it.effect("should return a process handle", () =>
      Effect.gen(function*() {
        const cmd = ChildProcess.make`long-running-process`
        const handle = yield* cmd
        Assert.strictEquals(handle.pid, ChildProcessSpawner.ProcessId(12345))
      }).pipe(Effect.provide(MockExecutorLayer)))

    it.effect("collects stdout through Stream APIs", () =>
      Effect.gen(function*() {
        const cmd = ChildProcess.make("cat", ["file.txt"])
        const handle = yield* cmd
        const chunks = yield* Stream.runCollect(handle.stdout)
        Assert.isTrue(chunks.length > 0)
      }).pipe(Effect.provide(MockExecutorLayer)))

    it.effect("should allow waiting for exit code", () =>
      Effect.gen(function*() {
        const cmd = ChildProcess.make`echo test`
        const handle = yield* cmd
        const exitCode = yield* handle.exitCode
        Assert.strictEquals(exitCode, ChildProcessSpawner.ExitCode(0))
      }).pipe(Effect.provide(MockExecutorLayer)))

    it.effect("should unref a process and return a reref effect", () =>
      Effect.gen(function*() {
        const cmd = ChildProcess.make`echo test`
        const handle = yield* cmd
        const reref = yield* handle.unref
        Assert.defined(reref)
        yield* reref
      }).pipe(Effect.provide(MockExecutorLayer)))

    it.effect("should allow restoring the reference within acquireRelease", () =>
      Effect.gen(function*() {
        const handle = yield* ChildProcess.make`echo test`
        // @effect-diagnostics-next-line floatingEffect:off
        yield* Effect.acquireRelease(handle.unref, (reref) => Effect.ignore(reref))
      }).pipe(Effect.provide(MockExecutorLayer)))
  })

  describe("pipeTo", () => {
    it("should create a piped command", () => {
      const pipeline = ChildProcess.make`cat file.txt`.pipe(
        ChildProcess.pipeTo(ChildProcess.make`grep pattern`),
        ChildProcess.pipeTo(ChildProcess.make`wc -l`)
      )
      Assert.strictEquals(pipeline._tag, "PipedCommand")
    })

    it.effect("should allow spawning a pipeline", () =>
      Effect.gen(function*() {
        const pipeline = ChildProcess.make`cat file.txt`.pipe(
          ChildProcess.pipeTo(ChildProcess.make`grep pattern`)
        )
        const handle = yield* pipeline
        Assert.strictEquals(handle.pid, ChildProcessSpawner.ProcessId(12345))
      }).pipe(Effect.provide(MockExecutorLayer)))
  })

  describe("setCwd", () => {
    it("should set cwd on standard commands", () => {
      const standard = ChildProcess.make("ls", ["-la"], { env: { TEST: "1" } })
      const updatedStandard = ChildProcess.setCwd(standard, "/tmp")
      Assert.ok(updatedStandard._tag === "StandardCommand")
      Assert.strictEquals(updatedStandard.options.cwd, "/tmp")
      Assert.equals(updatedStandard.options.env, { TEST: "1" })
    })

    it("should set cwd on all commands in a pipeline", () => {
      const pipeline = ChildProcess.make`cat file`.pipe(
        ChildProcess.pipeTo(ChildProcess.make`grep pattern`)
      )
      const updated = ChildProcess.setCwd(pipeline, "/tmp")
      Assert.strictEquals(updated._tag, "PipedCommand")
      if (updated._tag === "PipedCommand") {
        const left = updated.left
        const right = updated.right
        Assert.ok(left._tag === "StandardCommand")
        Assert.strictEquals(left.options.cwd, "/tmp")
        Assert.ok(right._tag === "StandardCommand")
        Assert.strictEquals(right.options.cwd, "/tmp")
      }
    })
  })

  describe("prefix", () => {
    it("should prefix a standard command and preserve options", () => {
      const command = ChildProcess.make("echo", ["hello"], { cwd: "/tmp", env: { TEST: "1" } })
      const prefixed = command.pipe(ChildProcess.prefix`time`)
      Assert.ok(prefixed._tag === "StandardCommand")
      Assert.strictEquals(prefixed.command, "time")
      Assert.equals(prefixed.args, ["echo", "hello"])
      Assert.strictEquals(prefixed.options.cwd, "/tmp")
      Assert.equals(prefixed.options.env, { TEST: "1" })
    })

    it("should prefix the leftmost command in a pipeline", () => {
      const pipeline = ChildProcess.make`cat file`.pipe(
        ChildProcess.pipeTo(ChildProcess.make`grep pattern`),
        ChildProcess.pipeTo(ChildProcess.make`wc -l`, { from: "stderr" })
      )

      const prefixed = pipeline.pipe(ChildProcess.prefix`time`)
      Assert.ok(prefixed._tag === "PipedCommand")
      Assert.strictEquals(prefixed.options.from, "stderr")

      const left = prefixed.left
      Assert.ok(left._tag === "PipedCommand")

      const leftmost = left.left
      Assert.ok(leftmost._tag === "StandardCommand")
      Assert.strictEquals(leftmost.command, "time")
      Assert.equals(leftmost.args, ["cat", "file"])

      const middle = left.right
      Assert.ok(middle._tag === "StandardCommand")
      Assert.strictEquals(middle.command, "grep")
      Assert.equals(middle.args, ["pattern"])

      const right = prefixed.right
      Assert.ok(right._tag === "StandardCommand")
      Assert.strictEquals(right.command, "wc")
      Assert.equals(right.args, ["-l"])
    })
  })

  describe("guards", () => {
    it("isCommand should detect commands", () => {
      const cmd = ChildProcess.make`echo hello`
      Assert.isTrue(ChildProcess.isCommand(cmd))
      Assert.isFalse(ChildProcess.isCommand({ _tag: "Other" }))
      Assert.isFalse(ChildProcess.isCommand(null))
    })

    it("isStandardCommand should detect standard commands", () => {
      const standard = ChildProcess.make("echo", ["hello"])
      const templated = ChildProcess.make`echo hello`
      const piped = ChildProcess.make`cat file`.pipe(
        ChildProcess.pipeTo(ChildProcess.make`grep pattern`)
      )
      Assert.isTrue(ChildProcess.isStandardCommand(standard))
      Assert.isTrue(ChildProcess.isStandardCommand(templated))
      Assert.isFalse(ChildProcess.isStandardCommand(piped))
    })

    it("isPipedCommand should detect piped commands", () => {
      const single = ChildProcess.make`echo hello`
      const piped = ChildProcess.make`cat file`.pipe(
        ChildProcess.pipeTo(ChildProcess.make`grep pattern`)
      )
      Assert.isFalse(ChildProcess.isPipedCommand(single))
      Assert.isTrue(ChildProcess.isPipedCommand(piped))
    })
  })

  describe("additionalFds", () => {
    describe("parseFdName", () => {
      it("should parse valid fd names", () => {
        Assert.strictEquals(ChildProcess.parseFdName("fd3"), 3)
        Assert.strictEquals(ChildProcess.parseFdName("fd4"), 4)
        Assert.strictEquals(ChildProcess.parseFdName("fd10"), 10)
        Assert.strictEquals(ChildProcess.parseFdName("fd100"), 100)
      })

      it("should reject invalid fd names", () => {
        Assert.isUndefined(ChildProcess.parseFdName("stdin"))
        Assert.isUndefined(ChildProcess.parseFdName("stdout"))
        Assert.isUndefined(ChildProcess.parseFdName("stderr"))
        Assert.isUndefined(ChildProcess.parseFdName("fd0"))
        Assert.isUndefined(ChildProcess.parseFdName("fd1"))
        Assert.isUndefined(ChildProcess.parseFdName("fd2"))
        Assert.isUndefined(ChildProcess.parseFdName("invalid"))
        Assert.isUndefined(ChildProcess.parseFdName("fd"))
        Assert.isUndefined(ChildProcess.parseFdName(""))
      })
    })

    describe("fdName", () => {
      it("should create fd names from numbers", () => {
        Assert.strictEquals(ChildProcess.fdName(3), "fd3")
        Assert.strictEquals(ChildProcess.fdName(4), "fd4")
        Assert.strictEquals(ChildProcess.fdName(10), "fd10")
      })
    })

    describe("command options", () => {
      it("should accept additionalFds option with output fd", () => {
        const cmd = ChildProcess.make("my-program", [], {
          additionalFds: { fd3: { type: "output" } }
        })
        Assert.strictEquals(cmd._tag, "StandardCommand")
        Assert.defined(cmd.options.additionalFds)
        Assert.equals(cmd.options.additionalFds!.fd3, { type: "output" })
      })

      it("should accept additionalFds option with input fd", () => {
        const cmd = ChildProcess.make("my-program", [], {
          additionalFds: { fd3: { type: "input" } }
        })
        Assert.strictEquals(cmd._tag, "StandardCommand")
        Assert.defined(cmd.options.additionalFds)
        Assert.equals(cmd.options.additionalFds!.fd3, { type: "input" })
      })

      it("should accept multiple additional fds", () => {
        const cmd = ChildProcess.make("my-program", [], {
          additionalFds: {
            fd3: { type: "output" },
            fd4: { type: "input" },
            fd5: { type: "output" }
          }
        })
        Assert.strictEquals(cmd._tag, "StandardCommand")
        Assert.defined(cmd.options.additionalFds)
        Assert.equals(cmd.options.additionalFds!.fd3, { type: "output" })
        Assert.equals(cmd.options.additionalFds!.fd4, { type: "input" })
        Assert.equals(cmd.options.additionalFds!.fd5, { type: "output" })
      })

      it("should accept additionalFds with streams", () => {
        const inputStream = Stream.fromIterable([new TextEncoder().encode("test")])
        const cmd = ChildProcess.make("my-program", [], {
          additionalFds: { fd3: { type: "input", stream: inputStream } }
        })
        Assert.strictEquals(cmd._tag, "StandardCommand")
        Assert.defined(cmd.options.additionalFds)
        Assert.equals(cmd.options.additionalFds!.fd3, { type: "input", stream: inputStream })
      })

      it("should accept additionalFds with sinks", () => {
        const outputSink: Sink.Sink<
          Uint8Array<ArrayBufferLike>,
          Uint8Array<ArrayBufferLike>,
          never,
          PlatformError.PlatformError
        > = Sink.succeed(new Uint8Array())
        const cmd = ChildProcess.make("my-program", [], {
          additionalFds: { fd3: { type: "output", sink: outputSink } }
        })
        Assert.strictEquals(cmd._tag, "StandardCommand")
        Assert.defined(cmd.options.additionalFds)
        Assert.equals(cmd.options.additionalFds!.fd3, { type: "output", sink: outputSink })
      })
    })

    describe("ChildProcessHandle additionalFds", () => {
      it.effect("should have additionalFds accessor on handle", () =>
        Effect.gen(function*() {
          const cmd = ChildProcess.make`echo hello`
          const handle = yield* cmd
          Assert.defined(handle.getInputFd)
          Assert.defined(handle.getOutputFd)
        }).pipe(Effect.provide(MockExecutorLayer)))
    })
  })
})
