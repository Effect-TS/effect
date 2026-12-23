---- MODULE Modules ----
\* Primitives of modules built on the runtime.
EXTENDS Start

\* What Queue uses to take: f is called, once, and what it returns runs. When that is
\* an exit it runs at once, as part of the same turn of the run loop.
TakesSeveral(a, v, b, w, e) ==
  \E f, out :
    /\ f = EffectOf(Get(a, "self")) /\ e = <<Call(f, <<>>, out)>> /\ w = v
    /\ \/ Gives(b, out)
       \/ \E x : out = [ret |-> x] /\ Has(x, ExitKey) /\ Becomes(b, Get(x, EvaluateKey), x, <<Fiber>>)
\* Queue.take: if the queue has a message, or is over, that is the outcome, at once.
\* Otherwise it waits until the queue may have one, and takes again.
TakesOne(a, v, b, w, e) ==
  /\ Quiet(v, w, e)
  /\ \/ \E waits, queue : Get(a, "self") = takeOne(queue) /\ Hands(b, andThen(waits, takeOne(queue)))
     \/ \E exit1 : exit1 # Undefined /\ Becomes(b, Get(exit1, EvaluateKey), exit1, <<Fiber>>)

\* The pull of a DatagramSocket reader, given to withFiber. If datagrams are there it
\* takes them, once, and succeeds with them. If the socket failed, that is next.
\* Otherwise the fiber is parked with the socket and stops here, and what takes it out
\* again, unpark, waits on the stack.
PullName == "effect/socket/DatagramSocket#makePull.fn1"
Has1(reader) == Get(Get(reader, "buffer"), "length") >= 1
Pulls(a, v, b, w, e) ==
  /\ Get(a, "k") = "enter" \/ Get(a, "k") = "resume"
  /\ Get(a, "k") = "enter" =>
       \E reader :
         /\ Get(a, "fn") = Closure(PullName, <<reader>>)
         /\ \/ /\ Has1(reader) /\ w = v
               /\ \/ \E x : e = <<Call(Get(reader, "take"), <<>>, [ret |-> x])>> /\ AsksFor(b, x, PullName)
                  \/ \E err : e = <<Call(Get(reader, "take"), <<>>, [thrown |-> err])>> /\ Gives(b, [thrown |-> err])
            \/ /\ ~Has1(reader) /\ Get(reader, "failure") # Undefined
               /\ Hands(b, Get(reader, "failure")) /\ Quiet(v, w, e)
            \/ /\ ~Has1(reader) /\ Get(reader, "failure") = Undefined
               /\ \/ /\ \E x : e = <<Call(Get(reader, "park"), <<Fiber>>, [ret |-> x])>>
                     /\ Hands(b, Yield)
                     /\ w = [v EXCEPT !.stack = v.stack \o <<Get(reader, "unpark")>>,
                                      !.k__5f_yielded = Fn("effect/Function#constUndefined")]
                  \/ \E err : /\ e = <<Call(Get(reader, "park"), <<Fiber>>, [thrown |-> err])>>
                              /\ Gives(b, [thrown |-> err]) /\ w = v
  /\ Get(a, "k") = "resume" => e = <<>> /\ Answered(a, v, b, w, ContAKey, succeed(Kept(a)))
\* unpark(reader), when an outcome reaches it, an interrupt included: the socket forgets
\* the fiber, and the outcome goes on.
Unparks(a, v, b, w, e) ==
  /\ w = v
  /\ \E out : /\ e = <<Call(Get(EffectOf(Get(a, "self")), "removeWaiter"), <<Fiber>>, out)>>
             /\ \/ \E x : out = [ret |-> x] /\ Hands(b, Undefined)
                \/ \E err : out = [thrown |-> err] /\ Gives(b, out)

\* A request of HttpEffect.toHandled. onExit(x, FinishRequest(frame), TRUE) runs x, and
\* afterwards the context is what it was and the request's scope is closed.
FinishRequest(frame) == Closure("effect/http/HttpEffect#toHandled.finishAfter.fn1", <<Fiber, frame>>)
\* It starts: an uninterruptible region starts and the request gets a context of its
\* own. The handler runs with a frame of the request below it, or, with middleware or
\* tracing, inside the effect they make, which finishes the request.
RegionOf(v) == IF v.interruptible = TRUE THEN v.stack \o <<restores(TRUE)>> ELSE v.stack
StartsRequest(a, v, b, w, e) ==
  \/ \E err : Gives(b, [thrown |-> err]) /\ Sets(v, w, "stack", RegionOf(v))
  \/ /\ Sets(v, w, "interruptible", FALSE)
     /\ \/ \E c1, c2, handler, c3, c4, frame :
             /\ Get(a, "fn") = Closure("effect/http/HttpEffect#toHandled.fn12", <<c1, c2, Undefined, handler, c3, c4>>)
             /\ Hands(b, handler) /\ e = <<>> /\ Sets(v, w, "stack", RegionOf(v) \o <<frame>>)
        \/ \E f, frame, x : /\ e = <<Call(f, <<frame>>, [ret |-> x])>>
                            /\ Hands(b, onExit(x, FinishRequest(frame), TRUE)) /\ Sets(v, w, "stack", RegionOf(v))
\* The handler succeeded with a response, and the frame is given it. The response is
\* sent. When that is done at once, the context is put back and the scope closed, and
\* sending was the outcome; otherwise the rest of sending runs first.
SendsResponse(a, v, b, w, e) ==
  \/ \E err : Gives(b, [thrown |-> err]) /\ Sets(v, w, "stack", v.stack)
  \/ \E send, sent : /\ e = <<Call(send, <<Get(a, "self"), Given(a)>>, [ret |-> sent])>> /\ w = v
                    /\ Hands(b, onExit(sent, FinishRequest(Get(a, "self")), TRUE))
  \/ \E send, sent, closed :
       /\ e = <<Call(send, <<Get(a, "self"), Given(a)>>, [ret |-> sent]),
               Call(Get(Get(a, "self"), "finish"), <<sent>>, [ret |-> closed])>>
       /\ Get(sent, TagKey) = "Success" /\ Sets(v, w, "stack", v.stack)
       /\ \/ closed = Undefined /\ Hands(b, sent)
          \/ /\ closed # Undefined
             /\ Hands(b, flatMap(closed, Closure("effect/http/HttpEffect#toHandled.RequestFrame.[contA].fn1", <<sent>>)))
\* It failed with a cause: the effect that answers for it runs, and then the request is
\* finished.
HandlesRequestCause(a, v, b, w, e) ==
  /\ w = v
  /\ \E handle, out :
       /\ e = <<Call(handle, <<Get(a, "self"), Given(a)>>, out)>>
       /\ \/ \E x : out = [ret |-> x] /\ Hands(b, onExit(x, FinishRequest(Get(a, "self")), TRUE))
          \/ \E err : out = [thrown |-> err] /\ Gives(b, out)
====
