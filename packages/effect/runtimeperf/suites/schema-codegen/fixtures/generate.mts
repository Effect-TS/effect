import { compile } from "effect/schema/SchemaAOTCompiler"
import { writeFileSync } from "node:fs"
import { targets } from "./cases.ts"

writeFileSync(process.argv[2], compile(targets))
