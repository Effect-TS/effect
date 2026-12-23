---- MODULE Account ----
\* An account of who waits for whom while the fiber runs, and of when it yields an exit:
\* only when its stack is empty.
EXTENDS Calls, Stack

\* withFiberSucceed waits for the value of the function it was given.
ForValue(y) ==
  Get(y.top, "k") = "wait" /\ Get(y.top, "of") = FiberSucceedName /\ Get(y.top, "saved") = <<>> /\ LoopWaits(y.below)
\* Who asked getCont waits for its answer: for a success it keeps the value, for a
\* failure what the failure needs.
ForAnswer(y, asked) ==
  /\ Get(y.top, "k") = "wait" /\ LoopWaits(y.below)
  /\ \/ asked = AskValue /\ Get(y.top, "of") \in Givers /\ \E x : Get(y.top, "saved") = <<x>>
     \/ /\ asked = AskCause /\ Get(y.top, "of") = FailName
        /\ (\E c : Get(y.top, "saved") = <<c>>) \/ (\E c, ic : Get(y.top, "saved") = <<c, ic>>)
\* No effect and no frame has a method of the fiber as its function, and what is given
\* to withFiberSucceed gives a value: it is no primitive.
Internal == {EvaluateName, LoopName, SearchName}
ProperCall(s) ==
  /\ Get(s.top, "k") = "enter" /\ LoopWaits(s.below) => Owner(s.top) \notin Internal
  /\ Get(s.top, "k") = "enter" /\ ForValue(s.below) => Owner(s.top) \notin Known

\* Who is on top while the loop waits below: what it evaluates, or getCont, or the
\* function of withFiberSucceed.
Evaluated(s) == LoopWaits(s.below) /\ (Finished(s.top) \/ Owner(s.top) \notin Internal)
Searched(s) ==
  \E asked \in {AskValue, AskCause} :
    /\ ForAnswer(s.below, asked)
    /\ \/ Finished(s.top)
       \/ Owner(s.top) = SearchName /\ Asked(s.top) = asked
          /\ (Get(s.top, "k") = "enter" \/ (Get(s.top, "k") = "head" /\ Get(s.top, "saved") = <<asked>>))
Valued(s) == ForValue(s.below) /\ (Finished(s.top) \/ (Get(s.top, "k") = "enter" /\ Owner(s.top) \notin Known))
Looping(s) == EvaluateWaits(s.below) /\ (Finished(s.top) \/ Owner(s.top) = LoopName)
Calling(s) == s.below = Nobody
Orderly(s) == Evaluated(s) \/ Searched(s) \/ Valued(s) \/ Looping(s) \/ Calling(s)

\* getCont found nothing, which it says only when no frame is left. h is what the one
\* who asked got.
Nothing(x) == ~Has(Get(x, "out"), "thrown") /\ Found(x) = Undefined
FoundNothing(s) ==
  \/ Searched(s) /\ Finished(s.top) /\ Nothing(s.top)
  \/ /\ Evaluated(s) /\ Get(s.top, "k") = "resume" /\ Owner(s.top) \in Askers /\ Get(s.top, "saved") # <<>>
     /\ Nothing(s.top)
  \/ Evaluated(s) /\ Get(s.top, "k") = "head" /\ Owner(s.top) = FailName /\ Candidate(s.top) = Undefined
\* An exit is on its way to the run loop.
Yielding(s) ==
  \/ Evaluated(s) /\ s.top = [k |-> "done", out |-> [ret |-> Yield]]
  \/ Looping(s) /\ Get(s.top, "k") = "resume" /\ Get(s.top, "out") = [ret |-> Yield]
Emptied(s) ==
  /\ {"stack", "k__5f_yielded"} \subseteq DOMAIN s.view
  /\ FoundNothing(s) => s.view.stack = <<>>
  /\ ~Calling(s) /\ YieldsExit(s.view) => Yielding(s) /\ s.view.stack = <<>>

LEMMA AskerNames ==
  /\ Givers = Succeeders /\ Askers = Givers \cup {FailName} /\ Askers \subseteq Known
  /\ LoopName \in Known /\ SearchName \in Known /\ LoopName \in Internal /\ SearchName \in Internal
  /\ FailName \notin Givers /\ (\A n \in Askers : n \notin Internal)
  <1>1. Givers = Succeeders BY DEF Givers, Succeeders, ExitName, WithName, SyncName, FiberSucceedName, PullName
  <1>2. Askers = Givers \cup {FailName} BY <1>1 DEF Askers, FailName
  <1>3. Askers \subseteq Known BY DEF Askers, Succeeders, Known
  <1>4. FailName \notin Givers BY DEF Givers, ExitName, WithName, SyncName, FiberSucceedName, PullName, FailName
  <1>5. \A n \in Askers : n \notin Internal BY DEF Askers, Succeeders, Internal, EvaluateName, LoopName, SearchName
  <1>6. LoopName \in Known /\ SearchName \in Known BY DEF Known, LoopName, SearchName
  <1>7. LoopName \in Internal /\ SearchName \in Internal BY DEF Internal
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6, <1>7
\* How the ones that ask wait.
LEMMA AskerWaits == \A a, v, b, w, e, s, t :
  /\ Does(a, v, b, w, e) /\ Owner(a) \in Askers /\ t = Leaves(s, b, w) /\ LoopWaits(s.below)
  /\ Get(t.top, "k") = "enter" /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(a) /\ t.below.below = s.below
  => \/ \E asked \in {AskValue, AskCause} :
          ForAnswer(t.below, asked) /\ Owner(t.top) = SearchName /\ Asked(t.top) = asked
     \/ ForValue(t.below)
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, NEW s, NEW t,
                      Does(a, v, b, w, e), Owner(a) \in Askers, t = Leaves(s, b, w), LoopWaits(s.below),
                      Get(t.top, "k") = "enter", Get(t.below.top, "k") = "wait", Get(t.below.top, "of") = Owner(a), t.below.below = s.below
               PROVE \/ \E asked \in {AskValue, AskCause} :
                          ForAnswer(t.below, asked) /\ Owner(t.top) = SearchName /\ Asked(t.top) = asked
                     \/ ForValue(t.below)
    OBVIOUS
  <1>a. ~LoopWaits(t.below) BY AskerNames DEF LoopWaits, Internal
  <1>b. ASSUME NEW z, b = <<z>> PROVE FALSE
    <2>1. t.below = s.below BY <1>b, LeavesOne DEF Top1
    <2> QED BY <1>a, <2>1
  <1>1. ASSUME NEW asked \in {AskValue, AskCause}, NEW x, NEW name, Asks(b, asked, x, name)
        PROVE Owner(t.top) = SearchName /\ Asked(t.top) = asked /\ Get(t.below.top, "of") = name /\ Get(t.below.top, "saved") = <<x>>
    <2>1. t.top = b[2] /\ t.below.top = b[1] BY <1>1, LeavesTwo DEF Asks
    <2>2. Get(b[2], "k") = "enter" /\ Get(b[2], "fn") = Fn(SearchName) /\ Get(b[2], "args") = <<asked>>
          /\ Get(b[1], "of") = name /\ Get(b[1], "saved") = <<x>>
      BY <1>1 DEF Asks, Get, SearchName
    <2> QED BY <2>1, <2>2, NameOf DEF Owner, Asked, Arg
  <1>2. ASSUME NEW x, Asks(b, AskValue, x, Owner(a)), Owner(a) \in Givers
        PROVE ForAnswer(t.below, AskValue) /\ Owner(t.top) = SearchName /\ Asked(t.top) = AskValue
    BY <1>1, <1>2 DEF ForAnswer
  <1>3. CASE Owner(a) = ExitName
    <2>1. Succeed(a, v, b, w, e) BY <1>3, Does_core_exitSucceed_evaluate DEF ExitName
    <2> QED BY <1>2, <1>3, <1>b, <2>1 DEF Succeed, Answered, CallsWith, Gives, Hands, Givers
  <1>4. CASE Owner(a) = WithName
    <2>1. SucceedWith(a, v, b, w, e) BY <1>4, Does_effect_FiberImpl_succeedWith DEF WithName
    <2> QED BY <1>2, <1>4, <1>b, <2>1 DEF SucceedWith, Answered, CallsWith, Gives, Hands, Givers
  <1>5. CASE Owner(a) = SyncName
    <2>1. Sync(a, v, b, w, e) BY <1>5, Does_effect_sync_evaluate DEF SyncName
    <2> QED BY <1>2, <1>5, <1>b, <2>1 DEF Sync, AsksFor, Answered, CallsWith, Gives, Hands, Givers
  <1>6. CASE Owner(a) = PullName
    <2>1. Pulls(a, v, b, w, e) BY <1>6, Does_DatagramSocket_makePull_fn1 DEF PullName
    <2> QED BY <1>2, <1>6, <1>b, <2>1 DEF Pulls, AsksFor, Answered, CallsWith, Gives, Hands, Givers
  <1>7. CASE Owner(a) = FiberSucceedName
    <2>1. WithFiberSucceed(a, v, b, w, e) BY <1>7, Does_core_withFiberSucceed_evaluate DEF FiberSucceedName
    <2>2. CASE Get(a, "k") = "enter"
      <3>1. PICK at : b = <<b[1], b[2]>> /\ b[1] = [k |-> "wait", of |-> FiberSucceedName, at |-> at, saved |-> <<>>]
        BY <2>1, <2>2 DEF WithFiberSucceed
      <3>2. t.below.top = b[1] BY <3>1, LeavesTwo
      <3>3. Get(b[1], "saved") = <<>> BY <3>1 DEF Get
      <3> QED BY <1>7, <3>2, <3>3 DEF ForValue
    <2> QED BY <1>2, <1>7, <1>b, <2>1, <2>2 DEF WithFiberSucceed, AsksFor, Answered, CallsWith, Gives, Hands, Givers
  <1>8. CASE Owner(a) = FailName
    <2>1. Fail(a, v, b, w, e) BY <1>8, Does_core_exitFailCause_evaluate DEF FailName
    <2>2. ASSUME NEW c, Asks(b, AskCause, c, FailName) \/ (\E ic : AsksAgain(b, c, ic))
          PROVE ForAnswer(t.below, AskCause) /\ Owner(t.top) = SearchName /\ Asked(t.top) = AskCause
      <3>1. t.top = b[2] /\ t.below.top = b[1] BY <2>2, LeavesTwo DEF Asks, AsksAgain
      <3>0. Get(b[1], "saved") = <<c>> \/ \E ic : Get(b[1], "saved") = <<c, ic>> BY <2>2 DEF Asks, AsksAgain, Get
      <3>2. Get(b[2], "k") = "enter" /\ Get(b[2], "fn") = Fn(SearchName) /\ Get(b[2], "args") = <<AskCause>>
        BY <2>2 DEF Asks, AsksAgain, Get, SearchName
      <3> QED BY <1>8, <3>0, <3>1, <3>2, NameOf DEF Owner, Asked, Arg, ForAnswer
    <2>3. \/ \E z : b = <<z>>
          \/ \E c : Asks(b, AskCause, c, FailName) \/ (\E ic : AsksAgain(b, c, ic))
      <3>1. \A h, c : FailsTo(h, c, v, b, w) => \E z : b = <<z>> BY DEF FailsTo, CallsWith, Hands, Gives
      <3>2. \A over, h, c, ic : PassingOver(b, over, h, c, ic) => \E z : b = <<z>> BY DEF PassingOver
      <3>3. \A o : Gives(b, o) => \E z : b = <<z>> BY DEF Gives
      <3>4. CASE Get(a, "k") = "enter" BY <2>1, <3>4 DEF Fail
      <3>5. CASE Get(a, "k") = "resume" BY <2>1, <3>1, <3>2, <3>3, <3>5 DEF Fail
      <3>6. CASE Get(a, "k") = "head" BY <2>1, <3>1, <3>6 DEF Fail
      <3> QED BY <2>1, <3>4, <3>5, <3>6 DEF Fail
    <2>4. PICK c : Asks(b, AskCause, c, FailName) \/ (\E ic : AsksAgain(b, c, ic)) BY <1>b, <2>3
    <2>5. ForAnswer(t.below, AskCause) /\ Owner(t.top) = SearchName /\ Asked(t.top) = AskCause BY <2>2, <2>4
    <2> QED BY <2>5
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, AskerNames DEF Givers

\* Each step keeps it.
LEMMA OrderlyDone ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Orderly(s), Step(s, t, e), Finished(s.top)
  PROVE  Orderly(t) /\ t.view = s.view
  <1>1. /\ t.view = s.view /\ t.below = s.below.below /\ Get(s.below.top, "k") = "wait"
        /\ Get(t.top, "k") = "resume" /\ Owner(t.top) = Get(s.below.top, "of")
    BY DoneReturns
  <1>2. CASE Evaluated(s)
    <2>1. EvaluateWaits(s.below.below)
      <3>1. s.below # Nobody /\ ~EvaluateWaits(s.below)
        BY <1>1, <1>2, NoFields DEF Evaluated, LoopWaits, EvaluateWaits, Nobody, Get, LoopName, EvaluateName
      <3>2. Under(s.below) BY <3>1 DEF Sound, Placed
      <3> QED BY <1>2, <3>2, UnderOne DEF Evaluated, LoopWaits, Bottom
    <2> QED BY <1>1, <1>2, <2>1 DEF Evaluated, LoopWaits, Orderly, Looping
  <1>3. CASE Searched(s)
    <2>1. Get(s.below.top, "of") \in Askers /\ LoopWaits(s.below.below) BY <1>3, AskerNames DEF Searched, ForAnswer
    <2> QED BY <1>1, <2>1, AskerNames DEF Orderly, Evaluated
  <1>4. CASE Valued(s)
    <2>1. Get(s.below.top, "of") = FiberSucceedName /\ LoopWaits(s.below.below) BY <1>4 DEF Valued, ForValue
    <2> QED BY <1>1, <2>1, AskerNames DEF Orderly, Evaluated, Givers
  <1>5. CASE Looping(s) BY <1>1, <1>5 DEF Looping, EvaluateWaits, Orderly, Calling
  <1>6. CASE Calling(s) BY <1>1, <1>6, NoFields DEF Calling, Nobody, Get
  <1> QED BY <1>1, <1>2, <1>3, <1>4, <1>5, <1>6 DEF Orderly

LEMMA OrderlyDoes ==
  ASSUME NEW s, NEW t, NEW e, NEW b, NEW w, Orderly(s), ~Finished(s.top), Sound(s), Does(s.top, s.view, b, w, e), t = Leaves(s, b, w),
         ProperCall(t)
  PROVE  Orderly(t)
  <1>1. Every(Owner(s.top), s.top, s.view, b, w, e) BY EachKeepsTo
  <1>2. \/ Finished(t.top) /\ t.below = s.below
        \/ Get(t.top, "k") = "enter" /\ t.below = s.below
        \/ Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(s.top) /\ t.below = s.below
        \/ /\ Get(t.top, "k") = "enter" /\ t.below.below = s.below
           /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(s.top)
    BY <1>1, Tops
  <1>3. CASE Evaluated(s)
    <2>1. LoopWaits(s.below) /\ Owner(s.top) \notin Internal BY <1>3 DEF Evaluated
    <2>2. CASE t.below = s.below BY <1>2, <2>1, <2>2 DEF Evaluated, Orderly, ProperCall
    <2>3. CASE /\ Get(t.top, "k") = "enter" /\ t.below.below = s.below
               /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(s.top) /\ t.below # s.below
      <3>1. Owner(s.top) \in Askers
        <4>1. Len(b) # 1
          <5>1. Len(b) = 1 => t.below = s.below BY DEF Leaves, Running
          <5> QED BY <2>3, <5>1
        <4>2. \A o : Gives(b, o) => Len(b) = 1 BY DEF Gives
        <4>3. \A f, self, args : Becomes(b, f, self, args) => Len(b) = 1 BY DEF Becomes
        <4>4. Owner(s.top) \in Waiters BY <1>1, <4>1, <4>2, <4>3 DEF Every
        <4> QED BY <2>1, <4>4 DEF Waiters, Internal, LoopName, EvaluateName
      <3>2. \/ \E asked \in {AskValue, AskCause} :
                 ForAnswer(t.below, asked) /\ Owner(t.top) = SearchName /\ Asked(t.top) = asked
            \/ ForValue(t.below)
        BY <2>1, <2>3, <3>1, AskerWaits
      <3> QED BY <2>3, <3>2 DEF Orderly, Searched, Valued, ProperCall
    <2> QED BY <1>2, <2>2, <2>3
  <1>4. CASE Searched(s)
    <2>1. PICK asked \in {AskValue, AskCause} :
            ForAnswer(s.below, asked) /\ Owner(s.top) = SearchName /\ Asked(s.top) = asked
      BY <1>4 DEF Searched
    <2>2. GetContStep(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_getCont DEF SearchName
    <2>3. CASE \E o : Gives(b, o)
      <3>1. t.below = s.below /\ Finished(t.top) BY <2>3, LeavesOne DEF Gives, Top1, Finished
      <3> QED BY <2>1, <3>1 DEF Orderly, Searched
    <2>4. CASE Searches(b, asked)
      <3>1. PICK z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = SearchName /\ Get(z, "saved") = <<asked>>
        BY <2>4 DEF Searches, Get
      <3>2. t.below = s.below /\ t.top = z BY <3>1, LeavesOne DEF Top1
      <3>3. Owner(t.top) = SearchName /\ Asked(t.top) = asked BY <3>1, <3>2 DEF Owner, Asked
      <3> QED BY <2>1, <3>1, <3>2, <3>3 DEF Orderly, Searched
    <2> QED BY <2>1, <2>2, <2>3, <2>4 DEF GetContStep, GoesOn, Finishes
  <1>5. CASE Valued(s)
    <2>1. Get(s.top, "k") = "enter" /\ Owner(s.top) \notin Known /\ ForValue(s.below) BY <1>5 DEF Valued
    <2>2. PICK o : b = <<[k |-> "done", out |-> o]>> BY <2>1 DEF Does, Known, Outside
    <2> QED BY <2>1, <2>2, LeavesOne DEF Top1, Finished, Valued, Orderly
  <1>6. CASE Looping(s)
    <2>1. RunLoop(s.top, s.view, b, w, e) BY <1>6, Does_effect_FiberImpl_runLoop DEF Looping, LoopName
    <2>2. \/ Finished(t.top) /\ t.below = s.below
          \/ Owner(t.top) = LoopName /\ t.below = s.below
          \/ Get(t.top, "k") = "enter" /\ LoopWaits(t.below)
      BY <2>1, LoopLeaves
    <2> QED BY <1>6, <2>2 DEF Looping, Orderly, Evaluated, ProperCall
  <1>7. CASE Calling(s)
    <2>1. Owner(s.top) = EvaluateName BY <1>7, NobodyIsNot DEF Calling, Sound, Placed
    <2>2. Evaluates(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_evaluate DEF EvaluateName
    <2> QED BY <1>7, <2>2, EvaluateLeaves DEF Calling, Orderly, Looping
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>7 DEF Orderly

LEMMA Apart == \A y, asked :
  /\ ~(LoopWaits(y) /\ ForAnswer(y, asked)) /\ ~(LoopWaits(y) /\ ForValue(y)) /\ ~(EvaluateWaits(y) /\ ForAnswer(y, asked))
  /\ ~(ForValue(y) /\ ForAnswer(y, asked)) /\ ~(LoopWaits(y) /\ EvaluateWaits(y)) /\ ~(ForValue(y) /\ EvaluateWaits(y))
  BY AskerNames DEF LoopWaits, ForAnswer, ForValue, EvaluateWaits, Internal, Givers, EvaluateName, LoopName, FiberSucceedName, FailName
LEMMA NobodyApart == ~LoopWaits(Nobody) /\ ~ForValue(Nobody) /\ ~EvaluateWaits(Nobody) /\ \A asked : ~ForAnswer(Nobody, asked)
  <1>1. Get(Nobody.top, "k") # "wait" BY NoFields DEF Nobody, Get
  <1> QED BY <1>1 DEF LoopWaits, ForAnswer, ForValue, EvaluateWaits
\* What getCont gives is something, unless the stack is empty.
LEMMA NothingMeansEmpty ==
  ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, NEW o, GetContStep(a, v, b, w, e), b = <<[k |-> "done", out |-> o]>>,
         ~Has(o, "thrown"), Get(o, "ret") = Undefined, "stack" \in DOMAIN v
  PROVE  Get(a, "k") = "head" /\ v.stack = <<>> /\ w.stack = <<>>
  <1>1. Outcome(b) = o /\ Runs(b, "done") BY DEF Outcome, Runs, Get
  <1>a. (\A x : o = [ret |-> x] => x = Undefined) /\ (\A x : o # [thrown |-> x]) BY DEF Has, Get
  <1>2. InterruptCont # Undefined
    <2>1. "k__7e_effect_2f_Effect_2f_successCont" \in DOMAIN InterruptCont BY DEF InterruptCont
    <2> QED BY <2>1, NoFields
  <1>3. \A c, k : With(c, k, c) # Undefined
    <2>1. \A c, k : k \in DOMAIN With(c, k, c) BY DEF With
    <2> QED BY <2>1, NoFields
  <1>4. CASE Get(a, "k") = "enter"
    <2>1. b = <<[k |-> "done", out |-> [ret |-> InterruptCont]]>> \/ Searches(b, Asked(a)) BY <1>4 DEF GetContStep, Gives
    <2>2. ~Searches(b, Asked(a)) BY <1>1 DEF Searches, Runs, Get
    <2> QED BY <1>2, <1>a, <2>1, <2>2
  <1>5. CASE Get(a, "k") = "head"
    <2>1. Ends(Key(a), v, w, o) BY <1>1, <1>5 DEF GetContStep, Finishes
    <2>2. CASE v.stack = <<>> /\ w = [v EXCEPT !.stack = <<>>] BY <1>5, <2>2
    <2>3. ~(Get(Top(v), Key(a)) # Undefined /\ o = [ret |-> Top(v)])
      <3>2. Get(Undefined, Key(a)) = Undefined BY NoFields DEF Get
      <3> QED BY <1>a, <3>2
    <2>4. \A c : o # [ret |-> With(c, Key(a), c)] BY <1>3, <1>a
    <2> QED BY <1>a, <2>1, <2>2, <2>3, <2>4 DEF Ends
  <1> QED BY <1>4, <1>5 DEF GetContStep

LEMMA EmptiedDone ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Orderly(s), Emptied(s), Step(s, t, e), Finished(s.top)
  PROVE  Emptied(t)
  <1>1. /\ t.view = s.view /\ t.below = s.below.below /\ Get(s.below.top, "k") = "wait"
        /\ Get(t.top, "k") = "resume" /\ Owner(t.top) = Get(s.below.top, "of") /\ Get(t.top, "out") = Get(s.top, "out")
    BY DoneReturns
  <1>2. Get(t.top, "saved") = Get(s.below.top, "saved") BY Returns DEF Finished
  <1>3. ~Calling(s) /\ ~Finished(t.top) BY <1>1, NoFields, KindOf DEF Calling, Nobody, Get
  <1>4. ASSUME FoundNothing(t) PROVE t.view.stack = <<>>
    <2>1. Evaluated(t) /\ Owner(t.top) \in Askers /\ Get(t.top, "saved") # <<>> /\ Nothing(t.top)
      BY <1>1, <1>3, <1>4 DEF FoundNothing
    <2>2. ~LoopWaits(s.below) /\ ~EvaluateWaits(s.below) BY <1>1, <2>1, AskerNames DEF LoopWaits, EvaluateWaits, Internal
    <2>3. ~ForValue(s.below) BY <1>2, <2>1 DEF ForValue
    <2>4. Searched(s) BY <1>3, <2>2, <2>3 DEF Orderly, Evaluated, Valued, Looping
    <2> QED BY <1>1, <2>1, <2>4 DEF Emptied, FoundNothing, Nothing, Found
  <1>5. ASSUME ~Calling(t), YieldsExit(t.view) PROVE Yielding(t) /\ t.view.stack = <<>>
    <2>1. Yielding(s) /\ s.view.stack = <<>> BY <1>1, <1>3, <1>5 DEF Emptied
    <2>2. Evaluated(s) /\ s.top = [k |-> "done", out |-> [ret |-> Yield]] BY <2>1, KindOf DEF Yielding
    <2>3. Orderly(t) /\ Owner(t.top) = LoopName BY <1>1, <2>2, OrderlyDone DEF Evaluated, LoopWaits
    <2>4. Looping(t) BY <1>5, <2>3, <1>3, AskerNames DEF Orderly, Evaluated, Searched, Valued, Internal, LoopName, SearchName
    <2>5. Get(t.top, "out") = [ret |-> Yield] BY <1>1, <2>2 DEF Get
    <2> QED BY <1>1, <2>1, <2>4, <2>5 DEF Yielding
  <1> QED BY <1>1, <1>4, <1>5 DEF Emptied

\* What the ones that ask yield.
LEMMA AskerYields == \A a, v, b, w, e, x :
  /\ Does(a, v, b, w, e) /\ Owner(a) \in Askers /\ {"stack", "k__5f_yielded"} \subseteq DOMAIN v /\ ~YieldsExit(v) /\ YieldsExit(w)
  => /\ b = <<[k |-> "done", out |-> [ret |-> Yield]]>> /\ w.stack = v.stack
     /\ \/ Get(a, "k") = "resume" /\ Get(a, "saved") # <<>> /\ ~Has(Get(a, "out"), "thrown") /\ Found(a) = Undefined
        \/ Get(a, "k") = "head" /\ Owner(a) = FailName /\ Candidate(a) = Undefined
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, Does(a, v, b, w, e), Owner(a) \in Askers,
                      {"stack", "k__5f_yielded"} \subseteq DOMAIN v, ~YieldsExit(v), YieldsExit(w)
               PROVE /\ b = <<[k |-> "done", out |-> [ret |-> Yield]]>> /\ w.stack = v.stack
                     /\ \/ Get(a, "k") = "resume" /\ Get(a, "saved") # <<>> /\ ~Has(Get(a, "out"), "thrown") /\ Found(a) = Undefined
                        \/ Get(a, "k") = "head" /\ Owner(a) = FailName /\ Candidate(a) = Undefined
    OBVIOUS
  <1>1. w.k__5f_yielded # v.k__5f_yielded /\ w # v /\ ~KeepsYielded(v, w) BY DEF YieldsExit, KeepsYielded, Sets
  <1>2. ASSUME NEW key, NEW exit, Answered(a, v, b, w, key, exit)
        PROVE /\ b = <<[k |-> "done", out |-> [ret |-> Yield]]>> /\ w.stack = v.stack /\ Get(a, "saved") # <<>>
              /\ ~Has(Get(a, "out"), "thrown") /\ Found(a) = Undefined
    BY <1>1, <1>2 DEF Answered, Hands, Gives
  <1>3. CASE Owner(a) = ExitName
    <2>1. Succeed(a, v, b, w, e) BY <1>3, Does_core_exitSucceed_evaluate DEF ExitName
    <2>2. Get(a, "k") = "resume" /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a))) BY <1>1, <2>1 DEF Succeed
    <2> QED BY <1>2, <2>1, <2>2 DEF Succeed
  <1>4. CASE Owner(a) = WithName
    <2>1. SucceedWith(a, v, b, w, e) BY <1>4, Does_effect_FiberImpl_succeedWith DEF WithName
    <2>2. Get(a, "k") = "resume" /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a))) BY <1>1, <2>1 DEF SucceedWith
    <2> QED BY <1>2, <2>1, <2>2 DEF SucceedWith
  <1>5. CASE Owner(a) = SyncName
    <2>1. Sync(a, v, b, w, e) BY <1>5, Does_effect_sync_evaluate DEF SyncName
    <2>2. Get(a, "k") = "resume" /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a))) BY <1>1, <2>1 DEF Sync
    <2> QED BY <1>2, <2>1, <2>2 DEF Sync
  <1>6. CASE Owner(a) = PullName
    <2>1. Pulls(a, v, b, w, e) BY <1>6, Does_DatagramSocket_makePull_fn1 DEF PullName
    <2>2. Get(a, "k") = "resume" /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a)))
      <3>1. ~Has(Fn("effect/Function#constUndefined"), ExitKey) BY FunctionsAreNoExits
      <3>2. CASE \E x : w = [v EXCEPT !.stack = x, !.k__5f_yielded = Fn("effect/Function#constUndefined")] BY <3>1, <3>2 DEF YieldsExit
      <3> QED BY <1>1, <2>1, <3>2 DEF Pulls, Quiet
    <2> QED BY <1>2, <2>1, <2>2 DEF Pulls
  <1>7. CASE Owner(a) = FiberSucceedName
    <2>1. WithFiberSucceed(a, v, b, w, e) BY <1>7, Does_core_withFiberSucceed_evaluate DEF FiberSucceedName
    <2>2. Get(a, "k") = "resume" /\ Get(a, "saved") # <<>> /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a)))
      BY <1>1, <2>1 DEF WithFiberSucceed
    <2> QED BY <1>2, <2>1, <2>2
  <1>8. CASE Owner(a) = FailName
    <2>1. Fail(a, v, b, w, e) BY <1>8, Does_core_exitFailCause_evaluate DEF FailName
    <2>2. w.stack = v.stack BY <2>1 DEF Fail, StackStays
    <2>3. ASSUME NEW h, NEW c, FailsTo(h, c, v, b, w) PROVE h = Undefined /\ b = <<[k |-> "done", out |-> [ret |-> Yield]]>>
      BY <1>1, <2>3 DEF FailsTo, Hands, Gives
    <2>4. CASE Get(a, "k") = "enter" BY <1>1, <2>1, <2>4 DEF Fail
    <2>5. CASE Get(a, "k") = "resume"
      <3>1. ~Has(Get(a, "out"), "thrown") /\ Len(Get(a, "saved")) = 1 /\ ~Interrupted(v) BY <1>1, <2>1, <2>5 DEF Fail
      <3>2. FailsTo(Found(a), Kept(a), v, b, w) BY <2>1, <2>5, <3>1 DEF Fail
      <3>3. Get(a, "saved") # <<>> BY <3>1
      <3> QED BY <2>2, <2>3, <2>5, <3>1, <3>2, <3>3
    <2>6. CASE Get(a, "k") = "head"
      <3>1. Candidate(a) = Undefined \/ v.interruptible = FALSE BY <1>1, <2>1, <2>6 DEF Fail
      <3>2. \E c : FailsTo(Candidate(a), c, v, b, w) BY <2>1, <2>6, <3>1 DEF Fail
      <3> QED BY <1>8, <2>2, <2>3, <2>6, <3>2
    <2> QED BY <2>1, <2>4, <2>5, <2>6 DEF Fail
  <1> QED BY <1>3, <1>4, <1>5, <1>6, <1>7, <1>8, AskerNames DEF Givers

\* getCont finds nothing only when it looks at an empty stack. After that only the one who
\* asked, a failure, can still say so.
LEMMA FindsNothing ==
  ASSUME NEW s, NEW t, NEW e, NEW b, NEW w, Sound(s), Orderly(s), Emptied(s), ~Finished(s.top), Does(s.top, s.view, b, w, e),
         t = Leaves(s, b, w), Orderly(t), FoundNothing(t)
  PROVE  (FoundNothing(s) \/ (Arrives(s) /\ s.view.stack = <<>>)) /\ w.stack = s.view.stack
  <1>1. Every(Owner(s.top), s.top, s.view, b, w, e) BY EachKeepsTo
  <1>2. /\ t.view = w
        /\ \/ Finished(t.top) /\ t.below = s.below
           \/ Get(t.top, "k") = "enter" /\ t.below = s.below
           \/ Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(s.top) /\ t.below = s.below
           \/ Get(t.top, "k") = "enter" /\ t.below.below = s.below
    BY <1>1, Tops
  <1>3. {"stack", "k__5f_yielded"} \subseteq DOMAIN w /\ {"stack", "k__5f_yielded"} \subseteq DOMAIN s.view
    BY <1>1 DEF Every, Emptied
  <1>4. Get(t.top, "k") # "resume" BY <1>2, KindOf
  <1>6. CASE Evaluated(s)
    <2>2. Finished(t.top) \/ Get(t.top, "k") = "head" => LoopWaits(t.below) BY <1>2, <1>6, KindOf DEF Evaluated
    <2>3. ASSUME FoundNothing(t) PROVE FoundNothing(s) /\ w.stack = s.view.stack
      <3>1. Evaluated(t) /\ Get(t.top, "k") = "head" /\ Owner(t.top) = FailName /\ Candidate(t.top) = Undefined
        BY <1>4, <2>2, <2>3, Apart DEF FoundNothing, Searched
      <3>2. Owner(s.top) = FailName /\ t.below = s.below BY <1>2, <3>1, KindOf
      <3>3. Fail(s.top, s.view, b, w, e) BY <3>2, Does_core_exitFailCause_evaluate DEF FailName
      <3>4. w.stack = s.view.stack BY <1>3, <3>3 DEF Fail, StackStays
      <3>5. ASSUME NEW over, NEW h, NEW c, NEW ic, PassingOver(b, over, h, c, ic) PROVE h = Undefined
        <4>1. PICK z : b = <<z>> /\ Get(z, "values") = <<over, h>> BY <3>5 DEF PassingOver, Get
        <4>2. t.top = z BY <4>1, LeavesOne DEF Top1
        <4> QED BY <3>1, <4>1, <4>2 DEF Candidate
      <3>6. ASSUME NEW h, NEW c, FailsTo(h, c, s.view, b, w) PROVE FALSE
        <4>1. PICK z : b = <<z>> /\ (Get(z, "k") = "enter" \/ Get(z, "k") = "done")
          BY <3>6 DEF FailsTo, CallsWith, Hands, Gives, Get
        <4>2. t.top = z BY <4>1, LeavesOne DEF Top1
        <4> QED BY <3>1, <4>1, <4>2
      <3>7. ASSUME NEW o, Gives(b, o) PROVE FALSE
        <4>1. Finished(t.top) BY <3>7, LeavesOne DEF Gives, Top1, Finished
        <4> QED BY <3>1, <4>1, KindOf
      <3>8. ASSUME NEW c, Asks(b, AskCause, c, FailName) \/ (\E ic : AsksAgain(b, c, ic)) PROVE FALSE
        <4>1. t.top = b[2] /\ Get(b[2], "k") = "enter" BY <3>8, LeavesTwo DEF Asks, AsksAgain, Get
        <4> QED BY <3>1, <4>1
      <3>9. CASE Get(s.top, "k") = "enter" BY <3>3, <3>8, <3>9 DEF Fail
      <3>10. CASE Get(s.top, "k") = "head" BY <3>3, <3>6, <3>8, <3>10 DEF Fail
      <3>11. CASE Get(s.top, "k") = "resume"
        <4>1. ~Has(Get(s.top, "out"), "thrown") /\ Found(s.top) = Undefined /\ Get(s.top, "saved") # <<>>
          <5>1. ~Has(Get(s.top, "out"), "thrown") BY <3>3, <3>7, <3>11 DEF Fail
          <5>2. Found(s.top) = Undefined BY <3>3, <3>5, <3>6, <3>11, <5>1 DEF Fail
          <5>3. Get(s.top, "saved") # <<>> BY <3>3, <3>11 DEF Fail
          <5> QED BY <5>1, <5>2, <5>3
        <4>2. FoundNothing(s) BY <1>6, <3>2, <3>11, <4>1, AskerNames DEF FoundNothing, Nothing
        <4> QED BY <3>4, <4>2
      <3> QED BY <3>3, <3>9, <3>10, <3>11 DEF Fail
    <2> QED BY <2>3
  <1>7. CASE Searched(s)
    <2>1. Owner(s.top) = SearchName /\ GetContStep(s.top, s.view, b, w, e) BY <1>7, Does_effect_FiberImpl_getCont DEF Searched, SearchName
    <2>4. ASSUME FoundNothing(t) PROVE Get(s.top, "k") = "head" /\ s.view.stack = <<>> /\ w.stack = <<>>
      <3>1. ~(Get(t.top, "k") = "head" /\ Owner(t.top) = FailName) BY <1>2, <2>1, AskerNames, KindOf DEF Internal
      <3>2. Finished(t.top) /\ Nothing(t.top) BY <1>4, <2>4, <3>1 DEF FoundNothing
      <3>4. CASE \E o : Gives(b, o)
        <4>1. PICK o : b = <<[k |-> "done", out |-> o]>> BY <3>4 DEF Gives
        <4>2. t.top = [k |-> "done", out |-> o] BY <4>1, LeavesOne DEF Top1
        <4>3. ~Has(o, "thrown") /\ Get(o, "ret") = Undefined BY <3>2, <4>2 DEF Nothing, Found, Get
        <4> QED BY <1>3, <2>1, <4>1, <4>3, NothingMeansEmpty
      <3>5. CASE \E asked : Searches(b, asked)
        <4>1. PICK z : b = <<z>> /\ Get(z, "k") = "head" BY <3>5 DEF Searches, Get
        <4>2. t.top = z BY <4>1, LeavesOne DEF Top1
        <4> QED BY <3>2, <4>1, <4>2, KindOf
      <3> QED BY <2>1, <3>4, <3>5 DEF GetContStep, GoesOn, Finishes
    <2> QED BY <2>1, <2>4 DEF Arrives
  <1>8. CASE Valued(s)
    <2>1. Owner(s.top) \notin Known /\ ForValue(s.below) /\ s.below # Nobody BY <1>8, NobodyApart DEF Valued
    <2>4. ~FoundNothing(t)
      <3>1. PICK o : b = <<[k |-> "done", out |-> o]>> BY <1>8, <2>1 DEF Valued, Does, Known, Outside
      <3>2. Finished(t.top) /\ t.below = s.below BY <3>1, LeavesOne DEF Top1, Finished
      <3> QED BY <1>4, <2>1, <3>2, Apart, KindOf DEF FoundNothing, Searched, Evaluated
    <2> QED BY <2>4
  <1>9. CASE Looping(s)
    <2>1. Owner(s.top) = LoopName BY <1>9 DEF Looping
    <2>2. RunLoop(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_runLoop DEF LoopName
    <2>3. ~FoundNothing(t)
      <3>1. Finished(t.top) => ~Searched(t) BY <1>2, <1>9, Apart, KindOf DEF Looping, Searched
      <3>2. ~(Get(t.top, "k") = "head" /\ Owner(t.top) = FailName) BY <1>2, <2>1, AskerNames, KindOf DEF Internal
      <3> QED BY <1>4, <3>1, <3>2 DEF FoundNothing
    <2> QED BY <2>3
  <1>10. CASE Calling(s)
    <2>1. Owner(s.top) = EvaluateName BY <1>10, NobodyIsNot DEF Calling, Sound, Placed
    <2>2. Evaluates(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_evaluate DEF EvaluateName
    <2>3. \/ t.below = Nobody
          \/ EvaluateWaits(t.below) /\ Get(t.top, "k") = "enter"
      BY <1>10, <2>2, EvaluateLeaves DEF Calling
    <2>4. ~FoundNothing(t)
      <3>1. t.below = Nobody => ~Searched(t) /\ ~Evaluated(t) BY NobodyApart DEF Searched, Evaluated
      <3> QED BY <2>3, <3>1, KindOf DEF FoundNothing
    <2> QED BY <2>4
  <1> QED BY <1>6, <1>7, <1>8, <1>9, <1>10 DEF Orderly
LEMMA EmptiedDoes ==
  ASSUME NEW s, NEW t, NEW e, NEW b, NEW w, Sound(s), Orderly(s), Emptied(s), ~Finished(s.top), Does(s.top, s.view, b, w, e),
         t = Leaves(s, b, w), Orderly(t)
  PROVE  Emptied(t)
  <1>1. Every(Owner(s.top), s.top, s.view, b, w, e) BY EachKeepsTo
  <1>2. /\ t.view = w
        /\ \/ Finished(t.top) /\ t.below = s.below
           \/ Get(t.top, "k") = "enter" /\ t.below = s.below
           \/ Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(s.top) /\ t.below = s.below
           \/ Get(t.top, "k") = "enter" /\ t.below.below = s.below
    BY <1>1, Tops
  <1>3. {"stack", "k__5f_yielded"} \subseteq DOMAIN w /\ {"stack", "k__5f_yielded"} \subseteq DOMAIN s.view
    BY <1>1 DEF Every, Emptied
  <1>4. Get(t.top, "k") # "resume" BY <1>2, KindOf
  <1>5. ASSUME Owner(s.top) \notin Askers, ~YieldsExit(s.view) PROVE ~YieldsExit(w)
    BY <1>1, <1>3, <1>5 DEF Every, YieldsExit
  <1>0. FoundNothing(t) => w.stack = <<>> BY FindsNothing DEF Emptied
  \* When the loop waits below, there is no exit on its way yet, and getCont is not on top.
  <1>6. CASE Evaluated(s)
    <2>1. ~YieldsExit(s.view)
      <3>1. ~Yielding(s) BY <1>6, Apart DEF Yielding, Evaluated, Looping, Finished
      <3>2. ~Calling(s) BY <1>6, NobodyApart DEF Calling, Evaluated
      <3> QED BY <3>1, <3>2 DEF Emptied
    <2>4. ASSUME YieldsExit(w) PROVE Yielding(t) /\ w.stack = <<>>
      <3>1. Owner(s.top) \in Askers BY <1>5, <2>1, <2>4
      <3>2. /\ b = <<[k |-> "done", out |-> [ret |-> Yield]]>> /\ w.stack = s.view.stack
            /\ \/ /\ Get(s.top, "k") = "resume" /\ Get(s.top, "saved") # <<>> /\ ~Has(Get(s.top, "out"), "thrown")
                  /\ Found(s.top) = Undefined
               \/ Get(s.top, "k") = "head" /\ Owner(s.top) = FailName /\ Candidate(s.top) = Undefined
        BY <1>3, <2>1, <2>4, <3>1, AskerYields
      <3>3. t.top = [k |-> "done", out |-> [ret |-> Yield]] /\ t.below = s.below BY <3>2, LeavesOne DEF Top1
      <3>4. Evaluated(t) BY <1>6, <3>3 DEF Evaluated, Finished
      <3>5. s.view.stack = <<>> BY <1>6, <3>1, <3>2 DEF Emptied, FoundNothing, Nothing
      <3> QED BY <3>2, <3>3, <3>4, <3>5 DEF Yielding
    <2> QED BY <1>0, <1>2, <1>3, <2>4 DEF Emptied
  <1>7. CASE Searched(s)
    <2>1. Owner(s.top) = SearchName /\ GetContStep(s.top, s.view, b, w, e) BY <1>7, Does_effect_FiberImpl_getCont DEF Searched, SearchName
    <2>2. ~YieldsExit(s.view)
      <3>1. ~LoopWaits(s.below) /\ ~EvaluateWaits(s.below) /\ s.below # Nobody BY <1>7, Apart, NobodyApart DEF Searched
      <3> QED BY <3>1 DEF Emptied, Yielding, Evaluated, Looping, Calling
    <2>3. ~YieldsExit(w) BY <1>5, <2>1, <2>2, AskerNames DEF Internal
    <2> QED BY <1>0, <1>2, <1>3, <2>3 DEF Emptied
  <1>8. CASE Valued(s)
    <2>1. Owner(s.top) \notin Known /\ ForValue(s.below) /\ s.below # Nobody BY <1>8, NobodyApart DEF Valued
    <2>2. ~YieldsExit(s.view) BY <2>1, Apart DEF Emptied, Yielding, Evaluated, Looping, Calling
    <2>3. ~YieldsExit(w) BY <1>5, <2>1, <2>2, AskerNames
    <2> QED BY <1>0, <1>2, <1>3, <2>3 DEF Emptied
  <1>9. CASE Looping(s)
    <2>1. Owner(s.top) = LoopName BY <1>9 DEF Looping
    <2>2. RunLoop(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_runLoop DEF LoopName
    <2>4. ~YieldsExit(w)
      <3>1. CASE ~YieldsExit(s.view) BY <1>5, <2>1, <3>1, AskerNames DEF Internal
      <3>2. CASE YieldsExit(s.view)
        <4>1. s.below # Nobody BY <1>9, NobodyApart DEF Looping
        <4>2. Get(s.top, "k") = "resume" /\ Get(s.top, "out") = [ret |-> Yield] BY <1>9, <3>2, <4>1, Apart DEF Emptied, Yielding, Calling, Evaluated, Looping
        <4>3. s.view.k__5f_yielded # Undefined /\ Has(s.view.k__5f_yielded, ExitKey) BY <3>2, FunctionsAreNoExits DEF YieldsExit
        <4>4. ~Continues(s.top, s.view, b, w, e) /\ ~Resumes(s.top, s.view, b, w, e) BY <4>2, <4>3 DEF Continues, Resumes, Receives
        <4>5. Exits(s.top, s.view, b, w, e) BY <2>2, <4>2, <4>3, <4>4 DEF RunLoop
        <4>6. w.k__5f_yielded = Undefined BY <1>3, <4>5 DEF Exits
        <4> QED BY <4>6, FunctionsAreNoExits DEF YieldsExit
      <3> QED BY <3>1, <3>2
    <2> QED BY <1>0, <1>2, <1>3, <2>4 DEF Emptied
  <1>10. CASE Calling(s)
    <2>1. Owner(s.top) = EvaluateName BY <1>10, NobodyIsNot DEF Calling, Sound, Placed
    <2>2. Evaluates(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_evaluate DEF EvaluateName
    <2>3. \/ t.below = Nobody
          \/ EvaluateWaits(t.below) /\ Get(t.top, "k") = "enter"
      BY <1>10, <2>2, EvaluateLeaves DEF Calling
    <2>5. ASSUME ~Calling(t) PROVE ~YieldsExit(w)
      <3>1. EvaluateWaits(t.below) BY <2>3, <2>5 DEF Calling
      <3>2. PICK x : WaitsForLoop(b, x)
        <4>1. ASSUME NEW z, b = <<z>> PROVE FALSE
          <5>1. t.below = s.below BY <4>1, LeavesOne DEF Top1
          <5> QED BY <1>10, <2>5, <5>1 DEF Calling
        <4> QED BY <2>2, <4>1 DEF Evaluates, Hands, Gives, Becomes, Notifying
      <3>3. Get(s.top, "k") = "enter" /\ ~Exited(s.view)
        <4>1. \A z : b # <<z>> BY <3>2 DEF WaitsForLoop
        <4> QED BY <2>2, <4>1 DEF Evaluates, Hands, Gives, Becomes, Notifying
      <3>4. w.k__5f_yielded = Undefined BY <1>3, <2>2, <3>3 DEF Evaluates
      <3> QED BY <3>4, FunctionsAreNoExits DEF YieldsExit
    <2> QED BY <1>0, <1>2, <1>3, <2>5 DEF Emptied
  <1> QED BY <1>6, <1>7, <1>8, <1>9, <1>10 DEF Orderly

LEMMA OnTop == \A st, x : IsList(st) =>
  /\ IsList(st \o <<x>>) /\ st \o <<x>> # <<>> /\ Last(st \o <<x>>) = x /\ Front(st \o <<x>>) = st
  <1> SUFFICES ASSUME NEW st, NEW x, IsList(st)
               PROVE IsList(st \o <<x>>) /\ st \o <<x>> # <<>> /\ Last(st \o <<x>>) = x /\ Front(st \o <<x>>) = st
    OBVIOUS
  <1> DEFINE S == {st[i] : i \in DOMAIN st} \cup {x}
  <1>1. st \in Seq(S) /\ <<x>> \in Seq(S) BY DEF IsList
  <1> HIDE DEF S
  <1>2. st \o <<x>> \in Seq(S) BY <1>1
  <1>3. Len(st \o <<x>>) = Len(st) + 1 /\ (st \o <<x>>)[Len(st) + 1] = x /\ Len(st) \in Nat BY <1>1
  <1>4. Front(st \o <<x>>) = st BY <1>1, <1>3 DEF Front
  <1> QED BY <1>2, <1>3, <1>4, ListOf DEF Last

LEMMA AccountKept ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Orderly(s), Emptied(s), Step(s, t, e), Proper(t), ProperCall(t)
  PROVE  Sound(t) /\ Orderly(t) /\ Emptied(t)
  <1>1. Sound(t) BY StepSound
  <1>2. CASE Finished(s.top) BY <1>1, <1>2, OrderlyDone, EmptiedDone
  <1>3. CASE ~Finished(s.top)
    <2>1. PICK b, w : Does(s.top, s.view, b, w, e) /\ t = Leaves(s, b, w) BY <1>3 DEF Step, Finished
    <2>2. Orderly(t) BY <1>3, <2>1, OrderlyDoes
    <2> QED BY <1>1, <1>3, <2>1, <2>2, EmptiedDoes
  <1> QED BY <1>2, <1>3
LEMMA NobodyBelow == \A y : Get(y.top, "k") = "wait" => y # Nobody
  BY NoFields DEF Nobody, Get
====
