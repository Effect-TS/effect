---- MODULE Numbers ----
\* Whole numbers, and what operators do with them.
EXTENDS Runs

\* The spec has integers for these. For others it has the digits of a double.
IsWhole(k) == k \in Int /\ -1073741824 < k /\ k < 1073741824
LEMMA WholeIs == \A k : IsWhole(k) => IntV(k) = [type |-> "number", value |-> [k |-> "int", neg |-> k < 0, i |-> k, m |-> <<>>, e |-> 0]]
  BY DEF IsWhole, IntV, Num, NumFromInt, NumIntNum, MkNum, IntLimit
LEMMA WholeValue == \A k : IsWhole(k) => IsValue(IntV(k)) /\ IntV(k).type = "number" /\ IntV(k).value = NumFromInt(k) BY WholeIs DEF IsValue, IntV, Num
LEMMA WholeNumber == \A k : IsWhole(k) => IntV(k).value = [k |-> "int", neg |-> k < 0, i |-> k, m |-> <<>>, e |-> 0]
  <1> SUFFICES ASSUME NEW k, IsWhole(k) PROVE IntV(k).value = [k |-> "int", neg |-> k < 0, i |-> k, m |-> <<>>, e |-> 0] OBVIOUS
  <1>1. NumFromInt(k) = NumIntNum(k) BY DEF IsWhole, NumFromInt, IntLimit
  <1>2. IntV(k).value = NumFromInt(k) BY DEF IntV, Num
  <1> QED BY <1>1, <1>2 DEF NumIntNum, MkNum
LEMMA WholeEqual == \A a, b : IsWhole(a) /\ IsWhole(b) => IsStrictlyEqual(IntV(a), IntV(b)) = (a = b)
  <1> SUFFICES ASSUME NEW a, NEW b, IsWhole(a), IsWhole(b) PROVE IsStrictlyEqual(IntV(a), IntV(b)) = (a = b) OBVIOUS
  <1>1. IntV(a).value.i = a /\ IntV(b).value.i = b /\ IntV(a).value.k = "int" /\ IntV(b).value.k = "int" /\ IntV(a).type = "number" /\ IntV(b).type = "number" BY WholeIs
  <1> QED BY <1>1 DEF IsStrictlyEqual, NumEqual, NumIsZero
THEOREM GivesNumber == \A s, ctx, n : n.type = "NumericLiteral" /\ IsValue(n.value) => Gives(s, ctx, n, s, n.value)
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, n.type = "NumericLiteral", IsValue(n.value) PROVE Gives(s, ctx, n, s, n.value) OBVIOUS
  <1>1. Finishes_Evaluate(s, ctx, n) BY Evaluate_Finishes
  <1>2. Evaluate(s, ctx, n) = Ok(s, n.value) BY <1>1, Evaluate_Is
  <1> QED BY <1>1, <1>2, GivesPlain

\* a op b, once both are numbers.
LEMMA Operates == ASSUME NEW ctx, NEW t, NEW a, NEW op, NEW right, NEW u, NEW b, a.type = "number", Gives(t, ctx, right, u, b), b.type = "number"
                  PROVE  Finishes_BinaryLeftThen(ctx, op, right, Ok(t, a)) /\ BinaryLeftThen(ctx, op, right, Ok(t, a)) = Ok(u, Num(NumberOperation(a.value, op, b.value)))
  <1> DEFINE x == Num(NumberOperation(a.value, op, b.value))
  <1> HIDE DEF x
  <1>1. Finishes_ApplyStringOrNumericBinaryOperator(u, a, op, b) BY ApplyStringOrNumericBinaryOperator_Finishes DEF IsNumber
  <1>2. ApplyStringOrNumericBinaryOperator(u, a, op, b) = Ok(u, x) BY <1>1, ApplyStringOrNumericBinaryOperator_Is DEF IsNumber, x
  <1>3. Finishes_BinaryRightThen(a, op, Ok(u, b)) BY <1>1, OkIs, BinaryRightThen_Finishes DEF Inner_Finishes_ApplyStringOrNumericBinaryOperator
  <1>4. BinaryRightThen(a, op, Ok(u, b)) = Ok(u, x) BY <1>2, <1>3, OkIs, BinaryRightThen_Is DEF Inner_ApplyStringOrNumericBinaryOperator
  <1>5. Finishes_BinaryLeftThen(ctx, op, right, Ok(t, a)) BY <1>3, OkIs, GivesRun, BinaryLeftThen_Finishes DEF Inner_Finishes_BinaryRightThen
  <1>6. BinaryLeftThen(ctx, op, right, Ok(t, a)) = Ok(u, x) BY <1>4, <1>5, OkIs, GivesRun, BinaryLeftThen_Is DEF Inner_BinaryRightThen
  <1> QED BY <1>5, <1>6 DEF x
\* a - b
LEMMA Subtracts == \A a, b : IsWhole(a) /\ IsWhole(b) /\ IsWhole(a - b) => Num(NumberOperation(IntV(a).value, "-", IntV(b).value)) = IntV(a - b)
  <1> SUFFICES ASSUME NEW a, NEW b, IsWhole(a), IsWhole(b), IsWhole(a - b) PROVE Num(NumSub(IntV(a).value, IntV(b).value)) = IntV(a - b) BY DEF NumberOperation
  <1>1. IntV(a).value = [k |-> "int", neg |-> a < 0, i |-> a, m |-> <<>>, e |-> 0] /\ IntV(b).value = [k |-> "int", neg |-> b < 0, i |-> b, m |-> <<>>, e |-> 0] BY WholeNumber
  <1>2. CASE b = 0
    <2>1. NumUnaryMinus(IntV(b).value) = [k |-> "nzero", neg |-> TRUE, i |-> 0, m |-> <<>>, e |-> 0] BY <1>1, <1>2 DEF NumUnaryMinus, NegZero, MkNum
    <2>2. NumAdd(IntV(a).value, NumUnaryMinus(IntV(b).value)) = IntV(a).value BY <1>1, <2>1 DEF NumAdd, NumIsZero, PosZero, MkNum
    <2>3. a - b = a BY <1>2 DEF IsWhole
    <2> QED BY <2>2, <2>3, WholeValue DEF NumSub, NumSubtract, IntV
  <1>3. CASE b # 0
    <2>1. NumUnaryMinus(IntV(b).value).k = "int" /\ NumUnaryMinus(IntV(b).value).i = -b BY <1>1, <1>3 DEF NumUnaryMinus, NumIntNum, MkNum
    <2>2. NumAdd(IntV(a).value, NumUnaryMinus(IntV(b).value)) = NumFromInt(a + (-b)) BY <1>1, <2>1 DEF NumAdd
    <2>3. a + (-b) = a - b BY DEF IsWhole
    <2> QED BY <2>2, <2>3 DEF NumSub, NumSubtract, IntV
  <1> QED BY <1>2, <1>3
THEOREM GivesLess == \A s, ctx, n, t, a, u, b : n.type = "AdditiveExpression" /\ n.operator = "-" /\ Gives(s, ctx, n.AdditiveExpression, t, IntV(a)) /\ Gives(t, ctx, n.MultiplicativeExpression, u, IntV(b))
                                                /\ IsWhole(a) /\ IsWhole(b) /\ IsWhole(a - b) => Gives(s, ctx, n, u, IntV(a - b))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW a, NEW u, NEW b, n.type = "AdditiveExpression", n.operator = "-", Gives(s, ctx, n.AdditiveExpression, t, IntV(a)), Gives(t, ctx, n.MultiplicativeExpression, u, IntV(b)),
                      IsWhole(a), IsWhole(b), IsWhole(a - b) PROVE Gives(s, ctx, n, u, IntV(a - b)) OBVIOUS
  <1>1. Finishes_BinaryLeftThen(ctx, "-", n.MultiplicativeExpression, Ok(t, IntV(a))) /\ BinaryLeftThen(ctx, "-", n.MultiplicativeExpression, Ok(t, IntV(a))) = Ok(u, IntV(a - b)) BY WholeValue, Operates, Subtracts
  <1>2. Finishes_Evaluate(s, ctx, n) BY <1>1, GivesRun, Evaluate_Finishes DEF Inner_Finishes_BinaryLeftThen
  <1>3. Evaluate(s, ctx, n) = Ok(u, IntV(a - b)) BY <1>1, <1>2, GivesRun, Evaluate_Is DEF Inner_BinaryLeftThen
  <1> QED BY <1>2, <1>3, WholeValue, GivesPlain

\* a & b, for the masks of the lowest bits.
LEMMA NoBits == \A n \in Nat : Finishes_BitwiseInt("and", n, 0) /\ BitwiseInt("and", n, 0) = 0
  <1> DEFINE Good == {m \in Nat : \A n \in 0..m : Finishes_BitwiseInt("and", n, 0) /\ BitwiseInt("and", n, 0) = 0}
  <1>1. Finishes_BitwiseInt("and", 0, 0) /\ BitwiseInt("and", 0, 0) = 0
    <2>1. Finishes_BitwiseInt("and", 0, 0) BY BitwiseInt_Finishes
    <2> QED BY <2>1, BitwiseInt_Is
  <1>2. 0 \in Good BY <1>1
  <1>3. ASSUME NEW m \in Good PROVE m + 1 \in Good
    <2>1. ASSUME NEW n, n = m + 1 PROVE Finishes_BitwiseInt("and", n, 0) /\ BitwiseInt("and", n, 0) = 0
      <3>1. n \div 2 \in 0..m /\ 0 \div 2 = 0 /\ n \in Nat /\ (n % 2) \in Int /\ 0 % 2 = 0 /\ n # 0 BY <2>1
      <3>2. Finishes_BitwiseInt("and", n \div 2, 0) /\ BitwiseInt("and", n \div 2, 0) = 0 BY <3>1
      <3>3. Finishes_BitwiseInt("and", n, 0) BY <3>1, <3>2, BitwiseInt_Finishes DEF Inner_Finishes_BitwiseInt
      <3>4. BitwiseInt("and", n, 0) = 2 * BitwiseInt("and", n \div 2, 0) + (n % 2) * 0 BY <3>1, <3>3, BitwiseInt_Is DEF Inner_BitwiseInt
      <3> QED BY <3>1, <3>2, <3>3, <3>4
    <2>2. m + 1 \in Nat /\ \A n \in 0..(m + 1) : n \in 0..m \/ n = m + 1 OBVIOUS
    <2> QED BY <2>1, <2>2
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1> QED BY <1>4
\* Keeps(b, q): a & b is a % q.
Keeps(b, q) == \A n \in Nat : Finishes_BitwiseInt("and", n, b) /\ BitwiseInt("and", n, b) = n % q
LEMMA Halves == \A n, b \in Nat : \A c : c = 2 * b + 1 => n \div 2 \in Nat /\ (n % 2) \in Int /\ c \div 2 = b /\ c % 2 = 1 /\ c # 0
  <1>1. ASSUME NEW n \in Nat, NEW b \in Nat PROVE n \div 2 \in Nat /\ (n % 2) \in Int /\ (2 * b + 1) \div 2 = b /\ (2 * b + 1) % 2 = 1 /\ 2 * b + 1 # 0 OBVIOUS
  <1> QED BY <1>1
LEMMA KeepsMore == ASSUME NEW b \in Nat, NEW q \in Nat, NEW c \in Nat, NEW p \in Nat, q > 0, Keeps(b, q), c = 2 * b + 1, p = 2 * q, \A n \in Nat : 2 * ((n \div 2) % q) + (n % 2) = n % p PROVE Keeps(c, p)
  <1>1. ASSUME NEW n \in Nat PROVE Finishes_BitwiseInt("and", n, c) /\ BitwiseInt("and", n, c) = n % p
    <2>1. n \div 2 \in Nat /\ c \div 2 = b /\ c % 2 = 1 /\ c # 0 /\ (n % 2) \in Int BY Halves
    <2>2. Finishes_BitwiseInt("and", n \div 2, b) /\ BitwiseInt("and", n \div 2, b) = (n \div 2) % q BY <2>1 DEF Keeps
    <2>3. Finishes_BitwiseInt("and", n, c) BY <2>1, <2>2, BitwiseInt_Finishes DEF Inner_Finishes_BitwiseInt
    <2>4. BitwiseInt("and", n, c) = 2 * BitwiseInt("and", n \div 2, b) + (n % 2) * 1 BY <2>1, <2>3, BitwiseInt_Is DEF Inner_BitwiseInt
    <2>5. (n % 2) * 1 = n % 2 BY <2>1
    <2>6. BitwiseInt("and", n, c) = 2 * ((n \div 2) % q) + (n % 2) BY <2>2, <2>4, <2>5
    <2>7. 2 * ((n \div 2) % q) + (n % 2) = n % p OBVIOUS
    <2> QED BY <2>3, <2>6, <2>7
  <1> QED BY <1>1 DEF Keeps
LEMMA KeepsFive == Keeps(31, 32)
  <1>1. Keeps(0, 1) BY NoBits DEF Keeps
  <1>2. Keeps(1, 2)
    <2>1. \A n \in Nat : 2 * ((n \div 2) % 1) + (n % 2) = n % 2 OBVIOUS
    <2>2. 1 = 2 * 0 + 1 /\ 2 = 2 * 1 /\ 0 \in Nat /\ 1 \in Nat /\ 1 > 0 OBVIOUS
    <2> QED BY <1>1, <2>1, <2>2, KeepsMore
  <1>3. Keeps(3, 4)
    <2>1. ASSUME NEW n \in Nat PROVE 2 * ((n \div 2) % 2) + (n % 2) = n % 4
      <3>1. PICK d, e : d = n \div 4 /\ e = n % 4 OBVIOUS
      <3>2. d \in Nat /\ e \in 0..3 /\ n = 4 * d + e /\ n % 4 = e
        <4>1. n \div 4 \in Nat OBVIOUS
        <4>2. n % 4 \in 0..3 OBVIOUS
        <4>3. n = 4 * (n \div 4) + (n % 4) OBVIOUS
        <4> QED BY <3>1, <4>1, <4>2, <4>3
      <3>3. n \div 2 = 2 * d + (e \div 2) /\ n % 2 = e % 2 BY <3>2
      <3>4. e \div 2 \in 0..1 BY <3>2
      <3>5. 2 * (e \div 2) + (e % 2) = e BY <3>2
      <3>6. \A f \in 0..1 : (2 * d + f) % 2 = f BY <3>2
      <3> QED BY <3>2, <3>3, <3>4, <3>5, <3>6
    <2>2. 3 = 2 * 1 + 1 /\ 4 = 2 * 2 /\ 1 \in Nat /\ 2 \in Nat /\ 2 > 0 OBVIOUS
    <2> QED BY <1>2, <2>1, <2>2, KeepsMore
  <1>4. Keeps(7, 8)
    <2>1. \A n \in Nat : 2 * ((n \div 2) % 4) + (n % 2) = n % 8 OBVIOUS
    <2>2. 7 = 2 * 3 + 1 /\ 8 = 2 * 4 /\ 3 \in Nat /\ 4 \in Nat /\ 4 > 0 OBVIOUS
    <2> QED BY <1>3, <2>1, <2>2, KeepsMore
  <1>5. Keeps(15, 16)
    <2>1. \A n \in Nat : 2 * ((n \div 2) % 8) + (n % 2) = n % 16 OBVIOUS
    <2>2. 15 = 2 * 7 + 1 /\ 16 = 2 * 8 /\ 7 \in Nat /\ 8 \in Nat /\ 8 > 0 OBVIOUS
    <2> QED BY <1>4, <2>1, <2>2, KeepsMore
  <1>6. \A n \in Nat : 2 * ((n \div 2) % 16) + (n % 2) = n % 32 OBVIOUS
  <1>7. 31 = 2 * 15 + 1 /\ 32 = 2 * 16 /\ 15 \in Nat /\ 16 \in Nat /\ 16 > 0 OBVIOUS
  <1> QED BY <1>5, <1>6, <1>7, KeepsMore
LEMMA Masks == \A a \in Nat : IsWhole(a) => Num(NumberOperation(IntV(a).value, "&", IntV(31).value)) = IntV(a % 32)
  <1> SUFFICES ASSUME NEW a \in Nat, IsWhole(a) PROVE Num(NumBitwise("and", IntV(a).value, IntV(31).value)) = IntV(a % 32) BY DEF NumberOperation, NumAnd, NumBitwiseAND
  <1>1. IntV(a).value.k = "int" /\ IntV(a).value.i = a /\ IntV(31).value.k = "int" /\ IntV(31).value.i = 31 BY WholeNumber DEF IsWhole
  <1> DEFINE h == (a \div 65536) % 65536
             l == a % 65536
  <1>2. Uint32Halves(IntV(a).value) = <<h, l>> /\ Uint32Halves(IntV(31).value) = <<0, 31>> BY <1>1 DEF Uint32Halves
  <1>3. h \in Nat /\ l \in Nat /\ l % 32 = a % 32 /\ (a % 32) \in Nat OBVIOUS
  <1> HIDE DEF h, l
  <1>4. BitwiseInt("and", h, 0) = 0 /\ BitwiseInt("and", l, 31) = a % 32 BY <1>3, NoBits, KeepsFive DEF Keeps
  <1>5. Int32FromHalves(<<0, a % 32>>) = a % 32 BY <1>3 DEF Int32FromHalves
  <1>6. NumBitwise("and", IntV(a).value, IntV(31).value) = NumFromInt(a % 32) BY <1>2, <1>4, <1>5 DEF NumBitwise
  <1> QED BY <1>6 DEF IntV
THEOREM GivesMasked == \A s, ctx, n, t, a, u : n.type = "BitwiseANDExpression" /\ n.operator = "&" /\ Gives(s, ctx, n.A, t, IntV(a)) /\ Gives(t, ctx, n.B, u, IntV(31)) /\ a \in Nat /\ IsWhole(a) => Gives(s, ctx, n, u, IntV(a % 32))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW a, NEW u, n.type = "BitwiseANDExpression", n.operator = "&", Gives(s, ctx, n.A, t, IntV(a)), Gives(t, ctx, n.B, u, IntV(31)), a \in Nat, IsWhole(a)
               PROVE  Gives(s, ctx, n, u, IntV(a % 32)) OBVIOUS
  <1>1. IsWhole(31) /\ IsWhole(a % 32) BY DEF IsWhole
  <1>2. Finishes_BinaryLeftThen(ctx, "&", n.B, Ok(t, IntV(a))) /\ BinaryLeftThen(ctx, "&", n.B, Ok(t, IntV(a))) = Ok(u, IntV(a % 32)) BY <1>1, WholeValue, Operates, Masks
  <1>3. Finishes_Evaluate(s, ctx, n) BY <1>2, GivesRun, Evaluate_Finishes DEF Inner_Finishes_BinaryLeftThen
  <1>4. Evaluate(s, ctx, n) = Ok(u, IntV(a % 32)) BY <1>2, <1>3, GivesRun, Evaluate_Is DEF Inner_BinaryLeftThen
  <1> QED BY <1>1, <1>3, <1>4, WholeValue, GivesPlain

\* ++o.k
LEMMA NumericIs == \A s, k : IsWhole(k) => Finishes_ToNumeric(s, IntV(k)) /\ ToNumeric(s, IntV(k)) = Ok(s, IntV(k))
  <1> SUFFICES ASSUME NEW s, NEW k, IsWhole(k) PROVE Finishes_ToNumeric(s, IntV(k)) /\ ToNumeric(s, IntV(k)) = Ok(s, IntV(k)) OBVIOUS
  <1>0. PICK v : v = IntV(k) OBVIOUS
  <1>1. v.type = "number" BY <1>0, WholeValue
  <1>2. Finishes_ToPrimitive(s, v, "number") BY <1>1, ToPrimitive_Finishes DEF IsObject
  <1>3. ToPrimitive(s, v, "number") = Ok(s, v) BY <1>1, <1>2, ToPrimitive_Is DEF IsObject
  <1>4. Finishes_ToNumber(s, v) BY <1>1, ToNumber_Finishes
  <1>5. ToNumber(s, v) = Ok(s, v) BY <1>1, <1>4, ToNumber_Is DEF PrimitiveToNumber
  <1>6. Finishes_ToNumeric(s, v) BY <1>1, <1>2, <1>3, <1>4, OkIs, ToNumeric_Finishes DEF Inner_ToPrimitive, Inner_Finishes_ToPrimitive, Inner_Finishes_ToNumber
  <1> QED BY <1>0, <1>1, <1>3, <1>5, <1>6, OkIs, ToNumeric_Is DEF Inner_ToPrimitive, Inner_ToNumber, IsBigInt
LEMMA Updates == ASSUME NEW n, NEW t, NEW o, NEW k, NEW i, NEW u, n.operator = "++", IsPropertyKey(k), Reads(t, o, k, IntV(i)), IsWhole(i), IsWhole(i + 1), Writes(t, o, k, IntV(i + 1), u)
                 PROVE  Finishes_UpdateThen(n, Ok(t, PropOf(o, k))) /\ UpdateThen(n, Ok(t, PropOf(o, k))) = Ok(u, IF n.LeftHandSideExpression # None THEN IntV(i) ELSE IntV(i + 1))
  <1> DEFINE ref == PropOf(o, k)
             v == IntV(i)
             w == IntV(i + 1)
  <1>1. Finishes_GetValue(t, ref) /\ GetValue(t, ref) = Ok(t, v) BY PropRead
  <1>2. Finishes_PutValue(t, ref, w) /\ PutValue(t, ref, w) = Ok(u, Empty) BY PropWrite
  <1>3. Finishes_ToNumeric(t, v) /\ ToNumeric(t, v) = Ok(t, v) BY NumericIs
  <1>4. Num(NumAdd(v.value, NumFromInt(1))) = w
    <2>1. IsWhole(1) BY DEF IsWhole
    <2>2. v.value.k = "int" /\ v.value.i = i /\ IntV(1).value.k = "int" /\ IntV(1).value.i = 1 /\ IntV(1).value = NumFromInt(1) BY <2>1, WholeNumber, WholeValue
    <2> QED BY <2>2 DEF NumAdd, IntV
  <1>5. ref.type = "reference" /\ IsNumber(v) BY WholeValue DEF PropOf, Reference, IsNumber
  <1> HIDE DEF ref, v, w
  <1>6. Finishes_UpdateThen(n, Ok(t, ref)) BY <1>1, <1>2, <1>3, <1>4, <1>5, OkIs, UpdateThen_Finishes DEF Inner_GetValue, Inner_Finishes_GetValue, Inner_ToNumeric, Inner_Finishes_ToNumeric, Inner_Finishes_PutValue
  <1>7. UpdateThen(n, Ok(t, ref)) = Ok(u, IF n.LeftHandSideExpression # None THEN v ELSE w) BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, OkIs, UpdateThen_Is DEF Inner_GetValue, Inner_ToNumeric, Inner_PutValue, Has
  <1> QED BY <1>6, <1>7 DEF ref, v, w
LEMMA UpdatesCounted == \A n, t, o, k, i, u : n.operator = "++" /\ n.LeftHandSideExpression # None /\ IsPropertyKey(k) /\ Reads(t, o, k, IntV(i)) /\ IsWhole(i) /\ IsWhole(i + 1) /\ Writes(t, o, k, IntV(i + 1), u)
                          => Finishes_UpdateThen(n, Ok(t, PropOf(o, k))) /\ UpdateThen(n, Ok(t, PropOf(o, k))) = Ok(u, IntV(i)) BY Updates
THEOREM GivesIncreased == \A s, ctx, n, t, o, k, i, u : n.type = "UpdateExpression" /\ n.operator = "++" /\ n.LeftHandSideExpression = None /\ Points(s, ctx, n.UnaryExpression, t, o, k) /\ Reads(t, o, k, IntV(i))
                                                        /\ IsWhole(i) /\ IsWhole(i + 1) /\ Writes(t, o, k, IntV(i + 1), u) => Gives(s, ctx, n, u, IntV(i + 1))
  <1> SUFFICES ASSUME NEW s, NEW ctx, NEW n, NEW t, NEW o, NEW k, NEW i, NEW u, n.type = "UpdateExpression", n.operator = "++", n.LeftHandSideExpression = None, Points(s, ctx, n.UnaryExpression, t, o, k),
                      Reads(t, o, k, IntV(i)), IsWhole(i), IsWhole(i + 1), Writes(t, o, k, IntV(i + 1), u) PROVE Gives(s, ctx, n, u, IntV(i + 1)) OBVIOUS
  <1>1. Finishes_UpdateThen(n, Ok(t, PropOf(o, k))) /\ UpdateThen(n, Ok(t, PropOf(o, k))) = Ok(u, IntV(i + 1)) BY Updates DEF Points
  <1>2. Finishes_Evaluate(s, ctx, n) BY <1>1, Evaluate_Finishes DEF Points, Inner_Finishes_UpdateThen, Inner_Evaluate, Inner_Finishes_Evaluate, Has
  <1>3. Evaluate(s, ctx, n) = Ok(u, IntV(i + 1)) BY <1>1, <1>2, Evaluate_Is DEF Points, Inner_UpdateThen, Inner_Evaluate, Has
  <1> QED BY <1>2, <1>3, WholeValue, GivesPlain
====
