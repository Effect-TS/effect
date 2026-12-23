---- MODULE Steps ----
\* The steps the fiber takes with an effect and with its outcome, by the contracts alone.
EXTENDS Contracts

IsFiber(v) == {"stack", "k__5f_deferredInterrupt", "currentOpCount", "k__5f_yielded",
               "k__5f_interruptedCause", "interruptible"} \subseteq DOMAIN v
\* The fiber has the stack st.
HasStack(s, st) == IsFiber(s.view) /\ s.view.stack = st
\* No interrupt is pending.
Undisturbed(s) == s.view.k__5f_deferredInterrupt = FALSE
LoopWaits(x) == Get(x.top, "k") = "wait" /\ Get(x.top, "of") = LoopName

\* What evaluating an effect or a frame gave, on its way back to the run loop.
Called(s, o) == s.top = [k |-> "done", out |-> o] /\ LoopWaits(s.below)
Back(s, o) == Get(s.top, "k") = "resume" /\ Get(s.top, "of") = LoopName /\ Get(s.top, "out") = o
AboutToRun(s, x) ==
  Get(s.top, "k") = "head" /\ Get(s.top, "of") = LoopName /\ Get(s.top, "values")[3] = x
\* x is being evaluated, with the fiber.
Evaluating(s, x) ==
  /\ s.top = [k |-> "enter", fn |-> Get(x, EvaluateKey), self |-> x, args |-> <<Fiber>>]
  /\ LoopWaits(s.below)

\* What an outcome makes the next effect: what was returned, or a failure with what
\* was thrown, a defect.
Makes(o, x) == (o = [ret |-> x] /\ x # Yield) \/ \E err : o = [thrown |-> err] /\ x = Die(err)
\* x is what the fiber runs next, on the stack st.
IsNext(s, x, st) == HasStack(s, st) /\ \E o : Makes(o, x) /\ Called(s, o)

\* A frame that takes a success, one that takes a failure, and ones that do not.
TakesValue(c) == c # Undefined /\ Get(c, ContAKey) # Undefined /\ Get(c, ContAllKey) = Undefined
IgnoresValue(c) == Get(c, ContAKey) = Undefined /\ Get(c, ContAllKey) = Undefined
TakesFailure(c) == c # Undefined /\ Get(c, ContEKey) # Undefined /\ Get(c, ContAllKey) = Undefined
IgnoresFailure(c) == Get(c, ContEKey) = Undefined /\ Get(c, ContAllKey) = Undefined
\* The frame c is given the success x, or the failure with the cause x.
GivenSuccess(s, c, x) ==
  /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Get(c, ContAKey)
  /\ Get(s.top, "self") = c /\ Given(s.top) = x /\ LoopWaits(s.below)
GivenFailure(s, c, x) ==
  /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Get(c, ContEKey)
  /\ Get(s.top, "self") = c /\ Given(s.top) = x /\ LoopWaits(s.below)

\* Who hands a success on: succeed(x) itself, and what succeeds without it.
Givers == {ExitName, WithName, SyncName, FiberSucceedName, PullName}
\* The one that asked getCont waits below it, keeping x.
Waiting(y, who, x) == Get(y.top, "k") = "wait" /\ Get(y.top, "of") \in who /\ Get(y.top, "saved") = <<x>> /\ LoopWaits(y.below)
\* getCont is asked who takes an outcome, and then looks at the top of the stack for that.
Asked1(s, asked) == Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(SearchName) /\ Get(s.top, "args") = <<asked>>
Looking(s, asked) == Get(s.top, "k") = "head" /\ Get(s.top, "of") = SearchName /\ Get(s.top, "saved") = <<asked>>
Asking(s, asked, who, x) == Asked1(s, asked) /\ Waiting(s.below, who, x)
Searching(s, asked, who, x) == Looking(s, asked) /\ Waiting(s.below, who, x)
Answer(s, who, x, c) == s.top = [k |-> "done", out |-> [ret |-> c]] /\ Waiting(s.below, who, x)
Hearing(s, who, x, c) ==
  /\ Get(s.top, "k") = "resume" /\ Get(s.top, "of") \in who
  /\ Get(s.top, "saved") = <<x>> /\ Get(s.top, "out") = [ret |-> c] /\ LoopWaits(s.below)
\* Asked for an outcome, getCont answers with c, and leaves the stack st.
Found1(s, who, x, c, st, n) ==
  /\ HasStack(s, st)
  /\ \/ n = 2 /\ Answer(s, who, x, c)
     \/ n = 1 /\ Hearing(s, who, x, c)

\* The success x is on its way to what is on top of the stack st.
Handing(s, x) ==
  /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(WithName) /\ Given(s.top) = x /\ LoopWaits(s.below)
Succeeds(s, x, st) == HasStack(s, st) /\ (Handing(s, x) \/ Asking(s, AskValue, Givers, x))
\* The fiber was not interrupted, or cannot be.
Calm(s) == ~Interrupted(s.view)
Fails == {FailName}

\* The parts.
LEMMA OutcomesApart == (\A x, y : [ret |-> x] = [ret |-> y] => x = y) /\ \A x, y : [ret |-> x] # [thrown |-> y]
  <1>1. \A x, y : [ret |-> x] = [ret |-> y] => x = y
    <2>1. \A x : [ret |-> x].ret = x OBVIOUS
    <2> QED BY <2>1
  <1> QED BY <1>1
LEMMA SuccessIsEffect == \A x : Get(succeed(x), EvaluateKey) = Fn(ExitName)
  BY DEF succeed, Get, EvaluateKey, ExitName
LEMMA SuccessKeeps == \A x, y : succeed(x) = succeed(y) => x = y
  <1>1. \A x : Get(succeed(x), ArgsKey) = x BY DEF succeed, Get, ArgsKey
  <1> QED BY <1>1
LEMMA FailureKeeps == \A x, y : FailCause(x) = FailCause(y) => x = y
  <1>1. \A x : Get(FailCause(x), ArgsKey) = x BY DEF FailCause, Get, ArgsKey
  <1> QED BY <1>1
LEMMA NameOf == \A n : Get(Fn(n), "fn") = n
  BY DEF Fn, Closure, Get
LEMMA OwnerOf == \A n, c, args : Owner([k |-> "enter", fn |-> Closure(n, c), self |-> Undefined, args |-> args]) = n
  BY DEF Owner, Get, Closure
LEMMA NamesAreValues == \A n, c : Closure(n, c) # Undefined
  <1>1. \A n, c : "fn" \in DOMAIN Closure(n, c) BY DEF Closure
  <1> QED BY <1>1, NoFields
Top1(t, w, x, below) == t.view = w /\ t.top = x /\ t.below = below
LEMMA LeavesOne == \A s, x, w : Top1(Leaves(s, <<x>>, w), w, x, s.below)
  BY DEF Leaves, Running, Top1
LEMMA LeavesTwo == \A s, x, y, w :
  LET t == Leaves(s, <<x, y>>, w) IN t.view = w /\ t.top = y /\ t.below.top = x /\ t.below.below = s.below
  BY DEF Leaves, Running
LEMMA Works == \A s, t, e : Step(s, t, e) /\ Get(s.top, "k") # "done" =>
  \E b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
  BY DEF Step, Get
\* A call of the function named n takes the steps its contract allows.
LEMMA CallWorks == \A s, t, e, n, c :
  Step(s, t, e) /\ Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Closure(n, c) =>
    Owner(s.top) = n /\ \E b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
  BY Works DEF Owner, Closure, Get
\* A finished call does nothing more.
Finished(a) == \E o : a = [k |-> "done", out |-> o]
LEMMA DoneDoesNothing == \A a, v, b, w, e : Finished(a) => ~Does(a, v, b, w, e)
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, Finished(a) PROVE ~Does(a, v, b, w, e) OBVIOUS
  <1>1. Owner(a) = Undefined /\ Get(a, "k") = "done" BY DEF Finished, Owner, Get
  <1> QED BY <1>1, NoFields DEF Does
LEMMA Returns == \A s, t, e, o : Step(s, t, e) /\ s.top = [k |-> "done", out |-> o] =>
  /\ e = <<>> /\ t.view = s.view /\ t.below = s.below.below
  /\ Get(t.top, "k") = "resume" /\ Get(t.top, "of") = Get(s.below.top, "of")
  /\ Get(t.top, "saved") = Get(s.below.top, "saved") /\ Get(t.top, "out") = o
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW o, Step(s, t, e), s.top = [k |-> "done", out |-> o]
               PROVE /\ e = <<>> /\ t.view = s.view /\ t.below = s.below.below
                     /\ Get(t.top, "k") = "resume" /\ Get(t.top, "of") = Get(s.below.top, "of")
                     /\ Get(t.top, "saved") = Get(s.below.top, "saved") /\ Get(t.top, "out") = o
    OBVIOUS
  <1>1. Owner(s.top) = Undefined /\ Get(s.top, "k") = "done" /\ Get(s.top, "out") = o BY DEF Owner, Get
  <1>2. \A v, b, w : ~Does(s.top, v, b, w, e) BY <1>1, NoFields DEF Does
  <1>3. e = <<>> /\ t = Returned(s) BY <1>2 DEF Step
  <1> QED BY <1>1, <1>3 DEF Returned, Running, Get

LEMMA GivesBack == \A s, t, e, o :
  Called(s, o) /\ Step(s, t, e) => Back(t, o) /\ t.view = s.view /\ e = <<>>
  BY Returns DEF Called, Back, LoopWaits
LEMMA GoesOnWith == \A s, t, e, o, x :
  Back(s, o) /\ Makes(o, x) /\ Step(s, t, e) => AboutToRun(t, x) /\ t.view = s.view /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW o, NEW x, Back(s, o), Makes(o, x), Step(s, t, e)
               PROVE AboutToRun(t, x) /\ t.view = s.view /\ e = <<>>
    OBVIOUS
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF Back
  <1>2. RunLoop(s.top, s.view, b, w, e) BY <1>1, Does_effect_FiberImpl_runLoop DEF Back, Owner, LoopName
  <1>3. Receives(s.top, o) BY DEF Receives, Back
  <1>a. ~Yielded(s.top, s.view) /\ ~Receives(s.top, [ret |-> Yield]) BY <1>3 DEF Makes, Yielded, Receives
  <1>b. Continues(s.top, s.view, b, w, e) BY <1>2, <1>a DEF Back, RunLoop, Resumes, Exits, Suspends, Unyielded
  <1>4. w = s.view /\ e = <<>> /\ \E z : Next(b, x, z) BY <1>3, <1>b DEF Continues, Makes, Receives
  <1>5. \E z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = LoopName /\ Get(z, "values")[3] = x BY <1>4 DEF Next, Loops, Get
  <1> QED BY <1>1, <1>4, <1>5, LeavesOne DEF Top1, AboutToRun
\* Whether the fiber can be interrupted, was, and has an interrupt pending did not change.
SameRegion(s, t) ==
  /\ t.view.k__5f_interruptedCause = s.view.k__5f_interruptedCause /\ t.view.interruptible = s.view.interruptible
  /\ t.view.k__5f_deferredInterrupt = s.view.k__5f_deferredInterrupt
\* The search for a frame, for either outcome.
KeyOf(asked) == IF asked = AskValue THEN ContAKey ELSE ContEKey
LEMMA SearchStep == \A s, t, e, asked :
  Asked1(s, asked) \/ Looking(s, asked) =>
  (Step(s, t, e) => \E b, w : /\ GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
                             /\ Asked(s.top) = asked /\ Key(s.top) = KeyOf(asked))
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW asked,
                      Asked1(s, asked) \/ Looking(s, asked), Step(s, t, e)
               PROVE \E b, w : /\ GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
                               /\ Asked(s.top) = asked /\ Key(s.top) = KeyOf(asked)
    OBVIOUS
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF Asked1, Looking
  <1>2. Owner(s.top) = SearchName BY NameOf DEF Asked1, Looking, Owner
  <1>3. GetContStep(s.top, s.view, b, w, e) BY <1>1, <1>2, Does_effect_FiberImpl_getCont DEF SearchName
  <1>4. Asked(s.top) = asked BY DEF Asked1, Looking, Asked, Arg
  <1>5. Key(s.top) = KeyOf(asked) BY <1>4 DEF Key, KeyOf, AskValue
  <1> QED BY <1>1, <1>3, <1>4, <1>5
LEMMA SearchStarts == \A s, t, e, asked, st :
  Asked1(s, asked) /\ HasStack(s, st) /\ Undisturbed(s) /\ Step(s, t, e)
  => Looking(t, asked) /\ t.below = s.below /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW asked, NEW st, Asked1(s, asked), HasStack(s, st), Undisturbed(s), Step(s, t, e)
               PROVE Looking(t, asked) /\ t.below = s.below /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
    OBVIOUS
  <1>1. PICK b, w : GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) /\ Asked(s.top) = asked BY SearchStep
  <1>2. e = <<>> /\ w = [s.view EXCEPT !.k__5f_deferredInterrupt = FALSE] /\ Searches(b, asked)
    BY <1>1 DEF GetContStep, Asked1, Undisturbed
  <1>3. \E z : /\ b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = SearchName /\ Get(z, "saved") = <<asked>>
    BY <1>2 DEF Searches, Get
  <1>4. t.view = w /\ t.below = s.below /\ Get(t.top, "k") = "head" /\ Get(t.top, "of") = SearchName /\ Get(t.top, "saved") = <<asked>>
    BY <1>1, <1>3, LeavesOne DEF Top1
  <1> QED BY <1>2, <1>4 DEF Looking, HasStack, IsFiber, SameRegion, Undisturbed
\* The frame on top takes it: that is the answer, and the frame is taken off.
LEMMA SearchFinds == \A s, t, e, asked, st, c :
  /\ Looking(s, asked) /\ HasStack(s, st) /\ st # <<>> /\ Last(st) = c /\ Step(s, t, e)
  /\ c # Undefined /\ Get(c, KeyOf(asked)) # Undefined /\ Get(c, ContAllKey) = Undefined
  => /\ t.top = [k |-> "done", out |-> [ret |-> c]] /\ t.below = s.below /\ HasStack(t, Front(st))
     /\ SameRegion(s, t) /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW asked, NEW st, NEW c,
                      Looking(s, asked), HasStack(s, st), st # <<>>, Last(st) = c, Step(s, t, e),
                      c # Undefined, Get(c, KeyOf(asked)) # Undefined, Get(c, ContAllKey) = Undefined
               PROVE /\ t.top = [k |-> "done", out |-> [ret |-> c]] /\ t.below = s.below /\ HasStack(t, Front(st))
                     /\ SameRegion(s, t) /\ e = <<>>
    OBVIOUS
  <1>1. PICK b, w : GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) /\ Key(s.top) = KeyOf(asked) BY SearchStep
  <1>2. Top(s.view) = c /\ s.view.stack = st BY DEF HasStack, Top
  <1>3. e = <<>>
    <2>1. \A c1 : Taken(s.view, w, [ret |-> c1]) => c1 = Undefined BY <1>2 DEF Taken
    <2> QED BY <1>1, <2>1 DEF GetContStep, Looking
  <1>4. ~Passes(KeyOf(asked), s.view, w) BY <1>2 DEF Passes
  <1>5. Gives(b, Outcome(b)) /\ Ends(KeyOf(asked), s.view, w, Outcome(b)) BY <1>1, <1>4 DEF GetContStep, Looking, GoesOn, Finishes
  <1>6. w = [s.view EXCEPT !.stack = Front(st)] /\ Outcome(b) = [ret |-> c] BY <1>2, <1>5 DEF Ends, Taken
  <1>7. t.view = w /\ t.below = s.below /\ t.top = [k |-> "done", out |-> [ret |-> c]] BY <1>1, <1>5, <1>6, LeavesOne DEF Gives, Top1
  <1>8. HasStack(t, Front(st)) /\ SameRegion(s, t) BY <1>6, <1>7 DEF HasStack, IsFiber, SameRegion
  <1> QED BY <1>3, <1>7, <1>8
\* It has nothing for this outcome: the search goes on below it.
LEMMA SearchPasses == \A s, t, e, asked, st, c :
  /\ Looking(s, asked) /\ HasStack(s, st) /\ st # <<>> /\ Last(st) = c /\ Step(s, t, e)
  /\ Get(c, KeyOf(asked)) = Undefined /\ Get(c, ContAllKey) = Undefined
  => Looking(t, asked) /\ t.below = s.below /\ HasStack(t, Front(st)) /\ SameRegion(s, t) /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW asked, NEW st, NEW c,
                      Looking(s, asked), HasStack(s, st), st # <<>>, Last(st) = c, Step(s, t, e),
                      Get(c, KeyOf(asked)) = Undefined, Get(c, ContAllKey) = Undefined
               PROVE Looking(t, asked) /\ t.below = s.below /\ HasStack(t, Front(st)) /\ SameRegion(s, t) /\ e = <<>>
    OBVIOUS
  <1>1. PICK b, w : /\ GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
                    /\ Asked(s.top) = asked /\ Key(s.top) = KeyOf(asked) BY SearchStep
  <1>2. Top(s.view) = c /\ s.view.stack = st BY DEF HasStack, Top
  <1>3. e = <<>>
    <2>1. \A c1 : Taken(s.view, w, [ret |-> c1]) => c1 = Undefined BY <1>2 DEF Taken
    <2> QED BY <1>1, <2>1 DEF GetContStep, Looking
  <1>4. \A out : ~Ends(KeyOf(asked), s.view, w, out) BY <1>2 DEF Ends, Taken
  <1>5. Passes(KeyOf(asked), s.view, w) /\ Searches(b, asked) BY <1>1, <1>4 DEF GetContStep, Looking, GoesOn, Finishes
  <1>6. w = [s.view EXCEPT !.stack = Front(st)] BY <1>2, <1>5 DEF Passes, Taken
  <1>7. \E z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = SearchName /\ Get(z, "saved") = <<asked>>
    BY <1>5 DEF Searches, Get
  <1>8. t.view = w /\ t.below = s.below /\ Get(t.top, "k") = "head" /\ Get(t.top, "of") = SearchName /\ Get(t.top, "saved") = <<asked>>
    BY <1>1, <1>7, LeavesOne DEF Top1
  <1> QED BY <1>3, <1>6, <1>8 DEF Looking, HasStack, IsFiber, SameRegion
LEMMA AnswerHeard == \A s, t, e, who, x, c, st :
  Found1(s, who, x, c, st, 2) /\ Step(s, t, e) => Found1(t, who, x, c, st, 1) /\ SameRegion(s, t) /\ e = <<>>
  BY Returns DEF Found1, Answer, Waiting, Hearing, HasStack, SameRegion

\* Who hands a success on starts by asking, and does what Answered says.
LEMMA SuccessAsks == \A s, t, e, x, st :
  Evaluating(s, succeed(x)) /\ HasStack(s, st) /\ Step(s, t, e)
  => Asking(t, AskValue, Givers, x) /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW x, NEW st, Evaluating(s, succeed(x)), HasStack(s, st), Step(s, t, e)
               PROVE Asking(t, AskValue, Givers, x) /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
    OBVIOUS
  <1>0. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(ExitName) /\ Get(s.top, "self") = succeed(x)
    BY SuccessIsEffect DEF Evaluating, Get
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>0, Works
  <1>2. Succeed(s.top, s.view, b, w, e) BY <1>0, <1>1, Does_core_exitSucceed_evaluate, NameOf DEF Owner, ExitName
  <1>3. PICK x1 : succeed(x) = succeed(x1) /\ w = s.view /\ Asks(b, AskValue, x1, ExitName) BY <1>0, <1>2 DEF Succeed
  <1>4. x1 = x BY <1>3, SuccessKeeps
  <1>5. t.view = w /\ t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>1, <1>3, LeavesTwo DEF Asks
  <1>6. Get(t.top, "k") = "enter" /\ Get(t.top, "fn") = Fn(SearchName) /\ Get(t.top, "args") = <<AskValue>>
    BY <1>3, <1>5 DEF Asks, Get, SearchName
  <1>7. Get(b[1], "k") = "wait" /\ Get(b[1], "of") = ExitName /\ Get(b[1], "saved") = <<x>> BY <1>3, <1>4 DEF Asks, Get
  <1> QED BY <1>2, <1>3, <1>5, <1>6, <1>7 DEF Asking, Waiting, Givers, Evaluating, HasStack, Succeed, SameRegion, Asked1
LEMMA HandingAsks == \A s, t, e, x, st :
  Handing(s, x) /\ HasStack(s, st) /\ Step(s, t, e)
  => /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
     /\ Asking(t, AskValue, Givers, x) \/ Called(t, [ret |-> succeed(x)])
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW x, NEW st, Handing(s, x), HasStack(s, st), Step(s, t, e)
               PROVE /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
                     /\ Asking(t, AskValue, Givers, x) \/ Called(t, [ret |-> succeed(x)])
    OBVIOUS
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY Works DEF Handing
  <1>2. SucceedWith(s.top, s.view, b, w, e) BY <1>1, Does_effect_FiberImpl_succeedWith, NameOf DEF Owner, WithName, Handing
  <1>3. /\ e = <<>> /\ w = [s.view EXCEPT !.currentOpCount = (s.view.currentOpCount + 1)]
        /\ Asks(b, AskValue, x, WithName) \/ Hands(b, succeed(x))
    BY <1>2 DEF SucceedWith, Handing, Given
  <1>4. t.view = w /\ HasStack(t, st) /\ SameRegion(s, t)
    BY <1>1, <1>3, LeavesOne, LeavesTwo DEF Asks, Hands, Gives, Top1, HasStack, IsFiber, SameRegion
  <1>5. CASE Asks(b, AskValue, x, WithName)
    <2>1. t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>1, <1>5, LeavesTwo DEF Asks
    <2>2. Get(t.top, "k") = "enter" /\ Get(t.top, "fn") = Fn(SearchName) /\ Get(t.top, "args") = <<AskValue>>
      BY <1>5, <2>1 DEF Asks, Get, SearchName
    <2>3. Get(b[1], "k") = "wait" /\ Get(b[1], "of") = WithName /\ Get(b[1], "saved") = <<x>> BY <1>5 DEF Asks, Get
    <2> QED BY <1>3, <1>4, <2>1, <2>2, <2>3 DEF Asking, Waiting, Givers, Handing, Asked1
  <1>6. CASE Hands(b, succeed(x)) BY <1>1, <1>3, <1>4, <1>6, LeavesOne DEF Hands, Gives, Top1, Called, Handing
  <1> QED BY <1>3, <1>5, <1>6
LEMMA GiverAnswers == \A a, v, b, w, e, x, c :
  /\ Get(a, "k") = "resume" /\ Get(a, "of") \in Givers /\ Get(a, "saved") = <<x>> /\ Get(a, "out") = [ret |-> c]
  /\ Does(a, v, b, w, e)
  => e = <<>> /\ Answered(a, v, b, w, ContAKey, succeed(x)) /\ Kept(a) = x /\ Found(a) = c /\ ~Has(Get(a, "out"), "thrown")
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, NEW x, NEW c,
                      Get(a, "k") = "resume", Get(a, "of") \in Givers, Get(a, "saved") = <<x>>, Get(a, "out") = [ret |-> c],
                      Does(a, v, b, w, e)
               PROVE e = <<>> /\ Answered(a, v, b, w, ContAKey, succeed(x)) /\ Kept(a) = x /\ Found(a) = c /\ ~Has(Get(a, "out"), "thrown")
    OBVIOUS
  <1>1. Kept(a) = x /\ Found(a) = c /\ ~Has(Get(a, "out"), "thrown") BY DEF Kept, Found, Has, Get
  <1>2. Owner(a) \in Givers BY DEF Owner
  <1>3. CASE Owner(a) = ExitName BY <1>1, <1>3, Does_core_exitSucceed_evaluate DEF ExitName, Succeed
  <1>4. CASE Owner(a) = WithName BY <1>1, <1>4, Does_effect_FiberImpl_succeedWith DEF WithName, SucceedWith
  <1>5. CASE Owner(a) = SyncName BY <1>1, <1>5, Does_effect_sync_evaluate DEF SyncName, Sync
  <1>6. CASE Owner(a) = FiberSucceedName
    <2>1. WithFiberSucceed(a, v, b, w, e) BY <1>6, Does_core_withFiberSucceed_evaluate DEF FiberSucceedName
    <2>2. Get(a, "saved") # <<>> OBVIOUS
    <2> QED BY <1>1, <2>1, <2>2 DEF WithFiberSucceed
  <1>7. CASE Owner(a) = PullName BY <1>1, <1>7, Does_DatagramSocket_makePull_fn1 DEF PullName, Pulls
  <1> QED BY <1>2, <1>3, <1>4, <1>5, <1>6, <1>7 DEF Givers
LEMMA SuccessHanded == \A s, t, e, x, c, st :
  Found1(s, Givers, x, c, st, 1) /\ c # Undefined /\ Step(s, t, e)
  => GivenSuccess(t, c, x) /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW x, NEW c, NEW st, Found1(s, Givers, x, c, st, 1), c # Undefined, Step(s, t, e)
               PROVE GivenSuccess(t, c, x) /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
    OBVIOUS
  <1>0. Hearing(s, Givers, x, c) /\ HasStack(s, st) BY DEF Found1
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>0, Works DEF Hearing
  <1>a. /\ e = <<>> /\ Answered(s.top, s.view, b, w, ContAKey, succeed(x))
        /\ Kept(s.top) = x /\ Found(s.top) = c /\ ~Has(Get(s.top, "out"), "thrown")
    BY <1>0, <1>1, GiverAnswers DEF Hearing
  <1>2. e = <<>> /\ w = s.view /\ CallsWith(b, c, ContAKey, x, succeed(x)) BY <1>a DEF Answered
  <1>3. t.view = w /\ t.top = b[1] /\ t.below = s.below BY <1>1, <1>2, LeavesOne DEF CallsWith, Top1
  <1> QED BY <1>0, <1>2, <1>3 DEF CallsWith, GivenSuccess, Given, HasStack, Hearing, SameRegion

\* A failure asks, and gives its cause to the frame that answers.
LEMMA FailureAsks == \A s, t, e, c, st :
  Evaluating(s, FailCause(c)) /\ HasStack(s, st) /\ Step(s, t, e)
  => Asking(t, AskCause, Fails, c) /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW c, NEW st, Evaluating(s, FailCause(c)), HasStack(s, st), Step(s, t, e)
               PROVE Asking(t, AskCause, Fails, c) /\ HasStack(t, st) /\ SameRegion(s, t) /\ e = <<>>
    OBVIOUS
  <1>0. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn(FailName) /\ Get(s.top, "self") = FailCause(c)
    BY FailCauseIsEffect DEF Evaluating, Get, FailName
  <1>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>0, Works
  <1>2. Fail(s.top, s.view, b, w, e) BY <1>0, <1>1, Does_core_exitFailCause_evaluate, NameOf DEF Owner, FailName
  <1>3. PICK c1 : FailCause(c) = FailCause(c1) /\ w = s.view /\ Asks(b, AskCause, c1, FailName) BY <1>0, <1>2 DEF Fail
  <1>4. c1 = c BY <1>3, FailureKeeps
  <1>5. t.view = w /\ t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>1, <1>3, LeavesTwo DEF Asks
  <1>6. Get(t.top, "k") = "enter" /\ Get(t.top, "fn") = Fn(SearchName) /\ Get(t.top, "args") = <<AskCause>>
    BY <1>3, <1>5 DEF Asks, Get, SearchName
  <1>7. Get(b[1], "k") = "wait" /\ Get(b[1], "of") = FailName /\ Get(b[1], "saved") = <<c>> BY <1>3, <1>4 DEF Asks, Get
  <1> QED BY <1>2, <1>3, <1>5, <1>6, <1>7 DEF Asking, Waiting, Fails, Evaluating, HasStack, Fail, SameRegion, Asked1
\* f was called with args, once, and nothing else was. The effect it returned is next.
\* If it threw, a failure with what it threw is.
RunsWhatGives(f, args, t, e, st) ==
  \E o : e = <<Call(f, args, o)>> /\ \A y : Makes(o, y) => IsNext(t, y, st)
\* f was called with args, once, and nothing else was. What it returned is the success.
SucceedsWithWhatGives(f, args, t, e, st) ==
  \/ \E y : e = <<Call(f, args, [ret |-> y])>> /\ Succeeds(t, y, st)
  \/ \E err : e = <<Call(f, args, [thrown |-> err])>> /\ IsNext(t, Die(err), st)

LEMMA GivesAndRuns == \A s, b, w, o, x, st :
  Gives(b, o) /\ Makes(o, x) /\ LoopWaits(s.below) /\ HasStack(s, st) /\ w = s.view => IsNext(Leaves(s, b, w), x, st)
  BY LeavesOne DEF Gives, Top1, IsNext, Called, HasStack
LEMMA HandsAndRuns == \A s, b, w, x, st :
  Hands(b, x) /\ x # Yield /\ LoopWaits(s.below) /\ HasStack(s, st) /\ w = s.view => IsNext(Leaves(s, b, w), x, st)
  BY GivesAndRuns DEF Hands, Makes
LEMMA ThrowsAndDies == \A s, b, w, err, st :
  Gives(b, [thrown |-> err]) /\ LoopWaits(s.below) /\ HasStack(s, st) /\ w = s.view => IsNext(Leaves(s, b, w), Die(err), st)
  BY GivesAndRuns DEF Makes
LEMMA SucceedsAndHands == \A s, b, w, x, st :
  SucceedsWith(b, x) /\ LoopWaits(s.below) /\ HasStack(s, st) /\ w = s.view => Succeeds(Leaves(s, b, w), x, st)
  <1> SUFFICES ASSUME NEW s, NEW b, NEW w, NEW x, NEW st, SucceedsWith(b, x), LoopWaits(s.below), HasStack(s, st), w = s.view
               PROVE Succeeds(Leaves(s, b, w), x, st)
    OBVIOUS
  <1> DEFINE z == [k |-> "enter", fn |-> Fn(WithName), self |-> Fiber, args |-> <<x>>]
  <1>1. b = <<z>> BY DEF SucceedsWith, Becomes, WithName
  <1>2. Get(z, "k") = "enter" /\ Get(z, "fn") = Fn(WithName) /\ Given(z) = x BY DEF Get, Given, Arg
  <1> HIDE DEF z
  <1>3. Top1(Leaves(s, b, w), w, z, s.below) BY <1>1, LeavesOne
  <1> QED BY <1>2, <1>3 DEF Top1, Succeeds, Handing, HasStack
LEMMA ResultRuns == \A s, b, w, e, f, x, st :
  RunsResult(f, x, s.view, b, w, e) /\ LoopWaits(s.below) /\ HasStack(s, st) => RunsWhatGives(f, <<x>>, Leaves(s, b, w), e, st)
  BY GivesAndRuns DEF RunsResult, GivesResultOf, RunsWhatGives
LEMMA ResultSucceeds == \A s, b, w, e, f, x, st :
  SucceedsWithResult(f, x, s.view, b, w, e) /\ LoopWaits(s.below) /\ HasStack(s, st)
  => SucceedsWithWhatGives(f, <<x>>, Leaves(s, b, w), e, st)
  BY SucceedsAndHands, ThrowsAndDies DEF SucceedsWithResult, SucceedsWithWhatGives
LEMMA PushesAndRuns == \A s, b, w, x, frame, st :
  Hands(b, x) /\ x # Yield /\ Pushes(s.view, w, frame) /\ LoopWaits(s.below) /\ HasStack(s, st)
  => IsNext(Leaves(s, b, w), x, st \o <<frame>>)
  BY LeavesOne DEF Hands, Gives, Makes, Pushes, Top1, IsNext, Called, HasStack, IsFiber
LEMMA FrameRuns == \A s, t, e, frame, st :
  /\ Evaluating(s, frame) /\ Get(frame, EvaluateKey) = Fn("effect/internal/effect#evaluateCont") /\ EffectOf(frame) # Yield
  /\ HasStack(s, st) /\ Step(s, t, e)
  => e = <<>> /\ IsNext(t, EffectOf(frame), st \o <<frame>>)
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, NEW frame, NEW st, Evaluating(s, frame),
                      Get(frame, EvaluateKey) = Fn("effect/internal/effect#evaluateCont"), EffectOf(frame) # Yield,
                      HasStack(s, st), Step(s, t, e)
               PROVE e = <<>> /\ IsNext(t, EffectOf(frame), st \o <<frame>>)
    OBVIOUS
  <1>1. Get(s.top, "k") = "enter" /\ Get(s.top, "fn") = Fn("effect/internal/effect#evaluateCont") /\ Get(s.top, "self") = frame
    BY DEF Evaluating, Get
  <1>2. PICK b, w : RunsFirst(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_evaluateCont DEF Fn
  <1> QED BY <1>1, <1>2, PushesAndRuns DEF RunsFirst, Evaluating
LEMMA FailureIsEffect == \A c : FailCause(c) # Yield
  BY FailCauseIsEffect, YieldIsNoEffect
LEMMA RegionLeaves == \A s, b, w, x, st, new :
  /\ Hands(b, x) /\ x # Yield /\ LoopWaits(s.below) /\ HasStack(s, st) /\ RestKept(s.view, w)
  /\ Sets(s.view, w, "stack", new)
  => IsNext(Leaves(s, b, w), x, new)
  BY LeavesOne DEF Hands, Gives, Makes, Top1, IsNext, Called, HasStack, IsFiber, RestKept, Sets
\* An interrupt came while an outcome asks who takes it: the interrupt answers, and no
\* frame is taken off. What it answers is then called with the outcome, by
\* SuccessHanded and FailureHanded, and makes the failure with the interrupt next.
LEMMA InterruptAnswers ==
  ASSUME NEW s, NEW t, NEW e, NEW asked, NEW who, NEW x, Asking(s, asked, who, x), IsFiber(s.view),
         s.view.k__5f_deferredInterrupt = TRUE, Step(s, t, e)
  PROVE  Found1(t, who, x, InterruptCont, s.view.stack, 2) /\ e = <<>>
  <1>0. Asked1(s, asked) BY DEF Asking
  <1>1. PICK b, w : GetContStep(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>0, SearchStep
  <1>2. e = <<>> /\ w = [s.view EXCEPT !.k__5f_deferredInterrupt = FALSE] /\ Gives(b, [ret |-> InterruptCont])
    BY <1>1 DEF GetContStep, Asking, Asked1
  <1>3. t.view = w /\ t.below = s.below /\ t.top = [k |-> "done", out |-> [ret |-> InterruptCont]] BY <1>1, <1>2, LeavesOne DEF Gives, Top1
  <1>4. HasStack(t, s.view.stack) BY <1>2, <1>3 DEF HasStack, IsFiber
  <1>5. Answer(t, who, x, InterruptCont) BY <1>3 DEF Answer, Asking, Asked1
  <1> QED BY <1>2, <1>4, <1>5 DEF Found1
LEMMA InterruptReplaces ==
  ASSUME NEW s, NEW t, NEW e, NEW x, NEW st, HasStack(s, st), Step(s, t, e),
         GivenSuccess(s, InterruptCont, x) \/ GivenFailure(s, InterruptCont, x)
  PROVE  IsNext(t, FailCause(s.view.k__5f_interruptedCause), st) /\ e = <<>>
  <1>1. /\ Get(InterruptCont, ContAKey) = Fn("effect/internal/effect#deferredInterruptCont.[contA]")
        /\ Get(InterruptCont, ContEKey) = Fn("effect/internal/effect#deferredInterruptCont.[contE]")
    BY DEF InterruptCont, Get, ContAKey, ContEKey
  <1>2. LoopWaits(s.below) /\ \E b, w : Interrupts(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w)
    BY <1>1, CallWorks, Does_effect_deferredInterruptCont_contA, Does_effect_deferredInterruptCont_contE DEF GivenSuccess, GivenFailure, Fn
  <1>3. PICK b, w : Interrupts(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>2
  <1>4. e = <<>> /\ Hands(b, FailCause(s.view.k__5f_interruptedCause)) /\ RestKept(s.view, w) /\ Sets(s.view, w, "stack", st)
    BY <1>3 DEF Interrupts, Same, RestKept, Sets, HasStack, IsFiber
  <1> QED BY <1>2, <1>3, <1>4, RegionLeaves, FailureIsEffect

====
