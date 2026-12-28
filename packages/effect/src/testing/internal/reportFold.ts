import * as Cause from "../../Cause.ts"
import type * as TestEvent from "../runner/TestEvent.ts"
import type { File, Node, Report, Run, RunStatus, Suite, Test } from "../runner/TestReport.ts"
import type * as TestResult from "../runner/TestResult.ts"
import * as TestAnnotation from "../TestAnnotation.ts"
import type * as TestFailure from "../TestFailure.ts"
import { publicSettings } from "./discovery.ts"
import * as Ids from "./ids.ts"

// The location of a node, as a field to spread, when it has one
const locationOf = (node: { readonly location?: TestFailure.Location | undefined }) =>
  node.location === undefined ? {} : { location: node.location }

// A discovered tree as nodes of a run, before anything in it started
const fromDiscovered = <A>(node: TestEvent.Node<A>, noAnnotations: A): Node<A> => {
  switch (node._tag) {
    case "Dynamic":
      return { _tag: "Dynamic", id: node.id, labels: node.labels, ...locationOf(node) }
    case "Test":
      return {
        _tag: "Test",
        id: node.id,
        labels: node.labels,
        settings: publicSettings(node.settings),
        status: node.selected ? "pending" : "excluded",
        annotations: node.annotations,
        attempts: [],
        ...locationOf(node)
      }
    case "Suite":
      return {
        _tag: "Suite",
        id: node.id,
        labels: node.labels,
        status: node.selected ? "pending" : "excluded",
        annotations: noAnnotations,
        children: node.children.map((child) => fromDiscovered(child, noAnnotations)),
        ...locationOf(node)
      }
  }
}

const startsWith = (labels: ReadonlyArray<string>, prefix: ReadonlyArray<string>): boolean =>
  prefix.length <= labels.length && prefix.every((label, index) => label === labels[index])

// Where the children of a suite are, by id and by their label below the
// suite's (`undefined` for a child with no label of its own), so that an event
// of a suite of many tests does not look at each of them: every event did,
// which took a file of 10,000 tests seconds. Each array of children is indexed
// once, and the array that replaces it keeps its index when the changed child
// keeps its id and that label.
interface ChildIndex {
  readonly ids: ReadonlyMap<string, number>
  readonly labels: ReadonlyMap<string | undefined, ReadonlyArray<number>>
}

const childIndexes = new WeakMap<ReadonlyArray<Node<unknown>>, ChildIndex>()

// Suites with fewer children are searched one child after another
const indexedChildren = 16

const indexOfChildren = (children: ReadonlyArray<Node<unknown>>, depth: number): ChildIndex => {
  const known = childIndexes.get(children)
  if (known !== undefined) return known
  const ids = new Map<string, number>()
  const labels = new Map<string | undefined, Array<number>>()
  for (let index = 0; index < children.length; index++) {
    const child = children[index]
    ids.set(child.id, index)
    // A direct match uses the id. Only suites can lead to a descendant.
    if (child._tag !== "Suite") continue
    const label = child.labels[depth]
    const same = labels.get(label)
    if (same === undefined) labels.set(label, [index])
    else same.push(index)
  }
  const index: ChildIndex = { ids, labels }
  childIndexes.set(children, index)
  return index
}

// The children of a suite that may hold `target`, in order: the child of its
// id, or else those whose labels may lead to it
const candidatesOf = (
  children: ReadonlyArray<Node<unknown>>,
  depth: number,
  target: { readonly id: string; readonly labels: ReadonlyArray<string> }
): number | ReadonlyArray<number> => {
  const index = indexOfChildren(children, depth)
  const direct = index.ids.get(target.id)
  if (direct !== undefined) return direct
  const below = index.labels.get(target.labels[depth]) ?? []
  const unlabelled = target.labels[depth] === undefined ? [] : index.labels.get(undefined) ?? []
  return unlabelled.length === 0 ? below : [...below, ...unlabelled].sort((a, b) => a - b)
}

// Arrays copied since the last published snapshot belong exclusively to
// this fold. Public update has no owner, so it always copies.
type Owned = WeakSet<object> | undefined
const editable = <A>(items: ReadonlyArray<A>, owned: Owned): Array<A> => {
  if (owned?.has(items)) return items as Array<A>
  const copy = items.slice()
  owned?.add(copy)
  return copy
}

// `node` with the node `target` names changed by `f`. The labels of a node
// start with those of every suite above it, so the walk goes down only the
// suites whose labels lead to the target, and the id says which node it is.
const modify = <A>(
  owned: Owned,
  node: Node<A>,
  target: { readonly id: string; readonly labels: ReadonlyArray<string> },
  f: (node: Node<A>) => Node<A>
): Node<A> => {
  if (node.id === target.id) return f(node)
  if (node._tag !== "Suite" || !startsWith(target.labels, node.labels)) return node
  const depth = node.labels.length
  const indexed = node.children.length >= indexedChildren
  const candidates = indexed ? candidatesOf(node.children, depth, target) : undefined
  const count = candidates === undefined ? node.children.length : typeof candidates === "number" ? 1 : candidates.length
  for (let at = 0; at < count; at++) {
    const index = candidates === undefined ? at : typeof candidates === "number" ? candidates : candidates[at]
    const child = node.children[index]
    const changed = modify(owned, child, target, f)
    if (changed !== child) {
      const children = editable(node.children, owned)
      children[index] = changed
      if (indexed) {
        if (changed._tag !== child._tag || changed.id !== child.id || changed.labels[depth] !== child.labels[depth]) {
          childIndexes.delete(children)
        } else if (children !== node.children) {
          childIndexes.set(children, indexOfChildren(node.children, depth))
        }
      }
      return { ...node, children }
    }
  }
  return node
}

const statusOf = (result: TestResult.Result): Test["status"] =>
  result._tag === "Succeeded" ? "passed" : result._tag === "Ignored" ? "ignored" : "failed"

// `node` after an event of its own
const onNodeEvent = <A>(
  node: Node<A>,
  event: Exclude<TestEvent.Event<A>, TestEvent.Discovered<A>>,
  noAnnotations: A,
  start?: TestEvent.TestStarted<A>
): Node<A> => {
  switch (event._tag) {
    case "TestStarted":
      return node._tag !== "Test"
        ? node
        : { ...node, status: "running", annotations: event.annotations, startedAt: event.timestamp }
    case "TestEnded":
      return node._tag !== "Test" ? node : {
        ...node,
        ...(start === undefined ? undefined : { startedAt: start.timestamp }),
        status: statusOf(event.result),
        result: event.result,
        duration: event.duration,
        annotations: event.annotations,
        attempts: event.attempts,
        endedAt: event.timestamp
      }
  }
  if (node._tag === "Test") return node
  // A dynamic spec at the root is in no suite, so what fails while making it
  // is reported for a suite in its place
  const suite: Suite<A> = node._tag === "Suite" ? node : {
    _tag: "Suite",
    id: node.id,
    labels: node.labels,
    status: "pending",
    annotations: noAnnotations,
    children: [],
    ...locationOf(node)
  }
  switch (event._tag) {
    case "SuiteStarted":
      return { ...suite, status: "running", startedAt: event.timestamp }
    case "SuiteFailed":
      return {
        ...suite,
        status: "failed",
        failure: suite.failure === undefined ? event.cause : Cause.combine(suite.failure, event.cause)
      }
    case "SuiteEnded":
      return {
        ...suite,
        status: suite.status === "failed" ? "failed" : "ended",
        annotations: event.annotations,
        endedAt: event.timestamp
      }
  }
}

// The tree of a spec after an event of its run. The first `Discovered` is the
// whole tree; a later one, what a dynamic spec made, takes the place of the
// placeholder it names, and every node outside it keeps how it is going.
// Events of nodes the tree does not hold change nothing: a run reports its
// tree first.
const updateNode = <A>(
  owned: Owned,
  root: Node<A> | undefined,
  event: TestEvent.Event<A>,
  noAnnotations: A
): Node<A> | undefined => {
  if (event._tag === "Discovered") {
    const made = fromDiscovered(event.root, noAnnotations)
    if (root === undefined) return made
    // what was made has the labels of its placeholder, and maybe one more
    return modify(owned, root, { id: event.replaces ?? event.root.id, labels: event.root.labels }, () => made)
  }
  return root === undefined ? undefined : modify(owned, root, event, (node) => onNodeEvent(node, event, noAnnotations))
}

// What was still pending when its file, or the run of its specs, ended was skipped
const skipPending = <A>(node: Node<A>): Node<A> => {
  switch (node._tag) {
    case "Dynamic":
      return node
    case "Test":
      return node.status === "pending" ? { ...node, status: "skipped" } : node
    case "Suite": {
      let children: Array<Node<A>> | undefined
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i]
        const next = skipPending(child)
        if (next !== child) {
          children ??= node.children.slice()
          children[i] = next
        }
      }
      if (children === undefined && node.status !== "pending") return node
      return {
        ...node,
        status: node.status === "pending" ? "skipped" : node.status,
        children: children ?? node.children
      }
    }
  }
}

export const empty: Run<never> = { _tag: "Run", version: 1, status: "queued", files: [] }

export const queued = (
  jobs: Iterable<{
    readonly id: string
    readonly file?: string | undefined
    readonly project?: string | undefined
  }>
): Run<never> => ({
  _tag: "Run",
  version: 1,
  status: "queued",
  files: Array.from(jobs, (entry, job) => makeFile(job, entry, undefined))
})

const makeFile = (
  job: number,
  entry: { readonly id: string; readonly file?: string | undefined; readonly project?: string | undefined },
  startedAt: number | undefined
): File<never> => ({
  _tag: "File",
  job,
  id: entry.id,
  ...(entry.file === undefined ? {} : { file: entry.file }),
  ...(entry.project === undefined ? {} : { project: entry.project }),
  ...(startedAt === undefined ? { status: "queued" } : { status: "running", startedAt })
})

// Where the file of `job` is in `run`, or -1: at its job when the run listed its files
const indexOf = (run: Run<unknown>, job: number): number =>
  run.files[job]?.job === job ? job : run.files.findIndex((file) => file.job === job)

// The file an event is about, started implicitly when its FileStarted was not seen
const fileOf = <A>(run: Run<A>, event: { readonly job: number; readonly id: string }, timestamp: number): File<A> =>
  run.files[indexOf(run, event.job)] ?? makeFile(event.job, event, timestamp)

// `run` with `file` in the place of the file of the same job, or after its files
const putFile = <A>(owned: Owned, run: Run<A>, file: File<A>): Run<A> => {
  const index = indexOf(run, file.job)
  const files = editable(run.files, owned)
  files[index < 0 ? files.length : index] = file
  return { ...run, status: run.status === "queued" ? "running" : run.status, files }
}

const onFileEvent = (
  owned: Owned,
  file: File<TestAnnotation.Encoded>,
  event: TestEvent.PartialEvent
): File<TestAnnotation.Encoded> => {
  const root = updateNode(owned, file.root, event, {})
  if (root === undefined || root === file.root) return file
  const failed = event._tag === "SuiteFailed" || (event._tag === "TestEnded" && event.result._tag === "Failed")
  return failed ? { ...file, root, status: "failed" } : { ...file, root }
}

const reduce = (
  owned: Owned,
  self: Run<TestAnnotation.Encoded>,
  event: TestEvent.RunEvent
): Run<TestAnnotation.Encoded> => {
  switch (event._tag) {
    case "RunStarted":
      return {
        _tag: "Run",
        version: 1,
        status: "running",
        files: event.jobs.map((entry, job) => makeFile(job, entry, undefined)),
        startedAt: event.timestamp
      }
    case "FileStarted":
      return putFile(owned, self, makeFile(event.job, event, event.timestamp))
    case "FileEvent":
      return putFile(owned, self, onFileEvent(owned, fileOf(self, event, event.event.timestamp), event.event))
    case "FileFailed":
      return putFile(owned, self, { ...fileOf(self, event, event.timestamp), status: "failed", failure: event.cause })
    case "FileEnded": {
      const file = fileOf(self, event, event.timestamp)
      return putFile(owned, self, {
        ...file,
        status: file.status === "failed" ? "failed" : "passed",
        ...(file.root === undefined ? {} : { root: skipPending(file.root) }),
        endedAt: event.timestamp,
        ...(event.annotations === undefined ? {} : { annotations: event.annotations })
      })
    }
    case "RunEnded":
      return {
        ...self,
        status: "ended",
        files: self.files.map((file) => file.status === "queued" ? { ...file, status: "skipped" } : file),
        endedAt: event.timestamp,
        ...(event.annotations === undefined ? {} : { annotations: event.annotations })
      }
  }
}

// The command already has these counts in the digest it printed.
// A failed suite or file also contributes to the failure count.
export const outcome = (
  summary: { readonly failed: number; readonly passed: number; readonly ignored: number; readonly skipped: number },
  partial: boolean
) => {
  if (summary.failed > 0) return { _tag: "Failed", failed: summary.failed } as const
  if (summary.passed + summary.ignored + summary.skipped === 0) {
    return partial ? { _tag: "EmptyShard" } as const : { _tag: "NoSelection" } as const
  }
  return { _tag: "Passed" } as const
}

export const update = (
  self: Run<TestAnnotation.Encoded>,
  event: TestEvent.RunEvent
): Run<TestAnnotation.Encoded> => reduce(undefined, self, event)

// current is only for synchronous inspection by the owner. Publishing a
// snapshot drops all write permissions, including those for nested arrays.
export const makeAccumulator = (initial: Run<TestAnnotation.Encoded> = empty) => {
  let owned = new WeakSet<object>()
  let current = initial
  return {
    get current() {
      return current
    },
    push(event: TestEvent.RunEvent) {
      current = reduce(owned, current, event)
    },
    // When nobody observes the intermediate state, a start and end
    // already in the same batch can share one tree lookup and update.
    // Unpacked passes share their labels. Never buffer a start.
    tryPushPair(first: TestEvent.RunEvent, next: TestEvent.RunEvent | undefined): boolean {
      if (
        first._tag !== "FileEvent" || first.event._tag !== "TestStarted" ||
        next?._tag !== "FileEvent" || next.job !== first.job || next.id !== first.id ||
        next.event._tag !== "TestEnded"
      ) return false
      const start = first.event
      const end = next.event
      if (start.id !== end.id || start.labels !== end.labels || end.result._tag !== "Succeeded") return false
      const file = current.files[first.job]
      if (file?.root === undefined || file.job !== first.job) return false
      const root = modify(owned, file.root, start, (node) => onNodeEvent(node, end, {}, start))
      if (root !== file.root) current = putFile(owned, current, { ...file, root })
      return true
    },
    stop(timestamp: number) {
      current = stop(current, timestamp)
    },
    snapshot() {
      owned = new WeakSet()
      return current
    }
  }
}

// Closes what was running or pending in a tree when its run was stopped
const stopNode = <A>(node: Node<A>, timestamp: number | undefined): Node<A> => {
  switch (node._tag) {
    case "Dynamic":
      return node
    case "Test":
      if (node.status === "pending") return { ...node, status: "skipped" }
      if (node.status === "running") {
        return { ...node, status: "skipped", ...(timestamp === undefined ? {} : { endedAt: timestamp }) }
      }
      return node
    case "Suite": {
      const children = node.children.map((child) => stopNode(child, timestamp))
      const unchanged = children.every((child, index) => child === node.children[index])
      if (node.status === "pending") return { ...node, status: "skipped", children }
      if (node.status === "running") {
        return { ...node, status: "ended", children, ...(timestamp === undefined ? {} : { endedAt: timestamp }) }
      }
      if (node.status === "failed" && node.endedAt === undefined) {
        return { ...node, children, ...(timestamp === undefined ? {} : { endedAt: timestamp }) }
      }
      return unchanged ? node : { ...node, children }
    }
  }
}

export const stop = <A>(self: Run<A>, timestamp?: number): Run<A> => {
  if (self.status === "ended" || self.status === "stopped") return self
  return {
    ...self,
    status: "stopped",
    files: self.files.map((file) => {
      if (file.status === "queued") return { ...file, status: "skipped" }
      if (file.endedAt !== undefined || file.status === "skipped") return file
      return {
        ...file,
        status: file.status === "failed" ? "failed" : "skipped",
        ...(file.root === undefined ? {} : { root: stopNode(file.root, timestamp) }),
        ...(timestamp === undefined ? {} : { endedAt: timestamp })
      }
    }),
    ...(timestamp === undefined ? {} : { endedAt: timestamp })
  }
}

// What makes two files of different runs the same file: their project and
// their path relative to the root, or their id when they have none
const fileKey = (file: File<unknown>): string =>
  JSON.stringify([file.project ?? null, file.file === undefined ? ["id", file.id] : ["file", file.file]])

export const merge = <A>(runs: Iterable<Run<A>>): Run<A> => {
  const all = Array.from(runs)
  const files = new Map<string, File<A>>()
  for (const run of all) {
    for (const file of run.files) files.set(fileKey(file), file)
  }
  const status: RunStatus = all.length === 0
    ? "queued"
    : all.some((run) => run.status === "stopped")
    ? "stopped"
    : all.every((run) => run.status === "ended")
    ? "ended"
    : all.every((run) => run.status === "queued")
    ? "queued"
    : "running"
  const starts = all.flatMap((run) => run.startedAt === undefined ? [] : [run.startedAt])
  const ends = all.flatMap((run) => run.endedAt === undefined ? [] : [run.endedAt])
  const closed = status === "ended" || status === "stopped"
  return {
    _tag: "Run",
    version: 1,
    status,
    files: Array.from(files.values(), (file, job) => file.job === job ? file : { ...file, job }),
    ...(starts.length === 0 ? {} : { startedAt: Math.min(...starts) }),
    ...(closed && ends.length > 0 ? { endedAt: Math.max(...ends) } : {})
  }
}

export const sourceRuns = (run: Run<TestAnnotation.Encoded>): ReadonlyArray<Run<TestAnnotation.Encoded>> =>
  run.sources === undefined ? [run] : run.sources.map((source) => ({
    _tag: "Run",
    version: 1,
    status: run.status,
    ...(source.shard === undefined ? {} : { shard: source.shard }),
    ...(source.startedAt === undefined ? {} : { startedAt: source.startedAt }),
    ...(source.endedAt === undefined ? {} : { endedAt: source.endedAt }),
    files: source.jobs.map((position, job) => ({ ...run.files[position], job })),
    ...(source.annotations === undefined ? {} : { annotations: source.annotations })
  }))

export const fromEvents = (events: Iterable<TestEvent.Event>): Report => {
  const all = Array.from(events)
  let root: Node | undefined
  const owned = new WeakSet<object>()
  for (const event of all) root = updateNode(owned, root, event, TestAnnotation.empty)
  return {
    _tag: "Report",
    root: skipPending(
      root ?? {
        _tag: "Suite",
        id: Ids.rootId,
        labels: [],
        status: "pending",
        annotations: TestAnnotation.empty,
        children: []
      }
    ),
    events: all
  }
}

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

// The trees `self` holds, in order
const rootsOf = <A>(self: Run<A> | File<A> | Report<A> | Node<A>): ReadonlyArray<Node<A>> => {
  switch (self._tag) {
    case "Run":
      return self.files.flatMap((file) => file.root ?? [])
    case "File":
      return self.root === undefined ? [] : [self.root]
    case "Report":
      return [self.root]
    default:
      return [self]
  }
}

export const walk = <A>(self: Run<A> | File<A> | Report<A> | Node<A>): Iterable<Node<A>> => ({
  *[Symbol.iterator]() {
    const visit = function*(node: Node<A>): Generator<Node<A>> {
      yield node
      if (node._tag === "Suite") { for (const child of node.children) yield* visit(child) }
    }
    for (const root of rootsOf(self)) yield* visit(root)
  }
})

export const forEachTest = <A>(self: Run<A> | File<A> | Report<A> | Node<A>, f: (test: Test<A>) => void): void => {
  const visit = (node: Node<A>): void => {
    if (node._tag === "Test") f(node)
    else if (node._tag === "Suite") {
      for (const child of node.children) visit(child)
    }
  }
  for (const root of rootsOf(self)) visit(root)
}

export const tests = <A>(self: Run<A> | File<A> | Report<A> | Node<A>): ReadonlyArray<Test<A>> => {
  const out: Array<Test<A>> = []
  forEachTest(self, (test) => out.push(test))
  return out
}
