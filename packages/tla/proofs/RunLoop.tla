---- MODULE RunLoop ----
\* fiber.runLoop(effect) makes the fiber the current one, takes turns until one returns, and then puts back what was there.
EXTENDS LoopTurning

\* What runLoop can use: names of the module, and String and globalThis, which are properties of the global object.
IsRunLoop(M, s, f, env, Q) ==
  /\ IsFunction(s, f, RunLoop.UniqueFormalParameters, RunLoop.FunctionBody, env) /\ IsKit(Q) /\ IsPropertyKey(Q.key)
  /\ Var(M, s, env, Name_failCause, Q.failCause) /\ Var(M, s, env, Name_Yield, Q.yield) /\ Var(M, s, env, Name_ExitTypeId, Q.exitType) /\ Var(M, s, env, Name_evaluate, Q.evaluate)
  /\ Var(M, s, env, Name_hasProperty, Q.hasProperty) /\ Var(M, s, env, Name_exitDie, Q.exitDie) /\ Var(M, s, env, Name_undefined, Undefined) /\ Var(M, s, env, Name_currentFiberTypeId, Q.key)
  /\ Reaches(s, env, Name_String, Q.global) /\ Reaches(s, env, Name_globalThis, Q.global)
\* The fiber becomes the current one and is running. r says whether it is resumed after giving up its turn, and then that counts as an operation.
Prepares(M, s, Q, h, r, g) ==
  \E all, h1, h2, h3 : /\ Owns(M, s, h, Q.global, Str(Name_globalThis), all) /\ Sees(M, s, h, all, Q.key, Q.before) /\ Puts(M, s, h, all, Q.key, Q.fiber, h1)
                       /\ Sees(M, s, h1, Q.fiber, Str(Name__running), Q.running) /\ Puts(M, s, h1, Q.fiber, Str(Name__running), Bool(TRUE), h2)
                       /\ Sees(M, s, h2, Q.fiber, Str(Name__autoYielded), r) /\ (IsTrue(r) \/ IsFalse(r)) /\ Puts(M, s, h2, Q.fiber, Str(Name__autoYielded), Bool(FALSE), h3)
                       /\ Puts(M, s, h3, Q.fiber, Str(Name_currentOpCount), IF IsTrue(r) THEN IntV(1) ELSE IntV(0), g)
Restores(M, s, Q, h, g) ==
  \E all, h1 : Puts(M, s, h, Q.fiber, Str(Name__running), Q.running, h1) /\ Owns(M, s, h1, Q.global, Str(Name_globalThis), all) /\ Puts(M, s, h1, all, Q.key, Q.before, g)

\* globalThis[currentFiberTypeId]
IsCurrent(n) == /\ n.type = "MemberExpression" /\ n.strict = TRUE /\ n.IdentifierName = None /\ n.PrivateIdentifier = None /\ n.MemberExpression.type = "ParenthesizedExpression"
                /\ LET o == n.MemberExpression.Expression IN o.type = "IdentifierReference" /\ o.strict = TRUE /\ o.name = Name_globalThis
                /\ n.Expression.type = "IdentifierReference" /\ n.Expression.strict = TRUE /\ n.Expression.name = Name_currentFiberTypeId
LEMMA CurrentPoints == ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW n, NEW all, IsCurrent(n), At(M, s, h, t), Reaches(t, ctx.lex, Name_globalThis, Q.global), Var(M, t, ctx.lex, Name_currentFiberTypeId, Q.key), IsPropertyKey(Q.key),
                              Owns(M, s, h, Q.global, Str(Name_globalThis), all)
                       PROVE  Points(t, ctx, n, t, all, Q.key)
  <1>1. HasOwn(t, Q.global, Str(Name_globalThis), all) /\ IsValue(all) BY DEF Owns
  <1>2. Gives(t, ctx, n.MemberExpression.Expression, t, all) BY <1>1, GivesGlobal DEF IsCurrent
  <1>3. Gives(t, ctx, n.MemberExpression, t, all) BY <1>2, GivesInside DEF IsCurrent
  <1>4. Gives(t, ctx, n.Expression, t, Q.key) BY GivesName DEF IsCurrent
  <1> QED BY <1>3, <1>4, PointsKey DEF IsCurrent
SetsCurrent(n, m) == LET a == n.Expression IN n.type = "ExpressionStatement" /\ a.type = "AssignmentExpression" /\ a.AssignmentOperator = "=" /\ IsCurrent(a.LeftHandSideExpression) /\ a.AssignmentExpression = m
LEMMA CurrentPut == ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW n, NEW m, NEW v, NEW all, NEW g, IsState(s), SetsCurrent(n, m), At(M, s, h, t), Reaches(t, ctx.lex, Name_globalThis, Q.global), Var(M, t, ctx.lex, Name_currentFiberTypeId, Q.key), IsPropertyKey(Q.key),
                           Owns(M, s, h, Q.global, Str(Name_globalThis), all), Gives(t, ctx, m, t, v), Puts(M, s, h, all, Q.key, v, g)
                    PROVE  \E u : Leaves(t, ctx, n, u, GoOn) /\ Later(M, t, u) /\ At(M, s, g, u)
  <1> DEFINE a == n.Expression
  <1>1. PICK u : Writes(t, all, Q.key, v, u) /\ Later(M, t, u) /\ u.objs = g BY DEF Puts
  <1>2. IsCurrent(a.LeftHandSideExpression) BY DEF SetsCurrent
  <1>3. Points(t, ctx, a.LeftHandSideExpression, t, all, Q.key) BY <1>2, CurrentPoints
  <1>4. a.LeftHandSideExpression.type = "MemberExpression" BY <1>2 DEF IsCurrent
  <1>5. Gives(t, ctx, a, u, v) BY <1>1, <1>3, <1>4, GivesWritten DEF SetsCurrent
  <1>6. Leaves(t, ctx, n, u, GoOn) BY <1>5, ExpressionGoes, GoesLeaves DEF SetsCurrent
  <1> QED BY <1>1, <1>6, AtStays
\* A statement that declares x with the value of m, which changes nothing.
Declaring(n, x, m) == IsVariable(n) /\ VarName(n) = x /\ VarValue(n) = m /\ m # None /\ IsAnonymousFunctionDefinition(m) = FALSE
LEMMA Declared == ASSUME NEW M, NEW s, NEW ctx, NEW h, NEW t, NEW n, NEW x, NEW m, NEW v, NEW k \in BOOLEAN, IsState(s), At(M, s, h, t), OfCode(M, s, ctx.lex), Declaring(n, x, m), Waits(t, ctx.lex, x, k), Gives(t, ctx, m, t, v)
                  PROVE  \E w : /\ Leaves(t, ctx, n, w, GoOn) /\ At(M, s, h, w) /\ Var(M, w, ctx.lex, x, v) /\ AllShow(M, t, w, {x})
                                /\ (\A y, q : y # x /\ Waits(t, ctx.lex, y, q) => Waits(w, ctx.lex, y, q)) /\ (k = FALSE => Let(M, w, ctx.lex, x, ctx.lex))
  <1>1. IsState(t) /\ t.objs = h /\ Later(M, t, t) BY LaterSelf DEF At
  <1>2. IsVariable(n) /\ VarName(n) = x /\ VarValue(n) = m /\ m # None /\ IsAnonymousFunctionDefinition(m) = FALSE BY DEF Declaring
  <1>3. PICK w : /\ Goes(t, ctx, n, w) /\ At(M, s, h, w) /\ Var(M, w, ctx.lex, x, v) /\ (\A e : Shows(M, t, e, w, e, {x}))
                 /\ (\A y, q : y # x /\ Waits(t, ctx.lex, y, q) => Waits(w, ctx.lex, y, q)) /\ (k = FALSE => Let(M, w, ctx.lex, x, ctx.lex)) BY <1>1, <1>2, DeclareAt
  <1> QED BY <1>3, GoesLeaves DEF AllShow

LEMMA RunLoopIs == /\ RunLoop_body.FunctionStatementList = RunLoop_body_from_1 /\ RunLoop_body_from_1 # <<>> /\ Head(RunLoop_body_from_1) = RunLoop_body_1 /\ Tail(RunLoop_body_from_1) = RunLoop_body_from_2 /\ RunLoop_body_from_2 # <<>> /\ Head(RunLoop_body_from_2) = RunLoop_body_2 /\ Tail(RunLoop_body_from_2) = RunLoop_body_from_3
                   /\ RunLoop_body_from_3 # <<>> /\ Head(RunLoop_body_from_3) = RunLoop_body_3 /\ Tail(RunLoop_body_from_3) = RunLoop_body_from_4 /\ RunLoop_body_from_4 # <<>> /\ Head(RunLoop_body_from_4) = RunLoop_body_4 /\ Tail(RunLoop_body_from_4) = RunLoop_body_from_5
                   /\ RunLoop_body_from_5 # <<>> /\ Head(RunLoop_body_from_5) = RunLoop_body_5 /\ Tail(RunLoop_body_from_5) = RunLoop_body_from_6 /\ RunLoop_body_from_6 # <<>> /\ Head(RunLoop_body_from_6) = RunLoop_body_6 /\ Tail(RunLoop_body_from_6) = RunLoop_body_from_7
                   /\ RunLoop_body_from_7 # <<>> /\ Head(RunLoop_body_from_7) = RunLoop_body_7 /\ Tail(RunLoop_body_from_7) = RunLoop_body_from_8 /\ RunLoop_body_from_8 # <<>> /\ Head(RunLoop_body_from_8) = RunLoop_body_8 /\ Tail(RunLoop_body_from_8) = RunLoop_body_from_9
                   /\ RunLoop_body_from_9 # <<>> /\ Head(RunLoop_body_from_9) = RunLoop_body_9 /\ Tail(RunLoop_body_from_9) = RunLoop_body_from_10 /\ RunLoop_body_from_10 # <<>> /\ Head(RunLoop_body_from_10) = RunLoop_body_10 /\ Tail(RunLoop_body_from_10) = <<>>
  BY RunLoop_Syntax
LEMMA PreludeIs == /\ Declaring(RunLoop_body_1, Name_prevFiber, RunLoop_body_1_BindingList_1_Initializer) /\ IsCurrent(RunLoop_body_1_BindingList_1_Initializer) /\ SetsCurrent(RunLoop_body_2, RunLoop_body_2_of_value) /\ RunLoop_body_2_of_value.type = "ThisExpression"
                   /\ Declaring(RunLoop_body_3, Name_prevRunning, RunLoop_body_3_BindingList_1_Initializer) /\ ThisField(RunLoop_body_3_BindingList_1_Initializer, Name__running)
                   /\ SetsThis(RunLoop_body_4, Name__running, RunLoop_body_4_of_value) /\ RunLoop_body_4_of_value.type = "BooleanLiteral" /\ RunLoop_body_4_of_value.value = TRUE
                   /\ Declaring(RunLoop_body_5, Name_yielding, RunLoop_body_5_BindingList_1_Initializer) /\ RunLoop_body_5_BindingList_1_Initializer.type = "BooleanLiteral" /\ RunLoop_body_5_BindingList_1_Initializer.value = FALSE
                   /\ Declaring(RunLoop_body_6, Name_resuming, RunLoop_body_6_BindingList_1_Initializer) /\ ThisField(RunLoop_body_6_BindingList_1_Initializer, Name__autoYielded)
                   /\ SetsThis(RunLoop_body_7, Name__autoYielded, RunLoop_body_7_of_value) /\ RunLoop_body_7_of_value.type = "BooleanLiteral" /\ RunLoop_body_7_of_value.value = FALSE
                   /\ Declaring(RunLoop_body_8, Name_current, RunLoop_body_8_BindingList_1_Initializer) /\ RunLoop_body_8_BindingList_1_Initializer.type = "IdentifierReference" /\ RunLoop_body_8_BindingList_1_Initializer.strict = TRUE /\ RunLoop_body_8_BindingList_1_Initializer.name = Name_effect
                   /\ SetsThis(RunLoop_body_9, Name_currentOpCount, RunLoop_body_9_of_value)
  <1>1. /\ RunLoop_body_1_BindingList_1_Initializer.type = "MemberExpression" /\ RunLoop_body_3_BindingList_1_Initializer.type = "MemberExpression" /\ RunLoop_body_5_BindingList_1_Initializer.type = "BooleanLiteral" /\ RunLoop_body_6_BindingList_1_Initializer.type = "MemberExpression"
        /\ RunLoop_body_8_BindingList_1_Initializer.type = "IdentifierReference" BY RunLoop_Syntax
  <1>2. /\ IsAnonymousFunctionDefinition(RunLoop_body_1_BindingList_1_Initializer) = FALSE /\ IsAnonymousFunctionDefinition(RunLoop_body_3_BindingList_1_Initializer) = FALSE /\ IsAnonymousFunctionDefinition(RunLoop_body_5_BindingList_1_Initializer) = FALSE
        /\ IsAnonymousFunctionDefinition(RunLoop_body_6_BindingList_1_Initializer) = FALSE /\ IsAnonymousFunctionDefinition(RunLoop_body_8_BindingList_1_Initializer) = FALSE BY <1>1, NoFunction
  <1>3. /\ Declaring(RunLoop_body_1, Name_prevFiber, RunLoop_body_1_BindingList_1_Initializer) /\ Declaring(RunLoop_body_3, Name_prevRunning, RunLoop_body_3_BindingList_1_Initializer) /\ Declaring(RunLoop_body_5, Name_yielding, RunLoop_body_5_BindingList_1_Initializer)
        /\ Declaring(RunLoop_body_6, Name_resuming, RunLoop_body_6_BindingList_1_Initializer) /\ Declaring(RunLoop_body_8, Name_current, RunLoop_body_8_BindingList_1_Initializer) BY <1>2, RunLoop_Syntax DEF Declaring
  <1>4. IsCurrent(RunLoop_body_1_BindingList_1_Initializer) /\ SetsCurrent(RunLoop_body_2, RunLoop_body_2_of_value) BY RunLoop_Syntax DEF IsCurrent, SetsCurrent
  <1> QED BY <1>3, <1>4, RunLoop_Syntax DEF SetsThis, ThisField
LEMMA OuterIs == /\ RunLoop_body_10.type = "TryStatement" /\ RunLoop_body_10.Block = RunLoop_body_10_Block /\ RunLoop_body_10.Catch = None /\ RunLoop_body_10.Finally = RunLoop_body_10_Finally /\ RunLoop_body_10_Finally # None
                 /\ RunLoop_body_10_Block.type = "Block" /\ RunLoop_body_10_Block.StatementList = RunLoop_body_10_Block_from_1 /\ RunLoop_body_10_Block_from_1 # <<>> /\ Head(RunLoop_body_10_Block_from_1) = RunLoop_body_10_Block_1 /\ Tail(RunLoop_body_10_Block_from_1) = <<>> /\ IsCode(RunLoop_body_10_Block_from_1, {}, {})
                 /\ RunLoop_body_10_Finally.type = "Block" /\ RunLoop_body_10_Finally.StatementList = RunLoop_body_10_Finally_from_1 /\ RunLoop_body_10_Finally_from_1 # <<>> /\ Head(RunLoop_body_10_Finally_from_1) = RunLoop_body_10_Finally_1 /\ Tail(RunLoop_body_10_Finally_from_1) = RunLoop_body_10_Finally_from_2
                 /\ RunLoop_body_10_Finally_from_2 # <<>> /\ Head(RunLoop_body_10_Finally_from_2) = RunLoop_body_10_Finally_2 /\ Tail(RunLoop_body_10_Finally_from_2) = <<>> /\ IsCode(RunLoop_body_10_Finally_from_1, {}, {})
                 /\ SetsThis(RunLoop_body_10_Finally_1, Name__running, RunLoop_body_10_Finally_1_of_value) /\ RunLoop_body_10_Finally_1_of_value.type = "IdentifierReference" /\ RunLoop_body_10_Finally_1_of_value.strict = TRUE /\ RunLoop_body_10_Finally_1_of_value.name = Name_prevRunning
                 /\ SetsCurrent(RunLoop_body_10_Finally_2, RunLoop_body_10_Finally_2_of_value) /\ RunLoop_body_10_Finally_2_of_value.type = "IdentifierReference" /\ RunLoop_body_10_Finally_2_of_value.strict = TRUE /\ RunLoop_body_10_Finally_2_of_value.name = Name_prevFiber
  <1>1. IsCode(RunLoop_body_10_Block_from_1, {}, {}) /\ IsCode(RunLoop_body_10_Finally_from_1, {}, {}) BY RunLoop_Known
  <1>2. SetsCurrent(RunLoop_body_10_Finally_2, RunLoop_body_10_Finally_2_of_value) BY RunLoop_Syntax DEF IsCurrent, SetsCurrent
  <1>3. SetsThis(RunLoop_body_10_Finally_1, Name__running, RunLoop_body_10_Finally_1_of_value) BY RunLoop_Syntax DEF SetsThis, ThisField
  <1> QED BY <1>1, <1>2, <1>3, RunLoop_Syntax
\* try { while (true) { ... } } finally { ... }
LEMMA OuterLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW g, NEW x, NEW k, Running(M, s, Q, d, D, ctx, h, t, c, r, y), IsKit(Q), IsPropertyKey(Q.key), RunsTo(M, s, Q, h, c, r, y, g, x), Restores(M, s, Q, g, k)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10, u, Returning(x)) /\ At(M, s, k, u)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) BY DEF Running
  <1>2. PICK b, a : /\ Place(M, s, d, D \cup {a.lex}, a) /\ Knows(M, s, Q, d, D \cup {a.lex}, h, b, c, r, y) /\ \A u, p : AllLeave(b, a, RunLoop_body_10_Block_from_1, u, p) => BlockLeaves(t, ctx, RunLoop_body_10_Block, u, p) BY <1>1, OuterIs, PlainBlock
  <1>3. Running(M, s, Q, d, D \cup {a.lex}, a, h, b, c, r, y) BY <1>1, <1>2 DEF Running
  <1>4. PICK u, c2, r2, y2 : Loops(b, a, RunLoop_body_10_Block_1, u, x) /\ Knows(M, s, Q, d, D \cup {a.lex}, g, u, c2, r2, y2) BY <1>3, AllTurns DEF Turning
  <1>5. BlockLeaves(t, ctx, RunLoop_body_10_Block, u, Returning(x))
    <2>1. Leaves(b, a, RunLoop_body_10_Block_1, u, Returning(x)) BY <1>4, WhileIs, LoopsEnd, EndsLeaves
    <2>2. AllLeave(b, a, RunLoop_body_10_Block_from_1, u, Returning(x)) BY <2>1, OuterIs, LastLeaves
    <2> QED BY <1>2, <2>2
  <1>6. Knows(M, s, Q, d, D, g, u, c2, r2, y2) /\ IsState(u)
    <2>1. Knows(M, s, Q, d, D, g, u, c2, r2, y2) BY <1>4, KnowsLess
    <2> QED BY <1>1, <2>1, SeenIn
  <1>7. PICK all, h1 : Puts(M, s, g, Q.fiber, Str(Name__running), Q.running, h1) /\ Owns(M, s, h1, Q.global, Str(Name_globalThis), all) /\ Puts(M, s, h1, all, Q.key, Q.before, k) BY DEF Restores
  <1>8. PICK i, e : /\ Place(M, s, d, D \cup {e.lex}, e) /\ Knows(M, s, Q, d, D \cup {e.lex}, g, i, c2, r2, y2) /\ \A z, p : AllLeave(i, e, RunLoop_body_10_Finally_from_1, z, p) => BlockLeaves(u, ctx, RunLoop_body_10_Finally, z, p) BY <1>1, <1>6, OuterIs, PlainBlock
  <1>9. PICK j : Leaves(i, e, RunLoop_body_10_Finally_1, j, GoOn) /\ Knows(M, s, Q, d, D \cup {e.lex}, h1, j, c2, r2, y2)
    <2>1. Constants(M, Q, i, e.lex) BY <1>8, SeenIn
    <2>2. Gives(i, e, RunLoop_body_10_Finally_1_of_value, i, Q.running) BY <2>1, OuterIs, GivesName DEF Constants
    <2> QED BY <1>1, <1>7, <1>8, <2>2, OuterIs, SetsThisGoes
  <1>10. PICK z : Leaves(j, e, RunLoop_body_10_Finally_2, z, GoOn) /\ At(M, s, k, z)
    <2>1. At(M, s, h1, j) /\ Constants(M, Q, j, e.lex) BY <1>8, <1>9, SeenIn
    <2>2. Gives(j, e, RunLoop_body_10_Finally_2_of_value, j, Q.before) BY <2>1, OuterIs, GivesName DEF Constants
    <2>3. Reaches(j, e.lex, Name_globalThis, Q.global) /\ Var(M, j, e.lex, Name_currentFiberTypeId, Q.key) BY <2>1 DEF Constants, Kit
    <2> QED BY <1>1, <1>7, <2>1, <2>2, <2>3, OuterIs, CurrentPut
  <1>11. BlockLeaves(u, ctx, RunLoop_body_10_Finally, z, GoOn)
    <2>1. AllLeave(i, e, RunLoop_body_10_Finally_from_1, z, GoOn) BY <1>9, <1>10, OuterIs, TwoLeave
    <2> QED BY <1>8, <2>1
  <1> QED BY <1>5, <1>6, <1>10, <1>11, OuterIs, TryFinally

\* While runLoop prepares: C and L are the variables that it has not declared yet.
Locals == {Name_prevFiber, Name_prevRunning, Name_yielding, Name_resuming, Name_current}
Early(M, s, Q, ctx, h, t, effect, C, L) ==
  At(M, s, h, t) /\ Kit(M, Q, t, ctx.lex) /\ Var(M, t, ctx.lex, Name_effect, effect) /\ (\A z \in C : Waits(t, ctx.lex, z, TRUE)) /\ \A z \in L : Waits(t, ctx.lex, z, FALSE)
Assignable(M, t, e, x, v) == Var(M, t, e, x, v) /\ Let(M, t, e, x, e)
LEMMA EarlyLater == ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW effect, NEW C, NEW L, NEW u, NEW g, OfCode(M, s, ctx.lex), Early(M, s, Q, ctx, h, t, effect, C, L), Later(M, t, u), At(M, s, g, u) PROVE Early(M, s, Q, ctx, g, u, effect, C, L)
  <1>1. IsState(t) /\ Shows(M, t, ctx.lex, u, ctx.lex, {}) /\ Local(M, ctx.lex) BY LaterShows DEF Early, At, OfCode
  <1>2. Kit(M, Q, u, ctx.lex) BY <1>1, KitShown DEF Early
  <1>3. Var(M, u, ctx.lex, Name_effect, effect) BY <1>1, VarStays DEF Early
  <1>4. \A z, k : Waits(t, ctx.lex, z, k) => Waits(u, ctx.lex, z, k) BY <1>1, LocalStays DEF Waits
  <1> QED BY <1>2, <1>3, <1>4 DEF Early
LEMMA EarlyDeclared == ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW effect, NEW C, NEW L, NEW w, NEW x \in Locals, Early(M, s, Q, ctx, h, t, effect, C, L), At(M, s, h, w), AllShow(M, t, w, {x}),
                              \A y, q : y # x /\ Waits(t, ctx.lex, y, q) => Waits(w, ctx.lex, y, q)
                       PROVE  Early(M, s, Q, ctx, h, w, effect, C \ {x}, L \ {x})
  <1>1. /\ Name_failCause # x /\ Name_Yield # x /\ Name_ExitTypeId # x /\ Name_evaluate # x /\ Name_hasProperty # x /\ Name_exitDie # x /\ Name_undefined # x /\ Name_String # x
        /\ Name_globalThis # x /\ Name_currentFiberTypeId # x /\ Name_effect # x BY RunLoop_Names DEF Locals
  <1>2. (\A v : This(t, ctx.lex, v) => This(w, ctx.lex, v)) /\ (\A z, q : z # x /\ Var(M, t, ctx.lex, z, q) => Var(M, w, ctx.lex, z, q)) /\ (\A z, o : z # x /\ Reaches(t, ctx.lex, z, o) => Reaches(w, ctx.lex, z, o)) BY DEF AllShow, Shows, Carries
  <1>3. Kit(M, Q, w, ctx.lex) BY <1>1, <1>2 DEF Early, Kit
  <1>4. Var(M, w, ctx.lex, Name_effect, effect) BY <1>1, <1>2 DEF Early
  <1> QED BY <1>3, <1>4 DEF Early
LEMMA HasLater == \A M, t, u, e, x, v : IsState(t) /\ Later(M, t, u) => (Var(M, t, e, x, v) => Var(M, u, e, x, v)) /\ (Assignable(M, t, e, x, v) => Assignable(M, u, e, x, v)) BY VarStays, LetLater DEF Assignable
LEMMA HasShown == \A M, t, w, e, x, y, v : AllShow(M, t, w, {x}) /\ y # x => (Var(M, t, e, y, v) => Var(M, w, e, y, v)) /\ (Assignable(M, t, e, y, v) => Assignable(M, w, e, y, v)) BY DEF AllShow, Shows, Carries, Assignable
LEMMA InsideShape == \A M, s, t : IsState(s) /\ Inside(M, s, t) => SameShape(s, t)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, IsState(s), Inside(M, s, t), NEW i \in 1..s.envs.size
               PROVE  i \in 1..t.envs.size /\ DOMAIN E(t, i) = DOMAIN E(s, i) /\ (\A k \in DOMAIN E(s, i) : k # "b" => E(t, i)[k] = E(s, i)[k]) /\ ("b" \in DOMAIN E(s, i) => DOMAIN E(t, i).b = DOMAIN E(s, i).b) BY DEF SameShape
  <1>1. SameVars(M, s, t, i) BY DEF Inside
  <1>2. i \in 1..t.envs.size
    <2>1. s.envs.size \in Nat /\ t.envs.size \in Nat /\ s.envs.size < t.envs.size BY Sizes DEF Inside
    <2> QED BY <2>1
  <1> QED BY <1>1, <1>2 DEF SameVars
\* The statements before the try.
LEMMA PreludeLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW effect, NEW r, NEW g, IsState(s), OfCode(M, s, ctx.lex), IsPropertyKey(Q.key), Early(M, s, Q, ctx, h, t, effect, {Name_prevFiber, Name_prevRunning}, {Name_yielding, Name_resuming, Name_current}), Prepares(M, s, Q, h, r, g)
  PROVE  \E u : /\ At(M, s, g, u) /\ Sight(M, Q, ctx.lex, u, ctx.lex, effect, r, Bool(FALSE)) /\ \A w, o : AllLeave(u, ctx, RunLoop_body_from_10, w, o) => AllLeave(t, ctx, RunLoop_body_from_1, w, o)
  <1> DEFINE e == ctx.lex
  <1>1. PICK all, h1, h2, h3 : /\ Owns(M, s, h, Q.global, Str(Name_globalThis), all) /\ Sees(M, s, h, all, Q.key, Q.before) /\ Puts(M, s, h, all, Q.key, Q.fiber, h1)
                               /\ Sees(M, s, h1, Q.fiber, Str(Name__running), Q.running) /\ Puts(M, s, h1, Q.fiber, Str(Name__running), Bool(TRUE), h2)
                               /\ Sees(M, s, h2, Q.fiber, Str(Name__autoYielded), r) /\ (IsTrue(r) \/ IsFalse(r)) /\ Puts(M, s, h2, Q.fiber, Str(Name__autoYielded), Bool(FALSE), h3)
                               /\ Puts(M, s, h3, Q.fiber, Str(Name_currentOpCount), IF IsTrue(r) THEN IntV(1) ELSE IntV(0), g) BY DEF Prepares
  <1>2. /\ Name_prevFiber # Name_prevRunning /\ Name_prevFiber # Name_yielding /\ Name_prevFiber # Name_resuming /\ Name_prevFiber # Name_current /\ Name_prevRunning # Name_yielding /\ Name_prevRunning # Name_resuming
        /\ Name_prevRunning # Name_current /\ Name_yielding # Name_resuming /\ Name_yielding # Name_current /\ Name_resuming # Name_current BY RunLoop_Names
  \* const prevFiber = globalThis[currentFiberTypeId]
  <1>3. PICK t1 : Leaves(t, ctx, RunLoop_body_1, t1, GoOn) /\ Early(M, s, Q, ctx, h, t1, effect, {Name_prevRunning}, {Name_yielding, Name_resuming, Name_current}) /\ Var(M, t1, e, Name_prevFiber, Q.before)
    <2>1. At(M, s, h, t) /\ Reaches(t, e, Name_globalThis, Q.global) /\ Var(M, t, e, Name_currentFiberTypeId, Q.key) /\ Waits(t, e, Name_prevFiber, TRUE) BY DEF Early, Kit
    <2>2. Points(t, ctx, RunLoop_body_1_BindingList_1_Initializer, t, all, Q.key) BY <1>1, <2>1, PreludeIs, CurrentPoints
    <2>3. Reads(t, all, Q.key, Q.before) BY <1>1, <2>1 DEF Sees
    <2>4. Gives(t, ctx, RunLoop_body_1_BindingList_1_Initializer, t, Q.before) BY <2>2, <2>3, GivesProperty
    <2>5. PICK w : /\ Leaves(t, ctx, RunLoop_body_1, w, GoOn) /\ At(M, s, h, w) /\ Var(M, w, e, Name_prevFiber, Q.before) /\ AllShow(M, t, w, {Name_prevFiber})
                   /\ (\A y, q : y # Name_prevFiber /\ Waits(t, e, y, q) => Waits(w, e, y, q)) BY <2>1, <2>4, PreludeIs, Declared
    <2>6. Early(M, s, Q, ctx, h, w, effect, {Name_prevFiber, Name_prevRunning} \ {Name_prevFiber}, {Name_yielding, Name_resuming, Name_current} \ {Name_prevFiber}) BY <2>5, EarlyDeclared DEF Locals
    <2>7. {Name_prevFiber, Name_prevRunning} \ {Name_prevFiber} = {Name_prevRunning} /\ {Name_yielding, Name_resuming, Name_current} \ {Name_prevFiber} = {Name_yielding, Name_resuming, Name_current} BY <1>2
    <2> QED BY <2>5, <2>6, <2>7
  \* globalThis[currentFiberTypeId] = this
  <1>4. PICK t2 : Leaves(t1, ctx, RunLoop_body_2, t2, GoOn) /\ Early(M, s, Q, ctx, h1, t2, effect, {Name_prevRunning}, {Name_yielding, Name_resuming, Name_current}) /\ Var(M, t2, e, Name_prevFiber, Q.before)
    <2>1. At(M, s, h, t1) /\ IsState(t1) /\ Reaches(t1, e, Name_globalThis, Q.global) /\ Var(M, t1, e, Name_currentFiberTypeId, Q.key) /\ This(t1, e, Q.fiber) BY <1>3 DEF Early, Kit, At
    <2>2. Gives(t1, ctx, RunLoop_body_2_of_value, t1, Q.fiber) BY <2>1, PreludeIs, GivesThis
    <2>3. PICK u : Leaves(t1, ctx, RunLoop_body_2, u, GoOn) /\ Later(M, t1, u) /\ At(M, s, h1, u) BY <1>1, <2>1, <2>2, PreludeIs, CurrentPut
    <2> QED BY <1>3, <2>1, <2>3, EarlyLater, HasLater
  \* const prevRunning = this._running
  <1>5. PICK t3 : Leaves(t2, ctx, RunLoop_body_3, t3, GoOn) /\ Early(M, s, Q, ctx, h1, t3, effect, {}, {Name_yielding, Name_resuming, Name_current}) /\ Var(M, t3, e, Name_prevFiber, Q.before) /\ Var(M, t3, e, Name_prevRunning, Q.running)
    <2>1. At(M, s, h1, t2) /\ This(t2, e, Q.fiber) /\ Waits(t2, e, Name_prevRunning, TRUE) BY <1>4 DEF Early, Kit
    <2>2. Reads(t2, Q.fiber, Str(Name__running), Q.running) BY <1>1, <2>1 DEF Sees
    <2>3. Gives(t2, ctx, RunLoop_body_3_BindingList_1_Initializer, t2, Q.running) BY <2>1, <2>2, PreludeIs, ThisGives
    <2>4. PICK w : /\ Leaves(t2, ctx, RunLoop_body_3, w, GoOn) /\ At(M, s, h1, w) /\ Var(M, w, e, Name_prevRunning, Q.running) /\ AllShow(M, t2, w, {Name_prevRunning})
                   /\ (\A y, q : y # Name_prevRunning /\ Waits(t2, e, y, q) => Waits(w, e, y, q)) BY <2>1, <2>3, PreludeIs, Declared
    <2>5. Early(M, s, Q, ctx, h1, w, effect, {Name_prevRunning} \ {Name_prevRunning}, {Name_yielding, Name_resuming, Name_current} \ {Name_prevRunning}) BY <1>4, <2>4, EarlyDeclared DEF Locals
    <2>6. {Name_prevRunning} \ {Name_prevRunning} = {} /\ {Name_yielding, Name_resuming, Name_current} \ {Name_prevRunning} = {Name_yielding, Name_resuming, Name_current} BY <1>2
    <2>7. Var(M, w, e, Name_prevFiber, Q.before) BY <1>2, <1>4, <2>4, HasShown
    <2> QED BY <2>4, <2>5, <2>6, <2>7
  \* this._running = true
  <1>6. PICK t4 : Leaves(t3, ctx, RunLoop_body_4, t4, GoOn) /\ Early(M, s, Q, ctx, h2, t4, effect, {}, {Name_yielding, Name_resuming, Name_current}) /\ Var(M, t4, e, Name_prevFiber, Q.before) /\ Var(M, t4, e, Name_prevRunning, Q.running)
    <2>1. At(M, s, h1, t3) /\ IsState(t3) /\ This(t3, e, Q.fiber) BY <1>5 DEF Early, Kit, At
    <2>2. Gives(t3, ctx, RunLoop_body_4_of_value, t3, Bool(TRUE)) BY PreludeIs, GivesBoolean
    <2>3. PICK u : Leaves(t3, ctx, RunLoop_body_4, u, GoOn) /\ Later(M, t3, u) /\ At(M, s, h2, u) BY <1>1, <2>1, <2>2, PreludeIs, ThisPut
    <2> QED BY <1>5, <2>1, <2>3, EarlyLater, HasLater
  \* let yielding = false
  <1>7. PICK t5 : /\ Leaves(t4, ctx, RunLoop_body_5, t5, GoOn) /\ Early(M, s, Q, ctx, h2, t5, effect, {}, {Name_resuming, Name_current}) /\ Var(M, t5, e, Name_prevFiber, Q.before) /\ Var(M, t5, e, Name_prevRunning, Q.running)
                  /\ Assignable(M, t5, e, Name_yielding, Bool(FALSE))
    <2>1. At(M, s, h2, t4) /\ Waits(t4, e, Name_yielding, FALSE) BY <1>6 DEF Early
    <2>2. Gives(t4, ctx, RunLoop_body_5_BindingList_1_Initializer, t4, Bool(FALSE)) BY PreludeIs, GivesBoolean
    <2>3. PICK w : /\ Leaves(t4, ctx, RunLoop_body_5, w, GoOn) /\ At(M, s, h2, w) /\ Var(M, w, e, Name_yielding, Bool(FALSE)) /\ AllShow(M, t4, w, {Name_yielding})
                   /\ (\A y, q : y # Name_yielding /\ Waits(t4, e, y, q) => Waits(w, e, y, q)) /\ Let(M, w, e, Name_yielding, e) BY <2>1, <2>2, PreludeIs, Declared
    <2>4. Early(M, s, Q, ctx, h2, w, effect, {} \ {Name_yielding}, {Name_yielding, Name_resuming, Name_current} \ {Name_yielding}) BY <1>6, <2>3, EarlyDeclared DEF Locals
    <2>5. {} \ {Name_yielding} = {} /\ {Name_yielding, Name_resuming, Name_current} \ {Name_yielding} = {Name_resuming, Name_current} BY <1>2
    <2>6. Var(M, w, e, Name_prevFiber, Q.before) /\ Var(M, w, e, Name_prevRunning, Q.running) BY <1>2, <1>6, <2>3, HasShown
    <2> QED BY <2>3, <2>4, <2>5, <2>6 DEF Assignable
  \* let resuming = this._autoYielded
  <1>8. PICK t6 : /\ Leaves(t5, ctx, RunLoop_body_6, t6, GoOn) /\ Early(M, s, Q, ctx, h2, t6, effect, {}, {Name_current}) /\ Var(M, t6, e, Name_prevFiber, Q.before) /\ Var(M, t6, e, Name_prevRunning, Q.running)
                  /\ Assignable(M, t6, e, Name_yielding, Bool(FALSE)) /\ Assignable(M, t6, e, Name_resuming, r)
    <2>1. At(M, s, h2, t5) /\ This(t5, e, Q.fiber) /\ Waits(t5, e, Name_resuming, FALSE) BY <1>7 DEF Early, Kit
    <2>2. Reads(t5, Q.fiber, Str(Name__autoYielded), r) BY <1>1, <2>1 DEF Sees
    <2>3. Gives(t5, ctx, RunLoop_body_6_BindingList_1_Initializer, t5, r) BY <2>1, <2>2, PreludeIs, ThisGives
    <2>4. PICK w : /\ Leaves(t5, ctx, RunLoop_body_6, w, GoOn) /\ At(M, s, h2, w) /\ Var(M, w, e, Name_resuming, r) /\ AllShow(M, t5, w, {Name_resuming})
                   /\ (\A y, q : y # Name_resuming /\ Waits(t5, e, y, q) => Waits(w, e, y, q)) /\ Let(M, w, e, Name_resuming, e) BY <2>1, <2>3, PreludeIs, Declared
    <2>5. Early(M, s, Q, ctx, h2, w, effect, {} \ {Name_resuming}, {Name_resuming, Name_current} \ {Name_resuming}) BY <1>7, <2>4, EarlyDeclared DEF Locals
    <2>6. {} \ {Name_resuming} = {} /\ {Name_resuming, Name_current} \ {Name_resuming} = {Name_current} BY <1>2
    <2>7. Var(M, w, e, Name_prevFiber, Q.before) /\ Var(M, w, e, Name_prevRunning, Q.running) /\ Assignable(M, w, e, Name_yielding, Bool(FALSE))
      <3>1. AllShow(M, t5, w, {Name_resuming}) /\ Name_prevFiber # Name_resuming /\ Name_prevRunning # Name_resuming /\ Name_yielding # Name_resuming BY <1>2, <2>4
      <3>2. Var(M, t5, e, Name_prevFiber, Q.before) /\ Var(M, t5, e, Name_prevRunning, Q.running) /\ Assignable(M, t5, e, Name_yielding, Bool(FALSE)) BY <1>7
      <3> QED BY <3>1, <3>2, HasShown
    <2> QED BY <2>4, <2>5, <2>6, <2>7 DEF Assignable
  \* this._autoYielded = false
  <1>9. PICK t7 : /\ Leaves(t6, ctx, RunLoop_body_7, t7, GoOn) /\ Early(M, s, Q, ctx, h3, t7, effect, {}, {Name_current}) /\ Var(M, t7, e, Name_prevFiber, Q.before) /\ Var(M, t7, e, Name_prevRunning, Q.running)
                  /\ Assignable(M, t7, e, Name_yielding, Bool(FALSE)) /\ Assignable(M, t7, e, Name_resuming, r)
    <2>1. At(M, s, h2, t6) /\ IsState(t6) /\ This(t6, e, Q.fiber) BY <1>8 DEF Early, Kit, At
    <2>2. Gives(t6, ctx, RunLoop_body_7_of_value, t6, Bool(FALSE)) BY PreludeIs, GivesBoolean
    <2>3. PICK u : Leaves(t6, ctx, RunLoop_body_7, u, GoOn) /\ Later(M, t6, u) /\ At(M, s, h3, u) BY <1>1, <2>1, <2>2, PreludeIs, ThisPut
    <2>4. Early(M, s, Q, ctx, h3, u, effect, {}, {Name_current}) BY <1>8, <2>3, EarlyLater
    <2> QED BY <1>8, <2>1, <2>3, <2>4, HasLater
  \* let current = effect
  <1>10. PICK t8 : /\ Leaves(t7, ctx, RunLoop_body_8, t8, GoOn) /\ At(M, s, h3, t8) /\ Kit(M, Q, t8, e) /\ Var(M, t8, e, Name_prevFiber, Q.before) /\ Var(M, t8, e, Name_prevRunning, Q.running)
                   /\ Assignable(M, t8, e, Name_yielding, Bool(FALSE)) /\ Assignable(M, t8, e, Name_resuming, r) /\ Assignable(M, t8, e, Name_current, effect)
    <2>1. At(M, s, h3, t7) /\ Var(M, t7, e, Name_effect, effect) /\ Waits(t7, e, Name_current, FALSE) BY <1>9 DEF Early
    <2>2. Gives(t7, ctx, RunLoop_body_8_BindingList_1_Initializer, t7, effect) BY <2>1, PreludeIs, GivesName
    <2>3. PICK w : /\ Leaves(t7, ctx, RunLoop_body_8, w, GoOn) /\ At(M, s, h3, w) /\ Var(M, w, e, Name_current, effect) /\ AllShow(M, t7, w, {Name_current})
                   /\ (\A y, q : y # Name_current /\ Waits(t7, e, y, q) => Waits(w, e, y, q)) /\ Let(M, w, e, Name_current, e) BY <2>1, <2>2, PreludeIs, Declared
    <2>4. Early(M, s, Q, ctx, h3, w, effect, {} \ {Name_current}, {Name_current} \ {Name_current}) BY <1>9, <2>3, EarlyDeclared DEF Locals
    <2>5. Var(M, w, e, Name_prevFiber, Q.before) /\ Var(M, w, e, Name_prevRunning, Q.running) /\ Assignable(M, w, e, Name_yielding, Bool(FALSE)) /\ Assignable(M, w, e, Name_resuming, r) BY <1>2, <1>9, <2>3, HasShown
    <2> QED BY <2>3, <2>4, <2>5 DEF Assignable, Early
  \* this.currentOpCount = resuming ? 1 : 0
  <1>11. PICK t9 : /\ Leaves(t8, ctx, RunLoop_body_9, t9, GoOn) /\ At(M, s, g, t9) /\ Kit(M, Q, t9, e) /\ Var(M, t9, e, Name_prevFiber, Q.before) /\ Var(M, t9, e, Name_prevRunning, Q.running)
                   /\ Assignable(M, t9, e, Name_yielding, Bool(FALSE)) /\ Assignable(M, t9, e, Name_resuming, r) /\ Assignable(M, t9, e, Name_current, effect)
    <2> DEFINE m == RunLoop_body_9_of_value
               v == IF IsTrue(r) THEN IntV(1) ELSE IntV(0)
    <2>1. IsState(t8) /\ This(t8, e, Q.fiber) /\ Var(M, t8, e, Name_resuming, r) BY <1>10 DEF Kit, At, Assignable
    <2>2. /\ m.type = "ConditionalExpression" /\ m.ShortCircuitExpression.type = "IdentifierReference" /\ m.ShortCircuitExpression.strict = TRUE /\ m.ShortCircuitExpression.name = Name_resuming
          /\ m.AssignmentExpression_a.type = "NumericLiteral" /\ m.AssignmentExpression_a.value = IntV(1) /\ m.AssignmentExpression_b.type = "NumericLiteral" /\ m.AssignmentExpression_b.value = IntV(0) BY RunLoop_Syntax
    <2>3. IsValue(IntV(0)) /\ IsValue(IntV(1)) BY WholeValue DEF IsWhole
    <2>4. Gives(t8, ctx, m, t8, v)
      <3>1. Gives(t8, ctx, m.ShortCircuitExpression, t8, r) BY <2>1, <2>2, GivesName
      <3>2. CASE IsTrue(r)
        <4>1. (IF ToBooleanValue(r) THEN m.AssignmentExpression_a ELSE m.AssignmentExpression_b) = m.AssignmentExpression_a BY <3>2 DEF IsTrue
        <4>2. Gives(t8, ctx, m.AssignmentExpression_a, t8, IntV(1)) BY <2>2, <2>3, GivesNumber
        <4> QED BY <2>2, <3>1, <3>2, <4>1, <4>2, GivesChosen
      <3>3. CASE IsFalse(r)
        <4>1. (IF ToBooleanValue(r) THEN m.AssignmentExpression_a ELSE m.AssignmentExpression_b) = m.AssignmentExpression_b /\ ~IsTrue(r) BY <3>3 DEF IsFalse, IsTrue
        <4>2. Gives(t8, ctx, m.AssignmentExpression_b, t8, IntV(0)) BY <2>2, <2>3, GivesNumber
        <4> QED BY <2>2, <3>1, <4>1, <4>2, GivesChosen
      <3> QED BY <1>1, <3>2, <3>3
    <2> HIDE DEF m, v
    <2>5. PICK u : Leaves(t8, ctx, RunLoop_body_9, u, GoOn) /\ Later(M, t8, u) /\ At(M, s, g, u) BY <1>1, <1>10, <2>1, <2>4, PreludeIs, ThisPut DEF m, v
    <2>6. Kit(M, Q, u, e)
      <3>1. Shows(M, t8, e, u, e, {}) BY <2>1, <2>5, LaterShows
      <3> QED BY <1>10, <3>1, KitShown
    <2> QED BY <1>10, <2>1, <2>5, <2>6, HasLater
  <1>12. Sight(M, Q, e, t9, e, effect, r, Bool(FALSE)) BY <1>11 DEF Sight, Constants, Lives, Holding, Assignable
  <1>13. ASSUME NEW w, NEW o, AllLeave(t9, ctx, RunLoop_body_from_10, w, o) PROVE AllLeave(t, ctx, RunLoop_body_from_1, w, o)
    <2>1. AllLeave(t8, ctx, RunLoop_body_from_9, w, o) BY <1>11, <1>13, RunLoopIs, RestLeave
    <2>2. AllLeave(t7, ctx, RunLoop_body_from_8, w, o) BY <1>10, <2>1, RunLoopIs, RestLeave
    <2>3. AllLeave(t6, ctx, RunLoop_body_from_7, w, o) BY <1>9, <2>2, RunLoopIs, RestLeave
    <2>4. AllLeave(t5, ctx, RunLoop_body_from_6, w, o) BY <1>8, <2>3, RunLoopIs, RestLeave
    <2>5. AllLeave(t4, ctx, RunLoop_body_from_5, w, o) BY <1>7, <2>4, RunLoopIs, RestLeave
    <2>6. AllLeave(t3, ctx, RunLoop_body_from_4, w, o) BY <1>6, <2>5, RunLoopIs, RestLeave
    <2>7. AllLeave(t2, ctx, RunLoop_body_from_3, w, o) BY <1>5, <2>6, RunLoopIs, RestLeave
    <2>8. AllLeave(t1, ctx, RunLoop_body_from_2, w, o) BY <1>4, <2>7, RunLoopIs, RestLeave
    <2> QED BY <1>3, <2>8, RunLoopIs, RestLeave
  <1> QED BY <1>11, <1>12, <1>13
LEMMA AllLeaveEnds == ASSUME NEW s, NEW ctx, NEW l, NEW t, NEW x, AllLeave(s, ctx, l, t, Returning(x)) PROVE AllEnd(s, ctx, l, t, x)
  <1>1. ASSUME NEW last PROVE IsValue(x) /\ Finishes_StatementListFrom(s, ctx, l, last) /\ StatementListFrom(s, ctx, l, last) = Returned(t, x)
    <2>1. PICK y : Returning(x) = Returning(y) /\ IsValue(y) /\ StatementListFrom(s, ctx, l, last) = Returned(t, y) BY WaysDiffer DEF AllLeave, Comes
    <2>2. x = y BY <2>1 DEF Returning
    <2> QED BY <2>1, <2>2 DEF AllLeave
  <1> QED BY <1>1 DEF AllEnd
THEOREM RunLoopActs ==
  ASSUME NEW M, NEW s, NEW Q, NEW f, NEW env, NEW effect, NEW r, NEW h0, NEW h1, NEW h2, NEW h, NEW x, IsState(s), Within(M, s), IsRunLoop(M, s, f, env, Q), IsValue(Q.fiber), IsValue(effect),
         Prepares(M, s, Q, h0, r, h1), RunsTo(M, s, Q, h1, effect, r, Bool(FALSE), h2, x), Restores(M, s, Q, h2, h)
  PROVE  Acts(M, s, h0, f, Q.fiber, <<effect>>, h, x)
  <1> DEFINE params == RunLoop_parameter_from_1
             C == {Name_prevFiber, Name_prevRunning}
             L == {Name_yielding, Name_resuming, Name_current}
  <1>1. ASSUME NEW t, At(M, s, h0, t) PROVE \E u : Calls(t, f, Q.fiber, <<effect>>, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. IsState(t) /\ t.objs = h0 /\ Within(M, t) /\ Reached(M, s, t) BY <1>1, Deeper, ReachedAt DEF At
    <2>2. Prepares(M, t, Q, h0, r, h1) /\ Restores(M, t, Q, h2, h) /\ RunsTo(M, t, Q, h1, effect, r, Bool(FALSE), h2, x)
      <3>1. Prepares(M, t, Q, h0, r, h1) BY <2>1 DEF Reached, Prepares
      <3>2. Restores(M, t, Q, h2, h) BY <2>1 DEF Reached, Restores
      <3> QED BY <2>1, <3>1, <3>2, RunsToToo
    <2>3. /\ IsFunction(t, f, params, RunLoop_body, env) /\ IsKit(Q) /\ IsPropertyKey(Q.key)
          /\ Var(M, t, env, Name_failCause, Q.failCause) /\ Var(M, t, env, Name_Yield, Q.yield) /\ Var(M, t, env, Name_ExitTypeId, Q.exitType) /\ Var(M, t, env, Name_evaluate, Q.evaluate)
          /\ Var(M, t, env, Name_hasProperty, Q.hasProperty) /\ Var(M, t, env, Name_exitDie, Q.exitDie) /\ Var(M, t, env, Name_undefined, Undefined) /\ Var(M, t, env, Name_currentFiberTypeId, Q.key)
      BY <1>1, Deeper, RunLoop_Syntax DEF IsRunLoop
    <2>4. Reaches(t, env, Name_String, Q.global) /\ Reaches(t, env, Name_globalThis, Q.global)
      <3>1. SameShape(s, t) BY <1>1, InsideShape DEF At
      <3> QED BY <3>1, ReachesSame DEF IsRunLoop
    <2>5. IsSeq(<<effect>>) /\ Arg(<<effect>>, 1) = effect BY OneArgument DEF Arg
    <2>6. PICK b, ctx : /\ At(M, t, h0, b) /\ At({}, t, h0, b) /\ IsContext(ctx) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, Q.fiber) /\ (\A y \in C : Waits(b, ctx.lex, y, TRUE)) /\ (\A y \in L : Waits(b, ctx.lex, y, FALSE))
                        /\ (\A i \in 1..Len(params) : IsValue(Arg(<<effect>>, i)) => Var(M, b, ctx.lex, NameOf(params[i]), Arg(<<effect>>, i)))
                        /\ (\A y, v : y \notin C \cup L /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, RunLoop_body.FunctionStatementList, u, v) => Calls(t, f, Q.fiber, <<effect>>, Ok(After(t, u), v)))
                        /\ IsEnv(b, ctx.lex) /\ E(b, ctx.lex).outer = env /\ DOMAIN E(b, ctx.lex).b = {NameOf(params[i]) : i \in 1..Len(params)} \cup C \cup L BY <2>1, <2>3, <2>5, RunLoop_Code, FunctionAt
    <2>7. Len(params) = 1 /\ NameOf(params[1]) = Name_effect BY RunLoop_Code
    <2>8. /\ (\A y \in {Name_failCause, Name_Yield, Name_ExitTypeId, Name_evaluate, Name_hasProperty, Name_exitDie, Name_undefined, Name_currentFiberTypeId, Name_String, Name_globalThis} : y \notin C \cup L /\ y # Name_effect) BY RunLoop_Names
    <2>9. \A y : (\A i \in 1..Len(params) : y # NameOf(params[i])) <=> y # Name_effect BY <2>7
    <2>10. Kit(M, Q, b, ctx.lex)
      <3>1. ASSUME NEW y \in {Name_String, Name_globalThis} PROVE Reaches(b, ctx.lex, y, Q.global)
        <4>1. SameShape(t, b) BY <2>1, <2>6, InsideShape DEF At
        <4>2. Reaches(b, env, y, Q.global) BY <2>4, <3>1, <4>1, ReachesSame
        <4>3. y \notin DOMAIN E(b, ctx.lex).b BY <2>6, <2>7, <2>8, <3>1
        <4>4. Outside(b, ctx.lex, y) BY <2>6, <4>3 DEF Outside, IsEnv
        <4> QED BY <2>6, <4>2, <4>4, ReachesInside
      <3>2. \A y, v : y \notin C \cup L /\ y # Name_effect /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v) BY <2>6, <2>9
      <3> HIDE DEF C, L
      <3> QED BY <2>3, <2>6, <2>8, <3>1, <3>2 DEF Kit
    <2>11. Early(M, t, Q, ctx, h0, b, effect, C, L)
      <3>1. Var(M, b, ctx.lex, Name_effect, effect) BY <2>5, <2>6, <2>7
      <3> QED BY <2>6, <2>10, <3>1 DEF Early
    <2>12. PICK b9 : /\ At(M, t, h1, b9) /\ Sight(M, Q, ctx.lex, b9, ctx.lex, effect, r, Bool(FALSE)) /\ \A w, o : AllLeave(b9, ctx, RunLoop_body_from_10, w, o) => AllLeave(b, ctx, RunLoop_body_from_1, w, o) BY <2>1, <2>2, <2>3, <2>6, <2>11, PreludeLeaves
    <2>13. Running(M, t, Q, ctx.lex, {ctx.lex}, ctx, h1, b9, effect, r, Bool(FALSE))
      <3>1. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>3, <2>6, Deeper, FunctionIsPlain
      <3>2. Place(M, t, ctx.lex, {ctx.lex}, ctx) BY <2>6, <3>1 DEF Place
      <3>3. Knows(M, t, Q, ctx.lex, {ctx.lex}, h1, b9, effect, r, Bool(FALSE)) BY <2>12 DEF Knows
      <3> QED BY <2>1, <3>2, <3>3 DEF Running
    <2>14. PICK u : Leaves(b9, ctx, RunLoop_body_10, u, Returning(x)) /\ At(M, t, h, u) BY <2>2, <2>3, <2>13, OuterLeaves
    <2>15. AllEnd(b, ctx, RunLoop_body.FunctionStatementList, u, x)
      <3>1. AllLeave(b9, ctx, RunLoop_body_from_10, u, Returning(x)) BY <2>14, RunLoopIs, LastLeaves
      <3>2. AllLeave(b, ctx, RunLoop_body_from_1, u, Returning(x)) BY <2>12, <3>1
      <3> QED BY <3>2, RunLoopIs, AllLeaveEnds
    <2>16. Calls(t, f, Q.fiber, <<effect>>, Ok(After(t, u), x)) BY <2>6, <2>14, <2>15
    <2> QED BY <2>1, <2>14, <2>16, AfterAt
  <1>2. IsValue(x) BY DEF RunsTo
  <1> QED BY <1>1, <1>2 DEF Acts
====
