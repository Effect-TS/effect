import { Clock, Effect, Layer } from "effect"
import { Redis } from "effect/persistence"

// Runs before each script body. The last ARGV is the caller's
// Clock.currentTimeMillis. Expiry deadlines live beside each key, because a
// real PEXPIRE would still run on Redis's own clock.
const prelude = `
local testNow = tonumber(ARGV[#ARGV])
local function testTime()
  return { string.format("%.0f", math.floor(testNow / 1000)), string.format("%.0f", (testNow % 1000) * 1000) }
end
local function testExpire(key, ttl)
  if redis.call("EXISTS", key) == 1 then
    redis.call("SET", key .. ":testExpireAt", string.format("%.0f", testNow + tonumber(ttl)))
  end
end
for _, key in ipairs(KEYS) do
  local expireAt = tonumber(redis.call("GET", key .. ":testExpireAt"))
  if expireAt and expireAt <= testNow then
    redis.call("DEL", key, key .. ":testExpireAt")
  end
end
`

// Redis command names are case-insensitive, so the guard is too.
const unsupported = /["'](?:TIME|P?EXPIRE(?:AT)?|P?TTL|PERSIST)["']/i

const onClock = (script: Redis.Script<any>): Redis.Script<any> => {
  const lua = prelude + script.lua
    .replaceAll(`redis.call("TIME")`, "testTime()")
    .replaceAll(`redis.call("PEXPIRE", `, "testExpire(")
  // Fail loudly rather than silently fall back to Redis's clock.
  if (unsupported.test(lua)) {
    throw new Error(`RedisTestClock cannot move this script onto the Clock:\n${script.lua}`)
  }
  return Redis.script(
    (...params: ReadonlyArray<any>) => [...script.params(...params.slice(0, -1)), params[params.length - 1]],
    { lua, numberOfKeys: (...params: ReadonlyArray<any>) => script.numberOfKeys(...params.slice(0, -1)) }
  )
}

/**
 * Runs Redis scripts on the fiber's `Clock` instead of Redis `TIME`, so a
 * `TestClock` drives a store backed by a real Redis server.
 *
 * Scripts may read the time with `redis.call("TIME")` and set expiries with
 * `redis.call("PEXPIRE", key, ttl)`. A key whose expiry has passed on the
 * `Clock` is deleted before a script that names it in `KEYS` runs. Commands
 * sent outside scripts still see Redis's own clock.
 */
export const layer: Layer.Layer<Redis.Redis, never, Redis.Redis> = Layer.effect(
  Redis.Redis,
  Effect.gen(function*() {
    const redis = yield* Redis.Redis
    const scripts = new WeakMap<Redis.Script<any>, Redis.Script<any>>()
    return Redis.Redis.of({
      ...redis,
      eval: (script) => {
        let clocked = scripts.get(script)
        if (clocked === undefined) {
          clocked = onClock(script)
          scripts.set(script, clocked)
        }
        const run = redis.eval(clocked)
        return (...params) => Effect.flatMap(Clock.currentTimeMillis, (now) => run(...params, now))
      }
    })
  })
)
