---
"effect": patch
---

`Calendar`, `RangeCalendar`, and `DatePicker` now take an `unavailable` prop instead of a `day({ unavailable })` flag, so the unfocused grid tab stop skips unavailable days unless the day is `value` or every shown day is unavailable. Migrate by passing the unavailable dates for the rendered range in `props.unavailable` and removing `unavailable` from `month.day(...)`.
