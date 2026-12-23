---- MODULE Stack ----
\* The fiber keeps the stack: while it runs an effect, what was on the stack stays
\* there, until the effect finishes and its outcome comes to the top of it.
\*
\* This is about every function of the runtime.
EXTENDS Contracts

\* The stack st is still there, with what was added since on top of it.
Keeps(st, v) == Grows(st, v.stack)
\* getCont looks at the top of the stack for who takes an outcome.
Arrives(s) == Get(s.top, "k") = "head" /\ Owner(s.top) = SearchName
\* What the run loop is given is an effect, and what says that it stopped did stop it.
\* Types say so.
GivenEffects(s) ==
  /\ Owner(s.top) = LoopName /\ Get(s.top, "k") = "head" => Get(Current(s.top, s.view), EvaluateKey) # Undefined
  /\ Owner(s.top) = LoopName /\ Get(s.top, "k") = "resume" /\ Get(s.top, "out") = [ret |-> Yield] => s.view.k__5f_yielded # Undefined

\* The top frame is taken off, and that frame's ensure continuation may add some.
Takes(v, w) == v.stack # <<>> /\ Grows(Front(v.stack), w.stack)

\* By contract, what each function does to the stack.
LEMMA LoopStack == \A s, b, w, e :
  RunLoop(s.top, s.view, b, w, e) /\ "stack" \in DOMAIN s.view /\ Owner(s.top) = LoopName /\ GivenEffects(s) => w.stack = s.view.stack
  <1> SUFFICES ASSUME NEW s, NEW b, NEW w, NEW e, RunLoop(s.top, s.view, b, w, e), "stack" \in DOMAIN s.view, Owner(s.top) = LoopName,
                      GivenEffects(s)
               PROVE w.stack = s.view.stack
    OBVIOUS
  <1>1. ~Rejects(s.top, s.view, b, w, e) \/ Get(s.top, "k") # "head" BY DEF GivenEffects, Rejects, Has, Get
  <1>2. ~Unyielded(s.top, s.view, b, w, e) \/ Get(s.top, "k") # "resume" BY DEF GivenEffects, Unyielded, Receives
  <1> QED BY <1>1, <1>2 DEF RunLoop, Enter, Calls, Breaks, Yields, Continues, Exits, Suspends, Resumes
LEMMA TakenTakes == \A v, w, out : Taken(v, w, out) /\ "stack" \in DOMAIN v => Takes(v, w)
  BY GrowsSame DEF Taken, Takes, Ensures, StackGrows
LEMMA SearchStack == \A a, v, b, w, e :
  GetContStep(a, v, b, w, e) /\ "stack" \in DOMAIN v => w.stack = v.stack \/ (Get(a, "k") = "head" /\ Takes(v, w))
  BY TakenTakes DEF GetContStep, GoesOn, Passes, Finishes, Ends
LEMMA SetsStack == \A v, w, new : Sets(v, w, "stack", new) /\ "stack" \in DOMAIN v /\ Grows(v.stack, new) => Grows(v.stack, w.stack)
  BY DEF Sets
LEMMA HandOnStack == \A a, v, b, w, e : "stack" \in DOMAIN v =>
  /\ Succeed(a, v, b, w, e) \/ SucceedWith(a, v, b, w, e) => w.stack = v.stack
  /\ Fail(a, v, b, w, e) \/ Interrupts(a, v, b, w, e) => w.stack = v.stack
  BY DEF Succeed, SucceedWith, Answered, Fail, Interrupts, Same, StackStays
LEMMA FramesStack == \A a, v, b, w, e : "stack" \in DOMAIN v =>
  /\ RunsFirst(a, v, b, w, e) \/ ExitRuns(a, v, b, w, e) \/ OnExitRuns(a, v, b, w, e) \/ AddsFinalizer(a, v, b, w, e)
     => Grows(v.stack, w.stack)
  /\ \/ AndThen(a, v, b, w, e) \/ FlatMap(a, v, b, w, e) \/ Map(a, v, b, w, e) \/ AndGive(a, v, b, w, e)
     \/ Tap(a, v, b, w, e) \/ TapWith(a, v, b, w, e) \/ CatchCause(a, v, b, w, e)
     => w.stack = v.stack
  /\ \/ MatchEffectSuccess(a, v, b, w, e) \/ MatchEffectFailure(a, v, b, w, e) \/ MatchCauseSuccess(a, v, b, w, e)
     \/ MatchCauseFailure(a, v, b, w, e) \/ MatchSuccess(a, v, b, w, e) \/ MatchFailure(a, v, b, w, e)
     \/ ExitSuccess(a, v, b, w, e) \/ ExitFailure(a, v, b, w, e)
     => w.stack = v.stack
  /\ OnExitSuccess(a, v, b, w, e) \/ OnExitFailure(a, v, b, w, e) \/ BothFailed(a, v, b, w, e) => w.stack = v.stack
  BY GrowsAdded DEF RunsFirst, ExitRuns, OnExitRuns, AddsFinalizer, Pushes, AndThen, FlatMap, Map, AndGive, Tap, TapWith,
    CatchCause, MatchEffectSuccess, MatchEffectFailure, MatchCauseSuccess, MatchCauseFailure, MatchSuccess, MatchFailure,
    ExitSuccess, ExitFailure, OnExitSuccess, OnExitFailure, BothFailed, Quiet, RunsResult, SucceedsWithResult
LEMMA RegionStack == \A v, w : "stack" \in DOMAIN v /\ (Shielded(v, w) \/ Opened(v, w) \/ AsItWas(v, w)) => Grows(v.stack, w.stack)
  BY SetsStack, GrowsSame, GrowsAdded DEF Shielded, Opened, AsItWas
LEMMA InterruptionStack == \A a, v, b, w, e : "stack" \in DOMAIN v /\ v.interruptible \in BOOLEAN =>
  /\ \/ Uninterruptible(a, v, b, w, e) \/ Interruptible(a, v, b, w, e) \/ UninterruptibleMask(a, v, b, w, e)
     \/ InterruptibleMask(a, v, b, w, e) \/ EntersUninterruptible(a, v, b, w, e) \/ EntersInterruptible(a, v, b, w, e)
     \/ CancelShields(a, v, b, w, e)
     => Grows(v.stack, w.stack)
  /\ Restores(a, v, b, w, e) \/ InterruptWaited(a, v, b, w, e) \/ Cancels(a, v, b, w, e) => Grows(v.stack, w.stack)
  /\ OnExitShields(a, v, b, w, e) => Grows(v.stack, w.stack)
  BY RegionStack, SetsStack, GrowsSame DEF Uninterruptible, Interruptible, UninterruptibleMask, InterruptibleMask,
    EntersUninterruptible, EntersInterruptible, CancelShields, Restores, InterruptWaited, Cancels, OnExitShields, Quiet
LEMMA StartStack == \A a, v, b, w, e : "stack" \in DOMAIN v =>
  /\ Sync(a, v, b, w, e) \/ WithFiberSucceed(a, v, b, w, e) => w.stack = v.stack
  /\ Suspend(a, v, b, w, e) \/ WithFiber(a, v, b, w, e) \/ FailsWithItself(a, v, b, w, e) => w.stack = v.stack
  /\ YieldNow(a, v, b, w, e) => w.stack = v.stack
  /\ Callback(a, v, b, w, e) => Grows(v.stack, w.stack)
  /\ IterateStarts(a, v, b, w, e) => w.stack = v.stack
  /\ IterateGoesOn(a, v, b, w, e) => Grows(v.stack, w.stack)
  BY GrowsSame, GrowsAdded DEF Sync, WithFiberSucceed, Answered, Suspend, WithFiber, FailsWithItself, YieldNow, Callback,
    StopsHere, IterateStarts, IterateGoesOn, Turn, Pushes, Quiet
LEMMA LoopsStack == \A a, v, b, w, e : "stack" \in DOMAIN v =>
  /\ WhileStarts(a, v, b, w, e) \/ WhileGoesOn(a, v, b, w, e) => Grows(v.stack, w.stack)
  /\ ConstTrue(a, v, b, w, e) \/ ConstUndefined(a, v, b, w, e) \/ Constant(a, v, b, w, e) => w.stack = v.stack
  /\ GivesYieldNow(a, v, b, w, e) \/ GivesTheExit(a, v, b, w, e) => w.stack = v.stack
  BY GrowsSame, GrowsAdded DEF WhileStarts, WhileGoesOn, StepsAndAsks, ConstTrue, ConstUndefined, Constant, GivesYieldNow, GivesTheExit, Computed

LEMMA CustomStack == \A a, v, b, w, e :
  /\ \/ RunsItsEffect(a, v, b, w, e) \/ SucceedsWithService(a, v, b, w, e) \/ Parses(a, v, b, w, e)
     \/ RunsPrompt(a, v, b, w, e) \/ RunsService(a, v, b, w, e) \/ Spawns(a, v, b, w, e)
     => w = v
  /\ RunsActivity(a, v, b, w, e) \/ Executes(a, v, b, w, e) \/ MakesGenerator(a, v, b, w, e) => w = v
  BY DEF RunsItsEffect, SucceedsWithService, Parses, RunsPrompt, RunsService, Spawns, RunsActivity, Executes, MakesGenerator, Quiet

LEMMA ModulesStack == \A a, v, b, w, e : "stack" \in DOMAIN v /\ v.interruptible \in BOOLEAN =>
  /\ TakesSeveral(a, v, b, w, e) \/ TakesOne(a, v, b, w, e) \/ Unparks(a, v, b, w, e) => w.stack = v.stack
  /\ SendsResponse(a, v, b, w, e) \/ HandlesRequestCause(a, v, b, w, e) => w.stack = v.stack
  /\ Pulls(a, v, b, w, e) => Grows(v.stack, w.stack)
  /\ StartsRequest(a, v, b, w, e) => Grows(v.stack, w.stack)
  <1>1. \A v, x : Grows(v.stack, v.stack) /\ Grows(v.stack, v.stack \o <<x>>) BY GrowsSame, GrowsAdded
  <1>2. \A v, x : Grows(v.stack, RegionOf(v)) /\ Grows(v.stack, RegionOf(v) \o <<x>>) BY GrowsSame, GrowsAdded, GrowsMore DEF RegionOf
  <1> QED BY <1>1, <1>2 DEF TakesSeveral, TakesOne, Unparks, SendsResponse, HandlesRequestCause, Pulls, Answered, StartsRequest, Sets, Quiet
\* What is called from outside does not touch the stack.
LEMMA OutsideStack == \A a, v, b, w, e : "stack" \in DOMAIN v =>
  /\ Evaluates(a, v, b, w, e) \/ Polls(a, v, b, w, e) \/ AddsObserver(a, v, b, w, e) => w.stack = v.stack
  /\ RemovesObserver(a, v, b, w, e) \/ InterruptsFiber(a, v, b, w, e) => w.stack = v.stack
  /\ Unblocks(a, v, b, w, e) \/ CallbackResumes(a, v, b, w, e) \/ SchedulerResumes(a, v, b, w, e) => w.stack = v.stack
  <1>1. \A a, v, b, w, e : "stack" \in DOMAIN v /\ Evaluates(a, v, b, w, e) => w.stack = v.stack
    <2> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, "stack" \in DOMAIN v, Evaluates(a, v, b, w, e) PROVE w.stack = v.stack
      OBVIOUS
    <2>1. \A x : TakesExit(v, w, x) => w.stack = v.stack BY DEF TakesExit
    <2>2. CASE Get(a, "k") = "enter" BY <2>2 DEF Evaluates
    <2>3. CASE Get(a, "k") = "resume" BY <2>1, <2>3 DEF Evaluates
    <2>4. CASE Get(a, "k") = "head" BY <2>4 DEF Evaluates
    <2> QED BY <2>2, <2>3, <2>4 DEF Evaluates
  <1> QED BY <1>1 DEF Polls, AddsObserver, RemovesObserver, InterruptsFiber, Unblocks, CallbackResumes, SchedulerResumes, Sets, KeepsStack

\* So every function that is not the run loop or getCont only adds to the stack.
LEMMA EachAdds == \A a, v, b, w, e : Does(a, v, b, w, e) /\ "stack" \in DOMAIN v /\ v.interruptible \in BOOLEAN =>
  \/ Owner(a) = LoopName /\ RunLoop(a, v, b, w, e)
  \/ Owner(a) = SearchName /\ GetContStep(a, v, b, w, e)
  \/ Grows(v.stack, w.stack)
  BY HandOnStack, FramesStack, InterruptionStack, StartStack, LoopsStack, CustomStack, ModulesStack, OutsideStack, GrowsSame
    DEF Does, LoopName, SearchName, Outside, StackGrows

LEMMA ListFront == \A l : IsList(l) /\ l # <<>> => IsList(Front(l))
  <1> SUFFICES ASSUME NEW l, IsList(l), l # <<>> PROVE IsList(Front(l)) OBVIOUS
  <1>1. Front(l) \in Seq({l[i] : i \in DOMAIN l}) BY DEF IsList, Front
  <1> QED BY <1>1, ListOf
THEOREM StepKeepsStack ==
  ASSUME NEW s, NEW t, NEW e, NEW st, Step(s, t, e), "stack" \in DOMAIN s.view, s.view.interruptible \in BOOLEAN, GivenEffects(s),
         IsList(s.view.stack)
  PROVE  /\ IsList(t.view.stack)
         /\ IsList(st) /\ Keeps(st, s.view) /\ ~(Arrives(s) /\ s.view.stack = st) => Keeps(st, t.view)
  <1>1. CASE t = Returned(s) BY <1>1 DEF Returned, Running, Keeps
  <1>2. CASE \E b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    <2>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>2
    <2>2. t.view = w BY <2>1 DEF Leaves, Running
    <2>3. CASE Owner(s.top) = LoopName /\ RunLoop(s.top, s.view, b, w, e) BY <2>2, <2>3, LoopStack DEF Keeps
    <2>4. CASE Owner(s.top) = SearchName /\ GetContStep(s.top, s.view, b, w, e)
      <3>1. w.stack = s.view.stack \/ (Get(s.top, "k") = "head" /\ Takes(s.view, w)) BY <2>4, SearchStack
      <3>2. CASE w.stack = s.view.stack BY <2>2, <3>2 DEF Keeps
      <3>3. CASE Get(s.top, "k") = "head" /\ Takes(s.view, w)
        <4>1. Arrives(s) BY <2>4, <3>3 DEF Arrives
        <4>2. IsList(Front(s.view.stack)) BY <3>3, ListFront DEF Takes
        <4>3. IsList(w.stack) BY <3>3, <4>2 DEF Takes, Grows
        <4> QED BY <2>2, <3>3, <4>1, <4>3, GrowsFront, GrowsMore DEF Keeps, Takes
      <3> QED BY <3>1, <3>2, <3>3
    <2>5. CASE Grows(s.view.stack, w.stack)
      <3>1. IsList(w.stack) BY <2>5 DEF Grows
      <3> QED BY <2>2, <2>5, <3>1, GrowsMore DEF Keeps
    <2> QED BY <2>1, <2>3, <2>4, <2>5, EachAdds
  <1> QED BY <1>1, <1>2 DEF Step
====
