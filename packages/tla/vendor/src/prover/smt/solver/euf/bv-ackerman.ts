import type { BvInternalize } from "./bv-internalize";
import { getPresent } from "../../../../get-present";

const UINT_MAX = 0xffffffff;

const DACK_FACTOR = 0.1;
const DACK_THRESHOLD = 10;
const DACK_GC = 2000;
const PROPAGATE_HIGH_WATERMARK = 10000;

class Vv {
  count = 0;
  glue = UINT_MAX;
  next: Vv = this;
  prev: Vv = this;

  constructor(
    readonly v1: number,
    readonly v2: number,
  ) {}
}

export class BvAckerman {
  private table = new Map<string, Vv>();
  private queue: Vv | null = null;
  private gcThreshold = 100;
  private propagateLowWatermark = DACK_THRESHOLD;
  private numPropagationsSinceLastGc = 0;
  private diffLevels: boolean[] = [];

  constructor(private solver: BvInternalize) {}

  private pushToFront(elem: Vv) {
    const queue = this.queue;
    if (queue === null) {
      this.queue = elem;
      elem.next = elem;
      elem.prev = elem;
      return;
    }
    if (queue === elem) return;
    elem.prev.next = elem.next;
    elem.next.prev = elem.prev;
    queue.prev.next = elem;
    elem.prev = queue.prev;
    elem.next = queue;
    queue.prev = elem;
    this.queue = elem;
  }

  private removeFromQueue(elem: Vv) {
    const queue = getPresent(this.queue);
    if (queue.next === queue) {
      this.queue = null;
      return;
    }
    if (queue === elem) this.queue = elem.next;
    elem.prev.next = elem.next;
    elem.next.prev = elem.prev;
  }

  private remove(vv: Vv) {
    this.removeFromQueue(vv);
    this.table.delete(`${vv.v1},${vv.v2}`);
  }

  private insertIfNotThere(v1: number, v2: number) {
    const key = `${v1},${v2}`;
    const existing = this.table.get(key);
    if (existing !== undefined) return { vv: existing, isNew: false };
    const vv = new Vv(v1, v2);
    this.table.set(key, vv);
    return { vv, isNew: true };
  }

  usedEqEh(inputV1: number, inputV2: number) {
    if (inputV1 === inputV2) return;
    const v1 = Math.min(inputV1, inputV2);
    const v2 = Math.max(inputV1, inputV2);
    const inserted = this.insertIfNotThere(v1, v2);
    const other = inserted.vv;
    other.count++;
    this.updateGlue(other);
    this.pushToFront(other);
    let isGc = inserted.isNew;
    if (other.glue === 0) {
      isGc = false;
      this.remove(other);
      this.addCc(v1, v2);
    } else if (other.count > 2 * PROPAGATE_HIGH_WATERMARK) this.propagate();
    if (isGc) this.gc();
  }

  private updateGlue(vv: Vv) {
    const s = this.solver.s;
    const firstBits = this.solver.bits[vv.v1];
    const secondBits = this.solver.bits[vv.v2];
    const size = firstBits.length;
    const diffLevels = this.diffLevels;
    while (diffLevels.length <= s.scopeLvl) diffLevels.push(false);
    let glue = 0;
    const maxGlue = vv.glue;
    let index = 0;
    for (; index < size && index < maxGlue; index++) {
      const first = firstBits[index];
      const second = secondBits[index];
      if (first === second) continue;
      const firstLvl = s.lvl(first);
      const secondLvl = s.lvl(second);
      if (!diffLevels[firstLvl]) {
        diffLevels[firstLvl] = true;
        glue++;
      }
      if (!diffLevels[secondLvl]) {
        diffLevels[secondLvl] = true;
        glue++;
      }
    }
    while (index-- > 0) {
      const first = firstBits[index];
      const second = secondBits[index];
      if (first === second) continue;
      diffLevels[s.lvl(first)] = false;
      diffLevels[s.lvl(second)] = false;
    }
    if (glue < maxGlue) vv.glue = glue;
  }

  private gc() {
    this.numPropagationsSinceLastGc++;
    if (this.numPropagationsSinceLastGc <= DACK_GC) return;
    this.numPropagationsSinceLastGc = 0;
    if (this.table.size > this.gcThreshold) this.propagate();
    while (this.table.size > this.gcThreshold) this.remove(getPresent(this.queue).prev);
    this.gcThreshold = Math.trunc((this.gcThreshold * 110) / 100) + 1;
  }

  propagate() {
    let current = this.queue;
    const numProp = Math.min(Math.trunc(this.solver.s.conflicts * DACK_FACTOR), this.table.size);
    for (let index = 0; index < numProp; index++) {
      const vv = getPresent(current);
      current = vv.next;
      if (vv.count < this.propagateLowWatermark && vv.glue !== 0) continue;
      this.addCc(vv.v1, vv.v2);
      this.remove(vv);
    }
  }

  private addCc(v1: number, v2: number) {
    const solver = this.solver;
    if (v2 >= solver.numVars) return;
    const manager = solver.manager;
    const sort = manager.sorts[solver.var2expr(v1)];
    if (sort !== manager.sorts[solver.var2expr(v2)] || !manager.isBvSort(sort)) return;
    solver.assertAckerman(v1, v2);
  }
}
