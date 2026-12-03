---
"effect": patch
---

Place positioned popups on whole device pixels: `left` and `top` are rounded to the device pixel ratio, as Floating UI's `roundByDPR` does, so a popup next to an anchor at a fractional offset no longer draws its text and borders blurred.
