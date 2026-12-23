---- MODULE Lifecycle ----
\* The fiber from outside. Code that holds a fiber can poll it, observe it and
\* interrupt it. Code that was given the function to resume one can do that.
EXTENDS RunLoop

\* The stack is as it was.
KeepsStack(v, w) == Sets(v, w, "stack", v.stack)
EvaluateName == "effect/internal/effect#FiberImpl.evaluate"
Exited(v) == v.k__5f_exit # Undefined
Finishes1(b) == \E x : Hands(b, x)

\* evaluate(x) runs x on the fiber, from the start or where it stopped. If the fiber
\* exited, nothing happens. Otherwise what keeps the fiber stopped, if anything, is
\* told so, once, and the run loop runs x.
\*
\* When the run loop gives Yield the fiber stopped again. When it gives an exit:
\*   if the fiber has children, an effect that interrupts them runs first, and then the
\*     exit is evaluated again. The fiber cannot be interrupted meanwhile;
\*   else that is the fiber's exit, and the observers it has are called with it, each
\*     once, in the order they came. It then has none. One that throws ends this: the
\*     ones after it are not called.
\* fiberInterruptAll gives an effect, and does nothing else.
GivesEffect(v, self, args, w, out) == w = v /\ \E x : out = [ret |-> x] /\ x # Yield
HasChildren(v) == v.k__5f_children # Undefined /\ Get(v.k__5f_children, "size") > 0
\* x interrupts the children, and then the exit is evaluated.
GivesExit(exit) == Closure("effect/internal/effect#fiberInterruptChildren.fn1", <<exit>>)
InterruptsChildren(x, exit) == flatMap(x, GivesExit(exit))
WaitsForLoop(b, x) ==
  /\ b = <<b[1], b[2]>>
  /\ b[2] = [k |-> "enter", fn |-> Fn(LoopName), self |-> Fiber, args |-> <<x>>]
  /\ \E at, s : b[1] = [k |-> "wait", of |-> EvaluateName, at |-> at, saved |-> s]
\* About to call the observer after the first i of os.
Notifying(b, os, i, exit) ==
  \E at : b = <<[k |-> "head", of |-> EvaluateName, at |-> at, values |-> <<i>>, saved |-> <<os, exit>>]>>
\* x is the exit now, and the fiber has no observers left.
TakesExit(v, w, x) ==
  \/ w = [v EXCEPT !.k__5f_exit = x, !.k__5f_observers = Undefined]
  \/ w = [v EXCEPT !.k__5f_exit = x, !.k__5f_observers = Undefined, !.k__5f_children = Undefined]
Evaluates(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume" \/ Get(a, "k") = "head"
  /\ Get(a, "k") = "enter" /\ Exited(v) => w = v /\ e = <<>> /\ Hands(b, Undefined)
  /\ Get(a, "k") = "enter" /\ ~Exited(v) =>
       /\ w = [v EXCEPT !.k__5f_yielded = Undefined, !.k__5f_exit = Undefined]
       /\ \/ v.k__5f_yielded = Undefined /\ e = <<>> /\ WaitsForLoop(b, Given(a))
          \/ /\ v.k__5f_yielded # Undefined /\ e = <<Call(v.k__5f_yielded, <<>>, [ret |-> Undefined])>>
             /\ WaitsForLoop(b, Given(a))
          \/ v.k__5f_yielded # Undefined /\ \E err : Gives(b, [thrown |-> err])
  /\ Get(a, "k") = "resume" => e = <<>>
  /\ Get(a, "k") = "resume" /\ Has(Get(a, "out"), "thrown") => w = v /\ Gives(b, Get(a, "out"))
  /\ Get(a, "k") = "resume" /\ Get(a, "out") = [ret |-> Yield] => w = v /\ Hands(b, Undefined)
  /\ Get(a, "k") = "resume" /\ ~Has(Get(a, "out"), "thrown") /\ Get(a, "out") # [ret |-> Yield] =>
       LET exit1 == Get(Get(a, "out"), "ret") IN
       \/ /\ HasChildren(v) /\ w = [v EXCEPT !.interruptible = FALSE]
          /\ \E x : x # Yield /\ Becomes(b, Fn(EvaluateName), Fiber, <<InterruptsChildren(x, exit1)>>)
       \/ /\ TakesExit(v, w, exit1)
          /\ \/ v.k__5f_observers = Undefined /\ Hands(b, Undefined)
             \/ v.k__5f_observers # Undefined /\ Notifying(b, v.k__5f_observers, 0, exit1)
  /\ Get(a, "k") = "head" => w = v \/ w = [v EXCEPT !.k__5f_children = Undefined]
  /\ Get(a, "k") = "head" =>
       LET os == Get(a, "saved")[1]
           exit1 == Get(a, "saved")[2]
           i == Get(a, "values")[1]
       IN
       \/ i >= Len(os) /\ e = <<>> /\ Hands(b, Undefined)
       \/ /\ i \in Nat /\ i + 1 <= Len(os)
          /\ \/ \E x : e = <<Call(os[i + 1], <<exit1>>, [ret |-> x])>> /\ Notifying(b, os, i + 1, exit1) /\ w = v
             \/ \E err : e = <<Call(os[i + 1], <<exit1>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err]) /\ w = v

CallsAtOnce(cb, exit, b, e) ==
  \/ \E x : e = <<Call(cb, <<exit>>, [ret |-> x])>> /\ Finishes1(b)
  \/ \E err : e = <<Call(cb, <<exit>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])

\* pollUnsafe(): the exit, or undefined when it has none.
Polls(a, v, b, w, e) == Hands(b, v.k__5f_exit) /\ e = <<>> /\ Sets(v, w, "k__5f_observers", v.k__5f_observers) /\ KeepsStack(v, w)
\* addObserver(cb): if the fiber exited, cb is called with the exit at once, and not
\* kept. Otherwise it is not called, and it is the last of the observers.
AddsObserver(a, v, b, w, e) ==
  /\ KeepsStack(v, w)
  /\ Exited(v) => w = v /\ CallsAtOnce(Given(a), v.k__5f_exit, b, e)
  /\ ~Exited(v) => e = <<>> /\ Finishes1(b)
  /\ ~Exited(v) /\ v.k__5f_observers = Undefined => Sets(v, w, "k__5f_observers", <<Given(a)>>)
  /\ ~Exited(v) /\ v.k__5f_observers # Undefined => Sets(v, w, "k__5f_observers", v.k__5f_observers \o <<Given(a)>>)
\* removeObserver(cb), what addObserver returns does this: cb is taken out once, and
\* nothing is called.
RemovesObserver(a, v, b, w, e) ==
  /\ e = <<>> /\ Hands(b, Undefined) /\ KeepsStack(v, w)
  /\ Exited(v) \/ v.k__5f_observers = Undefined => Sets(v, w, "k__5f_observers", v.k__5f_observers)
  /\ ~Exited(v) /\ v.k__5f_observers # Undefined =>
       \/ IndexOf(v.k__5f_observers, Given(a), 0) /\ Sets(v, w, "k__5f_observers", v.k__5f_observers)
       \/ \E i : /\ IndexOf(v.k__5f_observers, Given(a), i) /\ i # 0
               /\ Sets(v, w, "k__5f_observers", Without(v.k__5f_observers, i))

\* interruptUnsafe(id): if the fiber exited nothing happens. Otherwise the interrupt is
\* added to the ones it has. If the fiber can be interrupted now, it is: at the next
\* turn of the run loop when it is running, or at once, with a failure, when it stopped.
\* If it cannot, the interrupt waits.
InterruptOf(a) ==
  LET by == InterruptBy(Given(a))
      notes == Arg(Get(a, "args"), 2)
  IN IF notes = Undefined THEN by ELSE Annotated(by, Get(notes, "mapUnsafe"))
AllInterrupts(a, v) ==
  IF v.k__5f_interruptedCause = Undefined THEN InterruptOf(a) ELSE AddInterrupts(v.k__5f_interruptedCause, InterruptOf(a))
InterruptsFiber(a, v, b, w, e) ==
  /\ e = <<>> /\ KeepsStack(v, w)
  /\ Exited(v) => w = v /\ Hands(b, Undefined)
  /\ ~Exited(v) => Sets(v, w, "k__5f_interruptedCause", AllInterrupts(a, v))
  /\ ~Exited(v) /\ v.interruptible = FALSE =>
       Hands(b, Undefined) /\ Sets(v, w, "k__5f_deferredInterrupt", v.k__5f_deferredInterrupt)
  /\ ~Exited(v) /\ v.interruptible = TRUE /\ v.k__5f_running = TRUE =>
       Hands(b, Undefined) /\ Sets(v, w, "k__5f_deferredInterrupt", TRUE)
  /\ ~Exited(v) /\ v.interruptible = TRUE /\ v.k__5f_running = FALSE =>
       Becomes(b, Fn(EvaluateName), Fiber, <<FailCause(AllInterrupts(a, v))>>)

\* Resuming. A fiber that stopped goes on at most once: the first to resume it says so
\* in resumed, which they share, and the others do nothing.
Resumed(v) == v.k_captured_5f_resumed
\* What evaluate tells: the others are too late.
Unblocks(a, v, b, w, e) == e = <<>> /\ Hands(b, Undefined) /\ w = [v EXCEPT !.k_captured_5f_resumed = TRUE]
\* The function callback gave register, called with an effect. Before register returned,
\* the effect is only noted: callback then runs it. Later the fiber goes on with it.
CallbackResumes(a, v, b, w, e) ==
  /\ e = <<>> /\ KeepsStack(v, w)
  /\ Sets(v, w, "k_captured_5f_resumed", TRUE)
  /\ Resumed(v) = TRUE => Hands(b, Undefined)
  /\ Resumed(v) = FALSE /\ v.k_captured_5f_yielded = FALSE =>
       Hands(b, Undefined) /\ Sets(v, w, "k_captured_5f_yielded", Given(a))
  /\ Resumed(v) = FALSE /\ v.k_captured_5f_yielded # FALSE => Becomes(b, Fn(EvaluateName), Fiber, <<Given(a)>>)
\* The task yieldNow gave the scheduler, for the effect x. That the others are too late
\* is told by evaluate.
SchedulerResumes(a, v, b, w, e) ==
  \E automatic, x :
    /\ Get(a, "fn") = Closure("effect/internal/effect#FiberImpl.yieldNow.fn1", <<automatic, x, Fiber>>)
    /\ e = <<>> /\ KeepsStack(v, w)
    /\ Resumed(v) = TRUE => Hands(b, Undefined)
    /\ Resumed(v) = FALSE => Becomes(b, Fn(EvaluateName), Fiber, <<x>>) /\ Sets(v, w, "k__5f_autoYielded", automatic)
====
