---- MODULE Throws ----
\* Code that throws, and other things the run loop does.
EXTENDS Leaves, Numbers

\* The expression n throws e.
Thrown(t, e, r) == \E g : r = Abrupt(t, Completion("throw", e, g))
Breaks(s, ctx, n, t, e) == Finishes_Evaluate(s, ctx, n) /\ IsValue(e) /\ Thrown(t, e, Evaluate(s, ctx, n))
LEMMA ThrownIs == \A t, e, r : Thrown(t, e, r) => r.s = t /\ r.c.type = "throw" /\ IsAbrupt(r) /\ ~IsSuspended(r) BY AbruptIs DEF Thrown, IsAbrupt, IsSuspended
LEMMA ThrownComes == \A t, e, r : Thrown(t, e, r) /\ IsValue(e) => Comes(r, t, Throwing(e)) BY DEF Thrown, Comes
LEMMA BreaksRun == \A s, ctx, n, t, e : Breaks(s, ctx, n, t, e) => \E r : Thrown(t, e, r) /\ IsValue(e) /\ Finishes_EvaluateValue(s, ctx, n) /\ EvaluateValue(s, ctx, n) = r
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW e, Breaks(s, ctx, n, t, e), NEW r, r = Evaluate(s, ctx, n) PROVE Thrown(t, e, r) /\ IsValue(e) /\ Finishes_EvaluateValue(s, ctx, n) /\ EvaluateValue(s, ctx, n) = r BY DEF Breaks
  <1>1. Thrown(t, e, r) /\ IsAbrupt(r) /\ ~IsSuspended(r) /\ Finishes_Evaluate(s, ctx, n) /\ IsValue(e) BY ThrownIs DEF Breaks
  <1>2. Finishes_GetValueThen(r) BY <1>1, GetValueThen_Finishes
  <1>3. GetValueThen(r) = r BY <1>1, <1>2, GetValueThen_Is
  <1>4. Finishes_EvaluateValue(s, ctx, n) BY <1>1, <1>2, EvaluateValue_Finishes DEF Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_GetValueThen
  <1> QED BY <1>1, <1>3, <1>4, EvaluateValue_Is DEF Inner_Evaluate, Inner_GetValueThen
\* A call that throws.
THEOREM BreaksMethod == \A s, ctx, n, t, o, k, f, u, args, r, w, e :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ Points(s, ctx, n.CallExpression, t, o, k) /\ Reads(t, o, k, f) /\ GivesArgs(t, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, o, args, r) /\ Thrown(w, e, r) /\ IsValue(e) => Breaks(s, ctx, n, w, e)
  BY MethodRuns DEF Breaks
THEOREM BreaksCall == \A M, s, ctx, n, f, u, args, r, w, e :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ n.CallExpression.type = "IdentifierReference" /\ n.CallExpression.strict = TRUE /\ n.CallExpression.name # N("eval") /\ Var(M, s, ctx.lex, n.CallExpression.name, f)
     /\ GivesArgs(s, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, Undefined, args, r) /\ Thrown(w, e, r) /\ IsValue(e) => Breaks(s, ctx, n, w, e)
  BY CallRuns DEF Breaks
\* What an expression around it does.
THEOREM BreaksChosen == \A s, ctx, n, t, c, u, e : LET m == IF ToBooleanValue(c) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b IN
     n.type = "ConditionalExpression" /\ Gives(s, ctx, n.ShortCircuitExpression, t, c) /\ Breaks(t, ctx, m, u, e) => Breaks(s, ctx, n, u, e)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW c, NEW u, NEW e, NEW m, m = (IF ToBooleanValue(c) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b),
                      n.type = "ConditionalExpression", Gives(s, ctx, n.ShortCircuitExpression, t, c), Breaks(t, ctx, m, u, e) PROVE Breaks(s, ctx, n, u, e) OBVIOUS
  <1>1. PICK r : Thrown(u, e, r) /\ IsValue(e) /\ Finishes_EvaluateValue(t, ctx, m) /\ EvaluateValue(t, ctx, m) = r BY BreaksRun
  <1>2. Finishes_ConditionalThen(ctx, n, Ok(t, c)) BY <1>1, OkIs, ConditionalThen_Finishes DEF Inner_Finishes_EvaluateValue
  <1>3. ConditionalThen(ctx, n, Ok(t, c)) = r BY <1>1, <1>2, OkIs, ConditionalThen_Is DEF Inner_EvaluateValue
  <1>4. Finishes_Evaluate(s, ctx, n) BY <1>2, GivesRun, Evaluate_Finishes DEF Inner_Finishes_ConditionalThen
  <1>5. Evaluate(s, ctx, n) = r BY <1>3, <1>4, GivesRun, Evaluate_Is DEF Inner_ConditionalThen
  <1> QED BY <1>1, <1>4, <1>5 DEF Breaks
\* a && b, when a is true.
LEMMA RightRuns == \A s, ctx, n, t, v, r : n.type = "LogicalANDExpression" /\ Gives(s, ctx, n.LogicalANDExpression, t, v) /\ ToBooleanValue(v) = TRUE /\ Finishes_EvaluateValue(t, ctx, n.BitwiseORExpression) /\ EvaluateValue(t, ctx, n.BitwiseORExpression) = r
                     => Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = r
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW r, NEW m, m = n.BitwiseORExpression, n.type = "LogicalANDExpression", Gives(s, ctx, n.LogicalANDExpression, t, v), ToBooleanValue(v) = TRUE, Finishes_EvaluateValue(t, ctx, m), EvaluateValue(t, ctx, m) = r
               PROVE  Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = r OBVIOUS
  <1>1. Finishes_LogicalThen(ctx, "&&", m, Ok(t, v)) BY OkIs, LogicalThen_Finishes DEF Inner_Finishes_EvaluateValue
  <1>2. LogicalThen(ctx, "&&", m, Ok(t, v)) = r BY <1>1, OkIs, LogicalThen_Is DEF Inner_EvaluateValue
  <1>3. Finishes_Evaluate(s, ctx, n) BY <1>1, GivesRun, Evaluate_Finishes DEF Inner_Finishes_LogicalThen
  <1> QED BY <1>2, <1>3, GivesRun, Evaluate_Is DEF Inner_LogicalThen
THEOREM GivesRight == \A s, ctx, n, t, v, u, w : n.type = "LogicalANDExpression" /\ Gives(s, ctx, n.LogicalANDExpression, t, v) /\ ToBooleanValue(v) = TRUE /\ Gives(t, ctx, n.BitwiseORExpression, u, w) => Gives(s, ctx, n, u, w)
  BY RightRuns, GivesRun, GivesPlain
THEOREM BreaksRight == \A s, ctx, n, t, v, u, e : n.type = "LogicalANDExpression" /\ Gives(s, ctx, n.LogicalANDExpression, t, v) /\ ToBooleanValue(v) = TRUE /\ Breaks(t, ctx, n.BitwiseORExpression, u, e) => Breaks(s, ctx, n, u, e)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW u, NEW e, n.type = "LogicalANDExpression", Gives(s, ctx, n.LogicalANDExpression, t, v), ToBooleanValue(v) = TRUE, Breaks(t, ctx, n.BitwiseORExpression, u, e) PROVE Breaks(s, ctx, n, u, e) OBVIOUS
  <1>1. PICK r : Thrown(u, e, r) /\ IsValue(e) /\ Finishes_EvaluateValue(t, ctx, n.BitwiseORExpression) /\ EvaluateValue(t, ctx, n.BitwiseORExpression) = r BY BreaksRun
  <1> QED BY <1>1, RightRuns DEF Breaks
\* x = n, where n throws: x keeps its value.
THEOREM BreaksAssigned == \A M, t, ctx, n, x, d, u, e :
     Let(M, t, ctx.lex, x, d) /\ n.type = "AssignmentExpression" /\ n.AssignmentOperator = "=" /\ n.LeftHandSideExpression.type = "IdentifierReference" /\ n.LeftHandSideExpression.strict = TRUE /\ n.LeftHandSideExpression.name = x
     /\ IsAnonymousFunctionDefinition(n.AssignmentExpression) = FALSE /\ Breaks(t, ctx, n.AssignmentExpression, u, e) => Breaks(t, ctx, n, u, e)
  <1> SUFFICES ASSUME NEW M, NEW t, NEW ctx, NEW n, NEW x, NEW d, NEW u, NEW e, NEW to, to = n.LeftHandSideExpression, Let(M, t, ctx.lex, x, d), n.type = "AssignmentExpression", n.AssignmentOperator = "=", to.type = "IdentifierReference", to.strict = TRUE, to.name = x,
                      IsAnonymousFunctionDefinition(n.AssignmentExpression) = FALSE, Breaks(t, ctx, n.AssignmentExpression, u, e) PROVE Breaks(t, ctx, n, u, e) OBVIOUS
  <1>1. PICK r : Thrown(u, e, r) /\ IsValue(e) /\ Finishes_EvaluateValue(t, ctx, n.AssignmentExpression) /\ EvaluateValue(t, ctx, n.AssignmentExpression) = r BY BreaksRun
  <1>2. IsAbrupt(r) /\ ~IsSuspended(r) BY <1>1, ThrownIs
  <1>3. PICK ref : ref = RefTo(d, x) OBVIOUS
  <1>4. ref.type = "reference" BY <1>3 DEF RefTo, Reference
  <1>5. Finishes_Evaluate(t, ctx, to) /\ Evaluate(t, ctx, to) = Ok(t, ref)
    <2>1. Finishes_ResolveBinding(t, ctx, x, TRUE) /\ ResolveBinding(t, ctx, x, TRUE) = Ok(t, ref) BY <1>3, LetRefers, ResolvesTo
    <2>2. Finishes_Evaluate(t, ctx, to) BY <2>1, Evaluate_Finishes DEF Inner_Finishes_ResolveBinding
    <2> QED BY <2>1, <2>2, Evaluate_Is DEF Inner_ResolveBinding
  <1>6. Finishes_EvaluateAssigned(t, ctx, n)
    <2>1. Finishes_EvaluateAssigned(t, ctx, n) BY <1>1, EvaluateAssigned_Finishes DEF Inner_Finishes_EvaluateValue
    <2> QED BY <2>1
  <1>7. EvaluateAssigned(t, ctx, n) = r BY <1>1, <1>6, EvaluateAssigned_Is DEF Inner_EvaluateValue
  <1>8. ~IsAssignmentPattern(to) BY DEF IsAssignmentPattern
  <1>9. Finishes_PutValueThen(ref, r) BY <1>2, PutValueThen_Finishes
  <1>10. PutValueThen(ref, r) = r BY <1>2, <1>9, PutValueThen_Is
  <1>11. Finishes_AssignmentTargetThen(ctx, n, Ok(t, ref)) BY <1>4, <1>6, <1>7, <1>9, OkIs, AssignmentTargetThen_Finishes DEF Inner_EvaluateAssigned, Inner_Finishes_EvaluateAssigned, Inner_Finishes_PutValueThen
  <1>12. AssignmentTargetThen(ctx, n, Ok(t, ref)) = r BY <1>4, <1>7, <1>10, <1>11, OkIs, AssignmentTargetThen_Is DEF Inner_EvaluateAssigned, Inner_PutValueThen
  <1>13. Finishes_EvaluateAssignment(t, ctx, n) BY <1>5, <1>8, <1>11, EvaluateAssignment_Finishes DEF Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_AssignmentTargetThen
  <1>14. EvaluateAssignment(t, ctx, n) = r BY <1>5, <1>8, <1>12, <1>13, EvaluateAssignment_Is DEF Inner_Evaluate, Inner_AssignmentTargetThen
  <1>15. Finishes_Evaluate(t, ctx, n) BY <1>13, Evaluate_Finishes DEF Inner_Finishes_EvaluateAssignment
  <1>16. Evaluate(t, ctx, n) = r BY <1>14, <1>15, Evaluate_Is DEF Inner_EvaluateAssignment
  <1> QED BY <1>1, <1>15, <1>16 DEF Breaks
\* What the statement around it does.
THEOREM ExpressionBreaks == \A s, ctx, n, t, e : n.type = "ExpressionStatement" /\ Breaks(s, ctx, n.Expression, t, e) => Leaves(s, ctx, n, t, Throwing(e))
  BY BreaksRun, ExpressionIs, ThrownComes DEF Leaves
THEOREM IfBreaks == \A s, ctx, n, t, e : n.type = "IfStatement" /\ Breaks(s, ctx, n.Expression, t, e) => Leaves(s, ctx, n, t, Throwing(e))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW e, n.type = "IfStatement", Breaks(s, ctx, n.Expression, t, e) PROVE Leaves(s, ctx, n, t, Throwing(e)) OBVIOUS
  <1>1. PICK r : Thrown(t, e, r) /\ IsValue(e) /\ Finishes_EvaluateValue(s, ctx, n.Expression) /\ EvaluateValue(s, ctx, n.Expression) = r BY BreaksRun
  <1>2. IsAbrupt(r) /\ ~IsSuspended(r) BY <1>1, ThrownIs
  <1>3. Finishes_IfThen(ctx, n, r) BY <1>2, IfThen_Finishes
  <1>4. IfThen(ctx, n, r) = r BY <1>2, <1>3, IfThen_Is
  <1>5. Finishes_EvaluateStatement(s, ctx, n) BY <1>1, <1>3, EvaluateStatement_Finishes DEF Inner_EvaluateValue, Inner_Finishes_EvaluateValue, Inner_Finishes_IfThen, LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1>6. EvaluateStatement(s, ctx, n) = r BY <1>1, <1>4, <1>5, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_IfThen, Inner_EvaluateValue
  <1> QED BY <1>1, <1>5, <1>6, ThrownComes DEF Leaves

\* o.k++ gives what o.k was.
THEOREM GivesCounted == \A s, ctx, n, t, o, k, i, u : n.type = "UpdateExpression" /\ n.operator = "++" /\ n.LeftHandSideExpression # None /\ Points(s, ctx, n.LeftHandSideExpression, t, o, k) /\ Reads(t, o, k, IntV(i))
                                                      /\ IsWhole(i) /\ IsWhole(i + 1) /\ Writes(t, o, k, IntV(i + 1), u) => Gives(s, ctx, n, u, IntV(i))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, NEW k, NEW i, NEW u, n.type = "UpdateExpression", n.operator = "++", n.LeftHandSideExpression # None, Points(s, ctx, n.LeftHandSideExpression, t, o, k),
                      Reads(t, o, k, IntV(i)), IsWhole(i), IsWhole(i + 1), Writes(t, o, k, IntV(i + 1), u) PROVE Gives(s, ctx, n, u, IntV(i)) OBVIOUS
  <1>1. Finishes_UpdateThen(n, Ok(t, PropOf(o, k))) /\ UpdateThen(n, Ok(t, PropOf(o, k))) = Ok(u, IntV(i)) BY UpdatesCounted DEF Points
  <1>2. Finishes_Evaluate(s, ctx, n) BY <1>1, Evaluate_Finishes DEF Points, Inner_Finishes_UpdateThen, Inner_Evaluate, Inner_Finishes_Evaluate, Has
  <1>3. Evaluate(s, ctx, n) = Ok(u, IntV(i)) BY <1>1, <1>2, Evaluate_Is DEF Points, Inner_UpdateThen, Inner_Evaluate, Has
  <1> QED BY <1>2, <1>3, WholeValue, GivesPlain
\* Values that are no numbers are equal only to themselves.
LEMMA EqualsItself == \A v, w : w.type # "number" => IsStrictlyEqual(v, w) = (v = w) BY DEF IsStrictlyEqual
\* k in o, where the object o has the property k or not, itself or through its prototypes.
Answers(s, o, k, b) == IsObject(o) /\ b \in BOOLEAN /\ Finishes_HasProperty(s, o, k) /\ HasProperty(s, o, k) = Ok(s, Bool(b))
LEMMA KeyStays == \A s, k : IsPropertyKey(k) => Finishes_ToPropertyKey(s, k) /\ ToPropertyKey(s, k) = Ok(s, k)
  <1> SUFFICES ASSUME NEW s, NEW k, IsPropertyKey(k) PROVE Finishes_ToPropertyKey(s, k) /\ ToPropertyKey(s, k) = Ok(s, k) OBVIOUS
  <1>1. k.type \in {"string", "symbol"} BY DEF IsPropertyKey
  <1>2. Finishes_ToPrimitive(s, k, "string") BY <1>1, ToPrimitive_Finishes DEF IsObject
  <1>3. ToPrimitive(s, k, "string") = Ok(s, k) BY <1>1, <1>2, ToPrimitive_Is DEF IsObject
  <1>4. k.type = "string" => Finishes_ToStr(s, k) /\ ToStr(s, k) = Ok(s, k)
    <2>1. k.type = "string" => Finishes_ToStr(s, k) BY ToStr_Finishes
    <2> QED BY <2>1, ToStr_Is
  <1>5. Finishes_ToPropertyKey(s, k) BY <1>1, <1>2, <1>3, <1>4, OkIs, ToPropertyKey_Finishes DEF IsSymbol, Inner_ToPrimitive, Inner_Finishes_ToPrimitive, Inner_Finishes_ToStr
  <1> QED BY <1>1, <1>3, <1>4, <1>5, OkIs, ToPropertyKey_Is DEF IsSymbol, Inner_ToPrimitive, Inner_ToStr
THEOREM GivesIn == \A s, ctx, n, t, k, u, o, b : n.type = "RelationalExpression" /\ n.PrivateIdentifier = None /\ n.operator = "in" /\ Gives(s, ctx, n.RelationalExpression, t, k) /\ IsPropertyKey(k)
                                                 /\ Gives(t, ctx, n.ShiftExpression, u, o) /\ Answers(u, o, k, b) => Gives(s, ctx, n, u, Bool(b))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW k, NEW u, NEW o, NEW b, n.type = "RelationalExpression", n.PrivateIdentifier = None, n.operator = "in", Gives(s, ctx, n.RelationalExpression, t, k), IsPropertyKey(k),
                      Gives(t, ctx, n.ShiftExpression, u, o), Answers(u, o, k, b) PROVE Gives(s, ctx, n, u, Bool(b)) OBVIOUS
  <1>1. ~IsNumber(k) /\ IsObject(o) BY DEF IsPropertyKey, IsNumber, Answers
  <1>2. Finishes_RelationalRightThen(k, "in", Ok(u, o)) BY <1>1, KeyStays, OkIs, RelationalRightThen_Finishes DEF Answers, Inner_ToPropertyKey, Inner_Finishes_ToPropertyKey, Inner_Finishes_HasProperty
  <1>3. RelationalRightThen(k, "in", Ok(u, o)) = Ok(u, Bool(b)) BY <1>1, <1>2, KeyStays, OkIs, RelationalRightThen_Is DEF Answers, Inner_ToPropertyKey, Inner_HasProperty
  <1>4. Finishes_RelationalLeftThen(ctx, n, Ok(t, k)) BY <1>2, OkIs, GivesRun, RelationalLeftThen_Finishes DEF Inner_Finishes_RelationalRightThen
  <1>5. RelationalLeftThen(ctx, n, Ok(t, k)) = Ok(u, Bool(b)) BY <1>3, <1>4, OkIs, GivesRun, RelationalLeftThen_Is DEF Inner_RelationalRightThen
  <1>6. Finishes_Evaluate(s, ctx, n) BY <1>4, GivesRun, Evaluate_Finishes DEF Has, Inner_Finishes_RelationalLeftThen
  <1>7. Evaluate(s, ctx, n) = Ok(u, Bool(b)) BY <1>5, <1>6, GivesRun, Evaluate_Is DEF Has, Inner_RelationalLeftThen
  <1> QED BY <1>6, <1>7, BoolIs, GivesPlain DEF Answers

\* Calling f throws e and leaves the objects g.
Fails(M, s, h, f, this, args, g, e) == IsValue(e) /\ \A t : At(M, s, h, t) => \E u, r : Calls(t, f, this, args, r) /\ Thrown(u, e, r) /\ Later(M, t, u) /\ u.objs = g
\* o has the property k or not, with the objects h.
Tells(M, s, h, o, k, b) == \A t : At(M, s, h, t) => Answers(t, o, k, b)
\* The property k of o itself is x, with the objects h.
Owns(M, s, h, o, k, x) == IsValue(x) /\ \A t : At(M, s, h, t) => HasOwn(t, o, k, x)
LEMMA DeeperToo == ASSUME NEW M, NEW s, NEW l, NEW t, IsState(s), At(M, s, l, t)
                   PROVE  /\ \A h, f, this, args, g, e : Fails(M, s, h, f, this, args, g, e) => Fails(M, t, h, f, this, args, g, e)
                          /\ (\A h, o, k, b : Tells(M, s, h, o, k, b) => Tells(M, t, h, o, k, b)) /\ \A h, o, k, x : Owns(M, s, h, o, k, x) => Owns(M, t, h, o, k, x)
  <1>1. \A h, u : At(M, t, h, u) => At(M, s, h, u) BY AtAt
  <1>2. \A h, f, this, args, g, e : Fails(M, s, h, f, this, args, g, e) => Fails(M, t, h, f, this, args, g, e) BY <1>1 DEF Fails
  <1>3. \A h, o, k, b : Tells(M, s, h, o, k, b) => Tells(M, t, h, o, k, b) BY <1>1 DEF Tells
  <1>4. \A h, o, k, x : Owns(M, s, h, o, k, x) => Owns(M, t, h, o, k, x) BY <1>1 DEF Owns
  <1> QED BY <1>2, <1>3, <1>4
\* A template with one expression, which gives a string.
THEOREM GivesTemplate == \A s, ctx, n, l, t, w : n.type = "TemplateLiteral" /\ n.ExpressionList = l /\ l # <<>> /\ Tail(l) = <<>> /\ Gives(s, ctx, Head(l), t, Str(w))
                                                 => Gives(s, ctx, n, t, Str(n.TemplateCookedList[1] \o w \o n.TemplateCookedList[2]))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW l, NEW t, NEW w, NEW k, k = n.TemplateCookedList, n.type = "TemplateLiteral", n.ExpressionList = l, l # <<>>, Tail(l) = <<>>, Gives(s, ctx, Head(l), t, Str(w))
               PROVE  Gives(s, ctx, n, t, Str(k[1] \o w \o k[2])) OBVIOUS
  <1>1. PICK x : x = k[1] \o w \o k[2] OBVIOUS
  <1>2. Finishes_ToStr(t, Str(w)) /\ ToStr(t, Str(w)) = Ok(t, Str(w)) /\ Str(w).value = w
    <2>1. Str(w).type = "string" /\ Str(w).value = w BY DEF Str
    <2>2. Finishes_ToStr(t, Str(w)) BY <2>1, ToStr_Finishes
    <2> QED BY <2>1, <2>2, ToStr_Is
  <1>3. Finishes_TemplateConcat(t, ctx, Tail(k), <<>>, x) /\ TemplateConcat(t, ctx, Tail(k), <<>>, x) = Ok(t, Str(x)) BY TemplateConcat_Finishes, TemplateConcat_Is
  <1>4. Finishes_TemplateThen(ctx, k, l, k[1], Ok(t, Str(w))) BY <1>1, <1>2, <1>3, OkIs, TemplateThen_Finishes DEF Inner_ToStr, Inner_Finishes_ToStr, Inner_Finishes_TemplateConcat
  <1>5. TemplateThen(ctx, k, l, k[1], Ok(t, Str(w))) = Ok(t, Str(x)) BY <1>1, <1>2, <1>3, <1>4, OkIs, TemplateThen_Is DEF Inner_ToStr, Inner_TemplateConcat
  <1>6. Finishes_TemplateConcat(s, ctx, k, l, k[1]) BY <1>4, GivesRun, TemplateConcat_Finishes DEF Inner_Finishes_TemplateThen
  <1>7. TemplateConcat(s, ctx, k, l, k[1]) = Ok(t, Str(x)) BY <1>5, <1>6, GivesRun, TemplateConcat_Is DEF Inner_TemplateThen
  <1>8. Finishes_Evaluate(s, ctx, n) BY <1>6, Evaluate_Finishes DEF Inner_Finishes_TemplateConcat
  <1>9. Evaluate(s, ctx, n) = Ok(t, Str(x)) BY <1>7, <1>8, Evaluate_Is DEF Inner_TemplateConcat
  <1>10. IsValue(Str(x)) BY DEF IsValue, Str
  <1> QED BY <1>1, <1>8, <1>9, <1>10, GivesPlain
====
