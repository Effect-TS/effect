---- MODULE Start ----
\* Effects that do something themselves.
EXTENDS Frames

\* The cause of a typed failure with x.
FailureOf(x) ==
  [k__7e_effect_2f_Cause |-> "~effect/Cause",
   reasons |-> <<[k__7e_effect_2f_Cause_2f_Reason |-> "~effect/Cause/Reason", annotations |-> EmptyObject,
                  k__5f_tag |-> "Fail", error |-> x]>>]

\* What asks for the frame that takes a success it has, x, itself: it waits for
\* getCont, and then does what Answered says.
AsksFor(b, x, name) == Asks(b, AskValue, x, name)

\* sync(f): f is called, once. It succeeds with what f returns.
SyncName == "effect/internal/effect#sync.[evaluate]"
Sync(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume"
  /\ Get(a, "k") = "enter" => w = v
  /\ Get(a, "k") = "enter" =>
       \E f : /\ Get(a, "self") = sync(f)
              /\ \/ \E x : e = <<Call(f, <<>>, [ret |-> x])>> /\ AsksFor(b, x, SyncName)
                 \/ \E err : e = <<Call(f, <<>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])
  /\ Get(a, "k") = "resume" => e = <<>> /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a)))
\* suspend(f): f is called, once. The effect it returns runs.
Suspend(a, v, b, w, e) ==
  \E f, out : Get(a, "self") = suspend(f) /\ e = <<Call(f, <<>>, out)>> /\ Gives(b, out) /\ w = v
\* withFiber(f): f is called with the fiber, once. The effect it returns runs.
WithFiber(a, v, b, w, e) ==
  \E f : Get(a, "self") = withFiber(f) /\ Becomes(b, f, withFiber(f), <<Fiber>>) /\ Quiet(v, w, e)
\* withFiberSucceed(f): the same, and it succeeds with the value f returns. It waits
\* for f, keeping nothing, and then for getCont, keeping the value.
FiberSucceedName == "effect/internal/core#withFiberSucceed.[evaluate]"
WithFiberSucceed(a, v, b, w, e) ==
  /\ e = <<>>
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume"
  /\ Get(a, "k") = "enter" => w = v
  /\ Get(a, "k") = "enter" =>
       \E f : /\ Get(a, "self") = withFiberSucceed(f) /\ b = <<b[1], b[2]>>
              /\ b[2] = [k |-> "enter", fn |-> f, self |-> withFiberSucceed(f), args |-> <<Fiber>>]
              /\ \E at : b[1] = [k |-> "wait", of |-> FiberSucceedName, at |-> at, saved |-> <<>>]
  /\ Get(a, "k") = "resume" /\ Get(a, "saved") = <<>> => w = v
  /\ Get(a, "k") = "resume" /\ Get(a, "saved") = <<>> =>
       \/ \E x : Get(a, "out") = [ret |-> x] /\ AsksFor(b, x, FiberSucceedName)
       \/ \E err : Get(a, "out") = [thrown |-> err] /\ Gives(b, [thrown |-> err])
  /\ Get(a, "k") = "resume" /\ Get(a, "saved") # <<>> => Answered(a, v, b, w, ContAKey, succeed(Kept(a)))
\* An error made with YieldableError: it fails with itself.
FailsWithItself(a, v, b, w, e) ==
  Hands(b, FailCause(FailureOf(Get(a, "self")))) /\ Quiet(v, w, e)

\* yieldNow: the scheduler is given one task, which goes on with the fiber as if
\* yieldNow succeeded, and the fiber stops here. Its dispatcher is made first if it
\* has none.
Task == Closure("effect/internal/effect#FiberImpl.yieldNow.fn1", <<FALSE, succeed(Undefined), Fiber>>)
Schedules(d, p, out) == Call(Get(d, "scheduleTask"), <<Task, IF p = Undefined THEN 0 ELSE p>>, out)
YieldNow(a, v, b, w, e) ==
  \E p :
    /\ Get(a, "self") = yieldNowWith(p) /\ Hands(b, Yield)
    /\ v.k__5f_dispatcher # Undefined =>
         /\ e = <<Schedules(v.k__5f_dispatcher, p, Get(e[1], "out"))>>
         /\ w = [v EXCEPT !.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2")]
    /\ v.k__5f_dispatcher = Undefined =>
         \E d :
           /\ e = <<Call(Get(Get(v.cache, "scheduler"), "makeDispatcher"), <<>>, [ret |-> d]),
                   Schedules(d, p, Get(e[2], "out"))>>
           /\ w = [v EXCEPT !.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2"), !.k__5f_dispatcher = d]

\* callback(register, withSignal): register is called once, with the function that
\* resumes the fiber, and a signal if it wants one. If it resumes at once with an
\* effect, that runs. If it does not, the fiber stops here, and what cancels it waits
\* on the stack: what register returned, after aborting the signal if there is one.
Resume == Closure("effect/internal/effect#callbackOptions.fn1.Proto.[evaluate].onCancel.fn1", <<Fiber>>)
Unblock == Closure("effect/internal/effect#callbackOptions.fn1.Proto.[evaluate].fn2", <<Fiber>>)
AbortThen(cancel) == suspend(Closure("effect/internal/effect#callbackOptions.fn1.Proto.[evaluate].cancel.fn1", <<Controller, cancel>>))
Registers(register, signal, out) == <<Call(register, <<Resume, IF signal = TRUE THEN Signal ELSE Undefined>>, out)>>
StopsHere(v, w, waits) == w = [v EXCEPT !.stack = v.stack \o <<cancelsWith(waits)>>, !.k__5f_yielded = Unblock]
\* While register runs it calls the function that resumes with x, and then returns, or
\* throws. The calls are listed as they end.
ResumesAtOnce(x) == Call(Resume, <<x>>, [ret |-> Undefined])
RegistersAnd(x, register, signal, out) ==
  <<ResumesAtOnce(x), Call(register, <<Resume, IF signal = TRUE THEN Signal ELSE Undefined>>, out)>>
Callback(a, v, b, w, e) ==
  \E register, signal, on :
    /\ Get(a, "self") = callback(register, signal, on)
    /\ \/ \E err : e = Registers(register, signal, [thrown |-> err]) /\ Gives(b, [thrown |-> err]) /\ w = v
       \/ \E x, err : e = RegistersAnd(x, register, signal, [thrown |-> err]) /\ Gives(b, [thrown |-> err]) /\ w = v
       \/ \E x, cancel : e = RegistersAnd(x, register, signal, [ret |-> cancel]) /\ Hands(b, x) /\ w = v
       \/ /\ signal = FALSE /\ e = Registers(register, signal, [ret |-> Undefined])
          /\ Hands(b, Yield) /\ w = [v EXCEPT !.k__5f_yielded = Unblock]
       \/ \E cancel : /\ signal = FALSE /\ cancel # Undefined /\ e = Registers(register, signal, [ret |-> cancel])
                      /\ Hands(b, Yield) /\ StopsHere(v, w, cancel)
       \/ \E cancel : /\ signal = TRUE /\ e = Registers(register, signal, [ret |-> cancel])
                      /\ Hands(b, Yield) /\ StopsHere(v, w, AbortThen(cancel))

\* gen: iterate(it) runs a generator. A turn calls it.next with the last value, once.
\*   If the generator is done, the success is what it returned.
\*   If it yielded an effect, that runs, and iterate(it) waits on the stack for its
\*   value. An effect that already succeeded is not run: its value is given to the
\*   next turn. One that already failed is the outcome.
\*   If the generator threw, so does this.
Turning(b, it, x) ==
  \E at, saved : b = <<[k |-> "head", of |-> "effect/internal/effect#fromIteratorUnsafe.fn1.Proto.[contA]", at |-> at, values |-> <<x>>, saved |-> saved]>> /\ saved[1] = it
IsExit(x) == Get(x, ExitKey) = "~effect/Exit"
Turn(it, x, v, b, w, e) ==
  \/ \E err : e = <<Call(Get(it, "next"), <<x>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err]) /\ w = v
  \/ \E r :
       /\ e = <<Call(Get(it, "next"), <<x>>, [ret |-> r])>>
       /\ \/ Get(r, "done") = TRUE /\ SucceedsWith(b, Get(r, "value")) /\ w = v
          \/ /\ Get(r, "done") = FALSE /\ ~IsExit(Get(r, "value"))
             /\ Hands(b, Get(r, "value")) /\ Pushes(v, w, iterate(it))
          \/ /\ Get(r, "done") = FALSE /\ IsExit(Get(r, "value")) /\ Get(Get(r, "value"), TagKey) = "Failure"
             /\ Hands(b, Get(r, "value")) /\ w = v
          \/ /\ Get(r, "done") = FALSE /\ IsExit(Get(r, "value")) /\ Get(Get(r, "value"), TagKey) = "Success"
             /\ Turning(b, it, Get(Get(r, "value"), "value")) /\ w = v
\* It starts as if it had been given undefined.
IterateStarts(a, v, b, w, e) ==
  \E it : /\ Get(a, "self") = iterate(it) /\ Quiet(v, w, e)
         /\ Becomes(b, Fn("effect/internal/effect#fromIteratorUnsafe.fn1.Proto.[contA]"), iterate(it), <<Undefined, Fiber>>)
IterateGoesOn(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "head"
  /\ Get(a, "k") = "enter" => \E it : Get(a, "self") = iterate(it) /\ Turning(b, it, Given(a)) /\ Quiet(v, w, e)
  /\ Get(a, "k") = "head" => Turn(Get(a, "saved")[1], Get(a, "values")[1], v, b, w, e)
====
