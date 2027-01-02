---- MODULE HandOn ----
\* How a value goes on without an exit, which sync, withFiberSucceed and succeedWith end with:
\*   const cont = fiber.getCont(contA)
\*   return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value))
EXTENDS Forward, GetCont, SyncEffectCode

Ident(n, name) == n # None /\ n.type = "IdentifierReference" /\ n.strict = TRUE /\ n.name = name
\* o.name(...)
MethodOf(n, o, name) == /\ n # None /\ n.type = "CallExpression" /\ n.isTail = FALSE /\ n.CallExpression.type = "MemberExpression" /\ n.CallExpression.strict = TRUE
                        /\ n.CallExpression.IdentifierName # None /\ n.CallExpression.IdentifierName.name = name /\ n.CallExpression.MemberExpression = o
\* That a list is these two statements, where p stands for the fiber.
IsHandOn(list, p) ==
  LET d == Head(list)
      get == VarValue(d)
      r == Head(Tail(list))
      c == r.Expression
      go == c.AssignmentExpression_a
      out == c.AssignmentExpression_b
      exit == Head(out.Arguments) IN
  /\ list # <<>> /\ Tail(list) # <<>> /\ Tail(Tail(list)) = <<>> /\ p.type # "AssignmentRestElement"
  /\ IsVariable(d) /\ IsConst(d) = TRUE /\ VarName(d) = Name_cont /\ IsAnonymousFunctionDefinition(get) = FALSE
  /\ MethodOf(get, p, Name_getCont) /\ get.Arguments # <<>> /\ Tail(get.Arguments) = <<>> /\ Ident(Head(get.Arguments), Name_contA)
  /\ r.type = "ReturnStatement" /\ c # None /\ c.type = "ConditionalExpression" /\ Ident(c.ShortCircuitExpression, Name_cont)
  /\ go # None /\ go.type = "CallExpression" /\ go.isTail = FALSE /\ go.CallExpression.type = "MemberExpression" /\ go.CallExpression.strict = TRUE /\ go.CallExpression.IdentifierName = None /\ go.CallExpression.PrivateIdentifier = None
  /\ Ident(go.CallExpression.MemberExpression, Name_cont) /\ Ident(go.CallExpression.Expression, Name_contA)
  /\ go.Arguments # <<>> /\ Ident(Head(go.Arguments), Name_value) /\ Tail(go.Arguments) # <<>> /\ Head(Tail(go.Arguments)) = p /\ Tail(Tail(go.Arguments)) = <<>>
  /\ MethodOf(out, p, Name_yieldWith) /\ out.Arguments # <<>> /\ Tail(out.Arguments) = <<>>
  /\ exit.type = "CallExpression" /\ exit.isTail = FALSE /\ Ident(exit.CallExpression, Name_exitSucceed) /\ exit.Arguments # <<>> /\ Tail(exit.Arguments) = <<>> /\ Ident(Head(exit.Arguments), Name_value)
\* What it does with what getCont gives: it calls the function for success of the frame, or else keeps an exit.
HandsOver(M, s, g, cont, contA, exitSucceed, value, fiber, h, x) ==
  \/ \E go : IsTrue(cont) /\ Sees(M, s, g, cont, contA, go) /\ Acts(M, s, g, go, cont, <<value, fiber>>, h, x)
  \/ \E yieldWith, k, exit : IsFalse(cont) /\ Sees(M, s, g, fiber, Str(Name_yieldWith), yieldWith) /\ Acts(M, s, g, exitSucceed, Undefined, <<value>>, k, exit) /\ Acts(M, s, k, yieldWith, fiber, <<exit>>, h, x)

LEMMA HandsOverDeeper == ASSUME NEW M, NEW s, NEW l, NEW t, NEW g, NEW cont, NEW contA, NEW exitSucceed, NEW value, NEW fiber, NEW h, NEW x, IsState(s), At(M, s, l, t), HandsOver(M, s, g, cont, contA, exitSucceed, value, fiber, h, x)
                         PROVE  HandsOver(M, t, g, cont, contA, exitSucceed, value, fiber, h, x)
  <1>1. /\ \A j, o, q, y : Sees(M, s, j, o, q, y) => Sees(M, t, j, o, q, y)
        /\ \A j, f, this, args, i, y : Acts(M, s, j, f, this, args, i, y) => Acts(M, t, j, f, this, args, i, y) BY Deeper
  <1> QED BY <1>1 DEF HandsOver
LEMMA MethodPoints == \A s, ctx, n, o, v, name : MethodOf(n, o, name) /\ Gives(s, ctx, o, s, v) => Points(s, ctx, n.CallExpression, s, v, Str(name))
  BY PointsName DEF MethodOf
THEOREM HandOnEnds ==
  ASSUME NEW M, NEW s, NEW g, NEW t, NEW ctx, NEW list, NEW p, NEW fiber, NEW value, NEW contA, NEW exitSucceed, NEW getCont, NEW k, NEW cont, NEW h, NEW x,
         IsState(s), At(M, s, g, t), OfCode(M, s, ctx.lex), \A l, w : At(M, s, l, w) => IsPlain(w, ctx), IsHandOn(list, p), \A w : Carries(M, t, ctx.lex, w, ctx.lex, {Name_cont}) => Gives(w, ctx, p, w, fiber),
         Waits(t, ctx.lex, Name_cont, TRUE), Var(M, t, ctx.lex, Name_contA, contA), Var(M, t, ctx.lex, Name_value, value), Var(M, t, ctx.lex, Name_exitSucceed, exitSucceed), IsPropertyKey(contA),
         Name_cont # Name_contA, Name_cont # Name_value, Name_cont # Name_exitSucceed,
         Sees(M, s, g, fiber, Str(Name_getCont), getCont), Acts(M, s, g, getCont, fiber, <<contA>>, k, cont), HandsOver(M, s, k, cont, contA, exitSucceed, value, fiber, h, x)
  PROVE  \E u : At(M, s, h, u) /\ AllEnd(t, ctx, list, u, x)
  <1> DEFINE d == Head(list)
             get == VarValue(d)
             rest == Tail(list)
             r == Head(rest)
             c == r.Expression
             go == c.AssignmentExpression_a
             out == c.AssignmentExpression_b
             exit == Head(out.Arguments)
  <1>1. IsState(t) /\ t.objs = g BY DEF At
  <1>2. Gives(t, ctx, p, t, fiber)
    <2>1. Carries(M, t, ctx.lex, t, ctx.lex, {Name_cont}) BY DEF Carries
    <2> QED BY <2>1
  \* const cont = fiber.getCont(contA)
  <1>3. PICK u : Gives(t, ctx, get, u, cont) /\ Later(M, t, u) /\ u.objs = k
    <2>1. PICK u : Calls(t, getCont, fiber, <<contA>>, Ok(u, cont)) /\ Later(M, t, u) /\ u.objs = k /\ IsValue(cont) BY DEF Acts
    <2>2. Reads(t, fiber, Str(Name_getCont), getCont) BY DEF Sees
    <2>3. MethodOf(get, p, Name_getCont) /\ get.Arguments # <<>> /\ Tail(get.Arguments) = <<>> /\ Ident(Head(get.Arguments), Name_contA) BY DEF IsHandOn
    <2>4. Points(t, ctx, get.CallExpression, t, fiber, Str(Name_getCont)) BY <1>2, <2>3, MethodPoints
    <2>5. Gives(t, ctx, Head(get.Arguments), t, contA) BY <2>3, GivesName DEF Ident
    <2>6. GivesArgs(t, ctx, get.Arguments, <<>>, t, <<contA>>) BY <2>3, <2>5, ArgsOne DEF Ident
    <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>6, GivesMethod DEF MethodOf
  <1>4. PICK w : Goes(t, ctx, d, w) /\ At(M, s, k, w) /\ Var(M, w, ctx.lex, Name_cont, cont) /\ (\A e : Carries(M, t, e, w, e, {Name_cont}))
    <2>1. IsVariable(d) /\ VarName(d) = Name_cont /\ IsAnonymousFunctionDefinition(get) = FALSE /\ get # None BY DEF IsHandOn, MethodOf
    <2> QED BY <1>3, <2>1, VariableAt
  <1>5. IsState(w) /\ Gives(w, ctx, p, w, fiber) /\ Var(M, w, ctx.lex, Name_contA, contA) /\ Var(M, w, ctx.lex, Name_value, value) /\ Var(M, w, ctx.lex, Name_exitSucceed, exitSucceed)
    <2>1. Carries(M, t, ctx.lex, w, ctx.lex, {Name_cont}) BY <1>4
    <2>2. Gives(w, ctx, p, w, fiber) BY <2>1
    <2> QED BY <1>4, <2>1, <2>2 DEF Carries, At
  <1>6. c.type = "ConditionalExpression" /\ Gives(w, ctx, c.ShortCircuitExpression, w, cont)
    <2>1. c.type = "ConditionalExpression" /\ Ident(c.ShortCircuitExpression, Name_cont) BY DEF IsHandOn
    <2> QED BY <1>4, <2>1, GivesName DEF Ident
  \* return cont ? cont[contA](value, fiber) : fiber.yieldWith(exitSucceed(value))
  <1>7. \E v : Gives(w, ctx, c, v, x) /\ Later(M, w, v) /\ v.objs = h
    <2>1. ASSUME NEW f, IsTrue(cont), Sees(M, s, k, cont, contA, f), Acts(M, s, k, f, cont, <<value, fiber>>, h, x)
          PROVE  \E v : Gives(w, ctx, c, v, x) /\ Later(M, w, v) /\ v.objs = h
      <3>1. PICK v : Calls(w, f, cont, <<value, fiber>>, Ok(v, x)) /\ Later(M, w, v) /\ v.objs = h /\ IsValue(x) BY <1>4, <2>1 DEF Acts
      <3>2. Reads(w, cont, contA, f) BY <1>4, <2>1 DEF Sees
      <3>3. /\ go.type = "CallExpression" /\ go.isTail = FALSE /\ go.CallExpression.type = "MemberExpression" /\ go.CallExpression.strict = TRUE /\ go.CallExpression.IdentifierName = None /\ go.CallExpression.PrivateIdentifier = None
            /\ Ident(go.CallExpression.MemberExpression, Name_cont) /\ Ident(go.CallExpression.Expression, Name_contA) BY DEF IsHandOn
      <3>4. Points(w, ctx, go.CallExpression, w, cont, contA)
        <4>1. Gives(w, ctx, go.CallExpression.MemberExpression, w, cont) /\ Gives(w, ctx, go.CallExpression.Expression, w, contA) BY <1>4, <1>5, <3>3, GivesName DEF Ident
        <4> QED BY <3>3, <4>1, PointsKey DEF Ident
      <3>5. GivesArgs(w, ctx, go.Arguments, <<>>, w, <<value, fiber>>)
        <4>1. go.Arguments # <<>> /\ Ident(Head(go.Arguments), Name_value) /\ Tail(go.Arguments) # <<>> /\ Head(Tail(go.Arguments)) = p /\ Tail(Tail(go.Arguments)) = <<>> /\ p.type # "AssignmentRestElement" BY DEF IsHandOn
        <4>2. Gives(w, ctx, Head(go.Arguments), w, value) BY <1>5, <4>1, GivesName DEF Ident
        <4>3. GivesArgs(w, ctx, <<>>, <<value, fiber>>, w, <<value, fiber>>) BY ArgsNone
        <4>4. GivesArgs(w, ctx, Tail(go.Arguments), <<value>>, w, <<value, fiber>>)
          <5>1. Append(<<value>>, fiber) = <<value, fiber>> BY Two, One
          <5> QED BY <1>5, <4>1, <4>3, <5>1, ArgsMore
        <4>5. Append(<<>>, value) = <<value>> BY One
        <4> QED BY <4>1, <4>2, <4>4, <4>5, ArgsMore DEF Ident
      <3>6. Gives(w, ctx, go, v, x) BY <3>1, <3>2, <3>3, <3>4, <3>5, GivesMethod
      <3> QED BY <1>6, <2>1, <3>1, <3>6, GivesChosen DEF IsTrue
    <2>2. ASSUME NEW yieldWith, NEW l, NEW e, IsFalse(cont), Sees(M, s, k, fiber, Str(Name_yieldWith), yieldWith), Acts(M, s, k, exitSucceed, Undefined, <<value>>, l, e), Acts(M, s, l, yieldWith, fiber, <<e>>, h, x)
          PROVE  \E v : Gives(w, ctx, c, v, x) /\ Later(M, w, v) /\ v.objs = h
      <3>1. PICK q : Calls(w, exitSucceed, Undefined, <<value>>, Ok(q, e)) /\ Later(M, w, q) /\ q.objs = l /\ IsValue(e) BY <1>4, <2>2 DEF Acts
      <3>2. At(M, s, l, q) BY <1>4, <3>1, AtStays
      <3>3. PICK v : Calls(q, yieldWith, fiber, <<e>>, Ok(v, x)) /\ Later(M, q, v) /\ v.objs = h /\ IsValue(x) BY <2>2, <3>2 DEF Acts
      <3>4. Reads(w, fiber, Str(Name_yieldWith), yieldWith) BY <1>4, <2>2 DEF Sees
      <3>5. MethodOf(out, p, Name_yieldWith) /\ out.Arguments # <<>> /\ Tail(out.Arguments) = <<>> BY DEF IsHandOn
      <3>6. exit.type = "CallExpression" /\ exit.isTail = FALSE /\ Ident(exit.CallExpression, Name_exitSucceed) /\ exit.Arguments # <<>> /\ Tail(exit.Arguments) = <<>> /\ Ident(Head(exit.Arguments), Name_value) BY DEF IsHandOn
      <3>7. Gives(w, ctx, exit, q, e)
        <4>1. Gives(w, ctx, Head(exit.Arguments), w, value) BY <1>5, <3>6, GivesName DEF Ident
        <4>2. GivesArgs(w, ctx, exit.Arguments, <<>>, w, <<value>>) BY <3>6, <4>1, ArgsOne DEF Ident
        <4>3. Name_exitSucceed # N("eval") BY DEF Name_exitSucceed, N
        <4> QED BY <1>5, <3>1, <3>6, <4>2, <4>3, GivesCall DEF Ident
      <3>8. GivesArgs(w, ctx, out.Arguments, <<>>, q, <<e>>) BY <3>5, <3>6, <3>7, ArgsOne
      <3>9. Points(w, ctx, out.CallExpression, w, fiber, Str(Name_yieldWith)) BY <1>5, <3>5, MethodPoints
      <3>10. Gives(w, ctx, out, v, x) BY <3>3, <3>4, <3>5, <3>8, <3>9, GivesMethod DEF MethodOf
      <3>11. Later(M, w, v) BY <1>5, <3>1, <3>3, LaterThen
      <3> QED BY <1>6, <2>2, <3>3, <3>10, <3>11, GivesChosen DEF IsFalse
    <2> QED BY <2>1, <2>2 DEF HandsOver
  <1>8. PICK v : Gives(w, ctx, c, v, x) /\ Later(M, w, v) /\ v.objs = h BY <1>7
  <1>9. At(M, s, h, v) BY <1>4, <1>8, AtStays
  <1>10. r.type = "ReturnStatement" /\ c # None /\ list # <<>> /\ rest # <<>> BY DEF IsHandOn
  <1>11. AllEnd(w, ctx, rest, v, x)
    <2>1. IsPlain(v, ctx) BY <1>9
    <2>2. Ends(w, ctx, r, v, x) BY <1>8, <1>10, <2>1, ReturnEnds
    <2> QED BY <1>10, <2>2, FirstEnds
  <1>12. AllEnd(t, ctx, list, v, x) BY <1>4, <1>10, <1>11, RestEnds
  <1> QED BY <1>9, <1>12
====
