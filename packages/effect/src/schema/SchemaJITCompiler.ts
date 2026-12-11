/**
 * Installs runtime-generated schema decoders without changing SchemaParser's
 * public interface. Operations are compiled lazily. Import the separate
 * `SchemaJITCompiler/enable` module to enable compilation globally.
 *
 * @stability unstable
 * @since 4.0.0
 */
import { type DecoderOperation, generate, objectMakeGuard, shouldCompileParser } from "../internal/schema/codegen.ts"
import * as Registry from "../internal/schema/compilerRegistry.ts"
import type * as SchemaAST from "../SchemaAST.ts"
import type { CompiledDecoder } from "./SchemaCompiler.ts"
import { runtime } from "./SchemaCompiler/runtime.ts"

let checked: FunctionConstructor | undefined
let supported = false

/**
 * @internal
 */
export const compiler: Registry.CompileSource = (ast, resolve) => {
  if (!shouldCompileParser(ast)) return undefined
  if (checked !== globalThis.Function) {
    checked = globalThis.Function
    try {
      checked("return true")
      supported = true
    } catch {
      supported = false
    }
  }
  if (!supported) return undefined
  let decodeFailed = false
  // Struct constructors share the generated decoder: compile each source once.
  let instantiated: Map<string, any> | undefined
  const instantiate = (source: string): any => {
    const cached = instantiated?.get(source)
    if (cached !== undefined) return cached
    const operation = globalThis.Function("ast", "R", "resolve", source)(ast, runtime, resolve)
    if (ast._tag === "Objects" && operation !== undefined) (instantiated ??= new Map()).set(source, operation)
    return operation
  }
  const operation = (key: DecoderOperation) => {
    const isConstruction = key === "make" || key === "makeEffect"
    if (isConstruction || !decodeFailed) {
      try {
        const source = generate(ast, key)
        if (source === undefined) return undefined
        if (key === "make" && source.startsWith(objectMakeGuard) && ast._tag === "Objects") {
          if (ast.propertySignatures.some((p) => resolve(p.type).compiled !== undefined)) return undefined
          return instantiate(source.slice(objectMakeGuard.length))
        }
        return instantiate(source)
      } catch {
        // Only code generation and initialization are inside this catch.
        if (!isConstruction) decodeFailed = true
      }
    }
    return key === "decodeEffect"
      ? runtime.decode(ast, resolve)
      : key === "makeEffect"
      ? runtime.make(ast, resolve)
      : undefined
  }
  return {
    get is() {
      return operation("is")
    },
    get decode() {
      return operation("decode")
    },
    get make() {
      return operation("make")
    },
    get decodeEffect() {
      return operation("decodeEffect")
    },
    get makeEffect() {
      return operation("makeEffect")
    }
  } satisfies CompiledDecoder
}

/**
 * Enables lazy JIT compilation for an AST and its parsing dependencies.
 *
 * **Details**
 *
 * Uses the same registry as `SchemaCompiler.set`. Compilation failures, including
 * environments that block `new Function`, retain interpreted parsing. Errors
 * thrown while parsing are not retried. No checks, transformations or defaults
 * execute during installation.
 *
 * **Gotchas**
 *
 * Enable before first use to optimize every consumer. Functions that already
 * captured an entry keep it. Enable type-side and flipped ASTs separately when
 * they differ from the supplied AST.
 *
 * @stability unstable
 * @category compilation
 * @since 4.0.0
 */
export function enable(ast: SchemaAST.AST): void {
  Registry.enable(ast, compiler)
}
