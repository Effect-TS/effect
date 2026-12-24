---- MODULE Names ----
\* The names a function declares.
EXTENDS Rules

LEMMA Halves == ASSUME NEW q, IsSeq(q), Len(q) > 1
                PROVE  LET h == Len(q) \div 2
                           a == SubSeq(q, 1, h)
                           b == SubSeq(q, h + 1, Len(q)) IN
                       /\ h \in Nat /\ Len(q) \in Nat /\ IsSeq(a) /\ Len(a) = h /\ h < Len(q) /\ IsSeq(b) /\ Len(b) = Len(q) - h /\ Len(b) < Len(q)
                       /\ (\A i \in 1..Len(a) : a[i] = q[i] /\ i \in 1..Len(q)) /\ \A i \in 1..Len(b) : b[i] = q[h + i] /\ h + i \in 1..Len(q)
  <1> DEFINE n == Len(q)
             h == n \div 2
             a == SubSeq(q, 1, h)
             b == SubSeq(q, h + 1, n)
  <1>1. PICK S : q \in Seq(S) BY DEF IsSeq
  <1>2. n \in Nat BY <1>1
  <1>3. h \in 1..(n - 1) BY <1>2
  <1>4. a \in Seq(S) /\ Len(a) = h /\ \A i \in 1..h : a[i] = q[i] BY <1>1, <1>2, <1>3
  <1>5. b \in Seq(S) /\ Len(b) = n - h /\ \A i \in 1..(n - h) : b[i] = q[h + i]
    <2>1. h + 1 \in 1..n /\ n \in 1..n /\ n - (h + 1) + 1 = n - h /\ \A i \in 1..(n - h) : (h + 1) + i - 1 = h + i BY <1>2, <1>3
    <2>2. b \in Seq(S) /\ Len(b) = n - (h + 1) + 1 /\ \A i \in 1..(n - (h + 1) + 1) : b[i] = q[(h + 1) + i - 1] BY <1>1, <2>1
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF n, h, a, b
  <1>6. IsSeq(a) /\ IsSeq(b) BY <1>4, <1>5 DEF IsSeq
  <1>7. h \in Nat /\ h < n /\ n - h < n /\ (\A i \in 1..h : i \in 1..n) /\ \A i \in 1..(n - h) : h + i \in 1..n BY <1>2, <1>3
  <1> QED BY <1>2, <1>4, <1>5, <1>6, <1>7 DEF n, h, a, b
LEMMA FoldNone == ASSUME NEW q, IsSeq(q), \A i \in 1..Len(q) : q[i] = <<>> PROVE Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = <<>>
  <1> DEFINE P(n) == \A x : IsSeq(x) /\ Len(x) <= n /\ (\A i \in 1..Len(x) : x[i] = <<>>) => Finishes_FoldLeftSeq(x) /\ FoldLeftSeq(x) = <<>>
             Good == {n \in Nat : P(n)}
  <1>1. \A x : IsSeq(x) => Len(x) \in Nat /\ (Len(x) = 0 <=> x = <<>>) BY DEF IsSeq
  <1>2. 0 \in Good BY <1>1, FoldLeftSeq_Finishes, FoldLeftSeq_Is
  <1>3. ASSUME NEW n \in Good PROVE n + 1 \in Good
    <2> SUFFICES ASSUME NEW x, IsSeq(x), Len(x) = n + 1, \A i \in 1..Len(x) : x[i] = <<>> PROVE Finishes_FoldLeftSeq(x) /\ FoldLeftSeq(x) = <<>> BY <1>1
    <2>1. CASE Len(x) = 1 BY <1>1, <2>1, FoldLeftSeq_Finishes, FoldLeftSeq_Is
    <2>2. CASE Len(x) # 1
      <3> DEFINE h == Len(x) \div 2
                 a == SubSeq(x, 1, h)
                 b == SubSeq(x, h + 1, Len(x))
      <3>1. n \in Nat /\ Len(x) > 1 /\ x # <<>> BY <1>1, <2>2
      <3>2. IsSeq(a) /\ Len(a) <= n /\ IsSeq(b) /\ Len(b) <= n /\ (\A i \in 1..Len(a) : a[i] = <<>>) /\ \A i \in 1..Len(b) : b[i] = <<>> BY <1>1, <3>1, Halves
      <3> HIDE DEF a, b
      <3>3. Finishes_FoldLeftSeq(a) /\ FoldLeftSeq(a) = <<>> /\ Finishes_FoldLeftSeq(b) /\ FoldLeftSeq(b) = <<>> BY <3>2
      <3>4. Finishes_FoldLeftSeq(x) BY <3>1, <3>3, FoldLeftSeq_Finishes DEF a, b, Inner_Finishes_FoldLeftSeq
      <3>5. FoldLeftSeq(x) = FoldLeftSeq(a) \o FoldLeftSeq(b) BY <2>2, <3>1, <3>4, FoldLeftSeq_Is DEF a, b, Inner_FoldLeftSeq
      <3>6. <<>> \o <<>> = <<>> OBVIOUS
      <3> QED BY <3>3, <3>4, <3>5, <3>6
    <2> QED BY <2>1, <2>2
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1>5. Len(q) \in Good BY <1>1, <1>4
  <1> QED BY <1>5
LEMMA FoldOnes == ASSUME NEW q, NEW names, IsSeq(q), IsSeq(names), Len(names) = Len(q), \A i \in 1..Len(q) : q[i] = <<names[i]>>
                  PROVE  Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = names
  <1> DEFINE P(n) == \A x, y : IsSeq(x) /\ IsSeq(y) /\ Len(y) = Len(x) /\ Len(x) <= n /\ (\A i \in 1..Len(x) : x[i] = <<y[i]>>) => Finishes_FoldLeftSeq(x) /\ FoldLeftSeq(x) = y
             Good == {n \in Nat : P(n)}
  <1>1. \A x : IsSeq(x) => Len(x) \in Nat /\ (Len(x) = 0 <=> x = <<>>) BY DEF IsSeq
  <1>2. 0 \in Good BY <1>1, FoldLeftSeq_Finishes, FoldLeftSeq_Is
  <1>3. ASSUME NEW n \in Good PROVE n + 1 \in Good
    <2> SUFFICES ASSUME NEW x, NEW y, IsSeq(x), IsSeq(y), Len(y) = Len(x), Len(x) = n + 1, \A i \in 1..Len(x) : x[i] = <<y[i]>> PROVE Finishes_FoldLeftSeq(x) /\ FoldLeftSeq(x) = y BY <1>1
    <2>1. CASE Len(x) = 1
      <3>1. y = <<y[1]>> BY <2>1, SameSeq DEF IsSeq
      <3> QED BY <1>1, <2>1, <3>1, FoldLeftSeq_Finishes, FoldLeftSeq_Is
    <2>2. CASE Len(x) # 1
      <3> DEFINE h == Len(x) \div 2
                 a == SubSeq(x, 1, h)
                 b == SubSeq(x, h + 1, Len(x))
                 c == SubSeq(y, 1, h)
                 d == SubSeq(y, h + 1, Len(x))
      <3>1. n \in Nat /\ Len(x) > 1 /\ x # <<>> BY <1>1, <2>2
      <3>2. IsSeq(a) /\ Len(a) <= n /\ IsSeq(b) /\ Len(b) <= n
        <4>1. IsSeq(a) /\ Len(a) < Len(x) /\ IsSeq(b) /\ Len(b) < Len(x) BY <3>1, Halves
        <4> QED BY <1>1, <3>1, <4>1
      <3>3. IsSeq(c) /\ Len(c) = Len(a) /\ IsSeq(d) /\ Len(d) = Len(b) BY <3>1, Halves
      <3>4. (\A i \in 1..Len(a) : a[i] = <<c[i]>>) /\ \A i \in 1..Len(b) : b[i] = <<d[i]>> BY <3>1, <3>3, Halves
      <3>5. y = c \o d
        <4>1. PICK S : y \in Seq(S) BY DEF IsSeq
        <4>2. h \in 1..(Len(y) - 1) /\ Len(y) \in Nat BY <1>1, <3>1
        <4> QED BY <4>1, <4>2
      <3> HIDE DEF a, b, c, d
      <3>6. Finishes_FoldLeftSeq(a) /\ FoldLeftSeq(a) = c /\ Finishes_FoldLeftSeq(b) /\ FoldLeftSeq(b) = d BY <3>2, <3>3, <3>4
      <3>7. Finishes_FoldLeftSeq(x) BY <3>1, <3>6, FoldLeftSeq_Finishes DEF a, b, Inner_Finishes_FoldLeftSeq
      <3>8. FoldLeftSeq(x) = FoldLeftSeq(a) \o FoldLeftSeq(b) BY <2>2, <3>1, <3>7, FoldLeftSeq_Is DEF a, b, Inner_FoldLeftSeq
      <3> QED BY <3>5, <3>6, <3>7, <3>8
    <2> QED BY <2>1, <2>2
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1>5. Len(q) \in Good BY <1>1, <1>4
  <1> QED BY <1>5
====
