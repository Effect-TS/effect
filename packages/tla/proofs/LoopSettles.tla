---- MODULE LoopSettles ----
\* if (current === Yield) { ... }
EXTENDS LoopRuns

\* A block that declares one constant.
THEOREM ConstBlock ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW n, NEW l, NEW x, IsState(s), Within(M, s), Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y),
         n.type = "Block", n.StatementList = l, l # <<>>, IsCode(l, {x}, {}), Apart({x})
  PROVE  \E b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Waits(b, a.lex, x, TRUE)
                   /\ \A u, o : AllLeave(b, a, l, u, o) => Leaves(t, ctx, n, u, o) /\ BlockLeaves(t, ctx, n, u, o)
  <1>1. At(M, s, h, t) /\ IsContext(ctx) /\ ctx.lex \in D BY DEF Place, Knows
  <1>0. PICK b, a : InScope(M, s, h, t, ctx, n, {x}, {}, b, a) BY <1>1, ScopeAt
  <1>3. {x} \cup {} = {x} /\ Apart({}) /\ x \in {x} BY DEF Apart
  <1>2. At(M, s, h, b) /\ IsContext(a) /\ a.fn = ctx.fn /\ OfCode(M, s, a.lex) /\ Shows(M, t, ctx.lex, b, a.lex, {x}) /\ AllShow(M, t, b, {}) /\ Waits(b, a.lex, x, TRUE) /\ RunsIn(b, a, l, t, ctx, n) BY <1>0, <1>3 DEF InScope, AllShow
  <1>4. Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) BY <1>1, <1>2, <1>3, KnowsInside
  <1>5. Place(M, s, d, D \cup {a.lex}, a)
    <2>1. \A k, w : At(M, s, k, w) => IsPlain(w, a) BY <1>2 DEF Place, IsPlain, FunctionKindOf
    <2> QED BY <1>2, <2>1 DEF Place
  <1>6. \A u, o : AllLeave(b, a, l, u, o) => Leaves(t, ctx, n, u, o) /\ BlockLeaves(t, ctx, n, u, o) BY <1>2, InLeaves
  <1> QED BY <1>2, <1>4, <1>5, <1>6
\* const x = m, where m changes nothing.
THEOREM ConstGoes ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW n, NEW x, NEW v, IsState(s), Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y),
         IsVariable(n), VarName(n) = x, VarValue(n) # None, IsAnonymousFunctionDefinition(VarValue(n)) = FALSE, Waits(t, ctx.lex, x, TRUE), Gives(t, ctx, VarValue(n), t, v), Apart({x})
  PROVE  \E u : Leaves(t, ctx, n, u, GoOn) /\ Knows(M, s, Q, d, D, h, u, c, r, y) /\ Var(M, u, ctx.lex, x, v)
  <1>1. At(M, s, h, t) /\ IsState(t) /\ t.objs = h /\ OfCode(M, s, ctx.lex) BY SeenIn DEF Place
  <1>2. Later(M, t, t) BY <1>1, LaterSelf
  <1>3. PICK w : /\ Goes(t, ctx, n, w) /\ At(M, s, h, w) /\ Var(M, w, ctx.lex, x, v) /\ (\A e : Shows(M, t, e, w, e, {x})) BY <1>1, <1>2, DeclareAt
  <1>4. AllShow(M, t, w, {x}) BY <1>3 DEF AllShow
  <1> QED BY <1>3, <1>4, KnowsShown, GoesLeaves
LEMMA SettleIs == /\ RunLoop_body_10_Block_1_Statement_1_Block_5.type = "IfStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_5.Expression = RunLoop_body_10_Block_1_Statement_1_Block_5_of /\ RunLoop_body_10_Block_1_Statement_1_Block_5.Statement_a = RunLoop_body_10_Block_1_Statement_1_Block_5_then /\ RunLoop_body_10_Block_1_Statement_1_Block_5.Statement_b = None
                  /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_2
                  /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_3
                  /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_3 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_3) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_3 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_3) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, {Name_yielded}, {})
                  /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2.type = "IfStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2.Expression = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2.Statement_a = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2.Statement_b = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else # None
                  /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else.type = "IfStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else.Expression = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_of /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else.Statement_a = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else.Statement_b = None
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, {Name_yielded}, {}) BY RunLoop_Known
  <1> QED BY <1>1, RunLoop_Syntax
LEMMA SettleBlocks == /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_2
                      /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_3
                      /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_3 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_3) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_3 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_3) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1, {}, {})
                      /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then.StatementList = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_2
                      /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_3
                      /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_3 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_3) = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_3 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_3) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1, {}, {})
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1, {}, {}) /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1, {}, {}) BY RunLoop_Known
  <1> QED BY <1>1, RunLoop_Syntax
LEMMA SettleSets == /\ SetsThis(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1, Name__deferredInterrupt, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1_of_value) /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1_of_value.type = "BooleanLiteral" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1_of_value.value = FALSE
                    /\ SetsThis(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2, Name__yielded, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2_of_value) /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2_of_value.type = "IdentifierReference" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2_of_value.strict = TRUE /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2_of_value.name = Name_undefined
                    /\ SetsThis(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1, Name__yielded, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1_of_value) /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1_of_value.type = "IdentifierReference" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1_of_value.strict = TRUE /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1_of_value.name = Name_undefined
                    /\ ThisField(RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_of, Name__deferredInterrupt)
  BY RunLoop_Syntax DEF SetsThis, ThisField
\* A list of statements whose first goes on.
LEMMA ThreeLeave == \A b, a, l, m, k, b1, b2, u, o : l # <<>> /\ Leaves(b, a, Head(l), b1, GoOn) /\ Tail(l) = m /\ m # <<>> /\ Leaves(b1, a, Head(m), b2, GoOn) /\ Tail(m) = k /\ k # <<>> /\ Tail(k) = <<>> /\ Leaves(b2, a, Head(k), u, o)
                                                      => AllLeave(b, a, l, u, o)
  <1> SUFFICES ASSUME NEW b, NEW a, NEW l, NEW m, NEW k, NEW b1, NEW b2, NEW u, NEW o, l # <<>>, Leaves(b, a, Head(l), b1, GoOn), Tail(l) = m, m # <<>>, Leaves(b1, a, Head(m), b2, GoOn), Tail(m) = k, k # <<>>, Tail(k) = <<>>, Leaves(b2, a, Head(k), u, o)
               PROVE  AllLeave(b, a, l, u, o) OBVIOUS
  <1>1. AllLeave(b1, a, m, u, o) BY TwoLeave
  <1> QED BY <1>1, RestLeave
\* return x, for a name.
LEMMA ReturnsName == ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW n, NEW v, Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y), n.type = "ReturnStatement", n.Expression # None,
                            n.Expression.type = "IdentifierReference", n.Expression.strict = TRUE, Var(M, t, ctx.lex, n.Expression.name, v)
                     PROVE  Leaves(t, ctx, n, t, Returning(v))
  <1>1. IsPlain(t, ctx) BY SeenIn DEF Place
  <1>2. Gives(t, ctx, n.Expression, t, v) BY GivesName
  <1> QED BY <1>1, <1>2, ReturnEnds, EndsLeaves
\* The fiber has yielded an exit: the loop returns it.
LEMMA ExitReturns ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW q, NEW h1, NEW g, Running(M, s, Q, d, D, ctx, h, t, c, r, y), Var(M, t, ctx.lex, Name_yielded, q),
         Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1), Puts(M, s, h1, Q.fiber, Str(Name__yielded), Undefined, g)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then, u, Returning(q)) /\ Knows(M, s, Q, d, D, g, u, c, r, y)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Shows(M, t, ctx.lex, b, a.lex, {})
                    /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1, u, p) => Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then, u, p) BY <1>1, SettleBlocks, PlainBlock
  <1>3. IsState(b) /\ Var(M, b, a.lex, Name_yielded, q)
    <2>1. IsState(b) BY <1>2, SeenIn
    <2> QED BY <1>2, <2>1 DEF Shows, Carries
  <1>4. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1, b1, GoOn) /\ Later(M, b, b1) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b1, c, r, y)
    <2>1. Gives(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_1_of_value, b, Bool(FALSE)) BY SettleSets, GivesBoolean
    <2> QED BY <1>1, <1>2, <2>1, SettleSets, SetsThisGoes
  <1>5. PICK b2 : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2, b2, GoOn) /\ Later(M, b1, b2) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, b2, c, r, y)
    <2>1. Constants(M, Q, b1, a.lex) BY <1>2, <1>4, SeenIn
    <2>2. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_2_of_value, b1, Undefined) BY <2>1, SettleSets, GivesName DEF Constants, Kit
    <2> QED BY <1>1, <1>2, <1>4, <2>2, SettleSets, SetsThisGoes
  <1>6. Var(M, b2, a.lex, Name_yielded, q)
    <2>1. IsState(b1) BY <1>2, <1>4, SeenIn
    <2>2. Var(M, b1, a.lex, Name_yielded, q) BY <1>3, <1>4, VarStays
    <2> QED BY <1>5, <2>1, <2>2, VarStays
  <1>7. Leaves(b2, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_3, b2, Returning(q)) BY <1>2, <1>5, <1>6, RunLoop_Syntax, ReturnsName
  <1>8. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then_from_1, b2, Returning(q)) BY <1>4, <1>5, <1>7, SettleBlocks, ThreeLeave
  <1> QED BY <1>2, <1>5, <1>8, KnowsLess
\* The fiber is to be interrupted: it is told not to wait.
LEMMA ToldGoesOn ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW q, NEW h1, NEW x, NEW p, NEW g, Running(M, s, Q, d, D, ctx, h, t, c, r, y), Var(M, t, ctx.lex, Name_yielded, q),
         Puts(M, s, h, Q.fiber, Str(Name__yielded), Undefined, h1), Runs(M, s, h1, q, Undefined, <<>>, p, g, x)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then, u, Else(p, Again, p)) /\ Knows(M, s, Q, d, D, g, u, c, r, y)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Shows(M, t, ctx.lex, b, a.lex, {})
                    /\ \A u, o : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1, u, o) => Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then, u, o) BY <1>1, SettleBlocks, PlainBlock
  <1>3. IsState(b) /\ Var(M, b, a.lex, Name_yielded, q) /\ Constants(M, Q, b, a.lex)
    <2>1. IsState(b) /\ Constants(M, Q, b, a.lex) BY <1>2, SeenIn
    <2> QED BY <1>2, <2>1 DEF Shows, Carries
  <1>4. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1, b1, GoOn) /\ Later(M, b, b1) /\ Knows(M, s, Q, d, D \cup {a.lex}, h1, b1, c, r, y)
    <2>1. Gives(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_1_of_value, b, Undefined) BY <1>3, SettleSets, GivesName DEF Constants, Kit
    <2> QED BY <1>1, <1>2, <2>1, SettleSets, SetsThisGoes
  <1>5. PICK b2 : Results(M, b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2_of, p, g, x, b2)
    <2>1. At(M, s, h1, b1) BY <1>4 DEF Knows
    <2>2. Var(M, b1, a.lex, Name_yielded, q) BY <1>3, <1>4, VarStays
    <2>3. GivesArgs(b1, a, <<>>, <<>>, b1, <<>>) BY ArgsNone
    <2>4. Name_yielded # N("eval") BY DEF Name_yielded, N
    <2>5. Yields(M, b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2_of, p, g, x) BY <2>1, <2>2, <2>3, <2>4, RunLoop_Syntax, CallYields
    <2> QED BY <2>5 DEF Yields
  <1>6. RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2.type = "ExpressionStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2.Expression = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2_of /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_3.type = "ContinueStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_3.LabelIdentifier = None BY RunLoop_Syntax
  <1>7. Knows(M, s, Q, d, D, g, b2, c, r, y)
    <2>1. Later(M, b1, b2) /\ b2.objs = g BY <1>5 DEF Results
    <2>2. Knows(M, s, Q, d, D \cup {a.lex}, g, b2, c, r, y) BY <1>1, <1>4, <2>1, KnowsLater
    <2> QED BY <2>2, KnowsLess
  <1>8. CASE p = GoOn
    <2>1. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2, b2, GoOn)
      <3>1. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2_of, b2, x) BY <1>5, <1>8, WaysDiffer DEF Results
      <3> QED BY <1>6, <3>1, ExpressionGoes, GoesLeaves
    <2>2. Leaves(b2, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_3, b2, Again) BY <1>6, ContinueLeaves
    <2>3. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1, b2, Again) BY <1>4, <2>1, <2>2, SettleBlocks, ThreeLeave
    <2> QED BY <1>2, <1>7, <1>8, <2>3 DEF Else
  <1>9. CASE p # GoOn
    <2>1. PICK e : p = Throwing(e) /\ Breaks(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2_of, b2, e) BY <1>5, <1>9 DEF Results
    <2>2. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_2, b2, p) BY <1>6, <2>1, ExpressionBreaks
    <2>3. AllLeave(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_2, b2, p) BY <1>9, <2>2, SettleBlocks, FirstLeaves
    <2>4. AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then_from_1, b2, p) BY <1>4, <2>3, SettleBlocks, RestLeave
    <2> QED BY <1>2, <1>7, <1>9, <2>4 DEF Else
  <1> QED BY <1>8, <1>9
THEOREM SettleLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW o, NEW g, Running(M, s, Q, d, D, ctx, h, t, c, r, y), Q.yield.type # "number", IsPropertyKey(Q.exitType), Settles(M, s, Q, h, c, o, g)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5, u, o) /\ Knows(M, s, Q, d, D, g, u, c, r, y)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. Constants(M, Q, t, ctx.lex) /\ Holding(M, t, ctx.lex, c, r, y) BY <1>1, SeenIn
  <1>3. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_of, t, Bool(c = Q.yield))
    <2>1. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_of_EqualityExpression, t, c) BY <1>2, RunLoop_Syntax, GivesName DEF Holding
    <2>2. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_of_RelationalExpression, t, Q.yield) BY <1>2, RunLoop_Syntax, GivesName DEF Constants, Kit
    <2>3. IsStrictlyEqual(c, Q.yield) = (c = Q.yield) BY EqualsItself
    <2> QED BY <2>1, <2>2, <2>3, RunLoop_Syntax, GivesEqual
  <1>4. CASE c # Q.yield /\ o = GoOn /\ g = h
    <2>1. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_of, t, Bool(FALSE)) BY <1>3, <1>4
    <2>2. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5, t, GoOn) BY <2>1, BoolIs, SettleIs, IfFalseGoes, GoesLeaves
    <2> QED BY <1>1, <1>4, <2>2
  <1>5. CASE c = Q.yield
    <2>1. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_of, t, Bool(TRUE)) BY <1>3, <1>5
    <2>2. PICK q : /\ Sees(M, s, h, Q.fiber, Str(Name__yielded), q)
                   /\ \/ /\ Tells(M, s, h, q, Q.exitType, TRUE) /\ o = Returning(q)
                         /\ \E h1 : Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1) /\ Puts(M, s, h1, Q.fiber, Str(Name__yielded), Undefined, g)
                      \/ /\ Tells(M, s, h, q, Q.exitType, FALSE)
                         /\ \E v : /\ Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), v)
                                   /\ \/ IsFalse(v) /\ o = Returning(Q.yield) /\ g = h
                                      \/ IsTrue(v) /\ \E h1, x, p : Puts(M, s, h, Q.fiber, Str(Name__yielded), Undefined, h1) /\ Runs(M, s, h1, q, Undefined, <<>>, p, g, x) /\ o = Else(p, Again, p) BY <1>5 DEF Settles
    <2>3. Apart({Name_yielded}) BY NamesDiffer DEF Apart
    <2>4. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Waits(b, a.lex, Name_yielded, TRUE)
                      /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, u, p) => Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_then, u, p) BY <1>1, <2>3, SettleIs, ConstBlock
    \* const yielded = this._yielded
    <2>5. PICK b1 : Leaves(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_1, b1, GoOn) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b1, c, r, y) /\ Var(M, b1, a.lex, Name_yielded, q)
      <3> DEFINE m == RunLoop_body_10_Block_1_Statement_1_Block_5_then_1_BindingList_1_Initializer
      <3>1. IsVariable(RunLoop_body_10_Block_1_Statement_1_Block_5_then_1) /\ VarName(RunLoop_body_10_Block_1_Statement_1_Block_5_then_1) = Name_yielded /\ VarValue(RunLoop_body_10_Block_1_Statement_1_Block_5_then_1) = m BY RunLoop_Syntax
      <3>2. m # None /\ ThisField(m, Name__yielded) BY RunLoop_Syntax DEF ThisField
      <3>3. IsAnonymousFunctionDefinition(m) = FALSE BY <3>2, NoFunction DEF ThisField
      <3>4. At(M, s, h, b) /\ Constants(M, Q, b, a.lex) BY <2>4, SeenIn
      <3>5. Reads(b, Q.fiber, Str(Name__yielded), q) BY <2>2, <3>4 DEF Sees
      <3>6. Gives(b, a, m, b, q) BY <3>2, <3>4, <3>5, ThisGives DEF Constants, Kit
      <3> HIDE DEF m
      <3> QED BY <1>1, <2>3, <2>4, <3>1, <3>2, <3>3, <3>6, ConstGoes
    <2>6. Running(M, s, Q, d, D \cup {a.lex}, a, h, b1, c, r, y) /\ At(M, s, h, b1) /\ Constants(M, Q, b1, a.lex) BY <1>1, <2>4, <2>5, SeenIn DEF Running
    <2>7. ASSUME NEW v \in BOOLEAN, Tells(M, s, h, q, Q.exitType, v) PROVE Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of, b1, Bool(v))
      <3>1. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of_RelationalExpression, b1, Q.exitType) BY <2>6, RunLoop_Syntax, GivesName DEF Constants, Kit
      <3>2. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of_ShiftExpression, b1, q) BY <2>5, RunLoop_Syntax, GivesName
      <3>3. Answers(b1, q, Q.exitType, v) BY <2>6, <2>7 DEF Tells
      <3>4. /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of.type = "RelationalExpression" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of.PrivateIdentifier = None /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of.operator = "in"
            /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of.RelationalExpression = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of_RelationalExpression /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of.ShiftExpression = RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of_ShiftExpression BY RunLoop_Syntax
      <3> QED BY <3>1, <3>2, <3>3, <3>4, GivesIn
    <2>8. \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y)
      <3>1. ASSUME NEW h1, Tells(M, s, h, q, Q.exitType, TRUE), o = Returning(q), Puts(M, s, h, Q.fiber, Str(Name__deferredInterrupt), Bool(FALSE), h1), Puts(M, s, h1, Q.fiber, Str(Name__yielded), Undefined, g)
            PROVE  \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y)
        <4>1. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of, b1, Bool(TRUE)) BY <2>7, <3>1
        <4>2. PICK u : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_then, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y) BY <2>5, <2>6, <3>1, ExitReturns
        <4>3. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2, u, o) BY <4>1, <4>2, BoolIs, SettleIs, IfTrueLeaves
        <4>4. AllLeave(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_2, u, o) BY <3>1, <4>3, SettleIs, WaysDiffer, FirstLeaves
        <4> QED BY <2>5, <4>2, <4>4, SettleIs, RestLeave
      <3>2. ASSUME NEW v, Tells(M, s, h, q, Q.exitType, FALSE), Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), v) PROVE Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of, b1, Bool(FALSE)) /\ Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_of, b1, v)
        <4>1. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_of, b1, Bool(FALSE)) BY <2>7, <3>2
        <4>2. Reads(b1, Q.fiber, Str(Name__deferredInterrupt), v) BY <2>6, <3>2 DEF Sees
        <4>3. Gives(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_of, b1, v) BY <2>6, <4>2, SettleSets, ThisGives DEF Constants, Kit
        <4> QED BY <4>1, <4>3
      <3>3. ASSUME NEW v, Tells(M, s, h, q, Q.exitType, FALSE), Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), v), IsFalse(v), o = Returning(Q.yield), g = h
            PROVE  \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y)
        <4>1. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else, b1, GoOn) BY <3>2, <3>3, SettleIs, IfFalseGoes, GoesLeaves DEF IsFalse
        <4>2. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2, b1, GoOn) BY <3>2, <3>3, <4>1, BoolIs, SettleIs, IfFalseLeaves
        <4>3. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_3, b1, o)
          <5>1. RunLoop_body_10_Block_1_Statement_1_Block_5_then_3.type = "ReturnStatement" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_3.Expression = RunLoop_body_10_Block_1_Statement_1_Block_5_then_3_of /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_3_of # None /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_3_of.type = "IdentifierReference" /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_3_of.strict = TRUE /\ RunLoop_body_10_Block_1_Statement_1_Block_5_then_3_of.name = Name_Yield BY RunLoop_Syntax
          <5> QED BY <2>4, <2>5, <2>6, <3>3, <5>1, ReturnsName DEF Constants, Kit
        <4> QED BY <2>5, <3>3, <4>2, <4>3, SettleIs, ThreeLeave
      <3>4. ASSUME NEW v, NEW h1, NEW x, NEW p, Tells(M, s, h, q, Q.exitType, FALSE), Sees(M, s, h, Q.fiber, Str(Name__deferredInterrupt), v), IsTrue(v),
                   Puts(M, s, h, Q.fiber, Str(Name__yielded), Undefined, h1), Runs(M, s, h1, q, Undefined, <<>>, p, g, x), o = Else(p, Again, p)
            PROVE  \E u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y)
        <4>1. PICK u : Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else_then, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y) BY <2>5, <2>6, <3>4, ToldGoesOn
        <4>2. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2_else, u, o) BY <3>2, <3>4, <4>1, SettleIs, IfTrueLeaves DEF IsTrue
        <4>3. Leaves(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_2, u, o) BY <3>2, <3>4, <4>2, BoolIs, SettleIs, IfFalseLeaves
        <4>4. o # GoOn BY <3>4, WaysDiffer DEF Else
        <4>5. AllLeave(b1, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_2, u, o) BY <4>3, <4>4, SettleIs, FirstLeaves
        <4> QED BY <2>5, <4>1, <4>5, SettleIs, RestLeave
      <3> QED BY <2>2, <3>1, <3>3, <3>4
    <2>9. PICK u : AllLeave(b, a, RunLoop_body_10_Block_1_Statement_1_Block_5_then_from_1, u, o) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c, r, y) BY <2>8
    <2>10. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5, u, o)
      <3>1. Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Block_5_then, u, o) BY <2>4, <2>9
      <3> QED BY <2>1, <3>1, BoolIs, SettleIs, IfTrueLeaves
    <2> QED BY <2>9, <2>10, KnowsLess
  <1> QED BY <1>4, <1>5 DEF Settles
====
