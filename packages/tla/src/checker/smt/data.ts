import { TlaUnsupportedError } from "../errors.ts"
import { getUntypedSpec } from "./arithmetic.ts"
import {
  getComponentSet,
  getEnumeration,
  getFieldKeys,
  getIntegers,
  getRecordAxioms,
  getRecordExcepts,
  getTupleAxioms,
  getTupleExcepts,
  getTyping,
  type RecordFields,
  TYPED_OPERATORS
} from "./axioms.ts"
import {
  APPEND,
  BOOL_SET,
  CAP,
  CAST_BOOL,
  CAST_INT,
  CAT,
  declare,
  forall,
  FUN_APP,
  FUN_DOM,
  FUN_EXCEPT,
  FUN_ISAFCN,
  FUN_SET,
  HEAD,
  INT_LTEQ,
  INT_RANGE,
  INT_SET,
  IS_SET_OF,
  LEN,
  MEM,
  NAT_SET,
  PROJ_INT,
  SEQ,
  SET_EXT_TRIGGER,
  STR_SET,
  SUB_SEQ,
  SUBSET,
  SUBSET_EQ,
  TAIL,
  tla,
  tlaStrLit,
  TT_IDV,
  UNION
} from "./format.ts"
import type { SmtEncoding } from "./rewrite.ts"
import { type Axiom, axiom, groundAxiom } from "./table.ts"
import { getTypeKey, getTypeName, IDV, type Type } from "./types.ts"

const SET_OF_IDV: Type = { kind: "Set", element: IDV }

export interface SymbolSpec {
  declaration: string | undefined
  deps: Array<string>
  axioms: Array<Axiom>
}

export interface CollectState {
  encoding: SmtEncoding
  recordFields: Map<string, RecordFields>
  setTypes: Map<string, Type>
  strings: Array<string>
  stringSymbols: Array<string>
  integers: Array<string>
  integerSymbols: Array<string>
  isFunConstr: boolean
  isFunSet: boolean
  isExcept: boolean
  tuples: Array<number>
  records: Array<RecordFields>
  anonymous: Map<string, number>
}

const getOmittedDeclaration = (name: string) => `; omitted declaration of 'TLA__${name}' (second-order)`

const getLiteralNames = (count: number) => Array.from({ length: count }, (_value, index) => `IntLit_${index + 1}`)

const SEQUENCE_DEPS = ["Mem", "Seq", "Len", "FunApp", "NatSet", "Cast_Int", "Proj_Int"]

const INT_EXP = tla("IntExp")

const SUB_SEQ_RANGE = `(${SUB_SEQ} s (${CAST_INT} x) (${CAST_INT} y))`

const createSpec = (
  declaration: string | undefined,
  deps: Array<string>,
  axioms: Array<Axiom>
): SymbolSpec => ({ declaration, deps, axioms })

const declareSpec = (name: string, arity: number, deps: Array<string>, axioms: Array<Axiom>, sort = "Idv") =>
  createSpec(declare(tla(name), arity, sort), deps, axioms)

const getSetOperationDef = (name: string, condition: string) =>
  axiom(
    `${name}Def`,
    [],
    `(forall ((a Idv) (b Idv) (x Idv)) (! (= (${MEM} x (${tla(name)} a b)) ${condition}) :pattern ((${MEM} x (${
      tla(name)
    } a b))) :pattern ((${MEM} x a) (${tla(name)} a b)) :pattern ((${MEM} x b) (${tla(name)} a b))))`
  )

const STATIC_SPECS = new Map(
  Object.entries({
    IntExp: declareSpec(
      "IntExp",
      2,
      ["Mem", "IntSet", "Cast_Int", "TIntLteq", "TIntLit_0", "TIntLit_1"],
      [
        axiom(
          "IntExpTyping",
          [],
          `(forall ((x Idv) (y Idv)) (! (=> (and (${MEM} x ${INT_SET}) (${MEM} y ${INT_SET}) (${INT_LTEQ} (${CAST_INT} 0) y) (or (distinct x (${CAST_INT} 0)) (${INT_LTEQ} (${CAST_INT} 1) y))) (${MEM} (${INT_EXP} x y) ${INT_SET})) :pattern ((${INT_EXP} x y))))`
        )
      ]
    ),
    Choose: createSpec(getOmittedDeclaration("Choose"), [], [axiom("ChooseDef", [], undefined)]),
    SubsetEq: declareSpec(
      "SubsetEq",
      2,
      ["Mem"],
      [
        axiom(
          "SubsetEqIntro",
          [],
          `(forall ((x Idv) (y Idv)) (! (=> (forall ((z Idv)) (=> (${MEM} z x) (${MEM} z y))) (${SUBSET_EQ} x y)) :pattern ((${SUBSET_EQ} x y))))`
        ),
        axiom(
          "SubsetEqElim",
          [],
          `(forall ((x Idv) (y Idv) (z Idv)) (! (=> (and (${SUBSET_EQ} x y) (${MEM} z x)) (${MEM} z y)) :pattern ((${SUBSET_EQ} x y) (${MEM} z x))))`
        )
      ],
      "Bool"
    ),
    Union: declareSpec(
      "Union",
      1,
      ["Mem"],
      [
        axiom(
          "UnionIntro",
          [],
          `(forall ((a Idv) (x Idv) (y Idv)) (! (=> (and (${MEM} y a) (${MEM} x y)) (${MEM} x (${UNION} a))) :pattern ((${MEM} y a) (${MEM} x (${UNION} a))) :pattern ((${MEM} x y) (${MEM} x (${UNION} a))) :pattern ((${MEM} y a) (${MEM} x y) (${UNION} a))))`
        ),
        axiom(
          "UnionElim",
          [],
          `(forall ((a Idv) (x Idv)) (! (=> (${MEM} x (${UNION} a)) (exists ((y Idv)) (and (${MEM} y a) (${MEM} x y)))) :pattern ((${MEM} x (${UNION} a)))))`
        )
      ]
    ),
    Subset: declareSpec(
      "Subset",
      1,
      ["Mem", "SubsetEq"],
      [
        axiom(
          "SubsetDefAlt",
          [],
          `(forall ((a Idv) (x Idv)) (! (= (${MEM} x (${SUBSET} a)) (${SUBSET_EQ} x a)) :pattern ((${MEM} x (${SUBSET} a))) :pattern ((${SUBSET_EQ} x a) (${SUBSET} a))))`
        )
      ]
    ),
    Cup: declareSpec(
      "Cup",
      2,
      ["Mem"],
      [getSetOperationDef("Cup", `(or (${MEM} x a) (${MEM} x b))`)]
    ),
    SetMinus: declareSpec(
      "SetMinus",
      2,
      ["Mem"],
      [getSetOperationDef("SetMinus", `(and (${MEM} x a) (not (${MEM} x b)))`)]
    ),
    NatSet: declareSpec(
      "NatSet",
      0,
      ["IntSet", "TIntLit_0", "Cast_Int", "IntLteq"],
      [
        axiom(
          "NatSetDef",
          [],
          `(forall ((x Idv)) (! (= (${MEM} x ${NAT_SET}) (and (${MEM} x ${INT_SET}) (${INT_LTEQ} (${CAST_INT} 0) x))) :pattern ((${MEM} x ${NAT_SET}))))`
        )
      ]
    ),
    IntRange: declareSpec(
      "IntRange",
      2,
      ["Mem", "IntSet", "IntLteq"],
      [
        axiom(
          "IntRangeDef",
          [],
          `(forall ((a Idv) (b Idv) (x Idv)) (! (= (${MEM} x (${INT_RANGE} a b)) (and (${MEM} x ${INT_SET}) (${INT_LTEQ} a x) (${INT_LTEQ} x b))) :pattern ((${MEM} x (${INT_RANGE} a b)))))`
        )
      ]
    ),
    FunIsafcn: declareSpec(
      "FunIsafcn",
      1,
      ["Mem", "FunDom", "FunFcn", "FunApp"],
      [
        axiom(
          "FunExt",
          [],
          `(forall ((f Idv) (g Idv)) (! (=> (and (${FUN_ISAFCN} f) (${FUN_ISAFCN} g) (= (${FUN_DOM} f) (${FUN_DOM} g)) (forall ((x Idv)) (=> (${MEM} x (${FUN_DOM} f)) (= (${FUN_APP} f x) (${FUN_APP} g x))))) (= f g)) :pattern ((${FUN_ISAFCN} f) (${FUN_ISAFCN} g))))`
        )
      ],
      "Bool"
    ),
    FunDom: declareSpec("FunDom", 1, ["FunFcn"], [axiom("FunDomDef", [], undefined)]),
    FunApp: declareSpec("FunApp", 2, ["Mem", "FunFcn"], [axiom("FunAppDef", [], undefined)]),
    // tlapm labels SeqSetElim1 and SeqSetElim2 SetSetElim1 and SetSetElim2.
    Seq: declareSpec(
      "Seq",
      1,
      [
        "Mem",
        "Len",
        "FunIsafcn",
        "FunDom",
        "FunApp",
        "IntSet",
        "NatSet",
        "IntRange",
        "Cast_Int",
        "Proj_Int"
      ],
      [
        axiom(
          "SeqSetIntro",
          [],
          `(forall ((a Idv) (s Idv)) (! (=> (and (${FUN_ISAFCN} s) (>= (${PROJ_INT} (${LEN} s)) 0) (forall ((i Idv)) (= (${MEM} i (${FUN_DOM} s)) (and (${MEM} i ${INT_SET}) (<= 1 (${PROJ_INT} i)) (<= (${PROJ_INT} i) (${PROJ_INT} (${LEN} s)))))) (forall ((i Int)) (=> (and (<= 1 i) (<= i (${PROJ_INT} (${LEN} s)))) (${MEM} (${FUN_APP} s (${CAST_INT} i)) a)))) (${MEM} s (${SEQ} a))) :pattern ((${MEM} s (${SEQ} a)))))`
        ),
        axiom(
          "SeqSetElim1",
          [],
          `(forall ((a Idv) (s Idv)) (! (=> (${MEM} s (${SEQ} a)) (and (${FUN_ISAFCN} s) (${MEM} (${LEN} s) ${NAT_SET}) (= (${FUN_DOM} s) (${INT_RANGE} (${CAST_INT} 1) (${LEN} s))))) :pattern ((${MEM} s (${SEQ} a)))))`,
          "SetSetElim1"
        ),
        axiom(
          "SeqSetElim2",
          [],
          `(forall ((a Idv) (s Idv) (i Int)) (! (=> (and (${MEM} s (${SEQ} a)) (<= 1 i) (<= i (${PROJ_INT} (${LEN} s)))) (${MEM} (${FUN_APP} s (${CAST_INT} i)) a)) :pattern ((${MEM} s (${SEQ} a)) (${FUN_APP} s (${CAST_INT} i)))))`,
          "SetSetElim2"
        )
      ]
    ),
    Len: declareSpec(
      "Len",
      1,
      ["FunDom", "IntRange", "Cast_Int"],
      [
        axiom(
          "SeqLenDef",
          [],
          `(forall ((s Idv) (z Int)) (=> (and (>= z 0) (= (${FUN_DOM} s) (${INT_RANGE} (${CAST_INT} 1) (${CAST_INT} z)))) (= (${LEN} s) (${CAST_INT} z))))`
        )
      ]
    ),
    BSeq: declareSpec("BSeq", 1, [], []),
    Cat: declareSpec("Cat", 2, SEQUENCE_DEPS, [
      axiom(
        "SeqCatTyping",
        [],
        `(forall ((a Idv) (s Idv) (t Idv)) (! (=> (and (${MEM} s (${SEQ} a)) (${MEM} t (${SEQ} a))) (${MEM} (${CAT} s t) (${SEQ} a))) :pattern ((${MEM} s (${SEQ} a)) (${CAT} s t)) :pattern ((${MEM} t (${SEQ} a)) (${CAT} s t))))`
      ),
      axiom(
        "SeqCatLen",
        [],
        `(forall ((s Idv) (t Idv)) (! (=> (and (${MEM} (${LEN} s) ${NAT_SET}) (${MEM} (${LEN} t) ${NAT_SET})) (= (${LEN} (${CAT} s t)) (${CAST_INT} (+ (${PROJ_INT} (${LEN} s)) (${PROJ_INT} (${LEN} t)))))) :pattern ((${CAT} s t))))`
      ),
      axiom(
        "SeqCatApp1",
        [],
        `(forall ((s Idv) (t Idv) (i Int)) (! (=> (and (${MEM} (${LEN} s) ${NAT_SET}) (${MEM} (${LEN} t) ${NAT_SET}) (<= 1 i) (<= i (${PROJ_INT} (${LEN} s)))) (= (${FUN_APP} (${CAT} s t) (${CAST_INT} i)) (${FUN_APP} s (${CAST_INT} i)))) :pattern ((${FUN_APP} (${CAT} s t) (${CAST_INT} i))) :pattern ((${CAT} s t) (${FUN_APP} s (${CAST_INT} i)))))`
      ),
      axiom(
        "SeqCatApp2",
        [],
        `(forall ((s Idv) (t Idv) (i Int)) (! (=> (and (${MEM} (${LEN} s) ${NAT_SET}) (${MEM} (${LEN} t) ${NAT_SET}) (<= i (+ (${PROJ_INT} (${LEN} s)) (${PROJ_INT} (${LEN} t)))) (< (${PROJ_INT} (${LEN} s)) i)) (= (${FUN_APP} (${CAT} s t) (${CAST_INT} i)) (${FUN_APP} t (${CAST_INT} (- i (${PROJ_INT} (${LEN} s))))))) :pattern ((${FUN_APP} (${CAT} s t) (${CAST_INT} i)))))`
      )
    ]),
    Append: declareSpec("Append", 2, SEQUENCE_DEPS, [
      axiom(
        "SeqAppendTyping",
        [],
        `(forall ((a Idv) (s Idv) (x Idv)) (! (=> (and (${MEM} s (${SEQ} a)) (${MEM} x a)) (${MEM} (${APPEND} s x) (${SEQ} a))) :pattern ((${MEM} s (${SEQ} a)) (${APPEND} s x))))`
      ),
      axiom(
        "SeqAppendLen",
        [],
        `(forall ((s Idv) (x Idv)) (! (=> (${MEM} (${LEN} s) ${NAT_SET}) (= (${LEN} (${APPEND} s x)) (${CAST_INT} (+ (${PROJ_INT} (${LEN} s)) 1)))) :pattern ((${APPEND} s x))))`
      ),
      axiom(
        "SeqAppendApp1",
        [],
        `(forall ((s Idv) (x Idv) (i Int)) (! (=> (and (${MEM} (${LEN} s) ${NAT_SET}) (<= 1 i) (<= i (${PROJ_INT} (${LEN} s)))) (= (${FUN_APP} (${APPEND} s x) (${CAST_INT} i)) (${FUN_APP} s (${CAST_INT} i)))) :pattern ((${FUN_APP} (${APPEND} s x) (${CAST_INT} i))) :pattern ((${APPEND} s x) (${FUN_APP} s (${CAST_INT} i)))))`
      ),
      axiom(
        "SeqAppendApp2",
        [],
        `(forall ((s Idv) (x Idv)) (! (=> (${MEM} (${LEN} s) ${NAT_SET}) (= (${FUN_APP} (${APPEND} s x) (${CAST_INT} (+ (${PROJ_INT} (${LEN} s)) 1))) x)) :pattern ((${APPEND} s x))))`
      )
    ]),
    Head: declareSpec(
      "Head",
      1,
      ["FunApp", "Cast_Int"],
      [
        axiom(
          "SeqHeadDef",
          [],
          `(forall ((s Idv)) (! (= (${HEAD} s) (${FUN_APP} s (${CAST_INT} 1))) :pattern ((${HEAD} s))))`
        )
      ]
    ),
    Tail: declareSpec("Tail", 1, SEQUENCE_DEPS, [
      axiom(
        "SeqTailTyping",
        [],
        `(forall ((a Idv) (s Idv)) (! (=> (and (${MEM} s (${SEQ} a)) (distinct (${PROJ_INT} (${LEN} s)) 0)) (${MEM} (${TAIL} s) (${SEQ} a))) :pattern ((${MEM} s (${SEQ} a)) (${TAIL} s))))`
      ),
      axiom(
        "SeqTailLen",
        [],
        `(forall ((s Idv)) (! (=> (and (${MEM} (${LEN} s) ${NAT_SET}) (distinct (${PROJ_INT} (${LEN} s)) 0)) (= (${LEN} (${TAIL} s)) (${CAST_INT} (- (${PROJ_INT} (${LEN} s)) 1)))) :pattern ((${TAIL} s))))`
      ),
      axiom(
        "SeqTailApp",
        [],
        `(forall ((s Idv) (i Int)) (! (=> (and (${MEM} (${LEN} s) ${NAT_SET}) (distinct (${PROJ_INT} (${LEN} s)) 0) (<= 1 i) (<= i (- (${PROJ_INT} (${LEN} s)) 1))) (= (${FUN_APP} (${TAIL} s) (${CAST_INT} i)) (${FUN_APP} s (${CAST_INT} (+ i 1))))) :pattern ((${FUN_APP} (${TAIL} s) (${CAST_INT} i)))))`
      )
    ]),
    SubSeq: declareSpec(
      "SubSeq",
      3,
      ["Mem", "Seq", "Len", "FunApp", "IntSet", "Cast_Int", "Proj_Int"],
      [
        axiom(
          "SeqSubseqTyping",
          [],
          `(forall ((a Idv) (s Idv) (x Int) (y Int)) (! (=> (or (< y x) (and (${MEM} s (${SEQ} a)) (<= 1 x) (<= y (${PROJ_INT} (${LEN} s))))) (${MEM} ${SUB_SEQ_RANGE} (${SEQ} a))) :pattern ((${MEM} s (${SEQ} a)) ${SUB_SEQ_RANGE})))`
        ),
        axiom(
          "SeqSubseqLen",
          [],
          `(forall ((s Idv) (x Int) (y Int)) (! (and (=> (<= x (+ y 1)) (= (${LEN} ${SUB_SEQ_RANGE}) (${CAST_INT} (- (+ y 1) x)))) (=> (> x (+ y 1)) (= (${LEN} ${SUB_SEQ_RANGE}) (${CAST_INT} 0)))) :pattern (${SUB_SEQ_RANGE})))`
        ),
        axiom(
          "SeqSubseqApp",
          [],
          `(forall ((s Idv) (x Int) (y Int) (z Int)) (! (=> (and (<= 1 x) (<= 1 z) (<= z (- (+ y 1) x))) (= (${FUN_APP} ${SUB_SEQ_RANGE} (${CAST_INT} z)) (${FUN_APP} s (${CAST_INT} (- (+ z x) 1))))) :pattern ((${FUN_APP} ${SUB_SEQ_RANGE} (${CAST_INT} z)))))`
        )
      ]
    ),
    Cast_Int: createSpec(
      declare(tla("Cast_Int"), 1, "Idv", "Int"),
      ["Mem", "IntSet", "Proj_Int"],
      [
        axiom(
          "CastInjAlt",
          ["Int"],
          `(forall ((x Int)) (! (= x (${PROJ_INT} (${CAST_INT} x))) :pattern ((${CAST_INT} x))))`
        ),
        axiom(
          "TypeGuardIntro",
          ["Int"],
          `(forall ((z Int)) (! (${MEM} (${CAST_INT} z) ${INT_SET}) :pattern ((${CAST_INT} z))))`
        ),
        axiom(
          "TypeGuardElim",
          ["Int"],
          `(forall ((x Idv)) (! (=> (${MEM} x ${INT_SET}) (= x (${CAST_INT} (${PROJ_INT} x)))) :pattern ((${MEM} x ${INT_SET}))))`
        )
      ]
    ),
    Cast_Bool: createSpec(
      declare(tla("Cast_Bool"), 1, "Idv", "Bool"),
      ["Mem", "BoolSet", "Tt_Idv"],
      [
        axiom(
          "CastInjAlt",
          ["Bool"],
          `(and (= (${CAST_BOOL} true) ${TT_IDV}) (distinct (${CAST_BOOL} false) ${TT_IDV}))`
        ),
        axiom(
          "TypeGuardIntro",
          ["Bool"],
          `(forall ((z Bool)) (! (${MEM} (${CAST_BOOL} z) ${BOOL_SET}) :pattern ((${CAST_BOOL} z))))`
        ),
        axiom(
          "TypeGuardElim",
          ["Bool"],
          `(forall ((x Idv)) (! (=> (${MEM} x ${BOOL_SET}) (or (= x (${CAST_BOOL} true)) (= x (${CAST_BOOL} false)))) :pattern ((${MEM} x ${BOOL_SET}))))`
        )
      ]
    ),
    Proj_Int: createSpec(declare(tla("Proj_Int"), 1, "Int"), [], []),
    SetExtTrigger: declareSpec("SetExtTrigger", 2, [], [], "Bool"),
    IsSetOf: declareSpec("IsSetOf", 1, [], [], "Bool"),
    BoolSet: declareSpec("BoolSet", 0, [], []),
    StrSet: declareSpec("StrSet", 0, [], []),
    IntSet: declareSpec("IntSet", 0, [], []),
    Tt_Idv: declareSpec("Tt_Idv", 0, [], []),
    TIntLteq: createSpec(undefined, ["IntLteq"], [getTyping("IntLteq")]),
    TIntLt: createSpec(undefined, ["IntLteq"], [getTyping("IntLteq")]),
    TIntGteq: createSpec(undefined, ["IntLteq"], [getTyping("IntLteq")]),
    TIntGt: createSpec(undefined, ["IntLteq"], [getTyping("IntLteq")]),
    TIntPlus: createSpec(undefined, ["IntPlus"], []),
    TIntMinus: createSpec(undefined, ["IntMinus"], []),
    TIntTimes: createSpec(undefined, ["IntTimes"], []),
    TIntUminus: createSpec(undefined, ["IntUminus"], [])
  })
)

const TYPED_OPERATOR_SPECS = new Map<string, SymbolSpec>(
  Object.entries(TYPED_OPERATORS).map(([name, typed]) => [
    name,
    declareSpec(
      name,
      typed[1],
      ["Cast_Int"],
      [getTyping(name)],
      name === "IntLteq" ? "Bool" : "Idv"
    )
  ])
)

const TINT_LIT_SPEC = createSpec(undefined, [], [])

const SELECT_SEQ_ARITH = createSpec(
  getOmittedDeclaration("SelectSeq"),
  ["Mem", "Seq", "Len", "Append", "FunApp", "FunDom", "IntSet", "NatSet", "Tuple_0", "Proj_Int"],
  [
    axiom("SeqSelectseqTyping", [], undefined),
    axiom("SeqSelectseqLen", [], undefined),
    axiom("SeqSelectseqNil", [], undefined),
    axiom("SeqSelectseqApp", [], undefined),
    axiom("SeqSelectseqAppend", [], undefined)
  ]
)

const SELECT_SEQ_NO_ARITH = createSpec(
  getOmittedDeclaration("SelectSeq"),
  ["Mem", "Seq", "Len", "Append", "FunApp", "FunDom", "IntSet", "NatSet", "Tuple_0", "IntLteq"],
  SELECT_SEQ_ARITH.axioms
)

const MEM_SPEC_EXT = declareSpec(
  "Mem",
  2,
  ["SetExtTrigger"],
  [
    axiom(
      "SetExt",
      [],
      `(forall ((x Idv) (y Idv)) (! (=> (forall ((z Idv)) (= (${MEM} z x) (${MEM} z y))) (= x y)) :pattern ((${SET_EXT_TRIGGER} x y))))`
    )
  ],
  "Bool"
)

const MEM_SPEC_NO_EXT = declareSpec("Mem", 2, [], [], "Bool")

const CAP_DEF_AXIOM = getSetOperationDef("Cap", `(and (${MEM} x a) (${MEM} x b))`)
const CAP_SPEC_EXT = declareSpec(
  "Cap",
  2,
  ["Mem", "SetEnum_0", "SetExtTrigger"],
  [
    CAP_DEF_AXIOM,
    axiom(
      "DisjointTrigger",
      [],
      `(forall ((x Idv) (y Idv)) (! (${SET_EXT_TRIGGER} (${CAP} x y) ${tla("SetEnum_0")}) :pattern ((${CAP} x y))))`
    )
  ]
)
const CAP_SPEC_NO_EXT = declareSpec("Cap", 2, ["Mem"], [CAP_DEF_AXIOM])

const SET_ST_DEF_AXIOM = axiom("SetStDef", [], undefined)
const SET_ST_SPEC_EXT = createSpec(
  getOmittedDeclaration("SetSt"),
  ["Mem", "SetEnum_0", "SetExtTrigger"],
  [SET_ST_DEF_AXIOM, axiom("EmptyComprehensionTrigger", [], undefined)]
)
const SET_ST_SPEC_NO_EXT = createSpec(getOmittedDeclaration("SetSt"), ["Mem"], [SET_ST_DEF_AXIOM])

const FUN_TYPING_AXIOM = axiom("FunTyping", [], undefined)
const FUN_SET_BASE_AXIOMS = [
  axiom(
    "FunSetIntro",
    [],
    `(forall ((a Idv) (b Idv) (f Idv)) (! (=> (and (${FUN_ISAFCN} f) (= (${FUN_DOM} f) a) (forall ((x Idv)) (=> (${MEM} x a) (${MEM} (${FUN_APP} f x) b)))) (${MEM} f (${FUN_SET} a b))) :pattern ((${MEM} f (${FUN_SET} a b)))))`
  ),
  axiom(
    "FunSetElim1",
    [],
    `(forall ((a Idv) (b Idv) (f Idv)) (! (=> (${MEM} f (${FUN_SET} a b)) (and (${FUN_ISAFCN} f) (= (${FUN_DOM} f) a))) :pattern ((${MEM} f (${FUN_SET} a b)))))`
  ),
  axiom(
    "FunSetElim2",
    [],
    `(forall ((a Idv) (b Idv) (f Idv) (x Idv)) (! (=> (and (${MEM} f (${FUN_SET} a b)) (${MEM} x a)) (${MEM} (${FUN_APP} f x) b)) :pattern ((${MEM} f (${FUN_SET} a b)) (${MEM} x a)) :pattern ((${MEM} f (${FUN_SET} a b)) (${FUN_APP} f x))))`
  )
]
const FUN_SET_BASE = declareSpec(
  "FunSet",
  2,
  ["Mem", "FunIsafcn", "FunDom", "FunApp"],
  FUN_SET_BASE_AXIOMS
)
const FUN_SET_WITH_TYPING = declareSpec("FunSet", 2, FUN_SET_BASE.deps, [
  ...FUN_SET_BASE_AXIOMS,
  FUN_TYPING_AXIOM
])

const FUN_CONSTR_ISAFCN = axiom("FunConstrIsafcn", [], undefined)
const FUN_FCN_BASE = createSpec(
  getOmittedDeclaration("FunFcn"),
  ["FunIsafcn"],
  [FUN_CONSTR_ISAFCN]
)
const FUN_FCN_WITH_TYPING = createSpec(FUN_FCN_BASE.declaration, FUN_FCN_BASE.deps, [
  FUN_CONSTR_ISAFCN,
  FUN_TYPING_AXIOM
])

const FUN_EXCEPT_UPDATED = `(${FUN_EXCEPT} f x y)`
const FUN_EXCEPT_BASE_AXIOMS = [
  axiom(
    "FunExceptIsafcn",
    [],
    `(forall ((f Idv) (x Idv) (y Idv)) (! (${FUN_ISAFCN} ${FUN_EXCEPT_UPDATED}) :pattern (${FUN_EXCEPT_UPDATED})))`
  ),
  axiom(
    "FunExceptDomDef",
    [],
    `(forall ((f Idv) (x Idv) (y Idv)) (! (= (${FUN_DOM} ${FUN_EXCEPT_UPDATED}) (${FUN_DOM} f)) :pattern (${FUN_EXCEPT_UPDATED})))`
  ),
  axiom(
    "FunExceptAppDef1",
    [],
    `(forall ((f Idv) (x Idv) (y Idv)) (! (=> (${MEM} x (${FUN_DOM} f)) (= (${FUN_APP} ${FUN_EXCEPT_UPDATED} x) y)) :pattern (${FUN_EXCEPT_UPDATED})))`
  ),
  axiom(
    "FunExceptAppDef2",
    [],
    `(forall ((f Idv) (x Idv) (y Idv) (z Idv)) (! (=> (${MEM} z (${FUN_DOM} f)) (and (=> (= z x) (= (${FUN_APP} ${FUN_EXCEPT_UPDATED} z) y)) (=> (distinct z x) (= (${FUN_APP} ${FUN_EXCEPT_UPDATED} z) (${FUN_APP} f z))))) :pattern ((${FUN_APP} ${FUN_EXCEPT_UPDATED} z)) :pattern (${FUN_EXCEPT_UPDATED} (${FUN_APP} f z))))`
  )
]
const FUN_EXCEPT_BASE = declareSpec(
  "FunExcept",
  3,
  ["Mem", "FunIsafcn", "FunDom", "FunApp"],
  FUN_EXCEPT_BASE_AXIOMS
)

const preResolveAxioms = (axioms: Array<Axiom>): Array<Axiom> =>
  axioms.map((entry) =>
    entry.formula !== undefined && entry.resolvedFormula === undefined
      ? axiom(entry.name, entry.args, entry.formula, entry.label, true)
      : entry
  )

const SET_ENUM_SPECS: Array<SymbolSpec> = Array.from(
  { length: 9 },
  (_, n) => declareSpec(`SetEnum_${n}`, n, ["Mem"], preResolveAxioms(getEnumeration(n)))
)

const TUPLE_SPECS_ARITH: Array<SymbolSpec> = Array.from({ length: 9 }, (_, count) =>
  declareSpec(
    `Tuple_${count}`,
    count,
    count === 0
      ? ["FunIsafcn", "Cast_Int", "Seq", "Len"]
      : ["FunIsafcn", "FunDom", "FunApp", `SetEnum_${count}`, "Cast_Int", "Mem", "Seq", "Len"],
    preResolveAxioms(getTupleAxioms(count, false, true))
  ))

const PRODUCT_SPECS_ARITH: Array<SymbolSpec> = Array.from({ length: 9 }, (_, count) =>
  declareSpec(
    `Product_${count}`,
    count,
    ["Mem", `Tuple_${count}`, "FunApp", "Cast_Int", "Proj_Int"],
    preResolveAxioms(
      getComponentSet(
        "Product",
        [count],
        tla(`Product_${count}`),
        tla(`Tuple_${count}`),
        getIntegers(count, true),
        "t"
      )
    )
  ))

const INT_LIT_0_SYM = tla("IntLit_0")
const INT_LIT_1_SYM = tla("IntLit_1")
const STR_LIT_DEPS = ["Mem", "StrSet"]
const NON_NEG_IS_POS_AXIOM = axiom(
  "NonNegIsPos",
  [],
  `(forall ((x Idv)) (! (=> (and (${INT_LTEQ} ${INT_LIT_0_SYM} x) (distinct ${INT_LIT_0_SYM} x)) (${INT_LTEQ} ${INT_LIT_1_SYM} x)) :pattern ((${INT_LTEQ} ${INT_LIT_0_SYM} x))))`
)

const parseTrailingNonNegInt = (name: string, prefixLen: number): number => {
  const len = name.length
  if (len <= prefixLen) return -1
  let val = 0
  for (let i = prefixLen; i < len; i++) {
    const c = name.charCodeAt(i)
    if (c < 48 || c > 57) return -1
    val = val * 10 + (c - 48)
  }
  return val
}

const TRIG_EQ_SET_IDV_SPEC = declareSpec(
  "TrigEq_Set$Idv$",
  2,
  ["SetExtTrigger"],
  [
    axiom(
      "ExtTrigEqDef",
      [getTypeKey(SET_OF_IDV)],
      `(forall ((x Idv) (y Idv)) (! (= (${tla("TrigEq_Set$Idv$")} x y) (= x y)) :pattern ((${
        tla("TrigEq_Set$Idv$")
      } x y))))`,
      `ExtTrigEqDef ${getTypeName(SET_OF_IDV)}`,
      true
    ),
    axiom(
      "ExtTrigEqTrigger",
      [getTypeKey(IDV)],
      `(forall ((x Idv) (y Idv)) (! (${SET_EXT_TRIGGER} x y) :pattern ((${tla("TrigEq_Set$Idv$")} x y))))`,
      `ExtTrigEqTrigger ${getTypeName(IDV)}`,
      true
    )
  ],
  "Bool"
)

export const getSymbolSpec = (name: string, state: CollectState): SymbolSpec => {
  if (state.anonymous.size > 0) {
    const anonymous = state.anonymous.get(name)
    if (anonymous !== undefined) return declareSpec(name, anonymous, [], [])
  }
  const isArithmetic = state.encoding.isArithmetic
  if (!isArithmetic) {
    const untyped = getUntypedSpec(name)
    if (untyped) return untyped
  }
  const known = STATIC_SPECS.get(name)
  if (known !== undefined) return known
  const typed = TYPED_OPERATOR_SPECS.get(name)
  if (typed !== undefined) return typed
  switch (name) {
    case "Mem":
      return state.encoding.isSetExtensional ? MEM_SPEC_EXT : MEM_SPEC_NO_EXT
    case "Cap":
      return state.encoding.isSetExtensional ? CAP_SPEC_EXT : CAP_SPEC_NO_EXT
    case "SetSt":
      return state.encoding.isSetExtensional ? SET_ST_SPEC_EXT : SET_ST_SPEC_NO_EXT
    case "SelectSeq":
      return isArithmetic ? SELECT_SEQ_ARITH : SELECT_SEQ_NO_ARITH
    case "FunSet":
      state.isFunSet = true
      return state.isFunConstr ? FUN_SET_WITH_TYPING : FUN_SET_BASE
    case "FunFcn":
      state.isFunConstr = true
      return state.isFunSet ? FUN_FCN_WITH_TYPING : FUN_FCN_BASE
    case "FunExcept": {
      state.isExcept = true
      if (state.tuples.length === 0 && state.records.length === 0) return FUN_EXCEPT_BASE
      return createSpec(FUN_EXCEPT_BASE.declaration, FUN_EXCEPT_BASE.deps, [
        ...FUN_EXCEPT_BASE_AXIOMS,
        ...state.tuples.flatMap((count) => getTupleExcepts(count, isArithmetic)),
        ...state.records.flatMap(getRecordExcepts)
      ])
    }
  }
  if (name.startsWith("StrLit_")) {
    const value = name.slice(7)
    const symbol = tlaStrLit(value)
    const strings = state.strings
    const stringSymbols = state.stringSymbols
    const prevLen = strings.length
    const axioms: Array<Axiom> = []
    axioms.length = prevLen + 1
    axioms[0] = groundAxiom("StrLitIsstr", [value], `(${MEM} ${symbol} ${STR_SET})`)
    for (let i = 0; i < prevLen; i++) {
      axioms[i + 1] = groundAxiom(
        "StrLitDistinct",
        [value, strings[i]],
        `(distinct ${symbol} ${stringSymbols[i]})`
      )
    }
    strings.push(value)
    stringSymbols.push(symbol)
    return createSpec(declare(symbol, 0), STR_LIT_DEPS, axioms)
  }
  if (name.startsWith("TIntLit_")) return TINT_LIT_SPEC
  if (name.startsWith("SetEnum_")) {
    const count = parseTrailingNonNegInt(name, 8)
    if (count >= 0) {
      if (count < SET_ENUM_SPECS.length) return SET_ENUM_SPECS[count]
      return declareSpec(name, count, ["Mem"], getEnumeration(count))
    }
  }
  if (name.startsWith("Tuple_")) {
    const count = parseTrailingNonNegInt(name, 6)
    if (count >= 0) {
      state.tuples.push(count)
      if (isArithmetic && !state.isExcept && count < TUPLE_SPECS_ARITH.length) {
        return TUPLE_SPECS_ARITH[count]
      }
      const indexes = isArithmetic
        ? ["Cast_Int"]
        : count === 0
        ? ["IntLit_0"]
        : getLiteralNames(count)
      const deps = count === 0
        ? ["FunIsafcn", ...indexes, "Seq", "Len"]
        : ["FunIsafcn", "FunDom", "FunApp", `SetEnum_${count}`, ...indexes, "Mem", "Seq", "Len"]
      return declareSpec(name, count, deps, getTupleAxioms(count, state.isExcept, isArithmetic))
    }
  }
  if (name.startsWith("Product_")) {
    const count = parseTrailingNonNegInt(name, 8)
    if (count >= 0) {
      if (isArithmetic && count < PRODUCT_SPECS_ARITH.length) return PRODUCT_SPECS_ARITH[count]
      return declareSpec(
        name,
        count,
        [
          "Mem",
          `Tuple_${count}`,
          "FunApp",
          ...(isArithmetic ? ["Cast_Int", "Proj_Int"] : getLiteralNames(count))
        ],
        getComponentSet(
          "Product",
          [count],
          tla(name),
          tla(`Tuple_${count}`),
          getIntegers(count, isArithmetic),
          "t"
        )
      )
    }
  }
  if (name.startsWith("SetOf_")) {
    const count = parseTrailingNonNegInt(name, 6)
    if (count >= 0) {
      const axioms = [
        axiom("SetOfIntro", [count], undefined),
        axiom("SetOfElim", [count], undefined)
      ]
      if (!state.encoding.isSetExtensional) {
        return createSpec(getOmittedDeclaration(name), ["Mem"], axioms)
      }
      return createSpec(
        getOmittedDeclaration(name),
        ["Mem", "IsSetOf"],
        [
          ...axioms,
          axiom("AssertIsSetOf", [count], undefined),
          axiom(
            "CompareSetOfTrigger",
            [],
            forall(["a", "b"], `(${SET_EXT_TRIGGER} a b)`, [
              [`(${IS_SET_OF} a)`, `(${IS_SET_OF} b)`]
            ])
          )
        ]
      )
    }
  }
  const symbol = tla(name)
  if (name.startsWith("IntLit_")) {
    const integer = /^IntLit_(\d+)$/.exec(name)
    if (integer) {
      const value = integer[1]
      const bigVal = BigInt(value)
      const integers = state.integers
      const integerSymbols = state.integerSymbols
      const isPositivityNeeded = value === "0" && !isArithmetic
      const axioms: Array<Axiom> = [
        groundAxiom("IntLitIsint", [bigVal], `(${MEM} ${symbol} ${INT_SET})`),
        groundAxiom(
          "IntLitZeroCmp",
          [bigVal],
          value === "0"
            ? `(${INT_LTEQ} ${symbol} ${INT_LIT_0_SYM})`
            : `(${INT_LTEQ} ${INT_LIT_0_SYM} ${symbol})`
        )
      ]
      for (let i = 0; i < integers.length; i++) {
        axioms.push(
          groundAxiom(
            "IntLitDistinct",
            [BigInt(integers[i]), bigVal],
            `(distinct ${integerSymbols[i]} ${symbol})`
          )
        )
      }
      if (isPositivityNeeded) axioms.push(NON_NEG_IS_POS_AXIOM)
      integers.push(value)
      integerSymbols.push(symbol)
      return createSpec(
        declare(symbol, 0),
        ["Mem", "IntSet", "IntLit_0", "IntLteq", ...(isPositivityNeeded ? ["IntLit_1"] : [])],
        axioms
      )
    }
  }
  if (name.startsWith("TrigEq_")) {
    const customType = state.setTypes.get(name)
    if (customType === undefined && name === "TrigEq_Set$Idv$") return TRIG_EQ_SET_IDV_SPEC
    const type = customType ?? SET_OF_IDV
    const element = type.kind === "Set" ? type.element : IDV
    return declareSpec(
      name,
      2,
      ["SetExtTrigger"],
      [
        axiom(
          "ExtTrigEqDef",
          [getTypeKey(type)],
          `(forall ((x Idv) (y Idv)) (! (= (${symbol} x y) (= x y)) :pattern ((${symbol} x y))))`,
          `ExtTrigEqDef ${getTypeName(type)}`
        ),
        axiom(
          "ExtTrigEqTrigger",
          [getTypeKey(element)],
          `(forall ((x Idv) (y Idv)) (! (${SET_EXT_TRIGGER} x y) :pattern ((${symbol} x y))))`,
          `ExtTrigEqTrigger ${getTypeName(element)}`
        )
      ],
      "Bool"
    )
  }
  if (name.startsWith("Record_")) {
    const record = state.recordFields.get(name.slice(7))
    if (record) {
      const fields = record.fields
      state.records.push(record)
      return declareSpec(
        name,
        fields.length,
        [
          "FunIsafcn",
          "FunDom",
          "FunApp",
          `SetEnum_${fields.length}`,
          ...fields.map((field) => `StrLit_${field}`)
        ],
        getRecordAxioms(record, state.isExcept)
      )
    }
  }
  if (name.startsWith("RecordSet_")) {
    const record = state.recordFields.get(name.slice(10))
    if (record) {
      const fields = record.fields
      const constructor = `Record_${record.suffix}`
      return declareSpec(
        name,
        fields.length,
        ["Mem", constructor, "FunApp", ...fields.map((field) => `StrLit_${field}`)],
        getComponentSet("RecSet", [fields], symbol, tla(constructor), getFieldKeys(fields), "r")
      )
    }
  }
  throw new TlaUnsupportedError(`the symbol ${name}`)
}
