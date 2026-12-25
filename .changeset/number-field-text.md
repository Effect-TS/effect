---
"effect": patch
---

Fix `NumberField` and `OTPField` changing or dropping what a user enters, and report text `NumberField` can't read:

- Steps have no float noise.
- The digits of every script are read, and a slash is the decimal separator in Persian.
- A pasted number is read whole or refused, and the refused text is reported.
- A scrub steps by the distance of the drag, and Escape takes it back.
