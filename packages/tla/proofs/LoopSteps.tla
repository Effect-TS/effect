---- MODULE LoopSteps ----
\* The statements of a turn of the run loop.
EXTENDS LoopTurns

\* Code of the loop runs in ctx, whose environment is one of D.
Place(M, s, d, D, ctx) == IsContext(ctx) /\ OfCode(M, s, ctx.lex) /\ ctx.lex \in D /\ OfCode(M, s, d) /\ \A h, w : At(M, s, h, w) => IsPlain(w, ctx)
LEMMA SeenIn == \A M, s, Q, d, D, ctx, h, t, c, r, y : Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) => IsState(t) /\ t.objs = h /\ At(M, s, h, t) /\ Constants(M, Q, t, ctx.lex) /\ Lives(M, t, ctx.lex, d) /\ Holding(M, t, ctx.lex, c, r, y)
  BY DEF Place, Knows, Sight, At
\* An expression that goes on with v or throws, and leaves the objects g.
Results(M, t, ctx, n, o, g, v, u) == ((o = GoOn /\ Gives(t, ctx, n, u, v)) \/ \E e : o = Throwing(e) /\ Breaks(t, ctx, n, u, e)) /\ Later(M, t, u) /\ u.objs = g
Yields(M, t, ctx, n, o, g, v) == \E u : Results(M, t, ctx, n, o, g, v, u)

\* this.name
ThisField(n, name) == n.type = "MemberExpression" /\ n.strict = TRUE /\ n.IdentifierName # None /\ n.IdentifierName.name = name /\ n.MemberExpression.type = "ThisExpression"
LEMMA ThisPoints == \A t, ctx, n, name, v : ThisField(n, name) /\ This(t, ctx.lex, v) => Points(t, ctx, n, t, v, Str(name)) BY GivesThis, PointsName DEF ThisField
LEMMA ThisGives == \A t, ctx, n, name, v, x : ThisField(n, name) /\ This(t, ctx.lex, v) /\ Reads(t, v, Str(name), x) => Gives(t, ctx, n, t, x)
  <1> SUFFICES ASSUME NEW t, NEW ctx, NEW n, NEW name, NEW v, NEW x, ThisField(n, name), This(t, ctx.lex, v), Reads(t, v, Str(name), x) PROVE Gives(t, ctx, n, t, x) OBVIOUS
  <1>1. Points(t, ctx, n, t, v, Str(name)) BY ThisPoints
  <1> QED BY <1>1, GivesProperty
\* this.name = m
SetsThis(n, name, m) == LET a == n.Expression IN n.type = "ExpressionStatement" /\ a.type = "AssignmentExpression" /\ a.AssignmentOperator = "=" /\ ThisField(a.LeftHandSideExpression, name) /\ a.AssignmentExpression = m
LEMMA ThisPut == ASSUME NEW M, NEW s, NEW ctx, NEW h, NEW t, NEW n, NEW name, NEW m, NEW v, NEW g, NEW fiber, IsState(s), At(M, s, h, t), This(t, ctx.lex, fiber), SetsThis(n, name, m), Gives(t, ctx, m, t, v), Puts(M, s, h, fiber, Str(name), v, g)
                 PROVE  \E u : Leaves(t, ctx, n, u, GoOn) /\ Later(M, t, u) /\ At(M, s, g, u)
  <1> DEFINE a == n.Expression
  <1>1. PICK u : Writes(t, fiber, Str(name), v, u) /\ Later(M, t, u) /\ u.objs = g BY DEF Puts
  <1>2. a.LeftHandSideExpression.type = "MemberExpression" /\ Points(t, ctx, a.LeftHandSideExpression, t, fiber, Str(name)) BY ThisPoints DEF SetsThis, ThisField
  <1>3. Gives(t, ctx, a, u, v) BY <1>1, <1>2, GivesWritten DEF SetsThis
  <1>4. Leaves(t, ctx, n, u, GoOn) BY <1>3, ExpressionGoes, GoesLeaves DEF SetsThis
  <1> QED BY <1>1, <1>4, AtStays
THEOREM SetsThisGoes ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW n, NEW name, NEW m, NEW v, NEW g, IsState(s), Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y),
         SetsThis(n, name, m), Gives(t, ctx, m, t, v), Puts(M, s, h, Q.fiber, Str(name), v, g)
  PROVE  \E u : Leaves(t, ctx, n, u, GoOn) /\ Later(M, t, u) /\ Knows(M, s, Q, d, D, g, u, c, r, y)
  <1>1. At(M, s, h, t) /\ This(t, ctx.lex, Q.fiber) BY SeenIn DEF Constants, Kit
  <1>2. PICK u : Leaves(t, ctx, n, u, GoOn) /\ Later(M, t, u) /\ At(M, s, g, u) BY <1>1, ThisPut
  <1> QED BY <1>2, KnowsLater DEF At
\* x = m, for a variable of the loop.
SetsVar(n, x, m) ==
  LET a == n.Expression IN /\ n.type = "ExpressionStatement" /\ a.type = "AssignmentExpression" /\ a.AssignmentOperator = "=" /\ a.LeftHandSideExpression.type = "IdentifierReference" /\ a.LeftHandSideExpression.strict = TRUE /\ a.LeftHandSideExpression.name = x
                           /\ a.AssignmentExpression = m /\ IsAnonymousFunctionDefinition(m) = FALSE
THEOREM SetsVarLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW n, NEW x \in {Name_current, Name_resuming, Name_yielding}, NEW m, NEW o, NEW g, NEW v,
         IsState(s), Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y), SetsVar(n, x, m), Yields(M, t, ctx, m, o, g, v)
  PROVE  \E w : Leaves(t, ctx, n, w, o) /\ Knows(M, s, Q, d, D, g, w, IF x = Name_current THEN Else(o, v, c) ELSE c, IF x = Name_resuming THEN Else(o, v, r) ELSE r, IF x = Name_yielding THEN Else(o, v, y) ELSE y)
                 /\ (o = GoOn => AllShow(M, t, w, {x}) /\ Pends(M, t, w))
  <1> DEFINE a == n.Expression
  <1>1. At(M, s, h, t) /\ IsState(t) /\ Let(M, t, ctx.lex, x, d) /\ OfCode(M, s, d)
    <2>1. At(M, s, h, t) /\ IsState(t) /\ Lives(M, t, ctx.lex, d) BY SeenIn
    <2> QED BY <2>1 DEF Lives, Place
  <1>2. PICK u : Results(M, t, ctx, m, o, g, v, u) BY DEF Yields
  <1>3. CASE o = GoOn
    <2>1. Gives(t, ctx, m, u, v) /\ Later(M, t, u) /\ u.objs = g BY <1>2, <1>3, WaysDiffer DEF Results
    <2>2. PICK w : /\ Gives(t, ctx, a, w, v) /\ At(M, s, g, w) /\ (\A e : Shows(M, t, e, w, e, {x})) /\ (\A i : Let(M, t, i, x, d) => Var(M, w, i, x, v)) /\ (\A i, q : Let(M, t, i, x, q) => Let(M, w, i, x, q))
                   /\ \A e, z, q : z # x /\ Local(M, e) /\ Waits(t, e, z, q) => Waits(w, e, z, q)
      BY <1>1, <2>1, AssignAt DEF SetsVar
    <2>3. Assigns(M, d, t, w, x, v) BY <2>2 DEF Assigns
    <2>4. Knows(M, s, Q, d, D, g, w, IF x = Name_current THEN v ELSE c, IF x = Name_resuming THEN v ELSE r, IF x = Name_yielding THEN v ELSE y) BY <2>2, <2>3, KnowsAssigned
    <2>5. Leaves(t, ctx, n, w, GoOn) BY <2>2, ExpressionGoes, GoesLeaves DEF SetsVar
    <2>6. Pends(M, t, w)
      <3>1. Name_cache # x BY RunLoop_Names
      <3> QED BY <2>2, <3>1 DEF Pends
    <2> QED BY <1>3, <2>2, <2>4, <2>5, <2>6 DEF Else, AllShow
  <1>4. ASSUME NEW e, o = Throwing(e), Breaks(t, ctx, m, u, e) PROVE \E w : Leaves(t, ctx, n, w, o) /\ Knows(M, s, Q, d, D, g, w, c, r, y)
    <2>1. Breaks(t, ctx, a, u, e) BY <1>1, <1>4, BreaksAssigned DEF SetsVar
    <2>2. Leaves(t, ctx, n, u, Throwing(e)) BY <2>1, ExpressionBreaks DEF SetsVar
    <2>3. Later(M, t, u) /\ u.objs = g BY <1>2 DEF Results
    <2> QED BY <1>4, <2>2, <2>3, KnowsLater
  <1>5. CASE o # GoOn
    <2>1. PICK e : o = Throwing(e) /\ Breaks(t, ctx, m, u, e) BY <1>2, <1>5 DEF Results
    <2> QED BY <1>4, <1>5, <2>1 DEF Else
  <1> QED BY <1>3, <1>5
\* Calls, once their arguments are there.
LEMMA RunsAt == ASSUME NEW M, NEW s, NEW h, NEW f, NEW this, NEW args, NEW o, NEW g, NEW x, NEW t, Runs(M, s, h, f, this, args, o, g, x), At(M, s, h, t)
                PROVE  \E u, q : Calls(t, f, this, args, q) /\ Later(M, t, u) /\ u.objs = g /\ ((o = GoOn /\ q = Ok(u, x) /\ IsValue(x)) \/ \E e : o = Throwing(e) /\ Thrown(u, e, q) /\ IsValue(e))
  <1>1. CASE o = GoOn /\ Acts(M, s, h, f, this, args, g, x) BY <1>1 DEF Acts
  <1>2. ASSUME NEW e, o = Throwing(e), Fails(M, s, h, f, this, args, g, e) PROVE \E u, q : Calls(t, f, this, args, q) /\ Later(M, t, u) /\ u.objs = g /\ Thrown(u, e, q) /\ IsValue(e) BY <1>2 DEF Fails
  <1> QED BY <1>1, <1>2 DEF Runs
THEOREM MethodYields ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW n, NEW b, NEW k, NEW f, NEW args, NEW o, NEW g, NEW x, At(M, s, h, t), n.type = "CallExpression", n.isTail = FALSE, Points(t, ctx, n.CallExpression, t, b, k), Reads(t, b, k, f),
         GivesArgs(t, ctx, n.Arguments, <<>>, t, args), Runs(M, s, h, f, b, args, o, g, x)
  PROVE  Yields(M, t, ctx, n, o, g, x)
  <1>1. PICK u, q : Calls(t, f, b, args, q) /\ Later(M, t, u) /\ u.objs = g /\ ((o = GoOn /\ q = Ok(u, x) /\ IsValue(x)) \/ \E e : o = Throwing(e) /\ Thrown(u, e, q) /\ IsValue(e)) BY RunsAt
  <1>2. CASE o = GoOn /\ q = Ok(u, x) /\ IsValue(x)
    <2>1. Gives(t, ctx, n, u, x) BY <1>1, <1>2, GivesMethod
    <2> QED BY <1>1, <1>2, <2>1 DEF Yields, Results
  <1>3. ASSUME NEW e, o = Throwing(e), Thrown(u, e, q), IsValue(e) PROVE Yields(M, t, ctx, n, o, g, x)
    <2>1. Breaks(t, ctx, n, u, e) BY <1>1, <1>3, BreaksMethod
    <2> QED BY <1>1, <1>3, <2>1 DEF Yields, Results
  <1> QED BY <1>1, <1>2, <1>3
THEOREM CallYields ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW n, NEW f, NEW args, NEW o, NEW g, NEW x, At(M, s, h, t), n.type = "CallExpression", n.isTail = FALSE, n.CallExpression.type = "IdentifierReference", n.CallExpression.strict = TRUE,
         n.CallExpression.name # N("eval"), Var(M, t, ctx.lex, n.CallExpression.name, f), GivesArgs(t, ctx, n.Arguments, <<>>, t, args), Runs(M, s, h, f, Undefined, args, o, g, x)
  PROVE  Yields(M, t, ctx, n, o, g, x)
  <1>1. PICK u, q : Calls(t, f, Undefined, args, q) /\ Later(M, t, u) /\ u.objs = g /\ ((o = GoOn /\ q = Ok(u, x) /\ IsValue(x)) \/ \E e : o = Throwing(e) /\ Thrown(u, e, q) /\ IsValue(e)) BY RunsAt
  <1>2. CASE o = GoOn /\ q = Ok(u, x) /\ IsValue(x)
    <2>1. Gives(t, ctx, n, u, x) BY <1>1, <1>2, GivesCall
    <2> QED BY <1>1, <1>2, <2>1 DEF Yields, Results
  <1>3. ASSUME NEW e, o = Throwing(e), Thrown(u, e, q), IsValue(e) PROVE Yields(M, t, ctx, n, o, g, x)
    <2>1. Breaks(t, ctx, n, u, e) BY <1>1, <1>3, BreaksCall
    <2> QED BY <1>1, <1>3, <2>1 DEF Yields, Results
  <1> QED BY <1>1, <1>2, <1>3
THEOREM ChosenYields ==
  ASSUME NEW M, NEW t, NEW ctx, NEW n, NEW c, NEW o, NEW g, NEW x, n.type = "ConditionalExpression", Gives(t, ctx, n.ShortCircuitExpression, t, c), Yields(M, t, ctx, IF ToBooleanValue(c) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b, o, g, x)
  PROVE  Yields(M, t, ctx, n, o, g, x)
  <1> DEFINE m == IF ToBooleanValue(c) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b
  <1>1. PICK u : Results(M, t, ctx, m, o, g, x, u) BY DEF Yields
  <1>2. CASE o = GoOn /\ Gives(t, ctx, m, u, x)
    <2>1. Gives(t, ctx, n, u, x) BY <1>2, GivesChosen
    <2> QED BY <1>1, <1>2, <2>1 DEF Yields, Results
  <1>3. ASSUME NEW e, o = Throwing(e), Breaks(t, ctx, m, u, e) PROVE Yields(M, t, ctx, n, o, g, x)
    <2>1. Breaks(t, ctx, n, u, e) BY <1>3, BreaksChosen
    <2> QED BY <1>1, <1>3, <2>1 DEF Yields, Results
  <1> QED BY <1>1, <1>2, <1>3 DEF Results
\* A block that declares nothing.
THEOREM PlainBlock ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW n, NEW l, IsState(s), Within(M, s), Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y),
         n.type = "Block", n.StatementList = l, l # <<>>, IsCode(l, {}, {})
  PROVE  \E b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ Shows(M, t, ctx.lex, b, a.lex, {}) /\ AllShow(M, t, b, {}) /\ Later(M, t, b)
                   /\ \A u, o : AllLeave(b, a, l, u, o) => Leaves(t, ctx, n, u, o) /\ BlockLeaves(t, ctx, n, u, o)
  <1>1. At(M, s, h, t) /\ IsContext(ctx) /\ ctx.lex \in D BY SeenIn DEF Place
  <1>0. PICK b, a : InScope(M, s, h, t, ctx, n, {}, {}, b, a) BY <1>1, ScopeAt
  <1>3. {} \cup {} = {} /\ Apart({}) BY DEF Apart
  <1>2. At(M, s, h, b) /\ IsContext(a) /\ a.fn = ctx.fn /\ OfCode(M, s, a.lex) /\ Shows(M, t, ctx.lex, b, a.lex, {}) /\ AllShow(M, t, b, {}) /\ RunsIn(b, a, l, t, ctx, n) /\ Later(M, t, b) BY <1>0, <1>3 DEF InScope, AllShow
  <1>4. Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) BY <1>1, <1>2, <1>3, KnowsInside
  <1>5. Place(M, s, d, D \cup {a.lex}, a)
    <2>1. \A k, w : At(M, s, k, w) => IsPlain(w, a) BY <1>2 DEF Place, IsPlain, FunctionKindOf
    <2> QED BY <1>2, <2>1 DEF Place
  <1>6. \A u, o : AllLeave(b, a, l, u, o) => Leaves(t, ctx, n, u, o) /\ BlockLeaves(t, ctx, n, u, o) BY <1>2, InLeaves
  <1> QED BY <1>2, <1>4, <1>5, <1>6
LEMMA LastLeaves == \A s, ctx, l, t, o : l # <<>> /\ Tail(l) = <<>> /\ Leaves(s, ctx, Head(l), t, o) => AllLeave(s, ctx, l, t, o)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW l, NEW t, NEW o, l # <<>>, Tail(l) = <<>>, Leaves(s, ctx, Head(l), t, o) PROVE AllLeave(s, ctx, l, t, o) OBVIOUS
  <1>1. CASE o = GoOn
    <2>1. AllLeave(t, ctx, <<>>, t, GoOn) BY NoneLeave
    <2> QED BY <1>1, <2>1, RestLeave
  <1>2. CASE o # GoOn BY <1>2, FirstLeaves
  <1> QED BY <1>1, <1>2
\* What all the steps of the loop start with.
Running(M, s, Q, d, D, ctx, h, t, c, r, y) == IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y)
====
