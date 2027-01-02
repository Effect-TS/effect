---- MODULE Fail ----
EXTENDS Succeed, FailCode
\* What the run loop does with failCause(cause), in evaluate(fiber), when nothing is added to the cause: the
\* fiber was not interrupted, and there is no stack frame to note. The cause goes to the next frame for
\* failure, and when there is none the fiber has ended with this exit.

IsFail(M, s, f, env, contE, args) ==
  IsFunction(s, f, Fail.UniqueFormalParameters, Fail.FunctionBody, env) /\ Var(M, s, env, Name_contE, contE) /\ Var(M, s, env, Name_args, args) /\ IsPropertyKey(contE) /\ IsPropertyKey(args)
\* What it does with what getCont gives: it calls the function for failure of the frame, or else yieldWith.
FailsOn(M, s, g, cont, contE, cause, exit, fiber, h, x) ==
  \/ \E go : IsTrue(cont) /\ Sees(M, s, g, cont, contE, go) /\ Acts(M, s, g, go, cont, <<cause, fiber, exit>>, h, x)
  \/ \E yieldWith : IsFalse(cont) /\ Sees(M, s, g, fiber, Str(Name_yieldWith), yieldWith) /\ Acts(M, s, g, yieldWith, fiber, <<exit>>, h, x)
\* The names the code uses, in the environment e.
FailKnows(M, t, e, exit, fiber, contE) == This(t, e, exit) /\ Var(M, t, e, Name_fiber, fiber) /\ Var(M, t, e, Name_contE, contE)
LEMMA FailCarries == \A M, t, u, e, X, exit, fiber, contE :
                       FailKnows(M, t, e, exit, fiber, contE) /\ (\A d : Carries(M, t, d, u, d, X)) /\ X \subseteq {Name_cause, Name_annotated, Name_cont, Name_interruptedCause} => FailKnows(M, u, e, exit, fiber, contE)
  <1>1. {Name_fiber, Name_contE} \cap {Name_cause, Name_annotated, Name_cont, Name_interruptedCause} = {} BY Fail_Names
  <1> QED BY <1>1 DEF FailKnows, Carries
LEMMA VarCarried == \A M, t, u, e, x, y, v : Var(M, t, e, x, v) /\ (\A d : Carries(M, t, d, u, d, {y})) /\ x # y => Var(M, u, e, x, v)
  <1> SUFFICES ASSUME NEW M, NEW t, NEW u, NEW e, NEW x, NEW y, NEW v, Var(M, t, e, x, v), \A d : Carries(M, t, d, u, d, {y}), x # y PROVE Var(M, u, e, x, v) OBVIOUS
  <1>1. Carries(M, t, e, u, e, {y}) /\ x \notin {y} OBVIOUS
  <1> QED BY <1>1 DEF Carries
\* The variables it declares.
LEMMA FailDeclares ==
  LET Of(n, x, v) == IsVariable(n) /\ VarName(n) = x /\ VarValue(n) = v /\ v # None /\ IsAnonymousFunctionDefinition(v) = FALSE IN
  /\ Of(Fail_body_1, Name_cause, Fail_body_1_BindingList_1_Initializer) /\ Of(Fail_body_2, Name_annotated, Fail_body_2_BindingList_1_Initializer)
  /\ Of(Fail_body_4, Name_cont, Fail_body_4_BindingList_1_Initializer) /\ Of(Fail_body_5, Name_interruptedCause, Fail_body_5_BindingList_1_Initializer)
  BY Fail_Syntax
THEOREM FailRuns ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW contE, NEW args, NEW exit, NEW cause, NEW fiber, NEW cache, NEW frame, NEW interrupted, NEW getCont, NEW g, NEW cont, NEW h, NEW x,
         IsState(s), Within(M, s), IsFail(M, s, f, env, contE, args), Reads(s, exit, args, cause),
         Reads(s, fiber, Str(Name_cache), cache), Reads(s, cache, Str(Name_stackFrame), frame), IsFalse(frame),
         Reads(s, fiber, Str(Name_getCont), getCont), Acts(M, s, s.objs, getCont, fiber, <<contE>>, g, cont),
         Sees(M, s, g, fiber, Str(Name__interruptedCause), interrupted), IsFalse(interrupted),
         FailsOn(M, s, g, cont, contE, cause, exit, fiber, h, x)
  PROVE  \E u : Calls(s, f, exit, <<fiber>>, Ok(u, x)) /\ Later(M, s, u) /\ u.objs = h
  <1> DEFINE list == Fail_body_from_1
             params == Fail_parameter_from_1
             L == {Name_cause, Name_annotated, Name_cont}
  <1>1. IsFunction(s, f, params, Fail_body, env) /\ Fail_body.FunctionStatementList = list /\ IsValue(fiber) /\ IsValue(exit) /\ IsSeq(<<fiber>>) /\ Arg(<<fiber>>, 1) = fiber
    BY Fail_Syntax, OneArgument, ReadsOfObject DEF IsFail, IsIn, Arg
  <1>2. PICK t0, ctx : /\ At(M, s, s.objs, t0) /\ IsContext(ctx) /\ ctx.fn = f /\ OfCode(M, s, ctx.lex) /\ This(t0, ctx.lex, exit)
                       /\ (\A y \in {Name_interruptedCause} : Waits(t0, ctx.lex, y, TRUE)) /\ (\A y \in L : Waits(t0, ctx.lex, y, FALSE))
                       /\ (\A i \in 1..Len(params) : IsValue(Arg(<<fiber>>, i)) => Var(M, t0, ctx.lex, NameOf(params[i]), Arg(<<fiber>>, i)))
                       /\ (\A y, v : y \notin {Name_interruptedCause} \cup L /\ (\A i \in 1..Len(params) : y # NameOf(params[i])) /\ Var(M, s, env, y, v) => Var(M, t0, ctx.lex, y, v))
                       /\ (\A u, k, v : At(M, s, k, u) /\ AllEnd(t0, ctx, list, u, v) => Calls(s, f, exit, <<fiber>>, Ok(After(s, u), v))) BY <1>1, Fail_Code, FunctionAt
  <1> DEFINE e == ctx.lex
  <1>3. /\ IsState(t0) /\ FailKnows(M, t0, e, exit, fiber, contE) /\ Var(M, t0, e, Name_args, args)
        /\ Waits(t0, e, Name_cause, FALSE) /\ Waits(t0, e, Name_annotated, FALSE) /\ Waits(t0, e, Name_cont, FALSE) /\ Waits(t0, e, Name_interruptedCause, TRUE)
    BY <1>1, <1>2, Fail_Code, Fail_Names DEF At, IsFail, FailKnows
  <1>4. \A u, k : At(M, s, k, u) => IsPlain(u, ctx)
    <2>1. \A u, k : At(M, s, k, u) => IsFunction(u, f, params, Fail_body, env) BY <1>1 DEF At, Inside
    <2> QED BY <1>2, <2>1, FunctionIsPlain
  \* let cause = this[args]
  <1>5. PICK t1 : /\ Goes(t0, ctx, Fail_body_1, t1) /\ At(M, s, s.objs, t1) /\ FailKnows(M, t1, e, exit, fiber, contE) /\ Var(M, t1, e, Name_cause, cause)
                  /\ Waits(t1, e, Name_annotated, FALSE) /\ Waits(t1, e, Name_cont, FALSE) /\ Waits(t1, e, Name_interruptedCause, TRUE)
    <2>1. Gives(t0, ctx, Fail_body_1_BindingList_1_Initializer, t0, cause)
      <3>1. Gives(t0, ctx, Fail_body_1_BindingList_1_Initializer_object, t0, exit) /\ Gives(t0, ctx, Fail_body_1_BindingList_1_Initializer_of, t0, args) BY <1>3, Fail_Syntax, GivesThis, GivesName DEF FailKnows
      <3>2. Points(t0, ctx, Fail_body_1_BindingList_1_Initializer, t0, exit, args) BY <3>1, Fail_Syntax, PointsKey DEF IsFail
      <3>3. Reads(t0, exit, args, cause) BY <1>2, SeesSame DEF Sees
      <3> QED BY <3>2, <3>3, GivesProperty
    <2>2. PICK w : /\ Goes(t0, ctx, Fail_body_1, w) /\ At(M, s, s.objs, w) /\ Var(M, w, e, Name_cause, cause) /\ (\A d : Carries(M, t0, d, w, d, {Name_cause}))
                   /\ \A y, q : y # Name_cause /\ Waits(t0, e, y, q) => Waits(w, e, y, q)
      <3>1. Later(M, t0, t0) /\ t0.objs = s.objs BY <1>2, <1>3, LaterSelf DEF At
      <3> QED BY <1>2, <1>3, <2>1, <3>1, FailDeclares, VariableAt
    <2>3. {Name_cause} \subseteq {Name_cause, Name_annotated, Name_cont, Name_interruptedCause} OBVIOUS
    <2>4. FailKnows(M, w, e, exit, fiber, contE) BY <1>3, <2>2, <2>3, FailCarries
    <2>5. Name_annotated # Name_cause /\ Name_cont # Name_cause /\ Name_interruptedCause # Name_cause BY Fail_Names
    <2> QED BY <1>3, <2>2, <2>4, <2>5
  \* let annotated = false
  <1>6. PICK t2 : /\ Goes(t1, ctx, Fail_body_2, t2) /\ At(M, s, s.objs, t2) /\ FailKnows(M, t2, e, exit, fiber, contE) /\ Var(M, t2, e, Name_cause, cause) /\ Var(M, t2, e, Name_annotated, False)
                  /\ Waits(t2, e, Name_cont, FALSE) /\ Waits(t2, e, Name_interruptedCause, TRUE)
    <2>1. Gives(t1, ctx, Fail_body_2_BindingList_1_Initializer, t1, False) BY Fail_Syntax, GivesBoolean DEF Bool
    <2>2. PICK w : /\ Goes(t1, ctx, Fail_body_2, w) /\ At(M, s, s.objs, w) /\ Var(M, w, e, Name_annotated, False) /\ (\A d : Carries(M, t1, d, w, d, {Name_annotated}))
                   /\ \A y, q : y # Name_annotated /\ Waits(t1, e, y, q) => Waits(w, e, y, q)
      <3>1. IsState(t1) /\ Later(M, t1, t1) /\ t1.objs = s.objs BY <1>5, LaterSelf DEF At
      <3> QED BY <1>2, <1>5, <2>1, <3>1, FailDeclares, VariableAt
    <2>3. {Name_annotated} \subseteq {Name_cause, Name_annotated, Name_cont, Name_interruptedCause} OBVIOUS
    <2>4. FailKnows(M, w, e, exit, fiber, contE) BY <1>5, <2>2, <2>3, FailCarries
    <2>5. Name_cause # Name_annotated /\ Name_cont # Name_annotated /\ Name_interruptedCause # Name_annotated BY Fail_Names
    <2>6. Var(M, w, e, Name_cause, cause) BY <1>5, <2>2, <2>5, VarCarried
    <2> QED BY <1>5, <2>2, <2>4, <2>5, <2>6
  \* if (fiber.cache.stackFrame && ...) { ... }
  <1>7. Goes(t2, ctx, Fail_body_3, t2)
    <2>1. Reads(t2, fiber, Str(Name_cache), cache) /\ Reads(t2, cache, Str(Name_stackFrame), frame) BY <1>6, SeesSame DEF Sees
    <2>2. Gives(t2, ctx, Fail_body_3_of_LogicalANDExpression_object_object, t2, fiber) BY <1>6, Fail_Syntax, GivesName DEF FailKnows
    <2>3. Points(t2, ctx, Fail_body_3_of_LogicalANDExpression_object, t2, fiber, Str(Name_cache)) BY <2>2, Fail_Syntax, PointsName
    <2>4. Gives(t2, ctx, Fail_body_3_of_LogicalANDExpression_object, t2, cache) BY <2>1, <2>3, GivesProperty
    <2>5. Points(t2, ctx, Fail_body_3_of_LogicalANDExpression, t2, cache, Str(Name_stackFrame)) BY <2>4, Fail_Syntax, PointsName
    <2>6. Gives(t2, ctx, Fail_body_3_of_LogicalANDExpression, t2, frame) BY <2>1, <2>5, GivesProperty
    <2>7. Gives(t2, ctx, Fail_body_3_of, t2, frame) BY <2>6, Fail_Syntax, GivesLeft DEF IsFalse
    <2> QED BY <2>7, Fail_Syntax, IfFalseGoes DEF IsFalse
  \* let cont = fiber.getCont(contE)
  <1>8. PICK t4 : /\ Goes(t2, ctx, Fail_body_4, t4) /\ At(M, s, g, t4) /\ FailKnows(M, t4, e, exit, fiber, contE) /\ Var(M, t4, e, Name_cause, cause) /\ Var(M, t4, e, Name_annotated, False)
                  /\ Var(M, t4, e, Name_cont, cont) /\ Waits(t4, e, Name_interruptedCause, TRUE)
    <2>1. PICK u : Calls(t2, getCont, fiber, <<contE>>, Ok(u, cont)) /\ Later(M, t2, u) /\ u.objs = g /\ IsValue(cont) BY <1>6 DEF Acts
    <2>2. Reads(t2, fiber, Str(Name_getCont), getCont) BY <1>6, SeesSame DEF Sees
    <2>3. Gives(t2, ctx, Fail_body_4_BindingList_1_Initializer_callee_object, t2, fiber) /\ Gives(t2, ctx, Fail_body_4_BindingList_1_Initializer_arg_1, t2, contE) BY <1>6, Fail_Syntax, GivesName DEF FailKnows
    <2>4. Points(t2, ctx, Fail_body_4_BindingList_1_Initializer_callee, t2, fiber, Str(Name_getCont)) BY <2>3, Fail_Syntax, PointsName
    <2>5. GivesArgs(t2, ctx, Fail_body_4_BindingList_1_Initializer_arg_from_1, <<>>, t2, <<contE>>)
      <3>1. GivesArgs(t2, ctx, <<>>, <<contE>>, t2, <<contE>>) /\ Append(<<>>, contE) = <<contE>> BY ArgsNone, One
      <3> QED BY <2>3, <3>1, Fail_Syntax, ArgsMore
    <2>6. Gives(t2, ctx, Fail_body_4_BindingList_1_Initializer, u, cont) BY <2>1, <2>2, <2>4, <2>5, Fail_Syntax, GivesMethod
    <2>7. PICK w : /\ Goes(t2, ctx, Fail_body_4, w) /\ At(M, s, g, w) /\ Var(M, w, e, Name_cont, cont) /\ (\A d : Carries(M, t2, d, w, d, {Name_cont}))
                   /\ \A y, q : y # Name_cont /\ Waits(t2, e, y, q) => Waits(w, e, y, q) BY <1>2, <1>6, <2>1, <2>6, FailDeclares, VariableAt
    <2>8. {Name_cont} \subseteq {Name_cause, Name_annotated, Name_cont, Name_interruptedCause} OBVIOUS
    <2>9. FailKnows(M, w, e, exit, fiber, contE) BY <1>6, <2>7, <2>8, FailCarries
    <2>10. Name_cause # Name_cont /\ Name_annotated # Name_cont /\ Name_interruptedCause # Name_cont BY Fail_Names
    <2>11. Var(M, w, e, Name_cause, cause) /\ Var(M, w, e, Name_annotated, False) BY <1>6, <2>7, <2>10, VarCarried
    <2> QED BY <1>6, <2>7, <2>9, <2>10, <2>11
  \* const interruptedCause = fiber._interruptedCause
  <1>9. PICK t5 : /\ Goes(t4, ctx, Fail_body_5, t5) /\ At(M, s, g, t5) /\ FailKnows(M, t5, e, exit, fiber, contE) /\ Var(M, t5, e, Name_cause, cause) /\ Var(M, t5, e, Name_annotated, False)
                  /\ Var(M, t5, e, Name_cont, cont) /\ Var(M, t5, e, Name_interruptedCause, interrupted)
    <2>1. Reads(t4, fiber, Str(Name__interruptedCause), interrupted) BY <1>8 DEF Sees
    <2>2. Gives(t4, ctx, Fail_body_5_BindingList_1_Initializer_object, t4, fiber) BY <1>8, Fail_Syntax, GivesName DEF FailKnows
    <2>3. Points(t4, ctx, Fail_body_5_BindingList_1_Initializer, t4, fiber, Str(Name__interruptedCause)) BY <2>2, Fail_Syntax, PointsName
    <2>4. Gives(t4, ctx, Fail_body_5_BindingList_1_Initializer, t4, interrupted) BY <2>1, <2>3, GivesProperty
    <2>5. PICK w : /\ Goes(t4, ctx, Fail_body_5, w) /\ At(M, s, g, w) /\ Var(M, w, e, Name_interruptedCause, interrupted) /\ (\A d : Carries(M, t4, d, w, d, {Name_interruptedCause}))
      <3>1. IsState(t4) /\ Later(M, t4, t4) /\ t4.objs = g BY <1>8, LaterSelf DEF At
      <3> QED BY <1>2, <1>8, <2>4, <3>1, FailDeclares, VariableAt
    <2>6. {Name_interruptedCause} \subseteq {Name_cause, Name_annotated, Name_cont, Name_interruptedCause} OBVIOUS
    <2>7. FailKnows(M, w, e, exit, fiber, contE) BY <1>8, <2>5, <2>6, FailCarries
    <2>8. Name_cause # Name_interruptedCause /\ Name_annotated # Name_interruptedCause /\ Name_cont # Name_interruptedCause BY Fail_Names
    <2>9. Var(M, w, e, Name_cause, cause) /\ Var(M, w, e, Name_annotated, False) /\ Var(M, w, e, Name_cont, cont) BY <1>8, <2>5, <2>8, VarCarried
    <2> QED BY <2>5, <2>7, <2>9
  \* if (interruptedCause && fiber.interruptible) { ... }
  <1>10. Goes(t5, ctx, Fail_body_6, t5)
    <2>1. Gives(t5, ctx, Fail_body_6_of_LogicalANDExpression, t5, interrupted) BY <1>9, Fail_Syntax, GivesName
    <2>2. Gives(t5, ctx, Fail_body_6_of, t5, interrupted) BY <2>1, Fail_Syntax, GivesLeft DEF IsFalse
    <2> QED BY <2>2, Fail_Syntax, IfFalseGoes DEF IsFalse
  <1>11. IsState(t5) /\ Var(M, t5, e, Name_fiber, fiber) /\ Var(M, t5, e, Name_contE, contE) /\ This(t5, e, exit) BY <1>9 DEF At, FailKnows
  <1>12. ToBooleanValue(False) = FALSE BY DEF ToBooleanValue, False
  <1>13. Gives(t5, ctx, Fail_body_7_of_of, t5, cont) BY <1>9, Fail_Syntax, GivesName
  \* return cont ? cont[contE](cause, fiber, annotated ? undefined : this) : fiber.yieldWith(annotated ? exitFailCause(cause) : this)
  <1>14. \E v : Gives(t5, ctx, Fail_body_7_of, v, x) /\ Later(M, t5, v) /\ v.objs = h
    <2>1. ASSUME NEW go, IsTrue(cont), Sees(M, s, g, cont, contE, go), Acts(M, s, g, go, cont, <<cause, fiber, exit>>, h, x)
          PROVE  \E v : Gives(t5, ctx, Fail_body_7_of, v, x) /\ Later(M, t5, v) /\ v.objs = h
      <3>1. PICK v : Calls(t5, go, cont, <<cause, fiber, exit>>, Ok(v, x)) /\ Later(M, t5, v) /\ v.objs = h /\ IsValue(x) BY <1>9, <2>1 DEF Acts
      <3>2. Reads(t5, cont, contE, go) BY <1>9, <2>1 DEF Sees
      <3>3. Points(t5, ctx, Fail_body_7_of_then_callee, t5, cont, contE)
        <4>1. Gives(t5, ctx, Fail_body_7_of_then_callee_object, t5, cont) /\ Gives(t5, ctx, Fail_body_7_of_then_callee_of, t5, contE) BY <1>9, <1>11, Fail_Syntax, GivesName
        <4> QED BY <4>1, Fail_Syntax, PointsKey DEF IsFail
      <3>4. GivesArgs(t5, ctx, Fail_body_7_of_then_arg_from_1, <<>>, t5, <<cause, fiber, exit>>)
        <4>1. Gives(t5, ctx, Fail_body_7_of_then_arg_1, t5, cause) /\ Gives(t5, ctx, Fail_body_7_of_then_arg_2, t5, fiber) BY <1>9, <1>11, Fail_Syntax, GivesName
        <4>2. Gives(t5, ctx, Fail_body_7_of_then_arg_3, t5, exit)
          <5>1. Gives(t5, ctx, Fail_body_7_of_then_arg_3_of, t5, False) /\ Gives(t5, ctx, Fail_body_7_of_then_arg_3_else, t5, exit) BY <1>9, <1>11, Fail_Syntax, GivesName, GivesThis
          <5> QED BY <1>12, <5>1, Fail_Syntax, GivesChosen
        <4>3. GivesArgs(t5, ctx, <<>>, <<cause, fiber, exit>>, t5, <<cause, fiber, exit>>) BY ArgsNone
        <4>4. GivesArgs(t5, ctx, Fail_body_7_of_then_arg_from_3, <<cause, fiber>>, t5, <<cause, fiber, exit>>) BY <4>2, <4>3, Fail_Syntax, Three, ArgsMore
        <4>5. GivesArgs(t5, ctx, Fail_body_7_of_then_arg_from_2, Append(<<>>, cause), t5, <<cause, fiber, exit>>) BY <4>1, <4>4, Fail_Syntax, Two, ArgsMore
        <4> QED BY <4>1, <4>5, Fail_Syntax, ArgsMore
      <3>5. Gives(t5, ctx, Fail_body_7_of_then, v, x) BY <3>1, <3>2, <3>3, <3>4, Fail_Syntax, GivesMethod
      <3> QED BY <1>13, <2>1, <3>1, <3>5, Fail_Syntax, GivesChosen DEF IsTrue
    <2>2. ASSUME NEW yieldWith, IsFalse(cont), Sees(M, s, g, fiber, Str(Name_yieldWith), yieldWith), Acts(M, s, g, yieldWith, fiber, <<exit>>, h, x)
          PROVE  \E v : Gives(t5, ctx, Fail_body_7_of, v, x) /\ Later(M, t5, v) /\ v.objs = h
      <3>1. PICK v : Calls(t5, yieldWith, fiber, <<exit>>, Ok(v, x)) /\ Later(M, t5, v) /\ v.objs = h /\ IsValue(x) BY <1>9, <2>2 DEF Acts
      <3>2. Reads(t5, fiber, Str(Name_yieldWith), yieldWith) BY <1>9, <2>2 DEF Sees
      <3>3. Points(t5, ctx, Fail_body_7_of_else_callee, t5, fiber, Str(Name_yieldWith))
        <4>1. Gives(t5, ctx, Fail_body_7_of_else_callee_object, t5, fiber) BY <1>11, Fail_Syntax, GivesName
        <4> QED BY <4>1, Fail_Syntax, PointsName
      <3>4. GivesArgs(t5, ctx, Fail_body_7_of_else_arg_from_1, <<>>, t5, <<exit>>)
        <4>1. Gives(t5, ctx, Fail_body_7_of_else_arg_1_of, t5, False) /\ Gives(t5, ctx, Fail_body_7_of_else_arg_1_else, t5, exit) BY <1>9, <1>11, Fail_Syntax, GivesName, GivesThis
        <4>2. Gives(t5, ctx, Fail_body_7_of_else_arg_1, t5, exit) BY <1>12, <4>1, Fail_Syntax, GivesChosen
        <4>3. GivesArgs(t5, ctx, <<>>, <<exit>>, t5, <<exit>>) /\ Append(<<>>, exit) = <<exit>> BY ArgsNone, One
        <4> QED BY <4>2, <4>3, Fail_Syntax, ArgsMore
      <3>5. Gives(t5, ctx, Fail_body_7_of_else, v, x) BY <3>1, <3>2, <3>3, <3>4, Fail_Syntax, GivesMethod
      <3> QED BY <1>13, <2>2, <3>1, <3>5, Fail_Syntax, GivesChosen DEF IsFalse
    <2> QED BY <2>1, <2>2 DEF FailsOn
  <1>15. PICK v : Gives(t5, ctx, Fail_body_7_of, v, x) /\ Later(M, t5, v) /\ v.objs = h BY <1>14
  <1>16. At(M, s, h, v) BY <1>9, <1>15, AtStays
  <1>17. AllEnd(t0, ctx, list, v, x)
    <2>1. Ends(t5, ctx, Fail_body_7, v, x) BY <1>4, <1>15, <1>16, Fail_Syntax, ReturnEnds
    <2>2. AllEnd(t5, ctx, Fail_body_from_7, v, x) BY <2>1, Fail_Syntax, FirstEnds
    <2>3. AllEnd(t5, ctx, Fail_body_from_6, v, x) BY <1>10, <2>2, Fail_Syntax, RestEnds
    <2>4. AllEnd(t4, ctx, Fail_body_from_5, v, x) BY <1>9, <2>3, Fail_Syntax, RestEnds
    <2>5. AllEnd(t2, ctx, Fail_body_from_4, v, x) BY <1>8, <2>4, Fail_Syntax, RestEnds
    <2>6. AllEnd(t2, ctx, Fail_body_from_3, v, x) BY <1>7, <2>5, Fail_Syntax, RestEnds
    <2>7. AllEnd(t1, ctx, Fail_body_from_2, v, x) BY <1>6, <2>6, Fail_Syntax, RestEnds
    <2> QED BY <1>5, <2>7, Fail_Syntax, RestEnds
  <1>18. Calls(s, f, exit, <<fiber>>, Ok(After(s, v), x)) BY <1>2, <1>16, <1>17
  <1> QED BY <1>16, <1>18, AfterAt

\* The same with the contracts of getCont and yieldWith in place of what they do.
CanFail(M, s, f, env, contE, args, exit, cause, fiber, getCont, env2, contAll, a, l, pop, cache, frame) ==
  /\ IsState(s) /\ Within(M, s) /\ IsFail(M, s, f, env, contE, args) /\ Reads(s, exit, args, cause) /\ Reads(s, fiber, Str(Name_getCont), getCont) /\ IsGetCont(M, s, getCont, env2, contAll)
  /\ IsNamed(contE) /\ IsNamed(contAll) /\ NoneWaits(s, fiber) /\ HasStack(s, fiber, a, l, pop)
  /\ Reads(s, fiber, Str(Name_cache), cache) /\ Reads(s, cache, Str(Name_stackFrame), frame) /\ IsFalse(frame)
\* The last frame goes on for failure. It is taken away, and its function for failure is called with the cause and
\* the fiber. What that gives is what goes on.
THEOREM FailGoesOn ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW contE, NEW args, NEW exit, NEW cause, NEW fiber, NEW getCont, NEW env2, NEW contAll, NEW a, NEW l, NEW pop, NEW cache, NEW frame, NEW interrupted, NEW n, NEW go, NEW h, NEW x,
         CanFail(M, s, f, env, contE, args, exit, cause, fiber, getCont, env2, contAll, a, l, pop, cache, frame), n = Len(l), n # 0,
         Reads(s, fiber, Str(Name__interruptedCause), interrupted), IsFalse(interrupted), IsNamed(Str(Name__interruptedCause)),
         IsTrue(l[n]), Reads(s, l[n], contAll, Undefined), Reads(s, l[n], contE, go), IsTrue(go), Acts(M, s, Popped(s, a, n).objs, go, l[n], <<cause, fiber, exit>>, h, x)
  PROVE  \E u : Calls(s, f, exit, <<fiber>>, Ok(u, x)) /\ Later(M, s, u) /\ u.objs = h
  <1> DEFINE t == Popped(s, a, n)
             op == l[n]
  <1>1. IsState(s) /\ IsState(t) /\ IsList(s, a, l) /\ IsValue(op) /\ IsValue(contE) /\ IsPropertyKey(contE)
    <2>1. IsState(t) BY PoppedLater DEF CanFail, HasStack
    <2>2. IsValue(op) BY ReadsOfObject DEF IsIn
    <2>3. IsValue(contE) BY VarFound DEF CanFail, IsFail
    <2> QED BY <2>1, <2>2, <2>3 DEF CanFail, HasStack, IsNamed
  <1>2. Finds(M, s, s.objs, fiber, contAll, contE, t.objs, op) BY <1>1, FindsLast DEF CanFail
  <1>3. Acts(M, s, s.objs, getCont, fiber, <<contE>>, t.objs, op) BY <1>1, <1>2, GetContActs DEF CanFail
  <1>4. Sees(M, s, t.objs, op, contE, go) /\ Sees(M, s, t.objs, fiber, Str(Name__interruptedCause), interrupted) BY <1>1, PoppedReads, SeesSame DEF CanFail
  <1>5. Acts(M, s, t.objs, go, op, <<cause, fiber, exit>>, h, x) /\ IsTrue(op) OBVIOUS
  <1> HIDE DEF t, op
  <1>6. FailsOn(M, s, t.objs, op, contE, cause, exit, fiber, h, x) BY <1>4, <1>5 DEF FailsOn
  <1> QED BY <1>1, <1>3, <1>4, <1>6, FailRuns DEF CanFail
\* No frame is left. The exit is kept in _yielded, where the run loop finds it, and the loop is given Yield.
THEOREM FailYields ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW contE, NEW args, NEW exit, NEW cause, NEW fiber, NEW getCont, NEW env2, NEW contAll, NEW a, NEW pop, NEW cache, NEW frame, NEW interrupted, NEW yieldWith, NEW env3, NEW yield,
         CanFail(M, s, f, env, contE, args, exit, cause, fiber, getCont, env2, contAll, a, <<>>, pop, cache, frame), IsValue(exit), Reads(s, fiber, Str(Name__interruptedCause), interrupted), IsFalse(interrupted),
         Reads(s, fiber, Str(Name_yieldWith), yieldWith), IsYieldWith(M, s, yieldWith, env3, yield), HasField(s, fiber, Name__yielded)
  PROVE  \E u : Calls(s, f, exit, <<fiber>>, Ok(u, yield)) /\ Later(M, s, u) /\ u.objs = SetField(s, fiber, Name__yielded, exit).objs
  <1>1. IsState(s) /\ IsValue(contE) /\ IsPropertyKey(contE) BY VarFound DEF CanFail, IsFail, IsNamed
  <1>2. IsValue(Undefined) /\ IsFalse(Undefined) BY DEF IsValue, IsFalse, ToBooleanValue, Undefined
  <1>3. Finds(M, s, s.objs, fiber, contAll, contE, s.objs, Undefined) BY <1>1, FindsNone DEF CanFail
  <1>4. Acts(M, s, s.objs, getCont, fiber, <<contE>>, s.objs, Undefined) BY <1>1, <1>2, <1>3, GetContActs DEF CanFail
  <1>5. Acts(M, s, s.objs, yieldWith, fiber, <<exit>>, SetField(s, fiber, Name__yielded, exit).objs, yield) BY <1>1, YieldWithActs
  <1>6. Sees(M, s, s.objs, fiber, Str(Name_yieldWith), yieldWith) /\ Sees(M, s, s.objs, fiber, Str(Name__interruptedCause), interrupted) BY <1>1, SeesSame
  <1>7. FailsOn(M, s, s.objs, Undefined, contE, cause, exit, fiber, SetField(s, fiber, Name__yielded, exit).objs, yield) BY <1>2, <1>5, <1>6 DEF FailsOn
  <1> QED BY <1>1, <1>4, <1>6, <1>7, FailRuns DEF CanFail
====
