import type { DefinitionPatch } from "./library";

export const REGEXP_DEFINITIONS = [
  String.raw`RxAnySet(sets) ==
  \* The alternatives can have different case folding or negation. Each checks its own character.
  [sets[1] EXCEPT !.cm.ic = FALSE, !.invert = FALSE, !.cs = [k |-> "choices", ms |-> sets]]`,
  String.raw`RxSingleSet(m) ==
  CASE m.t = "set" -> m
    [] m.t = "group" -> RxSingleSet(m.m)
    [] m.t = "seq" /\ Len(m.ms) = 1 -> RxSingleSet(m.ms[1])
    [] m.t = "alt" ->
         LET sets == [i \in DOMAIN m.ms |-> RxSingleSet(m.ms[i])]
         IN IF \E i \in DOMAIN sets : sets[i] = None THEN None ELSE RxAnySet(sets)
    [] OTHER -> None`,
  String.raw`RxCompileRun(m, term) ==
  \* Scan one set for the whole run. Keep the original matcher only when it can set captures.
  IF m.t = "set" \/ term.q.max <= 1 THEN m ELSE
  LET member == RxSingleSet(m)
  IN CASE member = None -> m
       [] term.parenCount = 0 -> member
       [] OTHER -> [t |-> "run", member |-> member, m |-> m]`,
  String.raw`RxEndsPattern(k) ==
  \* Closing groups cannot cause a greedy match to backtrack.
  k.t = "done" \/ (k.t = "group" /\ RxEndsPattern(k.next))`,
  String.raw`RxGreedyBlock(env, m, x, parenIndex, parenCount, n) ==
  \* Each leaf runs RepeatMatcher once, including its capture reset and empty-match check.
  CASE n = 0 -> x
    [] n = 1 -> RxRepeatMatcher(env, m, 0, 1, TRUE, x, [t |-> "done"], parenIndex, parenCount)
    [] OTHER ->
         LET half == n \div 2
             left == RxGreedyBlock(env, m, x, parenIndex, parenCount, half)
         IN IF left.e = x.e THEN left
            ELSE RxGreedyBlock(env, m, left, parenIndex, parenCount, n - half)`,
  String.raw`RxNextSetFails(env, k, e) ==
  \* A lookaround can change captures, but the next set must still match at e.
  IF k.t # "seq" THEN FALSE ELSE
  LET m == k.ms[k.i] IN
  m.t = "set" /\ ((IF m.dir THEN e = env.len ELSE e = 0) \/ ~RxSetAt(env, m, e, 0))`,
  String.raw`RxSkipSet(terms) ==
  \* For an optional run, the next term can start the match on its own.
  LET rep == terms[1]
      first == CASE rep.min # 0 -> rep.m
                 [] Len(terms) = 1 -> None
                 [] terms[2].t = "set" -> RxAnySet(<<rep.m, terms[2]>>)
                 [] terms[2].t = "eol" /\ ~terms[2].multiline -> rep.m
                 [] OTHER -> None
  IN IF first = None THEN None ELSE [first EXCEPT !.invert = ~@]`,
  String.raw`RxRunPrefix(m, chars) ==
  \* After the first position, an alternative beginning with ^ can only match in multiline mode.
  IF m.t = "alt" THEN
    LET later == SelectSeq(m.ms, LAMBDA branch :
                   Len(branch.ms) = 0 \/ branch.ms[1].t # "bol" \/ branch.ms[1].multiline)
    IN IF Len(later) = 1 THEN RxRunPrefix(later[1], chars) ELSE None
  ELSE IF m.t # "seq" \/ Len(m.ms) = 0 THEN None ELSE
  LET rep == m.ms[1]
  IN IF rep.t # "rep" \/ rep.max # RxInfinity THEN None ELSE
     \* A zero-length match can leave captures empty. Extending it by one character can change a backreference.
     CASE rep.m.t = "set" -> [in |-> chars, member |-> rep.m, skip |-> RxSkipSet(m.ms)]
       [] rep.m.t = "run" /\ rep.min > 0 ->
            [in |-> chars, member |-> rep.m.member, skip |-> [rep.m.member EXCEPT !.invert = ~@]]
       [] OTHER -> None`,
  String.raw`RxNextRunStart(prefix, lo, hi) ==
  \* If the preceding character matches, a match here could also have started one character earlier.
  LET next == lo + RxSetRun(prefix, prefix.member, lo - 1, 0, hi - lo + 1)
  IN IF prefix.skip = None \/ next >= hi THEN next
     ELSE next + RxSetRun(prefix, prefix.skip, next, 0, hi - next)`,
  String.raw`RxSearchSetRuns(o, units, input, fullUnicode, prefix, lo, hi) ==
  IF lo > hi THEN None ELSE
  LET start == RxNextRunStart(prefix, lo, hi)
  IN IF start >= hi THEN RxExecFirst(o, units, input, fullUnicode, start, hi) ELSE
  LET match == RxExecFirst(o, units, input, fullUnicode, start, start)
  IN IF match # None THEN match ELSE
  LET mid == (start + hi) \div 2
      left == RxSearchSetRuns(o, units, input, fullUnicode, prefix, start + 1, mid)
  IN IF left # None THEN left ELSE RxSearchSetRuns(o, units, input, fullUnicode, prefix, mid + 1, hi)`,
];

export const REGEXP_PATCHES: DefinitionPatch[] = [
  {
    name: "RxCompileTerm",
    from: "m |-> RxCompileAtom(term.atom, rer, dir), min |-> term.q.min",
    to: "m |-> RxCompileRun(RxCompileAtom(term.atom, rer, dir), term), min |-> term.q.min",
  },
  {
    name: "RxIn",
    from: '[] t.k = "fold" ->',
    to: String.raw`[] t.k = "choices" -> \E i \in DOMAIN t.ms :
          LET m == t.ms[i] IN RxSetFound(m.cs, m.cm, c) # m.invert
    [] t.k = "fold" ->`,
  },
  {
    name: "RxContinue",
    from: '[] k.t = "rep" ->',
    to: String.raw`[] k.t = "lastCapture" ->
         \* The run sets the end position. Only its last character can leave captures.
         IF y.e = k.start THEN RxContinue(env, k.next, y)
         ELSE RxRepeatMatcher(env, k.m, 1, 1, TRUE, RxAdvanced(y, ~k.dir, 1), k.next,
                              k.parenIndex, k.parenCount)
    [] k.t = "rep" ->`,
  },
  {
    name: "RxRepeatMatcher",
    from: '[] m.t = "set" ->',
    to: String.raw`[] m.t = "run" ->
            RxRepeatSet(env, m.member, min, max, greedy, x,
              [t |-> "lastCapture", m |-> m.m, dir |-> m.member.dir, start |-> x.e, next |-> k,
               parenIndex |-> parenIndex, parenCount |-> parenCount])
       [] m.t = "set" ->`,
  },
  {
    name: "RxRepeatMatcher",
    from: "[] min # 0 -> RxMatch(env, m, xr, d)",
    to: String.raw`[] min = 0 /\ greedy /\ max > 1 /\ RxEndsPattern(k) ->
            LET limit == IF max < env.len THEN max ELSE env.len
                last == RxGreedyBlock(env, m, x, parenIndex, parenCount, limit)
            IN RxContinue(env, k, last)
       [] min # 0 -> RxMatch(env, m, xr, d)`,
  },
  {
    name: "RxMatch",
    from: '[] m.t = "look" ->',
    to: String.raw`[] m.t = "look" ->
         IF RxNextSetFails(env, k, x.e) THEN MatchFailure ELSE`,
  },
  {
    name: "RxExecFrom",
    from: "[] OTHER -> RxExecFirst(o, units, input, fullUnicode, first + 1, Len(input.chars))",
    to: String.raw`[] OTHER ->
            LET prefix == RxRunPrefix(o.matcher, input.chars)
            IN IF prefix = None THEN RxExecFirst(o, units, input, fullUnicode, first + 1, Len(input.chars))
               ELSE RxSearchSetRuns(o, units, input, fullUnicode, prefix, first + 1, Len(input.chars))`,
  },
];
