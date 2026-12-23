---- MODULE Observers ----
\* What code that holds a fiber sees of it, over its whole life.
EXTENDS Turns

\* The exit is set at most once: once the fiber has one, it keeps it. So pollUnsafe gives
\* undefined until the fiber exits and that exit ever after.
THEOREM ExitIsKept ==
  ASSUME NEW n \in Nat, Exit(Now[n]) # Undefined PROVE \A k \in Nat : Exit(Now[n + k]) = Exit(Now[n])
  <1> DEFINE S == {k \in Nat : Exit(Now[n + k]) = Exit(Now[n])}
  <1>1. 0 \in S OBVIOUS
  <1>2. ASSUME NEW k \in S PROVE k + 1 \in S
    <2>1. k \in Nat /\ n + k \in Nat /\ (n + k) + 1 = n + (k + 1) /\ (n + k) + 1 \in Nat /\ Exit(Now[n + k]) = Exit(Now[n]) OBVIOUS
    <2>2. Good(n + k) /\ Typed((n + k) + 1) BY <2>1, Always
    <2>3. Exit(Now[(n + k) + 1]) = Exit(Now[n + k])
      <3>1. CASE Moves(n + k)
        <4>1. PICK mid : /\ Step(Now[n + k], mid, Made[n + k])
                         /\ Now[(n + k) + 1] = mid \/ (Made[n + k] # <<>> /\ Touched(mid, Now[(n + k) + 1]))
          BY <3>1 DEF Moves
        <4>2. Proper(mid) BY <2>2, <4>1 DEF Typed, Proper, Touched
        <4>3. Exit(mid) = Exit(Now[n + k]) BY <2>1, <2>2, <4>1, <4>2, StepSound DEF Good
        <4> QED BY <4>1, <4>3 DEF Touched, Exit
      <3>2. CASE Rests(n + k) BY <3>2 DEF Rests, Touched, Exit
      <3>3. CASE Wakes(n + k) BY <2>1, <3>3 DEF Wakes
      <3> QED BY <2>1, <3>1, <3>2, <3>3, FiberLives
    <2> QED BY <2>1, <2>3
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1> QED BY <1>4

\* evaluate is calling the observers os with the fiber's exit, and the first i were
\* called. No other state calls them, so a fiber without an exit calls none.
CallsObservers(s, os, i) ==
  /\ Get(s.top, "k") = "head" /\ Owner(s.top) = EvaluateName /\ s.below = Nobody
  /\ Get(s.top, "values")[1] = i /\ Get(s.top, "saved")[1] = os /\ Get(s.top, "saved")[2] = Exit(s)
THEOREM ObserversSeeTheExit ==
  ASSUME NEW n \in Nat, NEW os, NEW i, CallsObservers(Now[n], os, i) PROVE Exit(Now[n]) # Undefined
  BY Always DEF Good, Sound, CallsObservers
\* The step in which the fiber gets its exit: it had none, the observers it has are the
\* ones that are called, starting with the first, and it has none left.
THEOREM ExitIsTold ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Step(s, t, e), Proper(t), Exit(s) = Undefined, Exit(t) # Undefined
  PROVE  /\ e = <<>> /\ t.view.k__5f_observers = Undefined
         /\ s.view.k__5f_observers = Undefined => CallOver(t)
         /\ s.view.k__5f_observers # Undefined => CallsObservers(t, s.view.k__5f_observers, 0)
  <1>1. ~Finished(s.top) BY SoundDone DEF Exit
  <1>2. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>1 DEF Step, Finished
  <1>3. ~Runs1(s) BY <1>1, <1>2, SoundInside
  <1>4. s.below = Nobody /\ Owner(s.top) = EvaluateName BY <1>1, <1>3 DEF Sound, Placed, Runs1
  <1>5. Evaluates(s.top, s.view, b, w, e) BY <1>2, <1>4, Does_effect_FiberImpl_evaluate DEF EvaluateName
  <1>6. {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN s.view BY DEF Sound
  <1>7. ASSUME NEW exit, TakesExit(s.view, w, exit), e = <<>>,
               \/ s.view.k__5f_observers = Undefined /\ Hands(b, Undefined)
               \/ s.view.k__5f_observers # Undefined /\ Notifying(b, s.view.k__5f_observers, 0, exit)
        PROVE /\ t.view.k__5f_observers = Undefined
              /\ s.view.k__5f_observers = Undefined => CallOver(t)
              /\ s.view.k__5f_observers # Undefined => CallsObservers(t, s.view.k__5f_observers, 0)
    <2>1. CASE s.view.k__5f_observers = Undefined /\ Hands(b, Undefined)
      BY <1>2, <1>4, <1>6, <1>7, <2>1, LeavesOne DEF Hands, Gives, Top1, CallOver, Finished, TakesExit
    <2>2. CASE s.view.k__5f_observers # Undefined /\ Notifying(b, s.view.k__5f_observers, 0, exit)
      <3>1. PICK z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = EvaluateName
                     /\ Get(z, "values")[1] = 0 /\ Get(z, "saved")[1] = s.view.k__5f_observers /\ Get(z, "saved")[2] = exit
        BY <2>2 DEF Notifying, Get
      <3>2. t.view = w /\ t.top = z /\ t.below = Nobody BY <1>2, <1>4, <3>1, LeavesOne DEF Top1
      <3>3. Exit(t) = exit /\ t.view.k__5f_observers = Undefined BY <1>6, <1>7, <3>2 DEF Exit, TakesExit
      <3> QED BY <2>2, <3>1, <3>2, <3>3 DEF CallsObservers, Owner
    <2> QED BY <1>7, <2>1, <2>2
  <1>8. ASSUME w.k__5f_exit = Undefined PROVE FALSE
    <2>1. t.view = w BY <1>2, EachKeepsTo, Tops
    <2> QED BY <1>8, <2>1 DEF Exit
  <1>9. CASE Get(s.top, "k") = "enter" BY <1>5, <1>6, <1>8, <1>9 DEF Evaluates, Exited, Exit
  <1>10. CASE Get(s.top, "k") = "resume"
    <2>1. PICK y : Get(s.top, "out") = [ret |-> y] BY <1>4, <1>10 DEF Sound
    <2>2. ~Has(Get(s.top, "out"), "thrown") BY <2>1 DEF Has
    <2>3. e = <<>> BY <1>5, <1>10 DEF Evaluates
    <2>4. ~(w = s.view) /\ \A z : ~(w = [s.view EXCEPT !.interruptible = z]) BY <1>6, <1>8 DEF Exit
    <2> QED BY <1>5, <1>7, <1>10, <2>2, <2>3, <2>4 DEF Evaluates
  <1>11. CASE Get(s.top, "k") = "head" BY <1>4, <1>11 DEF Sound
  <1> QED BY <1>5, <1>9, <1>10, <1>11 DEF Evaluates
\* Each of these steps calls the next observer, once, with the exit. After the last one
\* the call is over. It is also over if one throws: the ones after it are not called.
LEMMA ObserverIsCalled ==
  ASSUME NEW s, NEW t, NEW e, NEW os, NEW i \in Nat, Step(s, t, e), CallsObservers(s, os, i)
  PROVE  \/ i >= Len(os) /\ e = <<>> /\ CallOver(t)
         \/ /\ i + 1 <= Len(os)
            /\ \/ \E r : e = <<Call(os[i + 1], <<Exit(s)>>, [ret |-> r])>> /\ CallsObservers(t, os, i + 1) /\ t.view = s.view
               \/ \E err : e = <<Call(os[i + 1], <<Exit(s)>>, [thrown |-> err])>> /\ CallOver(t) /\ t.view = s.view
  <1>1. ~Finished(s.top) BY KindOf DEF CallsObservers
  <1>2. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>1 DEF Step, Finished
  <1>3. Evaluates(s.top, s.view, b, w, e) BY <1>2, Does_effect_FiberImpl_evaluate DEF EvaluateName, CallsObservers
  <1>4. s.below = Nobody BY DEF CallsObservers
  <1>5. ASSUME NEW o, Gives(b, o) PROVE CallOver(t) /\ t.view = w BY <1>2, <1>4, <1>5, LeavesOne DEF Gives, Top1, CallOver, Finished
  <1>6. ASSUME Notifying(b, os, i + 1, Exit(s)), w = s.view PROVE CallsObservers(t, os, i + 1) /\ t.view = s.view
    <2>1. PICK z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = EvaluateName
                   /\ Get(z, "values")[1] = i + 1 /\ Get(z, "saved")[1] = os /\ Get(z, "saved")[2] = Exit(s)
      BY <1>6 DEF Notifying, Get
    <2>2. t.view = w /\ t.top = z /\ t.below = Nobody BY <1>2, <1>4, <2>1, LeavesOne DEF Top1
    <2> QED BY <1>6, <2>1, <2>2 DEF CallsObservers, Owner, Exit
  <1>7. \/ i >= Len(os) /\ e = <<>> /\ Hands(b, Undefined)
        \/ /\ i + 1 <= Len(os)
           /\ \/ \E r : e = <<Call(os[i + 1], <<Exit(s)>>, [ret |-> r])>> /\ Notifying(b, os, i + 1, Exit(s)) /\ w = s.view
              \/ \E err : e = <<Call(os[i + 1], <<Exit(s)>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err]) /\ w = s.view
    BY <1>3 DEF Evaluates, CallsObservers
  <1> QED BY <1>5, <1>6, <1>7 DEF Hands
\* So, all together: from there the j-th step calls the j-th observer, each once and in
\* order, until one throws or all were called.
THEOREM ObserversAreCalled ==
  ASSUME NEW os, NEW n \in Nat, CallsObservers(Now[n], os, 0), Len(os) \in Nat
  PROVE  \A j \in Nat : j <= Len(os) =>
           \/ /\ CallsObservers(Now[n + j], os, j) /\ Exit(Now[n + j]) = Exit(Now[n])
              /\ \A k \in 0..(j - 1) : \E r : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [ret |-> r])>>
           \/ \E k \in 0..(j - 1) : \E err : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [thrown |-> err])>>
  <1> DEFINE Done(j) == /\ CallsObservers(Now[n + j], os, j) /\ Exit(Now[n + j]) = Exit(Now[n])
                        /\ \A k \in 0..(j - 1) : \E r : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [ret |-> r])>>
             Threw(j) == \E k \in 0..(j - 1) : \E err : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [thrown |-> err])>>
             S == {j \in Nat : j <= Len(os) => Done(j) \/ Threw(j)}
  <1>1. 0 \in S OBVIOUS
  <1>2. ASSUME NEW j \in S PROVE j + 1 \in S
    <2>1. j \in Nat /\ j + 1 \in Nat /\ n + j \in Nat /\ (n + j) + 1 = n + (j + 1) /\ (j + 1) - 1 = j OBVIOUS
    <2>2. SUFFICES ASSUME j + 1 <= Len(os) PROVE Done(j + 1) \/ Threw(j + 1) BY <2>1
    <2>3. Done(j) \/ Threw(j) BY <2>1, <2>2
    <2>4. CASE Threw(j)
      <3>1. PICK k \in 0..(j - 1) : \E err : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [thrown |-> err])>> BY <2>4
      <3>2. k \in 0..((j + 1) - 1) BY <2>1
      <3> QED BY <3>1, <3>2
    <2>5. CASE Done(j)
      <3>1. CallsObservers(Now[n + j], os, j) /\ Exit(Now[n + j]) = Exit(Now[n]) BY <2>5
      <3>2. PICK mid : /\ Step(Now[n + j], mid, Made[n + j])
                       /\ Now[(n + j) + 1] = mid \/ (Made[n + j] # <<>> /\ Touched(mid, Now[(n + j) + 1]))
        <4>1. ~CallOver(Now[n + j]) BY <3>1, KindOf DEF CallOver, CallsObservers
        <4> QED BY <2>1, <4>1, MovesOn
      <3>3. \/ \E r : /\ Made[n + j] = <<Call(os[j + 1], <<Exit(Now[n + j])>>, [ret |-> r])>>
                      /\ CallsObservers(Now[(n + j) + 1], os, j + 1) /\ Exit(Now[(n + j) + 1]) = Exit(Now[n + j])
            \/ \E err : Made[n + j] = <<Call(os[j + 1], <<Exit(Now[n + j])>>, [thrown |-> err])>>
        <4>1. \/ \E r : /\ Made[n + j] = <<Call(os[j + 1], <<Exit(Now[n + j])>>, [ret |-> r])>>
                        /\ CallsObservers(mid, os, j + 1) /\ mid.view = Now[n + j].view
              \/ \E err : Made[n + j] = <<Call(os[j + 1], <<Exit(Now[n + j])>>, [thrown |-> err])>>
          BY <2>1, <2>2, <3>1, <3>2, ObserverIsCalled
        <4> QED BY <3>2, <4>1 DEF CallsObservers, Touched, Exit
      <3>4. CASE \E err : Made[n + j] = <<Call(os[j + 1], <<Exit(Now[n + j])>>, [thrown |-> err])>>
        <4>1. j \in 0..((j + 1) - 1) BY <2>1
        <4> QED BY <3>1, <3>4, <4>1
      <3>5. CASE \E r : /\ Made[n + j] = <<Call(os[j + 1], <<Exit(Now[n + j])>>, [ret |-> r])>>
                        /\ CallsObservers(Now[(n + j) + 1], os, j + 1) /\ Exit(Now[(n + j) + 1]) = Exit(Now[n + j])
        <4>1. CallsObservers(Now[n + (j + 1)], os, j + 1) /\ Exit(Now[n + (j + 1)]) = Exit(Now[n]) BY <2>1, <3>1, <3>5 DEF Exit
        <4>2. \A k \in 0..((j + 1) - 1) : \E r : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [ret |-> r])>>
          <5> SUFFICES ASSUME NEW k \in 0..((j + 1) - 1)
                       PROVE \E r : Made[n + k] = <<Call(os[k + 1], <<Exit(Now[n])>>, [ret |-> r])>>
            OBVIOUS
          <5>1. CASE k = j BY <3>1, <3>5, <5>1
          <5>2. CASE k # j
            <6>1. k \in 0..(j - 1) BY <2>1, <5>2
            <6> QED BY <2>5, <6>1
          <5> QED BY <5>1, <5>2
        <4> QED BY <4>1, <4>2
      <3> QED BY <3>3, <3>4, <3>5
    <2> QED BY <2>3, <2>4, <2>5
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1> QED BY <1>4

\* Calls from outside after the fiber exited do nothing to it: evaluate runs nothing,
\* interruptUnsafe interrupts nothing, and an observer is called at once instead of
\* being kept.
THEOREM AfterTheExit == \A a, v, b, w, e : Exited(v) =>
  /\ Get(a, "k") = "enter" /\ Evaluates(a, v, b, w, e) => w = v /\ e = <<>> /\ Hands(b, Undefined)
  /\ InterruptsFiber(a, v, b, w, e) => w = v /\ e = <<>> /\ Hands(b, Undefined)
  /\ AddsObserver(a, v, b, w, e) => w = v /\ CallsAtOnce(Given(a), v.k__5f_exit, b, e)
  /\ Polls(a, v, b, w, e) => Hands(b, v.k__5f_exit)
  BY DEF Evaluates, InterruptsFiber, AddsObserver, Polls
\* A fiber that stopped goes on at most once. Whoever resumes it first marks that:
\* the function register got itself, or evaluate, which tells the ones that share it.
\* From then on they do nothing.
THEOREM ResumedOnce == \A a, v, b, w, e : "k_captured_5f_resumed" \in DOMAIN v =>
  /\ CallbackResumes(a, v, b, w, e) \/ Unblocks(a, v, b, w, e) => Resumed(w) = TRUE
  /\ Resumed(v) = TRUE /\ CallbackResumes(a, v, b, w, e) => Hands(b, Undefined) /\ e = <<>> /\ Resumed(w) = TRUE
  /\ Resumed(v) = TRUE /\ SchedulerResumes(a, v, b, w, e) => Hands(b, Undefined) /\ e = <<>>
  BY DEF CallbackResumes, Unblocks, SchedulerResumes, Resumed, Sets
\* When it goes on, evaluate tells what the fiber left behind, once: it is called and
\* forgotten.
THEOREM GoingOnTells == \A a, v, b, w, e :
  /\ Evaluates(a, v, b, w, e) /\ Get(a, "k") = "enter" /\ ~Exited(v) /\ v.k__5f_yielded # Undefined /\ "k__5f_yielded" \in DOMAIN v
  => /\ w.k__5f_yielded = Undefined
     /\ e = <<Call(v.k__5f_yielded, <<>>, [ret |-> Undefined])>> \/ (\E err : Gives(b, [thrown |-> err]))
  BY DEF Evaluates

\* What Wakes in Life says about how a stopped fiber goes on is what the contracts say of
\* the ones that do it: the task the fiber left with the scheduler goes on with the effect
\* in it, the function callback gave with what it is given, and interruptUnsafe with the
\* failure of the interrupts the fiber has. None of them touches the stack.
THEOREM GoesOnAsStated == \A a, v, b, w, e :
  /\ \A auto, y : SchedulerResumes(a, v, b, w, e) /\ Get(a, "fn") = TaskOf(auto, y) /\ Resumed(v) = FALSE =>
       KeepsStack(v, w) /\ Becomes(b, Fn(EvaluateName), Fiber, <<y>>) /\ Sets(v, w, "k__5f_autoYielded", auto)
  /\ CallbackResumes(a, v, b, w, e) /\ Resumed(v) = FALSE /\ v.k_captured_5f_yielded # FALSE =>
       KeepsStack(v, w) /\ Becomes(b, Fn(EvaluateName), Fiber, <<Given(a)>>)
  /\ InterruptsFiber(a, v, b, w, e) /\ ~Exited(v) /\ v.interruptible = TRUE /\ v.k__5f_running = FALSE /\ "k__5f_interruptedCause" \in DOMAIN v =>
       KeepsStack(v, w) /\ Becomes(b, Fn(EvaluateName), Fiber, <<FailCause(w.k__5f_interruptedCause)>>)
  <1>1. \A auto, y, auto1, y1 : TaskOf(auto, y) = TaskOf(auto1, y1) => auto1 = auto /\ y1 = y BY DEF TaskOf, Closure
  <1>2. ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, NEW auto, NEW y, SchedulerResumes(a, v, b, w, e), Get(a, "fn") = TaskOf(auto, y), Resumed(v) = FALSE
        PROVE KeepsStack(v, w) /\ Becomes(b, Fn(EvaluateName), Fiber, <<y>>) /\ Sets(v, w, "k__5f_autoYielded", auto)
    <2>1. PICK auto1, y1 : /\ TaskOf(auto, y) = TaskOf(auto1, y1) /\ KeepsStack(v, w)
                           /\ Becomes(b, Fn(EvaluateName), Fiber, <<y1>>) /\ Sets(v, w, "k__5f_autoYielded", auto1)
      BY <1>2 DEF SchedulerResumes, TaskOf
    <2> QED BY <1>1, <2>1
  <1>3. ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, InterruptsFiber(a, v, b, w, e), ~Exited(v), v.interruptible = TRUE, v.k__5f_running = FALSE,
               "k__5f_interruptedCause" \in DOMAIN v
        PROVE KeepsStack(v, w) /\ Becomes(b, Fn(EvaluateName), Fiber, <<FailCause(w.k__5f_interruptedCause)>>)
    BY <1>3 DEF InterruptsFiber, Sets
  <1>4. ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, CallbackResumes(a, v, b, w, e), Resumed(v) = FALSE, v.k_captured_5f_yielded # FALSE
        PROVE KeepsStack(v, w) /\ Becomes(b, Fn(EvaluateName), Fiber, <<Given(a)>>)
    BY <1>4 DEF CallbackResumes
  <1> QED BY <1>2, <1>3, <1>4
====
