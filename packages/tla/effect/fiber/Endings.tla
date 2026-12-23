---- MODULE Endings ----
\* How an effect ends: succeed(x) and a failure end with themselves, and nothing that an
\* interrupt took the place of ends with a success.
EXTENDS Turns

\* x is evaluated at n.
IsEvaluated(n, x) == n \in Nat /\ Evaluating(Now[n], x) /\ Undisturbed(Now[n])
\* What started at n is cut short: an interrupt took its place, or the fiber stopped for
\* good.
CutShort(n) == InterruptTakes(n) \/ StaysStopped(n)
LEMMA CutBefore == \A n, k : Follows(n, k) /\ CutShort(k) => CutShort(n)
  BY StoppedBefore, InterruptedBefore DEF CutShort

LEMMA TurnComes ==
  ASSUME NEW n \in Nat, NEW x, Stage(Now[n], x, 6), IsResuming(Now[n].top) # FALSE
  PROVE  (Follows(n, n + 1) /\ IsEvaluated(n + 1, x)) \/ InterruptTakes(n)
  <1>1. /\ Follows(n, n + 1) /\ n + 1 \in Nat /\ Evaluating(Now[n + 1], Current(Now[n].top, Now[n].view)) /\ Undisturbed(Now[n + 1])
        /\ Cause(n + 1) = Cause(n)
    BY LoopTurns DEF Undisturbed
  <1>2. CASE Undisturbed(Now[n])
    <2>1. Current(Now[n].top, Now[n].view) = x BY <1>2 DEF Current, Stage, AboutToRun, Undisturbed
    <2> QED BY <1>1, <2>1 DEF IsEvaluated
  <1>3. CASE ~Undisturbed(Now[n])
    <2>1. Now[n].view.k__5f_deferredInterrupt = TRUE BY <1>3, Always DEF Typed, Undisturbed
    <2>2. Current(Now[n].top, Now[n].view) = FailCause(Cause(n)) BY <2>1 DEF Current, Cause
    <2>3. Begins(n + 1, FailCause(Cause(n))) BY <1>1, <2>2 DEF Begins, Stage, Undisturbed
    <2>4. n < n + 1 /\ n \in n..(n + 1) OBVIOUS
    <2> QED BY <1>1, <2>3, <2>4 DEF InterruptTakes
  <1> QED BY <1>2, <1>3
LEMMA TurnComesLater ==
  ASSUME NEW n \in Nat, NEW x, Stage(Now[n], x, 6)
  PROVE  (Undisturbed(Now[n]) /\ \E k : Follows(n, k) /\ IsEvaluated(k, x)) \/ CutShort(n)
  <1> DEFINE cur == Current(Now[n].top, Now[n].view)
  <1>1. CASE Evaluating(Now[n + 1], cur) /\ Now[n + 1].view.k__5f_deferredInterrupt = FALSE /\ Cause(n + 1) = Cause(n)
    <2>1. Follows(n, n + 1) /\ n + 1 \in Nat BY LoopTurns
    <2>2. CASE Undisturbed(Now[n])
      <3>1. cur = x BY <2>2 DEF Current, Stage, AboutToRun, Undisturbed
      <3> QED BY <1>1, <2>1, <2>2, <3>1 DEF IsEvaluated, Undisturbed
    <2>3. CASE ~Undisturbed(Now[n])
      <3>1. Now[n].view.k__5f_deferredInterrupt = TRUE BY <2>3, Always DEF Typed, Undisturbed
      <3>2. cur = FailCause(Cause(n)) BY <3>1 DEF Current, Cause
      <3>3. Begins(n + 1, FailCause(Cause(n))) BY <1>1, <2>1, <3>2 DEF Begins, Stage
      <3>4. n < n + 1 /\ n \in n..(n + 1) OBVIOUS
      <3> QED BY <2>1, <3>3, <3>4 DEF InterruptTakes, CutShort
    <2> QED BY <2>2, <2>3
  <1>2. CASE /\ Now[n + 1].top = [k |-> "done", out |-> [ret |-> Yield]] /\ Now[n + 1].below = Now[n].below
             /\ \E i \in DOMAIN Made[n] : Get(Made[n][i], "args")[1] = TaskOf(TRUE, cur)
    <2>1. Follows(n, n + 1) /\ n + 1 \in Nat /\ n < n + 1 BY LoopTurns
    <2>2. Looping(Now[n + 1])
      <3>1. EvaluateWaits(Now[n].below)
        <4>1. Get(Now[n].top, "k") = "head" /\ Owner(Now[n].top) = LoopName BY DEF Stage, AboutToRun, Owner
        <4>2. ~Finished(Now[n].top) BY <4>1, KindOf
        <4> QED BY <4>1, <4>2, Always, NobodyIsNot DEF Good, Sound, Placed, Bottom, LoopName, EvaluateName
      <3> QED BY <1>2, <3>1 DEF Looping, Finished
    <2>3. \A j \in (n + 1)..(n + 1) : Stopping(Now[j]) BY <1>2 DEF Stopping, Get
    <2>4. ASSUME NEW k \in Nat, n < k, Follows(n, k), Stage(Now[k], cur, 10), Now[k].view.k__5f_autoYielded = TRUE
          PROVE  (Undisturbed(Now[n]) /\ \E i : Follows(n, i) /\ IsEvaluated(i, x)) \/ CutShort(n)
      <3>1. CASE Undisturbed(Now[n])
        <4>1. cur = x BY <3>1 DEF Current, Stage, AboutToRun, Undisturbed
        <4>2. Stage(Now[k + 1], x, 9) /\ Follows(k, k + 1) /\ Now[k + 1].view.k__5f_autoYielded = TRUE BY <2>4, <4>1, EvaluateTells
        <4>3. k + 1 \in Nat /\ (k + 1) + 1 \in Nat OBVIOUS
        <4>4. /\ Stage(Now[(k + 1) + 1], x, 6) /\ Follows(k + 1, (k + 1) + 1) /\ IsResuming(Now[(k + 1) + 1].top) = TRUE
          BY <4>2, <4>3, LoopStarts
        <4>5. Follows(n, (k + 1) + 1) BY <2>4, <4>2, <4>4, FollowsOn
        <4>6. (\E i : Follows((k + 1) + 1, i) /\ IsEvaluated(i, x)) \/ InterruptTakes((k + 1) + 1) BY <4>3, <4>4, TurnComes
        <4> QED BY <3>1, <4>5, <4>6, FollowsOn, CutBefore DEF CutShort
      <3>2. CASE ~Undisturbed(Now[n])
        <4>1. Now[n].view.k__5f_deferredInterrupt = TRUE BY <3>2, Always DEF Typed, Undisturbed
        <4>2. cur = FailCause(Cause(n)) BY <4>1 DEF Current, Cause
        <4>3. Begins(k, FailCause(Cause(n))) /\ n \in n..k BY <2>4, <4>2 DEF Begins
        <4> QED BY <2>4, <4>3 DEF InterruptTakes, CutShort
      <3> QED BY <3>1, <3>2
    <2> HIDE DEF cur
    <2> QED BY <1>2, <2>1, <2>2, <2>3, <2>4, StopsFor DEF CutShort
  <1> QED BY <1>1, <1>2, LoopTurns
\* An interrupt that is pending at a turn comes first.
LEMMA TurnInterrupted == ASSUME NEW n \in Nat, NEW x, Stage(Now[n], x, 6), ~Undisturbed(Now[n]) PROVE CutShort(n)
  BY TurnComesLater
\* An effect that starts is evaluated, or cut short before.
THEOREM GetsItsTurn == ASSUME NEW n, NEW x, Begins(n, x) PROVE (\E k : Follows(n, k) /\ IsEvaluated(k, x)) \/ CutShort(n)
  <1> DEFINE Goal(m) == (\E k : Follows(m, k) /\ IsEvaluated(k, x)) \/ CutShort(m)
  <1>0. n \in Nat BY DEF Begins
  <1>1. \A m, k : Follows(m, k) /\ Goal(k) => Goal(m) BY FollowsOn, CutBefore
  <1>2. \A m \in Nat : Stage(Now[m], x, 6) => Goal(m) BY TurnComesLater
  <1>3. \A m \in Nat : m + 1 \in Nat OBVIOUS
  <1>4. \A m \in Nat : Stage(Now[m], x, 5) => Goal(m) BY FollowsItself DEF Stage, IsEvaluated, Undisturbed
  <1> HIDE DEF Goal
  <1>5. \A m \in Nat : Stage(Now[m], x, 7) => Goal(m)
    <2>1. \A m \in Nat : Stage(Now[m], x, 7) => Stage(Now[m + 1], x, 7 - 1) /\ Follows(m, m + 1) BY ComesBack
    <2>2. 7 - 1 = 6 OBVIOUS
    <2> QED BY <1>1, <1>2, <1>3, <2>1, <2>2
  <1>6. \A m \in Nat : Stage(Now[m], x, 8) => Goal(m)
    <2>1. \A m \in Nat : Stage(Now[m], x, 8) => Stage(Now[m + 1], x, 8 - 1) /\ Follows(m, m + 1) BY ComesBack
    <2>2. 8 - 1 = 7 OBVIOUS
    <2> QED BY <1>1, <1>5, <1>3, <2>1, <2>2
  <1>7. \A m \in Nat : Stage(Now[m], x, 9) => Goal(m) BY <1>1, <1>2, <1>3, LoopStarts
  <1>8. \A m \in Nat : Stage(Now[m], x, 10) => Goal(m) BY <1>1, <1>3, <1>7, EvaluateTells
  <1>9. PICK r \in 5..10 : Stage(Now[n], x, r) BY DEF Begins
  <1>10. r = 5 \/ r = 6 \/ r = 7 \/ r = 8 \/ r = 9 \/ r = 10 OBVIOUS
  <1>11. Goal(n) BY <1>0, <1>2, <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, <1>10
  <1> QED BY <1>11 DEF Goal

\* A step that calls nothing outside.
LEMMA AloneStep == ASSUME NEW n \in Nat, ~CallOver(Now[n]), \A mid : Step(Now[n], mid, Made[n]) => Made[n] = <<>>
                   PROVE  Step(Now[n], Now[n + 1], Made[n]) /\ Made[n] = <<>>
  BY MovesOn
LEMMA StackNow == \A n \in Nat : HasStack(Now[n], Stack(n))
  BY Always DEF Good, Fields, HasStack, IsFiber, Stack
LEMMA ArrivedWith ==
  /\ \A s, x : Searching(s, AskValue, Givers, x) => OutcomeOf(s, succeed(x))
  /\ \A s, c : Searching(s, AskCause, Fails, c) => OutcomeOf(s, FailCause(c))
  BY DEF OutcomeOf
LEMMA AskingEnds ==
  ASSUME NEW n \in Nat, NEW asked, NEW who, NEW x, Asking(Now[n], asked, who, x), Undisturbed(Now[n])
  PROVE  Follows(n, n + 1) /\ Arrives(Now[n + 1]) /\ Searching(Now[n + 1], asked, who, x) /\ Made[n] = <<>>
  <1>1. HasStack(Now[n], Stack(n)) BY StackNow
  <1>2. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY KindOf DEF Asking, CallOver, Arrives, Asked1
  <1>a. Asked1(Now[n], asked) BY DEF Asking
  <1>0. \A mid : Step(Now[n], mid, Made[n]) => Made[n] = <<>> BY <1>1, <1>a, SearchStarts
  <1>3. Step(Now[n], Now[n + 1], Made[n]) /\ Made[n] = <<>> BY <1>0, <1>2, AloneStep
  <1>4. Searching(Now[n + 1], asked, who, x) /\ HasStack(Now[n + 1], Stack(n)) BY <1>1, <1>a, <1>3, SearchStarts DEF Asking, Searching
  <1>5. Follows(n, n + 1) BY <1>2, <1>4, FollowsOne DEF HasStack, Stack
  <1>6. Arrives(Now[n + 1]) BY <1>4 DEF Searching, Arrives, Owner, Looking
  <1> QED BY <1>3, <1>4, <1>5, <1>6
\* succeed(x) and a failure end with themselves.
LEMMA SucceedEnds == ASSUME NEW n, NEW x, IsEvaluated(n, succeed(x)) PROVE \E m : EndsWith(n, m, succeed(x))
  <1>1. n \in Nat /\ n + 1 \in Nat /\ HasStack(Now[n], Stack(n)) /\ Evaluating(Now[n], succeed(x)) BY StackNow DEF IsEvaluated
  <1>2. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY <1>1, NotOver DEF Evaluating, Arrives, Get
  <1>3. Step(Now[n], Now[n + 1], Made[n]) BY <1>1, <1>2, SuccessAsks, AloneStep
  <1>4. /\ Asking(Now[n + 1], AskValue, Givers, x) /\ HasStack(Now[n + 1], Stack(n)) /\ SameRegion(Now[n], Now[n + 1])
    BY <1>1, <1>3, SuccessAsks
  <1>5. Undisturbed(Now[n + 1]) BY <1>4 DEF IsEvaluated, SameRegion, Undisturbed
  <1>6. EndsWith(n + 1, (n + 1) + 1, succeed(x)) BY <1>1, <1>4, <1>5, AskingEnds, ArrivedWith DEF EndsWith
  <1>7. Follows(n, n + 1) BY <1>1, <1>2, <1>4, FollowsOne DEF HasStack, Stack
  <1> QED BY <1>6, <1>7, EndsAfter
LEMMA FailEnds == ASSUME NEW n, NEW c, IsEvaluated(n, FailCause(c)) PROVE \E m : EndsWith(n, m, FailCause(c))
  <1>1. n \in Nat /\ n + 1 \in Nat /\ HasStack(Now[n], Stack(n)) /\ Evaluating(Now[n], FailCause(c)) BY StackNow DEF IsEvaluated
  <1>2. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY <1>1, NotOver DEF Evaluating, Arrives, Get
  <1>3. Step(Now[n], Now[n + 1], Made[n]) BY <1>1, <1>2, FailureAsks, AloneStep
  <1>4. /\ Asking(Now[n + 1], AskCause, Fails, c) /\ HasStack(Now[n + 1], Stack(n)) /\ SameRegion(Now[n], Now[n + 1])
    BY <1>1, <1>3, FailureAsks
  <1>5. Undisturbed(Now[n + 1]) BY <1>4 DEF IsEvaluated, SameRegion, Undisturbed
  <1>6. EndsWith(n + 1, (n + 1) + 1, FailCause(c)) BY <1>1, <1>4, <1>5, AskingEnds, ArrivedWith DEF EndsWith
  <1>7. Follows(n, n + 1) BY <1>1, <1>2, <1>4, FollowsOne DEF HasStack, Stack
  <1> QED BY <1>6, <1>7, EndsAfter
THEOREM SucceedContract == ASSUME NEW n, NEW x, Begins(n, succeed(x)) PROVE (\E m : EndsWith(n, m, succeed(x))) \/ CutShort(n)
  BY GetsItsTurn, SucceedEnds, EndsAfter
THEOREM FailContract == ASSUME NEW n, NEW c, Begins(n, FailCause(c)) PROVE (\E m : EndsWith(n, m, FailCause(c))) \/ CutShort(n)
  BY GetsItsTurn, FailEnds, EndsAfter

\* A success is no failure.
LEMMA NotBothExits == \A x, c : succeed(x) # FailCause(c)
  <1>1. Fn(ExitName) # Fn("effect/internal/core#exitFailCause.[evaluate]")
    <2>1. ExitName # "effect/internal/core#exitFailCause.[evaluate]" BY DEF ExitName
    <2> QED BY <2>1, NameOf
  <1> QED BY <1>1, SuccessIsEffect, FailCauseIsEffect
LEMMA OneOutcome == \A s, x : OutcomeOf(s, succeed(x)) =>
  Searching(s, AskValue, Givers, x) /\ \A o : OutcomeOf(s, o) => o = succeed(x)
  <1>1. AskValue # AskCause BY DEF AskValue, AskCause
  <1> QED BY <1>1, NotBothExits, SuccessKeeps DEF OutcomeOf, Searching, Waiting, Looking
\* So what started as a failure never ends with a success, however often it is
\* interrupted on the way, and neither does what an interrupt took the place of.
LEMMA FailuresFail == ASSUME NEW n, NEW c, NEW m, NEW x, Begins(n, FailCause(c)), EndsWith(n, m, succeed(x)) PROVE FALSE
  <1> DEFINE S == {i \in Nat : i <= m /\ (\E d : Begins(i, FailCause(d))) /\ EndsWith(i, m, succeed(x))}
             T == {j \in Nat : \E i \in S : j = m - i}
  <1>1. n \in Nat /\ m \in Nat /\ n \in S BY DEF Begins, EndsWith, Follows
  <1>2. T \in SUBSET Nat OBVIOUS
  <1>3. m - n \in T BY <1>1
  <1>4. PICK j \in T : \A i \in T : j <= i
    <2> HIDE DEF T
    <2> QED BY <1>2, <1>3, Least
  <1>5. PICK i \in S : j = m - i BY <1>4
  <1>6. PICK d : Begins(i, FailCause(d)) BY <1>5
  <1>7. i \in Nat /\ i <= m /\ EndsWith(i, m, succeed(x)) BY <1>5
  <1>8. CASE \E k : EndsWith(i, k, FailCause(d))
    <2>1. PICK k : EndsWith(i, k, FailCause(d)) BY <1>8
    <2>2. k = m BY <1>7, <2>1, EndsOnce
    <2> QED BY <1>7, <2>1, <2>2, OneOutcome, NotBothExits DEF EndsWith
  <1>9. CASE InterruptTakes(i)
    <2>1. PICK k, a : Follows(i, k) /\ i < k /\ Begins(k, FailCause(a)) BY <1>9 DEF InterruptTakes
    <2>2. EndsWith(k, m, succeed(x)) BY <1>7, <2>1, EndsAfter
    <2>3. k \in Nat /\ k <= m BY <2>1, <2>2 DEF EndsWith, Follows
    <2>4. k \in S BY <2>1, <2>2, <2>3
    <2>5. m - k \in T /\ m - k < j BY <1>1, <1>5, <1>7, <2>1, <2>3, <2>4
    <2> QED BY <1>2, <1>4, <2>5
  <1> QED BY <1>6, <1>7, <1>8, <1>9, FailContract DEF CutShort, StaysStopped
THEOREM CutShortFails == \A n, m, x : CutShort(n) => ~EndsWith(n, m, succeed(x))
  <1> SUFFICES ASSUME NEW n, NEW m, NEW x, CutShort(n), EndsWith(n, m, succeed(x)) PROVE FALSE OBVIOUS
  <1>1. InterruptTakes(n) BY DEF CutShort, StaysStopped
  <1>2. PICK k, c : Follows(n, k) /\ Begins(k, FailCause(c)) BY <1>1 DEF InterruptTakes
  <1>3. EndsWith(k, m, succeed(x)) BY <1>2, EndsAfter
  <1> QED BY <1>2, <1>3, FailuresFail

\* Nothing outside is called from n until m.
NoCalls(n, m) == \A j \in n..(m - 1) : Made[j] = <<>>
LEMMA NoCallsOn == \A n, k, m : n \in Nat /\ k \in Nat /\ m \in Nat /\ NoCalls(n, k) /\ NoCalls(k, m) => NoCalls(n, m)
  <1> SUFFICES ASSUME NEW n \in Nat, NEW k \in Nat, NEW m \in Nat, NoCalls(n, k), NoCalls(k, m), NEW j \in n..(m - 1) PROVE Made[j] = <<>>
    BY DEF NoCalls
  <1>1. j \in n..(k - 1) \/ j \in k..(m - 1) OBVIOUS
  <1> QED BY <1>1 DEF NoCalls
LEMMA NoCallsOne == \A n \in Nat : Made[n] = <<>> => NoCalls(n, n + 1)
  BY DEF NoCalls

\* A success on its way ends what it is the success of, unless an interrupt comes first.
LEMMA AskingArrives ==
  ASSUME NEW n \in Nat, NEW x, Asking(Now[n], AskValue, Givers, x)
  PROVE  (\E m : EndsWith(n, m, succeed(x))) \/ InterruptTakes(n)
  <1>1. HasStack(Now[n], Stack(n)) /\ n + 1 \in Nat BY StackNow
  <1>2. CASE Undisturbed(Now[n])
    <2>1. EndsWith(n, n + 1, succeed(x)) BY <1>2, AskingEnds, ArrivedWith DEF EndsWith
    <2> QED BY <2>1
  <1>3. CASE ~Undisturbed(Now[n])
    <2>1. Now[n].view.k__5f_deferredInterrupt = TRUE /\ IsFiber(Now[n].view) BY <1>1, <1>3, Always DEF Typed, Undisturbed, HasStack
    <2>2. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY KindOf DEF Asking, CallOver, Arrives, Asked1
    <2>3. \A mid : Step(Now[n], mid, Made[n]) => Found1(mid, Givers, x, InterruptCont, Stack(n), 2) /\ Made[n] = <<>>
      BY <2>1, InterruptAnswers DEF Stack
    <2>4. Found1(Now[n + 1], Givers, x, InterruptCont, Stack(n), 2) BY <2>2, <2>3, AloneStep
    <2>5. Get(Now[n + 1].top, "k") = "done" /\ LoopWaits(Now[n + 1].below.below) /\ Get(Now[n + 1].below.top, "k") = "wait"
      BY <2>4 DEF Found1, Answer, Waiting, Get
    <2>6. ~CallOver(Now[n + 1]) /\ ~Arrives(Now[n + 1]) BY <2>5, NotOver DEF Arrives
    <2>7. \A mid : Step(Now[n + 1], mid, Made[n + 1]) => Found1(mid, Givers, x, InterruptCont, Stack(n), 1) /\ Made[n + 1] = <<>>
      BY <2>4, AnswerHeard
    <2> DEFINE i == (n + 1) + 1
    <2>8. i \in Nat /\ Found1(Now[i], Givers, x, InterruptCont, Stack(n), 1) BY <1>1, <2>6, <2>7, AloneStep
    <2>9. Get(Now[i].top, "k") = "resume" /\ LoopWaits(Now[i].below) BY <2>8 DEF Found1, Hearing
    <2>10. ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <2>9, NotOver DEF Arrives
    <2>11. InterruptCont # Undefined
      <3>1. "k__7e_effect_2f_Effect_2f_successCont" \in DOMAIN InterruptCont BY DEF InterruptCont
      <3> QED BY <3>1, NoFields
    <2>12. \A mid : Step(Now[i], mid, Made[i]) => GivenSuccess(mid, InterruptCont, x) /\ HasStack(mid, Stack(n)) /\ Made[i] = <<>>
      BY <2>8, <2>11, SuccessHanded
    <2>13. i + 1 \in Nat /\ GivenSuccess(Now[i + 1], InterruptCont, x) /\ HasStack(Now[i + 1], Stack(n)) BY <2>8, <2>10, <2>12, AloneStep
    <2>14. ~CallOver(Now[i + 1]) /\ ~Arrives(Now[i + 1]) BY <2>13, NotOver DEF GivenSuccess, Arrives
    <2>15. \A mid : Step(Now[i + 1], mid, Made[i + 1]) => IsNext(mid, FailCause(Cause(i + 1)), Stack(n)) /\ Made[i + 1] = <<>>
      BY <2>13, InterruptReplaces DEF Cause
    <2>16. IsNext(Now[(i + 1) + 1], FailCause(Cause(i + 1)), Stack(n)) BY <2>13, <2>14, <2>15, AloneStep
    <2>17. Follows(n, n + 1) /\ Follows(n + 1, i) /\ Follows(i, i + 1) /\ Follows(i + 1, (i + 1) + 1)
      <3>1. Stack(n + 1) = Stack(n) /\ Stack(i) = Stack(n) /\ Stack(i + 1) = Stack(n) /\ Stack((i + 1) + 1) = Stack(n)
        BY <2>4, <2>8, <2>13, <2>16 DEF Found1, HasStack, IsNext, Stack
      <3> QED BY <1>1, <2>2, <2>6, <2>8, <2>10, <2>13, <2>14, <3>1, FollowsOne
    <2>18. (i + 1) + 1 \in Nat /\ n < (i + 1) + 1 /\ i + 1 \in n..((i + 1) + 1) OBVIOUS
    <2> HIDE DEF i
    <2>19. Follows(n, (i + 1) + 1) BY <2>17, FollowsOn
    <2>20. Begins((i + 1) + 1, FailCause(Cause(i + 1))) BY <2>16, <2>18 DEF IsNext, Begins, Stage
    <2> QED BY <2>18, <2>19, <2>20 DEF InterruptTakes
  <1> QED BY <1>2, <1>3
LEMMA SuccessComes == ASSUME NEW n \in Nat, NEW x, NEW st, Succeeds(Now[n], x, st) PROVE (\E m : EndsWith(n, m, succeed(x))) \/ CutShort(n)
  <1>1. CASE Asking(Now[n], AskValue, Givers, x) BY <1>1, AskingArrives DEF CutShort
  <1>2. CASE Handing(Now[n], x)
    <2>1. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) /\ HasStack(Now[n], Stack(n)) /\ n + 1 \in Nat BY <1>2, NotOver, StackNow DEF Handing, Arrives
    <2>2. \A mid : Step(Now[n], mid, Made[n]) =>
            /\ HasStack(mid, Stack(n)) /\ Made[n] = <<>>
            /\ Asking(mid, AskValue, Givers, x) \/ Called(mid, [ret |-> succeed(x)])
      BY <1>2, <2>1, HandingAsks
    <2>3. /\ HasStack(Now[n + 1], Stack(n))
          /\ Asking(Now[n + 1], AskValue, Givers, x) \/ Called(Now[n + 1], [ret |-> succeed(x)])
      BY <2>1, <2>2, AloneStep
    <2>4. Follows(n, n + 1) BY <2>1, <2>3, FollowsOne DEF HasStack, Stack
    <2>5. CASE Asking(Now[n + 1], AskValue, Givers, x) BY <2>1, <2>4, <2>5, AskingArrives, EndsAfter, InterruptedBefore DEF CutShort
    <2>6. CASE Called(Now[n + 1], [ret |-> succeed(x)])
      <3>1. succeed(x) # Yield BY SuccessIsEffect, YieldIsNoEffect, NamesAreValues DEF Fn
      <3>2. Makes([ret |-> succeed(x)], succeed(x)) BY <3>1 DEF Makes
      <3>3. Begins(n + 1, succeed(x)) BY <2>1, <2>6, <3>2 DEF Begins, Stage
      <3> QED BY <2>4, <3>3, SucceedContract, EndsAfter, CutBefore
    <2> QED BY <2>3, <2>5, <2>6
  <1> QED BY <1>1, <1>2 DEF Succeeds

\* An evaluation gave Yield, and the fiber has nothing to exit with: it stops, or an
\* interrupt that came meanwhile is next.
LEMMA YieldComesBack ==
  ASSUME NEW n \in Nat, Called(Now[n], [ret |-> Yield]), Now[n].view.k__5f_yielded # Undefined, ~Has(Now[n].view.k__5f_yielded, ExitKey)
  PROVE  /\ Follows(n, (n + 1) + 1) /\ Stopping(Now[n]) /\ Stopping(Now[n + 1])
         /\ \/ Looping(Now[(n + 1) + 1]) /\ Now[(n + 1) + 1].top = [k |-> "done", out |-> [ret |-> Yield]]
            \/ CutShort((n + 1) + 1)
  <1>1. n + 1 \in Nat /\ (n + 1) + 1 \in Nat OBVIOUS
  <1>2. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY NotOver DEF Called, Arrives, Get
  <1>3. \A mid : Step(Now[n], mid, Made[n]) => Made[n] = <<>> /\ Back(mid, [ret |-> Yield]) /\ mid.view = Now[n].view BY GivesBack
  <1>4. Back(Now[n + 1], [ret |-> Yield]) /\ Now[n + 1].view = Now[n].view BY <1>2, <1>3, AloneStep
  <1>5. ~CallOver(Now[n + 1]) /\ ~Arrives(Now[n + 1]) BY <1>4, KindOf DEF Back, CallOver, Arrives
  <1>6. PICK mid : /\ Step(Now[n + 1], mid, Made[n + 1])
                   /\ Now[(n + 1) + 1] = mid \/ (Made[n + 1] # <<>> /\ Touched(mid, Now[(n + 1) + 1]))
    BY <1>1, <1>5, MovesOn
  <1>7. PICK b, w : Does(Now[n + 1].top, Now[n + 1].view, b, w, Made[n + 1]) /\ mid = Leaves(Now[n + 1], b, w) BY <1>4, <1>6, Works DEF Back
  <1>8. Owner(Now[n + 1].top) = LoopName /\ Get(Now[n + 1].top, "k") = "resume" /\ Get(Now[n + 1].top, "out") = [ret |-> Yield]
    BY <1>4 DEF Back, Owner
  <1>9. RunLoop(Now[n + 1].top, Now[n + 1].view, b, w, Made[n + 1]) BY <1>7, <1>8, Does_effect_FiberImpl_runLoop DEF LoopName
  <1>10. /\ Now[n + 1].view.k__5f_yielded # Undefined /\ ~Has(Now[n + 1].view.k__5f_yielded, ExitKey)
    BY <1>4
  <1>11. mid.view = w /\ mid.view.stack = Stack(n + 1)
    <2>1. mid.view = w BY <1>7, EachKeepsTo, Tops
    <2> QED BY <1>1, <1>8, <1>9, <2>1, LoopStack, Always DEF Good, Typed, Fields, Stack
  <1>12. Follows(n, (n + 1) + 1)
    <2>1. Follows(n, n + 1) BY <1>2, <1>4, FollowsOne DEF Stack
    <2>2. Follows(n + 1, (n + 1) + 1) BY <1>1, <1>5, <1>6, <1>11, FollowsOne DEF Touched, Stack
    <2> QED BY <2>1, <2>2, FollowsOn
  <1>13. EvaluateWaits(Now[n + 1].below)
    <2>1. ~Finished(Now[n + 1].top) BY <1>8, KindOf
    <2> QED BY <1>1, <1>8, <2>1, Always, NobodyIsNot DEF Good, Sound, Placed, Bottom, LoopName, EvaluateName
  <1>14. CASE Runs(b, "done")
    <2>1. Suspends(Now[n + 1].top, Now[n + 1].view, b, w, Made[n + 1]) BY <1>8, <1>9, <1>10, <1>14 DEF RunLoop
    <2>2. b = <<[k |-> "done", out |-> [ret |-> Yield]]>> /\ Made[n + 1] = <<>> BY <2>1 DEF Suspends, Stops
    <2>3. Now[(n + 1) + 1].top = [k |-> "done", out |-> [ret |-> Yield]] /\ Now[(n + 1) + 1].below = Now[n + 1].below
      BY <1>6, <1>7, <2>2, LeavesOne DEF Top1
    <2> QED BY <1>4, <1>8, <1>12, <1>13, <2>3 DEF Looping, Finished, Stopping, Called, Get
  <1>15. CASE Runs(b, "head")
    <2>1. ~Continues(Now[n + 1].top, Now[n + 1].view, b, w, Made[n + 1])
      <3>1. \A x : [ret |-> Yield] = [ret |-> x] => x = Yield BY OutcomesApart
      <3>2. \A x : [ret |-> Yield] # [thrown |-> x] BY OutcomesApart
      <3> QED BY <1>8, <3>1, <3>2 DEF Continues, Receives
    <2>2. Resumes(Now[n + 1].top, Now[n + 1].view, b, w, Made[n + 1]) BY <1>8, <1>9, <1>15, <2>1 DEF RunLoop
    <2>3. PICK z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = LoopName /\ Get(z, "values")[3] = Yield
      BY <2>2 DEF Resumes, Next, Loops, Get
    <2>4. mid.top = z BY <1>7, <2>3, LeavesOne DEF Top1
    <2>5. Stage(Now[(n + 1) + 1], Yield, 6) BY <1>6, <2>3, <2>4 DEF Touched, Stage, AboutToRun
    <2>6. ~Undisturbed(Now[(n + 1) + 1])
      <3>1. ASSUME Undisturbed(Now[(n + 1) + 1]) PROVE FALSE
        <4>1. Current(Now[(n + 1) + 1].top, Now[(n + 1) + 1].view) = Yield BY <2>5, <3>1 DEF Current, Stage, AboutToRun, Undisturbed
        <4>2. Get(Yield, EvaluateKey) # Undefined BY <1>1, <2>5, <4>1, Always DEF Typed, GivenEffects, Stage, AboutToRun, Owner
        <4> QED BY <4>2, YieldIsNoEffect
      <3> QED BY <3>1
    <2>7. CutShort((n + 1) + 1) BY <1>1, <2>5, <2>6, TurnInterrupted
    <2> QED BY <1>4, <1>8, <1>12, <2>7 DEF Stopping, Called, Get
  <1> QED BY <1>8, <1>9, <1>14, <1>15 DEF RunLoop

\* The step before n left f and gave Yield. The fiber goes on when f is called, or an
\* interrupt comes, or it never does.
LEMMA GoesOnLater ==
  ASSUME NEW l \in Nat, NEW n \in Nat, n = l + 1, Called(Now[n], [ret |-> Yield]), Now[n].view.k__5f_yielded # Undefined,
         ~Has(Now[n].view.k__5f_yielded, ExitKey), NEW f, GoesOnFiber(f), \E i \in DOMAIN Made[l] : Get(Made[l][i], "args")[1] = f
  PROVE  StaysStopped(n) \/ InterruptTakes(n) \/ \E k, y : WokenWith(n, k, f, y)
  <1> DEFINE m == (n + 1) + 1
  <1>1. /\ Follows(n, m) /\ m \in Nat /\ l <= n /\ l < m /\ Stopping(Now[n]) /\ Stopping(Now[n + 1])
        /\ (Looping(Now[m]) /\ Now[m].top = [k |-> "done", out |-> [ret |-> Yield]]) \/ CutShort(m)
    BY YieldComesBack
  <1>2. CASE CutShort(m) BY <1>1, <1>2, CutBefore DEF CutShort
  <1>3. CASE Looping(Now[m]) /\ Now[m].top = [k |-> "done", out |-> [ret |-> Yield]]
    <2>1. Stopping(Now[m]) BY <1>3 DEF Stopping, Get
    <2>2. \A j \in (l + 1)..m : j = n \/ j = n + 1 \/ j = m OBVIOUS
    <2>3. \A j \in (l + 1)..m : Stopping(Now[j]) BY <1>1, <2>1, <2>2
    <2> HIDE DEF m
    <2> QED BY <1>1, <1>3, <2>3, StopsWith
  <1> QED BY <1>1, <1>2, <1>3
====
