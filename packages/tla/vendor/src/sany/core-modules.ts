export const TLC_GET_ALL = `(*                                                                         *)
(* TLCGet("all") collects the values of every worker thread, indexed by i  *)
(* and then by worker.  The other workers keep running while it does so,   *)
(* so the result is not an atomic snapshot: it may combine values that     *)
(* were never current at the same time.                                    *)
`;

export const TLC_GET_ALL_LINE_COUNT = 6;

export const SANY_STANDARD_MODULE_NAMES = new Set<string>([
  "Bags",
  "FiniteSets",
  "Integers",
  "Json",
  "Naturals",
  "Randomization",
  "RealTime",
  "Reals",
  "Sequences",
  "TLC",
  "TLCExt",
  "Toolbox",
  "_CBORTrace",
  "_DotTrace",
  "_JsonTrace",
  "_Possible",
  "_TLAPlusCounterExample",
  "_TLCActionTrace",
  "_TLCTESpec",
  "_TLCTrace",
  "_TLCTracePlain",
]);

export const SANY_174_STANDARD_MODULE_NAMES = new Set<string>([
  "FiniteSets",
  "Integers",
  "Naturals",
  "RealTime",
  "Reals",
  "Sequences",
  "TLC",
  "Bags",
  "Randomization",
  "Toolbox",
]);

export const CORE_STANDARD_MODULES = new Map<string, string>([
  [
    "FiniteSets",
    `---------------------------- MODULE FiniteSets -----------------------------
(***************************************************************************)
(* The two definitions in this standard module are overridden by TLC in    *)
(* the Java class tlc2.module.FiniteSets.  Each operator is overridden by  *)
(* the Java method with the same name.                                     *)
(***************************************************************************)
LOCAL INSTANCE Naturals
LOCAL INSTANCE Sequences
  (*************************************************************************)
  (* Imports the definitions from Naturals and Sequences, but doesn't      *)
  (* export them.                                                          *)
  (*************************************************************************)

IsFiniteSet(S) == 
  (*************************************************************************)
  (* A set S is finite iff there is a finite sequence containing all its   *)
  (* elements.                                                             *)
  (*************************************************************************)
  \\E seq \\in Seq(S) : \\A s \\in S : \\E n \\in 1..Len(seq) : seq[n] = s

Cardinality(S) ==
  (*************************************************************************)
  (* Cardinality is defined only for finite sets.                          *)
  (*************************************************************************)
  LET CS[T \\in SUBSET S] == IF T = {} THEN 0
                                      ELSE 1 + CS[T \\ {CHOOSE x : x \\in T}]
  IN  CS[S]
=============================================================================
`,
  ],
  [
    "Integers",
    `-------------------------------- MODULE Integers ----------------------------
(***************************************************************************)
(* This module provides dummy definitions of the operators that are        *)
(* defined by the real Integers module.  It is expected that any tool will *)
(* provide its own implementations of these operators.  See the book       *)
(* "Specifying Systems" for the real Integers module.                      *)
(***************************************************************************)
(***************************************************************************)
(* The two definitions here and the definitions imported from the Naturals *)
(* module are overridden by TLC in the Java class tlc2.module.Integers.    *)
(* Each operator is overridden by the Java method with the same name,      *)
(* except that the mappings for the prefix - operator and the TLA+ infix   *)
(* operators are defined in the static block at the beginning of the Java  *)
(* class.                                                                  *)
(***************************************************************************)
EXTENDS Naturals

Int  ==  { }
(***************************************************************************)
(* This defines the prefix - operator.                                     *)
(***************************************************************************)
-. a == 0 - a
=============================================================================
`,
  ],
  [
    "Naturals",
    `-------------------------------- MODULE Naturals ----------------------------
(***************************************************************************)
(* This module provides dummy definitions of the operators that are        *)
(* defined by the real Naturals module.  It is expected that any tool will *)
(* provide its own implementations of these operators.  See the book       *)
(* "Specifying Systems" for the real Naturals module.                      *)
(***************************************************************************)
(***************************************************************************)
(* These definitions are all overridden by TLC in the Java class           *)
(* tlc2.module.Naturals. Each operator is overridden by the Java method    *)
(* with the same name, except that the mapping for TLA+ infix operators    *)
(* is defined in the static block at the beginning of the Java class.      *)
(***************************************************************************)
Nat       == { }
a+b       == {a, b}

a-b       == CHOOSE n : b + n = a
a*b       == TRUE
a^b       == {a, b}
a<b       ==  a = b
a>b       ==  a = b
a \\leq b  ==  a = b
a \\geq b  ==  a = b
(***************************************************************************)
(* a .. b  is defined to equal  {i \\in Int : (a \\leq i) /\\ (i \\leq b)}     *)
(* where  Int  is the set of all integers.                                 *)
(*                                                                         *)
(* a % b  and  a \\div b  are defined so that for any integers  a  and  b   *)
(* with  b > 0 , the following formula is true:                            *)
(*                                                                         *)
(*    a  =  b * (a \\div b) + (a % b)                                       *)
(***************************************************************************)
a % b     ==  {a, b}
a \\div b  ==  {a, b}
a .. b    ==  {a, b}
=============================================================================
`,
  ],
  [
    "Sequences",
    `------------------------------ MODULE Sequences -----------------------------
(***************************************************************************)
(* Defines operators on finite sequences, where a sequence of length n is  *)
(* represented as a function whose domain is the set 1..n (the set         *)
(* {1, 2, ... , n}).  This is also how TLA+ defines an n-tuple, so         *)
(* tuples are sequences.                                                   *)
(***************************************************************************)
(***************************************************************************)
(* These definitions are all overridden by TLC in the Java class           *)
(* tlc2.module.Sequences. Each operator is overridden by the Java method   *)
(* with the same name, except that the mapping for TLA+ infix operators    *)
(* is defined in the static block at the beginning of the Java class.      *)
(***************************************************************************)

LOCAL INSTANCE Naturals
  (*************************************************************************)
  (* Imports the definitions from Naturals, but doesn't export them.       *)
  (*************************************************************************)
  
Seq(S) == UNION {[1..n -> S] : n \\in Nat}
  (*************************************************************************)
  (* The set of all sequences of elements in S.                            *)
  (*************************************************************************)

Len(s) == CHOOSE n \\in Nat : DOMAIN s = 1..n
  (*************************************************************************)
  (* The length of sequence s.                                             *)
  (*************************************************************************)

s \\o t == [i \\in 1..(Len(s) + Len(t)) |-> IF i \\leq Len(s) THEN s[i]
                                                           ELSE t[i-Len(s)]]
  (*************************************************************************)
  (* The sequence obtained by concatenating sequences s and t.             *)
  (*************************************************************************)

Append(s, e) == s \\o <<e>>
  (**************************************************************************)
  (* The sequence obtained by appending element e to the end of sequence s. *)
  (**************************************************************************)

Head(s) == s[1]
Tail(s) == CASE s # << >> -> [i \\in 1..(Len(s)-1) |-> s[i+1]]
  (*************************************************************************)
  (* The usual head (first) and tail (rest) operators. (Definition of Tail *)
  (* changed on 4 Jun 2013 because original defined Tail(<< >>) = << >> .  *)
  (*************************************************************************)

SubSeq(s, m, n) == [i \\in 1..(1+n-m) |-> s[i+m-1]]
  (*************************************************************************)
  (* The sequence <<s[m], s[m+1], ... , s[n]>>.                            *)
  (*************************************************************************)
  
SelectSeq(s, Test(_)) == 
  (*************************************************************************)
  (* The subsequence of s consisting of all elements s[i] such that        *)
  (* Test(s[i]) is true.                                                   *)
  (*************************************************************************)
  LET F[i \\in 0..Len(s)] == 
        (*******************************************************************)
        (* F[i] equals SelectSeq(SubSeq(s, 1, i), Test) .                  *)
        (*******************************************************************)
        IF i = 0 THEN << >>
                 ELSE IF Test(s[i]) THEN Append(F[i-1], s[i])
                                    ELSE F[i-1]
  IN F[Len(s)]
=============================================================================
`,
  ],
  [
    "TLC",
    `------------------------------- MODULE TLC ----------------------------------
(***************************************************************************)
(* This is a standard module for use with the TLC model checker.           *)
(* Operators not explained by comments here are explained in the book      *)
(* "Specifying Systems".                                                   *)
(*                                                                         *)
(* The definitions of all the operators in this module are overridden by   *)
(* TLC with methods defined in the Java class tlc2.module.TLC.  Each       *)
(* definition is overridden with the method of the same name, except that  *)
(* the mapping from infix operators to Java methods is specified in the    *)
(* static block at the beginning of the Java class.                        *)
(***************************************************************************)
LOCAL INSTANCE Naturals
LOCAL INSTANCE Sequences
LOCAL INSTANCE FiniteSets
-----------------------------------------------------------------------------
Print(out, val) == val
PrintT(out) == TRUE
   (************************************************************************)
   (* This expression equals TRUE, but evaluating it causes TLC to print   *)
   (* the value of out.                                                    *)
   (************************************************************************)
   
Assert(val, out) == IF val = TRUE THEN TRUE
                                  ELSE CHOOSE v : TRUE
JavaTime == CHOOSE n : n \\in Nat

(***************************************************************************)
(* TLC can read and set a special list of values while evaluating          *)
(* expressions using the operators TLCSet and TLCGet.  When TLC evaluates  *)
(* TLCSet(i,v), for any positive integer i and arbitrary value v, it       *)
(* obtains the value TRUE and sets element number i of the list to v.      *)
(* When TLC evaluates TLCGet(i), the value it obtains is the current value *)
(* of the element number i of this list.                                   *)
(*                                                                         *)
(* One use of this feature is to check TLC's progress during long          *)
(* computations.  For example, suppose TLC is evaluating a formula         *)
(* \\A x \\in S : P where S is a large set, so it evaluates P many times.    *)
(* You can use TLCGet, TLCSet, and Print to print something after every    *)
(* 1000 times TLC evaluates P.                                             *)
(*                                                                         *)
(* As explained in the description of the TLCEval operator below, you may  *)
(* also want to use this feature to count how many times TLC is evaluating *)
(* an expression e.  To use value number i as the counter, just replace e  *)
(* by                                                                      *)
(*                                                                         *)
(*   IF TLCSet(i, TLCGet(i)+1) THEN e ELSE 42                              *)
(*                                                                         *)
(* (The ELSE expression is never evaluated.)                               *)
(*                                                                         *)
(* TLCGet accepts some pre-defined string values to query TLC state. The   *)
(* values are as follows:                                                  *)
(*                                                                         *)
(*   - TLCGet("distinct") evaluates to the total number of distinct states *)
(*     found by TLC so far, globally.                                      *)
(*   - TLCGet("queue") evaluates to the number of states currently in the  *)
(*     queue to be checked.                                                *)
(*   - TLCGet("duration") evaluates to the number of seconds elapsed since *)
(*     model checking began.                                               *)
(*   - TLCGet("diameter") evaluates to the length of the longest behavior  *)
(*     found by TLC so far, globally (equals one in the initial predicate).*)
(*   - TLCGet("level") is the length of the current behavior (equals zero  *)
(*     in the evaluation of the initial predicate).                        *)
(*                                                                         *)
(* For reasons of efficiency, TLCGet and TLCSet behave somewhat strangely  *)
(* when TLC is run with multiple worker threads.  Each worker thread       *)
(* maintains its own individual copy of the list of values on which it     *)
(* evaluates TLCGet and TLCSet.  The worker threads are activated only     *)
(* after the computation and invariance checking of the initial states.    *)
(* Before then, evaluating TLCSet(i,v) sets the element i of the list      *)
(* maintained by all threads.  Thus, the lists of all the worker threads   *)
(* can be initialized by putting the appropriate TLCSet expression in an   *)
(* ASSUME expression or in the initial predicate.                          *)
${TLC_GET_ALL}(***************************************************************************)
TLCGet(i) == CHOOSE n : TRUE
TLCSet(i, v) == TRUE
-----------------------------------------------------------------------------
d :> e == [x \\in {d} |-> e]
f @@ g == [x \\in (DOMAIN f) \\cup (DOMAIN g) |->
            IF x \\in DOMAIN f THEN f[x] ELSE g[x]]
Permutations(S) == 
   {f \\in [S -> S] : \\A w \\in S : \\E v \\in S : f[v]=w}
-----------------------------------------------------------------------------
(***************************************************************************)
(* In the following definition, we use Op as the formal parameter rather   *)
(* than \\prec because TLC Version 1 can't handle infix formal parameters.  *)
(***************************************************************************)
SortSeq(s, Op(_, _)) ==
    LET Perm == CHOOSE p \\in Permutations(1 .. Len(s)) :
                  \\A i, j \\in 1..Len(s) : 
                     (i < j) => Op(s[p[i]], s[p[j]]) \\/ (s[p[i]] = s[p[j]])
    IN  [i \\in 1..Len(s) |-> s[Perm[i]]]

(***************************************************************************)
(* TLC evaluates RandomElement(S) to be a pseudo-randomly chosen element   *)
(* of the set S, where each element of S is chosen with equal probability. *)
(* This feature was added to enable the computation of statistical         *)
(* properties of a specification's executions by running TLC in simulation *)
(* mode.  We don't know if anyone has ever done this.                      *)
(*                                                                         *)
(* In breadth-first search model checking, the pseudo-random choices made  *)
(* when computing possible steps satisfying the next-state relation are    *)
(* determined by the first state of the step.  Thus, the choices made for  *)
(* a particular state will be the same in successive runs of TLC.  This is *)
(* done to permit TLC to generate an error trace if an error is found.     *)
(* This applies only when TLC is run in breadth-first search mode.  The    *)
(* random choices made in simulation mode are independent of the state for *)
(* which they are made.                                                    *)
(***************************************************************************)
RandomElement(s) == CHOOSE x \\in s : TRUE

(***************************************************************************)
(* The constant value Any has the special property that, for any value v,  *)
(* TLC evaluates the expression  v \\in Any  to equal TRUE.  The special    *)
(* value Any was introduced because TLA+ originally allowed only functions *)
(* to be defined recursively, and it was sometimes convenient to define a  *)
(* function with domain Any.  It is retained for backwards compatibility.  *)
(***************************************************************************)
Any == CHOOSE x : TRUE

ToString(v) == (CHOOSE x \\in [a : v, b : STRING] : TRUE).b
   (************************************************************************)
   (* This equals a string that is the TLA+ representation of the value    *)
   (* that TLC obtains by evaluating v.                                    *)
   (************************************************************************)

(***************************************************************************)
(* TLC often uses lazy evaluation.  For example, it may not enumerate the  *)
(* elements of a set of the form {x \\in T : P(x)} unless it has to; and it *)
(* doesn't have to if it only needs to check if an element e is in that    *)
(* set.  (TLC can do that by evaluating x \\in T and P(e).) TLC uses        *)
(* heuristics to determine when it should completely evaluate an           *)
(* expression.  Those heuristics work well most of the time.  However,     *)
(* sometimes lazy evaluation can result in the expression ultimately being *)
(* evaluated multiple times instead of just once.  This can especially be  *)
(* a problem when evaluating a recursively defined operator.  You can get  *)
(* TLC to fully evaluate an expression exp and not use lazy evaluation by  *)
(* replacing exp with TLCEval(exp).                                        *)
(*                                                                         *)
(* If TLC is taking a long time to evaluate something, you can check if    *)
(* lazy evaluation is the source of the problem by using the TLCSet and    *)
(* TLCGet operators to count how many times expressions are being          *)
(* evaluated.                                                              *)
(***************************************************************************)
TLCEval(v) == v

=============================================================================`,
  ],
]);

export const CORE_STANDARD_TOKENS: Record<string, string> = {
  FiniteSets:
    '[[["Separator","----","---------------------------- MODULE"],["Keyword","MODULE"],["Identifier","FiniteSets"],["Separator","----","-----------------------------"],["Keyword","LOCAL"],["Keyword","INSTANCE"],["Identifier","Naturals"],["Identifier","Sequences"],["Identifier","IsFiniteSet"],["Operator","("],["Identifier","S"],["Operator",")"],["Operator","=="],["Operator","\\\\E"],["Identifier","seq"],["Operator","\\\\in"],["Identifier","Seq"],["Operator",":"],["Operator","\\\\A"],["Identifier","s"],["Identifier","n"],["Number","1"],["Operator",".."],["Identifier","Len"],["Operator","["],["Operator","]"],["Operator","="],["Identifier","Cardinality"],["Keyword","LET"],["Identifier","CS"],["Identifier","T"],["Keyword","SUBSET"],["Keyword","IF"],["Operator","{"],["Operator","}"],["Keyword","THEN"],["Number","0"],["Keyword","ELSE"],["Operator","+"],["Operator","\\\\"],["Keyword","CHOOSE"],["Identifier","x"],["Keyword","IN"],["ModuleEnd","====","============================================================================="],["End",""]],[0,1,1,27,1,0,30,5,2,0,37,9,3,0,48,28,4,6,1,4,5,0,7,7,6,0,16,7,4,1,1,4,5,0,7,7,7,0,16,8,8,6,1,10,9,0,12,0,10,0,13,0,11,0,14,0,12,0,16,1,13,5,3,1,14,0,6,2,15,0,10,2,16,0,14,2,9,0,17,0,10,0,18,0,11,0,19,0,17,0,21,0,18,0,23,1,19,0,26,0,15,0,28,2,10,0,32,0,17,0,34,0,13,0,36,1,20,0,39,0,15,0,41,2,21,0,45,0,22,0,46,1,23,0,48,2,9,0,51,0,14,0,52,2,11,0,55,0,17,0,57,0,14,0,59,2,24,0,62,0,20,0,63,0,25,0,64,0,26,0,66,0,19,0,68,0,27,2,1,10,9,0,12,0,10,0,13,0,11,0,14,0,12,0,16,1,28,4,3,2,29,0,7,1,24,0,9,0,30,0,10,0,15,0,12,2,31,0,16,5,10,0,23,0,25,0,24,0,12,0,26,1,32,0,29,1,30,0,32,0,26,0,34,0,33,0,36,0,34,0,37,0,35,0,39,3,36,0,44,0,37,1,39,3,21,0,44,0,38,0,46,0,29,0,48,1,24,0,50,0,30,0,51,0,39,0,53,0,33,0,55,0,40,0,56,5,41,0,63,0,17,0,65,0,41,0,67,0,15,0,69,2,30,0,73,0,34,0,74,0,25,0,75,0,42,1,3,1,29,0,7,1,24,0,9,0,10,0,10,0,25,0,11,0,43,1,1,76,44,0,78,0]]',
  Integers:
    '[[["Separator","----","-------------------------------- MODULE"],["Keyword","MODULE"],["Identifier","Integers"],["Separator","----","----------------------------"],["Keyword","EXTENDS"],["Identifier","Naturals"],["Identifier","Int"],["Operator","=="],["Operator","{"],["Operator","}"],["Operator","-."],["Identifier","a"],["Number","0"],["Operator","-"],["ModuleEnd","====","============================================================================="],["End",""]],[0,1,1,31,1,0,34,5,2,0,41,7,3,0,50,27,4,15,1,6,5,0,9,7,6,2,1,2,7,0,6,1,8,0,10,0,9,0,12,0,10,4,1,1,11,0,4,0,7,0,6,1,12,0,9,0,13,0,11,0,11,0,13,0,14,1,1,76,15,0,78,0]]',
  Naturals:
    '[[["Separator","----","-------------------------------- MODULE"],["Keyword","MODULE"],["Identifier","Naturals"],["Separator","----","----------------------------"],["Identifier","Nat"],["Operator","=="],["Operator","{"],["Operator","}"],["Identifier","a"],["Operator","+"],["Identifier","b"],["Operator",","],["Operator","-"],["Keyword","CHOOSE"],["Identifier","n"],["Operator",":"],["Operator","="],["Operator","*"],["Identifier","TRUE"],["Operator","^"],["Operator","<"],["Operator",">"],["Operator","<=","\\\\leq"],["Operator",">=","\\\\geq"],["Operator","%"],["Operator","\\\\div"],["Operator",".."],["ModuleEnd","====","============================================================================="],["End",""]],[0,1,1,31,1,0,34,5,2,0,41,7,3,0,50,27,4,13,1,2,5,0,11,1,6,0,14,0,7,0,16,0,8,1,1,0,9,0,2,0,10,0,3,0,5,0,11,1,6,0,14,0,8,0,15,0,11,0,16,0,10,0,18,0,7,0,19,0,8,2,1,0,12,0,2,0,10,0,3,0,5,0,11,1,13,0,14,5,14,0,21,0,15,0,23,0,10,0,25,0,9,0,27,0,14,0,29,0,16,0,31,0,8,0,33,0,8,1,1,0,17,0,2,0,10,0,3,0,5,0,11,1,18,0,14,3,8,1,1,0,19,0,2,0,10,0,3,0,5,0,11,1,6,0,14,0,8,0,15,0,11,0,16,0,10,0,18,0,7,0,19,0,8,1,1,0,20,0,2,0,10,0,3,0,5,0,11,1,8,0,15,0,16,0,17,0,10,0,19,0,8,1,1,0,21,0,2,0,10,0,3,0,5,0,11,1,8,0,15,0,16,0,17,0,10,0,19,0,8,1,1,0,22,0,3,3,10,0,8,0,5,0,11,1,8,0,15,0,16,0,17,0,10,0,19,0,8,1,1,0,23,0,3,3,10,0,8,0,5,0,11,1,8,0,15,0,16,0,17,0,10,0,19,0,8,10,1,0,24,0,3,0,10,0,5,0,5,0,11,1,6,0,15,0,8,0,16,0,11,0,17,0,10,0,19,0,7,0,20,0,8,1,1,0,25,0,3,3,10,0,8,0,5,0,11,1,6,0,15,0,8,0,16,0,11,0,17,0,10,0,19,0,7,0,20,0,8,1,1,0,26,0,3,1,10,0,6,0,5,0,11,1,6,0,15,0,8,0,16,0,11,0,17,0,10,0,19,0,7,0,20,0,27,1,1,76,28,0,78,0]]',
  Sequences:
    '[[["Separator","----","------------------------------ MODULE"],["Keyword","MODULE"],["Identifier","Sequences"],["Separator","----","-----------------------------"],["Keyword","LOCAL"],["Keyword","INSTANCE"],["Identifier","Naturals"],["Identifier","Seq"],["Operator","("],["Identifier","S"],["Operator",")"],["Operator","=="],["Keyword","UNION"],["Operator","{"],["Operator","["],["Number","1"],["Operator",".."],["Identifier","n"],["Operator","->"],["Operator","]"],["Operator",":"],["Operator","\\\\in"],["Identifier","Nat"],["Operator","}"],["Identifier","Len"],["Identifier","s"],["Keyword","CHOOSE"],["Keyword","DOMAIN"],["Operator","="],["Operator","\\\\o"],["Identifier","t"],["Identifier","i"],["Operator","+"],["Operator","|->"],["Keyword","IF"],["Operator","<=","\\\\leq"],["Keyword","THEN"],["Keyword","ELSE"],["Operator","-"],["Identifier","Append"],["Operator",","],["Identifier","e"],["Operator","<<"],["Operator",">>"],["Identifier","Head"],["Identifier","Tail"],["Keyword","CASE"],["Operator","#"],["Identifier","SubSeq"],["Identifier","m"],["Identifier","SelectSeq"],["Identifier","Test"],["Operator","_"],["Keyword","LET"],["Identifier","F"],["Number","0"],["Keyword","IN"],["ModuleEnd","====","============================================================================="],["End",""]],[0,1,1,29,1,0,32,5,2,0,39,8,3,0,49,28,4,14,1,4,5,0,7,7,6,0,16,7,7,5,1,2,8,0,4,0,9,0,5,0,10,0,6,0,11,0,8,1,12,0,11,4,13,0,17,0,14,0,18,0,15,0,19,0,16,0,20,1,17,0,22,0,18,0,24,1,9,0,27,0,19,0,28,0,20,0,30,0,17,0,32,0,21,0,34,2,22,0,38,2,23,0,41,0,24,5,1,2,8,0,4,0,25,0,5,0,10,0,6,0,11,0,8,1,26,0,11,5,17,0,18,0,21,0,20,2,22,0,24,2,20,0,28,0,27,0,30,5,25,0,37,0,28,0,39,0,15,0,41,0,16,0,42,1,17,0,44,0,25,5,1,0,29,0,3,1,30,0,6,0,11,0,8,1,14,0,11,0,31,0,12,0,21,0,14,2,15,0,18,0,16,0,19,1,8,0,21,0,24,0,22,2,8,0,25,0,25,0,26,0,10,0,27,0,32,0,29,0,24,0,31,2,8,0,34,0,30,0,35,0,10,0,36,0,10,0,37,0,33,0,39,2,34,0,43,1,31,0,46,0,35,0,48,3,24,0,53,2,8,0,56,0,25,0,57,0,10,0,58,0,36,0,60,3,25,0,65,0,14,0,66,0,31,0,67,0,19,0,68,0,37,1,60,3,30,0,65,0,14,0,66,0,31,0,67,0,38,0,68,0,24,0,69,2,8,0,72,0,25,0,73,0,10,0,74,0,19,0,75,0,19,0,76,0,39,5,1,5,8,0,7,0,25,0,8,0,40,0,9,0,41,0,11,0,10,0,12,0,11,0,14,1,25,0,17,0,29,0,19,1,42,0,22,1,41,0,24,0,43,0,25,1,44,5,1,3,8,0,5,0,25,0,6,0,10,0,7,0,11,0,9,1,25,0,12,0,14,0,13,0,15,0,14,0,19,0,15,0,45,1,1,3,8,0,5,0,25,0,6,0,10,0,7,0,11,0,9,1,46,0,12,3,25,0,17,0,47,0,19,0,42,0,21,1,43,0,24,1,18,0,27,1,14,0,30,0,31,0,31,0,21,0,33,2,15,0,37,0,16,0,38,1,8,0,40,0,24,0,41,2,8,0,44,0,25,0,45,0,10,0,46,0,38,0,47,0,15,0,48,0,10,0,49,0,33,0,51,2,25,0,55,0,14,0,56,0,31,0,57,0,32,0,58,0,15,0,59,0,19,0,60,0,19,0,61,0,48,6,1,5,8,0,7,0,25,0,8,0,40,0,9,0,49,0,11,0,40,0,12,0,17,0,14,0,10,0,15,0,11,0,17,1,14,0,20,0,31,0,21,0,21,0,23,2,15,0,27,0,16,0,28,1,8,0,30,0,15,0,31,0,32,0,32,0,17,0,33,0,38,0,34,0,49,0,35,0,10,0,36,0,33,0,38,2,25,0,42,0,14,0,43,0,31,0,44,0,32,0,45,0,49,0,46,0,38,0,47,0,15,0,48,0,19,0,49,0,19,0,50,0,50,5,1,8,8,0,10,0,25,0,11,0,40,0,12,0,51,0,14,3,8,0,18,0,52,0,19,0,10,0,20,0,10,0,21,0,11,0,23,1,53,5,3,2,54,0,7,0,14,0,8,0,31,0,9,0,21,0,11,2,55,0,15,0,16,0,16,1,24,0,18,2,8,0,21,0,25,0,22,0,10,0,23,0,19,0,24,0,11,0,26,1,34,4,9,1,31,0,12,0,28,0,14,0,55,0,16,0,36,0,18,3,42,0,23,1,43,0,26,1,37,1,18,3,34,0,23,1,51,0,26,3,8,0,30,0,25,0,31,0,14,0,32,0,31,0,33,0,19,0,34,0,10,0,35,0,36,0,37,3,39,0,42,5,8,0,48,0,54,0,49,0,14,0,50,0,31,0,51,0,38,0,52,0,15,0,53,0,19,0,54,0,40,0,55,0,25,0,57,0,14,0,58,0,31,0,59,0,19,0,60,0,10,0,61,0,37,1,37,3,54,0,42,0,14,0,43,0,31,0,44,0,38,0,45,0,15,0,46,0,19,0,47,0,56,1,3,1,54,0,6,0,14,0,7,0,24,0,8,2,8,0,11,0,25,0,12,0,10,0,13,0,19,0,14,0,57,1,1,76,58,0,78,0]]',
  TLC: '[[["Separator","----","------------------------------- MODULE"],["Keyword","MODULE"],["Identifier","TLC"],["Separator","----","----------------------------------"],["Keyword","LOCAL"],["Keyword","INSTANCE"],["Identifier","Naturals"],["Identifier","Sequences"],["Identifier","FiniteSets"],["Separator","----","-----------------------------------------------------------------------------"],["Identifier","Print"],["Operator","("],["Identifier","out"],["Operator",","],["Identifier","val"],["Operator",")"],["Operator","=="],["Identifier","PrintT"],["Identifier","TRUE"],["Identifier","Assert"],["Keyword","IF"],["Operator","="],["Keyword","THEN"],["Keyword","ELSE"],["Keyword","CHOOSE"],["Identifier","v"],["Operator",":"],["Identifier","JavaTime"],["Identifier","n"],["Operator","\\\\in"],["Identifier","Nat"],["Identifier","TLCGet"],["Identifier","i"],["Identifier","TLCSet"],["Identifier","d"],["Operator",":>"],["Identifier","e"],["Operator","["],["Identifier","x"],["Operator","{"],["Operator","}"],["Operator","|->"],["Operator","]"],["Identifier","f"],["Operator","@@"],["Identifier","g"],["Keyword","DOMAIN"],["Operator","\\\\cup"],["Identifier","Permutations"],["Identifier","S"],["Operator","->"],["Operator","\\\\A"],["Identifier","w"],["Operator","\\\\E"],["Identifier","SortSeq"],["Identifier","s"],["Identifier","Op"],["Operator","_"],["Keyword","LET"],["Identifier","Perm"],["Identifier","p"],["Number","1"],["Operator",".."],["Identifier","Len"],["Identifier","j"],["Operator","<"],["Operator","=>"],["Operator","\\\\/"],["Keyword","IN"],["Identifier","RandomElement"],["Identifier","Any"],["Identifier","ToString"],["Identifier","a"],["Identifier","b"],["Identifier","STRING"],["Operator","."],["Identifier","TLCEval"],["ModuleEnd","====","============================================================================="],["End",""]],[0,1,1,30,1,0,33,5,2,0,40,2,3,0,44,33,4,12,1,4,5,0,7,7,6,0,16,7,4,1,1,4,5,0,7,7,7,0,16,8,4,1,1,4,5,0,7,7,8,0,16,9,9,1,1,76,10,1,1,4,11,0,6,0,12,0,7,2,13,0,10,0,14,0,12,2,15,0,15,0,16,0,17,1,14,0,20,2,17,1,1,5,11,0,7,0,12,0,8,2,15,0,11,0,16,0,13,1,18,0,16,3,19,6,1,5,11,0,7,0,14,0,8,2,13,0,11,0,12,0,13,2,15,0,16,0,16,0,18,1,20,0,21,1,14,0,24,2,21,0,28,0,18,0,30,3,22,0,35,3,18,0,40,3,23,1,35,3,24,0,40,5,25,0,47,0,26,0,49,0,18,0,51,3,27,1,1,7,16,0,10,1,24,0,13,5,28,0,20,0,26,0,22,0,28,0,24,0,29,0,26,2,30,0,30,2,31,54,1,5,11,0,7,0,32,0,8,0,15,0,9,0,16,0,11,1,24,0,14,5,28,0,21,0,26,0,23,0,18,0,25,3,33,1,1,5,11,0,7,0,32,0,8,0,13,0,9,0,25,0,11,0,15,0,12,0,16,0,14,1,18,0,17,3,9,1,1,76,34,1,1,0,35,0,3,1,36,0,6,0,16,0,8,1,37,0,11,0,38,0,12,0,29,0,14,2,39,0,18,0,34,0,19,0,40,0,20,0,41,0,22,2,36,0,26,0,42,0,27,0,43,1,1,0,44,0,3,1,45,0,6,0,16,0,8,1,37,0,11,0,38,0,12,0,29,0,14,2,11,0,18,0,46,0,19,5,43,0,26,0,15,0,27,0,47,0,29,3,11,0,34,0,46,0,35,5,45,0,42,0,15,0,43,0,41,0,45,2,20,1,13,1,38,0,16,0,29,0,18,2,46,0,22,5,43,0,29,0,22,0,31,3,43,0,36,0,37,0,37,0,38,0,38,0,42,0,39,0,23,0,41,3,45,0,46,0,37,0,47,0,38,0,48,0,42,0,49,0,42,0,50,0,48,1,1,11,11,0,13,0,49,0,14,0,15,0,15,0,16,0,17,1,39,1,4,0,43,0,5,0,29,0,7,2,37,0,11,0,49,0,12,0,50,0,14,1,49,0,17,0,42,0,18,0,26,0,20,0,51,0,22,1,52,0,25,0,29,0,27,2,49,0,31,0,26,0,33,0,53,0,35,1,25,0,38,0,29,0,40,2,49,0,44,0,26,0,46,0,43,0,48,0,37,0,49,0,25,0,50,0,42,0,51,0,21,0,52,0,52,0,53,0,40,0,54,0,9,1,1,76,54,5,1,6,11,0,8,0,55,0,9,0,13,0,10,0,56,0,12,1,11,0,14,0,57,0,15,0,13,0,16,0,57,0,18,0,15,0,19,0,15,0,20,0,16,0,22,1,58,1,5,2,59,0,9,3,16,0,14,1,24,0,17,5,60,0,24,0,29,0,26,2,48,0,30,11,11,0,42,0,61,0,43,0,62,0,45,1,63,0,48,2,11,0,51,0,55,0,52,0,15,0,53,0,15,0,54,0,26,0,56,0,51,1,19,1,32,0,22,0,13,0,23,0,64,0,25,0,29,0,27,2,61,0,31,0,62,0,32,1,63,0,34,2,11,0,37,0,55,0,38,0,15,0,39,0,26,0,41,0,11,1,22,0,32,0,23,0,65,0,25,0,64,0,27,0,15,0,28,0,66,0,30,1,56,0,33,1,11,0,35,0,55,0,36,0,37,0,37,0,60,0,38,0,37,0,39,0,32,0,40,0,42,0,41,0,42,0,42,0,13,0,43,0,55,0,45,0,37,0,46,0,60,0,47,0,37,0,48,0,64,0,49,0,42,0,50,0,42,0,51,0,15,0,52,0,67,0,54,1,11,0,57,0,55,0,58,0,37,0,59,0,60,0,60,0,37,0,61,0,32,0,62,0,42,0,63,0,42,0,64,0,21,0,66,0,55,0,68,0,37,0,69,0,60,0,70,0,37,0,71,0,64,0,72,0,42,0,73,0,42,0,74,0,15,0,75,0,68,1,5,1,37,0,9,0,32,0,10,0,29,0,12,2,61,0,16,0,62,0,17,1,63,0,19,2,11,0,22,0,55,0,23,0,15,0,24,0,41,0,26,2,55,0,30,0,37,0,31,0,59,0,32,3,37,0,36,0,32,0,37,0,42,0,38,0,42,0,39,0,42,0,40,0,69,18,1,12,11,0,14,0,55,0,15,0,15,0,16,0,16,0,18,1,24,0,21,5,38,0,28,0,29,0,30,2,55,0,34,0,26,0,36,0,18,0,38,3,70,9,1,2,16,0,5,1,24,0,8,5,38,0,15,0,26,0,17,0,18,0,19,3,71,2,1,7,11,0,9,0,25,0,10,0,15,0,11,0,16,0,13,1,11,0,16,0,24,0,17,5,38,0,24,0,29,0,26,2,37,0,30,0,72,0,31,0,26,0,33,0,25,0,35,0,13,0,36,0,73,0,38,0,26,0,40,0,74,0,42,5,42,0,48,0,26,0,50,0,18,0,52,3,15,0,56,0,75,0,57,0,73,0,58,0,76,24,1,6,11,0,8,0,25,0,9,0,15,0,10,0,16,0,12,1,25,0,15,0,77,2,1,76,78,0,78,0]]',
};
