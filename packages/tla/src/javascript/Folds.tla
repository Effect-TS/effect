---- MODULE Folds ----
\* FoldLeftSeq, with which the spec makes one sequence of many, joins them in order. It does
\* so by halves, so that takes a proof.
EXTENDS Names

\* A sequence of sequences, and what FoldLeftSeq makes of it: all of them in one.
AreSeqs(q) == IsSeq(q) /\ \A i \in 1..Len(q) : IsSeq(q[i])
LEMMA Joined == ASSUME NEW a, NEW b, IsSeq(a), IsSeq(b)
                PROVE  /\ IsSeq(a \o b) /\ Len(a) \in Nat /\ Len(b) \in Nat /\ Len(a \o b) = Len(a) + Len(b)
                       /\ (\A i \in 1..Len(a) : (a \o b)[i] = a[i]) /\ \A i \in 1..Len(b) : (a \o b)[Len(a) + i] = b[i]
  <1>1. PICK S : a \in Seq(S) BY DEF IsSeq
  <1>2. PICK T : b \in Seq(T) BY DEF IsSeq
  <1>3. PICK n, m : n = Len(a) /\ m = Len(b) /\ n \in Nat /\ m \in Nat BY <1>1, <1>2
  <1>4. a \in Seq(S \cup T) /\ b \in Seq(S \cup T)
    <2>1. a \in [1..n -> S \cup T] /\ b \in [1..m -> S \cup T] BY <1>1, <1>2, <1>3
    <2> QED BY <1>3, <2>1
  <1>5. a \o b \in Seq(S \cup T) /\ Len(a \o b) = n + m /\ (\A i \in 1..n : (a \o b)[i] = a[i]) /\ \A i \in 1..m : (a \o b)[n + i] = b[i] BY <1>3, <1>4
  <1> QED BY <1>3, <1>5 DEF IsSeq
LEMMA Associates == ASSUME NEW a, NEW b, NEW c, IsSeq(a), IsSeq(b), IsSeq(c) PROVE (a \o b) \o c = a \o (b \o c)
  <1> DEFINE l == (a \o b) \o c
             r == a \o (b \o c)
  <1>1. PICK n, m, k : n = Len(a) /\ m = Len(b) /\ k = Len(c) /\ n \in Nat /\ m \in Nat /\ k \in Nat BY Joined
  <1>2. IsSeq(l) /\ Len(l) = (n + m) + k /\ (\A i \in 1..n : l[i] = a[i]) /\ (\A i \in 1..m : l[n + i] = b[i]) /\ \A i \in 1..k : l[(n + m) + i] = c[i]
    <2>1. PICK d : d = a \o b OBVIOUS
    <2>2. IsSeq(d) /\ Len(d) = n + m /\ (\A i \in 1..n : d[i] = a[i]) /\ \A i \in 1..m : d[n + i] = b[i] BY <1>1, <2>1, Joined
    <2>3. IsSeq(d \o c) /\ Len(d \o c) = (n + m) + k /\ (\A i \in 1..(n + m) : (d \o c)[i] = d[i]) /\ \A i \in 1..k : (d \o c)[(n + m) + i] = c[i] BY <1>1, <2>2, Joined
    <2>4. (\A i \in 1..n : i \in 1..(n + m)) /\ \A i \in 1..m : n + i \in 1..(n + m) BY <1>1
    <2> QED BY <2>1, <2>2, <2>3, <2>4
  <1>3. IsSeq(r) /\ Len(r) = n + (m + k) /\ (\A i \in 1..n : r[i] = a[i]) /\ (\A i \in 1..m : r[n + i] = b[i]) /\ \A i \in 1..k : r[n + (m + i)] = c[i]
    <2>1. PICK d : d = b \o c OBVIOUS
    <2>2. IsSeq(d) /\ Len(d) = m + k /\ (\A i \in 1..m : d[i] = b[i]) /\ \A i \in 1..k : d[m + i] = c[i] BY <1>1, <2>1, Joined
    <2>3. IsSeq(a \o d) /\ Len(a \o d) = n + (m + k) /\ (\A i \in 1..n : (a \o d)[i] = a[i]) /\ \A i \in 1..(m + k) : (a \o d)[n + i] = d[i] BY <1>1, <2>2, Joined
    <2>4. (\A i \in 1..m : i \in 1..(m + k)) /\ \A i \in 1..k : m + i \in 1..(m + k) BY <1>1
    <2> QED BY <2>1, <2>2, <2>3, <2>4
  <1> HIDE DEF l, r
  <1>4. ASSUME NEW i \in 1..((n + m) + k) PROVE l[i] = r[i]
    <2>1. CASE i <= n BY <1>1, <1>2, <1>3, <2>1
    <2>2. CASE i > n /\ i <= n + m
      <3>1. PICK j \in 1..m : i = n + j BY <1>1, <2>2
      <3> QED BY <1>2, <1>3, <3>1
    <2>3. CASE i > n + m
      <3>1. PICK j \in 1..k : i = (n + m) + j /\ i = n + (m + j)
        <4>1. i - (n + m) \in 1..k /\ i = (n + m) + (i - (n + m)) /\ i = n + (m + (i - (n + m))) BY <1>1, <2>3
        <4> QED BY <4>1
      <3> QED BY <1>2, <1>3, <3>1
    <2> QED BY <1>1, <2>1, <2>2, <2>3
  <1>5. Len(l) = Len(r) /\ Len(l) = (n + m) + k BY <1>1, <1>2, <1>3
  <1>6. l = r BY <1>2, <1>3, <1>4, <1>5, SameSeq
  <1> QED BY <1>6 DEF l, r
LEMMA Cuts == ASSUME NEW q, IsSeq(q), NEW k \in 0..Len(q)
              PROVE  LET a == SubSeq(q, 1, k)
                         b == SubSeq(q, k + 1, Len(q)) IN
                     /\ IsSeq(a) /\ IsSeq(b) /\ Len(a) = k /\ Len(b) = Len(q) - k /\ q = a \o b
                     /\ (\A i \in 1..k : a[i] = q[i]) /\ \A i \in 1..(Len(q) - k) : b[i] = q[k + i]
  <1>1. PICK S : q \in Seq(S) BY DEF IsSeq
  <1>2. PICK n : n = Len(q) /\ n \in Nat BY <1>1
  <1>3. PICK a, b : a = SubSeq(q, 1, k) /\ b = SubSeq(q, k + 1, n) OBVIOUS
  <1>4. a \in Seq(S) /\ Len(a) = k /\ \A i \in 1..k : a[i] = q[i] BY <1>1, <1>2, <1>3
  <1>5. b \in Seq(S) /\ Len(b) = n - k /\ \A i \in 1..(n - k) : b[i] = q[k + i]
    <2>1. CASE k = n
      <3>1. b = <<>> /\ n - k = 0 BY <1>1, <1>2, <1>3, <2>1
      <3> QED BY <3>1
    <2>2. CASE k # n
      <3>1. k + 1 \in 1..n /\ n - (k + 1) + 1 = n - k /\ \A i \in 1..(n - k) : (k + 1) + i - 1 = k + i BY <1>2, <2>2
      <3>2. b \in Seq(S) /\ Len(b) = n - (k + 1) + 1 /\ \A i \in 1..(n - (k + 1) + 1) : b[i] = q[(k + 1) + i - 1] BY <1>1, <1>2, <1>3, <3>1
      <3> QED BY <3>1, <3>2
    <2> QED BY <2>1, <2>2
  <1>6. IsSeq(a) /\ IsSeq(b) BY <1>4, <1>5 DEF IsSeq
  <1>7. IsSeq(a \o b) /\ Len(a \o b) = k + (n - k) /\ (\A i \in 1..k : (a \o b)[i] = a[i]) /\ \A i \in 1..(n - k) : (a \o b)[k + i] = b[i] BY <1>4, <1>5, <1>6, Joined
  <1>8. ASSUME NEW i \in 1..n PROVE q[i] = (a \o b)[i]
    <2>1. CASE i <= k BY <1>2, <1>4, <1>7, <2>1
    <2>2. CASE i > k
      <3>1. PICK j \in 1..(n - k) : i = k + j BY <1>2, <2>2
      <3> QED BY <1>5, <1>7, <3>1
    <2> QED BY <1>2, <2>1, <2>2
  <1>9. k + (n - k) = n BY <1>2
  <1>10. q = a \o b BY <1>2, <1>7, <1>8, <1>9, SameSeq
  <1> QED BY <1>2, <1>3, <1>4, <1>5, <1>6, <1>10
LEMMA Small == /\ Finishes_FoldLeftSeq(<<>>) /\ FoldLeftSeq(<<>>) = <<>>
                /\ \A q : IsSeq(q) /\ Len(q) = 1 => Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = q[1]
  <1>1. Finishes_FoldLeftSeq(<<>>) /\ FoldLeftSeq(<<>>) = <<>> BY FoldLeftSeq_Finishes, FoldLeftSeq_Is
  <1>2. ASSUME NEW q, IsSeq(q), Len(q) = 1 PROVE Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = q[1]
    <2>1. q # <<>> BY <1>2, Lengths
    <2> QED BY <1>2, <2>1, FoldLeftSeq_Finishes, FoldLeftSeq_Is
  <1> QED BY <1>1, <1>2
Halved(q, a, b) == q = a \o b /\ AreSeqs(a) /\ AreSeqs(b) /\ Len(a) > 0 /\ Len(b) > 0 /\ Len(a) = Len(q) \div 2 /\ Len(a) + Len(b) = Len(q)
LEMMA HalvesOf == ASSUME NEW q, AreSeqs(q), Len(q) > 1
                  PROVE  \E a, b : /\ Halved(q, a, b)
                                   /\ (Finishes_FoldLeftSeq(a) /\ Finishes_FoldLeftSeq(b) => Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = FoldLeftSeq(a) \o FoldLeftSeq(b))
  <1>1. PICK n : n = Len(q) /\ n \in Nat /\ q # <<>> /\ IsSeq(q) BY Lengths DEF AreSeqs
  <1>2. PICK h : h = n \div 2 /\ h \in 0..n /\ h > 0 /\ n - h > 0 /\ h \in Nat BY <1>1
  <1>3. PICK a, b : a = SubSeq(q, 1, h) /\ b = SubSeq(q, h + 1, n) OBVIOUS
  <1>4. /\ IsSeq(a) /\ IsSeq(b) /\ Len(a) = h /\ Len(b) = n - h /\ q = a \o b
        /\ (\A i \in 1..h : a[i] = q[i]) /\ \A i \in 1..(n - h) : b[i] = q[h + i] BY <1>1, <1>2, <1>3, Cuts
  <1>5. (\A i \in 1..h : i \in 1..n) /\ \A i \in 1..(n - h) : h + i \in 1..n BY <1>1, <1>2
  <1>6. AreSeqs(a) /\ AreSeqs(b) BY <1>1, <1>4, <1>5 DEF AreSeqs
  <1>7. h + (n - h) = n BY <1>1, <1>2
  <1>8. Halved(q, a, b) BY <1>1, <1>2, <1>4, <1>6, <1>7 DEF Halved
  <1>9. ASSUME Finishes_FoldLeftSeq(a), Finishes_FoldLeftSeq(b) PROVE Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = FoldLeftSeq(a) \o FoldLeftSeq(b)
    <2>1. Finishes_FoldLeftSeq(q) BY <1>1, <1>2, <1>3, <1>9, FoldLeftSeq_Finishes DEF Inner_Finishes_FoldLeftSeq
    <2> QED BY <1>1, <1>2, <1>3, <2>1, FoldLeftSeq_Is DEF Inner_FoldLeftSeq
  <1> QED BY <1>8, <1>9
LEMMA FoldEnds == \A q : AreSeqs(q) => Finishes_FoldLeftSeq(q) /\ IsSeq(FoldLeftSeq(q))
  <1> DEFINE Good == {n \in Nat : \A q : AreSeqs(q) /\ Len(q) <= n => Finishes_FoldLeftSeq(q) /\ IsSeq(FoldLeftSeq(q))}
  <1>1. 0 \in Good
    <2>1. ASSUME NEW q, AreSeqs(q), Len(q) <= 0 PROVE q = <<>> BY <2>1, Lengths DEF AreSeqs
    <2> QED BY <2>1, Small, Nil
  <1>2. ASSUME NEW n \in Good PROVE n + 1 \in Good
    <2> SUFFICES ASSUME NEW q, AreSeqs(q), Len(q) = n + 1 PROVE Finishes_FoldLeftSeq(q) /\ IsSeq(FoldLeftSeq(q)) BY Lengths DEF AreSeqs
    <2>1. CASE Len(q) = 1 BY <2>1, Small DEF AreSeqs
    <2>2. CASE Len(q) # 1
      <3>1. n \in Nat /\ Len(q) > 1 BY <2>2
      <3>2. PICK a, b : /\ Halved(q, a, b)
                        /\ (Finishes_FoldLeftSeq(a) /\ Finishes_FoldLeftSeq(b) => Finishes_FoldLeftSeq(q) /\ FoldLeftSeq(q) = FoldLeftSeq(a) \o FoldLeftSeq(b)) BY <3>1, HalvesOf
      <3>3. Len(a) \in Nat /\ Len(b) \in Nat BY <3>2, Lengths DEF Halved, AreSeqs
      <3>4. Len(a) <= n /\ Len(b) <= n BY <3>1, <3>2, <3>3 DEF Halved
      <3>5. Finishes_FoldLeftSeq(a) /\ IsSeq(FoldLeftSeq(a)) /\ Finishes_FoldLeftSeq(b) /\ IsSeq(FoldLeftSeq(b)) BY <3>2, <3>4 DEF Halved
      <3> QED BY <3>2, <3>5, Joined
    <2> QED BY <2>1, <2>2
  <1>3. Good = Nat BY <1>1, <1>2, NatInduction
  <1> QED BY <1>3, Lengths DEF AreSeqs
LEMMA AreJoined == ASSUME NEW x, NEW y, AreSeqs(x), AreSeqs(y) PROVE AreSeqs(x \o y)
  <1>1. PICK n, m : n = Len(x) /\ m = Len(y) /\ n \in Nat /\ m \in Nat BY Lengths DEF AreSeqs
  <1>2. IsSeq(x \o y) /\ Len(x \o y) = n + m /\ (\A i \in 1..n : (x \o y)[i] = x[i]) /\ \A i \in 1..m : (x \o y)[n + i] = y[i] BY <1>1, Joined DEF AreSeqs
  <1>3. ASSUME NEW i \in 1..(n + m) PROVE IsSeq((x \o y)[i])
    <2>1. CASE i <= n BY <1>1, <1>2, <2>1 DEF AreSeqs
    <2>2. CASE i > n
      <3>1. PICK j \in 1..m : i = n + j BY <1>1, <2>2
      <3> QED BY <1>1, <1>2, <3>1 DEF AreSeqs
    <2> QED BY <1>1, <2>1, <2>2
  <1> QED BY <1>2, <1>3 DEF AreSeqs
LEMMA CutAt == ASSUME NEW q, AreSeqs(q), NEW k \in 0..Len(q)
               PROVE  \E a, b : AreSeqs(a) /\ AreSeqs(b) /\ Len(a) = k /\ Len(b) = Len(q) - k /\ q = a \o b
  <1>1. PICK n : n = Len(q) /\ n \in Nat BY Lengths DEF AreSeqs
  <1>2. PICK a, b : a = SubSeq(q, 1, k) /\ b = SubSeq(q, k + 1, n) OBVIOUS
  <1>3. /\ IsSeq(a) /\ IsSeq(b) /\ Len(a) = k /\ Len(b) = n - k /\ q = a \o b
        /\ (\A i \in 1..k : a[i] = q[i]) /\ \A i \in 1..(n - k) : b[i] = q[k + i] BY <1>1, <1>2, Cuts DEF AreSeqs
  <1>4. (\A i \in 1..k : i \in 1..n) /\ \A i \in 1..(n - k) : k + i \in 1..n BY <1>1
  <1> QED BY <1>1, <1>3, <1>4 DEF AreSeqs
\* One prefix of a sequence starts another.
LEMMA SameStart == ASSUME NEW x, NEW y, NEW a, NEW b, IsSeq(x), IsSeq(y), IsSeq(a), IsSeq(b), x \o y = a \o b, Len(x) = Len(a) PROVE x = a /\ y = b
  <1>1. PICK n, m, k : n = Len(x) /\ m = Len(y) /\ k = Len(b) /\ n \in Nat /\ m \in Nat /\ k \in Nat BY Lengths
  <1>2. Len(x \o y) = n + m /\ (\A i \in 1..n : (x \o y)[i] = x[i]) /\ \A i \in 1..m : (x \o y)[n + i] = y[i] BY <1>1, Joined
  <1>3. Len(a \o b) = n + k /\ (\A i \in 1..n : (a \o b)[i] = a[i]) /\ \A i \in 1..k : (a \o b)[n + i] = b[i] BY <1>1, Joined
  <1>4. m = k BY <1>1, <1>2, <1>3
  <1>5. x = a BY <1>1, <1>2, <1>3, SameSeq
  <1>6. y = b BY <1>1, <1>2, <1>3, <1>4, SameSeq
  <1> QED BY <1>5, <1>6
THEOREM FoldJoins == \A x, y : AreSeqs(x) /\ AreSeqs(y) => FoldLeftSeq(x \o y) = FoldLeftSeq(x) \o FoldLeftSeq(y)
  <1> DEFINE Good == {n \in Nat : \A x, y : AreSeqs(x) /\ AreSeqs(y) /\ Len(x) + Len(y) <= n => FoldLeftSeq(x \o y) = FoldLeftSeq(x) \o FoldLeftSeq(y)}
  <1>0. \A q : AreSeqs(q) => IsSeq(q) /\ Len(q) \in Nat /\ (Len(q) = 0 <=> q = <<>>) BY Lengths DEF AreSeqs
  <1>1. \A q : IsSeq(q) => <<>> \o q = q /\ q \o <<>> = q BY DEF IsSeq
  <1>2. 0 \in Good
    <2>1. ASSUME NEW x, NEW y, AreSeqs(x), AreSeqs(y), Len(x) + Len(y) <= 0 PROVE x = <<>> /\ y = <<>>
      <3>1. Len(x) = 0 /\ Len(y) = 0 BY <1>0, <2>1
      <3> QED BY <1>0, <2>1, <3>1
    <2> QED BY <1>1, <2>1, Small, Nil
  <1>3. ASSUME NEW n \in Good PROVE n + 1 \in Good
    <2>0. n \in Nat OBVIOUS
    <2> SUFFICES ASSUME NEW x, NEW y, AreSeqs(x), AreSeqs(y), Len(x) + Len(y) = n + 1 PROVE FoldLeftSeq(x \o y) = FoldLeftSeq(x) \o FoldLeftSeq(y) BY <1>0
    <2>1. PICK k, l : k = Len(x) /\ l = Len(y) /\ k \in Nat /\ l \in Nat /\ k + l = n + 1 BY <1>0
    <2>2. CASE k = 0 \/ l = 0 BY <1>0, <1>1, <2>1, <2>2, Small, FoldEnds
    <2>3. CASE k # 0 /\ l # 0
      <3>1. PICK q : q = x \o y OBVIOUS
      <3>2. AreSeqs(q) /\ Len(q) = k + l BY <2>1, <3>1, AreJoined, Joined DEF AreSeqs
      <3>3. PICK a, b : Halved(q, a, b) /\ FoldLeftSeq(q) = FoldLeftSeq(a) \o FoldLeftSeq(b)
        <4>1. Len(q) > 1 BY <2>1, <2>3, <3>2
        <4> QED BY <3>2, <4>1, HalvesOf, FoldEnds DEF Halved
      <3>4. PICK h, g : h = Len(a) /\ g = Len(b) /\ h \in Nat /\ g \in Nat /\ h > 0 /\ g > 0 /\ h + g = k + l /\ AreSeqs(a) /\ AreSeqs(b) /\ q = a \o b BY <1>0, <3>2, <3>3 DEF Halved
      <3>5. CASE k <= h
        \* a = x \o c, and y = c \o b.
        <4>1. PICK c, d : AreSeqs(c) /\ AreSeqs(d) /\ Len(d) = h - k /\ Len(c) = k /\ a = c \o d BY <2>1, <3>4, <3>5, CutAt
        <4>2. x \o y = c \o (d \o b) BY <3>1, <3>4, <4>1, Associates DEF AreSeqs
        <4>3. AreSeqs(d \o b) BY <3>4, <4>1, AreJoined
        <4>4. x = c /\ y = d \o b BY <2>1, <4>1, <4>2, <4>3, SameStart DEF AreSeqs
        <4>5. Len(d) + Len(b) = l /\ l <= n /\ Len(x) + Len(d) = h /\ h <= n BY <2>1, <2>3, <3>4, <4>1, <4>4
        <4>6. FoldLeftSeq(y) = FoldLeftSeq(d) \o FoldLeftSeq(b) BY <3>4, <4>1, <4>4, <4>5
        <4>7. FoldLeftSeq(a) = FoldLeftSeq(x) \o FoldLeftSeq(d) BY <4>1, <4>4, <4>5
        <4>8. IsSeq(FoldLeftSeq(x)) /\ IsSeq(FoldLeftSeq(d)) /\ IsSeq(FoldLeftSeq(b)) BY <3>4, <4>1, FoldEnds
        <4> QED BY <3>1, <3>3, <4>6, <4>7, <4>8, Associates
      <3>6. CASE ~(k <= h)
        \* x = a \o c, and b = c \o y.
        <4>1. PICK c, d : AreSeqs(c) /\ AreSeqs(d) /\ Len(c) = h /\ Len(d) = k - h /\ x = c \o d BY <2>1, <3>4, <3>6, CutAt
        <4>2. a \o b = c \o (d \o y) BY <3>1, <3>4, <4>1, Associates DEF AreSeqs
        <4>3. AreSeqs(d \o y) BY <4>1, AreJoined
        <4>4. a = c /\ b = d \o y BY <3>4, <4>1, <4>2, <4>3, SameStart DEF AreSeqs
        <4>5. Len(c) + Len(d) = k /\ k <= n /\ Len(d) + Len(y) = g /\ g <= n
          <5>1. Len(b) = Len(d) + Len(y) BY <4>1, <4>4, Joined DEF AreSeqs
          <5> QED BY <2>1, <2>3, <3>4, <4>1, <5>1
        <4>6. FoldLeftSeq(x) = FoldLeftSeq(c) \o FoldLeftSeq(d) BY <4>1, <4>5
        <4>7. FoldLeftSeq(b) = FoldLeftSeq(d) \o FoldLeftSeq(y) BY <4>1, <4>4, <4>5
        <4>8. IsSeq(FoldLeftSeq(c)) /\ IsSeq(FoldLeftSeq(d)) /\ IsSeq(FoldLeftSeq(y)) BY <4>1, FoldEnds
        <4> QED BY <3>1, <3>3, <4>4, <4>6, <4>7, <4>8, Associates
      <3> QED BY <3>5, <3>6
    <2> QED BY <2>1, <2>2, <2>3
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1> QED
    <2> SUFFICES ASSUME NEW x, NEW y, AreSeqs(x), AreSeqs(y) PROVE FoldLeftSeq(x \o y) = FoldLeftSeq(x) \o FoldLeftSeq(y) OBVIOUS
    <2>1. PICK n : n = Len(x) + Len(y) /\ n \in Nat BY <1>0
    <2> QED BY <1>4, <2>1
====
