---- MODULE Exits ----
\* The contract of a fiber: it has no exit until the effect it started with has ended, and
\* then its exit is how that ended.
EXTENDS Loops, Finalizers, Observers

\* Nothing says yet that the fiber exits.
NoExitYet(s) ==
  /\ ~FoundNothing(s) /\ ~YieldsExit(s.view) /\ Exit(s) = Undefined
  /\ (Looping(s) /\ Finished(s.top)) \/ (Calling(s) /\ Get(s.top, "k") = "resume") => Get(s.top, "out") = [ret |-> Yield]
  /\ Calling(s) => Get(s.top, "k") # "head"
LEMMA NoExitDone ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Orderly(s), NoExitYet(s), Step(s, t, e), Finished(s.top)
  PROVE  NoExitYet(t)
  <1>1. /\ t.view = s.view /\ t.below = s.below.below /\ Get(s.below.top, "k") = "wait"
        /\ Get(t.top, "k") = "resume" /\ Owner(t.top) = Get(s.below.top, "of") /\ Get(t.top, "out") = Get(s.top, "out")
    BY DoneReturns
  <1>2. Get(t.top, "saved") = Get(s.below.top, "saved") BY Returns DEF Finished
  <1>3. ~Calling(s) /\ ~Finished(t.top) BY <1>1, NoFields, KindOf DEF Calling, Nobody, Get
  <1>4. ASSUME FoundNothing(t) PROVE FALSE
    <2>1. Evaluated(t) /\ Owner(t.top) \in Askers /\ Get(t.top, "saved") # <<>> /\ Nothing(t.top)
      BY <1>1, <1>3, <1>4 DEF FoundNothing
    <2>2. ~LoopWaits(s.below) /\ ~EvaluateWaits(s.below) BY <1>1, <2>1, AskerNames DEF LoopWaits, EvaluateWaits, Internal
    <2>3. ~ForValue(s.below) BY <1>2, <2>1 DEF ForValue
    <2>4. Searched(s) BY <1>3, <2>2, <2>3 DEF Orderly, Evaluated, Valued, Looping
    <2> QED BY <1>1, <2>1, <2>4 DEF NoExitYet, FoundNothing, Nothing, Found
  <1>5. ASSUME Calling(t) PROVE Get(t.top, "out") = [ret |-> Yield]
    <2>1. s.below.below = Nobody BY <1>1, <1>5 DEF Calling
    <2>2. ~LoopWaits(s.below)
      <3>1. ASSUME LoopWaits(s.below) PROVE FALSE
        <4>1. ~EvaluateWaits(s.below) /\ s.below # Nobody BY <3>1, Apart, NobodyApart
        <4>2. Under(s.below) BY <4>1 DEF Sound, Placed
        <4>3. EvaluateWaits(s.below.below) BY <3>1, <4>2, UnderOne DEF LoopWaits, Bottom
        <4> QED BY <2>1, <4>3, NobodyApart
      <3> QED BY <3>1
    <2>3. ~Searched(s) /\ ~Valued(s) /\ ~Evaluated(s) BY <2>1, <2>2, NobodyApart DEF Searched, ForAnswer, Valued, ForValue, Evaluated
    <2>4. Looping(s) BY <1>3, <2>3 DEF Orderly
    <2> QED BY <1>1, <2>4 DEF NoExitYet
  <1> QED BY <1>1, <1>3, <1>4, <1>5 DEF NoExitYet, Exit
LEMMA NoExitDoes ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Orderly(s), Emptied(s), Fields \subseteq DOMAIN s.view, NoExitYet(s), Step(s, t, e), ~Finished(s.top),
         ~(Arrives(s) /\ s.view.stack = <<>>), Proper(t), ProperCall(t), GivenEffects(s)
  PROVE  NoExitYet(t)
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY DEF Step, Finished
  <1>2. Every(Owner(s.top), s.top, s.view, b, w, e) BY <1>1, EachKeepsTo
  <1>3. /\ t.view = w
        /\ \/ Finished(t.top) /\ t.below = s.below
           \/ Get(t.top, "k") = "enter" /\ t.below = s.below
           \/ Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(s.top) /\ t.below = s.below
           \/ /\ Get(t.top, "k") = "enter" /\ t.below.below = s.below
              /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(s.top)
    BY <1>1, <1>2, Tops
  <1>4. Orderly(t) BY AccountKept
  <1>5. ~FoundNothing(t) BY <1>1, <1>4, FindsNothing DEF NoExitYet
  <1>6. ~YieldsExit(w)
    <2>1. CASE Owner(s.top) \notin Askers BY <1>2, <2>1 DEF Every, YieldsExit, NoExitYet, Fields
    <2>2. CASE Owner(s.top) \in Askers
      <3>1. Evaluated(s) BY <2>2, AskerNames, NobodyIsNot DEF Orderly, Evaluated, Searched, Valued, Looping, Calling, Internal, Sound, Placed
      <3>2. ASSUME YieldsExit(w) PROVE FALSE
        <4>1. \/ Get(s.top, "k") = "resume" /\ Get(s.top, "saved") # <<>> /\ ~Has(Get(s.top, "out"), "thrown") /\ Found(s.top) = Undefined
              \/ Get(s.top, "k") = "head" /\ Owner(s.top) = FailName /\ Candidate(s.top) = Undefined
          BY <1>1, <2>2, <3>2, AskerYields DEF NoExitYet, Fields
        <4> QED BY <2>2, <3>1, <4>1 DEF NoExitYet, FoundNothing, Nothing
      <3> QED BY <3>2
    <2> QED BY <2>1, <2>2
  <1>7. Exit(t) = Undefined
    <2>1. CASE Runs1(s) BY <1>1, <2>1, SoundInside
    <2>2. CASE ~Runs1(s)
      <3>1. Calling(s) /\ Owner(s.top) = EvaluateName BY <2>2 DEF Sound, Placed, Runs1, Calling
      <3>2. Evaluates(s.top, s.view, b, w, e) BY <1>1, <3>1, Does_effect_FiberImpl_evaluate DEF EvaluateName
      <3>3. CASE Get(s.top, "k") = "enter" BY <1>3, <3>2, <3>3 DEF Evaluates, NoExitYet, Exit, Exited, Fields
      <3>4. CASE Get(s.top, "k") = "resume"
        <4>1. Get(s.top, "out") = [ret |-> Yield] BY <3>1, <3>4 DEF NoExitYet
        <4> QED BY <1>3, <3>2, <3>4, <4>1 DEF Evaluates, NoExitYet, Exit
      <3> QED BY <3>1, <3>2, <3>3, <3>4 DEF NoExitYet, Evaluates
    <2> QED BY <2>1, <2>2
  <1>8. ASSUME Looping(t), Finished(t.top) PROVE Get(t.top, "out") = [ret |-> Yield]
    <2>1. t.below = s.below BY <1>3, <1>8, KindOf
    <2>2. Owner(s.top) = LoopName
      <3>1. EvaluateWaits(s.below) BY <1>8, <2>1 DEF Looping
      <3> QED BY <3>1, Apart, NobodyApart DEF Orderly, Evaluated, Searched, Valued, Calling, Looping
    <2>3. RunLoop(s.top, s.view, b, w, e) BY <1>1, <2>2, Does_effect_FiberImpl_runLoop DEF LoopName
    <2>4. ASSUME NEW y, Stops(b, y) PROVE Get(t.top, "out") = [ret |-> y] BY <1>1, <2>4, LeavesOne DEF Stops, Top1, Get
    <2>5. Runs(b, "done")
      <3>1. PICK o : t.top = [k |-> "done", out |-> o] BY <1>8 DEF Finished
      <3>2. t.top = b[Len(b)]
        <4>1. Len(b) = 1 \/ Len(b) = 2 BY <1>2 DEF Every, Gives, Becomes
        <4> QED BY <1>1, <4>1 DEF Leaves, Running
      <3> QED BY <3>1, <3>2 DEF Runs, Get
    <2>6. ~Exits(s.top, s.view, b, w, e) BY DEF Exits, YieldsExit, NoExitYet
    <2>7. Stops(b, Yield)
      <3>1. CASE Get(s.top, "k") = "enter"
        <4>1. ~Runs(b, "done") BY <2>3, <3>1 DEF RunLoop, Enter, Loops, Runs, Get
        <4> QED BY <2>5, <4>1
      <3>2. CASE Get(s.top, "k") = "head"
        <4>1. ~Rejects(s.top, s.view, b, w, e) BY <2>2, <3>2 DEF GivenEffects, Rejects, Has, Get
        <4> QED BY <2>3, <2>5, <3>2, <4>1 DEF RunLoop, Yields
      <3>3. CASE Get(s.top, "k") = "resume"
        <4>1. ~Unyielded(s.top, s.view, b, w, e) BY <2>2, <3>3 DEF GivenEffects, Unyielded, Receives
        <4> QED BY <2>3, <2>5, <2>6, <3>3, <4>1 DEF RunLoop, Suspends
      <3> QED BY <2>3, <3>1, <3>2, <3>3 DEF RunLoop
    <2> QED BY <2>4, <2>7
  <1>9. ASSUME Calling(t) PROVE Get(t.top, "k") # "head" /\ Get(t.top, "k") # "resume"
    <2>1. t.below = s.below BY <1>3, <1>9, NobodyBelow DEF Calling
    <2>2. Calling(s) /\ Owner(s.top) = EvaluateName BY <1>9, <2>1, NobodyIsNot DEF Calling, Sound, Placed
    <2>3. Evaluates(s.top, s.view, b, w, e) BY <1>1, <2>2, Does_effect_FiberImpl_evaluate DEF EvaluateName
    <2>4. \A z : b = <<z>> => t.top = z BY <1>1, LeavesOne DEF Top1
    <2>5. ASSUME NEW o, Gives(b, o) PROVE Get(t.top, "k") = "done" BY <2>4, <2>5 DEF Gives, Get
    <2>6. CASE Get(s.top, "k") = "enter"
      <3>1. (\E o : Gives(b, o)) \/ \E x : WaitsForLoop(b, x) BY <2>3, <2>6 DEF Evaluates, Hands
      <3>2. ASSUME NEW x, WaitsForLoop(b, x) PROVE Get(t.top, "k") = "enter" BY <1>1, <3>2, LeavesTwo DEF WaitsForLoop, Get
      <3> QED BY <2>5, <3>1, <3>2
    <2>7. CASE Get(s.top, "k") = "resume"
      <3>1. Get(s.top, "out") = [ret |-> Yield] BY <2>2, <2>7 DEF NoExitYet
      <3>2. \E o : Gives(b, o) BY <2>3, <2>7, <3>1 DEF Evaluates, Hands
      <3> QED BY <2>5, <3>2
    <2> QED BY <2>2, <2>3, <2>6, <2>7 DEF NoExitYet, Evaluates
  <1> QED BY <1>3, <1>5, <1>6, <1>7, <1>8, <1>9 DEF NoExitYet
LEMMA NoExitTouched == \A s, t : NoExitYet(s) /\ Touched(s, t) => NoExitYet(t)
  <1> SUFFICES ASSUME NEW s, NEW t, NoExitYet(s), Touched(s, t) PROVE NoExitYet(t) OBVIOUS
  <1>1. FoundNothing(t) <=> FoundNothing(s) BY DEF Touched, FoundNothing, Searched, Evaluated
  <1>2. YieldsExit(t.view) <=> YieldsExit(s.view) BY DEF Touched, YieldsExit
  <1> QED BY <1>1, <1>2 DEF Touched, NoExitYet, Exit, Looping, Calling
LEMMA StartsWithout ==
  ASSUME NEW n \in Nat, Calling(Now[n]), Get(Now[n].top, "k") = "enter", ~YieldsExit(Now[n].view), Exit(Now[n]) = Undefined
  PROVE  NoExitYet(Now[n])
  BY NobodyFinds, NobodyApart, KindOf DEF NoExitYet, Calling, Looping
LEMMA NoExitUntil ==
  ASSUME NEW n \in Nat, Stack(n) = <<>>, NoExitYet(Now[n]) PROVE \A i \in Nat : (\A j \in n..((n + i) - 1) : ~Comes(n, j)) => NoExitYet(Now[n + i])
  <1> DEFINE S == {i \in Nat : (\A j \in n..((n + i) - 1) : ~Comes(n, j)) => NoExitYet(Now[n + i])}
  <1>1. 0 \in S
    <2>1. n + 0 = n OBVIOUS
    <2> QED BY <2>1
  <1>2. ASSUME NEW i \in S PROVE i + 1 \in S
    <2> DEFINE m == n + i
    <2>1. /\ i \in Nat /\ i + 1 \in Nat /\ m \in Nat /\ m + 1 \in Nat /\ n + (i + 1) = m + 1 /\ (n + (i + 1)) - 1 = m /\ n <= m
          /\ (\A j \in n..(m - 1) : ~Comes(n, j)) => NoExitYet(Now[m])
      OBVIOUS
    <2> HIDE DEF m
    <2>2. SUFFICES ASSUME \A j \in n..m : ~Comes(n, j) PROVE NoExitYet(Now[m + 1]) BY <2>1
    <2>3. NoExitYet(Now[m]) /\ ~Comes(n, m) BY <2>1, <2>2
    <2>4. Good(m) /\ Typed(m) /\ Typed(m + 1) BY <2>1, Always
    <2>5. CASE Moves(m)
      <3>1. PICK mid : Step(Now[m], mid, Made[m]) /\ (Now[m + 1] = mid \/ (Made[m] # <<>> /\ Touched(mid, Now[m + 1]))) BY <2>5 DEF Moves
      <3>2. mid.top = Now[m + 1].top /\ mid.below = Now[m + 1].below BY <3>1 DEF Touched
      <3>3. Proper(mid) /\ ProperCall(mid) BY <2>4, <3>2 DEF Typed, Proper, ProperCall
      <3>4. ~(Arrives(Now[m]) /\ Now[m].view.stack = <<>>) BY <2>3 DEF Comes, Stack
      <3>5. NoExitYet(mid)
        <4>1. CASE Finished(Now[m].top) BY <2>3, <2>4, <3>1, <4>1, NoExitDone DEF Good
        <4>2. CASE ~Finished(Now[m].top) BY <2>3, <2>4, <3>1, <3>3, <3>4, <4>2, NoExitDoes DEF Good, Typed
        <4> QED BY <4>1, <4>2
      <3> QED BY <3>1, <3>5, NoExitTouched
    <2>6. CASE Rests(m) BY <2>3, <2>6, NoExitTouched DEF Rests
    <2>7. CASE Wakes(m)
      <3>1. Calling(Now[m + 1]) /\ Get(Now[m + 1].top, "k") = "enter" BY <2>7 DEF Wakes, Calling, Get
      <3>2. ~YieldsExit(Now[m + 1].view) /\ Exit(Now[m + 1]) = Undefined BY <2>3, <2>7 DEF Wakes, YieldsExit, NoExitYet
      <3> QED BY <2>1, <3>1, <3>2, StartsWithout
    <2> QED BY <2>1, <2>5, <2>6, <2>7, FiberLives
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1> QED BY <1>4
\* The exit q of a fiber whose effect ended with p at k. It is p. When p is a failure and
\* the fiber was interrupted, the interrupts are added.
ExitsWith(k, q, p) == q = p \/ (Interrupted(Now[k].view) /\ \E c : p = FailCause(c) /\ q = FailCause(AddInterrupts(c, Cause(k))))
\* A fiber that has children does not exit yet: at j it starts with x, which interrupts
\* them, and then with its exit q, and it cannot be interrupted.
FirstTheChildren(j, x, q) ==
  /\ Begins(j, InterruptsChildren(x, q)) /\ x # Yield /\ Stack(j) = <<>> /\ NoExitYet(Now[j]) /\ Now[j].view.interruptible = FALSE

LEMMA ExitsAre == (\A x : Has(succeed(x), ExitKey) /\ succeed(x) # Yield) /\ (\A c : Has(FailCause(c), ExitKey) /\ FailCause(c) # Yield)
  <1>1. \A x : Has(succeed(x), ExitKey) BY DEF succeed, Has, ExitKey
  <1>2. \A c : Has(FailCause(c), ExitKey) BY DEF FailCause, Has, ExitKey
  <1> QED BY <1>1, <1>2, FiberYieldNoFields DEF Has
\* With nothing on the stack getCont finds nothing.
LEMMA FindsNone ==
  ASSUME NEW s, NEW t, NEW e, NEW asked, Looking(s, asked), HasStack(s, <<>>), Step(s, t, e)
  PROVE  /\ e = <<>> /\ t.top = [k |-> "done", out |-> [ret |-> Undefined]] /\ t.below = s.below /\ HasStack(t, <<>>) /\ SameRegion(s, t)
  <1>1. PICK b, w : GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) /\ Key(s.top) = KeyOf(asked) BY SearchStep
  <1>2. \A out : ~Taken(s.view, w, out) BY DEF HasStack, Taken
  <1>3. e = <<>> /\ ~Passes(KeyOf(asked), s.view, w) BY <1>1, <1>2 DEF GetContStep, Looking, Passes
  <1>4. Gives(b, Outcome(b)) /\ Ends(KeyOf(asked), s.view, w, Outcome(b)) BY <1>1, <1>3 DEF GetContStep, Looking, GoesOn, Finishes
  <1>5. w = [s.view EXCEPT !.stack = <<>>] /\ Outcome(b) = [ret |-> Undefined] BY <1>2, <1>4 DEF Ends
  <1>6. t.view = w /\ t.below = s.below /\ t.top = [k |-> "done", out |-> [ret |-> Undefined]] BY <1>1, <1>4, <1>5, LeavesOne DEF Gives, Top1
  <1> QED BY <1>3, <1>5, <1>6 DEF HasStack, IsFiber, SameRegion
\* A success, or a failure, that hears that nobody takes it yields itself as the exit.
YieldsIt(t, q) == Called(t, [ret |-> Yield]) /\ t.view.k__5f_yielded = q /\ HasStack(t, <<>>)
LEMMA SuccessYields ==
  ASSUME NEW s, NEW t, NEW e, NEW x, Found1(s, Givers, x, Undefined, <<>>, 1), Step(s, t, e) PROVE e = <<>> /\ YieldsIt(t, succeed(x))
  <1>1. Hearing(s, Givers, x, Undefined) /\ HasStack(s, <<>>) BY DEF Found1
  <1>2. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>1, Works DEF Hearing
  <1>3. /\ e = <<>> /\ Answered(s.top, s.view, b, w, ContAKey, succeed(x)) /\ Found(s.top) = Undefined /\ ~Has(Get(s.top, "out"), "thrown")
    BY <1>1, <1>2, GiverAnswers DEF Hearing
  <1>4. w = [s.view EXCEPT !.k__5f_yielded = succeed(x)] /\ b = <<[k |-> "done", out |-> [ret |-> Yield]]>> BY <1>3 DEF Answered, Hands, Gives
  <1>5. t.view = w /\ t.top = [k |-> "done", out |-> [ret |-> Yield]] /\ t.below = s.below BY <1>2, <1>4, LeavesOne DEF Top1
  <1> QED BY <1>1, <1>3, <1>4, <1>5 DEF YieldsIt, Called, Hearing, HasStack, IsFiber
LEMMA FailYields == \A s, b, w, d :
  FailsTo(Undefined, d, s.view, b, w) /\ LoopWaits(s.below) /\ HasStack(s, <<>>) /\ DOMAIN w = DOMAIN s.view => YieldsIt(Leaves(s, b, w), FailCause(d))
  BY LeavesOne DEF FailsTo, Hands, Gives, Top1, YieldsIt, Called, HasStack, IsFiber, Sets
ConsidersNobody(t, c, ic, over) == Considers(t, Undefined, c, ic, <<>>) /\ Over(t.top) = over
LEMMA FailHearsNone ==
  ASSUME NEW s, NEW t, NEW e, NEW c, Hears(s, Undefined, c, <<>>), Step(s, t, e)
  PROVE  /\ e = <<>>
         /\ \/ Len(Get(s.top, "saved")) = 1 /\ Calm(s) /\ YieldsIt(t, FailCause(c))
            \/ Len(Get(s.top, "saved")) = 1 /\ ~Calm(s) /\ ConsidersNobody(t, c, s.view.k__5f_interruptedCause, FALSE)
            \/ Len(Get(s.top, "saved")) = 2 /\ \E over : ConsidersNobody(t, c, Get(s.top, "saved")[2], over)
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF Hears
  <1>2. Fail(s.top, s.view, b, w, e) /\ DOMAIN w = DOMAIN s.view
    BY <1>1, Does_core_exitFailCause_evaluate, EachKeepsTo DEF Owner, Hears, FailName, Every
  <1>3. /\ Found(s.top) = Undefined /\ ~Has(Get(s.top, "out"), "thrown") /\ e = <<>> /\ w.stack = <<>>
        /\ Len(Get(s.top, "saved")) = 1 \/ Len(Get(s.top, "saved")) = 2
    BY <1>2 DEF Hears, Found, Has, Get, Fail, StackStays, HasStack, IsFiber
  <1>4. ASSUME NEW over, NEW ic, PassingOver(b, over, Undefined, c, ic) PROVE ConsidersNobody(t, c, ic, over)
    <2>1. PICK z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = FailName /\ Candidate(z) = Undefined /\ Kept(z) = c
                   /\ ItsInterrupts(z) = ic /\ Over(z) = over
      BY <1>4 DEF PassingOver, Get, Candidate, Kept, ItsInterrupts, Over
    <2>2. t.view = w /\ t.top = z /\ t.below = s.below BY <1>1, <2>1, LeavesOne DEF Top1
    <2> QED BY <1>2, <1>3, <2>1, <2>2 DEF ConsidersNobody, Considers, Hears, HasStack, IsFiber
  <1>5. CASE Len(Get(s.top, "saved")) = 1 /\ Calm(s)
    <2>1. FailsTo(Undefined, c, s.view, b, w) BY <1>2, <1>3, <1>5 DEF Fail, Hears, Calm
    <2>2. YieldsIt(t, FailCause(c)) BY <1>1, <1>2, <2>1, FailYields DEF Hears
    <2> QED BY <1>3, <1>5, <2>2
  <1>6. CASE Len(Get(s.top, "saved")) = 1 /\ ~Calm(s)
    <2>1. PassingOver(b, FALSE, Undefined, c, s.view.k__5f_interruptedCause) BY <1>2, <1>3, <1>6 DEF Fail, Hears, Calm
    <2> QED BY <1>3, <1>4, <1>6, <2>1
  <1>7. CASE Len(Get(s.top, "saved")) = 2
    <2>1. \E over : PassingOver(b, over, Undefined, c, Get(s.top, "saved")[2]) BY <1>2, <1>3, <1>7 DEF Fail, Hears, ItsInterrupts
    <2> QED BY <1>3, <1>4, <1>7, <2>1
  <1> QED BY <1>3, <1>5, <1>6, <1>7
LEMMA NobodyLeft ==
  ASSUME NEW s, NEW t, NEW e, NEW c, NEW ic, NEW over, ConsidersNobody(s, c, ic, over), Step(s, t, e)
  PROVE  /\ e = <<>> /\ \E d : YieldsIt(t, FailCause(d)) /\ WithInterrupts(d, c, ic) /\ (over = FALSE => d = AddInterrupts(c, ic))
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF ConsidersNobody, Considers
  <1>2. Fail(s.top, s.view, b, w, e) /\ DOMAIN w = DOMAIN s.view
    BY <1>1, Does_core_exitFailCause_evaluate, EachKeepsTo DEF Owner, ConsidersNobody, Considers, FailName, Every
  <1>3. LoopWaits(s.below) /\ HasStack(s, <<>>) /\ e = <<>> BY <1>2 DEF ConsidersNobody, Considers, Fail
  <1>4. ASSUME NEW d, FailsTo(Undefined, d, s.view, b, w) PROVE YieldsIt(t, FailCause(d)) BY <1>1, <1>2, <1>3, <1>4, FailYields
  <1>5. CASE over = FALSE
    <2>1. FailsTo(Undefined, AddInterrupts(c, ic), s.view, b, w) BY <1>2, <1>5 DEF Fail, ConsidersNobody, Considers
    <2> QED BY <1>3, <1>4, <2>1 DEF WithInterrupts
  <1>6. CASE over = TRUE
    <2>1. PICK rs : FailsTo(Undefined, AddInterrupts(CauseOf(rs), ic), s.view, b, w) BY <1>2, <1>6 DEF Fail, ConsidersNobody, Considers
    <2> QED BY <1>3, <1>4, <1>6, <2>1 DEF WithInterrupts
  <1> QED BY <1>2, <1>5, <1>6 DEF Fail, ConsidersNobody, Considers

\* The yielded exit becomes the exit of the fiber, or its children come first.
LEMMA YieldedExits ==
  ASSUME NEW n \in Nat, NEW q, YieldsIt(Now[n], q), Has(q, ExitKey), q # Yield
  PROVE  \E j \in Nat : n < j /\ (Exit(Now[j]) = q \/ \E x : FirstTheChildren(j, x, q))
  <1> DEFINE i == n + 1
  <1>0. i \in Nat /\ i + 1 \in Nat /\ (i + 1) + 1 \in Nat /\ ((i + 1) + 1) + 1 \in Nat OBVIOUS
  <1>1. ~CallOver(Now[n]) BY NotOver DEF YieldsIt, Called
  <1>2. \A mid : Step(Now[n], mid, Made[n]) => Made[n] = <<>> /\ Back(mid, [ret |-> Yield]) /\ mid.view = Now[n].view BY GivesBack DEF YieldsIt
  <1>3. Back(Now[i], [ret |-> Yield]) /\ Now[i].view = Now[n].view BY <1>1, <1>2, AloneStep
  <1>4. /\ ~CallOver(Now[i]) /\ Get(Now[i].top, "k") = "resume" /\ Owner(Now[i].top) = LoopName /\ Get(Now[i].top, "out") = [ret |-> Yield]
        /\ Now[i].view.k__5f_yielded = q /\ Now[i].view.stack = <<>>
    BY <1>3, KindOf DEF Back, CallOver, Owner, YieldsIt, HasStack
  <1>5. EvaluateWaits(Now[i].below)
    <2>1. ~Finished(Now[i].top) BY <1>4, KindOf
    <2> QED BY <1>0, <1>4, <2>1, Always, NobodyIsNot DEF Good, Sound, Placed, Bottom, LoopName, EvaluateName
  \* The run loop is over.
  <1>6. ASSUME NEW mid, Step(Now[i], mid, Made[i])
        PROVE /\ Made[i] = <<>> /\ mid.top = [k |-> "done", out |-> [ret |-> q]] /\ mid.below = Now[i].below
              /\ mid.view.stack = <<>> /\ mid.view.k__5f_yielded = Undefined
    <2>1. PICK b, w : Does(Now[i].top, Now[i].view, b, w, Made[i]) /\ mid = Leaves(Now[i], b, w) BY <1>4, <1>6, Works
    <2>2. RunLoop(Now[i].top, Now[i].view, b, w, Made[i]) BY <1>4, <2>1, Does_effect_FiberImpl_runLoop DEF LoopName
    <2>3. q # Undefined BY NoFields DEF Has
    <2>4. ~Continues(Now[i].top, Now[i].view, b, w, Made[i]) BY <1>4, OutcomesApart DEF Continues, Receives
    <2>5. ~Resumes(Now[i].top, Now[i].view, b, w, Made[i]) BY <1>4 DEF Resumes
    <2>6. Exits(Now[i].top, Now[i].view, b, w, Made[i]) BY <1>4, <2>2, <2>3, <2>4, <2>5 DEF RunLoop
    <2>7. b = <<[k |-> "done", out |-> [ret |-> q]]>> BY <1>4, <2>6 DEF Exits, Stops
    <2>8. mid.view = w /\ mid.top = [k |-> "done", out |-> [ret |-> q]] /\ mid.below = Now[i].below BY <2>1, <2>7, LeavesOne DEF Top1
    <2>9. {"stack", "k__5f_yielded"} \subseteq DOMAIN Now[i].view BY <1>0, Always DEF Good, Fields
    <2> QED BY <1>4, <2>6, <2>8, <2>9 DEF Exits
  <1>7. /\ Now[i + 1].top = [k |-> "done", out |-> [ret |-> q]] /\ EvaluateWaits(Now[i + 1].below)
        /\ Now[i + 1].view.stack = <<>> /\ Now[i + 1].view.k__5f_yielded = Undefined
    BY <1>0, <1>4, <1>5, <1>6, AloneStep
  <1>8. Finished(Now[i + 1].top) /\ ~CallOver(Now[i + 1]) BY <1>7, NobodyApart DEF Finished, CallOver
  <1>9. \A mid : Step(Now[i + 1], mid, Made[i + 1]) =>
          /\ Made[i + 1] = <<>> /\ mid.view = Now[i + 1].view /\ mid.below = Nobody /\ Get(mid.top, "k") = "resume"
          /\ Owner(mid.top) = EvaluateName /\ Get(mid.top, "out") = [ret |-> q]
    BY <1>7, <1>8, DoneReturns DEF EvaluateWaits, Get
  <1> DEFINE g == (i + 1) + 1
  <1>10. /\ Now[g].view = Now[i + 1].view /\ Now[g].below = Nobody /\ Get(Now[g].top, "k") = "resume"
         /\ Owner(Now[g].top) = EvaluateName /\ Get(Now[g].top, "out") = [ret |-> q]
    BY <1>0, <1>8, <1>9, AloneStep
  <1>11. ~CallOver(Now[g]) BY <1>10, KindOf DEF CallOver
  <1>12. Exit(Now[g]) = Undefined /\ {"stack", "interruptible", "k__5f_exit", "k__5f_yielded"} \subseteq DOMAIN Now[g].view
    BY <1>0, <1>10, Always DEF Good, Sound, Fields
  <1>13. g \in Nat /\ n < g BY <1>0
  <1> HIDE DEF g
  <1>14. ASSUME NEW mid, Step(Now[g], mid, Made[g])
         PROVE /\ Made[g] = <<>>
               /\ \/ Exit(mid) = q
                  \/ \E x : /\ x # Yield /\ mid.top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<InterruptsChildren(x, q)>>]
                            /\ mid.below = Nobody /\ mid.view = [Now[g].view EXCEPT !.interruptible = FALSE]
    <2>1. PICK b, w : Does(Now[g].top, Now[g].view, b, w, Made[g]) /\ mid = Leaves(Now[g], b, w) BY <1>10, <1>14, Works
    <2>2. Evaluates(Now[g].top, Now[g].view, b, w, Made[g]) BY <1>10, <2>1, Does_effect_FiberImpl_evaluate DEF EvaluateName
    <2>3. ~Has([ret |-> q], "thrown") /\ [ret |-> q] # [ret |-> Yield] /\ Get([ret |-> q], "ret") = q BY OutcomesApart DEF Has, Get
    <2>4. /\ Made[g] = <<>>
          /\ \/ /\ w = [Now[g].view EXCEPT !.interruptible = FALSE]
                /\ \E x : x # Yield /\ Becomes(b, Fn(EvaluateName), Fiber, <<InterruptsChildren(x, q)>>)
             \/ TakesExit(Now[g].view, w, q)
      BY <1>10, <2>2, <2>3 DEF Evaluates
    <2>5. mid.view = w BY <2>1, EachKeepsTo, Tops
    <2>6. CASE TakesExit(Now[g].view, w, q) BY <1>12, <2>4, <2>5, <2>6 DEF TakesExit, Exit
    <2>7. ASSUME NEW x, x # Yield, Becomes(b, Fn(EvaluateName), Fiber, <<InterruptsChildren(x, q)>>), w = [Now[g].view EXCEPT !.interruptible = FALSE]
          PROVE /\ mid.top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<InterruptsChildren(x, q)>>] /\ mid.below = Nobody
                /\ mid.view = [Now[g].view EXCEPT !.interruptible = FALSE]
      BY <1>10, <2>1, <2>5, <2>7, LeavesOne DEF Becomes, Top1
    <2> QED BY <2>4, <2>6, <2>7
  <1>15. Step(Now[g], Now[g + 1], Made[g]) /\ g + 1 \in Nat /\ n < g + 1 BY <1>11, <1>13, <1>14, AloneStep
  <1>16. ASSUME NEW x, x # Yield, Now[g + 1].top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<InterruptsChildren(x, q)>>],
                Now[g + 1].below = Nobody, Now[g + 1].view = [Now[g].view EXCEPT !.interruptible = FALSE]
         PROVE  FirstTheChildren(g + 1, x, q)
    <2>1. /\ Stack(g + 1) = <<>> /\ Exit(Now[g + 1]) = Undefined /\ Now[g + 1].view.interruptible = FALSE
          /\ Now[g + 1].view.k__5f_yielded = Undefined
      BY <1>7, <1>10, <1>12, <1>16 DEF Stack, Exit
    <2>2. Stage(Now[g + 1], InterruptsChildren(x, q), 10) BY <1>16, <2>1 DEF Stage, Get, Given, Arg
    <2>3. Begins(g + 1, InterruptsChildren(x, q)) BY <1>15, <2>2 DEF Begins
    <2>4. NoExitYet(Now[g + 1])
      <3>1. Calling(Now[g + 1]) /\ Get(Now[g + 1].top, "k") = "enter" BY <1>16 DEF Calling, Get
      <3>2. ~YieldsExit(Now[g + 1].view) BY <2>1, FunctionsAreNoExits DEF YieldsExit
      <3> QED BY <1>15, <2>1, <3>1, <3>2, StartsWithout
    <2> QED BY <1>16, <2>1, <2>3, <2>4 DEF FirstTheChildren
  <1> QED BY <1>14, <1>15, <1>16
\* What ended with nothing below it is yielded as the exit.
LEMMA EndedYields ==
  ASSUME NEW n, NEW k, NEW p0, EndsWith(n, k, p0), Stack(n) = <<>>
  PROVE  \E p, q, r : /\ EndsWith(n, k, p) /\ ExitsWith(k, q, p) /\ r \in Nat /\ k < r /\ YieldsIt(Now[r], q) /\ Has(q, ExitKey) /\ q # Yield
  <1> DEFINE i == k + 1
             g == i + 1
  <1>1. /\ k \in Nat /\ i \in Nat /\ g \in Nat /\ g + 1 \in Nat /\ (g + 1) + 1 \in Nat /\ Arrives(Now[k]) /\ OutcomeOf(Now[k], p0)
        /\ HasStack(Now[k], <<>>) /\ ~CallOver(Now[k])
    BY StackNow, NoneArrive DEF EndsWith, Follows
  <1>2. PICK asked : /\ Get(Now[k].top, "saved") = <<asked>>
                     /\ (asked = AskValue /\ \E x : p0 = succeed(x)) \/ (asked = AskCause /\ \E c : p0 = FailCause(c))
    BY <1>1, Exits1, SuccessAsked, FailureAsked
  <1>3. Looking(Now[k], asked) BY <1>1, <1>2 DEF Looking, Arrives, Owner
  <1>4. ASSUME NEW mid, Step(Now[k], mid, Made[k])
        PROVE /\ Made[k] = <<>> /\ mid.top = [k |-> "done", out |-> [ret |-> Undefined]] /\ mid.below = Now[k].below
              /\ HasStack(mid, <<>>) /\ SameRegion(Now[k], mid)
    BY <1>1, <1>3, <1>4, FindsNone
  <1>5. /\ Now[i].top = [k |-> "done", out |-> [ret |-> Undefined]] /\ Now[i].below = Now[k].below /\ HasStack(Now[i], <<>>)
        /\ SameRegion(Now[k], Now[i])
    BY <1>1, <1>4, AloneStep
  <1>6. CASE \E x : p0 = succeed(x)
    <2>1. PICK x : p0 = succeed(x) BY <1>6
    <2>2. Searching(Now[k], AskValue, Givers, x) BY <1>1, <2>1, OneOutcome
    <2>3. Found1(Now[i], Givers, x, Undefined, <<>>, 2) BY <1>5, <2>2 DEF Found1, Answer, Searching, Waiting
    <2>4. ~CallOver(Now[i])
      <3>1. Get(Now[i].below.top, "k") = "wait" BY <2>3 DEF Found1, Answer, Waiting
      <3> QED BY <3>1, NotOver
    <2>5. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ Found1(mid, Givers, x, Undefined, <<>>, 1) BY <2>3, AnswerHeard
    <2>6. Found1(Now[g], Givers, x, Undefined, <<>>, 1) BY <1>1, <2>4, <2>5, AloneStep
    <2>7. ~CallOver(Now[g]) BY <2>6, NotOver DEF Found1, Hearing
    <2>8. \A mid : Step(Now[g], mid, Made[g]) => Made[g] = <<>> /\ YieldsIt(mid, succeed(x)) BY <2>6, SuccessYields
    <2>9. YieldsIt(Now[g + 1], succeed(x)) /\ k < g + 1 BY <1>1, <2>7, <2>8, AloneStep
    <2> QED BY <1>1, <2>1, <2>9, ExitsAre DEF ExitsWith
  <1>7. CASE \E c : p0 = FailCause(c)
    <2>1. PICK c0 : p0 = FailCause(c0) BY <1>7
    <2> DEFINE saved == Get(Now[k].below.top, "saved")
    <2>2. /\ Get(Now[k].below.top, "k") = "wait" /\ Get(Now[k].below.top, "of") = FailName /\ LoopWaits(Now[k].below.below)
          /\ (\E c : saved = <<c>>) \/ (\E c, ic : saved = <<c, ic>>)
      BY <1>1, <2>1, FailureOf1
    <2>3. PICK c : saved = <<c>> \/ \E ic : saved = <<c, ic>>
      <3>1. CASE \E c : saved = <<c>> BY <3>1
      <3>2. CASE \E c, ic : saved = <<c, ic>> BY <3>2
      <3> QED BY <2>2, <3>1, <3>2
    <2>4. ~CallOver(Now[i]) BY <1>5, <2>2, NotOver
    <2>5. ASSUME NEW mid, Step(Now[i], mid, Made[i])
          PROVE Made[i] = <<>> /\ Hears(mid, Undefined, c, <<>>) /\ mid.view = Now[i].view /\ Get(mid.top, "saved") = saved
      BY <1>5, <2>2, <2>3, <2>5, Returns DEF Hears, HasStack, Kept
    <2>6. Hears(Now[g], Undefined, c, <<>>) /\ Now[g].view = Now[i].view /\ Get(Now[g].top, "saved") = saved BY <1>1, <2>4, <2>5, AloneStep
    <2>7. (Calm(Now[g]) <=> ~Interrupted(Now[k].view)) /\ Now[g].view.k__5f_interruptedCause = Cause(k)
      BY <1>5, <2>6 DEF Calm, Interrupted, SameRegion, Cause
    <2>8. ~CallOver(Now[g]) BY <2>6, NotOver DEF Hears
    <2> DEFINE Heard(t) ==
          \/ Len(saved) = 1 /\ Calm(Now[g]) /\ YieldsIt(t, FailCause(c))
          \/ Len(saved) = 1 /\ ~Calm(Now[g]) /\ ConsidersNobody(t, c, Cause(k), FALSE)
          \/ Len(saved) = 2 /\ \E over : ConsidersNobody(t, c, saved[2], over)
    <2>9. ASSUME NEW mid, Step(Now[g], mid, Made[g]) PROVE Made[g] = <<>> /\ Heard(mid)
      <3>1. PICK s1, e1 : s1 = Now[g] /\ e1 = Made[g] OBVIOUS
      <3>2. Hears(s1, Undefined, c, <<>>) /\ Step(s1, mid, e1) BY <2>6, <2>9, <3>1
      <3>3. /\ e1 = <<>>
            /\ \/ Len(Get(s1.top, "saved")) = 1 /\ Calm(s1) /\ YieldsIt(mid, FailCause(c))
               \/ Len(Get(s1.top, "saved")) = 1 /\ ~Calm(s1) /\ ConsidersNobody(mid, c, s1.view.k__5f_interruptedCause, FALSE)
               \/ Len(Get(s1.top, "saved")) = 2 /\ \E over : ConsidersNobody(mid, c, Get(s1.top, "saved")[2], over)
        BY <3>2, FailHearsNone
      <3> QED BY <2>6, <2>7, <3>1, <3>3
    <2>10. Heard(Now[g + 1]) BY <1>1, <2>8, <2>9, AloneStep
    <2>11. k < g + 1 /\ k < (g + 1) + 1 BY <1>1
    <2>12. (Len(saved) = 1 => saved = <<c>>) /\ (Len(saved) = 2 => saved = <<c, saved[2]>>) BY <2>3
    <2>13. ASSUME NEW d, HasCause(Now[k].below, d) PROVE EndsWith(n, k, FailCause(d)) BY <2>1, <2>13, CausesAt
    <2>14. CASE Len(saved) = 1 /\ Calm(Now[g]) /\ YieldsIt(Now[g + 1], FailCause(c))
      <3>1. EndsWith(n, k, FailCause(c)) BY <2>12, <2>13, <2>14 DEF HasCause
      <3> QED BY <1>1, <2>11, <2>14, <3>1, ExitsAre DEF ExitsWith
    <2>15. ASSUME NEW ic, NEW over, ConsidersNobody(Now[g + 1], c, ic, over)
           PROVE \E d : YieldsIt(Now[(g + 1) + 1], FailCause(d)) /\ WithInterrupts(d, c, ic) /\ (over = FALSE => d = AddInterrupts(c, ic))
      <3>1. ~CallOver(Now[g + 1]) BY <2>15, NotOver DEF ConsidersNobody, Considers
      <3>2. PICK mid : Step(Now[g + 1], mid, Made[g + 1]) /\ (Now[(g + 1) + 1] = mid \/ (Made[g + 1] # <<>> /\ Touched(mid, Now[(g + 1) + 1])))
        BY <1>1, <3>1, MovesOn
      <3> QED BY <2>15, <3>2, NobodyLeft
    <2>16. CASE Len(saved) = 1 /\ ~Calm(Now[g]) /\ ConsidersNobody(Now[g + 1], c, Cause(k), FALSE)
      <3>1. EndsWith(n, k, FailCause(c)) BY <2>12, <2>13, <2>16 DEF HasCause
      <3>2. YieldsIt(Now[(g + 1) + 1], FailCause(AddInterrupts(c, Cause(k)))) BY <2>15, <2>16
      <3>3. ExitsWith(k, FailCause(AddInterrupts(c, Cause(k))), FailCause(c)) BY <2>7, <2>16 DEF ExitsWith
      <3> QED BY <1>1, <2>11, <3>1, <3>2, <3>3, ExitsAre
    <2>17. CASE Len(saved) = 2 /\ \E over : ConsidersNobody(Now[g + 1], c, saved[2], over)
      <3>1. PICK d : YieldsIt(Now[(g + 1) + 1], FailCause(d)) /\ WithInterrupts(d, c, saved[2]) BY <2>15, <2>17
      <3>2. HasCause(Now[k].below, d) BY <2>12, <2>17, <3>1 DEF HasCause
      <3>3. EndsWith(n, k, FailCause(d)) BY <2>13, <3>2
      <3> QED BY <1>1, <2>11, <3>1, <3>3, ExitsAre DEF ExitsWith
    <2> QED BY <2>10, <2>14, <2>16, <2>17
  <1> QED BY <1>1, <1>6, <1>7, Exits1

\* A fiber starts at n with nothing on its stack. When it has an exit, at m, what it started
\* with has ended, and the exit is how that ended. If it had children then, what interrupts
\* them came first, and the same holds from there on.
THEOREM ExitContract ==
  ASSUME NEW n \in Nat, NEW m \in Nat, n <= m, Stack(n) = <<>>, NoExitYet(Now[n]), Exit(Now[m]) # Undefined
  PROVE  \E k, p : /\ EndsWith(n, k, p) /\ k < m
                   /\ \/ ExitsWith(k, Exit(Now[m]), p)
                      \/ \E j, x, q : k < j /\ j < m /\ ExitsWith(k, q, p) /\ FirstTheChildren(j, x, q)
  <1> DEFINE S == {j \in Nat : n <= j /\ j < m /\ Comes(n, j)}
  <1>1. \E j \in n..(m - 1) : Comes(n, j)
    <2>1. m - n \in Nat /\ n + (m - n) = m OBVIOUS
    <2>2. (\A j \in n..(m - 1) : ~Comes(n, j)) => NoExitYet(Now[m]) BY <2>1, NoExitUntil
    <2> QED BY <2>2 DEF NoExitYet
  <1>2. S \in SUBSET Nat /\ \E j \in S : TRUE
    <2>1. PICK j \in n..(m - 1) : Comes(n, j) BY <1>1
    <2>2. j \in S BY <2>1
    <2> QED BY <2>2
  <1>3. PICK k \in S : \A j \in S : k <= j
    <2> HIDE DEF S
    <2> QED BY <1>2, Least
  <1>4. \A j \in n..(k - 1) : ~Comes(n, j)
    <2>1. ASSUME NEW j \in n..(k - 1), Comes(n, j) PROVE FALSE
      <3>1. j \in S /\ j < k BY <1>3, <2>1
      <3>2. k <= j BY <1>3, <3>1
      <3> QED BY <1>3, <2>1, <3>1, <3>2
    <2> QED BY <2>1
  <1>5. Follows(n, k) /\ Arrives(Now[k]) /\ k \in Nat /\ k < m BY <1>3, <1>4 DEF Follows, Comes
  <1>6. PICK p0 : EndsWith(n, k, p0) BY <1>5, Brings DEF EndsWith
  <1> HIDE DEF S
  <1>7. PICK p, q, r1 : /\ EndsWith(n, k, p) /\ ExitsWith(k, q, p) /\ r1 \in Nat /\ k < r1 /\ YieldsIt(Now[r1], q) /\ Has(q, ExitKey) /\ q # Yield
    BY <1>6, EndedYields
  <1>8. PICK j \in Nat : r1 < j /\ (Exit(Now[j]) = q \/ \E x : FirstTheChildren(j, x, q)) BY <1>7, YieldedExits
  <1>9. ASSUME NEW i \in Nat, m <= i PROVE Exit(Now[i]) = Exit(Now[m])
    <2>1. i - m \in Nat /\ m + (i - m) = i BY <1>9
    <2> QED BY <2>1, ExitIsKept
  <1>10. CASE Exit(Now[j]) = q
    <2>1. q # Undefined BY <1>7, NoFields DEF Has
    <2>2. CASE m <= j BY <1>5, <1>7, <1>9, <1>10, <2>2
    <2>3. CASE j <= m
      <3>1. m - j \in Nat /\ j + (m - j) = m BY <2>3
      <3>2. Exit(Now[m]) = q BY <1>10, <2>1, <3>1, ExitIsKept
      <3> QED BY <1>5, <1>7, <3>2
    <2> QED BY <2>2, <2>3
  <1>11. ASSUME NEW x, FirstTheChildren(j, x, q) PROVE j < m
    <2>1. Exit(Now[j]) = Undefined BY <1>11 DEF FirstTheChildren, NoExitYet
    <2>2. ~(m <= j) BY <1>9, <2>1
    <2> QED BY <2>2
  <1> QED BY <1>5, <1>7, <1>8, <1>10, <1>11
\* A fiber, from its first moment.
LEMMA FromTheStart == Stack(0) = <<>> /\ NoExitYet(Now[0])
  <1>1. PICK x : Starts(Now[0], x) BY FiberLives
  <1>2. Calling(Now[0]) /\ Get(Now[0].top, "k") = "enter" BY <1>1 DEF Starts, Calling, Get
  <1>3. ~YieldsExit(Now[0].view) /\ Exit(Now[0]) = Undefined BY FiberLives, FunctionsAreNoExits DEF YieldsExit
  <1>4. NoExitYet(Now[0]) BY <1>2, <1>3, StartsWithout
  <1> QED BY <1>4, FiberLives
\* The exit of a fiber that never had children to interrupt is how its effect ended.
THEOREM ExitIsTheOutcome ==
  ASSUME NEW m \in Nat, Exit(Now[m]) # Undefined, \A j, x, q : ~FirstTheChildren(j, x, q)
  PROVE  \E k, p : EndsWith(0, k, p) /\ k < m /\ ExitsWith(k, Exit(Now[m]), p)
  <1>1. 0 <= m OBVIOUS
  <1> QED BY <1>1, FromTheStart, ExitContract
LEMMA GivesExitAnswers == \A v, e, i, x, args, out :
  Answers(v, e) /\ i \in DOMAIN e /\ e[i] = [fn |-> GivesExit(x), args |-> args, out |-> out] => out = [ret |-> x]
  <1> SUFFICES ASSUME NEW v, NEW e, NEW i \in DOMAIN e, NEW x, NEW args, NEW out, Answers(v, e),
                      e[i] = [fn |-> GivesExit(x), args |-> args, out |-> out]
               PROVE out = [ret |-> x]
    OBVIOUS
  <1> DEFINE a == [k |-> "enter", fn |-> GivesExit(x), self |-> Undefined, args |-> args]
  <1>1. Owner(a) = "effect/internal/effect#fiberInterruptChildren.fn1" BY OwnerOf DEF GivesExit
  <1>2. e[i].fn = GivesExit(x) /\ e[i].args = args /\ e[i].out = out OBVIOUS
  <1>3. PICK b, w : Does(a, v, b, w, <<>>) /\ b = <<[k |-> "done", out |-> out]>> BY <1>1, <1>2 DEF Answers, Computes
  <1>4. GivesTheExit(a, v, b, w, <<>>) BY <1>1, <1>3, Does_effect_fiberInterruptChildren_fn1
  <1>5. PICK y : /\ Get(a, "fn") = Closure("effect/internal/effect#fiberInterruptChildren.fn1", <<y>>)
                 /\ b = <<[k |-> "done", out |-> [ret |-> y]]>>
    BY <1>4 DEF GivesTheExit, Computed, Hands, Gives
  <1>6. GivesExit(x) = Closure("effect/internal/effect#fiberInterruptChildren.fn1", <<y>>) BY <1>5 DEF Get
  <1>7. y = x BY <1>6, ClosureKeeps DEF GivesExit
  <1> QED BY <1>3, <1>5, <1>7
\* What interrupts the children and then ends with a success, ends with the exit the fiber
\* had before. By the contract of flatMap.
LEMMA AfterTheChildren ==
  ASSUME NEW j, NEW x, NEW q, NEW k, NEW v, FirstTheChildren(j, x, q), EndsWith(j, k, succeed(v)), (\E u : q = succeed(u)) \/ (\E c : q = FailCause(c))
  PROVE  q = succeed(v)
  <1>1. FlatMapDoes(j, x, GivesExit(q)) BY FlatMapContract DEF FirstTheChildren, InterruptsChildren
  <1>2. ~CutShort(j) BY CutShortFails
  <1>3. PICK i : FlatMapRuns(j, i, x, GivesExit(q)) BY <1>1, <1>2 DEF FlatMapDoes
  <1>4. PICK l, p : EndsWith(i, l, p) BY <1>3, PartEnds DEF FlatMapRuns, RunsFor
  <1>5. ASSUME NEW c, p = FailCause(c) PROVE FALSE
    <2>1. PICK m : EndsWith(j, m, FailCause(c)) BY <1>3, <1>4, <1>5 DEF FlatMapRuns, FailsWith
    <2>2. m = k BY <2>1, EndsOnce
    <2> QED BY <2>1, <2>2, OneOutcome, NotBothExits DEF EndsWith
  <1>6. PICK u : EndsWith(i, l, succeed(u)) BY <1>4, <1>5, Exits1
  <1>7. PICK h, out : CalledOnce(l, GivesExit(q), <<u>>, out, h) /\ \A y : Makes(out, y) => RunsAs(j, h, y) BY <1>3, <1>6 DEF FlatMapRuns, ThenRuns
  <1>8. PICK g \in Nat : Made[g] = <<Call(GivesExit(q), <<u>>, out)>> BY <1>7 DEF CalledOnce, CalledJust
  <1>9. out = [ret |-> q]
    <2>1. 1 \in DOMAIN Made[g] /\ Made[g][1] = [fn |-> GivesExit(q), args |-> <<u>>, out |-> out] BY <1>8 DEF Call
    <2> QED BY <2>1, MadeAnswers, GivesExitAnswers
  <1>10. RunsAs(j, h, q) BY <1>7, <1>9, ExitsAre DEF Makes
  <1>11. Begins(h, q) /\ EndsWith(h, k, succeed(v)) BY <1>10, EndsAfter DEF RunsAs
  <1>12. ASSUME NEW c, q = FailCause(c) PROVE FALSE BY <1>11, <1>12, FailuresFail
  <1>13. ASSUME NEW y, q = succeed(y) PROVE q = succeed(v)
    <2>1. ~CutShort(h) BY <1>11, CutShortFails
    <2>2. PICK m : EndsWith(h, m, succeed(y)) BY <1>11, <1>13, <2>1, SucceedContract
    <2>3. m = k BY <1>11, <2>2, EndsOnce
    <2> QED BY <1>11, <1>13, <2>2, <2>3, OneOutcome DEF EndsWith
  <1> QED BY <1>12, <1>13
\* Children or not: a fiber exits with a success only when its effect ended with that one.
THEOREM ExitSucceeds ==
  ASSUME NEW m \in Nat, NEW v, Exit(Now[m]) = succeed(v) PROVE \E k : EndsWith(0, k, succeed(v)) /\ k < m
  <1> DEFINE Bad(n) == n \in Nat /\ n <= m /\ Stack(n) = <<>> /\ NoExitYet(Now[n]) /\ ~\E k : EndsWith(n, k, succeed(v)) /\ k < m
             S == {d \in Nat : \E n \in Nat : Bad(n) /\ d = m - n}
  <1>1. SUFFICES ASSUME Bad(0) PROVE FALSE BY FromTheStart
  <1>2. S \in SUBSET Nat /\ m \in S BY <1>1
  <1>3. PICK d \in S : \A i \in S : d <= i
    <2> HIDE DEF S
    <2> QED BY <1>2, Least
  <1>4. PICK n \in Nat : Bad(n) /\ d = m - n BY <1>3
  <1>5. succeed(v) # Undefined BY ExitsAre, NoFields DEF Has
  <1>6. PICK k, p : /\ EndsWith(n, k, p) /\ k < m
                    /\ \/ ExitsWith(k, Exit(Now[m]), p)
                       \/ \E j, x, q : k < j /\ j < m /\ ExitsWith(k, q, p) /\ FirstTheChildren(j, x, q)
    BY <1>4, <1>5, ExitContract
  <1>7. \A q : ExitsWith(k, q, p) /\ q = succeed(v) => p = succeed(v) BY NotBothExits DEF ExitsWith
  <1>8. CASE ExitsWith(k, Exit(Now[m]), p) BY <1>4, <1>6, <1>7, <1>8
  <1>9. ASSUME NEW j, NEW x, NEW q, k < j, j < m, ExitsWith(k, q, p), FirstTheChildren(j, x, q) PROVE FALSE
    <2>1. j \in Nat /\ n < j
      <3>1. k \in Nat /\ n <= k BY <1>6 DEF EndsWith, Follows
      <3>2. j \in Nat BY <1>9 DEF FirstTheChildren, Begins
      <3> QED BY <1>9, <3>1, <3>2
    <2>2. ~Bad(j)
      <3>1. ASSUME Bad(j) PROVE FALSE
        <4>1. m - j \in S /\ m - j < d BY <1>4, <1>9, <2>1, <3>1
        <4>2. d <= m - j
          <5> HIDE DEF S
          <5> QED BY <1>3, <4>1
        <4> QED BY <1>4, <2>1, <4>1, <4>2
      <3> QED BY <3>1
    <2>3. PICK l : EndsWith(j, l, succeed(v)) BY <1>9, <2>1, <2>2 DEF FirstTheChildren
    <2>4. (\E u : q = succeed(u)) \/ (\E c : q = FailCause(c)) BY <1>6, <1>9, Exits1 DEF ExitsWith
    <2>5. q = succeed(v) BY <1>9, <2>3, <2>4, AfterTheChildren
    <2> QED BY <1>4, <1>6, <1>7, <1>9, <2>5
  <1> QED BY <1>6, <1>8, <1>9
\* So a fiber that runs forever(x) has no exit, unless a turn of x failed or the fiber was
\* interrupted.
THEOREM ForeverNeverExits ==
  ASSUME NEW x, x # Yield, Begins(0, forever(x)), NEW m \in Nat, Exit(Now[m]) # Undefined
  PROVE  CutInside(0) \/ \E k, j, c : TurnOf(0, x, k) /\ EndsWith(k, j, FailCause(c))
  <1>1. 0 <= m OBVIOUS
  <1>2. \E k, p : EndsWith(0, k, p) BY <1>1, FromTheStart, ExitContract
  <1> QED BY <1>2, ForeverContract DEF ForeverDoes
====
