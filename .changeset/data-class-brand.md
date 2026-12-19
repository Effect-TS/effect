---
"effect": minor
---

`Data.Class` and `Data.TaggedClass` accept an optional brand, by analogy with `Schema.Class` and `Schema.TaggedClass`, so classes with the same fields stay distinct at compile time. The constructor is unchanged, and the brand is not stored at runtime.

```ts
import { Brand, Data } from "effect"

class User extends Data.Class<{ readonly id: string }, Brand.Brand<"User">> {}
class Admin extends Data.Class<{ readonly id: string }, Brand.Brand<"Admin">> {}

const acceptUser = (user: User) => user.id

acceptUser(new User({ id: "1" }))
// @ts-expect-error
acceptUser(new Admin({ id: "1" }))
```

`Data.TaggedClass` takes the brand as its second type argument, after the fields:

```ts
class User extends Data.TaggedClass("Person")<{
  readonly name: string
}, Brand.Brand<"User">> {}
```
