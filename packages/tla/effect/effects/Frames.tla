---- MODULE Frames ----
\* Frames: effects that run another one, e, and wait on the stack for its outcome.
\* Each says what it does with a success, or with a failure. An outcome a frame says
\* nothing about goes past it to the frame below, as getCont says.
\*
\* A frame given a success or a failure has been taken off the stack.
EXTENDS HandOn

EffectOf(frame) == Get(frame, ArgsKey)

\* Running the frame runs e, with the frame on top of the stack to receive its
\* outcome. Nothing else changes and nothing is called.
RunsFirst(a, v, b, w, e) ==
  /\ Hands(b, EffectOf(Get(a, "self")))
  /\ Pushes(v, w, Get(a, "self"))
  /\ e = <<>>

\* f is called with x, once, and does this step's work: the effect it returns runs
\* next, and what it throws is thrown. The fiber does not change.
RunsResult(f, x, v, b, w, e) ==
  GivesResultOf(f, <<x>>, b, e) /\ w = v
\* f is called with x, once, and the value it returns is the success.
SucceedsWithResult(f, x, v, b, w, e) ==
  /\ w = v
  /\ \/ \E y : e = <<Call(f, <<x>>, [ret |-> y])>> /\ SucceedsWith(b, y)
     \/ \E err : e = <<Call(f, <<x>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])
\* Nothing is called and the fiber does not change.
Quiet(v, w, e) == w = v /\ e = <<>>

\* andThen(e, next): e succeeded, with any value. next runs.
AndThen(a, v, b, w, e) ==
  \E x, next : Get(a, "self") = andThen(x, next) /\ Hands(b, next) /\ Quiet(v, w, e)
\* flatMap(e, f): e succeeded with x. The effect f(x) runs.
FlatMap(a, v, b, w, e) ==
  \E x, f : Get(a, "self") = flatMap(x, f) /\ RunsResult(f, Given(a), v, b, w, e)
\* map(e, f): e succeeded with x. The success is f(x).
Map(a, v, b, w, e) ==
  \E x, f : Get(a, "self") = map(x, f) /\ SucceedsWithResult(f, Given(a), v, b, w, e)
\* andGive(e, y): e succeeded, with any value. The success is y.
AndGive(a, v, b, w, e) ==
  \E x, y : Get(a, "self") = andGive(x, y) /\ SucceedsWith(b, y) /\ Quiet(v, w, e)
\* tap(e, f): e succeeded with x. The effect f(x) runs, and then the success is x.
Tap(a, v, b, w, e) ==
  \E x, f :
    /\ Get(a, "self") = tap(x, f) /\ w = v
    /\ \/ \E y : e = <<Call(f, <<Given(a)>>, [ret |-> y])>> /\ Hands(b, andGive(y, Given(a)))
       \/ \E err : e = <<Call(f, <<Given(a)>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])
\* tap(e, other): e succeeded with x. other runs, and then the success is x.
TapWith(a, v, b, w, e) ==
  \E x, other : Get(a, "self") = tapWith(x, other) /\ Hands(b, andGive(other, Given(a))) /\ Quiet(v, w, e)

\* catchCause(e, f): e failed with the cause c. The effect f(c) runs.
CatchCause(a, v, b, w, e) ==
  \E x, f : Get(a, "self") = catchCause(x, f) /\ RunsResult(f, Given(a), v, b, w, e)
\* matchCauseEffect(e, {onSuccess: f, onFailure: g}): the effect f(x) runs if e
\* succeeded with x, and g(c) if it failed with the cause c.
MatchEffectSuccess(a, v, b, w, e) ==
  \E x, f, g : Get(a, "self") = matchCauseEffect(x, f, g) /\ RunsResult(f, Given(a), v, b, w, e)
MatchEffectFailure(a, v, b, w, e) ==
  \E x, f, g : Get(a, "self") = matchCauseEffect(x, f, g) /\ RunsResult(g, Given(a), v, b, w, e)
\* matchCause(e, o): the success is o.onSuccess(x), or o.onFailure(c).
MatchCauseSuccess(a, v, b, w, e) ==
  \E x, o : Get(a, "self") = matchCause(x, o) /\ SucceedsWithResult(Get(o, "onSuccess"), Given(a), v, b, w, e)
MatchCauseFailure(a, v, b, w, e) ==
  \E x, o : Get(a, "self") = matchCause(x, o) /\ SucceedsWithResult(Get(o, "onFailure"), Given(a), v, b, w, e)
\* match(e, o): the same, but only a typed failure is handled. When the cause has
\* none, nothing is called and it fails with what the cause has.
MatchSuccess(a, v, b, w, e) ==
  \E x, o : Get(a, "self") = match(x, o) /\ SucceedsWithResult(Get(o, "onSuccess"), Given(a), v, b, w, e)
MatchFailure(a, v, b, w, e) ==
  \E x, o, found :
    /\ Get(a, "self") = match(x, o) /\ found = Recoverable(Given(a))
    /\ \/ /\ Get(found, TagKey) = "Success"
          /\ SucceedsWithResult(Get(o, "onFailure"), Get(found, "success"), v, b, w, e)
       \/ Get(found, TagKey) = "Failure" /\ Hands(b, FailCause(Get(found, "failure"))) /\ Quiet(v, w, e)

\* exit(e): it runs e, and succeeds with the exit of e, a success or a failure.
ExitRuns(a, v, b, w, e) ==
  \E x : Get(a, "self") = exitOf(x) /\ Hands(b, x) /\ Pushes(v, w, exitOf(x)) /\ e = <<>>
ExitSuccess(a, v, b, w, e) == SucceedsWith(b, succeed(Given(a))) /\ Quiet(v, w, e)
ExitFailure(a, v, b, w, e) == SucceedsWith(b, FailCause(Given(a))) /\ Quiet(v, w, e)
====
