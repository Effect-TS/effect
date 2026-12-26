---- MODULE Fields ----
\* States, and the fields of the objects in them.
EXTENDS Memory

\* What evaluating gives: a state and how it ended.
LEMMA OkIs == \A s, v : /\ Ok(s, v).s = s /\ Val(Ok(s, v)) = v /\ ~IsAbrupt(Ok(s, v)) /\ ~IsSuspended(Ok(s, v))
                       /\ Ok(s, v).c.type = "normal" /\ Ok(s, v).c.value = v
  BY DEF Ok, NormalCompletion, Completion, Val, IsAbrupt, IsSuspended

IsValue(v) == "type" \in DOMAIN v /\ v.type \in {"undefined", "null", "boolean", "number", "bigint", "string", "symbol", "object"}
IsState(s) == s = [x \in DOMAIN s |-> s[x]] /\ {"objs", "envs", "envsHeld", "callers", "realmId", "exitCode", "modules"} \subseteq DOMAIN s /\ IsHeap(s.objs) /\ IsHeap(s.envs) /\ s.envsHeld \in 0..s.envs.size /\ s.exitCode = Empty
IsIn(s, v) == IsValue(v) /\ v.type = "object" /\ v.id \in 1..s.objs.size

LEMMA Differ == \A v : IsValue(v) => v # Absent /\ v # Empty /\ v # None BY DEF IsValue, Absent, Empty, None
LEMMA SetsObject == ASSUME NEW s, NEW v, NEW o, IsState(s), IsIn(s, v)
                    PROVE  LET t == SetO(s, v, o) IN
                           /\ IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs]
                           /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = v.id THEN o ELSE O(s, w)
  <1> DEFINE g == HeapSet(s.objs, v.id, o)
  <1>1. IsHeap(g) /\ g.size = s.objs.size /\ \A j \in 1..s.objs.size : HeapGet(g, j) = IF j = v.id THEN o ELSE HeapGet(s.objs, j)
    BY HeapSets DEF IsState, IsIn
  <1>2. SetO(s, v, o) = [s EXCEPT !.objs = g] BY DEF SetO
  <1> HIDE DEF g
  <1> QED BY <1>1, <1>2 DEF IsState, IsIn, O

\* A field: an own property, not named by a number, that holds a value and can be written.
IsName(name) == ~IsArrayIndex(Str(name))
Property(s, v, name) == O(s, v).props[NamedBucket][Str(name)]
HasField(s, v, name) ==
  /\ IsIn(s, v) /\ O(s, v).class = "ordinary" /\ O(s, v) = [x \in DOMAIN O(s, v) |-> O(s, v)[x]] /\ {"class", "proto", "props"} \subseteq DOMAIN O(s, v)
  /\ NamedBucket \in DOMAIN O(s, v).props /\ Str(name) \in DOMAIN O(s, v).props[NamedBucket]
  /\ LET d == Property(s, v, name) IN
     d = [value |-> d.value, writable |-> True, get |-> Absent, set |-> Absent, enumerable |-> d.enumerable, configurable |-> d.configurable] /\ IsValue(d.value)
Field(s, v, name) == Property(s, v, name).value
SetField(s, v, name, x) == SetO(s, v, [O(s, v) EXCEPT !.props[NamedBucket][Str(name)].value = x])

\* Objects that keep all their properties in props.
Stores(o) == o.class \notin {"proxy", "string", "arguments", "typedArray", "namespace"}
LEMMA OwnGot == \A s, v, k : Stores(O(s, v)) =>
    LET d == Ok(s, OrdinaryGetOwnProperty(O(s, v), k)) IN Finishes_GetOwnProperty(s, v, k) /\ GetOwnProperty(s, v, k) = d /\ Inner_Finishes_GetOwnProperty(s, v, k) /\ Inner_GetOwnProperty(s, v, k) = d
  <1> SUFFICES ASSUME NEW s, NEW v, NEW k, Stores(O(s, v)) PROVE Finishes_GetOwnProperty(s, v, k) /\ GetOwnProperty(s, v, k) = Ok(s, OrdinaryGetOwnProperty(O(s, v), k)) BY DEF Inner_Finishes_GetOwnProperty, Inner_GetOwnProperty
  <1>1. Finishes_GetOwnProperty(s, v, k) BY GetOwnProperty_Finishes DEF Stores
  <1> QED BY <1>1, GetOwnProperty_Is DEF Stores
LEMMA ProtoGot == \A s, v : Stores(O(s, v)) =>
    LET p == Ok(s, O(s, v).proto) IN Finishes_GetPrototypeOf(s, v) /\ GetPrototypeOf(s, v) = p /\ Inner_Finishes_GetPrototypeOf(s, v) /\ Inner_GetPrototypeOf(s, v) = p
  <1> SUFFICES ASSUME NEW s, NEW v, Stores(O(s, v)) PROVE Finishes_GetPrototypeOf(s, v) /\ GetPrototypeOf(s, v) = Ok(s, O(s, v).proto) BY DEF Inner_Finishes_GetPrototypeOf, Inner_GetPrototypeOf
  <1>1. Finishes_GetPrototypeOf(s, v) BY GetPrototypeOf_Finishes DEF Stores
  <1> QED BY <1>1, GetPrototypeOf_Is DEF Stores
LEMMA OwnField == ASSUME NEW s, NEW v, NEW name, IsName(name), HasField(s, v, name)
                  PROVE  Finishes_GetOwnProperty(s, v, Str(name)) /\ GetOwnProperty(s, v, Str(name)) = Ok(s, Property(s, v, name)) /\ Property(s, v, name) # Absent
                         /\ IsDataDescriptor(Property(s, v, name)) /\ IsAccessorDescriptor(Property(s, v, name)) = FALSE
  <1> DEFINE d == Property(s, v, name)
  <1>1. IsDataDescriptor(d) /\ IsAccessorDescriptor(d) = FALSE /\ d # Absent BY Differ DEF HasField, IsDataDescriptor, IsAccessorDescriptor, Absent
  <1>2. PropBucket(Str(name)) = NamedBucket BY DEF PropBucket, IsName
  <1>3. OrdinaryGetOwnProperty(O(s, v), Str(name)) = d BY <1>2 DEF OrdinaryGetOwnProperty, HasProp, HasField, Property
  <1> QED BY <1>1, <1>3, OwnGot DEF Stores, HasField
LEMMA Applies == ASSUME NEW o, NEW k, NEW extensible, NEW e, NEW d, d # Absent, d.writable = True, IsDataDescriptor(d), IsAccessorDescriptor(d) = FALSE, e.enumerable = Absent, e.configurable = Absent,
                         e.writable = Absent, IsDataDescriptor(e), IsAccessorDescriptor(e) = FALSE, ~IsGenericDescriptor(e)
                 PROVE  ValidateAndApply(o, k, extensible, e, d) = [ok |-> TRUE, o |-> PutProp(o, k, [f \in DOMAIN d |-> IF e[f] # Absent THEN e[f] ELSE d[f]])]
  <1>1. True # False /\ Absent # True BY DEF True, False, Absent
  <1> QED BY <1>1 DEF ValidateAndApply
LEMMA DefinesField == ASSUME NEW s, NEW v, NEW name, NEW x, IsName(name), HasField(s, v, name), IsValue(x)
                      PROVE  LET e == [EmptyDesc EXCEPT !.value = x] IN
                             Finishes_DefineOwnProperty(s, v, Str(name), e) /\ DefineOwnProperty(s, v, Str(name), e) = Ok(SetField(s, v, name, x), True)
  <1> DEFINE e == [EmptyDesc EXCEPT !.value = x]
             d == Property(s, v, name)
             o == O(s, v)
             p == [o EXCEPT !.props[NamedBucket][Str(name)] = [d EXCEPT !.value = x]]
  <1>1. e = [value |-> x, writable |-> Absent, get |-> Absent, set |-> Absent, enumerable |-> Absent, configurable |-> Absent] BY DEF EmptyDesc
  <1>2. IsDataDescriptor(e) /\ IsAccessorDescriptor(e) = FALSE /\ ~IsGenericDescriptor(e) BY <1>1, Differ DEF IsDataDescriptor, IsAccessorDescriptor, IsGenericDescriptor
  <1>3. [f \in DOMAIN d |-> IF e[f] # Absent THEN e[f] ELSE d[f]] = [d EXCEPT !.value = x] BY <1>1, Differ DEF HasField
  <1>4. PropBucket(Str(name)) = NamedBucket BY DEF PropBucket, IsName
  <1>5. PutProp(o, Str(name), [d EXCEPT !.value = x]) = p BY <1>4 DEF PutProp, HasField
  <1>6. ValidateAndApply(o, Str(name), o.ext, e, d) = [ok |-> TRUE, o |-> p]
    <2>1. d.writable = True /\ d # Absent /\ IsDataDescriptor(d) /\ IsAccessorDescriptor(d) = FALSE BY OwnField DEF HasField
    <2>2. e.enumerable = Absent /\ e.configurable = Absent /\ e.writable = Absent BY <1>1
    <2> HIDE DEF d, e, o
    <2>3. ValidateAndApply(o, Str(name), o.ext, e, d) = [ok |-> TRUE, o |-> PutProp(o, Str(name), [f \in DOMAIN d |-> IF e[f] # Absent THEN e[f] ELSE d[f]])]
      BY <1>2, <2>1, <2>2, Applies
    <2> QED BY <1>3, <1>5, <2>3
  <1>7. OrdinaryGetOwnProperty(o, Str(name)) = d BY <1>4 DEF OrdinaryGetOwnProperty, HasProp, HasField, Property
  <1>8. p = [o EXCEPT !.props[NamedBucket][Str(name)].value = x] BY DEF Property
  <1>9. OrdinaryDefineOwnProperty(s, v, Str(name), e) = Ok(SetField(s, v, name, x), True) BY <1>6, <1>7, <1>8 DEF OrdinaryDefineOwnProperty, SetField, Bool, True
  <1> HIDE DEF e
  <1>10. Finishes_DefineOwnProperty(s, v, Str(name), e) BY DefineOwnProperty_Finishes DEF HasField
  <1> QED BY <1>9, <1>10, DefineOwnProperty_Is DEF HasField, e
THEOREM WritesField == ASSUME NEW s, NEW v, NEW name, NEW x, IsName(name), HasField(s, v, name), IsValue(x)
                       PROVE  Finishes_SetV(s, v, Str(name), x, v) /\ SetV(s, v, Str(name), x, v) = Ok(SetField(s, v, name, x), True)
  <1> DEFINE d == Property(s, v, name)
             k == Str(name)
  <1>1. Finishes_GetOwnProperty(s, v, k) /\ GetOwnProperty(s, v, k) = Ok(s, d) /\ d # Absent /\ IsDataDescriptor(d) /\ IsAccessorDescriptor(d) = FALSE /\ d.writable # False /\ IsObject(v)
    BY OwnField DEF HasField, IsIn, IsObject, True, False
  <1>2. Finishes_DefineOwnProperty(s, v, k, [EmptyDesc EXCEPT !.value = x]) /\ DefineOwnProperty(s, v, k, [EmptyDesc EXCEPT !.value = x]) = Ok(SetField(s, v, name, x), True) BY DefinesField
  <1> HIDE DEF d, k
  <1>3. Finishes_OrdinarySetWithOwnDescriptor(s, v, k, x, v, d) BY <1>1, <1>2, OkIs, OrdinarySetWithOwnDescriptor_Finishes DEF Inner_GetOwnProperty, Inner_Finishes_GetOwnProperty, Inner_Finishes_DefineOwnProperty
  <1>4. OrdinarySetWithOwnDescriptor(s, v, k, x, v, d) = Ok(SetField(s, v, name, x), True) BY <1>1, <1>2, <1>3, OkIs, OrdinarySetWithOwnDescriptor_Is DEF Inner_GetOwnProperty, Inner_DefineOwnProperty
  <1>5. Finishes_OrdinarySet(s, v, k, x, v) /\ OrdinarySet(s, v, k, x, v) = Ok(SetField(s, v, name, x), True)
    BY <1>1, <1>3, <1>4, OkIs, OrdinarySet_Finishes, OrdinarySet_Is DEF Inner_GetOwnProperty, Inner_Finishes_GetOwnProperty, Inner_OrdinarySetWithOwnDescriptor, Inner_Finishes_OrdinarySetWithOwnDescriptor
  <1> QED BY <1>5, SetV_Finishes, SetV_Is DEF HasField, k, Inner_OrdinarySet, Inner_Finishes_OrdinarySet
\* Writing a field changes that field and nothing else.
THEOREM SetsField == ASSUME NEW s, NEW v, NEW name, NEW x, IsState(s), IsName(name), HasField(s, v, name), IsValue(x)
                     PROVE  LET t == SetField(s, v, name, x) IN
                            /\ IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs]
                            /\ (\A w : IsIn(s, w) /\ O(s, w).class # "ordinary" => O(t, w) = O(s, w))
                            /\ \A w, n : HasField(s, w, n) => HasField(t, w, n) /\ Field(t, w, n) = IF w.id = v.id /\ n = name THEN x ELSE Field(s, w, n)
  <1> DEFINE o == [O(s, v) EXCEPT !.props[NamedBucket][Str(name)].value = x]
             t == SetField(s, v, name, x)
  <1>1. IsState(t) /\ t.objs.size = s.objs.size /\ t = [s EXCEPT !.objs = t.objs] /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = v.id THEN o ELSE O(s, w)
    BY SetsObject DEF HasField, SetField
  <1>2. ASSUME NEW w, NEW n, HasField(s, w, n) PROVE HasField(t, w, n) /\ Field(t, w, n) = IF w.id = v.id /\ n = name THEN x ELSE Field(s, w, n)
    <2>1. CASE w.id # v.id BY <1>1, <1>2, <2>1 DEF HasField, Field, Property, IsIn
    <2>2. CASE w.id = v.id
      <3>1. O(s, w) = O(s, v) /\ O(t, w) = o BY <1>1, <1>2, <2>2 DEF HasField, O
      <3>2. Str(n) = Str(name) <=> n = name BY DEF Str
      <3>3. o.class = "ordinary" /\ o = [y \in DOMAIN o |-> o[y]] /\ {"class", "proto", "props"} \subseteq DOMAIN o /\ NamedBucket \in DOMAIN o.props /\ Str(n) \in DOMAIN o.props[NamedBucket]
        <4>1. o.class = "ordinary" /\ {"class", "proto", "props"} \subseteq DOMAIN o BY <1>2, <3>1 DEF HasField
        <4>2. o = [y \in DOMAIN o |-> o[y]] OBVIOUS
        <4>3. o.props = [O(s, v).props EXCEPT ![NamedBucket][Str(name)].value = x] BY <1>2, <3>1 DEF HasField
        <4>4. NamedBucket \in DOMAIN o.props BY <1>2, <3>1, <4>3 DEF HasField
        <4>5. Str(n) \in DOMAIN o.props[NamedBucket] BY <1>2, <3>1, <4>3 DEF HasField
        <4> QED BY <4>1, <4>2, <4>4, <4>5
      <3>4. o.props[NamedBucket][Str(n)] = IF n = name THEN [Property(s, w, n) EXCEPT !.value = x] ELSE Property(s, w, n) BY <1>2, <3>1, <3>2 DEF HasField, Property
      <3> HIDE DEF o, t
      <3>5. Property(t, w, n) = IF n = name THEN [Property(s, w, n) EXCEPT !.value = x] ELSE Property(s, w, n) BY <3>1, <3>4 DEF Property
      <3>6. IsIn(t, w) BY <1>1, <1>2 DEF HasField, IsIn
      <3>7. HasField(t, w, n) BY <1>2, <3>1, <3>3, <3>5, <3>6 DEF HasField
      <3> QED BY <2>2, <3>5, <3>7, <1>2 DEF Field, HasField
    <2> QED BY <2>1, <2>2
  <1>3. ASSUME NEW w, IsIn(s, w), O(s, w).class # "ordinary" PROVE O(t, w) = O(s, w)
    <2>1. w.id # v.id BY <1>3 DEF HasField, O
    <2> QED BY <1>1, <1>3, <2>1
  <1> QED BY <1>1, <1>2, <1>3
====
