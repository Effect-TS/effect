---- MODULE Memory ----
\* The memory: records numbered from 1, kept in pages of 256.
\* The theorems and their proofs follow TLA-ts (see LICENSE).
EXTENDS Lists

Holds(l, n) == n \in Nat /\ l = [i \in 1..n |-> l[i]]
Pages(n) == (n + 255) \div 256
PageLen(n, p) == IF p * 256 <= n THEN 256 ELSE n - (p - 1) * 256
PageOf(i) == (i - 1) \div 256 + 1
SlotOf(i) == ((i - 1) % 256) + 1
IsHeap(h) ==
  /\ h = [size |-> h.size, pages |-> h.pages] /\ h.size \in Nat /\ Holds(h.pages, Pages(h.size))
  /\ \A p \in 1..Pages(h.size) : Holds(h.pages[p], PageLen(h.size, p))

LEMMA Slotted == \A n \in Nat, j \in Int : j \in 1..n => PageOf(j) \in 1..Pages(n) /\ SlotOf(j) \in 1..PageLen(n, PageOf(j))
  BY DEF PageOf, SlotOf, Pages, PageLen
LEMMA Split == \A n \in Nat : \E k \in Nat, r \in 0..255 : n = 256 * k + r /\ n \div 256 = k /\ n % 256 = r
  OBVIOUS
LEMMA Place == \A i \in Nat \ {0} : \E a \in Nat, b \in 1..256 : i = 256 * a + b /\ PageOf(i) = a + 1 /\ SlotOf(i) = b
  <1> SUFFICES ASSUME NEW i \in Nat \ {0} PROVE \E a \in Nat, b \in 1..256 : i = 256 * a + b /\ PageOf(i) = a + 1 /\ SlotOf(i) = b OBVIOUS
  <1>1. i - 1 \in Nat OBVIOUS
  <1>2. PICK k \in Nat, r \in 0..255 : i - 1 = 256 * k + r /\ (i - 1) \div 256 = k /\ (i - 1) % 256 = r BY <1>1, Split
  <1>3. k \in Nat /\ r + 1 \in 1..256 /\ i = 256 * k + (r + 1) /\ PageOf(i) = k + 1 /\ SlotOf(i) = r + 1 BY <1>2 DEF PageOf, SlotOf
  <1> QED BY <1>3
LEMMA At == \A a \in Nat, b \in 1..256 : PageOf(256 * a + b) = a + 1 /\ SlotOf(256 * a + b) = b
  BY DEF PageOf, SlotOf
LEMMA SameSlot == \A i, j \in Nat \ {0} : i = j <=> (PageOf(i) = PageOf(j) /\ SlotOf(i) = SlotOf(j))
  BY Place
LEMMA Full == \A k \in Nat : /\ Pages(256 * k) = k /\ Pages(256 * k + 1) = k + 1 /\ PageLen(256 * k + 1, k + 1) = 1
  BY DEF Pages, PageLen
LEMMA Part == \A k \in Nat, r \in 1..255 :
                /\ Pages(256 * k + r) = k + 1 /\ Pages(256 * k + r + 1) = k + 1
                /\ PageLen(256 * k + r, k + 1) = r /\ PageLen(256 * k + r + 1, k + 1) = r + 1
  BY DEF Pages, PageLen
LEMMA Before == \A n \in Nat, p \in Nat \ {0} : p * 256 <= n => PageLen(n, p) = 256
  BY DEF PageLen
LEMMA GetIs == \A h, j : HeapGet(h, j) = h.pages[PageOf(j)][SlotOf(j)]
  BY DEF HeapGet, HeapPageSize, PageOf, SlotOf

THEOREM HeapSets == ASSUME NEW h, NEW i, NEW x, IsHeap(h), i \in 1..h.size
                    PROVE  LET g == HeapSet(h, i, x) IN
                           IsHeap(g) /\ g.size = h.size /\ \A j \in 1..h.size : HeapGet(g, j) = IF j = i THEN x ELSE HeapGet(h, j)
  <1> DEFINE g == HeapSet(h, i, x)
  <1>1. PageOf(i) \in 1..Pages(h.size) /\ SlotOf(i) \in 1..PageLen(h.size, PageOf(i)) BY Slotted DEF IsHeap
  <1>2. g = [h EXCEPT !.pages[PageOf(i)][SlotOf(i)] = x] BY DEF HeapSet, HeapPageSize, PageOf, SlotOf
  <1>3. g.size = h.size /\ g = [size |-> g.size, pages |-> g.pages] /\ g.pages = [h.pages EXCEPT ![PageOf(i)] = [h.pages[PageOf(i)] EXCEPT ![SlotOf(i)] = x]]
    BY <1>2 DEF IsHeap
  <1>4. IsHeap(g) BY <1>1, <1>3 DEF IsHeap, Holds
  <1>5. ASSUME NEW j \in 1..h.size PROVE HeapGet(g, j) = IF j = i THEN x ELSE HeapGet(h, j)
    <2>1. PageOf(j) \in 1..Pages(h.size) /\ SlotOf(j) \in 1..PageLen(h.size, PageOf(j)) BY Slotted DEF IsHeap
    <2>2. i = j <=> (PageOf(i) = PageOf(j) /\ SlotOf(i) = SlotOf(j)) BY SameSlot DEF IsHeap
    <2> QED BY <1>1, <1>3, <2>1, <2>2, GetIs DEF IsHeap, Holds
  <1> QED BY <1>3, <1>4, <1>5

\* Two memories with the same records are the same.
THEOREM SameHeap == ASSUME NEW g, NEW h, IsHeap(g), IsHeap(h), g.size = h.size, \A j \in 1..h.size : HeapGet(g, j) = HeapGet(h, j)
                    PROVE  g = h
  <1> DEFINE n == h.size
  <1>1. ASSUME NEW p \in 1..Pages(n) PROVE g.pages[p] = h.pages[p]
    <2>1. ASSUME NEW q \in 1..PageLen(n, p) PROVE g.pages[p][q] = h.pages[p][q]
      <3> DEFINE j == (p - 1) * 256 + q
      <3>1. n \in Nat /\ p - 1 \in Nat /\ q \in 1..256 /\ j \in 1..n BY DEF IsHeap, Pages, PageLen
      <3>2. PageOf(j) = p /\ SlotOf(j) = q BY <3>1, At
      <3> QED BY <3>1, <3>2, GetIs
    <2>2. Holds(g.pages[p], PageLen(n, p)) /\ Holds(h.pages[p], PageLen(n, p)) BY DEF IsHeap
    <2> QED BY <2>1, <2>2 DEF Holds
  <1>2. Holds(g.pages, Pages(n)) /\ Holds(h.pages, Pages(n)) BY DEF IsHeap
  <1>3. g.pages = h.pages BY <1>1, <1>2 DEF Holds
  <1> QED BY <1>3 DEF IsHeap

LEMMA Append1 == ASSUME NEW l, NEW n, NEW x, Holds(l, n)
                 PROVE  Holds(Append(l, x), n + 1) /\ Append(l, x)[n + 1] = x /\ Len(l) = n /\ \A i \in 1..n : Append(l, x)[i] = l[i]
  <1> DEFINE S == {l[i] : i \in 1..n} \cup {x}
  <1>1. l \in Seq(S) /\ Len(l) = n
    <2>1. l \in [1..n -> S] /\ n \in Nat BY DEF Holds
    <2> QED BY <2>1
  <1>2. Append(l, x) \in Seq(S) /\ Len(Append(l, x)) = n + 1 /\ Append(l, x)[n + 1] = x /\ \A i \in 1..n : Append(l, x)[i] = l[i] BY <1>1
  <1>3. Append(l, x) = [i \in 1..(n + 1) |-> Append(l, x)[i]] BY <1>2
  <1> QED BY <1>1, <1>2, <1>3 DEF Holds

THEOREM HeapAppends == ASSUME NEW h, NEW x, IsHeap(h)
                       PROVE  LET g == HeapAppend(h, x) IN
                              /\ IsHeap(g) /\ g.size = h.size + 1 /\ HeapGet(g, h.size + 1) = x
                              /\ \A j \in 1..h.size : HeapGet(g, j) = HeapGet(h, j)
  <1> DEFINE n == h.size
             P == Pages(n)
             g == HeapAppend(h, x)
  <1>0. n \in Nat /\ P \in Nat /\ Holds(h.pages, P) /\ (\A p \in 1..P : Holds(h.pages[p], PageLen(n, p))) /\ Len(h.pages) = P BY Append1 DEF IsHeap, Holds
  <1>1. g.size = n + 1 /\ g = [size |-> g.size, pages |-> g.pages] BY DEF HeapAppend
  <1>2. PICK k \in Nat, r \in 0..255 : n = 256 * k + r /\ n \div 256 = k /\ n % 256 = r BY <1>0, Split
  <1>3. CASE r = 0
    <2>1. P = n \div 256 /\ Pages(n + 1) = P + 1 /\ PageOf(n + 1) = P + 1 /\ SlotOf(n + 1) = 1 /\ PageLen(n + 1, P + 1) = 1 /\ \A p \in 1..P : PageLen(n + 1, p) = PageLen(n, p)
      <3>1. n = 256 * k /\ P = k /\ Pages(n + 1) = k + 1 /\ PageLen(n + 1, k + 1) = 1 BY <1>2, <1>3, Full
      <3>3. PageOf(n + 1) = k + 1 /\ SlotOf(n + 1) = 1
        <4>1. n + 1 = 256 * k + 1 /\ 1 \in 1..256 BY <1>2, <1>3
        <4> QED BY <1>2, <4>1, At
      <3>2. \A p \in 1..k : PageLen(n + 1, p) = 256 /\ PageLen(n, p) = 256 BY <1>2, <1>3, Before
      <3> QED BY <1>2, <3>1, <3>2, <3>3
    <2>2. g.pages = Append(h.pages, <<x>>) BY <1>2, <1>3 DEF HeapAppend, HeapPageSize
    <2>3. Holds(g.pages, P + 1) /\ g.pages[P + 1] = <<x>> /\ \A p \in 1..P : g.pages[p] = h.pages[p] BY <1>0, <2>2, Append1
    <2>4. Holds(<<x>>, 1) BY DEF Holds
    <2>5. \A p \in 1..(P + 1) : Holds(g.pages[p], PageLen(n + 1, p)) BY <1>0, <2>1, <2>3, <2>4
    <2>6. IsHeap(g) BY <1>0, <1>1, <2>1, <2>3, <2>5 DEF IsHeap
    <2>7. ASSUME NEW j \in 1..n PROVE HeapGet(g, j) = HeapGet(h, j)
      <3>1. PageOf(j) \in 1..P BY <1>0, Slotted
      <3> QED BY <2>3, <3>1, GetIs
    <2> QED BY <1>1, <2>1, <2>3, <2>6, <2>7, GetIs
  <1>4. CASE r # 0
    <2>1. /\ P = k + 1 /\ P \in 1..P /\ Pages(n + 1) = P /\ PageOf(n + 1) = P /\ SlotOf(n + 1) = r + 1
          /\ PageLen(n, P) = r /\ PageLen(n + 1, P) = r + 1 /\ \A p \in 1..(P - 1) : PageLen(n + 1, p) = PageLen(n, p)
      <3>1. r \in 1..255 /\ r + 1 \in 1..256 /\ n + 1 = 256 * k + (r + 1) BY <1>2, <1>4
      <3>2. PageOf(n + 1) = k + 1 /\ SlotOf(n + 1) = r + 1 BY <1>2, <3>1, At
      <3>3. P = k + 1 /\ Pages(n + 1) = k + 1 /\ PageLen(n, k + 1) = r /\ PageLen(n + 1, k + 1) = r + 1 BY <1>2, <3>1, Part
      <3>4. \A p \in 1..k : PageLen(n + 1, p) = 256 /\ PageLen(n, p) = 256 BY <1>2, Before
      <3> QED BY <1>2, <3>1, <3>2, <3>3, <3>4
    <2>2. g.pages = [h.pages EXCEPT ![P] = Append(h.pages[P], x)] BY <1>0, <1>2, <1>4 DEF HeapAppend, HeapPageSize
    <2>3. Holds(h.pages[P], r) BY <1>0, <2>1
    <2>4. /\ Holds(Append(h.pages[P], x), r + 1) /\ Append(h.pages[P], x)[r + 1] = x
          /\ \A i \in 1..r : Append(h.pages[P], x)[i] = h.pages[P][i] BY <2>3, Append1
    <2>5. Holds(g.pages, P) /\ g.pages[P] = Append(h.pages[P], x) /\ \A p \in 1..(P - 1) : g.pages[p] = h.pages[p]
      BY <1>0, <2>1, <2>2 DEF Holds
    <2>6. \A p \in 1..P : Holds(g.pages[p], PageLen(n + 1, p)) BY <1>0, <2>1, <2>4, <2>5
    <2>7. IsHeap(g) BY <1>0, <1>1, <2>1, <2>5, <2>6 DEF IsHeap
    <2>8. ASSUME NEW j \in 1..n PROVE HeapGet(g, j) = HeapGet(h, j)
      <3>1. PageOf(j) \in 1..P /\ SlotOf(j) \in 1..PageLen(n, PageOf(j)) BY <1>0, Slotted
      <3>2. CASE PageOf(j) = P BY <2>1, <2>4, <2>5, <3>1, <3>2, GetIs
      <3>3. CASE PageOf(j) # P BY <1>0, <2>5, <3>1, <3>3, GetIs
      <3> QED BY <3>2, <3>3
    <2> QED BY <1>1, <2>1, <2>4, <2>5, <2>7, <2>8, GetIs
  <1> QED BY <1>3, <1>4

LEMMA Firsts == ASSUME NEW l, NEW n, NEW m \in 0..n, Holds(l, n) PROVE Holds(SubSeq(l, 1, m), m) /\ \A i \in 1..m : SubSeq(l, 1, m)[i] = l[i]
  <1> DEFINE S == {l[i] : i \in 1..n}
             f == SubSeq(l, 1, m)
  <1>1. l \in [1..n -> S] /\ n \in Nat /\ m \in Nat BY DEF Holds
  <1>2. l \in Seq(S) /\ Len(l) = n BY <1>1
  <1>3. f \in Seq(S) /\ Len(f) = m /\ \A i \in 1..m : f[i] = l[i] BY <1>1, <1>2
  <1>4. f = [i \in 1..m |-> f[i]] BY <1>3
  <1> QED BY <1>1, <1>3, <1>4 DEF Holds
THEOREM HeapTruncates == ASSUME NEW h, NEW n \in 0..h.size, IsHeap(h)
                         PROVE  LET g == HeapTruncate(h, n) IN IsHeap(g) /\ g.size = n /\ \A j \in 1..n : HeapGet(g, j) = HeapGet(h, j)
  <1> DEFINE N == h.size
             P == Pages(n)
             first == SubSeq(h.pages, 1, P)
             g == HeapTruncate(h, n)
  <1>0. N \in Nat /\ n \in Nat /\ Pages(N) \in Nat /\ P \in 0..Pages(N) /\ Holds(h.pages, Pages(N)) /\ \A p \in 1..Pages(N) : Holds(h.pages[p], PageLen(N, p)) BY DEF IsHeap, Pages
  <1>1. Holds(first, P) /\ \A p \in 1..P : first[p] = h.pages[p] BY <1>0, Firsts
  <1>2. PICK k \in Nat, r \in 0..255 : n = 256 * k + r /\ n \div 256 = k /\ n % 256 = r BY <1>0, Split
  <1>3. g.size = n /\ g = [size |-> g.size, pages |-> g.pages] /\ g.pages = IF r = 0 THEN first ELSE [first EXCEPT ![P] = SubSeq(@, 1, r)]
    BY <1>2 DEF HeapTruncate, HeapPageSize, Pages
  <1>4. \A j \in 1..n : PageOf(j) \in 1..P /\ SlotOf(j) \in 1..PageLen(n, PageOf(j)) BY <1>0, Slotted
  <1>5. CASE r = 0
    <2>1. \A p \in 1..P : PageLen(n, p) = PageLen(N, p)
      <3>1. P = k /\ n = 256 * k /\ n <= N BY <1>2, <1>5, Full
      <3> QED BY <1>0, <3>1, Before
    <2>2. ASSUME NEW p \in 1..P PROVE Holds(g.pages[p], PageLen(n, p))
      <3>1. p \in 1..Pages(N) BY <1>0
      <3>2. Holds(h.pages[p], PageLen(N, p)) BY <1>0, <3>1
      <3> QED BY <1>1, <1>3, <1>5, <2>1, <3>2
    <2>3. IsHeap(g) BY <1>0, <1>1, <1>3, <1>5, <2>2 DEF IsHeap
    <2> QED BY <1>1, <1>3, <1>4, <1>5, <2>3, GetIs
  <1>6. CASE r # 0
    <2>1. P \in 1..P /\ PageLen(n, P) = r /\ r \in 0..PageLen(N, P) /\ \A p \in 1..(P - 1) : PageLen(n, p) = PageLen(N, p)
      <3>1. P = k + 1 /\ PageLen(n, k + 1) = r BY <1>2, <1>6, Part
      <3>2. r \in 0..PageLen(N, k + 1) BY <1>0, <1>2 DEF PageLen
      <3>3. \A p \in 1..k : PageLen(n, p) = 256 /\ PageLen(N, p) = 256 BY <1>0, <1>2, Before
      <3> QED BY <1>2, <3>1, <3>2, <3>3
    <2>2. Holds(h.pages[P], PageLen(N, P)) BY <1>0, <2>1
    <2>3. Holds(SubSeq(h.pages[P], 1, r), r) /\ \A i \in 1..r : SubSeq(h.pages[P], 1, r)[i] = h.pages[P][i] BY <2>1, <2>2, Firsts
    <2>4. Holds(g.pages, P) /\ g.pages[P] = SubSeq(h.pages[P], 1, r) /\ \A p \in 1..(P - 1) : g.pages[p] = h.pages[p]
      BY <1>0, <1>1, <1>3, <1>6, <2>1 DEF Holds
    <2>5. ASSUME NEW p \in 1..P PROVE Holds(g.pages[p], PageLen(n, p))
      <3>1. CASE p = P BY <2>1, <2>3, <2>4, <3>1
      <3>2. CASE p # P
        <4>1. p \in 1..Pages(N) /\ p \in 1..(P - 1) BY <1>0, <3>2
        <4> QED BY <1>0, <2>1, <2>4, <4>1
      <3> QED BY <3>1, <3>2
    <2>6. IsHeap(g) BY <1>0, <1>3, <2>4, <2>5 DEF IsHeap
    <2>7. ASSUME NEW j \in 1..n PROVE HeapGet(g, j) = HeapGet(h, j)
      <3>1. PageOf(j) \in 1..P /\ SlotOf(j) \in 1..PageLen(n, PageOf(j)) BY <1>4
      <3>2. CASE PageOf(j) = P BY <2>1, <2>3, <2>4, <3>1, <3>2, GetIs
      <3>3. CASE PageOf(j) # P BY <1>0, <2>4, <3>1, <3>3, GetIs
      <3> QED BY <3>2, <3>3
    <2> QED BY <1>3, <2>6, <2>7
  <1> QED BY <1>5, <1>6
====
