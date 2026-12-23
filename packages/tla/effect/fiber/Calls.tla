---- MODULE Calls ----
\* Who waits for whom while a call of evaluate runs, and when the fiber gets its exit.
EXTENDS Steps

Nobody == [top |-> Undefined, below |-> Undefined]
\* The call of evaluate(x), by code outside.
Starts(s, x) ==
  /\ s.top = [k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<x>>]
  /\ s.below = Nobody /\ {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN s.view
\* The call is over: the fiber exited, or it stopped until something resumes it.
CallOver(s) == Finished(s.top) /\ s.below = Nobody

\* Where a function is. evaluate is at the bottom and waits for the run loop, which waits
\* for what evaluates an effect or takes an outcome. That may call others and wait.
EvaluateWaits(y) == Get(y.top, "k") = "wait" /\ Get(y.top, "of") = EvaluateName /\ y.below = Nobody
Bottom == {EvaluateName, LoopName}
Under(y) ==
  \E n \in Nat : \E ch :
    /\ ch[0] = y /\ LoopWaits(ch[n]) /\ EvaluateWaits(ch[n].below)
    /\ \A i \in 0..(n - 1) : /\ Get(ch[i].top, "k") = "wait" /\ Get(ch[i].top, "of") \notin Bottom
                             /\ ch[i + 1] = ch[i].below
Placed(s) ==
  \/ s.below = Nobody /\ (Finished(s.top) \/ Owner(s.top) = EvaluateName)
  \/ EvaluateWaits(s.below) /\ (Finished(s.top) \/ Owner(s.top) = LoopName)
  \/ Under(s.below) /\ (Finished(s.top) \/ Owner(s.top) \notin Bottom)
\* No effect and no frame has the fiber's own evaluate or runLoop as its function.
Proper(s) == Get(s.top, "k") = "enter" /\ Under(s.below) => Owner(s.top) \notin Bottom

LEMMA UnderLoop == \A y : LoopWaits(y) /\ EvaluateWaits(y.below) => Under(y)
  <1> SUFFICES ASSUME NEW y, LoopWaits(y), EvaluateWaits(y.below) PROVE Under(y) OBVIOUS
  <1> DEFINE ch == [i \in Nat |-> y]
  <1>1. 0 \in Nat /\ ch[0] = y OBVIOUS
  <1>2. \A i \in 0..(0 - 1) : /\ Get(ch[i].top, "k") = "wait" /\ Get(ch[i].top, "of") \notin Bottom
                              /\ ch[i + 1] = ch[i].below OBVIOUS
  <1> QED BY <1>1, <1>2 DEF Under
LEMMA UnderOne == \A y : Under(y) =>
  \/ LoopWaits(y) /\ EvaluateWaits(y.below)
  \/ Get(y.top, "k") = "wait" /\ Get(y.top, "of") \notin Bottom /\ Under(y.below)
  <1> SUFFICES ASSUME NEW y, Under(y)
               PROVE \/ LoopWaits(y) /\ EvaluateWaits(y.below)
                     \/ Get(y.top, "k") = "wait" /\ Get(y.top, "of") \notin Bottom /\ Under(y.below)
    OBVIOUS
  <1>1. PICK n \in Nat : \E ch :
          /\ ch[0] = y /\ LoopWaits(ch[n]) /\ EvaluateWaits(ch[n].below)
          /\ \A i \in 0..(n - 1) : /\ Get(ch[i].top, "k") = "wait" /\ Get(ch[i].top, "of") \notin Bottom
                                   /\ ch[i + 1] = ch[i].below
    BY DEF Under
  <1>2. PICK ch :
          /\ ch[0] = y /\ LoopWaits(ch[n]) /\ EvaluateWaits(ch[n].below)
          /\ \A i \in 0..(n - 1) : /\ Get(ch[i].top, "k") = "wait" /\ Get(ch[i].top, "of") \notin Bottom
                                   /\ ch[i + 1] = ch[i].below
    BY <1>1
  <1>3. CASE n = 0 BY <1>2, <1>3
  <1>4. CASE n # 0
    <2> DEFINE d == [i \in 0..(n - 1) |-> ch[i + 1]]
    <2>1. n - 1 \in Nat /\ 0 \in 0..(n - 1) BY <1>4
    <2>2. Get(y.top, "k") = "wait" /\ Get(y.top, "of") \notin Bottom /\ ch[1] = y.below BY <1>2, <2>1
    <2>3. d[0] = y.below /\ d[n - 1] = ch[n] BY <2>1, <2>2
    <2>4. ASSUME NEW i \in 0..((n - 1) - 1)
          PROVE Get(d[i].top, "k") = "wait" /\ Get(d[i].top, "of") \notin Bottom /\ d[i + 1] = d[i].below
      <3>1. i \in 0..(n - 1) /\ i + 1 \in 0..(n - 1) BY <2>4
      <3>2. d[i] = ch[i + 1] /\ d[i + 1] = ch[(i + 1) + 1] BY <3>1
      <3> QED BY <1>2, <3>1, <3>2
    <2> HIDE DEF d
    <2>5. Under(y.below) BY <1>2, <2>1, <2>3, <2>4 DEF Under
    <2> QED BY <2>2, <2>5
  <1> QED BY <1>3, <1>4
LEMMA UnderMore == \A y, z : Under(y) /\ z.below = y /\ Get(z.top, "k") = "wait" /\ Get(z.top, "of") \notin Bottom => Under(z)
  <1> SUFFICES ASSUME NEW y, NEW z, Under(y), z.below = y, Get(z.top, "k") = "wait", Get(z.top, "of") \notin Bottom
               PROVE Under(z)
    OBVIOUS
  <1>1. PICK n \in Nat : \E ch :
          /\ ch[0] = y /\ LoopWaits(ch[n]) /\ EvaluateWaits(ch[n].below)
          /\ \A i \in 0..(n - 1) : /\ Get(ch[i].top, "k") = "wait" /\ Get(ch[i].top, "of") \notin Bottom
                                   /\ ch[i + 1] = ch[i].below
    BY DEF Under
  <1>2. PICK ch :
          /\ ch[0] = y /\ LoopWaits(ch[n]) /\ EvaluateWaits(ch[n].below)
          /\ \A i \in 0..(n - 1) : /\ Get(ch[i].top, "k") = "wait" /\ Get(ch[i].top, "of") \notin Bottom
                                   /\ ch[i + 1] = ch[i].below
    BY <1>1
  <1> DEFINE d == [i \in 0..(n + 1) |-> IF i = 0 THEN z ELSE ch[i - 1]]
  <1>3. n + 1 \in Nat /\ d[0] = z /\ d[n + 1] = ch[n] OBVIOUS
  <1>4. ASSUME NEW i \in 0..((n + 1) - 1)
        PROVE Get(d[i].top, "k") = "wait" /\ Get(d[i].top, "of") \notin Bottom /\ d[i + 1] = d[i].below
    <2>1. CASE i = 0
      <3>1. d[i] = z /\ d[i + 1] = ch[0] BY <2>1
      <3> QED BY <1>2, <3>1
    <2>2. CASE i # 0
      <3>1. i - 1 \in 0..(n - 1) /\ (i - 1) + 1 = i BY <2>2, <1>4
      <3>2. d[i] = ch[i - 1] /\ d[i + 1] = ch[i] BY <2>2, <1>4
      <3> QED BY <1>2, <3>1, <3>2
    <2> QED BY <2>1, <2>2
  <1> HIDE DEF d
  <1> QED BY <1>2, <1>3, <1>4 DEF Under

\* Every function keeps to Every, under its own name.
LEMMA EachKeepsTo == \A a, v, b, w, e : Does(a, v, b, w, e) => Every(Owner(a), a, v, b, w, e)
  <1>1. \A a, v, b, w, e : Outside(a, v, b, w, e) => Every(Owner(a), a, v, b, w, e)
    BY DEF Outside, Every, Gives, KeepsYielded, Sets
  <1> QED BY <1>1 DEF Does
\* What a step leaves on top, by what Every says.
LEMMA Tops == \A s, t, a, v, b, w, e : Every(Owner(a), a, v, b, w, e) /\ t = Leaves(s, b, w) =>
  /\ t.view = w
  /\ \/ Finished(t.top) /\ t.below = s.below
     \/ Get(t.top, "k") = "enter" /\ t.below = s.below
     \/ Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(a) /\ t.below = s.below
     \/ /\ Get(t.top, "k") = "enter" /\ t.below.below = s.below
        /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(a)
  <1> SUFFICES ASSUME NEW s, NEW t, NEW a, NEW v, NEW b, NEW w, NEW e, Every(Owner(a), a, v, b, w, e), t = Leaves(s, b, w)
               PROVE /\ t.view = w
                     /\ \/ Finished(t.top) /\ t.below = s.below
                        \/ Get(t.top, "k") = "enter" /\ t.below = s.below
                        \/ Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(a) /\ t.below = s.below
                        \/ /\ Get(t.top, "k") = "enter" /\ t.below.below = s.below
                           /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(a)
    OBVIOUS
  <1>1. CASE \E o : Gives(b, o)
    <2>1. PICK o : b = <<[k |-> "done", out |-> o]>> BY <1>1 DEF Gives
    <2> QED BY <2>1, LeavesOne DEF Top1, Get, Finished
  <1>2. CASE \E f, self, args : Becomes(b, f, self, args)
    <2>1. PICK f, self, args : b = <<[k |-> "enter", fn |-> f, self |-> self, args |-> args]>> BY <1>2 DEF Becomes
    <2> QED BY <2>1, LeavesOne DEF Top1, Get, Finished
  <1>3. CASE Len(b) = 1 /\ Get(b[1], "k") = "head" /\ Get(b[1], "of") = Owner(a)
    BY <1>3 DEF Leaves, Running, Owner
  <1>4. CASE Len(b) = 2 /\ Get(b[1], "k") = "wait" /\ Get(b[1], "of") = Owner(a) /\ Get(b[2], "k") = "enter"
    BY <1>4 DEF Leaves, Running
  <1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Every
LEMMA DoneReturns == \A s, t, e : Step(s, t, e) /\ Finished(s.top) =>
  /\ e = <<>> /\ t.view = s.view /\ t.below = s.below.below /\ Get(s.below.top, "k") = "wait"
  /\ Get(t.top, "k") = "resume" /\ Owner(t.top) = Get(s.below.top, "of") /\ Get(t.top, "out") = Get(s.top, "out")
  <1> SUFFICES ASSUME NEW s, NEW t, NEW e, Step(s, t, e), Finished(s.top)
               PROVE /\ e = <<>> /\ t.view = s.view /\ t.below = s.below.below /\ Get(s.below.top, "k") = "wait"
                     /\ Get(t.top, "k") = "resume" /\ Owner(t.top) = Get(s.below.top, "of") /\ Get(t.top, "out") = Get(s.top, "out")
    OBVIOUS
  <1>1. e = <<>> /\ t = Returned(s) /\ Get(s.below.top, "k") = "wait" BY DoneDoesNothing DEF Step
  <1> QED BY <1>1 DEF Returned, Running, Get, Owner, Finished
\* No step of evaluate leaves anything but itself or the run loop on top.
LEMMA EvaluateLeaves == \A a, v, b, w, e, s, t : Evaluates(a, v, b, w, e) /\ t = Leaves(s, b, w) /\ s.below = Nobody =>
  \/ t.below = Nobody /\ (Finished(t.top) \/ Owner(t.top) = EvaluateName)
  \/ EvaluateWaits(t.below) /\ Owner(t.top) = LoopName /\ Get(t.top, "k") = "enter"
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, NEW s, NEW t, Evaluates(a, v, b, w, e), t = Leaves(s, b, w), s.below = Nobody
               PROVE \/ t.below = Nobody /\ (Finished(t.top) \/ Owner(t.top) = EvaluateName)
                     \/ EvaluateWaits(t.below) /\ Owner(t.top) = LoopName /\ Get(t.top, "k") = "enter"
    OBVIOUS
  <1>1. CASE \E o : Gives(b, o)
    <2>1. PICK o : b = <<[k |-> "done", out |-> o]>> BY <1>1 DEF Gives
    <2> QED BY <2>1, LeavesOne DEF Top1, Get, Finished
  <1>2. CASE \E x : Becomes(b, Fn(EvaluateName), Fiber, <<x>>)
    <2>1. PICK x : b = <<[k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<x>>]>> BY <1>2 DEF Becomes
    <2> QED BY <2>1, LeavesOne, NameOf DEF Top1, Get, Owner
  <1>3. CASE \E os, i, exit : Notifying(b, os, i, exit)
    <2>1. PICK z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = EvaluateName BY <1>3 DEF Notifying, Get
    <2> QED BY <2>1, LeavesOne DEF Top1, Owner
  <1>4. CASE \E x : WaitsForLoop(b, x)
    <2>1. PICK x : WaitsForLoop(b, x) BY <1>4
    <2>2. t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <2>1, LeavesTwo DEF WaitsForLoop
    <2>3. Get(b[1], "k") = "wait" /\ Get(b[1], "of") = EvaluateName BY <2>1 DEF WaitsForLoop, Get
    <2>4. Get(b[2], "k") = "enter" /\ Owner(b[2]) = LoopName BY <2>1, NameOf DEF WaitsForLoop, Get, Owner
    <2> QED BY <2>2, <2>3, <2>4 DEF EvaluateWaits
  <1> QED BY <1>1, <1>2, <1>3, <1>4 DEF Evaluates, Hands

LEMMA LoopLeaves == \A a, v, b, w, e, s, t : RunLoop(a, v, b, w, e) /\ t = Leaves(s, b, w) =>
  \/ Finished(t.top) /\ t.below = s.below /\ \E x : Get(t.top, "out") = [ret |-> x] /\ x # Undefined
  \/ Get(t.top, "k") = "head" /\ Owner(t.top) = LoopName /\ t.below = s.below
  \/ Get(t.top, "k") = "enter" /\ LoopWaits(t.below) /\ t.below.below = s.below
  <1> SUFFICES ASSUME NEW a, NEW v, NEW b, NEW w, NEW e, NEW s, NEW t, RunLoop(a, v, b, w, e), t = Leaves(s, b, w)
               PROVE \/ Finished(t.top) /\ t.below = s.below /\ \E x : Get(t.top, "out") = [ret |-> x] /\ x # Undefined
                     \/ Get(t.top, "k") = "head" /\ Owner(t.top) = LoopName /\ t.below = s.below
                     \/ Get(t.top, "k") = "enter" /\ LoopWaits(t.below) /\ t.below.below = s.below
    OBVIOUS
  <1>1. CASE \E x : Stops(b, x) /\ x # Undefined
    <2>1. PICK x : b = <<[k |-> "done", out |-> [ret |-> x]]>> /\ x # Undefined BY <1>1 DEF Stops
    <2> QED BY <2>1, LeavesOne DEF Top1, Get, Finished
  <1>2. CASE \E y, r, cur, was : Loops(b, y, r, cur, was)
    <2>1. PICK z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "of") = LoopName BY <1>2 DEF Loops, Get
    <2> QED BY <2>1, LeavesOne DEF Top1, Owner
  <1>3. CASE Calls(a, v, b, w, e) /\ Waits(a, b[1])
    <2>1. t.top = b[2] /\ t.below.top = b[1] /\ t.below.below = s.below BY <1>3, LeavesTwo DEF Calls
    <2>2. Get(b[1], "k") = "wait" /\ Get(b[1], "of") = LoopName BY <1>3 DEF Waits, Get
    <2>3. Get(b[2], "k") = "enter" BY <1>3 DEF Calls, Get
    <2> QED BY <2>1, <2>2, <2>3 DEF LoopWaits
  <1>4. \A x : Die(x) # Undefined
    <2>1. \A c : EvaluateKey \in DOMAIN FailCause(c) BY FailCauseIsEffect DEF Get
    <2>2. \A x : \E c : Die(x) = FailCause(c) BY DEF Die
    <2> QED BY <2>1, <2>2, NoFields
  <1>5. Yield # Undefined BY FiberYieldNoFields
  <1>6. CASE Get(a, "k") = "enter" BY <1>2, <1>6 DEF RunLoop, Enter
  <1>7. CASE Get(a, "k") = "head"
    <2>1. CASE Runs(b, "enter") BY <1>3, <1>7, <2>1 DEF RunLoop
    <2>2. CASE Runs(b, "head") BY <1>2, <1>7, <2>2 DEF RunLoop, Breaks
    <2>3. CASE Runs(b, "done") BY <1>1, <1>4, <1>5, <1>7, <2>3 DEF RunLoop, Rejects, Yields
    <2> QED BY <2>1, <2>2, <2>3 DEF RunLoop
  <1>8. CASE Get(a, "k") = "resume"
    <2>1. CASE Runs(b, "head") BY <1>2, <1>8, <2>1 DEF RunLoop, Continues, Resumes, Next
    <2>2. CASE Runs(b, "done") BY <1>1, <1>4, <1>5, <1>8, <2>2 DEF RunLoop, Unyielded, Exits, Suspends
    <2> QED BY <1>8, <2>1, <2>2 DEF RunLoop
  <1> QED BY <1>6, <1>7, <1>8 DEF RunLoop

\* What holds all along: functions are where they belong, the fiber has no exit as long
\* as it runs, and evaluate calls observers only once it has one, with that exit.
Exit(s) == s.view.k__5f_exit
Runs1(s) == Under(s.below) \/ EvaluateWaits(s.below)
Sound(s) ==
  /\ Placed(s) /\ {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN s.view
  /\ Runs1(s) => Exit(s) = Undefined
  /\ s.below = Nobody /\ Get(s.top, "k") = "resume" => Exit(s) = Undefined
  /\ (EvaluateWaits(s.below) /\ Finished(s.top)) \/ (s.below = Nobody /\ Get(s.top, "k") = "resume") =>
       \E x : Get(s.top, "out") = [ret |-> x] /\ x # Undefined
  /\ s.below = Nobody /\ Get(s.top, "k") = "head" => Exit(s) # Undefined /\ Exit(s) = Get(s.top, "saved")[2]

LEMMA NobodyWaits == \A y : EvaluateWaits(y) \/ Under(y) => Get(y.top, "k") = "wait"
  BY UnderOne DEF EvaluateWaits, LoopWaits
LEMMA NobodyIsNot == ~EvaluateWaits(Nobody) /\ ~Under(Nobody)
  <1>1. Get(Nobody.top, "k") # "wait" BY NoFields DEF Nobody, Get
  <1> QED BY <1>1, NobodyWaits
LEMMA NotBoth == \A y : EvaluateWaits(y) => ~Under(y)
  BY UnderOne DEF EvaluateWaits, LoopWaits, Bottom, LoopName, EvaluateName
LEMMA KindOf == \A x : Finished(x) => Get(x, "k") = "done"
  BY DEF Finished, Get

LEMMA SoundDone ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Step(s, t, e), Finished(s.top)
  PROVE  Sound(t) /\ e = <<>> /\ t.view = s.view
  <1>1. /\ e = <<>> /\ t.view = s.view /\ t.below = s.below.below /\ Get(s.below.top, "k") = "wait"
        /\ Get(t.top, "k") = "resume" /\ Owner(t.top) = Get(s.below.top, "of") /\ Get(t.top, "out") = Get(s.top, "out")
    BY DoneReturns
  <1>2. ~Finished(t.top) BY <1>1, KindOf
  <1>3. s.below # Nobody BY <1>1, NoFields DEF Nobody, Get
  <1>4. CASE EvaluateWaits(s.below)
    <2>1. t.below = Nobody /\ Owner(t.top) = EvaluateName BY <1>1, <1>4 DEF EvaluateWaits
    <2>2. Exit(s) = Undefined /\ \E x : Get(s.top, "out") = [ret |-> x] /\ x # Undefined BY <1>4 DEF Sound, Runs1
    <2> QED BY <1>1, <1>2, <2>1, <2>2, NobodyIsNot DEF Sound, Placed, Runs1, Exit
  <1>5. CASE Under(s.below)
    <2>1. Exit(s) = Undefined BY <1>5 DEF Sound, Runs1
    <2>2. CASE LoopWaits(s.below) /\ EvaluateWaits(s.below.below)
      <3>1. EvaluateWaits(t.below) /\ Owner(t.top) = LoopName BY <1>1, <2>2 DEF LoopWaits
      <3>2. t.below # Nobody BY <3>1, NobodyIsNot
      <3> QED BY <1>1, <1>2, <2>1, <3>1, <3>2 DEF Sound, Placed, Runs1, Exit
    <2>3. CASE Get(s.below.top, "of") \notin Bottom /\ Under(s.below.below)
      <3>1. Under(t.below) /\ Owner(t.top) \notin Bottom BY <1>1, <2>3
      <3>2. t.below # Nobody /\ ~EvaluateWaits(t.below) BY <3>1, NobodyIsNot, NotBoth
      <3> QED BY <1>1, <1>2, <2>1, <3>1, <3>2 DEF Sound, Placed, Runs1, Exit
    <2> QED BY <1>5, <2>2, <2>3, UnderOne
  <1> QED BY <1>1, <1>3, <1>4, <1>5 DEF Sound, Placed

LEMMA SoundEvaluate ==
  ASSUME NEW s, NEW t, NEW e, NEW b, NEW w, Sound(s), s.below = Nobody, Evaluates(s.top, s.view, b, w, e), DOMAIN w = DOMAIN s.view,
         t = Leaves(s, b, w)
  PROVE  Sound(t) /\ (Exit(s) # Undefined => Exit(t) = Exit(s))
  <1> DEFINE a == s.top
             v == s.view
  <1>0. {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN v BY DEF Sound
  <1>1. Placed(t) /\ (Runs1(t) => Get(t.top, "k") = "enter")
    BY EvaluateLeaves, NobodyIsNot DEF Placed, Runs1
  <1>2. t.view = w
    <2>1. CASE \E o : Gives(b, o) BY <2>1, LeavesOne DEF Gives, Top1
    <2>2. CASE \E x : Becomes(b, Fn(EvaluateName), Fiber, <<x>>) BY <2>2, LeavesOne DEF Becomes, Top1
    <2>3. CASE \E os, i, exit : Notifying(b, os, i, exit) BY <2>3, LeavesOne DEF Notifying, Top1
    <2>4. CASE \E x : WaitsForLoop(b, x) BY <2>4, LeavesTwo DEF WaitsForLoop
    <2> QED BY <2>1, <2>2, <2>3, <2>4 DEF Evaluates, Hands
  \* It leaves the exit as it was, and it is not calling observers.
  <1>3. ASSUME Exit(t) = Exit(s), Runs1(t) => Exit(t) = Undefined, t.below = Nobody => Finished(t.top) \/ Get(t.top, "k") = "enter"
        PROVE Sound(t)
    <2>1. Finished(t.top) => Get(t.top, "k") = "done" BY KindOf
    <2>2. EvaluateWaits(t.below) => ~Finished(t.top) BY <1>1, <2>1 DEF Runs1
    <2>3. t.below = Nobody => Get(t.top, "k") # "resume" /\ Get(t.top, "k") # "head" BY <1>3, <2>1
    <2> QED BY <1>0, <1>1, <1>2, <1>3, <2>2, <2>3 DEF Sound
  <1>4. ASSUME NEW o, Gives(b, o) PROVE t.below = Nobody /\ Finished(t.top)
    BY <1>4, LeavesOne DEF Gives, Top1, Finished
  <1>5. ASSUME NEW os, NEW i, NEW exit, Notifying(b, os, i, exit)
        PROVE t.below = Nobody /\ Get(t.top, "k") = "head" /\ Get(t.top, "saved")[2] = exit
    <2>1. PICK z : b = <<z>> /\ Get(z, "k") = "head" /\ Get(z, "saved")[2] = exit BY <1>5 DEF Notifying, Get
    <2> QED BY <2>1, LeavesOne DEF Top1
  <1>6. CASE Get(a, "k") = "enter" /\ Exited(v)
    <2>1. w = v /\ Hands(b, Undefined) BY <1>6 DEF Evaluates
    <2>2. t.below = Nobody /\ Finished(t.top) BY <1>4, <2>1 DEF Hands
    <2> QED BY <1>2, <1>3, <2>1, <2>2, NobodyIsNot DEF Exit, Runs1
  <1>7. CASE Get(a, "k") = "enter" /\ ~Exited(v)
    <2>1. w.k__5f_exit = Undefined BY <1>0, <1>7 DEF Evaluates
    <2>2. Exit(s) = Undefined /\ Exit(t) = Undefined BY <1>2, <1>7, <2>1 DEF Exit, Exited
    <2>3. (\E o : Gives(b, o)) \/ (\E x : WaitsForLoop(b, x)) BY <1>7 DEF Evaluates
    <2>4. ASSUME NEW x, WaitsForLoop(b, x) PROVE t.below # Nobody
      <3>1. t.below.top = b[1] /\ Get(b[1], "k") = "wait" BY <2>4, LeavesTwo DEF WaitsForLoop, Get
      <3> QED BY <3>1, NoFields DEF Nobody, Get
    <2> QED BY <1>3, <1>4, <2>2, <2>3, <2>4
  <1>8. CASE Get(a, "k") = "resume"
    <2>1. Exit(s) = Undefined BY <1>8 DEF Sound
    <2>2. PICK x : Get(a, "out") = [ret |-> x] /\ x # Undefined BY <1>8 DEF Sound
    <2>3. CASE x = Yield
      <3>1. w = v /\ Hands(b, Undefined) BY <1>8, <2>2, <2>3 DEF Evaluates
      <3>2. t.below = Nobody /\ Finished(t.top) BY <1>4, <3>1 DEF Hands
      <3> QED BY <1>2, <1>3, <2>1, <3>1, <3>2 DEF Exit
    <2>4. CASE x # Yield
      <3>1. ~Has(Get(a, "out"), "thrown") /\ Get(a, "out") # [ret |-> Yield] /\ Get(Get(a, "out"), "ret") = x
        BY <2>2, <2>4 DEF Has, Get
      <3>2. CASE \E y : w = [v EXCEPT !.interruptible = FALSE] /\ Becomes(b, Fn(EvaluateName), Fiber, <<y>>)
        <4>1. PICK y : b = <<[k |-> "enter", fn |-> Fn(EvaluateName), self |-> Fiber, args |-> <<y>>]>> BY <3>2 DEF Becomes
        <4>2. Get(t.top, "k") = "enter" BY <4>1, LeavesOne DEF Top1, Get
        <4>3. Exit(t) = Undefined BY <1>0, <1>2, <2>1, <3>2 DEF Exit
        <4> QED BY <1>3, <2>1, <4>2, <4>3
      <3>3. CASE /\ TakesExit(v, w, x)
                 /\ \/ v.k__5f_observers = Undefined /\ Hands(b, Undefined)
                    \/ v.k__5f_observers # Undefined /\ Notifying(b, v.k__5f_observers, 0, x)
        <4>1. Exit(t) = x /\ {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN w BY <1>0, <1>2, <3>3 DEF Exit, TakesExit
        <4>2. CASE Hands(b, Undefined)
          <5>1. t.below = Nobody /\ Finished(t.top) BY <1>4, <4>2 DEF Hands
          <5>2. Get(t.top, "k") = "done" BY <5>1, KindOf
          <5> QED BY <1>1, <1>2, <2>1, <4>1, <5>1, <5>2, NobodyIsNot DEF Sound, Runs1
        <4>3. CASE Notifying(b, v.k__5f_observers, 0, x)
          <5>1. t.below = Nobody /\ Get(t.top, "k") = "head" /\ Get(t.top, "saved")[2] = x BY <1>5, <4>3
          <5> QED BY <1>1, <1>2, <2>1, <2>2, <4>1, <5>1, NobodyIsNot DEF Sound, Runs1
        <4> QED BY <3>3, <4>2, <4>3
      <3> QED BY <1>8, <3>1, <3>2, <3>3 DEF Evaluates
    <2> QED BY <2>3, <2>4
  <1>9. CASE Get(a, "k") = "head"
    <2>1. Exit(s) # Undefined /\ Exit(s) = Get(a, "saved")[2] BY <1>9 DEF Sound
    <2>2. Exit(t) = Exit(s) /\ {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN w BY <1>0, <1>2, <1>9 DEF Exit, Evaluates
    <2>3. (\E o : Gives(b, o)) \/ (\E os, i : Notifying(b, os, i, Get(a, "saved")[2])) BY <1>9 DEF Evaluates, Hands
    <2>4. CASE \E o : Gives(b, o)
      <3>1. t.below = Nobody /\ Finished(t.top) BY <1>4, <2>4
      <3> QED BY <1>3, <2>2, <3>1, NobodyIsNot DEF Runs1
    <2>5. CASE \E os, i : Notifying(b, os, i, Get(a, "saved")[2])
      <3>1. t.below = Nobody /\ Get(t.top, "k") = "head" /\ Get(t.top, "saved")[2] = Exit(s) BY <1>5, <2>1, <2>5
      <3> QED BY <1>1, <1>2, <2>1, <2>2, <3>1, NobodyIsNot DEF Sound, Runs1
    <2> QED BY <2>3, <2>4, <2>5
  <1> QED BY <1>6, <1>7, <1>8, <1>9 DEF Evaluates

LEMMA SoundInside ==
  ASSUME NEW s, NEW t, NEW e, NEW b, NEW w, Sound(s), Runs1(s), ~Finished(s.top), Does(s.top, s.view, b, w, e), t = Leaves(s, b, w),
         Proper(t)
  PROVE  Sound(t) /\ Exit(t) = Undefined
  <1>1. Every(Owner(s.top), s.top, s.view, b, w, e) BY EachKeepsTo
  <1>2. s.below # Nobody BY NobodyIsNot DEF Runs1
  <1>3. Owner(s.top) # EvaluateName BY <1>2, NotBoth DEF Sound, Placed, Runs1, Bottom, LoopName, EvaluateName
  <1>4. t.view = w BY <1>1, Tops
  <1>5. Exit(t) = Undefined /\ {"k__5f_exit", "k__5f_observers"} \subseteq DOMAIN t.view
    BY <1>1, <1>3, <1>4 DEF Every, KeepsExit, Sets, Sound, Exit, EvaluateName
  <1>6. CASE EvaluateWaits(s.below)
    <2>1. Owner(s.top) = LoopName BY <1>2, <1>6, NotBoth DEF Sound, Placed
    <2>2. RunLoop(s.top, s.view, b, w, e) BY <2>1, Does_effect_FiberImpl_runLoop DEF LoopName
    <2>3. CASE Finished(t.top) /\ t.below = s.below /\ \E x : Get(t.top, "out") = [ret |-> x] /\ x # Undefined
      BY <1>2, <1>5, <1>6, <2>3 DEF Sound, Placed
    <2>4. CASE Get(t.top, "k") = "head" /\ Owner(t.top) = LoopName /\ t.below = s.below
      <3>1. ~Finished(t.top) BY <2>4, KindOf
      <3> QED BY <1>2, <1>5, <1>6, <2>4, <3>1 DEF Sound, Placed
    <2>5. CASE Get(t.top, "k") = "enter" /\ LoopWaits(t.below) /\ t.below.below = s.below
      <3>1. Under(t.below) BY <1>6, <2>5, UnderLoop
      <3>2. Owner(t.top) \notin Bottom /\ t.below # Nobody /\ ~EvaluateWaits(t.below)
        BY <2>5, <3>1, NobodyIsNot, NotBoth DEF Proper
      <3> QED BY <1>5, <3>1, <3>2 DEF Sound, Placed
    <2> QED BY <2>2, <2>3, <2>4, <2>5, LoopLeaves
  <1>7. CASE Under(s.below)
    <2>1. Owner(s.top) \notin Bottom BY <1>2, <1>7, NotBoth DEF Sound, Placed
    <2>2. ASSUME Under(t.below), Finished(t.top) \/ Owner(t.top) \notin Bottom PROVE Sound(t)
      <3>1. t.below # Nobody /\ ~EvaluateWaits(t.below) BY <2>2, NobodyIsNot, NotBoth
      <3> QED BY <1>5, <2>2, <3>1 DEF Sound, Placed
    <2>3. CASE Finished(t.top) /\ t.below = s.below BY <1>5, <1>7, <2>2, <2>3
    <2>4. CASE Get(t.top, "k") = "enter" /\ t.below = s.below BY <1>5, <1>7, <2>2, <2>4 DEF Proper
    <2>5. CASE Get(t.top, "k") = "head" /\ Owner(t.top) = Owner(s.top) /\ t.below = s.below BY <1>5, <1>7, <2>1, <2>2, <2>5
    <2>6. CASE /\ Get(t.top, "k") = "enter" /\ t.below.below = s.below
               /\ Get(t.below.top, "k") = "wait" /\ Get(t.below.top, "of") = Owner(s.top)
      <3>1. Under(t.below) BY <1>7, <2>1, <2>6, UnderMore
      <3> QED BY <1>5, <2>2, <2>6, <3>1 DEF Proper
    <2> QED BY <1>1, <2>3, <2>4, <2>5, <2>6, Tops
  <1> QED BY <1>6, <1>7 DEF Runs1

\* Each step keeps this, and once the fiber has an exit it keeps that.
LEMMA StepSound ==
  ASSUME NEW s, NEW t, NEW e, Sound(s), Step(s, t, e), Proper(t)
  PROVE  Sound(t) /\ (Exit(s) # Undefined => Exit(t) = Exit(s))
  <1>1. CASE Finished(s.top) BY <1>1, SoundDone DEF Exit
  <1>2. CASE ~Finished(s.top)
    <2>2. CASE s.below = Nobody
      <3>1. Owner(s.top) = EvaluateName BY <1>2, <2>2, NobodyIsNot DEF Sound, Placed
      <3>2. Get(s.below.top, "k") # "wait" BY <2>2, NoFields DEF Nobody, Get
      <3>3. PICK b1, w1 : Does(s.top, s.view, b1, w1, e) /\ t = Leaves(s, b1, w1) BY <3>2 DEF Step
      <3>4. Evaluates(s.top, s.view, b1, w1, e) BY <3>1, <3>3, Does_effect_FiberImpl_evaluate DEF EvaluateName
      <3>5. DOMAIN w1 = DOMAIN s.view BY <3>3, EachKeepsTo DEF Every
      <3> QED BY <2>2, <3>3, <3>4, <3>5, SoundEvaluate
    <2>3. CASE Runs1(s)
      <3>1. Exit(s) = Undefined BY <2>3 DEF Sound
      <3>2. CASE \E b1, w1 : Does(s.top, s.view, b1, w1, e) /\ t = Leaves(s, b1, w1)
        <4>1. PICK b1, w1 : Does(s.top, s.view, b1, w1, e) /\ t = Leaves(s, b1, w1) BY <3>2
        <4> QED BY <1>2, <2>3, <3>1, <4>1, SoundInside
      <3> QED BY <1>2, <3>2 DEF Step, Finished
    <2> QED BY <1>2, <2>2, <2>3 DEF Sound, Placed, Runs1
  <1> QED BY <1>1, <1>2

LEMMA StartSound == \A s, x : Starts(s, x) => Sound(s)
  <1> SUFFICES ASSUME NEW s, NEW x, Starts(s, x) PROVE Sound(s) OBVIOUS
  <1>1. Get(s.top, "k") = "enter" /\ Owner(s.top) = EvaluateName /\ s.below = Nobody BY NameOf DEF Starts, Get, Owner
  <1>2. ~Runs1(s) BY <1>1, NobodyIsNot DEF Runs1
  <1> QED BY <1>1, <1>2, NobodyIsNot DEF Sound, Placed, Starts, Runs1
LEMMA NotOver == \A s : LoopWaits(s.below) \/ Get(s.below.top, "k") = "wait" => ~CallOver(s)
  <1>1. Get(Nobody.top, "k") # "wait" BY NoFields DEF Nobody, Get
  <1> QED BY <1>1 DEF CallOver, LoopWaits
====
