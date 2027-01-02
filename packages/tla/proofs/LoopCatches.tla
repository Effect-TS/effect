---- MODULE LoopCatches ----
\* catch (error) { ... }, and the whole turn.
EXTENDS LoopSettles

LEMMA CatchIs == /\ RunLoop_body_10_Block_1_Statement_1.type = "TryStatement" /\ RunLoop_body_10_Block_1_Statement_1.Block = RunLoop_body_10_Block_1_Statement_1_Block /\ RunLoop_body_10_Block_1_Statement_1.Catch = RunLoop_body_10_Block_1_Statement_1_Catch /\ RunLoop_body_10_Block_1_Statement_1.Catch # None /\ RunLoop_body_10_Block_1_Statement_1.Finally = None
                 /\ RunLoop_body_10_Block_1_Statement_1.Catch.CatchParameter = RunLoop_body_10_Block_1_Statement_1_Catch_CatchParameter /\ RunLoop_body_10_Block_1_Statement_1.Catch.CatchParameter # None /\ RunLoop_body_10_Block_1_Statement_1.Catch.CatchParameter.type = "BindingIdentifier" /\ RunLoop_body_10_Block_1_Statement_1.Catch.CatchParameter.name = Name_error /\ RunLoop_body_10_Block_1_Statement_1.Catch.Block = RunLoop_body_10_Block_1_Statement_1_Catch_Block
                 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block.StatementList = RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1) = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1) = RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_2 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_2) = RunLoop_body_10_Block_1_Statement_1_Catch_Block_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_2) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, {}, {})
                 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1.type = "IfStatement" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1.Expression = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1.Statement_a = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1.Statement_b = None
                 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then.type = "Block" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then.StatementList = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1) = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_2
                 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_2 # <<>> /\ Head(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_2) = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2 /\ Tail(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_2) = <<>> /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1, {}, {})
  <1>1. IsCode(RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, {}, {}) /\ IsCode(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1, {}, {}) BY RunLoop_Known
  <1> QED BY <1>1, RunLoop_Syntax
\* hasProperty(current, evaluate)
LEMMA PropertyAsked ==
  ASSUME NEW M, NEW s, NEW Q, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW h1, NEW b, At(M, s, h, t), Constants(M, Q, t, ctx.lex), Holding(M, t, ctx.lex, c, r, y), Acts(M, s, h, Q.hasProperty, Undefined, <<c, Q.evaluate>>, h1, b)
  PROVE  \E u : Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of_UnaryExpression, u, b) /\ Later(M, t, u) /\ u.objs = h1
  <1> DEFINE l == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of_UnaryExpression_arg_from_1
             l2 == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of_UnaryExpression_arg_from_2
  <1>1. l # <<>> /\ Tail(l) = l2 /\ l2 # <<>> /\ Tail(l2) = <<>> BY RunLoop_Syntax
  <1>2. /\ Head(l).type = "IdentifierReference" /\ Head(l).strict = TRUE /\ Head(l).name = Name_current
        /\ Head(l2).type = "IdentifierReference" /\ Head(l2).strict = TRUE /\ Head(l2).name = Name_evaluate BY RunLoop_Syntax
  <1>3. Gives(t, ctx, Head(l), t, c) /\ Gives(t, ctx, Head(l2), t, Q.evaluate) BY <1>2, GivesName DEF Holding, Constants, Kit
  <1>4. GivesArgs(t, ctx, <<>>, <<c, Q.evaluate>>, t, <<c, Q.evaluate>>) BY ArgsNone
  <1>5. Append(<<c>>, Q.evaluate) = <<c, Q.evaluate>> /\ Append(<<>>, c) = <<c>> BY One, Two
  <1>6. GivesArgs(t, ctx, l2, <<c>>, t, <<c, Q.evaluate>>) BY <1>1, <1>2, <1>3, <1>4, <1>5, ArgsMore
  <1>7. GivesArgs(t, ctx, l, <<>>, t, <<c, Q.evaluate>>) BY <1>1, <1>2, <1>3, <1>5, <1>6, ArgsMore
  <1>8. Var(M, t, ctx.lex, Name_hasProperty, Q.hasProperty) /\ Name_hasProperty # N("eval") BY DEF Constants, Kit, Name_hasProperty, N
  <1>9. PICK u : Calls(t, Q.hasProperty, Undefined, <<c, Q.evaluate>>, Ok(u, b)) /\ Later(M, t, u) /\ u.objs = h1 /\ IsValue(b) BY DEF Acts
  <1>10. Gives(t, ctx, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of_UnaryExpression, u, b) BY <1>7, <1>8, <1>9, RunLoop_Syntax, GivesCall
  <1> QED BY <1>9, <1>10
\* return exitDie(`...${String(current)}`)
LEMMA InvalidReturns ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW string, NEW h3, NEW w, NEW g, NEW x, IsState(s), Place(M, s, d, D, ctx), Knows(M, s, Q, d, D, h, t, c, r, y),
         Owns(M, s, h, Q.global, Str(Name_String), string), Acts(M, s, h, string, Undefined, <<c>>, h3, Str(w)), Acts(M, s, h3, Q.exitDie, Undefined, <<Str(NotValid(w))>>, g, x)
  PROVE  \E u : Leaves(t, ctx, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2, u, Returning(x)) /\ Knows(M, s, Q, d, D, g, u, c, r, y)
  <1> DEFINE call == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of
             args == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_from_1
             text == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1
             str == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_1
  <1>1. At(M, s, h, t) /\ Constants(M, Q, t, ctx.lex) /\ Holding(M, t, ctx.lex, c, r, y) BY SeenIn
  <1>2. PICK u : Calls(t, string, Undefined, <<c>>, Ok(u, Str(w))) /\ Later(M, t, u) /\ u.objs = h3 BY <1>1 DEF Acts
  <1>3. Gives(t, ctx, str, u, Str(w))
    <2>1. PICK q : Refers(t, ctx.lex, Name_String, q, string)
      <3>1. Reaches(t, ctx.lex, Name_String, Q.global) /\ HasOwn(t, Q.global, Str(Name_String), string) /\ IsValue(string) BY <1>1 DEF Constants, Kit, Owns
      <3> QED BY <3>1, ReachesRefers
    <2>2. str.type = "CallExpression" /\ str.isTail = FALSE /\ str.CallExpression.type = "IdentifierReference" /\ str.CallExpression.strict = TRUE /\ str.CallExpression.name = Name_String /\ str.Arguments = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_1_arg_from_1 BY RunLoop_Syntax
    <2>3. GivesArgs(t, ctx, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_1_arg_from_1, <<>>, t, <<c>>)
      <3> DEFINE l == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_1_arg_from_1
      <3>1. l # <<>> /\ Tail(l) = <<>> /\ Head(l).type = "IdentifierReference" /\ Head(l).strict = TRUE /\ Head(l).name = Name_current BY RunLoop_Syntax
      <3>2. Gives(t, ctx, Head(l), t, c) BY <1>1, <3>1, GivesName DEF Holding
      <3> QED BY <3>1, <3>2, ArgsOne
    <2>4. Name_String # N("eval") BY DEF Name_String, N
    <2>5. Finishes_Evaluate(t, ctx, str) /\ Evaluate(t, ctx, str) = Ok(u, Str(w)) BY <1>2, <2>1, <2>2, <2>3, <2>4, NamedCallRuns
    <2>6. IsValue(Str(w)) BY DEF IsValue, Str
    <2> QED BY <2>5, <2>6, GivesPlain
  <1>4. Gives(t, ctx, text, u, Str(NotValid(w)))
    <2>1. /\ text.type = "TemplateLiteral" /\ text.ExpressionList = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_from_1 /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_from_1 # <<>> /\ Tail(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_from_1) = <<>>
          /\ Head(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2_of_arg_1_ExpressionList_from_1) = str BY RunLoop_Syntax
    <2>2. text.TemplateCookedList[1] \o w \o text.TemplateCookedList[2] = NotValid(w) BY RunLoop_Syntax DEF NotValid
    <2> QED BY <1>3, <2>1, <2>2, GivesTemplate
  <1>5. GivesArgs(t, ctx, args, <<>>, u, <<Str(NotValid(w))>>)
    <2>1. args # <<>> /\ Tail(args) = <<>> /\ Head(args) = text /\ text.type = "TemplateLiteral" BY RunLoop_Syntax
    <2> QED BY <1>4, <2>1, ArgsOne
  <1>6. At(M, s, h3, u) BY <1>1, <1>2, AtStays
  <1>7. PICK z : Calls(u, Q.exitDie, Undefined, <<Str(NotValid(w))>>, Ok(z, x)) /\ Later(M, u, z) /\ z.objs = g /\ IsValue(x) BY <1>6 DEF Acts
  <1>8. Gives(t, ctx, call, z, x)
    <2>1. call.type = "CallExpression" /\ call.isTail = FALSE /\ call.CallExpression.type = "IdentifierReference" /\ call.CallExpression.strict = TRUE /\ call.CallExpression.name = Name_exitDie /\ call.Arguments = args BY RunLoop_Syntax
    <2>2. Var(M, t, ctx.lex, Name_exitDie, Q.exitDie) /\ Name_exitDie # N("eval") BY <1>1 DEF Constants, Kit, Name_exitDie, N
    <2> QED BY <1>5, <1>7, <2>1, <2>2, GivesCall
  <1>9. Knows(M, s, Q, d, D, g, z, c, r, y)
    <2>1. Knows(M, s, Q, d, D, h3, u, c, r, y) BY <1>2, KnowsLater
    <2> QED BY <1>7, <2>1, KnowsLater
  <1>10. RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2.type = "ReturnStatement" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2.Expression = call /\ call # None BY RunLoop_Syntax
  <1>11. IsPlain(z, ctx) BY <1>9 DEF Place, Knows
  <1> QED BY <1>8, <1>9, <1>10, <1>11, ReturnEnds, EndsLeaves
THEOREM RecoverLeaves ==
  ASSUME NEW M, NEW s, NEW Q, NEW d, NEW D, NEW ctx, NEW h, NEW t, NEW c, NEW r, NEW y, NEW e, NEW o, NEW g, NEW c2, Running(M, s, Q, d, D, ctx, h, t, c, r, y), IsValue(e), Recovers(M, s, Q, h, c, e, o, g, c2)
  PROVE  \E u : Caught(t, ctx, RunLoop_body_10_Block_1_Statement_1.Catch, e, u, o) /\ Knows(M, s, Q, d, D, g, u, c2, r, y)
  <1>1. IsState(s) /\ Within(M, s) /\ Place(M, s, d, D, ctx) /\ Knows(M, s, Q, d, D, h, t, c, r, y) /\ At(M, s, h, t) /\ IsContext(ctx) /\ ctx.lex \in D BY DEF Running, Place, Knows
  <1>2. PICK q, a : InCatch(M, s, h, t, ctx, RunLoop_body_10_Block_1_Statement_1.Catch, Name_error, e, q, a) BY <1>1, CatchIs, CatchAt
  <1>3. /\ At(M, s, h, q) /\ IsContext(a) /\ a.fn = ctx.fn /\ OfCode(M, s, a.lex) /\ Shows(M, t, ctx.lex, q, a.lex, {Name_error}) /\ Var(M, q, a.lex, Name_error, e) /\ AllShow(M, t, q, {Name_error})
        /\ \A u, p : BlockLeaves(q, a, RunLoop_body_10_Block_1_Statement_1.Catch.Block, u, p) => Caught(t, ctx, RunLoop_body_10_Block_1_Statement_1.Catch, e, u, p) BY <1>2 DEF InCatch, AllShow
  <1>4. Apart({Name_error}) BY NamesDiffer DEF Apart
  <1> DEFINE A == D \cup {a.lex}
  <1>5. Knows(M, s, Q, d, A, h, q, c, r, y) BY <1>1, <1>3, <1>4, KnowsInside
  <1>6. Place(M, s, d, A, a)
    <2>1. \A k, w : At(M, s, k, w) => IsPlain(w, a) BY <1>1, <1>3 DEF Place, IsPlain, FunctionKindOf
    <2> QED BY <1>1, <1>3, <2>1 DEF Place
  <1> HIDE DEF A
  <1>7. PICK b, f : /\ Place(M, s, d, A \cup {f.lex}, f) /\ Knows(M, s, Q, d, A \cup {f.lex}, h, b, c, r, y) /\ Shows(M, q, a.lex, b, f.lex, {})
                    /\ \A u, p : AllLeave(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, u, p) => BlockLeaves(q, a, RunLoop_body_10_Block_1_Statement_1_Catch_Block, u, p) BY <1>1, <1>5, <1>6, CatchIs, PlainBlock
  <1> DEFINE F == A \cup {f.lex}
  <1> HIDE DEF F
  <1>8. Place(M, s, d, F, f) /\ Knows(M, s, Q, d, F, h, b, c, r, y) /\ Var(M, b, f.lex, Name_error, e) /\ At(M, s, h, b) /\ IsState(b) /\ Constants(M, Q, b, f.lex) /\ Holding(M, b, f.lex, c, r, y)
    <2>1. Place(M, s, d, F, f) /\ Knows(M, s, Q, d, F, h, b, c, r, y) BY <1>7 DEF F
    <2>2. Var(M, b, f.lex, Name_error, e) BY <1>3, <1>7 DEF Shows, Carries
    <2>3. At(M, s, h, b) /\ IsState(b) /\ Constants(M, Q, b, f.lex) /\ Holding(M, b, f.lex, c, r, y) BY <2>1, SeenIn
    <2> QED BY <2>1, <2>2, <2>3
  <1>9. PICK h1, v : /\ Acts(M, s, h, Q.hasProperty, Undefined, <<c, Q.evaluate>>, h1, v)
                     /\ \/ IsTrue(v) /\ o = GoOn /\ Acts(M, s, h1, Q.exitDie, Undefined, <<e>>, g, c2)
                        \/ /\ IsFalse(v) /\ c2 = c
                           /\ \E stack, h2, string, h3, w, x : /\ Sees(M, s, h1, Q.fiber, Str(Name__stack), stack) /\ Puts(M, s, h1, stack, Str(Name_length), IntV(0), h2) /\ Owns(M, s, h2, Q.global, Str(Name_String), string)
                                                               /\ Acts(M, s, h2, string, Undefined, <<c>>, h3, Str(w)) /\ Acts(M, s, h3, Q.exitDie, Undefined, <<Str(NotValid(w))>>, g, x) /\ o = Returning(x) BY DEF Recovers
  <1>10. PICK b1 : Gives(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of_UnaryExpression, b1, v) /\ Later(M, b, b1) /\ b1.objs = h1 BY <1>8, <1>9, PropertyAsked
  <1>11. Knows(M, s, Q, d, F, h1, b1, c, r, y) /\ Var(M, b1, f.lex, Name_error, e)
    <2>1. Knows(M, s, Q, d, F, h1, b1, c, r, y) BY <1>1, <1>8, <1>10, KnowsLater
    <2> QED BY <1>8, <1>10, <2>1, VarStays
  <1>12. RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of.type = "UnaryExpression" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of.operator = "!" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of.UnaryExpression = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of_UnaryExpression BY RunLoop_Syntax
  <1>13. \E u : AllLeave(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, u, o) /\ Knows(M, s, Q, d, F, g, u, c2, r, y)
    \* current = exitDie(error)
    <2>1. CASE IsTrue(v) /\ o = GoOn /\ Acts(M, s, h1, Q.exitDie, Undefined, <<e>>, g, c2)
      <3>1. Leaves(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1, b1, GoOn)
        <4>1. Gives(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of, b1, Bool(FALSE)) BY <1>10, <1>12, <2>1, NotTrue
        <4> QED BY <4>1, BoolIs, CatchIs, IfFalseGoes, GoesLeaves
      <3>2. RunLoop_body_10_Block_1_Statement_1_Catch_Block_2_of_value.type = "CallExpression" BY RunLoop_Syntax
      <3>3. SetsVar(RunLoop_body_10_Block_1_Statement_1_Catch_Block_2, Name_current, RunLoop_body_10_Block_1_Statement_1_Catch_Block_2_of_value)
        <4>1. IsAnonymousFunctionDefinition(RunLoop_body_10_Block_1_Statement_1_Catch_Block_2_of_value) = FALSE BY <3>2, NoFunction
        <4> QED BY <4>1, RunLoop_Syntax DEF SetsVar
      <3>4. Yields(M, b1, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_2_of_value, GoOn, g, c2)
        <4>1. At(M, s, h1, b1) /\ Constants(M, Q, b1, f.lex) BY <1>8, <1>11, SeenIn
        <4>2. GivesArgs(b1, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_2_of_value_arg_from_1, <<>>, b1, <<e>>) BY <1>11, RunLoop_Syntax, GivesName, ArgsOne
        <4>3. Name_exitDie # N("eval") BY DEF Name_exitDie, N
        <4>4. Runs(M, s, h1, Q.exitDie, Undefined, <<e>>, GoOn, g, c2) BY <2>1 DEF Runs
        <4> QED BY <4>1, <4>2, <4>3, <4>4, RunLoop_Syntax, CallYields DEF Constants, Kit
      <3>5. PICK u : Leaves(b1, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_2, u, GoOn) /\ Knows(M, s, Q, d, F, g, u, c2, r, y) BY <1>1, <1>8, <1>11, <3>3, <3>4, NamesDiffer, SetsVarLeaves DEF Else
      <3> QED BY <2>1, <3>1, <3>5, CatchIs, TwoLeave
    \* this._stack.length = 0; return exitDie(...)
    <2>2. ASSUME NEW stack, NEW h2, NEW string, NEW h3, NEW w, NEW x, IsFalse(v), c2 = c, Sees(M, s, h1, Q.fiber, Str(Name__stack), stack), Puts(M, s, h1, stack, Str(Name_length), IntV(0), h2), Owns(M, s, h2, Q.global, Str(Name_String), string),
                 Acts(M, s, h2, string, Undefined, <<c>>, h3, Str(w)), Acts(M, s, h3, Q.exitDie, Undefined, <<Str(NotValid(w))>>, g, x), o = Returning(x)
          PROVE  \E u : AllLeave(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, u, o) /\ Knows(M, s, Q, d, F, g, u, c2, r, y)
      <3>1. Gives(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_of, b1, Bool(TRUE)) BY <1>10, <1>12, <2>2, NotFalse
      <3>2. PICK i, k : /\ Place(M, s, d, F \cup {k.lex}, k) /\ Knows(M, s, Q, d, F \cup {k.lex}, h1, i, c, r, y)
                        /\ \A u, p : AllLeave(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1, u, p) => Leaves(b1, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then, u, p) BY <1>1, <1>8, <1>11, CatchIs, PlainBlock
      <3>3. PICK j : Leaves(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1, j, GoOn) /\ Knows(M, s, Q, d, F \cup {k.lex}, h2, j, c, r, y)
        <4> DEFINE to == RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of_to
        <4>1. At(M, s, h1, i) /\ Constants(M, Q, i, k.lex) BY <3>2, SeenIn
        <4>2. PICK j : Writes(i, stack, Str(Name_length), IntV(0), j) /\ Later(M, i, j) /\ j.objs = h2 BY <2>2, <4>1 DEF Puts
        <4>3. ThisField(RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of_to_object, Name__stack) BY RunLoop_Syntax DEF ThisField
        <4>4. Reads(i, Q.fiber, Str(Name__stack), stack) BY <2>2, <4>1 DEF Sees
        <4>5. Gives(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of_to_object, i, stack) BY <4>1, <4>3, <4>4, ThisGives DEF Constants, Kit
        <4>6. Points(i, k, to, i, stack, Str(Name_length)) BY <4>5, RunLoop_Syntax, PointsName
        <4>7. Gives(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of_value, i, IntV(0))
          <5>1. IsValue(IntV(0)) BY WholeValue DEF IsWhole
          <5> QED BY <5>1, RunLoop_Syntax, GivesNumber
        <4>8. /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of.type = "AssignmentExpression" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of.AssignmentOperator = "=" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of.LeftHandSideExpression = to /\ to.type = "MemberExpression" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of.AssignmentExpression = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of_value
              /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1.type = "ExpressionStatement" /\ RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1.Expression = RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of BY RunLoop_Syntax
        <4>9. Gives(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1_of, j, IntV(0)) BY <4>2, <4>6, <4>7, <4>8, GivesWritten
        <4>10. Leaves(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_1, j, GoOn) BY <4>8, <4>9, ExpressionGoes, GoesLeaves
        <4> QED BY <1>1, <3>2, <4>2, <4>10, KnowsLater
      <3>4. PICK u : Leaves(j, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_2, u, Returning(x)) /\ Knows(M, s, Q, d, F \cup {k.lex}, g, u, c, r, y) BY <1>1, <2>2, <3>2, <3>3, InvalidReturns
      <3>5. AllLeave(i, k, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then_from_1, u, o) BY <2>2, <3>3, <3>4, CatchIs, TwoLeave
      <3>6. Leaves(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1, u, o)
        <4>1. Leaves(b1, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_1_then, u, o) BY <3>2, <3>5
        <4> QED BY <3>1, <4>1, BoolIs, CatchIs, IfTrueLeaves
      <3>7. AllLeave(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, u, o) BY <2>2, <3>6, WaysDiffer, CatchIs, FirstLeaves
      <3> QED BY <2>2, <3>4, <3>7, KnowsLess
    <2> QED BY <1>9, <2>1, <2>2
  <1>14. PICK u : AllLeave(b, f, RunLoop_body_10_Block_1_Statement_1_Catch_Block_from_1, u, o) /\ Knows(M, s, Q, d, F, g, u, c2, r, y) BY <1>13
  <1>15. Caught(t, ctx, RunLoop_body_10_Block_1_Statement_1.Catch, e, u, o)
    <2>1. BlockLeaves(q, a, RunLoop_body_10_Block_1_Statement_1_Catch_Block, u, o) BY <1>7, <1>14
    <2> QED BY <1>3, <2>1, CatchIs
  <1>16. Knows(M, s, Q, d, D, g, u, c2, r, y)
    <2>1. Knows(M, s, Q, d, A, g, u, c2, r, y) BY <1>14, KnowsLess DEF F
    <2> QED BY <2>1, KnowsLess DEF A
  <1> QED BY <1>15, <1>16
====
