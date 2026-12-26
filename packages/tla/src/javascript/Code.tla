---- MODULE Code ----
\* What can be told from code without running it: what it declares, and that it is of the kind
\* the rules are about.
EXTENDS Folds, Calls

\* Statements that declare no var or function, which would belong to the whole function.
Clean(n) == /\ Finishes_VarDeclaredNames(n) /\ VarDeclaredNames(n) = <<>> /\ Finishes_VarScopedDeclarations(n) /\ VarScopedDeclarations(n) = <<>>
AllClean(l) == IsSeq(l) /\ \A i \in 1..Len(l) : Clean(l[i]) /\ l[i].type \notin FunctionDeclarationTypes /\ l[i].type # "LabelledStatement"
Simple == {"ExpressionStatement", "ReturnStatement", "ThrowStatement", "EmptyStatement", "ContinueStatement", "BreakStatement", "LexicalDeclaration"}
LEMMA SimpleIsClean == \A n : n.type \in Simple => Clean(n)
  <1> SUFFICES ASSUME NEW n, n.type \in Simple PROVE Clean(n) OBVIOUS
  <1>1. Finishes_VarDeclaredNames(n) /\ Finishes_VarScopedDeclarations(n) BY VarDeclaredNames_Finishes, VarScopedDeclarations_Finishes DEF Simple
  <1>2. VarDeclaredNames(n) = <<>> BY <1>1, VarDeclaredNames_Is DEF Simple
  <1>3. VarScopedDeclarations(n) = <<>> BY <1>1, VarScopedDeclarations_Is DEF Simple
  <1> QED BY <1>1, <1>2, <1>3 DEF Clean
LEMMA IfIsClean == \A n : n.type = "IfStatement" /\ Clean(n.Statement_a) /\ (n.Statement_b = None \/ Clean(n.Statement_b)) => Clean(n)
  <1> SUFFICES ASSUME NEW n, n.type = "IfStatement", Clean(n.Statement_a), n.Statement_b = None \/ Clean(n.Statement_b) PROVE Clean(n) OBVIOUS
  <1>1. Finishes_VarDeclaredNames(n) /\ Finishes_VarScopedDeclarations(n)
    BY VarDeclaredNames_Finishes, VarScopedDeclarations_Finishes DEF Clean, Has, Inner_Finishes_VarDeclaredNames, Inner_Finishes_VarScopedDeclarations
  <1>2. <<>> \o <<>> = <<>> OBVIOUS
  <1>3. VarDeclaredNames(n) = <<>> BY <1>1, <1>2, VarDeclaredNames_Is DEF Clean, Has, Inner_VarDeclaredNames
  <1>4. VarScopedDeclarations(n) = <<>> BY <1>1, <1>2, VarScopedDeclarations_Is DEF Clean, Has, Inner_VarScopedDeclarations
  <1> QED BY <1>1, <1>3, <1>4 DEF Clean
LEMMA WhileIsClean == \A n : n.type = "WhileStatement" /\ Clean(n.Statement) => Clean(n)
  <1> SUFFICES ASSUME NEW n, n.type = "WhileStatement", Clean(n.Statement) PROVE Clean(n) OBVIOUS
  <1>1. Finishes_VarDeclaredNames(n) /\ Finishes_VarScopedDeclarations(n)
    BY VarDeclaredNames_Finishes, VarScopedDeclarations_Finishes DEF Clean, Inner_Finishes_VarDeclaredNames, Inner_Finishes_VarScopedDeclarations
  <1>2. VarDeclaredNames(n) = <<>> BY <1>1, VarDeclaredNames_Is DEF Clean, Inner_VarDeclaredNames
  <1>3. VarScopedDeclarations(n) = <<>> BY <1>1, VarScopedDeclarations_Is DEF Clean, Inner_VarScopedDeclarations
  <1> QED BY <1>1, <1>2, <1>3 DEF Clean
LEMMA ListedIs == \A l : IsSeq(l) => List(l) = l /\ DOMAIN l = 1..Len(l)
  <1> SUFFICES ASSUME NEW l, IsSeq(l) PROVE List(l) = l /\ DOMAIN l = 1..Len(l) OBVIOUS
  <1>1. 0 \notin DOMAIN l /\ DOMAIN l = 1..Len(l) BY Lengths
  <1> QED BY <1>1 DEF List, None
LEMMA BlockIsClean == \A n : n.type = "Block" /\ AllClean(n.StatementList) => Clean(n)
  <1> SUFFICES ASSUME NEW n, n.type = "Block", AllClean(n.StatementList) PROVE Clean(n) OBVIOUS
  <1> DEFINE l == n.StatementList
             q == [i \in DOMAIN List(l) |-> VarDeclaredNames(List(l)[i])]
             d == [i \in DOMAIN List(l) |-> VarScopedDeclarations(List(l)[i])]
  <1>1. List(l) = l /\ DOMAIN l = 1..Len(l) /\ Len(l) \in Nat BY ListedIs, Lengths DEF AllClean
  <1>2. \A i \in 1..Len(l) : Clean(l[i]) BY DEF AllClean
  <1>3. IsSeq(q) /\ Len(q) = Len(l) /\ (\A i \in 1..Len(q) : q[i] = <<>>) /\ IsSeq(d) /\ Len(d) = Len(l) /\ \A i \in 1..Len(d) : d[i] = <<>>
    <2>1. q \in [1..Len(l) -> {<<>>}] /\ d \in [1..Len(l) -> {<<>>}] BY <1>1, <1>2 DEF Clean
    <2>2. q \in Seq({<<>>}) /\ Len(q) = Len(l) /\ d \in Seq({<<>>}) /\ Len(d) = Len(l) BY <1>1, <2>1
    <2> QED BY <1>1, <1>2, <2>2 DEF IsSeq, Clean
  <1>4. FoldLeftSeq(q) = <<>> /\ FoldLeftSeq(d) = <<>> BY <1>3, FoldNone
  <1>5. Finishes_VarDeclaredNamesList(l) /\ Finishes_VarScopedDeclarationsList(l)
    BY <1>1, <1>2, VarDeclaredNamesList_Finishes, VarScopedDeclarationsList_Finishes DEF Clean, Inner_Finishes_VarDeclaredNames, Inner_Finishes_VarScopedDeclarations
  <1>6. VarDeclaredNamesList(l) = <<>> /\ VarScopedDeclarationsList(l) = <<>>
    BY <1>4, <1>5, VarDeclaredNamesList_Is, VarScopedDeclarationsList_Is DEF Inner_VarDeclaredNames, Inner_VarScopedDeclarations
  <1>7. Finishes_VarDeclaredNames(n) /\ Finishes_VarScopedDeclarations(n)
    BY <1>5, VarDeclaredNames_Finishes, VarScopedDeclarations_Finishes DEF Inner_Finishes_VarDeclaredNamesList, Inner_Finishes_VarScopedDeclarationsList
  <1>8. VarDeclaredNames(n) = <<>> BY <1>6, <1>7, VarDeclaredNames_Is DEF Inner_VarDeclaredNamesList
  <1>9. VarScopedDeclarations(n) = <<>> BY <1>6, <1>7, VarScopedDeclarations_Is DEF Inner_VarScopedDeclarationsList
  <1> QED BY <1>7, <1>8, <1>9 DEF Clean
LEMMA BodyIsClean == ASSUME NEW body, body.type = "FunctionBody", body.mayUseArguments = FALSE, AllClean(body.FunctionStatementList)
                     PROVE  IsBody(body)
  <1> DEFINE l == body.FunctionStatementList
             q == [i \in DOMAIN List(l) |-> TopLevelVarDeclaredNames(List(l)[i])]
             d == [i \in DOMAIN List(l) |-> TopLevelVarScopedDeclarations(List(l)[i])]
  <1>1. List(l) = l /\ DOMAIN l = 1..Len(l) /\ Len(l) \in Nat BY ListedIs, Lengths DEF AllClean
  <1>2. ASSUME NEW i \in 1..Len(l)
        PROVE  Finishes_TopLevelVarDeclaredNames(l[i]) /\ TopLevelVarDeclaredNames(l[i]) = <<>> /\ Finishes_TopLevelVarScopedDeclarations(l[i]) /\ TopLevelVarScopedDeclarations(l[i]) = <<>>
    <2>1. Finishes_TopLevelVarDeclaredNames(l[i]) /\ Finishes_TopLevelVarScopedDeclarations(l[i])
      BY TopLevelVarDeclaredNames_Finishes, TopLevelVarScopedDeclarations_Finishes DEF AllClean, Clean, Inner_Finishes_VarDeclaredNames, Inner_Finishes_VarScopedDeclarations
    <2> QED BY <2>1, TopLevelVarDeclaredNames_Is, TopLevelVarScopedDeclarations_Is DEF AllClean, Clean, Inner_VarDeclaredNames, Inner_VarScopedDeclarations
  <1>3. IsSeq(q) /\ Len(q) = Len(l) /\ (\A i \in 1..Len(q) : q[i] = <<>>) /\ IsSeq(d) /\ Len(d) = Len(l) /\ \A i \in 1..Len(d) : d[i] = <<>>
    <2>1. q \in [1..Len(l) -> {<<>>}] /\ d \in [1..Len(l) -> {<<>>}] BY <1>1, <1>2
    <2>2. q \in Seq({<<>>}) /\ Len(q) = Len(l) /\ d \in Seq({<<>>}) /\ Len(d) = Len(l) BY <1>1, <2>1
    <2> QED BY <1>1, <1>2, <2>2 DEF IsSeq
  <1>4. FoldLeftSeq(q) = <<>> /\ FoldLeftSeq(d) = <<>> BY <1>3, FoldNone
  <1>5. Finishes_TopLevelVarDeclaredNamesList(l) /\ Finishes_TopLevelVarScopedDeclarationsList(l)
    BY <1>1, <1>2, TopLevelVarDeclaredNamesList_Finishes, TopLevelVarScopedDeclarationsList_Finishes DEF Inner_Finishes_TopLevelVarDeclaredNames, Inner_Finishes_TopLevelVarScopedDeclarations
  <1>6. TopLevelVarDeclaredNamesList(l) = <<>> /\ TopLevelVarScopedDeclarationsList(l) = <<>>
    BY <1>4, <1>5, TopLevelVarDeclaredNamesList_Is, TopLevelVarScopedDeclarationsList_Is DEF Inner_TopLevelVarDeclaredNames, Inner_TopLevelVarScopedDeclarations
  <1>7. Finishes_VarDeclaredNames(body) /\ Finishes_VarScopedDeclarations(body)
    BY <1>5, VarDeclaredNames_Finishes, VarScopedDeclarations_Finishes DEF Inner_Finishes_TopLevelVarDeclaredNamesList, Inner_Finishes_TopLevelVarScopedDeclarationsList
  <1>8. VarDeclaredNames(body) = <<>> BY <1>6, <1>7, VarDeclaredNames_Is DEF Inner_TopLevelVarDeclaredNamesList
  <1>9. VarScopedDeclarations(body) = <<>> BY <1>6, <1>7, VarScopedDeclarations_Is DEF Inner_TopLevelVarScopedDeclarationsList
  <1> QED BY <1>1, <1>8, <1>9 DEF IsBody
LEMMA OneArgument == \A v : IsSeq(<<v>>) /\ Len(<<v>>) = 1 /\ <<v>>[1] = v
  <1> SUFFICES ASSUME NEW v PROVE IsSeq(<<v>>) /\ Len(<<v>>) = 1 /\ <<v>>[1] = v OBVIOUS
  <1>1. <<v>> \in Seq({v}) OBVIOUS
  <1> QED BY <1>1 DEF IsSeq
LEMMA FoldStep == ASSUME NEW q, AreSeqs(q), q # <<>> PROVE FoldLeftSeq(q) = q[1] \o FoldLeftSeq(Tail(q))
  <1>1. IsSeq(q) /\ IsSeq(Tail(q)) /\ Len(q) = Len(Tail(q)) + 1 /\ Len(Tail(q)) \in Nat /\ \A i \in 1..Len(Tail(q)) : Tail(q)[i] = q[i + 1] BY Tails DEF AreSeqs
  <1>2. PICK r, n : r = Tail(q) /\ n = Len(r) /\ n \in Nat /\ IsSeq(r) /\ Len(q) = n + 1 /\ \A i \in 1..n : r[i] = q[i + 1] BY <1>1
  <1>3. PICK a : a = <<q[1]>> /\ IsSeq(a) /\ Len(a) = 1 /\ a[1] = q[1] BY OneArgument
  <1>4. IsSeq(a \o r) /\ Len(a \o r) = 1 + n /\ (a \o r)[1] = q[1] /\ \A i \in 1..n : (a \o r)[1 + i] = r[i] BY <1>2, <1>3, Joined
  <1>5. ASSUME NEW i \in 1..(n + 1) PROVE q[i] = (a \o r)[i]
    <2>1. CASE i = 1 BY <1>4, <2>1
    <2>2. CASE i # 1
      <3>1. PICK j \in 1..n : i = 1 + j /\ i = j + 1
        <4>1. i - 1 \in 1..n /\ i = 1 + (i - 1) /\ i = (i - 1) + 1 BY <1>2, <2>2
        <4> QED BY <4>1
      <3> QED BY <1>2, <1>4, <3>1
    <2> QED BY <2>1, <2>2
  <1>6. n + 1 = 1 + n BY <1>2
  <1>7. q = a \o r BY <1>1, <1>2, <1>4, <1>5, <1>6, SameSeq
  <1>8. AreSeqs(a) /\ AreSeqs(r)
    <2>1. \A i \in 1..n : i + 1 \in 1..(n + 1) BY <1>2
    <2>2. 1 \in 1..(n + 1) BY <1>2
    <2> QED BY <1>2, <1>3, <2>1, <2>2 DEF AreSeqs
  <1> QED BY <1>2, <1>3, <1>7, <1>8, FoldJoins, Small

\* const x = e, let x = e and let x, with one name.
\* What is no function has no name to get from the variable it is the value of.
LEMMA NoFunction == \A n : n.type \notin {"ParenthesizedExpression", "FunctionExpression", "GeneratorExpression", "AsyncGeneratorExpression", "AsyncFunctionExpression", "ClassExpression", "ArrowFunction", "AsyncArrowFunction"} => IsAnonymousFunctionDefinition(n) = FALSE
  BY IsFunctionDefinition_Finishes, IsFunctionDefinition_Is DEF IsAnonymousFunctionDefinition
IsVariable(n) == /\ n.type = "LexicalDeclaration" /\ n.LetOrConst \in {"const", "let"} /\ IsSeq(n.BindingList) /\ Len(n.BindingList) = 1
                 /\ LET b == n.BindingList[1] IN
                    /\ b.type = "LexicalBinding" /\ b.strict = TRUE /\ b.BindingIdentifier # None /\ b.BindingIdentifier.type = "BindingIdentifier"
VarName(n) == n.BindingList[1].BindingIdentifier.name
VarValue(n) == n.BindingList[1].Initializer
IsConst(n) == n.LetOrConst = "const"
LEMMA VariableNames == \A n : IsVariable(n) => BoundNames(n) = <<VarName(n)>>
  <1> SUFFICES ASSUME NEW n, IsVariable(n) PROVE BoundNames(n) = <<VarName(n)>> OBVIOUS
  <1> DEFINE l == n.BindingList
             b == l[1]
             i == b.BindingIdentifier
             q == [k \in DOMAIN List(l) |-> BoundNames(List(l)[k])]
  <1>1. List(l) = l /\ DOMAIN l = 1..1 BY ListedIs DEF IsVariable
  <1>2. Finishes_BoundNames(i) /\ BoundNames(i) = <<VarName(n)>>
    <2>1. Finishes_BoundNames(i) BY BoundNames_Finishes DEF IsVariable, FunctionDeclarationTypes
    <2> QED BY <2>1, BoundNames_Is DEF IsVariable, VarName
  <1>3. Finishes_BoundNames(b) /\ BoundNames(b) = <<VarName(n)>>
    <2>1. Finishes_BoundNames(b) BY <1>2, BoundNames_Finishes DEF IsVariable, FunctionDeclarationTypes, Has, Inner_Finishes_BoundNames
    <2> QED BY <1>2, <2>1, BoundNames_Is DEF IsVariable, Has, Inner_BoundNames
  <1>4. IsSeq(q) /\ Len(q) = 1 /\ q[1] = <<VarName(n)>>
    <2>1. q \in [1..1 -> {<<VarName(n)>>}] BY <1>1, <1>3
    <2>2. q \in Seq({<<VarName(n)>>}) /\ Len(q) = 1 BY <2>1
    <2> QED BY <1>1, <1>3, <2>2 DEF IsSeq
  <1>5. FoldLeftSeq(q) = <<VarName(n)>> BY <1>4, Small
  <1>6. Finishes_BoundNamesList(l) BY <1>1, <1>3, BoundNamesList_Finishes DEF Inner_Finishes_BoundNames
  <1>7. BoundNamesList(l) = <<VarName(n)>> BY <1>5, <1>6, BoundNamesList_Is DEF Inner_BoundNames
  <1>8. Finishes_BoundNames(n) BY <1>6, BoundNames_Finishes DEF IsVariable, FunctionDeclarationTypes, Inner_Finishes_BoundNamesList
  <1> QED BY <1>7, <1>8, BoundNames_Is DEF IsVariable, Inner_BoundNamesList

\* The statements the rules are about.
Statements == {"ExpressionStatement", "ReturnStatement", "ThrowStatement", "EmptyStatement", "ContinueStatement", "BreakStatement", "LexicalDeclaration", "IfStatement", "WhileStatement", "Block", "TryStatement", "ForStatement"}
IsStatement(n) == Clean(n) /\ n.type \in Statements /\ (n.type = "LexicalDeclaration" => IsVariable(n))
LEMMA StatementDeclares == \A n : IsStatement(n) =>
    /\ Finishes_LexicallyScopedDeclarations(n) /\ LexicallyScopedDeclarations(n) = (IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>)
    /\ TopLevelLexicallyScopedDeclarations(n) = (IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>) /\ DeclarationKind(n) = "normal"
  <1> SUFFICES ASSUME NEW n, IsStatement(n)
               PROVE  /\ Finishes_LexicallyScopedDeclarations(n) /\ LexicallyScopedDeclarations(n) = (IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>)
                      /\ TopLevelLexicallyScopedDeclarations(n) = (IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>) /\ DeclarationKind(n) = "normal" OBVIOUS
  <1>1. n.type \in Statements BY DEF IsStatement
  <1>2. Finishes_LexicallyScopedDeclarations(n) BY <1>1, LexicallyScopedDeclarations_Finishes DEF Statements
  <1>3. LexicallyScopedDeclarations(n) = (IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>) BY <1>1, <1>2, LexicallyScopedDeclarations_Is DEF Statements, LexicalDeclarationTypes, FunctionDeclarationTypes
  <1>4. TopLevelLexicallyScopedDeclarations(n) = (IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>) /\ DeclarationKind(n) = "normal"
    BY <1>1 DEF Statements, LexicalDeclarationTypes, TopLevelLexicallyScopedDeclarations, DeclarationKind
  <1> QED BY <1>2, <1>3, <1>4

\* The declarations d declare the constants C and the variables L, each once.
Declares(d, C, L) ==
  /\ IsSeq(d) /\ (\A i \in 1..Len(d) : IsVariable(d[i]) /\ (IF IsConst(d[i]) THEN VarName(d[i]) \in C ELSE VarName(d[i]) \in L))
  /\ (\A x \in C \cup L : \E i \in 1..Len(d) : VarName(d[i]) = x) /\ (\A i, j \in 1..Len(d) : VarName(d[i]) = VarName(d[j]) => i = j) /\ (\A x \in C : x \notin L)
LEMMA DeclaresNone == Declares(<<>>, {}, {}) BY Nil DEF Declares
LEMMA DeclaresMore == ASSUME NEW n, NEW d, NEW C, NEW L, IsVariable(n), Declares(d, C, L), VarName(n) \notin C \cup L
                      PROVE  Declares(<<n>> \o d, IF IsConst(n) THEN C \cup {VarName(n)} ELSE C, IF IsConst(n) THEN L ELSE L \cup {VarName(n)})
  <1> DEFINE m == <<n>> \o d
             x == VarName(n)
  <1>1. IsSeq(m) /\ m # <<>> /\ Head(m) = n /\ Tail(m) = d /\ Len(m) = Len(d) + 1 /\ Len(d) \in Nat BY Cons, Lengths DEF Declares
  <1>2. m[1] = n /\ \A i \in 1..Len(d) : m[i + 1] = d[i] BY <1>1, Tails
  <1> HIDE DEF m
  <1>3. \A i \in 1..Len(m) : i = 1 \/ (i - 1 \in 1..Len(d) /\ (i - 1) + 1 = i /\ m[i] = d[i - 1])
    <2>1. ASSUME NEW i \in 1..Len(m), i # 1 PROVE i - 1 \in 1..Len(d) /\ (i - 1) + 1 = i /\ m[i] = d[i - 1]
      <3>1. i - 1 \in 1..Len(d) /\ (i - 1) + 1 = i BY <1>1, <2>1
      <3> QED BY <1>2, <3>1
    <2> QED BY <2>1
  <1>4. \A i \in 1..Len(d) : VarName(d[i]) \in C \cup L /\ VarName(d[i]) # x BY DEF Declares
  <1>5. ASSUME NEW i \in 1..Len(m) PROVE IsVariable(m[i]) /\ (IF IsConst(m[i]) THEN VarName(m[i]) \in (IF IsConst(n) THEN C \cup {x} ELSE C) ELSE VarName(m[i]) \in (IF IsConst(n) THEN L ELSE L \cup {x}))
    <2>1. CASE i = 1 BY <1>2, <2>1
    <2>2. CASE i # 1 BY <1>3, <2>2 DEF Declares
    <2> QED BY <2>1, <2>2
  <1>6. ASSUME NEW y \in C \cup L \cup {x} PROVE \E i \in 1..Len(m) : VarName(m[i]) = y
    <2>1. CASE y = x
      <3>1. 1 \in 1..Len(m) BY <1>1
      <3> QED BY <1>2, <2>1, <3>1
    <2>2. CASE y # x
      <3>1. PICK i \in 1..Len(d) : VarName(d[i]) = y BY <2>2 DEF Declares
      <3>2. i + 1 \in 1..Len(m) BY <1>1
      <3> QED BY <1>2, <3>1, <3>2
    <2> QED BY <2>1, <2>2
  <1>7. ASSUME NEW i \in 1..Len(m), NEW j \in 1..Len(m), VarName(m[i]) = VarName(m[j]) PROVE i = j
    <2>1. CASE i = 1 /\ j = 1 BY <2>1
    <2>2. CASE i = 1 /\ j # 1 BY <1>2, <1>3, <1>4, <1>7, <2>2
    <2>3. CASE i # 1 /\ j = 1 BY <1>2, <1>3, <1>4, <1>7, <2>3
    <2>4. CASE i # 1 /\ j # 1
      <3>1. i - 1 = j - 1 BY <1>3, <1>7, <2>4 DEF Declares
      <3> QED BY <1>3, <2>4, <3>1
    <2> QED BY <2>1, <2>2, <2>3, <2>4
  <1> QED BY <1>1, <1>5, <1>6, <1>7 DEF Declares, m

\* Code: statements that together declare the constants C and the variables L.
Declarations(l) == LexicallyScopedDeclarationsList(l)
IsCode(l, C, L) == IsSeq(l) /\ (\A i \in 1..Len(l) : IsStatement(l[i])) /\ Declares(Declarations(l), C, L) /\ TopLevelLexicallyScopedDeclarationsList(l) = Declarations(l)
LEMMA DeclarationsStep == ASSUME NEW l, IsSeq(l), \A i \in 1..Len(l) : IsStatement(l[i])
                          PROVE  /\ l = <<>> => Declarations(l) = <<>> /\ TopLevelLexicallyScopedDeclarationsList(l) = <<>>
                                 /\ l # <<>> => /\ Declarations(l) = (IF Head(l).type = "LexicalDeclaration" THEN <<Head(l)>> ELSE <<>>) \o Declarations(Tail(l))
                                                /\ TopLevelLexicallyScopedDeclarationsList(l) = (IF Head(l).type = "LexicalDeclaration" THEN <<Head(l)>> ELSE <<>>) \o TopLevelLexicallyScopedDeclarationsList(Tail(l))
  <1> DEFINE D(n) == IF n.type = "LexicalDeclaration" THEN <<n>> ELSE <<>>
             Of(m) == [i \in 1..Len(m) |-> D(m[i])]
             All(m) == IsSeq(m) /\ \A i \in 1..Len(m) : IsStatement(m[i])
  <1>1. ASSUME NEW m, All(m)
        PROVE  AreSeqs(Of(m)) /\ Len(Of(m)) = Len(m) /\ Declarations(m) = FoldLeftSeq(Of(m)) /\ TopLevelLexicallyScopedDeclarationsList(m) = FoldLeftSeq(Of(m))
    <2>1. List(m) = m /\ DOMAIN m = 1..Len(m) /\ Len(m) \in Nat BY <1>1, ListedIs, Lengths
    <2>2. \A i \in 1..Len(m) : IsSeq(D(m[i])) BY Nil, OneArgument
    <2>3. IsSeq(Of(m)) /\ Len(Of(m)) = Len(m) /\ \A i \in 1..Len(m) : Of(m)[i] = D(m[i])
      <3> DEFINE S == {D(m[i]) : i \in 1..Len(m)}
      <3>1. Of(m) \in [1..Len(m) -> S] OBVIOUS
      <3>2. Of(m) \in Seq(S) /\ Len(Of(m)) = Len(m) BY <2>1, <3>1
      <3> QED BY <3>2 DEF IsSeq
    <2>4. [i \in DOMAIN List(m) |-> LexicallyScopedDeclarations(List(m)[i])] = Of(m) /\ [i \in DOMAIN List(m) |-> TopLevelLexicallyScopedDeclarations(List(m)[i])] = Of(m) BY <1>1, <2>1, StatementDeclares
    <2>5. Finishes_LexicallyScopedDeclarationsList(m) BY <1>1, <2>1, StatementDeclares, LexicallyScopedDeclarationsList_Finishes DEF Inner_Finishes_LexicallyScopedDeclarations
    <2>6. Declarations(m) = FoldLeftSeq(Of(m)) BY <2>4, <2>5, LexicallyScopedDeclarationsList_Is DEF Declarations, Inner_LexicallyScopedDeclarations
    <2>7. TopLevelLexicallyScopedDeclarationsList(m) = FoldLeftSeq(Of(m)) BY <2>4 DEF TopLevelLexicallyScopedDeclarationsList, ConcatMap
    <2> QED BY <2>2, <2>3, <2>6, <2>7 DEF AreSeqs
  <1>2. CASE l = <<>>
    <2>1. All(<<>>) BY Nil
    <2>2. AreSeqs(Of(<<>>)) /\ Len(Of(<<>>)) = 0 BY <1>1, <2>1, Nil
    <2>3. Of(<<>>) = <<>> BY <2>2, Lengths DEF AreSeqs
    <2> QED BY <1>1, <1>2, <2>1, <2>3, Small
  <1>3. CASE l # <<>>
    <2>1. PICK t, n : t = Tail(l) /\ n = Len(t) /\ n \in Nat /\ IsSeq(t) /\ Len(l) = n + 1 /\ Head(l) = l[1] /\ \A i \in 1..n : t[i] = l[i + 1] /\ i + 1 \in 1..(n + 1) BY <1>3, Tails
    <2>2. All(t) BY <2>1
    <2>3. PICK q : q = Of(l) OBVIOUS
    <2>4. PICK p : p = Of(t) OBVIOUS
    <2>5. AreSeqs(q) /\ Len(q) = n + 1 /\ (\A i \in 1..(n + 1) : q[i] = D(l[i])) /\ Declarations(l) = FoldLeftSeq(q) /\ TopLevelLexicallyScopedDeclarationsList(l) = FoldLeftSeq(q) BY <1>1, <2>1, <2>3
    <2>6. AreSeqs(p) /\ Len(p) = n /\ (\A i \in 1..n : p[i] = D(t[i])) /\ Declarations(t) = FoldLeftSeq(p) /\ TopLevelLexicallyScopedDeclarationsList(t) = FoldLeftSeq(p) BY <1>1, <2>1, <2>2, <2>4
    <2>7. q # <<>> /\ IsSeq(Tail(q)) /\ Len(Tail(q)) = n /\ \A i \in 1..n : Tail(q)[i] = q[i + 1]
      <3>1. q # <<>> BY <2>1, <2>5, Lengths DEF AreSeqs
      <3>2. IsSeq(Tail(q)) /\ Len(q) = Len(Tail(q)) + 1 /\ Len(Tail(q)) \in Nat /\ \A i \in 1..Len(Tail(q)) : Tail(q)[i] = q[i + 1] BY <2>5, <3>1, Tails DEF AreSeqs
      <3>3. Len(Tail(q)) = n BY <2>1, <2>5, <3>2
      <3> QED BY <3>1, <3>2, <3>3
    <2>8. Tail(q) = p BY <2>1, <2>5, <2>6, <2>7, SameSeq DEF AreSeqs
    <2>9. FoldLeftSeq(q) = D(l[1]) \o FoldLeftSeq(p)
      <3>1. 1 \in 1..(n + 1) BY <2>1
      <3> QED BY <2>5, <2>7, <2>8, <3>1, FoldStep
    <2> QED BY <1>3, <2>1, <2>5, <2>6, <2>9
  <1> QED BY <1>2, <1>3
LEMMA CodeNone == IsCode(<<>>, {}, {}) BY Nil, DeclarationsStep, DeclaresNone DEF IsCode
LEMMA CodeMore == ASSUME NEW l, NEW C, NEW L, IsSeq(l), l # <<>>, IsStatement(Head(l)), IsCode(Tail(l), C, L)
                  PROVE  /\ Head(l).type # "LexicalDeclaration" => IsCode(l, C, L)
                         /\ Head(l).type = "LexicalDeclaration" /\ VarName(Head(l)) \notin C \cup L =>
                              IsCode(l, IF IsConst(Head(l)) THEN C \cup {VarName(Head(l))} ELSE C, IF IsConst(Head(l)) THEN L ELSE L \cup {VarName(Head(l))})
  <1>1. IsSeq(Tail(l)) /\ Len(l) = Len(Tail(l)) + 1 /\ Len(Tail(l)) \in Nat /\ Head(l) = l[1] /\ \A i \in 1..Len(Tail(l)) : Tail(l)[i] = l[i + 1] BY Tails
  <1>2. ASSUME NEW i \in 1..Len(l) PROVE IsStatement(l[i])
    <2>1. CASE i = 1 BY <1>1, <2>1
    <2>2. CASE i # 1
      <3>1. i - 1 \in 1..Len(Tail(l)) /\ (i - 1) + 1 = i BY <1>1, <2>2
      <3>2. l[i] = Tail(l)[i - 1] BY <1>1, <3>1
      <3> QED BY <3>1, <3>2 DEF IsCode
    <2> QED BY <2>1, <2>2
  <1>3. /\ Declarations(l) = (IF Head(l).type = "LexicalDeclaration" THEN <<Head(l)>> ELSE <<>>) \o Declarations(Tail(l))
        /\ TopLevelLexicallyScopedDeclarationsList(l) = Declarations(l)
    BY <1>2, DeclarationsStep DEF IsCode
  <1>4. <<>> \o Declarations(Tail(l)) = Declarations(Tail(l)) BY DEF IsCode, Declares, IsSeq
  <1>5. CASE Head(l).type # "LexicalDeclaration" BY <1>2, <1>3, <1>4, <1>5 DEF IsCode
  <1>6. CASE Head(l).type = "LexicalDeclaration" /\ VarName(Head(l)) \notin C \cup L
    <2>1. IsVariable(Head(l)) BY <1>6 DEF IsStatement
    <2>2. Declares(<<Head(l)>> \o Declarations(Tail(l)), IF IsConst(Head(l)) THEN C \cup {VarName(Head(l))} ELSE C, IF IsConst(Head(l)) THEN L ELSE L \cup {VarName(Head(l))}) BY <1>6, <2>1, DeclaresMore DEF IsCode
    <2>3. Declarations(l) = <<Head(l)>> \o Declarations(Tail(l)) BY <1>3, <1>6
    <2> HIDE DEF Declarations
    <2> QED BY <1>2, <1>3, <1>6, <2>2, <2>3 DEF IsCode
  <1> QED BY <1>5, <1>6
LEMMA CodeConst == ASSUME NEW l, NEW C, NEW L, NEW x, NEW D, IsSeq(l), l # <<>>, IsVariable(Head(l)), IsStatement(Head(l)), IsConst(Head(l)) = TRUE, VarName(Head(l)) = x, IsCode(Tail(l), C, L), x \notin C, x \notin L, D = C \cup {x}
                   PROVE  IsCode(l, D, L) BY CodeMore DEF IsVariable
LEMMA CodeLet == ASSUME NEW l, NEW C, NEW L, NEW x, NEW D, IsSeq(l), l # <<>>, IsVariable(Head(l)), IsStatement(Head(l)), IsConst(Head(l)) = FALSE, VarName(Head(l)) = x, IsCode(Tail(l), C, L), x \notin C, x \notin L, D = L \cup {x}
                 PROVE  IsCode(l, C, D) BY CodeMore DEF IsVariable
LEMMA CodeIsClean == \A l, C, L : IsCode(l, C, L) => AllClean(l) /\ HasUsing(l) = FALSE /\ List(l) = l
  <1> SUFFICES ASSUME NEW l, NEW C, NEW L, IsCode(l, C, L) PROVE AllClean(l) /\ HasUsing(l) = FALSE /\ List(l) = l OBVIOUS
  <1>1. IsSeq(l) /\ \A i \in 1..Len(l) : IsStatement(l[i]) BY DEF IsCode
  <1>2. AllClean(l) BY <1>1 DEF AllClean, IsStatement, Statements, FunctionDeclarationTypes
  <1>3. List(l) = l /\ DOMAIN l = 1..Len(l) BY <1>1, ListedIs
  <1> QED BY <1>1, <1>2, <1>3, StatementDeclares DEF HasUsing
\* Which statements are of that kind.
\* A try with one of catch and finally, or both.
LEMMA CatchIsClean == \A n : n.type = "Catch" /\ Clean(n.Block) => Clean(n)
  <1> SUFFICES ASSUME NEW n, n.type = "Catch", Clean(n.Block) PROVE Clean(n) OBVIOUS
  <1>1. Finishes_VarDeclaredNames(n) BY VarDeclaredNames_Finishes DEF Clean, Inner_Finishes_VarDeclaredNames
  <1>2. VarDeclaredNames(n) = <<>> BY <1>1, VarDeclaredNames_Is DEF Clean, Inner_VarDeclaredNames
  <1>3. Finishes_VarScopedDeclarations(n) BY VarScopedDeclarations_Finishes DEF Clean, Inner_Finishes_VarScopedDeclarations
  <1>4. VarScopedDeclarations(n) = <<>> BY <1>3, VarScopedDeclarations_Is DEF Clean, Inner_VarScopedDeclarations
  <1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Clean
LEMMA TryIsClean == \A n : n.type = "TryStatement" /\ Clean(n.Block) /\ (n.Catch = None \/ Clean(n.Catch)) /\ (n.Finally = None \/ Clean(n.Finally)) => Clean(n)
  <1> SUFFICES ASSUME NEW n, n.type = "TryStatement", Clean(n.Block), n.Catch = None \/ Clean(n.Catch), n.Finally = None \/ Clean(n.Finally) PROVE Clean(n) OBVIOUS
  <1>0. (<<>> \o <<>>) \o <<>> = <<>> /\ <<>> \o <<>> = <<>> OBVIOUS
  <1>1. Finishes_VarDeclaredNames(n) BY VarDeclaredNames_Finishes DEF Clean, Has, Inner_Finishes_VarDeclaredNames
  <1>2. VarDeclaredNames(n) = <<>>
    <2>1. (IF Has(n.Catch) THEN Inner_VarDeclaredNames(n.Catch) ELSE <<>>) = <<>> /\ (IF Has(n.Finally) THEN Inner_VarDeclaredNames(n.Finally) ELSE <<>>) = <<>> /\ Inner_VarDeclaredNames(n.Block) = <<>> BY DEF Clean, Has, Inner_VarDeclaredNames
    <2> QED BY <1>0, <1>1, <2>1, VarDeclaredNames_Is
  <1>3. Finishes_VarScopedDeclarations(n) BY VarScopedDeclarations_Finishes DEF Clean, Has, Inner_Finishes_VarScopedDeclarations
  <1>4. VarScopedDeclarations(n) = <<>>
    <2>1. (IF Has(n.Catch) THEN Inner_VarScopedDeclarations(n.Catch) ELSE <<>>) = <<>> /\ (IF Has(n.Finally) THEN Inner_VarScopedDeclarations(n.Finally) ELSE <<>>) = <<>> /\ Inner_VarScopedDeclarations(n.Block) = <<>> BY DEF Clean, Has, Inner_VarScopedDeclarations
    <2> QED BY <1>0, <1>3, <2>1, VarScopedDeclarations_Is
  <1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Clean
LEMMA TryIsStatement == \A n : n.type = "TryStatement" /\ IsStatement(n.Block) /\ (n.Catch = None \/ (n.Catch.type = "Catch" /\ IsStatement(n.Catch.Block))) /\ (n.Finally = None \/ IsStatement(n.Finally)) => IsStatement(n)
  BY CatchIsClean, TryIsClean DEF IsStatement, Statements
LEMMA SimpleIsStatement == \A n : n.type \in Simple \ {"LexicalDeclaration"} => IsStatement(n) BY SimpleIsClean DEF IsStatement, Simple, Statements
LEMMA VariableIsStatement == \A n : IsVariable(n) => IsStatement(n) BY SimpleIsClean DEF IsStatement, Simple, Statements, IsVariable
LEMMA IfIsStatement == \A n : n.type = "IfStatement" /\ IsStatement(n.Statement_a) /\ (n.Statement_b = None \/ IsStatement(n.Statement_b)) => IsStatement(n) BY IfIsClean DEF IsStatement, Statements
LEMMA WhileIsStatement == \A n : n.type = "WhileStatement" /\ IsStatement(n.Statement) => IsStatement(n) BY WhileIsClean DEF IsStatement, Statements
LEMMA BlockIsStatement == \A n, C, L : n.type = "Block" /\ IsCode(n.StatementList, C, L) => IsStatement(n) BY BlockIsClean, CodeIsClean DEF IsStatement, Statements
\* A function with plain parameters, and code that declares C and L.
IsFunctionCode(params, body, C, L) ==
  /\ AreParameters(params) /\ body.type = "FunctionBody" /\ body.mayUseArguments = FALSE /\ IsCode(body.FunctionStatementList, C, L)
  /\ \A i \in 1..Len(params) : NameOf(params[i]) \notin C \cup L
LEMMA FunctionCode == \A params, body, C, L : IsFunctionCode(params, body, C, L) =>
                        /\ IsBody(body) /\ LexicallyScopedDeclarations(body) = Declarations(body.FunctionStatementList) /\ HasUsing(body.FunctionStatementList) = FALSE
                        /\ Declares(LexicallyScopedDeclarations(body), C, L)
  <1> SUFFICES ASSUME NEW params, NEW body, NEW C, NEW L, IsFunctionCode(params, body, C, L)
               PROVE  /\ IsBody(body) /\ LexicallyScopedDeclarations(body) = Declarations(body.FunctionStatementList) /\ HasUsing(body.FunctionStatementList) = FALSE
                      /\ Declares(LexicallyScopedDeclarations(body), C, L) OBVIOUS
  <1>1. IsBody(body) /\ HasUsing(body.FunctionStatementList) = FALSE BY BodyIsClean, CodeIsClean DEF IsFunctionCode
  <1>2. Finishes_LexicallyScopedDeclarations(body) BY LexicallyScopedDeclarations_Finishes DEF IsFunctionCode, LexicalDeclarationTypes, FunctionDeclarationTypes
  <1>3. LexicallyScopedDeclarations(body) = Declarations(body.FunctionStatementList) BY <1>2, LexicallyScopedDeclarations_Is DEF IsFunctionCode, IsCode, LexicalDeclarationTypes, FunctionDeclarationTypes
  <1> QED BY <1>1, <1>3 DEF IsFunctionCode, IsCode
====
