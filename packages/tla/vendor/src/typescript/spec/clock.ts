import {
  type DefinitionPatch,
  type GeneratedDefinition,
  getGeneratedDefinition,
  getPatchedDefinitions,
  type Library,
} from "./library";

export const CLOCK_STOP = `Assert(FALSE, "tla-ts can't read the host's clock, whose time each run reads anew")`;

const MOST_CLOCK_FORKS = 16;

const DEFINITIONS = String.raw`ClockStop == ${CLOCK_STOP}
ClockForkStop == Assert(FALSE, "tla-ts can't tell which way a comparison of times the host's clock gives goes outside a step, which alone takes each way")
ClockForksStop == Assert(FALSE, "tla-ts can't take each way of a step whose comparisons of times the host's clock gives fork more than ${MOST_CLOCK_FORKS} times")
ClockRangeStop == Assert(FALSE, "tla-ts can't bound how Node rounds a sum of a time the host's clock gives beyond 2^45 ms")
ClockLostStop == Assert(FALSE, "tla-ts can't relate a sum of times the host's clock gives to the times it adds")
ClockBlindStop == Assert(FALSE, "tla-ts can't relate a sum of times the host's clock gives to a time other than 0 where the comparison changes what the step does")
ClockOffGridStop == Assert(FALSE, "tla-ts can't relate a time the host's clock gives to a number that isn't a multiple of 2^-9 ms where the comparison changes what the step does")
ClockInf == [inf |-> TRUE]
ClockZero == [c |-> [neg |-> FALSE, mag |-> <<>>], ns |-> TRUE]
ClockStart == [nodes |-> <<>>, bounds |-> [i \in 0..0 |-> [j \in 0..0 |-> ClockZero]], last |-> 0, forced |-> Empty, taken |-> <<>>]
ClockOrders == {"lt", "eq", "gt"}
ClockDigits == <<"0", "1", "2", "3", "4", "5", "6", "7", "8", "9">>
IsClock(v) == v.type = "number" /\ "host" \in DOMAIN v /\ v.host = "clock"
ClockIn(values) == \E i \in DOMAIN values : values[i] \notin {None, Empty, Absent} /\ IsClock(values[i])
ClockValue(clock, p, n, c) == [type |-> "number", host |-> "clock", clock |-> clock, p |-> p, n |-> n, c |-> c]
ClockBound(c, ns) == [c |-> c, ns |-> ns]
ClockIsInf(b) == "inf" \in DOMAIN b
ClockSum(a, b) == IF ClockIsInf(a) \/ ClockIsInf(b) THEN ClockInf ELSE ClockBound(BigIntAdd(a.c, b.c), a.ns /\ b.ns)
ClockTighter(a, b) ==
  IF ClockIsInf(a) THEN FALSE
  ELSE IF ClockIsInf(b) THEN TRUE
  ELSE IF a.c # b.c THEN BigIntLess(a.c, b.c)
  ELSE ~a.ns /\ b.ns
ClockMin(a, b) == IF ClockTighter(b, a) THEN b ELSE a
ClockMinFrom(f, i, acc) == IF i > Len(f) THEN acc ELSE ClockMinFrom(f, i + 1, ClockMin(acc, f[i]))
ClockFree(ids, i) == IF i \in ids THEN ClockFree(ids, i + 1) ELSE i
ClockUnit == [neg |-> FALSE, mag |-> <<512>>]
ClockLoose(b) == IF ClockIsInf(b) THEN b ELSE ClockBound(BigIntAdd(b.c, ClockUnit), TRUE)
ClockIsDate(t, x) == x = 0 \/ t.nodes[x].clock = "date"
ClockFit(t, x, y, b) ==
  IF ClockIsInf(b) \/ x = y \/ ~ClockIsDate(t, x) \/ ~ClockIsDate(t, y) THEN b
  ELSE ClockBound(BigIntShift(BigIntShift(IF b.ns THEN b.c ELSE BigIntSub(b.c, BigIntFromInt(1)), -9), 9), TRUE)
ClockAdmits(t, x, y, b) == ~ClockTighter(ClockSum(t.bounds[y][x], ClockFit(t, x, y, b)), ClockZero)
ClockConstrain(t, x, y, b) ==
  LET d == t.bounds
      f == ClockFit(t, x, y, b)
  IN [t EXCEPT !.bounds = [i \in DOMAIN d |-> [j \in DOMAIN d |-> ClockMin(d[i][j], ClockSum(ClockSum(d[i][x], f), d[y][j]))]]]
ClockGrow(d, k, up, down) ==
  LET order == SortInts(DOMAIN d)
      row == [j \in DOMAIN d |-> ClockMinFrom([x \in DOMAIN order |-> ClockSum(up[order[x]], d[order[x]][j])], 1, ClockInf)]
      col == [i \in DOMAIN d |-> ClockMinFrom([x \in DOMAIN order |-> ClockSum(d[i][order[x]], down[order[x]])], 1, ClockInf)]
  IN [i \in DOMAIN d \cup {k} |-> [j \in DOMAIN d \cup {k} |->
       CASE i = k /\ j = k -> ClockZero
         [] i = k -> row[j]
         [] j = k -> col[i]
         [] OTHER -> ClockMin(d[i][j], ClockSum(col[i], row[j]))]]
ClockAdded(s, node, up, down) ==
  LET t == s.time
      k == ClockFree(DOMAIN t.nodes, 1)
  IN [s |-> [s EXCEPT !.time = [t EXCEPT !.nodes = (k :> node) @@ @, !.bounds = ClockGrow(@, k, up, down),
                                         !.last = IF node.clock = "perf" /\ node.kind = "read" THEN k ELSE @]],
      v |-> ClockValue(node.clock, k, 0, BigIntZero)]
ClockRead(s, clock) ==
  LET t == s.time
      range == ClockBound(BigIntShift(BigIntMul(BigIntFromInt(86400000), BigIntFromInt(100000000)), 9), TRUE)
      top == ClockBound(BigIntAdd(BigIntDiv(BigIntOf(FALSE, BNPow2(73)), BigIntFromInt(1000000)), BigIntFromInt(1)), TRUE)
      a == ClockAdded(s, [clock |-> clock, kind |-> "read", p |-> 0, n |-> 0, c |-> BigIntZero],
                      [w \in DOMAIN t.bounds |-> IF w # 0 THEN ClockInf ELSE IF clock = "perf" THEN top ELSE range],
                      [w \in DOMAIN t.bounds |-> CASE w = 0 -> IF clock = "perf" THEN ClockZero ELSE range
                                              [] clock = "perf" /\ w = t.last -> ClockZero
                                              [] OTHER -> ClockInf])
  IN Ok(a.s, a.v)
ClockFormulaOf(t, w) == [p |-> t.nodes[w].p, n |-> t.nodes[w].n, c |-> t.nodes[w].c]
ClockHigh(t, f) == ClockSum(t.bounds[f.p][f.n], ClockBound(f.c, TRUE))
ClockLow(t, f) == ClockSum(t.bounds[f.n][f.p], ClockBound(BigIntNeg(f.c), TRUE))
ClockWithout(seq, x) ==
  LET i == CHOOSE i \in DOMAIN seq : seq[i] = x IN SubSeq(seq, 1, i - 1) \o SubSeq(seq, i + 1, Len(seq))
ClockCancel(pos, neg, c) ==
  IF \E i \in DOMAIN pos : pos[i] \in Range(neg)
  THEN LET x == pos[CHOOSE i \in DOMAIN pos : pos[i] \in Range(neg)] IN ClockCancel(ClockWithout(pos, x), ClockWithout(neg, x), c)
  ELSE IF Len(pos) > 1 \/ Len(neg) > 1 THEN Empty
  ELSE [p |-> IF pos = <<>> THEN 0 ELSE pos[1], n |-> IF neg = <<>> THEN 0 ELSE neg[1], c |-> c]
ClockCombine(pos, neg, c) == ClockCancel(SelectSeq(pos, LAMBDA x : x # 0), SelectSeq(neg, LAMBDA x : x # 0), c)
ClockAtMost(b, slack) ==
  IF ~ClockTighter(ClockZero, b) THEN ClockMin(ClockZero, ClockBound(BigIntAdd(b.c, slack), TRUE))
  ELSE IF ClockIsInf(b) THEN b ELSE ClockBound(BigIntAdd(b.c, slack), TRUE)
ClockEdge(t, f, w, isUp) ==
  LET g == ClockCombine(<<f.p>>, <<f.n, w>>, f.c)
      direct == IF g = Empty THEN ClockInf ELSE ClockAtMost(IF isUp THEN ClockHigh(t, g) ELSE ClockLow(t, g), ClockUnit)
      fw == IF w = 0 \/ t.nodes[w].kind # "round" THEN Empty ELSE ClockFormulaOf(t, w)
      h == IF fw = Empty THEN Empty ELSE ClockCombine(<<f.p, fw.n>>, <<f.n, fw.p>>, BigIntSub(f.c, fw.c))
      paired == IF h = Empty THEN ClockInf ELSE ClockAtMost(IF isUp THEN ClockHigh(t, h) ELSE ClockLow(t, h), BigIntAdd(ClockUnit, ClockUnit))
  IN ClockMin(direct, paired)
ClockRound(s, f) ==
  LET t == s.time
      found == {i \in DOMAIN t.nodes : t.nodes[i].kind = "round" /\ ClockFormulaOf(t, i) = f}
      limit == ClockBound(BigIntOf(FALSE, BNPow2(54)), TRUE)
      a == ClockAdded(s, [clock |-> "perf", kind |-> "round", p |-> f.p, n |-> f.n, c |-> f.c],
                      [w \in DOMAIN t.bounds |-> ClockEdge(t, f, w, TRUE)], [w \in DOMAIN t.bounds |-> ClockEdge(t, f, w, FALSE)])
  IN IF found # {} THEN Ok(s, ClockValue("perf", CHOOSE i \in found : TRUE, 0, BigIntZero))
     ELSE IF ClockTighter(limit, ClockHigh(t, f)) \/ ClockTighter(limit, ClockLow(t, f)) THEN ClockRangeStop
     ELSE Ok(a.s, a.v)
ClockIsSumNode(t, x) == x # 0 /\ t.nodes[x].kind = "sum"
ClockIsSum(t, v) == IsClock(v) /\ ClockIsSumNode(t, v.p)
ClockTermsOf(t, v) ==
  CASE ClockIsSum(t, v) -> t.nodes[v.p].terms
    [] IsClock(v) /\ ClockIsRound(t, v.p) /\ v.n = 0 /\ v.c = BigIntZero -> <<ClockFormulaOf(t, v.p)>>
    [] OTHER -> <<ClockTermOf(v)>>
ClockNegated(f) == [p |-> f.n, n |-> f.p, c |-> BigIntNeg(f.c)]
ClockSumFrom(t, fs, i, acc, isUp) ==
  IF i > Len(fs) THEN acc ELSE ClockSumFrom(t, fs, i + 1, ClockSum(acc, IF isUp THEN ClockHigh(t, fs[i]) ELSE ClockLow(t, fs[i])), isUp)
ClockSumOf(s, a, op, b) ==
  LET t == s.time
      right == ClockTermsOf(t, b)
      all == SelectSeq(ClockTermsOf(t, a) \o (IF op = "+" THEN right ELSE [i \in DOMAIN right |-> ClockNegated(right[i])]),
                       LAMBDA f : f # [p |-> 0, n |-> 0, c |-> BigIntZero])
      found == {i \in DOMAIN t.nodes : ClockIsSumNode(t, i) /\ t.nodes[i].terms = all}
      slack == BigIntMul(ClockUnit, BigIntFromInt(Len(all)))
      high == ClockSumFrom(t, all, 1, ClockZero, TRUE)
      low == ClockSumFrom(t, all, 1, ClockZero, FALSE)
      limit == ClockBound(BigIntOf(FALSE, BNPow2(54)), TRUE)
      added == ClockAdded(s, [clock |-> "perf", kind |-> "sum", p |-> 0, n |-> 0, c |-> BigIntZero, terms |-> all],
                          [w \in DOMAIN t.bounds |-> IF w # 0 \/ ClockTighter(limit, high) THEN ClockInf ELSE ClockAtMost(high, slack)],
                          [w \in DOMAIN t.bounds |-> IF w # 0 \/ ClockTighter(limit, low) THEN ClockInf ELSE ClockAtMost(low, slack)])
  IN IF found # {} THEN Ok(s, ClockValue("perf", CHOOSE i \in found : TRUE, 0, BigIntZero))
     ELSE Ok(added.s, added.v)
ClockUnits(v) ==
  LET w == NumMultiply(v.value, NumIntNum(512)) IN
  IF "host" \in DOMAIN v \/ ~NumIsFinite(w) \/ ~NumIsIntegral(w) THEN Empty
  ELSE LET k == IntegralNumberToBigInt(w) IN IF BNCompare(k.mag, BNPow2(62)) > 0 THEN Empty ELSE k
ClockTermOf(v) ==
  IF IsClock(v) THEN [p |-> v.p, n |-> v.n, c |-> v.c]
  ELSE LET k == ClockUnits(v) IN IF k = Empty THEN Empty ELSE [p |-> 0, n |-> 0, c |-> k]
ClockNumberOf(v) ==
  CASE IsClock(v) -> v
    [] "host" \in DOMAIN v -> RandomReadStop
    [] v.type = "bigint" -> ClockStop
    [] OTHER -> PrimitiveToNumber(v)
ClockIsNaN(v) == ~IsClock(v) /\ "host" \notin DOMAIN v /\ v.type # "bigint" /\ NumIsNaN(PrimitiveToNumber(v).value)
ClockOutcomes(t, u, v, c, m) ==
  {o \in ClockOrders :
     CASE o = "lt" -> ClockAdmits(t, u, v, ClockBound(BigIntNeg(c), FALSE))
       [] o = "gt" -> ClockAdmits(t, v, u, ClockBound(c, FALSE))
       [] OTHER -> ClockAdmits(t, u, v, ClockBound(BigIntAdd(BigIntNeg(c), m), TRUE)) /\ ClockAdmits(t, v, u, ClockBound(BigIntAdd(c, m), TRUE))}
ClockApply(t, u, v, c, run, m) ==
  CASE run = {"lt"} -> ClockConstrain(t, u, v, ClockBound(BigIntNeg(c), FALSE))
    [] run = {"gt"} -> ClockConstrain(t, v, u, ClockBound(c, FALSE))
    [] run = {"lt", "eq"} -> ClockConstrain(t, u, v, ClockBound(BigIntAdd(BigIntNeg(c), m), TRUE))
    [] run = {"eq", "gt"} -> ClockConstrain(t, v, u, ClockBound(BigIntAdd(c, m), TRUE))
    [] OTHER -> ClockConstrain(ClockConstrain(t, u, v, ClockBound(BigIntAdd(BigIntNeg(c), m), TRUE)), v, u, ClockBound(BigIntAdd(c, m), TRUE))
ClockApplyAll(t, syncs, run) ==
  IF syncs = <<>> THEN t
  ELSE ClockApplyAll(ClockApply(t, Head(syncs).u, Head(syncs).v, Head(syncs).c, run, Head(syncs).m), Tail(syncs), run)
ClockIsRound(t, x) == x # 0 /\ t.nodes[x].kind = "round"
ClockSyncs(t, u, v, c) ==
  LET fu == ClockFormulaOf(t, u)
      fv == ClockFormulaOf(t, v)
      byU == IF ClockIsRound(t, u) /\ (v = 0 \/ c = BigIntZero) THEN ClockCombine(<<fu.p>>, <<fu.n, v>>, BigIntAdd(fu.c, c)) ELSE Empty
      byV == IF ClockIsRound(t, v) /\ (u = 0 \/ c = BigIntZero) THEN ClockCombine(<<u, fv.n>>, <<fv.p>>, BigIntSub(c, fv.c)) ELSE Empty
      slack(isExact) == IF isExact THEN BigIntZero ELSE ClockUnit
  IN (IF byU = Empty THEN <<>> ELSE <<[u |-> byU.p, v |-> byU.n, c |-> byU.c, m |-> slack(v = 0 /\ c = BigIntZero)]>>)
     \o (IF byV = Empty THEN <<>> ELSE <<[u |-> byV.p, v |-> byV.n, c |-> byV.c, m |-> slack(u = 0 /\ c = BigIntZero)]>>)
ClockFeasible(t, syncs) ==
  IF syncs = <<>> THEN ClockOrders
  ELSE ClockOutcomes(t, Head(syncs).u, Head(syncs).v, Head(syncs).c, Head(syncs).m) \cap ClockFeasible(t, Tail(syncs))
ClockGroups(order, truth) ==
  IF order = <<>> THEN <<>>
  ELSE LET rest == ClockGroups(Tail(order), truth) IN
       IF rest # <<>> /\ truth[Head(order)] = truth[CHOOSE o \in Head(rest) : TRUE]
       THEN <<{Head(order)} \cup Head(rest)>> \o Tail(rest)
       ELSE <<{Head(order)}>> \o rest
ClockTermFix(t, f, run) ==
  IF t = Empty THEN Empty
  ELSE LET syncs == ClockSyncs(t, f.p, f.n, f.c) IN
       IF run \subseteq ClockOutcomes(t, f.p, f.n, f.c, BigIntZero) \cap ClockFeasible(t, syncs)
       THEN ClockApplyAll(ClockApply(t, f.p, f.n, f.c, run, BigIntZero), syncs, run) ELSE Empty
ClockFirstPositive(t, fs, i, k) ==
  IF t = Empty \/ i > Len(fs) \/ i > k THEN t ELSE ClockFirstPositive(ClockTermFix(t, fs[i], IF i = k THEN {"gt"} ELSE {"eq"}), fs, i + 1, k)
ClockSplits(t, x, positive) ==
  LET fs == t.nodes[x].terms
      split(k) == [order |-> IF k > Len(fs) THEN "eq" ELSE positive,
                   t |-> ClockFirstPositive(ClockTermFix(t, [p |-> x, n |-> 0, c |-> BigIntZero], IF k > Len(fs) THEN {"eq"} ELSE {"gt"}), fs, 1, k)]
  IN SelectSeq([k \in 1..(Len(fs) + 1) |-> split(k)], LAMBDA r : r.t # Empty)
ClockIsZeroTest(t, u, v, c) ==
  LET x == IF ClockIsSumNode(t, u) THEN u ELSE v IN
  c = BigIntZero /\ ((ClockIsSumNode(t, u) /\ v = 0) \/ (ClockIsSumNode(t, v) /\ u = 0))
  /\ \A i \in DOMAIN t.nodes[x].terms : ~ClockTighter(ClockZero, ClockLow(t, t.nodes[x].terms[i]))
ClockDecide(s, u, v, c, truth) ==
  LET t == s.time
      syncs == ClockSyncs(t, u, v, c)
      feasible == ClockOutcomes(t, u, v, c, BigIntZero) \cap ClockFeasible(t, syncs)
      runs == ClockGroups(SelectSeq(<<"lt", "eq", "gt">>, LAMBDA o : o \in feasible), truth)
      j == Len(t.taken) + 1
      choice == IF t.forced = Empty THEN ClockForkStop ELSE IF j <= Len(t.forced) THEN t.forced[j] ELSE IF j > ${MOST_CLOCK_FORKS} THEN ClockForksStop ELSE 1
      run == runs[choice]
      applied == ClockApplyAll(ClockApply(t, u, v, c, run, BigIntZero), syncs, run)
      splits == ClockSplits(t, IF u = 0 THEN v ELSE u, IF u = 0 THEN "lt" ELSE "gt")
      split == splits[choice]
  IN IF runs = <<>> THEN ClockLostStop
     ELSE IF Len(runs) = 1 THEN [s |-> s, b |-> truth[CHOOSE o \in runs[1] : TRUE]]
     ELSE IF ClockIsSumNode(t, u) \/ ClockIsSumNode(t, v) THEN
       IF ~ClockIsZeroTest(t, u, v, c)
       THEN [s |-> [s EXCEPT !.time.taken = Append(@, [choice |-> choice, count |-> Len(runs), isBlind |-> TRUE,
                                                       fact |-> [u |-> u, v |-> v, c |-> c, run |-> run]])],
             b |-> truth[CHOOSE o \in run : TRUE]]
       ELSE [s |-> [s EXCEPT !.time = [split.t EXCEPT !.taken = Append(@, [choice |-> choice, count |-> Len(splits), isBlind |-> FALSE,
                                                                         fact |-> [u |-> u, v |-> v, c |-> c, run |-> {split.order}]])]],
             b |-> truth[split.order]]
     ELSE [s |-> [s EXCEPT !.time = [applied EXCEPT !.taken = Append(@, [choice |-> choice, count |-> Len(runs), isBlind |-> FALSE,
                                                                       fact |-> [u |-> u, v |-> v, c |-> c, run |-> run]])]],
           b |-> truth[CHOOSE o \in run : TRUE]]
ClockIsOffGrid(v) == ~IsClock(v) /\ ~NumIsIntegral(NumMultiply(v.value, NumIntNum(512)))
ClockOffGrid(s, u, v, c, k, truth) ==
  LET t == s.time
      low == IntegralNumberToBigInt(MathFloor(c))
      isBelow == ClockAdmits(t, u, v, ClockBound(BigIntNeg(BigIntAdd(low, BigIntFromInt(1))), TRUE))
      isAbove == ClockAdmits(t, v, u, ClockBound(low, TRUE))
      runs == ClockGroups(SelectSeq(<<"lt", "eq", "gt">>, LAMBDA o : IF o = "lt" THEN isBelow ELSE IF o = "gt" THEN isAbove ELSE isBelow /\ isAbove), truth)
      j == Len(t.taken) + 1
      choice == IF t.forced = Empty THEN ClockForkStop ELSE IF j <= Len(t.forced) THEN t.forced[j] ELSE 1
  IN IF Len(runs) = 1 THEN [s |-> s, b |-> truth[CHOOSE o \in runs[1] : TRUE]]
     ELSE [s |-> [s EXCEPT !.time.taken = Append(@, [choice |-> choice, count |-> Len(runs), isBlind |-> TRUE,
                                                     fact |-> [u |-> u, v |-> v, k |-> k, run |-> runs[choice]]])],
           b |-> truth[CHOOSE o \in runs[choice] : TRUE]]
ClockCompare(s, x, y, truth, unordered) ==
  LET a == ClockNumberOf(x)
      b == ClockNumberOf(y)
      ta == ClockTermOf(a)
      tb == ClockTermOf(b)
      delta == ClockCombine(<<ta.p, tb.n>>, <<ta.n, tb.p>>, BigIntSub(ta.c, tb.c))
  IN CASE ClockIsNaN(x) \/ ClockIsNaN(y) -> [s |-> s, b |-> unordered]
       [] ~IsClock(a) /\ a.value \in {PosInf, NegInf} -> [s |-> s, b |-> truth[IF a.value = PosInf THEN "gt" ELSE "lt"]]
       [] ~IsClock(b) /\ b.value \in {PosInf, NegInf} -> [s |-> s, b |-> truth[IF b.value = PosInf THEN "lt" ELSE "gt"]]
       [] IsClock(b) /\ b.c = BigIntZero /\ ClockIsOffGrid(a) ->
            ClockOffGrid(s, b.n, b.p, NumMultiply(a.value, NumIntNum(512)), NumUnaryMinus(a.value), truth)
       [] IsClock(a) /\ a.c = BigIntZero /\ ClockIsOffGrid(b) ->
            ClockOffGrid(s, a.p, a.n, NumUnaryMinus(NumMultiply(b.value, NumIntNum(512))), b.value, truth)
       [] (IsClock(a) /\ IsClock(b) /\ a.clock # b.clock) \/ ta = Empty \/ tb = Empty -> ClockStop
       [] delta = Empty -> ClockStop
       [] OTHER -> ClockDecide(s, delta.p, delta.n, delta.c, truth)
ClockLessResult(s, x, y) ==
  IF ClockIsNaN(x) \/ ClockIsNaN(y) THEN Ok(s, Undefined)
  ELSE LET r == ClockCompare(s, x, y, [o \in ClockOrders |-> o = "lt"], FALSE) IN Ok(r.s, Bool(r.b))
ClockStrictResult(s, x, op, y) ==
  IF x.type # y.type THEN Ok(s, Bool(op = "!=="))
  ELSE LET r == ClockCompare(s, x, y, [o \in ClockOrders |-> (o = "eq") = (op = "===")], op = "!==") IN Ok(r.s, Bool(r.b))
ClockLooseEqual(s, x, y) ==
  LET other == IF IsClock(x) THEN y ELSE x IN
  CASE IsObject(other) ->
         LET p == ToPrimitive(s, other, "none") IN
         IF IsAbrupt(p) THEN p ELSE IF IsClock(x) THEN IsLooselyEqual(p.s, x, Val(p)) ELSE IsLooselyEqual(p.s, Val(p), y)
    [] IsNullish(other) \/ IsSymbol(other) -> Ok(s, False)
    [] OTHER -> LET r == ClockCompare(s, x, y, [o \in ClockOrders |-> o = "eq"], FALSE) IN Ok(r.s, Bool(r.b))
ClockToNumeric(s, v) ==
  LET p == ToPrimitive(s, v, "number") IN
  IF IsAbrupt(p) \/ IsClock(Val(p)) THEN p ELSE ToNumeric(p.s, Val(p))
ClockNumeric(s, v) == IF IsClock(v) THEN Ok(s, v) ELSE ToNumeric(s, v)
ClockBinary(s, lval, op, rval) ==
  IF op \notin {"+", "-"} THEN ClockStop
  ELSE IF op = "-" THEN
    LET ln == ClockToNumeric(s, lval) IN IF IsAbrupt(ln) THEN ln ELSE
    LET rn == ClockToNumeric(ln.s, rval) IN IF IsAbrupt(rn) THEN rn ELSE ClockArith(rn.s, Val(ln), op, Val(rn))
  ELSE
    LET lp == ToPrimitive(s, lval, "none") IN IF IsAbrupt(lp) THEN lp ELSE
    LET rp == ToPrimitive(lp.s, rval, "none") IN IF IsAbrupt(rp) THEN rp ELSE
    IF IsString(Val(lp)) \/ IsString(Val(rp)) THEN ClockStop ELSE
    LET ln == ClockNumeric(rp.s, Val(lp)) IN IF IsAbrupt(ln) THEN ln ELSE
    LET rn == ClockNumeric(ln.s, Val(rp)) IN IF IsAbrupt(rn) THEN rn ELSE ClockArith(rn.s, Val(ln), op, Val(rn))
ClockArith(s, x, op, y) ==
  LET a == ClockNumberOf(x)
      b == ClockNumberOf(y)
      ta == ClockTermOf(a)
      tb == ClockTermOf(b)
      clock == IF IsClock(a) THEN a.clock ELSE b.clock
      delta == IF op = "+" THEN ClockCombine(<<ta.p, tb.p>>, <<ta.n, tb.n>>, BigIntAdd(ta.c, tb.c))
               ELSE ClockCombine(<<ta.p, tb.n>>, <<ta.n, tb.p>>, BigIntSub(ta.c, tb.c))
  IN CASE x.type = "bigint" \/ y.type = "bigint" -> ThrowTypeError(s)
       [] op \notin {"+", "-"} -> ClockStop
       [] ClockIsNaN(a) \/ ClockIsNaN(b) -> Ok(s, Num(NaN))
       [] ~IsClock(a) /\ a.value \in {PosInf, NegInf} -> Ok(s, a)
       [] ~IsClock(b) /\ b.value \in {PosInf, NegInf} -> Ok(s, IF op = "+" THEN b ELSE Num(NumNeg(b.value)))
       [] (IsClock(a) /\ IsClock(b) /\ a.clock # b.clock) \/ ta = Empty \/ tb = Empty -> ClockStop
       [] (~IsClock(a) /\ ~NumIsIntegral(a.value)) \/ (~IsClock(b) /\ ~NumIsIntegral(b.value)) -> ClockStop
       [] delta # Empty /\ delta.p = 0 /\ delta.n = 0 -> Ok(s, Num(BigIntToNumber(BigIntShift(delta.c, -9))))
       [] delta # Empty /\ clock = "perf" /\ delta.n = 0 /\ delta.c = BigIntZero -> Ok(s, ClockValue("perf", delta.p, 0, BigIntZero))
       [] clock = "perf" /\ (delta = Empty \/ ClockIsSum(s.time, a) \/ ClockIsSum(s.time, b)) -> ClockSumOf(s, a, op, b)
       [] delta = Empty -> ClockStop
       [] clock = "date" -> IF BNCompare(delta.c.mag, BNPow2(62)) > 0 THEN ClockStop ELSE Ok(s, ClockValue("date", delta.p, delta.n, delta.c))
       [] OTHER -> ClockRound(s, delta)
ClockThisTime(s, v) ==
  IF IsObject(v) /\ O(s, v).class = "date" THEN Ok(s, O(s, v).slots.data) ELSE ThrowTypeError(s)
ClockDate(s, v) == IF v.clock = "date" /\ v.n = 0 /\ v.c = BigIntZero THEN Ok(s, v) ELSE ClockStop
ClockJoin(texts) == IF texts = <<>> THEN "" ELSE Head(texts) \o ClockJoin(Tail(texts))
ClockNumberText(x) ==
  LET units == NumToString(x) IN
  ClockJoin([i \in DOMAIN units |-> CASE units[i] = 45 -> "-" [] units[i] = 46 -> "." [] units[i] = 43 -> "+" [] units[i] = 101 -> "e"
                                       [] OTHER -> ClockDigits[units[i] - 47]])
ClockIntText(c) == ClockNumberText(NumFromBigNat(c.neg, c.mag, -9))
ClockNodeText(t, i) ==
  LET node == t.nodes[i] IN
  IF node.kind = "read"
  THEN (IF node.clock = "perf" THEN "performance.now() read " ELSE "Date.now() read ")
       \o ToString(Cardinality({j \in DOMAIN t.nodes : j <= i /\ t.nodes[j].kind = "read" /\ t.nodes[j].clock = node.clock}))
  ELSE IF node.kind = "value" THEN "a time of an earlier step"
  ELSE IF node.kind = "sum" THEN "(" \o ClockJoin([k \in DOMAIN node.terms |-> (IF k = 1 THEN "" ELSE " + ")
                                                      \o ClockTermText(t, node.terms[k].p, node.terms[k].n, node.terms[k].c)]) \o ")"
  ELSE "(" \o ClockTermText(t, node.p, node.n, node.c) \o ")"
ClockTermText(t, p, n, c) ==
  (CASE p # 0 /\ n # 0 -> ClockNodeText(t, p) \o " - " \o ClockNodeText(t, n)
     [] p # 0 -> ClockNodeText(t, p)
     [] n # 0 -> "-" \o ClockNodeText(t, n)
     [] OTHER -> "0")
  \o (IF c = BigIntZero THEN "" ELSE IF c.neg THEN " - " \o ClockIntText(BigIntNeg(c)) ELSE " + " \o ClockIntText(c))
ClockFactText(t, fact) ==
  ClockTermText(t, fact.u, fact.v, BigIntZero)
  \o (CASE fact.run = {"lt"} -> " < " [] fact.run = {"gt"} -> " > " [] fact.run = {"eq"} -> " = "
        [] fact.run = {"lt", "eq"} -> " <= " [] OTHER -> " >= ")
  \o (IF "k" \in DOMAIN fact THEN ClockNumberText(fact.k) ELSE ClockIntText(BigIntNeg(fact.c)))
ClockTrace(s) ==
  IF s.time.taken = <<>> THEN TRUE
  ELSE PrintT("tla-ts takes the run where the host's clock gives "
              \o ClockJoin([i \in DOMAIN s.time.taken |-> (IF i = 1 THEN "" ELSE ", ") \o ClockFactText(s.time, s.time.taken[i].fact)]))`;

export const CLOCK_CANONICAL = String.raw`ClockRealm(s) == [objects |-> s.objs.size, environments |-> s.envs.size, clocks |-> TRUE, objs |-> s.objs]
ClockObjectNodes(o, r) ==
  Range(ObjectRefs(o, r))
  \cup (CASE o.class \in {"number", "date"} -> Range(ObjectRef(o.slots.data, r))
          [] o.class = "weakMap" -> UNION {Range(MaybeRef(o.slots.weakMapData[k], r)) : k \in DOMAIN o.slots.weakMapData}
          [] OTHER -> {})
ClockHolders(s, initial) ==
  LET r == ClockRealm(s)
      objects == {i \in Range(ChangedRealmObjects(s, initial)) \cup ((initial.objs.size + 1)..s.objs.size) :
                    ClockObjectNodes(HeapGet(s.objs, i), r) # {}}
      envs == {i \in 1..s.envs.size : EnvironmentRefs(HeapGet(s.envs, i), r) # <<>>}
      modules == {i \in DOMAIN s.modules : ModuleRefs(s.modules[i], r) # <<>>}
  IN [nodes |-> (UNION {ClockObjectNodes(HeapGet(s.objs, i), r) : i \in objects})
                \cup (UNION {Range(EnvironmentRefs(HeapGet(s.envs, i), r)) : i \in envs})
                \cup (UNION {Range(ModuleRefs(s.modules[i], r)) : i \in modules}),
      objects |-> objects, envs |-> envs, modules |-> modules]
ClockRenamedObject(o, names, r) ==
  LET renamed == RenameObject(o, names, r) IN
  IF o.class \in {"number", "date"} THEN [renamed EXCEPT !.slots.data = RenameValue(@, names, r)] ELSE renamed
RECURSIVE ClockRenamedObjects(_, _, _, _)
ClockRenamedObjects(h, ids, names, r) ==
  IF ids = <<>> THEN h
  ELSE ClockRenamedObjects(HeapSet(h, Head(ids), ClockRenamedObject(HeapGet(h, Head(ids)), names, r)), Tail(ids), names, r)
ClockCanon(s) ==
  LET t == s.time
      r == ClockRealm(s)
      holders == ClockHolders(s, InitialState)
      held == holders.nodes \cup (IF t.last = 0 THEN {} ELSE {t.last})
      kept == held \cup UNION {UNION {{f.p, f.n} \ {0} : f \in Range(t.nodes[x].terms)} : x \in {y \in held : ClockIsSumNode(t, y)}}
      order == SortInts(kept)
      names == [x \in kept \cup {0} |-> IF x = 0 THEN 0 ELSE CHOOSE i \in DOMAIN order : order[i] = x]
      old == [i \in 0..Len(order) |-> IF i = 0 THEN 0 ELSE order[i]]
      node(x) ==
        CASE x.kind = "sum" -> [x EXCEPT !.terms = [i \in DOMAIN @ |-> [@[i] EXCEPT !.p = names[@], !.n = names[@]]]]
          [] x.kind # "round" -> x
          [] ({x.p, x.n} \ {0}) \subseteq kept -> [x EXCEPT !.p = names[@], !.n = names[@]]
          [] OTHER -> [x EXCEPT !.kind = "value", !.p = 0, !.n = 0, !.c = BigIntZero]
  IN [s EXCEPT !.objs = ClockRenamedObjects(@, SortInts(holders.objects), names, r),
               !.envs = RenameEnvironmentsIn(@, SortInts(holders.envs), names, r),
               !.modules = [i \in DOMAIN @ |-> IF i \in holders.modules THEN RenameModule(@[i], names, r) ELSE @[i]],
               !.time = [nodes |-> [i \in 1..Len(order) |-> node(t.nodes[order[i]])],
                         bounds |-> [i \in 0..Len(order) |-> [j \in 0..Len(order) |-> t.bounds[old[i]][old[j]]]],
                         last |-> names[t.last]]]
ClockStepEnd(s) ==
  IF s.time.nodes = <<>> THEN [s EXCEPT !.time = ClockStart]
  ELSE LET c == ClockCanon(s) IN [c EXCEPT !.time = [ClockStart EXCEPT !.nodes = c.time.nodes, !.bounds = c.time.bounds, !.last = c.time.last]]`;

const PATCHES: DefinitionPatch[] = [
  {
    name: "IsLessThan",
    from: "     ELSE Ok(second.s, IsLessThanPrimitive(px, py))",
    to: "     ELSE IF ClockIn(<<px, py>>) THEN ClockLessResult(second.s, px, py)\n     ELSE Ok(second.s, IsLessThanPrimitive(px, py))",
  },
  {
    name: "RelationalRightThen",
    from: "IF HostValueIn(<<lv, Val(r)>>) THEN",
    to: "IF HostValueIn(<<lv, Val(r)>>) /\\ ~ClockIn(<<lv, Val(r)>>) THEN",
  },
  {
    name: "RelationalRightThen",
    from: "IN IF IsNumber(lv) /\\ IsNumber(rv) /\\ op",
    to: "IN IF IsNumber(lv) /\\ IsNumber(rv) /\\ ~ClockIn(<<lv, rv>>) /\\ op",
  },
  {
    name: "EqualityRightThen",
    from: '  CASE op = "===" ->',
    to: '  IF op \\in {"===", "!=="} /\\ ClockIn(<<lv, Val(r)>>) THEN ClockStrictResult(r.s, lv, op, Val(r)) ELSE\n  CASE op = "===" ->',
  },
  {
    name: "IsLooselyEqual",
    from: "IsLooselyEqual(s, x, y) ==\n",
    to: "IsLooselyEqual(s, x, y) ==\n  IF ClockIn(<<x, y>>) THEN ClockLooseEqual(s, x, y) ELSE\n",
  },
  {
    name: "ApplyStringOrNumericBinaryOperator",
    from: "ApplyStringOrNumericBinaryOperator(s, lval, op, rval) ==\n",
    to: "ApplyStringOrNumericBinaryOperator(s, lval, op, rval) ==\n  IF ClockIn(<<lval, rval>>) THEN ClockBinary(s, lval, op, rval) ELSE\n",
  },
  {
    name: "NumericBinary",
    from: "NumericBinary(s, lval, op, rval) ==\n",
    to: "NumericBinary(s, lval, op, rval) ==\n  IF ClockIn(<<lval, rval>>) THEN ClockBinary(s, lval, op, rval) ELSE\n",
  },
  {
    name: "NumericBinary",
    from: "LET ln == ToNumeric(s, lval) IN",
    to: "LET ln == ClockToNumeric(s, lval) IN",
  },
  {
    name: "NumericBinary",
    from: "LET rn == ToNumeric(ln.s, rval) IN",
    to: "LET rn == ClockToNumeric(ln.s, rval) IN",
  },
  {
    name: "NumericBinary",
    from: "  IN IF a.type # b.type THEN",
    to: "  IN IF ClockIn(<<a, b>>) THEN ClockArith(rn.s, a, op, b)\n     ELSE IF a.type # b.type THEN",
  },
  {
    name: "DateBuiltin",
    from: '[] m \\in {"getTime", "valueOf"} -> ThisTimeValue(s, this)',
    to: '[] m \\in {"getTime", "valueOf"} -> ClockThisTime(s, this)',
  },
];

export const getClockDefinitions = (
  library: Library,
  overrides: readonly GeneratedDefinition[],
): GeneratedDefinition[] => {
  return [
    ...DEFINITIONS.split(/\n(?=[A-Z])/).map(getGeneratedDefinition),
    ...getPatchedDefinitions(library, overrides, PATCHES),
  ];
};

export const getClockRuns = (run: string, end = "r") => String.raw`RECURSIVE ClockForks(_, _, _)
ClockForks(call, s, forced) ==
  LET t == [s EXCEPT !.time.forced = forced, !.time.taken = <<>>]
      r == ${run}
      taken == r.s.time.taken
  IN {[r EXCEPT !.s.time.forced = s.time.forced]}
     \cup UNION {UNION {ClockForks(call, s, [i \in 1..(j - 1) |-> taken[i].choice] \o <<b>>) : b \in 2..taken[j].count} :
                 j \in (Len(forced) + 1)..Len(taken)}
ClockRunEnd(r) == ${end}
ClockHasTwin(runs, ends, r, j, b) ==
  \E w \in runs : /\ Len(w.s.time.taken) = Len(r.s.time.taken)
                 /\ w.s.time.taken[j].choice = b
                 /\ \A i \in DOMAIN r.s.time.taken : (i = j \/ w.s.time.taken[i] = r.s.time.taken[i])
                 /\ ends[w] = ends[r]
ClockRuns(call, s) ==
  LET runs == ClockForks(call, s, <<>>)
      blind == {r \in runs : \E j \in DOMAIN r.s.time.taken : r.s.time.taken[j].isBlind}
      ends == [r \in blind |-> ClockRunEnd([r EXCEPT !.s.time.taken = <<>>])]
      unmatched == UNION {{r.s.time.taken[j].fact : j \in {i \in DOMAIN r.s.time.taken :
                            r.s.time.taken[i].isBlind /\ \E b \in 1..r.s.time.taken[i].count : ~ClockHasTwin(blind, ends, r, i, b)}} :
                          r \in blind}
  IN IF unmatched = {} THEN runs
     ELSE IF \E fact \in unmatched : "k" \in DOMAIN fact THEN ClockOffGridStop ELSE ClockBlindStop`;
