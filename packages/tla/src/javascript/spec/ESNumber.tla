------------------------------ MODULE ESNumber ------------------------------
(***************************************************************************)
(* The ECMAScript Number type (IEEE 754 binary64, ECMA-262 §6.1.6.1) built *)
(* from 32-bit integers.                                                   *)
(*                                                                         *)
(* Every Number is a record [k, neg, i, m, e] in one canonical form, so    *)
(* = on Numbers is SameValue:                                              *)
(*   k = "int"    the integer i, -2^30 < i < 2^30; i = 0 is +0             *)
(*   k = "nzero"  -0                                                       *)
(*   k = "nan"    NaN                                                      *)
(*   k = "inf"    +Infinity or, when neg, -Infinity                        *)
(*   k = "fin"    any other finite value (-1)^neg * m * 2^e, where the     *)
(*                BigNat m is odd and below 2^53                           *)
(* Unused fields are FALSE, 0, or <<>>, except neg, which is TRUE for -0,  *)
(* -Infinity, and negative values. JS strings are sequences of UTF-16 code *)
(* units.                                                                  *)
(***************************************************************************)
EXTENDS Integers, Sequences, ESBigNat

MkNum(kind, neg, int, m, e) == [k |-> kind, neg |-> neg, i |-> int, m |-> m, e |-> e]

NaN == MkNum("nan", FALSE, 0, <<>>, 0)
PosInf == MkNum("inf", FALSE, 0, <<>>, 0)
NegInf == MkNum("inf", TRUE, 0, <<>>, 0)
PosZero == MkNum("int", FALSE, 0, <<>>, 0)
NegZero == MkNum("nzero", TRUE, 0, <<>>, 0)

IntLimit == 1073741824

NumIntNum(n) == MkNum("int", n < 0, n, <<>>, 0)

NumIntMax(a, b) == IF a > b THEN a ELSE b

NumIntAbs(n) == IF n < 0 THEN -n ELSE n

NumIsNaN(x) == x.k = "nan"

NumIsZero(x) == (x.k = "int" /\ x.i = 0) \/ x.k = "nzero"

NumIsFinite(x) == x.k \in {"int", "fin", "nzero"}

NumIsIntegral(x) == x.k \in {"int", "nzero"} \/ (x.k = "fin" /\ x.e >= 0)

\* Whether x is an odd integer, which canonical odd mantissas make cheap.
NumIsOddIntegral(x) == (x.k = "int" /\ x.i % 2 = 1) \/ (x.k = "fin" /\ x.e = 0)

\* The magnitude of a finite nonzero x is NumMag(x) * 2^NumExponent(x).
NumMag(x) == IF x.k = "int" THEN BNFromInt(NumIntAbs(x.i)) ELSE x.m

NumExponent(x) == IF x.k = "int" THEN 0 ELSE x.e

\* The exact value (-1)^neg * m * 2^e, which must be a double.
NumMakeNum(neg, m, e) ==
  IF m = <<>> THEN IF neg THEN NegZero ELSE PosZero
  ELSE LET zeros == BNTrailingZeros(m)
           odd == BNShiftRight(m, zeros)
           exponent == e + zeros
       IN IF exponent >= 0 /\ exponent + BNBitLength(odd) <= 30
          THEN LET value == BNToInt(odd) * 2 ^ exponent
               IN NumIntNum(IF neg THEN -value ELSE value)
          ELSE MkNum("fin", neg, 0, odd, exponent)

\* Rounds (-1)^neg * (m + t) * 2^e to precision bits, half to even, where t
\* is 0 if ~sticky and strictly between 0 and 1 otherwise. A sticky m must
\* lose at least two bits. Exponents run from minExp (below it values are
\* subnormal) to maxExp (above it they overflow to Infinity).
RoundBits(neg, m, e, sticky, precision, minExp, maxExp) ==
  LET top == e + BNBitLength(m) - 1
      ulp == NumIntMax(top, minExp) - precision + 1
      drop == ulp - e
      rounded ==
        IF drop <= 0 THEN <<m, e>>
        ELSE LET kept == BNShiftRight(m, drop)
                 isUp == BNTestBit(m, drop - 1)
                           /\ (sticky \/ BNLowBits(m, drop - 1) # <<>> \/ BNIsOdd(kept))
             IN <<IF isUp THEN BNAdd(kept, <<1>>) ELSE kept, ulp>>
  IN CASE m = <<>> -> IF neg THEN NegZero ELSE PosZero
       [] top > maxExp -> MkNum("inf", neg, 0, <<>>, 0)
       [] rounded[2] + BNBitLength(rounded[1]) - 1 > maxExp -> MkNum("inf", neg, 0, <<>>, 0)
       [] OTHER -> NumMakeNum(neg, rounded[1], rounded[2])

RoundDouble(neg, m, e, sticky) == RoundBits(neg, m, e, sticky, 53, -1022, 1023)

\* Rounds (-1)^neg * num / den * 2^e for nonzero num and den.
RoundRatio(neg, num, den, e) ==
  LET shift == NumIntMax(0, 55 + BNBitLength(den) - BNBitLength(num))
      division == BNDivMod(BNShiftLeft(num, shift), den)
  IN RoundDouble(neg, division[1], e - shift, division[2] # <<>>)

(***************************************************************************)
(* Conversions between Numbers and TLA+ integers.                          *)
(***************************************************************************)

NumFromInt(n) ==
  CASE -IntLimit < n /\ n < IntLimit -> NumIntNum(n)
    [] n = -2147483647 - 1 -> MkNum("fin", TRUE, 0, <<1>>, 31)
    [] OTHER -> NumMakeNum(n < 0, BNFromInt(NumIntAbs(n)), 0)

\* The Number nearest to (-1)^neg * m * 2^e.
NumFromBigNat(neg, m, e) == RoundDouble(neg, m, e, FALSE)

\* Whether x is an integer in -2^31..2^31-1, so NumToInt(x) is defined.
NumFitsInt(x) ==
  \/ x.k \in {"int", "nzero"}
  \/ x.k = "fin" /\ x.e >= 0 /\ BNBitLength(x.m) + x.e <= 31
  \/ x.k = "fin" /\ x.neg /\ x.m = <<1>> /\ x.e = 31

NumToInt(x) ==
  CASE x.k = "int" -> x.i
    [] x.k = "nzero" -> 0
    [] BNBitLength(x.m) + x.e = 32 -> -2147483647 - 1
    [] OTHER -> LET value == BNToInt(BNShiftLeft(x.m, x.e))
                IN IF x.neg THEN -value ELSE value

(***************************************************************************)
(* Number::unaryMinus, add, subtract, multiply, divide, remainder.         *)
(***************************************************************************)

NumUnaryMinus(x) ==
  CASE x.k = "int" -> IF x.i = 0 THEN NegZero ELSE NumIntNum(-x.i)
    [] x.k = "nzero" -> PosZero
    [] x.k = "nan" -> x
    [] OTHER -> [x EXCEPT !.neg = ~x.neg]

NumAbs(x) == IF x.neg THEN NumUnaryMinus(x) ELSE x

NumAdd(x, y) ==
  IF x.k = "int" /\ y.k = "int" THEN NumFromInt(x.i + y.i)
  ELSE CASE x.k = "nan" \/ y.k = "nan" -> NaN
         [] x.k = "inf" /\ y.k = "inf" -> IF x.neg = y.neg THEN x ELSE NaN
         [] x.k = "inf" -> x
         [] y.k = "inf" -> y
         [] NumIsZero(x) /\ NumIsZero(y) -> IF x.neg /\ y.neg THEN NegZero ELSE PosZero
         [] NumIsZero(x) -> y
         [] NumIsZero(y) -> x
         [] OTHER ->
              LET e == IF NumExponent(x) < NumExponent(y) THEN NumExponent(x) ELSE NumExponent(y)
                  a == BNShiftLeft(NumMag(x), NumExponent(x) - e)
                  b == BNShiftLeft(NumMag(y), NumExponent(y) - e)
                  order == BNCompare(a, b)
              IN CASE x.neg = y.neg -> RoundDouble(x.neg, BNAdd(a, b), e, FALSE)
                   [] order = 0 -> PosZero
                   [] order > 0 -> RoundDouble(x.neg, BNSub(a, b), e, FALSE)
                   [] OTHER -> RoundDouble(y.neg, BNSub(b, a), e, FALSE)

NumSubtract(x, y) == NumAdd(x, NumUnaryMinus(y))

NumMultiply(x, y) ==
  IF x.k = "int" /\ y.k = "int" /\ -32768 < x.i /\ x.i < 32768 /\ -32768 < y.i /\ y.i < 32768
  THEN IF x.i * y.i = 0 /\ (x.i < 0 \/ y.i < 0) THEN NegZero ELSE NumIntNum(x.i * y.i)
  ELSE LET neg == x.neg # y.neg
       IN CASE x.k = "nan" \/ y.k = "nan" -> NaN
            [] x.k = "inf" \/ y.k = "inf" ->
                 IF NumIsZero(x) \/ NumIsZero(y) THEN NaN ELSE MkNum("inf", neg, 0, <<>>, 0)
            [] NumIsZero(x) \/ NumIsZero(y) -> IF neg THEN NegZero ELSE PosZero
            [] OTHER -> RoundDouble(neg, BNMul(NumMag(x), NumMag(y)), NumExponent(x) + NumExponent(y), FALSE)

NumDivide(x, y) ==
  LET neg == x.neg # y.neg
  IN CASE x.k = "int" /\ y.k = "int" /\ y.i # 0 /\ x.i # 0 /\ x.i % NumIntAbs(y.i) = 0 ->
            LET quotient == NumIntAbs(x.i) \div NumIntAbs(y.i) IN NumIntNum(IF neg THEN -quotient ELSE quotient)
       [] x.k = "nan" \/ y.k = "nan" -> NaN
       [] x.k = "inf" /\ y.k = "inf" -> NaN
       [] x.k = "inf" -> MkNum("inf", neg, 0, <<>>, 0)
       [] y.k = "inf" -> IF neg THEN NegZero ELSE PosZero
       [] NumIsZero(y) -> IF NumIsZero(x) THEN NaN ELSE MkNum("inf", neg, 0, <<>>, 0)
       [] NumIsZero(x) -> IF neg THEN NegZero ELSE PosZero
       [] OTHER -> RoundRatio(neg, NumMag(x), NumMag(y), NumExponent(x) - NumExponent(y))

NumRemainder(n, d) ==
  CASE n.k = "nan" \/ d.k = "nan" \/ n.k = "inf" -> NaN
    [] d.k = "inf" -> n
    [] NumIsZero(d) -> NaN
    [] NumIsZero(n) -> n
    [] n.k = "int" /\ d.k = "int" ->
         LET remainder == NumIntAbs(n.i) % NumIntAbs(d.i)
         IN IF n.i < 0 THEN NumUnaryMinus(NumIntNum(remainder)) ELSE NumIntNum(remainder)
    [] OTHER ->
         LET e == IF NumExponent(n) < NumExponent(d) THEN NumExponent(n) ELSE NumExponent(d)
         IN NumMakeNum(n.neg, BNDivMod(BNShiftLeft(NumMag(n), NumExponent(n) - e),
                                    BNShiftLeft(NumMag(d), NumExponent(d) - e))[2], e)

(***************************************************************************)
(* Comparisons.                                                            *)
(***************************************************************************)

\* -1, 0, or 1 as |x| < |y|, |x| = |y|, or |x| > |y|, for finite nonzero x, y.
CompareMagnitude(x, y) ==
  LET topX == NumExponent(x) + BNBitLength(NumMag(x))
      topY == NumExponent(y) + BNBitLength(NumMag(y))
      e == IF NumExponent(x) < NumExponent(y) THEN NumExponent(x) ELSE NumExponent(y)
  IN CASE topX < topY -> -1
       [] topX > topY -> 1
       [] OTHER -> BNCompare(BNShiftLeft(NumMag(x), NumExponent(x) - e), BNShiftLeft(NumMag(y), NumExponent(y) - e))

\* -1, 0, or 1 as x < y, x = y, or x > y, for Numbers other than NaN.
NumCompare(x, y) ==
  LET rank(z) == CASE z.k = "inf" -> IF z.neg THEN -2 ELSE 2
                   [] NumIsZero(z) -> 0
                   [] OTHER -> IF z.neg THEN -1 ELSE 1
  IN CASE x.k = "int" /\ y.k = "int" -> IF x.i < y.i THEN -1 ELSE IF x.i > y.i THEN 1 ELSE 0
       [] rank(x) < rank(y) -> -1
       [] rank(x) > rank(y) -> 1
       [] rank(x) \in {-2, 0, 2} -> 0
       [] x.neg -> CompareMagnitude(y, x)
       [] OTHER -> CompareMagnitude(x, y)

\* Number::lessThan: TRUE, FALSE, or "undefined" when either is NaN.
NumLessThan(x, y) ==
  CASE x.k = "int" /\ y.k = "int" -> x.i < y.i
    [] x.k = "nan" \/ y.k = "nan" -> "undefined"
    [] OTHER -> NumCompare(x, y) < 0

NumEqual(x, y) == x.k # "nan" /\ y.k # "nan" /\ (x = y \/ (NumIsZero(x) /\ NumIsZero(y)))

NumSameValue(x, y) == x = y

NumSameValueZero(x, y) == x = y \/ (NumIsZero(x) /\ NumIsZero(y))

(***************************************************************************)
(* NumToInt32 and the other integer conversions of §7.1, and the bitwise and  *)
(* shift operators.                                                        *)
(***************************************************************************)

\* <<high, low>>, the 16-bit halves of NumToUint32(x).
Uint32Halves(x) ==
  CASE x.k = "int" -> <<(x.i \div 65536) % 65536, x.i % 65536>>
    [] x.k # "fin" -> <<0, 0>>
    [] x.e >= 32 -> <<0, 0>>
    [] OTHER ->
         LET truncated == IF x.e >= 0 THEN BNShiftLeft(x.m, x.e) ELSE BNShiftRight(x.m, -x.e)
             high == BNToInt(BNLowBits(BNShiftRight(truncated, 16), 16))
             low == BNToInt(BNLowBits(truncated, 16))
         IN CASE ~x.neg -> <<high, low>>
              [] low = 0 -> <<(65536 - high) % 65536, 0>>
              [] OTHER -> <<65535 - high, 65536 - low>>

Int32FromHalves(halves) ==
  IF halves[1] >= 32768 THEN (halves[1] - 65536) * 65536 + halves[2]
  ELSE halves[1] * 65536 + halves[2]

Uint32FromHalves(halves) ==
  IF halves[1] < 16384 THEN NumIntNum(halves[1] * 65536 + halves[2])
  ELSE NumMakeNum(FALSE, BNAdd(BNShiftLeft(BNFromInt(halves[1]), 16), BNFromInt(halves[2])), 0)

\* NumToInt32 and the narrower conversions return TLA+ integers; NumToUint32 can
\* exceed 2^31 - 1, so it returns a Number.
NumToInt32(x) == IF x.k = "int" THEN x.i ELSE Int32FromHalves(Uint32Halves(x))

NumToUint32(x) == IF x.k = "int" /\ x.i >= 0 THEN x ELSE Uint32FromHalves(Uint32Halves(x))

NumToUint16(x) == Uint32Halves(x)[2]

NumToInt16(x) == LET low == NumToUint16(x) IN IF low >= 32768 THEN low - 65536 ELSE low

NumToUint8(x) == NumToUint16(x) % 256

NumToInt8(x) == LET low == NumToUint8(x) IN IF low >= 128 THEN low - 256 ELSE low

NumToUint8Clamp(x) ==
  CASE x.k = "nan" \/ NumIsZero(x) \/ x.neg -> 0
    [] x.k = "int" -> IF x.i > 255 THEN 255 ELSE x.i
    [] x.k = "inf" \/ x.e >= 0 \/ BNBitLength(x.m) + x.e > 8 -> 255
    [] OTHER ->
         LET floor == BNToInt(BNShiftRight(x.m, -x.e))
             isHalf == BNTestBit(x.m, -x.e - 1)
             isAboveHalf == isHalf /\ BNLowBits(x.m, -x.e - 1) # <<>>
         IN CASE floor >= 255 -> 255
              [] isAboveHalf \/ (isHalf /\ floor % 2 = 1) -> floor + 1
              [] OTHER -> floor

ShiftCount(y) == Uint32Halves(y)[2] % 32

NumLeftShift(x, y) ==
  LET halves == Uint32Halves(x)
      count == ShiftCount(y)
      low == halves[2] * 2 ^ (count % 16)
  IN NumFromInt(Int32FromHalves(
       IF count >= 16 THEN <<low % 65536, 0>>
       ELSE <<(halves[1] * 2 ^ count + (low \div 65536)) % 65536, low % 65536>>))

NumSignedRightShift(x, y) ==
  LET count == ShiftCount(y)
  IN NumFromInt(IF count = 0 THEN NumToInt32(x) ELSE (NumToInt32(x) \div 2) \div 2 ^ (count - 1))

NumUnsignedRightShift(x, y) ==
  LET halves == Uint32Halves(x)
      count == ShiftCount(y)
  IN CASE count = 0 -> Uint32FromHalves(halves)
       [] count >= 16 -> NumIntNum(halves[1] \div 2 ^ (count - 16))
       [] OTHER -> NumFromInt(halves[1] * 2 ^ (16 - count) + halves[2] \div 2 ^ count)

NumBitwiseNOT(x) == NumFromInt(-1 - NumToInt32(x))

RECURSIVE BitwiseInt(_, _, _)
BitwiseInt(op, a, b) ==
  IF a = 0 /\ b = 0 THEN 0
  ELSE 2 * BitwiseInt(op, a \div 2, b \div 2)
         + CASE op = "and" -> (a % 2) * (b % 2)
             [] op = "or" -> IF (a % 2) + (b % 2) > 0 THEN 1 ELSE 0
             [] op = "xor" -> ((a % 2) + (b % 2)) % 2

NumBitwise(op, x, y) ==
  LET left == Uint32Halves(x)
      right == Uint32Halves(y)
  IN NumFromInt(Int32FromHalves(<<BitwiseInt(op, left[1], right[1]),
                                  BitwiseInt(op, left[2], right[2])>>))

NumBitwiseAND(x, y) == NumBitwise("and", x, y)

NumBitwiseXOR(x, y) == NumBitwise("xor", x, y)

NumBitwiseOR(x, y) == NumBitwise("or", x, y)

(***************************************************************************)
(* Math functions and NumToIntegerOrInfinity.                                 *)
(***************************************************************************)

\* For a nonintegral "fin" x, the integer part of |x|.
TruncatedMagnitude(x) == BNShiftRight(x.m, -x.e)

NumIsNonintegral(x) == x.k = "fin" /\ x.e < 0

MathTrunc(x) == IF NumIsNonintegral(x) THEN NumMakeNum(x.neg, TruncatedMagnitude(x), 0) ELSE x

MathFloor(x) ==
  CASE ~NumIsNonintegral(x) -> x
    [] x.neg -> NumMakeNum(TRUE, BNAdd(TruncatedMagnitude(x), <<1>>), 0)
    [] OTHER -> NumMakeNum(FALSE, TruncatedMagnitude(x), 0)

MathCeil(x) ==
  CASE ~NumIsNonintegral(x) -> x
    [] x.neg -> NumMakeNum(TRUE, TruncatedMagnitude(x), 0)
    [] OTHER -> NumMakeNum(FALSE, BNAdd(TruncatedMagnitude(x), <<1>>), 0)

\* Ties go toward +Infinity, and values in [-0.5, -0] round to -0.
MathRound(x) ==
  IF ~NumIsNonintegral(x) THEN x
  ELSE LET isHalf == BNTestBit(x.m, -x.e - 1)
           isAboveHalf == isHalf /\ BNLowBits(x.m, -x.e - 1) # <<>>
           isUp == IF x.neg THEN isAboveHalf ELSE isHalf
       IN NumMakeNum(x.neg, IF isUp THEN BNAdd(TruncatedMagnitude(x), <<1>>)
                                 ELSE TruncatedMagnitude(x), 0)

MathSign(x) ==
  CASE x.k = "nan" \/ NumIsZero(x) -> x
    [] x.neg -> NumIntNum(-1)
    [] OTHER -> NumIntNum(1)

MathAbs(x) == NumAbs(x)

MathMin2(x, y) ==
  CASE x.k = "nan" \/ y.k = "nan" -> NaN
    [] NumIsZero(x) /\ NumIsZero(y) -> IF x.neg \/ y.neg THEN NegZero ELSE PosZero
    [] OTHER -> IF NumCompare(y, x) < 0 THEN y ELSE x

MathMax2(x, y) ==
  CASE x.k = "nan" \/ y.k = "nan" -> NaN
    [] NumIsZero(x) /\ NumIsZero(y) -> IF x.neg /\ y.neg THEN NegZero ELSE PosZero
    [] OTHER -> IF NumCompare(y, x) > 0 THEN y ELSE x

RECURSIVE MathMinFrom(_, _)
MathMinFrom(numbers, i) ==
  IF i > Len(numbers) THEN PosInf ELSE MathMin2(numbers[i], MathMinFrom(numbers, i + 1))

RECURSIVE MathMaxFrom(_, _)
MathMaxFrom(numbers, i) ==
  IF i > Len(numbers) THEN NegInf ELSE MathMax2(numbers[i], MathMaxFrom(numbers, i + 1))

\* Math.min and Math.max of a sequence of Numbers.
MathMin(numbers) == MathMinFrom(numbers, 1)

MathMax(numbers) == MathMaxFrom(numbers, 1)

MathFround(x) ==
  IF x.k \in {"nan", "inf", "nzero"} \/ NumIsZero(x) THEN x
  ELSE RoundBits(x.neg, NumMag(x), NumExponent(x), FALSE, 24, -126, 127)

\* The Number nearest sqrt(m * 2^e) for a nonzero BigNat m.
SqrtBits(m, e) ==
  LET isOdd == e % 2 = 1
      even == IF isOdd THEN BNShiftLeft(m, 1) ELSE m
      shift == NumIntMax(0, (111 - BNBitLength(even)) \div 2)
      scaled == BNShiftLeft(even, 2 * shift)
      root == BNSqrt(scaled)
  IN RoundDouble(FALSE, root, (IF isOdd THEN e - 1 ELSE e) \div 2 - shift, BNMul(root, root) # scaled)

MathSqrt(x) ==
  CASE x.k = "nan" \/ NumIsZero(x) -> x
    [] x.neg -> NaN
    [] x.k = "inf" -> x
    [] OTHER -> SqrtBits(NumMag(x), NumExponent(x))

MathF16round(x) ==
  IF x.k \in {"nan", "inf", "nzero"} \/ NumIsZero(x) THEN x
  ELSE RoundBits(x.neg, NumMag(x), NumExponent(x), FALSE, 11, -14, 15)

\* The number of leading zero bits of NumToUint32(x).
MathClz32(x) ==
  LET halves == Uint32Halves(x)
  IN NumIntNum(IF halves[1] > 0 THEN 16 - BNIntBitLength(halves[1]) ELSE 32 - BNIntBitLength(halves[2]))

MathImul(x, y) ==
  LET toBigNat(halves) == BNAdd(BNShiftLeft(BNFromInt(halves[1]), 16), BNFromInt(halves[2]))
      product == BNLowBits(BNMul(toBigNat(Uint32Halves(x)), toBigNat(Uint32Halves(y))), 32)
  IN NumFromInt(Int32FromHalves(<<BNToInt(BNShiftRight(product, 16)), BNToInt(BNLowBits(product, 16))>>))

(***************************************************************************)
(* The binary64 encoding of a Number as two signed 32-bit words, high word *)
(* first, and IEEE 754 arithmetic as infix operators, for the port of      *)
(* V8's fdlibm below.                                                      *)
(***************************************************************************)

NumWords(x) ==
  CASE x.k = "nan" -> <<\h7FF80000, 0>>
    [] x.k = "inf" -> <<IF x.neg THEN \h7FF00000 - 2147483647 - 1 ELSE \h7FF00000, 0>>
    [] NumIsZero(x) -> <<IF x.neg THEN -2147483647 - 1 ELSE 0, 0>>
    [] OTHER ->
         LET m == NumMag(x)
             biased == NumIntMax(NumExponent(x) + BNBitLength(m) + 1022, 0)
             fraction == IF biased = 0 THEN BNShiftLeft(m, NumExponent(x) + 1074)
                         ELSE BNSub(BNShiftLeft(m, 53 - BNBitLength(m)), BNPow2(52))
             high == biased * \h100000 + BNToInt(BNShiftRight(fraction, 32))
             middle == BNToInt(BNShiftRight(BNLowBits(fraction, 32), 16))
         IN <<IF x.neg THEN high - 2147483647 - 1 ELSE high,
              (IF middle >= \h8000 THEN middle - \h10000 ELSE middle) * \h10000
                + BNToInt(BNLowBits(fraction, 16))>>

NumHighWord(x) == NumWords(x)[1]

NumWordMagnitude(word) == IF word < 0 THEN word + 2147483647 + 1 ELSE word

NumLowWord(x) == NumWords(x)[2]

NumFromWords(high, low) ==
  LET isNegative == high < 0
      bits == IF isNegative THEN high + 2147483647 + 1 ELSE high
      biased == bits \div \h100000
      fraction == BNAdd(BNShiftLeft(BNFromInt(bits % \h100000), 32),
                        BNAdd(BNShiftLeft(BNFromInt((low \div \h10000) % \h10000), 16),
                              BNFromInt(low % \h10000)))
  IN CASE biased = 2047 -> IF fraction = <<>> THEN MkNum("inf", isNegative, 0, <<>>, 0) ELSE NaN
       [] biased = 0 -> NumMakeNum(isNegative, fraction, -1074)
       [] OTHER -> NumMakeNum(isNegative, BNAdd(fraction, BNPow2(52)), biased - 1075)

\* The Number whose encoding is the four 16-bit pieces, most significant first.
NumFromPieces(pieces) ==
  LET signed(piece) == IF piece >= \h8000 THEN piece - \h10000 ELSE piece
  IN NumFromWords(signed(pieces[1]) * \h10000 + pieces[2], signed(pieces[3]) * \h10000 + pieces[4])

NumWithHighWord(x, high) == NumFromWords(high, NumLowWord(x))

NumWithLowWord(x, low) == NumFromWords(NumHighWord(x), low)

\* C's conversion of a double to int, for a value whose integer part fits.
NumTruncate(x) == IF NumIsZero(x) THEN 0 ELSE NumToInt(MathTrunc(x))

x \oplus y == NumAdd(x, y)

x \ominus y == NumSubtract(x, y)

x \otimes y == NumMultiply(x, y)

x \oslash y == NumDivide(x, y)

\* Math.hypot as V8's Torque builtin computes it: the Kahan sum of the
\* squares of each |number| / max, from i on.
RECURSIVE HypotSum(_, _, _, _, _)
HypotSum(numbers, max, i, sum, compensation) ==
  IF i > Len(numbers) THEN sum
  ELSE LET n == NumAbs(numbers[i]) \oslash max
           summand == (n \otimes n) \ominus compensation
           preliminary == sum \oplus summand
       IN HypotSum(numbers, max, i + 1, preliminary, (preliminary \ominus sum) \ominus summand)

MathHypot(numbers) ==
  LET max == MathMax(<<PosZero>> \o [i \in DOMAIN numbers |-> NumAbs(numbers[i])])
  IN CASE \E i \in DOMAIN numbers : numbers[i].k = "inf" -> PosInf
       [] \E i \in DOMAIN numbers : numbers[i].k = "nan" -> NaN
       [] NumIsZero(max) -> PosZero
       [] OTHER -> MathSqrt(HypotSum(numbers, max, 1, PosZero, PosZero)) \otimes max

(***************************************************************************)
(* The Math functions the spec leaves implementation-approximated, as V8   *)
(* computes them: a port of the fdlibm code in V8's src/base/ieee754.cc,   *)
(* C function for C function and operation for operation. These match V8  *)
(* on x64. V8 on arm64 fuses some a * b + c into one rounding, so there    *)
(* its results can differ in the last bit.                                 *)
(***************************************************************************)

FdlibmHalf == NumFromPieces(<<\h3FE0, \h0000, \h0000, \h0000>>)

FdlibmMinusHalf == NumFromPieces(<<\hBFE0, \h0000, \h0000, \h0000>>)

FdlibmTwo24 == NumFromPieces(<<\h4170, \h0000, \h0000, \h0000>>)

FdlibmTwo54 == NumFromPieces(<<\h4350, \h0000, \h0000, \h0000>>)

FdlibmTwo1023 == NumFromPieces(<<\h7FE0, \h0000, \h0000, \h0000>>)

FdlibmHuge == NumFromPieces(<<\h7E37, \hE43C, \h8800, \h759C>>)

FdlibmTiny == NumFromPieces(<<\h01A5, \h6E1F, \hC2F8, \hF359>>)

FdlibmPi == NumFromPieces(<<\h4009, \h21FB, \h5444, \h2D18>>)

FdlibmPio2Hi == NumFromPieces(<<\h3FF9, \h21FB, \h5444, \h2D18>>)

FdlibmPio2Lo == NumFromPieces(<<\h3C91, \hA626, \h3314, \h5C07>>)

FdlibmPio4Hi == NumFromPieces(<<\h3FE9, \h21FB, \h5444, \h2D18>>)

FdlibmLn2 == NumFromPieces(<<\h3FE6, \h2E42, \hFEFA, \h39EF>>)

FdlibmLn2Hi == NumFromPieces(<<\h3FE6, \h2E42, \hFEE0, \h0000>>)

FdlibmLn2Lo == NumFromPieces(<<\h3DEA, \h39EF, \h3579, \h3C76>>)

FdlibmInvln2 == NumFromPieces(<<\h3FF7, \h1547, \h652B, \h82FE>>)

FdlibmOThreshold == NumFromPieces(<<\h4086, \h2E42, \hFEFA, \h39EF>>)

FdlibmKcoshOverflow == NumFromPieces(<<\h4086, \h33CE, \h8FB9, \hF87D>>)

FdlibmArray(values) == [index \in 0..Len(values) - 1 |-> values[index + 1]]

FdlibmScalbn(x, n) == x \otimes NumFromWords((n + 1023) * \h100000, 0)

RemPio2TwoOverPi == FdlibmArray(<<
  \hA2F983, \h6E4E44, \h1529FC, \h2757D1, \hF534DD, \hC0DB62, \h95993C,
  \h439041, \hFE5163, \hABDEBB, \hC561B7, \h246E3A, \h424DD2, \hE00649,
  \h2EEA09, \hD1921C, \hFE1DEB, \h1CB129, \hA73EE8, \h8235F5, \h2EBB44,
  \h84E99C, \h7026B4, \h5F7E41, \h3991D6, \h398353, \h39F49C, \h845F8B,
  \hBDF928, \h3B1FF8, \h97FFDE, \h05980F, \hEF2F11, \h8B5A0A, \h6D1F6D,
  \h367ECF, \h27CB09, \hB74F46, \h3F669E, \h5FEA2D, \h7527BA, \hC7EBE5,
  \hF17B3D, \h0739F7, \h8A5292, \hEA6BFB, \h5FB11F, \h8D5D08, \h560330,
  \h46FC7B, \h6BABF0, \hCFBC20, \h9AF436, \h1DA9E3, \h91615E, \hE61B08,
  \h659985, \h5F14A0, \h68408D, \hFFD880, \h4D7327, \h310606, \h1556CA,
  \h73A8C9, \h60E27B, \hC08C6B>>)

RemPio2Npio2Hw == FdlibmArray(<<
  \h3FF921FB, \h400921FB, \h4012D97C, \h401921FB, \h401F6A7A, \h4022D97C,
  \h4025FDBB, \h402921FB, \h402C463A, \h402F6A7A, \h4031475C, \h4032D97C,
  \h40346B9C, \h4035FDBB, \h40378FDB, \h403921FB, \h403AB41B, \h403C463A,
  \h403DD85A, \h403F6A7A, \h40407E4C, \h4041475C, \h4042106C, \h4042D97C,
  \h4043A28C, \h40446B9C, \h404534AC, \h4045FDBB, \h4046C6CB, \h40478FDB,
  \h404858EB, \h404921FB>>)

RemPio2Invpio2 == NumFromPieces(<<\h3FE4, \h5F30, \h6DC9, \hC883>>)
RemPio2Pio21 == NumFromPieces(<<\h3FF9, \h21FB, \h5440, \h0000>>)
RemPio2Pio21t == NumFromPieces(<<\h3DD0, \hB461, \h1A62, \h6331>>)
RemPio2Pio22 == NumFromPieces(<<\h3DD0, \hB461, \h1A60, \h0000>>)
RemPio2Pio22t == NumFromPieces(<<\h3BA3, \h198A, \h2E03, \h7073>>)
RemPio2Pio23 == NumFromPieces(<<\h3BA3, \h198A, \h2E00, \h0000>>)
RemPio2Pio23t == NumFromPieces(<<\h397B, \h839A, \h2520, \h49C1>>)

KernelRemPio2InitJk == FdlibmArray(<<2, 3, 4, 6>>)

KernelRemPio2PIo2 == FdlibmArray(<<
  NumFromPieces(<<\h3FF9, \h21FB, \h4000, \h0000>>),
  NumFromPieces(<<\h3E74, \h442D, \h0000, \h0000>>),
  NumFromPieces(<<\h3CF8, \h4698, \h8000, \h0000>>),
  NumFromPieces(<<\h3B78, \hCC51, \h6000, \h0000>>),
  NumFromPieces(<<\h39F0, \h1B83, \h8000, \h0000>>),
  NumFromPieces(<<\h387A, \h2520, \h4000, \h0000>>),
  NumFromPieces(<<\h36E3, \h8222, \h8000, \h0000>>),
  NumFromPieces(<<\h3569, \hF31D, \h0000, \h0000>>)>>)

KernelRemPio2Twon24 == NumFromPieces(<<\h3E70, \h0000, \h0000, \h0000>>)
KernelRemPio2Eight == NumFromPieces(<<\h4020, \h0000, \h0000, \h0000>>)
KernelRemPio2Eighth == NumFromPieces(<<\h3FC0, \h0000, \h0000, \h0000>>)
KernelCosC1 == NumFromPieces(<<\h3FA5, \h5555, \h5555, \h554C>>)
KernelCosC2 == NumFromPieces(<<\hBF56, \hC16C, \h16C1, \h5177>>)
KernelCosC3 == NumFromPieces(<<\h3EFA, \h01A0, \h19CB, \h1590>>)
KernelCosC4 == NumFromPieces(<<\hBE92, \h7E4F, \h809C, \h52AD>>)
KernelCosC5 == NumFromPieces(<<\h3E21, \hEE9E, \hBDB4, \hB1C4>>)
KernelCosC6 == NumFromPieces(<<\hBDA8, \hFAE9, \hBE88, \h38D4>>)
KernelCosQxHigh == NumFromPieces(<<\h3FD2, \h0000, \h0000, \h0000>>)

KernelSinS1 == NumFromPieces(<<\hBFC5, \h5555, \h5555, \h5549>>)
KernelSinS2 == NumFromPieces(<<\h3F81, \h1111, \h1110, \hF8A6>>)
KernelSinS3 == NumFromPieces(<<\hBF2A, \h01A0, \h19C1, \h61D5>>)
KernelSinS4 == NumFromPieces(<<\h3EC7, \h1DE3, \h57B1, \hFE7D>>)
KernelSinS5 == NumFromPieces(<<\hBE5A, \hE5E6, \h8A2B, \h9CEB>>)
KernelSinS6 == NumFromPieces(<<\h3DE5, \hD93A, \h5ACF, \hD57C>>)

KernelTanT == FdlibmArray(<<
  NumFromPieces(<<\h3FD5, \h5555, \h5555, \h5563>>),
  NumFromPieces(<<\h3FC1, \h1111, \h1110, \hFE7A>>),
  NumFromPieces(<<\h3FAB, \hA1BA, \h1BB3, \h41FE>>),
  NumFromPieces(<<\h3F96, \h64F4, \h8406, \hD637>>),
  NumFromPieces(<<\h3F82, \h26E3, \hE96E, \h8493>>),
  NumFromPieces(<<\h3F6D, \h6D22, \hC956, \h0328>>),
  NumFromPieces(<<\h3F57, \hDBC8, \hFEE0, \h8315>>),
  NumFromPieces(<<\h3F43, \h44D8, \hF2F2, \h6501>>),
  NumFromPieces(<<\h3F30, \h26F7, \h1A8D, \h1068>>),
  NumFromPieces(<<\h3F14, \h7E88, \hA037, \h92A6>>),
  NumFromPieces(<<\h3F12, \hB80F, \h32F0, \hA7E9>>),
  NumFromPieces(<<\hBEF3, \h75CB, \hDB60, \h5373>>),
  NumFromPieces(<<\h3EFB, \h2A70, \h74BF, \h7AD4>>),
  NumFromPieces(<<\h3FF0, \h0000, \h0000, \h0000>>),
  NumFromPieces(<<\h3FE9, \h21FB, \h5444, \h2D18>>),
  NumFromPieces(<<\h3C81, \hA626, \h3314, \h5C07>>)>>)
KernelTanOne == KernelTanT[13]
KernelTanPio4 == KernelTanT[14]
KernelTanPio4lo == KernelTanT[15]

RECURSIVE KernelRemPio2Product(_, _, _, _, _, _)
KernelRemPio2Product(x, f, jx, i, j, fw) ==
  IF j > jx THEN fw
  ELSE KernelRemPio2Product(x, f, jx, i, j + 1, fw \oplus (x[j] \otimes f[(jx + i) - j]))

RECURSIVE KernelRemPio2Distill(_, _, _, _, _)
KernelRemPio2Distill(q, iq, i, j, z) ==
  IF j <= 0 THEN <<iq, z>>
  ELSE LET fw == NumFromInt(NumTruncate(KernelRemPio2Twon24 \otimes z))
       IN KernelRemPio2Distill(q, [iq EXCEPT ![i] = NumTruncate(z \ominus (FdlibmTwo24 \otimes fw))],
                               i + 1, j - 1, q[j - 1] \oplus fw)

RECURSIVE KernelRemPio2Complement(_, _, _, _)
KernelRemPio2Complement(iq, i, jz, carry) ==
  IF i >= jz THEN <<iq, carry>>
  ELSE LET j == iq[i]
       IN IF carry = 0
          THEN IF j # 0 THEN KernelRemPio2Complement([iq EXCEPT ![i] = \h1000000 - j], i + 1, jz, 1)
               ELSE KernelRemPio2Complement(iq, i + 1, jz, carry)
          ELSE KernelRemPio2Complement([iq EXCEPT ![i] = \hFFFFFF - j], i + 1, jz, carry)

RECURSIVE KernelRemPio2TermsNeeded(_, _, _)
KernelRemPio2TermsNeeded(iq, jk, k) ==
  IF jk >= k /\ iq[jk - k] = 0 THEN KernelRemPio2TermsNeeded(iq, jk, k + 1) ELSE k

RECURSIVE KernelRemPio2ChopZeros(_, _, _)
KernelRemPio2ChopZeros(iq, jz, q0) ==
  IF iq[jz] = 0 THEN KernelRemPio2ChopZeros(iq, jz - 1, q0 - 24) ELSE <<jz, q0>>

RECURSIVE KernelRemPio2Scale(_, _, _, _)
KernelRemPio2Scale(q, iq, i, fw) ==
  IF i < 0 THEN q
  ELSE KernelRemPio2Scale([q EXCEPT ![i] = fw \otimes NumFromInt(iq[i])], iq, i - 1,
                          fw \otimes KernelRemPio2Twon24)

RECURSIVE KernelRemPio2PIo2Product(_, _, _, _, _, _)
KernelRemPio2PIo2Product(q, i, jp, jz, k, fw) ==
  IF k <= jp /\ k <= jz - i
  THEN KernelRemPio2PIo2Product(q, i, jp, jz, k + 1, fw \oplus (KernelRemPio2PIo2[k] \otimes q[i + k]))
  ELSE fw

RECURSIVE KernelRemPio2SumDown(_, _, _)
KernelRemPio2SumDown(fq, i, fw) ==
  IF i < 0 THEN fw ELSE KernelRemPio2SumDown(fq, i - 1, fw \oplus fq[i])

RECURSIVE KernelRemPio2SumUp(_, _, _, _)
KernelRemPio2SumUp(fq, i, jz, fw) ==
  IF i > jz THEN fw ELSE KernelRemPio2SumUp(fq, i + 1, jz, fw \oplus fq[i])

RECURSIVE KernelRemPio2Recompute(_, _, _, _, _, _, _, _, _, _, _, _)
KernelRemPio2Recompute(x, prec, ipio2, jk, jp, jx, jv, q0, f, q, iq, jz) ==
  LET distilled == KernelRemPio2Distill(q, iq, 0, jz, q[jz])
      z1 == FdlibmScalbn(distilled[2], q0)
      z2 == z1 \ominus (KernelRemPio2Eight \otimes MathFloor(z1 \otimes KernelRemPio2Eighth))
      n1 == NumTruncate(z2)
      z3 == z2 \ominus NumFromInt(n1)
      head == distilled[1][jz - 1]
      split ==
        CASE q0 > 0 ->
               LET i == head \div 2 ^ (24 - q0)
                   rest == head - i * 2 ^ (24 - q0)
               IN <<n1 + i, [distilled[1] EXCEPT ![jz - 1] = rest], rest \div 2 ^ (23 - q0)>>
          [] q0 = 0 -> <<n1, distilled[1], head \div 2 ^ 23>>
          [] NumCompare(z3, FdlibmHalf) >= 0 -> <<n1, distilled[1], 2>>
          [] OTHER -> <<n1, distilled[1], 0>>
      ih == split[3]
      rounded ==
        IF ih > 0
        THEN LET complemented == KernelRemPio2Complement(split[2], 0, jz, 0)
                 carry == complemented[2]
                 masked == CASE q0 = 1 -> [complemented[1] EXCEPT ![jz - 1] = @ % \h800000]
                             [] q0 = 2 -> [complemented[1] EXCEPT ![jz - 1] = @ % \h400000]
                             [] OTHER -> complemented[1]
                 z4 == IF ih = 2 THEN NumIntNum(1) \ominus z3 ELSE z3
                 z5 == IF ih = 2 /\ carry # 0 THEN z4 \ominus FdlibmScalbn(NumIntNum(1), q0) ELSE z4
             IN <<split[1] + 1, masked, z5>>
        ELSE <<split[1], split[2], z3>>
      n == rounded[1]
      iq1 == rounded[2]
      z == rounded[3]
  IN IF NumIsZero(z) /\ \A i \in jk .. jz - 1 : iq1[i] = 0
     THEN LET k == KernelRemPio2TermsNeeded(iq1, jk, 1)
              f1 == [i \in DOMAIN f |-> IF jx + jz + 1 <= i /\ i <= jx + jz + k
                                        THEN NumFromInt(ipio2[jv + (i - jx)]) ELSE f[i]]
              q1 == [i \in DOMAIN q |-> IF jz + 1 <= i /\ i <= jz + k
                                        THEN KernelRemPio2Product(x, f1, jx, i, 0, PosZero) ELSE q[i]]
          IN KernelRemPio2Recompute(x, prec, ipio2, jk, jp, jx, jv, q0, f1, q1, iq1, jz + k)
     ELSE LET chopped ==
                IF NumIsZero(z)
                THEN LET zeros == KernelRemPio2ChopZeros(iq1, jz - 1, q0 - 24)
                     IN <<iq1, zeros[1], zeros[2]>>
                ELSE LET zs == FdlibmScalbn(z, -q0)
                     IN IF NumCompare(zs, FdlibmTwo24) >= 0
                        THEN LET fw == NumFromInt(NumTruncate(KernelRemPio2Twon24 \otimes zs))
                             IN <<[iq1 EXCEPT ![jz] = NumTruncate(zs \ominus (FdlibmTwo24 \otimes fw)),
                                              ![jz + 1] = NumTruncate(fw)],
                                  jz + 1, q0 + 24>>
                        ELSE <<[iq1 EXCEPT ![jz] = NumTruncate(zs)], jz, q0>>
              jzFinal == chopped[2]
              qFinal == KernelRemPio2Scale(q, chopped[1], jzFinal,
                                           FdlibmScalbn(NumIntNum(1), chopped[3]))
              fq == [i \in DOMAIN q |-> IF i <= jzFinal
                                        THEN KernelRemPio2PIo2Product(qFinal, jzFinal - i, jp, jzFinal, 0, PosZero)
                                        ELSE PosZero]
              y0 == KernelRemPio2SumDown(fq, jzFinal, PosZero)
              y1 == KernelRemPio2SumUp(fq, 1, jzFinal, fq[0] \ominus y0)
          IN CASE prec \in {1, 2} ->
                    <<n % 8, IF ih = 0 THEN y0 ELSE NumUnaryMinus(y0), IF ih = 0 THEN y1 ELSE NumUnaryMinus(y1)>>

KernelRemPio2(x, e0, nx, prec, ipio2) ==
  LET jk == KernelRemPio2InitJk[prec]
      jx == nx - 1
      jv == NumIntMax((e0 - 3) \div 24, 0)
      q0 == e0 - 24 * (jv + 1)
      m == jx + jk
      f == [i \in 0 .. 19 |-> CASE i > m -> PosZero
                                [] (jv - jx) + i < 0 -> PosZero
                                [] OTHER -> NumFromInt(ipio2[(jv - jx) + i])]
      q == [i \in 0 .. 19 |-> IF i <= jk THEN KernelRemPio2Product(x, f, jx, i, 0, PosZero) ELSE PosZero]
  IN KernelRemPio2Recompute(x, prec, ipio2, jk, jk, jx, jv, q0, f, q, [i \in 0 .. 19 |-> 0], jk)

RemPio2(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix <= \h3FE921FB -> <<0, x, PosZero>>
       [] ix < \h4002D97C ->
            IF hx > 0
            THEN LET z == x \ominus RemPio2Pio21
                 IN IF ix # \h3FF921FB
                    THEN LET y0 == z \ominus RemPio2Pio21t
                         IN <<1, y0, (z \ominus y0) \ominus RemPio2Pio21t>>
                    ELSE LET z1 == z \ominus RemPio2Pio22
                             y0 == z1 \ominus RemPio2Pio22t
                         IN <<1, y0, (z1 \ominus y0) \ominus RemPio2Pio22t>>
            ELSE LET z == x \oplus RemPio2Pio21
                 IN IF ix # \h3FF921FB
                    THEN LET y0 == z \oplus RemPio2Pio21t
                         IN <<-1, y0, (z \ominus y0) \oplus RemPio2Pio21t>>
                    ELSE LET z1 == z \oplus RemPio2Pio22
                             y0 == z1 \oplus RemPio2Pio22t
                         IN <<-1, y0, (z1 \ominus y0) \oplus RemPio2Pio22t>>
       [] ix <= \h413921FB ->
            LET t == NumAbs(x)
                n == NumTruncate((t \otimes RemPio2Invpio2) \oplus FdlibmHalf)
                fn == NumFromInt(n)
                r == t \ominus (fn \otimes RemPio2Pio21)
                w == fn \otimes RemPio2Pio21t
                j == ix \div \h100000
                exponentGap(y0) == j - ((NumHighWord(y0) \div \h100000) % \h800)
                reduced ==
                  IF n < 32 /\ ix # RemPio2Npio2Hw[n - 1] THEN <<r \ominus w, r, w>>
                  ELSE LET y0 == r \ominus w
                       IN IF exponentGap(y0) > 16
                          THEN LET w1 == fn \otimes RemPio2Pio22
                                   r1 == r \ominus w1
                                   w2 == (fn \otimes RemPio2Pio22t) \ominus ((r \ominus r1) \ominus w1)
                                   y1 == r1 \ominus w2
                               IN IF exponentGap(y1) > 49
                                  THEN LET w3 == fn \otimes RemPio2Pio23
                                           r2 == r1 \ominus w3
                                           w4 == (fn \otimes RemPio2Pio23t) \ominus ((r1 \ominus r2) \ominus w3)
                                       IN <<r2 \ominus w4, r2, w4>>
                                  ELSE <<y1, r1, w2>>
                          ELSE <<y0, r, w>>
                tail == (reduced[2] \ominus reduced[1]) \ominus reduced[3]
            IN IF hx < 0 THEN <<-n, NumUnaryMinus(reduced[1]), NumUnaryMinus(tail)>>
               ELSE <<n, reduced[1], tail>>
       [] ix >= \h7FF00000 -> <<0, x \ominus x, x \ominus x>>
       [] OTHER ->
            LET low == NumLowWord(x)
                e0 == (ix \div \h100000) - 1046
                z0 == NumWithHighWord(NumWithLowWord(PosZero, low), ix - e0 * \h100000)
                tx0 == NumFromInt(NumTruncate(z0))
                z1 == (z0 \ominus tx0) \otimes FdlibmTwo24
                tx1 == NumFromInt(NumTruncate(z1))
                z2 == (z1 \ominus tx1) \otimes FdlibmTwo24
                nx == CASE ~NumIsZero(z2) -> 3
                        [] ~NumIsZero(tx1) -> 2
                        [] OTHER -> 1
                result == KernelRemPio2(FdlibmArray(<<tx0, tx1, z2>>), e0, nx, 2, RemPio2TwoOverPi)
            IN IF hx < 0 THEN <<-result[1], NumUnaryMinus(result[2]), NumUnaryMinus(result[3])>>
               ELSE result

KernelCos(x, y) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN IF ix < \h3E400000 /\ NumTruncate(x) = 0 THEN NumIntNum(1)
     ELSE LET z == x \otimes x
              r == z \otimes (KernelCosC1 \oplus (z \otimes (KernelCosC2 \oplus (z \otimes (KernelCosC3
                     \oplus (z \otimes (KernelCosC4 \oplus (z \otimes (KernelCosC5 \oplus (z \otimes KernelCosC6))))))))))
          IN IF ix < \h3FD33333
             THEN NumIntNum(1) \ominus ((FdlibmHalf \otimes z) \ominus ((z \otimes r) \ominus (x \otimes y)))
             ELSE LET qx == IF ix > \h3FE90000 THEN KernelCosQxHigh ELSE NumFromWords(ix - \h00200000, 0)
                      iz == (FdlibmHalf \otimes z) \ominus qx
                      a == NumIntNum(1) \ominus qx
                  IN a \ominus (iz \ominus ((z \otimes r) \ominus (x \otimes y)))

KernelSin(x, y, iy) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN IF ix < \h3E400000 /\ NumTruncate(x) = 0 THEN x
     ELSE LET z == x \otimes x
              v == z \otimes x
              r == KernelSinS2 \oplus (z \otimes (KernelSinS3 \oplus (z \otimes (KernelSinS4
                     \oplus (z \otimes (KernelSinS5 \oplus (z \otimes KernelSinS6)))))))
          IN IF iy = 0 THEN x \oplus (v \otimes (KernelSinS1 \oplus (z \otimes r)))
             ELSE x \ominus (((z \otimes ((FdlibmHalf \otimes y) \ominus (v \otimes r))) \ominus y)
                             \ominus (v \otimes KernelSinS1))

KernelTan(x, y, iy) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN IF ix < \h3E300000 /\ NumTruncate(x) = 0
     THEN CASE ix = 0 /\ NumLowWord(x) = 0 /\ iy + 1 = 0 -> KernelTanOne \oslash NumAbs(x)
            [] iy = 1 -> x
            [] OTHER ->
                 LET w == x \oplus y
                     z == NumWithLowWord(w, 0)
                     v == y \ominus (z \ominus x)
                     a == NumUnaryMinus(KernelTanOne) \oslash w
                     t == NumWithLowWord(a, 0)
                     s == KernelTanOne \oplus (t \otimes z)
                 IN t \oplus (a \otimes (s \oplus (t \otimes v)))
     ELSE LET isLarge == ix >= \h3FE59428
              x1 == IF isLarge
                    THEN LET x0 == IF hx < 0 THEN NumUnaryMinus(x) ELSE x
                             y0 == IF hx < 0 THEN NumUnaryMinus(y) ELSE y
                         IN (KernelTanPio4 \ominus x0) \oplus (KernelTanPio4lo \ominus y0)
                    ELSE x
              y1 == IF isLarge THEN PosZero ELSE y
              z == x1 \otimes x1
              w == z \otimes z
              r == KernelTanT[1] \oplus (w \otimes (KernelTanT[3] \oplus (w \otimes (KernelTanT[5]
                     \oplus (w \otimes (KernelTanT[7] \oplus (w \otimes (KernelTanT[9]
                     \oplus (w \otimes KernelTanT[11])))))))))
              v == z \otimes (KernelTanT[2] \oplus (w \otimes (KernelTanT[4] \oplus (w \otimes (KernelTanT[6]
                     \oplus (w \otimes (KernelTanT[8] \oplus (w \otimes (KernelTanT[10]
                     \oplus (w \otimes KernelTanT[12]))))))))))
              s == z \otimes x1
              r1 == y1 \oplus (z \otimes ((s \otimes (r \oplus v)) \oplus y1))
              r2 == r1 \oplus (KernelTanT[0] \otimes s)
              w1 == x1 \oplus r2
          IN CASE isLarge ->
                    LET v1 == NumFromInt(iy)
                    IN NumFromInt(1 - ((((hx \div \h40000000) \div 2) % 2) * 2))
                         \otimes (v1 \ominus (NumIntNum(2) \otimes (x1 \ominus (((w1 \otimes w1) \oslash (w1 \oplus v1)) \ominus r2))))
               [] iy = 1 -> w1
               [] OTHER ->
                    LET z1 == NumWithLowWord(w1, 0)
                        v1 == r2 \ominus (z1 \ominus x1)
                        a == NumIntNum(-1) \oslash w1
                        t == NumWithLowWord(a, 0)
                        s1 == NumIntNum(1) \oplus (t \otimes z1)
                    IN t \oplus (a \otimes (s1 \oplus (t \otimes v1)))

MathCos(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix <= \h3FE921FB -> KernelCos(x, PosZero)
       [] ix >= \h7FF00000 -> x \ominus x
       [] OTHER ->
            LET reduced == RemPio2(x)
            IN CASE reduced[1] % 4 = 0 -> KernelCos(reduced[2], reduced[3])
                 [] reduced[1] % 4 = 1 -> NumUnaryMinus(KernelSin(reduced[2], reduced[3], 1))
                 [] reduced[1] % 4 = 2 -> NumUnaryMinus(KernelCos(reduced[2], reduced[3]))
                 [] OTHER -> KernelSin(reduced[2], reduced[3], 1)

MathSin(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix <= \h3FE921FB -> KernelSin(x, PosZero, 0)
       [] ix >= \h7FF00000 -> x \ominus x
       [] OTHER ->
            LET reduced == RemPio2(x)
            IN CASE reduced[1] % 4 = 0 -> KernelSin(reduced[2], reduced[3], 1)
                 [] reduced[1] % 4 = 1 -> KernelCos(reduced[2], reduced[3])
                 [] reduced[1] % 4 = 2 -> NumUnaryMinus(KernelSin(reduced[2], reduced[3], 1))
                 [] OTHER -> NumUnaryMinus(KernelCos(reduced[2], reduced[3]))

MathTan(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix <= \h3FE921FB -> KernelTan(x, PosZero, 1)
       [] ix >= \h7FF00000 -> x \ominus x
       [] OTHER ->
            LET reduced == RemPio2(x)
            IN KernelTan(reduced[2], reduced[3], 1 - (reduced[1] % 2) * 2)

AtanOneAndHalf == NumFromPieces(<<\h3FF8, \h0000, \h0000, \h0000>>)

AsinPS0 == NumFromPieces(<<\h3FC5, \h5555, \h5555, \h5555>>)
AsinPS1 == NumFromPieces(<<\hBFD4, \hD612, \h03EB, \h6F7D>>)
AsinPS2 == NumFromPieces(<<\h3FC9, \hC155, \h0E88, \h4455>>)
AsinPS3 == NumFromPieces(<<\hBFA4, \h8228, \hB568, \h8F3B>>)
AsinPS4 == NumFromPieces(<<\h3F49, \hEFE0, \h7501, \hB288>>)
AsinPS5 == NumFromPieces(<<\h3F02, \h3DE1, \h0DFD, \hF709>>)
AsinQS1 == NumFromPieces(<<\hC003, \h3A27, \h1C8A, \h2D4B>>)
AsinQS2 == NumFromPieces(<<\h4000, \h2AE5, \h9C59, \h8AC8>>)
AsinQS3 == NumFromPieces(<<\hBFE6, \h066C, \h1B8D, \h0159>>)
AsinQS4 == NumFromPieces(<<\h3FB3, \hB8C5, \hB12E, \h9282>>)

AsinRatio(t) ==
  (t \otimes (AsinPS0 \oplus t \otimes (AsinPS1 \oplus t \otimes (AsinPS2 \oplus t \otimes (AsinPS3 \oplus t \otimes (AsinPS4 \oplus t \otimes AsinPS5))))))
    \oslash (NumIntNum(1) \oplus t \otimes (AsinQS1 \oplus t \otimes (AsinQS2 \oplus t \otimes (AsinQS3 \oplus t \otimes AsinQS4))))

MathAcos(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix >= \h3FF00000 ->
            IF ix - \h3FF00000 = 0 /\ NumLowWord(x) = 0
            THEN IF hx > 0 THEN PosZero ELSE FdlibmPi \oplus NumIntNum(2) \otimes FdlibmPio2Lo
            ELSE NaN
       [] ix < \h3FE00000 ->
            IF ix <= \h3C600000 THEN FdlibmPio2Hi \oplus FdlibmPio2Lo
            ELSE LET z == x \otimes x
                     r == AsinRatio(z)
                 IN FdlibmPio2Hi \ominus (x \ominus (FdlibmPio2Lo \ominus x \otimes r))
       [] hx < 0 ->
            LET z == (NumIntNum(1) \oplus x) \otimes FdlibmHalf
                s == MathSqrt(z)
                r == AsinRatio(z)
                w == r \otimes s \ominus FdlibmPio2Lo
            IN FdlibmPi \ominus NumIntNum(2) \otimes (s \oplus w)
       [] OTHER ->
            LET z == (NumIntNum(1) \ominus x) \otimes FdlibmHalf
                s == MathSqrt(z)
                df == NumWithLowWord(s, 0)
                c == (z \ominus df \otimes df) \oslash (s \oplus df)
                r == AsinRatio(z)
                w == r \otimes s \oplus c
            IN NumIntNum(2) \otimes (df \oplus w)

MathAsin(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix >= \h3FF00000 ->
            IF ix - \h3FF00000 = 0 /\ NumLowWord(x) = 0
            THEN x \otimes FdlibmPio2Hi \oplus x \otimes FdlibmPio2Lo
            ELSE NaN
       [] ix < \h3FE00000 ->
            IF ix < \h3E400000 /\ NumCompare(FdlibmHuge \oplus x, NumIntNum(1)) = 1 THEN x
            ELSE LET t == IF ix < \h3E400000 THEN PosZero ELSE x \otimes x
                     w == AsinRatio(t)
                 IN x \oplus x \otimes w
       [] OTHER ->
            LET w == NumIntNum(1) \ominus NumAbs(x)
                t == w \otimes FdlibmHalf
                s == MathSqrt(t)
                result ==
                  IF ix >= \h3FEF3333
                  THEN FdlibmPio2Hi \ominus (NumIntNum(2) \otimes (s \oplus s \otimes (AsinRatio(t))) \ominus FdlibmPio2Lo)
                  ELSE LET f == NumWithLowWord(s, 0)
                           c == (t \ominus f \otimes f) \oslash (s \oplus f)
                           r == AsinRatio(t)
                           p2 == NumIntNum(2) \otimes s \otimes r \ominus (FdlibmPio2Lo \ominus NumIntNum(2) \otimes c)
                           q2 == FdlibmPio4Hi \ominus NumIntNum(2) \otimes f
                       IN FdlibmPio4Hi \ominus (p2 \ominus q2)
            IN IF hx > 0 THEN result ELSE NumUnaryMinus(result)

AtanAtanhi == <<NumFromPieces(<<\h3FDD, \hAC67, \h0561, \hBB4F>>),
                NumFromPieces(<<\h3FE9, \h21FB, \h5444, \h2D18>>),
                NumFromPieces(<<\h3FEF, \h730B, \hD281, \hF69B>>),
                NumFromPieces(<<\h3FF9, \h21FB, \h5444, \h2D18>>)>>

AtanAtanlo == <<NumFromPieces(<<\h3C7A, \h2B7F, \h222F, \h65E2>>),
                NumFromPieces(<<\h3C81, \hA626, \h3314, \h5C07>>),
                NumFromPieces(<<\h3C70, \h0788, \h7AF0, \hCBBD>>),
                NumFromPieces(<<\h3C91, \hA626, \h3314, \h5C07>>)>>

AtanAT == <<NumFromPieces(<<\h3FD5, \h5555, \h5555, \h550D>>),
            NumFromPieces(<<\hBFC9, \h9999, \h9998, \hEBC4>>),
            NumFromPieces(<<\h3FC2, \h4924, \h9200, \h83FF>>),
            NumFromPieces(<<\hBFBC, \h71C6, \hFE23, \h1671>>),
            NumFromPieces(<<\h3FB7, \h45CD, \hC54C, \h206E>>),
            NumFromPieces(<<\hBFB3, \hB0F2, \hAF74, \h9A6D>>),
            NumFromPieces(<<\h3FB1, \h0D66, \hA0D0, \h3D51>>),
            NumFromPieces(<<\hBFAD, \hDE2D, \h52DE, \hFD9A>>),
            NumFromPieces(<<\h3FA9, \h7B4B, \h2476, \h0DEB>>),
            NumFromPieces(<<\hBFA2, \hB444, \h2C6A, \h6C2F>>),
            NumFromPieces(<<\h3F90, \hAD3A, \hE322, \hDA11>>)>>

MathAtan(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix >= \h44100000 ->
            (CASE ix > \h7FF00000 \/ (ix = \h7FF00000 /\ NumLowWord(x) # 0) -> x \oplus x
               [] hx > 0 -> AtanAtanhi[4] \oplus AtanAtanlo[4]
               [] OTHER -> NumUnaryMinus(AtanAtanhi[4]) \ominus AtanAtanlo[4])
       [] ix < \h3FDC0000 /\ ix < \h3E400000 /\ NumCompare(FdlibmHuge \oplus x, NumIntNum(1)) = 1 -> x
       [] OTHER ->
            LET a == NumAbs(x)
                id == CASE ix < \h3FDC0000 -> -1
                        [] ix < \h3FF30000 -> IF ix < \h3FE60000 THEN 0 ELSE 1
                        [] OTHER -> IF ix < \h40038000 THEN 2 ELSE 3
                reduced == CASE id = -1 -> x
                             [] id = 0 -> (NumIntNum(2) \otimes a \ominus NumIntNum(1)) \oslash (NumIntNum(2) \oplus a)
                             [] id = 1 -> (a \ominus NumIntNum(1)) \oslash (a \oplus NumIntNum(1))
                             [] id = 2 -> (a \ominus AtanOneAndHalf) \oslash (NumIntNum(1) \oplus AtanOneAndHalf \otimes a)
                             [] OTHER -> NumIntNum(-1) \oslash a
                z == reduced \otimes reduced
                w == z \otimes z
                s1 == z \otimes (AtanAT[1] \oplus w \otimes (AtanAT[3] \oplus w \otimes (AtanAT[5] \oplus w \otimes (AtanAT[7] \oplus w \otimes (AtanAT[9] \oplus w \otimes AtanAT[11])))))
                s2 == w \otimes (AtanAT[2] \oplus w \otimes (AtanAT[4] \oplus w \otimes (AtanAT[6] \oplus w \otimes (AtanAT[8] \oplus w \otimes AtanAT[10]))))
            IN IF id < 0 THEN reduced \ominus reduced \otimes (s1 \oplus s2)
               ELSE LET result == AtanAtanhi[id + 1] \ominus ((reduced \otimes (s1 \oplus s2) \ominus AtanAtanlo[id + 1]) \ominus reduced)
                    IN IF hx < 0 THEN NumUnaryMinus(result) ELSE result

Atan2PiLo == NumFromPieces(<<\h3CA1, \hA626, \h3314, \h5C07>>)

MathAtan2(y, x) ==
  LET hx == NumHighWord(x)
      lx == NumLowWord(x)
      ix == NumWordMagnitude(hx)
      hy == NumHighWord(y)
      ly == NumLowWord(y)
      iy == NumWordMagnitude(hy)
      m == (IF hy < 0 THEN 1 ELSE 0) + (IF hx < 0 THEN 2 ELSE 0)
      k == (iy - ix) \div \h100000
      z == CASE k > 60 -> FdlibmPio2Hi \oplus FdlibmHalf \otimes Atan2PiLo
             [] hx < 0 /\ k < -60 -> PosZero
             [] OTHER -> MathAtan(NumAbs(y \oslash x))
      quadrant == IF k > 60 THEN m % 2 ELSE m
  IN CASE ix > \h7FF00000 \/ (ix = \h7FF00000 /\ lx # 0) \/ iy > \h7FF00000 \/ (iy = \h7FF00000 /\ ly # 0) ->
            x \oplus y
       [] hx = \h3FF00000 /\ lx = 0 -> MathAtan(y)
       [] iy = 0 /\ ly = 0 ->
            (CASE m \in {0, 1} -> y
               [] m = 2 -> FdlibmPi \oplus FdlibmTiny
               [] OTHER -> NumUnaryMinus(FdlibmPi) \ominus FdlibmTiny)
       [] ix = 0 /\ lx = 0 ->
            IF hy < 0 THEN NumUnaryMinus(FdlibmPio2Hi) \ominus FdlibmTiny ELSE FdlibmPio2Hi \oplus FdlibmTiny
       [] ix = \h7FF00000 ->
            IF iy = \h7FF00000
            THEN (CASE m = 0 -> FdlibmPio4Hi \oplus FdlibmTiny
                    [] m = 1 -> NumUnaryMinus(FdlibmPio4Hi) \ominus FdlibmTiny
                    [] m = 2 -> NumIntNum(3) \otimes FdlibmPio4Hi \oplus FdlibmTiny
                    [] OTHER -> NumIntNum(-3) \otimes FdlibmPio4Hi \ominus FdlibmTiny)
            ELSE (CASE m = 0 -> PosZero
                    [] m = 1 -> NegZero
                    [] m = 2 -> FdlibmPi \oplus FdlibmTiny
                    [] OTHER -> NumUnaryMinus(FdlibmPi) \ominus FdlibmTiny)
       [] iy = \h7FF00000 ->
            IF hy < 0 THEN NumUnaryMinus(FdlibmPio2Hi) \ominus FdlibmTiny ELSE FdlibmPio2Hi \oplus FdlibmTiny
       [] OTHER ->
            CASE quadrant = 0 -> z
              [] quadrant = 1 -> NumUnaryMinus(z)
              [] quadrant = 2 -> FdlibmPi \ominus (z \ominus Atan2PiLo)
              [] OTHER -> (z \ominus Atan2PiLo) \ominus FdlibmPi

CbrtB1 == 715094163
CbrtB2 == 696219795
CbrtP0 == NumFromPieces(<<\h3FFE, \h03E6, \h0F61, \hE692>>)
CbrtP1 == NumFromPieces(<<\hBFFE, \h28E0, \h92F0, \h2420>>)
CbrtP2 == NumFromPieces(<<\h3FF9, \hF160, \h4A49, \hD6C2>>)
CbrtP3 == NumFromPieces(<<\hBFE8, \h44CB, \hBEE7, \h51D9>>)
CbrtP4 == NumFromPieces(<<\h3FC2, \hB000, \hD4E4, \hEDD7>>)

MathCbrt(x) ==
  LET isNegative == NumHighWord(x) < 0
      hx == NumWordMagnitude(NumHighWord(x))
      low == NumLowWord(x)
      withSign(word) == IF isNegative THEN word - 2147483647 - 1 ELSE word
      rough ==
        IF hx < \h00100000
        THEN LET scaled == NumFromWords(\h43500000, 0) \otimes x
             IN NumFromWords(withSign(NumWordMagnitude(NumHighWord(scaled)) \div 3 + CbrtB2), 0)
        ELSE NumFromWords(withSign(hx \div 3 + CbrtB1), 0)
      r0 == (rough \otimes rough) \otimes (rough \oslash x)
      t1 == rough \otimes ((CbrtP0 \oplus r0 \otimes (CbrtP1 \oplus r0 \otimes CbrtP2))
                           \oplus ((r0 \otimes r0) \otimes r0) \otimes (CbrtP3 \oplus r0 \otimes CbrtP4))
      lowBits == NumLowWord(t1)
      t2 == IF lowBits < 0
            THEN NumFromWords(NumHighWord(t1) + 1, ((lowBits + 2147483647 + 1) \div \h40000000) * \h40000000)
            ELSE NumFromWords(NumHighWord(t1), ((lowBits \div \h40000000) % 2) * \h40000000 - 2147483647 - 1)
      s == t2 \otimes t2
      r1 == x \oslash s
      w == t2 \oplus t2
      r2 == (r1 \ominus t2) \oslash (w \oplus r1)
  IN CASE hx >= \h7FF00000 -> x \oplus x
       [] hx = 0 /\ low = 0 -> x
       [] OTHER -> t2 \oplus t2 \otimes r2

ExpHalF == <<NumFromPieces(<<\h3FE0, \h0000, \h0000, \h0000>>), NumFromPieces(<<\hBFE0, \h0000, \h0000, \h0000>>)>>
ExpUThreshold == NumFromPieces(<<\hC087, \h4910, \hD52D, \h3051>>)
ExpLn2HI == <<NumFromPieces(<<\h3FE6, \h2E42, \hFEE0, \h0000>>), NumFromPieces(<<\hBFE6, \h2E42, \hFEE0, \h0000>>)>>
ExpLn2LO == <<NumFromPieces(<<\h3DEA, \h39EF, \h3579, \h3C76>>), NumFromPieces(<<\hBDEA, \h39EF, \h3579, \h3C76>>)>>
ExpP1 == NumFromPieces(<<\h3FC5, \h5555, \h5555, \h553E>>)
ExpP2 == NumFromPieces(<<\hBF66, \hC16C, \h16BE, \hBD93>>)
ExpP3 == NumFromPieces(<<\h3F11, \h566A, \hAF25, \hDE2C>>)
ExpP4 == NumFromPieces(<<\hBEBB, \hBD41, \hC5D2, \h6BF1>>)
ExpP5 == NumFromPieces(<<\h3E66, \h3769, \h72BE, \hA4D0>>)
ExpE == NumFromPieces(<<\h4005, \hBF0A, \h8B14, \h5769>>)
ExpTwom1000 == NumFromPieces(<<\h0170, \h0000, \h0000, \h0000>>)
MathExp(x) ==
  LET highWord == NumHighWord(x)
      xsb == IF highWord < 0 THEN 1 ELSE 0
      hx == NumWordMagnitude(highWord)
      primary(r, hi, lo, k) ==
        LET t == r \otimes r
            twopk == IF k >= -1021 THEN NumFromWords(\h3FF00000 + k * \h100000, 0)
                     ELSE NumFromWords(\h3FF00000 + (k + 1000) * \h100000, 0)
            c == r \ominus (t \otimes (ExpP1 \oplus (t \otimes (ExpP2 \oplus (t \otimes (ExpP3 \oplus (t \otimes (ExpP4 \oplus (t \otimes ExpP5)))))))))
            y == NumIntNum(1) \ominus ((lo \ominus ((r \otimes c) \oslash (NumIntNum(2) \ominus c))) \ominus hi)
        IN CASE k = 0 -> NumIntNum(1) \ominus (((r \otimes c) \oslash (c \ominus NumIntNum(2))) \ominus r)
             [] k >= -1021 -> IF k = 1024 THEN (y \otimes NumIntNum(2)) \otimes FdlibmTwo1023 ELSE y \otimes twopk
             [] OTHER -> (y \otimes twopk) \otimes ExpTwom1000
      reduced ==
        CASE hx > \h3FD62E42 ->
               IF hx < \h3FF0A2B2
               THEN IF NumEqual(x, NumIntNum(1)) THEN ExpE
                    ELSE LET hi == x \ominus ExpLn2HI[xsb + 1]
                             lo == ExpLn2LO[xsb + 1]
                         IN primary(hi \ominus lo, hi, lo, 1 - xsb - xsb)
               ELSE LET k == NumTruncate((FdlibmInvln2 \otimes x) \oplus ExpHalF[xsb + 1])
                        t == NumFromInt(k)
                        hi == x \ominus (t \otimes ExpLn2HI[1])
                        lo == t \otimes ExpLn2LO[1]
                    IN primary(hi \ominus lo, hi, lo, k)
          [] hx < \h3E300000 ->
               IF NumCompare(FdlibmHuge \oplus x, NumIntNum(1)) > 0 THEN NumIntNum(1) \oplus x
               ELSE primary(x, PosZero, PosZero, 0)
          [] OTHER -> primary(x, PosZero, PosZero, 0)
  IN IF hx >= \h40862E42
     THEN CASE hx >= \h7FF00000 ->
                 IF hx % \h100000 # 0 \/ NumLowWord(x) # 0 THEN NaN
                 ELSE IF xsb = 0 THEN x ELSE PosZero
            [] NumCompare(x, FdlibmOThreshold) > 0 -> FdlibmHuge \otimes FdlibmHuge
            [] NumCompare(x, ExpUThreshold) < 0 -> ExpTwom1000 \otimes ExpTwom1000
            [] OTHER -> reduced
     ELSE reduced

Expm1Q1 == NumFromPieces(<<\hBFA1, \h1111, \h1111, \h10F4>>)
Expm1Q2 == NumFromPieces(<<\h3F5A, \h01A0, \h19FE, \h5585>>)
Expm1Q3 == NumFromPieces(<<\hBF14, \hCE19, \h9EAA, \hDBB7>>)
Expm1Q4 == NumFromPieces(<<\h3ED0, \hCFCA, \h86E6, \h5239>>)
Expm1Q5 == NumFromPieces(<<\hBE8A, \hFDB7, \h6E09, \hC32D>>)
Expm1MinusQuarter == NumFromPieces(<<\hBFD0, \h0000, \h0000, \h0000>>)
MathExpm1(x) ==
  LET highWord == NumHighWord(x)
      xsb == IF highWord < 0 THEN 1 ELSE 0
      hx == NumWordMagnitude(highWord)
      primary(r, c, k) ==
        LET hfx == FdlibmHalf \otimes r
            hxs == r \otimes hfx
            r1 == NumIntNum(1) \oplus (hxs \otimes (Expm1Q1 \oplus (hxs \otimes (Expm1Q2 \oplus (hxs \otimes (Expm1Q3 \oplus (hxs \otimes (Expm1Q4 \oplus (hxs \otimes Expm1Q5)))))))))
            t == NumIntNum(3) \ominus (r1 \otimes hfx)
            e == hxs \otimes ((r1 \ominus t) \oslash (NumIntNum(6) \ominus (r \otimes t)))
            twopk == NumFromWords(\h3FF00000 + k * \h100000, 0)
            e2 == ((r \otimes (e \ominus c)) \ominus c) \ominus hxs
        IN CASE k = 0 -> r \ominus ((r \otimes e) \ominus hxs)
             [] k = -1 -> (FdlibmHalf \otimes (r \ominus e2)) \ominus FdlibmHalf
             [] k = 1 ->
                  IF NumCompare(r, Expm1MinusQuarter) < 0
                  THEN NumIntNum(-2) \otimes (e2 \ominus (r \oplus FdlibmHalf))
                  ELSE NumIntNum(1) \oplus (NumIntNum(2) \otimes (r \ominus e2))
             [] k <= -2 \/ k > 56 ->
                  LET y == NumIntNum(1) \ominus (e2 \ominus r)
                      scaled == IF k = 1024 THEN (y \otimes NumIntNum(2)) \otimes FdlibmTwo1023 ELSE y \otimes twopk
                  IN scaled \ominus NumIntNum(1)
             [] k < 20 ->
                  LET t2 == NumWithHighWord(NumIntNum(1), \h3FF00000 - (\h200000 \div 2 ^ k))
                  IN (t2 \ominus (e2 \ominus r)) \otimes twopk
             [] OTHER ->
                  LET t2 == NumWithHighWord(NumIntNum(1), (\h3FF - k) * \h100000)
                  IN ((r \ominus (e2 \oplus t2)) \oplus NumIntNum(1)) \otimes twopk
      reduced ==
        CASE hx > \h3FD62E42 ->
               LET split ==
                     IF hx < \h3FF0A2B2
                     THEN IF xsb = 0 THEN [hi |-> x \ominus FdlibmLn2Hi, lo |-> FdlibmLn2Lo, k |-> 1]
                          ELSE [hi |-> x \oplus FdlibmLn2Hi, lo |-> NumUnaryMinus(FdlibmLn2Lo), k |-> -1]
                     ELSE LET k == NumTruncate((FdlibmInvln2 \otimes x) \oplus (IF xsb = 0 THEN FdlibmHalf ELSE FdlibmMinusHalf))
                              t == NumFromInt(k)
                          IN [hi |-> x \ominus (t \otimes FdlibmLn2Hi), lo |-> t \otimes FdlibmLn2Lo, k |-> k]
                   r == split.hi \ominus split.lo
               IN primary(r, (split.hi \ominus r) \ominus split.lo, split.k)
          [] hx < \h3C900000 -> x \ominus ((FdlibmHuge \oplus x) \ominus (FdlibmHuge \oplus x))
          [] OTHER -> primary(x, PosZero, 0)
  IN IF hx >= \h4043687A
     THEN CASE hx >= \h40862E42 /\ hx >= \h7FF00000 ->
                 IF hx % \h100000 # 0 \/ NumLowWord(x) # 0 THEN NaN
                 ELSE IF xsb = 0 THEN x ELSE NumIntNum(-1)
            [] hx >= \h40862E42 /\ NumCompare(x, FdlibmOThreshold) > 0 -> FdlibmHuge \otimes FdlibmHuge
            [] xsb # 0 /\ NumCompare(x \oplus FdlibmTiny, PosZero) < 0 -> FdlibmTiny \ominus NumIntNum(1)
            [] OTHER -> reduced
     ELSE reduced

MathCosh(x) ==
  LET highWord == NumHighWord(x)
      ix == NumWordMagnitude(highWord)
  IN CASE ix < \h3FD62E43 ->
            LET t == MathExpm1(NumAbs(x))
                w == NumIntNum(1) \oplus t
            IN IF ix < \h3C800000 THEN w ELSE NumIntNum(1) \oplus ((t \otimes t) \oslash (w \oplus w))
       [] ix < \h40360000 ->
            LET t == MathExp(NumAbs(x))
            IN (FdlibmHalf \otimes t) \oplus (FdlibmHalf \oslash t)
       [] ix < \h40862E42 -> FdlibmHalf \otimes MathExp(NumAbs(x))
       [] ~NumIsNaN(x) /\ NumCompare(NumAbs(x), FdlibmKcoshOverflow) <= 0 ->
            LET w == MathExp(FdlibmHalf \otimes NumAbs(x))
                t == FdlibmHalf \otimes w
            IN t \otimes w
       [] ix >= \h7FF00000 -> x \otimes x
       [] OTHER -> FdlibmHuge \otimes FdlibmHuge

SinhTwoM28 == NumFromPieces(<<\h3E30, \h0000, \h0000, \h0000>>)
SinhLogMaxd == NumFromPieces(<<\h4086, \h2E42, \h0000, \h0000>>)
SinhShuge == NumFromPieces(<<\h7FAC, \h7B1F, \h3CAC, \h7433>>)
MathSinh(x) ==
  LET h == IF ~NumIsNaN(x) /\ NumCompare(x, PosZero) < 0 THEN FdlibmMinusHalf ELSE FdlibmHalf
      ax == NumAbs(x)
  IN CASE ~NumIsNaN(ax) /\ NumCompare(ax, NumIntNum(22)) < 0 ->
            IF NumCompare(ax, SinhTwoM28) < 0 THEN x
            ELSE LET t == MathExpm1(ax)
                 IN IF NumCompare(ax, NumIntNum(1)) < 0
                    THEN h \otimes ((NumIntNum(2) \otimes t) \ominus ((t \otimes t) \oslash (t \oplus NumIntNum(1))))
                    ELSE h \otimes (t \oplus (t \oslash (t \oplus NumIntNum(1))))
       [] ~NumIsNaN(ax) /\ NumCompare(ax, SinhLogMaxd) < 0 -> h \otimes MathExp(ax)
       [] ~NumIsNaN(ax) /\ NumCompare(ax, FdlibmKcoshOverflow) <= 0 ->
            LET w == MathExp(FdlibmHalf \otimes ax)
                t == h \otimes w
            IN t \otimes w
       [] OTHER -> x \otimes SinhShuge

MathTanh(x) ==
  LET jx == NumHighWord(x)
      ix == NumWordMagnitude(jx)
      z == IF ix < \h40360000
           THEN IF ix >= \h3FF00000
                THEN LET t == MathExpm1(NumIntNum(2) \otimes NumAbs(x))
                     IN NumIntNum(1) \ominus (NumIntNum(2) \oslash (t \oplus NumIntNum(2)))
                ELSE LET t == MathExpm1(NumUnaryMinus(NumIntNum(2)) \otimes NumAbs(x))
                     IN NumUnaryMinus(t) \oslash (t \oplus NumIntNum(2))
           ELSE NumIntNum(1) \ominus FdlibmTiny
  IN CASE ix >= \h7FF00000 ->
            IF jx >= 0 THEN (NumIntNum(1) \oslash x) \oplus NumIntNum(1) ELSE (NumIntNum(1) \oslash x) \ominus NumIntNum(1)
       [] ix < \h3E300000 /\ NumCompare(FdlibmHuge \oplus x, NumIntNum(1)) > 0 -> x
       [] OTHER -> IF jx >= 0 THEN z ELSE NumUnaryMinus(z)

LogLg1 == NumFromPieces(<<\h3FE5, \h5555, \h5555, \h5593>>)

LogLg2 == NumFromPieces(<<\h3FD9, \h9999, \h9997, \hFA04>>)

LogLg3 == NumFromPieces(<<\h3FD2, \h4924, \h9422, \h9359>>)

LogLg4 == NumFromPieces(<<\h3FCC, \h71C5, \h1D8E, \h78AF>>)

LogLg5 == NumFromPieces(<<\h3FC7, \h4664, \h96CB, \h03DE>>)

LogLg6 == NumFromPieces(<<\h3FC3, \h9A09, \hD078, \hC69F>>)

LogLg7 == NumFromPieces(<<\h3FC2, \hF112, \hDF3E, \h5244>>)

LogThird == NumFromPieces(<<\h3FD5, \h5555, \h5555, \h5555>>)

Log1pTwoThirds == NumFromPieces(<<\h3FE5, \h5555, \h5555, \h5555>>)

Log2Ivln2hi == NumFromPieces(<<\h3FF7, \h1547, \h6520, \h0000>>)

Log2Ivln2lo == NumFromPieces(<<\h3DE7, \h05FC, \h2EEF, \hA200>>)

Log10Ivln10 == NumFromPieces(<<\h3FDB, \hCB7B, \h1526, \hE50E>>)

Log10Log102hi == NumFromPieces(<<\h3FD3, \h4413, \h509F, \h6000>>)

Log10Log102lo == NumFromPieces(<<\h3D59, \hFEF3, \h11F1, \h2B36>>)

Log(x0) ==
  LET hx0 == NumHighWord(x0)
      lx == NumLowWord(x0)
  IN CASE hx0 < \h00100000 /\ NumWordMagnitude(hx0) = 0 /\ lx = 0 -> NegInf
       [] hx0 < \h00100000 /\ hx0 < 0 -> NaN
       [] OTHER ->
            LET isSubnormal == hx0 < \h00100000
                x1 == IF isSubnormal THEN x0 \otimes FdlibmTwo54 ELSE x0
                hx1 == IF isSubnormal THEN NumHighWord(x1) ELSE hx0
                k1 == IF isSubnormal THEN -54 ELSE 0
            IN IF hx1 >= \h7FF00000 THEN x1 \oplus x1
               ELSE
                 LET k2 == k1 + ((hx1 \div \h100000) - 1023)
                     hx == hx1 % \h100000
                     i1 == IF hx + \h95F64 >= \h100000 THEN \h100000 ELSE 0
                     x == NumWithHighWord(x1, hx + (IF i1 = 0 THEN \h3FF00000 ELSE \h3FE00000))
                     k == k2 + (i1 \div \h100000)
                     f == x \ominus NumIntNum(1)
                 IN IF (2 + hx) % \h100000 < 3
                    THEN IF NumIsZero(f)
                         THEN IF k = 0 THEN PosZero
                              ELSE LET dk == NumFromInt(k)
                                   IN (dk \otimes FdlibmLn2Hi) \oplus (dk \otimes FdlibmLn2Lo)
                         ELSE LET R == (f \otimes f) \otimes (FdlibmHalf \ominus (LogThird \otimes f))
                              IN IF k = 0 THEN f \ominus R
                                 ELSE LET dk == NumFromInt(k)
                                      IN (dk \otimes FdlibmLn2Hi) \ominus ((R \ominus (dk \otimes FdlibmLn2Lo)) \ominus f)
                    ELSE
                      LET s == f \oslash (NumIntNum(2) \oplus f)
                          dk == NumFromInt(k)
                          z == s \otimes s
                          i == hx - \h6147A
                          w == z \otimes z
                          j == \h6B851 - hx
                          t1 == w \otimes (LogLg2 \oplus (w \otimes (LogLg4 \oplus (w \otimes LogLg6))))
                          t2 == z \otimes (LogLg1 \oplus (w \otimes (LogLg3 \oplus (w \otimes (LogLg5 \oplus (w \otimes LogLg7))))))
                          R == t2 \oplus t1
                      IN IF i >= 0 /\ j >= 0 /\ i + j > 0
                         THEN LET hfsq == (FdlibmHalf \otimes f) \otimes f
                              IN IF k = 0 THEN f \ominus (hfsq \ominus (s \otimes (hfsq \oplus R)))
                                 ELSE (dk \otimes FdlibmLn2Hi)
                                        \ominus ((hfsq \ominus ((s \otimes (hfsq \oplus R)) \oplus (dk \otimes FdlibmLn2Lo))) \ominus f)
                         ELSE IF k = 0 THEN f \ominus (s \otimes (f \ominus R))
                              ELSE (dk \otimes FdlibmLn2Hi)
                                     \ominus (((s \otimes (f \ominus R)) \ominus (dk \otimes FdlibmLn2Lo)) \ominus f)

MathLog1p(x) ==
  LET hx == NumHighWord(x)
      ax == NumWordMagnitude(hx)
      isReduced == hx < \h3FDA827A /\ (hx > 0 \/ hx <= -\h402D413C)
  IN CASE hx < \h3FDA827A /\ ax >= \h3FF00000 ->
            IF NumEqual(x, NumIntNum(-1)) THEN NegInf ELSE NaN
       [] hx < \h3FDA827A /\ ax < \h3E200000 ->
            IF NumCompare(FdlibmTwo54 \oplus x, PosZero) = 1 /\ ax < \h3C900000 THEN x
            ELSE x \ominus ((x \otimes x) \otimes FdlibmHalf)
       [] hx >= \h7FF00000 -> x \oplus x
       [] OTHER ->
            LET u1 == IF hx < \h43400000 THEN NumIntNum(1) \oplus x ELSE x
                hu1 == NumHighWord(u1)
                k1 == (hu1 \div \h100000) - 1023
                correction == IF hx < \h43400000
                      THEN (IF k1 > 0 THEN NumIntNum(1) \ominus (u1 \ominus x)
                            ELSE x \ominus (u1 \ominus NumIntNum(1))) \oslash u1
                      ELSE PosZero
                hu2 == hu1 % \h100000
                isLow == hu2 < \h6A09E
                u == NumWithHighWord(u1, hu2 + (IF isLow THEN \h3FF00000 ELSE \h3FE00000))
                k == IF isReduced THEN 0 ELSE IF isLow THEN k1 ELSE k1 + 1
                c == IF isReduced THEN PosZero ELSE correction
                hu == IF isReduced THEN 1 ELSE IF isLow THEN hu2 ELSE (\h00100000 - hu2) \div 4
                f == IF isReduced THEN x ELSE u \ominus NumIntNum(1)
                hfsq == (FdlibmHalf \otimes f) \otimes f
            IN IF hu = 0
               THEN IF NumIsZero(f)
                    THEN IF k = 0 THEN PosZero
                         ELSE (NumFromInt(k) \otimes FdlibmLn2Hi) \oplus (c \oplus (NumFromInt(k) \otimes FdlibmLn2Lo))
                    ELSE LET R == hfsq \otimes (NumIntNum(1) \ominus (Log1pTwoThirds \otimes f))
                         IN IF k = 0 THEN f \ominus R
                            ELSE (NumFromInt(k) \otimes FdlibmLn2Hi)
                                   \ominus ((R \ominus ((NumFromInt(k) \otimes FdlibmLn2Lo) \oplus c)) \ominus f)
               ELSE
                 LET s == f \oslash (NumIntNum(2) \oplus f)
                     z == s \otimes s
                     R == z \otimes (LogLg1 \oplus (z \otimes (LogLg2 \oplus (z \otimes (LogLg3
                            \oplus (z \otimes (LogLg4 \oplus (z \otimes (LogLg5 \oplus (z \otimes (LogLg6
                            \oplus (z \otimes LogLg7))))))))))))
                 IN IF k = 0 THEN f \ominus (hfsq \ominus (s \otimes (hfsq \oplus R)))
                    ELSE (NumFromInt(k) \otimes FdlibmLn2Hi)
                           \ominus ((hfsq \ominus ((s \otimes (hfsq \oplus R))
                                     \oplus ((NumFromInt(k) \otimes FdlibmLn2Lo) \oplus c))) \ominus f)

KLog1p(f) ==
  LET s == f \oslash (NumIntNum(2) \oplus f)
      z == s \otimes s
      w == z \otimes z
      t1 == w \otimes (LogLg2 \oplus (w \otimes (LogLg4 \oplus (w \otimes LogLg6))))
      t2 == z \otimes (LogLg1 \oplus (w \otimes (LogLg3 \oplus (w \otimes (LogLg5 \oplus (w \otimes LogLg7))))))
      R == t2 \oplus t1
      hfsq == (FdlibmHalf \otimes f) \otimes f
  IN s \otimes (hfsq \oplus R)

Log2(x0) ==
  LET hx0 == NumHighWord(x0)
      lx == NumLowWord(x0)
  IN CASE hx0 < \h00100000 /\ NumWordMagnitude(hx0) = 0 /\ lx = 0 -> NegInf
       [] hx0 < \h00100000 /\ hx0 < 0 -> NaN
       [] OTHER ->
            LET isSubnormal == hx0 < \h00100000
                x1 == IF isSubnormal THEN x0 \otimes FdlibmTwo54 ELSE x0
                hx1 == IF isSubnormal THEN NumHighWord(x1) ELSE hx0
                k1 == IF isSubnormal THEN -54 ELSE 0
            IN CASE hx1 >= \h7FF00000 -> x1 \oplus x1
                 [] hx1 = \h3FF00000 /\ lx = 0 -> PosZero
                 [] OTHER ->
                      LET k2 == k1 + ((hx1 \div \h100000) - 1023)
                          hx == hx1 % \h100000
                          i == IF hx + \h95F64 >= \h100000 THEN \h100000 ELSE 0
                          x == NumWithHighWord(x1, hx + (IF i = 0 THEN \h3FF00000 ELSE \h3FE00000))
                          k == k2 + (i \div \h100000)
                          y == NumFromInt(k)
                          f == x \ominus NumIntNum(1)
                          hfsq == (FdlibmHalf \otimes f) \otimes f
                          r == KLog1p(f)
                          hi == NumWithLowWord(f \ominus hfsq, 0)
                          lo == ((f \ominus hi) \ominus hfsq) \oplus r
                          valHi1 == hi \otimes Log2Ivln2hi
                          valLo1 == ((lo \oplus hi) \otimes Log2Ivln2lo) \oplus (lo \otimes Log2Ivln2hi)
                          w == y \oplus valHi1
                          valLo == valLo1 \oplus ((y \ominus w) \oplus valHi1)
                          valHi == w
                      IN valLo \oplus valHi

Log10(x0) ==
  LET hx0 == NumHighWord(x0)
      lx0 == NumLowWord(x0)
  IN CASE hx0 < \h00100000 /\ NumWordMagnitude(hx0) = 0 /\ lx0 = 0 -> NegInf
       [] hx0 < \h00100000 /\ hx0 < 0 -> NaN
       [] OTHER ->
            LET isSubnormal == hx0 < \h00100000
                x1 == IF isSubnormal THEN x0 \otimes FdlibmTwo54 ELSE x0
                hx1 == IF isSubnormal THEN NumHighWord(x1) ELSE hx0
                lx == IF isSubnormal THEN NumLowWord(x1) ELSE lx0
                k1 == IF isSubnormal THEN -54 ELSE 0
            IN CASE hx1 >= \h7FF00000 -> x1 \oplus x1
                 [] hx1 = \h3FF00000 /\ lx = 0 -> PosZero
                 [] OTHER ->
                      LET k == k1 + ((hx1 \div \h100000) - 1023)
                          i == IF k < 0 THEN 1 ELSE 0
                          hx == (hx1 % \h100000) + (\h3FF - i) * \h100000
                          y == NumFromInt(k + i)
                          x == NumFromWords(hx, lx)
                          z == (y \otimes Log10Log102lo) \oplus (Log10Ivln10 \otimes Log(x))
                      IN z \oplus (y \otimes Log10Log102hi)

MathAcosh(x) ==
  LET hx == NumHighWord(x)
      lx == NumLowWord(x)
  IN CASE hx < \h3FF00000 -> NaN
       [] hx >= \h41B00000 ->
            IF hx >= \h7FF00000 THEN x \oplus x ELSE Log(x) \oplus FdlibmLn2
       [] hx - \h3FF00000 = 0 /\ lx = 0 -> PosZero
       [] hx > \h40000000 ->
            LET t == x \otimes x
            IN Log((NumIntNum(2) \otimes x) \ominus (NumIntNum(1) \oslash (x \oplus MathSqrt(t \ominus NumIntNum(1)))))
       [] OTHER ->
            LET t == x \ominus NumIntNum(1)
            IN MathLog1p(t \oplus MathSqrt((NumIntNum(2) \otimes t) \oplus (t \otimes t)))

MathAsinh(x) ==
  LET hx == NumHighWord(x)
      ix == NumWordMagnitude(hx)
  IN CASE ix >= \h7FF00000 -> x \oplus x
       [] ix < \h3E300000 /\ NumCompare(FdlibmHuge \oplus x, NumIntNum(1)) = 1 -> x
       [] OTHER ->
            LET w == CASE ix > \h41B00000 -> Log(NumAbs(x)) \oplus FdlibmLn2
                       [] ix > \h40000000 ->
                            LET t == NumAbs(x)
                            IN Log((NumIntNum(2) \otimes t)
                                   \oplus (NumIntNum(1) \oslash (MathSqrt((x \otimes x) \oplus NumIntNum(1)) \oplus t)))
                       [] OTHER ->
                            LET t == x \otimes x
                            IN MathLog1p(NumAbs(x) \oplus (t \oslash (NumIntNum(1) \oplus MathSqrt(NumIntNum(1) \oplus t))))
            IN IF hx > 0 THEN w ELSE NumUnaryMinus(w)

MathAtanh(x0) ==
  LET hx == NumHighWord(x0)
      lx == NumLowWord(x0)
      ix == NumWordMagnitude(hx)
  IN CASE (IF lx = 0 \/ ix % 2 = 1 THEN ix ELSE ix + 1) > \h3FF00000 -> NaN
       [] ix = \h3FF00000 -> IF NumCompare(x0, PosZero) = 1 THEN PosInf ELSE NegInf
       [] ix < \h3E300000 /\ NumCompare(FdlibmHuge \oplus x0, PosZero) = 1 -> x0
       [] OTHER ->
            LET x == NumWithHighWord(x0, ix)
                t == IF ix < \h3FE00000
                     THEN LET t1 == x \oplus x
                          IN FdlibmHalf \otimes MathLog1p(t1 \oplus ((t1 \otimes x) \oslash (NumIntNum(1) \ominus x)))
                     ELSE FdlibmHalf \otimes MathLog1p((x \oplus x) \oslash (NumIntNum(1) \ominus x))
            IN IF hx >= 0 THEN t ELSE NumUnaryMinus(t)

MathLogarithm(f, x) ==
  CASE f = "log" -> Log(x)
    [] f = "log2" -> Log2(x)
    [] OTHER -> Log10(x)

(***************************************************************************)
(* Number::exponentiate (§6.1.6.1.3). Integer powers are computed exactly  *)
(* when they have at most 2200 bits. Other powers are 2^(y * log2 x) in    *)
(* fixed point with Ziv's rounding test, so they are correctly rounded.    *)
(* A fixed-point real r at precision p is the BigNat floor(r * 2^p), and a *)
(* signed one is <<neg, magnitude>>.                                       *)
(***************************************************************************)

\* The sum of term_k / (2k + 1) from index on, where term_{k+1} is
\* term_k * square: atanh(z) for term_0 = z and square = z^2.
RECURSIVE AtanhSeries(_, _, _, _, _)
AtanhSeries(term, square, index, precision, sum) ==
  IF term = <<>> THEN sum
  ELSE AtanhSeries(BNShiftRight(BNMul(term, square), precision), square, index + 1, precision,
                   BNAdd(sum, BNDivModSmall(term, 2 * index + 1)[1]))

\* ln(u) = 2 * atanh((u - 1) / (u + 1)).
FixedLn(u, precision) ==
  LET one == BNPow2(precision)
      isNegative == BNCompare(u, one) < 0
      difference == IF isNegative THEN BNSub(one, u) ELSE BNSub(u, one)
      z == BNDivMod(BNShiftLeft(difference, precision), BNAdd(u, one))[1]
  IN <<isNegative,
       BNShiftLeft(AtanhSeries(z, BNShiftRight(BNMul(z, z), precision), 0, precision, <<>>), 1)>>

FixedLn2(precision) == FixedLn(BNPow2(precision + 1), precision)[2]

\* The sum of term_k from index on, where term_{k+1} is term_k * w / (k + 1).
RECURSIVE ExpSeries(_, _, _, _, _)
ExpSeries(term, w, index, precision, sum) ==
  IF term = <<>> THEN sum
  ELSE ExpSeries(BNDivModSmall(BNShiftRight(BNMul(term, w), precision), index)[1],
                 w, index + 1, precision, BNAdd(sum, term))

SignedAdd(a, b) ==
  CASE a[1] = b[1] -> <<a[1], BNAdd(a[2], b[2])>>
    [] BNCompare(a[2], b[2]) >= 0 -> <<a[1], BNSub(a[2], b[2])>>
    [] OTHER -> <<b[1], BNSub(b[2], a[2])>>

\* 2^t for a signed fixed-point t at precision p, as <<m, k>> with 2^t about
\* m * 2^(k - p) and m in [2^p, 2^(p + 1)), given ln 2 at precision p.
FixedPow2(t, ln2, p) ==
  LET whole == BNShiftRight(t[2], p)
      fraction == BNLowBits(t[2], p)
      f == IF t[1] /\ fraction # <<>> THEN BNSub(BNPow2(p), fraction) ELSE fraction
  IN <<ExpSeries(BNPow2(p), BNShiftRight(BNMul(f, ln2), p), 1, p, <<>>),
       CASE ~t[1] -> BNToInt(whole)
         [] fraction = <<>> -> -BNToInt(whole)
         [] OTHER -> -BNToInt(whole) - 1>>

\* <<isExact, result>> for |base|^exponent with the sign neg, where isExact
\* says the error bound rounds to the result.
PowApproximation(neg, base, exponent, precision) ==
  LET one == BNPow2(precision)
      length == BNBitLength(NumMag(base))
      \* |base| = u * 2^power with u in [1/sqrt(2), sqrt(2)).
      isHigh == BNCompare(BNMul(NumMag(base), NumMag(base)), BNPow2(2 * length - 1)) >= 0
      power == NumExponent(base) + length - (IF isHigh THEN 0 ELSE 1)
      u == BNShiftLeft(NumMag(base), precision - length + (IF isHigh THEN 0 ELSE 1))
      ln2 == FixedLn2(precision)
      lnU == FixedLn(u, precision)
      log2 == SignedAdd(<<power < 0, BNShiftLeft(BNFromInt(NumIntAbs(power)), precision)>>,
                        <<lnU[1], BNDivMod(BNShiftLeft(lnU[2], precision), ln2)[1]>>)
      product == BNMul(log2[2], NumMag(exponent))
      t == IF NumExponent(exponent) >= 0 THEN BNShiftLeft(product, NumExponent(exponent))
           ELSE BNShiftRight(product, -NumExponent(exponent))
      isNegativeT == log2[1] # exponent.neg
      pow == FixedPow2(<<isNegativeT, t>>, ln2, precision)
      error == BNShiftRight(pow[1], precision - 80)
      low == RoundDouble(neg, BNSub(pow[1], error), pow[2] - precision, FALSE)
      high == RoundDouble(neg, BNAdd(pow[1], error), pow[2] - precision, FALSE)
  IN CASE BNCompare(t, BNMulSmall(one, 1100)) <= 0 -> <<low = high, low>>
       [] isNegativeT -> <<TRUE, IF neg THEN NegZero ELSE PosZero>>
       [] OTHER -> <<TRUE, MkNum("inf", neg, 0, <<>>, 0)>>

\* base^exponent for finite nonzero operands, with an integral exponent if
\* base < 0.
PowFinite(base, exponent) ==
  LET neg == base.neg /\ NumIsOddIntegral(exponent)
      n == NumToInt(exponent)
      approximation == PowApproximation(neg, base, exponent, 160)
  IN CASE NumIsIntegral(exponent) /\ NumFitsInt(exponent) /\ -2200 <= n /\ n <= 2200
            /\ NumIntAbs(n) * BNBitLength(NumMag(base)) <= 2200 ->
            IF n > 0 THEN RoundDouble(neg, BNPow(NumMag(base), n), NumExponent(base) * n, FALSE)
            ELSE RoundRatio(neg, <<1>>, BNPow(NumMag(base), -n), NumExponent(base) * n)
       [] approximation[1] -> approximation[2]
       [] OTHER -> PowApproximation(neg, base, exponent, 320)[2]

NumExponentiate(base, exponent) ==
  LET isOdd == NumIsOddIntegral(exponent)
  IN CASE exponent.k = "nan" -> NaN
       [] NumIsZero(exponent) -> NumIntNum(1)
       [] base.k = "nan" -> NaN
       [] base.k = "inf" /\ ~base.neg -> IF exponent.neg THEN PosZero ELSE PosInf
       [] base.k = "inf" ->
            IF exponent.neg THEN IF isOdd THEN NegZero ELSE PosZero
            ELSE IF isOdd THEN NegInf ELSE PosInf
       [] NumIsZero(base) /\ ~base.neg -> IF exponent.neg THEN PosInf ELSE PosZero
       [] NumIsZero(base) ->
            IF exponent.neg THEN IF isOdd THEN NegInf ELSE PosInf
            ELSE IF isOdd THEN NegZero ELSE PosZero
       [] exponent.k = "inf" ->
            LET order == CompareMagnitude(base, NumIntNum(1))
            IN CASE order = 0 -> NaN
                 [] (order > 0) = ~exponent.neg -> PosInf
                 [] OTHER -> PosZero
       [] base.neg /\ ~NumIsIntegral(exponent) -> NaN
       [] OTHER -> PowFinite(base, exponent)

MaxSafeInteger == MkNum("fin", FALSE, 0, BNSub(BNPow2(53), <<1>>), 0)

NumToIntegerOrInfinity(x) ==
  CASE x.k = "nan" \/ NumIsZero(x) -> PosZero
    [] OTHER -> LET truncated == MathTrunc(x)
                IN IF truncated.k = "nzero" THEN PosZero ELSE truncated

\* NumToLength: NumToIntegerOrInfinity clamped to 0..2^53-1.
NumToLength(x) ==
  IF x.k = "int" THEN IF x.i = 0 \/ x.neg THEN PosZero ELSE x
  ELSE LET length == NumToIntegerOrInfinity(x)
       IN CASE length.neg \/ NumIsZero(length) -> PosZero
            [] NumCompare(length, MaxSafeInteger) > 0 -> MaxSafeInteger
            [] OTHER -> length

\* NumToIntegerOrInfinity(x) clamped to low..high, as in the relative index
\* arguments of Array.prototype.slice.
NumClamp(x, low, high) ==
  LET integer == NumToIntegerOrInfinity(x)
  IN CASE NumCompare(integer, low) < 0 -> low
       [] NumCompare(integer, high) > 0 -> high
       [] OTHER -> integer

\* The exponent of the leading bit of a finite nonzero x.
NumTop(x) == NumExponent(x) + BNBitLength(NumMag(x)) - 1

\* The least Number greater than a finite x >= +0.
NumNextUp(x) ==
  IF NumIsZero(x) THEN MkNum("fin", FALSE, 0, <<1>>, -1074)
  ELSE LET length == BNBitLength(NumMag(x))
           shift == IF NumExponent(x) + length - 1 >= -1022 THEN 53 - length ELSE NumExponent(x) + 1074
       IN RoundDouble(FALSE, BNAdd(BNShiftLeft(NumMag(x), shift), <<1>>), NumExponent(x) - shift, FALSE)

(***************************************************************************)
(* Number::toString (§6.1.6.1.20).                                         *)
(***************************************************************************)

StrNaN == <<78, 97, 78>>

StrInfinity == <<73, 110, 102, 105, 110, 105, 116, 121>>

NumDigitChar(d) == IF d < 10 THEN 48 + d ELSE 87 + d

NumDigitChars(digits) == [i \in 1..Len(digits) |-> NumDigitChar(digits[i])]

RECURSIVE IntToRadix(_, _)
IntToRadix(n, radix) ==
  IF n < radix THEN <<NumDigitChar(n)>> ELSE Append(IntToRadix(n \div radix, radix), NumDigitChar(n % radix))

\* Burger and Dybvig's free-format algorithm: r / s is the remaining value,
\* and the value's neighbors lie mm / s below and mp / s above.
RECURSIVE ShortestDigitsFrom(_, _, _, _, _, _)
ShortestDigitsFrom(r, s, mp, mm, isEven, digits) ==
  LET division == BNDivMod(BNMulSmall(r, 10), s)
      digit == BNToInt(division[1])
      rest == division[2]
      nextMp == BNMulSmall(mp, 10)
      nextMm == BNMulSmall(mm, 10)
      isLow == BNCompare(rest, nextMm) < (IF isEven THEN 1 ELSE 0)
      isHigh == BNCompare(BNAdd(rest, nextMp), s) > (IF isEven THEN -1 ELSE 0)
      half == BNCompare(BNMulSmall(rest, 2), s)
  IN CASE ~isLow /\ ~isHigh -> ShortestDigitsFrom(rest, s, nextMp, nextMm, isEven, Append(digits, digit))
       [] isLow /\ (~isHigh \/ half < 0 \/ (half = 0 /\ digit % 2 = 0)) -> Append(digits, digit)
       [] OTHER -> Append(digits, digit + 1)

RECURSIVE ShortestDigitsScaled(_, _, _, _, _, _)
ShortestDigitsScaled(r, s, mp, mm, isEven, k) ==
  IF BNCompare(BNAdd(r, mp), s) > (IF isEven THEN -1 ELSE 0)
  THEN ShortestDigitsScaled(r, BNMulSmall(s, 10), mp, mm, isEven, k + 1)
  ELSE <<ShortestDigitsFrom(r, s, mp, mm, isEven, <<>>), k>>

\* <<digits, n>> for a finite x > 0: the shortest digits d1..dk with
\* 0.d1..dk * 10^n rounding to x, the nearest such if there are several.
ShortestDigits(x) ==
  LET length == BNBitLength(NumMag(x))
      isNormal == NumExponent(x) + length - 1 >= -1022
      f == BNShiftLeft(NumMag(x), IF isNormal THEN 53 - length ELSE NumExponent(x) + 1074)
      fe == IF isNormal THEN NumExponent(x) - (53 - length) ELSE -1074
      isEven == ~BNIsOdd(f)
      isUnequal == f = BNPow2(52) /\ fe > -1074
      r == BNShiftLeft(f, IF fe >= 0 THEN fe ELSE 0)
      scale == (IF fe >= 0 THEN 0 ELSE -fe) + (IF isUnequal THEN 2 ELSE 1)
      gap == BNPow2(IF fe >= 0 THEN fe ELSE 0)
      estimate == ((fe + BNBitLength(f) - 1) * 78913) \div 262144
      power == BNPow10(NumIntAbs(estimate))
      scaleUp(n) == IF estimate < 0 THEN BNMul(n, power) ELSE n
      \* r, s, mp, and mm with the gaps doubled so they stay integers.
      r2 == scaleUp(BNShiftLeft(r, IF isUnequal THEN 2 ELSE 1))
      s2 == IF estimate >= 0 THEN BNMul(BNPow2(scale), power) ELSE BNPow2(scale)
      mp2 == scaleUp(IF isUnequal THEN BNShiftLeft(gap, 1) ELSE gap)
      mm2 == scaleUp(gap)
  IN ShortestDigitsScaled(r2, s2, mp2, mm2, isEven, estimate)

ZeroChars(count) == [i \in 1..count |-> 48]

FormatDecimal(digits, n) ==
  LET k == Len(digits)
      chars == NumDigitChars(digits)
      exponent == <<101, IF n >= 1 THEN 43 ELSE 45>> \o IntToRadix(NumIntAbs(n - 1), 10)
  IN CASE k <= n /\ n <= 21 -> chars \o ZeroChars(n - k)
       [] 0 < n /\ n <= 21 -> SubSeq(chars, 1, n) \o <<46>> \o SubSeq(chars, n + 1, k)
       [] -6 < n /\ n <= 0 -> <<48, 46>> \o ZeroChars(-n) \o chars
       [] k = 1 -> chars \o exponent
       [] OTHER -> <<chars[1], 46>> \o Tail(chars) \o exponent

PositiveToString(x) ==
  CASE x.k = "int" -> IntToRadix(x.i, 10)
    [] x.k = "inf" -> StrInfinity
    [] OTHER -> LET result == ShortestDigits(x) IN FormatDecimal(result[1], result[2])

NumToString(x) ==
  CASE x.k = "nan" -> StrNaN
    [] NumIsZero(x) -> <<48>>
    [] x.neg -> <<45>> \o PositiveToString(NumUnaryMinus(x))
    [] OTHER -> PositiveToString(x)

(***************************************************************************)
(* Number.prototype.toString(radix) for radix # 10 follows V8's            *)
(* DoubleToRadixCString, an implementation-approximated algorithm: it      *)
(* writes fraction digits until they pin down the double and rounds the    *)
(* last one half to even.                                                  *)
(***************************************************************************)

RECURSIVE RadixRoundUp(_, _)
RadixRoundUp(digits, radix) ==
  CASE digits = <<>> -> <<<<>>, TRUE>>
    [] digits[Len(digits)] + 1 < radix ->
         <<Append(SubSeq(digits, 1, Len(digits) - 1), digits[Len(digits)] + 1), FALSE>>
    [] OTHER -> RadixRoundUp(SubSeq(digits, 1, Len(digits) - 1), radix)

TwoPow53 == MkNum("fin", FALSE, 0, <<1>>, 53)

\* A conversion divides an integer by the radix while the quotient is at least 2^53 (kind
\* "shift"), since V8 writes zeros for the digits below a double's precision, or writes fraction
\* digits (kind "fraction"), one step at a time until done. RadixRun takes at most 2^k steps nested
\* k deep, and RadixFrom 2^k more after each 2^k, so the 1074 fraction digits of the least double
\* in radix 2 nest about 11 deep. carry adds one to the integer.
RadixStep(st) ==
  IF st.kind = "shift" THEN
    LET next == NumDivide(st.integer, NumIntNum(st.radix)) IN
    IF NumCompare(next, TwoPow53) >= 0 THEN [st EXCEPT !.integer = next, !.zeros = @ + 1]
    ELSE [st EXCEPT !.done = TRUE]
  ELSE
    LET scaled == NumMultiply(st.fraction, NumIntNum(st.radix))
        nextDelta == NumMultiply(st.delta, NumIntNum(st.radix))
        digit == NumToInt(MathTrunc(scaled))
        rest == NumSubtract(scaled, NumIntNum(digit))
        half == NumCompare(rest, NumDivide(NumIntNum(1), NumIntNum(2)))
        nextDigits == Append(st.digits, digit)
        rounded == RadixRoundUp(nextDigits, st.radix)
    IN CASE (half > 0 \/ (half = 0 /\ digit % 2 = 1))
              /\ NumCompare(NumAdd(rest, nextDelta), NumIntNum(1)) > 0 ->
              [st EXCEPT !.done = TRUE, !.digits = rounded[1], !.carry = rounded[2]]
         [] NumCompare(rest, nextDelta) >= 0 -> [st EXCEPT !.fraction = rest, !.delta = nextDelta, !.digits = nextDigits]
         [] OTHER -> [st EXCEPT !.done = TRUE, !.digits = nextDigits]

RECURSIVE RadixRun(_, _)
RadixRun(st, k) ==
  IF k = 0 THEN RadixStep(st) ELSE
  LET r == RadixRun(st, k - 1) IN IF r.done THEN r ELSE RadixRun(r, k - 1)

RECURSIVE RadixFrom(_, _)
RadixFrom(st, k) == LET r == RadixRun(st, k) IN IF r.done THEN r ELSE RadixFrom(r, k + 1)

RECURSIVE RadixIntegerFrom(_, _, _)
RadixIntegerFrom(integer, radix, digits) ==
  LET remainder == NumRemainder(integer, NumIntNum(radix))
      next == NumDivide(NumSubtract(integer, remainder), NumIntNum(radix))
      nextDigits == <<NumToInt(MathTrunc(remainder))>> \o digits
  IN IF NumCompare(next, PosZero) > 0 THEN RadixIntegerFrom(next, radix, nextDigits) ELSE nextDigits

RadixInteger(integer, radix) ==
  LET shifted == RadixFrom([kind |-> "shift", radix |-> radix, done |-> FALSE, integer |-> integer, zeros |-> 0], 0)
  IN RadixIntegerFrom(shifted.integer, radix, <<>>) \o [i \in 1..shifted.zeros |-> 0]

PositiveToRadix(x, radix) ==
  LET integer == MathFloor(x)
      fraction == NumSubtract(x, integer)
      halfGap == NumMultiply(NumSubtract(NumNextUp(x), x), NumDivide(NumIntNum(1), NumIntNum(2)))
      delta == IF NumIsZero(halfGap) THEN NumNextUp(PosZero) ELSE halfGap
      result == IF NumCompare(fraction, delta) >= 0
                THEN RadixFrom([kind |-> "fraction", radix |-> radix, done |-> FALSE, fraction |-> fraction,
                                delta |-> delta, digits |-> <<>>, carry |-> FALSE], 0)
                ELSE [digits |-> <<>>, carry |-> FALSE]
      whole == IF result.carry THEN NumAdd(integer, NumIntNum(1)) ELSE integer
  IN NumDigitChars(RadixInteger(whole, radix))
       \o (IF result.digits = <<>> THEN <<>> ELSE <<46>> \o NumDigitChars(result.digits))

NumToStringRadix(x, radix) ==
  CASE radix = 10 \/ x.k = "nan" \/ NumIsZero(x) -> NumToString(x)
    [] x.k = "inf" -> NumToString(x)
    [] x.k = "int" -> (IF x.neg THEN <<45>> ELSE <<>>) \o IntToRadix(NumIntAbs(x.i), radix)
    [] OTHER -> (IF x.neg THEN <<45>> ELSE <<>>) \o PositiveToRadix(NumAbs(x), radix)

(***************************************************************************)
(* Number.prototype.toFixed, toExponential, and toPrecision (§21.1.3),     *)
(* for a finite x, with exact decimal rounding: of two nearest results     *)
(* they pick the larger.                                                   *)
(***************************************************************************)

\* -1, 0, or 1 as |x| < 10^k, |x| = 10^k, or |x| > 10^k, for a finite nonzero x.
DecimalCompare(x, k) ==
  BNCompare(BNMul(BNShiftLeft(NumMag(x), NumIntMax(NumExponent(x), 0)), BNPow10(NumIntMax(-k, 0))),
            BNMul(BNPow2(NumIntMax(-NumExponent(x), 0)), BNPow10(NumIntMax(k, 0))))

\* The integer e with 10^e <= |x| < 10^(e + 1), from a guess, for a finite
\* nonzero x.
RECURSIVE DecimalExponentFrom(_, _)
DecimalExponentFrom(x, e) ==
  CASE DecimalCompare(x, e) < 0 -> DecimalExponentFrom(x, e - 1)
    [] DecimalCompare(x, e + 1) >= 0 -> DecimalExponentFrom(x, e + 1)
    [] OTHER -> e

\* The integer nearest |x| * 10^k, the larger of two, for a finite x.
DecimalRound(x, k) ==
  LET num == BNMul(BNShiftLeft(NumMag(x), NumIntMax(NumExponent(x), 0)), BNPow10(NumIntMax(k, 0)))
      den == BNMul(BNPow2(NumIntMax(-NumExponent(x), 0)), BNPow10(NumIntMax(-k, 0)))
  IN BNDivMod(BNAdd(BNShiftLeft(num, 1), den), BNShiftLeft(den, 1))[1]

\* <<n, e>> for a finite nonzero x with 10^f <= n < 10^(f + 1) and n * 10^(e - f)
\* nearest |x|, the larger of two.
ExponentialDigits(x, f) ==
  LET e == DecimalExponentFrom(x, (NumTop(x) * 78913) \div 262144)
      n == DecimalRound(x, f - e)
  IN IF BNCompare(n, BNPow10(f + 1)) >= 0 THEN <<DecimalRound(x, f - e - 1), e + 1>> ELSE <<n, e>>

DecimalChars(n) == IF n = <<>> THEN <<48>> ELSE NumDigitChars(BNDigits(n, 10))

\* The sign of x as code units: "-" when x < 0.
SignChars(x) == IF x.neg /\ ~NumIsZero(x) THEN <<45>> ELSE <<>>

\* Digits d1 d2 ... and an exponent e as "d1.d2...e+e".
FormatExponential(chars, e) ==
  <<chars[1]>> \o (IF Len(chars) = 1 THEN <<>> ELSE <<46>> \o Tail(chars))
    \o <<101, IF e >= 0 THEN 43 ELSE 45>> \o IntToRadix(NumIntAbs(e), 10)

\* x.toFixed(f) for f \in 0..100.
NumToFixed(x, f) ==
  LET n == DecimalChars(IF NumIsZero(x) THEN <<>> ELSE DecimalRound(x, f))
      m == ZeroChars(f + 1 - Len(n)) \o n
  IN IF ~NumIsZero(x) /\ DecimalCompare(x, 21) >= 0 THEN NumToString(x)
     ELSE SignChars(x) \o (IF f = 0 THEN n ELSE SubSeq(m, 1, Len(m) - f) \o <<46>> \o SubSeq(m, Len(m) - f + 1, Len(m)))

\* x.toExponential(f) for f \in 0..100.
NumToExponential(x, f) ==
  LET digits == ExponentialDigits(x, f)
  IN SignChars(x) \o
       IF NumIsZero(x) THEN FormatExponential(ZeroChars(f + 1), 0)
       ELSE FormatExponential(DecimalChars(digits[1]), digits[2])

\* x.toExponential() with the fewest digits that identify x.
NumToShortestExponential(x) ==
  LET digits == ShortestDigits(NumAbs(x))
  IN IF NumIsZero(x) THEN FormatExponential(<<48>>, 0)
     ELSE SignChars(x) \o FormatExponential(NumDigitChars(digits[1]), digits[2] - 1)

\* x.toPrecision(p) for p \in 1..100.
NumToPrecision(x, p) ==
  LET digits == ExponentialDigits(x, p - 1)
      m == IF NumIsZero(x) THEN ZeroChars(p) ELSE DecimalChars(digits[1])
      e == IF NumIsZero(x) THEN 0 ELSE digits[2]
  IN SignChars(x) \o
       CASE e < -6 \/ e >= p -> FormatExponential(m, e)
         [] e = p - 1 -> m
         [] e >= 0 -> SubSeq(m, 1, e + 1) \o <<46>> \o SubSeq(m, e + 2, p)
         [] OTHER -> <<48, 46>> \o ZeroChars(-(e + 1)) \o m

(***************************************************************************)
(* StringToNumber (§7.1.4.1.1).                                            *)
(***************************************************************************)

StrWhiteSpaceChars ==
  {9, 10, 11, 12, 13, 32, 160, 5760, 8232, 8233, 8239, 8287, 12288, 65279} \cup 8192..8202

RECURSIVE NumTrimStart(_, _)
NumTrimStart(string, i) ==
  IF i <= Len(string) /\ string[i] \in StrWhiteSpaceChars THEN NumTrimStart(string, i + 1) ELSE i

RECURSIVE NumTrimEnd(_, _)
NumTrimEnd(string, i) ==
  IF i >= 1 /\ string[i] \in StrWhiteSpaceChars THEN NumTrimEnd(string, i - 1) ELSE i

\* The value of a code unit as a digit, or 36 if it is not one.
NumDigitValue(c) ==
  CASE c >= 48 /\ c <= 57 -> c - 48
    [] c >= 97 /\ c <= 122 -> c - 87
    [] c >= 65 /\ c <= 90 -> c - 55
    [] OTHER -> 36

RECURSIVE DigitsEnd(_, _, _)
DigitsEnd(string, i, radix) ==
  IF i <= Len(string) /\ NumDigitValue(string[i]) < radix THEN DigitsEnd(string, i + 1, radix) ELSE i

\* The value of digits in radix, four at a time when radix is 10.
RECURSIVE DigitsValue(_, _, _, _)
DigitsValue(digits, i, radix, value) ==
  CASE i > Len(digits) -> value
    [] radix = 10 /\ i + 3 <= Len(digits) ->
         DigitsValue(digits, i + 4, radix,
           BNAdd(BNMulSmall(value, 10000),
                 BNFromInt(((NumDigitValue(digits[i]) * 10 + NumDigitValue(digits[i + 1])) * 10
                              + NumDigitValue(digits[i + 2])) * 10 + NumDigitValue(digits[i + 3]))))
    [] OTHER -> DigitsValue(digits, i + 1, radix,
                  BNAdd(BNMulSmall(value, radix), BNFromInt(NumDigitValue(digits[i]))))

\* The value of an exponent's digits, capped far beyond any finite double.
RECURSIVE ExponentValue(_, _, _)
ExponentValue(digits, i, value) ==
  IF i > Len(digits) THEN value
  ELSE ExponentValue(digits, i + 1,
         IF value > 100000000 THEN value ELSE value * 10 + NumDigitValue(digits[i]))

RECURSIVE LeadingZeros(_, _)
LeadingZeros(digits, i) ==
  IF i <= Len(digits) /\ digits[i] = 48 THEN LeadingZeros(digits, i + 1) ELSE i - 1

RECURSIVE TrailingZeroDigits(_, _)
TrailingZeroDigits(digits, i) ==
  IF i >= 1 /\ digits[i] = 48 THEN TrailingZeroDigits(digits, i - 1) ELSE Len(digits) - i

\* Digits past the first 800 cannot move the value across the midpoint of
\* two doubles, so they collapse into a final 1.
MaxDecimalDigits == 800

\* The Number nearest to (-1)^neg * digits * 10^exponent.
DecimalToNumber(neg, digits, exponent) ==
  LET leading == LeadingZeros(digits, 1)
      trailing == TrailingZeroDigits(digits, Len(digits))
      significant == SubSeq(digits, leading + 1, Len(digits) - trailing)
      isLong == Len(significant) > MaxDecimalDigits
      kept == IF isLong THEN Append(SubSeq(significant, 1, MaxDecimalDigits), 49) ELSE significant
      power == exponent + trailing + Len(significant) - Len(kept)
      value == DigitsValue(kept, 1, 10, <<>>)
  IN CASE significant = <<>> -> IF neg THEN NegZero ELSE PosZero
       [] power + Len(kept) > 310 -> MkNum("inf", neg, 0, <<>>, 0)
       [] power + Len(kept) < -324 -> IF neg THEN NegZero ELSE PosZero
       [] power >= 0 -> RoundDouble(neg, BNMul(value, BNPow10(power)), 0, FALSE)
       [] OTHER -> RoundRatio(neg, value, BNPow10(-power), 0)

\* StrDecimalLiteral, with an optional sign, Infinity, digits, a fraction,
\* and an exponent.
DecimalLiteralToNumber(string) ==
  LET isSigned == string[1] \in {43, 45}
      neg == string[1] = 45
      start == IF isSigned THEN 2 ELSE 1
      integerEnd == DigitsEnd(string, start, 10)
      hasDot == integerEnd <= Len(string) /\ string[integerEnd] = 46
      fractionStart == IF hasDot THEN integerEnd + 1 ELSE integerEnd
      fractionEnd == DigitsEnd(string, fractionStart, 10)
      hasExponent == fractionEnd <= Len(string) /\ string[fractionEnd] \in {69, 101}
      hasExponentSign == hasExponent /\ fractionEnd < Len(string)
                           /\ string[fractionEnd + 1] \in {43, 45}
      exponentStart == fractionEnd + (IF hasExponentSign THEN 2 ELSE 1)
      exponentEnd == IF hasExponent THEN DigitsEnd(string, exponentStart, 10) ELSE fractionEnd
      isExponentNegative == hasExponentSign /\ string[fractionEnd + 1] = 45
      exponent == ExponentValue(SubSeq(string, exponentStart, exponentEnd - 1), 1, 0)
      isValid == /\ integerEnd - start + fractionEnd - fractionStart > 0
                 /\ hasExponent => exponentEnd > exponentStart
                 /\ exponentEnd = Len(string) + 1
  IN CASE SubSeq(string, start, Len(string)) = StrInfinity -> MkNum("inf", neg, 0, <<>>, 0)
       [] ~isValid -> NaN
       [] OTHER ->
            DecimalToNumber(neg, SubSeq(string, start, integerEnd - 1)
                                   \o SubSeq(string, fractionStart, fractionEnd - 1),
              (IF isExponentNegative THEN -exponent ELSE exponent) - (fractionEnd - fractionStart))

RadixPrefixes == [c \in {66, 98, 79, 111, 88, 120} |->
                    IF c \in {66, 98} THEN 2 ELSE IF c \in {79, 111} THEN 8 ELSE 16]

StringToNumber(string) ==
  LET start == NumTrimStart(string, 1)
      trimmed == SubSeq(string, start, NumTrimEnd(string, Len(string)))
      radix == IF Len(trimmed) >= 2 /\ trimmed[1] = 48 /\ trimmed[2] \in DOMAIN RadixPrefixes
               THEN RadixPrefixes[trimmed[2]] ELSE 10
  IN CASE trimmed = <<>> -> PosZero
       [] radix = 10 -> DecimalLiteralToNumber(trimmed)
       [] Len(trimmed) > 2 /\ DigitsEnd(trimmed, 3, radix) = Len(trimmed) + 1 ->
            RoundDouble(FALSE, DigitsValue(SubSeq(trimmed, 3, Len(trimmed)), 1, radix, <<>>), 0, FALSE)
       [] OTHER -> NaN

\* The value of the longest prefix of string, after its leading white space,
\* that is a StrDecimalLiteral, or NaN (parseFloat, §19.2.4).
ParseFloatUnits(string) ==
  LET trimmed == SubSeq(string, NumTrimStart(string, 1), Len(string))
      start == IF trimmed # <<>> /\ trimmed[1] \in {43, 45} THEN 2 ELSE 1
      integerEnd == DigitsEnd(trimmed, start, 10)
      hasDot == integerEnd <= Len(trimmed) /\ trimmed[integerEnd] = 46
      fractionEnd == IF hasDot THEN DigitsEnd(trimmed, integerEnd + 1, 10) ELSE integerEnd
      exponentStart == IF fractionEnd < Len(trimmed) /\ trimmed[fractionEnd + 1] \in {43, 45}
                       THEN fractionEnd + 2 ELSE fractionEnd + 1
      exponentEnd == DigitsEnd(trimmed, exponentStart, 10)
      hasExponent == fractionEnd <= Len(trimmed) /\ trimmed[fractionEnd] \in {69, 101}
                       /\ exponentEnd > exponentStart
  IN CASE Len(trimmed) >= start + 7 /\ SubSeq(trimmed, start, start + 7) = StrInfinity ->
            MkNum("inf", trimmed[1] = 45, 0, <<>>, 0)
       [] fractionEnd - start - (IF hasDot THEN 1 ELSE 0) = 0 -> NaN
       [] OTHER -> DecimalLiteralToNumber(SubSeq(trimmed, 1, (IF hasExponent THEN exponentEnd ELSE fractionEnd) - 1))

\* parseInt (§19.2.5) of string with the integer radix, ToInt32 of its
\* argument: the value of the longest prefix of digits after white space,
\* a sign, and for radix 0 or 16 a "0x".
ParseIntUnits(string, radix) ==
  LET trimmed == SubSeq(string, NumTrimStart(string, 1), Len(string))
      unsigned == IF trimmed # <<>> /\ trimmed[1] \in {43, 45} THEN Tail(trimmed) ELSE trimmed
      isHex == radix \in {0, 16} /\ Len(unsigned) >= 2 /\ unsigned[1] = 48 /\ unsigned[2] \in {88, 120}
      digits == IF isHex THEN SubSeq(unsigned, 3, Len(unsigned)) ELSE unsigned
      r == CASE isHex -> 16 [] radix = 0 -> 10 [] OTHER -> radix
      end == DigitsEnd(digits, 1, r)
  IN CASE radix # 0 /\ (radix < 2 \/ radix > 36) -> NaN
       [] end = 1 -> NaN
       [] OTHER -> NumFromBigNat(trimmed[1] = 45, DigitsValue(SubSeq(digits, 1, end - 1), 1, r, <<>>), 0)

(***************************************************************************)
(* Short names the engine uses.                                            *)
(***************************************************************************)

NumSub(x, y) == NumSubtract(x, y)
NumMul(x, y) == NumMultiply(x, y)
NumDiv(x, y) == NumDivide(x, y)
NumRem(x, y) == NumRemainder(x, y)
NumExp(x, y) == NumExponentiate(x, y)
NumNeg(x) == NumUnaryMinus(x)
NumShl(x, y) == NumLeftShift(x, y)
NumShr(x, y) == NumSignedRightShift(x, y)
NumUShr(x, y) == NumUnsignedRightShift(x, y)
NumAnd(x, y) == NumBitwiseAND(x, y)
NumOr(x, y) == NumBitwiseOR(x, y)
NumXor(x, y) == NumBitwiseXOR(x, y)
NumBitNot(x) == NumBitwiseNOT(x)
StrToNum(string) == IF Len(string) = 1 /\ string[1] = 48 THEN PosZero ELSE StringToNumber(string)
NumClampLength(x) == NumToLength(x)

\* The integer value of an integral Number with |x| < 2^30, which is "int"
\* or -0.
NumToSmallInt(x) == x.i

=============================================================================
