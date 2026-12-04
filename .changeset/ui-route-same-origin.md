---
"effect": patch
---

Prevent open redirects and base-path traversal in `effect/ui` routing by collapsing empty path segments, rejecting encoded leading slashes and dot segments in route matching, stripping empty and dot segments when printing paths, and guarding canonical URLs against off-origin or dot-segment paths.
