---- MODULE Loops ----
\* The contracts of whileLoop and forever.
EXTENDS Combinators, YieldNow

StartName == "effect/internal/effect#whileLoop.[evaluate]"
AgainName == "effect/internal/effect#whileLoop.[contA]"
LEMMA WhileShape == \A o, p :
  /\ Get(whileLoop(o), EvaluateKey) = Fn(StartName) /\ Get(whileLoop(o), ContAKey) = Fn(AgainName)
  /\ Get(whileLoop(o), ContEKey) = Undefined /\ Get(whileLoop(o), ContAllKey) = Undefined
  /\ whileLoop(o) = whileLoop(p) => o = p
  <1>1. \A o : /\ Get(whileLoop(o), EvaluateKey) = Fn(StartName) /\ Get(whileLoop(o), ContAKey) = Fn(AgainName)
               /\ Get(whileLoop(o), ContEKey) = Undefined /\ Get(whileLoop(o), ContAllKey) = Undefined
               /\ Get(whileLoop(o), ArgsKey) = o
    BY DEF whileLoop, Get, EvaluateKey, ContAKey, ContEKey, ContAllKey, ArgsKey, StartName, AgainName
  <1> QED BY <1>1

\* One round, by its step, given the calls it made, in order: while said no, and a success is next;
\* or it said yes, and what body gave is next, the loop waiting on the stack; or it
\* threw.
Round(o, t, st, calls) ==
  \/ calls = <<CallsWhile(o, [ret |-> FALSE])>> /\ IsNext(t, succeed(Undefined), st)
  \/ \E out : /\ calls = <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>
              /\ HasStack(t, st \o <<whileLoop(o)>>) /\ Called(t, out)
  \/ \E err : calls = <<CallsWhile(o, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
LEMMA WhileUndefined == succeed(Undefined) # Yield
  BY SuccessIsEffect, YieldIsNoEffect, NamesAreValues DEF Fn
LEMMA BodyRuns == \A s, b, w, out, frame, st :
  /\ Gives(b, out) /\ LoopWaits(s.below) /\ HasStack(s, st)
  /\ w = [s.view EXCEPT !.stack = s.view.stack \o <<frame>>]
  => HasStack(Leaves(s, b, w), st \o <<frame>>) /\ Called(Leaves(s, b, w), out)
  BY LeavesOne DEF Gives, Top1, Called, HasStack, IsFiber
LEMMA JoinTwo == \A x, y : <<x, y>> = <<x>> \o <<y>>
  <1> SUFFICES ASSUME NEW x, NEW y PROVE <<x, y>> = <<x>> \o <<y>> OBVIOUS
  <1>1. <<x>> \in Seq({x, y}) /\ <<y>> \in Seq({x, y}) /\ <<x, y>> \in Seq({x, y}) OBVIOUS
  <1> QED BY <1>1
LEMMA JoinThree == \A x, y, z : <<x, y, z>> = <<x>> \o <<y, z>>
  <1> SUFFICES ASSUME NEW x, NEW y, NEW z PROVE <<x, y, z>> = <<x>> \o <<y, z>> OBVIOUS
  <1>1. <<x>> \in Seq({x, y, z}) /\ <<y, z>> \in Seq({x, y, z}) /\ <<x, y, z>> \in Seq({x, y, z}) OBVIOUS
  <1> QED BY <1>1

LEMMA WhileGoesOnWith ==
  ASSUME NEW o, NEW x, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e), GivenSuccess(s, whileLoop(o), x)
  PROVE  \/ \E err : e = <<CallsStep(o, x, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
         \/ \E y, calls : e = <<CallsStep(o, x, [ret |-> y])>> \o calls /\ Round(o, t, st, calls)
  <1>1. PICK b, w : WhileGoesOn(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY WhileShape, CallWorks, Does_effect_whileLoop_contA DEF GivenSuccess, Fn, AgainName
  <1>2. LoopWaits(s.below) BY DEF GivenSuccess
  <1>3. PICK o1 : whileLoop(o) = whileLoop(o1) /\ StepsAndAsks(o1, x, s.view, b, w, e) BY <1>1 DEF WhileGoesOn, GivenSuccess, Given
  <1>4. o1 = o BY <1>3, WhileShape
  <1>5. CASE \E err : e = <<CallsStep(o, x, [thrown |-> err])>> /\ w = s.view /\ Gives(b, [thrown |-> err])
    BY <1>1, <1>2, <1>5, ThrowsAndDies
  <1>6. CASE \E y, err : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [thrown |-> err])>>
                         /\ w = s.view /\ Gives(b, [thrown |-> err])
    <2>1. PICK y, err : e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [thrown |-> err])>> /\ w = s.view /\ Gives(b, [thrown |-> err])
      BY <1>6
    <2>2. Round(o, t, st, <<CallsWhile(o, [thrown |-> err])>>) BY <1>1, <1>2, <2>1, ThrowsAndDies DEF Round
    <2>3. e = <<CallsStep(o, x, [ret |-> y])>> \o <<CallsWhile(o, [thrown |-> err])>> BY <2>1, JoinTwo
    <2> QED BY <2>2, <2>3
  <1>7. CASE \E y : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [ret |-> FALSE])>>
                    /\ w = s.view /\ Hands(b, succeed(Undefined))
    <2>1. PICK y : e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [ret |-> FALSE])>> /\ w = s.view /\ Hands(b, succeed(Undefined))
      BY <1>7
    <2>2. Round(o, t, st, <<CallsWhile(o, [ret |-> FALSE])>>) BY <1>1, <1>2, <2>1, HandsAndRuns, WhileUndefined DEF Round
    <2>3. e = <<CallsStep(o, x, [ret |-> y])>> \o <<CallsWhile(o, [ret |-> FALSE])>> BY <2>1, JoinTwo
    <2> QED BY <2>2, <2>3
  <1>8. CASE \E y, out : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>
                         /\ Gives(b, out) /\ w = [s.view EXCEPT !.stack = s.view.stack \o <<whileLoop(o)>>]
    <2>1. PICK y, out : /\ e = <<CallsStep(o, x, [ret |-> y]), CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>
                        /\ Gives(b, out) /\ w = [s.view EXCEPT !.stack = s.view.stack \o <<whileLoop(o)>>]
      BY <1>8
    <2>2. Round(o, t, st, <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>) 
      <3>1. HasStack(t, st \o <<whileLoop(o)>>) /\ Called(t, out) BY <1>1, <1>2, <2>1, BodyRuns
      <3> QED BY <3>1 DEF Round
    <2>3. e = <<CallsStep(o, x, [ret |-> y])>> \o <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>> BY <2>1, JoinThree
    <2> QED BY <2>2, <2>3
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>7, <1>8 DEF StepsAndAsks

LEMMA WhileLoopSteps ==
  ASSUME NEW o, NEW x, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ TakesValue(whileLoop(o)) /\ IgnoresFailure(whileLoop(o))
         /\ Evaluating(s, whileLoop(o)) => Round(o, t, st, e)
         /\ GivenSuccess(s, whileLoop(o), x) =>
              \/ \E err : e = <<CallsStep(o, x, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
              \/ \E y, calls : e = <<CallsStep(o, x, [ret |-> y])>> \o calls /\ Round(o, t, st, calls)
  <1>1. TakesValue(whileLoop(o)) /\ IgnoresFailure(whileLoop(o))
    BY WhileShape, NamesAreValues, NoFields DEF TakesValue, IgnoresFailure, Get, Fn
  <1>2. ASSUME Evaluating(s, whileLoop(o)) PROVE Round(o, t, st, e)
    <2>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(StartName) /\ Get(s.top, "self") = whileLoop(o) /\ LoopWaits(s.below)
      BY <1>2, WhileShape DEF Evaluating, Get
    <2>2. PICK b, w : WhileStarts(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <2>1, CallWorks, Does_effect_whileLoop_evaluate DEF Fn, StartName
    <2>3. PICK o1 :
            /\ whileLoop(o) = whileLoop(o1)
            /\ \/ \E err : e = <<CallsWhile(o1, [thrown |-> err])>> /\ w = s.view /\ Gives(b, [thrown |-> err])
               \/ e = <<CallsWhile(o1, [ret |-> FALSE])>> /\ w = s.view /\ Hands(b, succeed(Undefined))
               \/ \E out : /\ e = <<CallsWhile(o1, [ret |-> TRUE]), CallsBody(o1, out)>> /\ Gives(b, out)
                           /\ w = [s.view EXCEPT !.stack = s.view.stack \o <<whileLoop(o1)>>]
      BY <2>1, <2>2 DEF WhileStarts
    <2>4. o1 = o BY <2>3, WhileShape
    <2>5. ASSUME NEW out, Gives(b, out), w = [s.view EXCEPT !.stack = s.view.stack \o <<whileLoop(o)>>]
          PROVE HasStack(t, st \o <<whileLoop(o)>>) /\ Called(t, out)
      <3>1. LoopWaits(s.below) /\ t = Leaves(s, b, w) BY <2>1, <2>2
      <3>2. b = <<[k |-> "done", out |-> out]>> BY <2>5 DEF Gives
      <3>3. t.view = w /\ t.top = [k |-> "done", out |-> out] /\ t.below = s.below BY <3>1, <3>2, LeavesOne DEF Top1
      <3> QED BY <2>5, <3>1, <3>3 DEF HasStack, IsFiber, Called
    <2>6. ASSUME NEW err, w = s.view, Gives(b, [thrown |-> err]) PROVE IsNext(t, Die(err), st) BY <2>1, <2>2, <2>6, ThrowsAndDies
    <2>7. ASSUME w = s.view, Hands(b, succeed(Undefined)) PROVE IsNext(t, succeed(Undefined), st)
      BY <2>1, <2>2, <2>7, HandsAndRuns, WhileUndefined
    <2> QED BY <2>3, <2>4, <2>5, <2>6, <2>7 DEF Round
  <1> QED BY <1>1, <1>2, WhileGoesOnWith


\* The call c is one of es.
IsIn(c, es) == \E k \in DOMAIN es : es[k] = c

\* The loop goes on after m, having made the calls es: while is asked.
\*   If it says no, the loop ends with a success. If it says yes, body is called, and what
\*   it gives runs as a round of the loop. What either throws, a defect, takes the place
\*   of the loop, or of the round.
\* A round starts at j: body gave something just before, and that runs for the loop.
RoundOf(n, o, j) ==
  /\ Inside(n, j, whileLoop(o))
  /\ \E out : IsIn(CallsBody(o, out), Made[j - 1]) /\ \A y : Makes(out, y) => Begins(j, y)
AsksWhile(n, o, m, es) ==
  \/ \E j, err : CalledJust(m, es \o <<CallsWhile(o, [thrown |-> err])>>, j) /\ RunsAs(n, j, Die(err))
  \/ \E j : CalledJust(m, es \o <<CallsWhile(o, [ret |-> FALSE])>>, j) /\ RunsAs(n, j, succeed(Undefined))
  \/ \E j, out : /\ CalledJust(m, es \o <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>, j)
                 /\ RoundOf(n, o, j)
\* A round that started at j. When it succeeds with v, step is called with it and the loop
\* goes on. When it fails, that is the outcome.
RoundDoes(n, o, j) ==
  /\ \A m, v : EndsWith(j, m, succeed(v)) =>
       \/ \E i, err : CalledJust(m, <<CallsStep(o, v, [thrown |-> err])>>, i) /\ RunsAs(n, i, Die(err))
       \/ \E y : AsksWhile(n, o, m, <<CallsStep(o, v, [ret |-> y])>>)
  /\ \A m, c : EndsWith(j, m, FailCause(c)) => FailsWith(n, c)
\* Why it ended: while said no, a round failed, one of the functions threw, or the fiber
\* was interrupted.
SaidNo(n, o, m) == \E i \in n..m : IsIn(CallsWhile(o, [ret |-> FALSE]), Made[i])
Threw(n, o, m) ==
  \E i \in n..m : \E err, v : IsIn(CallsWhile(o, [thrown |-> err]), Made[i]) \/ IsIn(CallsStep(o, v, [thrown |-> err]), Made[i])
LoopEnds(n, o, m, p) ==
  \/ p = succeed(Undefined) /\ SaidNo(n, o, m)
  \/ \E j, i, c : RoundOf(n, o, j) /\ EndsWith(j, i, FailCause(c)) /\ EndsWith(n, m, FailCause(c))
  \/ Threw(n, o, m) \/ InterruptTakes(n)
WhileLoopDoes(n, o) ==
  /\ CutShort(n) \/ \E k : Follows(n, k) /\ AsksWhile(n, o, k, <<>>)
  /\ \A j : RoundOf(n, o, j) => RoundDoes(n, o, j)
  /\ \A m, p : EndsWith(n, m, p) => LoopEnds(n, o, m, p)

LEMMA NothingBefore == (\A x : <<>> \o <<x>> = <<x>>) /\ (\A x, y : <<>> \o <<x, y>> = <<x, y>>)
  <1>1. \A x : <<>> \o <<x>> = <<x>>
    <2>1. \A x : <<x>> \in Seq({x}) OBVIOUS
    <2> QED BY <2>1
  <1>2. \A x, y : <<>> \o <<x, y>> = <<x, y>>
    <2>1. \A x, y : <<x, y>> \in Seq({x, y}) OBVIOUS
    <2> QED BY <2>1
  <1> QED BY <1>1, <1>2
LEMMA AtTheEnd == (\A c : IsIn(c, <<c>>)) /\ (\A x, c : IsIn(c, <<x, c>>)) /\ (\A x, b, c : IsIn(c, <<x, b, c>>))
  <1>1. ASSUME NEW c PROVE IsIn(c, <<c>>)
    <2>1. 1 \in DOMAIN <<c>> /\ <<c>>[1] = c OBVIOUS
    <2> QED BY <2>1 DEF IsIn
  <1>2. ASSUME NEW x, NEW c PROVE IsIn(c, <<x, c>>)
    <2>1. 2 \in DOMAIN <<x, c>> /\ <<x, c>>[2] = c OBVIOUS
    <2> QED BY <2>1 DEF IsIn
  <1>3. ASSUME NEW x, NEW b, NEW c PROVE IsIn(c, <<x, b, c>>)
    <2>1. 3 \in DOMAIN <<x, b, c>> /\ <<x, b, c>>[3] = c OBVIOUS
    <2> QED BY <2>1 DEF IsIn
  <1> QED BY <1>1, <1>2, <1>3
AtMostOne(es) == es = <<>> \/ \E x : es = <<x>>
LEMMA LastCall == ASSUME NEW es, NEW c, AtMostOne(es) PROVE IsIn(c, es \o <<c>>)
  <1>1. CASE es = <<>> BY <1>1, AtTheEnd, NothingBefore
  <1>2. CASE \E x : es = <<x>>
    <2>1. PICK x : es = <<x>> BY <1>2
    <2>2. es \o <<c>> = <<x, c>> BY <2>1, JoinTwo
    <2> QED BY <2>2, AtTheEnd
  <1> QED BY <1>1, <1>2 DEF AtMostOne
LEMMA LastOfTwo == ASSUME NEW es, NEW b, NEW c, AtMostOne(es) PROVE IsIn(c, es \o <<b, c>>)
  <1>1. CASE es = <<>> BY <1>1, AtTheEnd, NothingBefore
  <1>2. CASE \E x : es = <<x>>
    <2>1. PICK x : es = <<x>> BY <1>2
    <2>2. es \o <<b, c>> = <<x, b, c>> BY <2>1, JoinThree
    <2> QED BY <2>2, AtTheEnd
  <1> QED BY <1>1, <1>2 DEF AtMostOne
\* A step of the loop, at i, that made the calls es and then a round's.
LEMMA RoundNow ==
  ASSUME NEW n, NEW o, NEW m \in Nat, NEW i \in Nat, NEW es, NEW calls, Follows(n, i), m <= i, NoCalls(m, i), ~CallOver(Now[i]), ~Arrives(Now[i]),
         NEW mid, Step(Now[i], mid, Made[i]), Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1])),
         Made[i] = es \o calls, Round(o, mid, Stack(n), calls), AtMostOne(es)
  PROVE  AsksWhile(n, o, m, es)
  <1>1. CalledJust(m, es \o calls, i + 1) BY DEF CalledJust
  <1>2. ASSUME NEW y, IsNext(mid, y, Stack(n)) PROVE RunsAs(n, i + 1, y)
    <2>1. IsNext(Now[i + 1], y, Stack(n)) /\ i + 1 \in Nat BY <1>2, NextTouched
    <2>2. Begins(i + 1, y) /\ Stack(i + 1) = Stack(n) BY <2>1 DEF IsNext, HasStack, Begins, Stage, Stack
    <2>3. Follows(i, i + 1) BY <2>2, FollowsOne DEF Follows
    <2> QED BY <2>2, <2>3, FollowsOn DEF RunsAs
  <1>3. CASE calls = <<CallsWhile(o, [ret |-> FALSE])>> /\ IsNext(mid, succeed(Undefined), Stack(n)) BY <1>1, <1>2, <1>3 DEF AsksWhile
  <1>4. CASE \E err : calls = <<CallsWhile(o, [thrown |-> err])>> /\ IsNext(mid, Die(err), Stack(n)) BY <1>1, <1>2, <1>4 DEF AsksWhile
  <1>5. CASE \E out : /\ calls = <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>
                      /\ HasStack(mid, Stack(n) \o <<whileLoop(o)>>) /\ Called(mid, out)
    <2>1. PICK out : /\ calls = <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>
                     /\ HasStack(mid, Stack(n) \o <<whileLoop(o)>>) /\ Called(mid, out)
      BY <1>5
    <2>2. i + 1 \in Nat /\ Stack(i + 1) = Stack(n) \o <<whileLoop(o)>> /\ Called(Now[i + 1], out)
      BY <2>1 DEF HasStack, Touched, Called, Stack
    <2>3. \A y : Makes(out, y) => Begins(i + 1, y) BY <2>2 DEF Begins, Stage
    <2>4. RoundOf(n, o, i + 1)
      <3>1. n \in Nat /\ n <= i /\ Stack(i) = Stack(n) /\ IsList(Stack(n)) BY Always DEF Follows, Good
      <3>2. Stack(i + 1) # Stack(n) BY <2>2, <3>1, NotOneMore, GrowsSame
      <3>3. ASSUME NEW j \in n..(i + 1) PROVE ~Comes(n, j)
        <4>1. j \in n..(i - 1) \/ j = i \/ j = i + 1 BY <3>1
        <4> QED BY <3>2, <4>1 DEF Follows, Comes
      <3>4. Inside(n, i + 1, whileLoop(o)) BY <2>2, <3>1, <3>3 DEF Inside
      <3>5. IsIn(CallsBody(o, out), Made[i]) BY <2>1, LastOfTwo
      <3>6. (i + 1) - 1 = i OBVIOUS
      <3> QED BY <2>3, <3>4, <3>5, <3>6 DEF RoundOf
    <2> QED BY <1>1, <2>1, <2>4 DEF AsksWhile
  <1> QED BY <1>3, <1>4, <1>5 DEF Round
LEMMA RoundCalls == \A o, t, st, calls : Round(o, t, st, calls) => <<>> \o calls = calls
  BY NothingBefore DEF Round
LEMMA LoopBegins == ASSUME NEW n, NEW o, Begins(n, whileLoop(o)) PROVE CutShort(n) \/ \E k : Follows(n, k) /\ AsksWhile(n, o, k, <<>>)
  <1>1. CASE \E k : Follows(n, k) /\ IsEvaluated(k, whileLoop(o))
    <2>1. PICK k : Follows(n, k) /\ IsEvaluated(k, whileLoop(o)) BY <1>1
    <2>2. k \in Nat /\ HasStack(Now[k], Stack(k)) /\ Evaluating(Now[k], whileLoop(o)) /\ Stack(k) = Stack(n)
      BY <2>1, StackNow DEF IsEvaluated, Follows
    <2>3. ~CallOver(Now[k]) /\ ~Arrives(Now[k]) BY <2>2, NotOver DEF Evaluating, Arrives, Get
    <2>4. PICK mid : Step(Now[k], mid, Made[k]) /\ (Now[k + 1] = mid \/ (Made[k] # <<>> /\ Touched(mid, Now[k + 1]))) BY <2>2, <2>3, MovesOn
    <2>5. Round(o, mid, Stack(n), Made[k]) BY <2>2, <2>4, WhileLoopSteps
    <2>6. Made[k] = <<>> \o Made[k] /\ AtMostOne(<<>>) BY <2>5, RoundCalls DEF AtMostOne
    <2>7. k <= k /\ NoCalls(k, k) BY <2>2 DEF NoCalls
    <2>8. AsksWhile(n, o, k, <<>>) BY <2>1, <2>2, <2>3, <2>4, <2>5, <2>6, <2>7, RoundNow
    <2> QED BY <2>1, <2>8
  <1> QED BY <1>1, GetsItsTurn
LEMMA LoopTakes == \A o : TakesValue(whileLoop(o)) /\ IgnoresFailure(whileLoop(o))
  BY WhileShape, NamesAreValues, NoFields DEF TakesValue, IgnoresFailure, Get, Fn
LEMMA RoundGoesOn == ASSUME NEW n, NEW o, NEW j, RoundOf(n, o, j) PROVE RoundDoes(n, o, j)
  <1>1. ASSUME NEW m, NEW c, EndsWith(j, m, FailCause(c)) PROVE FailsWith(n, c)
    BY <1>1, LoopTakes, FailureGoesPast DEF RoundOf, FailsWith
  <1>2. ASSUME NEW m, NEW v, EndsWith(j, m, succeed(v))
        PROVE \/ \E i, err : CalledJust(m, <<CallsStep(o, v, [thrown |-> err])>>, i) /\ RunsAs(n, i, Die(err))
              \/ \E y : AsksWhile(n, o, m, <<CallsStep(o, v, [ret |-> y])>>)
    <2>1. PICK i \in Nat : Follows(n, i) /\ m < i /\ NoCalls(m, i) /\ GivenSuccess(Now[i], whileLoop(o), v) /\ HasStack(Now[i], Stack(n))
      BY <1>2, LoopTakes, SuccessIsGiven DEF RoundOf
    <2>2. m \in Nat /\ m <= i /\ ~CallOver(Now[i]) /\ ~Arrives(Now[i]) BY <1>2, <2>1, GivenAt DEF EndsWith, Follows
    <2>3. PICK mid : Step(Now[i], mid, Made[i]) /\ (Now[i + 1] = mid \/ (Made[i] # <<>> /\ Touched(mid, Now[i + 1]))) BY <2>2, MovesOn
    <2>4. \/ \E err : Made[i] = <<CallsStep(o, v, [thrown |-> err])>> /\ IsNext(mid, Die(err), Stack(n))
          \/ \E y, calls : Made[i] = <<CallsStep(o, v, [ret |-> y])>> \o calls /\ Round(o, mid, Stack(n), calls)
      BY <2>1, <2>3, WhileGoesOnWith
    <2>5. ASSUME NEW err, Made[i] = <<CallsStep(o, v, [thrown |-> err])>>, IsNext(mid, Die(err), Stack(n))
          PROVE CalledJust(m, <<CallsStep(o, v, [thrown |-> err])>>, i + 1) /\ RunsAs(n, i + 1, Die(err))
      <3>1. IsNext(Now[i + 1], Die(err), Stack(n)) /\ i + 1 \in Nat BY <2>3, <2>5, NextTouched
      <3>2. Begins(i + 1, Die(err)) /\ Stack(i + 1) = Stack(n) BY <3>1 DEF IsNext, HasStack, Begins, Stage, Stack
      <3>3. Follows(i, i + 1) BY <2>1, <2>2, <3>2, FollowsOne DEF Follows
      <3>4. CalledJust(m, <<CallsStep(o, v, [thrown |-> err])>>, i + 1) BY <2>1, <2>2, <2>5 DEF CalledJust
      <3> QED BY <2>1, <3>2, <3>3, <3>4, FollowsOn DEF RunsAs
    <2>6. ASSUME NEW y, NEW calls, Made[i] = <<CallsStep(o, v, [ret |-> y])>> \o calls, Round(o, mid, Stack(n), calls)
          PROVE AsksWhile(n, o, m, <<CallsStep(o, v, [ret |-> y])>>)
      <3>1. AtMostOne(<<CallsStep(o, v, [ret |-> y])>>) BY DEF AtMostOne
      <3> QED BY <2>1, <2>2, <2>3, <2>6, <3>1, RoundNow
    <2> QED BY <2>4, <2>5, <2>6
  <1> QED BY <1>1, <1>2 DEF RoundDoes

\* Once the loop has asked, it ended for one of the reasons, or there was another round.
LEMMA AskedEnds ==
  ASSUME NEW n, NEW o, NEW i \in Nat, NEW es, NEW m, NEW p, AsksWhile(n, o, i, es), AtMostOne(es), n \in Nat, n <= i,
         EndsWith(n, m, p)
  PROVE  LoopEnds(n, o, m, p) \/ \E j \in Nat : i < j /\ j < m /\ RoundOf(n, o, j)
  <1>1. ASSUME NEW j, NEW c, NEW y, CalledJust(i, es \o <<c>>, j), RunsAs(n, j, y)
        PROVE EndsWith(j, m, p) /\ \E l \in n..m : IsIn(c, Made[l])
    <2>1. EndsWith(j, m, p) BY <1>1, EndsAfter DEF RunsAs
    <2>2. PICK l \in Nat : i <= l /\ j = l + 1 /\ Made[l] = es \o <<c>> BY <1>1 DEF CalledJust
    <2>3. l \in n..m BY <2>1, <2>2 DEF EndsWith, Follows
    <2> QED BY <2>1, <2>2, <2>3, LastCall
  <1>2. CASE \E j, err : CalledJust(i, es \o <<CallsWhile(o, [thrown |-> err])>>, j) /\ RunsAs(n, j, Die(err))
    BY <1>1, <1>2 DEF LoopEnds, Threw
  <1>3. CASE \E j : CalledJust(i, es \o <<CallsWhile(o, [ret |-> FALSE])>>, j) /\ RunsAs(n, j, succeed(Undefined))
    <2>1. PICK j : CalledJust(i, es \o <<CallsWhile(o, [ret |-> FALSE])>>, j) /\ RunsAs(n, j, succeed(Undefined)) BY <1>3
    <2>2. EndsWith(j, m, p) /\ SaidNo(n, o, m) BY <1>1, <2>1 DEF SaidNo
    <2>3. CASE \E l : EndsWith(j, l, succeed(Undefined))
      <3>1. PICK l : EndsWith(j, l, succeed(Undefined)) BY <2>3
      <3>2. l = m BY <2>2, <3>1, EndsOnce
      <3>3. p = succeed(Undefined) BY <2>2, <3>1, <3>2, OneOutcome DEF EndsWith
      <3> QED BY <2>2, <3>3 DEF LoopEnds
    <2>4. CASE CutShort(j)
      <3>1. InterruptTakes(j) BY <2>2, <2>4 DEF CutShort, StaysStopped
      <3> QED BY <2>1, <3>1, InterruptedBefore DEF LoopEnds, RunsAs
    <2> QED BY <2>1, <2>3, <2>4, SucceedContract DEF RunsAs
  <1>4. CASE \E j, out : CalledJust(i, es \o <<CallsWhile(o, [ret |-> TRUE]), CallsBody(o, out)>>, j) /\ RoundOf(n, o, j)
    <2>1. PICK j, es1 : CalledJust(i, es1, j) /\ RoundOf(n, o, j) BY <1>4
    <2>2. j \in Nat /\ i < j BY <2>1 DEF CalledJust
    <2>3. j < m
      <3>1. PICK l, q : EndsWith(j, l, q) /\ l < m BY <2>1, InsidePart, PartEnds DEF RoundOf
      <3> QED BY <2>2, <3>1 DEF EndsWith, Follows
    <2> QED BY <2>1, <2>2, <2>3
  <1> QED BY <1>2, <1>3, <1>4 DEF AsksWhile
LEMMA RoundEnds ==
  ASSUME NEW n, NEW o, NEW j \in Nat, NEW m, NEW p, RoundOf(n, o, j), EndsWith(n, m, p)
  PROVE  LoopEnds(n, o, m, p) \/ \E l \in Nat : j < l /\ l < m /\ RoundOf(n, o, l)
  <1>1. PICK i, q : EndsWith(j, i, q) /\ i < m BY InsidePart, PartEnds DEF RoundOf
  <1>2. i \in Nat /\ j <= i /\ n \in Nat /\ n <= i /\ m \in Nat BY <1>1 DEF EndsWith, Follows, RoundOf, Inside
  <1>3. RoundDoes(n, o, j) BY RoundGoesOn
  <1>4. CASE \E c : q = FailCause(c)
    <2>1. PICK c : EndsWith(j, i, FailCause(c)) BY <1>1, <1>4
    <2>2. PICK l : EndsWith(n, l, FailCause(c)) BY <1>3, <2>1 DEF RoundDoes, FailsWith
    <2>3. l = m BY <2>2, EndsOnce
    <2> QED BY <2>1, <2>2, <2>3 DEF LoopEnds
  <1>5. CASE \E v : q = succeed(v)
    <2>1. PICK v : EndsWith(j, i, succeed(v)) BY <1>1, <1>5
    <2>2. CASE \E l, err : CalledJust(i, <<CallsStep(o, v, [thrown |-> err])>>, l) /\ RunsAs(n, l, Die(err))
      <3>1. PICK l, err : CalledJust(i, <<CallsStep(o, v, [thrown |-> err])>>, l) /\ RunsAs(n, l, Die(err)) BY <2>2
      <3>2. PICK h \in Nat : i <= h /\ l = h + 1 /\ Made[h] = <<CallsStep(o, v, [thrown |-> err])>> BY <3>1 DEF CalledJust
      <3>3. EndsWith(l, m, p) BY <3>1, EndsAfter DEF RunsAs
      <3>4. h \in n..m BY <1>2, <3>2, <3>3 DEF EndsWith, Follows
      <3>5. IsIn(CallsStep(o, v, [thrown |-> err]), Made[h]) BY <3>2, AtTheEnd
      <3>6. Threw(n, o, m) BY <3>4, <3>5 DEF Threw
      <3> QED BY <3>6 DEF LoopEnds
    <2>3. ASSUME NEW y, AsksWhile(n, o, i, <<CallsStep(o, v, [ret |-> y])>>)
          PROVE LoopEnds(n, o, m, p) \/ \E l \in Nat : j < l /\ l < m /\ RoundOf(n, o, l)
      <3>1. LoopEnds(n, o, m, p) \/ \E l \in Nat : i < l /\ l < m /\ RoundOf(n, o, l)
        <4>1. AtMostOne(<<CallsStep(o, v, [ret |-> y])>>) BY DEF AtMostOne
        <4> QED BY <1>2, <2>3, <4>1, AskedEnds
      <3> QED BY <1>2, <3>1
    <2> QED BY <1>3, <2>1, <2>2, <2>3 DEF RoundDoes
  <1> QED BY <1>1, <1>4, <1>5, Exits1
\* The last round decides.
LEMMA RoundsEnd == ASSUME NEW n, NEW o, NEW j0 \in Nat, NEW m, NEW p, RoundOf(n, o, j0), j0 < m, EndsWith(n, m, p) PROVE LoopEnds(n, o, m, p)
  <1> DEFINE S == {d \in Nat : \E j \in Nat : j < m /\ RoundOf(n, o, j) /\ d = m - j}
  <1>1. m \in Nat BY DEF EndsWith, Follows
  <1>2. S \in SUBSET Nat /\ m - j0 \in S BY <1>1
  <1>3. PICK d \in S : \A e \in S : d <= e
    <2> HIDE DEF S
    <2> QED BY <1>2, Least
  <1>4. PICK j \in Nat : j < m /\ RoundOf(n, o, j) /\ d = m - j BY <1>3
  <1>5. ASSUME NEW l \in Nat, j < l, l < m, RoundOf(n, o, l) PROVE FALSE
    <2>1. m - l \in S /\ m - l < d BY <1>1, <1>4, <1>5
    <2>2. d <= m - l
      <3> HIDE DEF S
      <3> QED BY <1>3, <2>1
    <2> QED BY <1>1, <1>4, <1>5, <2>1, <2>2
  <1> QED BY <1>4, <1>5, RoundEnds
THEOREM WhileLoopContract == ASSUME NEW n, NEW o, Begins(n, whileLoop(o)) PROVE WhileLoopDoes(n, o)
  <1>1. CutShort(n) \/ \E k : Follows(n, k) /\ AsksWhile(n, o, k, <<>>) BY LoopBegins
  <1>2. ASSUME NEW m, NEW p, EndsWith(n, m, p) PROVE LoopEnds(n, o, m, p)
    <2>1. CASE CutShort(n) BY <1>2, <2>1 DEF CutShort, StaysStopped, LoopEnds
    <2>2. CASE \E k : Follows(n, k) /\ AsksWhile(n, o, k, <<>>)
      <3>1. PICK k : Follows(n, k) /\ AsksWhile(n, o, k, <<>>) BY <2>2
      <3>2. k \in Nat /\ n \in Nat /\ n <= k BY <3>1 DEF Follows
      <3>3. LoopEnds(n, o, m, p) \/ \E j \in Nat : k < j /\ j < m /\ RoundOf(n, o, j)
        <4>1. AtMostOne(<<>>) BY DEF AtMostOne
        <4> QED BY <1>2, <3>1, <3>2, <4>1, AskedEnds
      <3> QED BY <1>2, <3>3, RoundsEnd
    <2> QED BY <1>1, <2>1, <2>2
  <1> QED BY <1>1, <1>2, RoundGoesOn DEF WhileLoopDoes

\* What a round of forever(x) runs: x, then yielding to other fibers.
AndYield == Fn("effect/internal/effect#forever.fn2.body.fn1")
ARound(x) == flatMap(x, AndYield)
\* What forever gives whileLoop.
Endless(e) == [while |-> Fn("effect/Function#constTrue"),
               body |-> Closure("effect/Function#constant.fn1", <<ARound(e)>>),
               step |-> Fn("effect/Function#constUndefined")]
LEMMA ForeverIsLoop == \A e : forever(e) = whileLoop(Endless(e))
  BY DEF forever, Endless, ARound, AndYield
LEMMA EndlessHas == \A e :
  /\ Get(Endless(e), "while") = Fn("effect/Function#constTrue")
  /\ Get(Endless(e), "body") = Closure("effect/Function#constant.fn1", <<ARound(e)>>)
  /\ Get(Endless(e), "step") = Fn("effect/Function#constUndefined")
  BY DEF Endless, Get

\* The functions forever gives whileLoop always answer the same.
LEMMA TrueAnswers == \A v, e, i, args, out :
  Answers(v, e) /\ i \in DOMAIN e /\ e[i] = [fn |-> Fn("effect/Function#constTrue"), args |-> args, out |-> out] => out = [ret |-> TRUE]
  <1> SUFFICES ASSUME NEW v, NEW e, NEW i \in DOMAIN e, NEW args, NEW out, Answers(v, e),
                      e[i] = [fn |-> Fn("effect/Function#constTrue"), args |-> args, out |-> out]
               PROVE out = [ret |-> TRUE]
    OBVIOUS
  <1> DEFINE a == [k |-> "enter", fn |-> Fn("effect/Function#constTrue"), self |-> Undefined, args |-> args]
  <1>1. Owner(a) = "effect/Function#constTrue" BY OwnerOf DEF Fn
  <1>2. e[i].fn = Fn("effect/Function#constTrue") /\ e[i].args = args /\ e[i].out = out OBVIOUS
  <1>3. PICK b, w : Does(a, v, b, w, <<>>) /\ b = <<[k |-> "done", out |-> out]>> BY <1>1, <1>2 DEF Answers, Computes
  <1>4. ConstTrue(a, v, b, w, <<>>) BY <1>1, <1>3, Does_Function_constTrue
  <1>5. b = <<[k |-> "done", out |-> [ret |-> TRUE]]>> BY <1>4 DEF ConstTrue, Computed, Hands, Gives
  <1> QED BY <1>3, <1>5
LEMMA ConstantAnswers == \A v, e, i, x, args, out :
  Answers(v, e) /\ i \in DOMAIN e /\ e[i] = [fn |-> Closure("effect/Function#constant.fn1", <<x>>), args |-> args, out |-> out] => out = [ret |-> x]
  <1> SUFFICES ASSUME NEW v, NEW e, NEW i \in DOMAIN e, NEW x, NEW args, NEW out, Answers(v, e),
                      e[i] = [fn |-> Closure("effect/Function#constant.fn1", <<x>>), args |-> args, out |-> out]
               PROVE out = [ret |-> x]
    OBVIOUS
  <1> DEFINE a == [k |-> "enter", fn |-> Closure("effect/Function#constant.fn1", <<x>>), self |-> Undefined, args |-> args]
  <1>1. Owner(a) = "effect/Function#constant.fn1" BY OwnerOf
  <1>2. e[i].fn = Closure("effect/Function#constant.fn1", <<x>>) /\ e[i].args = args /\ e[i].out = out OBVIOUS
  <1>3. PICK b, w : Does(a, v, b, w, <<>>) /\ b = <<[k |-> "done", out |-> out]>> BY <1>1, <1>2 DEF Answers, Computes
  <1>4. Constant(a, v, b, w, <<>>) BY <1>1, <1>3, Does_Function_constant_fn1
  <1>5. PICK y : /\ Get(a, "fn") = Closure("effect/Function#constant.fn1", <<y>>)
                 /\ b = <<[k |-> "done", out |-> [ret |-> y]]>>
    BY <1>4 DEF Constant, Computed, Hands, Gives
  <1>6. y = x
    <2>1. Closure("effect/Function#constant.fn1", <<x>>) = Closure("effect/Function#constant.fn1", <<y>>) BY <1>5 DEF Get
    <2> QED BY <2>1 DEF Closure
  <1> QED BY <1>3, <1>5, <1>6
LEMMA UndefinedAnswers == \A v, e, i, args, out :
  Answers(v, e) /\ i \in DOMAIN e /\ e[i] = [fn |-> Fn("effect/Function#constUndefined"), args |-> args, out |-> out] => out = [ret |-> Undefined]
  <1> SUFFICES ASSUME NEW v, NEW e, NEW i \in DOMAIN e, NEW args, NEW out, Answers(v, e),
                      e[i] = [fn |-> Fn("effect/Function#constUndefined"), args |-> args, out |-> out]
               PROVE out = [ret |-> Undefined]
    OBVIOUS
  <1> DEFINE a == [k |-> "enter", fn |-> Fn("effect/Function#constUndefined"), self |-> Undefined, args |-> args]
  <1>1. Owner(a) = "effect/Function#constUndefined" BY OwnerOf DEF Fn
  <1>2. e[i].fn = Fn("effect/Function#constUndefined") /\ e[i].args = args /\ e[i].out = out OBVIOUS
  <1>3. PICK b, w : Does(a, v, b, w, <<>>) /\ b = <<[k |-> "done", out |-> out]>> BY <1>1, <1>2 DEF Answers, Computes
  <1>4. ConstUndefined(a, v, b, w, <<>>) BY <1>1, <1>3, Does_Function_constUndefined
  <1>5. b = <<[k |-> "done", out |-> [ret |-> Undefined]]>> BY <1>4 DEF ConstUndefined, Computed, Hands, Gives
  <1> QED BY <1>3, <1>5
LEMMA YieldAnswers == \A v, e, i, args, out :
  Answers(v, e) /\ i \in DOMAIN e /\ e[i] = [fn |-> AndYield, args |-> args, out |-> out] => out = [ret |-> yieldNowWith(0)]
  <1> SUFFICES ASSUME NEW v, NEW e, NEW i \in DOMAIN e, NEW args, NEW out, Answers(v, e), e[i] = [fn |-> AndYield, args |-> args, out |-> out]
               PROVE out = [ret |-> yieldNowWith(0)]
    OBVIOUS
  <1> DEFINE a == [k |-> "enter", fn |-> AndYield, self |-> Undefined, args |-> args]
  <1>1. Owner(a) = "effect/internal/effect#forever.fn2.body.fn1" BY OwnerOf DEF Fn, AndYield
  <1>2. e[i].fn = AndYield /\ e[i].args = args /\ e[i].out = out OBVIOUS
  <1>3. PICK b, w : Does(a, v, b, w, <<>>) /\ b = <<[k |-> "done", out |-> out]>> BY <1>1, <1>2 DEF Answers, Computes
  <1>4. GivesYieldNow(a, v, b, w, <<>>) BY <1>1, <1>3, Does_effect_forever_fn2_body_fn1
  <1>5. b = <<[k |-> "done", out |-> [ret |-> yieldNowWith(0)]]>> BY <1>4 DEF GivesYieldNow, Computed, Hands, Gives
  <1> QED BY <1>3, <1>5
LEMMA MadeAnswers == \A n \in Nat : Answers(Now[n].view, Made[n])
  <1>1. \A s, t, e : Step(s, t, e) => Answers(s.view, e) BY DEF Step, Answers
  <1>2. \A v : Answers(v, <<>>) BY DEF Answers
  <1> QED BY <1>1, <1>2, FiberLives DEF Moves, Rests, Wakes
\* So while never says no, nothing throws, and body gives a round of x.
LEMMA ForeverCalls == ASSUME NEW n \in Nat, NEW x, NEW i \in DOMAIN Made[n], NEW out
                      PROVE  /\ Made[n][i] = CallsWhile(Endless(x), out) => out = [ret |-> TRUE]
                             /\ Made[n][i] = CallsBody(Endless(x), out) => out = [ret |-> ARound(x)]
                             /\ \A v : Made[n][i] = CallsStep(Endless(x), v, out) => out = [ret |-> Undefined]
  <1>1. Answers(Now[n].view, Made[n]) BY MadeAnswers
  <1>2. ASSUME Made[n][i] = CallsWhile(Endless(x), out) PROVE out = [ret |-> TRUE] BY <1>1, <1>2, EndlessHas, TrueAnswers DEF CallsWhile
  <1>3. ASSUME Made[n][i] = CallsBody(Endless(x), out) PROVE out = [ret |-> ARound(x)] BY <1>1, <1>3, EndlessHas, ConstantAnswers DEF CallsBody
  <1>4. ASSUME NEW v, Made[n][i] = CallsStep(Endless(x), v, out) PROVE out = [ret |-> Undefined] BY <1>1, <1>4, EndlessHas, UndefinedAnswers DEF CallsStep
  <1> QED BY <1>2, <1>3, <1>4

\* forever(x): x runs. If it succeeds, the fiber yields so that others run, and x runs
\* again, and so on. If it fails, that is the outcome. It ends in no other way than that,
\* or by an interrupt, so never with a success.
\* k is where a turn of x starts.
TurnOf(n, x, k) == \E j : RoundOf(n, Endless(x), j) /\ FlatMapRuns(j, k, x, AndYield)
\* What started at n, or something that runs for it, was cut short.
CutInside(n) == \E i : (i = n \/ PartOf(n, i)) /\ CutShort(i)
AnotherTurn(n, x, m) == (\E k : m < k /\ TurnOf(n, x, k)) \/ CutInside(n)
ForeverDoes(n, x) ==
  /\ AnotherTurn(n, x, n)
  /\ \A k : TurnOf(n, x, k) =>
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => CutInside(n) \/ \E j : (\E i \in m..j : CallOver(Now[i])) /\ AnotherTurn(n, x, j)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
  /\ \A m, p : EndsWith(n, m, p) =>
       /\ \E c : p = FailCause(c)
       /\ CutInside(n) \/ \E k, j, c : TurnOf(n, x, k) /\ EndsWith(k, j, FailCause(c)) /\ EndsWith(n, m, FailCause(c))

\* The rounds of the loop forever is.
LEMMA RoundIsNotYield == \A x : ARound(x) # Yield /\ yieldNowWith(0) # Yield
  <1>1. \A x, f : "payload" \in DOMAIN flatMap(x, f) BY DEF flatMap
  <1>2. Fn(YieldName) # Undefined BY NamesAreValues DEF Fn
  <1> QED BY <1>1, <1>2, FiberYieldNoFields, YieldNowShape, YieldIsNoEffect DEF ARound
LEMMA ForeverSays ==
  ASSUME NEW x, NEW i \in Nat
  PROVE  /\ ~IsIn(CallsWhile(Endless(x), [ret |-> FALSE]), Made[i])
         /\ \A err : ~IsIn(CallsWhile(Endless(x), [thrown |-> err]), Made[i])
         /\ \A v, err : ~IsIn(CallsStep(Endless(x), v, [thrown |-> err]), Made[i])
         /\ \A out : IsIn(CallsBody(Endless(x), out), Made[i]) => out = [ret |-> ARound(x)]
  <1>1. [ret |-> FALSE] # [ret |-> TRUE] /\ \A u, err : [thrown |-> err] # [ret |-> u] BY OutcomesApart
  <1>2. ASSUME NEW out, IsIn(CallsWhile(Endless(x), out), Made[i]) PROVE out = [ret |-> TRUE] BY <1>2, ForeverCalls DEF IsIn
  <1>3. ASSUME NEW v, NEW out, IsIn(CallsStep(Endless(x), v, out), Made[i]) PROVE out = [ret |-> Undefined] BY <1>3, ForeverCalls DEF IsIn
  <1>4. ASSUME NEW out, IsIn(CallsBody(Endless(x), out), Made[i]) PROVE out = [ret |-> ARound(x)] BY <1>4, ForeverCalls DEF IsIn
  <1> QED BY <1>1, <1>2, <1>3, <1>4
LEMMA RoundBegins == ASSUME NEW n, NEW x, NEW j, x # Yield, RoundOf(n, Endless(x), j)
                     PROVE  PartOf(n, j) /\ (CutShort(j) \/ \E k : FlatMapRuns(j, k, x, AndYield))
  <1>1. PartOf(n, j) /\ j - 1 \in Nat BY InsidePart DEF RoundOf, Inside
  <1>2. PICK out : IsIn(CallsBody(Endless(x), out), Made[j - 1]) /\ \A y : Makes(out, y) => Begins(j, y) BY DEF RoundOf
  <1>3. out = [ret |-> ARound(x)] BY <1>1, <1>2, ForeverSays
  <1>4. Begins(j, flatMap(x, AndYield)) BY <1>2, <1>3, RoundIsNotYield DEF Makes, ARound
  <1> QED BY <1>1, <1>4, FlatMapContract DEF FlatMapDoes
LEMMA ForeverAsks ==
  ASSUME NEW n, NEW x, NEW m \in Nat, NEW es, x # Yield, AsksWhile(n, Endless(x), m, es), AtMostOne(es)
  PROVE  AnotherTurn(n, x, m)
  <1> DEFINE o == Endless(x)
  <1>1. ASSUME NEW j, NEW c, CalledJust(m, es \o <<c>>, j) PROVE \E i \in Nat : IsIn(c, Made[i])
    BY <1>1, LastCall DEF CalledJust
  <1>2. PICK j, es1 : CalledJust(m, es1, j) /\ RoundOf(n, o, j)
    <2>1. \A j, err : ~CalledJust(m, es \o <<CallsWhile(o, [thrown |-> err])>>, j) BY <1>1, ForeverSays
    <2>2. \A j : ~CalledJust(m, es \o <<CallsWhile(o, [ret |-> FALSE])>>, j) BY <1>1, ForeverSays
    <2> HIDE DEF o
    <2> QED BY <2>1, <2>2 DEF AsksWhile, o
  <1>3. m < j BY <1>2 DEF CalledJust
  <1>4. PartOf(n, j) /\ (CutShort(j) \/ \E k : FlatMapRuns(j, k, x, AndYield)) BY <1>2, RoundBegins
  <1>5. ASSUME NEW k, FlatMapRuns(j, k, x, AndYield) PROVE m < k /\ TurnOf(n, x, k)
    <2>1. j < k /\ j \in Nat /\ k \in Nat BY <1>5 DEF FlatMapRuns, RunsFor, PartOf
    <2> QED BY <1>2, <1>3, <1>5, <2>1 DEF TurnOf
  <1> QED BY <1>4, <1>5 DEF AnotherTurn, CutInside
\* What a turn does.
LEMMA TurnDoes ==
  ASSUME NEW n, NEW x, NEW k, x # Yield, Begins(n, forever(x)), TurnOf(n, x, k)
  PROVE  /\ RunsFor(n, k, x)
         /\ \A m, v : EndsWith(k, m, succeed(v)) => CutInside(n) \/ \E j : (\E i \in m..j : CallOver(Now[i])) /\ AnotherTurn(n, x, j)
         /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
  <1>1. PICK r : RoundOf(n, Endless(x), r) /\ FlatMapRuns(r, k, x, AndYield) BY DEF TurnOf
  <1>2. PartOf(n, r) /\ RoundDoes(n, Endless(x), r) BY <1>1, RoundBegins, ForeverIsLoop, WhileLoopContract DEF WhileLoopDoes
  <1>3. RunsFor(n, k, x) BY <1>1, <1>2, PartOfPart DEF FlatMapRuns, RunsFor
  <1>4. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
    <2>1. PICK i : EndsWith(r, i, FailCause(c)) BY <1>1, <1>4 DEF FlatMapRuns, FailsWith
    <2> QED BY <1>2, <2>1 DEF RoundDoes
  <1>5. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v))
        PROVE CutInside(n) \/ \E j : (\E i \in m..j : CallOver(Now[i])) /\ AnotherTurn(n, x, j)
    \* The fiber yields.
    <2>1. PICK i, out : CalledOnce(m, AndYield, <<v>>, out, i) /\ \A y : Makes(out, y) => RunsAs(r, i, y)
      BY <1>1, <1>5 DEF FlatMapRuns, ThenRuns
    <2>2. PICK h \in Nat : m <= h /\ i = h + 1 /\ Made[h] = <<Call(AndYield, <<v>>, out)>> BY <2>1 DEF CalledOnce, CalledJust
    <2>3. out = [ret |-> yieldNowWith(0)]
      <3>1. 1 \in DOMAIN Made[h] /\ Made[h][1] = [fn |-> AndYield, args |-> <<v>>, out |-> out] BY <2>2 DEF Call
      <3> QED BY <3>1, MadeAnswers, YieldAnswers
    <2>4. RunsAs(r, i, yieldNowWith(0)) BY <2>1, <2>3, RoundIsNotYield DEF Makes
    <2>5. YieldNowDoes(i) BY <2>4, YieldNowContract DEF RunsAs
    <2>6. CASE CutShort(i)
      <3>1. CutShort(r) BY <2>4, <2>6, CutBefore DEF RunsAs
      <3> QED BY <1>2, <3>1 DEF CutInside
    \* Then the round is over, and there is another.
    <2>7. ASSUME NEW j, EndsWith(i, j, succeed(Undefined)), \E l \in i..j : CallOver(Now[l])
          PROVE  (\E l \in m..j : CallOver(Now[l])) /\ AnotherTurn(n, x, j)
      <3>1. EndsWith(r, j, succeed(Undefined)) /\ j \in Nat BY <2>4, <2>7, EndsAfter DEF RunsAs, EndsWith, Follows
      <3>2. \A l, err : ~CalledJust(j, <<CallsStep(Endless(x), Undefined, [thrown |-> err])>>, l)
        BY ForeverSays, AtTheEnd DEF CalledJust
      <3>3. PICK y : AsksWhile(n, Endless(x), j, <<CallsStep(Endless(x), Undefined, [ret |-> y])>>) BY <1>2, <3>1, <3>2 DEF RoundDoes
      <3>4. AtMostOne(<<CallsStep(Endless(x), Undefined, [ret |-> y])>>) BY DEF AtMostOne
      <3>5. \E l \in m..j : CallOver(Now[l])
        <4>1. PICK l \in i..j : CallOver(Now[l]) BY <2>7
        <4>2. l \in m..j
          <5>1. m \in Nat BY <1>5 DEF EndsWith, Follows
          <5> QED BY <2>2, <3>1, <5>1
        <4> QED BY <4>1, <4>2
      <3> QED BY <3>1, <3>3, <3>4, <3>5, ForeverAsks
    <2> QED BY <2>5, <2>6, <2>7 DEF YieldNowDoes
  <1> QED BY <1>3, <1>4, <1>5
\* Why it ended.
LEMMA ForeverEnds ==
  ASSUME NEW n, NEW x, NEW m, NEW p, x # Yield, Begins(n, forever(x)), EndsWith(n, m, p)
  PROVE  /\ \E c : p = FailCause(c)
         /\ CutInside(n) \/ \E k, j, c : TurnOf(n, x, k) /\ EndsWith(k, j, FailCause(c)) /\ EndsWith(n, m, FailCause(c))
  <1> DEFINE o == Endless(x)
  <1>1. LoopEnds(n, o, m, p) BY ForeverIsLoop, WhileLoopContract DEF WhileLoopDoes
  <1>2. n \in Nat /\ m \in Nat BY DEF EndsWith, Follows
  <1>3. ~SaidNo(n, o, m) /\ ~Threw(n, o, m) BY <1>2, ForeverSays DEF SaidNo, Threw
  <1>4. CASE InterruptTakes(n)
    <2>1. \A v : p # succeed(v) BY <1>4, CutShortFails DEF CutShort
    <2> QED BY <1>4, <2>1, Exits1 DEF CutInside, CutShort
  <1>5. CASE \E r, i, c : RoundOf(n, o, r) /\ EndsWith(r, i, FailCause(c)) /\ EndsWith(n, m, FailCause(c))
    <2>1. PICK r, i, c : RoundOf(n, o, r) /\ EndsWith(r, i, FailCause(c)) /\ EndsWith(n, m, FailCause(c)) BY <1>5
    <2>2. \E d : p = FailCause(d)
      <3>1. \A v : p # succeed(v) BY <2>1, OneOutcome, NotBothExits DEF EndsWith
      <3> QED BY <3>1, Exits1
    <2>3. PartOf(n, r) /\ (CutShort(r) \/ \E k : FlatMapRuns(r, k, x, AndYield)) BY <2>1, RoundBegins
    <2>4. ASSUME NEW k, FlatMapRuns(r, k, x, AndYield)
          PROVE CutInside(n) \/ \E k1, j, d : TurnOf(n, x, k1) /\ EndsWith(k1, j, FailCause(d)) /\ EndsWith(n, m, FailCause(d))
      <3>1. TurnOf(n, x, k) BY <2>1, <2>4 DEF TurnOf
      <3>2. PICK j, q : EndsWith(k, j, q) BY <2>1, <2>4, PartEnds DEF FlatMapRuns, RunsFor
      <3>3. ASSUME NEW d, q = FailCause(d) PROVE EndsWith(n, m, FailCause(d))
        <4>1. FailsWith(n, d) BY <3>1, <3>2, <3>3, TurnDoes
        <4> QED BY <4>1, EndsOnce DEF FailsWith
      <3>4. ASSUME NEW v, q = succeed(v) PROVE CutInside(n)
        <4>1. PICK h, out : CalledOnce(j, AndYield, <<v>>, out, h) /\ \A y : Makes(out, y) => RunsAs(r, h, y)
          BY <2>4, <3>2, <3>4 DEF FlatMapRuns, ThenRuns
        <4>2. PICK l \in Nat : Made[l] = <<Call(AndYield, <<v>>, out)>> BY <4>1 DEF CalledOnce, CalledJust
        <4>3. out = [ret |-> yieldNowWith(0)]
          <5>1. 1 \in DOMAIN Made[l] /\ Made[l][1] = [fn |-> AndYield, args |-> <<v>>, out |-> out] BY <4>2 DEF Call
          <5> QED BY <5>1, MadeAnswers, YieldAnswers
        <4>4. RunsAs(r, h, yieldNowWith(0)) BY <4>1, <4>3, RoundIsNotYield DEF Makes
        <4>5. EndsWith(h, i, FailCause(c)) BY <2>1, <4>4, EndsAfter DEF RunsAs
        <4>6. ~\E l1 : EndsWith(h, l1, succeed(Undefined)) BY <4>5, EndsOnce, OneOutcome, NotBothExits DEF EndsWith
        <4>7. CutShort(h) BY <4>4, <4>6, YieldNowContract DEF RunsAs, YieldNowDoes
        <4>8. CutShort(r) BY <4>4, <4>7, CutBefore DEF RunsAs
        <4> QED BY <2>3, <4>8 DEF CutInside
      <3> QED BY <3>1, <3>2, <3>3, <3>4, Exits1
    <2> QED BY <2>2, <2>3, <2>4 DEF CutInside
  <1> QED BY <1>1, <1>3, <1>4, <1>5 DEF LoopEnds
THEOREM ForeverContract == ASSUME NEW n, NEW x, x # Yield, Begins(n, forever(x)) PROVE ForeverDoes(n, x)
  <1>1. AnotherTurn(n, x, n)
    <2>1. CutShort(n) \/ \E k : Follows(n, k) /\ AsksWhile(n, Endless(x), k, <<>>) BY ForeverIsLoop, WhileLoopContract DEF WhileLoopDoes
    <2>2. CASE CutShort(n) BY <2>2 DEF AnotherTurn, CutInside
    <2>3. ASSUME NEW k, Follows(n, k), AsksWhile(n, Endless(x), k, <<>>) PROVE AnotherTurn(n, x, n)
      <3>1. k \in Nat /\ n \in Nat /\ n <= k /\ AtMostOne(<<>>) BY <2>3 DEF Follows, AtMostOne
      <3>2. AnotherTurn(n, x, k) BY <2>3, <3>1, ForeverAsks
      <3>3. ASSUME NEW i, k < i, TurnOf(n, x, i) PROVE n < i
        <4>1. i \in Nat BY <3>3 DEF TurnOf, FlatMapRuns, RunsFor, PartOf
        <4> QED BY <3>1, <3>3, <4>1
      <3> QED BY <3>2, <3>3 DEF AnotherTurn
    <2> QED BY <2>1, <2>2, <2>3
  <1> QED BY <1>1, TurnDoes, ForeverEnds DEF ForeverDoes

\* What is built on forever needs only its contract. flatMap(forever(x), f): f is never
\* called, and it ends only if x fails or the fiber is interrupted.
THEOREM AfterForever ==
  ASSUME NEW n, NEW x, NEW f, x # Yield, forever(x) # Yield, Begins(n, flatMap(forever(x), f))
  PROVE  CutShort(n) \/ \E k : /\ RunsFor(n, k, forever(x)) /\ ForeverDoes(k, x)
                               /\ \A m, v : ~EndsWith(k, m, succeed(v))
                               /\ \A m, p : EndsWith(n, m, p) => \E j, c : EndsWith(k, j, FailCause(c)) /\ EndsWith(n, m, FailCause(c))
  <1>1. ASSUME NEW k, FlatMapRuns(n, k, forever(x), f)
        PROVE  /\ RunsFor(n, k, forever(x)) /\ ForeverDoes(k, x) /\ \A m, v : ~EndsWith(k, m, succeed(v))
               /\ \A m, p : EndsWith(n, m, p) => \E j, c : EndsWith(k, j, FailCause(c)) /\ EndsWith(n, m, FailCause(c))
    <2>1. RunsFor(n, k, forever(x)) /\ ForeverDoes(k, x) BY <1>1, ForeverContract DEF FlatMapRuns, RunsFor
    <2>2. \A m, v : ~EndsWith(k, m, succeed(v)) BY <2>1, NotBothExits DEF ForeverDoes
    <2>3. ASSUME NEW m, NEW p, EndsWith(n, m, p) PROVE \E j, c : EndsWith(k, j, FailCause(c)) /\ EndsWith(n, m, FailCause(c))
      <3>1. PICK j, q : EndsWith(k, j, q) BY <2>1, <2>3, PartEnds DEF RunsFor
      <3>2. PICK c : q = FailCause(c) BY <2>1, <3>1 DEF ForeverDoes
      <3> QED BY <1>1, <2>3, <3>1, <3>2, EndsOnce DEF FlatMapRuns, FailsWith
    <2> QED BY <2>1, <2>2, <2>3
  <1> QED BY <1>1, FlatMapContract DEF FlatMapDoes
====
