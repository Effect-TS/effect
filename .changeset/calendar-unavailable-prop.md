---
"effect": patch
---

Move `Calendar` day availability from `day({ unavailable })` to an `unavailable` prop on `Calendar`, `RangeCalendar`, and `DatePicker`, and skip unavailable days when choosing the unfocused grid tab stop unless the day is the selected `value` or every shown day is unavailable.
