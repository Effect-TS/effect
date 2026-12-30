---
"effect": patch
---

`Migrator` now fails with a `"BadState"` `MigrationError` before running anything when a loaded migration was never applied but its id is lower than the latest applied id, when an applied id is loaded under a different name, or when the history records one id under several names, instead of silently skipping it; applied migrations missing from the loader and gaps in numbering are still accepted.

Databases whose schema already diverged under the old behavior will now fail at startup after upgrading. To recover:

- If a migration file was renamed after it was applied, update the `name` column of its row in the migrations table to the new name, and delete any duplicate rows for that id.
- If an out-of-order migration has not been applied on any database yet, renumber it above the latest applied id.
- If an out-of-order migration was already applied on some databases, keep its id and name; on each database where it was skipped, run its changes manually and insert its row with the original id and name.
