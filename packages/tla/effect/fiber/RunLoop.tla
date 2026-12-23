---- MODULE RunLoop ----
\* The contract of FiberImpl.runLoop: how the fiber interprets an effect. The
\* loop holds the current effect. Each turn delivers a pending interrupt, then
\* evaluates the current effect once; what comes back is the next one.
EXTENDS Effect

LoopName == "effect/internal/effect#FiberImpl.runLoop"

\* The loop is about to take a turn with the effect cur. was says whether the
\* fiber was already running when the loop started; it is restored at the end.
Loops(b, y, r, cur, was) ==
  \E at, c : b = <<[k |-> "head", of |-> LoopName, at |-> at, values |-> <<y, r, cur>>, saved |-> <<was, c>>]>>
\* The same, whether or not it is turning a failed yield into a failure.
Next(b, cur, was) == Loops(b, TRUE, FALSE, cur, was) \/ Loops(b, FALSE, FALSE, cur, was)
Stops(b, out) == b = <<[k |-> "done", out |-> [ret |-> out]]>>
Was(a) == Get(a, "saved")[1]

Enter(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter"
  /\ e = <<>>
  /\ \/ /\ v.k__5f_autoYielded = TRUE
        /\ w = [v EXCEPT !.k__5f_autoYielded = FALSE, !.k__5f_running = TRUE, !.currentOpCount = 1]
     \/ /\ v.k__5f_autoYielded = FALSE
        /\ w = [v EXCEPT !.k__5f_autoYielded = FALSE, !.k__5f_running = TRUE, !.currentOpCount = 0]
  /\ Loops(b, FALSE, v.k__5f_autoYielded, Arg(Get(a, "args"), 1), v.k__5f_running)

\* A turn: whether the loop is yielding or resuming, and the current effect.
IsYielding(a) == Get(a, "values")[1]
IsResuming(a) == Get(a, "values")[2]
\* A pending interrupt replaces the current effect before anything else.
Current(a, v) ==
  IF v.k__5f_deferredInterrupt = TRUE THEN FailCause(v.k__5f_interruptedCause) ELSE Get(a, "values")[3]

\* The current effect is evaluated, once, with the fiber, and the loop waits
\* below it for what it gives.
Calls(a, v, b, w, e) ==
  /\ e = <<>>
  /\ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE, !.currentOpCount = (v.currentOpCount + 1)]
  /\ Get(Current(a, v), EvaluateKey) # Undefined
  /\ b = <<b[1], b[2]>>
  /\ b[2] = [k |-> "enter", fn |-> Get(Current(a, v), EvaluateKey), self |-> Current(a, v), args |-> <<Fiber>>]
Waits(a, x) ==
  \E at, s : x = [k |-> "wait", of |-> LoopName, at |-> at, saved |-> s] /\ s[1] = Was(a)
\* The fiber yields to the scheduler, which gets a task that runs the current
\* effect. Never on the turn that resumes from such a yield.
Yields(a, v, b, w, e) ==
  /\ IsYielding(a) = FALSE /\ IsResuming(a) = FALSE
  /\ \/ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE,
                       !.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2"),
                       !.k__5f_running = Was(a), !.currentOpCount = (v.currentOpCount + 1)]
     \/ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE,
                       !.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2"),
                       !.k__5f_running = Was(a), !.k__5f_dispatcher = Get(Get(e[1], "out"), "ret"),
                       !.currentOpCount = (v.currentOpCount + 1)]
  /\ Len(e) \in DOMAIN e /\ Get(e[Len(e)], "args")[1] = Closure("effect/internal/effect#FiberImpl.yieldNow.fn1", <<TRUE, Current(a, v), Fiber>>)
  /\ Stops(b, Yield)
\* The current effect is not an effect: the fiber dies, whatever is on the stack.
Rejects(a, v, b, w, e) ==
  /\ e = <<>>
  /\ ~Has(Current(a, v), EvaluateKey)
  /\ w = [v EXCEPT !.stack = <<>>, !.k__5f_deferredInterrupt = FALSE, !.k__5f_running = Was(a),
                   !.currentOpCount = (v.currentOpCount + 1)]
  /\ \E x : Stops(b, Die(x))
\* Its evaluate is not a function: calling it throws, and the error is next.
Breaks(a, v, b, w, e) ==
  /\ e = <<>>
  /\ Has(Current(a, v), EvaluateKey) /\ Get(Current(a, v), EvaluateKey) = Undefined
  /\ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE, !.currentOpCount = (v.currentOpCount + 1)]
  /\ \E x : Loops(b, IsYielding(a), FALSE, Die(x), Was(a))

\* The loop receives what an evaluation gave.
Receives(a, out) == Get(a, "k") = "resume" /\ Get(a, "out") = out
Yielded(a, v) == Receives(a, [ret |-> Yield]) /\ v.k__5f_yielded # Undefined
\* Another effect, or what it threw, is next.
Continues(a, v, b, w, e) ==
  /\ e = <<>> /\ w = v
  /\ \/ \E x : Receives(a, [ret |-> x]) /\ x # Yield /\ Next(b, x, Was(a))
     \/ \E x : Receives(a, [thrown |-> x]) /\ Next(b, Die(x), Was(a))
\* The fiber yielded an exit: the loop is over.
Exits(a, v, b, w, e) ==
  /\ e = <<>> /\ Yielded(a, v) /\ Has(v.k__5f_yielded, ExitKey)
  /\ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE, !.k__5f_yielded = Undefined, !.k__5f_running = Was(a)]
  /\ Stops(b, v.k__5f_yielded)
\* The fiber is suspended.
Suspends(a, v, b, w, e) ==
  /\ e = <<>> /\ Yielded(a, v) /\ ~Has(v.k__5f_yielded, ExitKey)
  /\ v.k__5f_deferredInterrupt = FALSE
  /\ w = [v EXCEPT !.k__5f_deferredInterrupt = FALSE, !.k__5f_running = Was(a)]
  /\ Stops(b, Yield)
\* It was interrupted while it suspended: the suspension is cancelled and the
\* interrupt, still pending, is delivered by the next turn.
Resumes(a, v, b, w, e) ==
  /\ Yielded(a, v) /\ ~Has(v.k__5f_yielded, ExitKey)
  /\ v.k__5f_deferredInterrupt = TRUE
  /\ \E x : e = <<[fn |-> v.k__5f_yielded, args |-> <<>>, out |-> [ret |-> x]]>>
  /\ w = [v EXCEPT !.k__5f_deferredInterrupt = TRUE, !.k__5f_yielded = Undefined]
  /\ Next(b, Yield, Was(a))
\* It says it yielded, but nothing was: that is not an effect.
Unyielded(a, v, b, w, e) ==
  /\ e = <<>> /\ Receives(a, [ret |-> Yield]) /\ v.k__5f_yielded = Undefined
  /\ w = [v EXCEPT !.stack = <<>>, !.k__5f_yielded = Undefined, !.k__5f_running = Was(a)]
  /\ \E x : Stops(b, Die(x))

\* A step of the loop: when it starts, on a turn, and with a result.
RunLoop(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "head" \/ Get(a, "k") = "resume"
  /\ Runs(b, "enter") \/ Runs(b, "head") \/ Runs(b, "done")
  /\ Get(a, "k") = "enter" => Enter(a, v, b, w, e)
  /\ Get(a, "k") = "head" /\ Runs(b, "enter") => Calls(a, v, b, w, e)
  /\ Get(a, "k") = "head" /\ Runs(b, "enter") => Waits(a, b[1])
  /\ Get(a, "k") = "head" /\ Runs(b, "head") => Breaks(a, v, b, w, e)
  /\ Get(a, "k") = "head" /\ Runs(b, "done") /\ e = <<>> => Rejects(a, v, b, w, e)
  /\ Get(a, "k") = "head" /\ Runs(b, "done") /\ e # <<>> => Yields(a, v, b, w, e)
  /\ Get(a, "k") = "resume" => Runs(b, "head") \/ Runs(b, "done")
  /\ Get(a, "k") = "resume" /\ Runs(b, "head") /\ e = <<>> => Continues(a, v, b, w, e)
  /\ Get(a, "k") = "resume" /\ Runs(b, "head") /\ e # <<>> => Resumes(a, v, b, w, e)
  /\ Get(a, "k") = "resume" /\ Runs(b, "done") /\ v.k__5f_yielded = Undefined => Unyielded(a, v, b, w, e)
  /\ Get(a, "k") = "resume" /\ Runs(b, "done") /\ v.k__5f_yielded # Undefined /\ Has(v.k__5f_yielded, ExitKey) =>
       Exits(a, v, b, w, e)
  /\ Get(a, "k") = "resume" /\ Runs(b, "done") /\ v.k__5f_yielded # Undefined /\ ~Has(v.k__5f_yielded, ExitKey) =>
       Suspends(a, v, b, w, e)
====
