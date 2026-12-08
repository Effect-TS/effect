// Drives a keyed list through seeded random inserts, removals from the middle,
// reorders and real clicks, and checks after every step that each click
// dispatched the clicked row's own message and that the page matches the
// Model. A failing seed is shrunk to a short action list.
//
//   node check-keyed-list.mjs                      seeds 1 to 8, 100 steps each
//   node check-keyed-list.mjs --seeds 500 --steps 300
//   node check-keyed-list.mjs --seed 42            replay one seed
import { run } from "./run.mts"

const option = (name, fallback) => {
  const at = process.argv.indexOf("--" + name)
  return at >= 0 ? Number(process.argv[at + 1]) : fallback
}
const only = option("seed", undefined)
const first = option("from", 1)
const count = option("seeds", 8)
const steps = option("steps", 100)
const seeds = only !== undefined
  ? [only]
  : Array.from({ length: count }, (_, index) => first + index)

// mulberry32
const random = (seed) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// What the page should show, from the actions applied so far.
const makeState = () => ({ items: [], clicks: new Map(), log: [] })

const has = (state, id) => state.items.some((item) => item.id === id)

// Whether `action` can run now. A shrunk trace skips the ones that can't.
const applicable = (state, action) =>
  action.op === "set" ||
  (has(state, action.id) &&
    (action.target !== "extra" ||
      state.items.find((item) => item.id === action.id).extra))

const forget = (state) => {
  for (const id of state.clicks.keys()) {
    if (!has(state, id)) state.clicks.delete(id)
  }
}

const apply = (state, action) => {
  if (action.op === "set") {
    state.items = action.items
    forget(state)
    return
  }
  const { id, target } = action
  if (target === "row" || target === "bare") {
    const clicks = state.clicks.get(id) ?? { row: 0, bare: 0 }
    clicks[target]++
    state.clicks.set(id, clicks)
    state.log.push({ kind: target, id, via: id, clicks: clicks[target] })
    return
  }
  state.log.push({ kind: target, id, via: "", clicks: 0 })
  if (target === "remove") {
    state.items = state.items.filter((item) => item.id !== id)
    forget(state)
  }
}

const expected = (state) => {
  const clicks = (id, list) => state.clicks.get(id)?.[list] ?? 0
  return {
    rows: state.items.map(({ extra, id }) => ({
      id,
      text: `Row ${id} `,
      buttons: extra
        ? ["extra", "plain", "remove"]
        : ["plain", "remove"],
      item: { prop: id, model: id, clicks: clicks(id, "row") }
    })),
    bare: state.items.map(({ id }) => ({
      prop: id,
      model: id,
      clicks: clicks(id, "bare")
    })),
    log: state.log
  }
}

const shown = (page) =>
  page.evaluate(() => {
    const item = (span) =>
      span === null ? null : {
        prop: span.dataset.prop,
        model: span.dataset.model,
        clicks: Number(span.dataset.clicks)
      }
    return {
      rows: [...document.querySelectorAll(".rows > li")].map((li) => ({
        id: li.dataset.id,
        text: li.firstChild?.textContent,
        buttons: [...li.querySelectorAll(":scope > button")].map((button) => button.className),
        item: item(li.querySelector(".item"))
      })),
      bare: [...document.querySelectorAll(".bare > .item")].map(item),
      log: globalThis.check.model().log.map(({ clicks, id, kind, via }) => ({ kind, id, via, clicks }))
    }
  })

const selector = ({ id, target }) =>
  target === "bare"
    ? `.bare > .item[data-prop="${id}"] .child`
    : target === "row"
    ? `.rows > li[data-id="${id}"] .child`
    : `.rows > li[data-id="${id}"] > .${target}`

// The parts that differ, and the log from its first difference.
const difference = (want, got) => {
  const out = {}
  for (const part of ["rows", "bare"]) {
    if (JSON.stringify(want[part]) !== JSON.stringify(got[part])) {
      out[part] = { expected: want[part], shown: got[part] }
    }
  }
  const at = want.log.findIndex((entry, index) => JSON.stringify(entry) !== JSON.stringify(got.log[index]))
  if (at >= 0 || got.log.length > want.log.length) {
    const from = at >= 0 ? at : want.log.length
    out.log = { from, expected: want.log.slice(from), shown: got.log.slice(from) }
  }
  return out
}

// Waits for the page to match, since a click's message arrives as a task.
const settle = async (page, state) => {
  const want = expected(state)
  let got
  for (let tries = 0; tries < 60; tries++) {
    got = await shown(page)
    if (JSON.stringify(got) === JSON.stringify(want)) return undefined
    await page.waitForTimeout(10)
  }
  return difference(want, got)
}

const perform = async (page, action) => {
  if (action.op === "set") {
    await page.evaluate((items) => globalThis.check.set(items), action.items)
  } else {
    await page.locator(selector(action)).click({ timeout: 2000 })
  }
}

const reload = async (page) => {
  await page.goto("http://check.test/")
  await page.waitForSelector("body[data-ready]", { state: "attached" })
}

/**
 * Runs `next` until it returns undefined or the page stops matching. Returns
 * the actions it ran, and the failure if there was one.
 */
const drive = async (page, next) => {
  await reload(page)
  const state = makeState()
  const actions = []
  for (let action = next(state); action !== undefined; action = next(state)) {
    actions.push(action)
    try {
      await perform(page, action)
    } catch (error) {
      return { actions, failure: String(error).split("\n")[0] }
    }
    apply(state, action)
    const failure = await settle(page, state).catch((error) => String(error).split("\n")[0])
    if (failure !== undefined) return { actions, failure }
  }
  return { actions }
}

const replay = (page, actions) => {
  let at = 0
  return drive(page, (state) => {
    while (at < actions.length && !applicable(state, actions[at])) at++
    return actions[at++]
  })
}

// ddmin over the actions, keeping any subset that still fails.
const shrink = async (page, actions) => {
  let current = actions
  let parts = 2
  while (current.length > 1) {
    const size = Math.ceil(current.length / parts)
    let reduced = false
    for (let start = 0; start < current.length; start += size) {
      const candidate = [...current.slice(0, start), ...current.slice(start + size)]
      const result = await replay(page, candidate)
      if (result.failure !== undefined) {
        current = result.actions
        parts = Math.max(parts - 1, 2)
        reduced = true
        break
      }
    }
    if (!reduced) {
      if (size === 1) break
      parts = Math.min(parts * 2, current.length)
    }
  }
  return current
}

const generate = (seed) => {
  const r = random(seed)
  const int = (low, high) => low + Math.floor(r() * (high - low + 1))
  const pick = (xs) => xs[int(0, xs.length - 1)]
  // Mostly from the middle, as in the spike.
  const middle = (length) => length > 2 ? int(1, length - 2) : int(0, length - 1)
  let nextId = 1
  // Removed ids come back sometimes, so a key returns after its row was gone.
  const removed = []
  const newId = (items) => {
    const back = removed.filter((id) => !items.some((item) => item.id === id))
    return back.length > 0 && r() < 0.3 ? pick(back) : String(nextId++)
  }
  const removing = (items, index) => {
    removed.push(items[index].id)
    return items.filter((_, at) => at !== index)
  }
  const edits = {
    insert: (items) => {
      const out = [...items]
      for (let n = int(1, 3); n > 0 && out.length < 12; n--) {
        out.splice(int(0, out.length), 0, { id: newId(out), extra: r() < 0.5 })
      }
      return out
    },
    remove: (items) => {
      let out = items
      for (let n = int(1, 2); n > 0 && out.length > 1; n--) {
        out = removing(out, middle(out.length))
      }
      return out
    },
    move: (items) => {
      const out = [...items]
      const [moved] = out.splice(int(0, out.length - 1), 1)
      out.splice(int(0, out.length), 0, moved)
      return out
    },
    swap: (items) => {
      const out = [...items]
      const a = int(0, out.length - 1)
      const b = int(0, out.length - 1)
      ;[out[a], out[b]] = [out[b], out[a]]
      return out
    },
    reverse: (items) => [...items].reverse(),
    shuffle: (items) => {
      const out = [...items]
      for (let index = out.length - 1; index > 0; index--) {
        const other = int(0, index)
        ;[out[index], out[other]] = [out[other], out[index]]
      }
      return out
    },
    toggle: (items) => {
      const at = int(0, items.length - 1)
      return items.map((item, index) => index === at ? { ...item, extra: !item.extra } : item)
    }
  }
  const weighted = [
    ["click", 45],
    ["removeClick", 10],
    ["insert", 12],
    ["remove", 9],
    ["move", 7],
    ["swap", 3],
    ["reverse", 2],
    ["shuffle", 3],
    ["toggle", 5],
    ["batch", 8]
  ]
  const total = weighted.reduce((sum, [, weight]) => sum + weight, 0)
  const choose = () => {
    let roll = r() * total
    for (const [op, weight] of weighted) {
      if ((roll -= weight) < 0) return op
    }
    return "click"
  }

  let made = 0
  return (state) => {
    if (made++ === 0) return { op: "set", items: edits.insert(edits.insert(edits.insert([]))) }
    if (made > steps) return undefined
    const items = state.items
    let op = choose()
    if (items.length < 2 && op !== "click") op = "insert"
    if (items.length === 0) op = "insert"
    if (items.length >= 12 && op === "insert") op = "remove"
    switch (op) {
      case "click": {
        const item = pick(items)
        const targets = ["plain", "row", "bare", ...(item.extra ? ["extra"] : [])]
        return { op: "click", id: item.id, target: pick(targets) }
      }
      case "removeClick": {
        const id = items[middle(items.length)].id
        removed.push(id)
        return { op: "click", id, target: "remove" }
      }
      case "batch": {
        let out = items
        for (let n = int(2, 4); n > 0; n--) {
          const edit = pick(["insert", "remove", "move", "swap", "shuffle", "toggle"])
          if (out.length > 1 || edit === "insert") out = edits[edit](out)
        }
        return { op: "set", items: out }
      }
      default:
        return { op: "set", items: edits[op](items) }
    }
  }
}

// The sync spike's sequence: rows removed from the middle by their own
// buttons, then the first row removed, then the one left clicked.
const spike = [
  {
    op: "set",
    items: ["a", "b", "c", "d", "e"].map((id) => ({ id, extra: true }))
  },
  { op: "click", id: "c", target: "remove" },
  { op: "click", id: "b", target: "remove" },
  { op: "click", id: "d", target: "extra" },
  { op: "click", id: "a", target: "remove" },
  { op: "click", id: "d", target: "remove" },
  { op: "click", id: "e", target: "extra" },
  { op: "click", id: "e", target: "plain" },
  { op: "click", id: "e", target: "row" },
  { op: "click", id: "e", target: "bare" },
  { op: "click", id: "e", target: "remove" }
]

const format = (actions) =>
  actions.map((action) =>
    action.op === "set"
      ? "set [" + action.items.map((item) => item.id + (item.extra ? "+" : "")).join(" ") + "]"
      : `click ${action.target} on ${action.id}`
  ).join("\n  ")

const markup = `<style>
  body { margin: 0; font: 13px system-ui; }
  main { display: flex; gap: 24px; padding: 8px; }
  ul { margin: 0; padding: 0; list-style: none; }
  li, .item { display: flex; gap: 4px; align-items: center; height: 26px; }
  .bare { display: flex; flex-direction: column; }
</style>
<div id="root"></div>`

await run("keyed-list", markup, async (page, expect) => {
  const fromSpike = await replay(page, spike)
  expect(
    fromSpike.failure === undefined,
    "the spike's sequence dispatches each clicked row's own message",
    { actions: format(fromSpike.actions), failure: fromSpike.failure }
  )

  let total = 0
  for (const seed of seeds) {
    const result = await drive(page, generate(seed))
    total += result.actions.length
    if (result.failure === undefined) continue
    const smallest = await shrink(page, result.actions)
    const reduced = await replay(page, smallest)
    expect(
      false,
      `seed ${seed} fails at step ${result.actions.length}; replay with --seed ${seed} --steps ${steps}`,
      {
        failure: result.failure,
        shrunk: "\n  " + format(smallest),
        shrunkFailure: reduced.failure
      }
    )
    return
  }
  console.log(`check-keyed-list: ${seeds.length} seeds, ${total} actions`)
})
