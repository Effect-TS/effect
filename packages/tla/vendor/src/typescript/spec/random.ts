import {
  type DefinitionPatch,
  type GeneratedDefinition,
  getGeneratedDefinition,
  getPatchedDefinitions,
  type Library,
} from "./library";

const READ_STOP = `Assert(FALSE, "tla-ts can't read a value made from Math.random, which the host picks at random")`;
const EQUAL_STOP = `Assert(FALSE, "tla-ts can't tell whether a value made from Math.random equals another, as the host picks its value at random")`;
const KEY_STOP = `Assert(FALSE, "tla-ts can't tell which property a key made from Math.random names, as the host picks its value at random")`;
const KEYS_STOP = `Assert(FALSE, "tla-ts can't list the keys of an object with a key made from Math.random, as the host picks its value at random")`;

const DEFINITIONS = [
  `RandomReadStop == ${READ_STOP}`,
  `RandomCall(s) ==
  LET math == Intrinsic(s, "Math")
      o == O(s, math)
      k == IF "randoms" \\in DOMAIN o.slots THEN o.slots.randoms + 1 ELSE 1
  IN Ok(SetO(s, math, [o EXCEPT !.slots = [randomState |-> @.randomState, randoms |-> k]]),
        [type |-> "number", host |-> "random", id |-> k])`,
  `IsRandomString(v) == v.type = "string" /\\ "host" \\in DOMAIN v`,
  `RandomNumberOf(s, v) ==
  LET n == IF v.type = "object" /\\ O(s, v).class = "number" THEN O(s, v).slots.data ELSE v
  IN IF n.type = "number" /\\ "host" \\in DOMAIN n /\\ n.host = "random" THEN n ELSE Empty`,
  `RandomString(parts) == [type |-> "string", host |-> "random", parts |-> parts]`,
  `StrParts(v) == IF "host" \\in DOMAIN v THEN v.parts ELSE IF v.value = <<>> THEN <<>> ELSE <<[units |-> v.value]>>`,
  `JoinStrParts(p, q) ==
  IF p # <<>> /\\ q # <<>> /\\ "units" \\in DOMAIN Last(p) /\\ "units" \\in DOMAIN Head(q)
  THEN SubSeq(p, 1, Len(p) - 1) \\o <<[units |-> Last(p).units \\o Head(q).units]>> \\o Tail(q)
  ELSE p \\o q`,
  `StrConcat(a, b) ==
  IF "host" \\in DOMAIN a \\/ "host" \\in DOMAIN b THEN RandomString(JoinStrParts(StrParts(a), StrParts(b)))
  ELSE Str(a.value \\o b.value)`,
  `ConcatOperand(s, v) == IF v.type = "string" THEN Ok(s, v) ELSE ToStr(s, v)`,
  `RandomToString(s, x, a1) ==
  LET r == IF a1 = Undefined THEN Ok(s, IntV(10)) ELSE ToIntegerOrInfinity(s, a1) IN
  IF IsAbrupt(r) THEN r
  ELSE IF ~IsInRange(Val(r).value, 2, 36) THEN ThrowError(r.s, "RangeError")
  ELSE Ok(r.s, RandomString(<<[marker |-> [id |-> x.id, ops |-> <<[op |-> "toString", args |-> <<NumToInt(Val(r).value)>>]>>]]>>))`,
  `RandomSlice(s, str, args) ==
  LET st == ToIntegerOrInfinity(s, Arg(args, 1)) IN IF IsAbrupt(st) THEN st ELSE
  LET en == IF Arg(args, 2) = Undefined THEN Ok(st.s, Undefined) ELSE ToIntegerOrInfinity(st.s, Arg(args, 2)) IN
  IF IsAbrupt(en) THEN en
  ELSE IF Len(str.parts) # 1 \\/ "marker" \\notin DOMAIN str.parts[1] \\/ ~NumFitsInt(Val(st).value)
          \\/ (Val(en) # Undefined /\\ ~NumFitsInt(Val(en).value))
  THEN RandomReadStop
  ELSE LET marker == str.parts[1].marker
           bounds == IF Val(en) = Undefined THEN <<NumToInt(Val(st).value)>> ELSE <<NumToInt(Val(st).value), NumToInt(Val(en).value)>>
       IN Ok(en.s, RandomString(<<[marker |-> [marker EXCEPT !.ops = Append(@, [op |-> "slice", args |-> bounds])]]>>))`,
  `RandomStringGet(s, str, k) ==
  IF IsSymbol(k) \\/ ("host" \\notin DOMAIN k /\\ k # SV("length") /\\ ~IsCanonicalIntegerUnits(k.value))
  THEN GetV(s, Intrinsic(s, "StringPrototype"), k, str)
  ELSE RandomReadStop`,
  `UnitsDiffer(a, b, isWholeA, isWholeB) ==
  \\/ \\E i \\in 1..(IF Len(a) < Len(b) THEN Len(a) ELSE Len(b)) : a[i] # b[i]
  \\/ isWholeA /\\ Len(a) < Len(b)
  \\/ isWholeB /\\ Len(b) < Len(a)`,
  `LeadUnits(v) ==
  IF "host" \\notin DOMAIN v THEN v.value ELSE IF "units" \\in DOMAIN Head(v.parts) THEN Head(v.parts).units ELSE <<>>`,
  `TrailUnits(v) ==
  Reverse(IF "host" \\notin DOMAIN v THEN v.value ELSE IF "units" \\in DOMAIN Last(v.parts) THEN Last(v.parts).units ELSE <<>>)`,
  `RandomDistinct(x, y) ==
  LET wx == "host" \\notin DOMAIN x
      wy == "host" \\notin DOMAIN y
  IN UnitsDiffer(LeadUnits(x), LeadUnits(y), wx, wy) \\/ UnitsDiffer(TrailUnits(x), TrailUnits(y), wx, wy)`,
  `RandomEqual(x, y) ==
  CASE ClockIn(<<x, y>>) -> HostValueStop(<<x, y>>)
    [] x.type # y.type -> FALSE
    [] x = y -> TRUE
    [] x.type = "string" /\\ RandomDistinct(x, y) -> FALSE
    [] OTHER -> ${EQUAL_STOP}`,
  `RandomLooseEqual(x, y) ==
  CASE ClockIn(<<x, y>>) -> HostValueStop(<<x, y>>)
    [] x.type = y.type -> RandomEqual(x, y)
    [] IsNullish(x) \\/ IsNullish(y) -> FALSE
    [] OTHER -> HostValueStop(<<x, y>>)`,
  `RandomKeyStop == ${KEY_STOP}`,
  `RandomIsIndex(k) ==
  IF \\E i \\in DOMAIN k.parts : "units" \\in DOMAIN k.parts[i] /\\ \\E j \\in DOMAIN k.parts[i].units : ~IsDigit(k.parts[i].units[j])
  THEN FALSE ELSE RandomKeyStop`,
  `RandomKeyDistinct(j, k) ==
  IF ~IsString(j) \\/ ("host" \\notin DOMAIN j /\\ "host" \\notin DOMAIN k) \\/ RandomDistinct(j, k) THEN TRUE
  ELSE ${EQUAL_STOP}`,
  `RandomKeyAbsent(o, k) == \\A i \\in DOMAIN o.keys : RandomKeyDistinct(o.keys[i], k)`,
  `RandomKeyAdded(o, k) ==
  IF "host" \\notin DOMAIN k \\/ "randomKeys" \\in DOMAIN o THEN o
  ELSE [proto |-> o.proto, ext |-> o.ext, props |-> o.props, keys |-> o.keys, class |-> o.class,
        slots |-> o.slots, privs |-> o.privs, randomKeys |-> TRUE]`,
  `StrUnits(v) == IF "host" \\in DOMAIN v THEN RandomReadStop ELSE v.value`,
  `IsRandomValue(v) == "host" \\in DOMAIN v /\\ v.host = "random"`,
  `RandomFetched(r) == IF ~IsAbrupt(r) /\\ IsRandomValue(Val(r)) THEN RandomReadStop ELSE r`,
  `RandomBuiltins ==
  {<<"Number", "toString">>, <<"String", "slice">>, <<"String", "toString">>, <<"String", "valueOf">>,
   <<"Function", "call">>, <<"Function", "apply">>, <<"Function", "bind">>, <<"Object", "hasOwnProperty">>,
   <<"Module", "domGet">>, <<"Module", "domSet">>, <<"Module", "domHas">>}`,
  `RandomBuiltinAllowed(id, this, args) ==
  id \\in RandomBuiltins \\/ ~(IsRandomValue(this) \\/ \\E i \\in DOMAIN args : IsRandomValue(args[i]))`,
];

const getKeyArm = (call: string) => ({
  from: `CASE o.class = "proxy" -> ${call}`,
  to: `CASE o.class \\in {"string", "typedArray", "namespace"} /\\ IsRandomString(k) -> RandomKeyStop
    [] o.class = "proxy" -> ${call}`,
});

const PATCHES: DefinitionPatch[] = [
  {
    name: "NumberBuiltin",
    from: `CASE m = "constructor" ->`,
    to: `CASE m = "toString" /\\ RandomNumberOf(s, this) # Empty -> RandomToString(s, RandomNumberOf(s, this), a1)
    [] m # "valueOf" /\\ RandomNumberOf(s, this) # Empty -> RandomReadStop
    [] m = "constructor" ->`,
  },
  {
    name: "StringBuiltin",
    from: `    [] OTHER ->
         IF IsNullish(this)`,
    to: `    [] m = "slice" /\\ IsRandomString(this) -> RandomSlice(s, this, args)
    [] OTHER ->
         IF IsNullish(this)`,
  },
  {
    name: "ToStr",
    from: `CASE v.type = "string" -> Ok(s, v)`,
    to: `CASE v.type = "string" -> IF "host" \\in DOMAIN v THEN RandomReadStop ELSE Ok(s, v)`,
  },
  {
    name: "ToObject",
    from: `[] v.type = "string" -> StringCreate(`,
    to: `[] v.type = "string" /\\ "host" \\in DOMAIN v -> RandomReadStop
    [] v.type = "string" -> StringCreate(`,
  },
  {
    name: "ToPropertyKey",
    from: `ELSE IF IsSymbol(Val(p)) THEN p`,
    to: `ELSE IF IsSymbol(Val(p)) \\/ IsRandomString(Val(p)) THEN p`,
  },
  {
    name: "GetValue",
    from: `  ELSE IF IsPropertyReference(v) /\\ ~IsObject(v.base)`,
    to: `  ELSE IF IsPropertyReference(v) /\\ IsRandomString(v.base) /\\ v.name.type # "private" THEN
    LET k == IF IsPropertyKey(v.name) THEN Ok(s, v.name) ELSE ToPropertyKey(s, v.name) IN
    IF IsAbrupt(k) THEN k ELSE RandomStringGet(k.s, v.base, Val(k))
  ELSE IF IsPropertyReference(v) /\\ ~IsObject(v.base)`,
  },
  {
    name: "GetValueProperty",
    from: `  ELSE PrimitiveGet(s, v, k, v)`,
    to: `  ELSE IF IsRandomString(v) THEN RandomStringGet(s, v, k)
  ELSE PrimitiveGet(s, v, k, v)`,
  },
  {
    name: "ApplyStringOrNumericBinaryOperator",
    from: `IF HostValueIn(<<lval, rval>>) THEN`,
    to: `IF HostValueIn(<<lval, rval>>) /\\ ~IsRandomString(lval) /\\ ~IsRandomString(rval) THEN`,
  },
  {
    name: "ApplyStringOrNumericBinaryOperator",
    from: `LET ls == ToStr(rp.s, Val(lp)) IN`,
    to: `LET ls == ConcatOperand(rp.s, Val(lp)) IN`,
  },
  {
    name: "ApplyStringOrNumericBinaryOperator",
    from: `LET rs == ToStr(ls.s, Val(rp)) IN`,
    to: `LET rs == ConcatOperand(ls.s, Val(rp)) IN`,
  },
  {
    name: "ApplyStringOrNumericBinaryOperator",
    from: `Ok(rs.s, Str(Val(ls).value \\o Val(rs).value))`,
    to: `Ok(rs.s, StrConcat(Val(ls), Val(rs)))`,
  },
  {
    name: "RelationalRightThen",
    from: `IF HostValueIn(<<lv, Val(r)>>) /\\ ~ClockIn(<<lv, Val(r)>>) THEN`,
    to: `IF HostValueIn(<<lv, Val(r)>>) /\\ ~ClockIn(<<lv, Val(r)>>) /\\ ~(op = "in" /\\ IsRandomString(lv)) THEN`,
  },
  {
    name: "IsStrictlyEqual",
    from: `IF HostValueIn(<<x, y>>) THEN HostValueStop(<<x, y>>) ELSE`,
    to: `IF HostValueIn(<<x, y>>) THEN RandomEqual(x, y) ELSE`,
  },
  {
    name: "IsLooselyEqual",
    from: `IF HostValueIn(<<x, y>>) THEN HostValueStop(<<x, y>>) ELSE`,
    to: `IF HostValueIn(<<x, y>>) THEN Ok(s, Bool(RandomLooseEqual(x, y))) ELSE`,
  },
  {
    name: "SerializeJSONProperty",
    from: `[] IsString(v) -> Ok(t, Str(QuoteJSONString(v.value)))`,
    to: `[] IsString(v) /\\ "host" \\in DOMAIN v -> RandomReadStop
       [] IsString(v) -> Ok(t, Str(QuoteJSONString(v.value)))`,
  },
  {
    name: "IsArrayIndex",
    from: `IsString(k) /\\ IsArrayIndexUnits(k.value)`,
    to: `IsString(k) /\\ IF "host" \\in DOMAIN k THEN RandomIsIndex(k) ELSE IsArrayIndexUnits(k.value)`,
  },
  {
    name: "HasProp",
    from: `HasProp(o, k) == PropBucket(k) \\in DOMAIN o.props /\\ k \\in DOMAIN o.props[PropBucket(k)]`,
    to: `HasProp(o, k) ==
  \\/ PropBucket(k) \\in DOMAIN o.props /\\ k \\in DOMAIN o.props[PropBucket(k)]
  \\/ IsString(k) /\\ ("host" \\in DOMAIN k \\/ "randomKeys" \\in DOMAIN o) /\\ PropBucket(k) = NamedBucket /\\ ~RandomKeyAbsent(o, k)`,
  },
  {
    name: "PutProp",
    from: `CASE b \\notin DOMAIN o.props -> [o EXCEPT !.props = (b :> (k :> d)) @@ @, !.keys = keys]
       [] k \\notin DOMAIN o.props[b] -> [o EXCEPT !.props[b] = (k :> d) @@ @, !.keys = keys]`,
    to: `CASE b \\notin DOMAIN o.props -> [RandomKeyAdded(o, k) EXCEPT !.props = (b :> (k :> d)) @@ @, !.keys = keys]
       [] k \\notin DOMAIN o.props[b] -> [RandomKeyAdded(o, k) EXCEPT !.props[b] = (k :> d) @@ @, !.keys = keys]`,
  },
  {
    name: "OwnPropertyKeys",
    from: `CASE o.class = "proxy" -> ProxyOwnPropertyKeys(s, v)`,
    to: `CASE "randomKeys" \\in DOMAIN o -> ${KEYS_STOP}
    [] o.class = "proxy" -> ProxyOwnPropertyKeys(s, v)`,
  },
  { name: "GetOwnProperty", ...getKeyArm("ProxyGetOwnProperty(s, v, k)") },
  { name: "HasProperty", ...getKeyArm("ProxyHasProperty(s, v, k)") },
  { name: "GetV", ...getKeyArm("ProxyGet(s, v, k, receiver)") },
  { name: "SetV", ...getKeyArm("ProxySet(s, v, k, value, receiver)") },
  { name: "Delete", ...getKeyArm("ProxyDelete(s, v, k)") },
  { name: "DefineOwnProperty", ...getKeyArm("ProxyDefineOwnProperty(s, v, k, d)") },
  {
    name: "Get",
    from: `Get(s, v, k) == GetV(s, v, k, v)`,
    to: `Get(s, v, k) == RandomFetched(GetV(s, v, k, v))`,
  },
  {
    name: "ToPrimitive",
    from: `      ELSE r
    ELSE OrdinaryToPrimitive(m.s, v, IF hint = "string" THEN "string" ELSE "number")`,
    to: `      ELSE RandomFetched(r)
    ELSE RandomFetched(OrdinaryToPrimitive(m.s, v, IF hint = "string" THEN "string" ELSE "number"))`,
  },
  // What V8 reads of a function's name, which a key or a property may give.
  {
    name: "FunctionNameUnits",
    from: `[] OTHER -> name.value`,
    to: `[] OTHER -> StrUnits(name)`,
  },
  {
    name: "FunctionName",
    from: `IN CASE o.class = "builtin" -> IF isString THEN d.value.value ELSE`,
    to: `IN CASE o.class = "builtin" -> IF isString THEN StrUnits(d.value) ELSE`,
  },
  {
    name: "FunctionName",
    from: `ELSE IF isString /\\ (d.value.value # <<>> \\/ o.slots.body.naming.naming # "anonymous") THEN d.value.value`,
    to: `ELSE IF isString /\\ (StrUnits(d.value) # <<>> \\/ o.slots.body.naming.naming # "anonymous") THEN d.value.value`,
  },
  {
    name: "ChainConstructorName",
    from: `IN IF tag # Absent /\\ IsString(tag) THEN tag.value`,
    to: `IN IF tag # Absent /\\ IsString(tag) THEN StrUnits(tag)`,
  },
  {
    name: "NearestIndexUnits",
    from: `isNearer == /\\ IsString(key)`,
    to: `isNearer == /\\ IsString(key) /\\ "host" \\notin DOMAIN key`,
  },
  // Error.stackTraceLimit, which V8 reads as a Number where an error captures its stack.
  {
    name: "StackTraceLimit",
    from: `IF ~IsNumber(v) THEN -1 ELSE`,
    to: `IF ~IsNumber(v) THEN -1 ELSE
  IF "host" \\in DOMAIN v THEN HostValueStop(<<v>>) ELSE`,
  },
  {
    name: "InferKeys",
    from: `ELSE IF acc.n = 0 THEN [n |-> 1, key |-> Head(keys).value]
                    ELSE IF acc.key = Head(keys).value THEN acc`,
    to: `ELSE IF acc.n = 0 THEN [n |-> 1, key |-> StrUnits(Head(keys))]
                    ELSE IF acc.key = StrUnits(Head(keys)) THEN acc`,
  },
  {
    name: "KeysHolding",
    from: `{k.value : k \\in`,
    to: `{StrUnits(k) : k \\in`,
  },
];

export const getRandomDefinitions = (
  library: Library,
  overrides: readonly GeneratedDefinition[],
): GeneratedDefinition[] => {
  return [
    ...DEFINITIONS.map(getGeneratedDefinition),
    ...getPatchedDefinitions(library, overrides, PATCHES),
  ];
};
