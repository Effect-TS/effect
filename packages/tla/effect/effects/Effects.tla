---- MODULE Effects ----
\* What each effect that does something itself means, and the regions where a fiber
\* can or cannot be interrupted.
EXTENDS Combinators

LEMMA EvaluatedAt == \A n, k, x : Follows(n, k) /\ IsEvaluated(k, x) =>
  /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], x) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
  /\ k <= k /\ NoCalls(k, k)
  <1> SUFFICES ASSUME NEW n, NEW k, NEW x, Follows(n, k), IsEvaluated(k, x)
               PROVE /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], x) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
                     /\ k <= k /\ NoCalls(k, k)
    OBVIOUS
  <1>1. k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], x) BY StackNow DEF IsEvaluated, Follows
  <1>2. ~CallOver(Now[k]) /\ ~Arrives(Now[k]) BY <1>1, NotOver DEF Evaluating, Arrives, Get
  <1> QED BY <1>1, <1>2 DEF NoCalls

LEMMA SyncShape == \A f, g :
  Get(sync(f), EvaluateKey) = Fn(SyncName) /\ (sync(f) = sync(g) => f = g)
  <1>1. \A f : Get(sync(f), EvaluateKey) = Fn(SyncName) /\ Get(sync(f), ArgsKey) = f BY DEF sync, Get, EvaluateKey, ArgsKey, SyncName
  <1> QED BY <1>1
LEMMA SyncSteps ==
  ASSUME NEW f, NEW s, NEW t, NEW e, NEW st, Evaluating(s, sync(f)), HasStack(s, st), Step(s, t, e)
  PROVE  SucceedsWithWhatGives(f, <<>>, t, e, st)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(SyncName) /\ Get(s.top, "self") = sync(f) /\ LoopWaits(s.below)
    BY SyncShape DEF Evaluating, Get
  <1>2. PICK b, w : Sync(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_sync_evaluate DEF Fn, SyncName
  <1>3. /\ w = s.view
        /\ \/ \E x : e = <<Call(f, <<>>, [ret |-> x])>> /\ Asks(b, AskValue, x, SyncName)
           \/ \E err : e = <<Call(f, <<>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])
    BY <1>1, <1>2, SyncShape DEF Sync, AsksFor
  <1>4. ASSUME NEW x, Asks(b, AskValue, x, SyncName) PROVE Succeeds(t, x, st)
    <2>1. t.view = w /\ t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>2, <1>4, LeavesTwo DEF Asks
    <2>2. Get(t.top, "k") = "enter" /\ Get(t.top, "fn") = Fn(SearchName) /\ Get(t.top, "args") = <<AskValue>>
      BY <1>4, <2>1 DEF Asks, Get, SearchName
    <2>3. Get(b[1], "k") = "wait" /\ Get(b[1], "of") = SyncName /\ Get(b[1], "saved") = <<x>> BY <1>4 DEF Asks, Get
    <2> QED BY <1>1, <1>3, <2>1, <2>2, <2>3 DEF Succeeds, Asking, Waiting, Givers, HasStack, Asked1
  <1> QED BY <1>1, <1>2, <1>3, <1>4, ThrowsAndDies DEF SucceedsWithWhatGives
\* sync(f): f is called, once, and the value it gives is the success.
SyncDoes(n, f) == CutShort(n) \/ \E k : Follows(n, k) /\ ThenGives(n, k, f, <<>>)
THEOREM SyncContract == ASSUME NEW n, NEW f, Begins(n, sync(f)) PROVE SyncDoes(n, f)
  <1>1. ASSUME NEW k, Follows(n, k), IsEvaluated(k, sync(f)) PROVE ThenGives(n, k, f, <<>>)
    <2>1. /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], sync(f)) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
          /\ k <= k /\ NoCalls(k, k)
      BY <1>1, EvaluatedAt
    <2>2. \A mid : Step(Now[k], mid, Made[k]) => SucceedsWithWhatGives(f, <<>>, mid, Made[k], Stack(n)) BY <2>1, SyncSteps
    <2> QED BY <1>1, <2>1, <2>2, GivesWhat
  <1> QED BY <1>1, GetsItsTurn DEF SyncDoes

LEMMA SuspendShape == \A f, g :
  /\ Get(suspend(f), EvaluateKey) = Fn("effect/internal/effect#suspend.[evaluate]")
  /\ suspend(f) = suspend(g) => f = g
  <1>1. \A f : /\ Get(suspend(f), EvaluateKey) = Fn("effect/internal/effect#suspend.[evaluate]")
               /\ Get(suspend(f), ArgsKey) = f
    BY DEF suspend, Get, EvaluateKey, ArgsKey
  <1> QED BY <1>1
LEMMA SuspendSteps ==
  ASSUME NEW f, NEW s, NEW t, NEW e, NEW st, Evaluating(s, suspend(f)), HasStack(s, st), Step(s, t, e)
  PROVE  RunsWhatGives(f, <<>>, t, e, st)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn("effect/internal/effect#suspend.[evaluate]")
        /\ Get(s.top, "self") = suspend(f) /\ LoopWaits(s.below)
    BY SuspendShape DEF Evaluating, Get
  <1>2. PICK b, w : Suspend(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_suspend_evaluate DEF Fn
  <1>3. PICK o : e = <<Call(f, <<>>, o)>> /\ Gives(b, o) /\ w = s.view BY <1>1, <1>2, SuspendShape DEF Suspend
  <1> QED BY <1>1, <1>2, <1>3, GivesAndRuns DEF RunsWhatGives
\* suspend(f): f is called, once, and the effect it gives runs.
SuspendDoes(n, f) == CutShort(n) \/ \E k : Follows(n, k) /\ ThenRuns(n, k, f, <<>>)
THEOREM SuspendContract == ASSUME NEW n, NEW f, Begins(n, suspend(f)) PROVE SuspendDoes(n, f)
  <1>1. ASSUME NEW k, Follows(n, k), IsEvaluated(k, suspend(f)) PROVE ThenRuns(n, k, f, <<>>)
    <2>1. /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], suspend(f)) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
          /\ k <= k /\ NoCalls(k, k)
      BY <1>1, EvaluatedAt
    <2>2. \A mid : Step(Now[k], mid, Made[k]) => RunsWhatGives(f, <<>>, mid, Made[k], Stack(n)) BY <2>1, SuspendSteps
    <2> QED BY <1>1, <2>1, <2>2, RunsWhat
  <1> QED BY <1>1, GetsItsTurn DEF SuspendDoes

\* withFiber(f): f is called with the fiber, once. ResultIsNext says that the effect
\* it returns runs next, on the stack f leaves.
LEMMA WithFiberShape == \A f, g :
  /\ Get(withFiber(f), EvaluateKey) = Fn("effect/internal/core#withFiber.[evaluate]")
  /\ withFiber(f) = withFiber(g) => f = g
  <1>1. \A f : /\ Get(withFiber(f), EvaluateKey) = Fn("effect/internal/core#withFiber.[evaluate]")
               /\ Get(withFiber(f), ArgsKey) = f
    BY DEF withFiber, Get, EvaluateKey, ArgsKey
  <1> QED BY <1>1
GivenFiber(s, f) ==
  Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = f /\ Given(s.top) = Fiber /\ LoopWaits(s.below)
LEMMA WithFiberSteps ==
  ASSUME NEW f, NEW s, NEW t, NEW e, NEW st, Evaluating(s, withFiber(f)), HasStack(s, st), Step(s, t, e)
  PROVE  e = <<>> /\ GivenFiber(t, f) /\ HasStack(t, st) /\ SameRegion(s, t)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn("effect/internal/core#withFiber.[evaluate]")
        /\ Get(s.top, "self") = withFiber(f) /\ LoopWaits(s.below)
    BY WithFiberShape DEF Evaluating, Get
  <1>2. PICK b, w : WithFiber(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_core_withFiber_evaluate DEF Fn
  <1>3. Becomes(b, f, withFiber(f), <<Fiber>>) /\ w = s.view /\ e = <<>> BY <1>1, <1>2, WithFiberShape DEF WithFiber, Quiet
  <1> DEFINE z == [k |-> "enter", fn |-> f, self |-> withFiber(f), args |-> <<Fiber>>]
  <1>4. b = <<z>> BY <1>3 DEF Becomes
  <1>5. Get(z, "k") = "enter" /\ Get(z, "fn") = f /\ Given(z) = Fiber BY DEF Get, Given, Arg
  <1> HIDE DEF z
  <1>6. Top1(t, w, z, s.below) BY <1>2, <1>4, LeavesOne
  <1> QED BY <1>1, <1>3, <1>5, <1>6 DEF Top1, GivenFiber, HasStack, SameRegion
\* uninterruptible(x): x runs in an uninterruptible region: the fiber is not
\* interruptible, and restores(TRUE) below x ends the region. When the fiber already
\* is not interruptible, x just runs.
LEMMA UninterruptibleIs == \A x : uninterruptible(x) = withFiber(Closure("effect/internal/effect#uninterruptible.fn1", <<x>>))
  BY DEF uninterruptible
LEMMA ClosureKeeps == \A n, x, y : Closure(n, <<x>>) = Closure(n, <<y>>) => x = y
  BY DEF Closure
LEMMA UninterruptibleSteps ==
  ASSUME NEW x, NEW s, NEW t, NEW e, NEW st, GivenFiber(s, Closure("effect/internal/effect#uninterruptible.fn1", <<x>>)), x # Yield,
         HasStack(s, st), Step(s, t, e)
  PROVE  /\ e = <<>>
         /\ s.view.interruptible = TRUE => IsNext(t, x, st \o <<restores(TRUE)>>) /\ t.view.interruptible = FALSE
         /\ s.view.interruptible = FALSE => IsNext(t, x, st) /\ SameRegion(s, t)
  <1>1. PICK b, w : Uninterruptible(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY CallWorks, Does_effect_uninterruptible_fn1 DEF GivenFiber
  <1>2. /\ Hands(b, x) /\ e = <<>>
        /\ s.view.interruptible = TRUE => Shielded(s.view, w)
        /\ s.view.interruptible = FALSE => AsItWas(s.view, w)
    BY <1>1, ClosureKeeps DEF Uninterruptible, GivenFiber
  <1>3. t.view = w BY <1>1, <1>2, LeavesOne DEF Hands, Gives, Top1
  <1>4. ASSUME s.view.interruptible = TRUE PROVE IsNext(t, x, st \o <<restores(TRUE)>>) /\ t.view.interruptible = FALSE
    <2>1. RestKept(s.view, w) /\ Sets(s.view, w, "stack", st \o <<restores(TRUE)>>) /\ w.interruptible = FALSE
      BY <1>2, <1>4 DEF Shielded, HasStack, IsFiber, Sets
    <2> QED BY <1>1, <1>2, <1>3, <2>1, RegionLeaves DEF GivenFiber
  <1>5. ASSUME s.view.interruptible = FALSE PROVE IsNext(t, x, st) /\ SameRegion(s, t)
    <2>1. RestKept(s.view, w) /\ Sets(s.view, w, "stack", st) BY <1>2, <1>5 DEF AsItWas, HasStack
    <2>2. SameRegion(s, t) BY <1>2, <1>3, <1>5 DEF AsItWas, RestKept, Sets, HasStack, IsFiber, SameRegion
    <2> QED BY <1>1, <1>2, <2>1, <2>2, RegionLeaves DEF GivenFiber
  <1> QED BY <1>2, <1>4, <1>5

\* interruptible(x): x runs in an interruptible region, and restores(FALSE) ends it. If
\* an interrupt waited, x does not run: the failure with the interrupt is next.
LEMMA InterruptibleIs == \A x : interruptible(x) = withFiber(Closure("effect/internal/effect#interruptible.fn1", <<x>>))
  BY DEF interruptible
LEMMA InterruptibleSteps ==
  ASSUME NEW x, NEW s, NEW t, NEW e, NEW st, NEW ic, GivenFiber(s, Closure("effect/internal/effect#interruptible.fn1", <<x>>)),
         x # Yield, HasStack(s, st), ic = s.view.k__5f_interruptedCause, Step(s, t, e)
  PROVE  /\ e = <<>>
         /\ s.view.interruptible = TRUE => IsNext(t, x, st) /\ SameRegion(s, t)
         /\ s.view.interruptible = FALSE => t.view.interruptible = TRUE /\ t.view.k__5f_interruptedCause = ic
         /\ s.view.interruptible = FALSE /\ ic = Undefined => IsNext(t, x, st \o <<restores(FALSE)>>)
         /\ s.view.interruptible = FALSE /\ ic # Undefined => IsNext(t, FailCause(ic), st \o <<restores(FALSE)>>)
  <1>1. PICK b, w : Interruptible(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY CallWorks, Does_effect_interruptible_fn1 DEF GivenFiber
  <1>2. /\ e = <<>>
        /\ s.view.interruptible = TRUE => AsItWas(s.view, w) /\ Hands(b, x)
        /\ s.view.interruptible = FALSE => Opened(s.view, w)
        /\ s.view.interruptible = FALSE /\ ic = Undefined => Hands(b, x)
        /\ s.view.interruptible = FALSE /\ ic # Undefined => Hands(b, FailCause(ic))
    BY <1>1, ClosureKeeps DEF Interruptible, GivenFiber
  <1>3. \A y : Hands(b, y) => t.view = w BY <1>1, LeavesOne DEF Hands, Gives, Top1
  <1>4. ASSUME s.view.interruptible = TRUE PROVE IsNext(t, x, st) /\ SameRegion(s, t)
    <2>1. RestKept(s.view, w) /\ Sets(s.view, w, "stack", st) BY <1>2, <1>4 DEF AsItWas, HasStack
    <2>2. SameRegion(s, t) BY <1>2, <1>3, <1>4 DEF AsItWas, RestKept, Sets, HasStack, IsFiber, SameRegion
    <2> QED BY <1>1, <1>2, <1>4, <2>1, <2>2, RegionLeaves DEF GivenFiber
  <1>5. ASSUME s.view.interruptible = FALSE
        PROVE /\ t.view.interruptible = TRUE /\ t.view.k__5f_interruptedCause = ic
              /\ ic = Undefined => IsNext(t, x, st \o <<restores(FALSE)>>)
              /\ ic # Undefined => IsNext(t, FailCause(ic), st \o <<restores(FALSE)>>)
    <2>1. /\ RestKept(s.view, w) /\ Sets(s.view, w, "stack", st \o <<restores(FALSE)>>) /\ w.interruptible = TRUE
          /\ w.k__5f_interruptedCause = ic
      BY <1>2, <1>5 DEF Opened, RestKept, HasStack, IsFiber, Sets
    <2> QED BY <1>1, <1>2, <1>3, <1>5, <2>1, RegionLeaves, FailureIsEffect DEF GivenFiber
  <1> QED BY <1>2, <1>4, <1>5

\* The region ends when an outcome reaches restores(on), whether it is a success or a
\* failure: the fiber is interruptible again, or not, as on says, and the outcome goes
\* on. If the fiber now is interruptible and an interrupt waited, the outcome is
\* dropped, and the failure with the interrupt is next.
LEMMA RestoresShape == \A x, y :
  /\ Get(restores(x), ContAllKey) = Fn("effect/internal/effect#setInterruptible.[contAll]")
  /\ Get(restores(x), ContAKey) = Undefined /\ Get(restores(x), ContEKey) = Undefined
  /\ restores(x) = restores(y) => x = y
  <1>1. \A x : /\ Get(restores(x), ContAllKey) = Fn("effect/internal/effect#setInterruptible.[contAll]")
               /\ Get(restores(x), ContAKey) = Undefined /\ Get(restores(x), ContEKey) = Undefined
               /\ Get(restores(x), ArgsKey) = x
    BY DEF restores, Get, ContAllKey, ContAKey, ContEKey, ArgsKey
  <1> QED BY <1>1
Outcomes2 == {AskValue, AskCause}
LEMMA RegionEnds ==
  ASSUME NEW s, NEW t, NEW e, NEW asked \in Outcomes2, NEW st, NEW on \in BOOLEAN, NEW ic,
         Looking(s, asked), HasStack(s, st), st # <<>>, Last(st) = restores(on),
         ic = s.view.k__5f_interruptedCause, Step(s, t, e)
  PROVE  /\ HasStack(t, Front(st)) /\ t.view.interruptible = on /\ t.view.k__5f_interruptedCause = ic
         /\ t.below = s.below /\ (Undisturbed(s) => Undisturbed(t))
         /\ on = FALSE \/ ic = Undefined => Looking(t, asked) /\ e = <<>>
         /\ on = TRUE /\ ic # Undefined => t.top = [k |-> "done", out |-> [ret |-> With(Waited, KeyOf(asked), Waited)]]
  <1>1. PICK b, w : /\ GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
                    /\ Asked(s.top) = asked /\ Key(s.top) = KeyOf(asked) BY SearchStep
  <1> DEFINE v1 == [s.view EXCEPT !.stack = Front(st)]
  <1>2. Top(s.view) = restores(on) /\ s.view.stack = st BY DEF HasStack, Top
  <1>3. Get(restores(on), ContAllKey) # Undefined /\ Get(restores(on), KeyOf(asked)) = Undefined
    BY RestoresShape, NamesAreValues DEF KeyOf, Fn
  <1>4. ASSUME NEW out, Taken(s.view, w, out)
        PROVE /\ w.stack = Front(st) /\ w.interruptible = on /\ w.k__5f_interruptedCause = ic
              /\ w.k__5f_deferredInterrupt = s.view.k__5f_deferredInterrupt /\ DOMAIN w = DOMAIN s.view
              /\ on = TRUE /\ ic # Undefined => out = [ret |-> Waited]
              /\ on = FALSE \/ ic = Undefined => out = [ret |-> Undefined]
    <2>1. Ensures(v1, restores(on), <<Fiber>>, w, out) BY <1>2, <1>3, <1>4 DEF Taken
    <2>2. Ensured(Restores, v1, restores(on), <<Fiber>>, w, out) BY <2>1, RestoresShape DEF Ensures
    <2>3. PICK on1 :
            /\ restores(on) = restores(on1) /\ RestKept(v1, w)
            /\ Sets(v1, w, "stack", v1.stack) /\ Sets(v1, w, "interruptible", on1)
            /\ on1 = TRUE /\ v1.k__5f_interruptedCause # Undefined => out = [ret |-> Waited]
            /\ on1 = FALSE \/ v1.k__5f_interruptedCause = Undefined => out = [ret |-> Undefined]
      BY <2>2 DEF Ensured, Restores, Hands, Gives, Get
    <2>4. on1 = on BY <2>3, RestoresShape
    <2>5. /\ v1.stack = Front(st) /\ v1.k__5f_interruptedCause = ic /\ v1.k__5f_deferredInterrupt = s.view.k__5f_deferredInterrupt
          /\ DOMAIN v1 = DOMAIN s.view /\ {"stack", "interruptible", "k__5f_interruptedCause", "k__5f_deferredInterrupt"} \subseteq DOMAIN v1
      BY DEF HasStack, IsFiber
    <2> HIDE DEF v1
    <2> QED BY <2>3, <2>4, <2>5 DEF RestKept, Sets
  <1>5. Waited # Undefined BY NamesAreValues DEF Waited
  <1>6. CASE Runs(b, "head")
    <2>1. Passes(KeyOf(asked), s.view, w) /\ Searches(b, asked) BY <1>1, <1>6 DEF GetContStep, Searching, GoesOn, Looking
    <2>2. Taken(s.view, w, [ret |-> Undefined]) BY <2>1 DEF Passes
    <2>3. ~(on = TRUE /\ ic # Undefined) BY <1>4, <1>5, <2>2
    <2>4. \E z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = SearchName /\ Get(z, "saved") = <<asked>>
      BY <2>1 DEF Searches, Get
    <2>5. t.view = w /\ t.below = s.below /\ Get(t.top, "k") = "head" /\ Get(t.top, "of") = SearchName /\ Get(t.top, "saved") = <<asked>>
      BY <1>1, <2>4, LeavesOne DEF Top1
    <2>6. e = <<>>
      <3>1. CASE e # <<>>
        <4>1. PICK c : Taken(s.view, w, [ret |-> c]) /\ c # Undefined BY <1>1, <3>1 DEF GetContStep, Searching, Looking
        <4> QED BY <1>4, <2>3, <4>1
      <3> QED BY <3>1
    <2> QED BY <1>4, <2>2, <2>3, <2>5, <2>6 DEF HasStack, IsFiber, Looking, Undisturbed
  <1>7. CASE Runs(b, "done")
    <2>1. Gives(b, Outcome(b)) /\ Ends(KeyOf(asked), s.view, w, Outcome(b)) BY <1>1, <1>7 DEF GetContStep, Searching, Finishes, Looking
    <2>2. PICK c : Taken(s.view, w, [ret |-> c]) /\ c # Undefined /\ Outcome(b) = [ret |-> With(c, KeyOf(asked), c)]
      BY <1>2, <1>3, <1>4, <2>1 DEF Ends
    <2>3. on = TRUE /\ ic # Undefined /\ c = Waited BY <1>4, <2>2
    <2>4. t.view = w /\ t.below = s.below /\ t.top = [k |-> "done", out |-> [ret |-> With(Waited, KeyOf(asked), Waited)]]
      BY <1>1, <2>1, <2>2, <2>3, LeavesOne DEF Gives, Top1
    <2> QED BY <1>4, <2>2, <2>3, <2>4 DEF HasStack, IsFiber, Undisturbed
  <1> QED BY <1>1, <1>6, <1>7 DEF GetContStep
\* What it answers then is called with the outcome, whatever it was, and fails with the
\* interrupt.
LEMMA InterruptIsNext ==
  ASSUME NEW s, NEW t, NEW e, NEW st, Get(s.top, "k") = "enter", Get(s.top, "fn") = Waited, LoopWaits(s.below),
         HasStack(s, st), Step(s, t, e)
  PROVE  e = <<>> /\ IsNext(t, FailCause(s.view.k__5f_interruptedCause), st)
  <1>1. PICK b, w : InterruptWaited(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY CallWorks, Does_effect_setInterruptible_contAll_fn1 DEF Waited
  <1>2. e = <<>> /\ RestKept(s.view, w) /\ Sets(s.view, w, "stack", st) /\ Hands(b, FailCause(s.view.k__5f_interruptedCause))
    BY <1>1 DEF InterruptWaited, HasStack
  <1> QED BY <1>1, <1>2, RegionLeaves, FailureIsEffect
LEMMA WaitedTakesBoth == \A k : With(Waited, k, Waited) # Undefined /\ Get(With(Waited, k, Waited), k) = Waited
  <1>1. \A k : k \in DOMAIN With(Waited, k, Waited) /\ With(Waited, k, Waited)[k] = Waited BY DEF With
  <1> QED BY <1>1, NoFields DEF Get

\* withFiber(f), when it is evaluated at k: f is called with the fiber, once.
LEMMA FiberIsGiven == ASSUME NEW n, NEW k, NEW f, Follows(n, k), IsEvaluated(k, withFiber(f))
                      PROVE  /\ Follows(n, k + 1) /\ k + 1 \in Nat /\ GivenFiber(Now[k + 1], f) /\ HasStack(Now[k + 1], Stack(n))
                             /\ ~CallOver(Now[k + 1]) /\ ~Arrives(Now[k + 1])
  <1>1. /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], withFiber(f)) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
    BY EvaluatedAt
  <1>2. \A mid : Step(Now[k], mid, Made[k]) => Made[k] = <<>> /\ GivenFiber(mid, f) /\ HasStack(mid, Stack(n)) BY <1>1, WithFiberSteps
  <1>3. GivenFiber(Now[k + 1], f) /\ HasStack(Now[k + 1], Stack(n)) /\ k + 1 \in Nat BY <1>1, <1>2, AloneStep
  <1>4. Stack(k) = Stack(n) BY <1>1 DEF HasStack, Stack
  <1>5. Follows(k, k + 1) BY <1>1, <1>3, <1>4, FollowsOne DEF HasStack, Stack
  <1> QED BY <1>3, <1>5, NotOver, FollowsOn DEF GivenFiber, Arrives
\* A step that adds one frame, or none.
LEMMA NextInside ==
  ASSUME NEW n, NEW i \in Nat, NEW frame, Follows(n, i), ~Arrives(Now[i]), Stack(i + 1) = Stack(n) \o <<frame>>
  PROVE  Inside(n, i + 1, frame)
  <1>1. n \in Nat /\ n <= i /\ IsList(Stack(n)) BY Always DEF Follows, Good
  <1>2. Stack(i + 1) # Stack(n) BY <1>1, NotOneMore, GrowsSame
  <1>3. ASSUME NEW j \in n..(i + 1) PROVE ~Comes(n, j)
    <2>1. j \in n..(i - 1) \/ j = i \/ j = i + 1 BY <1>1
    <2> QED BY <1>2, <2>1 DEF Follows, Comes
  <1> QED BY <1>1, <1>3 DEF Inside
LEMMA NextFollows == \A n, i : i \in Nat /\ Follows(n, i) /\ ~Arrives(Now[i]) /\ Stack(i + 1) = Stack(n) => Follows(n, i + 1)
  BY FollowsOne, FollowsOn DEF Follows
\* Code outside that is given the fiber, f, about to be called at i in place of what started
\* at n. It is called once. What it gives runs in place of that, on top of a frame if f
\* added one.
OutsideCode(f) == \E name, env : f = Closure(name, env) /\ name \notin Known
OutsideRuns(n, i) ==
  \E out : \A y : Makes(out, y) =>
    /\ Stack(i + 1) = Stack(n) => RunsAs(n, i + 1, y)
    /\ \A frame : Stack(i + 1) = Stack(n) \o <<frame>> => Begins(i + 1, y) /\ Inside(n, i + 1, frame)
LEMMA OutsideStep ==
  ASSUME NEW s, NEW t, NEW e, NEW f, OutsideCode(f), Get(s.top, "k") = "enter", Get(s.top, "fn") = f, Step(s, t, e)
  PROVE  e = <<>> /\ t.below = s.below /\ \E out : t.top = [k |-> "done", out |-> out]
  <1>1. PICK name, env : f = Closure(name, env) /\ name \notin Known BY DEF OutsideCode
  <1>2. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) /\ Owner(s.top) = name BY <1>1, CallWorks
  <1>3. Outside(s.top, s.view, b, w, e) BY <1>1, <1>2 DEF Does, Known
  <1>4. PICK out : b = <<[k |-> "done", out |-> out]>> /\ e = <<>> BY <1>3 DEF Outside
  <1> QED BY <1>2, <1>4, LeavesOne DEF Top1
LEMMA OutsideCalled ==
  ASSUME NEW n, NEW i \in Nat, NEW f, Follows(n, i), OutsideCode(f), Get(Now[i].top, "k") = "enter", Get(Now[i].top, "fn") = f, LoopWaits(Now[i].below)
  PROVE  OutsideRuns(n, i)
  <1>1. ~CallOver(Now[i]) /\ ~Arrives(Now[i]) /\ i + 1 \in Nat BY NotOver DEF Arrives
  <1>2. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ mid.below = Now[i].below /\ \E out : mid.top = [k |-> "done", out |-> out]
    BY OutsideStep
  <1>3. Now[i + 1].below = Now[i].below /\ \E out : Now[i + 1].top = [k |-> "done", out |-> out] BY <1>1, <1>2, AloneStep
  <1>4. PICK out : Called(Now[i + 1], out) BY <1>3 DEF Called
  <1>5. \A y : Makes(out, y) => Begins(i + 1, y) BY <1>1, <1>4 DEF Begins, Stage
  <1> QED BY <1>1, <1>5, NextFollows, NextInside DEF OutsideRuns, RunsAs
\* withFiber(f): f is called with the fiber, once. When f is code outside, the effect it
\* gives runs; what the runtime's own functions do with the fiber, their contracts say.
IsGivenFiber(n, i, f) ==
  /\ Follows(n, i) /\ i \in Nat /\ GivenFiber(Now[i], f) /\ HasStack(Now[i], Stack(n)) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
WithFiberDoes(n, f) == CutShort(n) \/ \E i : IsGivenFiber(n, i, f) /\ (OutsideCode(f) => OutsideRuns(n, i))
THEOREM WithFiberContract == ASSUME NEW n, NEW f, Begins(n, withFiber(f)) PROVE WithFiberDoes(n, f)
  <1>1. ASSUME NEW j, Follows(n, j), IsEvaluated(j, withFiber(f)) PROVE \E i : IsGivenFiber(n, i, f) /\ (OutsideCode(f) => OutsideRuns(n, i))
    <2>1. IsGivenFiber(n, j + 1, f) BY <1>1, FiberIsGiven DEF IsGivenFiber
    <2>2. OutsideCode(f) => OutsideRuns(n, j + 1) BY <2>1, OutsideCalled DEF GivenFiber, IsGivenFiber
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>1, GetsItsTurn DEF WithFiberDoes
\* An effect of a class made by users, whose evaluate is their own: the same with that.
OutsideDoes(n, x) == CutShort(n) \/ \E i : Follows(n, i) /\ OutsideRuns(n, i)
THEOREM OutsideContract == ASSUME NEW n, NEW x, OutsideCode(Get(x, EvaluateKey)), Begins(n, x) PROVE OutsideDoes(n, x)
  <1>1. ASSUME NEW j, Follows(n, j), IsEvaluated(j, x) PROVE OutsideRuns(n, j)
    <2>1. /\ j \in Nat /\ Get(Now[j].top, "k") = "enter" /\ Get(Now[j].top, "fn") = Get(x, EvaluateKey) /\ LoopWaits(Now[j].below)
      BY <1>1 DEF IsEvaluated, Evaluating, Get
    <2> QED BY <1>1, <2>1, OutsideCalled
  <1> QED BY <1>1, GetsItsTurn DEF OutsideDoes

\* An interrupt that waited is what comes of what started at n.
InterruptWins(n) == InterruptTakes(n) \/ \E c : FailsWith(n, c)
\* What waited is given an outcome, whichever, and makes the interrupt next.
LEMMA WaitedGiven ==
  ASSUME NEW g \in Nat, NEW h, NEW x, NEW asked \in Outcomes2, h = With(Waited, KeyOf(asked), Waited), HasStack(Now[g], Stack(g)),
         \/ asked = AskValue /\ GivenSuccess(Now[g], h, x)
         \/ asked = AskCause /\ GivenFailure(Now[g], h, x)
  PROVE  InterruptTakes(g)
  <1>1. Get(Now[g].top, "k") = "enter" /\ Get(Now[g].top, "fn") = Waited /\ LoopWaits(Now[g].below)
    BY WaitedTakesBoth, Keys DEF GivenSuccess, GivenFailure
  <1>2. ~CallOver(Now[g]) /\ ~Arrives(Now[g]) BY <1>1, NotOver DEF Arrives
  <1>3. \A mid : Step(Now[g], mid, Made[g]) => IsNext(mid, FailCause(Cause(g)), Stack(g)) BY <1>1, InterruptIsNext DEF Cause
  <1>4. Begins(g + 1, FailCause(Cause(g))) /\ Stack(g + 1) = Stack(g) BY <1>2, <1>3, NextBegins
  <1>5. Follows(g, g + 1) BY <1>2, <1>4, FollowsOne
  <1>6. g < g + 1 /\ g \in g..(g + 1) OBVIOUS
  <1> QED BY <1>4, <1>5, <1>6 DEF InterruptTakes
\* The region that started at r inside n is over at m, with the exit p: the fiber is
\* interruptible again, or not, and p is what comes of n, unless an interrupt waited.
THEOREM RestoresContract ==
  ASSUME NEW n, NEW r, NEW on \in BOOLEAN, NEW m, NEW p, Inside(n, r, restores(on)), EndsWith(r, m, p)
  PROVE  /\ Now[m + 1].view.interruptible = on
         /\ EndsWith(n, m + 1, p) \/ (on = TRUE /\ Cause(m) # Undefined /\ InterruptWins(n))
  <1> DEFINE i == m + 1
  <1>1. Inside(n, m, restores(on)) /\ Arrives(Now[m]) /\ OutcomeOf(Now[m], p) BY InsideStays DEF EndsWith
  <1>2. /\ m \in Nat /\ HasStack(Now[m], Stack(m)) /\ Stack(m) # <<>> /\ Last(Stack(m)) = restores(on) /\ Front(Stack(m)) = Stack(n)
    BY <1>1, InsideTop
  <1>3. PICK asked \in Outcomes2 :
          /\ Get(Now[m].top, "saved") = <<asked>>
          /\ (asked = AskValue /\ \E x : p = succeed(x)) \/ (asked = AskCause /\ \E c : p = FailCause(c))
    BY <1>1, Exits1, SuccessAsked, FailureAsked DEF EndsWith, Outcomes2
  <1>4. Looking(Now[m], asked) BY <1>1, <1>3 DEF Looking, Arrives, Owner
  <1>5. ~CallOver(Now[m]) BY <1>1, NoneArrive
  <1>6. Step(Now[m], Now[i], Made[m]) BY <1>1, <1>2, <1>5, FiberLives DEF Moves, Rests, Wakes, Arrives
  <1>7. /\ HasStack(Now[i], Stack(n)) /\ Now[i].view.interruptible = on /\ Now[i].below = Now[m].below
        /\ Undisturbed(Now[m]) => Undisturbed(Now[i])
        /\ on = FALSE \/ Cause(m) = Undefined => Looking(Now[i], asked)
        /\ on = TRUE /\ Cause(m) # Undefined => Now[i].top = [k |-> "done", out |-> [ret |-> With(Waited, KeyOf(asked), Waited)]]
    BY <1>2, <1>4, <1>6, RegionEnds DEF Cause
  <1>8. Follows(n, i) /\ i \in Nat /\ Stack(i) = Stack(n) /\ Undisturbed(Now[i])
    <2>1. Follows(n, i) /\ i \in Nat BY <1>1, <1>7, OffStack DEF HasStack, Stack
    <2>2. Undisturbed(Now[m]) BY <1>1, <1>2, ArrivesQuiet
    <2> QED BY <1>7, <2>1, <2>2 DEF Follows
  <1> HIDE DEF i
  <1>9. CASE on = FALSE \/ Cause(m) = Undefined
    <2>1. Looking(Now[i], asked) BY <1>7, <1>9
    <2>2. Arrives(Now[i]) BY <2>1 DEF Looking, Arrives, Owner
    <2>3. OutcomeOf(Now[i], p) BY <1>1, <1>4, <1>7, <2>1, <2>2, SameOutcome
    <2> QED BY <1>7, <1>8, <2>2, <2>3 DEF EndsWith, i
  <1>10. CASE on = TRUE /\ Cause(m) # Undefined
    <2> DEFINE h == With(Waited, KeyOf(asked), Waited)
    <2>1. Now[i].top = [k |-> "done", out |-> [ret |-> h]] /\ h # Undefined BY <1>7, <1>10, WaitedTakesBoth
    <2>2. ASSUME NEW x, asked = AskValue, p = succeed(x) PROVE InterruptWins(n)
      <3>1. Searching(Now[m], AskValue, Givers, x) BY <1>1, <2>2, OneOutcome
      <3>2. Found1(Now[i], Givers, x, h, Stack(i), 2) BY <1>7, <1>8, <2>1, <3>1 DEF Found1, Answer, Searching, Waiting
      <3>3. PICK g \in Nat : Follows(i, g) /\ GivenSuccess(Now[g], h, x) /\ HasStack(Now[g], Stack(i))
        <4> HIDE DEF h
        <4> QED BY <1>8, <2>1, <3>2, AnsweredSuccess
      <3>4. InterruptTakes(g) BY <2>2, <3>3, StackNow, WaitedGiven
      <3> QED BY <1>8, <3>3, <3>4, FollowsOn, InterruptedBefore DEF InterruptWins
    <2>3. ASSUME NEW c, asked = AskCause, p = FailCause(c) PROVE InterruptWins(n)
      <3>1. /\ Get(Now[m].below.top, "k") = "wait" /\ Get(Now[m].below.top, "of") = FailName /\ LoopWaits(Now[m].below.below)
            /\ (\E d : Get(Now[m].below.top, "saved") = <<d>>) \/ (\E d, ic : Get(Now[m].below.top, "saved") = <<d, ic>>)
        BY <1>1, <2>3, FailureOf1
      <3>2. \/ \E g, d : g \in Nat /\ Follows(i, g) /\ GivenFailure(Now[g], h, d) /\ HasStack(Now[g], Stack(i))
            \/ \E d : FailsWith(i, d)
        <4> HIDE DEF h
        <4> QED BY <1>7, <1>8, <2>1, <3>1, AnsweredFailure
      <3>3. CASE \E g, d : g \in Nat /\ Follows(i, g) /\ GivenFailure(Now[g], h, d) /\ HasStack(Now[g], Stack(i))
        <4>1. PICK g, d : g \in Nat /\ Follows(i, g) /\ GivenFailure(Now[g], h, d) /\ HasStack(Now[g], Stack(i)) BY <3>3
        <4>2. InterruptTakes(g) BY <2>3, <4>1, StackNow, WaitedGiven
        <4> QED BY <1>8, <4>1, <4>2, FollowsOn, InterruptedBefore DEF InterruptWins
      <3>4. CASE \E d : FailsWith(i, d) BY <1>8, <3>4, EndsAfter DEF InterruptWins, FailsWith
      <3> QED BY <3>2, <3>3, <3>4
    <2> QED BY <1>3, <1>7, <1>10, <2>2, <2>3 DEF i
  <1> QED BY <1>9, <1>10

\* What goes on at k does so in place of what started at n, and cannot be interrupted.
\* When the fiber was interruptible before, it is again when that is over, and then an
\* interrupt that waited comes first.
GuardedAs(n, k) ==
  /\ Now[k].view.interruptible = FALSE
  /\ \/ Follows(n, k)
     \/ PartOf(n, k) /\ \A m, p : EndsWith(k, m, p) => EndsWith(n, m + 1, p) \/ InterruptWins(n)
LEMMA GuardedPart == \A n, k : Now[k].view.interruptible = FALSE /\ Inside(n, k, restores(TRUE)) => GuardedAs(n, k)
  BY RestoresContract, InsidePart DEF GuardedAs
\* uninterruptible(x): x runs and cannot be interrupted.
UninterruptibleDoes(n, x) == CutShort(n) \/ \E k : Begins(k, x) /\ GuardedAs(n, k)
THEOREM UninterruptibleContract == ASSUME NEW n, NEW x, x # Yield, Begins(n, uninterruptible(x)) PROVE UninterruptibleDoes(n, x)
  <1> DEFINE f == Closure("effect/internal/effect#uninterruptible.fn1", <<x>>)
  <1>1. ASSUME NEW i, IsGivenFiber(n, i, f) PROVE \E k : Begins(k, x) /\ GuardedAs(n, k)
    <2>1. /\ Follows(n, i) /\ i \in Nat /\ GivenFiber(Now[i], f) /\ HasStack(Now[i], Stack(n)) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
      BY <1>1 DEF IsGivenFiber
    <2>2. \A mid : Step(Now[i], mid, Made[i]) =>
            /\ Made[i] = <<>>
            /\ Now[i].view.interruptible = TRUE => IsNext(mid, x, Stack(n) \o <<restores(TRUE)>>) /\ mid.view.interruptible = FALSE
            /\ Now[i].view.interruptible = FALSE => IsNext(mid, x, Stack(n)) /\ mid.view.interruptible = FALSE
      <3>1. ASSUME NEW mid, Step(Now[i], mid, Made[i])
            PROVE /\ Made[i] = <<>>
                  /\ Now[i].view.interruptible = TRUE => IsNext(mid, x, Stack(n) \o <<restores(TRUE)>>) /\ mid.view.interruptible = FALSE
                  /\ Now[i].view.interruptible = FALSE => IsNext(mid, x, Stack(n)) /\ mid.view.interruptible = FALSE
        BY <2>1, <3>1, UninterruptibleSteps DEF SameRegion
      <3> QED BY <3>1
    <2>3. Step(Now[i], Now[i + 1], Made[i]) BY <2>1, <2>2, AloneStep
    <2>4. ASSUME NEW st, IsNext(Now[i + 1], x, st) PROVE Begins(i + 1, x) /\ Stack(i + 1) = st
      BY <2>1, <2>4 DEF IsNext, HasStack, Begins, Stage, Stack
    <2>5. CASE Now[i].view.interruptible = TRUE
      BY <2>1, <2>2, <2>3, <2>4, <2>5, NextInside, GuardedPart
    <2>6. CASE Now[i].view.interruptible = FALSE
      <3>1. Begins(i + 1, x) /\ Stack(i + 1) = Stack(n) /\ Now[i + 1].view.interruptible = FALSE BY <2>2, <2>3, <2>4, <2>6
      <3> QED BY <2>1, <3>1, NextFollows DEF GuardedAs
    <2>7. Now[i].view.interruptible \in BOOLEAN BY <2>1, Always DEF Typed
    <2> QED BY <2>5, <2>6, <2>7
  <1> QED BY <1>1, UninterruptibleIs, WithFiberContract DEF UninterruptibleDoes, WithFiberDoes
\* interruptible(x): x runs and can be interrupted. If the fiber could not be before and an
\* interrupt waited, x does not run: it fails with that. When it is over the fiber is as
\* it was.
InterruptibleDoes(n, x) ==
  CutShort(n) \/ \E k :
    /\ Now[k].view.interruptible = TRUE
    /\ Begins(k, x) \/ (Cause(k) # Undefined /\ Begins(k, FailCause(Cause(k))))
    /\ \/ Follows(n, k)
       \/ PartOf(n, k) /\ \A m, p : EndsWith(k, m, p) => EndsWith(n, m + 1, p) /\ Now[m + 1].view.interruptible = FALSE
THEOREM InterruptibleContract == ASSUME NEW n, NEW x, x # Yield, Begins(n, interruptible(x)) PROVE InterruptibleDoes(n, x)
  <1> DEFINE f == Closure("effect/internal/effect#interruptible.fn1", <<x>>)
  <1>1. ASSUME NEW i, IsGivenFiber(n, i, f) PROVE InterruptibleDoes(n, x)
    <2>1. /\ Follows(n, i) /\ i \in Nat /\ GivenFiber(Now[i], f) /\ HasStack(Now[i], Stack(n)) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
      BY <1>1 DEF IsGivenFiber
    <2>2. \A mid : Step(Now[i], mid, Made[i]) =>
            /\ Made[i] = <<>> /\ mid.view.interruptible = TRUE /\ mid.view.k__5f_interruptedCause = Cause(i)
            /\ Now[i].view.interruptible = TRUE => IsNext(mid, x, Stack(n))
            /\ Now[i].view.interruptible = FALSE /\ Cause(i) = Undefined => IsNext(mid, x, Stack(n) \o <<restores(FALSE)>>)
            /\ Now[i].view.interruptible = FALSE /\ Cause(i) # Undefined => IsNext(mid, FailCause(Cause(i)), Stack(n) \o <<restores(FALSE)>>)
      <3>1. ASSUME NEW mid, Step(Now[i], mid, Made[i])
            PROVE /\ Made[i] = <<>> /\ mid.view.interruptible = TRUE /\ mid.view.k__5f_interruptedCause = Cause(i)
                  /\ Now[i].view.interruptible = TRUE => IsNext(mid, x, Stack(n))
                  /\ Now[i].view.interruptible = FALSE /\ Cause(i) = Undefined => IsNext(mid, x, Stack(n) \o <<restores(FALSE)>>)
                  /\ Now[i].view.interruptible = FALSE /\ Cause(i) # Undefined => IsNext(mid, FailCause(Cause(i)), Stack(n) \o <<restores(FALSE)>>)
        <4>1. PICK ic : ic = Now[i].view.k__5f_interruptedCause OBVIOUS
        <4>2. /\ Made[i] = <<>>
              /\ Now[i].view.interruptible = TRUE => IsNext(mid, x, Stack(n)) /\ SameRegion(Now[i], mid)
              /\ Now[i].view.interruptible = FALSE => mid.view.interruptible = TRUE /\ mid.view.k__5f_interruptedCause = ic
              /\ Now[i].view.interruptible = FALSE /\ ic = Undefined => IsNext(mid, x, Stack(n) \o <<restores(FALSE)>>)
              /\ Now[i].view.interruptible = FALSE /\ ic # Undefined => IsNext(mid, FailCause(ic), Stack(n) \o <<restores(FALSE)>>)
          BY <2>1, <3>1, <4>1, InterruptibleSteps
        <4>3. Now[i].view.interruptible \in BOOLEAN BY <2>1, Always DEF Typed
        <4> QED BY <4>1, <4>2, <4>3 DEF SameRegion, Cause
      <3> QED BY <3>1
    <2>3. Step(Now[i], Now[i + 1], Made[i]) BY <2>1, <2>2, AloneStep
    <2>4. ASSUME NEW st, NEW y, IsNext(Now[i + 1], y, st) PROVE Begins(i + 1, y) /\ Stack(i + 1) = st
      BY <2>1, <2>4 DEF IsNext, HasStack, Begins, Stage, Stack
    <2>5. CASE Now[i].view.interruptible = TRUE
      <3>1. Begins(i + 1, x) /\ Stack(i + 1) = Stack(n) /\ Now[i + 1].view.interruptible = TRUE BY <2>2, <2>3, <2>4, <2>5
      <3> QED BY <2>1, <3>1, NextFollows DEF InterruptibleDoes
    <2>6. CASE Now[i].view.interruptible = FALSE
      <3>1. /\ Begins(i + 1, x) \/ (Cause(i + 1) # Undefined /\ Begins(i + 1, FailCause(Cause(i + 1))))
            /\ Stack(i + 1) = Stack(n) \o <<restores(FALSE)>> /\ Now[i + 1].view.interruptible = TRUE
        BY <2>2, <2>3, <2>4, <2>6 DEF Cause
      <3>2. Inside(n, i + 1, restores(FALSE)) BY <2>1, <3>1, NextInside
      <3>3. \A m, p : EndsWith(i + 1, m, p) => EndsWith(n, m + 1, p) /\ Now[m + 1].view.interruptible = FALSE BY <3>2, RestoresContract
      <3> QED BY <3>1, <3>2, <3>3, InsidePart DEF InterruptibleDoes
    <2>7. Now[i].view.interruptible \in BOOLEAN BY <2>1, Always DEF Typed
    <2> QED BY <2>5, <2>6, <2>7
  <1> QED BY <1>1, InterruptibleIs, WithFiberContract DEF InterruptibleDoes, WithFiberDoes

GenStart == "effect/internal/effect#fromIteratorUnsafe.fn1.Proto.[evaluate]"
GenName == "effect/internal/effect#fromIteratorUnsafe.fn1.Proto.[contA]"
LEMMA IterateShape == \A x, y :
  /\ Get(iterate(x), EvaluateKey) = Fn(GenStart) /\ Get(iterate(x), ContAKey) = Fn(GenName)
  /\ Get(iterate(x), ContEKey) = Undefined /\ Get(iterate(x), ContAllKey) = Undefined
  /\ iterate(x) = iterate(y) => x = y
  <1>1. \A x : /\ Get(iterate(x), EvaluateKey) = Fn(GenStart) /\ Get(iterate(x), ContAKey) = Fn(GenName)
               /\ Get(iterate(x), ContEKey) = Undefined /\ Get(iterate(x), ContAllKey) = Undefined
               /\ Get(iterate(x), "iterator") = x
    BY DEF iterate, Get, EvaluateKey, ContAKey, ContEKey, ContAllKey, GenStart, GenName
  <1> QED BY <1>1
\* A turn with x is about to start.
TurnWith(s, it, x) ==
  /\ Get(s.top, "k") = "head" /\ Get(s.top, "of") = GenName /\ Get(s.top, "values")[1] = x
  /\ Get(s.top, "saved")[1] = it /\ LoopWaits(s.below)
LEMMA IterateFirst ==
  ASSUME NEW it, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e), Evaluating(s, iterate(it))
  PROVE  e = <<>> /\ GivenSuccess(t, iterate(it), Undefined) /\ HasStack(t, st)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(GenStart) /\ Get(s.top, "self") = iterate(it) /\ LoopWaits(s.below)
    BY IterateShape DEF Evaluating, Get
  <1>2. PICK b, w : IterateStarts(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_fromIteratorUnsafe_fn1_Proto_evaluate DEF Fn, GenStart
  <1>3. w = s.view /\ e = <<>> /\ Becomes(b, Fn(GenName), iterate(it), <<Undefined, Fiber>>)
    BY <1>1, <1>2 DEF IterateStarts, Quiet, GenName
  <1> DEFINE z == [k |-> "enter", fn |-> Fn(GenName), self |-> iterate(it), args |-> <<Undefined, Fiber>>]
  <1>4. b = <<z>> BY <1>3 DEF Becomes
  <1>5. Get(z, "k") = "enter" /\ Get(z, "fn") = Fn(GenName) /\ Get(z, "self") = iterate(it) /\ Given(z) = Undefined
    BY DEF Get, Given, Arg
  <1> HIDE DEF z
  <1>6. Top1(t, w, z, s.below) BY <1>2, <1>4, LeavesOne
  <1> QED BY <1>1, <1>3, <1>5, <1>6, IterateShape DEF Top1, GivenSuccess, HasStack
LEMMA IterateSteps ==
  ASSUME NEW it, NEW x, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ TakesValue(iterate(it)) /\ IgnoresFailure(iterate(it))
         /\ GivenSuccess(s, iterate(it), x) => e = <<>> /\ TurnWith(t, it, x) /\ HasStack(t, st)
  <1>1. TakesValue(iterate(it)) /\ IgnoresFailure(iterate(it))
    BY IterateShape, NamesAreValues, NoFields DEF TakesValue, IgnoresFailure, Get, Fn
  <1>3. ASSUME GivenSuccess(s, iterate(it), x) PROVE e = <<>> /\ TurnWith(t, it, x) /\ HasStack(t, st)
    <2>1. PICK b, w : IterateGoesOn(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) /\ Owner(s.top) = GenName
      BY <1>3, IterateShape, CallWorks, Does_effect_fromIteratorUnsafe_fn1_Proto_contA DEF GivenSuccess, Fn, GenName
    <2>2. PICK i1 : iterate(it) = iterate(i1) /\ Turning(b, i1, x) /\ w = s.view /\ e = <<>>
      BY <1>3, <2>1 DEF IterateGoesOn, GivenSuccess, Quiet
    <2>3. i1 = it BY <2>2, IterateShape
    <2>4. \E z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = GenName /\ Get(z, "values")[1] = x /\ Get(z, "saved")[1] = it
      BY <2>2, <2>3 DEF Turning, Get, GenName
    <2> QED BY <1>3, <2>1, <2>2, <2>4, LeavesOne DEF Top1, TurnWith, GivenSuccess, HasStack
  <1> QED BY <1>1, <1>3
TurnCalls(it, x, t, e, st) ==
         \/ \E err : e = <<Call(Get(it, "next"), <<x>>, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
         \/ \E r :
              LET y == Get(r, "value") IN
              /\ e = <<Call(Get(it, "next"), <<x>>, [ret |-> r])>>
              /\ \/ Get(r, "done") = TRUE /\ Succeeds(t, y, st)
                 \/ Get(r, "done") = FALSE /\ ~IsExit(y) /\ (y # Yield => IsNext(t, y, st \o <<iterate(it)>>))
                 \/ /\ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Failure"
                    /\ y # Yield => IsNext(t, y, st)
                 \/ /\ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Success"
                    /\ TurnWith(t, it, Get(y, "value")) /\ HasStack(t, st)
LEMMA TurnSteps ==
  ASSUME NEW it, NEW x, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e), TurnWith(s, it, x)
  PROVE  TurnCalls(it, x, t, e, st)
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF TurnWith
  <1>2. IterateGoesOn(s.top, s.view, b, w, e)
    BY <1>1, Does_effect_fromIteratorUnsafe_fn1_Proto_contA DEF Owner, TurnWith, GenName
  <1>3. Turn(it, x, s.view, b, w, e) /\ LoopWaits(s.below) BY <1>2 DEF IterateGoesOn, TurnWith
  <1>4. CASE \E err : e = <<Call(Get(it, "next"), <<x>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err]) /\ w = s.view
    BY <1>1, <1>3, <1>4, ThrowsAndDies DEF TurnCalls
  <1>5. ASSUME NEW r, e = <<Call(Get(it, "next"), <<x>>, [ret |-> r])>>,
               \/ Get(r, "done") = TRUE /\ SucceedsWith(b, Get(r, "value")) /\ w = s.view
               \/ /\ Get(r, "done") = FALSE /\ ~IsExit(Get(r, "value"))
                  /\ Hands(b, Get(r, "value")) /\ Pushes(s.view, w, iterate(it))
               \/ /\ Get(r, "done") = FALSE /\ IsExit(Get(r, "value")) /\ Get(Get(r, "value"), TagKey) = "Failure"
                  /\ Hands(b, Get(r, "value")) /\ w = s.view
               \/ /\ Get(r, "done") = FALSE /\ IsExit(Get(r, "value")) /\ Get(Get(r, "value"), TagKey) = "Success"
                  /\ Turning(b, it, Get(Get(r, "value"), "value")) /\ w = s.view
        PROVE  LET y == Get(r, "value") IN
               \/ Get(r, "done") = TRUE /\ Succeeds(t, y, st)
               \/ Get(r, "done") = FALSE /\ ~IsExit(y) /\ (y # Yield => IsNext(t, y, st \o <<iterate(it)>>))
               \/ /\ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Failure"
                  /\ y # Yield => IsNext(t, y, st)
               \/ /\ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Success"
                  /\ TurnWith(t, it, Get(y, "value")) /\ HasStack(t, st)
    <2>1. ASSUME NEW y, Turning(b, it, y), w = s.view, Owner(s.top) = GenName PROVE TurnWith(t, it, y) /\ HasStack(t, st)
      <3>1. \E z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = GenName /\ Get(z, "values")[1] = y /\ Get(z, "saved")[1] = it
        BY <2>1 DEF Turning, Get, GenName
      <3> QED BY <1>1, <1>3, <2>1, <3>1, LeavesOne DEF Top1, TurnWith, HasStack
    <2>2. Owner(s.top) = GenName BY DEF Owner, TurnWith
    <2> QED BY <1>1, <1>3, <1>5, <2>1, <2>2, SucceedsAndHands, HandsAndRuns, PushesAndRuns
  <1> QED BY <1>3, <1>4, <1>5 DEF Turn, TurnCalls
\* gen: iterate(it) runs the generator it. At j it is about to call it.next with v.
GenTurn(n, it, j, v) == j \in Nat /\ Follows(n, j) /\ TurnWith(Now[j], it, v)
GenRuns(n, it, k) == Inside(n, k, iterate(it))
\* it.next(v) is called, once.
\*   If the generator returned y, the success is y. If it threw, that is the outcome.
\*   If it yielded an effect, that runs. One that already succeeded with y is not run: the
\*   next turn has y. One that already failed is the outcome.
GenCalls(n, it, j, v) ==
  \/ \E i, err : CalledOnce(j, Get(it, "next"), <<v>>, [thrown |-> err], i) /\ RunsAs(n, i, Die(err))
  \/ \E i, r :
       LET y == Get(r, "value") IN
       /\ CalledOnce(j, Get(it, "next"), <<v>>, [ret |-> r], i)
       /\ \/ Get(r, "done") = TRUE /\ ThenIs(n, y)
          \/ Get(r, "done") = FALSE /\ ~IsExit(y) /\ (y # Yield => Begins(i, y) /\ GenRuns(n, it, i))
          \/ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Failure" /\ (y # Yield => RunsAs(n, i, y))
          \/ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Success" /\ GenTurn(n, it, i, Get(y, "value"))
\* The first turn is with undefined. When an effect it yielded succeeds, there is another
\* with its value. When one fails, that is the outcome, and the generator is not called.
IterateDoes(n, it) ==
  /\ CutShort(n) \/ \E j : GenTurn(n, it, j, Undefined)
  /\ \A j, v : GenTurn(n, it, j, v) => GenCalls(n, it, j, v)
  /\ \A k : GenRuns(n, it, k) =>
       /\ \A m, v : EndsWith(k, m, succeed(v)) => \E j : m < j /\ NoCalls(m, j) /\ GenTurn(n, it, j, v)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
LEMMA GenGiven ==
  ASSUME NEW n, NEW it, NEW i \in Nat, NEW v, Follows(n, i), GivenSuccess(Now[i], iterate(it), v), HasStack(Now[i], Stack(n))
  PROVE  Made[i] = <<>> /\ GenTurn(n, it, i + 1, v)
  <1>1. ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY GivenAt
  <1>2. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ TurnWith(mid, it, v) /\ HasStack(mid, Stack(n)) BY IterateSteps
  <1>3. Made[i] = <<>> /\ TurnWith(Now[i + 1], it, v) /\ HasStack(Now[i + 1], Stack(n)) /\ i + 1 \in Nat BY <1>1, <1>2, AloneStep
  <1>4. Follows(n, i + 1) BY <1>1, <1>3, NextFollows DEF HasStack, Stack
  <1> QED BY <1>3, <1>4 DEF GenTurn
LEMMA GenTakes == ASSUME NEW n, NEW it, NEW j, NEW v, GenTurn(n, it, j, v) PROVE GenCalls(n, it, j, v)
  <1>1. j \in Nat /\ Follows(n, j) /\ TurnWith(Now[j], it, v) /\ HasStack(Now[j], Stack(n)) /\ j + 1 \in Nat BY StackNow DEF GenTurn, Follows
  <1>2. ~CallOver(Now[j]) /\ ~Arrives(Now[j]) BY <1>1, NotOver DEF TurnWith, Arrives, Owner, GenName, SearchName
  <1>3. PICK mid : Step(Now[j], mid, Made[j]) /\ (Now[j + 1] = mid \/ (Made[j] # <<>> /\ Touched(mid, Now[j + 1]))) BY <1>1, <1>2, MovesOn
  <1>4. TurnCalls(it, v, mid, Made[j], Stack(n)) BY <1>1, <1>3, TurnSteps
  <1>5. ASSUME NEW out, Made[j] = <<Call(Get(it, "next"), <<v>>, out)>> PROVE CalledOnce(j, Get(it, "next"), <<v>>, out, j + 1)
    <2>1. j <= j /\ NoCalls(j, j) BY <1>1 DEF NoCalls
    <2> QED BY <1>1, <1>5, <2>1 DEF CalledOnce, CalledJust
  <1>6. ASSUME NEW y, NEW st, IsNext(mid, y, st) PROVE Begins(j + 1, y) /\ Stack(j + 1) = st
    <2>1. IsNext(Now[j + 1], y, st) BY <1>3, <1>6, NextTouched
    <2> QED BY <1>1, <2>1 DEF IsNext, HasStack, Begins, Stage, Stack
  <1>7. ASSUME NEW y, IsNext(mid, y, Stack(n)) PROVE RunsAs(n, j + 1, y) BY <1>1, <1>2, <1>6, <1>7, NextFollows DEF RunsAs
  <1>8. ASSUME NEW y, IsNext(mid, y, Stack(n) \o <<iterate(it)>>) PROVE Begins(j + 1, y) /\ GenRuns(n, it, j + 1)
    BY <1>1, <1>2, <1>6, <1>8, NextInside DEF GenRuns
  <1>9. ASSUME NEW y, Succeeds(mid, y, Stack(n)) PROVE ThenIs(n, y)
    <2>1. Succeeds(Now[j + 1], y, Stack(n)) BY <1>3, <1>9 DEF Succeeds, HasStack, IsFiber, Touched, Handing, Asking, Waiting, Asked1
    <2>2. Follows(n, j + 1) BY <1>1, <1>2, <2>1, NextFollows DEF Succeeds, HasStack, Stack
    <2> QED BY <1>1, <2>1, <2>2, SuccessComes, EndsAfter, CutBefore DEF ThenIs
  <1>10. ASSUME NEW y, TurnWith(mid, it, y), HasStack(mid, Stack(n)) PROVE GenTurn(n, it, j + 1, y)
    <2>1. TurnWith(Now[j + 1], it, y) /\ Stack(j + 1) = Stack(n) BY <1>3, <1>10 DEF TurnWith, HasStack, Touched, Stack
    <2> QED BY <1>1, <1>2, <2>1, NextFollows DEF GenTurn
  <1>11. CASE \E err : Made[j] = <<Call(Get(it, "next"), <<v>>, [thrown |-> err])>> /\ IsNext(mid, Die(err), Stack(n))
    BY <1>5, <1>7, <1>11 DEF GenCalls
  <1>12. ASSUME NEW r, Made[j] = <<Call(Get(it, "next"), <<v>>, [ret |-> r])>>,
                LET y == Get(r, "value") IN
                \/ Get(r, "done") = TRUE /\ Succeeds(mid, y, Stack(n))
                \/ Get(r, "done") = FALSE /\ ~IsExit(y) /\ (y # Yield => IsNext(mid, y, Stack(n) \o <<iterate(it)>>))
                \/ /\ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Failure"
                   /\ y # Yield => IsNext(mid, y, Stack(n))
                \/ /\ Get(r, "done") = FALSE /\ IsExit(y) /\ Get(y, TagKey) = "Success"
                   /\ TurnWith(mid, it, Get(y, "value")) /\ HasStack(mid, Stack(n))
         PROVE  GenCalls(n, it, j, v)
    <2>1. CalledOnce(j, Get(it, "next"), <<v>>, [ret |-> r], j + 1) BY <1>5, <1>12
    <2> QED BY <1>7, <1>8, <1>9, <1>10, <1>12, <2>1 DEF GenCalls
  <1> QED BY <1>4, <1>11, <1>12 DEF TurnCalls
THEOREM IterateContract == ASSUME NEW n, NEW it, Begins(n, iterate(it)) PROVE IterateDoes(n, it)
  <1>1. ASSUME NEW k, Follows(n, k), IsEvaluated(k, iterate(it)) PROVE \E j : GenTurn(n, it, j, Undefined)
    <2>1. /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], iterate(it)) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
      BY <1>1, EvaluatedAt
    <2>2. \A mid : Step(Now[k], mid, Made[k]) => Made[k] = <<>> /\ GivenSuccess(mid, iterate(it), Undefined) /\ HasStack(mid, Stack(n))
      <3>1. ASSUME NEW mid, Step(Now[k], mid, Made[k])
            PROVE Made[k] = <<>> /\ GivenSuccess(mid, iterate(it), Undefined) /\ HasStack(mid, Stack(n))
        BY <2>1, <3>1, IterateFirst
      <3> QED BY <3>1
    <2>3. GivenSuccess(Now[k + 1], iterate(it), Undefined) /\ HasStack(Now[k + 1], Stack(n)) /\ k + 1 \in Nat BY <2>1, <2>2, AloneStep
    <2>4. Follows(n, k + 1) BY <1>1, <2>1, <2>3, NextFollows DEF HasStack, Stack
    <2> QED BY <2>3, <2>4, GenGiven
  <1>2. TakesValue(iterate(it)) /\ IgnoresFailure(iterate(it))
    BY IterateShape, NamesAreValues, NoFields DEF TakesValue, IgnoresFailure, Get, Fn
  <1>3. ASSUME NEW k, GenRuns(n, it, k), NEW m, NEW v, EndsWith(k, m, succeed(v))
        PROVE \E j : m < j /\ NoCalls(m, j) /\ GenTurn(n, it, j, v)
    <2>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], iterate(it), v) /\ HasStack(Now[i], Stack(n))
      BY <1>2, <1>3, SuccessIsGiven DEF GenRuns
    <2>2. m \in Nat BY <1>3 DEF EndsWith, Follows
    <2>3. Made[i] = <<>> /\ GenTurn(n, it, i + 1, v) BY <2>1, GenGiven
    <2>4. m < i + 1 /\ NoCalls(m, i + 1) BY <2>1, <2>2, <2>3, NoCallsOne, NoCallsOn
    <2> QED BY <2>3, <2>4
  <1>4. ASSUME NEW k, GenRuns(n, it, k), NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
    BY <1>2, <1>4, FailureGoesPast DEF GenRuns, FailsWith
  <1> QED BY <1>1, <1>3, <1>4, GenTakes, GetsItsTurn DEF IterateDoes

\* An effect made with Effectable by the package: a service k succeeds with what the
\* context has for it, and an instance x of a class runs the effect x.asEffect()
\* returns.
LEMMA ServiceSteps ==
  ASSUME NEW k, NEW s, NEW t, NEW e, NEW st, Evaluating(s, k), Get(k, EvaluateKey) = Fn("effect/Context#ServiceProto.evaluate"),
         HasStack(s, st), Step(s, t, e)
  PROVE  e = <<>> /\ IsNext(t, succeed(ServiceOf(k)), st)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn("effect/Context#ServiceProto.evaluate")
        /\ Get(s.top, "self") = k /\ LoopWaits(s.below)
    BY DEF Evaluating, Get
  <1>2. PICK b, w : SucceedsWithService(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_Context_ServiceProto_evaluate DEF Fn
  <1>3. succeed(ServiceOf(k)) # Yield BY SuccessIsEffect, YieldIsNoEffect, NamesAreValues DEF Fn
  <1> QED BY <1>1, <1>2, <1>3, HandsAndRuns DEF SucceedsWithService, Itself, Quiet
\* The effects of the package made with Effectable. They are no primitives: evaluate works
\* out an ordinary effect and gives it, and leaves the fiber as it is.
Effectables ==
  {"effect/Effectable#proto.evaluate", "effect/Context#ServiceProto.evaluate", "effect/Config#Proto.evaluate",
   "effect/cli/Prompt#proto.evaluate", "effect/cli/internal/command#Proto.evaluate", "effect/process/ChildProcess#Proto.evaluate",
   "effect/sql/Statement#StatementProto.evaluate", "effect/workflow/internal/activity#make.self.evaluate",
   "effect/internal/effect#fnUntraced.fn.fn1"}
LEMMA EffectablesGive == \A a, v, b, w, e : Owner(a) \in Effectables /\ Does(a, v, b, w, e) => w = v /\ \E out : Gives(b, out)
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, Owner(a) \in Effectables, Does(a, v, b, w, e) PROVE w = v /\ \E out : Gives(b, out)
    OBVIOUS
  <1>1. CASE Owner(a) = "effect/Effectable#proto.evaluate" BY <1>1, Does_Effectable_proto_evaluate DEF RunsItsEffect, GivesResultOf
  <1>2. CASE Owner(a) = "effect/Context#ServiceProto.evaluate" BY <1>2, Does_Context_ServiceProto_evaluate DEF SucceedsWithService, Hands, Quiet
  <1>3. CASE Owner(a) = "effect/Config#Proto.evaluate" BY <1>3, Does_Config_Proto_evaluate DEF Parses, GivesResultOf
  <1>4. CASE Owner(a) = "effect/cli/Prompt#proto.evaluate" BY <1>4, Does_Prompt_proto_evaluate DEF RunsPrompt, GivesResultOf
  <1>5. CASE Owner(a) = "effect/cli/internal/command#Proto.evaluate" BY <1>5, Does_command_Proto_evaluate DEF RunsService, Hands, Quiet
  <1>6. CASE Owner(a) = "effect/process/ChildProcess#Proto.evaluate" BY <1>6, Does_ChildProcess_Proto_evaluate DEF Spawns, GivesResultOf
  <1>7. CASE Owner(a) = "effect/sql/Statement#StatementProto.evaluate" BY <1>7, Does_Statement_StatementProto_evaluate DEF Executes, Hands
  <1>8. CASE Owner(a) = "effect/workflow/internal/activity#make.self.evaluate" BY <1>8, Does_activity_make_self_evaluate DEF RunsActivity, Hands, Quiet
  <1>9. CASE Owner(a) = "effect/internal/effect#fnUntraced.fn.fn1" BY <1>9, Does_effect_fnUntraced_fn_fn1 DEF MakesGenerator, Hands, Quiet
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9 DEF Effectables
\* One contract for all of them: evaluate is called, once, and the effect it gives runs in
\* place of x. What that effect does, its own contract says.
EffectableDoes(n, x) ==
  CutShort(n) \/ \E i, out : Follows(n, i) /\ IsEvaluated(i, x) /\ Called(Now[i + 1], out) /\ \A y : Makes(out, y) => RunsAs(n, i + 1, y)
THEOREM EffectableContract ==
  ASSUME NEW n, NEW x, NEW name \in Effectables, NEW env, Get(x, EvaluateKey) = Closure(name, env), Begins(n, x) PROVE EffectableDoes(n, x)
  <1>1. ASSUME NEW i, Follows(n, i), IsEvaluated(i, x) PROVE EffectableDoes(n, x)
    <2>1. /\ i \in Nat /\ i + 1 \in Nat /\ HasStack(Now[i], Stack(n)) /\ Evaluating(Now[i], x) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
      BY <1>1, EvaluatedAt
    <2>2. Get(Now[i].top, "k") = "enter" /\ Get(Now[i].top, "fn") = Closure(name, env) /\ LoopWaits(Now[i].below) BY <2>1 DEF Evaluating, Get
    <2>3. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1]))) BY <2>1, MovesOn
    <2>4. PICK b, w : Does(Now[i].top, Now[i].view, b, w, Made[i]) /\ mid = Leaves(Now[i], b, w) /\ Owner(Now[i].top) = name
      BY <2>2, <2>3, CallWorks
    <2>5. PICK out : w = Now[i].view /\ b = <<[k |-> "done", out |-> out]>> BY <2>4, EffectablesGive DEF Gives
    <2>6. mid.view = Now[i].view /\ Called(mid, out) BY <2>2, <2>4, <2>5, LeavesOne DEF Top1, Called
    <2>7. Called(Now[i + 1], out) /\ Stack(i + 1) = Stack(n) BY <2>1, <2>3, <2>6 DEF Called, Touched, HasStack, Stack
    <2>8. Follows(n, i + 1) BY <1>1, <2>1, <2>7, NextFollows
    <2>9. \A y : Makes(out, y) => RunsAs(n, i + 1, y) BY <2>1, <2>7, <2>8 DEF RunsAs, Begins, Stage
    <2> QED BY <1>1, <2>7, <2>9 DEF EffectableDoes
  <1> QED BY <1>1, GetsItsTurn DEF EffectableDoes
\* A service k: the success is what the context has for it.
ServiceDoes(n, k) == CutShort(n) \/ ThenIs(n, ServiceOf(k))
THEOREM ServiceContract ==
  ASSUME NEW n, NEW k, Get(k, EvaluateKey) = Fn("effect/Context#ServiceProto.evaluate"), Begins(n, k) PROVE ServiceDoes(n, k)
  <1>1. ASSUME NEW i, Follows(n, i), IsEvaluated(i, k) PROVE ThenIs(n, ServiceOf(k))
    <2>1. /\ i \in Nat /\ HasStack(Now[i], Stack(n)) /\ Evaluating(Now[i], k) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
          /\ i <= i /\ NoCalls(i, i)
      BY <1>1, EvaluatedAt
    <2>2. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ IsNext(mid, succeed(ServiceOf(k)), Stack(n)) BY <2>1, ServiceSteps
    <2>3. PICK j : RunsAs(n, j, succeed(ServiceOf(k))) BY <1>1, <2>1, <2>2, RunsNext DEF ThenRunsAs
    <2> QED BY <2>3, SucceedContract, EndsAfter, CutBefore DEF RunsAs, ThenIs
  <1> QED BY <1>1, GetsItsTurn DEF ServiceDoes
LEMMA ClassSteps ==
  ASSUME NEW x, NEW s, NEW t, NEW e, NEW st, Evaluating(s, x), Get(x, EvaluateKey) = Fn("effect/Effectable#proto.evaluate"),
         HasStack(s, st), Step(s, t, e)
  PROVE  RunsWhatGives(Get(x, "asEffect"), <<>>, t, e, st)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn("effect/Effectable#proto.evaluate")
        /\ Get(s.top, "self") = x /\ LoopWaits(s.below)
    BY DEF Evaluating, Get
  <1>2. PICK b, w : RunsItsEffect(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_Effectable_proto_evaluate DEF Fn
  <1> QED BY <1>1, <1>2, GivesAndRuns DEF RunsItsEffect, GivesResultOf, Itself, RunsWhatGives
\* An instance x of an effect class: the effect x.asEffect() gives runs.
ClassDoes(n, x) == CutShort(n) \/ \E k : Follows(n, k) /\ ThenRuns(n, k, Get(x, "asEffect"), <<>>)
THEOREM ClassContract ==
  ASSUME NEW n, NEW x, Get(x, EvaluateKey) = Fn("effect/Effectable#proto.evaluate"), Begins(n, x) PROVE ClassDoes(n, x)
  <1>1. ASSUME NEW k, Follows(n, k), IsEvaluated(k, x) PROVE ThenRuns(n, k, Get(x, "asEffect"), <<>>)
    <2>1. /\ k \in Nat /\ HasStack(Now[k], Stack(n)) /\ Evaluating(Now[k], x) /\ ~CallOver(Now[k]) /\ ~Arrives(Now[k])
          /\ k <= k /\ NoCalls(k, k)
      BY <1>1, EvaluatedAt
    <2>2. \A mid : Step(Now[k], mid, Made[k]) => RunsWhatGives(Get(x, "asEffect"), <<>>, mid, Made[k], Stack(n)) BY <2>1, ClassSteps
    <2> QED BY <1>1, <2>1, <2>2, RunsWhat
  <1> QED BY <1>1, GetsItsTurn DEF ClassDoes
\* uninterruptibleMask(f): f is called with a function that puts back how the fiber was,
\* once, and the effect it gives runs and cannot be interrupted.
PutsBack == {Fn("effect/internal/effect#interruptible"), Fn("effect/Function#identity")}
UninterruptibleMaskDoes(n, f) ==
  CutShort(n) \/ \E i, k, out : \E g \in PutsBack :
    /\ Follows(n, i) /\ CalledOnce(i, f, <<g>>, out, k) /\ GuardedAs(n, k)
    /\ (g = Fn("effect/internal/effect#interruptible") <=> Now[i].view.interruptible = TRUE)
    /\ \A y : Makes(out, y) => Begins(k, y)
LEMMA MaskIs == \A f : uninterruptibleMask(f) = withFiber(Closure("effect/internal/effect#uninterruptibleMask.fn1", <<f>>))
  BY DEF uninterruptibleMask
MaskStep(f, s, t, e, st) ==
  \E out :
    /\ Called(t, out) /\ t.view.interruptible = FALSE
    /\ \/ /\ s.view.interruptible = TRUE /\ e = <<Call(f, <<Fn("effect/internal/effect#interruptible")>>, out)>>
          /\ HasStack(t, st \o <<restores(TRUE)>>)
       \/ /\ s.view.interruptible = FALSE /\ e = <<Call(f, <<Fn("effect/Function#identity")>>, out)>>
          /\ HasStack(t, st)
LEMMA MaskSteps ==
  ASSUME NEW f, NEW s, NEW t, NEW e, NEW st, GivenFiber(s, Closure("effect/internal/effect#uninterruptibleMask.fn1", <<f>>)), HasStack(s, st),
         s.view.interruptible \in BOOLEAN, Step(s, t, e)
  PROVE  MaskStep(f, s, t, e, st)
  <1>1. PICK b, w : UninterruptibleMask(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY CallWorks, Does_effect_uninterruptibleMask_fn1 DEF GivenFiber
  <1>2. /\ s.view.interruptible = TRUE => Shielded(s.view, w) /\ GivesResultOf(f, <<Fn("effect/internal/effect#interruptible")>>, b, e)
        /\ s.view.interruptible = FALSE => AsItWas(s.view, w) /\ GivesResultOf(f, <<Fn("effect/Function#identity")>>, b, e)
    BY <1>1, ClosureKeeps DEF UninterruptibleMask, GivenFiber
  <1>3. PICK out : out = Get(b[1], "out") OBVIOUS
  <1>4. b = <<[k |-> "done", out |-> out]>> BY <1>2, <1>3 DEF GivesResultOf, Gives
  <1>5. t.view = w /\ t.top = [k |-> "done", out |-> out] /\ t.below = s.below BY <1>1, <1>4, LeavesOne DEF Top1
  <1>6. Called(t, out) BY <1>5 DEF Called, GivenFiber
  <1>7. CASE s.view.interruptible = TRUE
    BY <1>2, <1>3, <1>5, <1>6, <1>7 DEF MaskStep, GivesResultOf, Shielded, RestKept, Sets, HasStack, IsFiber
  <1>8. CASE s.view.interruptible = FALSE
    BY <1>2, <1>3, <1>5, <1>6, <1>8 DEF MaskStep, GivesResultOf, AsItWas, RestKept, Sets, HasStack, IsFiber
  <1> QED BY <1>7, <1>8
THEOREM UninterruptibleMaskContract == ASSUME NEW n, NEW f, Begins(n, uninterruptibleMask(f)) PROVE UninterruptibleMaskDoes(n, f)
  <1> DEFINE h == Closure("effect/internal/effect#uninterruptibleMask.fn1", <<f>>)
  <1>1. ASSUME NEW i, IsGivenFiber(n, i, h) PROVE UninterruptibleMaskDoes(n, f)
    <2>1. /\ Follows(n, i) /\ i \in Nat /\ GivenFiber(Now[i], h) /\ HasStack(Now[i], Stack(n)) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
      BY <1>1 DEF IsGivenFiber
    <2>2. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1]))) BY <2>1, MovesOn
    <2>3. Now[i].view.interruptible \in BOOLEAN BY <2>1, Always DEF Typed
    <2>4. MaskStep(f, Now[i], mid, Made[i], Stack(n)) BY <2>1, <2>2, <2>3, MaskSteps
    <2>5. PICK out :
            /\ Called(mid, out) /\ mid.view.interruptible = FALSE
            /\ \/ /\ Now[i].view.interruptible = TRUE /\ Made[i] = <<Call(f, <<Fn("effect/internal/effect#interruptible")>>, out)>>
                  /\ HasStack(mid, Stack(n) \o <<restores(TRUE)>>)
               \/ /\ Now[i].view.interruptible = FALSE /\ Made[i] = <<Call(f, <<Fn("effect/Function#identity")>>, out)>>
                  /\ HasStack(mid, Stack(n))
      BY <2>4 DEF MaskStep
    <2>6. /\ Called(Now[i + 1], out) /\ Now[i + 1].view.interruptible = FALSE /\ i + 1 \in Nat
          /\ \A st : HasStack(mid, st) => Stack(i + 1) = st
      BY <2>1, <2>2, <2>5 DEF Called, Touched, HasStack, Stack
    <2>7. \A y : Makes(out, y) => Begins(i + 1, y) BY <2>6 DEF Begins, Stage
    <2>8. \A g : Made[i] = <<Call(f, <<g>>, out)>> => CalledOnce(i, f, <<g>>, out, i + 1)
      <3>1. i <= i /\ NoCalls(i, i) BY <2>1 DEF NoCalls
      <3> QED BY <2>1, <3>1 DEF CalledOnce, CalledJust
    <2>9. Fn("effect/internal/effect#interruptible") # Fn("effect/Function#identity") BY NameOf
    <2>10. CASE Now[i].view.interruptible = TRUE
      <3>1. GuardedAs(n, i + 1) BY <2>1, <2>5, <2>6, <2>10, NextInside, GuardedPart
      <3> QED BY <2>1, <2>5, <2>7, <2>8, <2>10, <3>1 DEF UninterruptibleMaskDoes, PutsBack
    <2>11. CASE Now[i].view.interruptible = FALSE
      <3>1. GuardedAs(n, i + 1) BY <2>1, <2>5, <2>6, <2>11, NextFollows DEF GuardedAs
      <3> QED BY <2>1, <2>5, <2>7, <2>8, <2>9, <2>11, <3>1 DEF UninterruptibleMaskDoes, PutsBack
    <2> QED BY <2>3, <2>10, <2>11
  <1> QED BY <1>1, MaskIs, WithFiberContract DEF UninterruptibleMaskDoes, WithFiberDoes

\* interruptibleMask(f): f is called with a function that puts back how the fiber was,
\* once, and the effect it gives runs and can be interrupted. When the fiber could not be
\* before and an interrupt waited, f is called all the same, but it fails with that.
BackToUninterruptible == Fn("effect/internal/effect#uninterruptible")
InterruptibleMaskDoes(n, f) ==
  CutShort(n) \/ \E i, k, g, out :
    /\ Follows(n, i) /\ CalledOnce(i, f, <<g>>, out, k) /\ Now[k].view.interruptible = TRUE
    /\ \/ /\ Now[i].view.interruptible = TRUE /\ g = Fn("effect/Function#identity") /\ Follows(n, k)
          /\ \A y : Makes(out, y) => Begins(k, y)
       \/ /\ Now[i].view.interruptible = FALSE /\ g = BackToUninterruptible
          /\ PartOf(n, k) /\ \A m, p : EndsWith(k, m, p) => EndsWith(n, m + 1, p) /\ Now[m + 1].view.interruptible = FALSE
          /\ Cause(i) = Undefined => \A y : Makes(out, y) => Begins(k, y)
          /\ Cause(i) # Undefined => \A y : out = [ret |-> y] => Begins(k, FailCause(Cause(i)))
LEMMA OpenMaskIs == \A f : interruptibleMask(f) = withFiber(Closure("effect/internal/effect#interruptibleMask.fn1", <<f>>))
  BY DEF interruptibleMask
OpenMaskStep(f, s, t, e, st) ==
  \E g, out :
    /\ e = <<Call(f, <<g>>, out)>> /\ t.view.interruptible = TRUE
    /\ \/ s.view.interruptible = TRUE /\ g = Fn("effect/Function#identity") /\ HasStack(t, st) /\ Called(t, out)
       \/ /\ s.view.interruptible = FALSE /\ g = BackToUninterruptible /\ HasStack(t, st \o <<restores(FALSE)>>)
          /\ s.view.k__5f_interruptedCause = Undefined => Called(t, out)
          /\ s.view.k__5f_interruptedCause # Undefined => \A y : out = [ret |-> y] => Called(t, [ret |-> FailCause(s.view.k__5f_interruptedCause)])
LEMMA OpenMaskSteps ==
  ASSUME NEW f, NEW s, NEW t, NEW e, NEW st, GivenFiber(s, Closure("effect/internal/effect#interruptibleMask.fn1", <<f>>)), HasStack(s, st),
         s.view.interruptible \in BOOLEAN, Step(s, t, e)
  PROVE  OpenMaskStep(f, s, t, e, st)
  <1>1. PICK b, w : InterruptibleMask(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY CallWorks, Does_effect_interruptibleMask_fn1 DEF GivenFiber
  <1> DEFINE ic == s.view.k__5f_interruptedCause
  <1>2. /\ s.view.interruptible = TRUE => AsItWas(s.view, w) /\ GivesResultOf(f, <<Fn("effect/Function#identity")>>, b, e)
        /\ s.view.interruptible = FALSE => Opened(s.view, w)
        /\ s.view.interruptible = FALSE /\ ic = Undefined => GivesResultOf(f, <<BackToUninterruptible>>, b, e)
        /\ s.view.interruptible = FALSE /\ ic # Undefined =>
             \E out : /\ e = <<Call(f, <<BackToUninterruptible>>, out)>>
                     /\ \/ \E x : out = [ret |-> x] /\ Hands(b, FailCause(ic))
                        \/ \E err : out = [thrown |-> err] /\ Gives(b, out)
    BY <1>1, ClosureKeeps DEF InterruptibleMask, GivenFiber, BackToUninterruptible
  <1>3. ASSUME NEW o, Gives(b, o) PROVE t.view = w /\ Called(t, o) BY <1>1, <1>3, LeavesOne DEF Gives, Top1, Called, GivenFiber
  <1>4. ASSUME NEW args, GivesResultOf(f, args, b, e) PROVE \E out : e = <<Call(f, args, out)>> /\ Gives(b, out) BY <1>4 DEF GivesResultOf
  <1>5. CASE s.view.interruptible = TRUE
    <2>1. PICK out : e = <<Call(f, <<Fn("effect/Function#identity")>>, out)>> /\ Gives(b, out) BY <1>2, <1>4, <1>5
    <2>2. HasStack(t, st) /\ t.view.interruptible = TRUE BY <1>2, <1>3, <1>5, <2>1 DEF AsItWas, RestKept, Sets, HasStack, IsFiber
    <2> QED BY <1>3, <1>5, <2>1, <2>2 DEF OpenMaskStep
  <1>6. ASSUME s.view.interruptible = FALSE, NEW o, Gives(b, o) PROVE HasStack(t, st \o <<restores(FALSE)>>) /\ t.view.interruptible = TRUE
    BY <1>2, <1>3, <1>6 DEF Opened, RestKept, Sets, HasStack, IsFiber
  <1>7. CASE s.view.interruptible = FALSE /\ ic = Undefined
    <2>1. PICK out : e = <<Call(f, <<BackToUninterruptible>>, out)>> /\ Gives(b, out) BY <1>2, <1>4, <1>7
    <2> QED BY <1>3, <1>6, <1>7, <2>1 DEF OpenMaskStep
  <1>8. CASE s.view.interruptible = FALSE /\ ic # Undefined
    <2>1. PICK out : /\ e = <<Call(f, <<BackToUninterruptible>>, out)>>
                     /\ \/ \E x : out = [ret |-> x] /\ Gives(b, [ret |-> FailCause(ic)])
                        \/ \E err : out = [thrown |-> err] /\ Gives(b, out)
      BY <1>2, <1>8 DEF Hands
    <2> QED BY <1>3, <1>6, <1>8, <2>1, OutcomesApart DEF OpenMaskStep
  <1> QED BY <1>5, <1>7, <1>8
THEOREM InterruptibleMaskContract == ASSUME NEW n, NEW f, Begins(n, interruptibleMask(f)) PROVE InterruptibleMaskDoes(n, f)
  <1> DEFINE h == Closure("effect/internal/effect#interruptibleMask.fn1", <<f>>)
  <1>1. ASSUME NEW i, IsGivenFiber(n, i, h) PROVE InterruptibleMaskDoes(n, f)
    <2>1. /\ Follows(n, i) /\ i \in Nat /\ GivenFiber(Now[i], h) /\ HasStack(Now[i], Stack(n)) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
      BY <1>1 DEF IsGivenFiber
    <2>2. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1]))) BY <2>1, MovesOn
    <2>3. Now[i].view.interruptible \in BOOLEAN BY <2>1, Always DEF Typed
    <2>4. OpenMaskStep(f, Now[i], mid, Made[i], Stack(n)) BY <2>1, <2>2, <2>3, OpenMaskSteps
    <2>5. PICK g, out :
            /\ Made[i] = <<Call(f, <<g>>, out)>> /\ mid.view.interruptible = TRUE
            /\ \/ Now[i].view.interruptible = TRUE /\ g = Fn("effect/Function#identity") /\ HasStack(mid, Stack(n)) /\ Called(mid, out)
               \/ /\ Now[i].view.interruptible = FALSE /\ g = BackToUninterruptible /\ HasStack(mid, Stack(n) \o <<restores(FALSE)>>)
                  /\ Cause(i) = Undefined => Called(mid, out)
                  /\ Cause(i) # Undefined => \A y : out = [ret |-> y] => Called(mid, [ret |-> FailCause(Cause(i))])
      BY <2>4 DEF OpenMaskStep, Cause
    <2>6. /\ Now[i + 1].view.interruptible = TRUE /\ i + 1 \in Nat
          /\ \A st : HasStack(mid, st) => Stack(i + 1) = st
          /\ \A o, y : Called(mid, o) /\ Makes(o, y) => Begins(i + 1, y)
      BY <2>1, <2>2, <2>5 DEF Called, Touched, HasStack, Stack, Begins, Stage
    <2>7. CalledOnce(i, f, <<g>>, out, i + 1)
      <3>1. i <= i /\ NoCalls(i, i) BY <2>1 DEF NoCalls
      <3> QED BY <2>1, <2>5, <3>1 DEF CalledOnce, CalledJust
    <2>8. CASE Now[i].view.interruptible = TRUE
      <3>1. Follows(n, i + 1) /\ g = Fn("effect/Function#identity") /\ Called(mid, out) BY <2>1, <2>5, <2>6, <2>8, NextFollows
      <3> QED BY <2>1, <2>6, <2>7, <2>8, <3>1 DEF InterruptibleMaskDoes
    <2>9. CASE Now[i].view.interruptible = FALSE
      <3>1. /\ g = BackToUninterruptible /\ Stack(i + 1) = Stack(n) \o <<restores(FALSE)>>
            /\ Cause(i) = Undefined => Called(mid, out)
            /\ Cause(i) # Undefined => \A y : out = [ret |-> y] => Called(mid, [ret |-> FailCause(Cause(i))])
        BY <2>5, <2>6, <2>9
      <3>2. Inside(n, i + 1, restores(FALSE)) BY <2>1, <3>1, NextInside
      <3>3. PartOf(n, i + 1) /\ \A m, p : EndsWith(i + 1, m, p) => EndsWith(n, m + 1, p) /\ Now[m + 1].view.interruptible = FALSE
        BY <3>2, InsidePart, RestoresContract
      <3>4. Makes([ret |-> FailCause(Cause(i))], FailCause(Cause(i))) BY FailureIsEffect DEF Makes
      <3>5. /\ Cause(i) = Undefined => \A y : Makes(out, y) => Begins(i + 1, y)
            /\ Cause(i) # Undefined => \A y : out = [ret |-> y] => Begins(i + 1, FailCause(Cause(i)))
        BY <2>6, <3>1, <3>4
      <3> QED BY <2>1, <2>6, <2>7, <2>9, <3>1, <3>3, <3>5 DEF InterruptibleMaskDoes
    <2> QED BY <2>3, <2>8, <2>9
  <1> QED BY <1>1, OpenMaskIs, WithFiberContract DEF InterruptibleMaskDoes, WithFiberDoes

\* withFiberSucceed(f): f is called with the fiber, once, and the value it gives is the
\* success. If it throws, that is the outcome. It may add to the stack: then this says
\* nothing.
ForFiber(s, f) == Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = f /\ Given(s.top) = Fiber /\ ForValue(s.below)
EndsLike(n, out) == (\A x : out = [ret |-> x] => ThenIs(n, x)) /\ (\A err : out = [thrown |-> err] => \E j : RunsAs(n, j, Die(err)))
WithFiberSucceedDoes(n, f) ==
  CutShort(n) \/ \E i :
    /\ i \in Nat /\ Follows(n, i) /\ ForFiber(Now[i], f)
    /\ OutsideCode(f) /\ Stack(i + 1) = Stack(n) => \E out : EndsLike(n, out)
LEMMA FiberSucceedIs == \A f, g :
  /\ Get(withFiberSucceed(f), EvaluateKey) = Fn(FiberSucceedName) /\ (withFiberSucceed(f) = withFiberSucceed(g) => f = g)
  <1>1. \A f : Get(withFiberSucceed(f), EvaluateKey) = Fn(FiberSucceedName) /\ Get(withFiberSucceed(f), ArgsKey) = f
    BY DEF withFiberSucceed, Get, EvaluateKey, ArgsKey, FiberSucceedName
  <1> QED BY <1>1
LEMMA FiberSucceedStarts ==
  ASSUME NEW f, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Evaluating(s, withFiberSucceed(f)), Step(s, t, e)
  PROVE  e = <<>> /\ HasStack(t, st) /\ ForFiber(t, f)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(FiberSucceedName) /\ Get(s.top, "self") = withFiberSucceed(f) /\ LoopWaits(s.below)
    BY FiberSucceedIs DEF Evaluating, Get
  <1>2. PICK b, w : WithFiberSucceed(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_core_withFiberSucceed_evaluate DEF Fn, FiberSucceedName
  <1>3. PICK g : /\ withFiberSucceed(f) = withFiberSucceed(g) /\ b = <<b[1], b[2]>> /\ w = s.view /\ e = <<>>
                 /\ b[2] = [k |-> "enter", fn |-> g, self |-> withFiberSucceed(g), args |-> <<Fiber>>]
                 /\ \E at : b[1] = [k |-> "wait", of |-> FiberSucceedName, at |-> at, saved |-> <<>>]
    BY <1>1, <1>2 DEF WithFiberSucceed
  <1>4. g = f BY <1>3, FiberSucceedIs
  <1>5. t.view = w /\ t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>2, <1>3, LeavesTwo
  <1>6. /\ Get(b[2], "k") = "enter" /\ Get(b[2], "fn") = g /\ Given(b[2]) = Fiber
        /\ Get(b[1], "k") = "wait" /\ Get(b[1], "of") = FiberSucceedName /\ Get(b[1], "saved") = <<>>
    BY <1>3 DEF Get, Given, Arg
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6 DEF ForFiber, ForValue, HasStack
LEMMA FiberSucceedHears ==
  ASSUME NEW s, NEW t, NEW e, NEW out, NEW st, HasStack(s, st), Get(s.top, "k") = "resume", Get(s.top, "of") = FiberSucceedName,
         Get(s.top, "saved") = <<>>, Get(s.top, "out") = out, LoopWaits(s.below), Step(s, t, e)
  PROVE  /\ e = <<>> /\ HasStack(t, st)
         /\ \/ \E x : out = [ret |-> x] /\ Succeeds(t, x, st)
            \/ \E err : out = [thrown |-> err] /\ IsNext(t, Die(err), st)
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works
  <1>2. WithFiberSucceed(s.top, s.view, b, w, e) BY <1>1, Does_core_withFiberSucceed_evaluate DEF Owner, FiberSucceedName
  <1>3. w = s.view /\ e = <<>> BY <1>2 DEF WithFiberSucceed
  <1>4. CASE \E x : out = [ret |-> x] /\ AsksFor(b, x, FiberSucceedName)
    <2>1. PICK x : out = [ret |-> x] /\ Asks(b, AskValue, x, FiberSucceedName) BY <1>4 DEF AsksFor
    <2>2. t.view = w /\ t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>1, <2>1, LeavesTwo DEF Asks
    <2>3. /\ Get(b[2], "k") = "enter" /\ Get(b[2], "fn") = Fn(SearchName) /\ Get(b[2], "args") = <<AskValue>>
          /\ Get(b[1], "k") = "wait" /\ Get(b[1], "of") = FiberSucceedName /\ Get(b[1], "saved") = <<x>>
      BY <2>1 DEF Asks, Get, SearchName
    <2>4. HasStack(t, st) BY <1>3, <2>2 DEF HasStack
    <2>5. Asking(t, AskValue, Givers, x) BY <2>2, <2>3 DEF Asking, Asked1, Waiting, Givers
    <2> QED BY <1>3, <2>1, <2>4, <2>5 DEF Succeeds
  <1>5. CASE \E err : out = [thrown |-> err] /\ Gives(b, [thrown |-> err])
    <2>1. PICK err : out = [thrown |-> err] /\ Gives(b, [thrown |-> err]) BY <1>5
    <2>2. IsNext(t, Die(err), st) BY <1>1, <1>3, <2>1, ThrowsAndDies
    <2> QED BY <1>3, <2>1, <2>2 DEF IsNext
  <1> QED BY <1>2, <1>4, <1>5 DEF WithFiberSucceed
THEOREM WithFiberSucceedContract == ASSUME NEW n, NEW f, Begins(n, withFiberSucceed(f)) PROVE WithFiberSucceedDoes(n, f)
  <1>1. ASSUME NEW j, Follows(n, j), IsEvaluated(j, withFiberSucceed(f)) PROVE WithFiberSucceedDoes(n, f)
    <2>1. /\ j \in Nat /\ HasStack(Now[j], Stack(n)) /\ Evaluating(Now[j], withFiberSucceed(f)) /\ ~CallOver(Now[j]) /\ ~Arrives(Now[j])
      BY <1>1, EvaluatedAt
    <2>2. \A mid : Step(Now[j], mid, Made[j]) => Made[j] = <<>> /\ HasStack(mid, Stack(n)) /\ ForFiber(mid, f) BY <2>1, FiberSucceedStarts
    <2>3. PICK i \in Nat : HasStack(Now[i], Stack(n)) /\ ForFiber(Now[i], f) /\ Follows(n, i)
      <3>1. HasStack(Now[j + 1], Stack(n)) /\ ForFiber(Now[j + 1], f) /\ j + 1 \in Nat BY <2>1, <2>2, AloneStep
      <3>2. Follows(n, j + 1) BY <1>1, <2>1, <3>1, NextFollows DEF HasStack, Stack
      <3> QED BY <3>1, <3>2
    <2>4. ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <2>3, NotOver DEF ForFiber, ForValue, Arrives
    <2>5. ASSUME OutsideCode(f), Stack(i + 1) = Stack(n) PROVE \E out : EndsLike(n, out)
      <3>1. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ mid.below = Now[i].below /\ \E out : mid.top = [k |-> "done", out |-> out]
        BY <2>3, <2>5, OutsideStep DEF ForFiber
      <3>2. PICK out : /\ i + 1 \in Nat /\ (i + 1) + 1 \in Nat /\ ((i + 1) + 1) + 1 \in Nat
                       /\ Now[i + 1].top = [k |-> "done", out |-> out] /\ ForValue(Now[i + 1].below)
        BY <2>3, <2>4, <3>1, AloneStep DEF ForFiber
      <3>4. Follows(n, i + 1) BY <2>3, <2>4, <2>5, NextFollows
      <3>5. ~CallOver(Now[i + 1]) /\ ~Arrives(Now[i + 1])
        <4>1. Get(Now[i + 1].top, "k") = "done" /\ Get(Now[i + 1].below.top, "k") = "wait" BY <3>2 DEF ForValue, Get
        <4> QED BY <4>1, NotOver DEF Arrives
      <3> DEFINE g == (i + 1) + 1
      <3>6. \A mid : Step(Now[i + 1], mid, Made[i + 1]) => /\ Made[i + 1] = <<>> /\ mid.view = Now[i + 1].view /\ LoopWaits(mid.below)
                       /\ Get(mid.top, "k") = "resume" /\ Get(mid.top, "of") = FiberSucceedName /\ Get(mid.top, "saved") = <<>>
                       /\ Get(mid.top, "out") = out
        BY <3>2, Returns DEF ForValue
      <3>7. /\ Now[g].view = Now[i + 1].view /\ LoopWaits(Now[g].below)
            /\ Get(Now[g].top, "k") = "resume" /\ Get(Now[g].top, "of") = FiberSucceedName /\ Get(Now[g].top, "saved") = <<>>
            /\ Get(Now[g].top, "out") = out
        BY <3>2, <3>5, <3>6, AloneStep
      <3>8. Follows(n, g) /\ ~CallOver(Now[g]) /\ ~Arrives(Now[g]) /\ HasStack(Now[g], Stack(n))
        <4>1. Stack(g) = Stack(n) BY <2>5, <3>7 DEF Stack
        <4>2. Follows(n, g) BY <3>2, <3>4, <3>5, <4>1, NextFollows
        <4> QED BY <3>2, <3>7, <4>1, <4>2, NotOver, StackNow DEF Arrives
      <3> HIDE DEF g
      <3>9. ASSUME NEW mid, Step(Now[g], mid, Made[g])
            PROVE /\ Made[g] = <<>>
                  /\ \/ \E x : out = [ret |-> x] /\ Succeeds(mid, x, Stack(n))
                     \/ \E err : out = [thrown |-> err] /\ IsNext(mid, Die(err), Stack(n))
        BY <3>7, <3>8, <3>9, FiberSucceedHears
      <3>10. g \in Nat BY <3>2 DEF g
      <3>11. ASSUME NEW x, out = [ret |-> x] PROVE ThenIs(n, x)
        <4>1. \A mid : Step(Now[g], mid, Made[g]) => Made[g] = <<>> /\ Succeeds(mid, x, Stack(n)) BY <3>9, <3>11, OutcomesApart
        <4> QED BY <3>8, <3>10, <4>1, IsWhat
      <3>12. ASSUME NEW err, out = [thrown |-> err] PROVE \E l : RunsAs(n, l, Die(err))
        <4>1. \A mid : Step(Now[g], mid, Made[g]) => Made[g] = <<>> /\ IsNext(mid, Die(err), Stack(n))
          <5>1. \A u, v : [thrown |-> u] = [thrown |-> v] => u = v
            <6>1. \A u : [thrown |-> u].thrown = u OBVIOUS
            <6> QED BY <6>1
          <5> QED BY <3>9, <3>12, <5>1, OutcomesApart
        <4>2. g <= g /\ NoCalls(g, g) BY <3>10 DEF NoCalls
        <4> QED BY <3>8, <3>10, <4>1, <4>2, RunsNext DEF ThenRunsAs
      <3>13. \A x : out = [ret |-> x] => ThenIs(n, x) BY <3>11
      <3>14. \A err : out = [thrown |-> err] => \E l : RunsAs(n, l, Die(err)) BY <3>12
      <3>15. EndsLike(n, out) BY <3>13, <3>14 DEF EndsLike
      <3> QED BY <3>15
    <2> QED BY <2>3, <2>5 DEF WithFiberSucceedDoes
  <1> QED BY <1>1, GetsItsTurn DEF WithFiberSucceedDoes

\* Queue.take: when the queue has nothing yet, it waits, with an effect of the queue, and
\* takes again. When it has a message or is over, that exit is evaluated at once.
TakeOneDoes(n, queue) ==
  \/ CutShort(n)
  \/ \E waits, j : RunsAs(n, j, andThen(waits, takeOne(queue)))
  \/ \E exit1, j : exit1 # Undefined /\ Follows(n, j) /\ Evaluating(Now[j], exit1)
TakeName == "effect/Queue#take.[core.evaluate]"
LEMMA TakeOneIs == \A q, p : Get(takeOne(q), EvaluateKey) = Fn(TakeName) /\ (takeOne(q) = takeOne(p) => q = p)
  <1>1. \A q : Get(takeOne(q), EvaluateKey) = Fn(TakeName) /\ Get(takeOne(q), ArgsKey) = q
    BY DEF takeOne, Get, EvaluateKey, ArgsKey, TakeName
  <1> QED BY <1>1
LEMMA TakeOneSteps ==
  ASSUME NEW q, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Evaluating(s, takeOne(q)), Step(s, t, e)
  PROVE  /\ e = <<>> /\ HasStack(t, st)
         /\ \/ \E waits : IsNext(t, andThen(waits, takeOne(q)), st)
            \/ \E exit1 : exit1 # Undefined /\ Evaluating(t, exit1)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(TakeName) /\ Get(s.top, "self") = takeOne(q) /\ LoopWaits(s.below)
    BY TakeOneIs DEF Evaluating, Get
  <1>2. PICK b, w : TakesOne(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_Queue_take_core_evaluate DEF Fn, TakeName
  <1>3. w = s.view /\ e = <<>> BY <1>2 DEF TakesOne, Quiet
  <1>4. CASE \E waits, q1 : takeOne(q) = takeOne(q1) /\ Hands(b, andThen(waits, takeOne(q1)))
    <2>1. PICK waits : Hands(b, andThen(waits, takeOne(q))) BY <1>4, TakeOneIs
    <2>2. andThen(waits, takeOne(q)) # Yield
      <3>1. "payload" \in DOMAIN andThen(waits, takeOne(q)) BY DEF andThen
      <3> QED BY <3>1, FiberYieldNoFields
    <2>3. IsNext(t, andThen(waits, takeOne(q)), st) BY <1>1, <1>2, <1>3, <2>1, <2>2, HandsAndRuns
    <2> QED BY <1>3, <2>3 DEF IsNext
  <1>5. CASE \E exit1 : exit1 # Undefined /\ Becomes(b, Get(exit1, EvaluateKey), exit1, <<Fiber>>)
    <2>1. PICK exit1 : exit1 # Undefined /\ Becomes(b, Get(exit1, EvaluateKey), exit1, <<Fiber>>) BY <1>5
    <2>2. b = <<[k |-> "enter", fn |-> Get(exit1, EvaluateKey), self |-> exit1, args |-> <<Fiber>>]>> BY <2>1 DEF Becomes
    <2>3. t.view = w /\ t.top = [k |-> "enter", fn |-> Get(exit1, EvaluateKey), self |-> exit1, args |-> <<Fiber>>] /\ t.below = s.below
      BY <1>2, <2>2, LeavesOne DEF Top1
    <2> QED BY <1>1, <1>3, <2>1, <2>3 DEF Evaluating, HasStack
  <1> QED BY <1>1, <1>2, <1>4, <1>5 DEF TakesOne
THEOREM TakeOneContract == ASSUME NEW n, NEW q, Begins(n, takeOne(q)) PROVE TakeOneDoes(n, q)
  <1>1. ASSUME NEW j, Follows(n, j), IsEvaluated(j, takeOne(q)) PROVE TakeOneDoes(n, q)
    <2>1. /\ j \in Nat /\ HasStack(Now[j], Stack(n)) /\ Evaluating(Now[j], takeOne(q)) /\ ~CallOver(Now[j]) /\ ~Arrives(Now[j])
      BY <1>1, EvaluatedAt
    <2>2. ASSUME NEW mid, Step(Now[j], mid, Made[j])
          PROVE /\ Made[j] = <<>> /\ HasStack(mid, Stack(n))
                /\ \/ \E waits : IsNext(mid, andThen(waits, takeOne(q)), Stack(n))
                   \/ \E exit1 : exit1 # Undefined /\ Evaluating(mid, exit1)
      BY <2>1, <2>2, TakeOneSteps
    <2>3. Step(Now[j], Now[j + 1], Made[j]) /\ j + 1 \in Nat BY <2>1, <2>2, AloneStep
    <2>4. Follows(n, j + 1) BY <1>1, <2>1, <2>2, <2>3, NextFollows DEF HasStack, Stack
    <2>5. CASE \E waits : IsNext(Now[j + 1], andThen(waits, takeOne(q)), Stack(n))
      BY <2>3, <2>4, <2>5 DEF IsNext, RunsAs, Begins, Stage, TakeOneDoes
    <2>6. CASE \E exit1 : exit1 # Undefined /\ Evaluating(Now[j + 1], exit1) BY <2>4, <2>6 DEF TakeOneDoes
    <2> QED BY <2>2, <2>3, <2>5, <2>6
  <1> QED BY <1>1, GetsItsTurn DEF TakeOneDoes
====
