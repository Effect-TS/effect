---
"effect": patch
---

Fix `Prompt.Date` skipping a month when the day does not exist in the target month: Up on Jan 31 now gives Feb 29 instead of Mar 2, Down on Mar 31 gives Feb 28 instead of Mar 3, and Up on the year of Feb 29 gives Feb 28. Typing a month keeps its last day the same way.
