---
"effect": patch
---

Server rendering ignores `Command.interrupt`, and `Command.skipOnServer` marks a Command the server drops without reporting `ServerCommandIssued`. The browser still runs a marked Command.
