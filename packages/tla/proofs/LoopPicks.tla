---- MODULE LoopPicks ----
\* What a turn runs: the scheduler is asked, and the fiber gives up its turn or the effect runs.
EXTENDS LoopStarts

\* !resuming && !yielding && !cache.preventYield && cache.scheduler.shouldYield(this)
LEMMA AskIs == LET n == RunLoop_body_10_Block_1_Statement_1_Block_4_of
                   l3 == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression
                   l2 == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_LogicalANDExpression
                   prevent == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_BitwiseORExpression
                   nr == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_LogicalANDExpression_LogicalANDExpression
                   ny == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_LogicalANDExpression_BitwiseORExpression
                   call == RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression IN
               /\ n.type = "LogicalANDExpression" /\ n.LogicalANDExpression = l3 /\ n.BitwiseORExpression = call /\ l3.type = "LogicalANDExpression" /\ l3.LogicalANDExpression = l2 /\ l3.BitwiseORExpression = prevent
               /\ l2.type = "LogicalANDExpression" /\ l2.LogicalANDExpression = nr /\ l2.BitwiseORExpression = ny
               /\ nr.type = "UnaryExpression" /\ nr.operator = "!" /\ nr.UnaryExpression.type = "IdentifierReference" /\ nr.UnaryExpression.strict = TRUE /\ nr.UnaryExpression.name = Name_resuming
               /\ ny.type = "UnaryExpression" /\ ny.operator = "!" /\ ny.UnaryExpression.type = "IdentifierReference" /\ ny.UnaryExpression.strict = TRUE /\ ny.UnaryExpression.name = Name_yielding
               /\ prevent.type = "UnaryExpression" /\ prevent.operator = "!" BY RunLoop_Syntax
LEMMA NotTrue == \A t, ctx, n, u, v : n.type = "UnaryExpression" /\ n.operator = "!" /\ Gives(t, ctx, n.UnaryExpression, u, v) /\ IsTrue(v) => Gives(t, ctx, n, u, Bool(FALSE))
  <1> SUFFICES ASSUME NEW t, NEW ctx, NEW n, NEW u, NEW v, n.type = "UnaryExpression", n.operator = "!", Gives(t, ctx, n.UnaryExpression, u, v), IsTrue(v) PROVE Gives(t, ctx, n, u, Bool(FALSE)) OBVIOUS
  <1>1. ToBooleanValue(v) = TRUE /\ (~TRUE) = FALSE BY DEF IsTrue
  <1>2. Gives(t, ctx, n, u, Bool(~ToBooleanValue(v))) BY <1>1, GivesNot
  <1> QED BY <1>1, <1>2
LEMMA NotFalse == \A t, ctx, n, u, v : n.type = "UnaryExpression" /\ n.operator = "!" /\ Gives(t, ctx, n.UnaryExpression, u, v) /\ IsFalse(v) => Gives(t, ctx, n, u, Bool(TRUE))
  <1> SUFFICES ASSUME NEW t, NEW ctx, NEW n, NEW u, NEW v, n.type = "UnaryExpression", n.operator = "!", Gives(t, ctx, n.UnaryExpression, u, v), IsFalse(v) PROVE Gives(t, ctx, n, u, Bool(TRUE)) OBVIOUS
  <1>1. ToBooleanValue(v) = FALSE /\ (~FALSE) = TRUE BY DEF IsFalse
  <1>2. Gives(t, ctx, n, u, Bool(~ToBooleanValue(v))) BY <1>1, GivesNot
  <1> QED BY <1>1, <1>2
THEOREM AsksGives ==
  ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW cache, NEW o, NEW g, NEW b, At(M, s, h, t), IsState(t), t.objs = h, This(t, ctx.lex, Q.fiber), Holding(M, t, ctx.lex, c, r, y), Var(M, t, ctx.lex, Name_cache, cache),
         Asks(M, s, Q, h, r, y, cache, o, g, b)
  PROVE  \E v : Yields(M, t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, o, g, v) /\ (o = GoOn => ToBooleanValue(v) = b)
  <1> DEFINE n == RunLoop_body_10_Block_1_Statement_1_Block_4_of
             l3 == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression
             l2 == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_LogicalANDExpression
             prevent == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_BitwiseORExpression
             nr == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_LogicalANDExpression_LogicalANDExpression
             ny == RunLoop_body_10_Block_1_Statement_1_Block_4_of_LogicalANDExpression_LogicalANDExpression_BitwiseORExpression
             call == RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression
  <1>1. (IsTrue(r) => Gives(t, ctx, nr, t, Bool(FALSE))) /\ (IsFalse(r) => Gives(t, ctx, nr, t, Bool(TRUE))) /\ (IsTrue(y) => Gives(t, ctx, ny, t, Bool(FALSE))) /\ (IsFalse(y) => Gives(t, ctx, ny, t, Bool(TRUE)))
    <2>1. Gives(t, ctx, nr.UnaryExpression, t, r) /\ Gives(t, ctx, ny.UnaryExpression, t, y) BY AskIs, GivesName DEF Holding
    <2>2. nr.type = "UnaryExpression" /\ nr.operator = "!" /\ ny.type = "UnaryExpression" /\ ny.operator = "!" BY AskIs
    <2>3. (IsTrue(r) => Gives(t, ctx, nr, t, Bool(FALSE))) /\ (IsFalse(r) => Gives(t, ctx, nr, t, Bool(TRUE))) BY <2>1, <2>2, NotTrue, NotFalse
    <2>4. (IsTrue(y) => Gives(t, ctx, ny, t, Bool(FALSE))) /\ (IsFalse(y) => Gives(t, ctx, ny, t, Bool(TRUE))) BY <2>1, <2>2, NotTrue, NotFalse
    <2> QED BY <2>3, <2>4
  <1>2. \A p : Sees(M, s, h, cache, Str(Name_preventYield), p) => (IsTrue(p) => Gives(t, ctx, prevent, t, Bool(FALSE))) /\ (IsFalse(p) => Gives(t, ctx, prevent, t, Bool(TRUE)))
    <2>1. ASSUME NEW p, Sees(M, s, h, cache, Str(Name_preventYield), p) PROVE Gives(t, ctx, prevent.UnaryExpression, t, p)
      <3>1. Reads(t, cache, Str(Name_preventYield), p) BY <2>1 DEF Sees
      <3>2. Points(t, ctx, prevent.UnaryExpression, t, cache, Str(Name_preventYield)) BY RunLoop_Syntax, GivesName, PointsName
      <3> QED BY <3>1, <3>2, GivesProperty
    <2>2. prevent.type = "UnaryExpression" /\ prevent.operator = "!" BY AskIs
    <2>3. ASSUME NEW p, Sees(M, s, h, cache, Str(Name_preventYield), p) PROVE (IsTrue(p) => Gives(t, ctx, prevent, t, Bool(FALSE))) /\ (IsFalse(p) => Gives(t, ctx, prevent, t, Bool(TRUE)))
      <3>1. Gives(t, ctx, prevent.UnaryExpression, t, p) BY <2>1, <2>3
      <3> QED BY <2>2, <3>1, NotTrue, NotFalse
    <2> QED BY <2>3
  <1>3. ToBooleanValue(Bool(FALSE)) = FALSE /\ ToBooleanValue(Bool(TRUE)) = TRUE BY BoolIs
  <1>4. ASSUME NEW v, Gives(t, ctx, n, t, v) PROVE Yields(M, t, ctx, n, GoOn, h, v) BY <1>4, LaterSelf DEF Yields, Results
  <1>5. CASE o = GoOn /\ g = h /\ b = FALSE /\ (IsTrue(r) \/ (IsFalse(r) /\ IsTrue(y)) \/ (IsFalse(r) /\ IsFalse(y) /\ \E p : Sees(M, s, h, cache, Str(Name_preventYield), p) /\ IsTrue(p)))
    <2>1. ASSUME Gives(t, ctx, l2, t, Bool(FALSE)) PROVE Gives(t, ctx, l3, t, Bool(FALSE)) BY <1>3, <2>1, AskIs, GivesLeft
    <2>2. CASE IsTrue(r)
      <3>1. Gives(t, ctx, l2, t, Bool(FALSE)) BY <1>1, <1>3, <2>2, AskIs, GivesLeft
      <3>2. Gives(t, ctx, n, t, Bool(FALSE)) BY <1>3, <2>1, <3>1, AskIs, GivesLeft
      <3> QED BY <1>3, <1>4, <1>5, <3>2
    <2>3. CASE IsFalse(r) /\ IsTrue(y)
      <3>1. Gives(t, ctx, l2, t, Bool(FALSE)) BY <1>1, <1>3, <2>3, AskIs, GivesRight
      <3>2. Gives(t, ctx, n, t, Bool(FALSE)) BY <1>3, <2>1, <3>1, AskIs, GivesLeft
      <3> QED BY <1>3, <1>4, <1>5, <3>2
    <2>4. ASSUME NEW p, IsFalse(r), IsFalse(y), Sees(M, s, h, cache, Str(Name_preventYield), p), IsTrue(p) PROVE Yields(M, t, ctx, n, GoOn, h, Bool(FALSE))
      <3>1. Gives(t, ctx, l2, t, Bool(TRUE)) BY <1>1, <1>3, <2>4, AskIs, GivesRight
      <3>2. Gives(t, ctx, l3, t, Bool(FALSE)) BY <1>2, <1>3, <2>4, <3>1, AskIs, GivesRight
      <3>3. Gives(t, ctx, n, t, Bool(FALSE)) BY <1>3, <3>2, AskIs, GivesLeft
      <3> QED BY <1>4, <3>3
    <2> QED BY <1>3, <1>5, <2>2, <2>3, <2>4
  <1>6. ASSUME NEW p, NEW scheduler, NEW f, NEW x, IsFalse(r), IsFalse(y), Sees(M, s, h, cache, Str(Name_preventYield), p), IsFalse(p), Sees(M, s, h, cache, Str(Name_scheduler), scheduler),
               Sees(M, s, h, scheduler, Str(Name_shouldYield), f), Runs(M, s, h, f, scheduler, <<Q.fiber>>, o, g, x), o = GoOn => b \in BOOLEAN /\ ToBooleanValue(x) = b
        PROVE  \E v : Yields(M, t, ctx, n, o, g, v) /\ (o = GoOn => ToBooleanValue(v) = b)
    <2>1. Gives(t, ctx, l2, t, Bool(TRUE)) BY <1>1, <1>3, <1>6, AskIs, GivesRight
    <2>2. Gives(t, ctx, l3, t, Bool(TRUE)) BY <1>2, <1>3, <1>6, <2>1, AskIs, GivesRight
    <2>3. Reads(t, cache, Str(Name_scheduler), scheduler) /\ Reads(t, scheduler, Str(Name_shouldYield), f) BY <1>6 DEF Sees
    <2>4. Yields(M, t, ctx, call, o, g, x)
      <3>1. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_callee_object, t, cache, Str(Name_scheduler)) BY RunLoop_Syntax, GivesName, PointsName
      <3>2. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_callee_object, t, scheduler) BY <2>3, <3>1, GivesProperty
      <3>3. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_callee, t, scheduler, Str(Name_shouldYield)) BY <3>2, RunLoop_Syntax, PointsName
      <3>4. GivesArgs(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_arg_from_1, <<>>, t, <<Q.fiber>>)
        <4>1. RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_arg_from_1 # <<>> /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_arg_from_1) = <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_arg_from_1).type = "ThisExpression" BY RunLoop_Syntax
        <4>2. Gives(t, ctx, Head(RunLoop_body_10_Block_1_Statement_1_Block_4_of_BitwiseORExpression_arg_from_1), t, Q.fiber) BY <4>1, GivesThis
        <4> QED BY <4>1, <4>2, ArgsOne
      <3> QED BY <1>6, <2>3, <3>3, <3>4, RunLoop_Syntax, MethodYields
    <2>5. PICK u : Results(M, t, ctx, call, o, g, x, u) BY <2>4 DEF Yields
    <2>6. CASE o = GoOn /\ Gives(t, ctx, call, u, x)
      <3>1. Gives(t, ctx, n, u, x) BY <1>3, <2>2, <2>6, AskIs, GivesRight
      <3>2. Yields(M, t, ctx, n, o, g, x) BY <2>5, <2>6, <3>1 DEF Yields, Results
      <3> QED BY <1>6, <2>6, <3>2
    <2>7. ASSUME NEW e, o = Throwing(e), Breaks(t, ctx, call, u, e) PROVE Yields(M, t, ctx, n, o, g, x) /\ o # GoOn
      <3>1. Breaks(t, ctx, n, u, e) BY <1>3, <2>2, <2>7, AskIs, BreaksRight
      <3> QED BY <2>5, <2>7, <3>1, WaysDiffer DEF Yields, Results
    <2> QED BY <2>5, <2>6, <2>7 DEF Results
  <1> QED BY <1>5, <1>6 DEF Asks
====
