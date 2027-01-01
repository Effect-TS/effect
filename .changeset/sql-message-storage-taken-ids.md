---
"effect": patch
---

Fix `SqlMessageStorage` reporting success for keyed messages it did not store on SQLite, or cut to fit the column on MySQL; both saves now fail, on MySQL unless strict SQL mode is turned off.
