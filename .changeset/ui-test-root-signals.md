---
"effect": patch
---

A `TestHost` root has its own `setOnline` and `setVisible`, so a test with several roots can take one offline or hide it while the others keep going. A root is online while both it and the host are.
