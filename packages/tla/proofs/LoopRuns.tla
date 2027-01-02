---- MODULE LoopRuns ----
\* The fiber gives up its turn, or the effect runs.
EXTENDS LoopPicks

LEMMA PickIs == /\ RunLoop_body_10_Block_1_Statement_1_Block_4.type = "IfStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_4.Expression = RunLoop_body_10_Block_1_Statement_1_Block_4_of /\ RunLoop_body_10_Block_1_Statement_1_Block_4.Statement_a = RunLoop_body_10_Block_1_Statement_1_Block_4_then /\ RunLoop_body_10_Block_1_Statement_1_Block_4.Statement_b = RunLoop_body_10_Block_1_Statement_1_Block_4_else /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else # None
                /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_4_then_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_2
                /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_4_then_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_2) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1, {}, {})
                /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_4_else_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_2
                /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_4_else_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_2) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1, {}, {})
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1, {}, {}) /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1, {}, {}) BY RunLoop_Known
  <1> QED BY <1>1, RunLoop_Syntax
LEMMA PickSets == /\ SetsVar(RunLoop_body_10_Block_1_Statement_1_Block_4_then_1, Name_yielding, RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value) /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value.value = TRUE
                  /\ SetsVar(RunLoop_body_10_Block_1_Statement_1_Block_4_then_2, Name_current, RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value)
                  /\ SetsVar(RunLoop_body_10_Block_1_Statement_1_Block_4_else_1, Name_resuming, RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value) /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value.value = FALSE
                  /\ SetsVar(RunLoop_body_10_Block_1_Statement_1_Block_4_else_2, Name_current, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value)
  <1>1. RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value.type = "CallExpression" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value.type = "ConditionalExpression" BY RunLoop_Syntax
  <1>2. /\ IsAnonymousFunctionDefinition(RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value) = FALSE /\ IsAnonymousFunctionDefinition(RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value) = FALSE
        /\ IsAnonymousFunctionDefinition(RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value) = FALSE /\ IsAnonymousFunctionDefinition(RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value) = FALSE BY <1>1, NoFunction
  <1> QED BY <1>2, RunLoop_Syntax DEF SetsVar
\* Two statements in a block of their own, when the first goes on.
LEMMA TwoLeave == \A b, a, l, m, b1, u, o : l # <<>> /\ Leaves(b, a, Head(l), b1, GoOn) /\ Tail(l) = m /\ m # <<>> /\ Tail(m) = <<>> /\ Leaves(b1, a, Head(m), u, o) => AllLeave(b, a, l, u, o) BY RestLeave, LastLeaves
\* this.yieldNow(current, 0, true)
LEMMA YieldNowYields ==
  ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW f, NEW o, NEW g, NEW x, At(M, s, h, t), This(t, ctx.lex, Q.fiber), Holding(M, t, ctx.lex, c, r, y),
         Sees(M, s, h, Q.fiber, Str(Name_yieldNow), f), Runs(M, s, h, f, Q.fiber, <<c, IntV(0), Bool(TRUE)>>, o, g, x)
  PROVE  Yields(M, t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value, o, g, x)
  <1> DEFINE l == RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value_arg_from_1
             l2 == RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value_arg_from_2
             l3 == RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value_arg_from_3
  <1>1. l # <<>> /\ Tail(l) = l2 /\ l2 # <<>> /\ Tail(l2) = l3 /\ l3 # <<>> /\ Tail(l3) = <<>> BY RunLoop_Syntax
  <1>2. /\ Head(l).type = "IdentifierReference" /\ Head(l).strict = TRUE /\ Head(l).name = Name_current /\ Head(l2).type = "NumericLiteral" /\ Head(l2).value = IntV(0) /\ Head(l3).type = "BooleanLiteral" /\ Head(l3).value = TRUE BY RunLoop_Syntax
  <1>3. Gives(t, ctx, Head(l), t, c) BY <1>2, GivesName DEF Holding
  <1>4. Gives(t, ctx, Head(l2), t, IntV(0))
    <2>1. IsValue(IntV(0)) BY WholeValue DEF IsWhole
    <2> QED BY <1>2, <2>1, GivesNumber
  <1>5. Gives(t, ctx, Head(l3), t, Bool(TRUE)) BY <1>2, GivesBoolean
  <1>6. GivesArgs(t, ctx, <<>>, <<c, IntV(0), Bool(TRUE)>>, t, <<c, IntV(0), Bool(TRUE)>>) BY ArgsNone
  <1>7. GivesArgs(t, ctx, l3, <<c, IntV(0)>>, t, <<c, IntV(0), Bool(TRUE)>>)
    <2>1. Append(<<c, IntV(0)>>, Bool(TRUE)) = <<c, IntV(0), Bool(TRUE)>> BY Three
    <2> QED BY <1>1, <1>2, <1>5, <1>6, <2>1, ArgsMore
  <1>8. GivesArgs(t, ctx, l2, <<c>>, t, <<c, IntV(0), Bool(TRUE)>>)
    <2>1. Append(<<c>>, IntV(0)) = <<c, IntV(0)>> BY One, Two
    <2> QED BY <1>1, <1>2, <1>4, <1>7, <2>1, ArgsMore
  <1>9. GivesArgs(t, ctx, l, <<>>, t, <<c, IntV(0), Bool(TRUE)>>)
    <2>1. Append(<<>>, c) = <<c>> BY One
    <2> QED BY <1>1, <1>2, <1>3, <1>8, <2>1, ArgsMore
  <1>10. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value_callee, t, Q.fiber, Str(Name_yieldNow))
    <2>1. ThisField(RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value_callee, Name_yieldNow) BY RunLoop_Syntax DEF ThisField
    <2> QED BY <2>1, ThisPoints
  <1>11. Reads(t, Q.fiber, Str(Name_yieldNow), f) BY DEF Sees
  <1> QED BY <1>9, <1>10, <1>11, RunLoop_Syntax, MethodYields
\* cache.tracerContext ? cache.tracerContext(current, this) : current[evaluate](this)
LEMMA EvaluateYields ==
  ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW cache, NEW o, NEW g, NEW x, At(M, s, h, t), This(t, ctx.lex, Q.fiber), Holding(M, t, ctx.lex, c, r, y), Var(M, t, ctx.lex, Name_cache, cache),
         Var(M, t, ctx.lex, Name_evaluate, Q.evaluate), IsPropertyKey(Q.evaluate), Evaluates(M, s, Q, h, c, cache, o, g, x)
  PROVE  Yields(M, t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value, o, g, x)
  <1> DEFINE n == RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value
             a == RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_then
             b == RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else
  <1>1. n.type = "ConditionalExpression" /\ n.ShortCircuitExpression = RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_of /\ n.AssignmentExpression_a = a /\ n.AssignmentExpression_b = b BY RunLoop_Syntax
  <1>2. PICK tracer : /\ Sees(M, s, h, cache, Str(Name_tracerContext), tracer)
                      /\ \/ IsTrue(tracer) /\ Runs(M, s, h, tracer, cache, <<c, Q.fiber>>, o, g, x)
                         \/ IsFalse(tracer) /\ \E f : Sees(M, s, h, c, Q.evaluate, f) /\ Runs(M, s, h, f, c, <<Q.fiber>>, o, g, x) BY DEF Evaluates
  <1>3. Reads(t, cache, Str(Name_tracerContext), tracer) BY <1>2 DEF Sees
  <1>4. Gives(t, ctx, n.ShortCircuitExpression, t, tracer)
    <2>1. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_of, t, cache, Str(Name_tracerContext)) BY RunLoop_Syntax, GivesName, PointsName
    <2> QED BY <1>1, <1>3, <2>1, GivesProperty
  <1>5. CASE IsTrue(tracer) /\ Runs(M, s, h, tracer, cache, <<c, Q.fiber>>, o, g, x)
    <2>1. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_then_callee, t, cache, Str(Name_tracerContext)) BY RunLoop_Syntax, GivesName, PointsName
    <2>2. GivesArgs(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_then_arg_from_1, <<>>, t, <<c, Q.fiber>>)
      <3> DEFINE l == RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_then_arg_from_1
                 l2 == RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_then_arg_from_2
      <3>1. l # <<>> /\ Tail(l) = l2 /\ l2 # <<>> /\ Tail(l2) = <<>> /\ Head(l).type = "IdentifierReference" /\ Head(l).strict = TRUE /\ Head(l).name = Name_current /\ Head(l2).type = "ThisExpression" BY RunLoop_Syntax
      <3>2. Gives(t, ctx, Head(l), t, c) BY <3>1, GivesName DEF Holding
      <3>3. Gives(t, ctx, Head(l2), t, Q.fiber) BY <3>1, GivesThis
      <3>4. GivesArgs(t, ctx, <<>>, <<c, Q.fiber>>, t, <<c, Q.fiber>>) BY ArgsNone
      <3>5. Append(<<c>>, Q.fiber) = <<c, Q.fiber>> /\ Append(<<>>, c) = <<c>> BY One, Two
      <3>6. GivesArgs(t, ctx, l2, <<c>>, t, <<c, Q.fiber>>) BY <3>1, <3>3, <3>4, <3>5, ArgsMore
      <3> QED BY <3>1, <3>2, <3>5, <3>6, ArgsMore
    <2>3. Yields(M, t, ctx, a, o, g, x) BY <1>3, <1>5, <2>1, <2>2, RunLoop_Syntax, MethodYields
    <2>4. (IF ToBooleanValue(tracer) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b) = a BY <1>1, <1>5 DEF IsTrue
    <2> QED BY <1>1, <1>4, <2>3, <2>4, ChosenYields
  <1>6. ASSUME NEW f, IsFalse(tracer), Sees(M, s, h, c, Q.evaluate, f), Runs(M, s, h, f, c, <<Q.fiber>>, o, g, x) PROVE Yields(M, t, ctx, n, o, g, x)
    <2>1. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_callee_object, t, c) BY RunLoop_Syntax, GivesName, GivesInside DEF Holding
    <2>2. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_callee_of, t, Q.evaluate) BY RunLoop_Syntax, GivesName
    <2>3. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_callee, t, c, Q.evaluate) BY <2>1, <2>2, RunLoop_Syntax, PointsKey
    <2>4. GivesArgs(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_arg_from_1, <<>>, t, <<Q.fiber>>)
      <3>1. RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_arg_from_1 # <<>> /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_arg_from_1) = <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_arg_from_1).type = "ThisExpression" BY RunLoop_Syntax
      <3>2. Gives(t, ctx, Head(RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value_else_arg_from_1), t, Q.fiber) BY <3>1, GivesThis
      <3> QED BY <3>1, <3>2, ArgsOne
    <2>5. Reads(t, c, Q.evaluate, f) BY <1>6 DEF Sees
    <2>6. Yields(M, t, ctx, b, o, g, x) BY <1>6, <2>3, <2>4, <2>5, RunLoop_Syntax, MethodYields
    <2>7. (IF ToBooleanValue(tracer) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b) = b BY <1>1, <1>6 DEF IsFalse
    <2> QED BY <1>1, <1>4, <2>6, <2>7, ChosenYields
  <1> QED BY <1>2, <1>5, <1>6
THEOREM PickLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW cache, NEW o, NEW g, NEW c2, NEW r2, NEW y2, Running(M, s, Q, d, D, ctx, h, t, c, r, y), IsPropertyKey(Q.evaluate),
         Var(M, t, ctx.lex, Name_cache, cache), Picks(M, s, Q, h, c, r, y, cache, o, g, c2, r2, y2)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. At(M, s, h, t) /\ IsState(t) /\ t.objs = h /\ This(t, ctx.lex, Q.fiber) /\ Holding(M, t, ctx.lex, c, r, y)
    <2>1. At(M, s, h, t) /\ IsState(t) /\ t.objs = h /\ Constants(M, Q, t, ctx.lex) /\ Holding(M, t, ctx.lex, c, r, y) BY <1>1, SeenIn
    <2> QED BY <2>1 DEF Constants, Kit
  \* The scheduler throws.
  <1>3. ASSUME NEW e, NEW b, o = Throwing(e), Asks(M, s, Q, h, r, y, cache, o, g, b), c2 = c, r2 = r, y2 = y PROVE \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
    <2>1. PICK v, u : Results(M, t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, o, g, v, u) BY <1>2, <1>3, AsksGives DEF Yields
    <2>2. PICK e2 : o = Throwing(e2) /\ Breaks(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, u, e2) /\ Later(M, t, u) /\ u.objs = g BY <1>3, <2>1, WaysDiffer DEF Results
    <2>3. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o) BY <2>2, PickIs, IfBreaks
    <2> QED BY <1>1, <1>3, <2>2, <2>3, KnowsLater
  <1>4. ASSUME NEW h1, NEW b \in BOOLEAN, Asks(M, s, Q, h, r, y, cache, GoOn, h1, b)
        PROVE  \E v, q : Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, q, v) /\ ToBooleanValue(v) = b /\ Knows(M, s, Q, d, D, h1, q, c, r, y) /\ Var(M, q, ctx.lex, Name_cache, cache)
    <2>1. PICK v : Yields(M, t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, GoOn, h1, v) /\ ToBooleanValue(v) = b BY <1>2, <1>4, AsksGives
    <2>2. PICK q : Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, q, v) /\ Later(M, t, q) /\ q.objs = h1 BY <2>1, WaysDiffer DEF Yields, Results
    <2>3. Var(M, q, ctx.lex, Name_cache, cache) BY <1>2, <2>2, VarStays
    <2> QED BY <1>1, <2>1, <2>2, <2>3, KnowsLater
  \* It gives up its turn.
  <1>5. ASSUME NEW h1, NEW f, NEW x, Asks(M, s, Q, h, r, y, cache, GoOn, h1, TRUE), Sees(M, s, h1, Q.fiber, Str(Name_yieldNow), f), Runs(M, s, h1, f, Q.fiber, <<c, IntV(0), Bool(TRUE)>>, o, g, x), c2 = Else(o, x, c), r2 = r, y2 = Bool(TRUE)
        PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
    <2>1. PICK v, q : Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, q, v) /\ ToBooleanValue(v) = TRUE /\ Knows(M, s, Q, d, D, h1, q, c, r, y) BY <1>4, <1>5
    <2>2. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b, c, r, y) /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1, u, p) => Leaves(q, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_then, u, p)
      BY <1>1, <2>1, PickIs, PlainBlock
    <2>3. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_1, b1, GoOn) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b1, c, r, Bool(TRUE))
      <3>1. At(M, s, h1, b) /\ IsState(b) /\ b.objs = h1 BY <2>2, SeenIn
      <3>2. Gives(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value, b, Bool(TRUE)) BY PickSets, GivesBoolean
      <3>3. Yields(M, b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_1_of_value, GoOn, h1, Bool(TRUE)) BY <3>1, <3>2, LaterSelf DEF Yields, Results
      <3> QED BY <1>1, <2>2, <3>3, PickSets, NamesDiffer, SetsVarLeaves DEF Else
    <2>4. Yields(M, b1, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_2_of_value, o, g, x)
      <3>1. At(M, s, h1, b1) /\ Constants(M, Q, b1, a.lex) /\ Holding(M, b1, a.lex, c, r, Bool(TRUE)) BY <2>2, <2>3, SeenIn
      <3> QED BY <1>5, <3>1, YieldNowYields DEF Constants, Kit
    <2>5. PICK u : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_2, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, Else(o, x, c), r, Bool(TRUE)) BY <1>1, <2>2, <2>3, <2>4, PickSets, NamesDiffer, SetsVarLeaves
    <2>6. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_then_from_1, u, o) BY <2>3, <2>5, PickIs, TwoLeave
    <2>7. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o)
      <3>1. Leaves(q, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_then, u, o) BY <2>2, <2>6
      <3> QED BY <2>1, <3>1, PickIs, IfTrueLeaves
    <2> QED BY <1>5, <2>5, <2>7, KnowsLess
  \* The effect runs.
  <1>6. ASSUME NEW h1, NEW x, Asks(M, s, Q, h, r, y, cache, GoOn, h1, FALSE), Evaluates(M, s, Q, h1, c, cache, o, g, x), c2 = Else(o, x, c), r2 = Bool(FALSE), y2 = y
        PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r2, y2)
    <2>1. PICK v, q : Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_of, q, v) /\ ToBooleanValue(v) = FALSE /\ Knows(M, s, Q, d, D, h1, q, c, r, y) /\ Var(M, q, ctx.lex, Name_cache, cache) BY <1>4, <1>6
    <2>2. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b, c, r, y) /\ Shows(M, q, ctx.lex, b, a.lex, {}) /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1, u, p) => Leaves(q, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else, u, p)
      BY <1>1, <2>1, PickIs, PlainBlock
    <2>3. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_1, b1, GoOn) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b1, c, Bool(FALSE), y) /\ AllShow(M, b, b1, {Name_resuming})
      <3>1. At(M, s, h1, b) /\ IsState(b) /\ b.objs = h1 BY <2>2, SeenIn
      <3>2. Gives(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value, b, Bool(FALSE)) BY PickSets, GivesBoolean
      <3>3. Yields(M, b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_1_of_value, GoOn, h1, Bool(FALSE)) BY <3>1, <3>2, LaterSelf DEF Yields, Results
      <3> QED BY <1>1, <2>2, <3>3, PickSets, NamesDiffer, SetsVarLeaves DEF Else
    <2>4. Var(M, b1, a.lex, Name_cache, cache)
      <3>1. Var(M, b, a.lex, Name_cache, cache) BY <2>1, <2>2 DEF Shows, Carries
      <3>2. Name_cache # Name_resuming BY RunLoop_Names
      <3> QED BY <2>3, <3>1, <3>2 DEF AllShow, Shows, Carries
    <2>5. Yields(M, b1, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2_of_value, o, g, x)
      <3>1. At(M, s, h1, b1) /\ Constants(M, Q, b1, a.lex) /\ Holding(M, b1, a.lex, c, Bool(FALSE), y) BY <2>2, <2>3, SeenIn
      <3> QED BY <1>6, <2>4, <3>1, EvaluateYields DEF Constants, Kit
    <2>6. PICK u : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_2, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, Else(o, x, c), Bool(FALSE), y) BY <1>1, <2>2, <2>3, <2>5, PickSets, NamesDiffer, SetsVarLeaves
    <2>7. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_4_else_from_1, u, o) BY <2>3, <2>6, PickIs, TwoLeave
    <2>8. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4, u, o)
      <3>1. Leaves(q, ctx, RunLoop_body_10_Block_1_Statement_1_Block_4_else, u, o) BY <2>2, <2>7
      <3> QED BY <2>1, <3>1, PickIs, IfFalseLeaves
    <2> QED BY <1>6, <2>6, <2>8, KnowsLess
  <1> QED BY <1>3, <1>5, <1>6 DEF Picks
====
