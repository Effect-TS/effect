---
"effect": patch
---

Fix `SqlRunnerStorage` failing to acquire shard locks on SQL Server, which stopped runners from processing any messages.
