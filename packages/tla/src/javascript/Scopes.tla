---- MODULE Scopes ----
\* Functions and blocks with what they declare.
EXTENDS Code, Later, Runs

\* A declared name is there from the start, and has a value from its declaration on.
PendingOf(const) == [value |-> Undefined, mutable |-> ~const, init |-> FALSE, strict |-> const, deletable |-> FALSE]
Waits(s, e, x, const) == IsEnv(s, e) /\ x \in DOMAIN E(s, e).b /\ E(s, e).b[x] = PendingOf(const)
\* From s to t the environment e has got the constants C and the variables L.
Enters(s, t, e, C, L) ==
  /\ Only(s, t, e) /\ IsEnv(t, e) /\ E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] /\ DOMAIN E(t, e).b = DOMAIN E(s, e).b \cup C \cup L
  /\ (\A x \in C : E(t, e).b[x] = PendingOf(TRUE)) /\ (\A x \in L : E(t, e).b[x] = PendingOf(FALSE)) /\ \A x \in DOMAIN E(s, e).b : x \notin C \cup L => E(t, e).b[x] = E(s, e).b[x]
AddName(s, e, x, const) == SetE(s, e, [E(s, e) EXCEPT !.b = (x :> PendingOf(const)) @@ @])
LEMMA AddNameIs == ASSUME NEW s, NEW e, NEW x, NEW const \in BOOLEAN, IsState(s), IsEnv(s, e)
                   PROVE  LET t == AddName(s, e, x, const) IN
                          /\ Only(s, t, e) /\ IsEnv(t, e) /\ E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] /\ DOMAIN E(t, e).b = DOMAIN E(s, e).b \cup {x}
                          /\ E(t, e).b[x] = PendingOf(const) /\ \A y \in DOMAIN E(s, e).b : y # x => E(t, e).b[y] = E(s, e).b[y]
  <1> DEFINE r == [E(s, e) EXCEPT !.b = (x :> PendingOf(const)) @@ @]
             t == AddName(s, e, x, const)
  <1>1. Only(s, t, e) /\ E(t, e) = r BY SetsEnv DEF IsEnv, IsLocal, AddName
  <1>2. r.b = (x :> PendingOf(const)) @@ E(s, e).b /\ r = [E(s, e) EXCEPT !.b = r.b] BY DEF IsEnv
  <1>3. DOMAIN r.b = DOMAIN E(s, e).b \cup {x} /\ r.b[x] = PendingOf(const) /\ \A y \in DOMAIN E(s, e).b : y # x => r.b[y] = E(s, e).b[y] BY <1>2 DEF :>, @@
  <1> HIDE DEF r, t
  <1>4. IsEnv(t, e) BY <1>1, <1>2 DEF IsEnv, IsLocal, Only
  <1> QED BY <1>1, <1>2, <1>3, <1>4 DEF t
LEMMA OneName == \A x : <<x>> # <<>> /\ Head(<<x>>) = x /\ Tail(<<x>>) = <<>>
  <1> SUFFICES ASSUME NEW x PROVE <<x>> # <<>> /\ Head(<<x>>) = x /\ Tail(<<x>>) = <<>> OBVIOUS
  <1>1. IsSeq(<<x>>) /\ Len(<<x>>) = 1 /\ <<x>>[1] = x BY OneArgument
  <1>2. <<x>> # <<>> BY <1>1, Lengths
  <1>3. IsSeq(Tail(<<x>>)) /\ Len(Tail(<<x>>)) \in Nat /\ 1 = Len(Tail(<<x>>)) + 1 /\ Head(<<x>>) = x BY <1>1, <1>2, Tails
  <1>4. Len(Tail(<<x>>)) = 0 BY <1>3
  <1> QED BY <1>2, <1>3, <1>4, Lengths
LEMMA BindsName == ASSUME NEW s, NEW e, NEW x, NEW const \in BOOLEAN, IsState(s), IsEnv(s, e), x \notin DOMAIN E(s, e).b
                   PROVE  BlockBindNames(s, e, <<x>>, const) = AddName(s, e, x, const) /\ CreateLexicalNames(s, e, <<x>>, const) = AddName(s, e, x, const)
                          /\ Finishes_BlockBindNames(s, e, <<x>>, const) /\ Finishes_CreateLexicalNames(s, e, <<x>>, const)
  <1> DEFINE t == AddName(s, e, x, const)
  <1>1. CreateImmutableBinding(s, e, x, TRUE).s = AddName(s, e, x, TRUE)
    <2>1. E(s, e).kind # "global" BY DEF IsEnv, IsLocal, IsDeclarativeKind
    <2>2. Binding(Undefined, FALSE, FALSE, TRUE, FALSE) = PendingOf(TRUE) BY DEF Binding, PendingOf
    <2> QED BY <2>1, <2>2, OkIs DEF CreateImmutableBinding, AddName
  <1>2. CreateMutableBinding(s, e, x, FALSE).s = AddName(s, e, x, FALSE) /\ Finishes_CreateMutableBinding(s, e, x, FALSE)
    <2>1. Finishes_CreateMutableBinding(s, e, x, FALSE) BY CreateMutableBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
    <2>2. Binding(Undefined, TRUE, FALSE, FALSE, FALSE) = PendingOf(FALSE) BY DEF Binding, PendingOf
    <2> QED BY <2>1, <2>2, OkIs, CreateMutableBinding_Is DEF IsEnv, IsLocal, AddName
  <1>3. (IF const THEN CreateImmutableBinding(s, e, x, TRUE) ELSE CreateMutableBinding(s, e, x, FALSE)).s = t BY <1>1, <1>2
  <1> HIDE DEF t
  <1>4. Finishes_BlockBindNames(t, e, <<>>, const) /\ BlockBindNames(t, e, <<>>, const) = t BY BlockBindNames_Finishes, BlockBindNames_Is
  <1>5. Finishes_BlockBindNames(s, e, <<x>>, const) BY <1>1, <1>2, <1>4, OneName, BlockBindNames_Finishes DEF t, Inner_Finishes_BlockBindNames, Inner_CreateMutableBinding, Inner_Finishes_CreateMutableBinding
  <1>6. BlockBindNames(s, e, <<x>>, const) = t BY <1>1, <1>2, <1>4, <1>5, OneName, BlockBindNames_Is DEF t, Inner_BlockBindNames, Inner_CreateMutableBinding
  <1>7. Finishes_CreateLexicalNames(t, e, <<>>, const) /\ CreateLexicalNames(t, e, <<>>, const) = t BY CreateLexicalNames_Finishes, CreateLexicalNames_Is
  <1>8. Finishes_CreateLexicalNames(s, e, <<x>>, const) BY <1>2, <1>3, <1>7, OneName, CreateLexicalNames_Finishes DEF Inner_Finishes_CreateLexicalNames, Inner_CreateMutableBinding, Inner_Finishes_CreateMutableBinding
  <1>9. CreateLexicalNames(s, e, <<x>>, const) = t BY <1>3, <1>7, <1>8, OneName, CreateLexicalNames_Is DEF Inner_CreateLexicalNames, Inner_CreateMutableBinding
  <1> QED BY <1>5, <1>6, <1>8, <1>9 DEF t
LEMMA DeclaresRest == ASSUME NEW d, NEW C, NEW L, Declares(d, C, L), d # <<>>
                      PROVE  /\ IsVariable(Head(d)) /\ Declares(Tail(d), C \ {VarName(Head(d))}, L \ {VarName(Head(d))}) /\ Len(d) = Len(Tail(d)) + 1 /\ Len(Tail(d)) \in Nat
                             /\ IF IsConst(Head(d)) THEN VarName(Head(d)) \in C /\ VarName(Head(d)) \notin L ELSE VarName(Head(d)) \in L /\ VarName(Head(d)) \notin C
  <1> DEFINE r == Tail(d)
             x == VarName(Head(d))
  <1>1. IsSeq(r) /\ Len(d) = Len(r) + 1 /\ Len(r) \in Nat /\ Head(d) = d[1] /\ (\A i \in 1..Len(r) : r[i] = d[i + 1]) /\ 1 \in 1..Len(d) BY Tails DEF Declares
  <1> HIDE DEF r
  <1>2. \A i \in 1..Len(r) : i + 1 \in 1..Len(d) /\ i + 1 # 1 BY <1>1
  <1>3. ASSUME NEW i \in 1..Len(r) PROVE IsVariable(r[i]) /\ VarName(r[i]) # x /\ (IF IsConst(r[i]) THEN VarName(r[i]) \in C \ {x} ELSE VarName(r[i]) \in L \ {x})
    <2>1. r[i] = d[i + 1] /\ i + 1 \in 1..Len(d) /\ i + 1 # 1 BY <1>1, <1>2
    <2> QED BY <1>1, <2>1 DEF Declares
  <1>4. ASSUME NEW y \in (C \ {x}) \cup (L \ {x}) PROVE \E i \in 1..Len(r) : VarName(r[i]) = y
    <2>1. PICK i \in 1..Len(d) : VarName(d[i]) = y BY DEF Declares
    <2>2. i # 1 BY <1>1, <2>1
    <2>3. i - 1 \in 1..Len(r) /\ (i - 1) + 1 = i BY <1>1, <2>2
    <2> QED BY <1>1, <2>1, <2>3
  <1>5. ASSUME NEW i \in 1..Len(r), NEW j \in 1..Len(r), VarName(r[i]) = VarName(r[j]) PROVE i = j
    <2>1. i + 1 = j + 1 BY <1>1, <1>2, <1>5 DEF Declares
    <2> QED BY <2>1
  <1>6. IsVariable(d[1]) /\ IF IsConst(d[1]) THEN VarName(d[1]) \in C ELSE VarName(d[1]) \in L BY <1>1 DEF Declares
  <1>7. \A i \in 1..Len(d) : VarName(d[i]) = VarName(d[1]) => i = 1 BY <1>1 DEF Declares
  <1>8. ~(VarName(d[1]) \in C /\ VarName(d[1]) \in L) BY DEF Declares
  <1> QED BY <1>1, <1>3, <1>4, <1>5, <1>6, <1>8 DEF Declares, r
LEMMA DeclareAll == ASSUME NEW ctx, NEW e
                    PROVE  \A n \in Nat : \A d, s, C, L : Declares(d, C, L) /\ Len(d) = n /\ IsState(s) /\ IsEnv(s, e) /\ (\A x \in C \cup L : x \notin DOMAIN E(s, e).b) =>
                             /\ Finishes_BlockDeclare(s, ctx, d, e) /\ CreateLexicalBindings(s, e, d) = BlockDeclare(s, ctx, d, e) /\ Finishes_CreateLexicalBindings(s, e, d)
                             /\ Enters(s, BlockDeclare(s, ctx, d, e), e, C, L)
  <1> DEFINE R(d, s, C, L) == /\ Finishes_BlockDeclare(s, ctx, d, e) /\ CreateLexicalBindings(s, e, d) = BlockDeclare(s, ctx, d, e) /\ Finishes_CreateLexicalBindings(s, e, d)
                              /\ Enters(s, BlockDeclare(s, ctx, d, e), e, C, L)
             P(n) == \A d, s, C, L : Declares(d, C, L) /\ Len(d) = n /\ IsState(s) /\ IsEnv(s, e) /\ (\A x \in C \cup L : x \notin DOMAIN E(s, e).b) => R(d, s, C, L)
             Good == {n \in Nat : P(n)}
  <1>1. P(0)
    <2> SUFFICES ASSUME NEW d, NEW s, NEW C, NEW L, Declares(d, C, L), Len(d) = 0, IsState(s), IsEnv(s, e) PROVE R(d, s, C, L) OBVIOUS
    <2>1. d = <<>> /\ C \cup L = {} BY Lengths DEF Declares
    <2>2. Finishes_BlockDeclare(s, ctx, <<>>, e) /\ BlockDeclare(s, ctx, <<>>, e) = s BY BlockDeclare_Finishes, BlockDeclare_Is
    <2>3. Finishes_CreateLexicalBindings(s, e, <<>>) /\ CreateLexicalBindings(s, e, <<>>) = s BY CreateLexicalBindings_Finishes, CreateLexicalBindings_Is
    <2>4. s = [s EXCEPT !.envs = s.envs] /\ E(s, e) = [E(s, e) EXCEPT !.b = E(s, e).b] BY DEF IsState, IsEnv
    <2>5. Enters(s, s, e, C, L) BY <2>1, <2>4 DEF Enters, Only
    <2> QED BY <2>1, <2>2, <2>3, <2>5
  <1>2. ASSUME NEW n \in Nat, P(n) PROVE P(n + 1)
    <2> SUFFICES ASSUME NEW d, NEW s, NEW C, NEW L, Declares(d, C, L), Len(d) = n + 1, IsState(s), IsEnv(s, e), \A x \in C \cup L : x \notin DOMAIN E(s, e).b PROVE R(d, s, C, L) OBVIOUS
    <2> DEFINE h == Head(d)
               x == VarName(h)
               k == IsConst(h)
               m == AddName(s, e, x, k)
               t == BlockDeclare(m, ctx, Tail(d), e)
    <2>1. d # <<>> BY <1>2, Lengths DEF Declares
    <2>2. IsVariable(h) /\ Declares(Tail(d), C \ {x}, L \ {x}) /\ Len(Tail(d)) = n /\ IF k THEN x \in C /\ x \notin L ELSE x \in L /\ x \notin C BY <1>2, <2>1, DeclaresRest
    <2>3. k \in BOOLEAN BY DEF IsConst
    <2>4. x \notin DOMAIN E(s, e).b BY <2>2
    <2> HIDE DEF x, k, h
    <2>5. BlockBindNames(s, e, <<x>>, k) = m /\ CreateLexicalNames(s, e, <<x>>, k) = m /\ Finishes_BlockBindNames(s, e, <<x>>, k) /\ Finishes_CreateLexicalNames(s, e, <<x>>, k) BY <2>3, <2>4, BindsName
    <2>6. /\ Only(s, m, e) /\ IsEnv(m, e) /\ E(m, e) = [E(s, e) EXCEPT !.b = E(m, e).b] /\ DOMAIN E(m, e).b = DOMAIN E(s, e).b \cup {x}
          /\ E(m, e).b[x] = PendingOf(k) /\ \A y \in DOMAIN E(s, e).b : y # x => E(m, e).b[y] = E(s, e).b[y] BY <2>3, AddNameIs
    <2> HIDE DEF m
    <2>7. IsState(m) BY <2>6 DEF Only
    <2>8. \A y \in (C \ {x}) \cup (L \ {x}) : y \notin DOMAIN E(m, e).b BY <2>6
    <2>9. R(Tail(d), m, C \ {x}, L \ {x}) BY <1>2, <2>2, <2>6, <2>7, <2>8
    <2>10. BoundNames(h) = <<x>> /\ h.type = "LexicalDeclaration" /\ IsConstantDeclaration(h) = k /\ h.type \notin FunctionDeclarationTypes
      BY <2>2, VariableNames DEF IsVariable, IsConstantDeclaration, k, x, IsConst, FunctionDeclarationTypes
    <2>11. Finishes_BlockDeclare(s, ctx, d, e) BY <2>1, <2>5, <2>9, <2>10, BlockDeclare_Finishes DEF h, Inner_Finishes_BlockDeclare, Inner_BlockBindNames, Inner_Finishes_BlockBindNames
    <2>12. BlockDeclare(s, ctx, d, e) = t BY <2>1, <2>5, <2>10, <2>11, BlockDeclare_Is DEF h, Inner_BlockDeclare, Inner_BlockBindNames
    <2>13. Finishes_CreateLexicalBindings(s, e, d) BY <2>1, <2>5, <2>9, <2>10, CreateLexicalBindings_Finishes DEF h, Inner_Finishes_CreateLexicalBindings, Inner_CreateLexicalNames, Inner_Finishes_CreateLexicalNames
    <2>14. CreateLexicalBindings(s, e, d) = t BY <2>1, <2>5, <2>9, <2>10, <2>13, CreateLexicalBindings_Is DEF h, Inner_CreateLexicalBindings, Inner_CreateLexicalNames
    <2>15. Enters(m, t, e, C \ {x}, L \ {x}) BY <2>9
    <2> HIDE DEF t
    <2>16. Only(s, t, e) BY <2>6, <2>15, OnlyThen DEF Enters
    <2>17. E(t, e) = [E(s, e) EXCEPT !.b = E(t, e).b] BY <2>6, <2>15 DEF Enters, IsEnv
    <2>18. DOMAIN E(t, e).b = DOMAIN E(s, e).b \cup C \cup L BY <2>2, <2>6, <2>15 DEF Enters
    <2>19. E(t, e).b[x] = PendingOf(k) BY <2>6, <2>15 DEF Enters
    <2>20. (\A y \in C : E(t, e).b[y] = PendingOf(TRUE)) /\ (\A y \in L : E(t, e).b[y] = PendingOf(FALSE)) BY <2>2, <2>3, <2>15, <2>19 DEF Enters
    <2>21. \A y \in DOMAIN E(s, e).b : y \notin C \cup L => E(t, e).b[y] = E(s, e).b[y] BY <2>2, <2>6, <2>15 DEF Enters
    <2>22. Enters(s, t, e, C, L) BY <2>15, <2>16, <2>17, <2>18, <2>20, <2>21 DEF Enters
    <2> QED BY <2>11, <2>12, <2>13, <2>14, <2>22
  <1>3. Good = Nat
    <2> HIDE DEF P
    <2>1. 0 \in Good BY <1>1
    <2>2. ASSUME NEW n \in Good PROVE n + 1 \in Good BY <1>2, <2>2
    <2> QED BY <2>1, <2>2, NatInduction
  <1> QED BY <1>3
\* An environment whose variables do not change from outside: one the running code has made.
Local(M, e) == \A x : <<e, x>> \notin M
LEMMA LocalStays == \A M, s, t, e : IsState(s) /\ Later(M, s, t) /\ Local(M, e) /\ IsEnv(s, e) => IsEnv(t, e) /\ E(t, e) = E(s, e) /\ \A x, k : Waits(s, e, x, k) => Waits(t, e, x, k)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW t, NEW e, IsState(s), Later(M, s, t), Local(M, e), IsEnv(s, e) PROVE IsEnv(t, e) /\ E(t, e) = E(s, e) /\ \A x, k : Waits(s, e, x, k) => Waits(t, e, x, k) OBVIOUS
  <1>1. IsState(t) /\ e \in 1..s.envs.size /\ s.envs.size <= t.envs.size /\ s.envs.size \in Nat BY Sizes DEF Later, IsEnv, IsLocal
  <1>2. E(t, e) = E(s, e) BY <1>1 DEF Later, SameVars, Local
  <1>3. t.envs.size \in Nat BY <1>1, Sizes
  <1>5. e \in 1..t.envs.size BY <1>1, <1>3
  <1>4. IsEnv(t, e) BY <1>2, <1>5 DEF IsEnv, IsLocal
  <1> QED BY <1>2, <1>4 DEF Waits
\* From t to u the variable x of the environment e got the value v.
Binds(t, u, e, x, v) ==
  /\ Only(t, u, e) /\ IsEnv(t, e) /\ IsEnv(u, e) /\ x \in DOMAIN E(t, e).b /\ IsValue(v)
  /\ E(u, e) = [E(t, e) EXCEPT !.b[x] = [E(t, e).b[x] EXCEPT !.value = v, !.init = TRUE]]
IsBinding(b) == b = [value |-> b.value, mutable |-> b.mutable, init |-> b.init, strict |-> b.strict, deletable |-> b.deletable]
THEOREM BindsIs == ASSUME NEW t, NEW u, NEW e, NEW x, NEW v, IsState(t), Binds(t, u, e, x, v), IsBinding(E(t, e).b[x])
                   PROVE  /\ IsState(u) /\ u.objs = t.objs /\ u.envsHeld = t.envsHeld /\ u.envs.size = t.envs.size /\ u = [t EXCEPT !.envs = u.envs]
                          /\ (\A M : Local(M, e) => Var(M, u, e, x, v)) /\ Later({<<e, x>>}, t, u)
                          /\ (\A M, d, y, w : y # x /\ Var(M, t, d, y, w) => Var(M, u, d, y, w)) /\ (\A d, w : This(t, d, w) => This(u, d, w))
                          /\ \A y, k : y # x /\ Waits(t, e, y, k) => Waits(u, e, y, k)
  <1> DEFINE N == {<<e, x>>}
  <1>1. IsState(u) /\ u.envs.size = t.envs.size /\ u = [t EXCEPT !.envs = u.envs] /\ (\A i \in 1..t.envs.size : i # e => E(u, i) = E(t, i)) BY DEF Binds, Only
  <1>2. u.objs = t.objs /\ u.envsHeld = t.envsHeld /\ u.modules = t.modules /\ u.realmId = t.realmId
    <2>1. PICK a : u = [t EXCEPT !.envs = a] BY <1>1
    <2> QED BY <2>1 DEF IsState
  <1>3. /\ E(u, e) = [E(t, e) EXCEPT !.b = E(u, e).b] /\ DOMAIN E(u, e).b = DOMAIN E(t, e).b /\ (\A y \in DOMAIN E(t, e).b : y # x => E(u, e).b[y] = E(t, e).b[y])
        /\ E(u, e).b[x] = [E(t, e).b[x] EXCEPT !.value = v, !.init = TRUE] BY DEF Binds, IsEnv
  <1>4. E(u, e).b[x].value = v /\ E(u, e).b[x].init = TRUE BY <1>3 DEF IsBinding
  <1>5. ASSUME NEW i \in 1..t.envs.size PROVE SameVars(N, t, u, i)
    <2>1. CASE i # e BY <1>1, <2>1 DEF SameVars
    <2>2. CASE i = e
      <3>1. PICK a, b : a = E(t, e) /\ b = E(u, e) /\ b = [a EXCEPT !.b = b.b] BY <1>3
      <3>2. DOMAIN b = DOMAIN a /\ \A k \in DOMAIN a : k # "b" => b[k] = a[k] BY <3>1
      <3>3. \A y : <<e, y>> \in N <=> y = x OBVIOUS
      <3> HIDE DEF N
      <3> QED BY <1>3, <2>2, <3>1, <3>2, <3>3 DEF SameVars
    <2> QED BY <2>1, <2>2
  <1>6. t.envs.size \in Nat /\ t.objs.size \in Nat BY Sizes
  <1>7. \A g, k, y : IsFixed(t, g, k, y) => IsFixed(u, g, k, y) BY <1>2 DEF IsFixed, HasOwn, IsPlainObject, Stores, IsIn, Own, O
  <1>8. Later(N, t, u)
    <2>1. u = [t EXCEPT !.objs = u.objs, !.envs = u.envs, !.envsHeld = u.envsHeld] BY <1>1, <1>2 DEF IsState
    <2>2. \A f, params, body, env : IsFunction(t, f, params, body, env) => IsFunction(u, f, params, body, env) BY <1>2 DEF IsFunction, IsIn, O
    <2>3. \A f, id : IsBuiltin(t, f, id) => IsBuiltin(u, f, id) BY <1>2 DEF IsBuiltin, IsIn, O
    <2> HIDE DEF N
    <2> QED BY <1>1, <1>2, <1>5, <1>6, <1>7, <2>1, <2>2, <2>3 DEF Later
  <1>9. ASSUME NEW M, Local(M, e) PROVE Var(M, u, e, x, v)
    <2>1. Held(u, e, x, v) BY <1>3, <1>4 DEF Held, Binds, IsEnv
    <2> QED BY <1>9, <2>1, VarHere DEF Here, Local
  <1>10. ASSUME NEW M, NEW d, NEW y, NEW w, y # x, Var(M, t, d, y, w) PROVE Var(M, u, d, y, w)
    \* The module and global environments are others than e, and the rest of e is as it was.
    <2>1. E(t, e).kind # "module" BY DEF Binds, IsEnv
    <2>2. PICK n, p : n \in Nat /\ p[0] = d /\ Here(M, t, p[n], y, w) /\ \A i \in 0..(n - 1) : Outside(t, p[i], y) /\ E(t, p[i]).outer = p[i + 1] BY <1>10 DEF Var
    <2>3. \A i : IsLocal(t, i) => IsLocal(u, i) /\ E(u, i).outer = E(t, i).outer /\ DOMAIN E(u, i).b = DOMAIN E(t, i).b /\ E(u, i).kind = E(t, i).kind BY <1>1, <1>3 DEF IsLocal
    <2>4. \A i \in 0..(n - 1) : Outside(u, p[i], y) /\ E(u, p[i]).outer = p[i + 1] BY <2>2, <2>3 DEF Outside
    <2>5. \A i, z, q : Held(t, i, z, q) /\ (i # e \/ z # x) => Held(u, i, z, q)
      <3>1. \A i, z, q : Held(t, i, z, q) => SameVars(N, t, u, i) BY <1>5 DEF Held, IsLocal
      <3>2. \A i, z : (i # e \/ z # x) => <<i, z>> \notin N OBVIOUS
      <3> HIDE DEF N
      <3> QED BY <1>1, <1>6, <3>1, <3>2, HeldStays
    <2>6. Here(M, u, p[n], y, w)
      <3>1. CASE Held(t, p[n], y, w) /\ <<p[n], y>> \notin M BY <1>10, <2>5, <3>1 DEF Here
      <3>2. CASE Imported(t, p[n], y, w) /\ <<p[n], y>> \notin M /\ <<ModuleAt(t, E(t, p[n]).b[y].value.module).env, E(t, p[n]).b[y].value.name>> \notin M
        <4>1. p[n] # e /\ p[n] \in 1..t.envs.size BY <2>1, <3>2 DEF Imported, IsLocal
        <4>2. E(u, p[n]) = E(t, p[n]) BY <1>1, <4>1
        <4>3. \A m : ModuleAt(u, m) = ModuleAt(t, m) BY <1>2 DEF ModuleAt
        <4>4. PICK m : m = ModuleAt(t, E(t, p[n]).b[y].value.module).env /\ m # e /\ m \in 1..t.envs.size BY <2>1, <3>2 DEF Imported, Held, IsLocal
        <4>5. E(u, m) = E(t, m) BY <1>1, <4>4
        <4> QED BY <1>1, <2>5, <3>2, <4>1, <4>2, <4>3, <4>4, <4>5 DEF Here, Imported, IsLocal
      <3>3. CASE Global(t, p[n], y, w)
        <4>1. p[n] \in 1..t.envs.size /\ E(t, p[n]).declRec \in 1..t.envs.size /\ E(t, p[n]).objRec \in 1..t.envs.size /\ IsLocal(t, E(t, p[n]).declRec) BY <3>3 DEF Global, IsLocal
        <4>2. p[n] # e /\ E(t, p[n]).objRec # e BY <3>3 DEF Global, Binds, IsEnv, IsLocal, IsDeclarativeKind
        <4>3. E(u, p[n]) = E(t, p[n]) /\ E(u, E(t, p[n]).objRec) = E(t, E(t, p[n]).objRec) BY <1>1, <4>1, <4>2
        <4>4. IsLocal(u, E(t, p[n]).declRec) /\ DOMAIN E(u, E(t, p[n]).declRec).b = DOMAIN E(t, E(t, p[n]).declRec).b BY <2>3, <4>1
        <4> QED BY <1>1, <1>7, <3>3, <4>1, <4>3, <4>4 DEF Here, Global
      <3> QED BY <2>2, <3>1, <3>2, <3>3 DEF Here
    <2> QED BY <2>2, <2>4, <2>6 DEF Var
  <1>11. ASSUME NEW d, NEW w, This(t, d, w) PROVE This(u, d, w)
    <2> HIDE DEF N
    <2>1. t.envs.size <= u.envs.size BY <1>1, <1>6
    <2> QED BY <1>1, <1>5, <1>11, <2>1, ThisSame
  <1>12. \A y, k : y # x /\ Waits(t, e, y, k) => Waits(u, e, y, k) BY <1>3 DEF Waits, Binds
  <1> QED BY <1>1, <1>2, <1>8, <1>9, <1>10, <1>11, <1>12
LEMMA PendingIs == \A k \in BOOLEAN : IsBinding(PendingOf(k)) BY DEF IsBinding, PendingOf
THEOREM VariableGoes ==
  ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW v, NEW k \in BOOLEAN, IsVariable(n), VarValue(n) # None, IsAnonymousFunctionDefinition(VarValue(n)) = FALSE, IsState(t),
         Waits(s, ctx.lex, VarName(n), k), Gives(s, ctx, VarValue(n), t, v), Waits(t, ctx.lex, VarName(n), k)
  PROVE  \E u : Goes(s, ctx, n, u) /\ Binds(t, u, ctx.lex, VarName(n), v) /\ IsBinding(E(t, ctx.lex).b[VarName(n)])
  <1> DEFINE name == VarName(n)
             e == ctx.lex
             b == n.BindingList[1]
             l == n.BindingList
             ref == RefTo(e, name)
             x == [E(t, e) EXCEPT !.b[name].value = v, !.b[name].init = TRUE]
             u == SetE(t, e, x)
  <1>1. e # 0 /\ n.type = "LexicalDeclaration" /\ b.strict = TRUE /\ b.Initializer # None /\ b.BindingIdentifier # None /\ IsAnonymousFunctionDefinition(b.Initializer) = FALSE BY DEF IsVariable, VarValue, Waits, IsEnv, IsLocal
  <1>2. Finishes_ResolveBinding(s, ctx, name, TRUE) /\ ResolveBinding(s, ctx, name, TRUE) = Ok(s, ref)
    <2>1. Finishes_GetIdentifierReference(s, e, name, TRUE) BY <1>1, GetIdentifierReference_Finishes DEF Waits, IsEnv, IsLocal
    <2>2. GetIdentifierReference(s, e, name, TRUE) = Ok(s, ref) BY <1>1, <2>1, GetIdentifierReference_Is DEF Waits, IsEnv, IsLocal, RefTo
    <2> QED BY <2>1, <2>2, ResolvesTo
  <1>3. Finishes_EvaluateNamed(s, ctx, b.Initializer, Str(name)) /\ EvaluateNamed(s, ctx, b.Initializer, Str(name)) = Ok(t, v)
    BY <1>1, GivesRun, EvaluateNamed_Finishes, EvaluateNamed_Is DEF VarValue
  <1>4. IsEnv(t, e) /\ name \in DOMAIN E(t, e).b /\ E(t, e).b[name] = PendingOf(k) /\ IsValue(v) BY GivesRun DEF Waits
  <1>5. Finishes_InitializeReferencedBinding(t, ref, v) /\ InitializeReferencedBinding(t, ref, v) = Ok(u, Empty)
    <2>1. ref.base.env = e /\ ref.name.value = name BY DEF RefTo, Reference, EnvBase, Str
    <2>2. Finishes_InitializeBinding(t, e, name, v) BY <1>4, InitializeBinding_Finishes DEF IsEnv, IsLocal, IsDeclarativeKind
    <2>3. InitializeBinding(t, e, name, v) = Ok(u, Empty) BY <1>4, <2>2, InitializeBinding_Is DEF IsEnv, IsLocal
    <2>4. Finishes_InitializeReferencedBinding(t, ref, v) BY <2>1, <2>2, InitializeReferencedBinding_Finishes DEF Inner_Finishes_InitializeBinding
    <2> QED BY <2>1, <2>3, <2>4, InitializeReferencedBinding_Is DEF Inner_InitializeBinding
  <1>6. Only(t, u, e) /\ E(u, e) = x BY <1>4, SetsEnv DEF IsEnv, IsLocal
  <1>7. x = [E(t, e) EXCEPT !.b[name] = [E(t, e).b[name] EXCEPT !.value = v, !.init = TRUE]] BY <1>4 DEF PendingOf, IsEnv
  <1>8. DOMAIN x = DOMAIN E(t, e) /\ x.kind = E(t, e).kind /\ x = [y \in DOMAIN x |-> x[y]] BY <1>4 DEF IsEnv
  <1> HIDE DEF x, u
  <1>9. IsEnv(u, e) BY <1>4, <1>6, <1>8 DEF IsEnv, IsLocal, Only
  <1>10. Binds(t, u, e, name, v) /\ IsBinding(E(t, e).b[name]) BY <1>4, <1>6, <1>7, <1>9, PendingIs DEF Binds
  <1>24. Finishes_AddDisposableResource(t, ref.base.env, v, "normal") /\ AddDisposableResource(t, ref.base.env, v, "normal") = Ok(t, Empty) BY AddDisposableResource_Finishes, AddDisposableResource_Is
  <1>25. Finishes_InitializeThen("normal", ref, Ok(t, v)) BY <1>5, <1>24, OkIs, InitializeThen_Finishes DEF Inner_AddDisposableResource, Inner_Finishes_AddDisposableResource, Inner_Finishes_InitializeReferencedBinding
  <1>11. InitializeThen("normal", ref, Ok(t, v)) = Ok(u, Empty) BY <1>5, <1>24, <1>25, OkIs, InitializeThen_Is DEF Inner_AddDisposableResource, Inner_InitializeReferencedBinding
  <1>12. Finishes_LexicalBinding(s, ctx, "normal", b) BY <1>1, <1>2, <1>3, <1>11, <1>25, OkIs, LexicalBinding_Finishes DEF VarName, Has, Inner_Finishes_InitializeThen, Inner_EvaluateNamed, Inner_Finishes_EvaluateNamed, Inner_ResolveBinding, Inner_Finishes_ResolveBinding
  <1>13. LexicalBinding(s, ctx, "normal", b) = Ok(u, Empty) BY <1>1, <1>2, <1>3, <1>11, <1>12, OkIs, LexicalBinding_Is DEF VarName, Has, Inner_InitializeThen, Inner_EvaluateNamed, Inner_ResolveBinding
  <1>14. l # <<>> /\ Head(l) = b /\ Tail(l) = <<>>
    <2>1. l # <<>> BY Lengths DEF IsVariable
    <2>2. IsSeq(Tail(l)) /\ Len(Tail(l)) \in Nat /\ 1 = Len(Tail(l)) + 1 /\ Head(l) = b BY <2>1, Tails DEF IsVariable
    <2>3. Len(Tail(l)) = 0 BY <2>2
    <2> QED BY <2>1, <2>2, <2>3, Lengths
  <1>15. Finishes_EvaluateBindingList(u, ctx, "normal", <<>>) /\ EvaluateBindingList(u, ctx, "normal", <<>>) = Ok(u, Empty) BY EvaluateBindingList_Finishes, EvaluateBindingList_Is
  <1>16. Finishes_BindingListThen(ctx, "normal", <<>>, Ok(u, Empty)) BY <1>15, OkIs, BindingListThen_Finishes DEF Inner_Finishes_EvaluateBindingList
  <1>17. BindingListThen(ctx, "normal", <<>>, Ok(u, Empty)) = Ok(u, Empty) BY <1>15, <1>16, OkIs, BindingListThen_Is DEF Inner_EvaluateBindingList
  <1>18. Finishes_EvaluateBindingList(s, ctx, "normal", l)
    BY <1>12, <1>13, <1>14, <1>16, EvaluateBindingList_Finishes DEF Inner_LexicalBinding, Inner_Finishes_LexicalBinding, Inner_Finishes_BindingListThen
  <1>19. EvaluateBindingList(s, ctx, "normal", l) = Ok(u, Empty) BY <1>13, <1>14, <1>17, <1>18, EvaluateBindingList_Is DEF Inner_LexicalBinding, Inner_BindingListThen
  <1>20. DeclarationKind(n) = "normal" BY <1>1 DEF DeclarationKind
  <1>21. Finishes_EvaluateStatement(s, ctx, n)
    BY <1>1, <1>18, <1>20, EvaluateStatement_Finishes DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_Finishes_EvaluateBindingList
  <1>22. EvaluateStatement(s, ctx, n) = ResultThen(Empty, Ok(u, Empty))
    BY <1>1, <1>19, <1>20, <1>21, EvaluateStatement_Is DEF LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_EvaluateBindingList
  <1>23. ResultThen(Empty, Ok(u, Empty)) = Ok(u, Empty) BY OkIs DEF ResultThen
  <1> QED BY <1>10, <1>21, <1>22, <1>23 DEF Goes
\* What code runs with: the environment it is in, and the function it is of.
IsContext(ctx) == ctx = [x \in DOMAIN ctx |-> ctx[x]] /\ {"lex", "fn"} \subseteq DOMAIN ctx
InBlock(ctx, e) == [ctx EXCEPT !.lex = e]
LEMMA InBlockIs == \A ctx, e : IsContext(ctx) => IsContext(InBlock(ctx, e)) /\ InBlock(ctx, e).lex = e /\ InBlock(ctx, e).fn = ctx.fn
  BY DEF IsContext, InBlock
\* The code of a block starts in b, with an environment of its own, around which is that of the code it is in.
Opens(s, ctx, C, L, b, c) ==
  /\ Later({}, s, b) /\ b.objs = s.objs /\ b.envsHeld = s.envsHeld /\ IsContext(c) /\ c.fn = ctx.fn /\ c.lex = s.envs.size + 1 /\ b.envs.size = s.envs.size + 1 /\ IsEnv(b, c.lex) /\ E(b, c.lex).outer = ctx.lex /\ DOMAIN E(b, c.lex).b = C \cup L
  /\ (\A x \in C : Waits(b, c.lex, x, TRUE)) /\ (\A x \in L : Waits(b, c.lex, x, FALSE)) /\ (\A v : This(s, ctx.lex, v) => This(b, c.lex, v))
  /\ \A M, x, v : x \notin C \cup L /\ Var(M, s, ctx.lex, x, v) => Var(M, b, c.lex, x, v)
LEMMA EntersOpens ==
  ASSUME NEW s, NEW ctx, NEW C, NEW L, NEW kind \in {"declarative", "catch"}, NEW t, NEW b, NEW e, IsState(s), IsContext(ctx), e = s.envs.size + 1, IsState(t), t.envs.size = e, t = [s EXCEPT !.envs = t.envs],
         E(t, e) = [kind |-> kind, outer |-> ctx.lex, b |-> <<>>], \A i \in 1..s.envs.size : E(t, i) = E(s, i), IsEnv(t, e) /\ DOMAIN E(t, e).b = {} => Enters(t, b, e, C, L)
  PROVE  Opens(s, ctx, C, L, b, InBlock(ctx, e))
  <1> DEFINE c == InBlock(ctx, e)
  <1>3. /\ IsState(t) /\ t.envs.size = s.envs.size + 1 /\ t = [s EXCEPT !.envs = t.envs] /\ E(t, e) = [kind |-> kind, outer |-> ctx.lex, b |-> <<>>]
        /\ \A i \in 1..s.envs.size : E(t, i) = E(s, i) OBVIOUS
  <1>4. s.envs.size \in Nat /\ s.objs.size \in Nat BY Sizes
  <1>5. IsEnv(t, e) /\ DOMAIN E(t, e).b = {} BY <1>3, <1>4 DEF IsEnv, IsLocal, IsDeclarativeKind
  <1>2. Enters(t, b, e, C, L) BY <1>5
  <1>7. IsState(b) /\ b.envs.size = e /\ b = [t EXCEPT !.envs = b.envs] /\ (\A i \in 1..e : i # e => E(b, i) = E(t, i)) /\ IsEnv(b, e) /\ E(b, e).outer = ctx.lex /\ E(b, e).kind = kind /\ DOMAIN E(b, e).b = C \cup L
    <2>1. E(b, e) = [E(t, e) EXCEPT !.b = E(b, e).b] /\ IsEnv(b, e) /\ DOMAIN E(b, e).b = C \cup L BY <1>5, <1>2 DEF Enters
    <2>2. E(b, e).outer = ctx.lex /\ E(b, e).kind = kind BY <1>3, <2>1
    <2> QED BY <1>3, <1>2, <2>1, <2>2 DEF Enters, Only
  <1>8. b = [s EXCEPT !.envs = b.envs] /\ b.objs = s.objs /\ b.envsHeld = s.envsHeld /\ b.modules = s.modules /\ b.realmId = s.realmId
    <2>1. PICK p, q : t = [s EXCEPT !.envs = p] /\ b = [t EXCEPT !.envs = q] BY <1>3, <1>7
    <2> QED BY <2>1 DEF IsState
  <1>9. ASSUME NEW M, NEW i \in 1..s.envs.size PROVE SameVars(M, s, b, i)
    <2>1. i # e /\ i \in 1..e BY <1>4
    <2> QED BY <1>3, <1>7, <2>1 DEF SameVars
  <1>10. s.envs.size <= b.envs.size /\ \A g, k, x : IsFixed(s, g, k, x) => IsFixed(b, g, k, x) BY <1>4, <1>7, <1>8 DEF IsFixed, HasOwn, IsPlainObject, Stores, IsIn, Own, O
  <1>11. Later({}, s, b)
    <2>1. b = [s EXCEPT !.objs = b.objs, !.envs = b.envs, !.envsHeld = b.envsHeld] BY <1>8 DEF IsState
    <2>2. \A f, params, body, env : IsFunction(s, f, params, body, env) => IsFunction(b, f, params, body, env) BY <1>8 DEF IsFunction, IsIn, O
    <2>3. \A f, id : IsBuiltin(s, f, id) => IsBuiltin(b, f, id) BY <1>8 DEF IsBuiltin, IsIn, O
    <2> QED BY <1>4, <1>7, <1>8, <1>9, <1>10, <2>1, <2>2, <2>3 DEF Later
  <1>12. ASSUME NEW v, This(s, ctx.lex, v) PROVE This(b, e, v)
    <2>1. This(b, ctx.lex, v) BY <1>11, <1>12, ThisStays
    <2>2. NoThis(b, e) BY <1>7 DEF NoThis, IsEnv
    <2> QED BY <1>7, <2>1, <2>2, ThisAround
  <1>13. ASSUME NEW M, NEW x, NEW v, x \notin C \cup L, Var(M, s, ctx.lex, x, v) PROVE Var(M, b, e, x, v)
    <2>1. Var(M, b, ctx.lex, x, v) BY <1>11, <1>13, LaterMore, VarStays
    <2>2. Outside(b, e, x) BY <1>7, <1>13 DEF Outside, IsEnv
    <2> QED BY <1>7, <2>1, <2>2, VarAround
  <1>14. IsContext(c) /\ c.lex = e /\ c.fn = ctx.fn BY InBlockIs
  <1>15. (\A x \in C : Waits(b, e, x, TRUE)) /\ (\A x \in L : Waits(b, e, x, FALSE)) BY <1>2, <1>7 DEF Waits, Enters
  <1> HIDE DEF c
  <1>16. Opens(s, ctx, C, L, b, c) BY <1>7, <1>8, <1>11, <1>12, <1>13, <1>14, <1>15 DEF Opens
  <1> QED BY <1>16 DEF c
LEMMA NewScope == ASSUME NEW s, NEW ctx, NEW C, NEW L, NEW d, NEW a, NEW b, IsState(s), IsContext(ctx), a = NewDeclarativeEnvironment(s, ctx.lex), b = BlockDeclare(a.s, InBlock(ctx, a.e), d, a.e), Declares(d, C, L)
                  PROVE  Finishes_BlockDeclare(a.s, InBlock(ctx, a.e), d, a.e) /\ Opens(s, ctx, C, L, b, InBlock(ctx, a.e))
  <1> DEFINE e == s.envs.size + 1
             c == InBlock(ctx, e)
  <1>1. a = AllocEnv(s, [kind |-> "declarative", outer |-> ctx.lex, b |-> <<>>]) BY DEF NewDeclarativeEnvironment
  <1>2. PICK t : t = a.s OBVIOUS
  <1>3. /\ a.e = e /\ IsState(t) /\ t.envs.size = s.envs.size + 1 /\ t = [s EXCEPT !.envs = t.envs] /\ E(t, e) = [kind |-> "declarative", outer |-> ctx.lex, b |-> <<>>]
        /\ \A i \in 1..s.envs.size : E(t, i) = E(s, i) BY <1>1, <1>2, AddsEnv
  <1>4. s.envs.size \in Nat /\ s.objs.size \in Nat BY Sizes
  <1>5. IsEnv(t, e) /\ DOMAIN E(t, e).b = {} BY <1>3, <1>4 DEF IsEnv, IsLocal, IsDeclarativeKind
  <1>6. Finishes_BlockDeclare(t, c, d, e) /\ Enters(t, b, e, C, L)
    <2>1. Len(d) \in Nat BY Lengths DEF Declares
    <2>2. \A x \in C \cup L : x \notin DOMAIN E(t, e).b BY <1>5
    <2> QED BY <1>2, <1>3, <1>5, <2>1, <2>2, DeclareAll
  <1>7. Opens(s, ctx, C, L, b, c) BY <1>3, <1>6, EntersOpens
  <1> QED BY <1>2, <1>3, <1>6, <1>7 DEF c, e
\* Running the list l from b in c is running the block n from s in ctx, however it ends.
RunsIn(b, c, l, s, ctx, n) ==
  Finishes_StatementListFrom(b, c, l, Empty) => /\ Finishes_EvaluateBlock(s, ctx, l) /\ EvaluateBlock(s, ctx, l) = StatementListFrom(b, c, l, Empty)
                                                /\ Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = StatementListFrom(b, c, l, Empty)
THEOREM BlockRuns ==
  ASSUME NEW s, NEW ctx, NEW n, NEW C, NEW L, IsState(s), IsContext(ctx), n.type = "Block", n.StatementList # <<>>, IsCode(n.StatementList, C, L)
  PROVE  \E b, c : /\ Opens(s, ctx, C, L, b, c) /\ (\A t : AllGo(b, c, n.StatementList, t) => Goes(s, ctx, n, t))
                   /\ (\A t, v : AllEnd(b, c, n.StatementList, t, v) => Ends(s, ctx, n, t, v)) /\ RunsIn(b, c, n.StatementList, s, ctx, n)
  <1> DEFINE l == n.StatementList
             a == NewDeclarativeEnvironment(s, ctx.lex)
             c == InBlock(ctx, a.e)
             b == BlockDeclare(a.s, c, Declarations(l), a.e)
  <1>1. List(l) = l /\ HasUsing(l) = FALSE /\ Declares(Declarations(l), C, L) BY CodeIsClean DEF IsCode
  <1>2. Finishes_BlockDeclare(a.s, c, Declarations(l), a.e) /\ Opens(s, ctx, C, L, b, c) BY <1>1, NewScope
  <1>3. Finishes_BlockDeclarationInstantiation(a.s, c, l, a.e) /\ BlockDeclarationInstantiation(a.s, c, l, a.e) = b
    <2>1. BlockDeclarations(l) = Declarations(l) BY DEF BlockDeclarations, Declarations
    <2>2. Finishes_BlockDeclarationInstantiation(a.s, c, l, a.e) BY <1>2, <2>1, BlockDeclarationInstantiation_Finishes DEF Inner_Finishes_BlockDeclare
    <2> QED BY <2>1, <2>2, BlockDeclarationInstantiation_Is DEF Inner_BlockDeclare
  <1>4. c = WithLex(ctx, a.e) BY DEF InBlock, WithLex
  <1> HIDE DEF b, c, a, l
  <1>5. ASSUME Finishes_StatementListFrom(b, c, l, Empty) PROVE  /\ Finishes_EvaluateBlock(s, ctx, l) /\ EvaluateBlock(s, ctx, l) = StatementListFrom(b, c, l, Empty)
               /\ Finishes_EvaluateStatement(s, ctx, n) /\ EvaluateStatement(s, ctx, n) = StatementListFrom(b, c, l, Empty)
    <2>1. Finishes_EvaluateStatementList(b, c, l) /\ EvaluateStatementList(b, c, l) = StatementListFrom(b, c, l, Empty)
      <3>1. Finishes_EvaluateStatementList(b, c, l) BY <1>1, <1>5, EvaluateStatementList_Finishes DEF Inner_Finishes_StatementListFrom
      <3> QED BY <1>1, <3>1, EvaluateStatementList_Is DEF Inner_StatementListFrom
    <2>2. Finishes_EvaluateDisposing(b, c, l) /\ EvaluateDisposing(b, c, l) = StatementListFrom(b, c, l, Empty)
      <3>1. Finishes_EvaluateDisposing(b, c, l) BY <1>1, <2>1, EvaluateDisposing_Finishes DEF Inner_Finishes_EvaluateStatementList
      <3> QED BY <1>1, <2>1, <3>1, EvaluateDisposing_Is DEF Inner_EvaluateStatementList
    <2>4. l # <<>> BY DEF l
    <2>5. Finishes_EvaluateBlock(s, ctx, l) BY <1>1, <1>3, <1>4, <2>2, <2>4, EvaluateBlock_Finishes DEF a, Inner_Finishes_EvaluateDisposing, Inner_BlockDeclarationInstantiation, Inner_Finishes_BlockDeclarationInstantiation
    <2>6. EvaluateBlock(s, ctx, l) = StatementListFrom(b, c, l, Empty) BY <1>1, <1>3, <1>4, <2>2, <2>4, <2>5, EvaluateBlock_Is DEF a, Inner_EvaluateDisposing, Inner_BlockDeclarationInstantiation
    <2>7. Finishes_EvaluateStatement(s, ctx, n) BY <2>5, EvaluateStatement_Finishes DEF l, LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_Finishes_EvaluateBlock
    <2> QED BY <2>5, <2>6, <2>7, EvaluateStatement_Is DEF l, LexicalDeclarationTypes, FunctionDeclarationTypes, BreakableStatementTypes, Inner_EvaluateBlock
  <1>6. \A t : AllGo(b, c, l, t) => Goes(s, ctx, n, t) BY <1>5 DEF AllGo, Goes
  <1>7. \A t, v : AllEnd(b, c, l, t, v) => Ends(s, ctx, n, t, v) BY <1>5 DEF AllEnd, Ends
  <1>8. RunsIn(b, c, l, s, ctx, n) BY <1>5 DEF RunsIn
  <1> QED BY <1>2, <1>6, <1>7, <1>8 DEF l
\* A call of a function of the program. Its code starts in t, with its parameters, what it declares, and the
\* variables of the environment it was made in. When it ends, so does the call, with what After leaves.
Starting(M, s, f, this, args, params, env, C, L, t, ctx) ==
  /\ Inside({}, s, t) /\ t.objs = s.objs /\ t.envsHeld = s.envsHeld /\ IsContext(ctx) /\ ctx.fn = f /\ Local(M, ctx.lex) /\ ctx.lex \notin 1..s.envs.size /\ IsEnv(t, ctx.lex)
  /\ This(t, ctx.lex, this) /\ (\A x \in C : Waits(t, ctx.lex, x, TRUE)) /\ (\A x \in L : Waits(t, ctx.lex, x, FALSE))
  /\ (\A i \in 1..Len(params) : IsValue(Arg(args, i)) => Var(M, t, ctx.lex, NameOf(params[i]), Arg(args, i)))
  /\ (\A x, v : x \notin C \cup L /\ (\A i \in 1..Len(params) : x # NameOf(params[i])) /\ Var(M, s, env, x, v) => Var(M, t, ctx.lex, x, v))
  /\ E(t, ctx.lex).outer = env /\ DOMAIN E(t, ctx.lex).b = {NameOf(params[i]) : i \in 1..Len(params)} \cup C \cup L
THEOREM FunctionRuns ==
  ASSUME NEW M, NEW s, NEW f, NEW this, NEW args, NEW params, NEW body, NEW env, NEW C, NEW L, IsState(s), Within(M, s), IsFunction(s, f, params, body, env), IsFunctionCode(params, body, C, L), IsSeq(args), IsValue(this)
  PROVE  \E t, ctx : /\ Starting(M, s, f, this, args, params, env, C, L, t, ctx)
                     /\ (\A u : Inside(M, s, u) /\ AllGo(t, ctx, body.FunctionStatementList, u) => Calls(s, f, this, args, Ok(After(s, u), Undefined)))
                     /\ \A u, v : Inside(M, s, u) /\ AllEnd(t, ctx, body.FunctionStatementList, u, v) => Calls(s, f, this, args, Ok(After(s, u), v))
  <1> DEFINE list == body.FunctionStatementList
             e == s.envs.size + 1
             ctx == ContextOf(e, f, O(s, f).slots.priv)
             d == LexicallyScopedDeclarations(body)
  <1>1. IsBody(body) /\ HasUsing(list) = FALSE /\ Declares(d, C, L) /\ AreParameters(params) BY FunctionCode DEF IsFunctionCode
  <1>2. ~IsExiting(s) BY DEF IsExiting, IsState
  <1>23. CanDeclare(params, body, e)
    <2>1. \A x \in C \cup L : x \notin {NameOf(params[i]) : i \in 1..Len(params)} BY DEF IsFunctionCode
    <2>2. Len(d) \in Nat BY <1>1, Lengths DEF Declares
    <2>3. ASSUME NEW q, IsState(q), IsEnv(q, e), DOMAIN E(q, e).b = {NameOf(params[i]) : i \in 1..Len(params)} PROVE Finishes_CreateLexicalBindings(q, e, d)
      <3>1. PICK b : b = BlockDeclare(q, ctx, d, e) OBVIOUS
      <3>3. \A x \in C \cup L : x \notin DOMAIN E(q, e).b BY <2>1, <2>3
      <3>2. CreateLexicalBindings(q, e, d) = b /\ Finishes_CreateLexicalBindings(q, e, d) /\ Enters(q, b, e, C, L) BY <1>1, <2>2, <2>3, <3>1, <3>3, DeclareAll
      <3> QED BY <3>2
    <2> QED BY <2>3 DEF CanDeclare
  <1>3. PICK t0 : Started(s, f, this, args, params, env, t0, e) /\ EndsAs(s, f, this, args, CreateLexicalBindings(t0, e, d), ctx, list) BY <1>1, <1>2, <1>23, CallIs
  <1>4. PICK t : t = CreateLexicalBindings(t0, e, d) OBVIOUS
  <1>5. ctx.fn = f /\ ctx.lex = e /\ IsContext(ctx) BY DEF ContextOf, IsContext
  <1> HIDE DEF ctx, d
  <1>6. s.envs.size \in Nat /\ s.objs.size \in Nat BY Sizes
  <1>7. /\ IsState(t0) /\ t0.envs.size = e /\ (\A i \in 1..s.envs.size : E(t0, i) = E(s, i)) /\ IsEnv(t0, e) /\ E(t0, e).kind = "function" /\ E(t0, e).outer = env /\ E(t0, e).thisStatus = "initialized" /\ E(t0, e).this = this
        /\ HasArguments(t0, e, params, args) /\ {"this", "thisStatus"} \subseteq DOMAIN E(t0, e) BY <1>3 DEF Started
  <1>8. Enters(t0, t, e, C, L)
    <2>1. \A x \in C \cup L : x \notin DOMAIN E(t0, e).b BY <1>7 DEF HasArguments, IsFunctionCode
    <2>2. Len(d) \in Nat BY <1>1, Lengths DEF Declares
    <2>3. PICK b : b = BlockDeclare(t0, ctx, d, e) OBVIOUS
    <2>4. CreateLexicalBindings(t0, e, d) = b /\ Enters(t0, b, e, C, L) BY <1>1, <1>7, <2>1, <2>2, <2>3, DeclareAll
    <2> QED BY <1>4, <2>4
  <1>9. /\ IsState(t) /\ t.envs.size = e /\ (\A i \in 1..s.envs.size : E(t, i) = E(s, i)) /\ IsEnv(t, e) /\ E(t, e).kind = "function" /\ E(t, e).outer = env /\ E(t, e).thisStatus = "initialized" /\ E(t, e).this = this
        /\ {"this", "thisStatus"} \subseteq DOMAIN E(t, e) /\ DOMAIN E(t, e).b = DOMAIN E(t0, e).b \cup C \cup L /\ (\A x \in DOMAIN E(t0, e).b : x \notin C \cup L => E(t, e).b[x] = E(t0, e).b[x])
    <2>1. IsState(t) /\ t.envs.size = e /\ IsEnv(t, e) /\ E(t, e) = [E(t0, e) EXCEPT !.b = E(t, e).b] BY <1>7, <1>8 DEF Enters, Only
    <2>2. \A i \in 1..s.envs.size : E(t, i) = E(s, i)
      <3>1. \A i \in 1..s.envs.size : i # e /\ i \in 1..e BY <1>6
      <3> QED BY <1>7, <1>8, <3>1 DEF Enters, Only
    <2>3. E(t, e).kind = "function" /\ E(t, e).outer = env /\ E(t, e).thisStatus = "initialized" /\ E(t, e).this = this /\ {"this", "thisStatus"} \subseteq DOMAIN E(t, e) BY <1>7, <2>1 DEF IsEnv, IsLocal
    <2> QED BY <1>8, <2>1, <2>2, <2>3 DEF Enters
  <1>10. t = [s EXCEPT !.envs = t.envs, !.callers = t.callers] /\ t.objs = s.objs /\ t.envsHeld = s.envsHeld /\ t.realmId = s.realmId /\ t.modules = s.modules
    <2>1. PICK a, c : t0 = [s EXCEPT !.envs = a, !.callers = c] BY <1>3 DEF Started
    <2>2. PICK a : t = [t0 EXCEPT !.envs = a] BY <1>8 DEF Enters, Only
    <2> QED BY <2>1, <2>2 DEF IsState
  <1>11. \A N : \A i \in 1..s.envs.size : SameVars(N, s, t, i) BY <1>9 DEF SameVars
  <1>12. \A g, k, x : IsFixed(s, g, k, x) => IsFixed(t, g, k, x) BY <1>10 DEF IsFixed, HasOwn, IsPlainObject, Stores, IsIn, Own, O
  <1>13. Inside({}, s, t)
    <2>1. t = [s EXCEPT !.objs = t.objs, !.envs = t.envs, !.envsHeld = t.envsHeld, !.callers = t.callers] BY <1>10 DEF IsState
    <2>2. \A g, p, b, c : IsFunction(s, g, p, b, c) => IsFunction(t, g, p, b, c) BY <1>10 DEF IsFunction, IsIn, O
    <2>3. \A g, id : IsBuiltin(s, g, id) => IsBuiltin(t, g, id) BY <1>10 DEF IsBuiltin, IsIn, O
    <2>4. s.envs.size < t.envs.size /\ s.objs.size <= t.objs.size BY <1>6, <1>9, <1>10
    <2> QED BY <1>9, <1>11, <1>12, <2>1, <2>2, <2>3, <2>4 DEF Inside
  <1>14. Local(M, e) /\ e \notin 1..s.envs.size BY <1>6 DEF Local, Within
  <1>15. This(t, e, this) BY <1>9, ThisHere DEF OwnThis, IsEnv
  <1>16. ASSUME NEW i \in 1..Len(params), IsValue(Arg(args, i)) PROVE Var(M, t, e, NameOf(params[i]), Arg(args, i))
    <2>1. NameOf(params[i]) \in DOMAIN E(t0, e).b /\ E(t0, e).b[NameOf(params[i])] = Filled(Arg(args, i)) BY <1>7 DEF HasArguments, Arg
    <2>2. E(t, e).b[NameOf(params[i])] = Filled(Arg(args, i)) /\ NameOf(params[i]) \in DOMAIN E(t, e).b BY <1>9, <2>1 DEF IsFunctionCode
    <2>3. Held(t, e, NameOf(params[i]), Arg(args, i)) BY <1>9, <1>16, <2>2 DEF Held, Filled, IsEnv
    <2> QED BY <1>14, <2>3, VarHere DEF Here, Local
  <1>17. ASSUME NEW x, NEW v, x \notin C \cup L, \A i \in 1..Len(params) : x # NameOf(params[i]), Var(M, s, env, x, v) PROVE Var(M, t, e, x, v)
    <2>1. Var(M, t, env, x, v)
      <3>1. s.envs.size <= t.envs.size BY <1>6, <1>9
      <3> QED BY <1>9, <1>10, <1>11, <1>12, <1>17, <3>1, VarSame
    <2>2. Outside(t, e, x) BY <1>7, <1>9, <1>17 DEF Outside, HasArguments, IsEnv
    <2> QED BY <1>9, <2>1, <2>2, VarAround
  <1>24. DOMAIN E(t, e).b = {NameOf(params[i]) : i \in 1..Len(params)} \cup C \cup L BY <1>7, <1>9 DEF HasArguments
  <1>18. Starting(M, s, f, this, args, params, env, C, L, t, ctx) BY <1>5, <1>24, <1>8, <1>9, <1>10, <1>13, <1>14, <1>15, <1>16, <1>17 DEF Starting, Waits, Enters
  <1>19. IsCallable(s, f) BY DEF IsFunction, IsIn, IsCallable, IsObject, CallableClasses, IsCallableObject
  <1>20. ASSUME NEW u, Inside(M, s, u) PROVE IsState(u) /\ ~IsExiting(u) /\ u.realmId = s.realmId /\ u.envs.size # s.envs.size
    <2>1. PICK a, b, c, g : u = [s EXCEPT !.objs = a, !.envs = b, !.envsHeld = c, !.callers = g] BY <1>20 DEF Inside
    <2>2. u.realmId = s.realmId BY <2>1 DEF IsState
    <2>3. IsState(u) /\ s.envs.size < u.envs.size /\ u.envs.size \in Nat BY <1>20, Sizes DEF Inside
    <2> QED BY <1>6, <2>2, <2>3 DEF IsExiting, IsState
  <1>21. ASSUME NEW u, NEW v, Inside(M, s, u), AllEnd(t, ctx, list, u, v) PROVE Calls(s, f, this, args, Ok(After(s, u), v))
    <2>1. Finishes_StatementListFrom(t, ctx, list, Empty) /\ StatementListFrom(t, ctx, list, Empty) = Returned(u, v) BY <1>21 DEF AllEnd
    <2>2. Finishes_Call(s, f, this, args) /\ Call(s, f, this, args) = [s |-> After(s, u), c |-> CallEnds(Returned(u, v).c)] BY <1>3, <1>4, <1>20, <1>21, <2>1, Outcomes DEF EndsAs
    <2>3. CallEnds(Returned(u, v).c) = NormalCompletion(v) BY Outcomes DEF CallEnds
    <2> QED BY <1>19, <2>2, <2>3 DEF Calls, Ok
  <1>22. ASSUME NEW u, Inside(M, s, u), AllGo(t, ctx, list, u) PROVE Calls(s, f, this, args, Ok(After(s, u), Undefined))
    <2>1. PICK v : Finishes_StatementListFrom(t, ctx, list, Empty) /\ StatementListFrom(t, ctx, list, Empty) = Ok(u, v) BY <1>22 DEF AllGo
    <2>2. Ok(u, v) = Abrupt(Ok(u, v).s, Ok(u, v).c) BY OkIs DEF Ok, Abrupt
    <2>3. Finishes_Call(s, f, this, args) /\ Call(s, f, this, args) = [s |-> After(s, u), c |-> CallEnds(Ok(u, v).c)] BY <1>3, <1>4, <1>20, <1>22, <2>1, <2>2, OkIs DEF EndsAs
    <2>4. CallEnds(Ok(u, v).c) = NormalCompletion(Undefined) BY OkIs DEF CallEnds
    <2> QED BY <1>19, <2>3, <2>4 DEF Calls, Ok
  <1> QED BY <1>18, <1>21, <1>22
LEMMA FunctionIsPlain == \A s, ctx, params, body, env : IsFunction(s, ctx.fn, params, body, env) => IsPlain(s, ctx)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW params, NEW body, NEW env, IsFunction(s, ctx.fn, params, body, env) PROVE IsPlain(s, ctx) OBVIOUS
  <1>1. ctx.fn # Null BY DEF IsFunction, IsIn, Null
  <1> QED BY <1>1 DEF IsPlain, FunctionKindOf, IsFunction
====
