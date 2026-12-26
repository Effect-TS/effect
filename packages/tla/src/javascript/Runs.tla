---- MODULE Runs ----
\* What running each kind of syntax does, given what running its parts does.
EXTENDS Rules, Loops

\* n is an expression that takes s to t and gives v.
Gives(s, ctx, n, t, v) ==
  LET r == Evaluate(s, ctx, n) IN Finishes_Evaluate(s, ctx, n) /\ Finishes_GetValueThen(r) /\ GetValueThen(r) = Ok(t, v) /\ IsValue(v)
\* n is a statement that takes s to t. Code goes on after it, or returns v.
Goes(s, ctx, n, t) == Finishes_EvaluateStatement(s, ctx, n) /\ \E v : EvaluateStatement(s, ctx, n) = Ok(t, v)
Ends(s, ctx, n, t, v) == Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = Returned(t, v) /\ IsValue(v)
\* The same for statements one after another.
AllGo(s, ctx, l, t) == \A last : Finishes_StatementListFrom(s, ctx, l, last) /\ \E v : StatementListFrom(s, ctx, l, last) = Ok(t, v)
AllEnd(s, ctx, l, t, v) == IsValue(v) /\ \A last : Finishes_StatementListFrom(s, ctx, l, last) /\ StatementListFrom(s, ctx, l, last) = Returned(t, v)
\* Calling f takes s to r.s, and ends as r says.
Calls(s, f, this, args, r) == IsCallable(s, f) /\ Finishes_Call(s, f, this, args) /\ Call(s, f, this, args) = r

LEMMA GivesRun == \A s, ctx, n, t, v : Gives(s, ctx, n, t, v) => /\ Finishes_EvaluateValue(s, ctx, n) /\ Inner_Finishes_EvaluateValue(s, ctx, n)
                                                                 /\ EvaluateValue(s, ctx, n) = Ok(t, v) /\ Inner_EvaluateValue(s, ctx, n) = Ok(t, v) /\ IsValue(v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, Gives(s, ctx, n, t, v)
               PROVE  Finishes_EvaluateValue(s, ctx, n) /\ Inner_Finishes_EvaluateValue(s, ctx, n) /\ EvaluateValue(s, ctx, n) = Ok(t, v) /\ Inner_EvaluateValue(s, ctx, n) = Ok(t, v) /\ IsValue(v) OBVIOUS
  <1>1. Finishes_EvaluateValue(s, ctx, n) BY EvaluateValue_Finishes DEF Gives, Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_GetValueThen
  <1>2. EvaluateValue(s, ctx, n) = Ok(t, v) BY <1>1, EvaluateValue_Is DEF Gives, Inner_Evaluate, Inner_GetValueThen
  <1> QED BY <1>1, <1>2 DEF Gives, Inner_EvaluateValue, Inner_Finishes_EvaluateValue
LEMMA GivesAt == \A s, ctx, n, t, x, v : Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = Ok(t, x) /\ Finishes_GetValue(t, x) /\ GetValue(t, x) = Ok(t, v) /\ IsValue(v) => Gives(s, ctx, n, t, v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW x, NEW v, Finishes_Evaluate(s, ctx, n), Evaluate(s, ctx, n) = Ok(t, x), Finishes_GetValue(t, x), GetValue(t, x) = Ok(t, v), IsValue(v)
               PROVE  Gives(s, ctx, n, t, v) OBVIOUS
  <1>1. Finishes_GetValueThen(Ok(t, x)) BY OkIs, GetValueThen_Finishes DEF Inner_Finishes_GetValue
  <1>2. GetValueThen(Ok(t, x)) = Ok(t, v) BY <1>1, OkIs, GetValueThen_Is DEF Inner_GetValue
  <1> QED BY <1>1, <1>2 DEF Gives
LEMMA GivesPlain == \A s, ctx, n, t, v : Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = Ok(t, v) /\ IsValue(v) => Gives(s, ctx, n, t, v)
  BY GivesAt, PlainIs
THEOREM GivesName == \A M, s, ctx, n, v : n.type = "IdentifierReference" /\ n.strict = TRUE /\ Var(M, s, ctx.lex, n.name, v) => Gives(s, ctx, n, s, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW ctx, NEW n, NEW v, n.type = "IdentifierReference", n.strict = TRUE, Var(M, s, ctx.lex, n.name, v) PROVE Gives(s, ctx, n, s, v) OBVIOUS
  <1>1. PICK d : Refers(s, ctx.lex, n.name, d, v) BY VarFound
  <1>2. IsValue(v) BY VarFound
  <1>3. Finishes_ResolveBinding(s, ctx, n.name, TRUE) /\ ResolveBinding(s, ctx, n.name, TRUE) = Ok(s, RefTo(d, n.name)) BY <1>1, RefersResolves
  <1>4. Finishes_Evaluate(s, ctx, n) BY <1>3, Evaluate_Finishes DEF Inner_Finishes_ResolveBinding
  <1>5. Evaluate(s, ctx, n) = Ok(s, RefTo(d, n.name)) BY <1>3, <1>4, Evaluate_Is DEF Inner_ResolveBinding
  <1>6. Finishes_GetValue(s, RefTo(d, n.name)) /\ GetValue(s, RefTo(d, n.name)) = Ok(s, v) BY <1>1, RefersValue
  <1> QED BY <1>2, <1>4, <1>5, <1>6, GivesAt
THEOREM GivesThis == \A s, ctx, n, v : n.type = "ThisExpression" /\ This(s, ctx.lex, v) => Gives(s, ctx, n, s, v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW v, n.type = "ThisExpression", This(s, ctx.lex, v) PROVE Gives(s, ctx, n, s, v) OBVIOUS
  <1>1. IsValue(v) BY DEF This, OwnThis
  <1>2. ResolveThisBinding(s, ctx) = Ok(s, v) BY ThisFound DEF ResolveThisBinding
  <1>3. Finishes_Evaluate(s, ctx, n) BY Evaluate_Finishes
  <1>4. Evaluate(s, ctx, n) = Ok(s, v) BY <1>2, <1>3, Evaluate_Is
  <1> QED BY <1>1, <1>3, <1>4, GivesPlain
\* What a condition makes of a value.
IsTrue(v) == ToBooleanValue(v) = TRUE
IsFalse(v) == ToBooleanValue(v) = FALSE
LEMMA BoolIs == \A b \in BOOLEAN : IsValue(Bool(b)) /\ ToBooleanValue(Bool(b)) = b BY DEF IsValue, Bool, True, False, ToBooleanValue
THEOREM GivesBoolean == \A s, ctx, n : n.type = "BooleanLiteral" /\ n.value \in BOOLEAN => Gives(s, ctx, n, s, Bool(n.value))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, n.type = "BooleanLiteral", n.value \in BOOLEAN PROVE Gives(s, ctx, n, s, Bool(n.value)) OBVIOUS
  <1>1. Finishes_Evaluate(s, ctx, n) BY Evaluate_Finishes
  <1>2. Evaluate(s, ctx, n) = Ok(s, Bool(n.value)) BY <1>1, Evaluate_Is
  <1> QED BY <1>1, <1>2, BoolIs, GivesPlain
THEOREM GivesInside == \A s, ctx, n, t, v : n.type = "ParenthesizedExpression" /\ Gives(s, ctx, n.Expression, t, v) => Gives(s, ctx, n, t, v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW x, x = Evaluate(s, ctx, n.Expression), n.type = "ParenthesizedExpression", Gives(s, ctx, n.Expression, t, v) PROVE Gives(s, ctx, n, t, v) OBVIOUS
  <1>1. Finishes_Evaluate(s, ctx, n) BY Evaluate_Finishes DEF Gives, Inner_Finishes_Evaluate
  <1>2. Evaluate(s, ctx, n) = x BY <1>1, Evaluate_Is DEF Inner_Evaluate
  <1> QED BY <1>1, <1>2 DEF Gives
THEOREM GivesNot == \A s, ctx, n, t, v : n.type = "UnaryExpression" /\ n.operator = "!" /\ Gives(s, ctx, n.UnaryExpression, t, v) /\ ToBooleanValue(v) \in BOOLEAN => Gives(s, ctx, n, t, Bool(~ToBooleanValue(v)))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, n.type = "UnaryExpression", n.operator = "!", Gives(s, ctx, n.UnaryExpression, t, v), ToBooleanValue(v) \in BOOLEAN
               PROVE  Gives(s, ctx, n, t, Bool(~ToBooleanValue(v))) OBVIOUS
  <1>2. Finishes_UnaryThen("!", Ok(t, v)) BY OkIs, UnaryThen_Finishes
  <1>1. UnaryThen("!", Ok(t, v)) = Ok(t, Bool(~ToBooleanValue(v))) BY <1>2, OkIs, UnaryThen_Is
  <1>3. Finishes_EvaluateUnaryExpression(s, ctx, n) BY <1>2, GivesRun, EvaluateUnaryExpression_Finishes DEF Inner_Finishes_UnaryThen
  <1>4. EvaluateUnaryExpression(s, ctx, n) = Ok(t, Bool(~ToBooleanValue(v))) BY <1>1, <1>3, GivesRun, EvaluateUnaryExpression_Is DEF Inner_UnaryThen
  <1>5. Finishes_Evaluate(s, ctx, n) BY <1>3, Evaluate_Finishes DEF Inner_Finishes_EvaluateUnaryExpression
  <1>6. Evaluate(s, ctx, n) = Ok(t, Bool(~ToBooleanValue(v))) BY <1>4, <1>5, Evaluate_Is DEF Inner_EvaluateUnaryExpression
  <1>7. IsValue(Bool(~ToBooleanValue(v))) BY BoolIs
  <1> QED BY <1>5, <1>6, <1>7, GivesPlain
LEMMA EqualsUndefined == \A v : IsStrictlyEqual(v, Undefined) = (v = Undefined) BY DEF IsStrictlyEqual, Undefined
THEOREM GivesEqual == \A s, ctx, n, t, v, u, w :
     n.type = "EqualityExpression" /\ n.operator \in {"===", "!=="} /\ Gives(s, ctx, n.EqualityExpression, t, v) /\ Gives(t, ctx, n.RelationalExpression, u, w) /\ IsStrictlyEqual(v, w) \in BOOLEAN =>
       Gives(s, ctx, n, u, Bool(IF n.operator = "===" THEN IsStrictlyEqual(v, w) ELSE ~IsStrictlyEqual(v, w)))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW u, NEW w, NEW b, b = (IF n.operator = "===" THEN IsStrictlyEqual(v, w) ELSE ~IsStrictlyEqual(v, w)),
                      n.type = "EqualityExpression", n.operator \in {"===", "!=="}, Gives(s, ctx, n.EqualityExpression, t, v), Gives(t, ctx, n.RelationalExpression, u, w), IsStrictlyEqual(v, w) \in BOOLEAN
               PROVE  Gives(s, ctx, n, u, Bool(b)) OBVIOUS
  <1>1. Finishes_EqualityRightThen(v, n.operator, Ok(u, w)) BY OkIs, EqualityRightThen_Finishes
  <1>2. EqualityRightThen(v, n.operator, Ok(u, w)) = Ok(u, Bool(b)) BY <1>1, OkIs, EqualityRightThen_Is
  <1>3. Finishes_EqualityLeftThen(ctx, n, Ok(t, v)) BY <1>1, OkIs, GivesRun, EqualityLeftThen_Finishes DEF Inner_Finishes_EqualityRightThen
  <1>4. EqualityLeftThen(ctx, n, Ok(t, v)) = Ok(u, Bool(b)) BY <1>2, <1>3, OkIs, GivesRun, EqualityLeftThen_Is DEF Inner_EqualityRightThen
  <1>5. Finishes_Evaluate(s, ctx, n) BY <1>3, GivesRun, Evaluate_Finishes DEF Inner_Finishes_EqualityLeftThen
  <1>6. Evaluate(s, ctx, n) = Ok(u, Bool(b)) BY <1>4, <1>5, GivesRun, Evaluate_Is DEF Inner_EqualityLeftThen
  <1>7. IsValue(Bool(b)) BY BoolIs
  <1> QED BY <1>5, <1>6, <1>7, GivesPlain
\* a !== b, and what it gives when they are the same and when not.
LEMMA GivesSame == \A s, ctx, n, t, v, u, w :
     n.type = "EqualityExpression" /\ n.operator = "!==" /\ Gives(s, ctx, n.EqualityExpression, t, v) /\ Gives(t, ctx, n.RelationalExpression, u, w) /\ IsStrictlyEqual(v, w) = TRUE => Gives(s, ctx, n, u, Bool(FALSE))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW u, NEW w, n.type = "EqualityExpression", n.operator = "!==", Gives(s, ctx, n.EqualityExpression, t, v), Gives(t, ctx, n.RelationalExpression, u, w), IsStrictlyEqual(v, w) = TRUE
               PROVE  Gives(s, ctx, n, u, Bool(FALSE)) OBVIOUS
  <1>1. (IF n.operator = "===" THEN IsStrictlyEqual(v, w) ELSE ~IsStrictlyEqual(v, w)) = FALSE OBVIOUS
  <1> QED BY <1>1, GivesEqual
LEMMA GivesOther == \A s, ctx, n, t, v, u, w :
     n.type = "EqualityExpression" /\ n.operator = "!==" /\ Gives(s, ctx, n.EqualityExpression, t, v) /\ Gives(t, ctx, n.RelationalExpression, u, w) /\ IsStrictlyEqual(v, w) = FALSE => Gives(s, ctx, n, u, Bool(TRUE))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW u, NEW w, n.type = "EqualityExpression", n.operator = "!==", Gives(s, ctx, n.EqualityExpression, t, v), Gives(t, ctx, n.RelationalExpression, u, w), IsStrictlyEqual(v, w) = FALSE
               PROVE  Gives(s, ctx, n, u, Bool(TRUE)) OBVIOUS
  <1>1. (IF n.operator = "===" THEN IsStrictlyEqual(v, w) ELSE ~IsStrictlyEqual(v, w)) = TRUE OBVIOUS
  <1> QED BY <1>1, GivesEqual

\* c ? a : b
THEOREM GivesChosen == \A s, ctx, n, t, c, u, v : LET m == IF ToBooleanValue(c) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b IN
     n.type = "ConditionalExpression" /\ Gives(s, ctx, n.ShortCircuitExpression, t, c) /\ Gives(t, ctx, m, u, v) => Gives(s, ctx, n, u, v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW c, NEW u, NEW v, NEW m, m = (IF ToBooleanValue(c) THEN n.AssignmentExpression_a ELSE n.AssignmentExpression_b),
                      n.type = "ConditionalExpression", Gives(s, ctx, n.ShortCircuitExpression, t, c), Gives(t, ctx, m, u, v) PROVE Gives(s, ctx, n, u, v) OBVIOUS
  <1>1. Finishes_ConditionalThen(ctx, n, Ok(t, c)) BY OkIs, GivesRun, ConditionalThen_Finishes
  <1>2. ConditionalThen(ctx, n, Ok(t, c)) = Ok(u, v) BY <1>1, OkIs, GivesRun, ConditionalThen_Is
  <1>3. Finishes_Evaluate(s, ctx, n) BY <1>1, GivesRun, Evaluate_Finishes DEF Inner_Finishes_ConditionalThen
  <1>4. Evaluate(s, ctx, n) = Ok(u, v) BY <1>2, <1>3, GivesRun, Evaluate_Is DEF Inner_ConditionalThen
  <1> QED BY <1>3, <1>4, GivesRun, GivesPlain

\* a && b, when a is false: b does not run.
THEOREM GivesLeft == \A s, ctx, n, t, v : n.type = "LogicalANDExpression" /\ Gives(s, ctx, n.LogicalANDExpression, t, v) /\ ToBooleanValue(v) = FALSE => Gives(s, ctx, n, t, v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, n.type = "LogicalANDExpression", Gives(s, ctx, n.LogicalANDExpression, t, v), ToBooleanValue(v) = FALSE PROVE Gives(s, ctx, n, t, v) OBVIOUS
  <1>1. Finishes_LogicalThen(ctx, "&&", n.BitwiseORExpression, Ok(t, v)) BY OkIs, LogicalThen_Finishes
  <1>2. LogicalThen(ctx, "&&", n.BitwiseORExpression, Ok(t, v)) = Ok(t, v) BY <1>1, OkIs, LogicalThen_Is
  <1>3. Finishes_Evaluate(s, ctx, n) BY <1>1, GivesRun, Evaluate_Finishes DEF Inner_Finishes_LogicalThen
  <1>4. Evaluate(s, ctx, n) = Ok(t, v) BY <1>2, <1>3, GivesRun, Evaluate_Is DEF Inner_LogicalThen
  <1> QED BY <1>3, <1>4, GivesRun, GivesPlain

\* o.name and o[e] say which property is read, written or called.
PropOf(o, k) == Reference(o, k, TRUE, Empty)
Points(s, ctx, n, t, o, k) == Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = Ok(t, PropOf(o, k)) /\ IsPropertyKey(k)
THEOREM PointsName == \A s, ctx, n, t, o : n.type = "MemberExpression" /\ n.strict = TRUE /\ n.IdentifierName # None /\ Gives(s, ctx, n.MemberExpression, t, o) => Points(s, ctx, n, t, o, Str(n.IdentifierName.name))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, n.type = "MemberExpression", n.strict = TRUE, n.IdentifierName # None, Gives(s, ctx, n.MemberExpression, t, o) PROVE Points(s, ctx, n, t, o, Str(n.IdentifierName.name)) OBVIOUS
  <1>1. Finishes_MemberBaseThen(ctx, n, Ok(t, o)) BY OkIs, MemberBaseThen_Finishes DEF Has
  <1>2. MemberBaseThen(ctx, n, Ok(t, o)) = Ok(t, PropOf(o, Str(n.IdentifierName.name))) BY <1>1, OkIs, MemberBaseThen_Is DEF Has, PropOf
  <1>3. Finishes_Evaluate(s, ctx, n) BY <1>1, GivesRun, Evaluate_Finishes DEF Inner_Finishes_MemberBaseThen
  <1>4. IsPropertyKey(Str(n.IdentifierName.name)) BY DEF IsPropertyKey, Str
  <1> QED BY <1>2, <1>3, <1>4, GivesRun, Evaluate_Is DEF Points, Inner_MemberBaseThen
THEOREM PointsKey == \A s, ctx, n, t, o, u, k : n.type = "MemberExpression" /\ n.strict = TRUE /\ n.IdentifierName = None /\ n.PrivateIdentifier = None /\ Gives(s, ctx, n.MemberExpression, t, o)
                                               /\ Gives(t, ctx, n.Expression, u, k) /\ IsPropertyKey(k) => Points(s, ctx, n, u, o, k)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, NEW u, NEW k, n.type = "MemberExpression", n.strict = TRUE, n.IdentifierName = None, n.PrivateIdentifier = None, Gives(s, ctx, n.MemberExpression, t, o),
                      Gives(t, ctx, n.Expression, u, k), IsPropertyKey(k) PROVE Points(s, ctx, n, u, o, k) OBVIOUS
  <1>0. MemberKeyThen(o, TRUE, Ok(u, k)) = Ok(u, PropOf(o, k)) BY OkIs DEF PropOf, MemberKeyThen
  <1>1. Finishes_MemberBaseThen(ctx, n, Ok(t, o)) BY <1>0, OkIs, GivesRun, MemberBaseThen_Finishes DEF Has
  <1>2. MemberBaseThen(ctx, n, Ok(t, o)) = Ok(u, PropOf(o, k)) BY <1>0, <1>1, OkIs, GivesRun, MemberBaseThen_Is DEF Has
  <1>3. Finishes_Evaluate(s, ctx, n) BY <1>1, GivesRun, Evaluate_Finishes DEF Inner_Finishes_MemberBaseThen
  <1> QED BY <1>2, <1>3, GivesRun, Evaluate_Is DEF Points, Inner_MemberBaseThen
LEMMA PropIs == ASSUME NEW s, NEW o, NEW k, o.type = "object", IsPropertyKey(k)
                PROVE  LET ref == PropOf(o, k) IN
                       /\ ref.type = "reference" /\ ref.base = o /\ ref.name = k /\ ref.strict = TRUE /\ GetThisValue(ref) = o
                       /\ ~IsUnresolvableReference(ref) /\ IsPropertyReference(ref) /\ IsObject(ref.base) /\ ref.name.type # "private"
                       /\ ToObject(s, o) = Ok(s, o)
  BY DEF PropOf, Reference, GetThisValue, IsUnresolvableReference, IsPropertyReference, IsObject, IsPropertyKey, ToObject
LEMMA PropRead == \A s, o, k, x : Reads(s, o, k, x) /\ IsPropertyKey(k) => IsValue(x) /\ IsIn(s, o) /\ Finishes_GetValue(s, PropOf(o, k)) /\ GetValue(s, PropOf(o, k)) = Ok(s, x)
  <1> SUFFICES ASSUME NEW s, NEW o, NEW k, NEW x, Reads(s, o, k, x), IsPropertyKey(k) PROVE IsValue(x) /\ IsIn(s, o) /\ Finishes_GetValue(s, PropOf(o, k)) /\ GetValue(s, PropOf(o, k)) = Ok(s, x) OBVIOUS
  <1>1. IsIn(s, o) /\ IsValue(x) BY ReadsOfObject
  <1>2. o.type = "object" BY <1>1 DEF IsIn
  <1>3. Finishes_GetV(s, o, k, o) /\ GetV(s, o, k, o) = Ok(s, x) BY ReadsIs
  <1>4. Finishes_GetValue(s, PropOf(o, k)) BY <1>2, <1>3, PropIs, OkIs, GetValue_Finishes DEF Inner_Finishes_GetV
  <1> QED BY <1>1, <1>2, <1>3, <1>4, PropIs, OkIs, GetValue_Is DEF Inner_GetV
THEOREM GivesProperty == \A s, ctx, n, t, o, k, x : Points(s, ctx, n, t, o, k) /\ Reads(t, o, k, x) => Gives(s, ctx, n, t, x)
  BY PropRead, GivesAt DEF Points
\* Writing x to the property k of o takes s to t.
Writes(s, o, k, x, t) == o.type = "object" /\ Finishes_SetV(s, o, k, x, o) /\ SetV(s, o, k, x, o) = Ok(t, True)
LEMMA FieldWrites == \A s, o, name, x : IsName(name) /\ HasField(s, o, name) /\ IsValue(x) => Writes(s, o, Str(name), x, SetField(s, o, name, x))
  BY WritesField DEF Writes, HasField, IsIn
LEMMA PropWrite == \A s, o, k, x, t : Writes(s, o, k, x, t) /\ IsPropertyKey(k) => Finishes_PutValue(s, PropOf(o, k), x) /\ PutValue(s, PropOf(o, k), x) = Ok(t, Empty)
  <1> SUFFICES ASSUME NEW s, NEW o, NEW k, NEW x, NEW t, Writes(s, o, k, x, t), IsPropertyKey(k) PROVE Finishes_PutValue(s, PropOf(o, k), x) /\ PutValue(s, PropOf(o, k), x) = Ok(t, Empty) OBVIOUS
  <1>1. True # False BY DEF True, False
  <1>2. Finishes_PutValue(s, PropOf(o, k), x) BY PropIs, OkIs, PutValue_Finishes DEF Writes, Inner_Finishes_SetV
  <1> QED BY <1>1, <1>2, PropIs, OkIs, PutValue_Is DEF Writes, Inner_SetV
THEOREM GivesWritten == \A s, ctx, n, t, o, k, u, x, w :
     n.type = "AssignmentExpression" /\ n.AssignmentOperator = "=" /\ n.LeftHandSideExpression.type = "MemberExpression" /\ Points(s, ctx, n.LeftHandSideExpression, t, o, k)
     /\ Gives(t, ctx, n.AssignmentExpression, u, x) /\ Writes(u, o, k, x, w) => Gives(s, ctx, n, w, x)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW to, to = n.LeftHandSideExpression, NEW t, NEW o, NEW k, NEW u, NEW x, NEW w, n.type = "AssignmentExpression", n.AssignmentOperator = "=", to.type = "MemberExpression",
                      Points(s, ctx, to, t, o, k), Gives(t, ctx, n.AssignmentExpression, u, x), Writes(u, o, k, x, w) PROVE Gives(s, ctx, n, w, x) OBVIOUS
  <1> DEFINE ref == PropOf(o, k)
  <1>2. Finishes_PutValue(u, ref, x) /\ PutValue(u, ref, x) = Ok(w, Empty) BY PropWrite DEF Points
  <1>3. Finishes_EvaluateAssigned(t, ctx, n) /\ EvaluateAssigned(t, ctx, n) = Ok(u, x) BY GivesRun, EvaluateAssigned_Finishes, EvaluateAssigned_Is DEF IsIdentifierRef
  <1>4. Finishes_PutValueThen(ref, Ok(u, x)) BY <1>2, OkIs, PutValueThen_Finishes DEF Inner_Finishes_PutValue
  <1>5. PutValueThen(ref, Ok(u, x)) = Ok(w, x) BY <1>2, <1>4, OkIs, PutValueThen_Is DEF Inner_PutValue
  <1>6. ref.type = "reference" BY DEF PropOf, Reference
  <1>7. Finishes_AssignmentTargetThen(ctx, n, Ok(t, ref)) BY <1>3, <1>4, <1>6, OkIs, AssignmentTargetThen_Finishes DEF Inner_EvaluateAssigned, Inner_Finishes_EvaluateAssigned, Inner_Finishes_PutValueThen
  <1>8. AssignmentTargetThen(ctx, n, Ok(t, ref)) = Ok(w, x) BY <1>3, <1>5, <1>6, <1>7, OkIs, AssignmentTargetThen_Is DEF Inner_EvaluateAssigned, Inner_PutValueThen
  <1>9. Finishes_EvaluateAssignment(s, ctx, n) /\ EvaluateAssignment(s, ctx, n) = Ok(w, x)
    <2>1. ~IsAssignmentPattern(to) BY DEF IsAssignmentPattern
    <2>2. Finishes_EvaluateAssignment(s, ctx, n) BY <1>7, <2>1, EvaluateAssignment_Finishes DEF Points, Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_AssignmentTargetThen
    <2> QED BY <1>8, <2>1, <2>2, EvaluateAssignment_Is DEF Points, Inner_Evaluate, Inner_AssignmentTargetThen
  <1>10. Finishes_Evaluate(s, ctx, n) BY <1>9, Evaluate_Finishes DEF Inner_Finishes_EvaluateAssignment
  <1>11. Evaluate(s, ctx, n) = Ok(w, x) BY <1>9, <1>10, Evaluate_Is DEF Inner_EvaluateAssignment
  <1>12. IsValue(x) BY GivesRun
  <1> QED BY <1>10, <1>11, <1>12, GivesPlain

\* The arguments of a call, one after another. before has those already evaluated.
GivesArgs(s, ctx, l, before, t, args) == Finishes_ArgumentsAccumulate(s, ctx, l, before) /\ ArgumentsAccumulate(s, ctx, l, before) = Ok(t, args)
LEMMA ArgsNone == \A s, ctx, before : GivesArgs(s, ctx, <<>>, before, s, before) BY ArgumentsAccumulate_Finishes, ArgumentsAccumulate_Is DEF GivesArgs
LEMMA Two == \A a, b : Append(Append(<<>>, a), b) = <<a, b>>
  <1> SUFFICES ASSUME NEW a, NEW b PROVE Append(Append(<<>>, a), b) = <<a, b>> OBVIOUS
  <1> DEFINE S == {a, b}
  <1>1. Append(<<>>, a) \in Seq(S) /\ Len(Append(<<>>, a)) = 1 /\ Append(<<>>, a)[1] = a OBVIOUS
  <1>2. PICK l : l = Append(<<>>, a) OBVIOUS
  <1>3. Append(l, b) \in Seq(S) /\ Len(Append(l, b)) = 2 /\ Append(l, b)[1] = a /\ Append(l, b)[2] = b BY <1>1, <1>2
  <1>4. <<a, b>> \in Seq(S) /\ Len(<<a, b>>) = 2 /\ <<a, b>>[1] = a /\ <<a, b>>[2] = b OBVIOUS
  <1>5. \A i \in 1..2 : i = 1 \/ i = 2 OBVIOUS
  <1> QED BY <1>2, <1>3, <1>4, <1>5, SameSeq DEF IsSeq
LEMMA One == \A a : Append(<<>>, a) = <<a>> OBVIOUS
LEMMA Three == \A a, b, c : Append(<<a, b>>, c) = <<a, b, c>>
  <1> SUFFICES ASSUME NEW a, NEW b, NEW c PROVE Append(<<a, b>>, c) = <<a, b, c>> OBVIOUS
  <1> DEFINE S == {a, b, c}
  <1>1. <<a, b>> \in Seq(S) /\ Len(<<a, b>>) = 2 /\ <<a, b>>[1] = a /\ <<a, b>>[2] = b OBVIOUS
  <1>2. PICK l : l = <<a, b>> OBVIOUS
  <1>3. Append(l, c) \in Seq(S) /\ Len(Append(l, c)) = 3 /\ Append(l, c)[1] = a /\ Append(l, c)[2] = b /\ Append(l, c)[3] = c BY <1>1, <1>2
  <1>4. <<a, b, c>> \in Seq(S) /\ Len(<<a, b, c>>) = 3 /\ <<a, b, c>>[1] = a /\ <<a, b, c>>[2] = b /\ <<a, b, c>>[3] = c OBVIOUS
  <1>5. \A i \in 1..3 : i = 1 \/ i = 2 \/ i = 3 OBVIOUS
  <1> QED BY <1>2, <1>3, <1>4, <1>5, SameSeq DEF IsSeq
LEMMA ArgsMore == \A s, ctx, l, before, t, v, u, args : l # <<>> /\ Head(l).type # "AssignmentRestElement" /\ Gives(s, ctx, Head(l), t, v) /\ GivesArgs(t, ctx, Tail(l), Append(before, v), u, args) =>
                    GivesArgs(s, ctx, l, before, u, args)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW l, NEW before, NEW t, NEW v, NEW u, NEW args, l # <<>>, Head(l).type # "AssignmentRestElement", Gives(s, ctx, Head(l), t, v),
                      GivesArgs(t, ctx, Tail(l), Append(before, v), u, args) PROVE GivesArgs(s, ctx, l, before, u, args) OBVIOUS
  <1>1. Finishes_ArgumentThen(ctx, Tail(l), before, Ok(t, v)) BY OkIs, ArgumentThen_Finishes DEF GivesArgs, Inner_Finishes_ArgumentsAccumulate
  <1>2. ArgumentThen(ctx, Tail(l), before, Ok(t, v)) = Ok(u, args) BY <1>1, OkIs, ArgumentThen_Is DEF GivesArgs, Inner_ArgumentsAccumulate
  <1>3. Finishes_ArgumentsAccumulate(s, ctx, l, before) BY <1>1, GivesRun, ArgumentsAccumulate_Finishes DEF Inner_Finishes_ArgumentThen
  <1> QED BY <1>2, <1>3, GivesRun, ArgumentsAccumulate_Is DEF GivesArgs, Inner_ArgumentThen
LEMMA ArgsOne == \A s, ctx, l, t, v : l # <<>> /\ Tail(l) = <<>> /\ Head(l).type # "AssignmentRestElement" /\ Gives(s, ctx, Head(l), t, v) => GivesArgs(s, ctx, l, <<>>, t, <<v>>)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW l, NEW t, NEW v, l # <<>>, Tail(l) = <<>>, Head(l).type # "AssignmentRestElement", Gives(s, ctx, Head(l), t, v) PROVE GivesArgs(s, ctx, l, <<>>, t, <<v>>) OBVIOUS
  <1>1. GivesArgs(t, ctx, <<>>, <<v>>, t, <<v>>) BY ArgsNone
  <1>2. Append(<<>>, v) = <<v>> BY One
  <1> QED BY <1>1, <1>2, ArgsMore
\* o.name(...) and o[e](...) call what the property holds, with o as this.
\* The call ends as r says.
THEOREM MethodRuns == \A s, ctx, n, t, o, k, f, u, args, r :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ Points(s, ctx, n.CallExpression, t, o, k) /\ Reads(t, o, k, f) /\ GivesArgs(t, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, o, args, r) =>
       Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = r
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, NEW k, NEW f, NEW u, NEW args, NEW r, n.type = "CallExpression", n.isTail = FALSE, Points(s, ctx, n.CallExpression, t, o, k), Reads(t, o, k, f),
                      GivesArgs(t, ctx, n.Arguments, <<>>, u, args), Calls(u, f, o, args, r) PROVE Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = r OBVIOUS
  <1> DEFINE ref == PropOf(o, k)
             q == Ok(t, ref)
  <1>1. Finishes_GetValue(t, ref) /\ GetValue(t, ref) = Ok(t, f) /\ IsPropertyReference(ref) /\ ref.type = "reference" /\ GetThisValue(ref) = o
    <2>1. o.type = "object" BY ReadsOfObject DEF IsIn
    <2> QED BY <2>1, PropRead, PropIs DEF Points
  <1>2. CallThisValue(t, ref) = o BY <1>1 DEF CallThisValue
  <1> HIDE DEF ref
  <1>3. Finishes_ArgumentListEvaluation(t, ctx, n.Arguments) /\ ArgumentListEvaluation(t, ctx, n.Arguments) = Ok(u, args)
    <2>1. Finishes_ArgumentListEvaluation(t, ctx, n.Arguments) BY ArgumentListEvaluation_Finishes DEF GivesArgs, Inner_Finishes_ArgumentsAccumulate
    <2> QED BY <2>1, ArgumentListEvaluation_Is DEF GivesArgs, Inner_ArgumentsAccumulate
  <1>4. Finishes_CallArgumentsThen(f, o, FALSE, Ok(u, args)) BY OkIs, CallArgumentsThen_Finishes DEF Calls, Inner_Finishes_Call
  <1>5. CallArgumentsThen(f, o, FALSE, Ok(u, args)) = r BY <1>4, OkIs, CallArgumentsThen_Is DEF Calls, Inner_Call
  <1>6. Finishes_EvaluateCall(t, ctx, f, ref, n.Arguments, FALSE) BY <1>2, <1>3, <1>4, EvaluateCall_Finishes DEF Inner_ArgumentListEvaluation, Inner_Finishes_ArgumentListEvaluation, Inner_Finishes_CallArgumentsThen
  <1>7. EvaluateCall(t, ctx, f, ref, n.Arguments, FALSE) = r BY <1>2, <1>3, <1>5, <1>6, EvaluateCall_Is DEF Inner_ArgumentListEvaluation, Inner_CallArgumentsThen
  <1>8. Finishes_CallCalleeThen(ctx, n, q) BY <1>1, <1>6, OkIs, CallCalleeThen_Finishes DEF Inner_Finishes_GetValue, Inner_GetValue, Inner_Finishes_EvaluateCall
  <1>9. CallCalleeThen(ctx, n, q) = r BY <1>1, <1>7, <1>8, OkIs, CallCalleeThen_Is DEF Inner_GetValue, Inner_EvaluateCall
  <1>10. Finishes_Evaluate(s, ctx, n) BY <1>8, Evaluate_Finishes DEF Points, ref, Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_CallCalleeThen
  <1>11. Evaluate(s, ctx, n) = r BY <1>9, <1>10, Evaluate_Is DEF Points, ref, Inner_Evaluate, Inner_CallCalleeThen
  <1> QED BY <1>10, <1>11
THEOREM GivesMethod == \A s, ctx, n, t, o, k, f, u, args, w, x :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ Points(s, ctx, n.CallExpression, t, o, k) /\ Reads(t, o, k, f) /\ GivesArgs(t, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, o, args, Ok(w, x)) /\ IsValue(x) =>
       Gives(s, ctx, n, w, x)
  BY MethodRuns, GivesPlain
\* f(...) calls what the variable f holds, without this.
THEOREM NamedCallRuns == \A s, ctx, n, f, u, args, z, d :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ n.CallExpression.type = "IdentifierReference" /\ n.CallExpression.strict = TRUE /\ n.CallExpression.name # N("eval") /\ Refers(s, ctx.lex, n.CallExpression.name, d, f)
     /\ GivesArgs(s, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, Undefined, args, z) => Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = z
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW f, NEW u, NEW args, NEW z, NEW d, NEW c, c = n.CallExpression, n.type = "CallExpression", n.isTail = FALSE, c.type = "IdentifierReference", c.strict = TRUE, c.name # N("eval"),
                      Refers(s, ctx.lex, c.name, d, f), GivesArgs(s, ctx, n.Arguments, <<>>, u, args), Calls(u, f, Undefined, args, z) PROVE Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = z OBVIOUS
  <1>1. Refers(s, ctx.lex, c.name, d, f) OBVIOUS
  <1> DEFINE ref == RefTo(d, c.name)
             r == Ok(s, ref)
  <1>2. Finishes_GetValue(s, ref) /\ GetValue(s, ref) = Ok(s, f) BY <1>1, RefersValue
  <1>3. Finishes_Evaluate(s, ctx, c) /\ Evaluate(s, ctx, c) = r
    <2>1. Finishes_ResolveBinding(s, ctx, c.name, TRUE) /\ ResolveBinding(s, ctx, c.name, TRUE) = r BY <1>1, RefersResolves
    <2>2. Finishes_Evaluate(s, ctx, c) BY <2>1, Evaluate_Finishes DEF Inner_Finishes_ResolveBinding
    <2> QED BY <2>1, <2>2, Evaluate_Is DEF Inner_ResolveBinding
  <1>4. ref.type = "reference" /\ ~IsPropertyReference(ref) /\ ref.name # SV("eval") /\ ref.base.env = d
    <2>1. ref.type = "reference" /\ ~IsPropertyReference(ref) /\ ref.name.value = c.name /\ ref.base.env = d BY DEF RefTo, Reference, EnvBase, Str, IsPropertyReference
    <2>2. SV("eval").value = N("eval") BY DEF SV, Str
    <2> QED BY <2>1, <2>2
  <1>5. CallThisValue(s, ref) = Undefined BY <1>1, <1>4 DEF CallThisValue, Refers
  <1> HIDE DEF ref
  <1>6. Finishes_ArgumentListEvaluation(s, ctx, n.Arguments) /\ ArgumentListEvaluation(s, ctx, n.Arguments) = Ok(u, args)
    <2>1. Finishes_ArgumentListEvaluation(s, ctx, n.Arguments) BY ArgumentListEvaluation_Finishes DEF GivesArgs, Inner_Finishes_ArgumentsAccumulate
    <2> QED BY <2>1, ArgumentListEvaluation_Is DEF GivesArgs, Inner_ArgumentsAccumulate
  <1>7. Finishes_CallArgumentsThen(f, Undefined, FALSE, Ok(u, args)) BY OkIs, CallArgumentsThen_Finishes DEF Calls, Inner_Finishes_Call
  <1>8. CallArgumentsThen(f, Undefined, FALSE, Ok(u, args)) = z BY <1>7, OkIs, CallArgumentsThen_Is DEF Calls, Inner_Call
  <1>9. Finishes_EvaluateCall(s, ctx, f, ref, n.Arguments, FALSE) BY <1>5, <1>6, <1>7, EvaluateCall_Finishes DEF Inner_ArgumentListEvaluation, Inner_Finishes_ArgumentListEvaluation, Inner_Finishes_CallArgumentsThen
  <1>10. EvaluateCall(s, ctx, f, ref, n.Arguments, FALSE) = z BY <1>5, <1>6, <1>8, <1>9, EvaluateCall_Is DEF Inner_ArgumentListEvaluation, Inner_CallArgumentsThen
  <1>11. Finishes_CallCalleeThen(ctx, n, r) BY <1>2, <1>4, <1>9, OkIs, CallCalleeThen_Finishes DEF Inner_Finishes_GetValue, Inner_GetValue, Inner_Finishes_EvaluateCall
  <1>12. CallCalleeThen(ctx, n, r) = z BY <1>2, <1>4, <1>10, <1>11, OkIs, CallCalleeThen_Is DEF Inner_GetValue, Inner_EvaluateCall
  <1>13. Finishes_Evaluate(s, ctx, n) BY <1>3, <1>11, Evaluate_Finishes DEF Inner_Evaluate, Inner_Finishes_Evaluate, Inner_Finishes_CallCalleeThen
  <1>14. Evaluate(s, ctx, n) = z BY <1>3, <1>12, <1>13, Evaluate_Is DEF Inner_Evaluate, Inner_CallCalleeThen
  <1> QED BY <1>13, <1>14
THEOREM CallRuns == \A M, s, ctx, n, f, u, args, z :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ n.CallExpression.type = "IdentifierReference" /\ n.CallExpression.strict = TRUE /\ n.CallExpression.name # N("eval") /\ Var(M, s, ctx.lex, n.CallExpression.name, f)
     /\ GivesArgs(s, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, Undefined, args, z) => Finishes_Evaluate(s, ctx, n) /\ Evaluate(s, ctx, n) = z
  BY VarFound, NamedCallRuns
THEOREM GivesCall == \A M, s, ctx, n, f, u, args, w, x :
     n.type = "CallExpression" /\ n.isTail = FALSE /\ n.CallExpression.type = "IdentifierReference" /\ n.CallExpression.strict = TRUE /\ n.CallExpression.name # N("eval") /\ Var(M, s, ctx.lex, n.CallExpression.name, f)
     /\ GivesArgs(s, ctx, n.Arguments, <<>>, u, args) /\ Calls(u, f, Undefined, args, Ok(w, x)) /\ IsValue(x) => Gives(s, ctx, n, w, x)
  BY CallRuns, GivesPlain

LEMMA Outcomes ==
  \A s, v : /\ Returned(s, v).s = s /\ ~Normal(Returned(s, v)) /\ ~IsSuspended(Returned(s, v)) /\ Returned(s, v).c.type = "return" /\ Returned(s, v).c.value = v
            /\ Returned(s, v) = Abrupt(Returned(s, v).s, Returned(s, v).c) /\ Normal(Ok(s, v)) /\ IsAbrupt(Returned(s, v))
  <1> SUFFICES ASSUME NEW s, NEW v
               PROVE  /\ Returned(s, v).s = s /\ ~Normal(Returned(s, v)) /\ ~IsSuspended(Returned(s, v)) /\ Returned(s, v).c.type = "return" /\ Returned(s, v).c.value = v
                      /\ Returned(s, v) = Abrupt(Returned(s, v).s, Returned(s, v).c) /\ Normal(Ok(s, v)) /\ IsAbrupt(Returned(s, v)) OBVIOUS
  <1>1. Returned(s, v) = [s |-> s, c |-> [type |-> "return", value |-> v, target |-> Empty]] BY DEF Returned, Abrupt, Completion
  <1> QED BY <1>1, OkIs DEF Normal, Abrupt, IsSuspended, IsAbrupt
LEMMA Returns == \A s, v, w : v # Empty => Abrupt(Returned(s, v).s, UpdateEmpty(Returned(s, v).c, w)) = Returned(s, v)
  <1> SUFFICES ASSUME NEW s, NEW v, NEW w, v # Empty PROVE Abrupt(Returned(s, v).s, UpdateEmpty(Returned(s, v).c, w)) = Returned(s, v) OBVIOUS
  <1>1. Returned(s, v) = [s |-> s, c |-> [type |-> "return", value |-> v, target |-> Empty]] BY DEF Returned, Abrupt, Completion
  <1> QED BY <1>1 DEF Abrupt, UpdateEmpty
LEMMA Fills == \A t, v, w : UpdateEmptyThen(w, Ok(t, v)) = Ok(t, IF v = Empty THEN w ELSE v)
  <1> SUFFICES ASSUME NEW t, NEW v, NEW w PROVE UpdateEmptyThen(w, Ok(t, v)) = Ok(t, IF v = Empty THEN w ELSE v) OBVIOUS
  <1>1. Ok(t, v) = [s |-> t, c |-> [type |-> "normal", value |-> v, target |-> Empty]] BY DEF Ok, NormalCompletion, Completion
  <1>2. UpdateEmptyThen(w, Ok(t, v)) = Abrupt(t, UpdateEmpty(Ok(t, v).c, w)) BY OkIs DEF UpdateEmptyThen
  <1> QED BY <1>1, <1>2 DEF Abrupt, UpdateEmpty, Ok, NormalCompletion, Completion
LEMMA FillsReturned == \A t, v, w : v # Empty => UpdateEmptyThen(w, Returned(t, v)) = Returned(t, v) BY Outcomes, Returns DEF UpdateEmptyThen

\* Statements.
THEOREM ExpressionGoes == \A s, ctx, n, t, v : n.type = "ExpressionStatement" /\ Gives(s, ctx, n.Expression, t, v) => Goes(s, ctx, n, t)
  BY ExpressionIs, GivesRun, Outcomes, OkIs DEF Goes
THEOREM EmptyGoes == \A s, ctx, n : n.type = "EmptyStatement" => Goes(s, ctx, n, s)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, n.type = "EmptyStatement" PROVE Goes(s, ctx, n, s) OBVIOUS
  <1>1. Finishes_EvaluateStatement(s, ctx, n) BY EvaluateStatement_Finishes DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1>2. EvaluateStatement(s, ctx, n) = Ok(s, Empty) BY <1>1, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1> QED BY <1>1, <1>2, Outcomes, OkIs DEF Goes
THEOREM ReturnEnds == \A s, ctx, n, t, v : n.type = "ReturnStatement" /\ n.Expression # None /\ Gives(s, ctx, n.Expression, t, v) /\ IsPlain(t, ctx) => Ends(s, ctx, n, t, v)
  BY ReturnIs, GivesRun, Outcomes, OkIs DEF Ends
THEOREM IfTrueGoes == \A s, ctx, n, t, v, u : n.type = "IfStatement" /\ Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = TRUE /\ Goes(t, ctx, n.Statement_a, u) => Goes(s, ctx, n, u)
  BY IfIs, GivesRun, Outcomes, OkIs, Fills DEF Goes
THEOREM IfTrueEnds == \A s, ctx, n, t, v, u, x : n.type = "IfStatement" /\ Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = TRUE /\ Ends(t, ctx, n.Statement_a, u, x) => Ends(s, ctx, n, u, x)
  BY IfIs, GivesRun, Outcomes, OkIs, FillsReturned, Differ DEF Ends
THEOREM IfFalseGoes == \A s, ctx, n, t, v : n.type = "IfStatement" /\ Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = FALSE /\ n.Statement_b = None => Goes(s, ctx, n, t)
  BY IfIs, GivesRun, Outcomes, OkIs DEF Goes
\* Statements one after another.
THEOREM NoneGo == \A s, ctx : AllGo(s, ctx, <<>>, s)
  BY StatementListFrom_Finishes, StatementListFrom_Is, Outcomes, OkIs DEF AllGo
THEOREM FirstEnds == \A s, ctx, l, t, v : l # <<>> /\ Ends(s, ctx, Head(l), t, v) => AllEnd(s, ctx, l, t, v)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW l, NEW t, NEW v, l # <<>>, Ends(s, ctx, Head(l), t, v), NEW last
               PROVE  IsValue(v) /\ Finishes_StatementListFrom(s, ctx, l, last) /\ StatementListFrom(s, ctx, l, last) = Returned(t, v) BY DEF AllEnd
  <1> DEFINE x == EvaluateStatement(s, ctx, Head(l))
  <1>1. Finishes_EvaluateStatement(s, ctx, Head(l)) /\ x = Returned(t, v) /\ IsValue(v) /\ v # Empty BY Differ DEF Ends
  <1>2. ~Normal(x) /\ ~IsSuspended(x) /\ Abrupt(x.s, UpdateEmpty(x.c, last)) = Returned(t, v) BY <1>1, Outcomes, Returns
  <1> HIDE DEF x
  <1> QED BY <1>1, <1>2, ListIs DEF x
LEMMA RestIs == ASSUME NEW s, NEW ctx, NEW l, NEW t, l # <<>>, Goes(s, ctx, Head(l), t), \A last : Finishes_StatementListFrom(t, ctx, Tail(l), last), NEW last
                PROVE  Finishes_StatementListFrom(s, ctx, l, last) /\ \E next : StatementListFrom(s, ctx, l, last) = StatementListFrom(t, ctx, Tail(l), next)
  <1> DEFINE x == EvaluateStatement(s, ctx, Head(l))
             next == IF Val(x) = Empty THEN last ELSE Val(x)
  <1>1. Finishes_EvaluateStatement(s, ctx, Head(l)) /\ Normal(x) /\ x.s = t /\ ~IsSuspended(x) BY Outcomes, OkIs DEF Goes
  <1> QED BY <1>1, ListIs
THEOREM RestEnds == \A s, ctx, l, t, u, v : l # <<>> /\ Goes(s, ctx, Head(l), t) /\ AllEnd(t, ctx, Tail(l), u, v) => AllEnd(s, ctx, l, u, v)
  BY RestIs DEF AllEnd
THEOREM RestGo == \A s, ctx, l, t, u : l # <<>> /\ Goes(s, ctx, Head(l), t) /\ AllGo(t, ctx, Tail(l), u) => AllGo(s, ctx, l, u)
  BY RestIs DEF AllGo

\* A while loop. The turns go from S[0] to S[1] and so on, and the last one ends the function or the loop.
WhileOf(n) == [kind |-> "while", n |-> n, labels |-> {}]
Continues(s, ctx, n, t) == Finishes_EvaluateStatement(s, ctx, n) /\ \E v : EvaluateStatement(s, ctx, n) = Abrupt(t, Completion("continue", v, Empty))
Turn(s, ctx, n, t) == \E m, v : Gives(s, ctx, n.Expression, m, v) /\ ToBooleanValue(v) = TRUE /\ (Goes(m, ctx, n.Statement, t) \/ Continues(m, ctx, n.Statement, t))
LastTurn(s, ctx, n, t, x) == \E m, v : Gives(s, ctx, n.Expression, m, v) /\ ToBooleanValue(v) = TRUE /\ Ends(m, ctx, n.Statement, t, x)
NoTurn(s, ctx, n, t) == \E v : Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = FALSE
LEMMA TurnIs == ASSUME NEW s, NEW ctx, NEW n, NEW w, n.type = "WhileStatement"
                PROVE  LET f == Finishes_LoopIteration(s, ctx, WhileOf(n), w)
                           r == LoopIteration(s, ctx, WhileOf(n), w) IN
                       /\ \A t : Turn(s, ctx, n, t) => f /\ \E x : IteratesTo(r, t, ctx, x)
                       /\ \A t, x : LastTurn(s, ctx, n, t, x) => f /\ r = Returned(t, x)
                       /\ \A t : NoTurn(s, ctx, n, t) => f /\ r = Ok(t, w)
  <1> DEFINE f == Finishes_LoopIteration(s, ctx, WhileOf(n), w)
             r == LoopIteration(s, ctx, WhileOf(n), w)
  <1>1. ASSUME NEW q, Finishes_WhileTestThen(ctx, n, {}, w, EvaluateValue(s, ctx, n.Expression)), Finishes_EvaluateValue(s, ctx, n.Expression), WhileTestThen(ctx, n, {}, w, EvaluateValue(s, ctx, n.Expression)) = q PROVE f /\ r = q
    <2>1. Finishes_WhileLoop(s, ctx, n, {}, w) BY <1>1, WhileLoop_Finishes DEF Inner_EvaluateValue, Inner_Finishes_EvaluateValue, Inner_Finishes_WhileTestThen
    <2>2. WhileLoop(s, ctx, n, {}, w) = q BY <1>1, <2>1, WhileLoop_Is DEF Inner_EvaluateValue, Inner_WhileTestThen
    <2>3. f BY <2>1, LoopIteration_Finishes DEF WhileOf, Inner_Finishes_WhileLoop
    <2> QED BY <2>2, <2>3, LoopIteration_Is DEF WhileOf, Inner_WhileLoop
  <1>2. ASSUME NEW m, NEW v, Gives(s, ctx, n.Expression, m, v), ToBooleanValue(v) = TRUE, NEW e, e = EvaluateStatement(m, ctx, n.Statement), Finishes_EvaluateStatement(m, ctx, n.Statement)
        PROVE  f /\ r = WhileBodyThen(ctx, n, {}, w, e)
    <2>1. Finishes_WhileTestThen(ctx, n, {}, w, Ok(m, v)) BY <1>2, OkIs, WhileTestThen_Finishes DEF Inner_Finishes_EvaluateStatement
    <2>2. WhileTestThen(ctx, n, {}, w, Ok(m, v)) = WhileBodyThen(ctx, n, {}, w, e) BY <1>2, <2>1, OkIs, WhileTestThen_Is DEF Inner_EvaluateStatement
    <2> QED BY <1>1, <1>2, <2>1, <2>2, GivesRun
  <1>3. ASSUME NEW t, Turn(s, ctx, n, t) PROVE f /\ \E x : IteratesTo(r, t, ctx, x)
    <2>1. PICK m, v : Gives(s, ctx, n.Expression, m, v) /\ ToBooleanValue(v) = TRUE /\ (Goes(m, ctx, n.Statement, t) \/ Continues(m, ctx, n.Statement, t)) BY <1>3 DEF Turn
    <2>2. PICK e : e = EvaluateStatement(m, ctx, n.Statement) OBVIOUS
    <2>6. (Normal(e) \/ (e.c.type = "continue" /\ e.c.target = Empty)) /\ e.s = t /\ Finishes_EvaluateStatement(m, ctx, n.Statement)
      <3>1. CASE Goes(m, ctx, n.Statement, t) BY <2>2, <3>1, Outcomes, OkIs DEF Goes
      <3>2. CASE Continues(m, ctx, n.Statement, t) BY <2>2, <3>2 DEF Continues, Abrupt, Completion
      <3> QED BY <2>1, <3>1, <3>2
    <2>3. LoopContinues(e.c, {}) /\ ~IsSuspended(e) /\ e.s = t /\ f /\ r = WhileBodyThen(ctx, n, {}, w, e) BY <1>2, <2>1, <2>2, <2>6 DEF Normal, LoopContinues, IsSuspended
    <2>4. WhileBodyThen(ctx, n, {}, w, e) = Iterate(t, ctx, NextIterationValue(e.c, w)) BY <2>3 DEF WhileBodyThen, IterationEnd
    <2>5. IteratesTo(r, t, ctx, NextIterationValue(e.c, w)) BY <2>3, <2>4 DEF IteratesTo, Iterate, Completion
    <2> QED BY <2>3, <2>5
  <1>4. ASSUME NEW t, NEW x, LastTurn(s, ctx, n, t, x) PROVE f /\ r = Returned(t, x)
    <2>1. PICK m, v : Gives(s, ctx, n.Expression, m, v) /\ ToBooleanValue(v) = TRUE /\ Ends(m, ctx, n.Statement, t, x) BY <1>4 DEF LastTurn
    <2>2. f /\ r = WhileBodyThen(ctx, n, {}, w, Returned(t, x)) /\ IsValue(x) BY <1>2, <2>1 DEF Ends
    <2>3. ~LoopContinues(Returned(t, x).c, {}) /\ Returned(t, x) # Empty BY Outcomes DEF LoopContinues, Returned, Abrupt, Empty
    <2>4. IterationEnd(Returned(t, x), {}, w) = Returned(t, x) BY <2>2, <2>3, Returns, Differ DEF IterationEnd
    <2>5. WhileBodyThen(ctx, n, {}, w, Returned(t, x)) = Returned(t, x) BY <2>3, <2>4, Outcomes DEF WhileBodyThen
    <2> QED BY <2>2, <2>5
  <1>5. ASSUME NEW t, NoTurn(s, ctx, n, t) PROVE f /\ r = Ok(t, w)
    <2>1. PICK v : Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = FALSE BY <1>5 DEF NoTurn
    <2>2. Finishes_WhileTestThen(ctx, n, {}, w, Ok(t, v)) BY <2>1, OkIs, WhileTestThen_Finishes
    <2>3. WhileTestThen(ctx, n, {}, w, Ok(t, v)) = Ok(t, w) BY <2>1, <2>2, OkIs, WhileTestThen_Is
    <2> QED BY <1>1, <2>1, <2>2, <2>3, GivesRun
  <1> QED BY <1>3, <1>4, <1>5
LEMMA TurnsMore == ASSUME NEW ctx, NEW loop, NEW s, NEW w, NEW S, NEW V, NEW n, NEW r, Turns(ctx, loop, S, V, n, r), Finishes_LoopIteration(s, ctx, loop, w), IteratesTo(LoopIteration(s, ctx, loop, w), S[0], ctx, V[0])
                   PROVE  \E P, W : P[0] = s /\ W[0] = w /\ Turns(ctx, loop, P, W, n + 1, r)
  <1> DEFINE P == [i \in Nat |-> IF i = 0 THEN s ELSE S[i - 1]]
             W == [i \in Nat |-> IF i = 0 THEN w ELSE V[i - 1]]
  <1>0. n \in Nat BY DEF Turns
  <1>1. P[0] = s /\ W[0] = w OBVIOUS
  <1>2. \A i \in 0..n : P[i + 1] = S[i] /\ W[i + 1] = V[i]
    <2>1. ASSUME NEW i \in 0..n PROVE P[i + 1] = S[i] /\ W[i + 1] = V[i]
      <3>1. i + 1 \in Nat /\ i + 1 # 0 /\ (i + 1) - 1 = i BY <1>0
      <3> QED BY <3>1
    <2> QED BY <2>1
  <1> HIDE DEF P, W
  <1>3. ASSUME NEW i \in 0..(n + 1) PROVE Finishes_LoopIteration(P[i], ctx, loop, W[i])
    <2>1. CASE i = 0 BY <1>1, <2>1
    <2>2. CASE i # 0
      <3>1. i - 1 \in 0..n /\ (i - 1) + 1 = i BY <1>0, <2>2
      <3>2. P[i] = S[i - 1] /\ W[i] = V[i - 1] BY <1>2, <3>1
      <3> QED BY <3>1, <3>2 DEF Turns
    <2> QED BY <2>1, <2>2
  <1>4. ASSUME NEW i \in 0..((n + 1) - 1) PROVE IteratesTo(LoopIteration(P[i], ctx, loop, W[i]), P[i + 1], ctx, W[i + 1])
    <2>0. i \in 0..n /\ 0 \in 0..n BY <1>0
    <2>1. CASE i = 0
      <3>1. P[0 + 1] = S[0] /\ W[0 + 1] = V[0] BY <1>2, <2>0
      <3> QED BY <1>1, <2>1, <3>1
    <2>2. CASE i # 0
      <3>1. i - 1 \in 0..(n - 1) /\ i - 1 \in 0..n /\ (i - 1) + 1 = i BY <1>0, <2>2
      <3>2. P[i] = S[i - 1] /\ W[i] = V[i - 1] /\ P[i + 1] = S[i] /\ W[i + 1] = V[i] BY <1>2, <2>0, <3>1
      <3> QED BY <3>1, <3>2 DEF Turns
    <2> QED BY <2>1, <2>2
  <1>5. P[n + 1] = S[n] /\ W[n + 1] = V[n] /\ n + 1 \in Nat
    <2>1. n \in 0..n /\ n + 1 \in Nat BY <1>0
    <2> QED BY <1>2, <2>1
  <1>6. Turns(ctx, loop, P, W, n + 1, r) BY <1>3, <1>4, <1>5 DEF Turns
  <1> QED BY <1>1, <1>6
LEMMA NoMoreTurns == ASSUME NEW ctx, NEW loop, NEW s, NEW w, NEW r, Finishes_LoopIteration(s, ctx, loop, w), LoopIteration(s, ctx, loop, w) = r, r.c.type \notin {"iterate", "suspend"}
                     PROVE  \E P, W : P[0] = s /\ W[0] = w /\ Turns(ctx, loop, P, W, 0, r)
  <1> DEFINE P == [i \in Nat |-> s]
             W == [i \in Nat |-> w]
  <1>1. 0 \in Nat /\ P[0] = s /\ W[0] = w /\ (\A i \in 0..0 : i = 0) /\ \A i \in 0..(0 - 1) : FALSE OBVIOUS
  <1>2. Turns(ctx, loop, P, W, 0, r) BY <1>1 DEF Turns
  <1> QED BY <1>1, <1>2
LEMMA WhileTurns == ASSUME NEW s, NEW ctx, NEW n, NEW S, NEW V, NEW k, NEW t, NEW x, n.type = "WhileStatement", S[0] = s, V[0] = Undefined, Turns(ctx, WhileOf(n), S, V, k, Returned(t, x)), IsValue(x)
                    PROVE  Ends(s, ctx, n, t, x)
  <1>1. Finishes_LoopFrom(s, ctx, WhileOf(n), Undefined, 0) /\ LoopFrom(s, ctx, WhileOf(n), Undefined, 0) = Returned(t, x) BY LoopEnds
  <1>2. Finishes_IterationEvaluation(s, ctx, n, {}) BY <1>1, IterationEvaluation_Finishes DEF WhileOf, Inner_Finishes_LoopFrom
  <1>3. IterationEvaluation(s, ctx, n, {}) = Returned(t, x) BY <1>1, <1>2, IterationEvaluation_Is DEF WhileOf, Inner_LoopFrom
  <1>4. Finishes_LabelledEvaluation(s, ctx, n, {}) BY <1>2, LabelledEvaluation_Finishes DEF Inner_Finishes_IterationEvaluation
  <1>5. BreakTargetThen(Returned(t, x)) = Returned(t, x) BY Outcomes DEF BreakTargetThen
  <1>6. LabelledEvaluation(s, ctx, n, {}) = Returned(t, x) BY <1>3, <1>4, <1>5, LabelledEvaluation_Is DEF Inner_IterationEvaluation
  <1>7. Finishes_EvaluateStatement(s, ctx, n) BY <1>4, EvaluateStatement_Finishes DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_Finishes_LabelledEvaluation
  <1>8. EvaluateStatement(s, ctx, n) = Returned(t, x) BY <1>6, <1>7, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_LabelledEvaluation
  <1> QED BY <1>7, <1>8 DEF Ends
\* The loop, wherever it is in its turns, ends the function with x.
LoopsWith(s, w, ctx, n, t, x) == \E S, V, k : S[0] = s /\ V[0] = w /\ Turns(ctx, WhileOf(n), S, V, k, Returned(t, x))
Loops(s, ctx, n, t, x) == IsValue(x) /\ \A w : LoopsWith(s, w, ctx, n, t, x)
THEOREM LoopLast == \A s, ctx, n, t, x : n.type = "WhileStatement" /\ LastTurn(s, ctx, n, t, x) => Loops(s, ctx, n, t, x)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW x, n.type = "WhileStatement", LastTurn(s, ctx, n, t, x) PROVE Loops(s, ctx, n, t, x) OBVIOUS
  <1>1. IsValue(x) /\ Returned(t, x).c.type \notin {"iterate", "suspend"} BY Outcomes DEF LastTurn, Ends
  <1>2. ASSUME NEW w PROVE LoopsWith(s, w, ctx, n, t, x)
    <2>1. Finishes_LoopIteration(s, ctx, WhileOf(n), w) /\ LoopIteration(s, ctx, WhileOf(n), w) = Returned(t, x) BY TurnIs
    <2> QED BY <1>1, <2>1, NoMoreTurns DEF LoopsWith
  <1> QED BY <1>1, <1>2 DEF Loops
THEOREM LoopTurn == \A s, ctx, n, t, u, x : n.type = "WhileStatement" /\ Turn(s, ctx, n, t) /\ Loops(t, ctx, n, u, x) => Loops(s, ctx, n, u, x)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW u, NEW x, n.type = "WhileStatement", Turn(s, ctx, n, t), Loops(t, ctx, n, u, x) PROVE Loops(s, ctx, n, u, x) OBVIOUS
  <1>1. ASSUME NEW w PROVE LoopsWith(s, w, ctx, n, u, x)
    <2>1. PICK v : Finishes_LoopIteration(s, ctx, WhileOf(n), w) /\ IteratesTo(LoopIteration(s, ctx, WhileOf(n), w), t, ctx, v) BY TurnIs
    <2>2. PICK S, V, k : S[0] = t /\ V[0] = v /\ Turns(ctx, WhileOf(n), S, V, k, Returned(u, x))
      <3>1. LoopsWith(t, v, ctx, n, u, x) BY DEF Loops
      <3> QED BY <3>1 DEF LoopsWith
    <2>3. PICK A, B : A[0] = s /\ B[0] = w /\ Turns(ctx, WhileOf(n), A, B, k + 1, Returned(u, x)) BY <2>1, <2>2, TurnsMore
    <2> QED BY <2>3 DEF LoopsWith
  <1> QED BY <1>1 DEF Loops
THEOREM LoopsEnd == \A s, ctx, n, t, x : n.type = "WhileStatement" /\ Loops(s, ctx, n, t, x) => Ends(s, ctx, n, t, x)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW x, n.type = "WhileStatement", Loops(s, ctx, n, t, x) PROVE Ends(s, ctx, n, t, x) OBVIOUS
  <1>1. PICK S, V, k : S[0] = s /\ V[0] = Undefined /\ Turns(ctx, WhileOf(n), S, V, k, Returned(t, x))
    <2>1. LoopsWith(s, Undefined, ctx, n, t, x) BY DEF Loops
    <2> QED BY <2>1 DEF LoopsWith
  <1> QED BY <1>1, WhileTurns DEF Loops
====
