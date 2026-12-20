import { Rational } from "../rational";

export class Impq {
  static readonly zero = new Impq(Rational.zero, Rational.zero);

  constructor(
    readonly x: Rational,
    readonly y: Rational = Rational.zero,
  ) {}

  add(other: Impq) {
    if (other.x.isZero() && other.y.isZero()) return this;
    if (this.x.isZero() && this.y.isZero()) return other;
    return new Impq(
      this.x.add(other.x),
      this.y.isZero() && other.y.isZero() ? Rational.zero : this.y.add(other.y),
    );
  }

  sub(other: Impq) {
    if (other.x.isZero() && other.y.isZero()) return this;
    if (this === other) return Impq.zero;
    return new Impq(
      this.x.sub(other.x),
      this.y.isZero() && other.y.isZero() ? Rational.zero : this.y.sub(other.y),
    );
  }

  subMul(delta: Impq, coeff: Rational) {
    if (coeff.isZero() || (delta.x.isZero() && delta.y.isZero())) return this;
    return new Impq(
      this.x.sub(delta.x.mul(coeff)),
      this.y.isZero() && delta.y.isZero() ? Rational.zero : this.y.sub(delta.y.mul(coeff)),
    );
  }

  mul(coeff: Rational) {
    if (coeff === Rational.one) return this;
    if (coeff.isZero()) return Impq.zero;
    if (coeff === Rational.minusOne) return this.neg();
    return new Impq(this.x.mul(coeff), this.y.isZero() ? Rational.zero : this.y.mul(coeff));
  }

  div(coeff: Rational) {
    if (coeff === Rational.one) return this;
    if (coeff === Rational.minusOne) return this.neg();
    return new Impq(this.x.div(coeff), this.y.isZero() ? Rational.zero : this.y.div(coeff));
  }

  neg() {
    if (this.x.isZero() && this.y.isZero()) return Impq.zero;
    return new Impq(this.x.neg(), this.y.isZero() ? Rational.zero : this.y.neg());
  }

  compare(other: Impq) {
    if (this === other) return 0;
    const byX = this.x.compare(other.x);
    return byX !== 0 ? byX : this.y.compare(other.y);
  }

  equals(other: Impq) {
    return this === other || (this.x.equals(other.x) && this.y.equals(other.y));
  }

  isZero() {
    return this.x.isZero() && this.y.isZero();
  }

  isInt() {
    return this.y.isZero() && this.x.isInt();
  }

  floor() {
    if (!this.x.isInt()) return this.x.floor();
    return this.y.isNegative() ? this.x.sub(Rational.one) : this.x;
  }

  ceil() {
    if (!this.x.isInt()) return this.x.ceil();
    return this.y.isPositive() ? this.x.add(Rational.one) : this.x;
  }

  toString() {
    return this.y.isZero() ? this.x.toString() : `(${this.x}, ${this.y})`;
  }

  getKey() {
    return `${this.x.getKey()},${this.y.getKey()}`;
  }
}
