import type { Bound, Defn, Expr, Locus, Sequent } from "./expression.ts"
import type { OldMethod } from "./pragma.ts"

export type StepNumber =
  | { kind: "Named"; level: number; label: string; isAnonymous: boolean }
  | { kind: "Unnamed"; level: number; id: number }

export type UseDef = ({ kind: "Dvar"; name: string } | { kind: "Dx"; index: number }) & {
  location?: Locus | undefined
}

export interface Usable {
  facts: Array<Expr>
  defs: Array<UseDef>
}

type Omission = "Implicit" | "Explicit" | "Elsewhere"

export type ObligationKind =
  | { kind: "Main" }
  | { kind: "Support" }
  | { kind: "Error"; message: string }
  | { kind: "Omitted"; omission: Omission }

export type Obligation = SelectedObligation | "Skipped"

export interface SelectedObligation {
  sequent: Sequent
  location: Locus | undefined
  kind: ObligationKind
  method?: OldMethod | undefined
  isEnabledAxiomsSound?: boolean | undefined
}

interface ProofProps {
  location?: Locus | undefined
  step?: StepNumber | undefined
  obligation?: Obligation | undefined
  method?: OldMethod | undefined
  useLocation?: Locus | undefined
  isSuppressed?: boolean | undefined
  isEnabledAxiomsSound?: boolean | undefined
}

export type Proof = ProofCore & ProofProps

type ProofCore =
  | { kind: "Obvious" }
  | { kind: "Omitted"; omission: Omission }
  | { kind: "By"; usable: Usable; isOnly: boolean }
  | { kind: "Steps"; steps: Array<Step>; qed: QedStep }
  | { kind: "Error"; message: string }

interface QedStep extends ProofProps {
  proof: Proof
}

export type Step = StepCore & ProofProps

type StepCore =
  | { kind: "Hide"; usable: Usable }
  | { kind: "Define"; definitions: Array<Defn> }
  | { kind: "Assert"; sequent: Sequent; proof: Proof }
  | { kind: "Suffices"; sequent: Sequent; proof: Proof }
  | { kind: "Pcase"; expression: Expr; proof: Proof }
  | { kind: "Pick"; bounds: Array<Bound>; expression: Expr; proof: Proof }
  | { kind: "Use"; usable: Usable; isOnly: boolean }
  | { kind: "Have"; expression: Expr }
  | { kind: "Take"; bounds: Array<Bound> }
  | { kind: "Witness"; expressions: Array<Expr> }
  | { kind: "Forget"; count: number }

export const getStepName = (step: StepNumber) =>
  step.kind === "Named" ? `<${step.level}>${step.label}` : `<${step.level}>`

export interface Counter {
  value: number
}

export const getUnique = (counter: Counter) => ++counter.value
