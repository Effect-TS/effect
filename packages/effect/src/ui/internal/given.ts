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
 * Sentinel default for deferred inference parameters. Any function without the
 * private symbol is assignable to it, while its unique symbol key prevents
 * callers from naming a matching type explicitly. Public declarations
 * reference it, so it must survive `stripInternal`.
 */
export type Uninferred = { readonly [UninferredSymbol]?: never }

/**
 * Requires `Required` unless inference is still in Pass 1 (`Inferred` inferred
 * from a non-context-sensitive property while `Deferred` is still `Uninferred`).
 * Public declarations reference it, so it must survive `stripInternal`.
 */
export type RequireAfter<Inferred, Deferred, Required> =
  (0 extends (1 & Inferred) ? false : unknown extends Inferred ? true : false) extends true ? Required
    : 0 extends (1 & Deferred) ? Required
    : [keyof Deferred] extends [typeof UninferredSymbol]
      ? [typeof UninferredSymbol] extends [keyof Deferred] ? {} : Required
    : Required
