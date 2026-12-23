---- MODULE Finalizers ----
\* The contracts of onExit and callback: what happens when something ends, also when the
\* fiber was interrupted.
EXTENDS Effects

LEMMA OnExitShape == \A x, f, i :
  /\ Get(onExit(x, f, i), EvaluateKey) = Fn("effect/internal/effect#OnExitImpl.fn1.Proto.[evaluate]")
  /\ Get(onExit(x, f, i), ContAllKey) = Fn("effect/internal/effect#OnExitImpl.fn1.Proto.[contAll]")
  /\ Get(onExit(x, f, i), ContAKey) = Fn("effect/internal/effect#OnExitImpl.fn1.Proto.[contA]")
  /\ Get(onExit(x, f, i), ContEKey) = Fn("effect/internal/effect#OnExitImpl.fn1.Proto.[contE]")
  BY DEF onExit, Get, EvaluateKey, ContAllKey, ContAKey, ContEKey
LEMMA OnExitKeeps == \A x, f, i, x1, f1, i1 : onExit(x, f, i) = onExit(x1, f1, i1) => x1 = x /\ f1 = f /\ i1 = i
  <1>1. \A x, f, i : /\ Get(onExit(x, f, i), "effect") = x /\ Get(onExit(x, f, i), "onExit") = f
                     /\ Get(onExit(x, f, i), "interruptible") = i
    BY DEF onExit, Get
  <1> QED BY <1>1
LEMMA AndThenIsEffect == \A x, y : andThen(x, y) # Yield
  <1>1. \A x, y : "payload" \in DOMAIN andThen(x, y) BY DEF andThen
  <1> QED BY <1>1, FiberYieldNoFields
LEMMA SuccessNotYield == \A x : succeed(x) # Yield
  BY SuccessIsEffect, YieldIsNoEffect, NamesAreValues DEF Fn

LEMMA OnExitStarts ==
  ASSUME NEW x, NEW f, NEW i, NEW s, NEW t, NEW e, NEW st, Evaluating(s, onExit(x, f, i)), x # Yield, HasStack(s, st), Step(s, t, e)
  PROVE  e = <<>> /\ IsNext(t, x, st \o <<onExit(x, f, i)>>)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn("effect/internal/effect#OnExitImpl.fn1.Proto.[evaluate]")
        /\ Get(s.top, "self") = onExit(x, f, i) /\ LoopWaits(s.below)
    BY OnExitShape DEF Evaluating, Get
  <1>2. PICK b, w : OnExitRuns(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_OnExitImpl_fn1_Proto_evaluate DEF Fn
  <1>3. PICK x1, f1, i1 : onExit(x, f, i) = onExit(x1, f1, i1) /\ Hands(b, x1) /\ Pushes(s.view, w, onExit(x1, f1, i1)) /\ e = <<>>
    BY <1>1, <1>2 DEF OnExitRuns
  <1>4. x1 = x BY <1>3, OnExitKeeps
  <1> QED BY <1>1, <1>2, <1>3, <1>4, PushesAndRuns

\* A frame that, whatever outcome reaches it, first makes the fiber uninterruptible. A
\* region starts for that, unless the fiber already is, or i is TRUE.
Shields(frame, i) ==
  /\ frame # Undefined /\ Get(frame, ContAllKey) # Undefined
  /\ \A v, w, out : Ensures(v, frame, <<Fiber>>, w, out) =>
       /\ out = [ret |-> Undefined]
       /\ v.interruptible = TRUE /\ i # TRUE => Shielded(v, w)
       /\ v.interruptible = FALSE \/ i = TRUE => AsItWas(v, w)
LEMMA OnExitShielding == \A x, f, i : Shields(onExit(x, f, i), i)
  <1> SUFFICES ASSUME NEW x, NEW f, NEW i PROVE Shields(onExit(x, f, i), i) OBVIOUS
  <1>1. onExit(x, f, i) # Undefined
    <2>1. EvaluateKey \in DOMAIN onExit(x, f, i) BY DEF onExit, EvaluateKey
    <2> QED BY <2>1, NoFields
  <1>2. Get(onExit(x, f, i), ContAllKey) # Undefined BY OnExitShape, NamesAreValues DEF Fn
  <1>3. ASSUME NEW v, NEW w, NEW out, Ensures(v, onExit(x, f, i), <<Fiber>>, w, out)
        PROVE /\ out = [ret |-> Undefined]
              /\ v.interruptible = TRUE /\ i # TRUE => Shielded(v, w)
              /\ v.interruptible = FALSE \/ i = TRUE => AsItWas(v, w)
    <2>1. Ensured(OnExitShields, v, onExit(x, f, i), <<Fiber>>, w, out) BY <1>3, OnExitShape DEF Ensures
    <2>2. PICK x1, f1, i1 :
            /\ onExit(x, f, i) = onExit(x1, f1, i1) /\ out = [ret |-> Undefined]
            /\ v.interruptible = TRUE /\ i1 # TRUE => Shielded(v, w)
            /\ v.interruptible = FALSE \/ i1 = TRUE => AsItWas(v, w)
      BY <2>1 DEF Ensured, OnExitShields, Hands, Gives, Get
    <2>3. i1 = i BY <2>2, OnExitKeeps
    <2> QED BY <2>2, <2>3
  <1> QED BY <1>1, <1>2, <1>3 DEF Shields
\* The outcome reaches it. If the frame takes that kind, it answers. If not, the search
\* goes on below it, inside the region.
LEMMA ShieldTakes ==
  ASSUME NEW frame, NEW i, NEW s, NEW t, NEW e, NEW asked \in Outcomes2, NEW st, Shields(frame, i),
         Looking(s, asked), HasStack(s, st), st # <<>>, Last(st) = frame, Step(s, t, e), s.view.interruptible \in BOOLEAN
  PROVE  /\ e = <<>> /\ t.below = s.below
         /\ (Undisturbed(s) => Undisturbed(t)) /\ t.view.k__5f_interruptedCause = s.view.k__5f_interruptedCause
         /\ s.view.interruptible = TRUE /\ i # TRUE => HasStack(t, Front(st) \o <<restores(TRUE)>>) /\ t.view.interruptible = FALSE
         /\ s.view.interruptible = FALSE \/ i = TRUE => HasStack(t, Front(st)) /\ t.view.interruptible = s.view.interruptible
         /\ Get(frame, KeyOf(asked)) # Undefined => t.top = [k |-> "done", out |-> [ret |-> frame]]
         /\ Get(frame, KeyOf(asked)) = Undefined => Looking(t, asked)
  <1> DEFINE v1 == [s.view EXCEPT !.stack = Front(st)]
  <1>1. PICK b, w : /\ GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
                    /\ Asked(s.top) = asked /\ Key(s.top) = KeyOf(asked) BY SearchStep
  <1>2. Top(s.view) = frame /\ s.view.stack = st BY DEF HasStack, Top
  <1>4. ASSUME NEW out, Taken(s.view, w, out)
        PROVE /\ out = [ret |-> Undefined] /\ DOMAIN w = DOMAIN s.view
              /\ w.k__5f_interruptedCause = s.view.k__5f_interruptedCause /\ w.k__5f_deferredInterrupt = s.view.k__5f_deferredInterrupt
              /\ s.view.interruptible = TRUE /\ i # TRUE => w.stack = Front(st) \o <<restores(TRUE)>> /\ w.interruptible = FALSE
              /\ s.view.interruptible = FALSE \/ i = TRUE => w.stack = Front(st) /\ w.interruptible = s.view.interruptible
    <2>1. Ensures(v1, frame, <<Fiber>>, w, out) BY <1>2, <1>4 DEF Taken, Shields
    <2>3. /\ out = [ret |-> Undefined]
          /\ v1.interruptible = TRUE /\ i # TRUE => Shielded(v1, w)
          /\ v1.interruptible = FALSE \/ i = TRUE => AsItWas(v1, w)
      BY <2>1 DEF Shields
    <2>5. /\ v1.stack = Front(st) /\ v1.k__5f_interruptedCause = s.view.k__5f_interruptedCause /\ v1.k__5f_deferredInterrupt = s.view.k__5f_deferredInterrupt
          /\ v1.interruptible = s.view.interruptible /\ DOMAIN v1 = DOMAIN s.view
          /\ {"stack", "interruptible", "k__5f_interruptedCause", "k__5f_deferredInterrupt"} \subseteq DOMAIN v1
      BY DEF HasStack, IsFiber
    <2>6. ASSUME RestKept(v1, w)
          PROVE /\ DOMAIN w = DOMAIN s.view /\ w.k__5f_interruptedCause = s.view.k__5f_interruptedCause
                /\ w.k__5f_deferredInterrupt = s.view.k__5f_deferredInterrupt
      BY <2>5, <2>6 DEF RestKept, Sets
    <2> HIDE DEF v1
    <2>7. CASE v1.interruptible = TRUE /\ i # TRUE
      <3>1. Shielded(v1, w) BY <2>3, <2>7
      <3>2. RestKept(v1, w) /\ w.stack = Front(st) \o <<restores(TRUE)>> /\ w.interruptible = FALSE BY <2>5, <3>1 DEF Shielded, Sets
      <3> QED BY <2>3, <2>5, <2>6, <2>7, <3>2
    <2>8. CASE v1.interruptible = FALSE \/ i = TRUE
      <3>1. AsItWas(v1, w) BY <2>3, <2>8
      <3>2. RestKept(v1, w) /\ w.stack = Front(st) /\ w.interruptible = v1.interruptible BY <2>5, <3>1 DEF AsItWas, Sets
      <3> QED BY <2>3, <2>5, <2>6, <2>8, <3>2
    <2>9. v1.interruptible \in BOOLEAN BY <2>5
    <2> QED BY <2>7, <2>8, <2>9
  <1>5. (\A c : Taken(s.view, w, [ret |-> c]) => c = Undefined) /\ \A err : ~Taken(s.view, w, [thrown |-> err]) BY <1>4
  <1>9. e = <<>> BY <1>1, <1>5 DEF GetContStep, Looking
  <1>6. ASSUME Taken(s.view, w, [ret |-> Undefined]), t.view = w, t.below = s.below
        PROVE /\ t.below = s.below /\ (Undisturbed(s) => Undisturbed(t)) /\ t.view.k__5f_interruptedCause = s.view.k__5f_interruptedCause
              /\ s.view.interruptible = TRUE /\ i # TRUE => HasStack(t, Front(st) \o <<restores(TRUE)>>) /\ t.view.interruptible = FALSE
              /\ s.view.interruptible = FALSE \/ i = TRUE => HasStack(t, Front(st)) /\ t.view.interruptible = s.view.interruptible
    <2>1. \A new : w.stack = new => HasStack(t, new) BY <1>4, <1>6 DEF HasStack, IsFiber
    <2> QED BY <1>4, <1>6, <2>1 DEF Undisturbed
  <1>7. CASE Get(frame, KeyOf(asked)) # Undefined
    <2>1. ~Passes(KeyOf(asked), s.view, w) BY <1>2, <1>7 DEF Passes
    <2>2. Gives(b, Outcome(b)) /\ Ends(KeyOf(asked), s.view, w, Outcome(b)) BY <1>1, <2>1 DEF GetContStep, GoesOn, Finishes, Looking
    <2>3. Taken(s.view, w, [ret |-> Undefined]) /\ Outcome(b) = [ret |-> frame] BY <1>2, <1>5, <2>2 DEF Ends
    <2>4. t.view = w /\ t.below = s.below /\ t.top = [k |-> "done", out |-> [ret |-> frame]] BY <1>1, <2>2, <2>3, LeavesOne DEF Gives, Top1
    <2> QED BY <1>6, <1>7, <1>9, <2>3, <2>4
  <1>8. CASE Get(frame, KeyOf(asked)) = Undefined
    <2>1. \A out : ~Ends(KeyOf(asked), s.view, w, out) BY <1>2, <1>5, <1>8 DEF Ends
    <2>2. Passes(KeyOf(asked), s.view, w) /\ Searches(b, asked) BY <1>1, <2>1 DEF GetContStep, Looking, GoesOn, Finishes
    <2>3. Taken(s.view, w, [ret |-> Undefined]) BY <2>2 DEF Passes
    <2>4. \E z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = SearchName /\ Get(z, "saved") = <<asked>> BY <2>2 DEF Searches, Get
    <2>5. t.view = w /\ t.below = s.below /\ Looking(t, asked) BY <1>1, <2>4, LeavesOne DEF Top1, Looking
    <2> QED BY <1>6, <1>8, <1>9, <2>3, <2>5
  <1> QED BY <1>7, <1>8

LEMMA OnExitSucceeded ==
  ASSUME NEW x, NEW f, NEW i, NEW v, NEW s, NEW t, NEW e, NEW st, GivenSuccess(s, onExit(x, f, i), v), HasStack(s, st), Step(s, t, e)
  PROVE  t.view.interruptible = s.view.interruptible /\
         \/ e = <<Call(f, <<succeed(v)>>, [ret |-> Undefined])>> /\ IsNext(t, succeed(v), st)
         \/ \E y : /\ e = <<Call(f, <<succeed(v)>>, [ret |-> y])>> /\ y # Undefined
                  /\ IsNext(t, andThen(y, succeed(v)), st)
         \/ \E err : /\ e = <<Call(f, <<succeed(v)>>, [thrown |-> err])>>
                    /\ IsNext(t, andThen(Die(err), succeed(v)), st)
  <1>1. PICK b, w : OnExitSuccess(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY OnExitShape, CallWorks, Does_effect_OnExitImpl_fn1_Proto_contA DEF GivenSuccess, Fn
  <1>2. PICK x1, f1, i1 :
          /\ onExit(x, f, i) = onExit(x1, f1, i1) /\ w = s.view
          /\ \/ e = <<Call(f1, <<succeed(v)>>, [ret |-> Undefined])>> /\ Hands(b, succeed(v))
             \/ \E y : e = <<Call(f1, <<succeed(v)>>, [ret |-> y])>> /\ y # Undefined /\ Hands(b, andThen(y, succeed(v)))
             \/ \E err : e = <<Call(f1, <<succeed(v)>>, [thrown |-> err])>> /\ Hands(b, andThen(Die(err), succeed(v)))
    BY <1>1 DEF OnExitSuccess, GivenSuccess
  <1>3. f1 = f BY <1>2, OnExitKeeps
  <1>r. t.view = w BY <1>1 DEF Leaves, Running
  <1> QED BY <1>1, <1>2, <1>3, <1>r, HandsAndRuns, AndThenIsEffect, SuccessNotYield DEF GivenSuccess

\* The finalizer y runs, and then the failure with c goes on. If y fails too, catchCause
\* calls BothFail with its cause, and FinalizerFailed says that it fails with both.
Finalizing(y, c) == andThen(catchCause(y, BothFail(FailCause(c))), FailCause(c))
CallsAfterFailure(f, c, t, e, st) ==
  \/ e = <<Call(f, <<FailCause(c)>>, [ret |-> Undefined])>> /\ IsNext(t, FailCause(c), st)
  \/ \E y : e = <<Call(f, <<FailCause(c)>>, [ret |-> y])>> /\ y # Undefined /\ IsNext(t, Finalizing(y, c), st)
  \/ \E err : e = <<Call(f, <<FailCause(c)>>, [thrown |-> err])>> /\ IsNext(t, Finalizing(Die(err), c), st)
LEMMA OnExitFailed ==
  ASSUME NEW x, NEW f, NEW i, NEW c, NEW s, NEW t, NEW e, NEW st, GivenFailure(s, onExit(x, f, i), c), HasStack(s, st), Step(s, t, e)
  PROVE  t.view.interruptible = s.view.interruptible /\ CallsAfterFailure(f, c, t, e, st)
  <1>1. PICK b, w : OnExitFailure(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY OnExitShape, CallWorks, Does_effect_OnExitImpl_fn1_Proto_contE DEF GivenFailure, Fn
  <1>2. PICK x1, f1, i1 :
          /\ onExit(x, f, i) = onExit(x1, f1, i1) /\ w = s.view
          /\ \/ e = <<Call(f1, <<FailCause(c)>>, [ret |-> Undefined])>> /\ Hands(b, FailCause(c))
             \/ \E y : e = <<Call(f1, <<FailCause(c)>>, [ret |-> y])>> /\ y # Undefined /\ Hands(b, Finalizing(y, c))
             \/ \E err : e = <<Call(f1, <<FailCause(c)>>, [thrown |-> err])>> /\ Hands(b, Finalizing(Die(err), c))
    BY <1>1 DEF OnExitFailure, GivenFailure, Finalizing
  <1>3. f1 = f BY <1>2, OnExitKeeps
  <1>4. \A y : Finalizing(y, c) # Yield BY AndThenIsEffect DEF Finalizing
  <1>r. t.view = w BY <1>1 DEF Leaves, Running
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>r, HandsAndRuns, FailureIsEffect DEF GivenFailure, CallsAfterFailure
\* The function catchCause calls when the finalizer fails with second fails with both.
THEOREM FinalizerFailed ==
  ASSUME NEW v, NEW e, NEW i \in DOMAIN e, NEW c, NEW second, NEW out, Answers(v, e),
         e[i] = Call(BothFail(FailCause(c)), <<second>>, out)
  PROVE  out = [ret |-> FailCause(DefectsFirst(BothCauses(c, second)))]
  <1> DEFINE a == [k |-> "enter", fn |-> BothFail(FailCause(c)), self |-> Undefined, args |-> <<second>>]
  <1>1. Owner(a) = "effect/internal/effect#combineFinalizerCause.fn1" /\ Get(a, "fn") = BothFail(FailCause(c)) /\ Given(a) = second
    BY OwnerOf DEF BothFail, Get, Given, Arg
  <1>2. e[i].fn = BothFail(FailCause(c)) /\ e[i].args = <<second>> /\ e[i].out = out BY DEF Call
  <1>3. PICK b, w : Does(a, v, b, w, <<>>) /\ b = <<[k |-> "done", out |-> out]>> BY <1>1, <1>2 DEF Answers, Computes
  <1> HIDE DEF a
  <1>4. BothFailed(a, v, b, w, <<>>) BY <1>1, <1>3, Does_effect_combineFinalizerCause_fn1
  <1>5. PICK first : BothFail(FailCause(c)) = BothFail(FailCause(first)) /\ Hands(b, FailCause(DefectsFirst(BothCauses(first, second))))
    BY <1>1, <1>4 DEF BothFailed
  <1>6. first = c BY <1>5, ClosureKeeps, FailureKeeps DEF BothFail
  <1> QED BY <1>3, <1>5, <1>6 DEF Hands, Gives


\* What runs last, from j on, in place of what started at n: the finalizer, and then the
\* exit. It cannot be interrupted, unless onExit was told that it may.
RunsLast(n, j, i) == GuardedAs(n, j) \/ (i = TRUE /\ Follows(n, j))
\* f was called with the exit p, once, and gave out. If that is nothing, p is the outcome.
\* If it is an effect, the finalizer, that runs and then p is the outcome. If f threw, the
\* same with a finalizer that fails. after(y) says how p follows the finalizer y.
Finalizer(out, y) == (out = [ret |-> y] /\ y # Undefined) \/ \E err : out = [thrown |-> err] /\ y = Die(err)
Finalized(n, m, f, i, p, j, out) == CalledOnce(m, f, <<p>>, out, j) /\ RunsLast(n, j, i) /\ (out = [ret |-> Undefined] => Begins(j, p))
\* onExit(x, f, i): x runs. Whatever its exit is, f is called with it, once, also when the
\* fiber was interrupted; only when i is TRUE an interrupt may keep it from that. The
\* finalizer f gives runs, and then the exit of x is the outcome.
OnExitDoes(n, x, f, i) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => \E j, out :
            Finalized(n, m, f, i, succeed(v), j, out) /\ \A y : Finalizer(out, y) => Begins(j, andThen(y, succeed(v)))
       /\ \A m, c : EndsWith(k, m, FailCause(c)) =>
            \/ \E d, j, out : /\ EndsWith(k, m, FailCause(d)) /\ Finalized(n, m, f, i, FailCause(d), j, out)
                              /\ \A y : Finalizer(out, y) => Begins(j, Finalizing(y, d))
            \/ i = TRUE /\ SkipsHandler(n, m)
IsLast(n, a, i) ==
  \/ Now[a].view.interruptible = FALSE /\ (Follows(n, a) \/ Inside(n, a, restores(TRUE)))
  \/ i = TRUE /\ Follows(n, a)
\* It is off the stack, and the rest goes on from there, maybe in a region.
LEMMA ShieldStarts ==
  ASSUME NEW n, NEW k, NEW frame, NEW i, NEW m, NEW p, NEW asked \in Outcomes2, Shields(frame, i), Inside(n, k, frame), EndsWith(k, m, p),
         Get(Now[m].top, "saved") = <<asked>>
  PROVE  /\ m \in Nat /\ m + 1 \in Nat /\ NoCalls(m, m + 1) /\ Now[m + 1].below = Now[m].below
         /\ Undisturbed(Now[m + 1]) /\ Cause(m + 1) = Cause(m) /\ IsLast(n, m + 1, i)
         /\ i = TRUE /\ Now[m + 1].view.interruptible # FALSE => Follows(n, m + 1) /\ Now[m + 1].view.interruptible = Now[m].view.interruptible
         /\ Get(frame, KeyOf(asked)) # Undefined => Now[m + 1].top = [k |-> "done", out |-> [ret |-> frame]]
         /\ Get(frame, KeyOf(asked)) = Undefined => Looking(Now[m + 1], asked)
  <1>1. Inside(n, m, frame) /\ Arrives(Now[m]) BY InsideStays DEF EndsWith
  <1>2. /\ m \in Nat /\ HasStack(Now[m], Stack(m)) /\ Stack(m) # <<>> /\ Last(Stack(m)) = frame /\ Front(Stack(m)) = Stack(n)
    BY <1>1, InsideTop
  <1>3. Looking(Now[m], asked) /\ ~CallOver(Now[m]) /\ Undisturbed(Now[m]) BY <1>1, <1>2, NoneArrive, ArrivesQuiet DEF Looking, Arrives, Owner
  <1>4. Now[m].view.interruptible \in BOOLEAN BY <1>2, Always DEF Typed
  <1>5. ASSUME NEW mid, Step(Now[m], mid, Made[m])
        PROVE /\ Made[m] = <<>> /\ mid.below = Now[m].below /\ Undisturbed(mid) /\ mid.view.k__5f_interruptedCause = Cause(m)
              /\ Get(frame, KeyOf(asked)) # Undefined => mid.top = [k |-> "done", out |-> [ret |-> frame]]
              /\ Get(frame, KeyOf(asked)) = Undefined => Looking(mid, asked)
              /\ Now[m].view.interruptible = TRUE /\ i # TRUE => HasStack(mid, Stack(n) \o <<restores(TRUE)>>) /\ mid.view.interruptible = FALSE
              /\ Now[m].view.interruptible = FALSE \/ i = TRUE => HasStack(mid, Stack(n)) /\ mid.view.interruptible = Now[m].view.interruptible
    BY <1>2, <1>3, <1>4, <1>5, ShieldTakes DEF Cause
  <1>6. Step(Now[m], Now[m + 1], Made[m]) /\ Made[m] = <<>> BY <1>2, <1>3, <1>5, AloneStep
  <1>7. Cause(m + 1) = Cause(m) BY <1>5, <1>6 DEF Cause
  <1>9. CASE Now[m].view.interruptible = TRUE /\ i # TRUE
    <2>1. Stack(m + 1) = Stack(n) \o <<restores(TRUE)>> /\ Now[m + 1].view.interruptible = FALSE BY <1>5, <1>6, <1>9 DEF HasStack, Stack
    <2>2. Inside(n, m + 1, restores(TRUE))
      <3>1. n \in Nat /\ n < m /\ IsList(Stack(n)) /\ \A j \in n..m : ~Comes(n, j) BY <1>1, Always DEF Inside, Good
      <3>2. Stack(m + 1) # Stack(n) BY <2>1, <3>1, NotOneMore, GrowsSame
      <3>3. \A j \in n..(m + 1) : j \in n..m \/ j = m + 1 BY <1>2, <3>1
      <3> QED BY <1>2, <2>1, <3>1, <3>2, <3>3 DEF Inside, Comes
    <2>3. IsLast(n, m + 1, i) BY <2>1, <2>2 DEF IsLast
    <2> QED BY <1>2, <1>5, <1>6, <1>7, <2>1, <2>3, NoCallsOne
  <1>10. CASE Now[m].view.interruptible = FALSE \/ i = TRUE
    <2>1. Stack(m + 1) = Stack(n) /\ Now[m + 1].view.interruptible = Now[m].view.interruptible BY <1>5, <1>6, <1>10 DEF HasStack, Stack
    <2>2. Follows(n, m + 1) BY <1>1, <2>1, OffStack
    <2>3. IsLast(n, m + 1, i) BY <1>10, <2>1, <2>2 DEF IsLast
    <2> QED BY <1>2, <1>5, <1>6, <1>7, <2>1, <2>2, <2>3, NoCallsOne
  <1> QED BY <1>4, <1>9, <1>10
LEMMA OnExitAnswers ==
  ASSUME NEW n, NEW k, NEW x, NEW f, NEW i, NEW m, NEW p, NEW asked \in Outcomes2, Inside(n, k, onExit(x, f, i)), EndsWith(k, m, p),
         Get(Now[m].top, "saved") = <<asked>>
  PROVE  /\ m \in Nat /\ m + 1 \in Nat /\ NoCalls(m, m + 1)
         /\ Now[m + 1].top = [k |-> "done", out |-> [ret |-> onExit(x, f, i)]] /\ Now[m + 1].below = Now[m].below
         /\ Undisturbed(Now[m + 1]) /\ Cause(m + 1) = Cause(m) /\ IsLast(n, m + 1, i)
         /\ i = TRUE /\ Now[m + 1].view.interruptible # FALSE => Follows(n, m + 1) /\ Now[m + 1].view.interruptible = Now[m].view.interruptible
  <1>1. Get(onExit(x, f, i), KeyOf(asked)) # Undefined BY OnExitShape, NamesAreValues DEF KeyOf, Fn
  <1>2. PICK frame : frame = onExit(x, f, i) OBVIOUS
  <1>3. Shields(frame, i) /\ Inside(n, k, frame) /\ Get(frame, KeyOf(asked)) # Undefined BY <1>1, <1>2, OnExitShielding
  <1> QED BY <1>2, <1>3, ShieldStarts
\* The step that calls f, at g.
LEMMA CallsFinalizer ==
  ASSUME NEW n, NEW m \in Nat, NEW a \in Nat, NEW g \in Nat, NEW f, NEW i, NEW p, m < g, NoCalls(m, g), ~CallOver(Now[g]), ~Arrives(Now[g]), Follows(a, g),
         Now[g].view.interruptible = Now[a].view.interruptible,
         IsLast(n, a, i),
         NEW mid, Step(Now[g], mid, Made[g]), Now[g + 1] = mid \/ (Made[g] # <<>> /\ Touched(mid, Now[g + 1])),
         mid.view.interruptible = Now[g].view.interruptible, NEW out, Made[g] = <<Call(f, <<p>>, out)>>, NEW y, IsNext(mid, y, Stack(g))
  PROVE  CalledOnce(m, f, <<p>>, out, g + 1) /\ RunsLast(n, g + 1, i) /\ Begins(g + 1, y)
  <1>1. IsNext(Now[g + 1], y, Stack(g)) /\ g + 1 \in Nat BY NextTouched
  <1>2. Begins(g + 1, y) /\ Stack(g + 1) = Stack(g) BY <1>1 DEF IsNext, HasStack, Begins, Stage, Stack
  <1>3. Follows(a, g + 1) BY <1>2, FollowsOne, FollowsOn
  <1>4. Now[g + 1].view.interruptible = Now[a].view.interruptible BY DEF Touched
  <1>5. ASSUME Now[a].view.interruptible = FALSE, Follows(n, a) PROVE RunsLast(n, g + 1, i) BY <1>3, <1>4, <1>5, FollowsOn DEF RunsLast, GuardedAs
  <1>6. ASSUME Now[a].view.interruptible = FALSE, Inside(n, a, restores(TRUE)) PROVE RunsLast(n, g + 1, i)
    BY <1>3, <1>4, <1>6, InsideStays, GuardedPart DEF RunsLast
  <1>7. ASSUME i = TRUE, Follows(n, a) PROVE RunsLast(n, g + 1, i) BY <1>3, <1>7, FollowsOn DEF RunsLast
  <1>8. CalledOnce(m, f, <<p>>, out, g + 1) BY DEF CalledOnce, CalledJust
  <1> QED BY <1>2, <1>5, <1>6, <1>7, <1>8 DEF IsLast
LEMMA FinalizesFailure ==
  ASSUME NEW n, NEW x, NEW f, NEW i, NEW d, NEW m \in Nat, NEW a \in Nat, NEW g \in Nat, m < g, NoCalls(m, g), Follows(a, g),
         Now[g].view.interruptible = Now[a].view.interruptible, GivenFailure(Now[g], onExit(x, f, i), d), IsLast(n, a, i)
  PROVE  \E j, out : Finalized(n, m, f, i, FailCause(d), j, out) /\ \A y : Finalizer(out, y) => Begins(j, Finalizing(y, d))
  <1>1. ~CallOver(Now[g]) /\ ~Arrives(Now[g]) /\ HasStack(Now[g], Stack(g)) BY GivenAt, StackNow
  <1>2. PICK mid : Step(Now[g], mid, Made[g]) /\ (Now[g + 1] = mid \/ (Made[g] # <<>> /\ Touched(mid, Now[g + 1]))) BY <1>1, MovesOn
  <1>3. /\ mid.view.interruptible = Now[g].view.interruptible
        /\ CallsAfterFailure(f, d, mid, Made[g], Stack(g))
    BY <1>1, <1>2, OnExitFailed
  <1>4. ASSUME NEW out, NEW y, Made[g] = <<Call(f, <<FailCause(d)>>, out)>>, IsNext(mid, y, Stack(g))
        PROVE CalledOnce(m, f, <<FailCause(d)>>, out, g + 1) /\ RunsLast(n, g + 1, i) /\ Begins(g + 1, y)
    BY <1>1, <1>2, <1>3, <1>4, CallsFinalizer
  <1> QED BY <1>3, <1>4, OutcomesApart DEF Finalized, Finalizer, CallsAfterFailure
THEOREM OnExitContract == ASSUME NEW n, NEW x, NEW f, NEW i, x # Yield, Begins(n, onExit(x, f, i)) PROVE OnExitDoes(n, x, f, i)
  <1> DEFINE frame == onExit(x, f, i)
  <1>0. RunsInside(frame, x)
    <2>1. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Evaluating(s, frame), Step(s, t, e) PROVE IsNext(t, x, st \o <<frame>>)
      BY <2>1, OnExitStarts
    <2> QED BY <2>1 DEF RunsInside
  <1>1. frame # Undefined
    <2>1. EvaluateKey \in DOMAIN frame BY DEF onExit, EvaluateKey
    <2> QED BY <2>1, NoFields
  <1>2. ASSUME NEW k, Begins(k, x), Inside(n, k, frame), NEW m, NEW v, EndsWith(k, m, succeed(v))
        PROVE \E j, out : Finalized(n, m, f, i, succeed(v), j, out) /\ \A y : Finalizer(out, y) => Begins(j, andThen(y, succeed(v)))
    <2>1. AskValue \in Outcomes2 /\ Get(Now[m].top, "saved") = <<AskValue>> /\ Searching(Now[m], AskValue, Givers, v)
      BY <1>2, SuccessAsked, OneOutcome DEF EndsWith, Outcomes2
    <2> DEFINE a == m + 1
    <2>2. /\ m \in Nat /\ a \in Nat /\ NoCalls(m, a) /\ Now[a].top = [k |-> "done", out |-> [ret |-> frame]] /\ Now[a].below = Now[m].below
          /\ IsLast(n, a, i)
      BY <1>2, <2>1, OnExitAnswers
    <2>3. Found1(Now[a], Givers, v, frame, Stack(a), 2) BY <2>1, <2>2, StackNow DEF Found1, Answer, Searching, Waiting
    <2> HIDE DEF a
    <2>4. PICK g \in Nat : /\ Follows(a, g) /\ a < g /\ NoCalls(a, g) /\ GivenSuccess(Now[g], frame, v) /\ HasStack(Now[g], Stack(a))
                           /\ Now[g].view.interruptible = Now[a].view.interruptible
      <3> HIDE DEF frame
      <3> QED BY <1>1, <2>2, <2>3, AnsweredSuccess
    <2>5. ~CallOver(Now[g]) /\ ~Arrives(Now[g]) /\ m < g /\ NoCalls(m, g) /\ Stack(g) = Stack(a)
      BY <2>2, <2>4, GivenAt, NoCallsOn DEF Follows, a
    <2>6. PICK mid : Step(Now[g], mid, Made[g]) /\ (Now[g + 1] = mid \/ (Made[g] # <<>> /\ Touched(mid, Now[g + 1]))) BY <2>5, MovesOn
    <2>7. /\ mid.view.interruptible = Now[g].view.interruptible
          /\ \/ Made[g] = <<Call(f, <<succeed(v)>>, [ret |-> Undefined])>> /\ IsNext(mid, succeed(v), Stack(g))
             \/ \E y : /\ Made[g] = <<Call(f, <<succeed(v)>>, [ret |-> y])>> /\ y # Undefined
                      /\ IsNext(mid, andThen(y, succeed(v)), Stack(g))
             \/ \E err : /\ Made[g] = <<Call(f, <<succeed(v)>>, [thrown |-> err])>>
                        /\ IsNext(mid, andThen(Die(err), succeed(v)), Stack(g))
      BY <2>4, <2>5, <2>6, OnExitSucceeded
    <2>8. ASSUME NEW out, NEW y, Made[g] = <<Call(f, <<succeed(v)>>, out)>>, IsNext(mid, y, Stack(g))
          PROVE CalledOnce(m, f, <<succeed(v)>>, out, g + 1) /\ RunsLast(n, g + 1, i) /\ Begins(g + 1, y)
      BY <2>2, <2>4, <2>5, <2>6, <2>7, <2>8, CallsFinalizer
    <2> QED BY <2>7, <2>8, OutcomesApart DEF Finalized, Finalizer
  <1>3. ASSUME NEW k, Begins(k, x), Inside(n, k, frame), NEW m, NEW c, EndsWith(k, m, FailCause(c))
        PROVE \/ \E d, j, out : /\ EndsWith(k, m, FailCause(d)) /\ Finalized(n, m, f, i, FailCause(d), j, out)
                                /\ \A y : Finalizer(out, y) => Begins(j, Finalizing(y, d))
              \/ i = TRUE /\ SkipsHandler(n, m)
    <2>1. AskCause \in Outcomes2 /\ Get(Now[m].top, "saved") = <<AskCause>> BY <1>3, FailureAsked DEF EndsWith, Outcomes2
    <2>2. /\ Get(Now[m].below.top, "k") = "wait" /\ Get(Now[m].below.top, "of") = FailName /\ LoopWaits(Now[m].below.below)
          /\ (\E d : Get(Now[m].below.top, "saved") = <<d>>) \/ (\E d, ic : Get(Now[m].below.top, "saved") = <<d, ic>>)
      BY <1>3, FailureOf1 DEF EndsWith
    <2> DEFINE a == m + 1
    <2>3. /\ m \in Nat /\ a \in Nat /\ NoCalls(m, a) /\ Now[a].top = [k |-> "done", out |-> [ret |-> frame]] /\ Now[a].below = Now[m].below
          /\ Undisturbed(Now[a]) /\ IsLast(n, a, i)
          /\ i = TRUE /\ Now[a].view.interruptible # FALSE => Follows(n, a) /\ Now[a].view.interruptible = Now[m].view.interruptible
      BY <1>3, <2>1, OnExitAnswers
    <2> HIDE DEF a
    <2>4. \/ \E g, d : g \in Nat
               /\ Follows(a, g) /\ a < g /\ NoCalls(a, g) /\ HasCause(Now[m].below, d)
               /\ GivenFailure(Now[g], frame, d) /\ HasStack(Now[g], Stack(a)) /\ Now[g].view.interruptible = Now[a].view.interruptible
          \/ /\ ~Calm(Now[a]) \/ \E d, ic : Get(Now[m].below.top, "saved") = <<d, ic>>
             /\ Now[a].view.interruptible = TRUE /\ \E d : FailsWith(a, d)
      <3> HIDE DEF frame
      <3> QED BY <1>1, <2>2, <2>3, AnsweredFailure
    <2>5. ASSUME NEW g \in Nat, NEW d, Follows(a, g), a < g, NoCalls(a, g), HasCause(Now[m].below, d),
                 GivenFailure(Now[g], frame, d), HasStack(Now[g], Stack(a)), Now[g].view.interruptible = Now[a].view.interruptible
          PROVE \E j, out : /\ EndsWith(k, m, FailCause(d)) /\ Finalized(n, m, f, i, FailCause(d), j, out)
                            /\ \A y : Finalizer(out, y) => Begins(j, Finalizing(y, d))
      <3>1. EndsWith(k, m, FailCause(d)) BY <1>3, <2>5, CausesAt
      <3>2. m < g /\ NoCalls(m, g) BY <2>3, <2>5, NoCallsOn DEF a
      <3>3. IsLast(n, a, i) BY <2>3
      <3>4. \E j, out : Finalized(n, m, f, i, FailCause(d), j, out) /\ \A y : Finalizer(out, y) => Begins(j, Finalizing(y, d))
        <4>1. /\ m \in Nat /\ a \in Nat /\ Follows(a, g) /\ Now[g].view.interruptible = Now[a].view.interruptible
              /\ GivenFailure(Now[g], onExit(x, f, i), d)
          BY <2>3, <2>5
        <4> HIDE DEF a, frame
        <4> QED BY <3>2, <3>3, <4>1, FinalizesFailure
      <3> QED BY <3>1, <3>4
    <2>6. CASE /\ ~Calm(Now[a]) \/ \E d, ic : Get(Now[m].below.top, "saved") = <<d, ic>>
               /\ Now[a].view.interruptible = TRUE /\ \E d : FailsWith(a, d)
      <3>1. i = TRUE /\ Follows(n, a) /\ Now[a].view.interruptible = Now[m].view.interruptible BY <2>3, <2>6 DEF IsLast
      <3>2. \E d : FailsWith(n, d) BY <2>6, <3>1, EndsAfter DEF FailsWith
      <3>3. PassesOver(m)
        <4>1. Cause(a) = Cause(m) BY <1>3, <2>1, OnExitAnswers DEF a
        <4> QED BY <2>6, <3>1, <4>1 DEF PassesOver, Calm, Interrupted, Cause
      <3> QED BY <3>1, <3>2, <3>3 DEF SkipsHandler
    <2> QED BY <2>4, <2>5, <2>6
  <1>4. CASE ~CutShort(n)
    <2>0. Begins(n, frame) OBVIOUS
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, frame)
      <3> HIDE DEF frame
      <3> QED BY <1>0, <1>4, <2>0, FrameStarts
    <2> QED BY <1>2, <1>3, <2>1, InsidePart DEF OnExitDoes, RunsFor
  <1> QED BY <1>4 DEF OnExitDoes

\* cancelsWith(cancel) waits below a callback that stopped, for what the fiber goes on with.
\*   A success goes past it. A failure without interrupts does too. When the fiber was
\*   interrupted, cancel runs first, without being interrupted, and then the failure goes
\*   on; if cancel fails, neither cause is lost.
CancelsDoes(n, k, cancel) ==
  /\ \A m, v : EndsWith(k, m, succeed(v)) => (\E j : EndsWith(n, j, succeed(v))) \/ InterruptWins(n)
  /\ \A m, c : EndsWith(k, m, FailCause(c)) => \E d, j :
       /\ EndsWith(k, m, FailCause(d)) /\ m < j /\ NoCalls(m, j) /\ GuardedAs(n, j)
       /\ \/ HasInterrupts(d) = TRUE /\ Begins(j, Finalizing(cancel, d))
          \/ HasInterrupts(d) = FALSE /\ Begins(j, FailCause(d))
LEMMA CancelsIs == \A x, y :
  /\ Get(cancelsWith(x), ContAllKey) = Fn("effect/internal/effect#asyncFinalizer.[contAll]")
  /\ Get(cancelsWith(x), ContAKey) = Undefined /\ Get(cancelsWith(x), ContEKey) = Fn("effect/internal/effect#asyncFinalizer.[contE]")
  /\ cancelsWith(x) = cancelsWith(y) => x = y
  <1>1. \A x : /\ Get(cancelsWith(x), ContAllKey) = Fn("effect/internal/effect#asyncFinalizer.[contAll]")
               /\ Get(cancelsWith(x), ContAKey) = Undefined
               /\ Get(cancelsWith(x), ContEKey) = Fn("effect/internal/effect#asyncFinalizer.[contE]")
               /\ Get(cancelsWith(x), ArgsKey) = x
    BY DEF cancelsWith, Get, ContAllKey, ContAKey, ContEKey, ArgsKey
  <1> QED BY <1>1
LEMMA CancelsShielding == \A x : Shields(cancelsWith(x), FALSE)
  <1> SUFFICES ASSUME NEW x PROVE Shields(cancelsWith(x), FALSE) OBVIOUS
  <1>1. Get(cancelsWith(x), ContAllKey) # Undefined BY CancelsIs, NamesAreValues DEF Fn
  <1>2. cancelsWith(x) # Undefined
    <2>1. Get(Undefined, ContAllKey) = Undefined BY NoFields DEF Get
    <2> QED BY <1>1, <2>1
  <1>3. ASSUME NEW v, NEW w, NEW out, Ensures(v, cancelsWith(x), <<Fiber>>, w, out)
        PROVE /\ out = [ret |-> Undefined] /\ (v.interruptible = TRUE => Shielded(v, w)) /\ (v.interruptible = FALSE => AsItWas(v, w))
    <2>1. Ensured(CancelShields, v, cancelsWith(x), <<Fiber>>, w, out) BY <1>3, CancelsIs DEF Ensures
    <2> QED BY <2>1 DEF Ensured, CancelShields, Hands, Gives, Get
  <1> QED BY <1>1, <1>2, <1>3 DEF Shields
LEMMA CancelsSteps ==
  ASSUME NEW x, NEW c, NEW s, NEW t, NEW e, NEW st, GivenFailure(s, cancelsWith(x), c), HasStack(s, st), Step(s, t, e)
  PROVE  /\ e = <<>> /\ t.view.interruptible = s.view.interruptible
         /\ \/ HasInterrupts(c) = TRUE /\ IsNext(t, Finalizing(x, c), st)
            \/ HasInterrupts(c) = FALSE /\ IsNext(t, FailCause(c), st)
  <1>1. PICK b, w : Cancels(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY CancelsIs, CallWorks, Does_effect_asyncFinalizer_contE DEF GivenFailure, Fn
  <1>2. PICK x1 : /\ cancelsWith(x) = cancelsWith(x1) /\ w = s.view /\ e = <<>>
                  /\ \/ HasInterrupts(c) = TRUE /\ Hands(b, Finalizing(x1, c))
                     \/ HasInterrupts(c) = FALSE /\ Hands(b, FailCause(c))
    BY <1>1 DEF Cancels, GivenFailure, Quiet, Finalizing, BothFail
  <1>3. x1 = x BY <1>2, CancelsIs
  <1>4. t.view = w BY <1>1 DEF Leaves, Running
  <1>5. Finalizing(x, c) # Yield BY AndThenIsEffect DEF Finalizing
  <1>6. LoopWaits(s.below) BY DEF GivenFailure
  <1>7. \A y : Hands(b, y) /\ y # Yield => IsNext(t, y, st) BY <1>1, <1>2, <1>6, HandsAndRuns
  <1> QED BY <1>2, <1>3, <1>4, <1>5, <1>7, FailureIsEffect
THEOREM CancelsContract == ASSUME NEW n, NEW k, NEW cancel, Inside(n, k, cancelsWith(cancel)) PROVE CancelsDoes(n, k, cancel)
  <1> DEFINE frame == cancelsWith(cancel)
  <1>1. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE (\E j : EndsWith(n, j, succeed(v))) \/ InterruptWins(n)
    <2>1. AskValue \in Outcomes2 /\ Get(Now[m].top, "saved") = <<AskValue>> BY <1>1, SuccessAsked DEF EndsWith, Outcomes2
    <2>2. Get(frame, KeyOf(AskValue)) = Undefined BY CancelsIs, Keys
    <2> DEFINE a == m + 1
    <2>3. /\ m \in Nat /\ a \in Nat /\ Now[a].below = Now[m].below /\ IsLast(n, a, FALSE) /\ Looking(Now[a], AskValue)
      BY <1>1, <2>1, <2>2, CancelsShielding, ShieldStarts
    <2>4. Looking(Now[m], AskValue) /\ OutcomeOf(Now[m], succeed(v)) BY <1>1, <2>1 DEF EndsWith, Looking, Arrives, Owner
    <2>5. Arrives(Now[a]) BY <2>3 DEF Looking, Arrives, Owner
    <2>6. OutcomeOf(Now[a], succeed(v)) BY <2>3, <2>4, <2>5, SameOutcome
    <2> HIDE DEF a
    <2>7. EndsWith(a, a, succeed(v)) BY <2>3, <2>5, <2>6, FollowsItself DEF EndsWith
    <2>8. CASE Follows(n, a) BY <2>7, <2>8, EndsAfter
    <2>9. CASE Inside(n, a, restores(TRUE)) BY <2>7, <2>9, RestoresContract
    <2> QED BY <2>3, <2>8, <2>9 DEF IsLast
  <1>2. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c))
        PROVE \E d, j : /\ EndsWith(k, m, FailCause(d)) /\ m < j /\ NoCalls(m, j) /\ GuardedAs(n, j)
                        /\ \/ HasInterrupts(d) = TRUE /\ Begins(j, Finalizing(cancel, d))
                           \/ HasInterrupts(d) = FALSE /\ Begins(j, FailCause(d))
    <2>1. AskCause \in Outcomes2 /\ Get(Now[m].top, "saved") = <<AskCause>> BY <1>2, FailureAsked DEF EndsWith, Outcomes2
    <2>2. Get(frame, KeyOf(AskCause)) # Undefined /\ frame # Undefined BY CancelsIs, CancelsShielding, Keys, NamesAreValues DEF Fn, Shields
    <2> DEFINE a == m + 1
    <2>3. /\ m \in Nat /\ a \in Nat /\ NoCalls(m, a) /\ Now[a].below = Now[m].below /\ IsLast(n, a, FALSE) /\ Undisturbed(Now[a])
          /\ Now[a].top = [k |-> "done", out |-> [ret |-> frame]]
      BY <1>2, <2>1, <2>2, CancelsShielding, ShieldStarts
    <2>4. /\ Get(Now[m].below.top, "k") = "wait" /\ Get(Now[m].below.top, "of") = FailName /\ LoopWaits(Now[m].below.below)
          /\ (\E d : Get(Now[m].below.top, "saved") = <<d>>) \/ (\E d, ic : Get(Now[m].below.top, "saved") = <<d, ic>>)
      BY <1>2, FailureOf1 DEF EndsWith
    <2>5. Now[a].view.interruptible = FALSE /\ (Follows(n, a) \/ Inside(n, a, restores(TRUE))) BY <2>3 DEF IsLast
    <2>6. PICK g, d : g \in Nat
             /\ Follows(a, g) /\ a < g /\ NoCalls(a, g) /\ HasCause(Now[m].below, d)
             /\ GivenFailure(Now[g], frame, d) /\ HasStack(Now[g], Stack(a)) /\ Now[g].view.interruptible = Now[a].view.interruptible
      <3> HIDE DEF frame, a
      <3> QED BY <2>2, <2>3, <2>4, <2>5, AnsweredFailure
    <2>7. m < g /\ NoCalls(m, g) /\ ~CallOver(Now[g]) /\ ~Arrives(Now[g]) /\ HasStack(Now[g], Stack(g))
      BY <2>3, <2>6, NoCallsOn, GivenAt, StackNow
    <2>8. \A mid : Step(Now[g], mid, Made[g]) =>
            /\ Made[g] = <<>> /\ mid.view.interruptible = FALSE
            /\ \/ HasInterrupts(d) = TRUE /\ IsNext(mid, Finalizing(cancel, d), Stack(g))
               \/ HasInterrupts(d) = FALSE /\ IsNext(mid, FailCause(d), Stack(g))
      BY <2>5, <2>6, <2>7, CancelsSteps
    <2>9. Step(Now[g], Now[g + 1], Made[g]) /\ Made[g] = <<>> /\ g + 1 \in Nat BY <2>6, <2>7, <2>8, AloneStep
    <2>10. \A y : IsNext(Now[g + 1], y, Stack(g)) => Begins(g + 1, y) /\ Stack(g + 1) = Stack(g)
      BY <2>9 DEF IsNext, HasStack, Begins, Stage, Stack
    <2>11. /\ Stack(g + 1) = Stack(g) /\ Now[g + 1].view.interruptible = FALSE
           /\ \/ HasInterrupts(d) = TRUE /\ Begins(g + 1, Finalizing(cancel, d))
              \/ HasInterrupts(d) = FALSE /\ Begins(g + 1, FailCause(d))
      BY <2>8, <2>9, <2>10
    <2>12. Follows(a, g + 1) BY <2>6, <2>7, <2>11, FollowsOne, FollowsOn
    <2>13. GuardedAs(n, g + 1)
      <3>1. CASE Follows(n, a) BY <2>11, <2>12, <3>1, FollowsOn DEF GuardedAs
      <3>2. CASE Inside(n, a, restores(TRUE)) BY <2>11, <2>12, <3>2, InsideStays, GuardedPart
      <3> QED BY <2>5, <3>1, <3>2
    <2>14. m < g + 1 /\ NoCalls(m, g + 1) BY <2>3, <2>6, <2>7, <2>9, NoCallsOne, NoCallsOn
    <2>15. EndsWith(k, m, FailCause(d)) BY <1>2, <2>6, CausesAt
    <2> QED BY <2>11, <2>13, <2>14, <2>15
  <1> QED BY <1>1, <1>2 DEF CancelsDoes

\* callback(register, signal): register is called, once, with a function that resumes the
\* fiber.
\*   If register calls it with the effect y, that runs. If register throws, that is the
\*   outcome, also when it had resumed the fiber.
\*   If it does neither, the fiber stops, until code outside calls that function: then the
\*   effect y it is called with runs. Or an interrupt comes, or neither ever does. When
\*   there is something to cancel, that waits meanwhile, with cancelsWith.
CallsRegister(n, i, es, j) == Follows(n, i) /\ CalledJust(i, es, j)
ResumedWith(j, k, y) ==
  WokenBy[k - 1].fn = Resume /\ y = Arg(WokenBy[k - 1].args, 1) /\ \E l \in j..(k - 1) : CallOver(Now[l])
InterruptedWith(j, k, y) == \E l \in j..k : y = FailCause(Cause(l))
GoesOnWithin(n, j, cancel) ==
  \/ StaysStopped(n)
  \/ \E k, y :
       /\ j < k /\ Begins(k, y) /\ (ResumedWith(j, k, y) \/ InterruptedWith(j, k, y))
       /\ \/ Follows(n, k)
          \/ \E waits : waits \in {cancel, AbortThen(cancel)} /\ Inside(n, k, cancelsWith(waits)) /\ CancelsDoes(n, k, waits)
CallbackDoes(n, register, signal) ==
  CutShort(n) \/ \E i, j :
    \/ \E err : CallsRegister(n, i, Registers(register, signal, [thrown |-> err]), j) /\ RunsAs(n, j, Die(err))
    \/ \E y, err : CallsRegister(n, i, RegistersAnd(y, register, signal, [thrown |-> err]), j) /\ RunsAs(n, j, Die(err))
    \/ \E y, cancel : CallsRegister(n, i, RegistersAnd(y, register, signal, [ret |-> cancel]), j) /\ (y # Yield => RunsAs(n, j, y))
    \/ \E cancel : CallsRegister(n, i, Registers(register, signal, [ret |-> cancel]), j) /\ GoesOnWithin(n, j, cancel)
CallbackName == "effect/internal/effect#callbackOptions.fn1.Proto.[evaluate]"
LEMMA CallbackIs == \A r, g, o, r1, g1, o1 :
  /\ Get(callback(r, g, o), EvaluateKey) = Fn(CallbackName)
  /\ callback(r, g, o) = callback(r1, g1, o1) => r1 = r /\ g1 = g
  <1>1. \A r, g, o : /\ Get(callback(r, g, o), EvaluateKey) = Fn(CallbackName)
                     /\ Get(callback(r, g, o), "register") = r /\ Get(callback(r, g, o), "withSignal") = g
    BY DEF callback, Get, EvaluateKey, CallbackName
  <1> QED BY <1>1
Registered(r, g, t, e, st) ==
  \/ \E err : e = Registers(r, g, [thrown |-> err]) /\ IsNext(t, Die(err), st)
  \/ \E y, err : e = RegistersAnd(y, r, g, [thrown |-> err]) /\ IsNext(t, Die(err), st)
  \/ \E y, cancel : e = RegistersAnd(y, r, g, [ret |-> cancel]) /\ HasStack(t, st) /\ Called(t, [ret |-> y])
  \/ \E cancel : /\ e = Registers(r, g, [ret |-> cancel]) /\ Called(t, [ret |-> Yield])
                 /\ t.view.k__5f_yielded # Undefined /\ ~Has(t.view.k__5f_yielded, ExitKey)
                 /\ \/ HasStack(t, st)
                    \/ \E waits \in {cancel, AbortThen(cancel)} : HasStack(t, st \o <<cancelsWith(waits)>>)
LEMMA CallbackSteps ==
  ASSUME NEW r, NEW g, NEW o, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Evaluating(s, callback(r, g, o)), Step(s, t, e)
  PROVE  Registered(r, g, t, e, st)
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(CallbackName) /\ Get(s.top, "self") = callback(r, g, o) /\ LoopWaits(s.below)
    BY CallbackIs DEF Evaluating, Get
  <1>2. PICK b, w : Callback(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_callbackOptions_fn1_Proto_evaluate DEF Fn, CallbackName
  <1>3. ASSUME NEW out, Gives(b, out) PROVE t.view = w /\ Called(t, out) BY <1>1, <1>2, <1>3, LeavesOne DEF Gives, Top1, Called
  <1>4. ASSUME NEW waits, StopsHere(s.view, w, waits), t.view = w
        PROVE HasStack(t, st \o <<cancelsWith(waits)>>) /\ t.view.k__5f_yielded = Unblock
    BY <1>4 DEF StopsHere, HasStack, IsFiber
  <1>5. (\A n, c : Closure(n, c) # Undefined /\ ~Has(Closure(n, c), ExitKey)) BY NamesAreValues, FunctionsAreNoExits
  <1>6. PICK r1, g1, o1 :
          /\ callback(r, g, o) = callback(r1, g1, o1)
          /\ \/ \E err : e = Registers(r1, g1, [thrown |-> err]) /\ Gives(b, [thrown |-> err]) /\ w = s.view
             \/ \E x, err : e = RegistersAnd(x, r1, g1, [thrown |-> err]) /\ Gives(b, [thrown |-> err]) /\ w = s.view
             \/ \E x, cancel : e = RegistersAnd(x, r1, g1, [ret |-> cancel]) /\ Hands(b, x) /\ w = s.view
             \/ /\ g1 = FALSE /\ e = Registers(r1, g1, [ret |-> Undefined])
                /\ Hands(b, Yield) /\ w = [s.view EXCEPT !.k__5f_yielded = Unblock]
             \/ \E cancel : /\ g1 = FALSE /\ cancel # Undefined /\ e = Registers(r1, g1, [ret |-> cancel])
                            /\ Hands(b, Yield) /\ StopsHere(s.view, w, cancel)
             \/ \E cancel : /\ g1 = TRUE /\ e = Registers(r1, g1, [ret |-> cancel])
                            /\ Hands(b, Yield) /\ StopsHere(s.view, w, AbortThen(cancel))
    BY <1>1, <1>2 DEF Callback
  <1>7. r1 = r /\ g1 = g BY <1>6, CallbackIs
  <1>8. CASE \E err : e = Registers(r, g, [thrown |-> err]) /\ Gives(b, [thrown |-> err]) /\ w = s.view
    BY <1>1, <1>2, <1>8, ThrowsAndDies DEF Registered
  <1>a. CASE \E x, err : e = RegistersAnd(x, r, g, [thrown |-> err]) /\ Gives(b, [thrown |-> err]) /\ w = s.view
    BY <1>1, <1>2, <1>a, ThrowsAndDies DEF Registered
  <1>9. CASE \E x, cancel : e = RegistersAnd(x, r, g, [ret |-> cancel]) /\ Hands(b, x) /\ w = s.view
    BY <1>3, <1>9 DEF Registered, Hands, HasStack
  <1>10. CASE /\ e = Registers(r, g, [ret |-> Undefined]) /\ Hands(b, Yield) /\ w = [s.view EXCEPT !.k__5f_yielded = Unblock]
    <2>1. t.view = w /\ Called(t, [ret |-> Yield]) BY <1>3, <1>10 DEF Hands
    <2>2. HasStack(t, st) /\ t.view.k__5f_yielded = Unblock BY <1>10, <2>1 DEF HasStack, IsFiber
    <2> QED BY <1>5, <1>10, <2>1, <2>2 DEF Registered, Unblock
  <1>11. ASSUME NEW cancel, NEW waits \in {cancel, AbortThen(cancel)}, e = Registers(r, g, [ret |-> cancel]), Hands(b, Yield), StopsHere(s.view, w, waits)
         PROVE Registered(r, g, t, e, st)
    <2>1. t.view = w /\ Called(t, [ret |-> Yield]) BY <1>3, <1>11 DEF Hands
    <2>2. HasStack(t, st \o <<cancelsWith(waits)>>) /\ t.view.k__5f_yielded = Unblock BY <1>4, <1>11, <2>1
    <2>3. t.view.k__5f_yielded # Undefined /\ ~Has(t.view.k__5f_yielded, ExitKey) BY <1>5, <2>2 DEF Unblock
    <2> QED BY <1>11, <2>1, <2>2, <2>3 DEF Registered
  <1>12. ASSUME NEW cancel, e = Registers(r, g, [ret |-> cancel]), Hands(b, Yield), StopsHere(s.view, w, cancel) PROVE Registered(r, g, t, e, st)
    BY <1>11, <1>12
  <1>13. ASSUME NEW cancel, e = Registers(r, g, [ret |-> cancel]), Hands(b, Yield), StopsHere(s.view, w, AbortThen(cancel))
         PROVE Registered(r, g, t, e, st)
    BY <1>11, <1>13
  <1> QED BY <1>6, <1>7, <1>8, <1>9, <1>10, <1>12, <1>13, <1>a
THEOREM CallbackContract == ASSUME NEW n, NEW r, NEW g, NEW o, Begins(n, callback(r, g, o)) PROVE CallbackDoes(n, r, g)
  <1>1. ASSUME NEW i, Follows(n, i), IsEvaluated(i, callback(r, g, o)) PROVE CallbackDoes(n, r, g)
    <2>1. /\ i \in Nat /\ HasStack(Now[i], Stack(n)) /\ Evaluating(Now[i], callback(r, g, o)) /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i])
          /\ i <= i /\ NoCalls(i, i)
      BY <1>1, EvaluatedAt
    <2> DEFINE j == i + 1
    <2>2. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[j] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[j]))) BY <2>1, MovesOn
    <2>3. Registered(r, g, mid, Made[i], Stack(n)) BY <2>1, <2>2, CallbackSteps
    <2>4. \A es : Made[i] = es => CallsRegister(n, i, es, j)
      BY <1>1, <2>1 DEF CallsRegister, CalledJust
    <2>5. j \in Nat /\ (\A st : HasStack(mid, st) => Stack(j) = st) /\ (\A out : Called(mid, out) => Called(Now[j], out))
          /\ Now[j].view.k__5f_yielded = mid.view.k__5f_yielded
      BY <2>1, <2>2 DEF HasStack, Stack, Called, Touched
    <2> HIDE DEF j
    <2>6. Stack(j) = Stack(n) => Follows(n, j) BY <1>1, <2>1, NextFollows DEF j
    <2>7. ASSUME NEW out, NEW y, HasStack(mid, Stack(n)), Called(mid, out), Makes(out, y) PROVE RunsAs(n, j, y)
      BY <2>5, <2>6, <2>7 DEF RunsAs, Begins, Stage
    <2>8. CASE \E err : Made[i] = Registers(r, g, [thrown |-> err]) /\ IsNext(mid, Die(err), Stack(n))
      <3>1. PICK err : Made[i] = Registers(r, g, [thrown |-> err]) /\ IsNext(mid, Die(err), Stack(n)) BY <2>8
      <3>2. RunsAs(n, j, Die(err)) BY <2>7, <3>1 DEF IsNext
      <3> QED BY <2>4, <3>1, <3>2 DEF CallbackDoes
    <2>a. CASE \E y, err : Made[i] = RegistersAnd(y, r, g, [thrown |-> err]) /\ IsNext(mid, Die(err), Stack(n))
      <3>1. PICK y, err : Made[i] = RegistersAnd(y, r, g, [thrown |-> err]) /\ IsNext(mid, Die(err), Stack(n)) BY <2>a
      <3>2. RunsAs(n, j, Die(err)) BY <2>7, <3>1 DEF IsNext
      <3> QED BY <2>4, <3>1, <3>2 DEF CallbackDoes
    <2>9. CASE \E y, cancel : Made[i] = RegistersAnd(y, r, g, [ret |-> cancel]) /\ HasStack(mid, Stack(n)) /\ Called(mid, [ret |-> y])
      <3>1. PICK y, cancel : Made[i] = RegistersAnd(y, r, g, [ret |-> cancel]) /\ HasStack(mid, Stack(n)) /\ Called(mid, [ret |-> y]) BY <2>9
      <3>2. y # Yield => RunsAs(n, j, y) BY <2>7, <3>1 DEF Makes
      <3> QED BY <2>4, <3>1, <3>2 DEF CallbackDoes
    <2>10. ASSUME NEW cancel, Made[i] = Registers(r, g, [ret |-> cancel]), Called(mid, [ret |-> Yield]),
                  mid.view.k__5f_yielded # Undefined, ~Has(mid.view.k__5f_yielded, ExitKey),
                  HasStack(mid, Stack(n)) \/ \E waits \in {cancel, AbortThen(cancel)} : HasStack(mid, Stack(n) \o <<cancelsWith(waits)>>)
           PROVE CallbackDoes(n, r, g)
      <3>0. GoesOnFiber(Resume) /\ \E l \in DOMAIN Made[i] : Get(Made[i][l], "args")[1] = Resume
        <4>1. 1 \in DOMAIN Made[i] /\ Get(Made[i][1], "args")[1] = Resume BY <2>10 DEF Registers, Call, Get
        <4> QED BY <4>1 DEF GoesOnFiber
      <3>1. \/ StaysStopped(j)
            \/ \E k, y : Follows(j, k) /\ j < k /\ Begins(k, y) /\ (ResumedWith(j, k, y) \/ InterruptedWith(j, k, y))
        <4>1. StaysStopped(j) \/ InterruptTakes(j) \/ \E k, y : WokenWith(j, k, Resume, y) BY <2>1, <2>5, <2>10, <3>0, GoesOnLater DEF j
        <4>2. ASSUME NEW k, NEW y, WokenWith(j, k, Resume, y) PROVE Follows(j, k) /\ j < k /\ Begins(k, y) /\ ResumedWith(j, k, y)
          BY <4>2 DEF WokenWith, GoesOnTo, ResumedWith, Begins
        <4> QED BY <4>1, <4>2 DEF InterruptTakes, InterruptedWith
      <3>2. CASE HasStack(mid, Stack(n))
        <4>1. Follows(n, j) BY <2>5, <2>6, <3>2
        <4>2. GoesOnWithin(n, j, cancel) BY <3>1, <4>1, StoppedBefore, FollowsOn DEF GoesOnWithin
        <4> QED BY <2>4, <2>10, <4>2 DEF CallbackDoes
      <3>3. CASE \E waits \in {cancel, AbortThen(cancel)} : HasStack(mid, Stack(n) \o <<cancelsWith(waits)>>)
        <4>1. PICK waits \in {cancel, AbortThen(cancel)} : HasStack(mid, Stack(n) \o <<cancelsWith(waits)>>) BY <3>3
        <4>2. Inside(n, j, cancelsWith(waits)) BY <1>1, <2>1, <2>5, <4>1, NextInside DEF j
        <4>3. ASSUME NEW k, NEW y, Follows(j, k), j < k, Begins(k, y), ResumedWith(j, k, y) \/ InterruptedWith(j, k, y)
              PROVE GoesOnWithin(n, j, cancel)
          <5>1. Inside(n, k, cancelsWith(waits)) BY <4>2, <4>3, InsideStays
          <5>2. CancelsDoes(n, k, waits) BY <5>1, CancelsContract
          <5> QED BY <4>1, <4>3, <5>1, <5>2 DEF GoesOnWithin
        <4>4. StaysStopped(j) => GoesOnWithin(n, j, cancel) BY <4>2, InsidePart, StoppedPart DEF GoesOnWithin
        <4>5. GoesOnWithin(n, j, cancel) BY <3>1, <4>3, <4>4
        <4> QED BY <2>4, <2>10, <4>5 DEF CallbackDoes
      <3> QED BY <2>10, <3>2, <3>3
    <2> QED BY <2>3, <2>8, <2>9, <2>10, <2>a DEF Registered
  <1> QED BY <1>1, GetsItsTurn DEF CallbackDoes
====
