---- MODULE Custom ----
\* The effects of the package made with Effectable: services, Config and others. Each
\* works out one effect from itself and the fiber's context, and that runs. None of
\* them changes the fiber.
EXTENDS Start

Itself(a) == Get(a, "self")

\* An instance of Effectable.Class or Mixin: the effect its asEffect returns runs.
RunsItsEffect(a, v, b, w, e) == GivesResultOf(Get(Itself(a), "asEffect"), <<>>, b, e) /\ w = v
\* A service, as in yield* MyService: it succeeds with what the context has for it.
SucceedsWithService(a, v, b, w, e) == Hands(b, succeed(ServiceOf(Itself(a)))) /\ Quiet(v, w, e)
\* A Config: the effect parse returns runs. parse is given the context's provider.
Parses(a, v, b, w, e) ==
  /\ GivesResultOf(Get(Itself(a), "parse"), <<ServiceOf(Fn("effect/ConfigProvider#ConfigProvider"))>>, b, e)
  /\ w = v
\* A Prompt: the effect run returns for it runs.
RunsPrompt(a, v, b, w, e) == (\E run : GivesResultOf(run, <<Itself(a)>>, b, e)) /\ w = v
\* A cli command: the effect that gives its service runs.
RunsService(a, v, b, w, e) == Hands(b, Get(Itself(a), "service")) /\ Quiet(v, w, e)
\* A command of ChildProcess: the effect the context's spawner returns for it runs.
Spawns(a, v, b, w, e) ==
  (\E spawner : GivesResultOf(Get(ServiceOf(spawner), "spawn"), <<Itself(a)>>, b, e)) /\ w = v
\* A workflow activity: the effect that executes it runs.
RunsActivity(a, v, b, w, e) == (\E x : Hands(b, x)) /\ Quiet(v, w, e)
\* A sql statement: it is executed on a connection, and its span ended whatever the
\* outcome. When a function that prepares this throws, it throws that.
Executes(a, v, b, w, e) ==
  /\ w = v
  /\ \/ \E err : Gives(b, [thrown |-> err])
     \/ \E x, end : /\ Hands(b, onExit(x, end, Undefined)) /\ Len(e) = 2
                    /\ e[2].fn = Get(Itself(a), "withConnectionSpan") /\ e[2].out = [ret |-> x]
\* A function made with fnUntraced, such as the evaluate of a Toolkit: it gives an effect
\* that starts the generator when it runs, not before.
MakesGenerator(a, v, b, w, e) ==
  \E body : /\ Get(a, "fn") = Closure("effect/internal/effect#fnUntraced.fn.fn1", <<body>>)
            /\ Hands(b, suspend(Closure("effect/internal/effect#fnUntraced.fn.fn1.fn2", <<body, Itself(a)>>)))
            /\ Quiet(v, w, e)
====
