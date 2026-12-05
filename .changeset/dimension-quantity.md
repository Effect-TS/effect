---
"effect": patch
---

Add the unstable `Dimension` and `Quantity` modules for exact decimal quantities with units (powers of ten and exact rational factors such as miles, hours, or km/h) and compile-time dimension checks, the unstable `QuantityPoint` module for points on affine scales such as temperatures, the unstable `QuantitySI` module (the SI vocabulary, temperature scales, and `Duration` conversions), the unstable `QuantityCompiler` module, which compiles the writers of `Quantity` encoders, and `Schema.Dimension`, `Schema.DimensionFromString`, `Schema.Quantity`, `Schema.QuantityFromString`, `Schema.QuantityFromAmount`, and checks on quantities (`isGreaterThanQuantity`, `isBetweenQuantity`, `isPositiveQuantity`, and others). The modules are checked against the public quantity-spec conformance suite (its `quantity-ts` profile, vendored and pinned by release and hash), and `QuantitySI`'s vocabulary is generated from its SI vocabulary.
