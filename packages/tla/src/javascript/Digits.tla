---- MODULE Digits ----
\* The text of a whole number, as a key: it is the key of an element.
EXTENDS Lists

TextOf(n) == IntToRadix(n, 10)
IsText(t, n) == t \in Seq(Int) /\ Len(t) \in Nat /\ Len(t) # 0 /\ (\A i \in 1..Len(t) : IsDigit(t[i])) /\ (IF n = 0 THEN t = <<48>> ELSE t[1] # 48)
\* The numbers below a have at most m digits, and those below b start with 0 or 1 if they have as many.
Written(m, a, b) == /\ \A n \in 0..(a - 1) : Finishes_IntToRadix(n, 10) /\ IsText(TextOf(n), n) /\ Len(TextOf(n)) <= m
                    /\ \A n \in 0..(b - 1) : Len(TextOf(n)) = m => TextOf(n)[1] <= 49
LEMMA OneDigit == \A n \in 0..9 : Finishes_IntToRadix(n, 10) /\ TextOf(n) = <<48 + n>>
  <1> SUFFICES ASSUME NEW n \in 0..9 PROVE Finishes_IntToRadix(n, 10) /\ TextOf(n) = <<48 + n>> OBVIOUS
  <1>1. n < 10 OBVIOUS
  <1>2. Finishes_IntToRadix(n, 10) BY <1>1, IntToRadix_Finishes
  <1> QED BY <1>1, <1>2, IntToRadix_Is DEF TextOf, NumDigitChar
LEMMA WrittenFirst == Written(1, 10, 2)
  <1>1. ASSUME NEW n \in 0..9 PROVE Finishes_IntToRadix(n, 10) /\ IsText(TextOf(n), n) /\ Len(TextOf(n)) <= 1 /\ TextOf(n)[1] = 48 + n
    <2>1. PICK t : t = TextOf(n) /\ t = <<48 + n>> BY OneDigit
    <2>2. t \in Seq(Int) /\ Len(t) = 1 /\ t[1] = 48 + n BY <2>1
    <2>3. IsText(t, n) BY <2>1, <2>2 DEF IsText, IsDigit
    <2> QED BY <2>1, <2>2, <2>3, OneDigit
  <1>2. \A n \in 0..(2 - 1) : n \in 0..9 /\ 48 + n <= 49 OBVIOUS
  <1> QED BY <1>1, <1>2 DEF Written
LEMMA WrittenMore == ASSUME NEW m \in Nat, NEW a \in Nat, NEW b \in Nat, m >= 1, a >= 10, b <= a, Written(m, a, b) PROVE Written(m + 1, 10 * a, 10 * b)
  <1>1. ASSUME NEW n \in 0..(10 * a - 1) PROVE Finishes_IntToRadix(n, 10) /\ IsText(TextOf(n), n) /\ Len(TextOf(n)) <= m + 1 /\ (n \in 0..(10 * b - 1) /\ Len(TextOf(n)) = m + 1 => TextOf(n)[1] <= 49)
    <2>1. CASE n < 10
      <3>1. PICK t : t = TextOf(n) /\ t = <<48 + n>> /\ Finishes_IntToRadix(n, 10) BY <2>1, OneDigit
      <3>2. t \in Seq(Int) /\ Len(t) = 1 /\ t[1] = 48 + n BY <3>1
      <3>3. IsText(t, n) BY <2>1, <3>1, <3>2 DEF IsText, IsDigit
      <3> QED BY <3>1, <3>2, <3>3
    <2>2. CASE n >= 10
      <3>1. PICK q, r : q = n \div 10 /\ r = n % 10 /\ q \in 0..(a - 1) /\ r \in 0..9 /\ q # 0 /\ (n \in 0..(10 * b - 1) => q \in 0..(b - 1)) BY <2>2
      <3>2. PICK u : u = TextOf(q) /\ Finishes_IntToRadix(q, 10) /\ IsText(u, q) /\ Len(u) <= m /\ (q \in 0..(b - 1) /\ Len(u) = m => u[1] <= 49) BY <3>1 DEF Written
      <3>3. Finishes_IntToRadix(n, 10) BY <2>2, <3>1, <3>2, IntToRadix_Finishes DEF Inner_Finishes_IntToRadix
      <3>4. TextOf(n) = Append(u, 48 + r) BY <2>2, <3>1, <3>2, <3>3, IntToRadix_Is DEF TextOf, Inner_IntToRadix, NumDigitChar
      <3>5. PICK t : t = TextOf(n) /\ t \in Seq(Int) /\ Len(t) = Len(u) + 1 /\ t[Len(u) + 1] = 48 + r /\ \A i \in 1..Len(u) : t[i] = u[i]
        <4>1. u \in Seq(Int) /\ 48 + r \in Int BY <3>1, <3>2 DEF IsText
        <4> QED BY <3>4, <4>1
      <3>6. Len(u) \in Nat /\ Len(u) >= 1 /\ (\A i \in 1..Len(u) : IsDigit(u[i])) /\ u[1] # 48 BY <3>1, <3>2 DEF IsText
      <3>7. ASSUME NEW i \in 1..Len(t) PROVE IsDigit(t[i])
        <4>1. CASE i = Len(u) + 1 BY <3>1, <3>5, <4>1 DEF IsDigit
        <4>2. CASE i # Len(u) + 1
          <5>1. i \in 1..Len(u) BY <3>5, <3>6, <4>2
          <5> QED BY <3>5, <3>6, <5>1
        <4> QED BY <4>1, <4>2
      <3>8. t[1] = u[1] BY <3>5, <3>6
      <3>9. IsText(t, n) BY <2>2, <3>5, <3>6, <3>7, <3>8 DEF IsText
      <3> QED BY <3>1, <3>2, <3>3, <3>5, <3>6, <3>8, <3>9
    <2> QED BY <2>1, <2>2
  <1>2. \A n \in 0..(10 * b - 1) : n \in 0..(10 * a - 1) OBVIOUS
  <1> QED BY <1>1, <1>2 DEF Written
LEMMA WrittenAll == Written(10, 10000000000, 2000000000)
  <1>2. Written(2, 100, 20) BY WrittenFirst, WrittenMore
  <1>3. Written(3, 1000, 200) BY <1>2, WrittenMore
  <1>4. Written(4, 10000, 2000) BY <1>3, WrittenMore
  <1>5. Written(5, 100000, 20000) BY <1>4, WrittenMore
  <1>6. Written(6, 1000000, 200000) BY <1>5, WrittenMore
  <1>7. Written(7, 10000000, 2000000) BY <1>6, WrittenMore
  <1>8. Written(8, 100000000, 20000000) BY <1>7, WrittenMore
  <1>9. Written(9, 1000000000, 200000000) BY <1>8, WrittenMore
  <1> QED BY <1>9, WrittenMore
THEOREM IsElementKey == \A n \in 0..(IntLimit - 1) : IsArrayIndex(Str(TextOf(n)))
  <1> SUFFICES ASSUME NEW n \in 0..(IntLimit - 1), NEW t, t = TextOf(n) PROVE IsArrayIndex(Str(t)) OBVIOUS
  <1>1. n \in 0..(10000000000 - 1) /\ n \in 0..(2000000000 - 1) BY DEF IntLimit
  <1>2. IsText(t, n) /\ Len(t) <= 10 /\ (Len(t) = 10 => t[1] <= 49) BY <1>1, WrittenAll DEF Written
  <1>3. PICK l : l = N("4294967295") /\ Len(l) = 10 /\ l[1] = 52 BY DEF N
  <1>4. DigitsBelow(t, l)
    <2>1. CASE Len(t) = 10
      <3>1. t[1] \in Int /\ t[1] < 52 BY <1>2, <2>1 DEF IsText
      <3> QED BY <1>3, <2>1, <3>1, LexLessFrom_Finishes, LexLessFrom_Is DEF DigitsBelow, LexLess
    <2>2. CASE Len(t) # 10
      <3>1. Len(t) < 10 BY <1>2, <2>2 DEF IsText
      <3> QED BY <1>3, <3>1 DEF DigitsBelow
    <2> QED BY <2>1, <2>2
  <1>5. t # <<>> /\ (t = <<48>> \/ t[1] # 48) /\ DOMAIN t = 1..Len(t) BY <1>2 DEF IsText
  <1> QED BY <1>2, <1>3, <1>4, <1>5 DEF IsArrayIndex, IsArrayIndexUnits, IsString, Str, IsText
====
