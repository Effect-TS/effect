/**
 * Finite-state refinement checking for TypeScript implementations and abstract contracts.
 *
 * @stability experimental
 * @since 0.0.1
 */

/** A named transition from one state to another. */
export interface Transition<State, Action> {
  readonly action: Action
  readonly state: State
}

/** The finite transition system explored by the checker. */
export interface Model<State, Action> {
  readonly initial: ReadonlyArray<State>
  readonly actions: ReadonlyArray<(state: State) => ReadonlyArray<Transition<State, Action>>>
  readonly key: (state: State) => string
  readonly invariants?: ReadonlyArray<Invariant<State>>
}

/** A state property checked for every reachable state. */
export interface Invariant<State> {
  readonly name: string
  readonly holds: (state: State) => boolean
}

/** The abstract transition relation used by a refinement proof. */
export interface Contract<State, Action> {
  readonly initial: (state: State) => boolean
  readonly step: (before: State, action: Action, after: State) => boolean
  readonly invariants?: ReadonlyArray<Invariant<State>>
}

/** A lemma required by a contract or refinement proof. */
export interface Lemma<State> {
  readonly id: string
  readonly description?: string
  readonly holds: (state: State) => boolean
}

/** A finite exploration bound. */
export interface Bounds {
  readonly maxStates?: number
}

/** A concrete model and its mapping into an abstract contract. */
export interface Refinement<State, Action, AbstractState, AbstractAction> {
  readonly concrete: Model<State, Action>
  readonly contract: Contract<AbstractState, AbstractAction>
  readonly mapState: (state: State) => AbstractState
  readonly mapAction: (action: Action) => AbstractAction
  readonly abstractKey: (state: AbstractState) => string
  readonly lemmas?: ReadonlyArray<Lemma<AbstractState>>
  readonly bounds?: Bounds
}

/** A state path ending at a failed obligation. */
export interface Counterexample<State, Action> {
  readonly states: ReadonlyArray<State>
  readonly actions: ReadonlyArray<Action>
  readonly reason: string
}

/** The outcome of a refinement exploration. */
export interface RefinementResult<State, Action, AbstractState> {
  readonly status: "proved" | "failed" | "conditional" | "inconclusive"
  readonly statesExplored: number
  readonly transitionsExplored: number
  readonly assumptions: ReadonlyArray<{
    readonly id: string
    readonly status: "assumed" | "proved"
  }>
  readonly counterexample?: Counterexample<State, Action>
  readonly mappedStates?: ReadonlyArray<AbstractState>
}

interface Node<State, Action> {
  readonly state: State
  readonly pathStates: ReadonlyArray<State>
  readonly pathActions: ReadonlyArray<Action>
}

const getCounterexample = <State, Action>(
  node: Node<State, Action>,
  state: State,
  action: Action | undefined,
  reason: string
): Counterexample<State, Action> => ({
  states: [...node.pathStates, state],
  actions: action === undefined ? node.pathActions : [...node.pathActions, action],
  reason
})

const checkInvariants = <State, Action>(
  state: State,
  invariants: ReadonlyArray<Invariant<State>> | undefined,
  node: Node<State, Action>
): Counterexample<State, Action> | undefined => {
  for (const invariant of invariants ?? []) {
    if (!invariant.holds(state)) {
      return getCounterexample(node, state, undefined, `Invariant ${invariant.name} is violated`)
    }
  }
  return undefined
}

/** Explores a concrete model and checks that it refines the supplied contract. */
export const checkRefinement = <State, Action, AbstractState, AbstractAction>(
  refinement: Refinement<State, Action, AbstractState, AbstractAction>
): RefinementResult<State, Action, AbstractState> => {
  const maxStates = refinement.bounds?.maxStates ?? 100_000
  const queue: Array<Node<State, Action>> = refinement.concrete.initial.map((state) => ({
    state,
    pathStates: [state],
    pathActions: []
  }))
  const seen = new Set<string>()
  const mappedStates: Array<AbstractState> = []
  let transitionsExplored = 0
  let conditional = false

  conditional = (refinement.lemmas?.length ?? 0) > 0

  while (queue.length > 0) {
    if (seen.size >= maxStates) {
      return {
        status: "inconclusive",
        statesExplored: seen.size,
        transitionsExplored,
        assumptions: (refinement.lemmas ?? []).map((lemma) => ({
          id: lemma.id,
          status: "assumed"
        })),
        mappedStates
      }
    }

    const node = queue.shift()
    if (node === undefined) break
    const concreteKey = refinement.concrete.key(node.state)
    if (seen.has(concreteKey)) continue
    seen.add(concreteKey)

    const abstractState = refinement.mapState(node.state)
    mappedStates.push(abstractState)

    if (!refinement.contract.initial(abstractState) && node.pathActions.length === 0) {
      return {
        status: "failed",
        statesExplored: seen.size,
        transitionsExplored,
        assumptions: (refinement.lemmas ?? []).map((lemma) => ({
          id: lemma.id,
          status: "assumed"
        })),
        counterexample: getCounterexample(
          node,
          node.state,
          undefined,
          "Initial state is outside the abstract contract"
        ),
        mappedStates
      }
    }

    const concreteInvariantFailure = checkInvariants(node.state, refinement.concrete.invariants, node)
    if (concreteInvariantFailure !== undefined) {
      return {
        status: "failed",
        statesExplored: seen.size,
        transitionsExplored,
        assumptions: (refinement.lemmas ?? []).map((lemma) => ({
          id: lemma.id,
          status: "assumed"
        })),
        counterexample: concreteInvariantFailure,
        mappedStates
      }
    }

    for (const invariant of refinement.contract.invariants ?? []) {
      if (!invariant.holds(abstractState)) {
        return {
          status: "failed",
          statesExplored: seen.size,
          transitionsExplored,
          assumptions: (refinement.lemmas ?? []).map((lemma) => ({
            id: lemma.id,
            status: "assumed"
          })),
          counterexample: getCounterexample(node, node.state, undefined, `Invariant ${invariant.name} is violated`),
          mappedStates
        }
      }
    }

    for (const lemma of refinement.lemmas ?? []) {
      if (!lemma.holds(abstractState)) {
        return {
          status: "failed",
          statesExplored: seen.size,
          transitionsExplored,
          assumptions: (refinement.lemmas ?? []).map((innerLemma) => ({
            id: innerLemma.id,
            status: "assumed"
          })),
          counterexample: getCounterexample(node, node.state, undefined, `Lemma ${lemma.id} is violated`),
          mappedStates
        }
      }
    }

    for (const getTransitions of refinement.concrete.actions) {
      for (const transition of getTransitions(node.state)) {
        transitionsExplored++
        const nextAbstractState = refinement.mapState(transition.state)
        const isStutter = refinement.abstractKey(abstractState) === refinement.abstractKey(nextAbstractState)
        const abstractAction = refinement.mapAction(transition.action)
        if (!isStutter && !refinement.contract.step(abstractState, abstractAction, nextAbstractState)) {
          return {
            status: "failed",
            statesExplored: seen.size,
            transitionsExplored,
            assumptions: (refinement.lemmas ?? []).map((lemma) => ({
              id: lemma.id,
              status: "assumed"
            })),
            counterexample: getCounterexample(
              node,
              transition.state,
              transition.action,
              "Concrete transition is outside the abstract contract"
            ),
            mappedStates
          }
        }
        queue.push({
          state: transition.state,
          pathStates: [...node.pathStates, transition.state],
          pathActions: [...node.pathActions, transition.action]
        })
      }
    }
  }

  return {
    status: conditional ? "conditional" : "proved",
    statesExplored: seen.size,
    transitionsExplored,
    assumptions: (refinement.lemmas ?? []).map((lemma) => ({
      id: lemma.id,
      status: "assumed"
    })),
    mappedStates
  }
}
