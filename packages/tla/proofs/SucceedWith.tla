---- MODULE SucceedWith ----
\* fiber.succeedWith(value) counts an operation. Every 32nd time it gives the exit for the value, so that
\* functions of frames that call each other this way do not nest deeper. Otherwise the value goes on at once.
EXTENDS HandOn, Numbers, SucceedWithCode

\* What it can use: the names contA, exitSucceed and maxInlineSteps, which is 32.
IsSucceedWith(M, s, f, env, contA, exitSucceed) ==
  IsFunction(s, f, SucceedWith.UniqueFormalParameters, SucceedWith.FunctionBody, env) /\ Var(M, s, env, Name_contA, contA) /\ Var(M, s, env, Name_exitSucceed, exitSucceed) /\ Var(M, s, env, Name_maxInlineSteps, IntV(32)) /\ IsPropertyKey(contA)
LEMMA SucceedWithHandsOn == IsHandOn(SucceedWith_body_from_2, SucceedWith_body_2_BindingList_1_Initializer_callee_object)
  <1>1. /\ SucceedWith_body_3_of_then_arg_2 = SucceedWith_body_2_BindingList_1_Initializer_callee_object /\ SucceedWith_body_3_of_else_callee_object = SucceedWith_body_2_BindingList_1_Initializer_callee_object
    BY DEF SucceedWith_body_3_of_then_arg_2, SucceedWith_body_3_of_else_callee_object, SucceedWith_body_2_BindingList_1_Initializer_callee_object
  <1> QED BY <1>1, SucceedWith_Syntax DEF IsHandOn, MethodOf, Ident
\* (++this.currentOpCount & (maxInlineSteps - 1)) === 0
LEMMA Counted ==
  ASSUME NEW M, NEW t, NEW ctx, NEW fiber, NEW i \in Nat, NEW u, IsWhole(i), IsWhole(i + 1), This(t, ctx.lex, fiber), Var(M, u, ctx.lex, Name_maxInlineSteps, IntV(32)),
         Reads(t, fiber, Str(Name_currentOpCount), IntV(i)), Writes(t, fiber, Str(Name_currentOpCount), IntV(i + 1), u)
  PROVE  Gives(t, ctx, SucceedWith_body_1_of, u, Bool((i + 1) % 32 = 0))
  <1> DEFINE and == SucceedWith_body_1_of_EqualityExpression_of
             less == SucceedWith_body_1_of_EqualityExpression_of_B_of
  <1>1. IsWhole(0) /\ IsWhole(1) /\ IsWhole(31) /\ IsWhole(32) /\ IsWhole((i + 1) % 32) /\ i + 1 \in Nat /\ 32 - 1 = 31 BY DEF IsWhole
  <1>2. Gives(t, ctx, SucceedWith_body_1_of_EqualityExpression_of_A, u, IntV(i + 1))
    <2>1. Points(t, ctx, SucceedWith_body_1_of_EqualityExpression_of_A_UnaryExpression, t, fiber, Str(Name_currentOpCount)) BY SucceedWith_Syntax, GivesThis, PointsName
    <2> QED BY <2>1, SucceedWith_Syntax, GivesIncreased
  <1>3. Gives(u, ctx, SucceedWith_body_1_of_EqualityExpression_of_B, u, IntV(31))
    <2>1. Gives(u, ctx, SucceedWith_body_1_of_EqualityExpression_of_B_of_AdditiveExpression, u, IntV(32)) BY SucceedWith_Syntax, GivesName
    <2>2. Gives(u, ctx, SucceedWith_body_1_of_EqualityExpression_of_B_of_MultiplicativeExpression, u, IntV(1)) BY <1>1, SucceedWith_Syntax, WholeValue, GivesNumber
    <2>3. Gives(u, ctx, less, u, IntV(32 - 1)) BY <1>1, <2>1, <2>2, SucceedWith_Syntax, GivesLess
    <2>4. Gives(u, ctx, less, u, IntV(31)) BY <1>1, <2>3
    <2> QED BY <2>4, SucceedWith_Syntax, GivesInside
  <1>4. Gives(t, ctx, SucceedWith_body_1_of_EqualityExpression, u, IntV((i + 1) % 32))
    <2>1. Gives(t, ctx, and, u, IntV((i + 1) % 32)) BY <1>1, <1>2, <1>3, SucceedWith_Syntax, GivesMasked
    <2> QED BY <2>1, SucceedWith_Syntax, GivesInside
  <1>5. Gives(u, ctx, SucceedWith_body_1_of_RelationalExpression, u, IntV(0)) BY <1>1, SucceedWith_Syntax, WholeValue, GivesNumber
  <1>6. IsStrictlyEqual(IntV((i + 1) % 32), IntV(0)) = ((i + 1) % 32 = 0) BY <1>1, WholeEqual
  <1> QED BY <1>4, <1>5, <1>6, SucceedWith_Syntax, GivesEqual
\* Every 32nd time: return exitSucceed(value)
LEMMA GivesExit ==
  ASSUME NEW M, NEW s, NEW g1, NEW t, NEW ctx, NEW value, NEW exitSucceed, NEW h, NEW x, IsState(s), Within(M, s), At(M, s, g1, t), IsContext(ctx), \A k, w : At(M, s, k, w) => IsPlain(w, ctx),
         Var(M, t, ctx.lex, Name_value, value), Var(M, t, ctx.lex, Name_exitSucceed, exitSucceed), Acts(M, s, g1, exitSucceed, Undefined, <<value>>, h, x)
  PROVE  \E u : Ends(t, ctx, SucceedWith_body_1_then, u, x) /\ At(M, s, h, u)
  <1> DEFINE n == SucceedWith_body_1_then
             l == SucceedWith_body_1_then_from_1
  <1>1. PICK b, c : /\ At(M, s, g1, b) /\ Later({}, t, b) /\ IsContext(c) /\ c.fn = ctx.fn /\ Carries(M, t, ctx.lex, b, c.lex, {} \cup {}) /\ RunsAs(b, c, l, t, ctx, n)
    <2>1. IsCode(l, {}, {}) /\ n.type = "Block" /\ n.StatementList = l /\ l # <<>> BY SucceedWith_Known
    <2> QED BY <2>1, BlockAt
  <1>2. Var(M, b, c.lex, Name_value, value) /\ Var(M, b, c.lex, Name_exitSucceed, exitSucceed) BY <1>1 DEF Carries
  <1>3. PICK u : Calls(b, exitSucceed, Undefined, <<value>>, Ok(u, x)) /\ Later(M, b, u) /\ u.objs = h /\ IsValue(x) BY <1>1 DEF Acts
  <1>4. Gives(b, c, SucceedWith_body_1_then_1_of, u, x)
    <2>1. Gives(b, c, SucceedWith_body_1_then_1_of_arg_1, b, value) BY <1>2, SucceedWith_Syntax, GivesName
    <2>2. GivesArgs(b, c, SucceedWith_body_1_then_1_of_arg_from_1, <<>>, b, <<value>>) BY <2>1, SucceedWith_Syntax, ArgsOne
    <2>3. Name_exitSucceed # N("eval") BY DEF Name_exitSucceed, N
    <2> QED BY <1>2, <1>3, <2>2, <2>3, SucceedWith_Syntax, GivesCall
  <1>5. At(M, s, h, u) BY <1>1, <1>3, AtStays
  <1>6. IsPlain(u, c)
    <2>1. IsPlain(u, ctx) BY <1>5
    <2> QED BY <1>1, <2>1 DEF IsPlain, FunctionKindOf
  <1>7. AllEnd(b, c, l, u, x) BY <1>4, <1>6, SucceedWith_Syntax, ReturnEnds, FirstEnds
  <1> QED BY <1>1, <1>5, <1>7 DEF RunsAs
THEOREM SucceedWithActs ==
  ASSUME NEW M, NEW s, NEW g, NEW f, NEW env, NEW contA, NEW exitSucceed, NEW fiber, NEW value, NEW i \in Nat, NEW g1, NEW h, NEW x, IsState(s), Within(M, s), IsSucceedWith(M, s, f, env, contA, exitSucceed), IsValue(value),
         IsWhole(i), IsWhole(i + 1), Sees(M, s, g, fiber, Str(Name_currentOpCount), IntV(i)), Puts(M, s, g, fiber, Str(Name_currentOpCount), IntV(i + 1), g1),
         (i + 1) % 32 = 0 => Acts(M, s, g1, exitSucceed, Undefined, <<value>>, h, x),
         (i + 1) % 32 # 0 => \E getCont, g2, cont : Sees(M, s, g1, fiber, Str(Name_getCont), getCont) /\ Acts(M, s, g1, getCont, fiber, <<contA>>, g2, cont) /\ HandsOver(M, s, g2, cont, contA, exitSucceed, value, fiber, h, x)
  PROVE  Acts(M, s, g, f, fiber, <<value>>, h, x)
  <1> DEFINE list == SucceedWith_body_from_1
             params == SucceedWith_parameter_from_1
             p == SucceedWith_body_2_BindingList_1_Initializer_callee_object
             given == <<value>>
  <1>1. ASSUME NEW t, At(M, s, g, t) PROVE \E u : Calls(t, f, fiber, given, Ok(u, x)) /\ Later(M, t, u) /\ u.objs = h
    <2>1. /\ IsState(t) /\ t.objs = g /\ Within(M, t) /\ IsFunction(t, f, params, SucceedWith_body, env) /\ SucceedWith_body.FunctionStatementList = list
          /\ Var(M, t, env, Name_contA, contA) /\ Var(M, t, env, Name_exitSucceed, exitSucceed) /\ Var(M, t, env, Name_maxInlineSteps, IntV(32)) /\ IsPropertyKey(contA)
      BY <1>1, Deeper, SucceedWith_Syntax DEF At, IsSucceedWith
    <2>2. Sees(M, t, g, fiber, Str(Name_currentOpCount), IntV(i)) /\ Puts(M, t, g, fiber, Str(Name_currentOpCount), IntV(i + 1), g1) BY <1>1, Deeper
    <2>3. IsValue(fiber) /\ IsSeq(given) /\ Arg(given, 1) = value BY <1>1, ReadsOfObject, OneArgument DEF Sees, IsIn, Arg
    <2>4. PICK b, ctx : /\ At(M, t, g, b) /\ IsContext(ctx) /\ ctx.fn = f /\ OfCode(M, t, ctx.lex) /\ This(b, ctx.lex, fiber) /\ (\A y \in {Name_cont} : Waits(b, ctx.lex, y, TRUE))
                        /\ (\A j \in 1..Len(params) : IsValue(Arg(given, j)) => Var(M, b, ctx.lex, NameOf(params[j]), Arg(given, j)))
                        /\ (\A y, v : y \notin {Name_cont} \cup {} /\ (\A j \in 1..Len(params) : y # NameOf(params[j])) /\ Var(M, t, env, y, v) => Var(M, b, ctx.lex, y, v))
                        /\ (\A u, k, v : At(M, t, k, u) /\ AllEnd(b, ctx, list, u, v) => Calls(t, f, fiber, given, Ok(After(t, u), v))) BY <2>1, <2>3, SucceedWith_Code, FunctionAt
    <2>5. /\ Waits(b, ctx.lex, Name_cont, TRUE) /\ Var(M, b, ctx.lex, Name_value, value)
          /\ Var(M, b, ctx.lex, Name_contA, contA) /\ Var(M, b, ctx.lex, Name_exitSucceed, exitSucceed) /\ Var(M, b, ctx.lex, Name_maxInlineSteps, IntV(32)) BY <2>1, <2>3, <2>4, SucceedWith_Code, SucceedWith_Names
    <2>6. \A k, w : At(M, t, k, w) => IsPlain(w, ctx) BY <2>1, <2>4, Deeper, FunctionIsPlain
    <2>7. PICK c : Writes(b, fiber, Str(Name_currentOpCount), IntV(i + 1), c) /\ Later(M, b, c) /\ c.objs = g1 BY <2>2, <2>4 DEF Puts
    <2>8. At(M, t, g1, c) /\ Carries(M, b, ctx.lex, c, ctx.lex, {}) BY <2>1, <2>4, <2>7, AtStays, CarriesLater DEF At
    <2>9. This(c, ctx.lex, fiber) /\ Var(M, c, ctx.lex, Name_value, value) /\ Var(M, c, ctx.lex, Name_contA, contA) /\ Var(M, c, ctx.lex, Name_exitSucceed, exitSucceed) /\ Var(M, c, ctx.lex, Name_maxInlineSteps, IntV(32))
      BY <2>4, <2>5, <2>8 DEF Carries
    <2>10. Gives(b, ctx, SucceedWith_body_1_of, c, Bool((i + 1) % 32 = 0))
      <3>1. Reads(b, fiber, Str(Name_currentOpCount), IntV(i)) BY <2>2, <2>4 DEF Sees
      <3> QED BY <2>4, <2>7, <2>9, <3>1, Counted
    <2>11. \E u : AllEnd(b, ctx, list, u, x) /\ At(M, t, h, u)
      <3>1. CASE (i + 1) % 32 = 0
        <4>1. Acts(M, t, g1, exitSucceed, Undefined, given, h, x) BY <1>1, <3>1, Deeper
        <4>2. PICK u : Ends(c, ctx, SucceedWith_body_1_then, u, x) /\ At(M, t, h, u) BY <2>1, <2>4, <2>6, <2>8, <2>9, <4>1, GivesExit
        <4>3. Gives(b, ctx, SucceedWith_body_1_of, c, Bool(TRUE)) BY <2>10, <3>1
        <4>4. Ends(b, ctx, SucceedWith_body_1, u, x) BY <4>2, <4>3, BoolIs, SucceedWith_Syntax, IfTrueEnds
        <4> QED BY <4>2, <4>4, SucceedWith_Syntax, FirstEnds
      <3>2. CASE (i + 1) % 32 # 0
        <4>1. PICK getCont, g2, cont : Sees(M, s, g1, fiber, Str(Name_getCont), getCont) /\ Acts(M, s, g1, getCont, fiber, <<contA>>, g2, cont) /\ HandsOver(M, s, g2, cont, contA, exitSucceed, value, fiber, h, x) BY <3>2
        <4>2. Sees(M, t, g1, fiber, Str(Name_getCont), getCont) /\ Acts(M, t, g1, getCont, fiber, <<contA>>, g2, cont) BY <1>1, <4>1, Deeper
        <4>3. HandsOver(M, t, g2, cont, contA, exitSucceed, value, fiber, h, x) BY <1>1, <4>1, HandsOverDeeper
        <4>4. Gives(b, ctx, SucceedWith_body_1_of, c, Bool(FALSE)) BY <2>10, <3>2
        <4>5. Goes(b, ctx, SucceedWith_body_1, c) BY <4>4, BoolIs, SucceedWith_Syntax, IfFalseGoes
        <4>6. Waits(c, ctx.lex, Name_cont, TRUE) BY <2>1, <2>4, <2>5, <2>7, LocalStays DEF At, OfCode, Waits
        <4>7. ASSUME NEW w, Carries(M, c, ctx.lex, w, ctx.lex, {Name_cont}) PROVE Gives(w, ctx, p, w, fiber) BY <2>9, <4>7, SucceedWith_Syntax, GivesThis DEF Carries
        <4>8. Name_cont # Name_contA /\ Name_cont # Name_value /\ Name_cont # Name_exitSucceed BY SucceedWith_Names
        <4>9. PICK u : At(M, t, h, u) /\ AllEnd(c, ctx, SucceedWith_body_from_2, u, x) BY <2>1, <2>4, <2>6, <2>8, <2>9, <4>2, <4>3, <4>6, <4>7, <4>8, SucceedWithHandsOn, HandOnEnds
        <4> QED BY <4>5, <4>9, SucceedWith_Syntax, RestEnds
      <3> QED BY <3>1, <3>2
    <2> QED BY <2>1, <2>4, <2>11, AfterAt
  <1>2. IsValue(x)
    <2>1. CASE (i + 1) % 32 = 0 BY <2>1 DEF Acts
    <2>2. CASE (i + 1) % 32 # 0 BY <2>2 DEF HandsOver, Acts
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>1, <1>2 DEF Acts
====
