// Drives a keyed list through random inserts, removals from the middle,
// reorders and real clicks, and checks after every step that each click
// dispatched the clicked row's own message and that the page matches the
// Model. fast-check shrinks a failing run to a short list of actions.
//
//   node check-keyed-list.mjs                      16 runs of up to 100 steps
//   node check-keyed-list.mjs --runs 500 --steps 300
//   node check-keyed-list.mjs --seed 42 --path 3:1 --steps 100
//                                                  replay a failure, with its steps
import * as fc from "fast-check"
import { run } from "./run.mts"

const option = (name, fallback) => {
  const at = process.argv.indexOf("--" + name)
  return at >= 0 ? process.argv[at + 1] : fallback
}
const numRuns = Number(option("runs", 16))
const maxSteps = Number(option("steps", 100))
const seed = option("seed")
const path = option("path")

// What the page should show, from the actions applied so far.
const makeState = () => ({ items: [], clicks: new Map(), log: [] })

const apply = (state, action) => {
  const { id, target } = action
  if (action.op === "set") {
    state.items = action.items
  } else if (target === "row" || target === "bare") {
    const clicks = state.clicks.get(id) ?? { row: 0, bare: 0 }
    state.clicks.set(id, clicks)
    state.log.push({ kind: target, id, via: id, clicks: ++clicks[target] })
  } else {
    state.log.push({ kind: target, id, via: "", clicks: 0 })
    if (target === "remove") state.items = state.items.filter((item) => item.id !== id)
  }
  // An id that comes back gets a new row, which starts from no clicks.
  for (const id of state.clicks.keys()) {
    if (!state.items.some((item) => item.id === id)) state.clicks.delete(id)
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

// Waits for the page to match, since a click's message arrives as a task.
// Returns the parts that still differ when it never does.
const settle = async (page, state) => {
  const want = expected(state)
  let got
  for (let tries = 0; tries < 60; tries++) {
    got = await shown(page)
    if (JSON.stringify(got) === JSON.stringify(want)) return undefined
    await page.waitForTimeout(10)
  }
  return Object.fromEntries(
    Object.keys(want)
      .filter((part) => JSON.stringify(want[part]) !== JSON.stringify(got[part]))
      .map((part) => [part, { expected: want[part], shown: got[part] }])
  )
}

const format = (action) =>
  action.op === "set"
    ? "set [" + action.items.map((item) => item.id + (item.extra ? "+" : "")).join(" ") + "]"
    : `click ${action.target} on ${action.id}`

/**
 * Plays the actions on a fresh page. Returns the actions up to the first one
 * the page didn't match, and what differed.
 */
const drive = async (page, actions) => {
  await page.goto("http://check.test/")
  await page.waitForSelector("body[data-ready]", { state: "attached" })
  const state = makeState()
  for (const [index, action] of actions.entries()) {
    let failure
    try {
      await (action.op === "set"
        ? page.evaluate((items) => globalThis.check.set(items), action.items)
        : page.locator(selector(action)).click({ timeout: 2000 }))
      apply(state, action)
      failure = await settle(page, state)
    } catch (error) {
      failure = String(error).split("\n")[0]
    }
    if (failure !== undefined) {
      return { actions: actions.slice(0, index + 1).map(format), failure }
    }
  }
  return undefined
}

const maxRows = 12
// Twice the rows there can be, so an id often returns after its row was removed.
const ids = Array.from({ length: maxRows * 2 }, (_, index) => String(index + 1))

// An index into whatever the list holds when the step runs.
const index = fc.nat(999)
// Mostly from the middle, as in the spike.
const middle = (items, at) => items.length > 2 ? 1 + at % (items.length - 2) : at % items.length

const edits = {
  insert: (items, { at, extra, id }) => {
    const free = ids.filter((id) => !items.some((item) => item.id === id))
    return items.length < maxRows
      ? items.toSpliced(at % (items.length + 1), 0, { id: free[id % free.length], extra })
      : items
  },
  remove: (items, { at }) => items.toSpliced(middle(items, at), 1),
  move: (items, { from, to }) =>
    items.toSpliced(from % items.length, 1).toSpliced(to % items.length, 0, items[from % items.length]),
  swap: (items, { a, b }) =>
    items.with(a % items.length, items[b % items.length]).with(b % items.length, items[a % items.length]),
  reverse: (items) => items.toReversed(),
  shuffle: (items, { order }) =>
    items.map((item, index) => [order[index], item]).sort(([a], [b]) => a - b).map(([, item]) => item),
  toggle: (items, { at }) => {
    const item = items[at % items.length]
    return items.with(at % items.length, { ...item, extra: !item.extra })
  }
}

const weighted = (...choices) => fc.oneof(...choices.map(([weight, arbitrary]) => ({ weight, arbitrary })))
const edit = (op, fields = {}) => fc.record({ op: fc.constant(op), ...fields })

// Rows come and go at about the same rate, counting the clicks on Remove, so
// the list visits every length from empty to full.
const anyEdit = weighted(
  [18, edit("insert", { at: index, extra: fc.boolean(), id: index })],
  [10, edit("remove", { at: index })],
  [7, edit("move", { from: index, to: index })],
  [3, edit("swap", { a: index, b: index })],
  [2, edit("reverse")],
  [3, edit("shuffle", { order: fc.array(index, { minLength: maxRows, maxLength: maxRows }) })],
  [5, edit("toggle", { at: index })]
)

// A step is a click, or the edits one `Set` makes.
const step = weighted(
  [45, fc.record({ at: index, target: fc.constantFrom("plain", "extra", "row", "bare") })],
  [10, fc.record({ at: index, target: fc.constant("remove") })],
  [41, fc.tuple(anyEdit)],
  [8, fc.array(anyEdit, { minLength: 2, maxLength: 4 })]
)

/** The actions the steps make, starting from one row per entry of `extras`. */
const plan = (extras, steps) => {
  let items = extras.map((extra, index) => ({ id: ids[index], extra }))
  const actions = [{ op: "set", items }]
  for (const step of steps) {
    if (Array.isArray(step)) {
      items = step.reduce(
        (items, edit) => items.length > 0 || edit.op === "insert" ? edits[edit.op](items, edit) : items,
        items
      )
      actions.push({ op: "set", items })
    } else if (items.length > 0) {
      const item = items[step.target === "remove" ? middle(items, step.at) : step.at % items.length]
      const target = step.target === "extra" && !item.extra ? "plain" : step.target
      actions.push({ op: "click", id: item.id, target })
      if (target === "remove") items = items.filter((other) => other !== item)
    }
  }
  return actions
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

const markup = `<style>
  body { margin: 0; font: 13px system-ui; }
  main { display: flex; gap: 24px; padding: 8px; }
  ul { margin: 0; padding: 0; list-style: none; }
  li, .item { display: flex; gap: 4px; align-items: center; height: 26px; }
  .bare { display: flex; flex-direction: column; }
</style>
<div id="root"></div>`

await run("keyed-list", markup, async (page, expect) => {
  const fromSpike = await drive(page, spike)
  expect(
    fromSpike === undefined,
    "the spike's sequence dispatches each clicked row's own message",
    fromSpike
  )

  let played = 0
  const result = await fc.check(
    fc.asyncProperty(
      fc.array(fc.boolean(), { maxLength: maxRows }),
      fc.array(step, { maxLength: maxSteps, size: "max" }),
      async (extras, steps) => {
        const actions = plan(extras, steps)
        played += actions.length
        return (await drive(page, actions)) === undefined
      }
    ),
    { numRuns, seed: seed && Number(seed), path, endOnFailure: path !== undefined }
  )
  if (result.failed) {
    expect(
      false,
      "random edits and clicks dispatch each clicked row's own message; replay with " +
        `--seed ${result.seed} --path ${result.counterexamplePath} --steps ${maxSteps}`,
      await drive(page, plan(...result.counterexample))
    )
  } else {
    console.log(`check-keyed-list: ${result.numRuns} runs, ${played} actions`)
  }
})
