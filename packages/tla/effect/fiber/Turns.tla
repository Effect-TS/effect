---- MODULE Turns ----
\* An effect that starts gets its turn: it is evaluated, whatever the fiber does on the
\* way to that, unless an interrupt takes its place, or the fiber stops for good.
EXTENDS Life

\* What goes on at k is a part of what started at n, however deep inside it.
PartOf(n, k) ==
  /\ n \in Nat /\ k \in Nat /\ n < k /\ (\E frame : Grows(Stack(n) \o <<frame>>, Stack(k)))
  /\ \A j \in n..k : ~Comes(n, j)
LEMMA NotGrown == \A st, x, l : IsList(st) /\ Grows(st \o <<x>>, l) => l # st
  BY NotOneMore
\* The whole ends only after the part did.
LEMMA PartEnds ==
  ASSUME NEW n, NEW k, NEW m, NEW o, PartOf(n, k), EndsWith(n, m, o)
  PROVE  \E j, p : EndsWith(k, j, p) /\ j < m
  <1> DEFINE S == {j \in Nat : k <= j /\ j <= m /\ Comes(k, j)}
  <1>1. n \in Nat /\ k \in Nat /\ m \in Nat /\ n <= m /\ Comes(n, m) BY DEF PartOf, EndsWith, Follows, Comes
  <1>2. k < m
    <2>1. ~(m \in n..k) BY <1>1 DEF PartOf
    <2> QED BY <1>1, <2>1 DEF PartOf
  <1>3. IsList(Stack(n)) /\ IsList(Stack(k)) BY <1>1, Always DEF Good
  <1>0. PICK frame : Grows(Stack(n) \o <<frame>>, Stack(k)) BY DEF PartOf
  <1>4. \E j \in S : TRUE
    <2>1. SUFFICES ASSUME \A j \in k..(m - 1) : ~Comes(k, j) PROVE FALSE BY <1>1, <1>2
    <2>2. Grows(Stack(k), Stack(m)) BY <1>1, <1>2, <1>3, <2>1, StackUntil, GrowsSame DEF Comes
    <2>3. Grows(Stack(n) \o <<frame>>, Stack(m)) BY <1>0, <2>2, GrowsMore
    <2> QED BY <1>1, <1>3, <2>3, NotGrown DEF Comes
  <1>5. S \in SUBSET Nat OBVIOUS
  <1>6. PICK j \in S : \A i \in S : j <= i
    <2> HIDE DEF S
    <2> QED BY <1>4, <1>5, Least
  <1>7. Follows(k, j) /\ Arrives(Now[j])
    <2>1. \A i \in k..(j - 1) : ~Comes(k, i)
      <3>1. ASSUME NEW i \in k..(j - 1), Comes(k, i) PROVE FALSE
        <4>1. i \in S /\ i < j BY <1>1, <3>1
        <4> QED BY <1>6, <4>1
      <3> QED BY <3>1
    <2> QED BY <1>1, <2>1 DEF Follows, Comes
  <1>8. PICK p : OutcomeOf(Now[j], p) BY <1>7, Brings
  <1>9. j # m
    <2>1. Stack(j) # Stack(m) BY <1>0, <1>1, <1>3, NotGrown DEF Comes
    <2> QED BY <2>1
  <1> QED BY <1>7, <1>8, <1>9 DEF EndsWith
\* As long as the part has not ended, no outcome comes to the whole.
LEMMA PartStays ==
  ASSUME NEW n, NEW k, NEW m, PartOf(n, k), k <= m, m \in Nat, \A j \in k..(m - 1) : ~Comes(k, j)
  PROVE  \A j \in n..m : ~Comes(n, j)
  <1>1. n \in Nat /\ k \in Nat /\ m \in Nat /\ n < k /\ k <= m BY DEF PartOf
  <1>2. IsList(Stack(n)) /\ IsList(Stack(k)) BY <1>1, Always DEF Good
  <1>0. PICK frame : Grows(Stack(n) \o <<frame>>, Stack(k)) BY DEF PartOf
  <1>3. ASSUME NEW j \in n..m PROVE ~Comes(n, j)
    <2>1. CASE j \in n..k BY <2>1 DEF PartOf
    <2>2. CASE j \in k..m
      <3>1. \A i \in k..(j - 1) : ~(Arrives(Now[i]) /\ Stack(i) = Stack(k)) BY <1>1, <2>2 DEF Comes
      <3>2. Grows(Stack(k), Stack(j)) BY <1>1, <1>2, <2>2, <3>1, StackUntil, GrowsSame
      <3>3. Grows(Stack(n) \o <<frame>>, Stack(j)) BY <1>0, <3>2, GrowsMore
      <3> QED BY <1>2, <3>3, NotGrown DEF Comes
    <2> QED BY <1>1, <2>1, <2>2
  <1> QED BY <1>3
LEMMA PartGoesOn == \A n, k, m : PartOf(n, k) /\ Follows(k, m) => PartOf(n, m)
  <1> SUFFICES ASSUME NEW n, NEW k, NEW m, PartOf(n, k), Follows(k, m) PROVE PartOf(n, m) OBVIOUS
  <1>1. \A j \in n..m : ~Comes(n, j) BY PartStays DEF Follows
  <1> QED BY <1>1 DEF PartOf, Follows
LEMMA PartOfPart == \A n, k, m : PartOf(n, k) /\ PartOf(k, m) => PartOf(n, m)
  <1> SUFFICES ASSUME NEW n, NEW k, NEW m, PartOf(n, k), PartOf(k, m) PROVE PartOf(n, m) OBVIOUS
  <1>1. PICK f, g : Grows(Stack(n) \o <<f>>, Stack(k)) /\ Grows(Stack(k) \o <<g>>, Stack(m)) BY DEF PartOf
  <1>2. Grows(Stack(n) \o <<f>>, Stack(m)) BY <1>1, GrowsAdded, GrowsMore
  <1>3. \A j \in k..(m - 1) : ~Comes(k, j) BY DEF PartOf
  <1>4. \A j \in n..m : ~Comes(n, j) BY <1>3, PartStays DEF PartOf
  <1> QED BY <1>2, <1>4 DEF PartOf
LEMMA InsidePart == \A n, k, frame : Inside(n, k, frame) => PartOf(n, k)
  BY GrowsSame DEF Inside, PartOf
\* As long as what is inside a frame has not ended, it stays inside.
LEMMA InsideStays == \A n, k, frame, m : Inside(n, k, frame) /\ Follows(k, m) => Inside(n, m, frame)
  BY InsidePart, PartGoesOn DEF Inside, Follows, PartOf
LEMMA StoppedBefore == \A n, k : Follows(n, k) /\ StaysStopped(k) => StaysStopped(n)
  <1> SUFFICES ASSUME NEW n, NEW k, Follows(n, k), StaysStopped(k) PROVE StaysStopped(n) OBVIOUS
  <1>1. \A m, o : ~EndsWith(n, m, o) BY EndsAfter DEF StaysStopped
  <1>2. PICK i \in Nat : k <= i /\ \A j \in Nat : i <= j => Rests(j) BY DEF StaysStopped
  <1>3. n <= i BY <1>2 DEF Follows
  <1> QED BY <1>1, <1>2, <1>3 DEF StaysStopped
LEMMA StoppedPart == \A n, k : PartOf(n, k) /\ StaysStopped(k) => StaysStopped(n)
  <1> SUFFICES ASSUME NEW n, NEW k, PartOf(n, k), StaysStopped(k) PROVE StaysStopped(n) OBVIOUS
  <1>1. \A m, o : ~EndsWith(n, m, o) BY PartEnds DEF StaysStopped
  <1>2. PICK i \in Nat : k <= i /\ \A j \in Nat : i <= j => Rests(j) BY DEF StaysStopped
  <1>3. n <= i BY <1>2 DEF PartOf
  <1> QED BY <1>1, <1>2, <1>3 DEF StaysStopped
LEMMA InterruptedBefore == \A n, k : Follows(n, k) /\ InterruptTakes(k) => InterruptTakes(n)
  <1> SUFFICES ASSUME NEW n, NEW k, Follows(n, k), InterruptTakes(k) PROVE InterruptTakes(n) OBVIOUS
  <1>1. PICK i, c : Follows(k, i) /\ k < i /\ Begins(i, FailCause(c)) /\ \E j \in k..i : c = Cause(j) BY DEF InterruptTakes
  <1>2. PICK j \in k..i : c = Cause(j) BY <1>1
  <1>3. n < i /\ j \in n..i BY <1>1 DEF Follows
  <1> QED BY <1>1, <1>2, <1>3, FollowsOn DEF InterruptTakes

\* A moment at which there is a step to take.
LEMMA MovesOn == ASSUME NEW n \in Nat, ~CallOver(Now[n])
                 PROVE  \E mid : /\ Step(Now[n], mid, Made[n])
                                 /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1])))
  BY FiberLives DEF Moves, Rests, Wakes

\* A stopped fiber rests until something goes on with it, if ever.
LEMMA RestsUntil ==
  ASSUME NEW k \in Nat, CallOver(Now[k]), Exit(Now[k]) = Undefined, NEW m \in Nat, k <= m, \A j \in k..(m - 1) : Rests(j)
  PROVE  CallOver(Now[m]) /\ Exit(Now[m]) = Undefined /\ Stack(m) = Stack(k)
  <1> DEFINE Same1(j) == CallOver(Now[j]) /\ Exit(Now[j]) = Undefined /\ Stack(j) = Stack(k)
             S == {i \in Nat : k + i <= m => Same1(k + i)}
  <1>1. 0 \in S OBVIOUS
  <1>2. ASSUME NEW i \in S PROVE i + 1 \in S
    <2>1. i \in Nat /\ i + 1 \in Nat /\ k + i \in Nat /\ (k + i) + 1 = k + (i + 1) /\ (k + i <= m => Same1(k + i)) OBVIOUS
    <2>2. ASSUME k + (i + 1) <= m PROVE Same1(k + (i + 1))
      <3>1. Same1(k + i) /\ Rests(k + i) BY <2>1, <2>2
      <3>2. Touched(Now[k + i], Now[(k + i) + 1]) BY <3>1 DEF Rests
      <3>3. Same1((k + i) + 1) BY <3>1, <3>2 DEF Touched, CallOver, Exit, Stack
      <3> QED BY <2>1, <3>3
    <2> QED BY <2>1, <2>2
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1>5. m - k \in S /\ k + (m - k) = m BY <1>4
  <1> QED BY <1>5
LEMMA NoneArrive == \A n : CallOver(Now[n]) => ~Arrives(Now[n])
  BY KindOf DEF CallOver, Arrives
LEMMA RestsOrWakes ==
  ASSUME NEW k \in Nat, CallOver(Now[k]), Exit(Now[k]) = Undefined
  PROVE  \/ StaysStopped(k)
         \/ \E m \in Nat : k <= m /\ Wakes(m) /\ Follows(k, m + 1) /\ \A j \in k..m : CallOver(Now[j])
  <1> DEFINE S == {j \in Nat : k <= j /\ ~Rests(j)}
  <1>1. CASE \A j \in Nat : k <= j => Rests(j)
    <2>1. ASSUME NEW m, NEW o, EndsWith(k, m, o) PROVE FALSE
      <3>1. m \in Nat /\ k <= m /\ Arrives(Now[m]) BY <2>1 DEF EndsWith, Follows
      <3>2. CallOver(Now[m]) BY <1>1, <3>1 DEF Rests
      <3> QED BY <3>1, <3>2, NoneArrive
    <2> QED BY <1>1, <2>1 DEF StaysStopped
  <1>2. CASE \E j \in Nat : k <= j /\ ~Rests(j)
    <2>1. S \in SUBSET Nat /\ \E j \in S : TRUE BY <1>2
    <2>2. PICK m \in S : \A j \in S : m <= j
      <3> HIDE DEF S
      <3> QED BY <2>1, Least
    <2>3. m \in Nat /\ k <= m /\ ~Rests(m) /\ \A j \in k..(m - 1) : Rests(j)
      <3>1. ASSUME NEW j \in k..(m - 1) PROVE Rests(j)
        <4>1. j \in Nat /\ k <= j /\ j < m BY <2>2
        <4> QED BY <2>2, <4>1
      <3> QED BY <2>2, <3>1
    <2>4. ASSUME NEW j \in k..m PROVE CallOver(Now[j]) /\ Exit(Now[j]) = Undefined /\ Stack(j) = Stack(k)
      <3>1. j \in Nat /\ k <= j /\ \A i \in k..(j - 1) : Rests(i) BY <2>3
      <3> QED BY <3>1, RestsUntil
    <2>5. Wakes(m)
      <3>1. CallOver(Now[m]) BY <2>3, <2>4
      <3>2. ~Moves(m)
        <4>1. Get(Now[m].below.top, "k") # "wait" BY <3>1, NoFields DEF CallOver, Nobody, Get
        <4>2. \A b, w : ~Does(Now[m].top, Now[m].view, b, w, Made[m]) BY <3>1, DoneDoesNothing DEF CallOver
        <4> QED BY <4>1, <4>2 DEF Moves, Step
      <3> QED BY <2>3, <3>2, FiberLives
    <2>6. Follows(k, m + 1)
      <3>1. Stack(m + 1) = Stack(k) BY <2>3, <2>4, <2>5 DEF Wakes
      <3>2. \A j \in k..((m + 1) - 1) : ~Comes(k, j) BY <2>3, <2>4, NoneArrive DEF Comes
      <3> QED BY <2>3, <3>1, <3>2 DEF Follows
    <2> QED BY <2>3, <2>4, <2>5, <2>6
  <1> QED BY <1>1, <1>2

\* The stages of an effect that is about to be evaluated, one step after another.
LEMMA EvaluateTells ==
  ASSUME NEW n \in Nat, NEW x, Stage(Now[n], x, 10)
  PROVE  /\ Stage(Now[n + 1], x, 9) /\ Follows(n, n + 1)
         /\ Now[n + 1].view.k__5f_autoYielded = Now[n].view.k__5f_autoYielded
  <1> DEFINE s == Now[n]
  <1>1. Good(n) /\ Typed(n) BY Always
  <1>2. /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(EvaluateName) /\ Given(s.top) = x
        /\ s.below = Nobody /\ Exit(s) = Undefined
    BY DEF Stage
  <1>3. ~CallOver(s) /\ ~Arrives(s) /\ Owner(s.top) = EvaluateName BY <1>2, KindOf, NameOf DEF CallOver, Arrives, Owner
  <1>4. PICK mid : Step(s, mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <1>3, MovesOn
  <1>5. PICK b, w : Does(s.top, s.view, b, w, Made[n]) /\ mid = Leaves(s, b, w) BY <1>2, <1>4, Works
  <1>6. Evaluates(s.top, s.view, b, w, Made[n]) BY <1>3, <1>5, Does_effect_FiberImpl_evaluate DEF EvaluateName
  <1>7. w = [s.view EXCEPT !.k__5f_yielded = Undefined, !.k__5f_exit = Undefined] /\ (WaitsForLoop(b, x) \/ \E o : Gives(b, o))
    BY <1>2, <1>6 DEF Evaluates, Exited, Exit
  <1>8. ~\E o : Gives(b, o)
    <2>1. ASSUME NEW o, Gives(b, o) PROVE FALSE
      <3>1. Finished(mid.top) BY <1>5, <2>1, LeavesOne DEF Gives, Top1, Finished
      <3>2. Finished(Now[n + 1].top) BY <1>4, <3>1 DEF Touched
      <3> QED BY <1>1, <1>2, <1>3, <3>2 DEF Typed
    <2> QED BY <2>1
  <1>9. WaitsForLoop(b, x) BY <1>7, <1>8
  <1>10. mid.view = w /\ mid.top = b[2] /\ mid.below.top = b[1] /\ mid.below.below = Nobody BY <1>2, <1>5, <1>9, LeavesTwo DEF WaitsForLoop
  <1>11. /\ Get(b[2], "k") = "enter" /\ Get(b[2], "fn") = Fn(LoopName) /\ Given(b[2]) = x
         /\ Get(b[1], "k") = "wait" /\ Get(b[1], "of") = EvaluateName
    BY <1>9 DEF WaitsForLoop, Get, Given, Arg
  <1>12. Stage(mid, x, 9) BY <1>10, <1>11 DEF Stage, EvaluateWaits
  <1>13. mid.view.stack = Stack(n) /\ mid.view.k__5f_autoYielded = s.view.k__5f_autoYielded BY <1>1, <1>7, <1>10 DEF Good, Fields, Stack
  <1>14. Stage(Now[n + 1], x, 9) BY <1>4, <1>12 DEF Touched, Stage
  <1> QED BY <1>3, <1>4, <1>13, <1>14, FollowsOne DEF Touched, Stack
LEMMA LoopStarts ==
  ASSUME NEW n \in Nat, NEW x, Stage(Now[n], x, 9)
  PROVE  /\ Stage(Now[n + 1], x, 6) /\ Follows(n, n + 1)
         /\ IsResuming(Now[n + 1].top) = Now[n].view.k__5f_autoYielded
  <1> DEFINE s == Now[n]
  <1>1. Good(n) /\ Typed(n) BY Always
  <1>2. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(LoopName) /\ Given(s.top) = x BY DEF Stage
  <1>3. ~CallOver(s) /\ ~Arrives(s) /\ Owner(s.top) = LoopName BY <1>2, KindOf, NameOf DEF CallOver, Arrives, Owner
  <1>4. PICK mid : Step(s, mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <1>3, MovesOn
  <1>5. PICK b, w : Does(s.top, s.view, b, w, Made[n]) /\ mid = Leaves(s, b, w) BY <1>2, <1>4, Works
  <1>6. Enter(s.top, s.view, b, w, Made[n]) BY <1>2, <1>3, <1>5, Does_effect_FiberImpl_runLoop DEF RunLoop, LoopName
  <1>7. /\ Loops(b, FALSE, s.view.k__5f_autoYielded, x, s.view.k__5f_running) /\ Made[n] = <<>> /\ w.stack = Stack(n)
    BY <1>1, <1>2, <1>6 DEF Enter, Given, Good, Fields, Stack
  <1>8. PICK z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = LoopName /\ Get(z, "values")[3] = x
                 /\ Get(z, "values")[2] = s.view.k__5f_autoYielded
    BY <1>7 DEF Loops, Get
  <1>9. mid.view = w /\ mid.top = z BY <1>5, <1>8, LeavesOne DEF Top1
  <1> QED BY <1>3, <1>4, <1>7, <1>8, <1>9, FollowsOne DEF Stage, AboutToRun, IsResuming, Stack
LEMMA ComesBack ==
  ASSUME NEW n \in Nat, NEW x, NEW r \in {7, 8}, Stage(Now[n], x, r)
  PROVE  Stage(Now[n + 1], x, r - 1) /\ Follows(n, n + 1) /\ Made[n] = <<>>
  <1>1. CASE r = 8
    <2>1. PICK o : Makes(o, x) /\ Called(Now[n], o) BY <1>1 DEF Stage
    <2>2. Get(Now[n].top, "k") = "done" /\ LoopWaits(Now[n].below) BY <2>1 DEF Called, Get
    <2>3. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY <2>2, NotOver DEF Arrives
    <2>4. PICK mid : Step(Now[n], mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <2>3, MovesOn
    <2>5. Back(mid, o) /\ mid.view = Now[n].view /\ Made[n] = <<>> BY <2>1, <2>4, GivesBack
    <2> QED BY <1>1, <2>1, <2>3, <2>4, <2>5, FollowsOne DEF Stage, Stack
  <1>2. CASE r = 7
    <2>1. PICK o : Makes(o, x) /\ Back(Now[n], o) BY <1>2 DEF Stage
    <2>3. ~CallOver(Now[n]) /\ ~Arrives(Now[n]) BY <2>1, KindOf DEF Arrives, CallOver, Back
    <2>4. PICK mid : Step(Now[n], mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <2>3, MovesOn
    <2>5. AboutToRun(mid, x) /\ mid.view = Now[n].view /\ Made[n] = <<>> BY <2>1, <2>4, GoesOnWith
    <2> QED BY <1>2, <2>3, <2>4, <2>5, FollowsOne DEF Stage, Stack
  <1> QED BY <1>1, <1>2
\* The run loop's turn: it evaluates the current effect, or lets other fibers run first.
LEMMA LoopTurns ==
  ASSUME NEW n \in Nat, NEW x, Stage(Now[n], x, 6)
  PROVE  /\ Follows(n, n + 1)
         /\ \/ /\ Evaluating(Now[n + 1], Current(Now[n].top, Now[n].view)) /\ Now[n + 1].view.k__5f_deferredInterrupt = FALSE
               /\ Made[n] = <<>> /\ Cause(n + 1) = Cause(n)
            \/ /\ IsResuming(Now[n].top) = FALSE /\ Now[n + 1].top = [k |-> "done", out |-> [ret |-> Yield]]
               /\ Now[n + 1].below = Now[n].below
               /\ \E i \in DOMAIN Made[n] : Get(Made[n][i], "args")[1] = TaskOf(TRUE, Current(Now[n].top, Now[n].view))
  <1> DEFINE s == Now[n]
             cur == Current(s.top, s.view)
  <1>1. Good(n) /\ Typed(n) BY Always
  <1>2. Get(s.top, "k") = "head" /\ Owner(s.top) = LoopName BY DEF Stage, AboutToRun, Owner
  <1>3. ~CallOver(s) /\ ~Arrives(s) BY <1>2, KindOf DEF CallOver, Arrives, LoopName, SearchName
  <1>4. PICK mid : Step(s, mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <1>3, MovesOn
  <1>5. PICK b, w : Does(s.top, s.view, b, w, Made[n]) /\ mid = Leaves(s, b, w) BY <1>2, <1>4, Works
  <1>6. RunLoop(s.top, s.view, b, w, Made[n]) BY <1>2, <1>5, Does_effect_FiberImpl_runLoop DEF LoopName
  <1>7. Get(cur, EvaluateKey) # Undefined BY <1>1, <1>2 DEF Typed, GivenEffects
  <1>8. ~Runs(b, "head") BY <1>2, <1>6, <1>7 DEF RunLoop, Breaks
  <1>9. mid.view = w BY <1>5, EachKeepsTo, Tops
  <1>10. mid.view.stack = Stack(n) BY <1>1, <1>2, <1>6, <1>9, LoopStack DEF Good, Typed, Fields, Stack
  <1>11. Follows(n, n + 1) BY <1>3, <1>4, <1>10, FollowsOne DEF Touched, Stack
  <1>12. CASE Runs(b, "enter")
    <2>1. Calls(s.top, s.view, b, w, Made[n]) /\ Waits(s.top, b[1]) BY <1>2, <1>6, <1>12 DEF RunLoop
    <2>2. mid.top = b[2] /\ mid.below.top = b[1] BY <1>5, <2>1, LeavesTwo DEF Calls
    <2>3. LoopWaits(mid.below) BY <2>1, <2>2 DEF Waits, LoopWaits, Get
    <2>4. Now[n + 1] = mid /\ Made[n] = <<>> BY <1>4, <2>1 DEF Calls
    <2>5. w.k__5f_deferredInterrupt = FALSE /\ w.k__5f_interruptedCause = s.view.k__5f_interruptedCause
      BY <1>1, <2>1 DEF Calls, Good, Fields
    <2> QED BY <1>9, <1>11, <2>1, <2>2, <2>3, <2>4, <2>5 DEF Calls, Evaluating, Cause
  <1>13. CASE Runs(b, "done")
    <2>1. ~Rejects(s.top, s.view, b, w, Made[n]) BY <1>7 DEF Rejects, Has, Get
    <2>2. Yields(s.top, s.view, b, w, Made[n]) BY <1>2, <1>6, <1>13, <2>1 DEF RunLoop
    <2>3. b = <<[k |-> "done", out |-> [ret |-> Yield]]>> BY <2>2 DEF Yields, Stops
    <2>4. mid.top = [k |-> "done", out |-> [ret |-> Yield]] /\ mid.below = s.below BY <1>5, <2>3, LeavesOne DEF Top1
    <2>5. Len(Made[n]) \in DOMAIN Made[n] /\ Get(Made[n][Len(Made[n])], "args")[1] = TaskOf(TRUE, cur) BY <2>2 DEF Yields, TaskOf
    <2>6. IsResuming(s.top) = FALSE BY <2>2 DEF Yields
    <2> QED BY <1>4, <1>11, <2>4, <2>5, <2>6 DEF Touched
  <1> QED BY <1>6, <1>8, <1>12, <1>13 DEF RunLoop

\* The run loop gave Yield: the call of evaluate is over soon.
LEMMA StopEnds ==
  ASSUME NEW m \in Nat, Looping(Now[m]), Now[m].top = [k |-> "done", out |-> [ret |-> Yield]]
  PROVE  \E q \in Nat : /\ m < q /\ Follows(m, q) /\ CallOver(Now[q]) /\ Exit(Now[q]) = Undefined
                        /\ \A j \in m..q : Stopping(Now[j])
  <1>1. Good(m) /\ EvaluateWaits(Now[m].below) /\ Finished(Now[m].top) BY Always DEF Looping, Finished
  <1>2. Exit(Now[m]) = Undefined BY <1>1 DEF Good, Sound, Runs1
  <1>3. ~CallOver(Now[m]) /\ ~Arrives(Now[m]) BY <1>1, NobodyApart, KindOf DEF CallOver, Arrives
  <1>4. PICK mid : Step(Now[m], mid, Made[m]) /\ (Now[m + 1] = mid \/ (Made[m] # <<>> /\ Touched(mid, Now[m + 1]))) BY <1>3, MovesOn
  <1>5. /\ Made[m] = <<>> /\ mid.view = Now[m].view /\ mid.below = Nobody /\ Get(mid.top, "k") = "resume"
        /\ Owner(mid.top) = EvaluateName /\ Get(mid.top, "out") = [ret |-> Yield]
    BY <1>1, <1>4, DoneReturns DEF EvaluateWaits, Get
  <1>6. /\ Now[m + 1] = mid /\ m + 1 \in Nat /\ Stopping(Now[m + 1]) BY <1>4, <1>5 DEF Stopping
  <1>7. ~CallOver(Now[m + 1]) /\ ~Arrives(Now[m + 1]) BY <1>5, <1>6, KindOf DEF CallOver, Arrives
  <1>8. PICK end : Step(Now[m + 1], end, Made[m + 1]) /\ (Now[(m + 1) + 1] = end \/ (Made[m + 1] # <<>> /\ Touched(end, Now[(m + 1) + 1])))
    BY <1>6, <1>7, MovesOn
  <1>9. PICK b, w : Does(Now[m + 1].top, Now[m + 1].view, b, w, Made[m + 1]) /\ end = Leaves(Now[m + 1], b, w) BY <1>5, <1>6, <1>8, Works
  <1>10. Evaluates(Now[m + 1].top, Now[m + 1].view, b, w, Made[m + 1]) BY <1>5, <1>6, <1>9, Does_effect_FiberImpl_evaluate DEF EvaluateName
  <1>11. w = Now[m + 1].view /\ Hands(b, Undefined) /\ Made[m + 1] = <<>> BY <1>5, <1>6, <1>10 DEF Evaluates
  <1>12. end.view = w /\ end.below = Nobody /\ Finished(end.top) BY <1>5, <1>6, <1>9, <1>11, LeavesOne DEF Hands, Gives, Top1, Finished
  <1> DEFINE q == (m + 1) + 1
  <1>13. /\ q \in Nat /\ CallOver(Now[q]) /\ Exit(Now[q]) = Undefined /\ Stack(q) = Stack(m) /\ Stopping(Now[q])
    BY <1>2, <1>5, <1>6, <1>8, <1>11, <1>12 DEF CallOver, Exit, Stack, Stopping
  <1>14. Follows(m, m + 1) /\ Follows(m + 1, q)
    <2>1. Stack(m + 1) = Stack(m) BY <1>5, <1>6 DEF Stack
    <2> QED BY <1>3, <1>6, <1>7, <1>13, <2>1, FollowsOne
  <1>15. Follows(m, q) BY <1>14, FollowsOn
  <1>16. \A j \in m..q : Stopping(Now[j])
    <2>1. \A j \in m..q : j = m \/ j = m + 1 \/ j = q OBVIOUS
    <2>2. Stopping(Now[m]) BY DEF Stopping, Get
    <2> QED BY <1>6, <1>13, <2>1, <2>2
  <1>17. m < q OBVIOUS
  <1> QED BY <1>13, <1>15, <1>16, <1>17
\* What goes on at k in place of what started at n is y: code outside called f, which the
\* fiber left when it stopped, to go on with that.
WokenWith(n, k, f, y) ==
  /\ k \in Nat /\ n < k /\ Follows(n, k) /\ Stage(Now[k], y, 10)
  /\ WokenBy[k - 1].fn = f /\ GoesOnTo(WokenBy[k - 1], y, Now[k].view)
  /\ \E i \in n..(k - 1) : CallOver(Now[i])
\* The run loop gave Yield: the fiber stops. The step at l left f. Whatever goes on with
\* the fiber later is f, or an interrupt.
LEMMA StopsWith ==
  ASSUME NEW l \in Nat, NEW n \in Nat, NEW m \in Nat, NEW f, l <= n, l < m, Follows(n, m), Looping(Now[m]),
         Now[m].top = [k |-> "done", out |-> [ret |-> Yield]], \A j \in (l + 1)..m : Stopping(Now[j]),
         GoesOnFiber(f), \E i \in DOMAIN Made[l] : Get(Made[l][i], "args")[1] = f
  PROVE  StaysStopped(n) \/ InterruptTakes(n) \/ \E k, y : WokenWith(n, k, f, y)
  <1>1. PICK q \in Nat : /\ m < q /\ Follows(m, q) /\ CallOver(Now[q]) /\ Exit(Now[q]) = Undefined
                         /\ \A j \in m..q : Stopping(Now[j])
    BY StopEnds
  <1>2. Follows(n, q) /\ n <= m BY <1>1, FollowsOn DEF Follows
  <1>3. \A j \in (l + 1)..q : Stopping(Now[j])
    <2>1. \A j \in (l + 1)..q : j \in (l + 1)..m \/ j \in m..q OBVIOUS
    <2> QED BY <1>1, <2>1
  <1>4. ASSUME NEW j \in Nat, q <= j, Wakes(j), Follows(q, j + 1), \A i \in q..j : CallOver(Now[i])
        PROVE  InterruptTakes(n) \/ \E k, y : WokenWith(n, k, f, y)
    <2>1. Follows(n, j + 1) /\ j + 1 \in Nat /\ n < j + 1 /\ l < j /\ (j + 1) - 1 = j BY <1>1, <1>2, <1>4, FollowsOn
    <2>2. PICK z : /\ Now[j + 1].top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<z>>]
                   /\ \/ z = FailCause(Cause(j + 1)) /\ Now[j + 1].view.interruptible = TRUE
                      \/ (\A i, g : Left(i, j, g) => WokenBy[j].fn = g) /\ GoesOnTo(WokenBy[j], z, Now[j + 1].view)
      BY <1>4 DEF Wakes
    <2>3. Stage(Now[j + 1], z, 10) BY <1>4, <2>2 DEF Wakes, Stage, Get, Given, Arg
    <2>4. CASE z = FailCause(Cause(j + 1))
      <3>1. Begins(j + 1, FailCause(Cause(j + 1))) BY <2>1, <2>3, <2>4 DEF Begins
      <3>2. j + 1 \in n..(j + 1) BY <2>1
      <3> QED BY <2>1, <3>1, <3>2 DEF InterruptTakes
    <2>5. CASE (\A i, g : Left(i, j, g) => WokenBy[j].fn = g) /\ GoesOnTo(WokenBy[j], z, Now[j + 1].view)
      <3>1. l \in 0..(j - 1) BY <2>1
      <3>2. \A i \in (l + 1)..j : Stopping(Now[i])
        <4>1. ASSUME NEW i \in (l + 1)..j PROVE Stopping(Now[i])
          <5>1. i \in (l + 1)..q \/ i \in q..j BY <1>1, <1>4
          <5> QED BY <1>3, <1>4, <5>1 DEF Stopping
        <4> QED BY <4>1
      <3>3. Left(l, j, f) BY <3>1, <3>2 DEF Left
      <3>4. WokenBy[j].fn = f BY <2>5, <3>3
      <3>5. j \in n..((j + 1) - 1) /\ CallOver(Now[j]) BY <1>1, <1>2, <1>4
      <3>6. WokenWith(n, j + 1, f, z) BY <2>1, <2>3, <2>5, <3>4, <3>5 DEF WokenWith
      <3> QED BY <3>6
    <2> QED BY <2>2, <2>4, <2>5
  <1> QED BY <1>1, <1>2, <1>4, RestsOrWakes, StoppedBefore
\* When it left a task, the fiber goes on with the effect in it.
LEMMA StopsFor ==
  ASSUME NEW n \in Nat, NEW m \in Nat, NEW auto, NEW y, Follows(n, m), n < m, Looping(Now[m]), Now[m].top = [k |-> "done", out |-> [ret |-> Yield]],
         \A j \in (n + 1)..m : Stopping(Now[j]), \E i \in DOMAIN Made[n] : Get(Made[n][i], "args")[1] = TaskOf(auto, y)
  PROVE  \/ StaysStopped(n) \/ InterruptTakes(n)
         \/ \E k \in Nat : /\ n < k /\ Follows(n, k) /\ Stage(Now[k], y, 10) /\ Now[k].view.k__5f_autoYielded = auto
                           /\ \E i \in n..(k - 1) : CallOver(Now[i])
  <1>1. n <= n /\ GoesOnFiber(TaskOf(auto, y)) BY DEF GoesOnFiber
  <1>2. StaysStopped(n) \/ InterruptTakes(n) \/ \E k, z : WokenWith(n, k, TaskOf(auto, y), z) BY <1>1, StopsWith
  <1>3. ASSUME NEW k, NEW z, WokenWith(n, k, TaskOf(auto, y), z)
        PROVE \E k1 \in Nat : /\ n < k1 /\ Follows(n, k1) /\ Stage(Now[k1], y, 10) /\ Now[k1].view.k__5f_autoYielded = auto
                              /\ \E i \in n..(k1 - 1) : CallOver(Now[i])
    BY <1>3 DEF WokenWith, GoesOnTo
  <1> QED BY <1>2, <1>3
====
