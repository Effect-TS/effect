---- MODULE Loops ----
\* Loops. A loop takes turns: each starts from what the one before left.
EXTENDS JavaScript

IteratesTo(r, s, ctx, v) == r.c.type = "iterate" /\ r.s = s /\ r.ctx = ctx /\ r.c.value = v
\* The loop takes the turns 0 to n. S and V are the state and the value each starts with. The
\* last ends the loop, with r.
Turns(ctx, loop, S, V, n, r) ==
  /\ n \in Nat /\ LoopIteration(S[n], ctx, loop, V[n]) = r /\ r.c.type \notin {"iterate", "suspend"} /\ \A i \in 0..n : Finishes_LoopIteration(S[i], ctx, loop, V[i])
  /\ \A i \in 0..(n - 1) : IteratesTo(LoopIteration(S[i], ctx, loop, V[i]), S[i + 1], ctx, V[i + 1])
\* The loop runs in batches, of 2^k turns. A batch from turn j ends the loop, or some turns
\* later the next batch starts.
Batch(ctx, S, V, n, r, j, x) == x = r \/ \E m \in Nat : m # 0 /\ j + m <= n /\ IteratesTo(x, S[j + m], ctx, V[j + m])
LEMMA SomeTurns ==
  ASSUME NEW ctx, NEW loop, NEW S, NEW V, NEW n, NEW r, Turns(ctx, loop, S, V, n, r)
  PROVE  \A k \in Nat : \A j \in 0..n : Finishes_LoopRun(S[j], ctx, loop, V[j], k) /\ Batch(ctx, S, V, n, r, j, LoopRun(S[j], ctx, loop, V[j], k))
  <1> DEFINE P(k) == \A j \in 0..n : Finishes_LoopRun(S[j], ctx, loop, V[j], k) /\ Batch(ctx, S, V, n, r, j, LoopRun(S[j], ctx, loop, V[j], k))
             Good == {k \in Nat : P(k)}
  <1>0. n \in Nat BY DEF Turns
  <1>1. 0 \in Good
    <2>1. ASSUME NEW j \in 0..n PROVE Finishes_LoopRun(S[j], ctx, loop, V[j], 0) /\ Batch(ctx, S, V, n, r, j, LoopRun(S[j], ctx, loop, V[j], 0))
      <3>1. Finishes_LoopRun(S[j], ctx, loop, V[j], 0) BY LoopRun_Finishes DEF Turns, Inner_Finishes_LoopIteration
      <3>2. LoopRun(S[j], ctx, loop, V[j], 0) = LoopIteration(S[j], ctx, loop, V[j]) BY <3>1, LoopRun_Is DEF Inner_LoopIteration
      <3>3. CASE j = n BY <3>1, <3>2, <3>3 DEF Turns, Batch
      <3>4. CASE j # n
        <4>1. j \in 0..(n - 1) /\ 1 \in Nat /\ 1 # 0 /\ j + 1 <= n BY <1>0, <3>4
        <4> QED BY <3>1, <3>2, <4>1 DEF Turns, Batch
      <3> QED BY <3>3, <3>4
    <2> QED BY <2>1
  <1>2. ASSUME NEW k \in Good PROVE k + 1 \in Good
    <2>1. k \in Nat /\ P(k) /\ k + 1 \in Nat /\ k + 1 # 0 /\ (k + 1) - 1 = k OBVIOUS
    <2> SUFFICES ASSUME NEW j \in 0..n
                 PROVE Finishes_LoopRun(S[j], ctx, loop, V[j], k + 1) /\ Batch(ctx, S, V, n, r, j, LoopRun(S[j], ctx, loop, V[j], k + 1))
      BY <2>1
    <2>2. PICK x : x = LoopRun(S[j], ctx, loop, V[j], k) OBVIOUS
    <2>3. Finishes_LoopRun(S[j], ctx, loop, V[j], k) /\ Batch(ctx, S, V, n, r, j, x) BY <2>1, <2>2
    <2>4. CASE x = r
      <3>1. x.c.type # "iterate" BY <2>4 DEF Turns
      <3>2. Finishes_LoopRunNext(loop, k + 1, x) BY <3>1, LoopRunNext_Finishes
      <3>3. LoopRunNext(loop, k + 1, x) = r BY <2>4, <3>1, <3>2, LoopRunNext_Is
      <3>4. Finishes_LoopRun(S[j], ctx, loop, V[j], k + 1) BY <2>1, <2>2, <2>3, <3>2, LoopRun_Finishes DEF Inner_LoopRun, Inner_Finishes_LoopRun, Inner_Finishes_LoopRunNext
      <3> QED BY <2>1, <2>2, <3>3, <3>4, LoopRun_Is DEF Inner_LoopRun, Inner_LoopRunNext, Batch
    <2>5. ASSUME NEW m \in Nat, m # 0, j + m <= n, IteratesTo(x, S[j + m], ctx, V[j + m])
          PROVE Finishes_LoopRun(S[j], ctx, loop, V[j], k + 1) /\ Batch(ctx, S, V, n, r, j, LoopRun(S[j], ctx, loop, V[j], k + 1))
      <3>0. j + m \in 0..n BY <1>0, <2>5
      <3>1. PICK y : y = LoopRun(S[j + m], ctx, loop, V[j + m], k) OBVIOUS
      <3>2. Finishes_LoopRun(S[j + m], ctx, loop, V[j + m], k) /\ Batch(ctx, S, V, n, r, j + m, y) BY <2>1, <3>0, <3>1
      <3>3. Finishes_LoopRunNext(loop, k + 1, x) BY <2>1, <2>5, <3>2, LoopRunNext_Finishes DEF IteratesTo, Val, Inner_Finishes_LoopRun
      <3>4. LoopRunNext(loop, k + 1, x) = y BY <2>1, <2>5, <3>1, <3>3, LoopRunNext_Is DEF IteratesTo, Val, Inner_LoopRun
      <3>5. Finishes_LoopRun(S[j], ctx, loop, V[j], k + 1) BY <2>1, <2>2, <2>3, <3>3, LoopRun_Finishes DEF Inner_LoopRun, Inner_Finishes_LoopRun, Inner_Finishes_LoopRunNext
      <3>6. LoopRun(S[j], ctx, loop, V[j], k + 1) = y BY <2>1, <2>2, <3>4, <3>5, LoopRun_Is DEF Inner_LoopRun, Inner_LoopRunNext
      <3>7. Batch(ctx, S, V, n, r, j, y)
        <4>1. CASE y = r BY <4>1 DEF Batch
        <4>2. ASSUME NEW l \in Nat, l # 0, (j + m) + l <= n, IteratesTo(y, S[(j + m) + l], ctx, V[(j + m) + l]) PROVE Batch(ctx, S, V, n, r, j, y)
          <5>1. m + l \in Nat /\ m + l # 0 /\ j + (m + l) = (j + m) + l BY <2>5, <4>2
          <5> QED BY <4>2, <5>1 DEF Batch
        <4> QED BY <3>2, <4>1, <4>2 DEF Batch
      <3> QED BY <3>5, <3>6, <3>7
    <2> QED BY <2>3, <2>4, <2>5 DEF Batch
  <1>3. Good \in SUBSET Nat OBVIOUS
  <1>4. Good = Nat
    <2> HIDE DEF Good
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1> QED BY <1>4
\* A loop that ends never comes back to where it was.
LEMMA NoRepeat ==
  ASSUME NEW ctx, NEW loop, NEW S, NEW V, NEW n, NEW r, Turns(ctx, loop, S, V, n, r), NEW j \in 0..n, NEW d \in Nat, d # 0, j + d <= n,
         S[j + d] = S[j], V[j + d] = V[j]
  PROVE  FALSE
  <1> DEFINE Good == {i \in Nat : j + d + i <= n => S[j + d + i] = S[j + i] /\ V[j + d + i] = V[j + i]}
  <1>0. n \in Nat /\ j \in Nat BY DEF Turns
  <1>1. 0 \in Good BY <1>0
  <1>2. ASSUME NEW i \in Good PROVE i + 1 \in Good
    <2>1. ASSUME j + d + (i + 1) <= n PROVE S[j + d + (i + 1)] = S[j + (i + 1)] /\ V[j + d + (i + 1)] = V[j + (i + 1)]
      <3>1. /\ j + d + i \in 0..(n - 1) /\ j + i \in 0..(n - 1) /\ j + d + i <= n
            /\ (j + d + i) + 1 = j + d + (i + 1) /\ (j + i) + 1 = j + (i + 1)
        BY <1>0, <2>1
      <3>2. S[j + d + i] = S[j + i] /\ V[j + d + i] = V[j + i] BY <3>1
      <3>3. /\ IteratesTo(LoopIteration(S[j + d + i], ctx, loop, V[j + d + i]), S[(j + d + i) + 1], ctx, V[(j + d + i) + 1])
            /\ IteratesTo(LoopIteration(S[j + i], ctx, loop, V[j + i]), S[(j + i) + 1], ctx, V[(j + i) + 1])
        BY <3>1 DEF Turns
      <3> QED BY <3>1, <3>2, <3>3 DEF IteratesTo
    <2> QED BY <2>1
  <1>3. Good \in SUBSET Nat OBVIOUS
  <1>4. Good = Nat
    <2> HIDE DEF Good
    <2> QED BY <1>1, <1>2, <1>3, NatInduction
  <1>5. n - (j + d) \in Nat /\ j + d + (n - (j + d)) = n /\ j + (n - (j + d)) \in 0..(n - 1) BY <1>0
  <1>6. S[n] = S[j + (n - (j + d))] /\ V[n] = V[j + (n - (j + d))] BY <1>4, <1>5
  <1> QED BY <1>5, <1>6 DEF Turns, IteratesTo
THEOREM LoopEnds ==
  ASSUME NEW ctx, NEW loop, NEW S, NEW V, NEW n, NEW r, Turns(ctx, loop, S, V, n, r)
  PROVE  Finishes_LoopFrom(S[0], ctx, loop, V[0], 0) /\ LoopFrom(S[0], ctx, loop, V[0], 0) = r
  <1> DEFINE P(j) == \A k \in Nat : Finishes_LoopFrom(S[j], ctx, loop, V[j], k) /\ LoopFrom(S[j], ctx, loop, V[j], k) = r
             Good == {i \in Nat : \A j \in 0..n : n - j <= i => P(j)}
  <1>0. n \in Nat BY DEF Turns
  \* From turn j, when the loop is known to end from all the later ones.
  <1>1. ASSUME NEW j \in 0..n, \A l \in 0..n : j < l => P(l) PROVE P(j)
    <2> SUFFICES ASSUME NEW k \in Nat PROVE Finishes_LoopFrom(S[j], ctx, loop, V[j], k) /\ LoopFrom(S[j], ctx, loop, V[j], k) = r OBVIOUS
    <2>1. PICK x : x = LoopRun(S[j], ctx, loop, V[j], k) OBVIOUS
    <2>0. Finishes_LoopRun(S[j], ctx, loop, V[j], k) /\ Batch(ctx, S, V, n, r, j, x) BY <2>1, SomeTurns
    <2>2. CASE x = r
      <3>1. ~IsSuspended(x) /\ x.c.type # "iterate" BY <2>2 DEF Turns, IsSuspended
      <3>2. Finishes_LoopFromThen(loop, k, x) BY <3>1, LoopFromThen_Finishes
      <3>3. LoopFromThen(loop, k, x) = r BY <2>2, <3>1, <3>2, LoopFromThen_Is
      <3>4. Finishes_LoopFrom(S[j], ctx, loop, V[j], k) BY <2>0, <2>1, <3>1, <3>2, LoopFrom_Finishes DEF Inner_LoopRun, Inner_Finishes_LoopRun, Inner_Finishes_LoopFromThen
      <3> QED BY <2>1, <3>1, <3>3, <3>4, LoopFrom_Is DEF Inner_LoopRun, Inner_LoopFromThen
    <2>3. ASSUME NEW m \in Nat, m # 0, j + m <= n, IteratesTo(x, S[j + m], ctx, V[j + m])
          PROVE Finishes_LoopFrom(S[j], ctx, loop, V[j], k) /\ LoopFrom(S[j], ctx, loop, V[j], k) = r
      <3>0. j + m \in 0..n /\ j < j + m /\ k + 1 \in Nat BY <1>0, <2>3
      <3>1. ~(x.s = S[j] /\ x.c.value = V[j]) BY <2>3, NoRepeat DEF IteratesTo
      <3>2. ~IsSuspended(x) /\ x.c.type = "iterate" /\ x.s = S[j + m] /\ x.ctx = ctx /\ Val(x) = V[j + m] BY <2>3 DEF IteratesTo, IsSuspended, Val
      <3>3. Finishes_LoopFrom(S[j + m], ctx, loop, V[j + m], k + 1) /\ LoopFrom(S[j + m], ctx, loop, V[j + m], k + 1) = r BY <1>1, <3>0
      <3>4. Finishes_LoopFromThen(loop, k, x) BY <3>2, <3>3, LoopFromThen_Finishes DEF Inner_Finishes_LoopFrom
      <3>5. LoopFromThen(loop, k, x) = r BY <3>2, <3>3, <3>4, LoopFromThen_Is DEF Inner_LoopFrom
      <3>6. ~(k >= 10 /\ x.c.type = "iterate" /\ x.s = S[j] /\ x.ctx = ctx /\ Val(x) = V[j]) BY <3>1 DEF Val
      <3>7. Finishes_LoopFrom(S[j], ctx, loop, V[j], k) BY <2>0, <2>1, <3>2, <3>4, <3>6, LoopFrom_Finishes DEF Inner_LoopRun, Inner_Finishes_LoopRun, Inner_Finishes_LoopFromThen
      <3> QED BY <2>1, <3>2, <3>5, <3>6, <3>7, LoopFrom_Is DEF Inner_LoopRun, Inner_LoopFromThen
    <2> QED BY <2>0, <2>2, <2>3 DEF Batch
  <1> HIDE DEF P
  <1>2. 0 \in Good
    <2>1. \A j \in 0..n : n - j <= 0 => \A l \in 0..n : ~(j < l) BY <1>0
    <2> QED BY <1>1, <2>1
  <1>3. ASSUME NEW i \in Good PROVE i + 1 \in Good
    <2>1. ASSUME NEW j \in 0..n, n - j <= i + 1 PROVE P(j)
      <3>1. \A l \in 0..n : j < l => n - l <= i BY <1>0, <2>1
      <3> QED BY <1>1, <3>1
    <2> QED BY <2>1
  <1>4. Good \in SUBSET Nat OBVIOUS
  <1>5. Good = Nat
    <2> HIDE DEF Good
    <2> QED BY <1>2, <1>3, <1>4, NatInduction
  <1>6. 0 \in 0..n /\ n - 0 <= n /\ n \in Good BY <1>0, <1>5
  <1> QED BY <1>6 DEF P
====
