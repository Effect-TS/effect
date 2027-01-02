---- MODULE LoopStarts ----
\* The first statements of a turn: the interruption, the count, the cache.
EXTENDS LoopSteps

\* if (this._deferredInterrupt) { this._deferredInterrupt = false; current = failCause(this._interruptedCause) }
LEMMA WakeIs == /\ RunLoop_body_10_Block_1_Statement_1_Block_1.type = "IfStatement" /\ ThisField(RunLoop_body_10_Block_1_Statement_1_Block_1.Expression, Name__deferredInterrupt) /\ RunLoop_body_10_Block_1_Statement_1_Block_1.Statement_b = None /\ RunLoop_body_10_Block_1_Statement_1_Block_1.Statement_a = RunLoop_body_10_Block_1_Statement_1_Block_1_then
                /\ RunLoop_body_10_Block_1_Statement_1_Block_1_then.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block_1_then.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_1_then_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_2
                /\ RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_1_then_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_2) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1, {}, {})
                /\ SetsThis(RunLoop_body_10_Block_1_Statement_1_Block_1_then_1, Name__deferredInterrupt, RunLoop_body_10_Block_1_Statement_1_Block_1_then_1_of_value) /\ RunLoop_body_10_Block_1_Statement_1_Block_1_then_1_of_value.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1_Statement_1_Block_1_then_1_of_value.value = FALSE
                /\ SetsVar(RunLoop_body_10_Block_1_Statement_1_Block_1_then_2, Name_current, RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value) /\ ThisField(RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value_arg_1, Name__interruptedCause)
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1, {}, {}) BY RunLoop_Known
  <1>2. IsAnonymousFunctionDefinition(RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value) = FALSE
    <2>1. RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value.type = "CallExpression" BY RunLoop_Syntax
    <2> QED BY <2>1, NoFunction
  <1> QED BY <1>1, <1>2, RunLoop_Syntax DEF ThisField, SetsThis, SetsVar
THEOREM WakeLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW o, NEW g, NEW c1, Running(M, s, Q, d, D, ctx, h, t, c, r, y), Wakes(M, s, Q, h, c, o, g, c1)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1, u, o) /\ Knows(M, s, Q, d, D, g, u, c1, r, y) /\ (o = GoOn => Pends(M, t, u))
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. At(M, s, h, t) /\ This(t, ctx.lex, Q.fiber) BY <1>1, SeenIn DEF Constants, Kit
  <1>3. PICK v : /\ Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), v)
                 /\ \/ IsFalse(v) /\ o = GoOn /\ g = h /\ c1 = c
                    \/ IsTrue(v) /\ \E h1, cause, x : /\ Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1) /\ Sees(M, s, h1, Q.fiber, Str(Name__interruptedCause), cause)
                                                      /\ Runs(M, s, h1, Q.failCause, Undefined, <<cause>>, o, g, x) /\ c1 = Else(o, x, c) BY DEF Wakes
  <1>4. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1.Expression, t, v)
    <2>1. Reads(t, Q.fiber, Str(Name__deferredInterrupt), v) BY <1>2, <1>3 DEF Sees
    <2> QED BY <1>2, <2>1, WakeIs, ThisGives
  <1>5. CASE IsFalse(v) /\ o = GoOn /\ g = h /\ c1 = c
    <2>1. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1, t, GoOn) BY <1>4, <1>5, WakeIs, IfFalseGoes, GoesLeaves DEF IsFalse
    <2>2. Pends(M, t, t) BY DEF Pends
    <2> QED BY <1>1, <1>5, <2>1, <2>2
  <1>6. ASSUME NEW h1, NEW cause, NEW x, IsTrue(v), Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1), Sees(M, s, h1, Q.fiber, Str(Name__interruptedCause), cause),
               Runs(M, s, h1, Q.failCause, Undefined, <<cause>>, o, g, x), c1 = Else(o, x, c)
        PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1, u, o) /\ Knows(M, s, Q, d, D, g, u, c1, r, y) /\ (o = GoOn => Pends(M, t, u))
    <2>1. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Later(M, t, b) /\ \A u, q : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1, u, q) => Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1_then, u, q)
      BY <1>1, WakeIs, PlainBlock
    <2>2. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_1, b1, GoOn) /\ Later(M, b, b1) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b1, c, r, y)
      <3>1. Gives(b, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_1_of_value, b, Bool(FALSE)) BY WakeIs, GivesBoolean
      <3> QED BY <1>1, <1>6, <2>1, <3>1, WakeIs, SetsThisGoes
    <2>3. Yields(M, b1, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value, o, g, x)
      <3>1. At(M, s, h1, b1) /\ This(b1, a.lex, Q.fiber) /\ Var(M, b1, a.lex, Name_failCause, Q.failCause) BY <2>1, <2>2, SeenIn DEF Constants, Kit
      <3>2. Reads(b1, Q.fiber, Str(Name__interruptedCause), cause) BY <1>6, <3>1 DEF Sees
      <3>3. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value_arg_1, b1, cause) BY <3>1, <3>2, WakeIs, ThisGives
      <3>4. GivesArgs(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_2_of_value_arg_from_1, <<>>, b1, <<cause>>) BY <3>3, RunLoop_Syntax, ArgsOne
      <3>5. Name_failCause # N("eval") BY DEF Name_failCause, N
      <3> QED BY <1>6, <3>1, <3>4, <3>5, RunLoop_Syntax, CallYields
    <2>4. PICK u : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_2, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, Else(o, x, c), r, y) /\ (o = GoOn => Pends(M, b1, u)) BY <1>1, <2>1, <2>2, <2>3, WakeIs, NamesDiffer, SetsVarLeaves
    <2>7. Pends(M, t, b1)
      <3>1. IsState(t) /\ IsState(b) BY <1>1, <2>1, SeenIn
      <3>2. Pends(M, t, b) /\ Pends(M, b, b1) BY <2>1, <2>2, <3>1, PendsLater
      <3> QED BY <3>2, PendsThen
    <2>8. o = GoOn => Pends(M, t, u) BY <2>4, <2>7, PendsThen
    <2>5. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_1, u, o)
      <3>1. AllLeave(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_1_then_from_2, u, o) BY <2>4, WakeIs, LastLeaves
      <3> QED BY <2>2, <3>1, WakeIs, RestLeave
    <2>6. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1, u, o)
      <3>1. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_1_then, u, o) BY <2>1, <2>5
      <3> QED BY <1>4, <1>6, <3>1, WakeIs, IfTrueLeaves DEF IsTrue
    <2> QED BY <1>6, <2>4, <2>6, <2>8, KnowsLess
  <1> QED BY <1>3, <1>5, <1>6

\* this.currentOpCount++
THEOREM CountLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW g, Running(M, s, Q, d, D, ctx, h, t, c, r, y), Counts(M, s, Q, h, g)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_2, u, GoOn) /\ Knows(M, s, Q, d, D, g, u, c, r, y) /\ Pends(M, t, u)
  <1>1. IsState(s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. At(M, s, h, t) /\ This(t, ctx.lex, Q.fiber) BY <1>1, SeenIn DEF Constants, Kit
  <1>3. PICK i \in Nat : IsWhole(i) /\ IsWhole(i + 1) /\ Sees(M, s, h, Q.fiber, Str(Name_currentOpCount), IntV(i)) /\ Puts(M, s, h, Q.fiber, Str(Name_currentOpCount), IntV(i + 1), g) BY DEF Counts
  <1>4. PICK u : Writes(t, Q.fiber, Str(Name_currentOpCount), IntV(i + 1), u) /\ Later(M, t, u) /\ u.objs = g BY <1>2, <1>3 DEF Puts
  <1>5. Reads(t, Q.fiber, Str(Name_currentOpCount), IntV(i)) BY <1>2, <1>3 DEF Sees
  <1>6. RunLoop_body_10_Block_1_Statement_1_Block_2.type = "ExpressionStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_2.Expression = RunLoop_body_10_Block_1_Statement_1_Block_2_of /\ RunLoop_body_10_Block_1_Statement_1_Block_2_of.type = "UpdateExpression" /\ RunLoop_body_10_Block_1_Statement_1_Block_2_of.operator = "++" /\ RunLoop_body_10_Block_1_Statement_1_Block_2_of.LeftHandSideExpression # None /\ ThisField(RunLoop_body_10_Block_1_Statement_1_Block_2_of.LeftHandSideExpression, Name_currentOpCount)
    BY RunLoop_Syntax DEF ThisField
  <1>7. Points(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_2_of.LeftHandSideExpression, t, Q.fiber, Str(Name_currentOpCount)) BY <1>2, <1>6, ThisPoints
  <1>8. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_2_of, u, IntV(i)) BY <1>3, <1>4, <1>5, <1>6, <1>7, GivesCounted
  <1>9. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_2, u, GoOn) BY <1>6, <1>8, ExpressionGoes, GoesLeaves
  <1>10. Pends(M, t, u) BY <1>1, <1>4, SeenIn, PendsLater
  <1> QED BY <1>1, <1>4, <1>9, <1>10, KnowsLater

\* const cache = this.cache
THEOREM CacheLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW cache, Running(M, s, Q, d, D, ctx, h, t, c, r, y), Waits(t, ctx.lex, Name_cache, TRUE), Sees(M, s, h, Q.fiber, Str(Name_cache), cache)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_3, u, GoOn) /\ Knows(M, s, Q, d, D, h, u, c, r, y) /\ Var(M, u, ctx.lex, Name_cache, cache)
  <1> DEFINE m == RunLoop_body_10_Block_1_Statement_1_Block_3_BindingList_1_Initializer
  <1>1. IsState(s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. At(M, s, h, t) /\ IsState(t) /\ t.objs = h /\ This(t, ctx.lex, Q.fiber) /\ OfCode(M, s, ctx.lex)
    <2>1. At(M, s, h, t) /\ IsState(t) /\ t.objs = h /\ Constants(M, Q, t, ctx.lex) BY <1>1, SeenIn
    <2> QED BY <1>1, <2>1 DEF Constants, Kit, Place
  <1>3. IsVariable(RunLoop_body_10_Block_1_Statement_1_Block_3) /\ VarName(RunLoop_body_10_Block_1_Statement_1_Block_3) = Name_cache /\ VarValue(RunLoop_body_10_Block_1_Statement_1_Block_3) = m BY RunLoop_Syntax
  <1>4. m # None /\ ThisField(m, Name_cache) BY RunLoop_Syntax DEF ThisField
  <1>5. IsAnonymousFunctionDefinition(m) = FALSE BY <1>4, NoFunction DEF ThisField
  <1>6. Gives(t, ctx, m, t, cache)
    <2>1. Reads(t, Q.fiber, Str(Name_cache), cache) BY <1>2 DEF Sees
    <2> QED BY <1>2, <1>4, <2>1, ThisGives
  <1>7. Later(M, t, t) BY <1>2, LaterSelf
  <1>8. PICK w : /\ Goes(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_3, w) /\ At(M, s, h, w) /\ Var(M, w, ctx.lex, Name_cache, cache) /\ (\A e : Shows(M, t, e, w, e, {Name_cache})) BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7, DeclareAt
  <1>9. AllShow(M, t, w, {Name_cache}) /\ Apart({Name_cache}) BY <1>8, NamesDiffer DEF AllShow, Apart
  <1>10. Knows(M, s, Q, d, D, h, w, c, r, y) BY <1>1, <1>8, <1>9, KnowsShown
  <1> QED BY <1>8, <1>10, GoesLeaves
====
