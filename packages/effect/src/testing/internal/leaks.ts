// What a file left open when it ended: the active resources of its worker,
// less those open before it started (lists of resource types such as
// `["Timeout", "Timeout", "TCPWrap"]`), and the fibers it started that are
// still alive.

interface Fiber {
  readonly id: number
  readonly state: "Running" | "Blocked" | "Pending"
  readonly name?: string | undefined
  readonly blockedOn?: string | undefined
}

/** @internal */
export const subtract = (after: ReadonlyArray<string>, before: ReadonlyArray<string>): Array<string> => {
  const remaining = new Map<string, number>()
  for (const type of before) remaining.set(type, (remaining.get(type) ?? 0) + 1)
  const left: Array<string> = []
  for (const type of after) {
    const count = remaining.get(type) ?? 0
    if (count > 0) remaining.set(type, count - 1)
    else left.push(type)
  }
  return left
}

const doing = (fiber: Fiber): string => {
  switch (fiber.state) {
    case "Running":
      return "running"
    case "Pending":
      return "waits outside the program"
    case "Blocked":
      return fiber.blockedOn === undefined ? "blocked" : `waits on ${fiber.blockedOn}`
  }
}

/** @internal */
export const describe = (leaks: {
  readonly resources: ReadonlyArray<string>
  readonly fibers: ReadonlyArray<Fiber>
}): string => {
  const counts = new Map<string, number>()
  for (const type of leaks.resources) counts.set(type, (counts.get(type) ?? 0) + 1)
  const parts = Array.from(counts, ([type, count]) => count === 1 ? type : `${count} × ${type}`)
  for (const fiber of leaks.fibers) {
    parts.push(`fiber #${fiber.id}${fiber.name === undefined ? "" : ` ${fiber.name}`} (${doing(fiber)})`)
  }
  return parts.join(", ")
}
