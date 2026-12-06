---
"effect": patch
---

Reduce type instantiation overhead in `HttpRouter.serve`, `HttpRouter.toHttpEffect`, `HttpRouter.toWebHandler`, and `HttpRouter.Request` helpers by removing unnecessary `infer` contexts and collapsing multi-pass distributive conditional filtering over large service unions, and prevent contextual return types on `HttpRouter.serve` from reverse-inferring `HR` and dropping request-level requirements.
