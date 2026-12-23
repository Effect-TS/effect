---- MODULE Waits ----
\* A frame waits for what runs inside it: what comes of that is given to the frame, or
\* goes past it.
EXTENDS Endings

LEMMA InsideTop ==
  ASSUME NEW n, NEW m, NEW frame, Inside(n, m, frame)
  PROVE  /\ n \in Nat /\ m \in Nat /\ n < m /\ HasStack(Now[m], Stack(m)) /\ Stack(m) # <<>>
         /\ Last(Stack(m)) = frame /\ Front(Stack(m)) = Stack(n)
  <1>1. n \in Nat /\ m \in Nat /\ n < m /\ IsList(Stack(n)) BY Always DEF Inside, Good
  <1> QED BY <1>1, StackNow, OnTop DEF Inside
\* Once the frame is off the stack, it follows what the frame started as.
LEMMA OffStack == \A n, m, frame : Inside(n, m, frame) /\ Stack(m + 1) = Stack(n) => Follows(n, m + 1) /\ m + 1 \in Nat
  BY DEF Inside, Follows

LEMMA Exits1 == \A n, m, p : EndsWith(n, m, p) => (\E x : p = succeed(x)) \/ (\E c : p = FailCause(c))
  BY DEF EndsWith, OutcomeOf
\* An outcome stays the same as long as the same waits for it.
LEMMA SameOutcome == \A s, t, asked, o :
  Looking(s, asked) /\ Looking(t, asked) /\ t.below = s.below /\ Arrives(t) /\ OutcomeOf(s, o) => OutcomeOf(t, o)
  <1> SUFFICES ASSUME NEW s, NEW t, NEW asked, NEW o, Looking(s, asked), Looking(t, asked), t.below = s.below, Arrives(t), OutcomeOf(s, o)
               PROVE OutcomeOf(t, o)
    OBVIOUS
  <1>1. CASE \E x : o = succeed(x) /\ Searching(s, AskValue, Givers, x) BY <1>1 DEF OutcomeOf, Searching, Looking, Waiting
  <1>2. CASE \E c : o = FailCause(c) /\ Searching(s, AskCause, Fails, c) BY <1>2 DEF OutcomeOf, Searching, Looking, Waiting
  <1>3. CASE ~(\E x : o = succeed(x) /\ Searching(s, AskValue, Givers, x)) /\ ~(\E c : o = FailCause(c) /\ Searching(s, AskCause, Fails, c))
    BY <1>3 DEF OutcomeOf, Looking
  <1> QED BY <1>1, <1>2, <1>3
LEMMA GoesPast ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW o, NEW asked, Inside(n, k, frame), EndsWith(k, m, o), Get(Now[m].top, "saved") = <<asked>>,
         Get(frame, KeyOf(asked)) = Undefined, Get(frame, ContAllKey) = Undefined
  PROVE  EndsWith(n, m + 1, o) /\ NoCalls(m, m + 1)
  <1>1. Inside(n, m, frame) /\ Arrives(Now[m]) /\ OutcomeOf(Now[m], o) BY InsideStays DEF EndsWith
  <1>2. /\ m \in Nat /\ HasStack(Now[m], Stack(m)) /\ Stack(m) # <<>> /\ Last(Stack(m)) = frame /\ Front(Stack(m)) = Stack(n)
    BY <1>1, InsideTop
  <1>3. Looking(Now[m], asked) BY <1>1 DEF Looking, Arrives, Owner
  <1>4. \A mid : Step(Now[m], mid, Made[m]) =>
          /\ Looking(mid, asked) /\ mid.below = Now[m].below /\ HasStack(mid, Stack(n)) /\ Made[m] = <<>>
    BY <1>2, <1>3, SearchPasses
  <1>5. ~CallOver(Now[m]) BY <1>1, NoneArrive
  <1>6. Step(Now[m], Now[m + 1], Made[m]) /\ Made[m] = <<>> BY <1>2, <1>4, <1>5, AloneStep
  <1>7. Looking(Now[m + 1], asked) /\ Now[m + 1].below = Now[m].below /\ HasStack(Now[m + 1], Stack(n)) BY <1>4, <1>6
  <1>8. Arrives(Now[m + 1]) BY <1>7 DEF Looking, Arrives, Owner
  <1>9. OutcomeOf(Now[m + 1], o) BY <1>1, <1>3, <1>7, <1>8, SameOutcome
  <1>10. Follows(n, m + 1) BY <1>1, <1>7, OffStack DEF HasStack, Stack
  <1> QED BY <1>2, <1>6, <1>8, <1>9, <1>10, NoCallsOne DEF EndsWith
LEMMA SuccessAsked == \A s, x : OutcomeOf(s, succeed(x)) => Get(s.top, "saved") = <<AskValue>>
  BY OneOutcome DEF Searching, Looking
LEMMA FailureAsked == \A s, c : OutcomeOf(s, FailCause(c)) => Get(s.top, "saved") = <<AskCause>>
  BY NotBothExits DEF OutcomeOf, Searching, Looking
LEMMA Keys == KeyOf(AskValue) = ContAKey /\ KeyOf(AskCause) = ContEKey
  BY DEF KeyOf, AskValue, AskCause
\* What the frame has no use for goes past it: the frame ends with that too.
LEMMA SuccessGoesPast ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW x, Inside(n, k, frame), EndsWith(k, m, succeed(x)), IgnoresValue(frame)
  PROVE  EndsWith(n, m + 1, succeed(x))
  <1>1. Get(Now[m].top, "saved") = <<AskValue>> BY SuccessAsked DEF EndsWith
  <1> QED BY <1>1, GoesPast, Keys DEF IgnoresValue
LEMMA FailureGoesPast ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW c, Inside(n, k, frame), EndsWith(k, m, FailCause(c)), IgnoresFailure(frame)
  PROVE  EndsWith(n, m + 1, FailCause(c))
  <1>1. Get(Now[m].top, "saved") = <<AskCause>> BY FailureAsked DEF EndsWith
  <1> QED BY <1>1, GoesPast, Keys DEF IgnoresFailure

\* What it takes is given to it, once it is off the stack, before anything else is called.
LEMMA FrameAnswers ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW o, NEW asked, Inside(n, k, frame), EndsWith(k, m, o), Get(Now[m].top, "saved") = <<asked>>,
         frame # Undefined, Get(frame, KeyOf(asked)) # Undefined, Get(frame, ContAllKey) = Undefined
  PROVE  /\ m \in Nat /\ Follows(n, m + 1) /\ NoCalls(m, m + 1)
         /\ Now[m + 1].top = [k |-> "done", out |-> [ret |-> frame]] /\ Now[m + 1].below = Now[m].below
         /\ SameRegion(Now[m], Now[m + 1])
  <1>1. Inside(n, m, frame) /\ Arrives(Now[m]) BY InsideStays DEF EndsWith
  <1>2. /\ m \in Nat /\ HasStack(Now[m], Stack(m)) /\ Stack(m) # <<>> /\ Last(Stack(m)) = frame /\ Front(Stack(m)) = Stack(n)
    BY <1>1, InsideTop
  <1>3. Looking(Now[m], asked) BY <1>1 DEF Looking, Arrives, Owner
  <1>4. \A mid : Step(Now[m], mid, Made[m]) =>
          /\ mid.top = [k |-> "done", out |-> [ret |-> frame]] /\ mid.below = Now[m].below /\ HasStack(mid, Stack(n))
          /\ SameRegion(Now[m], mid) /\ Made[m] = <<>>
    BY <1>2, <1>3, SearchFinds
  <1>5. ~CallOver(Now[m]) BY <1>1, NoneArrive
  <1>6. Step(Now[m], Now[m + 1], Made[m]) /\ Made[m] = <<>> BY <1>2, <1>4, <1>5, AloneStep
  <1>7. Follows(n, m + 1) BY <1>1, <1>4, <1>6, OffStack DEF HasStack, Stack
  <1> QED BY <1>2, <1>4, <1>6, <1>7, NoCallsOne
\* The success x hears that h takes it, and h is given x.
LEMMA AnsweredSuccess ==
  ASSUME NEW i \in Nat, NEW x, NEW h, Found1(Now[i], Givers, x, h, Stack(i), 2), h # Undefined
  PROVE  \E g \in Nat : /\ Follows(i, g) /\ i < g /\ NoCalls(i, g) /\ GivenSuccess(Now[g], h, x) /\ HasStack(Now[g], Stack(i))
                        /\ Now[g].view.interruptible = Now[i].view.interruptible
  <1>3. i + 1 \in Nat /\ (i + 1) + 1 \in Nat /\ i < (i + 1) + 1 OBVIOUS
  <1>6. ~CallOver(Now[i]) /\ ~Arrives(Now[i])
    <2>1. Get(Now[i].top, "k") = "done" /\ Get(Now[i].below.top, "k") = "wait" BY DEF Found1, Answer, Waiting, Get
    <2> QED BY <2>1, NotOver DEF Arrives
  <1>7. \A mid : Step(Now[i], mid, Made[i]) => Found1(mid, Givers, x, h, Stack(i), 1) /\ Made[i] = <<>> /\ SameRegion(Now[i], mid)
    BY AnswerHeard
  <1>8. Found1(Now[i + 1], Givers, x, h, Stack(i), 1) /\ Made[i] = <<>> /\ SameRegion(Now[i], Now[i + 1]) BY <1>6, <1>7, AloneStep
  <1>9. ~CallOver(Now[i + 1]) /\ ~Arrives(Now[i + 1])
    <2>1. Get(Now[i + 1].top, "k") = "resume" /\ LoopWaits(Now[i + 1].below) BY <1>8 DEF Found1, Hearing
    <2> QED BY <2>1, NotOver DEF Arrives
  <1>10. \A mid : Step(Now[i + 1], mid, Made[i + 1]) => 
         GivenSuccess(mid, h, x) /\ HasStack(mid, Stack(i)) /\ Made[i + 1] = <<>> /\ SameRegion(Now[i + 1], mid)
    BY <1>8, SuccessHanded
  <1>11. GivenSuccess(Now[(i + 1) + 1], h, x) /\ HasStack(Now[(i + 1) + 1], Stack(i)) /\ Made[i + 1] = <<>>
         /\ SameRegion(Now[i + 1], Now[(i + 1) + 1])
    BY <1>3, <1>9, <1>10, AloneStep
  <1>12. Follows(i, i + 1) /\ Follows(i + 1, (i + 1) + 1)
    BY <1>3, <1>6, <1>8, <1>9, <1>11, FollowsOne DEF Found1, HasStack, Stack
  <1>13. NoCalls(i, (i + 1) + 1)
    <2>1. NoCalls(i, i + 1) /\ NoCalls(i + 1, (i + 1) + 1) BY <1>3, <1>8, <1>11, NoCallsOne
    <2> QED BY <1>3, <2>1, NoCallsOn
  <1>14. Follows(i, (i + 1) + 1) BY <1>12, FollowsOn
  <1>15. Now[(i + 1) + 1].view.interruptible = Now[i].view.interruptible BY <1>8, <1>11 DEF SameRegion
  <1> QED BY <1>3, <1>11, <1>13, <1>14, <1>15
LEMMA SuccessIsGiven ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW x, Inside(n, k, frame), EndsWith(k, m, succeed(x)), TakesValue(frame)
  PROVE  \E i \in Nat : /\ Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], frame, x) /\ HasStack(Now[i], Stack(n))
  <1>1. Get(Now[m].top, "saved") = <<AskValue>> /\ Searching(Now[m], AskValue, Givers, x) BY SuccessAsked, OneOutcome DEF EndsWith
  <1>2. /\ m \in Nat /\ Follows(n, m + 1) /\ NoCalls(m, m + 1)
        /\ Now[m + 1].top = [k |-> "done", out |-> [ret |-> frame]] /\ Now[m + 1].below = Now[m].below
    BY <1>1, FrameAnswers, Keys DEF TakesValue
  <1>3. m + 1 \in Nat /\ Stack(m + 1) = Stack(n) BY <1>2 DEF Follows
  <1>4. Found1(Now[m + 1], Givers, x, frame, Stack(m + 1), 2) BY <1>1, <1>2, <1>3, StackNow DEF Found1, Answer, Searching, Waiting
  <1>5. PICK g \in Nat : /\ Follows(m + 1, g) /\ m + 1 < g /\ NoCalls(m + 1, g) /\ GivenSuccess(Now[g], frame, x)
                         /\ HasStack(Now[g], Stack(m + 1))
    BY <1>3, <1>4, AnsweredSuccess DEF TakesValue
  <1>6. NoCalls(m, g) /\ m < g BY <1>2, <1>3, <1>5, NoCallsOn
  <1> QED BY <1>2, <1>3, <1>5, <1>6, FollowsOn

\* A step that makes y the next thing to run.
LEMMA NextTouched == \A s, t, y, st : IsNext(s, y, st) /\ Touched(s, t) => IsNext(t, y, st)
  BY DEF IsNext, HasStack, IsFiber, Touched, Called
LEMMA NextBegins ==
  ASSUME NEW n \in Nat, ~CallOver(Now[n]), NEW y, NEW st, \A mid : Step(Now[n], mid, Made[n]) => IsNext(mid, y, st)
  PROVE  Begins(n + 1, y) /\ Stack(n + 1) = st
  <1>1. PICK mid : Step(Now[n], mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY MovesOn
  <1>2. IsNext(Now[n + 1], y, st) BY <1>1, NextTouched
  <1>3. n + 1 \in Nat /\ 8 \in 5..10 OBVIOUS
  <1> QED BY <1>2, <1>3 DEF IsNext, HasStack, Begins, Stage, Stack

\* x starts at k as a part of what started at n, which waits for it.
RunsFor(n, k, x) == Begins(k, x) /\ PartOf(n, k)
\* y starts at k in place of what started at n: how y ends is how that ends.
RunsAs(n, k, y) == Begins(k, y) /\ Follows(n, k)
\* After m the calls es were made, in one go, just before j, and nothing else was called.
CalledJust(m, es, j) == \E i \in Nat : m <= i /\ j = i + 1 /\ NoCalls(m, i) /\ Made[i] = es
\* f was called with args, once, and gave out.
CalledOnce(m, f, args, out, j) == CalledJust(m, <<Call(f, args, out)>>, j)

\* f is called with args, once, and the effect it gives runs in place of what started at n.
ThenRuns(n, m, f, args) == \E j, out : CalledOnce(m, f, args, out, j) /\ \A y : Makes(out, y) => RunsAs(n, j, y)
\* x is the success of what started at n.
ThenIs(n, x) == (\E m : EndsWith(n, m, succeed(x))) \/ CutShort(n)
\* f is called with args, once, and the value it gives is the success of what started at n.
\* If it throws, that ends with what it threw, a defect.
ThenGives(n, m, f, args) ==
  \/ \E j, y : CalledOnce(m, f, args, [ret |-> y], j) /\ ThenIs(n, y)
  \/ \E j, err : CalledOnce(m, f, args, [thrown |-> err], j) /\ RunsAs(n, j, Die(err))
\* Nothing is called, and y runs in place of what started at n.
ThenRunsAs(n, m, y) == \E j : m < j /\ NoCalls(m, j) /\ RunsAs(n, j, y)
FailsWith(n, c) == \E m : EndsWith(n, m, FailCause(c))

\* What the steps of a frame show: evaluating it runs x, and it waits for that. Given a
\* success it runs what f gives, or succeeds with it.
RunsInside(frame, x) == \A s, t, e, st : HasStack(s, st) /\ Evaluating(s, frame) /\ Step(s, t, e) => IsNext(t, x, st \o <<frame>>)
OnSuccessRuns(frame, f) == \A s, t, e, st, v : HasStack(s, st) /\ GivenSuccess(s, frame, v) /\ Step(s, t, e) => RunsWhatGives(f, <<v>>, t, e, st)
OnSuccessGives(frame, f) ==
  \A s, t, e, st, v : HasStack(s, st) /\ GivenSuccess(s, frame, v) /\ Step(s, t, e) => SucceedsWithWhatGives(f, <<v>>, t, e, st)

LEMMA FrameStarts ==
  ASSUME NEW n, NEW x, NEW frame, Begins(n, frame), RunsInside(frame, x)
  PROVE  CutShort(n) \/ \E k : Begins(k, x) /\ Inside(n, k, frame)
  <1>1. CASE \E k : Follows(n, k) /\ IsEvaluated(k, frame)
    <2>1. PICK k : Follows(n, k) /\ IsEvaluated(k, frame) BY <1>1
    <2>2. k \in Nat /\ HasStack(Now[k], Stack(k)) /\ Evaluating(Now[k], frame) BY <2>1, StackNow DEF IsEvaluated
    <2>3. ~CallOver(Now[k]) /\ ~Arrives(Now[k]) BY <2>2, NotOver DEF Evaluating, Arrives, Get
    <2>0. PICK st : st = Stack(k) \o <<frame>> OBVIOUS
    <2>a. \A mid : Step(Now[k], mid, Made[k]) => IsNext(mid, x, st) BY <2>0, <2>2 DEF RunsInside
    <2>b. Begins(k + 1, x) /\ Stack(k + 1) = st BY <2>2, <2>3, <2>a, NextBegins
    <2>4. Begins(k + 1, x) /\ Stack(k + 1) = Stack(k) \o <<frame>> BY <2>0, <2>b
    <2>5. Inside(n, k + 1, frame)
      <3>1. n \in Nat /\ n <= k /\ Stack(k) = Stack(n) /\ IsList(Stack(n)) BY <2>1, Always DEF Follows, Good
      <3>2. Stack(k + 1) # Stack(n) BY <2>4, <3>1, NotOneMore, GrowsSame
      <3>3. ASSUME NEW j \in n..(k + 1) PROVE ~Comes(n, j)
        <4>1. j \in n..(k - 1) \/ j = k \/ j = k + 1 BY <2>2, <3>1
        <4> QED BY <2>1, <2>3, <3>2, <4>1 DEF Follows, Comes
      <3> QED BY <2>2, <2>4, <3>1, <3>3 DEF Inside
    <2> QED BY <2>4, <2>5
  <1> QED BY <1>1, GetsItsTurn
LEMMA CallIsOne == \A f, args, o, p : <<Call(f, args, o)>> = <<Call(f, args, p)>> => o = p
  <1>1. \A f, args, u : Get(Call(f, args, u), "out") = u BY DEF Call, Get
  <1>2. \A a, b : <<a>> = <<b>> => a = b OBVIOUS
  <1> QED BY <1>1, <1>2
LEMMA GivenAt == \A n, frame, v : GivenSuccess(Now[n], frame, v) \/ GivenFailure(Now[n], frame, v) => ~CallOver(Now[n]) /\ ~Arrives(Now[n])
  BY NotOver DEF GivenSuccess, GivenFailure, Arrives
\* A step that calls f and runs what it gives.
LEMMA RunsWhat ==
  ASSUME NEW n, NEW m \in Nat, NEW i \in Nat, NEW f, NEW args, Follows(n, i), m <= i, NoCalls(m, i), ~CallOver(Now[i]), ~Arrives(Now[i]),
         \A mid : Step(Now[i], mid, Made[i]) => RunsWhatGives(f, args, mid, Made[i], Stack(n))
  PROVE  ThenRuns(n, m, f, args)
  <1>1. PICK mid : Step(Now[i], mid, Made[i]) BY MovesOn
  <1>2. PICK out : Made[i] = <<Call(f, args, out)>> BY <1>1 DEF RunsWhatGives
  <1>3. ASSUME NEW y, Makes(out, y) PROVE RunsAs(n, i + 1, y)
    <2>1. ASSUME NEW t, Step(Now[i], t, Made[i]) PROVE IsNext(t, y, Stack(n))
      <3>1. PICK o : Made[i] = <<Call(f, args, o)>> /\ \A z : Makes(o, z) => IsNext(t, z, Stack(n)) BY <2>1 DEF RunsWhatGives
      <3>2. o = out BY <1>2, <3>1, CallIsOne
      <3> QED BY <1>3, <3>1, <3>2
    <2>2. Begins(i + 1, y) /\ Stack(i + 1) = Stack(n) BY <2>1, NextBegins
    <2>3. Follows(i, i + 1) BY <2>2, FollowsOne DEF Follows
    <2> QED BY <2>2, <2>3, FollowsOn DEF RunsAs
  <1>4. CalledOnce(m, f, args, out, i + 1) BY <1>2 DEF CalledOnce, CalledJust
  <1> QED BY <1>3, <1>4 DEF ThenRuns
LEMMA GivesWhat ==
  ASSUME NEW n, NEW m \in Nat, NEW i \in Nat, NEW f, NEW args, Follows(n, i), m <= i, NoCalls(m, i), ~CallOver(Now[i]), ~Arrives(Now[i]),
         \A mid : Step(Now[i], mid, Made[i]) => SucceedsWithWhatGives(f, args, mid, Made[i], Stack(n))
  PROVE  ThenGives(n, m, f, args)
  <1>1. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1]))) BY MovesOn
  <1>2. CASE \E y : Made[i] = <<Call(f, args, [ret |-> y])>> /\ Succeeds(mid, y, Stack(n))
    <2>1. PICK y : Made[i] = <<Call(f, args, [ret |-> y])>> /\ Succeeds(mid, y, Stack(n)) BY <1>2
    <2>2. Succeeds(Now[i + 1], y, Stack(n)) /\ i + 1 \in Nat
      BY <1>1, <2>1 DEF Succeeds, HasStack, IsFiber, Touched, Handing, Asking, Waiting, Asked1
    <2>3. Follows(n, i + 1)
      <3>1. Follows(i, i + 1) BY <2>2, FollowsOne DEF Succeeds, HasStack, Stack, Follows
      <3> QED BY <3>1, FollowsOn
    <2>4. (\E j : EndsWith(n, j, succeed(y))) \/ CutShort(n) BY <2>2, <2>3, SuccessComes, EndsAfter, CutBefore
    <2>5. CalledOnce(m, f, args, [ret |-> y], i + 1) BY <2>1 DEF CalledOnce, CalledJust
    <2> QED BY <2>4, <2>5 DEF ThenGives, ThenIs
  <1>3. CASE \E err : Made[i] = <<Call(f, args, [thrown |-> err])>> /\ IsNext(mid, Die(err), Stack(n))
    <2>1. PICK err : Made[i] = <<Call(f, args, [thrown |-> err])>> /\ IsNext(mid, Die(err), Stack(n)) BY <1>3
    <2>2. IsNext(Now[i + 1], Die(err), Stack(n)) /\ i + 1 \in Nat BY <1>1, <2>1, NextTouched
    <2>3. Begins(i + 1, Die(err)) /\ Stack(i + 1) = Stack(n) BY <2>2 DEF IsNext, HasStack, Begins, Stage, Stack
    <2>4. Follows(i, i + 1) BY <2>3, FollowsOne DEF Follows
    <2>5. CalledOnce(m, f, args, [thrown |-> err], i + 1) BY <2>1 DEF CalledOnce, CalledJust
    <2> QED BY <2>3, <2>4, <2>5, FollowsOn DEF ThenGives, RunsAs
  <1> QED BY <1>1, <1>2, <1>3 DEF SucceedsWithWhatGives
LEMMA SuccessRuns ==
  ASSUME NEW n, NEW k, NEW frame, NEW f, NEW m, NEW v, Inside(n, k, frame), TakesValue(frame), OnSuccessRuns(frame, f), EndsWith(k, m, succeed(v))
  PROVE  ThenRuns(n, m, f, <<v>>)
  <1>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], frame, v) /\ HasStack(Now[i], Stack(n)) BY SuccessIsGiven
  <1>2. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
  <1>3. \A mid : Step(Now[i], mid, Made[i]) => RunsWhatGives(f, <<v>>, mid, Made[i], Stack(n)) BY <1>1 DEF OnSuccessRuns
  <1> QED BY <1>1, <1>2, <1>3, RunsWhat
LEMMA SuccessGives ==
  ASSUME NEW n, NEW k, NEW frame, NEW f, NEW m, NEW v, Inside(n, k, frame), TakesValue(frame), OnSuccessGives(frame, f), EndsWith(k, m, succeed(v))
  PROVE  ThenGives(n, m, f, <<v>>)
  <1>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], frame, v) /\ HasStack(Now[i], Stack(n)) BY SuccessIsGiven
  <1>2. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
  <1>3. \A mid : Step(Now[i], mid, Made[i]) => SucceedsWithWhatGives(f, <<v>>, mid, Made[i], Stack(n)) BY <1>1 DEF OnSuccessGives
  <1> QED BY <1>1, <1>2, <1>3, GivesWhat

\* While getCont looks, no interrupt is pending: it had to answer that first.
LEMMA ArrivesQuiet == \A n \in Nat : Arrives(Now[n]) => Undisturbed(Now[n])
  <1> DEFINE S == {n \in Nat : Arrives(Now[n]) => Undisturbed(Now[n])}
  <1>1. 0 \in S BY FiberLives DEF Starts, Arrives, Get
  <1>2. ASSUME NEW n \in S PROVE n + 1 \in S
    <2>1. n \in Nat /\ n + 1 \in Nat /\ (Arrives(Now[n]) => Undisturbed(Now[n])) OBVIOUS
    <2>2. SUFFICES ASSUME Arrives(Now[n + 1]) PROVE Undisturbed(Now[n + 1]) BY <2>1
    <2>3. Moves(n)
      <3>1. ~Rests(n) BY <2>2, KindOf DEF Rests, Touched, CallOver, Arrives
      <3>2. ~Wakes(n) BY <2>2 DEF Wakes, Arrives, Get
      <3> QED BY <2>1, <3>1, <3>2, FiberLives
    <2>4. PICK mid : Step(Now[n], mid, Made[n]) /\ (Now[n + 1] = mid \/ (Made[n] # <<>> /\ Touched(mid, Now[n + 1]))) BY <2>3 DEF Moves
    <2>5. Arrives(mid) BY <2>2, <2>4 DEF Arrives, Touched
    <2>6. ~Finished(Now[n].top) BY <2>4, <2>5, DoneReturns DEF Arrives
    <2>7. PICK b, w : Does(Now[n].top, Now[n].view, b, w, Made[n]) /\ mid = Leaves(Now[n], b, w) BY <2>4, <2>6 DEF Step, Finished
    <2>8. Owner(Now[n].top) = SearchName /\ mid.view = w /\ mid.top = b[Len(b)]
      <3>1. Every(Owner(Now[n].top), Now[n].top, Now[n].view, b, w, Made[n]) BY <2>7, EachKeepsTo
      <3>2. Owner(Now[n].top) = SearchName /\ mid.view = w BY <2>5, <2>7, <3>1, Tops, KindOf DEF Arrives
      <3>3. Len(b) = 1 \/ Len(b) = 2 BY <3>1 DEF Every, Gives, Becomes
      <3> QED BY <2>7, <3>2, <3>3 DEF Leaves, Running
    <2>9. GetContStep(Now[n].top, Now[n].view, b, w, Made[n]) BY <2>7, <2>8, Does_effect_FiberImpl_getCont DEF SearchName
    <2>10. Runs(b, "head") BY <2>5, <2>8 DEF Runs, Arrives
    <2>11. "k__5f_deferredInterrupt" \in DOMAIN Now[n].view BY <2>1, Always DEF Good, Fields
    <2>12. CASE Get(Now[n].top, "k") = "enter"
      <3>1. w.k__5f_deferredInterrupt = FALSE /\ Made[n] = <<>> BY <2>9, <2>11, <2>12 DEF GetContStep
      <3> QED BY <2>4, <2>8, <3>1 DEF Undisturbed
    <2>13. CASE Get(Now[n].top, "k") = "head"
      <3>1. Arrives(Now[n]) BY <2>8, <2>13 DEF Arrives
      <3>2. Taken(Now[n].view, w, [ret |-> Undefined]) /\ Searches(b, Asked(Now[n].top)) BY <2>9, <2>10, <2>13 DEF GetContStep, GoesOn, Passes
      <3>3. w.k__5f_deferredInterrupt = Now[n].view.k__5f_deferredInterrupt BY <2>11, <3>2 DEF Taken, Ensures, Sets
      <3>4. Made[n] = <<>>
        <4>1. ASSUME NEW c, Gives(b, [ret |-> c]) PROVE FALSE BY <2>10, <4>1 DEF Gives, Runs, Get
        <4> QED BY <2>9, <2>13, <4>1 DEF GetContStep
      <3> QED BY <2>1, <2>4, <2>8, <3>1, <3>3, <3>4 DEF Undisturbed
    <2> QED BY <2>9, <2>12, <2>13 DEF GetContStep
  <1>3. S \in SUBSET Nat OBVIOUS
  <1>4. S = Nat
    <2> HIDE DEF S
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1> QED BY <1>4

\* A failure hears that h takes it. If the fiber was not interrupted, or cannot be, h is
\* given the cause. Otherwise h is passed over.
Hears(s, h, c, st) ==
  /\ Get(s.top, "k") = "resume" /\ Get(s.top, "of") = FailName /\ Kept(s.top) = c /\ Get(s.top, "out") = [ret |-> h]
  /\ LoopWaits(s.below) /\ HasStack(s, st)
Considers(s, h, c, ic, st) ==
  /\ Get(s.top, "k") = "head" /\ Get(s.top, "of") = FailName /\ Candidate(s.top) = h /\ Kept(s.top) = c /\ ItsInterrupts(s.top) = ic
  /\ LoopWaits(s.below) /\ HasStack(s, st)
WithInterrupts(d, c, ic) == d = AddInterrupts(c, ic) \/ \E rs : d = AddInterrupts(CauseOf(rs), ic)
LEMMA GivenTheCause == \A s, b, w, h, c, st :
  /\ FailsTo(h, c, s.view, b, w) /\ h # Undefined /\ LoopWaits(s.below) /\ HasStack(s, st) /\ DOMAIN w = DOMAIN s.view
  => /\ GivenFailure(Leaves(s, b, w), h, c) /\ HasStack(Leaves(s, b, w), st)
     /\ Leaves(s, b, w).view.interruptible = s.view.interruptible
  <1> SUFFICES ASSUME NEW s, NEW b, NEW w, NEW h, NEW c, NEW st, FailsTo(h, c, s.view, b, w), h # Undefined, LoopWaits(s.below),
                      HasStack(s, st), DOMAIN w = DOMAIN s.view
               PROVE /\ GivenFailure(Leaves(s, b, w), h, c) /\ HasStack(Leaves(s, b, w), st)
                     /\ Leaves(s, b, w).view.interruptible = s.view.interruptible
    OBVIOUS
  <1>1. CallsWith(b, h, ContEKey, c, FailCause(c)) /\ w.stack = st /\ w.interruptible = s.view.interruptible
    BY DEF FailsTo, KeepsRegion, Sets, HasStack, IsFiber
  <1>2. LET t == Leaves(s, b, w) IN t.view = w /\ t.top = b[1] /\ t.below = s.below BY <1>1, LeavesOne DEF CallsWith, Top1
  <1> QED BY <1>1, <1>2 DEF CallsWith, GivenFailure, Given, HasStack, IsFiber
LEMMA FailHears ==
  ASSUME NEW s, NEW t, NEW e, NEW h, NEW c, NEW st, Hears(s, h, c, st), h # Undefined, Step(s, t, e)
  PROVE  /\ e = <<>> /\ HasStack(t, st) /\ t.view.interruptible = s.view.interruptible
         /\ \/ Len(Get(s.top, "saved")) = 1 /\ Calm(s) /\ GivenFailure(t, h, c)
            \/ /\ Len(Get(s.top, "saved")) = 1 => ~Calm(s)
               /\ Undisturbed(s) => Undisturbed(t)
               /\ \E ic : /\ Considers(t, h, c, ic, st)
                          /\ Len(Get(s.top, "saved")) = 1 \/ (Len(Get(s.top, "saved")) = 2 /\ ic = Get(s.top, "saved")[2])
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF Hears
  <1>2. Fail(s.top, s.view, b, w, e) /\ DOMAIN w = DOMAIN s.view
    BY <1>1, Does_core_exitFailCause_evaluate, EachKeepsTo DEF Owner, Hears, FailName, Every
  <1>3. /\ Found(s.top) = h /\ ~Has(Get(s.top, "out"), "thrown") /\ e = <<>> /\ w.stack = st
        /\ Len(Get(s.top, "saved")) = 1 \/ Len(Get(s.top, "saved")) = 2
    BY <1>2 DEF Hears, Found, Has, Get, Fail, StackStays, HasStack, IsFiber
  <1>0. ASSUME FailsTo(h, c, s.view, b, w) PROVE GivenFailure(t, h, c) /\ HasStack(t, st) /\ t.view.interruptible = s.view.interruptible
    BY <1>0, <1>1, <1>2, GivenTheCause DEF Hears
  <1>4. ASSUME NEW over, NEW ic, PassingOver(b, over, h, c, ic), KeepsRegion(s.view, w)
        PROVE /\ t.view.interruptible = s.view.interruptible /\ (Undisturbed(s) => Undisturbed(t))
              /\ Considers(t, h, c, ic, st) /\ HasStack(t, st)
    <2>1. PICK z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = FailName /\ Candidate(z) = h /\ Kept(z) = c /\ ItsInterrupts(z) = ic
      BY <1>4 DEF PassingOver, Get, Candidate, Kept, ItsInterrupts
    <2>2. t.view = w /\ t.top = z /\ t.below = s.below BY <1>1, <2>1, LeavesOne DEF Top1
    <2> QED BY <1>2, <1>3, <1>4, <2>1, <2>2 DEF Considers, Hears, HasStack, IsFiber, KeepsRegion, Sets, Undisturbed
  <1>5. CASE Len(Get(s.top, "saved")) = 1 /\ Calm(s)
    <2>1. FailsTo(h, c, s.view, b, w) BY <1>2, <1>3, <1>5 DEF Fail, Hears, Calm
    <2> QED BY <1>0, <1>3, <1>5, <2>1
  <1>6. CASE Len(Get(s.top, "saved")) = 1 /\ ~Calm(s)
    <2>1. PassingOver(b, FALSE, h, c, s.view.k__5f_interruptedCause) /\ KeepsRegion(s.view, w) BY <1>2, <1>3, <1>6 DEF Fail, Hears, Calm
    <2> QED BY <1>3, <1>4, <1>6, <2>1
  <1>7. CASE Len(Get(s.top, "saved")) = 2
    <2>1. (\E over : PassingOver(b, over, h, c, ItsInterrupts(s.top))) /\ KeepsRegion(s.view, w) BY <1>2, <1>3, <1>7 DEF Fail, Hears
    <2>2. ItsInterrupts(s.top) = Get(s.top, "saved")[2] BY DEF ItsInterrupts
    <2> QED BY <1>3, <1>4, <1>7, <2>1, <2>2
  <1> QED BY <1>3, <1>5, <1>6, <1>7
LEMMA FailConsiders ==
  ASSUME NEW s, NEW t, NEW e, NEW h, NEW c, NEW ic, NEW st, Considers(s, h, c, ic, st), h # Undefined, Step(s, t, e)
  PROVE  /\ e = <<>> /\ HasStack(t, st) /\ t.view.interruptible = s.view.interruptible
         /\ \/ s.view.interruptible = FALSE /\ \E d : WithInterrupts(d, c, ic) /\ GivenFailure(t, h, d)
            \/ /\ Asked1(t, AskCause) /\ (Undisturbed(s) => Undisturbed(t)) /\ s.view.interruptible = TRUE
               /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = FailName /\ Get(t.below.top, "saved") = <<c, ic>>
               /\ LoopWaits(t.below.below)
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF Considers
  <1>2. Fail(s.top, s.view, b, w, e) /\ DOMAIN w = DOMAIN s.view
    BY <1>1, Does_core_exitFailCause_evaluate, EachKeepsTo DEF Owner, Considers, FailName, Every
  <1>3. e = <<>> /\ w.stack = st BY <1>2 DEF Fail, StackStays, Considers, HasStack, IsFiber
  <1>4. ASSUME NEW d, FailsTo(h, d, s.view, b, w) PROVE GivenFailure(t, h, d) /\ HasStack(t, st) /\ t.view.interruptible = s.view.interruptible
    BY <1>1, <1>2, <1>4, GivenTheCause DEF Considers
  <1>5. CASE s.view.interruptible = TRUE
    <2>1. AsksAgain(b, c, ic) /\ KeepsRegion(s.view, w) BY <1>2, <1>5 DEF Fail, Considers
    <2>2. t.view = w /\ t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>1, <2>1, LeavesTwo DEF AsksAgain
    <2>3. /\ Get(b[2], "k") = "enter" /\ Get(b[2], "fn") = Fn(SearchName) /\ Get(b[2], "args") = <<AskCause>>
          /\ Get(b[1], "k") = "wait" /\ Get(b[1], "of") = FailName /\ Get(b[1], "saved") = <<c, ic>>
      BY <2>1 DEF AsksAgain, Get, SearchName
    <2> QED BY <1>2, <1>3, <1>5, <2>1, <2>2, <2>3 DEF Asked1, Considers, HasStack, IsFiber, KeepsRegion, Sets, Undisturbed
  <1>6. CASE s.view.interruptible = FALSE
    <2>1. \E d : WithInterrupts(d, c, ic) /\ FailsTo(h, d, s.view, b, w) BY <1>2, <1>6 DEF Fail, Considers, WithInterrupts
    <2> QED BY <1>3, <1>4, <1>6, <2>1
  <1> QED BY <1>2, <1>5, <1>6 DEF Fail, Considers

\* At m the fiber is passing over handlers: it was interrupted, and can be.
PassesOver(m) == Interrupted(Now[m].view) \/ \E c, ic : Get(Now[m].below.top, "saved") = <<c, ic>>
LEMMA FailureOf1 == \A s, c : OutcomeOf(s, FailCause(c)) =>
  /\ Get(s.below.top, "k") = "wait" /\ Get(s.below.top, "of") = FailName /\ LoopWaits(s.below.below)
  /\ \/ Get(s.below.top, "saved") = <<c>>
     \/ \E c1, ic : Get(s.below.top, "saved") = <<c1, ic>> /\ WithInterrupts(c, c1, ic)
  <1> SUFFICES ASSUME NEW s, NEW c, OutcomeOf(s, FailCause(c))
               PROVE /\ Get(s.below.top, "k") = "wait" /\ Get(s.below.top, "of") = FailName /\ LoopWaits(s.below.below)
                     /\ \/ Get(s.below.top, "saved") = <<c>>
                        \/ \E c1, ic : Get(s.below.top, "saved") = <<c1, ic>> /\ WithInterrupts(c, c1, ic)
    OBVIOUS
  <1>1. CASE \E d : FailCause(c) = FailCause(d) /\ Searching(s, AskCause, Fails, d)
    <2>1. Searching(s, AskCause, Fails, c) BY <1>1, FailureKeeps
    <2> QED BY <2>1 DEF Searching, Waiting, Fails
  <1>2. CASE \E c1, ic :
               /\ LoopWaits(s.below.below)
               /\ Get(s.below.top, "k") = "wait" /\ Get(s.below.top, "of") = FailName /\ Get(s.below.top, "saved") = <<c1, ic>>
               /\ FailCause(c) = FailCause(AddInterrupts(c1, ic)) \/ \E rs : FailCause(c) = FailCause(AddInterrupts(CauseOf(rs), ic))
    BY <1>2, FailureKeeps DEF WithInterrupts
  <1> QED BY <1>1, <1>2, NotBothExits DEF OutcomeOf
LEMMA QuietMove ==
  ASSUME NEW n \in Nat, NEW st, HasStack(Now[n], st), ~CallOver(Now[n]), ~Arrives(Now[n]),
         \A mid : Step(Now[n], mid, Made[n]) => Made[n] = <<>> /\ HasStack(mid, st)
  PROVE  /\ Step(Now[n], Now[n + 1], Made[n]) /\ NoCalls(n, n + 1) /\ Follows(n, n + 1) /\ n + 1 \in Nat
  <1>1. Step(Now[n], Now[n + 1], Made[n]) /\ Made[n] = <<>> BY AloneStep
  <1>2. Stack(n + 1) = Stack(n) BY <1>1 DEF HasStack, Stack
  <1> QED BY <1>1, <1>2, FollowsOne, NoCallsOne
\* The cause c is what the failure that waits in y has: its own, or with the interrupts
\* added when it passes over handlers.
HasCause(y, c) ==
  \/ Get(y.top, "saved") = <<c>>
  \/ \E c1, ic : Get(y.top, "saved") = <<c1, ic>> /\ WithInterrupts(c, c1, ic)
\* A failure hears that h takes it: h is given the cause, or it is passed over, and what
\* it was found for fails.
LEMMA AnsweredFailure ==
  ASSUME NEW i \in Nat, NEW h, h # Undefined, NEW y, y = Now[i].below, Now[i].top = [k |-> "done", out |-> [ret |-> h]], Undisturbed(Now[i]),
         Get(y.top, "k") = "wait", Get(y.top, "of") = FailName, LoopWaits(y.below),
         (\E c : Get(y.top, "saved") = <<c>>) \/ (\E c, ic : Get(y.top, "saved") = <<c, ic>>)
  PROVE  \/ \E g, c : g \in Nat
              /\ Follows(i, g) /\ i < g /\ NoCalls(i, g) /\ HasCause(y, c)
              /\ GivenFailure(Now[g], h, c) /\ HasStack(Now[g], Stack(i)) /\ Now[g].view.interruptible = Now[i].view.interruptible
         \/ /\ ~Calm(Now[i]) \/ \E c, ic : Get(y.top, "saved") = <<c, ic>>
            /\ Now[i].view.interruptible = TRUE /\ \E c : FailsWith(i, c)
  <1> DEFINE saved == Get(y.top, "saved")
             j == (i + 1) + 1
  <1>3. i + 1 \in Nat /\ j \in Nat /\ j + 1 \in Nat /\ (j + 1) + 1 \in Nat /\ i < j OBVIOUS
  <1>5. PICK c : saved = <<c>> \/ \E ic : saved = <<c, ic>>
    <2>1. CASE \E c : saved = <<c>> BY <2>1
    <2>2. CASE \E c, ic : saved = <<c, ic>> BY <2>2
    <2> QED BY <2>1, <2>2
  <1>8. HasStack(Now[i], Stack(i)) BY StackNow
  <1>9. ~CallOver(Now[i]) /\ ~Arrives(Now[i])
    <2>1. Get(Now[i].top, "k") = "done" /\ Get(Now[i].below.top, "k") = "wait" BY DEF Get
    <2> QED BY <2>1, NotOver DEF Arrives
  <1>10. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ HasStack(mid, Stack(i)) BY <1>8, Returns DEF HasStack
  <1>11. Step(Now[i], Now[i + 1], Made[i]) /\ NoCalls(i, i + 1) /\ Follows(i, i + 1) BY <1>8, <1>9, <1>10, QuietMove
  <1>12. /\ Hears(Now[i + 1], h, c, Stack(i)) /\ Now[i + 1].view = Now[i].view /\ Get(Now[i + 1].top, "saved") = saved
    BY <1>5, <1>8, <1>11, Returns DEF Hears, HasStack, Kept
  <1>13. /\ Undisturbed(Now[i + 1]) /\ (Calm(Now[i + 1]) <=> Calm(Now[i]))
         /\ Now[i + 1].view.interruptible = Now[i].view.interruptible
    BY <1>12 DEF Undisturbed, Calm
  <1> HIDE DEF saved, j
  <1>14. ~CallOver(Now[i + 1]) /\ ~Arrives(Now[i + 1]) BY <1>12, NotOver DEF Hears, Arrives
  <1>15. \A mid : Step(Now[i + 1], mid, Made[i + 1]) => Made[i + 1] = <<>> /\ HasStack(mid, Stack(i)) BY <1>12, <1>14, FailHears
  <1>16. Step(Now[i + 1], Now[j], Made[i + 1]) /\ NoCalls(i + 1, j) /\ Follows(i + 1, j)
    BY <1>3, <1>12, <1>14, <1>15, QuietMove DEF Hears, j
  <1>17. NoCalls(i, j) /\ Follows(i, j) BY <1>3, <1>11, <1>16, NoCallsOn, FollowsOn
  <1>18. /\ Now[j].view.interruptible = Now[i + 1].view.interruptible
         /\ \/ saved = <<c>> /\ GivenFailure(Now[j], h, c) /\ HasStack(Now[j], Stack(i))
            \/ /\ saved = <<c>> => ~Calm(Now[i + 1])
               /\ Undisturbed(Now[j])
               /\ \E ic : Considers(Now[j], h, c, ic, Stack(i)) /\ (saved = <<c>> \/ saved = <<c, ic>>)
    <2>1. (saved = <<c>> => Len(saved) = 1) /\ \A ic : saved = <<c, ic>> => Len(saved) = 2 /\ saved[2] = ic OBVIOUS
    <2> QED BY <1>5, <1>12, <1>13, <1>14, <1>16, <2>1, FailHears
  <1>19. CASE saved = <<c>> /\ GivenFailure(Now[j], h, c) /\ HasStack(Now[j], Stack(i)) BY <1>3, <1>13, <1>17, <1>18, <1>19 DEF HasCause, saved
  <1>20. ASSUME NEW ic, saved = <<c>> => ~Calm(Now[i + 1]), Now[j].view.interruptible = Now[i + 1].view.interruptible, Undisturbed(Now[j]),
                Considers(Now[j], h, c, ic, Stack(i)), saved = <<c>> \/ saved = <<c, ic>>
         PROVE  \/ \E g, d : g \in Nat
                     /\ Follows(i, g) /\ i < g /\ NoCalls(i, g) /\ HasCause(y, d)
                     /\ GivenFailure(Now[g], h, d) /\ HasStack(Now[g], Stack(i)) /\ Now[g].view.interruptible = Now[i].view.interruptible
                \/ /\ ~Calm(Now[i]) \/ \E c1, ic1 : Get(y.top, "saved") = <<c1, ic1>>
                   /\ Now[i].view.interruptible = TRUE /\ \E d : FailsWith(i, d)
    <2>1. ~CallOver(Now[j]) /\ ~Arrives(Now[j]) /\ HasStack(Now[j], Stack(i))
      BY <1>20, NotOver DEF Considers, Arrives, Owner, FailName, SearchName
    <2>2. \A mid : Step(Now[j], mid, Made[j]) => Made[j] = <<>> /\ HasStack(mid, Stack(i)) BY <1>20, FailConsiders
    <2>3. Step(Now[j], Now[j + 1], Made[j]) /\ NoCalls(j, j + 1) /\ Follows(j, j + 1) BY <1>3, <2>1, <2>2, QuietMove
    <2>4. i < j + 1 /\ NoCalls(i, j + 1) /\ Follows(i, j + 1) /\ HasStack(Now[j + 1], Stack(i)) /\ j + 1 \in Nat
      <3>1. i < j + 1 BY <1>3
      <3>2. NoCalls(i, j + 1) BY <1>3, <1>17, <2>3, NoCallsOn
      <3> QED BY <1>3, <1>17, <2>2, <2>3, <3>1, <3>2, FollowsOn
    <2>5. CASE Now[j].view.interruptible = FALSE /\ \E d : WithInterrupts(d, c, ic) /\ GivenFailure(Now[j + 1], h, d)
      <3>1. PICK d : WithInterrupts(d, c, ic) /\ GivenFailure(Now[j + 1], h, d) BY <2>5
      <3>2. saved = <<c, ic>> BY <1>20, <2>5 DEF Calm, Interrupted
      <3>3. HasCause(y, d) BY <3>1, <3>2 DEF HasCause, saved
      <3>4. Now[j + 1].view.interruptible = Now[i].view.interruptible BY <1>13, <1>20, <2>3, FailConsiders
      <3> QED BY <2>4, <3>1, <3>3, <3>4
    <2>6. CASE /\ Asked1(Now[j + 1], AskCause) /\ (Undisturbed(Now[j]) => Undisturbed(Now[j + 1]))
               /\ Get(Now[j + 1].below.top, "k") = "wait" /\ Get(Now[j + 1].below.top, "of") = FailName
               /\ Get(Now[j + 1].below.top, "saved") = <<c, ic>> /\ LoopWaits(Now[j + 1].below.below)
               /\ Now[j].view.interruptible = TRUE
      <3>1. ~Calm(Now[i]) \/ \E c1, ic1 : Get(y.top, "saved") = <<c1, ic1>> BY <1>13, <1>20 DEF saved
      <3>2. ~CallOver(Now[j + 1]) /\ ~Arrives(Now[j + 1]) BY <2>6, NotOver DEF Asked1, Arrives
      <3>3. \A mid : Step(Now[j + 1], mid, Made[j + 1]) => Made[j + 1] = <<>> /\ HasStack(mid, Stack(i)) BY <1>20, <2>4, <2>6, SearchStarts
      <3>4. Step(Now[j + 1], Now[(j + 1) + 1], Made[j + 1]) /\ Follows(j + 1, (j + 1) + 1) BY <2>4, <3>2, <3>3, QuietMove
      <3>5. Looking(Now[(j + 1) + 1], AskCause) /\ Now[(j + 1) + 1].below = Now[j + 1].below BY <1>20, <2>4, <2>6, <3>4, SearchStarts
      <3>6. Arrives(Now[(j + 1) + 1]) BY <3>5 DEF Looking, Arrives, Owner
      <3>7. OutcomeOf(Now[(j + 1) + 1], FailCause(AddInterrupts(c, ic))) BY <2>6, <3>5, <3>6 DEF OutcomeOf, Looking
      <3>8. Follows(i, (j + 1) + 1) BY <2>4, <3>4, FollowsOn
      <3> QED BY <1>13, <1>20, <2>6, <3>1, <3>6, <3>7, <3>8 DEF EndsWith, FailsWith
    <2> QED BY <1>20, <2>3, <2>5, <2>6, FailConsiders
  <1> QED BY <1>18, <1>19, <1>20
\* The causes of the failure k ended with at m.
LEMMA CausesAt == ASSUME NEW k, NEW m, NEW c0, EndsWith(k, m, FailCause(c0)) PROVE \A d : HasCause(Now[m].below, d) => EndsWith(k, m, FailCause(d))
  <1>1. Get(Now[m].top, "saved") = <<AskCause>> BY FailureAsked DEF EndsWith
  <1>2. Get(Now[m].below.top, "k") = "wait" /\ Get(Now[m].below.top, "of") = FailName /\ LoopWaits(Now[m].below.below)
    BY FailureOf1 DEF EndsWith
  <1>3. Arrives(Now[m]) /\ Follows(k, m) BY DEF EndsWith
  <1>4. ASSUME NEW d, HasCause(Now[m].below, d) PROVE EndsWith(k, m, FailCause(d))
    <2>1. Looking(Now[m], AskCause) BY <1>1, <1>3 DEF Looking, Arrives, Owner
    <2>2. CASE Get(Now[m].below.top, "saved") = <<d>> BY <1>2, <1>3, <2>1, <2>2 DEF EndsWith, OutcomeOf, Searching, Waiting, Fails
    <2>3. CASE \E c1, ic : Get(Now[m].below.top, "saved") = <<c1, ic>> /\ WithInterrupts(d, c1, ic)
      BY <1>1, <1>2, <1>3, <2>3 DEF EndsWith, OutcomeOf, WithInterrupts
    <2> QED BY <1>4, <2>2, <2>3 DEF HasCause
  <1> QED BY <1>4
\* A frame that handles failures is given the cause, unless the fiber passes over it:
\* then what the frame started as fails too, with the interrupts added.
LEMMA FailureIsGiven ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW c0, Inside(n, k, frame), EndsWith(k, m, FailCause(c0)), TakesFailure(frame)
  PROVE  \/ \E i, c : i \in Nat
              /\ EndsWith(k, m, FailCause(c)) /\ Follows(n, i) /\ m < i /\ NoCalls(m, i)
              /\ GivenFailure(Now[i], frame, c) /\ HasStack(Now[i], Stack(n))
         \/ PassesOver(m) /\ \E c : FailsWith(n, c)
  <1> DEFINE i == m + 1
  <1>1. Get(Now[m].top, "saved") = <<AskCause>> BY FailureAsked DEF EndsWith
  <1>2. /\ m \in Nat /\ Follows(n, i) /\ NoCalls(m, i)
        /\ Now[i].top = [k |-> "done", out |-> [ret |-> frame]] /\ Now[i].below = Now[m].below
        /\ SameRegion(Now[m], Now[i])
    BY <1>1, FrameAnswers, Keys DEF TakesFailure
  <1>3. i \in Nat /\ Stack(i) = Stack(n) BY <1>2 DEF Follows
  <1>4. /\ Get(Now[m].below.top, "k") = "wait" /\ Get(Now[m].below.top, "of") = FailName /\ LoopWaits(Now[m].below.below)
        /\ (\E c : Get(Now[m].below.top, "saved") = <<c>>) \/ (\E c, ic : Get(Now[m].below.top, "saved") = <<c, ic>>)
    BY FailureOf1 DEF EndsWith
  <1>5. Undisturbed(Now[i]) /\ (Calm(Now[i]) <=> Calm(Now[m]))
    <2>1. Undisturbed(Now[m]) BY <1>2, ArrivesQuiet DEF EndsWith
    <2> QED BY <1>2, <2>1 DEF Undisturbed, SameRegion, Calm, Interrupted
  <1>6. frame # Undefined BY DEF TakesFailure
  <1>7. \/ \E g, c : g \in Nat
             /\ Follows(i, g) /\ i < g /\ NoCalls(i, g) /\ HasCause(Now[m].below, c)
             /\ GivenFailure(Now[g], frame, c) /\ HasStack(Now[g], Stack(i))
        \/ /\ ~Calm(Now[i]) \/ \E c, ic : Get(Now[m].below.top, "saved") = <<c, ic>>
           /\ \E c : FailsWith(i, c)
    <2> HIDE DEF i
    <2> QED BY <1>2, <1>3, <1>4, <1>5, <1>6, AnsweredFailure
  <1>8. CASE \E g, c : g \in Nat
             /\ Follows(i, g) /\ i < g /\ NoCalls(i, g) /\ HasCause(Now[m].below, c)
             /\ GivenFailure(Now[g], frame, c) /\ HasStack(Now[g], Stack(i))
    <2>1. PICK g, c : g \in Nat
             /\ Follows(i, g) /\ i < g /\ NoCalls(i, g) /\ HasCause(Now[m].below, c)
             /\ GivenFailure(Now[g], frame, c) /\ HasStack(Now[g], Stack(i))
      BY <1>8
    <2>2. m < g /\ NoCalls(m, g) /\ Follows(n, g) BY <1>2, <1>3, <2>1, NoCallsOn, FollowsOn
    <2>3. EndsWith(k, m, FailCause(c)) BY <2>1, CausesAt
    <2> QED BY <1>3, <2>1, <2>2, <2>3
  <1>9. CASE (~Calm(Now[i]) \/ \E c, ic : Get(Now[m].below.top, "saved") = <<c, ic>>) /\ \E c : FailsWith(i, c)
    <2>1. PassesOver(m) BY <1>5, <1>9 DEF PassesOver, Calm
    <2> QED BY <1>2, <1>9, <2>1, EndsAfter DEF FailsWith
  <1> QED BY <1>7, <1>8, <1>9

\* What a frame does with a failure, by its steps, and with an outcome it calls nothing for.
OnFailureRuns(frame, f) == \A s, t, e, st, v : HasStack(s, st) /\ GivenFailure(s, frame, v) /\ Step(s, t, e) => RunsWhatGives(f, <<v>>, t, e, st)
OnFailureGives(frame, f) ==
  \A s, t, e, st, v : HasStack(s, st) /\ GivenFailure(s, frame, v) /\ Step(s, t, e) => SucceedsWithWhatGives(f, <<v>>, t, e, st)
OnSuccessNext(frame, v, y) == \A s, t, e, st : HasStack(s, st) /\ GivenSuccess(s, frame, v) /\ Step(s, t, e) => e = <<>> /\ IsNext(t, y, st)
OnSuccessIs(frame, v, y) == \A s, t, e, st : HasStack(s, st) /\ GivenSuccess(s, frame, v) /\ Step(s, t, e) => e = <<>> /\ Succeeds(t, y, st)
OnFailureIs(frame, v, y) == \A s, t, e, st : HasStack(s, st) /\ GivenFailure(s, frame, v) /\ Step(s, t, e) => e = <<>> /\ Succeeds(t, y, st)
\* The fiber was interrupted, and can be: the handler is not called and the failure goes on.
SkipsHandler(n, m) == PassesOver(m) /\ \E c : FailsWith(n, c)

LEMMA RunsNext ==
  ASSUME NEW n, NEW m \in Nat, NEW i \in Nat, NEW y, Follows(n, i), m <= i, NoCalls(m, i), ~CallOver(Now[i]), ~Arrives(Now[i]),
         \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ IsNext(mid, y, Stack(n))
  PROVE  ThenRunsAs(n, m, y)
  <1>1. Begins(i + 1, y) /\ Stack(i + 1) = Stack(n) BY NextBegins
  <1>2. Made[i] = <<>> /\ i + 1 \in Nat BY AloneStep
  <1>3. Follows(i, i + 1) BY <1>1, FollowsOne DEF Follows
  <1>4. NoCalls(m, i + 1) BY <1>2, NoCallsOne, NoCallsOn
  <1>5. m < i + 1 OBVIOUS
  <1> QED BY <1>1, <1>3, <1>4, <1>5, FollowsOn DEF ThenRunsAs, RunsAs
LEMMA IsWhat ==
  ASSUME NEW n, NEW i \in Nat, NEW y, Follows(n, i), ~CallOver(Now[i]), ~Arrives(Now[i]),
         \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ Succeeds(mid, y, Stack(n))
  PROVE  ThenIs(n, y)
  <1>1. Step(Now[i], Now[i + 1], Made[i]) /\ i + 1 \in Nat BY AloneStep
  <1>2. Succeeds(Now[i + 1], y, Stack(n)) BY <1>1
  <1>3. Follows(i, i + 1) BY <1>2, FollowsOne DEF Succeeds, HasStack, Stack, Follows
  <1>4. (\E j : EndsWith(i + 1, j, succeed(y))) \/ CutShort(i + 1) BY <1>1, <1>2, SuccessComes
  <1>5. Follows(n, i + 1) BY <1>3, FollowsOn
  <1> QED BY <1>4, <1>5, EndsAfter, CutBefore DEF ThenIs
LEMMA SuccessNext ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW v, NEW y, Inside(n, k, frame), TakesValue(frame), OnSuccessNext(frame, v, y), EndsWith(k, m, succeed(v))
  PROVE  ThenRunsAs(n, m, y)
  <1>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], frame, v) /\ HasStack(Now[i], Stack(n)) BY SuccessIsGiven
  <1>2. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
  <1>3. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ IsNext(mid, y, Stack(n)) BY <1>1 DEF OnSuccessNext
  <1> QED BY <1>1, <1>2, <1>3, RunsNext
LEMMA SuccessIs ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW v, NEW y, Inside(n, k, frame), TakesValue(frame), OnSuccessIs(frame, v, y), EndsWith(k, m, succeed(v))
  PROVE  ThenIs(n, y)
  <1>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], frame, v) /\ HasStack(Now[i], Stack(n)) BY SuccessIsGiven
  <1>2. ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt
  <1>3. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ Succeeds(mid, y, Stack(n)) BY <1>1 DEF OnSuccessIs
  <1> QED BY <1>1, <1>2, <1>3, IsWhat
LEMMA FailureRuns ==
  ASSUME NEW n, NEW k, NEW frame, NEW f, NEW m, NEW c, Inside(n, k, frame), TakesFailure(frame), OnFailureRuns(frame, f), EndsWith(k, m, FailCause(c))
  PROVE  (\E d : EndsWith(k, m, FailCause(d)) /\ ThenRuns(n, m, f, <<d>>)) \/ SkipsHandler(n, m)
  <1>1. ASSUME NEW i \in Nat, NEW d, EndsWith(k, m, FailCause(d)), Follows(n, i), m < i, NoCalls(m, i), GivenFailure(Now[i], frame, d),
               HasStack(Now[i], Stack(n))
        PROVE ThenRuns(n, m, f, <<d>>)
    <2>1. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
    <2>2. \A mid : Step(Now[i], mid, Made[i]) => RunsWhatGives(f, <<d>>, mid, Made[i], Stack(n)) BY <1>1 DEF OnFailureRuns
    <2> QED BY <1>1, <2>1, <2>2, RunsWhat
  <1> QED BY <1>1, FailureIsGiven DEF SkipsHandler
LEMMA FailureGives ==
  ASSUME NEW n, NEW k, NEW frame, NEW f, NEW m, NEW c, Inside(n, k, frame), TakesFailure(frame), OnFailureGives(frame, f), EndsWith(k, m, FailCause(c))
  PROVE  (\E d : EndsWith(k, m, FailCause(d)) /\ ThenGives(n, m, f, <<d>>)) \/ SkipsHandler(n, m)
  <1>1. ASSUME NEW i \in Nat, NEW d, EndsWith(k, m, FailCause(d)), Follows(n, i), m < i, NoCalls(m, i), GivenFailure(Now[i], frame, d),
               HasStack(Now[i], Stack(n))
        PROVE ThenGives(n, m, f, <<d>>)
    <2>1. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
    <2>2. \A mid : Step(Now[i], mid, Made[i]) => SucceedsWithWhatGives(f, <<d>>, mid, Made[i], Stack(n)) BY <1>1 DEF OnFailureGives
    <2> QED BY <1>1, <2>1, <2>2, GivesWhat
  <1> QED BY <1>1, FailureIsGiven DEF SkipsHandler
\* Frames that share how they run what is inside them.
LEMMA Inside1 == \A frame, x : Get(frame, EvaluateKey) = Fn("effect/internal/effect#evaluateCont") /\ EffectOf(frame) = x /\ x # Yield => RunsInside(frame, x)
  BY FrameRuns DEF RunsInside

\* f is called with v, once, the effect it gives runs, and then the success is v.
ThenRunsAndGives(n, m, f, v) ==
  \/ \E j, y : CalledOnce(m, f, <<v>>, [ret |-> y], j) /\ RunsAs(n, j, andGive(y, v))
  \/ \E j, err : CalledOnce(m, f, <<v>>, [thrown |-> err], j) /\ RunsAs(n, j, Die(err))
\* If the cause c has a typed failure, f is called with its error, once, and the value it
\* gives is the success. If not, what is left of the cause is the failure.
ThenMatches(n, m, f, c) ==
  \/ Get(Recoverable(c), TagKey) = "Success" /\ ThenGives(n, m, f, <<Get(Recoverable(c), "success")>>)
  \/ Get(Recoverable(c), TagKey) = "Failure" /\ ThenRunsAs(n, m, FailCause(Get(Recoverable(c), "failure")))
TapsWith(f, v, t, e, st) ==
  \/ \E y : e = <<Call(f, <<v>>, [ret |-> y])>> /\ IsNext(t, andGive(y, v), st)
  \/ \E err : e = <<Call(f, <<v>>, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
MatchesWith(f, v, t, e, st) ==
  \/ Get(Recoverable(v), TagKey) = "Success" /\ SucceedsWithWhatGives(f, <<Get(Recoverable(v), "success")>>, t, e, st)
  \/ Get(Recoverable(v), TagKey) = "Failure" /\ e = <<>> /\ IsNext(t, FailCause(Get(Recoverable(v), "failure")), st)
OnSuccessTaps(frame, f) == \A s, t, e, st, v : HasStack(s, st) /\ GivenSuccess(s, frame, v) /\ Step(s, t, e) => TapsWith(f, v, t, e, st)
OnFailureMatches(frame, f) == \A s, t, e, st, v : HasStack(s, st) /\ GivenFailure(s, frame, v) /\ Step(s, t, e) => MatchesWith(f, v, t, e, st)
\* A step that calls one thing, after which y is next.
LEMMA CallsThen ==
  ASSUME NEW n, NEW m \in Nat, NEW i \in Nat, NEW f, NEW v, NEW out, NEW y, Follows(n, i), m <= i, NoCalls(m, i), ~CallOver(Now[i]),
         ~Arrives(Now[i]), NEW mid, Step(Now[i], mid, Made[i]), Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1])),
         Made[i] = <<Call(f, <<v>>, out)>>, IsNext(mid, y, Stack(n))
  PROVE  CalledOnce(m, f, <<v>>, out, i + 1) /\ RunsAs(n, i + 1, y)
  <1>1. IsNext(Now[i + 1], y, Stack(n)) /\ i + 1 \in Nat BY NextTouched
  <1>2. Begins(i + 1, y) /\ Stack(i + 1) = Stack(n) BY <1>1 DEF IsNext, HasStack, Begins, Stage, Stack
  <1>3. Follows(i, i + 1) BY <1>2, FollowsOne DEF Follows
  <1>4. CalledOnce(m, f, <<v>>, out, i + 1) BY DEF CalledOnce, CalledJust
  <1> QED BY <1>2, <1>3, <1>4, FollowsOn DEF RunsAs
LEMMA SuccessTaps ==
  ASSUME NEW n, NEW k, NEW frame, NEW f, NEW m, NEW v, Inside(n, k, frame), TakesValue(frame), OnSuccessTaps(frame, f), EndsWith(k, m, succeed(v))
  PROVE  ThenRunsAndGives(n, m, f, v)
  <1>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], frame, v) /\ HasStack(Now[i], Stack(n)) BY SuccessIsGiven
  <1>2. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
  <1>3. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1]))) BY <1>2, MovesOn
  <1>4. TapsWith(f, v, mid, Made[i], Stack(n)) BY <1>1, <1>3 DEF OnSuccessTaps
  <1>5. ASSUME NEW out, NEW y, Made[i] = <<Call(f, <<v>>, out)>>, IsNext(mid, y, Stack(n))
        PROVE CalledOnce(m, f, <<v>>, out, i + 1) /\ RunsAs(n, i + 1, y)
    BY <1>1, <1>2, <1>3, <1>5, CallsThen
  <1> QED BY <1>4, <1>5 DEF TapsWith, ThenRunsAndGives
LEMMA FailureMatches ==
  ASSUME NEW n, NEW k, NEW frame, NEW f, NEW m, NEW c, Inside(n, k, frame), TakesFailure(frame), OnFailureMatches(frame, f), EndsWith(k, m, FailCause(c))
  PROVE  (\E d : EndsWith(k, m, FailCause(d)) /\ ThenMatches(n, m, f, d)) \/ SkipsHandler(n, m)
  <1>1. ASSUME NEW i \in Nat, NEW d, EndsWith(k, m, FailCause(d)), Follows(n, i), m < i, NoCalls(m, i), GivenFailure(Now[i], frame, d),
               HasStack(Now[i], Stack(n))
        PROVE ThenMatches(n, m, f, d)
    <2>1. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt DEF EndsWith, Follows
    <2>2. \A mid : Step(Now[i], mid, Made[i]) => MatchesWith(f, d, mid, Made[i], Stack(n)) BY <1>1 DEF OnFailureMatches
    <2>3. CASE Get(Recoverable(d), TagKey) = "Success"
      <3>1. \A mid : Step(Now[i], mid, Made[i]) => SucceedsWithWhatGives(f, <<Get(Recoverable(d), "success")>>, mid, Made[i], Stack(n))
        BY <2>2, <2>3 DEF MatchesWith
      <3> QED BY <1>1, <2>1, <2>3, <3>1, GivesWhat DEF ThenMatches
    <2>4. CASE Get(Recoverable(d), TagKey) = "Failure"
      <3>1. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ IsNext(mid, FailCause(Get(Recoverable(d), "failure")), Stack(n))
        BY <2>2, <2>4 DEF MatchesWith
      <3> QED BY <1>1, <2>1, <2>4, <3>1, RunsNext DEF ThenMatches
    <2>5. \E mid : Step(Now[i], mid, Made[i]) BY <2>1, MovesOn
    <2> QED BY <2>2, <2>3, <2>4, <2>5 DEF MatchesWith
  <1> QED BY <1>1, FailureIsGiven DEF SkipsHandler
\* What a frame that takes every failure makes of it: y(c) for the cause c.
LEMMA FailureIs ==
  ASSUME NEW n, NEW k, NEW frame, NEW m, NEW c, Inside(n, k, frame), TakesFailure(frame), \A v : OnFailureIs(frame, v, FailCause(v)),
         EndsWith(k, m, FailCause(c))
  PROVE  (\E d : EndsWith(k, m, FailCause(d)) /\ ThenIs(n, FailCause(d))) \/ SkipsHandler(n, m)
  <1>1. ASSUME NEW i \in Nat, NEW d, Follows(n, i), GivenFailure(Now[i], frame, d), HasStack(Now[i], Stack(n)) PROVE ThenIs(n, FailCause(d))
    <2>1. ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>1, GivenAt
    <2>2. \A mid : Step(Now[i], mid, Made[i]) => Made[i] = <<>> /\ Succeeds(mid, FailCause(d), Stack(n)) BY <1>1 DEF OnFailureIs
    <2> QED BY <1>1, <2>1, <2>2, IsWhat
  <1> QED BY <1>1, FailureIsGiven DEF SkipsHandler
====
