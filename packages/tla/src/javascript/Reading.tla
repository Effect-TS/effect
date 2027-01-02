---- MODULE Reading ----
\* Reading a property, which an object can have itself or from its prototypes.
EXTENDS Fields

\* Objects whose properties are what is stored in them.
IsPlainObject(s, v) == IsIn(s, v) /\ Stores(O(s, v))
Own(s, v, k) == OrdinaryGetOwnProperty(O(s, v), k)
HasOwn(s, v, k, x) == IsPlainObject(s, v) /\ Own(s, v, k) # Absent /\ IsDataDescriptor(Own(s, v, k)) /\ Own(s, v, k).value = x
Lacks(s, v, k) == IsPlainObject(s, v) /\ Own(s, v, k) = Absent
\* v[k] is x: the first of v and its prototypes that has k has x there. If none has it, x is undefined.
Reads(s, v, k, x) ==
  IsValue(x) /\ \E n, p : /\ n \in Nat /\ p[0] = v /\ (HasOwn(s, p[n], k, x) \/ (Lacks(s, p[n], k) /\ O(s, p[n]).proto = Null /\ x = Undefined))
                          /\ \A i \in 0..(n - 1) : Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1]
LEMMA OwnRead == \A s, v, k, x, r : HasOwn(s, v, k, x) => Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, x)
  <1> SUFFICES ASSUME NEW s, NEW v, NEW k, NEW x, NEW r, HasOwn(s, v, k, x) PROVE Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, x) OBVIOUS
  <1>1. Inner_Finishes_GetOwnProperty(s, v, k) /\ Inner_GetOwnProperty(s, v, k) = Ok(s, Own(s, v, k)) BY OwnGot DEF HasOwn, IsPlainObject, Stores, Own
  <1>2. Finishes_OrdinaryGet(s, v, k, r) BY <1>1, OkIs, OrdinaryGet_Finishes DEF HasOwn
  <1>3. OrdinaryGet(s, v, k, r) = Ok(s, x) BY <1>1, <1>2, OkIs, OrdinaryGet_Is DEF HasOwn
  <1>4. Finishes_GetV(s, v, k, r) BY <1>2, GetV_Finishes DEF HasOwn, IsPlainObject, Stores, Inner_Finishes_OrdinaryGet
  <1> QED BY <1>3, <1>4, GetV_Is DEF HasOwn, IsPlainObject, Stores, Inner_OrdinaryGet
LEMMA NoneRead == \A s, v, k, r : Lacks(s, v, k) /\ O(s, v).proto = Null => Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, Undefined)
  <1> SUFFICES ASSUME NEW s, NEW v, NEW k, NEW r, Lacks(s, v, k), O(s, v).proto = Null PROVE Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, Undefined) OBVIOUS
  <1>1. Inner_Finishes_GetOwnProperty(s, v, k) /\ Inner_GetOwnProperty(s, v, k) = Ok(s, Absent) /\ Inner_Finishes_GetPrototypeOf(s, v) /\ Inner_GetPrototypeOf(s, v) = Ok(s, Null) BY OwnGot, ProtoGot DEF Lacks, IsPlainObject, Stores, Own
  <1>2. Finishes_OrdinaryGet(s, v, k, r) BY <1>1, OkIs, OrdinaryGet_Finishes
  <1>3. OrdinaryGet(s, v, k, r) = Ok(s, Undefined) BY <1>1, <1>2, OkIs, OrdinaryGet_Is
  <1>4. Finishes_GetV(s, v, k, r) BY <1>2, GetV_Finishes DEF Lacks, IsPlainObject, Stores, Inner_Finishes_OrdinaryGet
  <1> QED BY <1>3, <1>4, GetV_Is DEF Lacks, IsPlainObject, Stores, Inner_OrdinaryGet
LEMMA ProtoRead == \A s, v, k, r, x : Lacks(s, v, k) /\ O(s, v).proto # Null /\ Finishes_GetV(s, O(s, v).proto, k, r) /\ GetV(s, O(s, v).proto, k, r) = Ok(s, x) =>
                                       Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, x)
  <1> SUFFICES ASSUME NEW s, NEW v, NEW k, NEW r, NEW x, NEW p, p = O(s, v).proto, Lacks(s, v, k), p # Null, Finishes_GetV(s, p, k, r), GetV(s, p, k, r) = Ok(s, x)
               PROVE  Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, x) OBVIOUS
  <1>1. Inner_Finishes_GetOwnProperty(s, v, k) /\ Inner_GetOwnProperty(s, v, k) = Ok(s, Absent) /\ Inner_Finishes_GetPrototypeOf(s, v) /\ Inner_GetPrototypeOf(s, v) = Ok(s, p) BY OwnGot, ProtoGot DEF Lacks, IsPlainObject, Stores, Own
  <1>2. Finishes_OrdinaryGet(s, v, k, r) BY <1>1, OkIs, OrdinaryGet_Finishes DEF Inner_Finishes_GetV
  <1>3. OrdinaryGet(s, v, k, r) = Ok(s, x) BY <1>1, <1>2, OkIs, OrdinaryGet_Is DEF Inner_GetV
  <1>4. Finishes_GetV(s, v, k, r) BY <1>2, GetV_Finishes DEF Lacks, IsPlainObject, Stores, Inner_Finishes_OrdinaryGet
  <1> QED BY <1>3, <1>4, GetV_Is DEF Lacks, IsPlainObject, Stores, Inner_OrdinaryGet
THEOREM ReadsIs == ASSUME NEW s, NEW v, NEW k, NEW x, NEW r, Reads(s, v, k, x) PROVE Finishes_GetV(s, v, k, r) /\ GetV(s, v, k, r) = Ok(s, x)
  <1>1. PICK n, p : /\ n \in Nat /\ p[0] = v /\ (HasOwn(s, p[n], k, x) \/ (Lacks(s, p[n], k) /\ O(s, p[n]).proto = Null /\ x = Undefined))
                    /\ \A i \in 0..(n - 1) : Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1] BY DEF Reads
  <1> DEFINE Found(i) == Finishes_GetV(s, p[i], k, r) /\ GetV(s, p[i], k, r) = Ok(s, x)
             Good == {j \in Nat : j <= n => Found(n - j)}
  <1>2. 0 \in Good
    <2>1. Found(n) BY <1>1, OwnRead, NoneRead
    <2>2. n - 0 = n /\ 0 \in Nat BY <1>1
    <2> QED BY <2>1, <2>2
  <1>3. ASSUME NEW j \in Good PROVE j + 1 \in Good
    <2> SUFFICES ASSUME j + 1 <= n PROVE Found(n - (j + 1)) OBVIOUS
    <2> DEFINE i == n - (j + 1)
    <2>0. j \in Nat /\ n \in Nat BY <1>1
    <2>1. i \in 0..(n - 1) /\ i + 1 = n - j /\ j <= n /\ i + 1 \in 0..n BY <2>0
    <2>2. Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1] /\ Found(i + 1) BY <1>1, <2>1
    <2>3. p[i + 1] # Null
      <3>1. CASE i + 1 = n BY <1>1, <3>1 DEF HasOwn, Lacks, IsPlainObject, Stores, IsIn, Null
      <3>2. CASE i + 1 # n
        <4>1. i + 1 \in 0..(n - 1) BY <2>0, <2>1, <3>2
        <4> QED BY <1>1, <4>1 DEF Lacks, IsPlainObject, Stores, IsIn, Null
      <3> QED BY <3>1, <3>2
    <2> QED BY <2>2, <2>3, ProtoRead
  <1>4. Good = Nat BY <1>2, <1>3, NatInduction
  <1>5. n \in Good /\ n <= n /\ n - n = 0 BY <1>1, <1>4
  <1> QED BY <1>1, <1>5
LEMMA ReadsOfObject == \A s, v, k, x : Reads(s, v, k, x) => IsIn(s, v) /\ v.type = "object" /\ IsValue(x)
  <1> SUFFICES ASSUME NEW s, NEW v, NEW k, NEW x, Reads(s, v, k, x) PROVE IsIn(s, v) /\ v.type = "object" /\ IsValue(x) OBVIOUS
  <1>1. PICK n, p : /\ n \in Nat /\ p[0] = v /\ (HasOwn(s, p[n], k, x) \/ (Lacks(s, p[n], k) /\ O(s, p[n]).proto = Null /\ x = Undefined))
                    /\ \A i \in 0..(n - 1) : Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1] BY DEF Reads
  <1>2. IsPlainObject(s, v)
    <2>1. CASE n = 0 BY <1>1, <2>1 DEF HasOwn, Lacks
    <2>2. CASE n # 0
      <3>1. 0 \in 0..(n - 1) BY <1>1, <2>2
      <3> QED BY <1>1, <3>1 DEF Lacks
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>2 DEF Reads, IsPlainObject, Stores, IsIn
LEMMA ReadsHere == \A s, v, k, x : HasOwn(s, v, k, x) /\ IsValue(x) => Reads(s, v, k, x)
  <1> SUFFICES ASSUME NEW s, NEW v, NEW k, NEW x, HasOwn(s, v, k, x), IsValue(x) PROVE Reads(s, v, k, x) OBVIOUS
  <1> DEFINE p == [i \in Nat |-> v]
  <1>1. 0 \in Nat /\ p[0] = v /\ \A i \in 0..(0 - 1) : FALSE OBVIOUS
  <1> QED BY <1>1 DEF Reads
\* From s to t nothing about the property k of the objects has changed.
SameFor(s, t, k) ==
  s.objs.size <= t.objs.size /\ \A v : IsIn(s, v) => O(t, v).class = O(s, v).class /\ O(t, v).proto = O(s, v).proto /\ Own(t, v, k) = Own(s, v, k)
LEMMA ReadsSame == \A s, t, v, k, x : IsState(s) /\ IsState(t) /\ SameFor(s, t, k) /\ Reads(s, v, k, x) => Reads(t, v, k, x)
  <1> SUFFICES ASSUME NEW s, NEW t, NEW v, NEW k, NEW x, IsState(s), IsState(t), SameFor(s, t, k), Reads(s, v, k, x) PROVE Reads(t, v, k, x) OBVIOUS
  <1>0. s.objs.size \in Nat /\ t.objs.size \in Nat BY DEF IsState, IsHeap
  <1>1. \A w : IsPlainObject(s, w) => IsPlainObject(t, w) /\ O(t, w).proto = O(s, w).proto /\ Own(t, w, k) = Own(s, w, k) BY <1>0 DEF SameFor, IsPlainObject, Stores, IsIn
  <1>2. \A w : HasOwn(s, w, k, x) => HasOwn(t, w, k, x) BY <1>1 DEF HasOwn
  <1>3. \A w : Lacks(s, w, k) => Lacks(t, w, k) /\ O(t, w).proto = O(s, w).proto BY <1>1 DEF Lacks
  <1>4. PICK n, p : /\ n \in Nat /\ p[0] = v /\ (HasOwn(s, p[n], k, x) \/ (Lacks(s, p[n], k) /\ O(s, p[n]).proto = Null /\ x = Undefined))
                    /\ \A i \in 0..(n - 1) : Lacks(s, p[i], k) /\ O(s, p[i]).proto = p[i + 1] BY DEF Reads
  <1>5. /\ HasOwn(t, p[n], k, x) \/ (Lacks(t, p[n], k) /\ O(t, p[n]).proto = Null /\ x = Undefined)
        /\ \A i \in 0..(n - 1) : Lacks(t, p[i], k) /\ O(t, p[i]).proto = p[i + 1] BY <1>2, <1>3, <1>4
  <1> QED BY <1>4, <1>5 DEF Reads
\* A field is a property that is read like that. Writing it leaves the others.
LEMMA FieldReads == \A s, v, name : IsName(name) /\ HasField(s, v, name) => Reads(s, v, Str(name), Field(s, v, name))
  <1> SUFFICES ASSUME NEW s, NEW v, NEW name, IsName(name), HasField(s, v, name) PROVE Reads(s, v, Str(name), Field(s, v, name)) OBVIOUS
  <1>1. PropBucket(Str(name)) = NamedBucket BY DEF PropBucket, IsName
  <1>2. Own(s, v, Str(name)) = Property(s, v, name) BY <1>1 DEF Own, OrdinaryGetOwnProperty, HasProp, HasField, Property
  <1>3. HasOwn(s, v, Str(name), Field(s, v, name)) BY <1>2, OwnField DEF HasOwn, IsPlainObject, Stores, HasField, Field
  <1>4. IsValue(Field(s, v, name)) BY DEF HasField, Field
  <1> QED BY <1>3, <1>4, ReadsHere
LEMMA SetFieldSame == ASSUME NEW s, NEW v, NEW name, NEW x, NEW k, IsState(s), IsName(name), HasField(s, v, name), IsValue(x), k # Str(name) PROVE SameFor(s, SetField(s, v, name, x), k)
  <1> DEFINE o == [O(s, v) EXCEPT !.props[NamedBucket][Str(name)].value = x]
             t == SetField(s, v, name, x)
  <1>1. t.objs.size = s.objs.size /\ \A w : IsIn(s, w) => O(t, w) = IF w.id = v.id THEN o ELSE O(s, w) BY SetsObject DEF HasField, SetField
  <1>2. o.class = O(s, v).class /\ o.proto = O(s, v).proto /\ OrdinaryGetOwnProperty(o, k) = OrdinaryGetOwnProperty(O(s, v), k)
    <2>1. PICK a : a = O(s, v) /\ a = [y \in DOMAIN a |-> a[y]] /\ {"class", "proto", "props"} \subseteq DOMAIN a /\ NamedBucket \in DOMAIN a.props /\ Str(name) \in DOMAIN a.props[NamedBucket] BY DEF HasField
    <2>2. PICK n : n = Str(name) OBVIOUS
    <2>3. PICK b : b = [a EXCEPT !.props[NamedBucket][n].value = x] OBVIOUS
    <2>4. b.class = a.class /\ b.proto = a.proto BY <2>1, <2>3
    <2>5. b.props = [a.props EXCEPT ![NamedBucket][n].value = x] BY <2>1, <2>3
    <2>6. DOMAIN b.props = DOMAIN a.props /\ \A c \in DOMAIN a.props : c # NamedBucket => b.props[c] = a.props[c] BY <2>1, <2>5
    <2>7. DOMAIN b.props[NamedBucket] = DOMAIN a.props[NamedBucket] /\ \A c \in DOMAIN a.props[NamedBucket] : c # n => b.props[NamedBucket][c] = a.props[NamedBucket][c] BY <2>1, <2>2, <2>5
    <2>8. k # n BY <2>2
    <2>9. OrdinaryGetOwnProperty(b, k) = OrdinaryGetOwnProperty(a, k)
      <3>1. CASE PropBucket(k) = NamedBucket BY <2>1, <2>6, <2>7, <2>8, <3>1 DEF OrdinaryGetOwnProperty, HasProp
      <3>2. CASE PropBucket(k) # NamedBucket BY <2>6, <3>2 DEF OrdinaryGetOwnProperty, HasProp
      <3> QED BY <3>1, <3>2
    <2> QED BY <2>1, <2>2, <2>3, <2>4, <2>9
  <1>3. s.objs.size \in Nat BY DEF IsState, IsHeap
  <1> HIDE DEF o, t
  <1>4. ASSUME NEW w, IsIn(s, w) PROVE O(t, w).class = O(s, w).class /\ O(t, w).proto = O(s, w).proto /\ Own(t, w, k) = Own(s, w, k)
    <2>1. CASE w.id = v.id BY <1>1, <1>2, <1>4, <2>1 DEF Own, O
    <2>2. CASE w.id # v.id BY <1>1, <1>4, <2>2 DEF Own
    <2> QED BY <2>1, <2>2
  <1> QED BY <1>1, <1>3, <1>4 DEF SameFor, t
====
