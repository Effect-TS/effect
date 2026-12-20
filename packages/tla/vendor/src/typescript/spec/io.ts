import { foldNames } from "./library";

export const IO_MODULE = "tla-ts:io";

export const IO_MODEL = `const open = [];
export const request = (label, effect) =>
  new Promise((resolve, reject) => {
    open.push({ label: String(label), effect, resolve, reject });
  });
export const complete = (index) => {
  const done = open.splice(index, 1)[0];
  try {
    done.resolve(done.effect());
  } catch (error) {
    done.reject(error);
  }
};
export const getLabels = () => open.map((pending) => pending.label);
`;

export const IO_DRIVER = {
  start: "$tlaTsIoStart",
  complete: "$tlaTsIoComplete",
  labels: "$tlaTsIoLabels",
  returned: "$tlaTsIoReturned",
};

export const getIoDriverCode = (
  entries: number,
  limit: number,
) => `import { complete as ${IO_DRIVER.complete}, getLabels as ${IO_DRIVER.labels} } from ${JSON.stringify(IO_MODULE)};
const $tlaTsIoRunning = [${Array.from({ length: entries }, () => "0").join(", ")}];
const $tlaTsIoReturns = [];
const ${IO_DRIVER.start} = (index, entry, ...args) => {
  if ($tlaTsIoRunning[index] === ${limit}) return false;
  $tlaTsIoRunning[index] += 1;
  entry(...args).then(
    (value) => {
      $tlaTsIoRunning[index] -= 1;
      $tlaTsIoReturns.push({ index, args, isRejected: false, value });
    },
    (value) => {
      $tlaTsIoRunning[index] -= 1;
      $tlaTsIoReturns.push({ index, args, isRejected: true, value });
    },
  );
  return true;
};
const ${IO_DRIVER.returned} = () => $tlaTsIoReturns.shift();`;

export const IO_LOAD = foldNames(String.raw`IoThrower(r) ==
  LET o == O(r.s, r.c.value)
      trace == o.slots.trace
      top == IF "at" \in DOMAIN trace THEN trace.at ELSE trace.callers.site
  IN IF top = <<>> THEN Empty ELSE HostFilePath(PositionFile(top))
IoLoad(s) ==
  LET r == ApplyTo(RunProgram, s)
      thrower == IF IsObject(r.c.value) /\ O(r.s, r.c.value).class = "error" /\ "trace" \in DOMAIN O(r.s, r.c.value).slots
                 THEN IoThrower(r) ELSE Empty
  IN IF r.c.type # "throw" THEN r.s
     ELSE IF thrower = Empty THEN Assert(FALSE, "tla-ts can't load the service: a module throws " \o OutcomeText(r))
     ELSE Assert(FALSE, "tla-ts can't load the service: " \o UnitsToString(thrower) \o " throws " \o OutcomeText(r))`);

export const IO_STEPS = foldNames(String.raw`IoStart(s, index, name, args) ==
  LET f == CalledValue(s, name)
      g == IF IsAbrupt(f) THEN f ELSE BindingValue(f.s, N("${IO_DRIVER.start}"))
  IN IF IsAbrupt(g) THEN g ELSE
  LET r == Call(g.s, Val(g), Undefined, <<IntV(index), Val(f)>> \o args) IN
  IF IsAbrupt(r) THEN r ELSE ModelSettle(r)
IoValueText(v) == CASE v = TsUndefined -> "undefined" [] v = TsNull -> "null" [] OTHER -> ToString(v)
RECURSIVE IoJoined(_)
IoJoined(values) ==
  IF values = <<>> THEN "" ELSE IoValueText(Head(values)) \o (IF Len(values) = 1 THEN "" ELSE ", " \o IoJoined(Tail(values)))
IoCallText(call) == IoNames[call[1] + 1] \o "(" \o IoJoined(call[2]) \o ")"
RECURSIVE IoReturns(_, _)
IoReturns(s, returns) ==
  LET f == Completed(ModelCall(s, N("${IO_DRIVER.returned}"), <<>>)) IN
  IF Val(f) = Undefined THEN [s |-> f.s, returns |-> returns] ELSE
  LET call == <<Shown(f.s, Val(Get(f.s, Val(f), SV("index"))), 0), Shown(f.s, Val(Get(f.s, Val(f), SV("args"))), 0)>>
      v == Get(f.s, Val(f), SV("value"))
      e == Abrupt(v.s, Completion("throw", Val(v), Empty))
  IN IF Val(Get(f.s, Val(f), SV("isRejected"))) = True
     THEN IF IoStops(e) THEN [fault |-> OutcomeText(e)]
          ELSE IoReturns(v.s, Append(returns, [call |-> IoCallText(call), result |-> "throws " \o OutcomeText(e)]))
     ELSE IF IsObject(Val(v)) THEN Assert(FALSE, "tla-ts can't compare what " \o IoCallText(call) \o " returns: it returns an object")
     ELSE IoReturns(v.s, Append(returns, [call |-> IoCallText(call), result |-> "returns " \o IoValueText(Shown(v.s, Val(v), 0))]))
IoSettled(r, started) ==
  IF IsExiting(r.s) THEN Assert(FALSE, "tla-ts can't check a service that calls process.exit")
  ELSE IF r.c.type = "throw" THEN Assert(FALSE, OutcomeText(r))
  ELSE LET d == IoReturns(r.s, <<>>) IN
  IF "fault" \in DOMAIN d THEN {[fault |-> d.fault, s |-> Empty, started |-> <<>>, returns |-> <<>>]}
  ELSE IF d.s.written THEN {[fault |-> "", s |-> StepEnd(d.s), started |-> IF Val(r) = True THEN started ELSE <<>>, returns |-> d.returns]} ELSE {}
IoLabels(s) == LET r == Completed(ModelCall(s, N("${IO_DRIVER.labels}"), <<>>)) IN Shown(r.s, Val(r), 0)
IoComplete(a) == IoSettled(ModelCall(StepStart(a[1]), N("${IO_DRIVER.complete}"), <<IntV(a[2] - 1)>>), <<>>)
IoStepped(o) == IF o.fault = "" THEN TRUE ELSE Assert(FALSE, o.fault)`);

export const IO_CALLS = String.raw`RECURSIVE IoRepeated(_, _)
IoRepeated(x, n) == IF n = 0 THEN <<>> ELSE <<x>> \o IoRepeated(x, n - 1)
RECURSIVE IoBagSeq(_, _)
IoBagSeq(bag, keys) == IF keys = <<>> THEN <<>> ELSE IoRepeated(Head(keys), bag[Head(keys)]) \o IoBagSeq(bag, Tail(keys))
IoSorted(seq) ==
  LET bag == [x \in {seq[i] : i \in DOMAIN seq} |-> Cardinality({i \in DOMAIN seq : seq[i] = x})]
  IN IoBagSeq(bag, SetToSeq(DOMAIN bag))
RECURSIVE IoRunning(_, _)
IoRunning(running, returns) ==
  IF returns = <<>> THEN running ELSE
  LET at == {i \in DOMAIN running : running[i] = Head(returns).call} IN
  IF at = {} THEN Assert(FALSE, "tla-ts can't tell which call returned: " \o Head(returns).call \o " changed its arguments as it ran")
  ELSE LET i == CHOOSE i \in at : TRUE IN IoRunning(SubSeq(running, 1, i - 1) \o SubSeq(running, i + 1, Len(running)), Tail(returns))
IoCalls(previous, o) ==
  LET running == IoSorted(IoRunning(previous.running \o o.started, o.returns))
  IN [isIdle |-> running = <<>> /\ IoLabels(o.s) = <<>>, running |-> running, returned |-> o.returns]`;
