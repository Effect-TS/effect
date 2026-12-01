# Adding numbers

`add` adds two numbers:

```ts test name="adds"
import { strict as assert } from "node:assert"
import { add } from "./math.ts"

assert.equal(add(1, 2), 3)
```

Examples that are not marked do not run:

```ts
throw new Error("not an example")
```

A wrong example fails:

```ts test name="is wrong"
import { strict as assert } from "node:assert"
import { add } from "./math.ts"

assert.equal(add(1, 1), 3)
```
