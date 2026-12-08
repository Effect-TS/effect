import { assert, describe, it, vi } from "@effect/vitest"
import { Chunk, Equal, Graph, Hash, HashMap, HashSet, Trie } from "effect"
import { Window } from "happy-dom"

const range = (length: number): ReadonlyArray<number> => Array.from({ length }, (_, index) => index)

const grid = <A>(size: number, make: (i: number, j: number) => A): ReadonlyArray<A> => {
  const values = new Array<A>(size * size)
  let index = 0
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      values[index++] = make(i, j)
    }
  }
  return values
}

const unorderedPairs = <A>(size: number, make: (i: number, j: number) => A): ReadonlyArray<A> => {
  const values = new Array<A>((size * (size - 1)) / 2)
  let index = 0
  for (let i = 0; i < size; i++) {
    for (let j = i + 1; j < size; j++) {
      values[index++] = make(i, j)
    }
  }
  return values
}

const permutations = <A>(values: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> => {
  const output: Array<ReadonlyArray<A>> = []
  const visit = (prefix: ReadonlyArray<A>, remaining: ReadonlyArray<A>): void => {
    if (remaining.length === 0) {
      output.push(prefix)
      return
    }
    for (let i = 0; i < remaining.length; i++) {
      visit([...prefix, remaining[i]], [...remaining.slice(0, i), ...remaining.slice(i + 1)])
    }
  }
  visit([], values)
  return output
}

const assertNoHashCollisions = (values: Iterable<unknown>): void => {
  const hashes = new Set<number>()
  let count = 0
  for (const value of values) {
    hashes.add(Hash.hash(value))
    count++
  }
  assert.strictEqual(hashes.size, count)
}

const twoNodeGraph = (type: Graph.Kind, first: number, second: number) =>
  Graph.make(type)<number, number>((mutable) => {
    Graph.addNode(mutable, first)
    Graph.addNode(mutable, second)
    Graph.addEdge(mutable, 0, 1, 0)
  })

describe("Hash", () => {
  describe("collision resistance", () => {
    it("does not collide for a 100 by 100 grid of arrays", () => {
      assertNoHashCollisions(grid(100, (i, j) => [i, j]))
    })

    it("does not collide for a 100 by 100 grid of records", () => {
      assertNoHashCollisions(grid(100, (i, j) => ({ i, j })))
    })

    it("does not collide for a 100 by 100 grid of combined hashes", () => {
      assertNoHashCollisions(grid(100, (i, j) => Hash.combine(Hash.hash(i), Hash.hash(j))))
    })

    it("does not collide for a 100 by 100 grid of HashMap entries", () => {
      assertNoHashCollisions(grid(100, (i, j) => HashMap.make([i, j])))
    })

    it("does not collide for a 100 by 100 grid of Trie entries", () => {
      assertNoHashCollisions(grid(100, (i, j) => Trie.make([String(i), j])))
    })

    it("does not collide for a 100 by 100 grid of Chunks", () => {
      assertNoHashCollisions(grid(100, (i, j) => Chunk.make(i, j)))
    })

    it("does not collide for native Sets of pairs below 150", () => {
      assertNoHashCollisions(unorderedPairs(150, (i, j) => new Set([i, j])))
    })

    it("does not collide for HashSets of pairs below 150", () => {
      assertNoHashCollisions(unorderedPairs(150, (i, j) => HashSet.make(i, j)))
    })

    it("does not give distinct HashSets one constant hash", () => {
      assert.notStrictEqual(Hash.hash(HashSet.make(1)), Hash.hash(HashSet.make(2)))
    })

    it("does not collide for every permutation of seven integers", () => {
      assertNoHashCollisions(permutations(range(7)))
    })

    it("does not collide for nested arrays and records", () => {
      const values = []
      for (let i = 0; i < 10; i++) {
        for (let j = 0; j < 10; j++) {
          for (let k = 0; k < 10; k++) {
            values.push({ a: [i, j], b: { c: k } })
          }
        }
      }
      assertNoHashCollisions(values)
    })

    it("does not collide for a 100 by 100 grid of directed two-node graphs", () => {
      assertNoHashCollisions(grid(100, (i, j) => twoNodeGraph("directed", i, j)))
    })

    it("does not collide for a 100 by 100 grid of undirected two-node graphs", () => {
      assertNoHashCollisions(grid(100, (i, j) => twoNodeGraph("undirected", i, j)))
    })

    it("keeps array order and length in the hash", () => {
      assert.notStrictEqual(Hash.hash([1, 2]), Hash.hash([2, 1]))
      assert.notStrictEqual(Hash.hash([1, 2, 3]), Hash.hash([]))
    })

    it("hashes sparse array holes distinctly from explicit undefined elements", () => {
      const makeSparse = () => {
        const arr = new Array<number>(3)
        arr[0] = 1
        arr[2] = 3
        return arr
      }
      assert.strictEqual(Hash.hash(makeSparse()), Hash.hash(makeSparse()))
      assert.notStrictEqual(Hash.hash(makeSparse()), Hash.hash([1, undefined, 3]))
      assert.notStrictEqual(Hash.hash(new Array(2)), Hash.hash([undefined, undefined]))
    })

    it("does not hash null, undefined, booleans and symbols like their names", () => {
      for (const value of [null, undefined, true, false, Symbol.for("a")]) {
        assert.notStrictEqual(Hash.hash(value), Hash.hash(String(value)))
      }
    })

    it("does not collide for 10k multiples of 0.1", () => {
      assertNoHashCollisions(range(10_000).map((i) => i * 0.1))
    })

    it("does not collide for 10k multiples of 0.001", () => {
      assertNoHashCollisions(range(10_000).map((i) => i * 0.001))
    })

    it("does not collide for ArrayBuffers with different bytes", () => {
      assert.notStrictEqual(Hash.hash(Uint8Array.of(1, 2).buffer), Hash.hash(Uint8Array.of(9, 9).buffer))
    })
  })

  // The protocol key is a string, so data can carry it without implementing the protocol.
  it("hashes a non-callable protocol key as data", () => {
    assert.isFalse(Hash.isHash({ [Hash.symbol]: "v1" }))
    assert.strictEqual(Hash.hash({ [Hash.symbol]: "v1" }), Hash.hash({ [Hash.symbol]: "v1" }))
    assert.notStrictEqual(Hash.hash({ [Hash.symbol]: "v1" }), Hash.hash({ [Hash.symbol]: "v2" }))
    // Distinct functions hash differently as data, so equal hashes mean the protocol ran.
    assert.isTrue(Hash.isHash({ [Hash.symbol]: () => 42 }))
    assert.strictEqual(Hash.hash({ [Hash.symbol]: () => 42 }), Hash.hash({ [Hash.symbol]: () => 42 }))
  })

  describe("floats", () => {
    it("hashes 0 and -0 the same", () => {
      assert.strictEqual(Hash.hash(0), Hash.hash(-0))
    })

    it("hashes every NaN the same", () => {
      const bytes = new Uint32Array(2)
      const view = new Float64Array(bytes.buffer)
      bytes[0] = 1
      bytes[1] = 0x7ff80000
      const quietPayload = view[0]
      bytes[0] = 0
      bytes[1] = 0xfff00001
      const signalingNegative = view[0]
      assert.isNaN(quietPayload)
      assert.isNaN(signalingNegative)
      assert.strictEqual(Hash.hash(NaN), Hash.hash(0 / 0))
      assert.strictEqual(Hash.hash(NaN), Hash.hash(quietPayload))
      assert.strictEqual(Hash.hash(NaN), Hash.hash(signalingNegative))
      assert.notStrictEqual(Hash.hash(Infinity), Hash.hash(-Infinity))
    })
  })

  describe("hash law", () => {
    let seed = 1
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return (seed >>> 16) % n
    }
    const randomKey = (): unknown => [random(60), `k${random(60)}`, [random(4), random(4)]][random(3)]
    const shuffle = <A>(values: ReadonlyArray<A>): Array<A> => {
      const output = [...values]
      for (let i = output.length - 1; i > 0; i--) {
        const j = random(i + 1)
        ;[output[i], output[j]] = [output[j], output[i]]
      }
      return output
    }

    it("hashes HashMaps and HashSets independently of insertion order", () => {
      for (let run = 0; run < 200; run++) {
        const keys = Array.from(new Set(range(1 + random(80)).map(() => random(1000))))
        const entries = keys.map((key) => [key, random(3)] as const)
        const reordered = shuffle(entries)
        assert.strictEqual(Hash.hash(HashMap.fromIterable(entries)), Hash.hash(HashMap.fromIterable(reordered)))
        assert.strictEqual(Hash.hash(HashSet.fromIterable(keys)), Hash.hash(HashSet.fromIterable(shuffle(keys))))
      }
    })

    it("hashes a HashMap like a fresh build after persistent and in-place edits", () => {
      for (let run = 0; run < 100; run++) {
        let map = HashMap.empty<unknown, number>()
        for (let step = 0; step < 40; step++) {
          const operation = random(3)
          if (operation === 0) {
            map = HashMap.mutate(map, (mutable) => {
              for (let i = random(20); i >= 0; i--) {
                if (random(3) === 0) HashMap.remove(mutable, randomKey())
                else HashMap.set(mutable, randomKey(), random(3))
                if (random(4) === 0) mutable[Hash.symbol]()
              }
            })
          } else if (operation === 1) {
            map = HashMap.remove(map, randomKey())
          } else {
            map = HashMap.set(map, randomKey(), random(3))
          }
          const rebuilt = HashMap.fromIterable(shuffle(Array.from(map)))
          assert.isTrue(Equal.equals(map, rebuilt))
          assert.strictEqual(Hash.hash(map), Hash.hash(rebuilt))
        }
      }
    })

    it("invalidates CollisionNode hashes after in-place edits", () => {
      const key = (id: number) => ({
        id,
        [Hash.symbol](): number {
          return 0
        }
      })
      const first = key(1)
      const second = key(2)
      const third = key(3)

      HashMap.mutate(HashMap.empty<typeof first, number>(), (mutable) => {
        HashMap.set(mutable, first, 1)
        HashMap.set(mutable, second, 2)
        mutable[Hash.symbol]()

        HashMap.set(mutable, third, 3)
        assert.strictEqual(mutable[Hash.symbol](), Hash.hash(HashMap.fromIterable(mutable)))

        mutable[Hash.symbol]()
        HashMap.set(mutable, second, 20)
        assert.strictEqual(mutable[Hash.symbol](), Hash.hash(HashMap.fromIterable(mutable)))

        mutable[Hash.symbol]()
        HashMap.remove(mutable, first)
        assert.strictEqual(mutable[Hash.symbol](), Hash.hash(HashMap.fromIterable(mutable)))
      })
    })
  })

  it("hashes DOM nodes and ranges by reference unless they implement Hash", async () => {
    const window = new Window()
    try {
      const node = window.document.createElement("div")
      const range = window.document.createRange()
      const detached = window.document.implementation.createHTMLDocument().createElement("div")
      const random = vi.spyOn(Math, "random").mockReturnValue(0)
      try {
        assert.strictEqual(Hash.hash(node), Hash.random(node))
        assert.strictEqual(Hash.hash(range), Hash.random(range))
        assert.strictEqual(Hash.hash(detached), Hash.random(detached))
        assert.strictEqual(Hash.hash({ node }), Hash.hash({ node }))
      } finally {
        random.mockRestore()
      }
      class Bookmark {
        constructor(readonly startContainer: unknown, readonly offset: number) {}
      }
      class SelectionSnapshot {
        #tag = "SelectionSnapshot"
        constructor(readonly _start: unknown, readonly endContainer: unknown, readonly collapsed: boolean) {}
        get startContainer() {
          return this._start
        }
        get [Symbol.toStringTag]() {
          return this.#tag
        }
      }
      const bookmark = new Bookmark(node, 0)
      assert.strictEqual(Hash.hash(bookmark), Hash.structure(bookmark))
      const snapshot = new SelectionSnapshot(node, node, true)
      assert.strictEqual(Hash.hash(snapshot), Hash.structure(snapshot))
      const custom = Object.assign(window.document.createElement("div"), { [Hash.symbol]: () => 42 })
      assert.strictEqual(Hash.hash(custom), 42)
    } finally {
      await window.happyDOM.close()
    }
  })

  it("hashes FormData, URLSearchParams, and Headers by entries and Blob/File by reference", () => {
    const makeFormData = (entries: ReadonlyArray<readonly [string, string | File]>) => {
      const formData = new FormData()
      for (const [k, v] of entries) formData.append(k, v)
      return formData
    }

    assert.strictEqual(Hash.hash(new URLSearchParams("a=1&a=2")), Hash.hash(new URLSearchParams("a=1&a=2")))
    assert.notStrictEqual(Hash.hash(new URLSearchParams("a=1")), Hash.hash(new URLSearchParams("b=2")))
    assert.notStrictEqual(Hash.hash(new URLSearchParams("a=1&b=2")), Hash.hash(new URLSearchParams("b=2&a=1")))

    assert.strictEqual(
      Hash.hash(new Headers([["X-A", "1"], ["X-B", "2"]])),
      Hash.hash(new Headers([["x-b", "2"], ["x-a", "1"]]))
    )
    assert.notStrictEqual(Hash.hash(new Headers({ a: "1" })), Hash.hash(new Headers({ b: "2" })))
    assert.notStrictEqual(
      Hash.hash(new Headers([["set-cookie", "a=1"], ["set-cookie", "b=2"]])),
      Hash.hash(new Headers([["set-cookie", "b=2"], ["set-cookie", "a=1"]]))
    )

    assert.strictEqual(
      Hash.hash(makeFormData([["a", "1"], ["a", "2"]])),
      Hash.hash(makeFormData([["a", "1"], ["a", "2"]]))
    )
    assert.notStrictEqual(Hash.hash(makeFormData([["a", "1"]])), Hash.hash(makeFormData([["b", "2"]])))
    assert.notStrictEqual(
      Hash.hash(makeFormData([["a", "1"], ["b", "2"]])),
      Hash.hash(makeFormData([["b", "2"], ["a", "1"]]))
    )

    assertNoHashCollisions([new FormData(), new URLSearchParams(), new Headers(), {}])

    const blob = new Blob(["hello"], { type: "text/plain" })
    const file = new File(["hello"], "a.txt", { type: "text/plain" })
    const random = vi.spyOn(Math, "random").mockReturnValue(0)
    try {
      assert.strictEqual(Hash.hash(blob), Hash.random(blob))
      assert.strictEqual(Hash.hash(file), Hash.random(file))
    } finally {
      random.mockRestore()
    }
    const otherFile = new File(["hello"], "a.txt", { type: "text/plain" })
    assert.notStrictEqual(Hash.hash(makeFormData([["f", file]])), Hash.hash(makeFormData([["f", otherFile]])))
    // Bun returns a fresh `File` wrapper on every `entries()` call.
    const sameFileA = makeFormData([["f", file]])
    const sameFileB = makeFormData([["f", file]])
    if (sameFileA.get("f") === sameFileB.get("f")) {
      assert.strictEqual(Hash.hash(sameFileA), Hash.hash(sameFileB))
    }

    const custom = Object.assign(new URLSearchParams("a=1"), { [Hash.symbol]: () => 42 })
    assert.strictEqual(Hash.hash(custom), 42)
  })

  describe("Error objects", () => {
    it("ignores non-enumerable construction-site metadata (JavaScriptCore)", () => {
      const withSiteMetadata = (line: number): Error => {
        const error = new Error("same message")
        const metadata = { line, column: line, sourceURL: `file${line}.ts`, originalLine: line, originalColumn: line }
        for (const [key, value] of Object.entries(metadata)) {
          Object.defineProperty(error, key, { value, enumerable: false, writable: true, configurable: true })
        }
        return error
      }

      assert.strictEqual(Hash.hash(withSiteMetadata(1)), Hash.hash(withSiteMetadata(2)))
    })
  })

  describe("cyclic values", () => {
    it("does not cache a hash computed from a circular sentinel", () => {
      interface Node {
        next?: Node
      }
      const a1: Node = {}
      const b1: Node = {}
      a1.next = b1
      b1.next = a1

      const a2: Node = {}
      const b2: Node = {}
      a2.next = b2
      b2.next = a2

      Hash.hash(b2)
      assert.strictEqual(Hash.hash(a1), Hash.hash(a2))
    })

    it("does not cache a HashMap subtree hash computed from a circular sentinel", () => {
      const make = () => {
        const holder: { map?: unknown; tag: number } = { tag: 1 }
        const map = HashMap.make(["inner", { holder }])
        holder.map = map
        return { holder, map }
      }
      const first = make()
      const second = make()
      Hash.hash(first.map)
      assert.strictEqual(Hash.hash(first.holder), Hash.hash(second.holder))
    })

    it("clears visited state when a custom hasher throws", () => {
      const value = {
        [Hash.symbol](): number {
          throw new Error("boom")
        }
      }

      assert.throws(() => Hash.hash(value), /boom/)
      assert.throws(() => Hash.hash(value), /boom/)
    })
  })
})
