---- MODULE LoopTurning ----
\* The turns of the run loop, one after another.
EXTENDS LoopEnds

\* From the objects h, with c to run, the loop takes some turns. The last returns x and leaves the objects g.
RunsTo(M, s, Q, h, c, r, y, g, x) ==
  IsValue(x) /\ \E n \in Nat : \E H, C, R, Y : /\ H[0] = h /\ C[0] = c /\ R[0] = r /\ Y[0] = y
                                 /\ (\A i \in 0..(n - 1) : \E o \in {GoOn, Again} : TakesTurn(M, s, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]))
                                 /\ \E c2, r2, y2 : TakesTurn(M, s, Q, H[n], C[n], R[n], Y[n], Returning(x), g, c2, r2, y2)

\* What is said for the objects in s holds for those in t too, which code of s has reached.
Reached(M, s, t) ==
  /\ (\A h, o, k, x : Sees(M, s, h, o, k, x) => Sees(M, t, h, o, k, x)) /\ (\A h, o, k, x, g : Puts(M, s, h, o, k, x, g) => Puts(M, t, h, o, k, x, g))
  /\ (\A h, f, this, args, g, x : Acts(M, s, h, f, this, args, g, x) => Acts(M, t, h, f, this, args, g, x)) /\ (\A h, f, this, args, o, g, x : Runs(M, s, h, f, this, args, o, g, x) => Runs(M, t, h, f, this, args, o, g, x))
  /\ (\A h, o, k, b : Tells(M, s, h, o, k, b) => Tells(M, t, h, o, k, b)) /\ (\A h, o, k, x : Owns(M, s, h, o, k, x) => Owns(M, t, h, o, k, x))
LEMMA ReachedAt == ASSUME NEW M, NEW s, NEW l, NEW t, IsState(s), At(M, s, l, t) PROVE Reached(M, s, t)
  <1>1. (\A h, o, k, x : Sees(M, s, h, o, k, x) => Sees(M, t, h, o, k, x)) /\ (\A h, o, k, x, g : Puts(M, s, h, o, k, x, g) => Puts(M, t, h, o, k, x, g)) /\ (\A h, f, this, args, g, x : Acts(M, s, h, f, this, args, g, x) => Acts(M, t, h, f, this, args, g, x)) BY Deeper
  <1>2. (\A h, f, this, args, g, e : Fails(M, s, h, f, this, args, g, e) => Fails(M, t, h, f, this, args, g, e)) /\ (\A h, o, k, b : Tells(M, s, h, o, k, b) => Tells(M, t, h, o, k, b)) /\ (\A h, o, k, x : Owns(M, s, h, o, k, x) => Owns(M, t, h, o, k, x)) BY DeeperToo
  <1>3. \A h, f, this, args, o, g, x : Runs(M, s, h, f, this, args, o, g, x) => Runs(M, t, h, f, this, args, o, g, x) BY <1>1, <1>2 DEF Runs
  <1> QED BY <1>1, <1>2, <1>3 DEF Reached
LEMMA WakesToo == \A M, s, t, Q, h, c, o, g, c1 : Reached(M, s, t) /\ Wakes(M, s, Q, h, c, o, g, c1) => Wakes(M, t, Q, h, c, o, g, c1) BY DEF Reached, Wakes
LEMMA CountsToo == \A M, s, t, Q, h, g : Reached(M, s, t) /\ Counts(M, s, Q, h, g) => Counts(M, t, Q, h, g) BY DEF Reached, Counts
LEMMA AsksToo == \A M, s, t, Q, h, r, y, cache, o, g, b : Reached(M, s, t) /\ Asks(M, s, Q, h, r, y, cache, o, g, b) => Asks(M, t, Q, h, r, y, cache, o, g, b) BY DEF Reached, Asks
LEMMA EvaluatesToo == \A M, s, t, Q, h, c, cache, o, g, x : Reached(M, s, t) /\ Evaluates(M, s, Q, h, c, cache, o, g, x) => Evaluates(M, t, Q, h, c, cache, o, g, x) BY DEF Reached, Evaluates
LEMMA PicksToo == \A M, s, t, Q, h, c, r, y, cache, o, g, c2, r2, y2 : Reached(M, s, t) /\ Picks(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2) => Picks(M, t, Q, h, c, r, y, cache, o, g, c2, r2, y2)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW Q, NEW h, NEW c, NEW r, NEW y, NEW cache, NEW o, NEW g, NEW c2, NEW r2, NEW y2, Reached(M, s, t), Picks(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2) PROVE Picks(M, t, Q, h, c, r, y, cache, o, g, c2, r2, y2) OBVIOUS
  <1>1. \A h1, f, x : /\ (Sees(M, s, h1, Q.fiber, Str(Name_yieldNow), f) => Sees(M, t, h1, Q.fiber, Str(Name_yieldNow), f))
                      /\ (Runs(M, s, h1, f, Q.fiber, <<c, IntV(0), Bool(TRUE)>>, o, g, x) => Runs(M, t, h1, f, Q.fiber, <<c, IntV(0), Bool(TRUE)>>, o, g, x)) BY DEF Reached
  <1>2. \A p, h1, b : Asks(M, s, Q, h, r, y, cache, p, h1, b) => Asks(M, t, Q, h, r, y, cache, p, h1, b) BY AsksToo
  <1>3. \A h1, x : Evaluates(M, s, Q, h1, c, cache, o, g, x) => Evaluates(M, t, Q, h1, c, cache, o, g, x) BY EvaluatesToo
  <1> QED BY <1>1, <1>2, <1>3 DEF Picks
LEMMA SettlesToo == \A M, s, t, Q, h, c, o, g : Reached(M, s, t) /\ Settles(M, s, Q, h, c, o, g) => Settles(M, t, Q, h, c, o, g) BY DEF Reached, Settles
LEMMA RecoversToo == \A M, s, t, Q, h, c, e, o, g, c2 : Reached(M, s, t) /\ Recovers(M, s, Q, h, c, e, o, g, c2) => Recovers(M, t, Q, h, c, e, o, g, c2) BY DEF Reached, Recovers
LEMMA ProceedsToo == \A M, s, t, Q, h, c, r, y, cache, o, g, c2, r2, y2 : Reached(M, s, t) /\ Proceeds(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2) => Proceeds(M, t, Q, h, c, r, y, cache, o, g, c2, r2, y2) BY PicksToo, SettlesToo DEF Proceeds
LEMMA TriesToo == \A M, s, t, Q, h, c, r, y, o, g, c2, r2, y2 : Reached(M, s, t) /\ Tries(M, s, Q, h, c, r, y, o, g, c2, r2, y2) => Tries(M, t, Q, h, c, r, y, o, g, c2, r2, y2)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW Q, NEW h, NEW c, NEW r, NEW y, NEW o, NEW g, NEW c2, NEW r2, NEW y2, Reached(M, s, t), Tries(M, s, Q, h, c, r, y, o, g, c2, r2, y2) PROVE Tries(M, t, Q, h, c, r, y, o, g, c2, r2, y2) OBVIOUS
  <1>1. (\A i, j, k, l, m : Wakes(M, s, Q, i, j, k, l, m) => Wakes(M, t, Q, i, j, k, l, m)) /\ (\A i, j : Counts(M, s, Q, i, j) => Counts(M, t, Q, i, j)) BY WakesToo, CountsToo
  <1>2. (\A i, j : Sees(M, s, i, Q.fiber, Str(Name_cache), j) => Sees(M, t, i, Q.fiber, Str(Name_cache), j)) BY DEF Reached
  <1>3. (\A i, j, k : Proceeds(M, s, Q, i, j, r, y, k, o, g, c2, r2, y2) => Proceeds(M, t, Q, i, j, r, y, k, o, g, c2, r2, y2)) BY ProceedsToo
  <1> QED BY <1>1, <1>2, <1>3 DEF Tries
LEMMA TurnToo == \A M, s, t, Q, h, c, r, y, o, g, c2, r2, y2 : Reached(M, s, t) /\ TakesTurn(M, s, Q, h, c, r, y, o, g, c2, r2, y2) => TakesTurn(M, t, Q, h, c, r, y, o, g, c2, r2, y2) BY TriesToo, RecoversToo DEF TakesTurn
LEMMA RunsToToo == \A M, s, t, Q, h, c, r, y, g, x : Reached(M, s, t) /\ RunsTo(M, s, Q, h, c, r, y, g, x) => RunsTo(M, t, Q, h, c, r, y, g, x)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW Q, NEW h, NEW c, NEW r, NEW y, NEW g, NEW x, Reached(M, s, t), RunsTo(M, s, Q, h, c, r, y, g, x) PROVE RunsTo(M, t, Q, h, c, r, y, g, x) OBVIOUS
  <1>1. PICK n \in Nat : \E H, C, R, Y : /\ H[0] = h /\ C[0] = c /\ R[0] = r /\ Y[0] = y
                                         /\ (\A i \in 0..(n - 1) : \E o \in {GoOn, Again} : TakesTurn(M, s, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]))
                                         /\ \E c2, r2, y2 : TakesTurn(M, s, Q, H[n], C[n], R[n], Y[n], Returning(x), g, c2, r2, y2) BY DEF RunsTo
  <1>2. PICK H, C, R, Y : /\ H[0] = h /\ C[0] = c /\ R[0] = r /\ Y[0] = y
                          /\ (\A i \in 0..(n - 1) : \E o \in {GoOn, Again} : TakesTurn(M, s, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]))
                          /\ \E c2, r2, y2 : TakesTurn(M, s, Q, H[n], C[n], R[n], Y[n], Returning(x), g, c2, r2, y2) BY <1>1
  <1>3. \A i \in 0..(n - 1) : \E o \in {GoOn, Again} : TakesTurn(M, t, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]) BY <1>2, TurnToo
  <1>4. \E c2, r2, y2 : TakesTurn(M, t, Q, H[n], C[n], R[n], Y[n], Returning(x), g, c2, r2, y2) BY <1>2, TurnToo
  <1> QED BY <1>2, <1>3, <1>4 DEF RunsTo

LEMMA WhileIs == /\ RunLoop_body_10_Block_1.type = "WhileStatement" /\ RunLoop_body_10_Block_1.Expression.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1.Expression.value = TRUE /\ RunLoop_body_10_Block_1.Statement = RunLoop_body_10_Block_1_Statement
                 /\ RunLoop_body_10_Block_1_Statement.type = "Block" /\ RunLoop_body_10_Block_1_Statement.StatementList = RunLoop_body_10_Block_1_Statement_from_1 /\ RunLoop_body_10_Block_1_Statement_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_from_1) = RunLoop_body_10_Block_1_Statement_1 /\ Tail(RunLoop_body_10_Block_1_Statement_from_1) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_from_1, {}, {})
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_from_1, {}, {}) BY RunLoop_Known
  <1> QED BY <1>1, RunLoop_Syntax
\* The body of the loop is one turn.
LEMMA BodyLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW o, NEW g, NEW c2, NEW r2, NEW y2, Running(M, s, Q, d, D, ctx, h, t, c, r, y), IsKit(Q), TakesTurn(M, s, Q, h, c, r, y, o, g, c2, r2, y2)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1.Statement, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_from_1, u, p) => Leaves(t, ctx, RunLoop_body_10_Block_1_Statement, u, p) BY <1>1, WhileIs, PlainBlock
  <1>3. Running(M, s, Q, d, D \cup {a.lex}, a, h, b, c, r, y) BY <1>1, <1>2 DEF Running
  <1>4. PICK u : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c2, r2, y2) BY <1>3, TurnLeaves
  <1>5. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_from_1, u, o) BY <1>4, WhileIs, LastLeaves
  <1> QED BY <1>2, <1>4, <1>5, WhileIs, KnowsLess
\* From everywhere the code can be with these objects and variables, the loop returns x.
Turning(M, s, Q, d, D, ctx, h, c, r, y, g, x) == \A t : Running(M, s, Q, d, D, ctx, h, t, c, r, y) => \E u, c2, r2, y2 : Loops(t, ctx, RunLoop_body_10_Block_1, u, x) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
LEMMA LastOne == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW c, NEW r, NEW y, NEW g, NEW x, NEW c2, NEW r2, NEW y2, IsKit(Q), TakesTurn(M, s, Q, h, c, r, y, Returning(x), g, c2, r2, y2) PROVE Turning(M, s, Q, d, D, ctx, h, c, r, y, g, x)
  <1> SUFFICES ASSUME NEW t, Running(M, s, Q, d, D, ctx, h, t, c, r, y) PROVE \E u, c3, r3, y3 : Loops(t, ctx, RunLoop_body_10_Block_1, u, x) /\ Knows(M, s, Q, d, D, g, u, c3, r3, y3) BY DEF Turning
  <1>1. PICK u : Leaves(t, ctx, RunLoop_body_10_Block_1.Statement, u, Returning(x)) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2) BY BodyLeaves
  <1>2. Gives(t, ctx, RunLoop_body_10_Block_1.Expression, t, Bool(TRUE)) BY WhileIs, GivesBoolean
  <1>3. LastTurn(t, ctx, RunLoop_body_10_Block_1, u, x) BY <1>1, <1>2, BoolIs, LeavesEnds DEF LastTurn
  <1> QED BY <1>1, <1>3, WhileIs, LoopLast
LEMMA OneMore == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW c, NEW r, NEW y, NEW g, NEW x, NEW o \in {GoOn, Again}, NEW h2, NEW c2, NEW r2, NEW y2, IsKit(Q), TakesTurn(M, s, Q, h, c, r, y, o, h2, c2, r2, y2),
                        Turning(M, s, Q, d, D, ctx, h2, c2, r2, y2, g, x)
                 PROVE  Turning(M, s, Q, d, D, ctx, h, c, r, y, g, x)
  <1> SUFFICES ASSUME NEW t, Running(M, s, Q, d, D, ctx, h, t, c, r, y) PROVE \E u, c3, r3, y3 : Loops(t, ctx, RunLoop_body_10_Block_1, u, x) /\ Knows(M, s, Q, d, D, g, u, c3, r3, y3) BY DEF Turning
  <1>1. PICK v : Leaves(t, ctx, RunLoop_body_10_Block_1.Statement, v, o) /\ Knows(M, s, Q, d, D, h2, v, c2, r2, y2) BY BodyLeaves
  <1>2. Running(M, s, Q, d, D, ctx, h2, v, c2, r2, y2) BY <1>1 DEF Running
  <1>3. PICK u, c3, r3, y3 : Loops(v, ctx, RunLoop_body_10_Block_1, u, x) /\ Knows(M, s, Q, d, D, g, u, c3, r3, y3) BY <1>2 DEF Turning
  <1>4. Gives(t, ctx, RunLoop_body_10_Block_1.Expression, t, Bool(TRUE)) BY WhileIs, GivesBoolean
  <1>5. Goes(t, ctx, RunLoop_body_10_Block_1.Statement, v) \/ Continues(t, ctx, RunLoop_body_10_Block_1.Statement, v) BY <1>1, GoesLeaves, AgainContinues
  <1>6. Turn(t, ctx, RunLoop_body_10_Block_1, v) BY <1>4, <1>5, BoolIs DEF Turn
  <1> QED BY <1>3, <1>6, WhileIs, LoopTurn
THEOREM AllTurns == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW c, NEW r, NEW y, NEW g, NEW x, IsKit(Q), RunsTo(M, s, Q, h, c, r, y, g, x) PROVE Turning(M, s, Q, d, D, ctx, h, c, r, y, g, x)
  <1>1. PICK n \in Nat : \E H, C, R, Y : /\ H[0] = h /\ C[0] = c /\ R[0] = r /\ Y[0] = y
                                         /\ (\A i \in 0..(n - 1) : \E o \in {GoOn, Again} : TakesTurn(M, s, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]))
                                         /\ \E c2, r2, y2 : TakesTurn(M, s, Q, H[n], C[n], R[n], Y[n], Returning(x), g, c2, r2, y2) BY DEF RunsTo
  <1>2. PICK H, C, R, Y : /\ H[0] = h /\ C[0] = c /\ R[0] = r /\ Y[0] = y
                          /\ (\A i \in 0..(n - 1) : \E o \in {GoOn, Again} : TakesTurn(M, s, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]))
                          /\ \E c2, r2, y2 : TakesTurn(M, s, Q, H[n], C[n], R[n], Y[n], Returning(x), g, c2, r2, y2) BY <1>1
  <1> DEFINE P(i) == Turning(M, s, Q, d, D, ctx, H[i], C[i], R[i], Y[i], g, x)
             Good == {k \in Nat : k <= n => P(n - k)}
  <1>3. 0 \in Good
    <2>1. n - 0 = n /\ 0 \in Nat OBVIOUS
    <2>2. P(n) BY <1>2, LastOne
    <2> QED BY <2>1, <2>2
  <1>4. ASSUME NEW k \in Good PROVE k + 1 \in Good
    <2> SUFFICES ASSUME k + 1 <= n PROVE P(n - (k + 1)) OBVIOUS
    <2>1. PICK i : i = n - (k + 1) OBVIOUS
    <2>2. i \in 0..(n - 1) /\ i + 1 = n - k /\ k <= n
      <3>1. k \in Nat OBVIOUS
      <3> QED BY <2>1, <3>1
    <2>3. P(i + 1) BY <2>2
    <2>4. PICK o \in {GoOn, Again} : TakesTurn(M, s, Q, H[i], C[i], R[i], Y[i], o, H[i + 1], C[i + 1], R[i + 1], Y[i + 1]) BY <1>2, <2>2
    <2>5. P(i) BY <2>3, <2>4, OneMore
    <2> QED BY <2>1, <2>5
  <1>5. Good = Nat BY <1>3, <1>4, NatInduction
  <1>6. P(0)
    <2>1. n \in Good /\ n <= n /\ n - n = 0 BY <1>5
    <2> QED BY <2>1
  <1> QED BY <1>2, <1>6
====
