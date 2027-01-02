---- MODULE LoopTurns ----
\* What a turn of the run loop does, as its contract says it, and what its code can see.
\*
\* h, g and the like are the objects before and after. c is the effect that runs next, r is true while a fiber
\* that gave up its turn is resumed, and y is true once this run of the loop has given up its turn.
EXTENDS Throws, RunLoopCode

\* Calling f goes on and gives x, or throws.
Runs(M, s, h, f, this, args, o, g, x) == (o = GoOn /\ Acts(M, s, h, f, this, args, g, x)) \/ \E e : o = Throwing(e) /\ Fails(M, s, h, f, this, args, g, e)
Else(o, x, c) == IF o = GoOn THEN x ELSE c
\* A fiber that is to be interrupted fails with the cause of that, instead of running c.
Wakes(M, s, Q, h, c, o, g, c1) ==
  \E d : /\ Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), d)
         /\ \/ IsFalse(d) /\ o = GoOn /\ g = h /\ c1 = c
            \/ IsTrue(d) /\ \E h1, cause, x : /\ Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1) /\ Sees(M, s, h1, Q.fiber, Str(Name__interruptedCause), cause)
                                              /\ Runs(M, s, h1, Q.failCause, Undefined, <<cause>>, o, g, x) /\ c1 = Else(o, x, c)
\* The operation is counted.
Counts(M, s, Q, h, g) == \E i \in Nat : IsWhole(i) /\ IsWhole(i + 1) /\ Sees(M, s, h, Q.fiber, Str(Name_currentOpCount), IntV(i)) /\ Puts(M, s, h, Q.fiber, Str(Name_currentOpCount), IntV(i + 1), g)
\* The scheduler says whether the fiber should give up its turn. It is not asked when the fiber was just resumed, has given up its turn, or may not.
Asks(M, s, Q, h, r, y, cache, o, g, b) ==
  \/ /\ o = GoOn /\ g = h /\ b = FALSE
     /\ IsTrue(r) \/ (IsFalse(r) /\ IsTrue(y)) \/ (IsFalse(r) /\ IsFalse(y) /\ \E p : Sees(M, s, h, cache, Str(Name_preventYield), p) /\ IsTrue(p))
  \/ /\ IsFalse(r) /\ IsFalse(y)
     /\ \E p, scheduler, f, x : /\ Sees(M, s, h, cache, Str(Name_preventYield), p) /\ IsFalse(p) /\ Sees(M, s, h, cache, Str(Name_scheduler), scheduler) /\ Sees(M, s, h, scheduler, Str(Name_shouldYield), f)
                                /\ Runs(M, s, h, f, scheduler, <<Q.fiber>>, o, g, x) /\ (o = GoOn => b \in BOOLEAN /\ ToBooleanValue(x) = b)
\* c runs: its function evaluate is called with the fiber, by the tracer if there is one.
Evaluates(M, s, Q, h, c, cache, o, g, x) ==
  \E tracer : /\ Sees(M, s, h, cache, Str(Name_tracerContext), tracer)
              /\ \/ IsTrue(tracer) /\ Runs(M, s, h, tracer, cache, <<c, Q.fiber>>, o, g, x)
                 \/ IsFalse(tracer) /\ \E f : Sees(M, s, h, c, Q.evaluate, f) /\ Runs(M, s, h, f, c, <<Q.fiber>>, o, g, x)
\* The fiber gives up its turn, or c runs.
Picks(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2) ==
  \/ \E e, b : o = Throwing(e) /\ Asks(M, s, Q, h, r, y, cache, o, g, b) /\ c2 = c /\ r2 = r /\ y2 = y
  \/ \E h1, f, x : Asks(M, s, Q, h, r, y, cache, GoOn, h1, TRUE) /\ Sees(M, s, h1, Q.fiber, Str(Name_yieldNow), f) /\ Runs(M, s, h1, f, Q.fiber, <<c, IntV(0), Bool(TRUE)>>, o, g, x) /\ c2 = Else(o, x, c) /\ r2 = r /\ y2 = Bool(TRUE)
  \/ \E h1, x : Asks(M, s, Q, h, r, y, cache, GoOn, h1, FALSE) /\ Evaluates(M, s, Q, h1, c, cache, o, g, x) /\ c2 = Else(o, x, c) /\ r2 = Bool(FALSE) /\ y2 = y
\* What it gave runs next. But when that is Yield, the loop ends: with the exit the fiber has yielded, or else with Yield,
\* unless the fiber is to be interrupted. Then it is told not to wait, and goes on.
Settles(M, s, Q, h, c, o, g) ==
  \/ c # Q.yield /\ o = GoOn /\ g = h
  \/ /\ c = Q.yield
     /\ \E q : /\ Sees(M, s, h, Q.fiber, Str(Name__yielded), q)
               /\ \/ /\ Tells(M, s, h, q, Q.exitType, TRUE) /\ o = Returning(q)
                     /\ \E h1 : Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1) /\ Puts(M, s, h1, Q.fiber, Str(Name__yielded), Undefined, g)
                  \/ /\ Tells(M, s, h, q, Q.exitType, FALSE)
                     /\ \E d : /\ Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), d)
                               /\ \/ IsFalse(d) /\ o = Returning(Q.yield) /\ g = h
                                  \/ IsTrue(d) /\ \E h1, x, p : Puts(M, s, h, Q.fiber, Str(Name__yielded), Undefined, h1) /\ Runs(M, s, h1, q, Undefined, <<>>, p, g, x) /\ o = Else(p, Again, p)
\* After a throw of e the effect that dies with e runs next. When c is no effect, the loop ends with one that says so.
NotValid(w) == <<70, 105, 98, 101, 114, 46, 114, 117, 110, 76, 111, 111, 112, 58, 32, 78, 111, 116, 32, 97, 32, 118, 97, 108, 105, 100, 32, 101, 102, 102, 101, 99, 116, 58, 32>> \o w \o <<>>
Recovers(M, s, Q, h, c, e, o, g, c2) ==
  \E h1, b : /\ Acts(M, s, h, Q.hasProperty, Undefined, <<c, Q.evaluate>>, h1, b)
             /\ \/ IsTrue(b) /\ o = GoOn /\ Acts(M, s, h1, Q.exitDie, Undefined, <<e>>, g, c2)
                \/ /\ IsFalse(b) /\ c2 = c
                   /\ \E stack, h2, string, h3, w, x : /\ Sees(M, s, h1, Q.fiber, Str(Name__stack), stack) /\ Puts(M, s, h1, stack, Str(Name_length), IntV(0), h2) /\ Owns(M, s, h2, Q.global, Str(Name_String), string)
                                                       /\ Acts(M, s, h2, string, Undefined, <<c>>, h3, Str(w)) /\ Acts(M, s, h3, Q.exitDie, Undefined, <<Str(NotValid(w))>>, g, x) /\ o = Returning(x)
\* What the turn picks throws, or gives what the turn ends with.
Proceeds(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2) ==
  \/ \E e : o = Throwing(e) /\ Picks(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2)
  \/ \E h1 : Picks(M, s, Q, h, c, r, y, cache, GoOn, h1, c2, r2, y2) /\ Settles(M, s, Q, h1, c2, o, g)
Tries(M, s, Q, h, c, r, y, o, g, c2, r2, y2) ==
  \/ \E e : o = Throwing(e) /\ Wakes(M, s, Q, h, c, o, g, c2) /\ r2 = r /\ y2 = y
  \/ \E h1, c1, h2, cache : /\ Wakes(M, s, Q, h, c, GoOn, h1, c1) /\ Counts(M, s, Q, h1, h2) /\ Sees(M, s, h2, Q.fiber, Str(Name_cache), cache)
                            /\ Proceeds(M, s, Q, h2, c1, r, y, cache, o, g, c2, r2, y2)
\* A turn goes on with the next, or returns.
TakesTurn(M, s, Q, h, c, r, y, o, g, c2, r2, y2) ==
  \/ o.by # "throw" /\ Tries(M, s, Q, h, c, r, y, o, g, c2, r2, y2)
  \/ \E e, h1, c1 : Tries(M, s, Q, h, c, r, y, Throwing(e), h1, c1, r2, y2) /\ Recovers(M, s, Q, h1, c1, e, o, g, c2)

\* What the code of the loop finds: the fiber as this, names of the module, and its own variables, which are in the environment d.
Names == {Name_failCause, Name_Yield, Name_ExitTypeId, Name_evaluate, Name_hasProperty, Name_exitDie, Name_undefined, Name_String, Name_globalThis, Name_currentFiberTypeId, Name_prevFiber, Name_prevRunning, Name_current, Name_resuming, Name_yielding}
Kit(M, Q, t, e) ==
  /\ This(t, e, Q.fiber) /\ Var(M, t, e, Name_failCause, Q.failCause) /\ Var(M, t, e, Name_Yield, Q.yield) /\ Var(M, t, e, Name_ExitTypeId, Q.exitType) /\ Var(M, t, e, Name_evaluate, Q.evaluate)
  /\ Var(M, t, e, Name_hasProperty, Q.hasProperty) /\ Var(M, t, e, Name_exitDie, Q.exitDie) /\ Var(M, t, e, Name_undefined, Undefined) /\ Reaches(t, e, Name_String, Q.global)
  /\ Reaches(t, e, Name_globalThis, Q.global) /\ Var(M, t, e, Name_currentFiberTypeId, Q.key)
Constants(M, Q, t, e) == Kit(M, Q, t, e) /\ Var(M, t, e, Name_prevFiber, Q.before) /\ Var(M, t, e, Name_prevRunning, Q.running)
Lives(M, t, e, d) == Let(M, t, e, Name_current, d) /\ Let(M, t, e, Name_resuming, d) /\ Let(M, t, e, Name_yielding, d)
Holding(M, t, e, c, r, y) == Var(M, t, e, Name_current, c) /\ Var(M, t, e, Name_resuming, r) /\ Var(M, t, e, Name_yielding, y)
Sight(M, Q, d, t, e, c, r, y) == Constants(M, Q, t, e) /\ Lives(M, t, e, d) /\ Holding(M, t, e, c, r, y)
\* The same from all the environments of D, where the code is now and where it goes back to.
Knows(M, s, Q, d, D, h, t, c, r, y) == At(M, s, h, t) /\ \A e \in D : Sight(M, Q, d, t, e, c, r, y)
LEMMA NamesDiffer == /\ Name_current # Name_resuming /\ Name_current # Name_yielding /\ Name_resuming # Name_yielding
                     /\ (\A x \in Names : x \notin {Name_cache} /\ x \notin {Name_yielded} /\ x \notin {Name_error} /\ x \notin {} /\ x \notin {} \cup {})
                     /\ (\A x \in Names \ {Name_current, Name_resuming, Name_yielding} : x # Name_current /\ x # Name_resuming /\ x # Name_yielding) BY RunLoop_Names DEF Names
LEMMA KitShown == ASSUME NEW M, NEW Q, NEW t, NEW e, NEW u, NEW a, NEW X, Kit(M, Q, t, e), Shows(M, t, e, u, a, X), \A x \in Names : x \notin X PROVE Kit(M, Q, u, a) BY DEF Kit, Shows, Carries, Names
LEMMA SightShown == ASSUME NEW M, NEW Q, NEW d, NEW t, NEW e, NEW c, NEW r, NEW y, NEW u, NEW a, NEW X, Sight(M, Q, d, t, e, c, r, y), Shows(M, t, e, u, a, X), \A x \in Names : x \notin X
                    PROVE  Sight(M, Q, d, u, a, c, r, y)
  <1>1. Constants(M, Q, u, a) BY KitShown DEF Sight, Constants, Shows, Carries, Names
  <1>2. Lives(M, u, a, d) BY DEF Sight, Lives, Shows, Names
  <1>3. Holding(M, u, a, c, r, y) BY DEF Sight, Holding, Shows, Carries, Names
  <1> QED BY <1>1, <1>2, <1>3 DEF Sight
\* All environments show what they did, but for the names X, and these are none the loop uses.
AllShow(M, t, u, X) == \A e : Shows(M, t, e, u, e, X)
Apart(X) == \A x \in Names : x \notin X
LEMMA KnowsShown == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW h, NEW t, NEW c, NEW r, NEW y, NEW g, NEW u, NEW X, Knows(M, s, Q, d, D, h, t, c, r, y), At(M, s, g, u), AllShow(M, t, u, X), Apart(X)
                    PROVE  Knows(M, s, Q, d, D, g, u, c, r, y)
  BY SightShown DEF Knows, AllShow, Apart
LEMMA KnowsLater == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW h, NEW t, NEW c, NEW r, NEW y, NEW u, IsState(s), Knows(M, s, Q, d, D, h, t, c, r, y), Later(M, t, u) PROVE Knows(M, s, Q, d, D, u.objs, u, c, r, y)
  <1>1. IsState(t) /\ At(M, s, u.objs, u) BY AtStays DEF Knows, At
  <1>2. AllShow(M, t, u, {}) /\ Apart({}) BY <1>1, LaterShows DEF AllShow, Apart
  <1> QED BY <1>1, <1>2, KnowsShown
\* The constant cache is declared later in the turn, and until then nothing touches it.
Pends(M, t, u) == \A e, k : Local(M, e) /\ Waits(t, e, Name_cache, k) => Waits(u, e, Name_cache, k)
LEMMA PendsLater == \A M, t, u : IsState(t) /\ Later(M, t, u) => Pends(M, t, u)
  <1> SUFFICES ASSUME NEW M, NEW t, NEW u, IsState(t), Later(M, t, u), NEW e, NEW k, Local(M, e), Waits(t, e, Name_cache, k) PROVE Waits(u, e, Name_cache, k) BY DEF Pends
  <1>1. IsEnv(t, e) BY DEF Waits
  <1> QED BY <1>1, LocalStays
LEMMA PendsThen == \A M, t, u, w : Pends(M, t, u) /\ Pends(M, u, w) => Pends(M, t, w) BY DEF Pends
\* In a block inside, there is one environment more.
LEMMA KnowsInside == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW h, NEW t, NEW c, NEW r, NEW y, NEW g, NEW u, NEW X, NEW Y, NEW e \in D, NEW a, Knows(M, s, Q, d, D, h, t, c, r, y), At(M, s, g, u),
                             AllShow(M, t, u, X), Shows(M, t, e, u, a, Y), Apart(X), Apart(Y)
                     PROVE  Knows(M, s, Q, d, D \cup {a}, g, u, c, r, y)
  <1>1. Knows(M, s, Q, d, D, g, u, c, r, y) BY KnowsShown
  <1>2. Sight(M, Q, d, u, a, c, r, y) BY SightShown DEF Knows, Apart
  <1> QED BY <1>1, <1>2 DEF Knows
LEMMA KnowsLess == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW a, NEW h, NEW t, NEW c, NEW r, NEW y, Knows(M, s, Q, d, D \cup {a}, h, t, c, r, y) PROVE Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Knows
\* An assignment changes one of the three variables.
Assigns(M, d, t, w, x, v) == (\A e : Shows(M, t, e, w, e, {x})) /\ (\A a : Let(M, t, a, x, d) => Var(M, w, a, x, v)) /\ \A a, c : Let(M, t, a, x, c) => Let(M, w, a, x, c)
LEMMA KnowsAssigned ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW h, NEW t, NEW c, NEW r, NEW y, NEW g, NEW w, NEW x \in {Name_current, Name_resuming, Name_yielding}, NEW v, Knows(M, s, Q, d, D, h, t, c, r, y), At(M, s, g, w), Assigns(M, d, t, w, x, v)
  PROVE  Knows(M, s, Q, d, D, g, w, IF x = Name_current THEN v ELSE c, IF x = Name_resuming THEN v ELSE r, IF x = Name_yielding THEN v ELSE y)
  <1>1. ASSUME NEW e \in D PROVE Sight(M, Q, d, w, e, IF x = Name_current THEN v ELSE c, IF x = Name_resuming THEN v ELSE r, IF x = Name_yielding THEN v ELSE y)
    <2>1. Constants(M, Q, t, e) /\ Lives(M, t, e, d) /\ Holding(M, t, e, c, r, y) /\ Shows(M, t, e, w, e, {x}) BY DEF Knows, Sight, Assigns
    <2>2. Constants(M, Q, w, e)
      <3>1. /\ Name_failCause # x /\ Name_Yield # x /\ Name_ExitTypeId # x /\ Name_evaluate # x /\ Name_hasProperty # x /\ Name_exitDie # x /\ Name_undefined # x /\ Name_String # x
           /\ Name_globalThis # x /\ Name_currentFiberTypeId # x /\ Name_prevFiber # x /\ Name_prevRunning # x
        BY RunLoop_Names
      <3>2. (\A v2 : This(t, e, v2) => This(w, e, v2)) /\ (\A z, q : z # x /\ Var(M, t, e, z, q) => Var(M, w, e, z, q)) /\ (\A z, o : z # x /\ Reaches(t, e, z, o) => Reaches(w, e, z, o)) BY <2>1 DEF Shows, Carries
      <3> QED BY <2>1, <3>1, <3>2 DEF Constants, Kit
    <2>3. \A z \in {Name_current, Name_resuming, Name_yielding} : Let(M, t, e, z, d) => Let(M, w, e, z, d) BY <2>1 DEF Shows, Assigns
    <2>4. Lives(M, w, e, d) BY <2>1, <2>3 DEF Lives
    <2>5. \A z, q : z # x /\ Var(M, t, e, z, q) => Var(M, w, e, z, q) BY <2>1 DEF Shows, Carries
    <2>6. Var(M, w, e, x, v) BY <2>1 DEF Lives, Assigns
    <2>7. Holding(M, w, e, IF x = Name_current THEN v ELSE c, IF x = Name_resuming THEN v ELSE r, IF x = Name_yielding THEN v ELSE y) BY <2>1, <2>5, <2>6, NamesDiffer DEF Holding
    <2> QED BY <2>2, <2>4, <2>7 DEF Sight
  <1> QED BY <1>1 DEF Knows
====
