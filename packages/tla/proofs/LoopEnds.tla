---- MODULE LoopEnds ----
\* A whole turn of the run loop, and all of them.
EXTENDS LoopCatches

LEMMA BlockIs == /\ RunLoop_body_10_Block_1_Statement_1_Block.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_from_2 /\ RunLoop_body_10_Block_1_Statement_1_Block_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_from_3
                 /\ RunLoop_body_10_Block_1_Statement_1_Block_from_3 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_from_3) = RunLoop_body_10_Block_1_Statement_1_Block_3 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_from_3) = RunLoop_body_10_Block_1_Statement_1_Block_from_4 /\ RunLoop_body_10_Block_1_Statement_1_Block_from_4 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_from_4) = RunLoop_body_10_Block_1_Statement_1_Block_4 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_from_4) = RunLoop_body_10_Block_1_Statement_1_Block_from_5
                 /\ RunLoop_body_10_Block_1_Statement_1_Block_from_5 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_from_5) = RunLoop_body_10_Block_1_Statement_1_Block_5 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_from_5) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_from_1, {Name_cache}, {})
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_1_Block_from_1, {Name_cache}, {}) BY RunLoop_Known
  <1> QED BY <1>1, RunLoop_Syntax
\* What the names stand for, as far as the loop needs it.
IsKit(Q) == Q.yield.type # "number" /\ IsPropertyKey(Q.exitType) /\ IsPropertyKey(Q.evaluate)
THEOREM TriesLeave ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW o, NEW g, NEW c2, NEW r2, NEW y2, Running(M, s, Q, d, D, ctx, h, t, c, r, y), IsKit(Q), Tries(M, s, Q, h, c, r, y, o, g, c2, r2, y2)
  PROVE  \E u : BlockLeaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. Apart({Name_cache}) BY NamesDiffer DEF Apart
  <1>3. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Waits(b, a.lex, Name_cache, TRUE)
                    /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, p) => BlockLeaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block, u, p) BY <1>1, <1>2, BlockIs, ConstBlock
  <1> DEFINE A == D \cup {a.lex}
  <1> HIDE DEF A
  <1>4. Place(M, s, d, A, a) /\ Running(M, s, Q, d, A, a, h, b, c, r, y) BY <1>1, <1>3 DEF A, Running
  <1>5. \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2)
    <2>1. ASSUME NEW e, o = Throwing(e), Wakes(M, s, Q, h, c, o, g, c2), r2 = r, y2 = y PROVE \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2)
      <3>1. PICK u : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r, y) BY <1>4, <2>1, WakeLeaves
      <3> QED BY <2>1, <3>1, WaysDiffer, BlockIs, FirstLeaves
    <2>2. ASSUME NEW h1, NEW c1, NEW h2, NEW cache, Wakes(M, s, Q, h, c, GoOn, h1, c1), Counts(M, s, Q, h1, h2), Sees(M, s, h2, Q.fiber, Str(Name_cache), cache)
          PROVE  \E b3 : /\ Running(M, s, Q, d, A, a, h2, b3, c1, r, y) /\ Var(M, b3, a.lex, Name_cache, cache) /\ \A u, p : AllLeave(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_from_4, u, p) => AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, p)
      <3>1. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_1, b1, GoOn) /\ Knows(M, s, Q, d, A, h1, b1, c1, r, y) /\ Pends(M, b, b1) BY <1>4, <2>2, WakeLeaves
      <3>2. Running(M, s, Q, d, A, a, h1, b1, c1, r, y) BY <1>1, <1>4, <3>1 DEF Running
      <3>3. PICK b2 : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_2, b2, GoOn) /\ Knows(M, s, Q, d, A, h2, b2, c1, r, y) /\ Pends(M, b1, b2) BY <2>2, <3>2, CountLeaves
      <3>4. Running(M, s, Q, d, A, a, h2, b2, c1, r, y) BY <1>1, <1>4, <3>3 DEF Running
      <3>5. Waits(b2, a.lex, Name_cache, TRUE) BY <1>3, <1>4, <3>1, <3>3 DEF Pends, Place, OfCode
      <3>6. PICK b3 : Leaves(b2, a, RunLoop_body_10_Block_1_Statement_1_Block_3, b3, GoOn) /\ Knows(M, s, Q, d, A, h2, b3, c1, r, y) /\ Var(M, b3, a.lex, Name_cache, cache) BY <2>2, <3>4, <3>5, CacheLeaves
      <3>7. ASSUME NEW u, NEW p, AllLeave(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_from_4, u, p) PROVE AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, p)
        <4>1. AllLeave(b2, a, RunLoop_body_10_Block_1_Statement_1_Block_from_3, u, p) BY <3>6, <3>7, BlockIs, RestLeave
        <4>2. AllLeave(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_from_2, u, p) BY <3>3, <4>1, BlockIs, RestLeave
        <4> QED BY <3>1, <4>2, BlockIs, RestLeave
      <3>8. Running(M, s, Q, d, A, a, h2, b3, c1, r, y) BY <1>1, <1>4, <3>6 DEF Running
      <3> QED BY <3>6, <3>7, <3>8
    <2>3. ASSUME NEW h1, NEW c1, NEW h2, NEW cache, NEW e, Wakes(M, s, Q, h, c, GoOn, h1, c1), Counts(M, s, Q, h1, h2), Sees(M, s, h2, Q.fiber, Str(Name_cache), cache), o = Throwing(e), Picks(M, s, Q, h2, c1, r, y, cache, o, g, c2, r2, y2)
          PROVE  \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2)
      <3>1. PICK b3 : /\ Running(M, s, Q, d, A, a, h2, b3, c1, r, y) /\ Var(M, b3, a.lex, Name_cache, cache) /\ \A u, p : AllLeave(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_from_4, u, p) => AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, p) BY <2>2, <2>3
      <3>2. PICK u : Leaves(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2) BY <2>3, <3>1, PickLeaves DEF IsKit
      <3>3. AllLeave(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_from_4, u, o) BY <2>3, <3>2, WaysDiffer, BlockIs, FirstLeaves
      <3> QED BY <3>1, <3>2, <3>3
    <2>4. ASSUME NEW h1, NEW c1, NEW h2, NEW cache, NEW h3, Wakes(M, s, Q, h, c, GoOn, h1, c1), Counts(M, s, Q, h1, h2), Sees(M, s, h2, Q.fiber, Str(Name_cache), cache), Picks(M, s, Q, h2, c1, r, y, cache, GoOn, h3, c2, r2, y2), Settles(M, s, Q, h3, c2, o, g)
          PROVE  \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2)
      <3>1. PICK b3 : /\ Running(M, s, Q, d, A, a, h2, b3, c1, r, y) /\ Var(M, b3, a.lex, Name_cache, cache) /\ \A u, p : AllLeave(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_from_4, u, p) => AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, p) BY <2>2, <2>4
      <3>2. PICK b4 : Leaves(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_4, b4, GoOn) /\ Knows(M, s, Q, d, A, h3, b4, c2, r2, y2) BY <2>4, <3>1, PickLeaves DEF IsKit
      <3>3. Running(M, s, Q, d, A, a, h3, b4, c2, r2, y2) BY <1>1, <1>4, <3>2 DEF Running
      <3>4. PICK u : Leaves(b4, a, RunLoop_body_10_Block_1_Statement_1_Block_5, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2) BY <2>4, <3>3, SettleLeaves DEF IsKit
      <3>5. AllLeave(b3, a, RunLoop_body_10_Block_1_Statement_1_Block_from_4, u, o)
        <4>1. AllLeave(b4, a, RunLoop_body_10_Block_1_Statement_1_Block_from_5, u, o) BY <3>4, BlockIs, LastLeaves
        <4> QED BY <3>2, <4>1, BlockIs, RestLeave
      <3> QED BY <3>1, <3>4, <3>5
    <2>5. ASSUME NEW h1, NEW c1, NEW h2, NEW cache, Wakes(M, s, Q, h, c, GoOn, h1, c1), Counts(M, s, Q, h1, h2), Sees(M, s, h2, Q.fiber, Str(Name_cache), cache), Proceeds(M, s, Q, h2, c1, r, y, cache, o, g, c2, r2, y2)
          PROVE  \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2) BY <2>3, <2>4, <2>5 DEF Proceeds
    <2> QED BY <2>1, <2>5 DEF Tries
  <1>6. PICK u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_from_1, u, o) /\ Knows(M, s, Q, d, A, g, u, c2, r2, y2) BY <1>5
  <1>7. Knows(M, s, Q, d, D, g, u, c2, r2, y2) BY <1>6, KnowsLess DEF A
  <1> QED BY <1>3, <1>6, <1>7
THEOREM TurnLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW o, NEW g, NEW c2, NEW r2, NEW y2, Running(M, s, Q, d, D, ctx, h, t, c, r, y), IsKit(Q), TakesTurn(M, s, Q, h, c, r, y, o, g, c2, r2, y2)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
  <1>1. CASE o.by # "throw" /\ Tries(M, s, Q, h, c, r, y, o, g, c2, r2, y2)
    <2>1. PICK u : BlockLeaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2) BY <1>1, TriesLeave
    <2> QED BY <1>1, <2>1, CatchIs, TryPasses
  <1>2. ASSUME NEW e, NEW h1, NEW c1, Tries(M, s, Q, h, c, r, y, Throwing(e), h1, c1, r2, y2), Recovers(M, s, Q, h1, c1, e, o, g, c2) PROVE \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
    <2>1. PICK v : BlockLeaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block, v, Throwing(e)) /\ Knows(M, s, Q, d, D, h1, v, c1, r2, y2) BY <1>2, TriesLeave
    <2>2. IsValue(e)
      <3>1. PICK z : z = EvaluateBlock(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block.StatementList) /\ Comes(z, v, Throwing(e)) BY <2>1 DEF BlockLeaves
      <3>2. PICK e2 : Throwing(e) = Throwing(e2) /\ IsValue(e2) BY <3>1, WaysDiffer DEF Comes
      <3> QED BY <3>2 DEF Throwing
    <2>3. Running(M, s, Q, d, D, ctx, h1, v, c1, r2, y2) /\ IsState(v)
      <3>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) BY DEF Running
      <3> QED BY <2>1, <3>1, SeenIn DEF Running
    <2>4. PICK u : Caught(v, ctx, RunLoop_body_10_Block_1_Statement_1.Catch, e, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2) BY <1>2, <2>2, <2>3, RecoverLeaves
    <2> QED BY <2>1, <2>3, <2>4, CatchIs, TryCatches
  <1> QED BY <1>1, <1>2 DEF TakesTurn
====
