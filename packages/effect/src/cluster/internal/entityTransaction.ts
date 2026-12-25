import * as Context from "../../Context.ts"

/** @internal */
export const CurrentTransaction = Context.Reference<{ rollback: boolean } | undefined>(
  "effect/cluster/internal/CurrentTransaction",
  { defaultValue: () => undefined }
)

/** Roll back the handler's writes while retaining its RPC reply. @internal */
export const rollback = CurrentTransaction.useSync((transaction) => {
  if (transaction) transaction.rollback = true
})
