import { SmtInvariantError } from "../../../errors";

const BARRETT_DIVISOR = 1n << 851840n;

// V8 divides huge bigints of equal digit count by Burnikel-Ziegler, at times twenty times slower than Barrett on a dividend one digit longer.
const getQuotient = (dividend: bigint, divisor: bigint) =>
  divisor < BARRETT_DIVISOR
    ? dividend / divisor
    : dividend < 0n
      ? -(((-dividend << 64n) / divisor) >> 64n)
      : ((dividend << 64n) / divisor) >> 64n;

export const getGcd = (first: bigint, second: bigint) => {
  let left = first < 0n ? -first : first;
  let right = second < 0n ? -second : second;
  while (right !== 0n) {
    const remainder =
      right < BARRETT_DIVISOR ? left % right : left - getQuotient(left, right) * right;
    left = right;
    right = remainder;
  }
  return left;
};

const isBigInt = (value: bigint) => value <= -2147483648n || value > 2147483647n;

// Z3 sums a bignum's digits from the least significant one, which rounds unlike Number.
const getDouble = (value: bigint) => {
  if (!isBigInt(value)) return Number(value);
  let result = 0;
  let scale = 1;
  for (let rest = value < 0n ? -value : value; rest > 0n; rest >>= 32n) {
    result += scale * Number(rest & 0xffffffffn);
    scale *= 4294967296;
  }
  if (!(result >= 0)) result = 2 ** 64;
  return value < 0n ? -result : result;
};

export const getLcm = (first: bigint, second: bigint) => {
  if (second === 1n) return first;
  if (first === 1n || first === second) return second;
  const gcd = getGcd(first, second);
  if (gcd === first) return second;
  if (gcd === second) return first;
  return getQuotient(first, gcd) * second;
};

export const getEuclideanDiv = (dividend: bigint, divisor: bigint) => {
  const quotient = dividend / divisor;
  if (dividend >= 0n || quotient * divisor === dividend) return quotient;
  return divisor < 0n ? quotient + 1n : quotient - 1n;
};

export const getEuclideanMod = (dividend: bigint, divisor: bigint) => {
  const remainder = dividend % divisor;
  if (remainder >= 0n) return remainder;
  return divisor > 0n ? remainder + divisor : remainder - divisor;
};

const getIntRoot = (value: bigint, degree: number): bigint | undefined => {
  if (value < 0n) {
    if (degree % 2 === 0) return undefined;
    const root = getIntRoot(-value, degree);
    return root === undefined ? undefined : -root;
  }
  if (value < 2n || degree === 1) return value;
  const exponent = BigInt(degree);
  let low = 0n;
  let high = 1n;
  while (high ** exponent <= value) high *= 2n;
  while (high - low > 1n) {
    const mid = (low + high) / 2n;
    if (mid ** exponent <= value) low = mid;
    else high = mid;
  }
  return low ** exponent === value ? low : undefined;
};

const getIntSquareRoot = (value: bigint) => {
  if (value < 0n) return undefined;
  if (value < 2n) return value;
  const mod16 = Number(value & 15n);
  if (mod16 !== 0 && mod16 !== 1 && mod16 !== 4 && mod16 !== 9) return undefined;
  let low = 1n;
  let high = value;
  let lowSquare = 1n;
  while (true) {
    if (lowSquare === value) return low;
    const doubled = low * 2n;
    if (doubled > high) break;
    const doubledSquare = doubled * doubled;
    if (doubledSquare > value) {
      high = doubled;
      break;
    }
    low = doubled;
    lowSquare = doubledSquare;
  }
  while (true) {
    if (lowSquare === value) return low;
    if (low + 1n === high) return undefined;
    const mid = (high + low) / 2n;
    const midSquare = mid * mid;
    if (midSquare > value) high = mid;
    else {
      low = mid;
      lowSquare = midSquare;
    }
  }
};

export const getMultInverse = (value: bigint, bits: number) => {
  if (value === 1n) return 1n;
  if (value % 2n === 0n) return undefined;
  const modulus = 1n << BigInt(bits);
  let [oldRemainder, remainder] = [((value % modulus) + modulus) % modulus, modulus];
  let [oldCoefficient, coefficient] = [1n, 0n];
  while (remainder !== 0n) {
    const quotient = oldRemainder / remainder;
    [oldRemainder, remainder] = [remainder, oldRemainder - quotient * remainder];
    [oldCoefficient, coefficient] = [coefficient, oldCoefficient - quotient * coefficient];
  }
  return ((oldCoefficient % modulus) + modulus) % modulus;
};

const SMALL_LIMIT = 33554431;
const SMALL_LIMIT_BIG = 33554431n;

const getSmallGcd = (first: number, second: number) => {
  let left = first < 0 ? -first : first;
  let right = second < 0 ? -second : second;
  while (right !== 0) {
    const remainder = left % right;
    left = right;
    right = remainder;
  }
  return left;
};

export class Rational {
  static readonly zero = new Rational(0, 1, 0n, 1n);
  static readonly one = new Rational(1, 1, 1n, 1n);
  static readonly minusOne = new Rational(-1, 1, -1n, 1n);

  private constructor(
    private readonly smallNum: number,
    private readonly smallDen: number,
    private readonly bigNum: bigint,
    private readonly bigDen: bigint,
  ) {}

  get num(): bigint {
    return this.smallDen !== 0 ? BigInt(this.smallNum) : this.bigNum;
  }

  get den(): bigint {
    return this.smallDen !== 0 ? BigInt(this.smallDen) : this.bigDen;
  }

  private static fromSmallInt(value: number) {
    if (value === 0) return Rational.zero;
    if (value === 1) return Rational.one;
    if (value === -1) return Rational.minusOne;
    if (value >= -SMALL_LIMIT && value <= SMALL_LIMIT) return new Rational(value, 1, 0n, 1n);
    return new Rational(0, 0, BigInt(value), 1n);
  }

  private static fromSmallPair(num: number, den: number) {
    if (num === 0) return Rational.zero;
    if (den === 1) return Rational.fromSmallInt(num);
    if (num >= -SMALL_LIMIT && num <= SMALL_LIMIT && den <= SMALL_LIMIT)
      return new Rational(num, den, 0n, 1n);
    return new Rational(0, 0, BigInt(num), BigInt(den));
  }

  private static fromBigReduced(num: bigint, den: bigint) {
    if (num === 0n) return Rational.zero;
    if (den === 1n) {
      if (num === 1n) return Rational.one;
      if (num === -1n) return Rational.minusOne;
      if (num >= -SMALL_LIMIT_BIG && num <= SMALL_LIMIT_BIG)
        return new Rational(Number(num), 1, 0n, 1n);
      return new Rational(0, 0, num, 1n);
    }
    if (num >= -SMALL_LIMIT_BIG && num <= SMALL_LIMIT_BIG && den <= SMALL_LIMIT_BIG)
      return new Rational(Number(num), Number(den), 0n, 1n);
    return new Rational(0, 0, num, den);
  }

  static of(num: bigint, den = 1n) {
    if (den === 1n) return Rational.fromBigReduced(num, 1n);
    if (num === 0n) return Rational.zero;
    const sign = den < 0n ? -1n : 1n;
    const divisor = getGcd(num, den);
    return Rational.fromBigReduced(
      getQuotient(sign * num, divisor),
      getQuotient(sign * den, divisor),
    );
  }

  static fromDecimal(text: string) {
    const [whole, fraction = ""] = text.split(".");
    return Rational.of(BigInt(whole + fraction), 10n ** BigInt(fraction.length));
  }

  static fromNumber(value: number) {
    return Rational.fromSmallInt(value);
  }

  static fromDouble(value: number) {
    if (!Number.isFinite(value)) throw new SmtInvariantError(`${value} is not a rational number`);
    let den = 1n;
    let scaled = value;
    while (!Number.isInteger(scaled)) {
      scaled *= 2;
      den *= 2n;
    }
    return Rational.of(BigInt(scaled), den);
  }

  isZero() {
    return this.smallDen !== 0 && this.smallNum === 0;
  }

  isInt() {
    return this.smallDen === 1 || (this.smallDen === 0 && this.bigDen === 1n);
  }

  isPositive() {
    return this.smallDen !== 0 ? this.smallNum > 0 : this.bigNum > 0n;
  }

  isNegative() {
    return this.smallDen !== 0 ? this.smallNum < 0 : this.bigNum < 0n;
  }

  add(other: Rational) {
    if (this.isZero()) return other;
    if (other.isZero()) return this;
    if (this.smallDen === 1 && other.smallDen === 1)
      return Rational.fromSmallInt(this.smallNum + other.smallNum);
    if (this.smallDen !== 0 && other.smallDen !== 0) {
      if (this.smallDen === other.smallDen) {
        const num = this.smallNum + other.smallNum;
        if (num === 0) return Rational.zero;
        const divisor = getSmallGcd(num, this.smallDen);
        return Rational.fromSmallPair(num / divisor, this.smallDen / divisor);
      }
      const num = this.smallNum * other.smallDen + other.smallNum * this.smallDen;
      if (num === 0) return Rational.zero;
      const den = this.smallDen * other.smallDen;
      const divisor = getSmallGcd(num, den);
      return Rational.fromSmallPair(num / divisor, den / divisor);
    }
    if (this.isInt() && other.isInt()) return Rational.fromBigReduced(this.num + other.num, 1n);
    return this.linArithOp(other, false);
  }

  sub(other: Rational) {
    if (other.isZero()) return this;
    if (this === other) return Rational.zero;
    if (this.isZero()) return other.neg();
    if (this.smallDen === 1 && other.smallDen === 1)
      return Rational.fromSmallInt(this.smallNum - other.smallNum);
    if (this.smallDen !== 0 && other.smallDen !== 0) {
      if (this.smallDen === other.smallDen) {
        const num = this.smallNum - other.smallNum;
        if (num === 0) return Rational.zero;
        const divisor = getSmallGcd(num, this.smallDen);
        return Rational.fromSmallPair(num / divisor, this.smallDen / divisor);
      }
      const num = this.smallNum * other.smallDen - other.smallNum * this.smallDen;
      if (num === 0) return Rational.zero;
      const den = this.smallDen * other.smallDen;
      const divisor = getSmallGcd(num, den);
      return Rational.fromSmallPair(num / divisor, den / divisor);
    }
    if (this.isInt() && other.isInt()) return Rational.fromBigReduced(this.num - other.num, 1n);
    return this.linArithOp(other, true);
  }

  private linArithOp(other: Rational, isSub: boolean) {
    const thisNum = this.num;
    const thisDen = this.den;
    const otherNum = other.num;
    const otherDen = other.den;
    const gcd = getGcd(thisDen, otherDen);
    if (gcd === 1n) {
      const first = thisNum * otherDen;
      const second = otherNum * thisDen;
      return Rational.fromBigReduced(isSub ? first - second : first + second, thisDen * otherDen);
    }
    const thisScale = getQuotient(thisDen, gcd);
    const first = thisNum * getQuotient(otherDen, gcd);
    const second = otherNum * thisScale;
    const num = isSub ? first - second : first + second;
    const divisor = getGcd(num, gcd);
    const den = thisScale * otherDen;
    return divisor === 1n
      ? Rational.fromBigReduced(num, den)
      : Rational.fromBigReduced(getQuotient(num, divisor), getQuotient(den, divisor));
  }

  mul(other: Rational) {
    if (this.isZero() || other.isZero()) return Rational.zero;
    if (this === Rational.one) return other;
    if (other === Rational.one) return this;
    if (this === Rational.minusOne) return other.neg();
    if (other === Rational.minusOne) return this.neg();
    if (this.smallDen === 1 && other.smallDen === 1)
      return Rational.fromSmallInt(this.smallNum * other.smallNum);
    if (this.smallDen !== 0 && other.smallDen !== 0) {
      const num = this.smallNum * other.smallNum;
      const den = this.smallDen * other.smallDen;
      const divisor = getSmallGcd(num, den);
      return Rational.fromSmallPair(num / divisor, den / divisor);
    }
    if (this.isInt() && other.isInt()) return Rational.fromBigReduced(this.num * other.num, 1n);
    return this.ratMul(other);
  }

  private ratMul(other: Rational) {
    const thisNum = this.num;
    const thisDen = this.den;
    const otherNum = other.num;
    const otherDen = other.den;
    const denNumGcd = getGcd(thisDen, otherNum);
    const numDenGcd = getGcd(thisNum, otherDen);
    return Rational.fromBigReduced(
      getQuotient(thisNum, numDenGcd) * getQuotient(otherNum, denNumGcd),
      getQuotient(otherDen, numDenGcd) * getQuotient(thisDen, denNumGcd),
    );
  }

  div(other: Rational) {
    if (this.isZero()) return Rational.zero;
    if (other === Rational.one) return this;
    if (other === Rational.minusOne) return this.neg();
    if (this === other) return Rational.one;
    if (this.smallDen !== 0 && other.smallDen !== 0) {
      let num = this.smallNum * other.smallDen;
      let den = this.smallDen * other.smallNum;
      if (den < 0) {
        num = -num;
        den = -den;
      }
      const divisor = getSmallGcd(num, den);
      return Rational.fromSmallPair(num / divisor, den / divisor);
    }
    return Rational.of(this.num * other.den, this.den * other.num);
  }

  neg() {
    if (this.isZero()) return Rational.zero;
    if (this.smallDen !== 0) return Rational.fromSmallPair(-this.smallNum, this.smallDen);
    return Rational.fromBigReduced(-this.bigNum, this.bigDen);
  }

  abs() {
    return this.isNegative() ? this.neg() : this;
  }

  root(degree: number) {
    const num = getIntRoot(this.num, degree);
    const den = num === undefined ? undefined : getIntRoot(this.den, degree);
    return num === undefined || den === undefined ? undefined : Rational.of(num, den);
  }

  getSquareRoot() {
    const num = getIntSquareRoot(this.num);
    const den = num === undefined ? undefined : getIntSquareRoot(this.den);
    return num === undefined || den === undefined ? undefined : Rational.of(num, den);
  }

  pow(exponent: number) {
    return Rational.of(this.num ** BigInt(exponent), this.den ** BigInt(exponent));
  }

  isBig() {
    return this.smallDen === 0 && (isBigInt(this.bigNum) || isBigInt(this.bigDen));
  }

  compare(other: Rational) {
    if (this === other) return 0;
    if (this.smallDen !== 0 && other.smallDen !== 0) {
      const left = this.smallNum * other.smallDen;
      const right = other.smallNum * this.smallDen;
      return left < right ? -1 : left > right ? 1 : 0;
    }
    const left = this.num * other.den;
    const right = other.num * this.den;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  equals(other: Rational) {
    if (this === other) return true;
    if (this.smallDen !== 0 && other.smallDen !== 0)
      return this.smallNum === other.smallNum && this.smallDen === other.smallDen;
    if (this.smallDen !== 0 || other.smallDen !== 0) return false;
    return this.bigNum === other.bigNum && this.bigDen === other.bigDen;
  }

  floor() {
    if (this.smallDen === 1) return this;
    if (this.smallDen !== 0) {
      const quotient = Math.trunc(this.smallNum / this.smallDen);
      return Rational.fromSmallInt(this.smallNum < 0 ? quotient - 1 : quotient);
    }
    if (this.bigDen === 1n) return this;
    const quotient = this.bigNum / this.bigDen;
    return Rational.fromBigReduced(this.bigNum < 0n ? quotient - 1n : quotient, 1n);
  }

  ceil() {
    if (this.smallDen === 1) return this;
    if (this.smallDen !== 0) {
      const quotient = Math.trunc(this.smallNum / this.smallDen);
      return Rational.fromSmallInt(this.smallNum < 0 ? quotient : quotient + 1);
    }
    if (this.bigDen === 1n) return this;
    const quotient = this.bigNum / this.bigDen;
    return Rational.fromBigReduced(this.bigNum < 0n ? quotient : quotient + 1n, 1n);
  }

  toDouble() {
    if (this.smallDen !== 0) return this.smallNum / this.smallDen;
    return getDouble(this.bigNum) / getDouble(this.bigDen);
  }

  toString() {
    if (this.smallDen !== 0)
      return this.smallDen === 1 ? `${this.smallNum}` : `${this.smallNum}/${this.smallDen}`;
    return this.bigDen === 1n ? `${this.bigNum}` : `${this.bigNum}/${this.bigDen}`;
  }

  // V8 prints a bigint in hex in linear time, but in decimal in superlinear time.
  getKey() {
    if (this.smallDen !== 0)
      return this.smallDen === 1
        ? this.smallNum.toString(16)
        : `${this.smallNum.toString(16)}/${this.smallDen.toString(16)}`;
    return this.bigDen === 1n
      ? this.bigNum.toString(16)
      : `${this.bigNum.toString(16)}/${this.bigDen.toString(16)}`;
  }
}
