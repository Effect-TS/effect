---- MODULE Writing ----
\* Writing a field, for the code that goes on after it and for the caller.
EXTENDS Scopes

LEMMA SameObjects == \A s, t : IsState(s) /\ t.objs = s.objs =>
                       /\ \A v, n : HasField(s, v, n) => HasField(t, v, n) /\ Field(t, v, n) = Field(s, v, n)
                       /\ \A v, n, x : SetField(t, v, n, x) = [t EXCEPT !.objs = SetField(s, v, n, x).objs]
                       /\ \A v : O(t, v) = O(s, v) /\ (IsIn(s, v) <=> IsIn(t, v))
  <1> SUFFICES ASSUME NEW s, NEW t, IsState(s), t.objs = s.objs PROVE
                       /\ \A v, n : HasField(s, v, n) => HasField(t, v, n) /\ Field(t, v, n) = Field(s, v, n)
                       /\ \A v, n, x : SetField(t, v, n, x) = [t EXCEPT !.objs = SetField(s, v, n, x).objs]
                       /\ \A v : O(t, v) = O(s, v) /\ (IsIn(s, v) <=> IsIn(t, v)) OBVIOUS
  <1>1. \A v : O(t, v) = O(s, v) /\ (IsIn(s, v) <=> IsIn(t, v)) BY DEF O, IsIn
  <1>2. \A v, n : HasField(s, v, n) => HasField(t, v, n) /\ Field(t, v, n) = Field(s, v, n) BY <1>1 DEF HasField, Field, Property, IsIn
  <1>3. ASSUME NEW v, NEW n, NEW x PROVE SetField(t, v, n, x) = [t EXCEPT !.objs = SetField(s, v, n, x).objs]
    <2>1. PICK o : o = [O(s, v) EXCEPT !.props[NamedBucket][Str(n)].value = x] OBVIOUS
    <2>2. SetField(s, v, n, x) = SetO(s, v, o) /\ SetField(t, v, n, x) = SetO(t, v, o) BY <1>1, <2>1 DEF SetField
    <2>3. SetO(s, v, o).objs = HeapSet(s.objs, v.id, o) BY DEF SetO, IsState
    <2>4. SetO(t, v, o) = [t EXCEPT !.objs = HeapSet(s.objs, v.id, o)] BY DEF SetO
    <2> QED BY <2>2, <2>3, <2>4
  <1> QED BY <1>1, <1>2, <1>3
\* The same for properties that are read.
LEMMA SameReads == \A s, t, v, k, x : IsState(s) /\ IsState(t) /\ t.objs = s.objs /\ Reads(s, v, k, x) => Reads(t, v, k, x)
  <1> SUFFICES ASSUME NEW s, NEW t, NEW v, NEW k, NEW x, IsState(s), IsState(t), t.objs = s.objs, Reads(s, v, k, x) PROVE Reads(t, v, k, x) OBVIOUS
  <1>1. s.objs.size \in Nat BY Sizes
  <1>2. SameFor(s, t, k) BY <1>1, SameObjects DEF SameFor, Own
  <1> QED BY <1>2, ReadsSame
LEMMA VarAny == \A M, s, e, x, v : Var(M, s, e, x, v) => Var({}, s, e, x, v)
  <1> SUFFICES ASSUME NEW M, NEW s, NEW e, NEW x, NEW v, Var(M, s, e, x, v) PROVE Var({}, s, e, x, v) OBVIOUS
  <1>1. \A d, n, w : Here(M, s, d, n, w) => Here({}, s, d, n, w) BY DEF Here
  <1> QED BY <1>1 DEF Var
\* Writing the field in the middle of a call.
THEOREM FieldWritten == ASSUME NEW t, NEW v, NEW name, NEW x, IsState(t), IsName(name), HasField(t, v, name), IsValue(x)
                        PROVE  LET u == SetField(t, v, name, x) IN IsState(u) /\ Later({}, t, u) /\ u.envsHeld = t.envsHeld /\ Writes(t, v, Str(name), x, u)
  <1>1. PICK u : u = SetField(t, v, name, x) OBVIOUS
  <1>2. Later({}, t, u) /\ IsState(u) /\ u = [t EXCEPT !.objs = u.objs] BY <1>1, FieldLater, SetsField
  <1>3. u.envsHeld = t.envsHeld BY <1>2 DEF IsState
  <1>4. Writes(t, v, Str(name), x, u) BY <1>1, FieldWrites
  <1> QED BY <1>1, <1>2, <1>3, <1>4
LEMMA InsideNext == \A M, s, t, u : IsState(s) /\ Inside(M, s, t) /\ Later({}, t, u) => Inside(M, s, u) BY InsideThen, LaterMore
\* What the caller sees when all that changed is that field.
THEOREM WroteOnly == ASSUME NEW s, NEW t, NEW v, NEW name, NEW x, NEW u, IsState(s), IsState(t), t.objs = s.objs, u.objs = SetField(t, v, name, x).objs, Inside({}, s, u), u.envsHeld = s.envsHeld
                     PROVE  After(s, u) = SetField(s, v, name, x)
  <1>1. SetField(t, v, name, x) = [t EXCEPT !.objs = SetField(s, v, name, x).objs] /\ SetField(s, v, name, x) = [s EXCEPT !.objs = SetField(s, v, name, x).objs] BY SameObjects
  <1>2. After(s, u) = [s EXCEPT !.objs = u.objs] BY AfterPlain
  <1>3. u.objs = SetField(s, v, name, x).objs BY <1>1 DEF IsState
  <1> QED BY <1>1, <1>2, <1>3
====
