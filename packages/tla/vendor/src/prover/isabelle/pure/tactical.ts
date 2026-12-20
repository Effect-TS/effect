import { isIsabelleError } from "../../../errors";
import {
  appendSeq,
  emptySeq,
  filterSeq,
  deferSeq,
  makeSeq,
  mapsSeq,
  ofCell,
  singleSeq,
  type Cell,
  type Seq,
} from "./seq";
import { cons, type List } from "./list";
import { aconv, type Term } from "./term";
import { nprems, tryPremOf, type Thm } from "./thm";

export type Tactic = (state: Thm) => Seq<Thm>;
export type GoalTactic = (index: number) => Tactic;

export const allTac: Tactic = (state) => singleSeq(state);
export const noTac: Tactic = () => emptySeq;

export const thenTac =
  (first: Tactic, second: Tactic): Tactic =>
  (state) =>
    mapsSeq(second, first(state));

export const orElse =
  (first: Tactic, second: Tactic): Tactic =>
  (state) => {
    const cell = first(state).pull();
    return cell === undefined ? second(state) : ofCell(cell);
  };

export const appendTac =
  (first: Tactic, second: Tactic): Tactic =>
  (state) =>
    appendSeq(
      first(state),
      deferSeq(() => second(state)),
    );

export const thenElse =
  (test: Tactic, onSuccess: Tactic, onFailure: Tactic): Tactic =>
  (state) => {
    const cell = test(state).pull();
    return cell === undefined ? onFailure(state) : mapsSeq(onSuccess, ofCell(cell));
  };

export const thenGoal =
  (first: GoalTactic, second: GoalTactic): GoalTactic =>
  (index) =>
    thenTac(first(index), second(index));

export const orElseGoal =
  (first: GoalTactic, second: GoalTactic): GoalTactic =>
  (index) =>
    orElse(first(index), second(index));

export const appendGoal =
  (first: GoalTactic, second: GoalTactic): GoalTactic =>
  (index) =>
    appendTac(first(index), second(index));

export const determ =
  (tactic: Tactic): Tactic =>
  (state) =>
    makeSeq(() => {
      const cell = tactic(state).pull();
      return cell === undefined ? undefined : [cell[0], emptySeq];
    });

export const tryTac = (tactic: Tactic) => orElse(tactic, allTac);

export const eqThm = (left: Thm, right: Thm) =>
  left === right ||
  (aconv(left.prop, right.prop) &&
    left.hyps.length === right.hyps.length &&
    left.hyps.every((hyp) => right.hyps.some((other) => aconv(hyp, other))) &&
    left.tpairs.length === right.tpairs.length &&
    left.tpairs.every(
      (pair, index) =>
        aconv(pair[0], right.tpairs[index][0]) && aconv(pair[1], right.tpairs[index][1]),
    ));

export const distinctThms = (thms: readonly Thm[]) =>
  thms.filter((thm, position) => thms.findIndex((other) => eqThm(other, thm)) === position);

export const eqThmProp = (left: Thm, right: Thm) => aconv(left.prop, right.prop);

interface Trail {
  readonly state: Thm;
  readonly rest: Seq<Thm>;
  readonly position: number;
  readonly next: Trail | undefined;
}

export const every =
  (tactics: readonly Tactic[]): Tactic =>
  (start) => {
    const evy = (
      initialTrail: Trail | undefined,
      initialPosition: number,
      initialState: Thm | undefined,
    ): Cell<Thm> => {
      let trail = initialTrail;
      let position = initialPosition;
      let state = initialState;
      for (;;) {
        if (state === undefined) {
          if (trail === undefined) return undefined;
          const cell = trail.rest.pull();
          if (cell === undefined) trail = trail.next;
          else if (eqThm(trail.state, cell[0])) {
            trail = cell[1] === emptySeq ? trail.next : { ...trail, rest: cell[1] };
          } else {
            const nextPos = trail.position;
            const nextState = cell[0];
            trail =
              cell[1] === emptySeq
                ? trail.next
                : { state: nextState, rest: cell[1], position: nextPos, next: trail.next };
            position = nextPos;
            state = nextState;
          }
        } else if (position === tactics.length) {
          const saved = trail;
          return [state, saved === undefined ? emptySeq : makeSeq(() => evy(saved, 0, undefined))];
        } else {
          const cell = tactics[position](state).pull();
          if (cell === undefined) state = undefined;
          else {
            const nextState = cell[0];
            position += 1;
            if (cell[1] !== emptySeq) {
              trail = { state: nextState, rest: cell[1], position, next: trail };
            }
            state = nextState;
          }
        }
      }
    };
    return ofCell(evy(undefined, 0, start));
  };

export const first =
  (tactics: readonly Tactic[]): Tactic =>
  (state) => {
    for (let index = 0; index < tactics.length; index += 1) {
      const cell = tactics[index](state).pull();
      if (cell !== undefined) return ofCell(cell);
    }
    return emptySeq;
  };

export const firstGoal =
  (tactics: readonly GoalTactic[]): GoalTactic =>
  (index) =>
  (state) => {
    for (let tacticIndex = 0; tacticIndex < tactics.length; tacticIndex += 1) {
      const cell = tactics[tacticIndex](index)(state).pull();
      if (cell !== undefined) return ofCell(cell);
    }
    return emptySeq;
  };

export const repeatDetermN =
  (count: number, tactic: Tactic): Tactic =>
  (state) =>
    makeSeq(() => {
      let current = state;
      let remaining = count;
      while (remaining !== 0) {
        const cell = tactic(current).pull();
        if (cell === undefined) break;
        current = cell[0];
        remaining -= 1;
      }
      return [current, emptySeq];
    });

export const repeatDeterm = (tactic: Tactic) => repeatDetermN(-1, tactic);

export const repeatDeterm1 = (tactic: Tactic) => thenTac(determ(tactic), repeatDeterm(tactic));

export const changed =
  (tactic: Tactic): Tactic =>
  (state) =>
    filterSeq((result) => !eqThm(state, result), tactic(state));

export const changedProp =
  (tactic: Tactic): Tactic =>
  (state) =>
    filterSeq((result) => !eqThmProp(state, result), tactic(state));

export const allGoals =
  (tactic: GoalTactic): Tactic =>
  (state) => {
    const doall = (index: number): Tactic =>
      index === 0 ? allTac : thenTac(tactic(index), doall(index - 1));
    return doall(nprems(state))(state);
  };

export const firstGoalTac =
  (tactic: GoalTactic): Tactic =>
  (state) => {
    const count = nprems(state);
    for (let index = 1; index <= count; index += 1) {
      const cell = tactic(index)(state).pull();
      if (cell !== undefined) return ofCell(cell);
    }
    return emptySeq;
  };

export const subgoal =
  (build: (goal: Term, index: number) => Tactic): GoalTactic =>
  (index) =>
  (state) => {
    const goal = tryPremOf(state, index);
    return goal === undefined ? emptySeq : build(goal, index)(state);
  };

const interval = (tactic: GoalTactic, firstIndex: number, lastIndex: number): Tactic =>
  lastIndex < firstIndex
    ? allTac
    : thenTac(tactic(lastIndex), interval(tactic, firstIndex, lastIndex - 1));

export const thenAllNew =
  (innerFirst: GoalTactic, second: GoalTactic): GoalTactic =>
  (index) =>
  (state) =>
    thenTac(innerFirst(index), (result) =>
      interval(second, index, index + nprems(result) - nprems(state))(result),
    )(state);

export const repeatAllNew = (tactic: GoalTactic): GoalTactic =>
  thenAllNew(tactic, (index) => tryTac(repeatAllNew(tactic)(index)));

export const primSeq =
  (apply: (state: Thm) => Seq<Thm>): Tactic =>
  (state) => {
    try {
      return apply(state);
    } catch (error) {
      if (isIsabelleError(error, "THM")) return emptySeq;
      throw error;
    }
  };

export const primitive = (apply: (state: Thm) => Thm): Tactic =>
  primSeq((state) => singleSeq(apply(state)));

export const condTac =
  (test: (state: Thm) => boolean, onTrue: Tactic, onFalse: Tactic): Tactic =>
  (state) =>
    test(state) ? onTrue(state) : onFalse(state);

const depthFirst = (test: (state: Thm) => boolean, tactic: Tactic): Tactic => {
  const isUsed = (used: List<Thm> | undefined, state: Thm) => {
    for (let current = used; current !== undefined; current = current.tail)
      if (eqThm(current.head, state)) return true;
    return false;
  };
  const depth = (used: List<Thm> | undefined, stack: List<Seq<Thm>> | undefined): Cell<Thm> => {
    let current = stack;
    while (current !== undefined) {
      const cell = current.head.pull();
      if (cell === undefined) {
        current = current.tail;
        continue;
      }
      const state = cell[0];
      const rest = cons(cell[1], current.tail);
      if (test(state) && !isUsed(used, state))
        return [state, makeSeq(() => depth(cons(state, used), rest))];
      current = cons(tactic(state), rest);
    }
    return undefined;
  };
  return (state) => makeSeq(() => depth(undefined, cons(singleSeq(state), undefined)));
};

export const hasFewerPrems = (count: number) => (state: Thm) => nprems(state) < count;

export const depthSolve = (tactic: Tactic) => depthFirst(hasFewerPrems(1), tactic);
