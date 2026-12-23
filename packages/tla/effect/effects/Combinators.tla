---- MODULE Combinators ----
\* The contracts of the effects that run another one, x. They say what happens when the
\* effect starts at n: x runs, and what is done with how it ends. An interrupt may cut any
\* of it short.
EXTENDS Waits

LEMMA AndGiveIsEffect == \A x, y : andGive(x, y) # Yield
  <1>1. \A x, y : "payload" \in DOMAIN andGive(x, y) BY DEF andGive
  <1> QED BY <1>1, FiberYieldNoFields
\* Frames that share a function are told apart by what they are.
LEMMA Different ==
  /\ \A x, f, y, g : flatMap(x, f) # catchCause(y, g)
  /\ \A x, f, y, g, h : flatMap(x, f) # matchCauseEffect(y, g, h) /\ catchCause(x, f) # matchCauseEffect(y, g, h)
  /\ \A x, f, y, g : match(x, f) # matchCause(y, g)
  <1>1. /\ \A x, f : Get(flatMap(x, f), IdentifierKey) = "OnSuccess" /\ Get(catchCause(x, f), IdentifierKey) = "OnFailure"
        /\ \A x, f, g : Get(matchCauseEffect(x, f, g), IdentifierKey) = "OnSuccessAndFailure"
        /\ \A x, f : Get(match(x, f), IdentifierKey) = "Match" /\ Get(matchCause(x, f), IdentifierKey) = "MatchCause"
    BY DEF flatMap, catchCause, matchCauseEffect, match, matchCause, Get, IdentifierKey
  <1> QED BY <1>1

LEMMA AndThenShape == \A x, next :
  /\ EffectOf(andThen(x, next)) = x /\ Get(andThen(x, next), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(andThen(x, next), ContAKey) = Fn("effect/internal/effect#returnPayload")
  /\ Get(andThen(x, next), ContEKey) = Undefined
  /\ Get(andThen(x, next), ContAllKey) = Undefined
  BY DEF andThen, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA AndThenKeeps == \A x, next, x1, next1 : andThen(x, next) = andThen(x1, next1) => x1 = x /\ next1 = next
  <1>1. \A x, next : EffectOf(andThen(x, next)) = x /\ Get(andThen(x, next), "payload") = next
    BY DEF andThen, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA AndThenSteps ==
  ASSUME NEW x, NEW next, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenSuccess(s, andThen(x, next), v) =>
              e = <<>> /\ (next # Yield => IsNext(t, next, st))
  <1>3. ASSUME GivenSuccess(s, andThen(x, next), v) PROVE e = <<>> /\ (next # Yield => IsNext(t, next, st))
    <2>1. PICK b, w : AndThen(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, AndThenShape, CallWorks, Does_effect_returnPayload DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = andThen(x, next) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. AndThen(s.top, s.view, b, w, e) BY <2>1
    <2>4. Hands(b, next) /\ w = s.view /\ e = <<>> BY <2>2, <2>3, AndThenKeeps DEF AndThen, Quiet
    <2> QED BY <2>1, <2>2, <2>4, HandsAndRuns
  <1> QED BY <1>3
LEMMA AndThenFrame == ASSUME NEW x, NEW next, x # Yield, next # Yield, NEW v PROVE RunsInside(andThen(x, next), x) /\ OnSuccessNext(andThen(x, next), v, next)
  <1>r. RunsInside(andThen(x, next), x) BY AndThenShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), GivenSuccess(s, andThen(x, next), v), Step(s, t, e)
        PROVE e = <<>> /\ IsNext(t, next, st)
    BY <1>2, AndThenSteps
  <1>3. OnSuccessNext(andThen(x, next), v, next) BY <1>2 DEF OnSuccessNext
  <1> QED BY <1>r, <1>3
LEMMA AndThenTakes == \A x, next : TakesValue(andThen(x, next)) /\ IgnoresFailure(andThen(x, next))
  BY AndThenShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* andThen(x, next): x runs. If it succeeds, next runs in its place. If it fails, that is the
\* outcome.
AndThenDoes(n, x, next) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => next # Yield => ThenRunsAs(n, m, next)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
THEOREM AndThenContract == ASSUME NEW n, NEW x, NEW next, x # Yield, Begins(n, andThen(x, next)) PROVE AndThenDoes(n, x, next)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, andThen(x, next)) BY <1>1, AndThenShape, Inside1, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE next # Yield => ThenRunsAs(n, m, next)
      <3>1. SUFFICES ASSUME next # Yield PROVE ThenRunsAs(n, m, next) OBVIOUS
      <3>2. OnSuccessNext(andThen(x, next), v, next) BY <3>1, AndThenFrame
      <3> QED BY <2>1, <2>2, <3>2, AndThenTakes, SuccessNext
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
      BY <2>1, <2>3, AndThenTakes, FailureGoesPast DEF FailsWith
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF AndThenDoes, RunsFor
  <1> QED BY <1>1 DEF AndThenDoes

\* as(x, v): x runs. If it succeeds, the success is v. If it fails, that is the outcome.
AsDoes(n, x, v) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, u : EndsWith(k, m, succeed(u)) => ThenIs(n, v)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
LEMMA AsIs == \A x, v : as(x, v) = andThen(x, succeed(v))
  BY DEF as, andThen
THEOREM AsContract == ASSUME NEW n, NEW x, NEW v, x # Yield, Begins(n, as(x, v)) PROVE AsDoes(n, x, v)
  <1>1. succeed(v) # Yield BY SuccessIsEffect, YieldIsNoEffect, NamesAreValues DEF Fn
  <1>2. ASSUME NEW m, ThenRunsAs(n, m, succeed(v)) PROVE ThenIs(n, v)
    BY <1>2, SucceedContract, EndsAfter, CutBefore DEF ThenRunsAs, RunsAs, ThenIs
  <1> QED BY <1>1, <1>2, AsIs, AndThenContract DEF AndThenDoes, AsDoes

LEMMA FlatMapShape == \A x, f :
  /\ EffectOf(flatMap(x, f)) = x /\ Get(flatMap(x, f), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(flatMap(x, f), ContAKey) = Fn("effect/internal/effect#andThenCont")
  /\ Get(flatMap(x, f), ContEKey) = Undefined
  /\ Get(flatMap(x, f), ContAllKey) = Undefined
  BY DEF flatMap, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA FlatMapKeeps == \A x, f, x1, f1 : flatMap(x, f) = flatMap(x1, f1) => x1 = x /\ f1 = f
  <1>1. \A x, f : EffectOf(flatMap(x, f)) = x /\ Get(flatMap(x, f), "payload") = f
    BY DEF flatMap, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA FlatMapSteps ==
  ASSUME NEW x, NEW f, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenSuccess(s, flatMap(x, f), v) =>
              RunsWhatGives(f, <<v>>, t, e, st)
  <1>3. ASSUME GivenSuccess(s, flatMap(x, f), v) PROVE RunsWhatGives(f, <<v>>, t, e, st)
    <2>1. PICK b, w : (FlatMap(s.top, s.view, b, w, e) \/ CatchCause(s.top, s.view, b, w, e) \/ MatchEffectSuccess(s.top, s.view, b, w, e)) /\ t = Leaves(s, b, w)
      BY <1>3, FlatMapShape, CallWorks, Does_effect_andThenCont DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = flatMap(x, f) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. FlatMap(s.top, s.view, b, w, e) BY <2>1, <2>2, Different DEF FlatMap, CatchCause, MatchEffectSuccess
    <2>4. RunsResult(f, v, s.view, b, w, e) BY <2>2, <2>3, FlatMapKeeps DEF FlatMap
    <2> QED BY <2>1, <2>2, <2>4, ResultRuns
  <1> QED BY <1>3
LEMMA FlatMapFrame == ASSUME NEW x, NEW f, x # Yield PROVE RunsInside(flatMap(x, f), x) /\ OnSuccessRuns(flatMap(x, f), f)
  <1>r. RunsInside(flatMap(x, f), x) BY FlatMapShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenSuccess(s, flatMap(x, f), v), Step(s, t, e)
        PROVE RunsWhatGives(f, <<v>>, t, e, st)
    BY <1>2, FlatMapSteps
  <1>3. OnSuccessRuns(flatMap(x, f), f) BY <1>2 DEF OnSuccessRuns
  <1> QED BY <1>r, <1>3
LEMMA FlatMapTakes == \A x, f : TakesValue(flatMap(x, f)) /\ IgnoresFailure(flatMap(x, f))
  BY FlatMapShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* flatMap(x, f): x runs. If it succeeds with v, f(v) is called, once, and the effect it
\* gives runs in its place. If it fails, that is the outcome.
\* k is where x starts.
FlatMapRuns(n, k, x, f) ==
  /\ RunsFor(n, k, x)
  /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenRuns(n, m, f, <<v>>)
  /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
FlatMapDoes(n, x, f) == CutShort(n) \/ \E k : FlatMapRuns(n, k, x, f)
THEOREM FlatMapContract == ASSUME NEW n, NEW x, NEW f, x # Yield, Begins(n, flatMap(x, f)) PROVE FlatMapDoes(n, x, f)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, flatMap(x, f)) BY <1>1, FlatMapFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenRuns(n, m, f, <<v>>)
      <3>1. OnSuccessRuns(flatMap(x, f), f) BY FlatMapFrame
      <3> QED BY <2>1, <2>2, <3>1, FlatMapTakes, SuccessRuns
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
      BY <2>1, <2>3, FlatMapTakes, FailureGoesPast DEF FailsWith
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF FlatMapDoes, FlatMapRuns, RunsFor
  <1> QED BY <1>1 DEF FlatMapDoes

LEMMA MapShape == \A x, f :
  /\ EffectOf(map(x, f)) = x /\ Get(map(x, f), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(map(x, f), ContAKey) = Fn("effect/internal/effect#mapCont")
  /\ Get(map(x, f), ContEKey) = Undefined
  /\ Get(map(x, f), ContAllKey) = Undefined
  BY DEF map, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA MapKeeps == \A x, f, x1, f1 : map(x, f) = map(x1, f1) => x1 = x /\ f1 = f
  <1>1. \A x, f : EffectOf(map(x, f)) = x /\ Get(map(x, f), "payload") = f
    BY DEF map, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA MapSteps ==
  ASSUME NEW x, NEW f, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenSuccess(s, map(x, f), v) =>
              SucceedsWithWhatGives(f, <<v>>, t, e, st)
  <1>3. ASSUME GivenSuccess(s, map(x, f), v) PROVE SucceedsWithWhatGives(f, <<v>>, t, e, st)
    <2>1. PICK b, w : Map(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, MapShape, CallWorks, Does_effect_mapCont DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = map(x, f) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. Map(s.top, s.view, b, w, e) BY <2>1
    <2>4. SucceedsWithResult(f, v, s.view, b, w, e) BY <2>2, <2>3, MapKeeps DEF Map
    <2> QED BY <2>1, <2>2, <2>4, ResultSucceeds
  <1> QED BY <1>3
LEMMA MapFrame == ASSUME NEW x, NEW f, x # Yield PROVE RunsInside(map(x, f), x) /\ OnSuccessGives(map(x, f), f)
  <1>r. RunsInside(map(x, f), x) BY MapShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenSuccess(s, map(x, f), v), Step(s, t, e)
        PROVE SucceedsWithWhatGives(f, <<v>>, t, e, st)
    BY <1>2, MapSteps
  <1>3. OnSuccessGives(map(x, f), f) BY <1>2 DEF OnSuccessGives
  <1> QED BY <1>r, <1>3
LEMMA MapTakes == \A x, f : TakesValue(map(x, f)) /\ IgnoresFailure(map(x, f))
  BY MapShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* map(x, f): x runs. If it succeeds with v, f(v) is called, once, and is the success. If it
\* fails, that is the outcome.
MapDoes(n, x, f) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenGives(n, m, f, <<v>>)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
THEOREM MapContract == ASSUME NEW n, NEW x, NEW f, x # Yield, Begins(n, map(x, f)) PROVE MapDoes(n, x, f)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, map(x, f)) BY <1>1, MapFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenGives(n, m, f, <<v>>)
      <3>1. OnSuccessGives(map(x, f), f) BY MapFrame
      <3> QED BY <2>1, <2>2, <3>1, MapTakes, SuccessGives
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
      BY <2>1, <2>3, MapTakes, FailureGoesPast DEF FailsWith
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF MapDoes, RunsFor
  <1> QED BY <1>1 DEF MapDoes

LEMMA AndGiveShape == \A x, y :
  /\ EffectOf(andGive(x, y)) = x /\ Get(andGive(x, y), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(andGive(x, y), ContAKey) = Fn("effect/internal/effect#succeedPayload")
  /\ Get(andGive(x, y), ContEKey) = Undefined
  /\ Get(andGive(x, y), ContAllKey) = Undefined
  BY DEF andGive, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA AndGiveKeeps == \A x, y, x1, y1 : andGive(x, y) = andGive(x1, y1) => x1 = x /\ y1 = y
  <1>1. \A x, y : EffectOf(andGive(x, y)) = x /\ Get(andGive(x, y), "payload") = y
    BY DEF andGive, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA AndGiveSteps ==
  ASSUME NEW x, NEW y, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenSuccess(s, andGive(x, y), v) =>
              e = <<>> /\ Succeeds(t, y, st)
  <1>3. ASSUME GivenSuccess(s, andGive(x, y), v) PROVE e = <<>> /\ Succeeds(t, y, st)
    <2>1. PICK b, w : AndGive(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, AndGiveShape, CallWorks, Does_effect_succeedPayload DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = andGive(x, y) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. AndGive(s.top, s.view, b, w, e) BY <2>1
    <2>4. SucceedsWith(b, y) /\ w = s.view /\ e = <<>> BY <2>2, <2>3, AndGiveKeeps DEF AndGive, Quiet
    <2> QED BY <2>1, <2>2, <2>4, SucceedsAndHands
  <1> QED BY <1>3
LEMMA AndGiveFrame == ASSUME NEW x, NEW y, x # Yield, NEW v PROVE RunsInside(andGive(x, y), x) /\ OnSuccessIs(andGive(x, y), v, y)
  <1>r. RunsInside(andGive(x, y), x) BY AndGiveShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), GivenSuccess(s, andGive(x, y), v), Step(s, t, e)
        PROVE e = <<>> /\ Succeeds(t, y, st)
    BY <1>2, AndGiveSteps
  <1>3. OnSuccessIs(andGive(x, y), v, y) BY <1>2 DEF OnSuccessIs
  <1> QED BY <1>r, <1>3
LEMMA AndGiveTakes == \A x, y : TakesValue(andGive(x, y)) /\ IgnoresFailure(andGive(x, y))
  BY AndGiveShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* andGive(x, y): x runs. If it succeeds, the success is y. If it fails, that is the outcome.
AndGiveDoes(n, x, y) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenIs(n, y)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
THEOREM AndGiveContract == ASSUME NEW n, NEW x, NEW y, x # Yield, Begins(n, andGive(x, y)) PROVE AndGiveDoes(n, x, y)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, andGive(x, y)) BY <1>1, AndGiveFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenIs(n, y)
      <3>1. OnSuccessIs(andGive(x, y), v, y) BY AndGiveFrame
      <3> QED BY <2>1, <2>2, <3>1, AndGiveTakes, SuccessIs
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
      BY <2>1, <2>3, AndGiveTakes, FailureGoesPast DEF FailsWith
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF AndGiveDoes, RunsFor
  <1> QED BY <1>1 DEF AndGiveDoes

LEMMA TapShape == \A x, f :
  /\ EffectOf(tap(x, f)) = x /\ Get(tap(x, f), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(tap(x, f), ContAKey) = Fn("effect/internal/effect#tapCont")
  /\ Get(tap(x, f), ContEKey) = Undefined
  /\ Get(tap(x, f), ContAllKey) = Undefined
  BY DEF tap, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA TapKeeps == \A x, f, x1, f1 : tap(x, f) = tap(x1, f1) => x1 = x /\ f1 = f
  <1>1. \A x, f : EffectOf(tap(x, f)) = x /\ Get(tap(x, f), "payload") = f
    BY DEF tap, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA TapSteps ==
  ASSUME NEW x, NEW f, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenSuccess(s, tap(x, f), v) =>
              \/ \E y : e = <<Call(f, <<v>>, [ret |-> y])>> /\ IsNext(t, andGive(y, v), st)
              \/ \E err : e = <<Call(f, <<v>>, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
  <1>3. ASSUME GivenSuccess(s, tap(x, f), v) PROVE 
      \/ \E y : e = <<Call(f, <<v>>, [ret |-> y])>> /\ IsNext(t, andGive(y, v), st)
      \/ \E err : e = <<Call(f, <<v>>, [thrown |-> err])>> /\ IsNext(t, Die(err), st)
    <2>1. PICK b, w : Tap(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, TapShape, CallWorks, Does_effect_tapCont DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = tap(x, f) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. Tap(s.top, s.view, b, w, e) BY <2>1
    <2>4. /\ w = s.view
          /\ \/ \E y : e = <<Call(f, <<v>>, [ret |-> y])>> /\ Hands(b, andGive(y, v))
             \/ \E err : e = <<Call(f, <<v>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])
      BY <2>2, <2>3, TapKeeps DEF Tap
    <2> QED BY <2>1, <2>2, <2>4, HandsAndRuns, ThrowsAndDies, AndGiveIsEffect
  <1> QED BY <1>3
LEMMA TapFrame == ASSUME NEW x, NEW f, x # Yield PROVE RunsInside(tap(x, f), x) /\ OnSuccessTaps(tap(x, f), f)
  <1>r. RunsInside(tap(x, f), x) BY TapShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenSuccess(s, tap(x, f), v), Step(s, t, e)
        PROVE TapsWith(f, v, t, e, st)
    BY <1>2, TapSteps DEF TapsWith
  <1>3. OnSuccessTaps(tap(x, f), f) BY <1>2 DEF OnSuccessTaps
  <1> QED BY <1>r, <1>3
LEMMA TapTakes == \A x, f : TakesValue(tap(x, f)) /\ IgnoresFailure(tap(x, f))
  BY TapShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* tap(x, f): x runs. If it succeeds with v, f(v) is called, once, the effect it gives runs,
\* and then the success is v. If either fails, that is the outcome.
TapDoes(n, x, f) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenRunsAndGives(n, m, f, v)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
THEOREM TapContract == ASSUME NEW n, NEW x, NEW f, x # Yield, Begins(n, tap(x, f)) PROVE TapDoes(n, x, f)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, tap(x, f)) BY <1>1, TapFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenRunsAndGives(n, m, f, v)
      <3>1. OnSuccessTaps(tap(x, f), f) BY TapFrame
      <3> QED BY <2>1, <2>2, <3>1, TapTakes, SuccessTaps
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
      BY <2>1, <2>3, TapTakes, FailureGoesPast DEF FailsWith
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF TapDoes, RunsFor
  <1> QED BY <1>1 DEF TapDoes

LEMMA TapWithShape == \A x, other :
  /\ EffectOf(tapWith(x, other)) = x /\ Get(tapWith(x, other), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(tapWith(x, other), ContAKey) = Fn("effect/internal/effect#tapEffectCont")
  /\ Get(tapWith(x, other), ContEKey) = Undefined
  /\ Get(tapWith(x, other), ContAllKey) = Undefined
  BY DEF tapWith, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA TapWithKeeps == \A x, other, x1, other1 : tapWith(x, other) = tapWith(x1, other1) => x1 = x /\ other1 = other
  <1>1. \A x, other : EffectOf(tapWith(x, other)) = x /\ Get(tapWith(x, other), "payload") = other
    BY DEF tapWith, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA TapWithSteps ==
  ASSUME NEW x, NEW other, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenSuccess(s, tapWith(x, other), v) =>
              e = <<>> /\ IsNext(t, andGive(other, v), st)
  <1>3. ASSUME GivenSuccess(s, tapWith(x, other), v) PROVE e = <<>> /\ IsNext(t, andGive(other, v), st)
    <2>1. PICK b, w : TapWith(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, TapWithShape, CallWorks, Does_effect_tapEffectCont DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = tapWith(x, other) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. TapWith(s.top, s.view, b, w, e) BY <2>1
    <2>4. Hands(b, andGive(other, v)) /\ w = s.view /\ e = <<>> BY <2>2, <2>3, TapWithKeeps DEF TapWith, Quiet
    <2> QED BY <2>1, <2>2, <2>4, HandsAndRuns, AndGiveIsEffect
  <1> QED BY <1>3
LEMMA TapWithFrame == ASSUME NEW x, NEW other, x # Yield, NEW v PROVE RunsInside(tapWith(x, other), x) /\ OnSuccessNext(tapWith(x, other), v, andGive(other, v))
  <1>r. RunsInside(tapWith(x, other), x) BY TapWithShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), GivenSuccess(s, tapWith(x, other), v), Step(s, t, e)
        PROVE e = <<>> /\ IsNext(t, andGive(other, v), st)
    BY <1>2, TapWithSteps
  <1>3. OnSuccessNext(tapWith(x, other), v, andGive(other, v)) BY <1>2 DEF OnSuccessNext
  <1> QED BY <1>r, <1>3
LEMMA TapWithTakes == \A x, other : TakesValue(tapWith(x, other)) /\ IgnoresFailure(tapWith(x, other))
  BY TapWithShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* tapWith(x, other): x runs. If it succeeds with v, other runs, and then the success is v.
\* If either fails, that is the outcome.
TapWithDoes(n, x, other) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenRunsAs(n, m, andGive(other, v))
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => FailsWith(n, c)
THEOREM TapWithContract == ASSUME NEW n, NEW x, NEW other, x # Yield, Begins(n, tapWith(x, other)) PROVE TapWithDoes(n, x, other)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, tapWith(x, other)) BY <1>1, TapWithFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenRunsAs(n, m, andGive(other, v))
      <3>1. OnSuccessNext(tapWith(x, other), v, andGive(other, v)) BY TapWithFrame
      <3> QED BY <2>1, <2>2, <3>1, TapWithTakes, SuccessNext
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE FailsWith(n, c)
      BY <2>1, <2>3, TapWithTakes, FailureGoesPast DEF FailsWith
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF TapWithDoes, RunsFor
  <1> QED BY <1>1 DEF TapWithDoes

LEMMA CatchCauseShape == \A x, f :
  /\ EffectOf(catchCause(x, f)) = x /\ Get(catchCause(x, f), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(catchCause(x, f), ContAKey) = Undefined
  /\ Get(catchCause(x, f), ContEKey) = Fn("effect/internal/effect#andThenCont")
  /\ Get(catchCause(x, f), ContAllKey) = Undefined
  BY DEF catchCause, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA CatchCauseKeeps == \A x, f, x1, f1 : catchCause(x, f) = catchCause(x1, f1) => x1 = x /\ f1 = f
  <1>1. \A x, f : EffectOf(catchCause(x, f)) = x /\ Get(catchCause(x, f), "payload") = f
    BY DEF catchCause, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA CatchCauseSteps ==
  ASSUME NEW x, NEW f, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  /\ GivenFailure(s, catchCause(x, f), v) =>
              RunsWhatGives(f, <<v>>, t, e, st)
  <1>3. ASSUME GivenFailure(s, catchCause(x, f), v) PROVE RunsWhatGives(f, <<v>>, t, e, st)
    <2>1. PICK b, w : (FlatMap(s.top, s.view, b, w, e) \/ CatchCause(s.top, s.view, b, w, e) \/ MatchEffectSuccess(s.top, s.view, b, w, e)) /\ t = Leaves(s, b, w)
      BY <1>3, CatchCauseShape, CallWorks, Does_effect_andThenCont DEF GivenFailure, Fn
    <2>2. Get(s.top, "self") = catchCause(x, f) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenFailure
    <2>3. CatchCause(s.top, s.view, b, w, e) BY <2>1, <2>2, Different DEF FlatMap, CatchCause, MatchEffectSuccess
    <2>4. RunsResult(f, v, s.view, b, w, e) BY <2>2, <2>3, CatchCauseKeeps DEF CatchCause
    <2> QED BY <2>1, <2>2, <2>4, ResultRuns
  <1> QED BY <1>3
LEMMA CatchCauseFrame == ASSUME NEW x, NEW f, x # Yield PROVE RunsInside(catchCause(x, f), x) /\ OnFailureRuns(catchCause(x, f), f)
  <1>r. RunsInside(catchCause(x, f), x) BY CatchCauseShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenFailure(s, catchCause(x, f), v), Step(s, t, e)
        PROVE RunsWhatGives(f, <<v>>, t, e, st)
    BY <1>2, CatchCauseSteps
  <1>3. OnFailureRuns(catchCause(x, f), f) BY <1>2 DEF OnFailureRuns
  <1> QED BY <1>r, <1>3
LEMMA CatchCauseTakes == \A x, f : IgnoresValue(catchCause(x, f)) /\ TakesFailure(catchCause(x, f))
  BY CatchCauseShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* catchCause(x, f): x runs. If it fails with the cause c, f(c) is called, once, and the
\* effect it gives runs in its place. If it succeeds, that is the outcome.
CatchCauseDoes(n, x, f) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => \E j : EndsWith(n, j, succeed(v))
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => (\E d : EndsWith(k, m, FailCause(d)) /\ ThenRuns(n, m, f, <<d>>)) \/ SkipsHandler(n, m)
THEOREM CatchCauseContract == ASSUME NEW n, NEW x, NEW f, x # Yield, Begins(n, catchCause(x, f)) PROVE CatchCauseDoes(n, x, f)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, catchCause(x, f)) BY <1>1, CatchCauseFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE \E j : EndsWith(n, j, succeed(v))
      BY <2>1, <2>2, CatchCauseTakes, CatchCauseFrame, SuccessGoesPast
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE (\E d : EndsWith(k, m, FailCause(d)) /\ ThenRuns(n, m, f, <<d>>)) \/ SkipsHandler(n, m)
      <3>1. OnFailureRuns(catchCause(x, f), f) BY CatchCauseFrame
      <3> QED BY <2>1, <2>3, <3>1, CatchCauseTakes, FailureRuns
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF CatchCauseDoes, RunsFor
  <1> QED BY <1>1 DEF CatchCauseDoes

LEMMA MatchCauseEffectShape == \A x, f, g :
  /\ EffectOf(matchCauseEffect(x, f, g)) = x /\ Get(matchCauseEffect(x, f, g), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(matchCauseEffect(x, f, g), ContAKey) = Fn("effect/internal/effect#andThenCont")
  /\ Get(matchCauseEffect(x, f, g), ContEKey) = Fn("effect/internal/effect#OnSuccessAndFailureProto.[contE]")
  /\ Get(matchCauseEffect(x, f, g), ContAllKey) = Undefined
  BY DEF matchCauseEffect, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA MatchCauseEffectKeeps == \A x, f, g, x1, f1, g1 : matchCauseEffect(x, f, g) = matchCauseEffect(x1, f1, g1) => x1 = x /\ f1 = f /\ g1 = g
  <1>1. \A x, f, g : EffectOf(matchCauseEffect(x, f, g)) = x /\ Get(matchCauseEffect(x, f, g), "payload") = f /\ Get(matchCauseEffect(x, f, g), "onFailure") = g
    BY DEF matchCauseEffect, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA MatchCauseEffectSteps ==
  ASSUME NEW x, NEW f, NEW g, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenSuccess(s, matchCauseEffect(x, f, g), v) =>
              RunsWhatGives(f, <<v>>, t, e, st)
  <1>3. ASSUME GivenSuccess(s, matchCauseEffect(x, f, g), v) PROVE RunsWhatGives(f, <<v>>, t, e, st)
    <2>1. PICK b, w : (FlatMap(s.top, s.view, b, w, e) \/ CatchCause(s.top, s.view, b, w, e) \/ MatchEffectSuccess(s.top, s.view, b, w, e)) /\ t = Leaves(s, b, w)
      BY <1>3, MatchCauseEffectShape, CallWorks, Does_effect_andThenCont DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = matchCauseEffect(x, f, g) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. MatchEffectSuccess(s.top, s.view, b, w, e) BY <2>1, <2>2, Different DEF FlatMap, CatchCause, MatchEffectSuccess
    <2>4. RunsResult(f, v, s.view, b, w, e) BY <2>2, <2>3, MatchCauseEffectKeeps DEF MatchEffectSuccess
    <2> QED BY <2>1, <2>2, <2>4, ResultRuns
  <1> QED BY <1>3
LEMMA MatchCauseEffectFails ==
  ASSUME NEW x, NEW f, NEW g, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenFailure(s, matchCauseEffect(x, f, g), v) =>
              RunsWhatGives(g, <<v>>, t, e, st)
  <1>3. ASSUME GivenFailure(s, matchCauseEffect(x, f, g), v) PROVE RunsWhatGives(g, <<v>>, t, e, st)
    <2>1. PICK b, w : MatchEffectFailure(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, MatchCauseEffectShape, CallWorks, Does_effect_OnSuccessAndFailureProto_contE DEF GivenFailure, Fn
    <2>2. Get(s.top, "self") = matchCauseEffect(x, f, g) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenFailure
    <2>3. MatchEffectFailure(s.top, s.view, b, w, e) BY <2>1
    <2>4. RunsResult(g, v, s.view, b, w, e) BY <2>2, <2>3, MatchCauseEffectKeeps DEF MatchEffectFailure
    <2> QED BY <2>1, <2>2, <2>4, ResultRuns
  <1> QED BY <1>3
LEMMA MatchCauseEffectFrame == ASSUME NEW x, NEW f, NEW g, x # Yield PROVE RunsInside(matchCauseEffect(x, f, g), x) /\ OnSuccessRuns(matchCauseEffect(x, f, g), f) /\ OnFailureRuns(matchCauseEffect(x, f, g), g)
  <1>r. RunsInside(matchCauseEffect(x, f, g), x) BY MatchCauseEffectShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenSuccess(s, matchCauseEffect(x, f, g), v), Step(s, t, e)
        PROVE RunsWhatGives(f, <<v>>, t, e, st)
    BY <1>2, MatchCauseEffectSteps
  <1>3. OnSuccessRuns(matchCauseEffect(x, f, g), f) BY <1>2 DEF OnSuccessRuns
  <1>4. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenFailure(s, matchCauseEffect(x, f, g), v), Step(s, t, e)
        PROVE RunsWhatGives(g, <<v>>, t, e, st)
    BY <1>4, MatchCauseEffectFails
  <1>5. OnFailureRuns(matchCauseEffect(x, f, g), g) BY <1>4 DEF OnFailureRuns
  <1> QED BY <1>r, <1>3, <1>5
LEMMA MatchCauseEffectTakes == \A x, f, g : TakesValue(matchCauseEffect(x, f, g)) /\ TakesFailure(matchCauseEffect(x, f, g))
  BY MatchCauseEffectShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* matchCauseEffect(x, {onSuccess: f, onFailure: g}): x runs. If it succeeds with v, the effect
\* f(v) gives runs in its place, and if it fails with the cause c, the one g(c) gives.
MatchCauseEffectDoes(n, x, f, g) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenRuns(n, m, f, <<v>>)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => (\E d : EndsWith(k, m, FailCause(d)) /\ ThenRuns(n, m, g, <<d>>)) \/ SkipsHandler(n, m)
THEOREM MatchCauseEffectContract == ASSUME NEW n, NEW x, NEW f, NEW g, x # Yield, Begins(n, matchCauseEffect(x, f, g)) PROVE MatchCauseEffectDoes(n, x, f, g)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, matchCauseEffect(x, f, g)) BY <1>1, MatchCauseEffectFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenRuns(n, m, f, <<v>>)
      <3>1. OnSuccessRuns(matchCauseEffect(x, f, g), f) BY MatchCauseEffectFrame
      <3> QED BY <2>1, <2>2, <3>1, MatchCauseEffectTakes, SuccessRuns
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE (\E d : EndsWith(k, m, FailCause(d)) /\ ThenRuns(n, m, g, <<d>>)) \/ SkipsHandler(n, m)
      <3>1. OnFailureRuns(matchCauseEffect(x, f, g), g) BY MatchCauseEffectFrame
      <3> QED BY <2>1, <2>3, <3>1, MatchCauseEffectTakes, FailureRuns
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF MatchCauseEffectDoes, RunsFor
  <1> QED BY <1>1 DEF MatchCauseEffectDoes

LEMMA MatchCauseShape == \A x, o :
  /\ EffectOf(matchCause(x, o)) = x /\ Get(matchCause(x, o), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(matchCause(x, o), ContAKey) = Fn("effect/internal/effect#matchSuccess")
  /\ Get(matchCause(x, o), ContEKey) = Fn("effect/internal/effect#MatchCauseImpl.[contE]")
  /\ Get(matchCause(x, o), ContAllKey) = Undefined
  BY DEF matchCause, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA MatchCauseKeeps == \A x, o, x1, o1 : matchCause(x, o) = matchCause(x1, o1) => x1 = x /\ o1 = o
  <1>1. \A x, o : EffectOf(matchCause(x, o)) = x /\ Get(matchCause(x, o), "payload") = o
    BY DEF matchCause, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA MatchCauseSteps ==
  ASSUME NEW x, NEW o, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenSuccess(s, matchCause(x, o), v) =>
              SucceedsWithWhatGives(Get(o, "onSuccess"), <<v>>, t, e, st)
  <1>3. ASSUME GivenSuccess(s, matchCause(x, o), v) PROVE SucceedsWithWhatGives(Get(o, "onSuccess"), <<v>>, t, e, st)
    <2>1. PICK b, w : (MatchSuccess(s.top, s.view, b, w, e) \/ MatchCauseSuccess(s.top, s.view, b, w, e)) /\ t = Leaves(s, b, w)
      BY <1>3, MatchCauseShape, CallWorks, Does_effect_matchSuccess DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = matchCause(x, o) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. MatchCauseSuccess(s.top, s.view, b, w, e) BY <2>1, <2>2, Different DEF MatchSuccess, MatchCauseSuccess
    <2>4. SucceedsWithResult(Get(o, "onSuccess"), v, s.view, b, w, e) BY <2>2, <2>3, MatchCauseKeeps DEF MatchCauseSuccess
    <2> QED BY <2>1, <2>2, <2>4, ResultSucceeds
  <1> QED BY <1>3
LEMMA MatchCauseFails ==
  ASSUME NEW x, NEW o, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenFailure(s, matchCause(x, o), v) =>
              SucceedsWithWhatGives(Get(o, "onFailure"), <<v>>, t, e, st)
  <1>3. ASSUME GivenFailure(s, matchCause(x, o), v) PROVE SucceedsWithWhatGives(Get(o, "onFailure"), <<v>>, t, e, st)
    <2>1. PICK b, w : MatchCauseFailure(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, MatchCauseShape, CallWorks, Does_effect_MatchCauseImpl_contE DEF GivenFailure, Fn
    <2>2. Get(s.top, "self") = matchCause(x, o) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenFailure
    <2>3. MatchCauseFailure(s.top, s.view, b, w, e) BY <2>1
    <2>4. SucceedsWithResult(Get(o, "onFailure"), v, s.view, b, w, e) BY <2>2, <2>3, MatchCauseKeeps DEF MatchCauseFailure
    <2> QED BY <2>1, <2>2, <2>4, ResultSucceeds
  <1> QED BY <1>3
LEMMA MatchCauseFrame == ASSUME NEW x, NEW o, x # Yield PROVE RunsInside(matchCause(x, o), x) /\ OnSuccessGives(matchCause(x, o), Get(o, "onSuccess")) /\ OnFailureGives(matchCause(x, o), Get(o, "onFailure"))
  <1>r. RunsInside(matchCause(x, o), x) BY MatchCauseShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenSuccess(s, matchCause(x, o), v), Step(s, t, e)
        PROVE SucceedsWithWhatGives(Get(o, "onSuccess"), <<v>>, t, e, st)
    BY <1>2, MatchCauseSteps
  <1>3. OnSuccessGives(matchCause(x, o), Get(o, "onSuccess")) BY <1>2 DEF OnSuccessGives
  <1>4. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenFailure(s, matchCause(x, o), v), Step(s, t, e)
        PROVE SucceedsWithWhatGives(Get(o, "onFailure"), <<v>>, t, e, st)
    BY <1>4, MatchCauseFails
  <1>5. OnFailureGives(matchCause(x, o), Get(o, "onFailure")) BY <1>4 DEF OnFailureGives
  <1> QED BY <1>r, <1>3, <1>5
LEMMA MatchCauseTakes == \A x, o : TakesValue(matchCause(x, o)) /\ TakesFailure(matchCause(x, o))
  BY MatchCauseShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* matchCause(x, o): x runs. If it succeeds with v, the success is o.onSuccess(v), and if it
\* fails with the cause c, o.onFailure(c).
MatchCauseDoes(n, x, o) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenGives(n, m, Get(o, "onSuccess"), <<v>>)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => (\E d : EndsWith(k, m, FailCause(d)) /\ ThenGives(n, m, Get(o, "onFailure"), <<d>>)) \/ SkipsHandler(n, m)
THEOREM MatchCauseContract == ASSUME NEW n, NEW x, NEW o, x # Yield, Begins(n, matchCause(x, o)) PROVE MatchCauseDoes(n, x, o)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, matchCause(x, o)) BY <1>1, MatchCauseFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenGives(n, m, Get(o, "onSuccess"), <<v>>)
      <3>1. OnSuccessGives(matchCause(x, o), Get(o, "onSuccess")) BY MatchCauseFrame
      <3> QED BY <2>1, <2>2, <3>1, MatchCauseTakes, SuccessGives
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE (\E d : EndsWith(k, m, FailCause(d)) /\ ThenGives(n, m, Get(o, "onFailure"), <<d>>)) \/ SkipsHandler(n, m)
      <3>1. OnFailureGives(matchCause(x, o), Get(o, "onFailure")) BY MatchCauseFrame
      <3> QED BY <2>1, <2>3, <3>1, MatchCauseTakes, FailureGives
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF MatchCauseDoes, RunsFor
  <1> QED BY <1>1 DEF MatchCauseDoes

LEMMA MatchShape == \A x, o :
  /\ EffectOf(match(x, o)) = x /\ Get(match(x, o), EvaluateKey) = Fn("effect/internal/effect#evaluateCont")
  /\ Get(match(x, o), ContAKey) = Fn("effect/internal/effect#matchSuccess")
  /\ Get(match(x, o), ContEKey) = Fn("effect/internal/effect#MatchImpl.[contE]")
  /\ Get(match(x, o), ContAllKey) = Undefined
  BY DEF match, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA MatchKeeps == \A x, o, x1, o1 : match(x, o) = match(x1, o1) => x1 = x /\ o1 = o
  <1>1. \A x, o : EffectOf(match(x, o)) = x /\ Get(match(x, o), "payload") = o
    BY DEF match, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA MatchSteps ==
  ASSUME NEW x, NEW o, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenSuccess(s, match(x, o), v) =>
              SucceedsWithWhatGives(Get(o, "onSuccess"), <<v>>, t, e, st)
  <1>3. ASSUME GivenSuccess(s, match(x, o), v) PROVE SucceedsWithWhatGives(Get(o, "onSuccess"), <<v>>, t, e, st)
    <2>1. PICK b, w : (MatchSuccess(s.top, s.view, b, w, e) \/ MatchCauseSuccess(s.top, s.view, b, w, e)) /\ t = Leaves(s, b, w)
      BY <1>3, MatchShape, CallWorks, Does_effect_matchSuccess DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = match(x, o) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. MatchSuccess(s.top, s.view, b, w, e) BY <2>1, <2>2, Different DEF MatchSuccess, MatchCauseSuccess
    <2>4. SucceedsWithResult(Get(o, "onSuccess"), v, s.view, b, w, e) BY <2>2, <2>3, MatchKeeps DEF MatchSuccess
    <2> QED BY <2>1, <2>2, <2>4, ResultSucceeds
  <1> QED BY <1>3
LEMMA MatchFails ==
  ASSUME NEW x, NEW o, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenFailure(s, match(x, o), v) =>
              \/ /\ Get(Recoverable(v), TagKey) = "Success"
                 /\ SucceedsWithWhatGives(Get(o, "onFailure"), <<Get(Recoverable(v), "success")>>, t, e, st)
              \/ /\ Get(Recoverable(v), TagKey) = "Failure" /\ e = <<>>
                 /\ IsNext(t, FailCause(Get(Recoverable(v), "failure")), st)
  <1>3. ASSUME GivenFailure(s, match(x, o), v) PROVE 
      \/ /\ Get(Recoverable(v), TagKey) = "Success"
         /\ SucceedsWithWhatGives(Get(o, "onFailure"), <<Get(Recoverable(v), "success")>>, t, e, st)
      \/ /\ Get(Recoverable(v), TagKey) = "Failure" /\ e = <<>>
         /\ IsNext(t, FailCause(Get(Recoverable(v), "failure")), st)
    <2>1. PICK b, w : MatchFailure(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, MatchShape, CallWorks, Does_effect_MatchImpl_contE DEF GivenFailure, Fn
    <2>2. Get(s.top, "self") = match(x, o) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenFailure
    <2>3. MatchFailure(s.top, s.view, b, w, e) BY <2>1
    <2>4. \/ /\ Get(Recoverable(v), TagKey) = "Success"
             /\ SucceedsWithResult(Get(o, "onFailure"), Get(Recoverable(v), "success"), s.view, b, w, e)
          \/ /\ Get(Recoverable(v), TagKey) = "Failure" /\ w = s.view /\ e = <<>>
             /\ Hands(b, FailCause(Get(Recoverable(v), "failure")))
      BY <2>2, <2>3, MatchKeeps DEF MatchFailure, Quiet
    <2> QED BY <2>1, <2>2, <2>4, HandsAndRuns, ResultSucceeds, FailureIsEffect
  <1> QED BY <1>3
LEMMA MatchFrame == ASSUME NEW x, NEW o, x # Yield PROVE RunsInside(match(x, o), x) /\ OnSuccessGives(match(x, o), Get(o, "onSuccess")) /\ OnFailureMatches(match(x, o), Get(o, "onFailure"))
  <1>r. RunsInside(match(x, o), x) BY MatchShape, Inside1
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenSuccess(s, match(x, o), v), Step(s, t, e)
        PROVE SucceedsWithWhatGives(Get(o, "onSuccess"), <<v>>, t, e, st)
    BY <1>2, MatchSteps
  <1>3. OnSuccessGives(match(x, o), Get(o, "onSuccess")) BY <1>2 DEF OnSuccessGives
  <1>4. ASSUME NEW s, NEW t, NEW e, NEW st, NEW v, HasStack(s, st), GivenFailure(s, match(x, o), v), Step(s, t, e)
        PROVE MatchesWith(Get(o, "onFailure"), v, t, e, st)
    BY <1>4, MatchFails DEF MatchesWith
  <1>5. OnFailureMatches(match(x, o), Get(o, "onFailure")) BY <1>4 DEF OnFailureMatches
  <1> QED BY <1>r, <1>3, <1>5
LEMMA MatchTakes == \A x, o : TakesValue(match(x, o)) /\ TakesFailure(match(x, o))
  BY MatchShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* match(x, o): x runs. If it succeeds with v, the success is o.onSuccess(v). If it fails
\* with a typed failure, the success is o.onFailure of its error. Another failure is the
\* outcome, and o.onFailure is not called.
MatchDoes(n, x, o) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenGives(n, m, Get(o, "onSuccess"), <<v>>)
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => (\E d : EndsWith(k, m, FailCause(d)) /\ ThenMatches(n, m, Get(o, "onFailure"), d)) \/ SkipsHandler(n, m)
THEOREM MatchContract == ASSUME NEW n, NEW x, NEW o, x # Yield, Begins(n, match(x, o)) PROVE MatchDoes(n, x, o)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, match(x, o)) BY <1>1, MatchFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenGives(n, m, Get(o, "onSuccess"), <<v>>)
      <3>1. OnSuccessGives(match(x, o), Get(o, "onSuccess")) BY MatchFrame
      <3> QED BY <2>1, <2>2, <3>1, MatchTakes, SuccessGives
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE (\E d : EndsWith(k, m, FailCause(d)) /\ ThenMatches(n, m, Get(o, "onFailure"), d)) \/ SkipsHandler(n, m)
      <3>1. OnFailureMatches(match(x, o), Get(o, "onFailure")) BY MatchFrame
      <3> QED BY <2>1, <2>3, <3>1, MatchTakes, FailureMatches
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF MatchDoes, RunsFor
  <1> QED BY <1>1 DEF MatchDoes

LEMMA ExitOfShape == \A x :
  /\ EffectOf(exitOf(x)) = x /\ Get(exitOf(x), EvaluateKey) = Fn("effect/internal/effect#exitPrimitive.[evaluate]")
  /\ Get(exitOf(x), ContAKey) = Fn("effect/internal/effect#exitPrimitive.[contA]")
  /\ Get(exitOf(x), ContEKey) = Fn("effect/internal/effect#exitPrimitive.[contE]")
  /\ Get(exitOf(x), ContAllKey) = Undefined
  BY DEF exitOf, EffectOf, Get, ArgsKey, EvaluateKey, ContAKey, ContEKey, ContAllKey
LEMMA ExitOfKeeps == \A x, x1 : exitOf(x) = exitOf(x1) => x1 = x
  <1>1. \A x : EffectOf(exitOf(x)) = x
    BY DEF exitOf, EffectOf, Get, ArgsKey
  <1> QED BY <1>1
LEMMA ExitOfStarts ==
  ASSUME NEW x, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e), Evaluating(s, exitOf(x)), x # Yield
  PROVE  IsNext(t, x, st \o <<exitOf(x)>>)
  <1>1. PICK b, w : ExitRuns(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY ExitOfShape, CallWorks, Does_effect_exitPrimitive_evaluate DEF Evaluating, Get, Fn
  <1>2. PICK y : exitOf(x) = exitOf(y) /\ Hands(b, y) /\ Pushes(s.view, w, exitOf(y)) /\ e = <<>>
    BY <1>1 DEF ExitRuns, Evaluating, Get
  <1>3. y = x BY <1>2, ExitOfKeeps
  <1> QED BY <1>1, <1>2, <1>3, PushesAndRuns DEF Evaluating
LEMMA ExitOfSteps ==
  ASSUME NEW x, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenSuccess(s, exitOf(x), v) =>
              e = <<>> /\ Succeeds(t, succeed(v), st)
  <1>3. ASSUME GivenSuccess(s, exitOf(x), v) PROVE e = <<>> /\ Succeeds(t, succeed(v), st)
    <2>1. PICK b, w : ExitSuccess(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, ExitOfShape, CallWorks, Does_effect_exitPrimitive_contA DEF GivenSuccess, Fn
    <2>2. Get(s.top, "self") = exitOf(x) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenSuccess
    <2>3. ExitSuccess(s.top, s.view, b, w, e) BY <2>1
    <2>4. SucceedsWith(b, succeed(v)) /\ w = s.view /\ e = <<>> BY <2>2, <2>3 DEF ExitSuccess, Quiet
    <2> QED BY <2>1, <2>2, <2>4, SucceedsAndHands
  <1> QED BY <1>3
LEMMA ExitOfFails ==
  ASSUME NEW x, NEW v, NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Step(s, t, e)
  PROVE  GivenFailure(s, exitOf(x), v) =>
              e = <<>> /\ Succeeds(t, FailCause(v), st)
  <1>3. ASSUME GivenFailure(s, exitOf(x), v) PROVE e = <<>> /\ Succeeds(t, FailCause(v), st)
    <2>1. PICK b, w : ExitFailure(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
      BY <1>3, ExitOfShape, CallWorks, Does_effect_exitPrimitive_contE DEF GivenFailure, Fn
    <2>2. Get(s.top, "self") = exitOf(x) /\ Given(s.top) = v /\ LoopWaits(s.below) BY <1>3 DEF GivenFailure
    <2>3. ExitFailure(s.top, s.view, b, w, e) BY <2>1
    <2>4. SucceedsWith(b, FailCause(v)) /\ w = s.view /\ e = <<>> BY <2>2, <2>3 DEF ExitFailure, Quiet
    <2> QED BY <2>1, <2>2, <2>4, SucceedsAndHands
  <1> QED BY <1>3
LEMMA ExitOfFrame == ASSUME NEW x, x # Yield, NEW v PROVE RunsInside(exitOf(x), x) /\ OnSuccessIs(exitOf(x), v, succeed(v)) /\ OnFailureIs(exitOf(x), v, FailCause(v))
  <1>1. \A s, t, e, st : HasStack(s, st) /\ Evaluating(s, exitOf(x)) /\ Step(s, t, e) => IsNext(t, x, st \o <<exitOf(x)>>)
    <2>1. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), Evaluating(s, exitOf(x)), Step(s, t, e) PROVE IsNext(t, x, st \o <<exitOf(x)>>)
      BY <2>1, ExitOfStarts
    <2> QED BY <2>1
  <1>r. RunsInside(exitOf(x), x) BY <1>1 DEF RunsInside
  <1>2. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), GivenSuccess(s, exitOf(x), v), Step(s, t, e)
        PROVE e = <<>> /\ Succeeds(t, succeed(v), st)
    BY <1>2, ExitOfSteps
  <1>3. OnSuccessIs(exitOf(x), v, succeed(v)) BY <1>2 DEF OnSuccessIs
  <1>4. ASSUME NEW s, NEW t, NEW e, NEW st, HasStack(s, st), GivenFailure(s, exitOf(x), v), Step(s, t, e)
        PROVE e = <<>> /\ Succeeds(t, FailCause(v), st)
    BY <1>4, ExitOfFails
  <1>5. OnFailureIs(exitOf(x), v, FailCause(v)) BY <1>4 DEF OnFailureIs
  <1> QED BY <1>r, <1>3, <1>5
LEMMA ExitOfTakes == \A x : TakesValue(exitOf(x)) /\ TakesFailure(exitOf(x))
  BY ExitOfShape, NamesAreValues, NoFields DEF TakesValue, IgnoresValue, TakesFailure, IgnoresFailure, Fn, Get
\* exit(x): x runs, and the success is how it ended: its success, or its failure.
ExitOfDoes(n, x) ==
  \/ CutShort(n)
  \/ \E k :
       /\ RunsFor(n, k, x)
       /\ \A m, v : EndsWith(k, m, succeed(v)) => ThenIs(n, succeed(v))
       /\ \A m, c : EndsWith(k, m, FailCause(c)) => (\E d : EndsWith(k, m, FailCause(d)) /\ ThenIs(n, FailCause(d))) \/ SkipsHandler(n, m)
THEOREM ExitOfContract == ASSUME NEW n, NEW x, x # Yield, Begins(n, exitOf(x)) PROVE ExitOfDoes(n, x)
  <1>1. CASE ~CutShort(n)
    <2>1. PICK k : Begins(k, x) /\ Inside(n, k, exitOf(x)) BY <1>1, ExitOfFrame, FrameStarts
    <2>2. ASSUME NEW m, NEW v, EndsWith(k, m, succeed(v)) PROVE ThenIs(n, succeed(v))
      <3>1. OnSuccessIs(exitOf(x), v, succeed(v)) BY ExitOfFrame
      <3> QED BY <2>1, <2>2, <3>1, ExitOfTakes, SuccessIs
    <2>3. ASSUME NEW m, NEW c, EndsWith(k, m, FailCause(c)) PROVE (\E d : EndsWith(k, m, FailCause(d)) /\ ThenIs(n, FailCause(d))) \/ SkipsHandler(n, m)
      <3>1. \A v : OnFailureIs(exitOf(x), v, FailCause(v)) BY ExitOfFrame
      <3> QED BY <2>1, <2>3, <3>1, ExitOfTakes, FailureIs
    <2> QED BY <2>1, <2>2, <2>3, InsidePart DEF ExitOfDoes, RunsFor
  <1> QED BY <1>1 DEF ExitOfDoes
====
