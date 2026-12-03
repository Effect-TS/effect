# units-golden

Golden test data for reading and writing physical quantities as text: amounts with units such as `1 234,5 km`,
`5 km/h^2`, `(12.50) €`, `1 h 30 min` or `½ h`.

Each case states what a reader must make of a text (its dimension and exact value), or that it must refuse it,
and what a writer must produce for a quantity under a given set of options. The expectations are exact: no case
relies on floating point, and no case accepts a silent rounding.

The data is public domain (CC0 1.0). Vendor it into your tests as it is, or pick the categories you support.
It is also a conformance suite: run the cases, check your results with `conformance/check.mjs`, and register your
implementation at the level it reaches (see [Conformance](#conformance)).

## Layout

```
vocabulary/si.json      the units: SI base and derived units, prefixes, and non-SI units with exact factors
options.json            the default options, and the two named readings (lenient, strict) spelled out flag by flag
codecs.json             31 named codecs: options over the defaults, and the features they need
cases/decode/*.jsonl    texts, and what each codec reads from them: one case per line
cases/encode/*.jsonl    quantities, and what each codec writes for them: one case per line
cases/vocabulary.jsonl  vocabularies made or refused, and pairs merged in either order
cases/categories.json   what each case file holds
cases/complexity.jsonl  families of inputs over a size, each with an upper bound on its time
conformance/            features, levels, and check.mjs (Node 18+, no dependencies)
implementations/        registered implementations: their claims and results
schema/*.schema.json    JSON Schemas of the files above
```

## Vocabulary

`vocabulary/si.json` lists dimensions and their symbols, in order:

```json
{ "dimension": "m", "units": [["km", 3], ["in", "0.0254"], ["mi", "1609.344"]] },
{ "dimension": "kg·m^2·s^-2", "units": [["J", 0], ["kWh", "3600000"]] }
```

- Order matters: when several symbols name one unit (`Hz` and `Bq`, `Gy` and `Sv`), the first is written. Lists
  are used rather than objects because JSON object members have no order.
- A dimension that is a name (`m`, `kg`, `s`, `A`, `K`, `mol`, `cd`) declares a base dimension. The name is
  also the symbol of its base unit.
- `1` is the dimensionless dimension (`%`, `‰`, `ppm`).
- Other dimensions are given in normal form (see below).
- A factor is either an integer `n`, meaning `10^n` base units, or a decimal string giving an exact factor.
- Symbols may be composed when reading and writing: `km/h^2`, `kg·m/s^2`, `m²`, `m⁻¹`.
- The micro sign `µ` (U+00B5) and the Greek mu `μ` (U+03BC) read alike. The declared spelling is the one written.

A vocabulary is refused when it could not be read and written consistently:

- A symbol names one unit, never two.
- Symbols and base names hold no space, no invisible character (controls, format characters such as a zero-width
  space or a direction override), and none of `·`, `*`, `/`, `^`, parentheses or superscripts. A symbol is never
  read as a number (`5`, `½`).
- A factor is a positive exact number within 65,536 bits, a power of ten counted at four bits a digit (`10^n` for
  `|n| ≤ 16384`). It is checked before it is computed: `10^1000000000000` is written in a few characters.
- Two vocabularies merge when no symbol names two units across them, and every unit they share is written with
  one symbol: otherwise the merge would read or write differently depending on its order.

`cases/vocabulary.jsonl` holds these cases, a vocabulary or a pair to merge, valid or refused:

```jsonl
{"about":"a power of ten past the factor bound, 10^1000000","vocabulary":[{"dimension":"m","units":[["huge",1000000]]}],"features":["vocabularies"],"expect":"refused"}
{"about":"vocabularies of different dimensions","merge":[[{"dimension":"m","units":[["km",3]]}],[{"dimension":"s","units":[["min","60"]]}]],"features":["vocabularies"],"expect":"valid"}
```

## Values

A decoded quantity is given as:

- `dimension`: the normal form. Base names are sorted by code point and joined by `·`, exponents other than 1 are
  written `^n`, and `1` means dimensionless. Examples: `m`, `kg·m^2·s^-2`, `A^-2·kg·m^2·s^-3`.
- `value`: the exact value in the base unit of that dimension, as an integer or a reduced fraction. For example,
  `90 km/h` is `{ "dimension": "m·s^-1", "value": "25" }` and `1/3 h` is `{ "dimension": "s", "value": "1200" }`.

Two readings agree when their dimensions and values are equal. The unit the reader keeps internally is not
compared.

## Options

A codec's options (`codecs.json`) override the defaults in `options.json`:

| option      | values                                                                             | meaning                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `decimal`   | `.` `,`                                                                            | the decimal mark                                                                                                                         |
| `group`     | `""`, space, no-break space, narrow no-break space, thin space, `.`, `,`, `'`, `’` | the digit group mark; `""` for none                                                                                                      |
| `grouping`  | `thousands`, `indian`                                                              | groups of three, or three then twos (`12,34,567`)                                                                                        |
| `space`     | `""`, space, no-break space, narrow no-break space                                 | between amount and unit                                                                                                                  |
| `position`  | `after`, `before`                                                                  | the unit after (`5 m`) or before (`m 5`) the amount                                                                                      |
| `negative`  | `minus`, `parentheses`                                                             | `-5 m`, or `(5 m)`                                                                                                                       |
| `fractions` | boolean                                                                            | write amounts with no finite decimal as fractions (`1/60 h`), and read them                                                              |
| `precision` | `{ scale, mode, minimum? }`                                                        | round written amounts to `scale` decimals by `mode`; `minimum` decimals kept                                                             |
| `unit`      | `as-is`, `base`, `compact`, or `{ dimension: unit }`                               | the unit written: the quantity's own, the base unit, the largest prefix keeping the amount at least 1, or a preferred unit per dimension |
| `read`      | `lenient`, `strict`, or flags                                                      | what is read besides what is written                                                                                                     |

### Readings

A reading is a set of flags, either one of the two named readings or flags overriding `lenient`:

| flag              | accepts                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scientific`      | `5e10`, `5E-2`                                                                                                                                                                     |
| `timesTen`        | `1.5×10^3`, `1.5×10³`                                                                                                                                                              |
| `plus`            | a leading `+`                                                                                                                                                                      |
| `unicodeMinus`    | `−` (U+2212) as a minus sign                                                                                                                                                       |
| `bareFraction`    | `.5`                                                                                                                                                                               |
| `trailingPoint`   | `5.`                                                                                                                                                                               |
| `leadingZeros`    | `007`                                                                                                                                                                              |
| `extraSpace`      | spaces around the text, and repeated between amount and unit                                                                                                                       |
| `attachedUnit`    | `5m` when the codec writes `5 m`                                                                                                                                                   |
| `lookalikes`      | any space for a space group mark, `’` for `'` and back, `–` (en dash) as a minus sign                                                                                              |
| `ungrouped`       | integer digits without group marks when the codec groups them                                                                                                                      |
| `unitless`        | an amount alone, read as dimensionless                                                                                                                                             |
| `unitBefore`      | a unit before the amount when the codec writes it after                                                                                                                            |
| `parentheses`     | a negative amount in parentheses, around the whole text or the amount alone: `(5 m)`, `(5) m`                                                                                      |
| `anyCase`         | units in any letter case (the SI vocabulary has symbols differing only by case: that codec is refused)                                                                             |
| `compound`        | `1 h 30 min`, `5 ft 10 in`: parts of one dimension, units decreasing, each later part less than one of the unit before, a sign only in front                                       |
| `fractions`       | `1/3 h`, `1 1/2 h`, `½ h`, `1½ h`: proper fractions after a whole part                                                                                                             |
| `spaceProduct`    | a space between units as their product: `9.81 m s^-2`                                                                                                                              |
| `excessDecimals`  | `keep`, `reject` or `round` decimals beyond the precision                                                                                                                          |
| `maximumExponent` | the largest exponent read in `e` or `×10` form; also the largest power of ten of a unit read, past the vocabulary's own (a unit's exponents are at most 1000 whatever the reading) |
| `maximumLength`   | the longest text read, in characters; a writer refuses to write a longer one                                                                                                       |

A codec always reads what it writes: a unit before the amount if it writes one there, negatives in parentheses if
it writes them so, and fractions if it writes them.

## Cases

Cases are JSON lines, one case per line: an input, a codec, the features the case needs, and the expectation,
where `null` means refused. Each line stands alone, so cases can be streamed, filtered by codec or feature, and
joined with results without reading the rest:

```jsonl
{"text":"1 h 70 min","codec":"compound","features":["compound","lenient"],"expect":null}
{"text":"90 km/h","codec":"plain","features":["lenient"],"expect":{"dimension":"m·s^-1","value":"25"}}
{"quantity":"5 km/h^2","codec":"base","features":["composed-units","lenient","unit-choice"],"expect":null}
```

An encode case gives its quantity as the text the `plain` codec reads it from, so the unit it is held in is
known: writers with `unit: "as-is"` write that unit back. Every input is run by every valid codec.

Decode files: `numbers` (marks and grouping), `scientific`, `signs`, `fractions`, `compound`, `unit-position`,
`units` (composed units, exponents), `symbols`, `malformed`.

Encode files: `simple`, `composed`, `generated` (seeded random powers and products of symbols).

## Complexity

A reader or writer can be exact and still unusable: a 15-character text such as `1e1000000000000000 m` must not
cost time polynomial in the exponent's value, which is exponential in the text's length. `cases/complexity.jsonl`
states upper bounds on time, as functions of the length L of the text read (or written), in bit complexity:
big-number work is not unit cost.

```jsonl
{"family":"decode plain: 1e{n} m","direction":"decode","codec":"plain","input":{"template":"1e{n} m"},"sizes":[10,1000,1000000,1000000000000000],"size":"input","reference":{"text":"1 m"},"bound":{"degree":1,"log":0,"constant":100}}
```

Times are normalised: an implementation reports, for each family and size, its least **cold** time of one call
(over repeats; any memo of inputs read emptied before each call), divided by its own cold time for the family's
reference input with the same codec, measured in the same run. A time is then a number of reference operations,
whatever the machine. The bound requires

    time ≤ constant × x^degree × max(1, log₂ x)^log,   x = max(1, L / L₀)

with L₀ the reference's length. The constant absorbs constant costs (a refusal may cost more than a read); the
families separate what matters: the slowness behind real defects is millions of reference operations on short
texts, where the bound is a few hundred.

Finite measurements cannot prove an asymptotic bound: each measurement is a test that can only refute one. A
fixed per-call cost biases the test towards passing, so it catches gross violations and is silent on constant
factors. Results lines: `{"family":"decode plain: 1e{n} m","n":1000000,"time":24.2}`, with `"got"` (the text
written, or null) for encode families. `conformance/check.mjs` reports the measurements past their bounds.

## Principles behind the expectations

- **Exact or refused.** A text is read exactly or refused. A quantity is written exactly, rounded only by an
  explicit `precision`, or refused (for example `5 km/h^2` in the base unit, `m·s^-2`, has no finite decimal).
- **Writers write only what their own reader reads back**, within `maximumLength` and the exponent bounds.
- **Every text written is a fixed point**: read back and written again with the same codec, it is the same text.
  A compact unit is therefore the compact unit of the amount as written, rounded (`999.6 m` to no decimals is
  `1 km`, not `1000 m`); a unit with no family among the symbols is compacted in its base unit's family, the base
  unit included (`12 kWh/km` is `43.2 kN`, `1 km^3` is `1000000000 m^3`); and compact units with a precision
  coarser than whole units are refused, since no unit then writes a value the same way twice.
- **No ambiguity is resolved by guessing.** For example:
  - `1,234 km` is 1 234 km where `,` groups digits, 1.234 km where it is the decimal mark, and refused where no
    digits are grouped.
  - `5 1/m` is refused when spaces group digits.
  - `1 h 70 min` is refused as a compound amount.
  - `m 5 km` has a unit on both sides and is refused.
  - `٥ m` uses non-ASCII digits and is refused.
- **Units are composed from symbols** of one dimension each. `km/h^2` is written `km/h^2`, never `m·s^-2×1/12960`.
  A unit whose factor is a power of ten is never written as a negative power of a prefix (`mm^-2`).

## Using the data

1. Build each codec of `codecs.json` over `vocabulary/si.json`. A codec marked `"valid": false` must be refused.
2. For each decode case and codec, read `text`. Compare the dimension and the exact value, or expect a refusal.
3. For each encode case and codec, read `quantity` with the `plain` codec, write it with the codec, and compare
   the text, or expect a refusal.

The cases were produced and cross-checked by two independent implementations. They agree on every case.

## Conformance

Not every implementation needs every notation. Conformance is graded in levels, separately for reading
(`decode`) and writing (`encode`), so a parser that only reads is conformant at its level.

| level | name      | features (`conformance/features.json`)                                                                                                                              |
| ----- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | strict    | the strict reading, decimal and group marks                                                                                                                         |
| 2     | lenient   | + the lenient reading, length and exponent bounds                                                                                                                   |
| 3     | notations | + Indian grouping, units before the amount, parentheses, no space, precision, base and compact units, preferred units, composed units, vocabularies made and merged |
| 4     | full      | + fractions, compound amounts, space products, any-case reading                                                                                                     |

Each codec lists the features its options need, and each case lists the features it needs: its codec's, plus
`composed-units` for encode cases in composed units. A level is reached when every case those features cover passes,
including making or refusing the codecs themselves, and the vocabulary cases, which count in both directions.

To check an implementation:

1. Run every case and write a results file of JSON lines (`schema/result.schema.json`): one line per codec,
   `{"codec":"fr","made":"made"}` (or `refused`, `unsupported`), and one line per case run, the case's input
   and codec with what came out in `got`: `{"text":"1,5 km","codec":"fr","got":{"dimension":"m","value":"1500"}}`,
   `{"quantity":"1500 m","codec":"fr","got":"1 500 m"}`, `null` when refused; for a vocabulary case, its
   `vocabulary` or `merge` with `got` set to `valid`, `refused` or (a merge differing by order) `order-dependent`.
   Leave out what you do not run.
2. Run `node conformance/check.mjs results.jsonl`. It prints the level reached in each direction and the
   failures blocking the next level.

Registered implementations live in `implementations/`, where CI checks their claimed levels against their
results whenever cases or results change. To register yours, see `implementations/README.md`.

## License

CC0 1.0 Universal: see `LICENSE`.
