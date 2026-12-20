// In Node, an import from "node:fs" also loads fs/promises, readline and the fs streams.
export const fileSystem = process.getBuiltinModule("node:fs");
