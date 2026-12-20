import type { Bound, Defn, Expr, Locus, Sequent } from "./expression";
import type { OldMethod } from "./pragma";

export type StepNumber =
  | { kind: "Named"; level: number; label: string; isAnonymous: boolean }
  | { kind: "Unnamed"; level: number; id: number };

export type UseDef = ({ kind: "Dvar"; name: string } | { kind: "Dx"; index: number }) & {
  location?: Locus;
};

export interface Usable {
  facts: Expr[];
  defs: UseDef[];
}

type Omission = "Implicit" | "Explicit" | "Elsewhere";

export type ObligationKind =
  | { kind: "Main" }
  | { kind: "Support" }
  | { kind: "Error"; message: string }
  | { kind: "Omitted"; omission: Omission };

export type Obligation = SelectedObligation | "Skipped";

interface SelectedObligation {
  sequent: Sequent;
  location: Locus | undefined;
  kind: ObligationKind;
  method?: OldMethod;
  isEnabledAxiomsSound?: boolean;
}

interface ProofProps {
  location?: Locus;
  step?: StepNumber;
  obligation?: Obligation;
  method?: OldMethod;
  useLocation?: Locus;
  isSuppressed?: boolean;
  isEnabledAxiomsSound?: boolean;
}

export type Proof = ProofCore & ProofProps;

type ProofCore =
  | { kind: "Obvious" }
  | { kind: "Omitted"; omission: Omission }
  | { kind: "By"; usable: Usable; isOnly: boolean }
  | { kind: "Steps"; steps: Step[]; qed: QedStep }
  | { kind: "Error"; message: string };

interface QedStep extends ProofProps {
  proof: Proof;
}

export type Step = StepCore & ProofProps;

type StepCore =
  | { kind: "Hide"; usable: Usable }
  | { kind: "Define"; definitions: Defn[] }
  | { kind: "Assert"; sequent: Sequent; proof: Proof }
  | { kind: "Suffices"; sequent: Sequent; proof: Proof }
  | { kind: "Pcase"; expression: Expr; proof: Proof }
  | { kind: "Pick"; bounds: Bound[]; expression: Expr; proof: Proof }
  | { kind: "Use"; usable: Usable; isOnly: boolean }
  | { kind: "Have"; expression: Expr }
  | { kind: "Take"; bounds: Bound[] }
  | { kind: "Witness"; expressions: Expr[] }
  | { kind: "Forget"; count: number };

export const getStepName = (step: StepNumber) =>
  step.kind === "Named" ? `<${step.level}>${step.label}` : `<${step.level}>`;

export interface Counter {
  value: number;
}

export const getUnique = (counter: Counter) => ++counter.value;
