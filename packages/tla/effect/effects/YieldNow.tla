---- MODULE YieldNow ----
\* The contract of yieldNow.
EXTENDS Waits

YieldName == "effect/internal/effect#yieldNowWith.[evaluate]"
LEMMA YieldNowShape == \A p : Get(yieldNowWith(p), EvaluateKey) = Fn(YieldName)
  BY DEF yieldNowWith, Get, EvaluateKey, YieldName
\* It leaves a task that goes on with a success, and stops.
LEMMA YieldNowSteps ==
  ASSUME NEW p, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Evaluating(s, yieldNowWith(p)), Step(s, t, e)
  PROVE  /\ HasStack(t, st) /\ Called(t, [ret |-> Yield]) /\ t.view.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2")
         /\ \E i \in DOMAIN e : Get(e[i], "args")[1] = TaskOf(FALSE, succeed(Undefined))
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(YieldName) /\ LoopWaits(s.below) BY YieldNowShape DEF Evaluating, Get
  <1>2. PICK b, w : YieldNow(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_yieldNowWith_evaluate DEF Fn, YieldName
  <1>3. b = <<[k |-> "done", out |-> [ret |-> Yield]]>> BY <1>2 DEF YieldNow, Hands, Gives
  <1>4. t.view = w /\ t.top = [k |-> "done", out |-> [ret |-> Yield]] /\ t.below = s.below BY <1>2, <1>3, LeavesOne DEF Top1
  <1>5. w.stack = st /\ DOMAIN w = DOMAIN s.view /\ w.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2")
    BY <1>2 DEF YieldNow, HasStack, IsFiber
  <1>6. \A d, q, out : Get(Schedules(d, q, out), "args")[1] = TaskOf(FALSE, succeed(Undefined)) BY DEF Schedules, Call, Get, Task, TaskOf
  <1>7. \E i \in DOMAIN e : Get(e[i], "args")[1] = TaskOf(FALSE, succeed(Undefined))
    <2>1. CASE s.view.k__5f_dispatcher # Undefined
      <3>1. PICK d, q, out : e = <<Schedules(d, q, out)>> BY <1>2, <2>1 DEF YieldNow
      <3>2. 1 \in DOMAIN e /\ e[1] = Schedules(d, q, out) BY <3>1
      <3> QED BY <1>6, <3>2
    <2>2. CASE s.view.k__5f_dispatcher = Undefined
      <3>1. PICK z, d, q, out : e = <<z, Schedules(d, q, out)>> BY <1>2, <2>2 DEF YieldNow
      <3>2. 2 \in DOMAIN e /\ e[2] = Schedules(d, q, out) BY <3>1
      <3> QED BY <1>6, <3>2
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>1, <1>4, <1>5, <1>7 DEF HasStack, IsFiber, Called
\* yieldNow: the fiber stops, so that others run, and goes on later with a success.
YieldNowDoes(n) ==
  \/ CutShort(n)
  \/ \E m : EndsWith(n, m, succeed(Undefined)) /\ \E i \in n..m : CallOver(Now[i])
THEOREM YieldNowContract == ASSUME NEW n, NEW p, Begins(n, yieldNowWith(p)) PROVE YieldNowDoes(n)
  <1>1. CASE \E k : Follows(n, k) /\ IsEvaluated(k, yieldNowWith(p))
    <2>1. PICK k : Follows(n, k) /\ IsEvaluated(k, yieldNowWith(p)) BY <1>1
    <2>2. k \in Nat /\ HasStack(Now[k], Stack(k)) /\ Evaluating(Now[k], yieldNowWith(p)) BY <2>1, StackNow DEF IsEvaluated
    <2>3. ~CallOver(Now[k]) /\ ~Arrives(Now[k]) BY <2>2, NotOver DEF Evaluating, Arrives, Get
    <2>4. PICK mid : Step(Now[k], mid, Made[k]) /\ (Now[k + 1] = mid \/ (Made[k] # <<>> /\ Touched(mid, Now[k + 1]))) BY <2>2, <2>3, MovesOn
    <2>5. /\ HasStack(mid, Stack(k)) /\ Called(mid, [ret |-> Yield]) /\ mid.view.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2")
          /\ \E i \in DOMAIN Made[k] : Get(Made[k][i], "args")[1] = TaskOf(FALSE, succeed(Undefined))
      BY <2>2, <2>4, YieldNowSteps
    <2>6. /\ k + 1 \in Nat /\ Stack(k + 1) = Stack(k) /\ Called(Now[k + 1], [ret |-> Yield])
          /\ Now[k + 1].view.k__5f_yielded = Fn("effect/internal/effect#FiberImpl.yieldNow.fn2")
      BY <2>2, <2>4, <2>5 DEF Touched, HasStack, Called, Stack
    <2>7. Follows(k, k + 1) BY <2>2, <2>3, <2>6, FollowsOne
    <2> DEFINE m == ((k + 1) + 1) + 1
    <2>8. /\ Follows(k + 1, m) /\ Stopping(Now[k + 1]) /\ Stopping(Now[(k + 1) + 1])
          /\ (Looping(Now[m]) /\ Now[m].top = [k |-> "done", out |-> [ret |-> Yield]]) \/ CutShort(m)
      BY <2>6, YieldComesBack, FunctionsAreNoExits, NamesAreValues DEF Fn
    <2>9. m \in Nat /\ k < m /\ Follows(k, m) BY <2>2, <2>7, <2>8, FollowsOn
    <2>10. CASE CutShort(m) BY <2>1, <2>9, <2>10, CutBefore DEF YieldNowDoes
    <2>11. CASE Looping(Now[m]) /\ Now[m].top = [k |-> "done", out |-> [ret |-> Yield]]
      <3>1. \A j \in (k + 1)..m : Stopping(Now[j])
        <4>1. Stopping(Now[m]) BY <2>11 DEF Stopping, Get
        <4>2. \A j \in (k + 1)..m : j = k + 1 \/ j = (k + 1) + 1 \/ j = m BY <2>2
        <4> QED BY <2>8, <4>1, <4>2
      <3> HIDE DEF m
      <3>2. \/ StaysStopped(k) \/ InterruptTakes(k)
            \/ \E i \in Nat : k < i /\ Follows(k, i) /\ Stage(Now[i], succeed(Undefined), 10) /\ \E j \in k..(i - 1) : CallOver(Now[j])
        BY <2>2, <2>5, <2>9, <2>11, <3>1, StopsFor
      <3>3. CASE StaysStopped(k) \/ InterruptTakes(k) BY <2>1, <3>3, CutBefore DEF YieldNowDoes, CutShort
      <3>4. ASSUME NEW i \in Nat, k < i, Follows(k, i), Stage(Now[i], succeed(Undefined), 10), \E j \in k..(i - 1) : CallOver(Now[j])
            PROVE YieldNowDoes(n)
        <4>1. Begins(i, succeed(Undefined)) /\ Follows(n, i) BY <2>1, <3>4, FollowsOn DEF Begins
        <4>2. CASE CutShort(i) BY <4>1, <4>2, CutBefore DEF YieldNowDoes
        <4>3. CASE \E j : EndsWith(i, j, succeed(Undefined))
          <5>1. PICK j : EndsWith(i, j, succeed(Undefined)) BY <4>3
          <5>2. EndsWith(n, j, succeed(Undefined)) /\ j \in Nat /\ i <= j BY <4>1, <5>1, EndsAfter DEF EndsWith, Follows
          <5>3. PICK l \in k..(i - 1) : CallOver(Now[l]) BY <3>4
          <5>4. l \in n..j BY <2>1, <2>2, <3>4, <5>2 DEF Follows
          <5> QED BY <5>2, <5>3, <5>4 DEF YieldNowDoes
        <4> QED BY <4>1, <4>2, <4>3, SucceedContract
      <3> QED BY <3>2, <3>3, <3>4
    <2> QED BY <2>8, <2>10, <2>11
  <1> QED BY <1>1, GetsItsTurn DEF YieldNowDoes
====
