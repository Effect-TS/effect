import type { AstManager } from "./ast";
import { getPresent } from "../../../get-present";

export class RefVector {
  items: number[] = [];

  constructor(private manager: AstManager) {}

  get size() {
    return this.items.length;
  }

  private incRef(expr: number) {
    if (expr !== -1) this.manager.incRef(expr);
  }

  private decRef(expr: number) {
    if (expr !== -1) this.manager.decRef(expr);
  }

  push(expr: number) {
    this.incRef(expr);
    this.items.push(expr);
  }

  pushOwned(expr: number) {
    this.items.push(expr);
  }

  set(index: number, expr: number) {
    this.incRef(expr);
    this.decRef(this.items[index]);
    this.items[index] = expr;
  }

  setOwned(index: number, expr: number) {
    this.decRef(this.items[index]);
    this.items[index] = expr;
  }

  pop() {
    this.decRef(getPresent(this.items.pop()));
  }

  shrink(size: number) {
    const items = this.items;
    for (let index = size; index < items.length; index++) this.decRef(items[index]);
    if (items.length > size) items.length = size;
  }

  resize(size: number) {
    if (size < this.items.length) this.shrink(size);
    while (this.items.length < size) this.items.push(-1);
  }

  reset() {
    this.shrink(0);
  }
}
