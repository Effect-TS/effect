---- MODULE GetCont ----
EXTENDS Arrays, GetContCode
\* fiber.getCont(symbol) takes frames from the stack of the fiber until one of them goes on for symbol.
\* A frame can be asked first, through its contAll, and what it gives then goes on in its place.

\* The stack gives up its last frame op, which leaves the objects g. It gives undefined when it is empty.
Takes(M, s, h, fiber, g, op) ==
  \E stack, pop : /\ \A t : At(M, s, h, t) => HasField(t, fiber, Name__stack) /\ Field(t, fiber, Name__stack) = stack
                  /\ Sees(M, s, h, stack, Str(Name_pop), pop) /\ Acts(M, s, h, pop, stack, <<>>, g, op)
\* What contAll of the frame gives, which is nothing when it has none.
Asks(M, s, h, op, fiber, contAll, g, x) ==
  \/ Sees(M, s, h, op, contAll, Undefined) /\ g = h /\ x = Undefined
  \/ \E all, call : all.type = "object" /\ Sees(M, s, h, op, contAll, all) /\ Sees(M, s, h, all, Str(Name_call), call) /\ Acts(M, s, h, call, all, <<op, fiber>>, g, x)
\* The search passes over the last frame.
Passes(M, s, h, fiber, contAll, symbol, g) ==
  \E h1, op, x, y : Takes(M, s, h, fiber, h1, op) /\ IsTrue(op) /\ Asks(M, s, h1, op, fiber, contAll, g, x) /\ IsFalse(x) /\ Sees(M, s, g, op, symbol, y) /\ IsFalse(y)
\* The search ends with v, which is undefined when no frame is left.
Finds(M, s, h, fiber, contAll, symbol, g, v) ==
  \E h1, op : /\ Takes(M, s, h, fiber, h1, op)
              /\ \/ IsFalse(op) /\ g = h1 /\ v = Undefined
                 \/ \E h2, x : /\ IsTrue(op) /\ Asks(M, s, h1, op, fiber, contAll, h2, x)
                               /\ \/ IsTrue(x) /\ Puts(M, s, h2, x, symbol, x, g) /\ v = x
                                  \/ \E y : IsFalse(x) /\ Sees(M, s, h2, op, symbol, y) /\ IsTrue(y) /\ g = h2 /\ v = op

\* contAll of a frame is a function like others, called with the frame as this and given the fiber.
THEOREM ContAllAsked ==
  ASSUME NEW M, NEW s, NEW h, NEW op, NEW fiber, NEW contAll, NEW all, NEW call, NEW g, NEW x, IsState(s), all.type = "object", Sees(M, s, h, op, contAll, all),
         Sees(M, s, h, all, Str(Name_call), call), IsBuiltin(s, call, <<"Function", "call">>), Acts(M, s, h, all, op, <<fiber>>, g, x)
  PROVE  Asks(M, s, h, op, fiber, contAll, g, x)
  <1>1. Acts(M, s, h, call, all, <<op, fiber>>, g, x) BY CallActs
  <1> QED BY <1>1 DEF Asks
LEMMA TakesDeeper == \A M, s, k, t, h, fiber, g, op : IsState(s) /\ At(M, s, k, t) /\ Takes(M, s, h, fiber, g, op) => Takes(M, t, h, fiber, g, op)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW k, NEW t, NEW h, NEW fiber, NEW g, NEW op, IsState(s), At(M, s, k, t), Takes(M, s, h, fiber, g, op) PROVE Takes(M, t, h, fiber, g, op) OBVIOUS
  <1>1. PICK stack, pop : /\ \A q : At(M, s, h, q) => HasField(q, fiber, Name__stack) /\ Field(q, fiber, Name__stack) = stack
                          /\ Sees(M, s, h, stack, Str(Name_pop), pop) /\ Acts(M, s, h, pop, stack, <<>>, g, op) BY DEF Takes
  <1>2. \A q : At(M, t, h, q) => HasField(q, fiber, Name__stack) /\ Field(q, fiber, Name__stack) = stack BY <1>1, AtAt
  <1>3. Sees(M, t, h, stack, Str(Name_pop), pop) /\ Acts(M, t, h, pop, stack, <<>>, g, op) BY <1>1, Deeper
  <1> QED BY <1>2, <1>3 DEF Takes
LEMMA AsksDeeper == \A M, s, k, t, h, op, fiber, contAll, g, x : IsState(s) /\ At(M, s, k, t) /\ Asks(M, s, h, op, fiber, contAll, g, x) => Asks(M, t, h, op, fiber, contAll, g, x)
  BY Deeper DEF Asks
LEMMA FindsDeeper == \A M, s, k, t, h, fiber, contAll, symbol, g, v : IsState(s) /\ At(M, s, k, t) /\ Finds(M, s, h, fiber, contAll, symbol, g, v) => Finds(M, t, h, fiber, contAll, symbol, g, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW k, NEW t, NEW h, NEW fiber, NEW contAll, NEW symbol, NEW g, NEW v, IsState(s), At(M, s, k, t), Finds(M, s, h, fiber, contAll, symbol, g, v) PROVE Finds(M, t, h, fiber, contAll, symbol, g, v) OBVIOUS
  <1>1. PICK h1, op : /\ Takes(M, s, h, fiber, h1, op)
                      /\ \/ IsFalse(op) /\ g = h1 /\ v = Undefined
                         \/ \E h2, x : /\ IsTrue(op) /\ Asks(M, s, h1, op, fiber, contAll, h2, x)
                                       /\ \/ IsTrue(x) /\ Puts(M, s, h2, x, symbol, x, g) /\ v = x
                                          \/ \E y : IsFalse(x) /\ Sees(M, s, h2, op, symbol, y) /\ IsTrue(y) /\ g = h2 /\ v = op BY DEF Finds
  <1>2. Takes(M, t, h, fiber, h1, op) BY <1>1, TakesDeeper
  <1>3. \A h2, x : Asks(M, s, h1, op, fiber, contAll, h2, x) => Asks(M, t, h1, op, fiber, contAll, h2, x) BY AsksDeeper
  <1>4. \A h2, x : Puts(M, s, h2, x, symbol, x, g) => Puts(M, t, h2, x, symbol, x, g) BY Deeper
  <1>5. \A h2, y : Sees(M, s, h2, op, symbol, y) => Sees(M, t, h2, op, symbol, y) BY Deeper
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5 DEF Finds

\* What the code of the loop can use, in the environment e.
Knows(M, s, h, t, e, fiber, symbol, contAll) ==
  /\ At(M, s, h, t) /\ This(t, e, fiber) /\ Var(M, t, e, Name_symbol, symbol) /\ Var(M, t, e, Name_contAll, contAll) /\ Var(M, t, e, Name_undefined, Undefined)
LEMMA HasCarries == \A M, s, h, g, t, u, d, e, X, fiber, symbol, contAll :
                      Knows(M, s, h, t, d, fiber, symbol, contAll) /\ At(M, s, g, u) /\ Carries(M, t, d, u, e, X) /\ X \subseteq {Name_op, Name_all, Name_cont} => Knows(M, s, g, u, e, fiber, symbol, contAll)
  <1>1. {Name_symbol, Name_contAll, Name_undefined} \cap {Name_op, Name_all, Name_cont} = {} BY GetCont_Names
  <1> QED BY <1>1 DEF Knows, Carries
\* Names go on meaning the same in every environment, but for those the loop declares itself.
Moves(M, t, u) == \A d : Carries(M, t, d, u, d, {Name_op, Name_all, Name_cont})
LEMMA MovesThen == \A M, t, u, w : Moves(M, t, u) /\ Moves(M, u, w) => Moves(M, t, w)
  <1> DEFINE X == {Name_op, Name_all, Name_cont}
  <1>1. \A M, t, u, w, d : Carries(M, t, d, u, d, X) /\ Carries(M, u, d, w, d, X) => Carries(M, t, d, w, d, X)
    <2> HIDE DEF X
    <2> QED BY DEF Carries
  <1> HIDE DEF X
  <1> QED BY <1>1 DEF Moves, X
LEMMA MovesLater == \A M, t, u : IsState(t) /\ Later(M, t, u) => Moves(M, t, u) BY CarriesLater DEF Moves, Carries
LEMMA MovesLess == \A M, t, u, X : (\A d : Carries(M, t, d, u, d, X)) /\ X \subseteq {Name_op, Name_all, Name_cont} => Moves(M, t, u) BY DEF Moves, Carries
LEMMA MovesSelf == \A M, t : Moves(M, t, t) BY DEF Moves, Carries
\* const op = this._stack.pop()
LEMMA PopGoes ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, NEW op, IsState(s), OfCode(M, s, ctx.lex), Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll),
         Waits(t, ctx.lex, Name_op, TRUE), Waits(t, ctx.lex, Name_all, TRUE), Takes(M, s, h, fiber, g, op)
  PROVE  \E u : Goes(t, ctx, GetCont_body_2_Statement_1, u) /\ Moves(M, t, u) /\ Knows(M, s, g, u, ctx.lex, fiber, symbol, contAll) /\ Var(M, u, ctx.lex, Name_op, op) /\ Waits(u, ctx.lex, Name_all, TRUE)
  <1> DEFINE n == GetCont_body_2_Statement_1_BindingList_1_Initializer
  <1>1. PICK stack, pop : /\ \A q : At(M, s, h, q) => HasField(q, fiber, Name__stack) /\ Field(q, fiber, Name__stack) = stack
                          /\ Sees(M, s, h, stack, Str(Name_pop), pop) /\ Acts(M, s, h, pop, stack, <<>>, g, op) BY DEF Takes
  <1>2. At(M, s, h, t) /\ IsState(t) /\ This(t, ctx.lex, fiber) BY DEF Knows, At
  <1>3. HasField(t, fiber, Name__stack) /\ Field(t, fiber, Name__stack) = stack /\ Reads(t, stack, Str(Name_pop), pop) BY <1>1, <1>2 DEF Sees
  <1>4. PICK u : Calls(t, pop, stack, <<>>, Ok(u, op)) /\ Later(M, t, u) /\ u.objs = g BY <1>1, <1>2 DEF Acts
  <1>5. Gives(t, ctx, GetCont_body_2_Statement_1_BindingList_1_Initializer_callee_object, t, stack)
    <2>1. Points(t, ctx, GetCont_body_2_Statement_1_BindingList_1_Initializer_callee_object, t, fiber, Str(Name__stack)) BY <1>2, GetCont_Syntax, GivesThis, PointsName
    <2>2. Reads(t, fiber, Str(Name__stack), stack) BY <1>3, GetCont_Names, FieldReads
    <2> QED BY <2>1, <2>2, GivesProperty
  <1>6. Points(t, ctx, GetCont_body_2_Statement_1_BindingList_1_Initializer_callee, t, stack, Str(Name_pop)) BY <1>5, GetCont_Syntax, PointsName
  <1>7. Gives(t, ctx, n, u, op)
    <2>1. GivesArgs(t, ctx, <<>>, <<>>, t, <<>>) BY ArgsNone
    <2>2. IsValue(op) BY <1>1 DEF Acts
    <2> QED BY <1>3, <1>4, <1>6, <2>1, <2>2, GetCont_Syntax, GivesMethod
  <1>8. PICK w : /\ Goes(t, ctx, GetCont_body_2_Statement_1, w) /\ At(M, s, g, w) /\ Var(M, w, ctx.lex, Name_op, op) /\ (\A d : Carries(M, t, d, w, d, {Name_op}))
                 /\ \A y, q : y # Name_op /\ Waits(t, ctx.lex, y, q) => Waits(w, ctx.lex, y, q) BY <1>2, <1>4, <1>7, GetCont_Syntax, VariableAt
  <1>9. Waits(w, ctx.lex, Name_all, TRUE) BY <1>8, GetCont_Names
  <1>10. Moves(M, t, w)
    <2>1. {Name_op} \subseteq {Name_op, Name_all, Name_cont} OBVIOUS
    <2> QED BY <1>8, <2>1, MovesLess
  <1> QED BY <1>8, <1>9, <1>10, HasCarries
\* if (!op) return undefined
LEMMA NoFrameEnds ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, NEW op, Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll), Var(M, t, ctx.lex, Name_op, op), IsPlain(t, ctx)
  PROVE  /\ IsFalse(op) => Ends(t, ctx, GetCont_body_2_Statement_2, t, Undefined)
         /\ IsTrue(op) => Goes(t, ctx, GetCont_body_2_Statement_2, t)
  <1>1. Gives(t, ctx, GetCont_body_2_Statement_2_of_UnaryExpression, t, op) BY GetCont_Syntax, GivesName
  <1>2. ASSUME ToBooleanValue(op) \in BOOLEAN PROVE Gives(t, ctx, GetCont_body_2_Statement_2_of, t, Bool(~ToBooleanValue(op))) /\ ToBooleanValue(Bool(~ToBooleanValue(op))) = ~ToBooleanValue(op)
    BY <1>1, <1>2, GetCont_Syntax, GivesNot, BoolIs
  <1>3. Ends(t, ctx, GetCont_body_2_Statement_2_then, t, Undefined)
    <2>1. Gives(t, ctx, GetCont_body_2_Statement_2_then_of, t, Undefined) BY GetCont_Syntax, GivesName DEF Knows
    <2> QED BY <2>1, GetCont_Syntax, ReturnEnds
  <1>4. CASE IsFalse(op) BY <1>2, <1>3, <1>4, GetCont_Syntax, IfTrueEnds DEF IsFalse, IsTrue
  <1>5. CASE IsTrue(op) BY <1>2, <1>5, GetCont_Syntax, IfFalseGoes DEF IsTrue, IsFalse
  <1> QED BY <1>4, <1>5
\* const all = op[contAll]
LEMMA AllGoes ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, NEW op, NEW all, IsState(s), OfCode(M, s, ctx.lex), IsPropertyKey(contAll), Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll),
         Var(M, t, ctx.lex, Name_op, op), Waits(t, ctx.lex, Name_all, TRUE), Sees(M, s, h, op, contAll, all)
  PROVE  \E u : Goes(t, ctx, GetCont_body_2_Statement_3, u) /\ Moves(M, t, u) /\ Knows(M, s, h, u, ctx.lex, fiber, symbol, contAll) /\ Var(M, u, ctx.lex, Name_op, op) /\ Var(M, u, ctx.lex, Name_all, all)
  <1>1. At(M, s, h, t) /\ IsState(t) /\ Var(M, t, ctx.lex, Name_contAll, contAll) /\ t.objs = h /\ Reads(t, op, contAll, all) BY DEF Knows, At, Sees
  <1>2. Gives(t, ctx, GetCont_body_2_Statement_3_BindingList_1_Initializer, t, all)
    <2>1. Gives(t, ctx, GetCont_body_2_Statement_3_BindingList_1_Initializer_object, t, op) /\ Gives(t, ctx, GetCont_body_2_Statement_3_BindingList_1_Initializer_of, t, contAll) BY <1>1, GetCont_Syntax, GivesName
    <2>2. Points(t, ctx, GetCont_body_2_Statement_3_BindingList_1_Initializer, t, op, contAll) BY <2>1, GetCont_Syntax, PointsKey
    <2> QED BY <1>1, <2>2, GivesProperty
  <1>3. Later(M, t, t) BY <1>1, LaterSelf
  <1>4. PICK w : /\ Goes(t, ctx, GetCont_body_2_Statement_3, w) /\ At(M, s, h, w) /\ Var(M, w, ctx.lex, Name_all, all) /\ (\A d : Carries(M, t, d, w, d, {Name_all}))
    BY <1>1, <1>2, <1>3, GetCont_Syntax, VariableAt
  <1>5. Var(M, w, ctx.lex, Name_op, op) BY <1>4, GetCont_Names DEF Carries
  <1>6. Moves(M, t, w)
    <2>1. {Name_all} \subseteq {Name_op, Name_all, Name_cont} OBVIOUS
    <2> QED BY <1>4, <2>1, MovesLess
  <1> QED BY <1>4, <1>5, <1>6, HasCarries
\* if (all !== undefined) { ... }, when the frame has no contAll.
LEMMA NotAsked ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll), Var(M, t, ctx.lex, Name_all, Undefined)
  PROVE  Goes(t, ctx, GetCont_body_2_Statement_4, t)
  <1>1. Gives(t, ctx, GetCont_body_2_Statement_4_of_EqualityExpression, t, Undefined) /\ Gives(t, ctx, GetCont_body_2_Statement_4_of_RelationalExpression, t, Undefined) BY GetCont_Syntax, GivesName DEF Knows
  <1>2. IsStrictlyEqual(Undefined, Undefined) = TRUE BY EqualsUndefined
  <1>3. Gives(t, ctx, GetCont_body_2_Statement_4_of, t, Bool(FALSE)) BY <1>1, <1>2, GetCont_Syntax, GivesSame
  <1> QED BY <1>3, BoolIs, GetCont_Syntax, IfFalseGoes
\* The same when it has one: const cont = all.call(op, this), and then if (cont) { ... }.
LEMMA Asked ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, NEW op, NEW all, NEW call, NEW x, IsState(s), Within(M, s), IsContext(ctx), IsPropertyKey(symbol),
         Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll), Var(M, t, ctx.lex, Name_op, op), Var(M, t, ctx.lex, Name_all, all), \A u : At(M, s, u.objs, u) => IsPlain(u, ctx),
         all.type = "object", Sees(M, s, h, all, Str(Name_call), call), Acts(M, s, h, call, all, <<op, fiber>>, g, x)
  PROVE  /\ IsFalse(x) => \E u : Goes(t, ctx, GetCont_body_2_Statement_4, u) /\ Moves(M, t, u) /\ Knows(M, s, g, u, ctx.lex, fiber, symbol, contAll) /\ Var(M, u, ctx.lex, Name_op, op)
         /\ \A k : IsTrue(x) /\ Puts(M, s, g, x, symbol, x, k) => \E u : Ends(t, ctx, GetCont_body_2_Statement_4, u, x) /\ At(M, s, k, u)
  <1> DEFINE n == GetCont_body_2_Statement_4_then
             l == GetCont_body_2_Statement_4_then_from_1
             init == GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer
  <1>1. Gives(t, ctx, GetCont_body_2_Statement_4_of, t, Bool(TRUE))
    <2>1. Gives(t, ctx, GetCont_body_2_Statement_4_of_EqualityExpression, t, all) /\ Gives(t, ctx, GetCont_body_2_Statement_4_of_RelationalExpression, t, Undefined) BY GetCont_Syntax, GivesName DEF Knows
    <2>2. IsStrictlyEqual(all, Undefined) = FALSE BY EqualsUndefined DEF Undefined
    <2> QED BY <2>1, <2>2, GetCont_Syntax, GivesOther
  <1>2. At(M, s, h, t) /\ IsState(t) BY DEF Knows, At
  <1>3. PICK b, c : /\ At(M, s, h, b) /\ Later({}, t, b) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Carries(M, t, ctx.lex, b, c.lex, {Name_cont} \cup {}) /\ Waits(b, c.lex, Name_cont, TRUE)
                    /\ RunsAs(b, c, l, t, ctx, n)
    <2>1. IsCode(l, {Name_cont}, {}) /\ n.type = "Block" /\ n.StatementList = l /\ l # <<>> BY GetCont_Known
    <2>2. Name_cont \in {Name_cont} OBVIOUS
    <2> QED BY <1>2, <2>1, <2>2, BlockAt
  <1>4. Knows(M, s, h, b, c.lex, fiber, symbol, contAll) /\ Var(M, b, c.lex, Name_op, op) /\ Var(M, b, c.lex, Name_all, all) /\ IsState(b)
    <2>1. {Name_cont} \cup {} \subseteq {Name_op, Name_all, Name_cont} OBVIOUS
    <2>2. Name_op # Name_cont /\ Name_all # Name_cont BY GetCont_Names
    <2> QED BY <1>3, <2>1, <2>2, HasCarries DEF Carries, At
  \* const cont = all.call(op, this)
  <1>5. PICK u : Gives(b, c, init, u, x) /\ Later(M, b, u) /\ u.objs = g
    <2>1. PICK u : Calls(b, call, all, <<op, fiber>>, Ok(u, x)) /\ Later(M, b, u) /\ u.objs = g /\ IsValue(x) BY <1>3 DEF Acts
    <2>2. Gives(b, c, GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer_callee_object, b, all) BY <1>4, GetCont_Syntax, GivesName
    <2>3. Points(b, c, GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer_callee, b, all, Str(Name_call)) BY <2>2, GetCont_Syntax, PointsName
    <2>4. Reads(b, all, Str(Name_call), call) BY <1>3 DEF Sees
    <2>5. GivesArgs(b, c, GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer_arg_from_1, <<>>, b, <<op, fiber>>)
      <3>1. Gives(b, c, GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer_arg_1, b, op) /\ Gives(b, c, GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer_arg_2, b, fiber) BY <1>4, GetCont_Syntax, GivesName, GivesThis DEF Knows
      <3>2. Append(Append(<<>>, op), fiber) = <<op, fiber>> BY Two
      <3>3. GivesArgs(b, c, <<>>, <<op, fiber>>, b, <<op, fiber>>) BY ArgsNone
      <3>4. GivesArgs(b, c, GetCont_body_2_Statement_4_then_1_BindingList_1_Initializer_arg_from_2, Append(<<>>, op), b, <<op, fiber>>) BY <3>1, <3>2, <3>3, GetCont_Syntax, ArgsMore
      <3> QED BY <3>1, <3>4, GetCont_Syntax, ArgsMore
    <2> QED BY <2>1, <2>3, <2>4, <2>5, GetCont_Syntax, GivesMethod
  <1>6. PICK w : Goes(b, c, GetCont_body_2_Statement_4_then_1, w) /\ At(M, s, g, w) /\ Var(M, w, c.lex, Name_cont, x) /\ (\A d : Carries(M, b, d, w, d, {Name_cont}))
    BY <1>3, <1>5, GetCont_Syntax, VariableAt
  <1>7. Knows(M, s, g, w, c.lex, fiber, symbol, contAll) /\ IsState(w)
    <2>1. {Name_cont} \subseteq {Name_op, Name_all, Name_cont} OBVIOUS
    <2>2. Carries(M, b, c.lex, w, c.lex, {Name_cont}) /\ IsState(w) BY <1>6 DEF At
    <2> QED BY <1>4, <1>6, <2>1, <2>2, HasCarries
  <1>8. Gives(w, c, GetCont_body_2_Statement_4_then_2_of, w, x) BY <1>6, GetCont_Syntax, GivesName
  <1>9. ASSUME IsFalse(x) PROVE \E q : Goes(t, ctx, GetCont_body_2_Statement_4, q) /\ Moves(M, t, q) /\ Knows(M, s, g, q, ctx.lex, fiber, symbol, contAll) /\ Var(M, q, ctx.lex, Name_op, op)
    <2>1. Goes(w, c, GetCont_body_2_Statement_4_then_2, w) BY <1>8, <1>9, GetCont_Syntax, IfFalseGoes DEF IsFalse
    <2>2. AllGo(b, c, l, w)
      <3>1. AllGo(w, c, GetCont_body_2_Statement_4_then_from_2, w) BY <2>1, GetCont_Syntax, NoneGo, RestGo
      <3> QED BY <1>6, <3>1, GetCont_Syntax, RestGo
    <2>3. Goes(t, ctx, GetCont_body_2_Statement_4, w) BY <1>1, <1>3, <2>2, GetCont_Syntax, BoolIs, IfTrueGoes DEF RunsAs
    \* After the block the names mean what they meant before it.
    <2>4. Carries(M, t, ctx.lex, b, ctx.lex, {}) BY <1>2, <1>3, LaterMore, CarriesLater
    <2>5. Carries(M, t, ctx.lex, w, ctx.lex, {Name_cont}) BY <1>6, <2>4 DEF Carries
    <2>6. {Name_cont} \subseteq {Name_op, Name_all, Name_cont} /\ Name_op # Name_cont BY GetCont_Names
    <2>7. Knows(M, s, g, w, ctx.lex, fiber, symbol, contAll) BY <1>6, <2>5, <2>6, HasCarries
    <2>8. Moves(M, t, b) /\ Moves(M, b, w)
      <3>1. {Name_cont} \subseteq {Name_op, Name_all, Name_cont} OBVIOUS
      <3> QED BY <1>2, <1>3, <1>6, <3>1, LaterMore, MovesLater, MovesLess
    <2>9. Moves(M, t, w) BY <2>8, MovesThen
    <2> QED BY <2>3, <2>5, <2>6, <2>7, <2>9 DEF Carries
  <1>10. ASSUME NEW k, IsTrue(x), Puts(M, s, g, x, symbol, x, k) PROVE \E q : Ends(t, ctx, GetCont_body_2_Statement_4, q, x) /\ At(M, s, k, q)
    <2> DEFINE m == GetCont_body_2_Statement_4_then_2_then_from_1
    <2>1. PICK d, a : /\ At(M, s, g, d) /\ IsContext(a) /\ a.fn = c.fn /\ Carries(M, w, c.lex, d, a.lex, {} \cup {})
                      /\ RunsAs(d, a, m, w, c, GetCont_body_2_Statement_4_then_2_then)
      <3>1. IsCode(m, {}, {}) /\ GetCont_body_2_Statement_4_then_2_then.type = "Block" /\ GetCont_body_2_Statement_4_then_2_then.StatementList = m /\ m # <<>> BY GetCont_Known
      <3> QED BY <1>3, <1>6, <3>1, BlockAt
    <2>2. Var(M, d, a.lex, Name_cont, x) /\ Var(M, d, a.lex, Name_symbol, symbol) /\ IsState(d) BY <1>6, <1>7, <2>1 DEF Knows, Carries, At
    <2>3. PICK q : Writes(d, x, symbol, x, q) /\ Later(M, d, q) /\ q.objs = k BY <1>10, <2>1 DEF Puts
    <2>4. Goes(d, a, GetCont_body_2_Statement_4_then_2_then_1, d) BY GetCont_Syntax, EmptyGoes
    <2>5. Goes(d, a, GetCont_body_2_Statement_4_then_2_then_2, q)
      <3>1. Gives(d, a, GetCont_body_2_Statement_4_then_2_then_2_of_to_object, d, x)
        <4>1. Gives(d, a, GetCont_body_2_Statement_4_then_2_then_2_of_to_object_of, d, x) BY <2>2, GetCont_Syntax, GivesName
        <4> QED BY <4>1, GetCont_Syntax, GivesInside
      <3>2. Gives(d, a, GetCont_body_2_Statement_4_then_2_then_2_of_to_of, d, symbol) /\ Gives(d, a, GetCont_body_2_Statement_4_then_2_then_2_of_value, d, x) BY <2>2, GetCont_Syntax, GivesName
      <3>3. Points(d, a, GetCont_body_2_Statement_4_then_2_then_2_of_to, d, x, symbol) BY <3>1, <3>2, GetCont_Syntax, PointsKey
      <3>4. Gives(d, a, GetCont_body_2_Statement_4_then_2_then_2_of, q, x) BY <2>3, <3>2, <3>3, GetCont_Syntax, GivesWritten
      <3> QED BY <3>4, GetCont_Syntax, ExpressionGoes
    <2>6. At(M, s, k, q) BY <2>1, <2>3, AtStays
    <2>7. Ends(q, a, GetCont_body_2_Statement_4_then_2_then_3, q, x)
      <3>1. Var(M, q, a.lex, Name_cont, x) BY <2>2, <2>3, VarStays
      <3>2. IsPlain(q, a) BY <1>3, <2>1, <2>6 DEF At, IsPlain, FunctionKindOf
      <3> QED BY <3>1, <3>2, GetCont_Syntax, GivesName, ReturnEnds
    <2>8. AllEnd(d, a, m, q, x)
      <3>1. AllEnd(q, a, GetCont_body_2_Statement_4_then_2_then_from_3, q, x) BY <2>7, GetCont_Syntax, FirstEnds
      <3>2. AllEnd(d, a, GetCont_body_2_Statement_4_then_2_then_from_2, q, x) BY <2>5, <3>1, GetCont_Syntax, RestEnds
      <3> QED BY <2>4, <3>2, GetCont_Syntax, RestEnds
    <2>9. Ends(w, c, GetCont_body_2_Statement_4_then_2, q, x) BY <1>8, <1>10, <2>1, <2>8, GetCont_Syntax, IfTrueEnds DEF IsTrue, RunsAs
    <2>10. AllEnd(b, c, l, q, x)
      <3>1. AllEnd(w, c, GetCont_body_2_Statement_4_then_from_2, q, x) BY <2>9, GetCont_Syntax, FirstEnds
      <3> QED BY <1>6, <3>1, GetCont_Syntax, RestEnds
    <2>11. Ends(t, ctx, GetCont_body_2_Statement_4, q, x) BY <1>1, <1>3, <2>10, GetCont_Syntax, BoolIs, IfTrueEnds DEF RunsAs
    <2> QED BY <2>6, <2>11
  <1> QED BY <1>9, <1>10
\* if (op[symbol]) return op
LEMMA HandlesOrNot ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, NEW op, NEW y, IsPropertyKey(symbol), Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll), Var(M, t, ctx.lex, Name_op, op),
         IsPlain(t, ctx), Sees(M, s, h, op, symbol, y)
  PROVE  /\ IsTrue(y) => Ends(t, ctx, GetCont_body_2_Statement_5, t, op)
         /\ IsFalse(y) => Goes(t, ctx, GetCont_body_2_Statement_5, t)
  <1>1. Gives(t, ctx, GetCont_body_2_Statement_5_of_object, t, op) /\ Gives(t, ctx, GetCont_body_2_Statement_5_of_of, t, symbol) /\ Gives(t, ctx, GetCont_body_2_Statement_5_then_of, t, op)
    BY GetCont_Syntax, GivesName DEF Knows
  <1>2. Points(t, ctx, GetCont_body_2_Statement_5_of, t, op, symbol) BY <1>1, GetCont_Syntax, PointsKey
  <1>3. Gives(t, ctx, GetCont_body_2_Statement_5_of, t, y) BY <1>2, GivesProperty DEF Knows, Sees
  <1>4. Ends(t, ctx, GetCont_body_2_Statement_5_then, t, op) BY <1>1, GetCont_Syntax, ReturnEnds
  <1> QED BY <1>3, <1>4, GetCont_Syntax, IfTrueEnds, IfFalseGoes DEF IsTrue, IsFalse
\* One turn of the loop, from the start of its block.
LEMMA TurnStarts ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, IsState(s), Within(M, s), IsContext(ctx), Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll)
  PROVE  \E b, c : /\ Moves(M, t, b) /\ Knows(M, s, h, b, c.lex, fiber, symbol, contAll) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Waits(b, c.lex, Name_op, TRUE) /\ Waits(b, c.lex, Name_all, TRUE)
                   /\ RunsAs(b, c, GetCont_body_2_Statement_from_1, t, ctx, GetCont_body_2_Statement)
  <1> DEFINE n == GetCont_body_2_Statement
             l == GetCont_body_2_Statement_from_1
             X == {Name_op, Name_all} \cup {}
  <1>1. IsCode(l, {Name_op, Name_all}, {}) /\ n.type = "Block" /\ n.StatementList = l /\ l # <<>> BY GetCont_Known
  <1>2. At(M, s, h, t) BY DEF Knows
  <1>3. PICK b, c : /\ At(M, s, h, b) /\ Later({}, t, b) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Carries(M, t, ctx.lex, b, c.lex, {Name_op, Name_all} \cup {})
                    /\ (\A x \in {Name_op, Name_all} : Waits(b, c.lex, x, TRUE)) /\ RunsAs(b, c, l, t, ctx, n) BY <1>1, <1>2, BlockAt
  <1>4. X \subseteq {Name_op, Name_all, Name_cont} OBVIOUS
  <1>5. Knows(M, s, h, b, c.lex, fiber, symbol, contAll) BY <1>3, <1>4, HasCarries
  <1>6. Moves(M, t, b) BY <1>2, <1>3, LaterMore, MovesLater DEF At
  <1> QED BY <1>3, <1>5, <1>6
LEMMA TurnPasses ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, IsState(s), Within(M, s), IsContext(ctx), IsPropertyKey(symbol), IsPropertyKey(contAll),
         \A c, u : c.fn = ctx.fn /\ At(M, s, u.objs, u) => IsPlain(u, c), Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll), Passes(M, s, h, fiber, contAll, symbol, g)
  PROVE  \E u : Goes(t, ctx, GetCont_body_2_Statement, u) /\ At(M, s, g, u) /\ Moves(M, t, u)
  <1>1. PICK b, c : /\ Moves(M, t, b) /\ Knows(M, s, h, b, c.lex, fiber, symbol, contAll) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Waits(b, c.lex, Name_op, TRUE) /\ Waits(b, c.lex, Name_all, TRUE)
                    /\ RunsAs(b, c, GetCont_body_2_Statement_from_1, t, ctx, GetCont_body_2_Statement) BY TurnStarts
  <1>2. PICK h1, op, x, y : Takes(M, s, h, fiber, h1, op) /\ IsTrue(op) /\ Asks(M, s, h1, op, fiber, contAll, g, x) /\ IsFalse(x) /\ Sees(M, s, g, op, symbol, y) /\ IsFalse(y) BY DEF Passes
  <1>3. \A u, k : At(M, s, k, u) => IsPlain(u, c) BY <1>1 DEF At
  <1>4. PICK t1 : Goes(b, c, GetCont_body_2_Statement_1, t1) /\ Moves(M, b, t1) /\ Knows(M, s, h1, t1, c.lex, fiber, symbol, contAll) /\ Var(M, t1, c.lex, Name_op, op) /\ Waits(t1, c.lex, Name_all, TRUE) BY <1>1, <1>2, PopGoes
  <1>5. Goes(t1, c, GetCont_body_2_Statement_2, t1) BY <1>2, <1>3, <1>4, NoFrameEnds DEF Knows
  <1>6. PICK t3, t4 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ Moves(M, t1, t3) /\ Goes(t3, c, GetCont_body_2_Statement_4, t4) /\ Moves(M, t3, t4) /\ Knows(M, s, g, t4, c.lex, fiber, symbol, contAll) /\ Var(M, t4, c.lex, Name_op, op)
    <2>1. CASE Sees(M, s, h1, op, contAll, Undefined) /\ g = h1 /\ x = Undefined
      <3>1. PICK t3 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ Moves(M, t1, t3) /\ Knows(M, s, h1, t3, c.lex, fiber, symbol, contAll) /\ Var(M, t3, c.lex, Name_op, op) /\ Var(M, t3, c.lex, Name_all, Undefined) BY <1>1, <1>4, <2>1, AllGoes
      <3>2. Goes(t3, c, GetCont_body_2_Statement_4, t3) BY <3>1, NotAsked
      <3> QED BY <2>1, <3>1, <3>2, MovesSelf
    <2>2. ASSUME NEW all, NEW call, all.type = "object", Sees(M, s, h1, op, contAll, all), Sees(M, s, h1, all, Str(Name_call), call), Acts(M, s, h1, call, all, <<op, fiber>>, g, x)
          PROVE  \E t3, t4 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ Moves(M, t1, t3) /\ Goes(t3, c, GetCont_body_2_Statement_4, t4) /\ Moves(M, t3, t4) /\ Knows(M, s, g, t4, c.lex, fiber, symbol, contAll) /\ Var(M, t4, c.lex, Name_op, op)
      <3>1. PICK t3 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ Moves(M, t1, t3) /\ Knows(M, s, h1, t3, c.lex, fiber, symbol, contAll) /\ Var(M, t3, c.lex, Name_op, op) /\ Var(M, t3, c.lex, Name_all, all) BY <1>1, <1>4, <2>2, AllGoes
      <3>2. PICK t4 : Goes(t3, c, GetCont_body_2_Statement_4, t4) /\ Moves(M, t3, t4) /\ Knows(M, s, g, t4, c.lex, fiber, symbol, contAll) /\ Var(M, t4, c.lex, Name_op, op) BY <1>1, <1>2, <1>3, <2>2, <3>1, Asked
      <3> QED BY <3>1, <3>2
    <2> QED BY <1>2, <2>1, <2>2 DEF Asks
  <1>7. Goes(t4, c, GetCont_body_2_Statement_5, t4) BY <1>2, <1>3, <1>6, HandlesOrNot DEF Knows
  <1>8. AllGo(b, c, GetCont_body_2_Statement_from_1, t4)
    <2>1. AllGo(t4, c, GetCont_body_2_Statement_from_5, t4) BY <1>7, GetCont_Syntax, NoneGo, RestGo
    <2>2. AllGo(t3, c, GetCont_body_2_Statement_from_4, t4) BY <1>6, <2>1, GetCont_Syntax, RestGo
    <2>3. AllGo(t1, c, GetCont_body_2_Statement_from_3, t4) BY <1>6, <2>2, GetCont_Syntax, RestGo
    <2>4. AllGo(t1, c, GetCont_body_2_Statement_from_2, t4) BY <1>5, <2>3, GetCont_Syntax, RestGo
    <2> QED BY <1>4, <2>4, GetCont_Syntax, RestGo
  <1>9. Moves(M, t, t4)
    <2>1. Moves(M, t, t1) BY <1>1, <1>4, MovesThen
    <2>2. Moves(M, t, t3) BY <1>6, <2>1, MovesThen
    <2> QED BY <1>6, <2>2, MovesThen
  <1> QED BY <1>1, <1>6, <1>8, <1>9 DEF RunsAs, Knows
LEMMA TurnFinds ==
  ASSUME NEW M, NEW s, NEW h, NEW g, NEW v, NEW t, NEW ctx, NEW fiber, NEW symbol, NEW contAll, IsState(s), Within(M, s), IsContext(ctx), IsPropertyKey(symbol), IsPropertyKey(contAll),
         \A c, u : c.fn = ctx.fn /\ At(M, s, u.objs, u) => IsPlain(u, c), Knows(M, s, h, t, ctx.lex, fiber, symbol, contAll), Finds(M, s, h, fiber, contAll, symbol, g, v)
  PROVE  \E u : Ends(t, ctx, GetCont_body_2_Statement, u, v) /\ At(M, s, g, u)
  <1>1. PICK b, c : /\ Knows(M, s, h, b, c.lex, fiber, symbol, contAll) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Waits(b, c.lex, Name_op, TRUE) /\ Waits(b, c.lex, Name_all, TRUE)
                    /\ RunsAs(b, c, GetCont_body_2_Statement_from_1, t, ctx, GetCont_body_2_Statement) BY TurnStarts
  <1>2. PICK h1, op : /\ Takes(M, s, h, fiber, h1, op)
                      /\ \/ IsFalse(op) /\ g = h1 /\ v = Undefined
                         \/ \E h2, x : /\ IsTrue(op) /\ Asks(M, s, h1, op, fiber, contAll, h2, x)
                                       /\ \/ IsTrue(x) /\ Puts(M, s, h2, x, symbol, x, g) /\ v = x
                                          \/ \E y : IsFalse(x) /\ Sees(M, s, h2, op, symbol, y) /\ IsTrue(y) /\ g = h2 /\ v = op BY DEF Finds
  <1>3. \A u, k : At(M, s, k, u) => IsPlain(u, c) BY <1>1 DEF At
  <1>4. PICK t1 : Goes(b, c, GetCont_body_2_Statement_1, t1) /\ Knows(M, s, h1, t1, c.lex, fiber, symbol, contAll) /\ Var(M, t1, c.lex, Name_op, op) /\ Waits(t1, c.lex, Name_all, TRUE) BY <1>1, <1>2, PopGoes
  <1>5. CASE IsFalse(op) /\ g = h1 /\ v = Undefined
    <2>1. Ends(t1, c, GetCont_body_2_Statement_2, t1, Undefined) BY <1>3, <1>4, <1>5, NoFrameEnds DEF Knows
    <2>2. AllEnd(t1, c, GetCont_body_2_Statement_from_2, t1, Undefined) BY <2>1, GetCont_Syntax, FirstEnds
    <2>3. AllEnd(b, c, GetCont_body_2_Statement_from_1, t1, Undefined) BY <1>4, <2>2, GetCont_Syntax, RestEnds
    <2> QED BY <1>1, <1>4, <1>5, <2>3 DEF RunsAs, Knows
  <1>6. ASSUME NEW h2, NEW x, IsTrue(op), Asks(M, s, h1, op, fiber, contAll, h2, x), \/ IsTrue(x) /\ Puts(M, s, h2, x, symbol, x, g) /\ v = x
                                                                                    \/ \E y : IsFalse(x) /\ Sees(M, s, h2, op, symbol, y) /\ IsTrue(y) /\ g = h2 /\ v = op
        PROVE  \E u : Ends(t, ctx, GetCont_body_2_Statement, u, v) /\ At(M, s, g, u)
    <2>1. Goes(t1, c, GetCont_body_2_Statement_2, t1) BY <1>3, <1>4, <1>6, NoFrameEnds DEF Knows
    <2>2. IsFalse(Undefined) BY DEF IsFalse, ToBooleanValue, Undefined
    <2> DEFINE Gone(t3) == \E u : AllEnd(t3, c, GetCont_body_2_Statement_from_4, u, v) /\ At(M, s, g, u)
               On(t3) == \E t4 : IsFalse(x) /\ Goes(t3, c, GetCont_body_2_Statement_4, t4) /\ Knows(M, s, h2, t4, c.lex, fiber, symbol, contAll) /\ Var(M, t4, c.lex, Name_op, op)
    <2>3. PICK t3 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ (Gone(t3) \/ On(t3))
      <3>1. CASE Sees(M, s, h1, op, contAll, Undefined) /\ h2 = h1 /\ x = Undefined
        <4>1. PICK t3 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ Knows(M, s, h1, t3, c.lex, fiber, symbol, contAll) /\ Var(M, t3, c.lex, Name_op, op) /\ Var(M, t3, c.lex, Name_all, Undefined) BY <1>1, <1>4, <3>1, AllGoes
        <4>2. Goes(t3, c, GetCont_body_2_Statement_4, t3) BY <4>1, NotAsked
        <4> QED BY <2>2, <3>1, <4>1, <4>2
      <3>2. ASSUME NEW all, NEW call, all.type = "object", Sees(M, s, h1, op, contAll, all), Sees(M, s, h1, all, Str(Name_call), call), Acts(M, s, h1, call, all, <<op, fiber>>, h2, x)
            PROVE  \E t3 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ (Gone(t3) \/ On(t3))
        <4>1. PICK t3 : Goes(t1, c, GetCont_body_2_Statement_3, t3) /\ Knows(M, s, h1, t3, c.lex, fiber, symbol, contAll) /\ Var(M, t3, c.lex, Name_op, op) /\ Var(M, t3, c.lex, Name_all, all) BY <1>1, <1>4, <3>2, AllGoes
        <4>2. CASE IsFalse(x)
          <5>1. \E t4 : Goes(t3, c, GetCont_body_2_Statement_4, t4) /\ Knows(M, s, h2, t4, c.lex, fiber, symbol, contAll) /\ Var(M, t4, c.lex, Name_op, op) BY <1>1, <1>3, <3>2, <4>1, <4>2, Asked
          <5> QED BY <4>1, <4>2, <5>1
        <4>3. CASE IsTrue(x) /\ Puts(M, s, h2, x, symbol, x, g) /\ v = x
          <5>1. PICK u : Ends(t3, c, GetCont_body_2_Statement_4, u, x) /\ At(M, s, g, u) BY <1>1, <1>3, <3>2, <4>1, <4>3, Asked
          <5>2. AllEnd(t3, c, GetCont_body_2_Statement_from_4, u, x) BY <5>1, GetCont_Syntax, FirstEnds
          <5> QED BY <4>1, <4>3, <5>1, <5>2
        <4> QED BY <1>6, <4>2, <4>3
      <3> QED BY <1>6, <3>1, <3>2 DEF Asks
    <2>4. PICK u : AllEnd(t3, c, GetCont_body_2_Statement_from_4, u, v) /\ At(M, s, g, u)
      <3>1. ASSUME NEW t4, IsFalse(x), Goes(t3, c, GetCont_body_2_Statement_4, t4), Knows(M, s, h2, t4, c.lex, fiber, symbol, contAll), Var(M, t4, c.lex, Name_op, op)
            PROVE  \E u : AllEnd(t3, c, GetCont_body_2_Statement_from_4, u, v) /\ At(M, s, g, u)
        <4>1. PICK y : Sees(M, s, h2, op, symbol, y) /\ IsTrue(y) /\ g = h2 /\ v = op BY <1>6, <3>1 DEF IsTrue, IsFalse
        <4>2. Ends(t4, c, GetCont_body_2_Statement_5, t4, op) BY <1>3, <3>1, <4>1, HandlesOrNot DEF Knows
        <4>3. AllEnd(t4, c, GetCont_body_2_Statement_from_5, t4, op) BY <4>2, GetCont_Syntax, FirstEnds
        <4>4. AllEnd(t3, c, GetCont_body_2_Statement_from_4, t4, op) BY <3>1, <4>3, GetCont_Syntax, RestEnds
        <4> QED BY <3>1, <4>1, <4>4 DEF Knows
      <3> QED BY <2>3, <3>1
    <2>5. AllEnd(b, c, GetCont_body_2_Statement_from_1, u, v)
      <3>1. AllEnd(t1, c, GetCont_body_2_Statement_from_3, u, v) BY <2>3, <2>4, GetCont_Syntax, RestEnds
      <3>2. AllEnd(t1, c, GetCont_body_2_Statement_from_2, u, v) BY <2>1, <3>1, GetCont_Syntax, RestEnds
      <3> QED BY <1>4, <3>2, GetCont_Syntax, RestEnds
    <2> QED BY <1>1, <2>4, <2>5 DEF RunsAs
  <1> QED BY <1>2, <1>5, <1>6
\* A call that finds no interruption waiting. H has the objects before each of the n frames that are passed
\* over, and the search ends at the one after them.
THEOREM GetContSearches ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW fiber, NEW symbol, NEW contAll, NEW n \in Nat, NEW H, NEW g, NEW v, IsState(s), Within(M, s),
         IsFunction(s, f, GetCont.UniqueFormalParameters, GetCont.FunctionBody, env), Var(M, s, env, Name_contAll, contAll), Var(M, s, env, Name_undefined, Undefined),
         IsValue(symbol), IsPropertyKey(symbol), IsPropertyKey(contAll), HasField(s, fiber, Name__deferredInterrupt), IsFalse(Field(s, fiber, Name__deferredInterrupt)),
         H[0] = s.objs, \A i \in 0..(n - 1) : Passes(M, s, H[i], fiber, contAll, symbol, H[i + 1]), Finds(M, s, H[n], fiber, contAll, symbol, g, v)
  PROVE  \E u : Calls(s, f, fiber, <<symbol>>, Ok(u, v)) /\ Later(M, s, u) /\ u.objs = g
  <1> DEFINE k == Name__deferredInterrupt
             list == GetCont_body_from_1
             params == GetCont_parameter_from_1
             w == GetCont_body_2
  <1>1. IsFunction(s, f, params, GetCont_body, env) /\ GetCont_body.FunctionStatementList = list /\ IsValue(fiber) /\ IsSeq(<<symbol>>) /\ Arg(<<symbol>>, 1) = symbol
    BY GetCont_Syntax, OneArgument DEF HasField, IsIn, Arg
  <1>2. PICK t, ctx : /\ At(M, s, s.objs, t) /\ IsContext(ctx) /\ ctx.fn = f /\ This(t, ctx.lex, fiber)
                      /\ (\A i \in 1..Len(params) : IsValue(Arg(<<symbol>>, i)) => Var(M, t, ctx.lex, NameOf(params[i]), Arg(<<symbol>>, i)))
                      /\ (\A x, y : x \notin {} \cup {} /\ (\A i \in 1..Len(params) : x # NameOf(params[i])) /\ Var(M, s, env, x, y) => Var(M, t, ctx.lex, x, y))
                      /\ (\A u, h, x : At(M, s, h, u) /\ AllEnd(t, ctx, list, u, x) => Calls(s, f, fiber, <<symbol>>, Ok(After(s, u), x))) BY <1>1, GetCont_Code, FunctionAt
  <1>3. Knows(M, s, H[0], t, ctx.lex, fiber, symbol, contAll) /\ IsState(t) BY <1>1, <1>2, GetCont_Code, GetCont_Names DEF Knows, At
  <1>4. \A c, u : c.fn = ctx.fn /\ At(M, s, u.objs, u) => IsPlain(u, c)
    <2>1. \A u : At(M, s, u.objs, u) => IsFunction(u, f, params, GetCont_body, env) BY <1>1 DEF At, Inside
    <2> QED BY <1>2, <2>1, FunctionIsPlain
  <1>5. Goes(t, ctx, GetCont_body_1, t)
    <2>1. Points(t, ctx, GetCont_body_1_of, t, fiber, Str(k)) BY <1>2, GetCont_Syntax, GivesThis, PointsName
    <2>2. HasField(t, fiber, k) /\ Field(t, fiber, k) = Field(s, fiber, k) BY <1>2, SameObjects DEF At
    <2>3. Gives(t, ctx, GetCont_body_1_of, t, Field(s, fiber, k)) BY <2>1, <2>2, GetCont_Names, FieldReads, GivesProperty
    <2> QED BY <2>3, GetCont_Syntax, IfFalseGoes DEF IsFalse
  <1> DEFINE I(i, q) == Knows(M, s, H[i], q, ctx.lex, fiber, symbol, contAll)
  <1>6. \A q : Gives(q, ctx, GetCont_body_2_of, q, Bool(TRUE)) /\ ToBooleanValue(Bool(TRUE)) = TRUE BY GetCont_Syntax, GivesBoolean, BoolIs
  <1>7. ASSUME NEW i \in 0..(n - 1), NEW q, I(i, q) PROVE \E u : Turn(q, ctx, w, u) /\ I(i + 1, u)
    <2>1. PICK u : Goes(q, ctx, GetCont_body_2_Statement, u) /\ At(M, s, H[i + 1], u) /\ Moves(M, q, u) BY <1>2, <1>4, <1>7, TurnPasses
    <2>4. Carries(M, q, ctx.lex, u, ctx.lex, {Name_op, Name_all, Name_cont}) /\ {Name_op, Name_all, Name_cont} \subseteq {Name_op, Name_all, Name_cont} BY <2>1 DEF Moves
    <2>2. I(i + 1, u) BY <1>7, <2>1, <2>4, HasCarries
    <2>3. Turn(q, ctx, w, u) BY <1>6, <2>1, GetCont_Syntax DEF Turn
    <2> QED BY <2>2, <2>3
  <1>8. ASSUME NEW q, I(n, q) PROVE \E u : LastTurn(q, ctx, w, u, v) /\ At(M, s, g, u)
    <2>1. PICK u : Ends(q, ctx, GetCont_body_2_Statement, u, v) /\ At(M, s, g, u) BY <1>2, <1>4, <1>8, TurnFinds
    <2>2. LastTurn(q, ctx, w, u, v) BY <1>6, <2>1, GetCont_Syntax DEF LastTurn
    <2> QED BY <2>1, <2>2
  \* From the last turn back to the first.
  <1>9. PICK u : Ends(t, ctx, w, u, v) /\ At(M, s, g, u)
    <2> DEFINE P(j) == \A q : I(n - j, q) => \E u : Loops(q, ctx, w, u, v) /\ At(M, s, g, u)
               Good == {j \in Nat : j <= n => P(j)}
    <2>1. w.type = "WhileStatement" /\ n - 0 = n /\ n - n = 0 BY GetCont_Syntax
    <2> HIDE DEF I, w
    <2>2. P(0) BY <1>8, <2>1, LoopLast
    <2>3. ASSUME NEW j \in Nat, j + 1 <= n, P(j) PROVE P(j + 1)
      <3>1. n - (j + 1) \in 0..(n - 1) /\ (n - (j + 1)) + 1 = n - j BY <2>3
      <3> QED BY <1>7, <2>1, <2>3, <3>1, LoopTurn
    <2>4. Good = Nat
      <3> HIDE DEF P
      <3>1. 0 \in Good BY <2>2
      <3>2. ASSUME NEW j \in Good PROVE j + 1 \in Good BY <2>3, <3>2
      <3> QED BY <3>1, <3>2, NatInduction
    <2>5. P(n)
      <3>1. n \in Good /\ n <= n BY <2>4
      <3> HIDE DEF P
      <3> QED BY <3>1
    <2>6. I(0, t) BY <1>3 DEF I
    <2> QED BY <2>1, <2>5, <2>6, LoopsEnd
  <1>10. AllEnd(t, ctx, list, u, v)
    <2>1. AllEnd(t, ctx, GetCont_body_from_2, u, v) BY <1>9, GetCont_Syntax, FirstEnds
    <2> QED BY <1>5, <2>1, GetCont_Syntax, RestEnds
  <1>11. Calls(s, f, fiber, <<symbol>>, Ok(After(s, u), v)) BY <1>2, <1>9, <1>10
  <1> QED BY <1>9, <1>11, AfterAt
\* A call that finds an interruption waiting: it waits no more, and what goes on is deferredInterruptCont,
\* which fails with the cause of the interruption. No frame is taken.
THEOREM GetContInterrupted ==
  ASSUME NEW s, NEW f, NEW env, NEW fiber, NEW symbol, NEW cont, IsState(s), IsFunction(s, f, GetCont.UniqueFormalParameters, GetCont.FunctionBody, env),
         IsValue(symbol), HasField(s, fiber, Name__deferredInterrupt), IsTrue(Field(s, fiber, Name__deferredInterrupt)), Var({}, s, env, Name_deferredInterruptCont, cont)
  PROVE  Calls(s, f, fiber, <<symbol>>, Ok(SetField(s, fiber, Name__deferredInterrupt, False), cont))
  <1> DEFINE k == Name__deferredInterrupt
             list == GetCont_body_from_1
             inner == GetCont_body_1_then_from_1
             params == GetCont_parameter_from_1
  <1>1. IsFunction(s, f, params, GetCont_body, env) /\ GetCont_body.FunctionStatementList = list /\ IsValue(fiber) /\ IsSeq(<<symbol>>) /\ Arg(<<symbol>>, 1) = symbol /\ Within({}, s)
    BY GetCont_Syntax, OneArgument DEF HasField, IsIn, Arg, Within
  <1>2. PICK t, ctx : /\ At({}, s, s.objs, t) /\ t.envsHeld = s.envsHeld /\ IsContext(ctx) /\ ctx.fn = f /\ This(t, ctx.lex, fiber)
                      /\ (\A x, y : x \notin {} \cup {} /\ (\A i \in 1..Len(params) : x # NameOf(params[i])) /\ Var({}, s, env, x, y) => Var({}, t, ctx.lex, x, y))
                      /\ (\A u, h, x : At({}, s, h, u) /\ AllEnd(t, ctx, list, u, x) => Calls(s, f, fiber, <<symbol>>, Ok(After(s, u), x))) BY <1>1, GetCont_Code, FunctionAt
  <1>3. IsState(t) /\ Var({}, t, ctx.lex, Name_deferredInterruptCont, cont) /\ HasField(t, fiber, k) /\ Field(t, fiber, k) = Field(s, fiber, k) BY <1>2, GetCont_Code, GetCont_Names, SameObjects DEF At
  <1>4. Gives(t, ctx, GetCont_body_1_of, t, Field(s, fiber, k))
    <2>1. Points(t, ctx, GetCont_body_1_of, t, fiber, Str(k)) BY <1>2, GetCont_Syntax, GivesThis, PointsName
    <2> QED BY <1>3, <2>1, GetCont_Names, FieldReads, GivesProperty
  <1>5. PICK b, c : At({}, s, s.objs, b) /\ Later({}, t, b) /\ b.envsHeld = t.envsHeld /\ IsContext(c) /\ c.fn = f /\ Carries({}, t, ctx.lex, b, c.lex, {} \cup {}) /\ RunsAs(b, c, inner, t, ctx, GetCont_body_1_then)
    <2>1. IsCode(inner, {}, {}) /\ GetCont_body_1_then.type = "Block" /\ GetCont_body_1_then.StatementList = inner /\ inner # <<>> BY GetCont_Known
    <2> QED BY <1>1, <1>2, <2>1, BlockAt
  <1>6. IsState(b) /\ This(b, c.lex, fiber) /\ Var({}, b, c.lex, Name_deferredInterruptCont, cont) /\ HasField(b, fiber, k) BY <1>2, <1>3, <1>5, SameObjects DEF At, Carries
  <1> DEFINE u == SetField(b, fiber, k, False)
  <1>7. IsState(u) /\ Later({}, b, u) /\ u.envsHeld = b.envsHeld /\ Writes(b, fiber, Str(k), False, u) /\ At({}, s, u.objs, u)
    <2>1. IsValue(False) BY DEF IsValue, False
    <2> QED BY <1>5, <1>6, <2>1, GetCont_Names, FieldWritten, AtStays
  <1> HIDE DEF u
  <1>8. Goes(b, c, GetCont_body_1_then_1, u)
    <2>1. Points(b, c, GetCont_body_1_then_1_of_to, b, fiber, Str(k)) BY <1>6, GetCont_Syntax, GivesThis, PointsName
    <2>2. Gives(b, c, GetCont_body_1_then_1_of_value, b, False) BY GetCont_Syntax, GivesBoolean DEF Bool
    <2>3. Gives(b, c, GetCont_body_1_then_1_of, u, False) BY <1>7, <2>1, <2>2, GetCont_Syntax, GivesWritten
    <2> QED BY <2>3, GetCont_Syntax, ExpressionGoes
  <1>9. Ends(u, c, GetCont_body_1_then_2, u, cont)
    <2>1. Var({}, u, c.lex, Name_deferredInterruptCont, cont) BY <1>6, <1>7, VarStays
    <2>2. IsPlain(u, c) BY <1>1, <1>5, <1>7, FunctionIsPlain DEF At, Inside
    <2> QED BY <2>1, <2>2, GetCont_Syntax, GivesName, ReturnEnds
  <1>10. Ends(t, ctx, GetCont_body_1, u, cont)
    <2>1. AllEnd(u, c, GetCont_body_1_then_from_2, u, cont) BY <1>9, GetCont_Syntax, FirstEnds
    <2>2. AllEnd(b, c, inner, u, cont) BY <1>8, <2>1, GetCont_Syntax, RestEnds
    <2> QED BY <1>4, <1>5, <2>2, GetCont_Syntax, IfTrueEnds DEF RunsAs, IsTrue
  <1>11. AllEnd(t, ctx, list, u, cont) BY <1>10, GetCont_Syntax, FirstEnds
  <1>12. After(s, u) = SetField(s, fiber, k, False) BY <1>2, <1>5, <1>6, <1>7, WroteOnly DEF u, At
  <1> QED BY <1>2, <1>7, <1>11, <1>12
\* The stack of a fiber is an array of frames, with the pop all arrays have.
HasStack(s, fiber, a, l, pop) ==
  HasField(s, fiber, Name__stack) /\ Field(s, fiber, Name__stack) = a /\ IsList(s, a, l) /\ Reads(s, a, Str(Name_pop), pop) /\ IsBuiltin(s, pop, <<"Array", "pop">>)
\* The contract of pop in place of its code.
LEMMA StackTakes ==
  ASSUME NEW M, NEW s, NEW h, NEW w, NEW fiber, NEW a, NEW l, NEW pop, NEW n, IsState(s), IsState(w), w.objs = h, w.realmId = s.realmId, HasStack(w, fiber, a, l, pop), n = Len(l)
  PROVE  Takes(M, s, h, fiber, Popped(w, a, n).objs, IF n = 0 THEN Undefined ELSE l[n])
  <1> DEFINE op == IF n = 0 THEN Undefined ELSE l[n]
             g == Popped(w, a, n).objs
  <1>2. IsValue(op)
    <2>1. IsValue(Undefined) BY DEF IsValue, Undefined
    <2>2. n # 0 => n \in 1..Len(l)
      <3>1. Len(l) \in Nat BY Lengths DEF HasStack, IsList, IsItems
      <3> QED BY <3>1
    <2> QED BY <2>1, <2>2 DEF HasStack, IsList, IsItems
  <1> HIDE DEF op
  <1>3. ASSUME NEW t, At(M, s, h, t)
        PROVE  /\ HasField(t, fiber, Name__stack) /\ Field(t, fiber, Name__stack) = a /\ Reads(t, a, Str(Name_pop), pop)
               /\ \E u : Calls(t, pop, a, <<>>, Ok(u, op)) /\ Later(M, t, u) /\ u.objs = g
    <2>1. IsState(t) /\ t.objs = h /\ t.realmId = s.realmId BY <1>3, AtRealm DEF At
    <2>2. HasField(t, fiber, Name__stack) /\ Field(t, fiber, Name__stack) = a /\ Reads(t, a, Str(Name_pop), pop) BY <2>1, SameObjects, SameReads DEF HasStack
    <2>3. IsList(t, a, l) /\ IsBuiltin(t, pop, <<"Array", "pop">>) BY <2>1, SameObjects DEF HasStack, IsList, IsBuiltin
    <2>4. Calls(t, pop, a, <<>>, Ok(Popped(t, a, n), op)) BY <2>1, <2>3, PopCalls DEF op
    <2>5. Later(M, t, Popped(t, a, n)) BY <2>1, <2>3, PoppedLater, LaterMore
    <2>6. Popped(t, a, n).objs = g BY <2>1, PoppedSame
    <2> QED BY <2>2, <2>4, <2>5, <2>6
  <1>4. Sees(M, s, h, a, Str(Name_pop), pop) BY <1>3 DEF Sees
  <1>5. Acts(M, s, h, pop, a, <<>>, g, op) BY <1>2, <1>3 DEF Acts
  <1> QED BY <1>3, <1>4, <1>5 DEF Takes, op
\* The stack is empty: the search ends with undefined, and nothing has changed.
LEMMA FindsNone ==
  ASSUME NEW M, NEW s, NEW w, NEW fiber, NEW symbol, NEW contAll, NEW a, NEW pop, IsState(s), IsState(w), w.realmId = s.realmId, HasStack(w, fiber, a, <<>>, pop)
  PROVE  Finds(M, s, w.objs, fiber, contAll, symbol, w.objs, Undefined)
  <1>1. IsFalse(Undefined) BY DEF IsFalse, ToBooleanValue, Undefined
  <1>2. Takes(M, s, w.objs, fiber, w.objs, Undefined)
    <2>1. Len(<<>>) = 0 /\ Popped(w, a, 0) = w BY Nil DEF Popped
    <2>2. Takes(M, s, w.objs, fiber, Popped(w, a, 0).objs, Undefined) BY <2>1, StackTakes
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>1, <1>2 DEF Finds
\* The last frame goes on for symbol and has no contAll: the search takes it away and ends with it.
LEMMA FindsLast ==
  ASSUME NEW M, NEW s, NEW w, NEW fiber, NEW symbol, NEW contAll, NEW a, NEW l, NEW n, NEW pop, NEW y, IsState(s), IsState(w), w.realmId = s.realmId, HasStack(w, fiber, a, l, pop), n = Len(l), n # 0,
         IsNamed(symbol), IsNamed(contAll), IsTrue(l[n]), Reads(w, l[n], contAll, Undefined), Reads(w, l[n], symbol, y), IsTrue(y)
  PROVE  Finds(M, s, w.objs, fiber, contAll, symbol, Popped(w, a, n).objs, l[n])
  <1> DEFINE t == Popped(w, a, n)
             op == l[n]
  <1>1. IsState(t) /\ IsList(w, a, l) BY PoppedLater DEF HasStack
  <1>2. Reads(t, op, contAll, Undefined) /\ Reads(t, op, symbol, y) BY <1>1, PoppedReads
  <1>3. Takes(M, s, w.objs, fiber, t.objs, op) BY StackTakes
  <1>4. Sees(M, s, t.objs, op, contAll, Undefined) /\ Sees(M, s, t.objs, op, symbol, y) BY <1>1, <1>2, SeesSame
  <1>7. IsTrue(op) OBVIOUS
  <1> HIDE DEF t, op
  <1>5. IsFalse(Undefined) BY DEF IsFalse, ToBooleanValue, Undefined
  <1>6. Asks(M, s, t.objs, op, fiber, contAll, t.objs, Undefined) BY <1>4 DEF Asks
  <1>8. Finds(M, s, w.objs, fiber, contAll, symbol, t.objs, op) BY <1>3, <1>4, <1>5, <1>6, <1>7 DEF Finds
  <1> QED BY <1>8 DEF t, op

\* getCont, as those who call it use it.
IsGetCont(M, s, f, env, contAll) ==
  IsFunction(s, f, GetCont.UniqueFormalParameters, GetCont.FunctionBody, env) /\ Var(M, s, env, Name_contAll, contAll) /\ Var(M, s, env, Name_undefined, Undefined) /\ IsPropertyKey(contAll)
\* No interruption waits.
NoneWaits(w, fiber) == HasField(w, fiber, Name__deferredInterrupt) /\ IsFalse(Field(w, fiber, Name__deferredInterrupt))
THEOREM GetContActs ==
  ASSUME NEW M, NEW s, NEW f, NEW env, NEW fiber, NEW symbol, NEW contAll, NEW w, NEW g, NEW v, IsState(s), Within(M, s), IsGetCont(M, s, f, env, contAll), IsValue(symbol), IsPropertyKey(symbol),
         IsState(w), NoneWaits(w, fiber), IsValue(v), Finds(M, s, w.objs, fiber, contAll, symbol, g, v)
  PROVE  Acts(M, s, w.objs, f, fiber, <<symbol>>, g, v)
  <1> DEFINE H == [i \in Nat |-> w.objs]
  <1>1. ASSUME NEW t, At(M, s, w.objs, t) PROVE \E u : Calls(t, f, fiber, <<symbol>>, Ok(u, v)) /\ Later(M, t, u) /\ u.objs = g
    <2>1. IsState(t) /\ t.objs = w.objs BY <1>1 DEF At
    <2>2. Within(M, t) /\ IsGetCont(M, t, f, env, contAll) BY <1>1, Deeper DEF IsGetCont
    <2>3. NoneWaits(t, fiber) BY <2>1, SameObjects DEF NoneWaits
    <2>4. Finds(M, t, w.objs, fiber, contAll, symbol, g, v) BY <1>1, FindsDeeper
    <2>5. H[0] = t.objs /\ (\A i \in 0..(0 - 1) : FALSE) /\ 0 \in Nat /\ H[0] = w.objs BY <2>1
    <2> HIDE DEF H
    <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>5, GetContSearches DEF IsGetCont, NoneWaits
  <1> QED BY <1>1 DEF Acts
====
