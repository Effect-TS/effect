/**
 * Requires option `K` when its type isn't `Default`, what the runtime uses
 * when it's absent. An option that may be absent then can't type the
 * definition with a Schema it doesn't get. Public declarations
 * reference it, so it must survive `stripInternal`.
 */
export type Given<K extends string, A, Default> = [A] extends [Default]
  ? [Default] extends [A] ? {} : { readonly [_ in K]: A }
  : { readonly [_ in K]: A }

declare const UninferredSymbol: unique symbol

/**
 * Sentinel default for an uninferred option parameter. Every non-nullish value
 * without the private symbol is assignable to it (via `valueOf`), while its
 * unique symbol key prevents callers from constructing a matching type
 * explicitly. Public declarations reference it, so it must survive
 * `stripInternal`.
 */
export type Uninferred = {
  readonly [UninferredSymbol]?: never
  readonly valueOf?: unknown
}

/**
 * Resolves `Item` for `InfiniteService`'s `key` callback. When `staleTime` is
 * omitted in an inferred call (`Inferred` inferred from `page.ast`, `Item`
 * still `unknown`, and `StaleTime` still `Uninferred` without extending
 * `Expected`), relaxes the parameter to `any` so TypeScript reports the missing
 * `staleTime` instead of a spurious TS2322 on `key`. Public declarations
 * reference it, so it must survive `stripInternal`.
 */
export type KeyItem<Inferred, Item, StaleTime, Expected> =
  (0 extends (1 & Inferred) ? false : unknown extends Inferred ? true : false) extends true ? NoInfer<Item>
    : (0 extends (1 & Item) ? false : unknown extends Item ? true : false) extends false ? NoInfer<Item>
    : 0 extends (1 & StaleTime) ? NoInfer<Item>
    : [StaleTime] extends [Expected] ? NoInfer<Item>
    : [keyof StaleTime] extends [typeof UninferredSymbol | "valueOf"]
      ? [typeof UninferredSymbol] extends [keyof StaleTime] ? any : NoInfer<Item>
    : NoInfer<Item>
