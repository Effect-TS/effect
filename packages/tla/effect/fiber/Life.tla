---- MODULE Life ----
\* The whole life of a fiber, of any fiber, and what it means that an effect starts on it
\* and ends. Contracts of effects say no more than that, so what is built from them needs
\* to know nothing about how the fiber works.
EXTENDS Account

\* The fiber at the moment n, and the calls of outside code made from then to the next.
\* When the fiber is stopped at n and goes on, WokenBy[n] is the call that did it: which
\* function code outside called, with what.
CONSTANTS Now, Made, WokenBy
Stack(n) == Now[n].view.stack
Cause(n) == Now[n].view.k__5f_interruptedCause

Fields == {"stack", "k__5f_deferredInterrupt", "currentOpCount", "k__5f_yielded", "k__5f_interruptedCause", "interruptible",
           "k__5f_exit", "k__5f_observers", "k__5f_autoYielded", "k__5f_running"}
\* Code outside that holds the fiber may interrupt it, observe it and change its context.
\* It does not reach the rest.
Touched(s, t) ==
  /\ t.top = s.top /\ t.below = s.below /\ DOMAIN t.view = DOMAIN s.view
  /\ t.view.stack = s.view.stack /\ t.view.interruptible = s.view.interruptible
  /\ t.view.k__5f_exit = s.view.k__5f_exit /\ t.view.k__5f_yielded = s.view.k__5f_yielded
  /\ t.view.k__5f_autoYielded = s.view.k__5f_autoYielded
\* It takes a step, and the code the step called may touch it. What getCont lists is no
\* call: it writes to a function it was given.
Moves(n) ==
  \E mid : /\ Step(Now[n], mid, Made[n])
           /\ Now[n + 1] = mid \/ (Made[n] # <<>> /\ Owner(Now[n].top) # SearchName /\ Touched(mid, Now[n + 1]))
\* It stopped, or it exited.
Rests(n) == CallOver(Now[n]) /\ Made[n] = <<>> /\ Touched(Now[n], Now[n + 1])
\* It stopped and goes on with the effect y. What goes on with a fiber is what it left
\* when it stopped, and interruptUnsafe, when the fiber is interruptible.
\*   A task it left with the scheduler goes on with the effect in it, and the function
\*   callback gave register with the one it is called with. The contracts of these
\*   functions say so, and that only the first call counts: GoesOnAsStated in Observers.
Stopping(s) ==
  \/ Get(s.top, "k") = "done" /\ Get(s.top, "out") = [ret |-> Yield]
  \/ Get(s.top, "k") = "resume" /\ Get(s.top, "out") = [ret |-> Yield]
  \/ CallOver(s)
TaskOf(auto, y) == Closure("effect/internal/effect#FiberImpl.yieldNow.fn1", <<auto, y, Fiber>>)
GoesOnFiber(f) == f = Resume \/ \E auto, y : f = TaskOf(auto, y)
Left(j, n, f) ==
  /\ j \in 0..(n - 1) /\ (\A i \in (j + 1)..n : Stopping(Now[i])) /\ GoesOnFiber(f)
  /\ \E i \in DOMAIN Made[j] : Get(Made[j][i], "args")[1] = f
GoesOnTo(call, y, view) ==
  /\ \A auto, z : call.fn = TaskOf(auto, z) => y = z /\ view.k__5f_autoYielded = auto
  /\ call.fn = Resume => y = Arg(call.args, 1)
Wakes(n) ==
  /\ CallOver(Now[n]) /\ Exit(Now[n]) = Undefined /\ Made[n] = <<>>
  /\ Now[n + 1].below = Nobody /\ DOMAIN Now[n + 1].view = DOMAIN Now[n].view /\ Stack(n + 1) = Stack(n)
  /\ Exit(Now[n + 1]) = Undefined /\ Now[n + 1].view.k__5f_yielded = Now[n].view.k__5f_yielded
  /\ \E y : /\ Now[n + 1].top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<y>>]
            /\ \/ y = FailCause(Cause(n + 1)) /\ Now[n + 1].view.interruptible = TRUE
               \/ (\A j, f : Left(j, n, f) => WokenBy[n].fn = f) /\ GoesOnTo(WokenBy[n], y, Now[n + 1].view)
\* What types say: flags are booleans, what is run is an effect, and what tells that a
\* fiber goes on does not throw.
Typed(n) ==
  /\ Proper(Now[n]) /\ ProperCall(Now[n]) /\ GivenEffects(Now[n])
  /\ Now[n].view.interruptible \in BOOLEAN /\ Now[n].view.k__5f_deferredInterrupt \in BOOLEAN
  /\ Now[n].view.k__5f_autoYielded \in BOOLEAN
  /\ Get(Now[n].top, "k") = "enter" /\ Owner(Now[n].top) = EvaluateName /\ Exit(Now[n]) = Undefined => ~Finished(Now[n + 1].top)

\* It starts with a call of evaluate, nothing on the stack and no exit.
ASSUME FiberLives ==
  /\ \E x : Starts(Now[0], x)
  /\ Stack(0) = <<>> /\ Fields \subseteq DOMAIN Now[0].view /\ Exit(Now[0]) = Undefined /\ Now[0].view.k__5f_yielded = Undefined
  /\ \A n \in Nat : Typed(n) /\ (Moves(n) \/ Rests(n) \/ Wakes(n))

\* What holds at every moment.
Good(n) ==
  /\ Sound(Now[n]) /\ Orderly(Now[n]) /\ Emptied(Now[n])
  /\ Fields \subseteq DOMAIN Now[n].view /\ IsList(Stack(n))
LEMMA NobodyFinds == \A s : Calling(s) /\ (Get(s.top, "k") = "enter") => Orderly(s) /\ ~FoundNothing(s)
  BY NobodyApart, KindOf DEF FoundNothing, Searched, Evaluated, Calling, Orderly
LEMMA GoodStarts == \A n, y :
  /\ Starts(Now[n], y) /\ Fields \subseteq DOMAIN Now[n].view /\ IsList(Stack(n)) => Good(n)
  <1> SUFFICES ASSUME NEW n, NEW y, Starts(Now[n], y), Fields \subseteq DOMAIN Now[n].view, IsList(Stack(n)) PROVE Good(n) OBVIOUS
  <1>1. Sound(Now[n]) /\ Calling(Now[n]) /\ Get(Now[n].top, "k") = "enter" BY StartSound DEF Starts, Calling, Get
  <1>2. Orderly(Now[n]) /\ ~FoundNothing(Now[n]) BY <1>1, NobodyFinds
  <1> QED BY <1>1, <1>2 DEF Good, Emptied, Fields
LEMMA TouchedGood == \A s, t :
  Touched(s, t) /\ Sound(s) /\ Orderly(s) /\ Emptied(s) => Sound(t) /\ Orderly(t) /\ Emptied(t)
  <1> SUFFICES ASSUME NEW s, NEW t, Touched(s, t), Sound(s), Orderly(s), Emptied(s) PROVE Sound(t) /\ Orderly(t) /\ Emptied(t)
    OBVIOUS
  <1>1. Sound(t) BY DEF Touched, Sound, Placed, Runs1, Exit
  <1>2. Orderly(t) BY DEF Touched, Orderly, Evaluated, Searched, Valued, Looping, Calling
  <1>3. Emptied(t)
    <2>1. FoundNothing(t) <=> FoundNothing(s) BY DEF Touched, FoundNothing, Searched, Evaluated
    <2>2. Calling(t) <=> Calling(s) BY DEF Touched, Calling
    <2>3. Yielding(t) <=> Yielding(s) BY DEF Touched, Yielding, Evaluated, Looping
    <2>4. YieldsExit(t.view) <=> YieldsExit(s.view) BY DEF Touched, YieldsExit
    <2> QED BY <2>1, <2>2, <2>3, <2>4 DEF Touched, Emptied
  <1> QED BY <1>1, <1>2, <1>3
LEMMA StepFields == \A s, t, e : Step(s, t, e) => DOMAIN t.view = DOMAIN s.view
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, Step(s, t, e) PROVE DOMAIN t.view = DOMAIN s.view OBVIOUS
  <1>1. CASE t = Returned(s) BY <1>1 DEF Returned, Running
  <1>2. CASE \E b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    <2>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>2
    <2> QED BY <2>1, EachKeepsTo, Tops DEF Every
  <1> QED BY <1>1, <1>2 DEF Step
LEMMA MovesGood == ASSUME NEW n \in Nat, Good(n), Moves(n), Typed(n), Typed(n + 1) PROVE Good(n + 1)
  <1>1. PICK mid : Step(Now[n], mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY DEF Moves
  <1>2. mid.top = Now[n + 1].top /\ mid.below = Now[n + 1].below BY <1>1 DEF Touched
  <1>3. Proper(mid) /\ ProperCall(mid) BY <1>2 DEF Typed, Proper, ProperCall
  <1>4. Sound(mid) /\ Orderly(mid) /\ Emptied(mid) BY <1>1, <1>3, AccountKept DEF Good
  <1>5. DOMAIN mid.view = DOMAIN Now[n].view BY <1>1, StepFields
  <1>6. IsList(mid.view.stack) BY <1>1, StepKeepsStack DEF Good, Typed, Fields, Stack
  <1> QED BY <1>1, <1>4, <1>5, <1>6, TouchedGood DEF Good, Touched, Stack
LEMMA Always == \A n \in Nat : Good(n) /\ Typed(n)
  <1> DEFINE S == {n \in Nat : Good(n)}
  <1>1. 0 \in S
    <2>1. IsList(<<>>) BY DEF IsList
    <2> QED BY <2>1, FiberLives, GoodStarts
  <1>2. ASSUME NEW n \in S PROVE n + 1 \in S
    <2>1. n \in Nat /\ n + 1 \in Nat /\ Good(n) /\ Typed(n) /\ Typed(n + 1) BY FiberLives
    <2>2. CASE Moves(n) BY <2>1, <2>2, MovesGood
    <2>3. CASE Rests(n) BY <2>1, <2>3, TouchedGood DEF Rests, Good, Touched, Stack
    <2>4. CASE Wakes(n)
      <3>1. PICK y : Now[n + 1].top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<y>>] BY <2>4 DEF Wakes
      <3>2. Fields \subseteq DOMAIN Now[n + 1].view /\ IsList(Stack(n + 1)) BY <2>1, <2>4 DEF Wakes, Good
      <3>3. Starts(Now[n + 1], y) BY <2>4, <3>1, <3>2 DEF Wakes, Starts, Fields
      <3> QED BY <2>1, <3>2, <3>3, GoodStarts
    <2> QED BY <2>1, <2>2, <2>3, <2>4, FiberLives
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1> QED BY <1>4, FiberLives

\* An outcome comes to what waited on the stack when the moment n was.
Comes(n, m) == Arrives(Now[m]) /\ Stack(m) = Stack(n)
\* What goes on at k takes the place of what started at n: the same waits for it, and no
\* outcome came to that yet.
Follows(n, k) == n \in Nat /\ k \in Nat /\ n <= k /\ Stack(k) = Stack(n) /\ \A j \in n..(k - 1) : ~Comes(n, j)

\* The effect x starts at n: it is what the fiber does next.
Stage(s, x, r) ==
  \/ r = 10 /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(EvaluateName) /\ Given(s.top) = x
     /\ s.below = Nobody /\ Exit(s) = Undefined
  \/ r = 9 /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(LoopName) /\ Given(s.top) = x /\ EvaluateWaits(s.below)
  \/ r = 8 /\ \E o : Makes(o, x) /\ Called(s, o)
  \/ r = 7 /\ \E o : Makes(o, x) /\ Back(s, o)
  \/ r = 6 /\ AboutToRun(s, x)
  \/ r = 5 /\ Evaluating(s, x) /\ s.view.k__5f_deferredInterrupt = FALSE
Begins(n, x) == n \in Nat /\ \E r \in 5..10 : Stage(Now[n], x, r)

\* The exit an outcome is, on its way down the stack. The fiber may be passing over the
\* handlers of a failure because it was interrupted: then its interrupts are added, and
\* typed failures may be left out.
OutcomeOf(s, o) ==
  \/ \E x : o = succeed(x) /\ Searching(s, AskValue, Givers, x)
  \/ \E c : o = FailCause(c) /\ Searching(s, AskCause, Fails, c)
  \/ \E c, ic :
       /\ Get(s.top, "saved") = <<AskCause>> /\ Arrives(s) /\ LoopWaits(s.below.below)
       /\ Get(s.below.top, "k") = "wait" /\ Get(s.below.top, "of") = FailName /\ Get(s.below.top, "saved") = <<c, ic>>
       /\ o = FailCause(AddInterrupts(c, ic)) \/ \E rs : o = FailCause(AddInterrupts(CauseOf(rs), ic))
\* What started at n ends at m, with the exit o.
EndsWith(n, m, o) == Follows(n, m) /\ Arrives(Now[m]) /\ OutcomeOf(Now[m], o)
\* It does not end, because the fiber stopped and nothing goes on with it.
StaysStopped(n) ==
  /\ \E k \in Nat : n <= k /\ \A j \in Nat : k <= j => Rests(j)
  /\ \A m, o : ~EndsWith(n, m, o)
\* The fiber was interrupted: the failure with the interrupt takes the place of what
\* started at n.
InterruptTakes(n) == \E k, c : Follows(n, k) /\ n < k /\ Begins(k, FailCause(c)) /\ \E j \in n..k : c = Cause(j)
\* What goes on at k does so for the frame, which started at n and waits for its outcome.
Inside(n, k, frame) ==
  n \in Nat /\ k \in Nat /\ n < k /\ Stack(k) = Stack(n) \o <<frame>> /\ \A j \in n..k : ~Comes(n, j)

LEMMA Least == \A S \in SUBSET Nat : (\E i \in S : TRUE) => \E i \in S : \A j \in S : i <= j
  <1> SUFFICES ASSUME NEW S \in SUBSET Nat, NEW i0 \in S, \A i \in S : \E j \in S : j < i PROVE FALSE
    <2>1. \A i, j \in Nat : ~(i <= j) => j < i OBVIOUS
    <2> QED BY <2>1
  <1> DEFINE N == {n \in Nat : \A j \in S : j > n}
  <1>1. 0 \in N
    <2>1. \A j \in S : j \in Nat OBVIOUS
    <2>2. \A j \in S : j # 0 BY <2>1
    <2> QED BY <2>1, <2>2
  <1>2. ASSUME NEW n \in N PROVE n + 1 \in N
    <2>1. n \in Nat /\ \A j \in S : j \in Nat /\ j > n OBVIOUS
    <2>2. n + 1 \notin S
      <3>1. ASSUME n + 1 \in S PROVE FALSE
        <4>1. PICK j \in S : j < n + 1 BY <3>1
        <4> QED BY <2>1, <4>1
      <3> QED BY <3>1
    <2>3. \A j \in S : j > n + 1 BY <2>1, <2>2
    <2> QED BY <2>1, <2>3
  <1>3. N \in SUBSET Nat OBVIOUS
  <1>4. N = Nat
    <2> HIDE DEF N
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1>5. i0 \in Nat /\ i0 \in N BY <1>4
  <1> QED BY <1>5

LEMMA FollowsItself == \A n \in Nat : Follows(n, n)
  BY DEF Follows
LEMMA FollowsOne == \A n \in Nat : Stack(n + 1) = Stack(n) /\ ~Arrives(Now[n]) => Follows(n, n + 1)
  BY DEF Follows, Comes
LEMMA FollowsOn == \A n, k, m : Follows(n, k) /\ Follows(k, m) => Follows(n, m)
  <1> SUFFICES ASSUME NEW n, NEW k, NEW m, Follows(n, k), Follows(k, m) PROVE Follows(n, m) OBVIOUS
  <1>1. ASSUME NEW j \in n..(m - 1) PROVE ~Comes(n, j)
    <2>1. j \in n..(k - 1) \/ j \in k..(m - 1) BY DEF Follows
    <2> QED BY <2>1 DEF Follows, Comes
  <1> QED BY <1>1 DEF Follows
LEMMA EndsAfter == \A n, k, m, o : Follows(n, k) => (EndsWith(k, m, o) <=> EndsWith(n, m, o))
  <1> SUFFICES ASSUME NEW n, NEW k, NEW m, NEW o, Follows(n, k), EndsWith(n, m, o) PROVE EndsWith(k, m, o)
    BY FollowsOn DEF EndsWith
  <1>1. Comes(n, m) /\ m \in Nat /\ n <= m BY DEF EndsWith, Follows, Comes
  <1>2. k <= m BY <1>1 DEF Follows
  <1>3. \A j \in k..(m - 1) : ~Comes(k, j) BY <1>1 DEF EndsWith, Follows, Comes
  <1> QED BY <1>1, <1>2, <1>3 DEF EndsWith, Follows, Comes
LEMMA EndsOnce == \A n, m, o, m1, o1 : EndsWith(n, m, o) /\ EndsWith(n, m1, o1) => m1 = m
  <1> SUFFICES ASSUME NEW n, NEW m, NEW o, NEW m1, NEW o1, EndsWith(n, m, o), EndsWith(n, m1, o1) PROVE m1 = m OBVIOUS
  <1>1. Comes(n, m) /\ Comes(n, m1) /\ m \in Nat /\ m1 \in Nat /\ n <= m /\ n <= m1 BY DEF EndsWith, Follows, Comes
  <1>2. ~(m < m1) /\ ~(m1 < m) BY <1>1 DEF EndsWith, Follows
  <1> QED BY <1>1, <1>2

\* What is on the stack stays there until an outcome comes to it.
LEMMA StackStep == ASSUME NEW n \in Nat, NEW st, IsList(st), Grows(st, Stack(n)), ~(Arrives(Now[n]) /\ Stack(n) = st)
                   PROVE  Grows(st, Stack(n + 1))
  <1>1. Good(n) /\ Typed(n) BY Always
  <1>2. CASE Moves(n)
    <2>1. PICK mid : Step(Now[n], mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <1>2 DEF Moves
    <2>2. Keeps(st, mid.view) BY <1>1, <2>1, StepKeepsStack DEF Good, Typed, Fields, Stack, Keeps
    <2> QED BY <2>1, <2>2 DEF Keeps, Touched, Stack
  <1>3. CASE Rests(n) BY <1>3 DEF Rests, Touched, Stack
  <1>4. CASE Wakes(n) BY <1>4 DEF Wakes
  <1> QED BY <1>2, <1>3, <1>4, FiberLives
LEMMA StackUntil ==
  ASSUME NEW n \in Nat, NEW st, IsList(st), Grows(st, Stack(n)), NEW m \in Nat, n <= m,
         \A j \in n..(m - 1) : ~(Arrives(Now[j]) /\ Stack(j) = st)
  PROVE  Grows(st, Stack(m))
  <1> DEFINE S == {i \in Nat : n + i <= m => Grows(st, Stack(n + i))}
  <1>1. 0 \in S OBVIOUS
  <1>2. ASSUME NEW i \in S PROVE i + 1 \in S
    <2>1. i \in Nat /\ i + 1 \in Nat /\ n + i \in Nat /\ (n + i) + 1 = n + (i + 1) /\ (n + i <= m => Grows(st, Stack(n + i))) OBVIOUS
    <2>2. ASSUME n + (i + 1) <= m PROVE Grows(st, Stack(n + (i + 1)))
      <3>1. n + i <= m /\ n + i \in n..(m - 1) BY <2>1, <2>2
      <3>2. Grows(st, Stack((n + i) + 1)) BY <2>1, <3>1, StackStep
      <3> QED BY <2>1, <3>2
    <2> QED BY <2>1, <2>2
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1>5. m - n \in S /\ n + (m - n) = m BY <1>4
  <1> QED BY <1>5
LEMMA NotOneMore == \A st, x : IsList(st) => ~Grows(st \o <<x>>, st)
  <1> SUFFICES ASSUME NEW st, NEW x, IsList(st), Grows(st \o <<x>>, st) PROVE FALSE OBVIOUS
  <1>1. st \in Seq({st[i] : i \in DOMAIN st} \cup {x}) /\ <<x>> \in Seq({st[i] : i \in DOMAIN st} \cup {x}) BY DEF IsList
  <1>2. Len(st \o <<x>>) = Len(st) + 1 /\ Len(st) \in Nat BY <1>1
  <1>3. IsList(st \o <<x>>) BY OnTop
  <1> QED BY <1>2, <1>3 DEF Grows
\* Whoever arrives brings an outcome.
LEMMA Brings == \A n \in Nat : Arrives(Now[n]) => \E o : OutcomeOf(Now[n], o)
  <1> SUFFICES ASSUME NEW n \in Nat, Arrives(Now[n]) PROVE \E o : OutcomeOf(Now[n], o) OBVIOUS
  <1>1. Good(n) BY Always
  <1>2. Searched(Now[n])
    <2>1. ~Calling(Now[n]) BY <1>1, NobodyIsNot, KindOf DEF Good, Sound, Placed, Calling, Arrives, SearchName, EvaluateName
    <2>2. ~Finished(Now[n].top) BY KindOf DEF Arrives
    <2> QED BY <1>1, <2>1, <2>2, AskerNames DEF Good, Orderly, Evaluated, Valued, Looping, Arrives, Internal, LoopName, SearchName
  <1>3. PICK asked \in {AskValue, AskCause} : ForAnswer(Now[n].below, asked) /\ Get(Now[n].top, "saved") = <<asked>>
    BY <1>2, KindOf DEF Searched, Arrives
  <1>4. Get(Now[n].top, "of") = SearchName BY DEF Arrives, Owner
  <1>5. CASE asked = AskValue BY <1>3, <1>4, <1>5 DEF ForAnswer, OutcomeOf, Searching, Waiting, Arrives, AskValue, AskCause, Looking
  <1>6. CASE asked = AskCause
    <2>1. /\ Get(Now[n].below.top, "k") = "wait" /\ LoopWaits(Now[n].below.below) /\ Get(Now[n].below.top, "of") = FailName
          /\ (\E c : Get(Now[n].below.top, "saved") = <<c>>) \/ (\E c, ic : Get(Now[n].below.top, "saved") = <<c, ic>>)
      BY <1>3, <1>6 DEF ForAnswer, AskValue, AskCause
    <2>2. ASSUME NEW c, Get(Now[n].below.top, "saved") = <<c>> PROVE OutcomeOf(Now[n], FailCause(c))
      BY <1>3, <1>4, <1>6, <2>1, <2>2 DEF OutcomeOf, Searching, Waiting, Fails, Arrives, Looking
    <2>3. ASSUME NEW c, NEW ic, Get(Now[n].below.top, "saved") = <<c, ic>> PROVE OutcomeOf(Now[n], FailCause(AddInterrupts(c, ic)))
      BY <1>3, <1>6, <2>1, <2>3 DEF OutcomeOf
    <2> QED BY <2>1, <2>2, <2>3
  <1> QED BY <1>5, <1>6
====
