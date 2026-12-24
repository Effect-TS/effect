---- MODULE Calls ----
\* What a call of a function does, in terms of its code.
EXTENDS Parameters

\* A function of the program: its code, and the environment it was made in.
IsFunction(s, f, params, body, env) ==
  /\ IsIn(s, f)
  /\ LET o == O(s, f) IN
     /\ o.class = "function" /\ o.slots.kind = "normal" /\ o.slots.thisMode = "strict" /\ o.slots.strict = TRUE /\ o.slots.classCtor = FALSE /\ o.slots.realm = s.realmId
     /\ o.slots.params = params /\ o.slots.body = body /\ o.slots.env = env
IsBody(body) ==
  /\ body.type = "FunctionBody" /\ body.mayUseArguments = FALSE /\ List(body.FunctionStatementList) = body.FunctionStatementList
  /\ VarDeclaredNames(body) = <<>> /\ VarScopedDeclarations(body) = <<>>
LEMMA NoneOfNone == \A q : /\ SelectSeq(<<>>, LAMBDA n : n \notin q) = <<>> /\ MapSeq(<<>>, LAMBDA d : d.BindingIdentifier.name) = <<>> /\ Dedupe(<<>>) = <<>>
  BY DedupeAfter_Is, DedupeAfter_Finishes DEF Dedupe, MapSeq
LEMMA NoFunctions == FunctionsToInitialize(<<>>) = <<>>
  <1>1. SelectSeq(<<>>, LAMBDA d : d.type \in FunctionDeclarationTypes) = <<>> OBVIOUS
  <1>2. Len(<<>>) = 0 OBVIOUS
  <1> QED BY <1>1, <1>2, PickLastFunctions_Is, PickLastFunctions_Finishes DEF FunctionsToInitialize
LEMMA NothingMade == \A s, e, a, c, d, x : /\ Finishes_CreateVarBindings(s, e, <<>>, a, c, d) /\ CreateVarBindings(s, e, <<>>, a, c, d) = s
                                               /\ Finishes_InitializeFunctions(s, x, e, <<>>) /\ InitializeFunctions(s, x, e, <<>>) = s
  BY CreateVarBindings_Is, CreateVarBindings_Finishes, InitializeFunctions_Is, InitializeFunctions_Finishes
\* What a call starts with: an environment that has the arguments.
HasArguments(t, e, params, args) ==
  /\ DOMAIN E(t, e).b = {NameOf(params[i]) : i \in 1..Len(params)}
  /\ \A i \in 1..Len(params) : E(t, e).b[NameOf(params[i])] = Filled(IF i <= Len(args) THEN args[i] ELSE Undefined)
\* What the code declares can be bound in an environment that has the parameters.
CanDeclare(params, body, e) ==
  \A t : IsState(t) /\ IsEnv(t, e) /\ DOMAIN E(t, e).b = {NameOf(params[i]) : i \in 1..Len(params)} => Finishes_CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body))
LEMMA Instantiates ==
  ASSUME NEW s, NEW f, NEW ctx, NEW params, NEW body, NEW env, NEW args, NEW e, IsState(s), IsFunction(s, f, params, body, env), AreParameters(params), IsBody(body), IsSeq(args),
         ctx = [lex |-> e, var |-> e, priv |-> ctx.priv, fn |-> f, gen |-> Null], IsEnv(s, e), DOMAIN E(s, e).b = {}, CanDeclare(params, body, e)
  PROVE  /\ Finishes_FunctionDeclarationInstantiation(s, f, ctx, args)
         /\ \E t : /\ Only(s, t, e) /\ IsEnv(t, e) /\ E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] /\ HasArguments(t, e, params, args)
                   /\ FunctionDeclarationInstantiation(s, f, ctx, args) = Ok(CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ctx)
  <1> DEFINE names == Names(params)
             set == Cardinality(Range(names)) < Len(names)
             c == CreateBindings(s, e, names, TRUE, set)
             it == ListIterator(args)
             to == IF set THEN NoEnv ELSE e
             r == IteratorBindingInitializationList(c, ctx, params, it, to)
             t == r.s
  <1>1. BodyCode(body) = body BY DEF BodyCode, IsBody
  <1>2. BoundNamesList(params) = names /\ IsSeq(names) /\ Len(names) = Len(params) /\ Distinct(names) /\ \A i \in 1..Len(params) : names[i] = NameOf(params[i]) BY ParameterNames
  <1>3. ContainsExpressionList(params) = FALSE
    <2>1. DOMAIN List(params) = 1..Len(params) \/ List(params) = <<>> BY Lengths DEF AreParameters, List
    <2>2. ASSUME NEW i \in 1..Len(params) PROVE Finishes_ContainsExpression(params[i]) /\ ContainsExpression(params[i]) = FALSE
      BY ContainsExpression_Finishes, ContainsExpression_Is DEF AreParameters, IsParameter, Has
    <2>3. Finishes_ContainsExpressionList(params) BY <2>1, <2>2, ContainsExpressionList_Finishes DEF Inner_Finishes_ContainsExpression
    <2> QED BY <2>1, <2>2, <2>3, ContainsExpressionList_Is DEF Inner_ContainsExpression
  <1>4. set \in BOOLEAN OBVIOUS
  <1>5. Len(params) \in Nat BY Lengths DEF AreParameters
  <1>6. IsEnv(c, e) /\ Made(s, c, e, names, set)
    <2>1. Len(names) \in Nat /\ \A i \in 1..Len(names) : names[i] \notin DOMAIN E(s, e).b BY <1>2, <1>5
    <2> HIDE DEF names, set
    <2> QED BY <1>2, <1>4, <2>1, MakesAll
  <1>7. IsState(c) /\ \A i \in 1..Len(params) : NameOf(params[i]) \in DOMAIN E(c, e).b /\ E(c, e).b[NameOf(params[i])] = Fresh(set) BY <1>2, <1>6 DEF Made, Only
  <1>8. IsArgs(it) /\ \A i : Given(it, i) = IF i <= Len(args) THEN args[i] ELSE Undefined BY DEF IsArgs, ListIterator, Given
  <1>9. ctx.lex = e /\ [ctx EXCEPT !.lex = e] = ctx /\ [ctx EXCEPT !.lex = e, !.var = e] = ctx OBVIOUS
  <1> HIDE DEF set, c, it, to
  <1>10. Finishes_IteratorBindingInitializationList(c, ctx, params, it, to) /\ r.c = NormalCompletion(Empty) /\ Gave(c, r.s, e, params, it)
    BY <1>4, <1>5, <1>6, <1>7, <1>8, <1>9, GivesAll DEF to
  <1> HIDE DEF r
  <1>11. Only(s, t, e) /\ IsEnv(t, e) /\ E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] BY <1>6, <1>10, OnlyThen DEF Made, Gave, IsEnv, IsLocal, Only
  <1>12. HasArguments(t, e, params, args)
    <2>1. {names[i] : i \in 1..Len(names)} = {NameOf(params[i]) : i \in 1..Len(params)} BY <1>2
    <2> QED BY <1>6, <1>8, <1>10, <2>1 DEF Made, Gave, HasArguments
  <1>13. ~IsAbrupt(r) BY <1>10 DEF IsAbrupt, NormalCompletion, Completion
  <1>14. LET fo == O(s, f) IN fo.slots.body = body /\ fo.slots.strict = TRUE /\ fo.slots.params = params /\ body.mayUseArguments = FALSE
                              /\ VarDeclaredNames(body) = <<>> /\ VarScopedDeclarations(body) = <<>> BY DEF IsFunction, IsBody
  <1> HIDE DEF t
  <1>17. Finishes_CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)) BY <1>11, <1>12 DEF CanDeclare, HasArguments, Only
  <1>15. Finishes_FunctionDeclarationInstantiation(s, f, ctx, args)
    <2>1. Finishes_CreateBindings(s, e, names, TRUE, set) BY <1>2, <1>4, <1>5, MakesAll DEF set
    <2>2. Finishes_CreateLexicalBindings(r.s, e, LexicallyScopedDeclarations(body)) BY <1>17 DEF t
    <2>3. \A q, a, d, g : Inner_Finishes_CreateVarBindings(q, e, <<>>, a, d, g) /\ Inner_CreateVarBindings(q, e, <<>>, a, d, g) = q
      BY NothingMade DEF Inner_CreateVarBindings, Inner_Finishes_CreateVarBindings
    <2>4. \A q, x : Inner_Finishes_InitializeFunctions(q, x, e, <<>>) BY InitializeFunctions_Finishes DEF Inner_Finishes_InitializeFunctions
    <2> QED
      BY <1>1, <1>2, <1>3, <1>9, <1>10, <1>14, <2>1, <2>2, <2>3, <2>4, NoneOfNone, NoFunctions, FunctionDeclarationInstantiation_Finishes DEF r, c, it, to, set, Inner_IteratorBindingInitializationList, Inner_Finishes_IteratorBindingInitializationList,
         Inner_CreateBindings, Inner_Finishes_CreateBindings, Inner_Finishes_CreateLexicalBindings
  <1>16. FunctionDeclarationInstantiation(s, f, ctx, args) = Ok(CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ctx)
    BY <1>1, <1>2, <1>3, <1>9, <1>13, <1>14, <1>15, NoneOfNone, NoFunctions, NothingMade, FunctionDeclarationInstantiation_Is DEF r, c, it, to, set, t, Inner_IteratorBindingInitializationList, Inner_CreateVarBindings, Inner_CreateBindings, Inner_CreateLexicalBindings, Inner_InitializeFunctions
  <1> QED BY <1>11, <1>12, <1>15, <1>16
ContextOf(e, f, priv) == [lex |-> e, var |-> e, priv |-> priv, fn |-> f, gen |-> Null]
\* The state in which the code of the function starts.
Started(s, f, this, args, params, env, t, e) ==
  /\ IsState(t) /\ e = s.envs.size + 1 /\ t.envs.size = e /\ (\A i \in 1..s.envs.size : E(t, i) = E(s, i))
  /\ t = [s EXCEPT !.envs = t.envs, !.callers = [f |-> f, args |-> args, next |-> s.callers]]
  /\ IsEnv(t, e) /\ {"this", "thisStatus"} \subseteq DOMAIN E(t, e) /\ E(t, e).kind = "function" /\ E(t, e).outer = env /\ E(t, e).thisStatus = "initialized" /\ E(t, e).this = this
  /\ HasArguments(t, e, params, args)
\* The caller goes on with what the call has changed. The environments of the call are gone,
\* unless a function made during the call can still use them.
After(s, u) ==
  LET v == IF u.envsHeld > s.envs.size THEN u ELSE [u EXCEPT !.envs = HeapTruncate(@, s.envs.size)] IN [v EXCEPT !.callers = s.callers]
\* How a call ends when its code ends with c.
CallEnds(c) == IF c.type = "return" THEN NormalCompletion(c.value) ELSE IF c.type = "normal" THEN NormalCompletion(Undefined) ELSE c
\* The call ends as its code does, from the state t.
EndsAs(s, f, this, args, t, ctx, list) ==
  LET r == StatementListFrom(t, ctx, list, Empty) IN
  Finishes_StatementListFrom(t, ctx, list, Empty) /\ IsState(r.s) /\ r.c.type \in {"return", "normal", "throw"} /\ ~IsExiting(r.s)
  /\ r.s.realmId = s.realmId /\ r.s.envs.size # s.envs.size /\ r = Abrupt(r.s, r.c) =>
    Finishes_Call(s, f, this, args) /\ Call(s, f, this, args) = [s |-> After(s, r.s), c |-> CallEnds(r.c)]
LEMMA Starts ==
  ASSUME NEW s, NEW f, NEW this, NEW args, NEW params, NEW body, NEW env, IsState(s), IsFunction(s, f, params, body, env), AreParameters(params), IsBody(body), IsSeq(args),
         IsValue(this), CanDeclare(params, body, s.envs.size + 1)
  PROVE  LET s1 == PushCaller(s, f, args)
             p == PrepareForOrdinaryCall(s1, f, Undefined)
             b == OrdinaryCallBindThis(p.s, f, p.ctx, this)
             e == s.envs.size + 1
             ctx == ContextOf(e, f, O(s, f).slots.priv) IN
         /\ p.ctx = ctx /\ ~IsAbrupt(b) /\ IsState(b.s) /\ O(b.s, f) = O(s, f)
         /\ Finishes_FunctionDeclarationInstantiation(b.s, f, ctx, args)
         /\ \E t : FunctionDeclarationInstantiation(b.s, f, ctx, args) = Ok(CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ctx) /\ Started(s, f, this, args, params, env, t, e)
  <1> DEFINE s1 == PushCaller(s, f, args)
             e == s.envs.size + 1
             ctx == ContextOf(e, f, O(s, f).slots.priv)
             record == [kind |-> "function", outer |-> env, b |-> <<>>, this |-> Undefined, thisStatus |-> "uninitialized", fn |-> f, newTarget |-> Undefined]
             a == AllocEnv(s1, record)
             p == PrepareForOrdinaryCall(s1, f, Undefined)
             b == OrdinaryCallBindThis(p.s, f, p.ctx, this)
  <1>1. IsState(s1) /\ s1.objs = s.objs /\ s1.envs = s.envs /\ s1 = [s EXCEPT !.callers = [f |-> f, args |-> args, next |-> s.callers]] BY DEF PushCaller, IsState
  <1>2. O(s1, f) = O(s, f) /\ s.envs.size \in Nat BY <1>1 DEF O, IsState, IsHeap
  <1>3. NewFunctionEnvironment(s1, f, Undefined) = a BY <1>2 DEF NewFunctionEnvironment, IsFunction
  <1>4. p.s = a.s /\ p.ctx = ContextOf(a.e, f, O(s, f).slots.priv)
    <2>1. p = [s |-> a.s, ctx |-> Context(a.e, a.e, O(s1, f).slots.priv, f)] BY <1>3 DEF PrepareForOrdinaryCall
    <2> HIDE DEF p, a, s1
    <2>2. p.s = a.s /\ p.ctx = Context(a.e, a.e, O(s1, f).slots.priv, f) BY <2>1
    <2>3. Context(a.e, a.e, O(s1, f).slots.priv, f) = ContextOf(a.e, f, O(s, f).slots.priv) BY <1>2 DEF Context, ContextOf
    <2> QED BY <2>2, <2>3
  <1>5. a.e = e /\ IsState(a.s) /\ a.s.envs.size = e /\ a.s = [s1 EXCEPT !.envs = a.s.envs] /\ E(a.s, e) = record /\ \A i \in 1..s.envs.size : E(a.s, i) = E(s1, i)
    BY <1>1, AddsEnv
  <1> HIDE DEF a, s1, p
  <1>6. a.s.objs = s.objs /\ O(a.s, f) = O(s, f) BY <1>1, <1>5 DEF IsState, O
  <1>7. b = Ok(SetE(a.s, e, [record EXCEPT !.this = this, !.thisStatus = "initialized"]), this)
    BY <1>4, <1>5, <1>6 DEF OrdinaryCallBindThis, BindThisValue, IsFunction, ContextOf
  <1>8. e \in 1..a.s.envs.size BY <1>2, <1>5
  <1>9. Only(a.s, b.s, e) /\ E(b.s, e) = [record EXCEPT !.this = this, !.thisStatus = "initialized"] /\ ~IsAbrupt(b) BY <1>5, <1>7, <1>8, SetsEnv, OkIs
  <1> HIDE DEF b
  <1>10. IsState(b.s) /\ b.s.objs = s.objs /\ b.s.realmId = s.realmId /\ b.s.envs.size = e BY <1>1, <1>5, <1>6, <1>9 DEF Only, IsState
  <1>11. IsFunction(b.s, f, params, body, env) /\ O(b.s, f) = O(s, f) BY <1>10 DEF IsFunction, O, IsIn
  <1>12. IsEnv(b.s, e) /\ DOMAIN E(b.s, e).b = {} BY <1>2, <1>9, <1>10 DEF IsEnv, IsLocal, IsDeclarativeKind
  <1>13. ctx = [lex |-> e, var |-> e, priv |-> ctx.priv, fn |-> f, gen |-> Null] BY DEF ContextOf
  <1> HIDE DEF ctx
  <1>14. /\ Finishes_FunctionDeclarationInstantiation(b.s, f, ctx, args)
         /\ \E t : /\ Only(b.s, t, e) /\ IsEnv(t, e) /\ E(t, e) = [E(b.s, e) EXCEPT !.b = E(t, e).b] /\ HasArguments(t, e, params, args)
                   /\ FunctionDeclarationInstantiation(b.s, f, ctx, args) = Ok(CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ctx)
    BY <1>10, <1>11, <1>12, <1>13, Instantiates
  <1>15. PICK t : /\ Only(b.s, t, e) /\ IsEnv(t, e) /\ E(t, e) = [E(b.s, e) EXCEPT !.b = E(t, e).b] /\ HasArguments(t, e, params, args)
                  /\ FunctionDeclarationInstantiation(b.s, f, ctx, args) = Ok(CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ctx) BY <1>14

  <1>17. t = [s EXCEPT !.envs = t.envs, !.callers = [f |-> f, args |-> args, next |-> s.callers]] BY <1>1, <1>5, <1>9, <1>15 DEF Only, IsState
  <1>18. ASSUME NEW i \in 1..s.envs.size PROVE E(t, i) = E(s, i)
    <2>1. i # e /\ i \in 1..a.s.envs.size /\ i \in 1..b.s.envs.size BY <1>2, <1>5, <1>10
    <2>2. E(s1, i) = E(s, i) BY <1>1 DEF E
    <2> QED BY <1>5, <1>9, <1>15, <2>1, <2>2 DEF Only
  <1>19. Started(s, f, this, args, params, env, t, e) BY <1>9, <1>10, <1>15, <1>17, <1>18 DEF Started, Only
  <1> QED BY <1>4, <1>5, <1>9, <1>10, <1>11, <1>14, <1>15, <1>19 DEF b, p, s1, ctx
THEOREM CallIs ==
  ASSUME NEW s, NEW f, NEW this, NEW args, NEW params, NEW body, NEW env, IsState(s), ~IsExiting(s), IsFunction(s, f, params, body, env), AreParameters(params), IsBody(body), IsSeq(args),
         IsValue(this), HasUsing(body.FunctionStatementList) = FALSE, CanDeclare(params, body, s.envs.size + 1)
  PROVE  LET e == s.envs.size + 1 IN
         \E t : /\ Started(s, f, this, args, params, env, t, e)
                /\ EndsAs(s, f, this, args, CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ContextOf(e, f, O(s, f).slots.priv), body.FunctionStatementList)
  <1> DEFINE s1 == PushCaller(s, f, args)
             p == PrepareForOrdinaryCall(s1, f, Undefined)
             b == OrdinaryCallBindThis(p.s, f, p.ctx, this)
             e == s.envs.size + 1
             ctx == ContextOf(e, f, O(s, f).slots.priv)
             list == body.FunctionStatementList
  <1>0. List(list) = list BY DEF IsBody
  <1>20. PICK t0 : FunctionDeclarationInstantiation(b.s, f, ctx, args) = Ok(CreateLexicalBindings(t0, e, LexicallyScopedDeclarations(body)), ctx) /\ Started(s, f, this, args, params, env, t0, e)
    <2>1. \E t : FunctionDeclarationInstantiation(b.s, f, ctx, args) = Ok(CreateLexicalBindings(t, e, LexicallyScopedDeclarations(body)), ctx) /\ Started(s, f, this, args, params, env, t, e) BY Starts
    <2> QED BY <2>1
  <1>1. PICK t : t = CreateLexicalBindings(t0, e, LexicallyScopedDeclarations(body)) /\ FunctionDeclarationInstantiation(b.s, f, ctx, args) = Ok(t, ctx) BY <1>20
  <1>2. p.ctx = ctx /\ ~IsAbrupt(b) /\ O(b.s, f) = O(s, f) /\ Finishes_FunctionDeclarationInstantiation(b.s, f, ctx, args) BY Starts
  <1> DEFINE r == StatementListFrom(t, ctx, list, Empty)
  <1> SUFFICES ASSUME Finishes_StatementListFrom(t, ctx, list, Empty), IsState(r.s), r.c.type \in {"return", "normal", "throw"}, ~IsExiting(r.s), r.s.realmId = s.realmId, r.s.envs.size # s.envs.size, r = Abrupt(r.s, r.c)
               PROVE  Finishes_Call(s, f, this, args) /\ Call(s, f, this, args) = [s |-> After(s, r.s), c |-> CallEnds(r.c)] BY <1>1, <1>20 DEF EndsAs
  <1>3. O(s1, f) = O(s, f) /\ s1.envs = s.envs /\ s1.realmId = s.realmId BY DEF PushCaller, IsState, O
  <1> HIDE DEF b, p, r, ctx, s1
  <1>4. Finishes_EvaluateDisposing(t, ctx, body.FunctionStatementList) /\ EvaluateDisposing(t, ctx, body.FunctionStatementList) = r
    <2>1. Finishes_EvaluateStatementList(t, ctx, body.FunctionStatementList) BY <1>0, EvaluateStatementList_Finishes DEF Inner_Finishes_StatementListFrom
    <2>2. EvaluateStatementList(t, ctx, body.FunctionStatementList) = r BY <1>0, <2>1, EvaluateStatementList_Is DEF Inner_StatementListFrom, r
    <2>3. Finishes_EvaluateDisposing(t, ctx, body.FunctionStatementList) BY <2>1, EvaluateDisposing_Finishes DEF Inner_Finishes_EvaluateStatementList
    <2> QED BY <2>2, <2>3, EvaluateDisposing_Is DEF Inner_EvaluateStatementList
  <1>5. Finishes_OrdinaryCallEvaluateBody(b.s, f, ctx, args)
    BY <1>1, <1>2, <1>4, OkIs, OrdinaryCallEvaluateBody_Finishes DEF IsFunction, IsBody, Inner_FunctionDeclarationInstantiation, Inner_Finishes_FunctionDeclarationInstantiation, Inner_Finishes_EvaluateDisposing
  <1>6. OrdinaryCallEvaluateBody(b.s, f, ctx, args) = r
    BY <1>1, <1>2, <1>4, <1>5, OkIs, OrdinaryCallEvaluateBody_Is DEF IsFunction, IsBody, Inner_FunctionDeclarationInstantiation, Inner_EvaluateDisposing
  <1>7. Finishes_OrdinaryCallRun(s1, f, this, args) BY <1>2, <1>3, <1>5, OrdinaryCallRun_Finishes DEF b, p, Inner_Finishes_OrdinaryCallEvaluateBody
  <1>8. OrdinaryCallRun(s1, f, this, args) = [s |-> r.s, c |-> CallEnds(r.c)]
    <2>1. OrdinaryCallRun(s1, f, this, args) = IF r.c.type = "return" THEN Ok(r.s, r.c.value) ELSE IF IsAbrupt(r) THEN r ELSE Ok(r.s, Undefined)
      BY <1>2, <1>3, <1>6, <1>7, OrdinaryCallRun_Is DEF IsFunction, b, p, Inner_OrdinaryCallEvaluateBody
    <2> QED BY <2>1 DEF Ok, Abrupt, CallEnds, IsAbrupt
  <1> DEFINE x == [s |-> r.s, c |-> CallEnds(r.c)]
             y == FreeEnvs(s.envs.size, x)
  <1>21. Finishes_TailCallFrom(x, 0) /\ TailCallFrom(x, 0) = x
    <2>1. x.c.type # "tailcall" BY DEF CallEnds, NormalCompletion, Completion
    <2> QED BY <2>1, TailCallFrom_Finishes, TailCallFrom_Is
  <1>9. Finishes_OrdinaryCall(s1, f, this, args) BY <1>7, <1>8, <1>21, OrdinaryCall_Finishes DEF Inner_OrdinaryCallRun, Inner_Finishes_OrdinaryCallRun, Inner_Finishes_TailCallFrom
  <1>10. OrdinaryCall(s1, f, this, args) = y BY <1>3, <1>8, <1>9, <1>21, OrdinaryCall_Is DEF Inner_OrdinaryCallRun, Inner_TailCallFrom
  <1>11. y = [s |-> IF r.s.envsHeld > s.envs.size THEN r.s ELSE [r.s EXCEPT !.envs = HeapTruncate(@, s.envs.size)], c |-> CallEnds(r.c)] BY DEF FreeEnvs
  <1> HIDE DEF x, y
  <1>12. IsCallable(s, f) /\ O(s, f).class = "function" /\ O(s, f).slots.realm = s.realmId BY DEF IsFunction, IsIn, IsCallable, IsObject, CallableClasses, IsCallableObject
  <1>13. EnterRealm(s1, s.realmId) = s1 BY <1>3 DEF EnterRealm
  <1>14. Finishes_CallObject(s, f, this, args) BY <1>9, <1>12, <1>13, CallObject_Finishes DEF s1, Inner_Finishes_OrdinaryCall
  <1>15. CallObject(s, f, this, args) = InCallerRealm(s, y) BY <1>10, <1>12, <1>13, <1>14, CallObject_Is DEF s1, Inner_OrdinaryCall
  <1>16. InCallerRealm(s, y) = [s |-> After(s, r.s), c |-> CallEnds(r.c)]
    <2>1. y.s.realmId = s.realmId /\ y.s.exitCode = Empty BY <1>11 DEF IsExiting, IsState
    <2>2. EnterRealm(y.s, s.realmId) = y.s /\ ~IsExiting(y.s) BY <2>1 DEF EnterRealm, IsExiting
    <2> QED BY <1>11, <2>2 DEF InCallerRealm, After
  <1>17. Finishes_Call(s, f, this, args) BY <1>12, <1>14, Call_Finishes DEF Inner_Finishes_CallObject
  <1> QED BY <1>12, <1>15, <1>16, <1>17, Call_Is DEF Inner_CallObject
====
