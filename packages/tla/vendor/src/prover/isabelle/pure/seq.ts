export type Cell<Item> = readonly [Item, Seq<Item>] | undefined;

type Step<Item> = Cell<Item> | Seq<Item>;

export interface Seq<Item> {
  pull(): Cell<Item>;
  step?(): Step<Item>;
}

const trampoline = <Item>(initial: Step<Item>): Cell<Item> => {
  let result: Step<Item> = initial;
  while (result !== undefined && !Array.isArray(result)) {
    const seq = result as Seq<Item>;
    result = seq.step === undefined ? seq.pull() : seq.step();
  }
  return result as Cell<Item>;
};

export const makeSeq = <Item>(pull: () => Cell<Item>): Seq<Item> => ({ pull });

class DeferredSeq<Item> implements Seq<Item> {
  readonly step: () => Step<Item>;

  constructor(step: () => Step<Item>) {
    this.step = step;
  }

  pull(): Cell<Item> {
    return trampoline(this.step());
  }
}

export const deferSeq = <Item>(step: () => Step<Item>): Seq<Item> => new DeferredSeq(step);

class EmptySeq implements Seq<never> {
  pull(): Cell<never> {
    return undefined;
  }
}

export const emptySeq: Seq<never> = new EmptySeq();

class ConsSeq<Item> implements Seq<Item> {
  readonly cell: readonly [Item, Seq<Item>];

  constructor(item: Item, rest: Seq<Item>) {
    this.cell = [item, rest];
  }

  pull(): Cell<Item> {
    return this.cell;
  }
}

export const consSeq = <Item>(item: Item, rest: Seq<Item>): Seq<Item> => new ConsSeq(item, rest);

export const singleSeq = <Item>(item: Item): Seq<Item> => new ConsSeq(item, emptySeq);

class CellSeq<Item> implements Seq<Item> {
  readonly cell: Cell<Item>;

  constructor(cell: Cell<Item>) {
    this.cell = cell;
  }

  pull(): Cell<Item> {
    return this.cell;
  }
}

export const ofCell = <Item>(cell: Cell<Item>): Seq<Item> =>
  cell === undefined ? emptySeq : new CellSeq(cell);

class ListSeq<Item> implements Seq<Item> {
  readonly items: readonly Item[];
  readonly index: number;

  constructor(items: readonly Item[], index: number) {
    this.items = items;
    this.index = index;
  }

  pull(): Cell<Item> {
    const nextIndex = this.index + 1;
    return [
      this.items[this.index],
      nextIndex < this.items.length ? new ListSeq(this.items, nextIndex) : emptySeq,
    ];
  }
}

const isListSeq = <Item>(seq: Seq<Item>): seq is ListSeq<Item> => seq instanceof ListSeq;

const isConsSeq = <Item>(seq: Seq<Item>): seq is ConsSeq<Item> => seq instanceof ConsSeq;

export const seqOfList = <Item>(items: readonly Item[]): Seq<Item> =>
  items.length === 0 ? emptySeq : new ListSeq(items, 0);

export const seqHead = <Item>(seq: Seq<Item>): Item | undefined => seq.pull()?.[0];

export const chopSeq = <Item>(count: number, seq: Seq<Item>): [Item[], Seq<Item>] => {
  const items: Item[] = [];
  let current = seq;
  while (items.length < count) {
    const cell = current.pull();
    if (cell === undefined) return [items, current];
    items.push(cell[0]);
    current = cell[1];
  }
  return [items, current];
};

export const listOfSeq = <Item>(seq: Seq<Item>): Item[] => {
  const items: Item[] = [];
  let cell = seq.pull();
  while (cell !== undefined) {
    items.push(cell[0]);
    cell = cell[1].pull();
  }
  return items;
};

class AppendSeq<Item> implements Seq<Item> {
  readonly first: Seq<Item>;
  readonly second: Seq<Item>;

  constructor(first: Seq<Item>, second: Seq<Item>) {
    this.first = first;
    this.second = second;
  }

  step(): Step<Item> {
    const cell = this.first.pull();
    if (cell === undefined) return this.second;
    const rest = cell[1];
    return [cell[0], rest === emptySeq ? this.second : new AppendSeq(rest, this.second)];
  }

  pull(): Cell<Item> {
    return trampoline(this.step());
  }
}

export const appendSeq = <Item>(first: Seq<Item>, second: Seq<Item>): Seq<Item> => {
  if (first === emptySeq) return second;
  if (second === emptySeq) return first;
  return new AppendSeq(first, second);
};

class MappSeq<Item, Result> implements Seq<Result> {
  readonly map: (item: Item) => Result;
  readonly current: Seq<Item>;
  readonly second: Seq<Result>;

  constructor(map: (item: Item) => Result, current: Seq<Item>, second: Seq<Result>) {
    this.map = map;
    this.current = current;
    this.second = second;
  }

  step(): Step<Result> {
    const cell = this.current.pull();
    if (cell === undefined) return this.second;
    const rest = cell[1];
    return [
      this.map(cell[0]),
      rest === emptySeq ? this.second : new MappSeq(this.map, rest, this.second),
    ];
  }

  pull(): Cell<Result> {
    return trampoline(this.step());
  }
}

export const mappSeq = <Item, Result>(
  map: (item: Item) => Result,
  first: Seq<Item>,
  second: Seq<Result>,
): Seq<Result> => (first === emptySeq ? second : new MappSeq(map, first, second));

class FilterSeq<Item> implements Seq<Item> {
  readonly predicate: (item: Item) => boolean;
  readonly current: Seq<Item>;

  constructor(predicate: (item: Item) => boolean, current: Seq<Item>) {
    this.predicate = predicate;
    this.current = current;
  }

  pull(): Cell<Item> {
    if (isListSeq(this.current)) {
      const items = this.current.items;
      const predicate = this.predicate;
      for (let index = this.current.index; index < items.length; index += 1) {
        const item = items[index];
        if (predicate(item)) {
          const nextIndex = index + 1;
          return [
            item,
            nextIndex < items.length
              ? new FilterSeq(predicate, new ListSeq(items, nextIndex))
              : emptySeq,
          ];
        }
      }
      return undefined;
    }
    let cell = this.current.pull();
    while (cell !== undefined && !this.predicate(cell[0])) cell = cell[1].pull();
    if (cell === undefined) return undefined;
    const rest = cell[1];
    return [cell[0], rest === emptySeq ? emptySeq : new FilterSeq(this.predicate, rest)];
  }
}

export const filterSeq = <Item>(predicate: (item: Item) => boolean, seq: Seq<Item>): Seq<Item> =>
  seq === emptySeq ? emptySeq : new FilterSeq(predicate, seq);

class FlatSeq<Item> implements Seq<Item> {
  readonly seqs: Seq<Seq<Item>>;

  constructor(seqs: Seq<Seq<Item>>) {
    this.seqs = seqs;
  }

  step(): Step<Item> {
    if (isListSeq(this.seqs)) {
      const items = this.seqs.items;
      for (let index = this.seqs.index; index < items.length; index += 1) {
        const head = items[index];
        if (head === emptySeq) continue;
        const nextIndex = index + 1;
        if (isConsSeq(head) && head.cell[1] === emptySeq) {
          return [
            head.cell[0],
            nextIndex < items.length ? new FlatSeq(new ListSeq(items, nextIndex)) : emptySeq,
          ];
        }
        return nextIndex < items.length
          ? new AppendSeq(head, new FlatSeq(new ListSeq(items, nextIndex)))
          : head;
      }
      return undefined;
    }
    let current = this.seqs;
    for (;;) {
      const cell = current.pull();
      if (cell === undefined) return undefined;
      const head = cell[0];
      const rest = cell[1];
      if (head === emptySeq) {
        if (rest === emptySeq) return undefined;
        current = rest;
        continue;
      }
      if (isConsSeq(head) && head.cell[1] === emptySeq) {
        return [head.cell[0], rest === emptySeq ? emptySeq : new FlatSeq(rest)];
      }
      return rest === emptySeq ? head : new AppendSeq(head, new FlatSeq(rest));
    }
  }

  pull(): Cell<Item> {
    return trampoline(this.step());
  }
}

export const flatSeq = <Item>(seqs: Seq<Seq<Item>>): Seq<Item> =>
  seqs === emptySeq ? emptySeq : new FlatSeq(seqs);

class MapSeq<Item, Result> implements Seq<Result> {
  readonly map: (item: Item) => Result;
  readonly current: Seq<Item>;

  constructor(map: (item: Item) => Result, current: Seq<Item>) {
    this.map = map;
    this.current = current;
  }

  pull(): Cell<Result> {
    const cell = this.current.pull();
    if (cell === undefined) return undefined;
    const rest = cell[1];
    return [this.map(cell[0]), rest === emptySeq ? emptySeq : new MapSeq(this.map, rest)];
  }
}

export const mapSeq = <Item, Result>(map: (item: Item) => Result, seq: Seq<Item>): Seq<Result> =>
  seq === emptySeq ? emptySeq : new MapSeq(map, seq);

class MapsSeq<Item, Result> implements Seq<Result> {
  readonly map: (item: Item) => Seq<Result>;
  readonly current: Seq<Item>;

  constructor(map: (item: Item) => Seq<Result>, current: Seq<Item>) {
    this.map = map;
    this.current = current;
  }

  step(): Step<Result> {
    const map = this.map;
    if (isListSeq(this.current)) {
      const items = this.current.items;
      for (let index = this.current.index; index < items.length; index += 1) {
        const mapped = map(items[index]);
        if (mapped === emptySeq) continue;
        const nextIndex = index + 1;
        if (isConsSeq(mapped) && mapped.cell[1] === emptySeq) {
          return [
            mapped.cell[0],
            nextIndex < items.length ? new MapsSeq(map, new ListSeq(items, nextIndex)) : emptySeq,
          ];
        }
        return nextIndex < items.length
          ? new AppendSeq(mapped, new MapsSeq(map, new ListSeq(items, nextIndex)))
          : mapped;
      }
      return undefined;
    }
    let current = this.current;
    for (;;) {
      const cell = current.pull();
      if (cell === undefined) return undefined;
      const mapped = map(cell[0]);
      const rest = cell[1];
      if (mapped === emptySeq) {
        if (rest === emptySeq) return undefined;
        current = rest;
        continue;
      }
      if (isConsSeq(mapped) && mapped.cell[1] === emptySeq) {
        return [mapped.cell[0], rest === emptySeq ? emptySeq : new MapsSeq(map, rest)];
      }
      return rest === emptySeq ? mapped : new AppendSeq(mapped, new MapsSeq(map, rest));
    }
  }

  pull(): Cell<Result> {
    return trampoline(this.step());
  }
}

export const mapsSeq = <Item, Result>(
  map: (item: Item) => Seq<Result>,
  seq: Seq<Item>,
): Seq<Result> => (seq === emptySeq ? emptySeq : new MapsSeq(map, seq));

class ItRightSeq<Item, Result> implements Seq<Result> {
  readonly combine: (item: Item, rest: Seq<Result>) => Seq<Result>;
  readonly current: Seq<Item>;
  readonly tail: Seq<Result>;

  constructor(
    combine: (item: Item, rest: Seq<Result>) => Seq<Result>,
    current: Seq<Item>,
    tail: Seq<Result>,
  ) {
    this.combine = combine;
    this.current = current;
    this.tail = tail;
  }

  step(): Step<Result> {
    const cell = this.current.pull();
    if (cell === undefined) return this.tail;
    const rest = cell[1];
    return this.combine(
      cell[0],
      rest === emptySeq ? this.tail : new ItRightSeq(this.combine, rest, this.tail),
    );
  }

  pull(): Cell<Result> {
    return trampoline(this.step());
  }
}

export const itRightSeq = <Item, Result>(
  combine: (item: Item, rest: Seq<Result>) => Seq<Result>,
  seq: Seq<Item>,
  tail: Seq<Result>,
): Seq<Result> => (seq === emptySeq ? tail : new ItRightSeq(combine, seq, tail));
