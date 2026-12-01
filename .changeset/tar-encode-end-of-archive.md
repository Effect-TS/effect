---
"effect": minor
---

Add `Tar.encode({ omitEndOfArchive: true })` to omit the end-of-archive marker from intermediate fragments of a concatenated archive. Use `Tar.encode()` for the final fragment to write the marker.
