---- MODULE Leaves ----
\* The ways code can leave a statement: it goes on after it, goes on with the loop, returns or throws.
EXTENDS Lets

GoOn == [by |-> "normal", v |-> Undefined]
Again == [by |-> "continue", v |-> Undefined]
Returning(x) == [by |-> "return", v |-> x]
Throwing(e) == [by |-> "throw", v |-> e]
\* r is what the spec has for leaving with the state t in the way o.
Comes(r, t, o) ==
  \/ o = GoOn /\ \E v : r = Ok(t, v)
  \/ o = Again /\ \E v : r = Abrupt(t, Completion("continue", v, Empty))
  \/ \E x : o = Returning(x) /\ IsValue(x) /\ r = Returned(t, x)
  \/ \E e : o = Throwing(e) /\ IsValue(e) /\ \E g : r = Abrupt(t, Completion("throw", e, g))
Leaves(s, ctx, n, t, o) == Finishes_EvaluateStatement(s, ctx, n) /\ Comes(EvaluateStatement(s, ctx, n), t, o)
\* The same for a list of statements, and for the block of a try.
AllLeave(s, ctx, l, t, o) == \A last : Finishes_StatementListFrom(s, ctx, l, last) /\ Comes(StatementListFrom(s, ctx, l, last), t, o)
BlockLeaves(s, ctx, n, t, o) == Finishes_EvaluateBlock(s, ctx, n.StatementList) /\ Comes(EvaluateBlock(s, ctx, n.StatementList), t, o)

LEMMA AbruptIs == \A t, a, v, g : LET r == Abrupt(t, Completion(a, v, g)) IN r.s = t /\ r.c.type = a /\ r.c.value = v /\ r.c.target = g /\ r = Abrupt(r.s, r.c) BY DEF Abrupt, Completion
LEMMA OkAbrupt == \A t, v : Ok(t, v) = Abrupt(t, Completion("normal", v, Empty)) BY DEF Ok, Abrupt, NormalCompletion
LEMMA WaysDiffer == \A x, e : GoOn # Again /\ GoOn # Returning(x) /\ GoOn # Throwing(e) /\ Again # Returning(x) /\ Again # Throwing(e) /\ Returning(x) # Throwing(e)
  BY DEF GoOn, Again, Returning, Throwing
LEMMA ComesIs == \A r, t, o : Comes(r, t, o) => r.s = t /\ r.c.type = o.by /\ ~IsSuspended(r) /\ (Normal(r) <=> o = GoOn) /\ (IsAbrupt(r) <=> o # GoOn) /\ r = Abrupt(r.s, r.c) /\ (o.by = "throw" <=> \E e : o = Throwing(e))
  <1> SUFFICES ASSUME NEW r, NEW t, NEW o, Comes(r, t, o) PROVE r.s = t /\ r.c.type = o.by /\ ~IsSuspended(r) /\ (Normal(r) <=> o = GoOn) /\ (IsAbrupt(r) <=> o # GoOn) /\ r = Abrupt(r.s, r.c) /\ (o.by = "throw" <=> \E e : o = Throwing(e)) OBVIOUS
  <1>1. CASE o = GoOn BY <1>1, AbruptIs, OkAbrupt, WaysDiffer DEF Comes, GoOn, Throwing, IsSuspended, Normal, IsAbrupt
  <1>2. CASE o = Again BY <1>2, AbruptIs, WaysDiffer DEF Comes, Again, Throwing, IsSuspended, Normal, IsAbrupt
  <1>3. ASSUME NEW x, o = Returning(x), r = Returned(t, x) PROVE r.s = t /\ r.c.type = "return" /\ o.by = "return" /\ r = Abrupt(r.s, r.c) BY <1>3, AbruptIs DEF Returned, Returning
  <1>4. ASSUME NEW e, NEW g, o = Throwing(e), r = Abrupt(t, Completion("throw", e, g)) PROVE r.s = t /\ r.c.type = "throw" /\ o.by = "throw" /\ r = Abrupt(r.s, r.c) BY <1>4, AbruptIs DEF Throwing
  <1>5. CASE o # GoOn /\ o # Again
    <2>1. r.s = t /\ r.c.type = o.by /\ o.by \in {"return", "throw"} /\ r = Abrupt(r.s, r.c) BY <1>3, <1>4, <1>5 DEF Comes
    <2>2. o.by = "throw" <=> \E e : o = Throwing(e) BY <1>5 DEF Comes, Returning, Throwing
    <2> QED BY <1>5, <2>1, <2>2 DEF IsSuspended, Normal, IsAbrupt
  <1> QED BY <1>1, <1>2, <1>5
\* What a statement gives to the one around it can be filled in, which changes nothing of this.
LEMMA ComesFilled == \A r, t, o, w : Comes(r, t, o) => Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o) /\ Comes(UpdateEmptyThen(w, r), t, o)
  <1> SUFFICES ASSUME NEW r, NEW t, NEW o, NEW w, Comes(r, t, o) PROVE Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o) /\ Comes(UpdateEmptyThen(w, r), t, o) OBVIOUS
  <1>1. UpdateEmptyThen(w, r) = Abrupt(r.s, UpdateEmpty(r.c, w)) BY ComesIs DEF UpdateEmptyThen
  <1>2. ASSUME NEW a, NEW v, NEW g, r = Abrupt(t, Completion(a, v, g)) PROVE \E q : Abrupt(r.s, UpdateEmpty(r.c, w)) = Abrupt(t, Completion(a, q, g)) /\ (v # Empty => q = v)
    <2>1. r.s = t /\ r.c = [type |-> a, value |-> v, target |-> g] BY <1>2 DEF Abrupt, Completion
    <2>2. UpdateEmpty(r.c, w) = Completion(a, IF v # Empty THEN v ELSE w, g) BY <2>1 DEF UpdateEmpty, Completion
    <2> QED BY <2>1, <2>2
  <1>3. ASSUME NEW v, o = GoOn, r = Ok(t, v) PROVE Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o)
    <2>1. r = Abrupt(t, Completion("normal", v, Empty)) BY <1>3, OkAbrupt
    <2>2. PICK q : Abrupt(r.s, UpdateEmpty(r.c, w)) = Abrupt(t, Completion("normal", q, Empty)) BY <1>2, <2>1
    <2>3. Abrupt(r.s, UpdateEmpty(r.c, w)) = Ok(t, q) BY <2>2, OkAbrupt
    <2> QED BY <1>3, <2>3 DEF Comes
  <1>4. ASSUME NEW v, o = Again, r = Abrupt(t, Completion("continue", v, Empty)) PROVE Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o)
    <2>1. PICK q : Abrupt(r.s, UpdateEmpty(r.c, w)) = Abrupt(t, Completion("continue", q, Empty)) BY <1>2, <1>4
    <2> QED BY <1>4, <2>1 DEF Comes
  <1>5. ASSUME NEW x, o = Returning(x), IsValue(x), r = Returned(t, x) PROVE Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o)
    <2>1. x # Empty BY <1>5, Differ
    <2> QED BY <1>2, <1>5, <2>1 DEF Comes, Returned
  <1>6. ASSUME NEW e, NEW g, o = Throwing(e), IsValue(e), r = Abrupt(t, Completion("throw", e, g)) PROVE Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o)
    <2>1. e # Empty BY <1>6, Differ
    <2> QED BY <1>2, <1>6, <2>1 DEF Comes
  <1>7. Comes(Abrupt(r.s, UpdateEmpty(r.c, w)), t, o) BY <1>3, <1>4, <1>5, <1>6 DEF Comes
  <1> QED BY <1>1, <1>7

\* What the rules about going on and returning say, in these words.
LEMMA GoesLeaves == \A s, ctx, n, t : Goes(s, ctx, n, t) <=> Leaves(s, ctx, n, t, GoOn) BY WaysDiffer DEF Goes, Leaves, Comes
LEMMA EndsLeaves == \A s, ctx, n, t, x : Ends(s, ctx, n, t, x) => Leaves(s, ctx, n, t, Returning(x)) BY DEF Ends, Leaves, Comes
LEMMA LeavesEnds == \A s, ctx, n, t, x : Leaves(s, ctx, n, t, Returning(x)) => Ends(s, ctx, n, t, x)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW x, Leaves(s, ctx, n, t, Returning(x)) PROVE Ends(s, ctx, n, t, x) OBVIOUS
  <1>1. PICK y : Returning(x) = Returning(y) /\ IsValue(y) /\ EvaluateStatement(s, ctx, n) = Returned(t, y) BY WaysDiffer DEF Leaves, Comes
  <1>2. x = y BY <1>1 DEF Returning
  <1> QED BY <1>1, <1>2 DEF Leaves, Ends
LEMMA AgainContinues == \A s, ctx, n, t : Leaves(s, ctx, n, t, Again) => Continues(s, ctx, n, t) BY WaysDiffer DEF Leaves, Comes, Continues
THEOREM ContinueLeaves == \A s, ctx, n : n.type = "ContinueStatement" /\ n.LabelIdentifier = None => Leaves(s, ctx, n, s, Again)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, n.type = "ContinueStatement", n.LabelIdentifier = None PROVE Leaves(s, ctx, n, s, Again) OBVIOUS
  <1>1. Finishes_EvaluateStatement(s, ctx, n) BY EvaluateStatement_Finishes DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes
  <1>2. EvaluateStatement(s, ctx, n) = Abrupt(s, Completion("continue", Empty, Empty)) BY <1>1, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Has
  <1> QED BY <1>1, <1>2 DEF Leaves, Comes
THEOREM IfTrueLeaves == \A s, ctx, n, t, v, u, o : n.type = "IfStatement" /\ Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = TRUE /\ Leaves(t, ctx, n.Statement_a, u, o) => Leaves(s, ctx, n, u, o)
  BY IfIs, GivesRun, Outcomes, OkIs, ComesFilled DEF Leaves
THEOREM IfFalseLeaves == \A s, ctx, n, t, v, u, o : n.type = "IfStatement" /\ Gives(s, ctx, n.Expression, t, v) /\ ToBooleanValue(v) = FALSE /\ n.Statement_b # None /\ Leaves(t, ctx, n.Statement_b, u, o) => Leaves(s, ctx, n, u, o)
  BY IfIs, GivesRun, Outcomes, OkIs, ComesFilled DEF Leaves
THEOREM NoneLeave == \A s, ctx : AllLeave(s, ctx, <<>>, s, GoOn) BY StatementListFrom_Finishes, StatementListFrom_Is DEF AllLeave, Comes
THEOREM FirstLeaves == \A s, ctx, l, t, o : l # <<>> /\ o # GoOn /\ Leaves(s, ctx, Head(l), t, o) => AllLeave(s, ctx, l, t, o)
  BY ListIs, ComesIs, ComesFilled DEF AllLeave, Leaves
THEOREM RestLeave == \A s, ctx, l, t, u, o : l # <<>> /\ Leaves(s, ctx, Head(l), t, GoOn) /\ AllLeave(t, ctx, Tail(l), u, o) => AllLeave(s, ctx, l, u, o)
  BY ListIs, ComesIs DEF AllLeave, Leaves
THEOREM InLeaves == \A b, c, l, s, ctx, n, t, o : RunsIn(b, c, l, s, ctx, n) /\ n.StatementList = l /\ AllLeave(b, c, l, t, o) => Leaves(s, ctx, n, t, o) /\ BlockLeaves(s, ctx, n, t, o)
  BY DEF RunsIn, AllLeave, Leaves, BlockLeaves
\* try. What is thrown in its block goes to catch, and finally runs however they leave.
LEMMA ComesMoved == \A r, t, o, u, w : Comes(r, t, o) => Comes(Abrupt(u, UpdateEmpty(r.c, w)), u, o)
  <1> SUFFICES ASSUME NEW r, NEW t, NEW o, NEW u, NEW w, Comes(r, t, o) PROVE Comes(Abrupt(u, UpdateEmpty(r.c, w)), u, o) OBVIOUS
  <1> DEFINE q == Abrupt(u, r.c)
  <1>1. q.s = u /\ q.c = r.c BY DEF Abrupt
  <1>2. Comes(q, u, o)
    <2>1. \A v : r = Ok(t, v) => q = Ok(u, v) BY DEF Ok, Abrupt
    <2>2. \A c : r = Abrupt(t, c) => q = Abrupt(u, c) BY DEF Abrupt
    <2>3. \A x : r = Returned(t, x) => q = Returned(u, x) BY <2>2 DEF Returned
    <2> HIDE DEF q
    <2>4. CASE o = GoOn
      <3>1. PICK v : r = Ok(t, v) BY <2>4, WaysDiffer DEF Comes
      <3> QED BY <2>1, <2>4, <3>1 DEF Comes
    <2>5. CASE o = Again
      <3>1. PICK v : r = Abrupt(t, Completion("continue", v, Empty)) BY <2>5, WaysDiffer DEF Comes
      <3> QED BY <2>2, <2>5, <3>1 DEF Comes
    <2>6. ASSUME NEW x, o = Returning(x), IsValue(x), r = Returned(t, x) PROVE Comes(q, u, o) BY <2>3, <2>6 DEF Comes
    <2>7. ASSUME NEW e, NEW g, o = Throwing(e), IsValue(e), r = Abrupt(t, Completion("throw", e, g)) PROVE Comes(q, u, o)
      <3>1. q = Abrupt(u, Completion("throw", e, g)) BY <2>2, <2>7
      <3> QED BY <2>7, <3>1 DEF Comes
    <2> QED BY <2>4, <2>5, <2>6, <2>7 DEF Comes
  <1> HIDE DEF q
  <1> QED BY <1>1, <1>2, ComesFilled
Caught(s, ctx, n, e, t, o) == Finishes_CatchClauseEvaluation(s, ctx, n, e) /\ Comes(CatchClauseEvaluation(s, ctx, n, e), t, o)
LEMMA TryIs == ASSUME NEW s, NEW ctx, NEW n, NEW r, NEW q, n.type = "TryStatement", Finishes_EvaluateBlock(s, ctx, n.Block.StatementList), EvaluateBlock(s, ctx, n.Block.StatementList) = r,
                      Finishes_TryBlockThen(ctx, n, r), TryBlockThen(ctx, n, r) = q
               PROVE  Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = q
  <1>1. Finishes_EvaluateStatement(s, ctx, n) BY EvaluateStatement_Finishes DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_EvaluateBlock, Inner_Finishes_EvaluateBlock, Inner_Finishes_TryBlockThen
  <1> QED BY <1>1, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_EvaluateBlock, Inner_TryBlockThen
THEOREM TryFinally == \A s, ctx, n, t, o, u : n.type = "TryStatement" /\ n.Catch = None /\ n.Finally # None /\ BlockLeaves(s, ctx, n.Block, t, o) /\ IsState(t) /\ BlockLeaves(t, ctx, n.Finally, u, GoOn) => Leaves(s, ctx, n, u, o)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, NEW u, n.type = "TryStatement", n.Catch = None, n.Finally # None, BlockLeaves(s, ctx, n.Block, t, o), IsState(t), BlockLeaves(t, ctx, n.Finally, u, GoOn),
                      NEW r, r = EvaluateBlock(s, ctx, n.Block.StatementList), NEW f, f = EvaluateBlock(t, ctx, n.Finally.StatementList) PROVE Leaves(s, ctx, n, u, o) OBVIOUS
  <1>1. Comes(r, t, o) /\ r.s = t /\ ~IsSuspended(r) /\ Comes(f, u, GoOn) /\ f.s = u /\ ~IsSuspended(f) /\ ~IsAbrupt(f) BY ComesIs DEF BlockLeaves
  <1>2. ~IsExiting(t) BY DEF IsState, IsExiting
  <1>3. PICK q : q = Abrupt(u, UpdateEmpty(r.c, Undefined)) OBVIOUS
  <1>4. TryFinallyThen(r.c, f) = q BY <1>1, <1>3 DEF TryFinallyThen
  <1>5. Finishes_TryCatchThen(ctx, n, r) BY <1>1, <1>2, <1>4, TryCatchThen_Finishes DEF BlockLeaves, Has, Inner_EvaluateBlock, Inner_Finishes_EvaluateBlock
  <1>6. TryCatchThen(ctx, n, r) = q BY <1>1, <1>2, <1>4, <1>5, TryCatchThen_Is DEF Has, Inner_EvaluateBlock
  <1>7. Finishes_TryBlockThen(ctx, n, r) BY <1>1, <1>5, TryBlockThen_Finishes DEF Has, Inner_Finishes_TryCatchThen
  <1>8. TryBlockThen(ctx, n, r) = q BY <1>1, <1>6, <1>7, TryBlockThen_Is DEF Has, Inner_TryCatchThen
  <1>9. Comes(q, u, o) BY <1>1, <1>3, ComesMoved
  <1> QED BY <1>7, <1>8, <1>9, TryIs DEF BlockLeaves, Leaves
THEOREM TryPasses == \A s, ctx, n, t, o : n.type = "TryStatement" /\ n.Finally = None /\ BlockLeaves(s, ctx, n.Block, t, o) /\ o.by # "throw" => Leaves(s, ctx, n, t, o)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, n.type = "TryStatement", n.Finally = None, BlockLeaves(s, ctx, n.Block, t, o), o.by # "throw", NEW r, r = EvaluateBlock(s, ctx, n.Block.StatementList) PROVE Leaves(s, ctx, n, t, o) OBVIOUS
  <1>1. Comes(r, t, o) /\ r.c.type # "throw" /\ ~IsSuspended(r) BY ComesIs DEF BlockLeaves
  <1>2. PICK q : q = UpdateEmptyThen(Undefined, r) OBVIOUS
  <1>3. Finishes_TryCatchThen(ctx, n, r) BY <1>1, TryCatchThen_Finishes DEF Has
  <1>4. TryCatchThen(ctx, n, r) = q BY <1>1, <1>2, <1>3, TryCatchThen_Is DEF Has
  <1>5. Finishes_TryBlockThen(ctx, n, r) BY <1>1, <1>3, TryBlockThen_Finishes DEF Inner_Finishes_TryCatchThen
  <1>6. TryBlockThen(ctx, n, r) = q BY <1>1, <1>4, <1>5, TryBlockThen_Is DEF Inner_TryCatchThen
  <1>7. Comes(q, t, o) BY <1>1, <1>2, ComesFilled
  <1> QED BY <1>5, <1>6, <1>7, TryIs DEF BlockLeaves, Leaves
THEOREM TryCatches == \A s, ctx, n, t, e, u, o : n.type = "TryStatement" /\ n.Catch # None /\ n.Finally = None /\ BlockLeaves(s, ctx, n.Block, t, Throwing(e)) /\ IsState(t) /\ Caught(t, ctx, n.Catch, e, u, o) => Leaves(s, ctx, n, u, o)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW e, NEW u, NEW o, n.type = "TryStatement", n.Catch # None, n.Finally = None, BlockLeaves(s, ctx, n.Block, t, Throwing(e)), IsState(t), Caught(t, ctx, n.Catch, e, u, o),
                      NEW r, r = EvaluateBlock(s, ctx, n.Block.StatementList), NEW f, f = CatchClauseEvaluation(t, ctx, n.Catch, e) PROVE Leaves(s, ctx, n, u, o) OBVIOUS
  <1>1. Comes(r, t, Throwing(e)) /\ r.s = t /\ ~IsSuspended(r) /\ r.c.type = "throw" BY ComesIs DEF BlockLeaves, Throwing
  <1>2. r.c.value = e
    <2>1. PICK y, g : Throwing(e) = Throwing(y) /\ r = Abrupt(t, Completion("throw", y, g)) BY <1>1, WaysDiffer DEF Comes
    <2>2. y = e BY <2>1 DEF Throwing
    <2> QED BY <2>1, <2>2, AbruptIs
  <1>3. ~IsExiting(t) BY DEF IsState, IsExiting
  <1>4. Comes(f, u, o) /\ ~IsSuspended(f) /\ Finishes_CatchClauseEvaluation(t, ctx, n.Catch, e) BY ComesIs DEF Caught
  <1>5. PICK q : q = UpdateEmptyThen(Undefined, f) OBVIOUS
  <1>6. Finishes_TryCatchThen(ctx, n, f) BY <1>4, TryCatchThen_Finishes DEF Has
  <1>7. TryCatchThen(ctx, n, f) = q BY <1>4, <1>5, <1>6, TryCatchThen_Is DEF Has
  <1>8. Finishes_TryBlockThen(ctx, n, r) BY <1>1, <1>2, <1>3, <1>4, <1>6, TryBlockThen_Finishes DEF Has, Inner_CatchClauseEvaluation, Inner_Finishes_CatchClauseEvaluation, Inner_Finishes_TryCatchThen
  <1>9. TryBlockThen(ctx, n, r) = q BY <1>1, <1>2, <1>3, <1>7, <1>8, TryBlockThen_Is DEF Has, Inner_CatchClauseEvaluation, Inner_TryCatchThen
  <1>10. Comes(q, u, o) BY <1>4, <1>5, ComesFilled
  <1> QED BY <1>8, <1>9, <1>10, TryIs DEF BlockLeaves, Leaves
\* catch (x) { ... }: the block runs with what was thrown as x.
InCatch(M, s, h, t, ctx, n, x, v, q, c) ==
  /\ At(M, s, h, q) /\ IsContext(c) /\ c.fn = ctx.fn /\ OfCode(M, s, c.lex) /\ Shows(M, t, ctx.lex, q, c.lex, {x}) /\ Var(M, q, c.lex, x, v) /\ (\A d : Shows(M, t, d, q, d, {x}))
  /\ \A u, o : BlockLeaves(q, c, n.Block, u, o) => Caught(t, ctx, n, v, u, o)
THEOREM CatchAt ==
  ASSUME NEW M, NEW s, NEW h, NEW t, NEW ctx, NEW n, NEW p, NEW x, NEW v, IsState(s), Within(M, s), At(M, s, h, t), IsContext(ctx), n.CatchParameter = p, p # None, p.type = "BindingIdentifier", p.name = x, IsValue(v)
  PROVE  \E q, c : InCatch(M, s, h, t, ctx, n, x, v, q, c)
  <1> DEFINE a == NewCatchEnvironment(t, ctx.lex)
             e == t.envs.size + 1
             c == InBlock(ctx, e)
             b == AddName(a.s, e, x, FALSE)
             r == [E(b, e) EXCEPT !.b[x].value = v, !.b[x].init = TRUE]
             q == SetE(b, e, r)
  <1>1. IsState(t) /\ t.objs = h /\ Inside(M, s, t) BY DEF At
  <1>2. a = AllocEnv(t, [kind |-> "catch", outer |-> ctx.lex, b |-> <<>>]) BY DEF NewCatchEnvironment
  <1>3. PICK z : z = a.s OBVIOUS
  <1>4. a.e = e /\ IsState(z) /\ z.envs.size = e /\ z = [t EXCEPT !.envs = z.envs] /\ E(z, e) = [kind |-> "catch", outer |-> ctx.lex, b |-> <<>>] /\ \A i \in 1..t.envs.size : E(z, i) = E(t, i) BY <1>1, <1>2, <1>3, AddsEnv
  <1>5. ASSUME IsEnv(z, e), DOMAIN E(z, e).b = {} PROVE Enters(z, b, e, {}, {x}) /\ BlockBindNames(z, e, <<x>>, FALSE) = b /\ Finishes_BlockBindNames(z, e, <<x>>, FALSE)
    <2>1. b = AddName(z, e, x, FALSE) BY <1>3
    <2>2. Enters(z, b, e, {}, {x}) BY <1>4, <1>5, <2>1, AddNameIs DEF Enters
    <2> QED BY <1>4, <1>5, <2>1, <2>2, BindsName
  <1>6. Opens(t, ctx, {}, {x}, b, c)
    <2>1. "catch" \in {"declarative", "catch"} OBVIOUS
    <2> HIDE DEF b
    <2> QED BY <1>1, <1>4, <1>5, <2>1, EntersOpens
  <1>7. IsEnv(z, e) /\ DOMAIN E(z, e).b = {}
    <2>1. t.envs.size \in Nat BY <1>1, Sizes
    <2> QED BY <1>4, <2>1 DEF IsEnv, IsLocal, IsDeclarativeKind
  <1>8. BoundNames(p) = <<x>>
    <2>1. Finishes_BoundNames(p) BY BoundNames_Finishes DEF FunctionDeclarationTypes
    <2> QED BY <2>1, BoundNames_Is
  <1>9. c.lex = e /\ c.fn = ctx.fn /\ IsContext(c) /\ c = WithLex(ctx, e) BY InBlockIs DEF InBlock, WithLex
  <1>10. Later({}, t, b) /\ IsState(b) /\ IsEnv(b, e) /\ b.objs = h /\ E(b, e).outer = ctx.lex /\ DOMAIN E(b, e).b = {x} /\ Waits(b, e, x, FALSE) /\ (\A w : This(t, ctx.lex, w) => This(b, e, w))
         /\ (\A N, y, w : y # x /\ Var(N, t, ctx.lex, y, w) => Var(N, b, e, y, w)) BY <1>1, <1>6, <1>9 DEF Opens, Later
  <1> HIDE DEF b, c, a
  <1>11. E(b, e).b[x] = PendingOf(FALSE) /\ x \in DOMAIN E(b, e).b /\ IsBinding(E(b, e).b[x]) BY <1>10, PendingIs DEF Waits
  <1>12. Finishes_InitializeBinding(b, e, x, v) BY <1>10, InitializeBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
  <1>13. InitializeBinding(b, e, x, v) = Ok(q, Empty) BY <1>10, <1>12, InitializeBinding_Is DEF IsEnv, IsLocal
  <1>14. Only(b, q, e) /\ E(q, e) = r BY <1>10, SetsEnv DEF IsEnv, IsLocal
  <1>15. r = [E(b, e) EXCEPT !.b[x] = [E(b, e).b[x] EXCEPT !.value = v, !.init = TRUE]] BY <1>10, <1>11 DEF PendingOf, IsEnv
  <1>16. DOMAIN r = DOMAIN E(b, e) /\ r.kind = E(b, e).kind /\ r = [y \in DOMAIN r |-> r[y]] BY <1>10 DEF IsEnv
  <1> HIDE DEF r, q
  <1>17. IsEnv(q, e) BY <1>10, <1>14, <1>16 DEF IsEnv, IsLocal, Only
  <1>18. Binds(b, q, e, x, v) BY <1>10, <1>11, <1>14, <1>15, <1>17 DEF Binds
  <1>19. OfCode(M, s, e) /\ e \notin 1..s.envs.size
    <2>1. s.envs.size \in Nat /\ t.envs.size \in Nat /\ s.envs.size < t.envs.size BY <1>1, Sizes DEF Inside
    <2>2. e \notin 1..s.envs.size BY <2>1
    <2> QED BY <2>2 DEF OfCode, Local, Within
  <1>20. At(M, s, h, q)
    <2>1. At(M, s, h, b) BY <1>10, LaterMore, AtStays
    <2> QED BY <1>11, <1>18, <1>19, <2>1, AtBinds
  <1>21. /\ Var(M, q, e, x, v) /\ (\A d, y, w : y # x /\ Var(M, b, d, y, w) => Var(M, q, d, y, w)) /\ (\A d, w : This(b, d, w) => This(q, d, w)) BY <1>10, <1>11, <1>18, <1>19, BindsIs DEF OfCode
  <1>22. Carries(M, t, ctx.lex, q, e, {x}) BY <1>10, <1>21 DEF Carries
  <1>23. ASSUME NEW d PROVE Carries(M, t, d, q, d, {x})
    <2>1. Carries(M, t, d, b, d, {}) BY <1>1, <1>10, LaterMore, CarriesLater
    <2> QED BY <1>21, <2>1 DEF Carries
  <1>24. ASSUME NEW y, NEW d, y # x, Let(M, t, ctx.lex, y, d) PROVE Let(M, q, e, y, d)
    <2>1. Let(M, b, e, y, d)
      <3>1. Let(M, b, ctx.lex, y, d) BY <1>1, <1>10, <1>24, LaterMore, LetLater
      <3>2. Outside(b, e, y) BY <1>10, <1>24 DEF Outside, IsEnv
      <3> QED BY <1>10, <3>1, <3>2, LetInside
    <2> QED BY <1>10, <1>11, <1>18, <2>1, LetBinds
  <1>25. ASSUME NEW f, NEW y, NEW d, Let(M, t, f, y, d) PROVE Let(M, q, f, y, d)
    <2>1. Let(M, b, f, y, d) BY <1>1, <1>10, <1>25, LaterMore, LetLater
    <2> QED BY <1>10, <1>11, <1>18, <2>1, LetBinds
  <1>26. ASSUME NEW u, NEW o, BlockLeaves(q, c, n.Block, u, o) PROVE Caught(t, ctx, n, v, u, o)
    <2>1. PICK f : f = EvaluateBlock(q, c, n.Block.StatementList) OBVIOUS
    <2>2. Finishes_CatchBindThen(c, n, Ok(q, Empty)) BY <1>26, OkIs, CatchBindThen_Finishes DEF BlockLeaves, Inner_Finishes_EvaluateBlock
    <2>3. CatchBindThen(c, n, Ok(q, Empty)) = f BY <2>1, <2>2, OkIs, CatchBindThen_Is DEF Inner_EvaluateBlock
    <2>4. BlockBindNames(a.s, a.e, <<x>>, FALSE) = b /\ Finishes_BlockBindNames(a.s, a.e, <<x>>, FALSE) BY <1>3, <1>4, <1>5, <1>7
    <2>5. Finishes_CatchClauseEvaluation(t, ctx, n, v) BY <1>4, <1>8, <1>9, <1>12, <1>13, <2>2, <2>4, CatchClauseEvaluation_Finishes DEF a, Has, Inner_BlockBindNames, Inner_Finishes_BlockBindNames, Inner_InitializeBinding, Inner_Finishes_InitializeBinding, Inner_Finishes_CatchBindThen
    <2>6. CatchClauseEvaluation(t, ctx, n, v) = f BY <1>4, <1>8, <1>9, <1>13, <2>3, <2>4, <2>5, CatchClauseEvaluation_Is DEF a, Has, Inner_BlockBindNames, Inner_InitializeBinding, Inner_CatchBindThen
    <2> QED BY <1>26, <2>1, <2>5, <2>6 DEF Caught, BlockLeaves
  <1>27. SameShape(t, b) /\ SameShape(b, q) /\ SameShape(t, q) BY <1>1, <1>10, <1>18, LaterShape, BindsShape, SameShapeThen
  <1>28. ASSUME NEW y, NEW o, y # x, Reaches(t, ctx.lex, y, o) PROVE Reaches(q, e, y, o)
    <2>1. Reaches(b, ctx.lex, y, o) BY <1>27, <1>28, ReachesSame
    <2>2. Outside(b, e, y) BY <1>10, <1>28 DEF Outside, IsEnv
    <2>3. Reaches(b, e, y, o) BY <1>10, <2>1, <2>2, ReachesInside
    <2> QED BY <1>27, <2>3, ReachesSame
  <1>29. Shows(M, t, ctx.lex, q, e, {x}) BY <1>22, <1>24, <1>28 DEF Shows
  <1>30. \A d : Shows(M, t, d, q, d, {x}) BY <1>23, <1>25, <1>27, ReachesSame DEF Shows
  <1> QED BY <1>9, <1>19, <1>20, <1>21, <1>26, <1>29, <1>30 DEF InCatch
====
