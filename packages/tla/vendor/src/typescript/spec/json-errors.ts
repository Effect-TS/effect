export const JSON_ERROR_DEFINITIONS = [
  String.raw`ThrowJsonError(s, units) ==
  LET e == JsonParseJson(units)
      trace == [callers |-> s.callers, target |-> Empty, limit |-> StackTraceLimit(s), task |-> s.task, realm |-> s.realmId, at |-> <<>>]
      a == Alloc(s, MakeObject(Obj(s.realm["SyntaxErrorPrototype"]), "error",
                               [data |-> Empty, engine |-> "SyntaxError", trace |-> trace, json |-> [units |-> units, pos |-> e.pos]]))
      m == CreateMethodProperty(InstallStack(a.s, a.v), a.v, SV("message"), Str(e.message))
  IN IF e.ok THEN Assert(FALSE, "tla-ts can't tell where V8 stops parsing this JSON") ELSE ThrowValue(m.s, a.v)`,
  String.raw`JsonAt(units, c) == IF c < Len(units) THEN units[c + 1] ELSE -1`,
  String.raw`JsonSkipWhitespace(units, c) == JSONWhitespace(units, c + 1) - 1`,
  String.raw`JsonParseJson(units) ==
  LET r == JsonParseValue(units, 0) IN IF ~r.ok THEN r ELSE
  LET c == JsonSkipWhitespace(units, r.c) IN
  IF c = Len(units) THEN r ELSE JsonReportUnexpectedToken(units, c, "other", N("Unexpected non-whitespace character after JSON"))`,
  String.raw`JsonParseValue(units, start) ==
  LET c == JsonSkipWhitespace(units, start)
      u == JsonAt(units, c)
  IN CASE u = 34 -> JsonScanString(units, c + 1)
       [] u = 45 \/ IsDigit(u) -> JsonParseNumber(units, c)
       [] u = 116 -> JsonScanLiteral(units, c + 1, N("true"), 2)
       [] u = 102 -> JsonScanLiteral(units, c + 1, N("false"), 2)
       [] u = 110 -> JsonScanLiteral(units, c + 1, N("null"), 2)
       [] u = 123 -> JsonParseObject(units, c + 1)
       [] u = 91 -> JsonParseArray(units, c + 1)
       [] OTHER -> JsonReportUnexpectedCharacter(units, c)`,
  String.raw`JsonParseObject(units, start) ==
  LET c == JsonSkipWhitespace(units, start) IN
  IF JsonAt(units, c) = 125 THEN [ok |-> TRUE, c |-> c + 1]
  ELSE JsonParseObjectProperties(units, c, N("Expected property name or '}' in JSON"))`,
  String.raw`JsonParseObjectProperties(units, start, message) ==
  LET c == JsonSkipWhitespace(units, start) IN
  IF JsonAt(units, c) # 34 THEN JsonReportUnexpectedToken(units, c, "other", message) ELSE
  LET key == JsonScanString(units, c + 1) IN IF ~key.ok THEN key ELSE
  LET colon == JsonSkipWhitespace(units, key.c) IN
  IF JsonAt(units, colon) # 58 THEN JsonReportUnexpectedToken(units, colon, "other", N("Expected ':' after property name in JSON")) ELSE
  LET value == JsonParseValue(units, colon + 1) IN IF ~value.ok THEN value ELSE
  LET next == JsonSkipWhitespace(units, value.c) IN
  CASE JsonAt(units, next) = 44 -> JsonParseObjectProperties(units, next + 1, N("Expected double-quoted property name in JSON"))
    [] JsonAt(units, next) = 125 -> [ok |-> TRUE, c |-> next + 1]
    [] OTHER -> JsonReportUnexpectedToken(units, next, "other", N("Expected ',' or '}' after property value in JSON"))`,
  String.raw`JsonParseArray(units, start) ==
  LET c == JsonSkipWhitespace(units, start) IN
  IF JsonAt(units, c) = 93 THEN [ok |-> TRUE, c |-> c + 1] ELSE JsonParseArrayElements(units, c)`,
  String.raw`JsonParseArrayElements(units, c) ==
  LET value == JsonParseValue(units, c) IN IF ~value.ok THEN value ELSE
  LET next == JsonSkipWhitespace(units, value.c) IN
  CASE JsonAt(units, next) = 44 -> JsonParseArrayElements(units, next + 1)
    [] JsonAt(units, next) = 93 -> [ok |-> TRUE, c |-> next + 1]
    [] OTHER -> JsonReportUnexpectedToken(units, next, "other", N("Expected ',' or ']' after array element in JSON"))`,
  String.raw`JsonParseNumber(units, start) ==
  LET c == IF JsonAt(units, start) = 45 THEN start + 1 ELSE start
      Digits(k) == JSONDigitsEnd(units, k + 1) - 1
      Exponent(k) ==
        LET d == IF JsonAt(units, k + 1) \in {43, 45} THEN k + 2 ELSE k + 1 IN
        IF JsonAt(units, k) \notin {69, 101} THEN [ok |-> TRUE, c |-> k]
        ELSE IF IsDigit(JsonAt(units, d)) THEN [ok |-> TRUE, c |-> Digits(d)]
        ELSE JsonReportUnexpectedToken(units, d, "other", N("Exponent part is missing a number in JSON"))
      Fraction(k) ==
        IF JsonAt(units, k) # 46 THEN Exponent(k)
        ELSE IF IsDigit(JsonAt(units, k + 1)) THEN Exponent(Digits(k + 1))
        ELSE JsonReportUnexpectedToken(units, k + 1, "other", N("Unterminated fractional number in JSON"))
  IN CASE JsonAt(units, c) = 48 /\ IsDigit(JsonAt(units, c + 1)) -> JsonReportUnexpectedToken(units, c + 1, "NUMBER", Empty)
       [] JsonAt(units, c) = 48 -> Fraction(c + 1)
       [] IsDigit(JsonAt(units, c)) -> Fraction(Digits(c))
       [] OTHER -> JsonReportUnexpectedToken(units, c, "other", N("No number after minus sign in JSON"))`,
  String.raw`JsonScanString(units, c) ==
  LET u == JsonAt(units, c) IN
  CASE u = -1 -> JsonReportUnexpectedToken(units, c, "other", N("Unterminated string in JSON"))
    [] u = 34 -> [ok |-> TRUE, c |-> c + 1]
    [] u = 92 ->
         LET e == JsonAt(units, c + 1)
             bad == {k \in c + 2..c + 5 : ~IsHexDigit(JsonAt(units, k))}
         IN CASE e < 0 \/ e > 255 -> JsonReportUnexpectedCharacter(units, c + 1)
              [] e \in {34, 47, 92, 98, 102, 110, 114, 116} -> JsonScanString(units, c + 2)
              [] e = 117 /\ bad = {} -> JsonScanString(units, c + 6)
              [] e = 117 -> JsonReportUnexpectedToken(units, CHOOSE k \in bad : \A m \in bad : k <= m, "other", N("Bad Unicode escape in JSON"))
              [] OTHER -> JsonReportUnexpectedToken(units, c + 1, "other", N("Bad escaped character in JSON"))
    [] u < 32 -> JsonReportUnexpectedToken(units, c, "other", N("Bad control character in string literal in JSON"))
    [] OTHER -> JsonScanString(units, c + 1)`,
  String.raw`JsonScanLiteral(units, c, word, i) ==
  IF i > Len(word) THEN [ok |-> TRUE, c |-> c]
  ELSE IF c = Len(units) THEN JsonReportUnexpectedToken(units, c, "EOS", Empty)
  ELSE IF units[c + 1] # word[i] THEN JsonReportUnexpectedCharacter(units, c)
  ELSE JsonScanLiteral(units, c + 1, word, i + 1)`,
  String.raw`JsonReportUnexpectedCharacter(units, c) ==
  LET u == JsonAt(units, c) IN
  JsonReportUnexpectedToken(units, c, CASE u = -1 -> "EOS" [] u = 34 -> "STRING" [] u = 45 \/ IsDigit(u) -> "NUMBER" [] OTHER -> "other", Empty)`,
  String.raw`JsonReportUnexpectedToken(units, c, token, message) ==
  LET location == JsonFileLocation(units, c)
      at == N(" at position ") \o NumToString(NumFromInt(c)) \o N(" (line ") \o NumToString(NumFromInt(location[1]))
            \o N(" column ") \o NumToString(NumFromInt(location[2])) \o N(")")
  IN [ok |-> FALSE, pos |-> c,
      message |-> CASE message # Empty -> message \o at
                    [] token = "EOS" -> N("Unexpected end of JSON input")
                    [] token = "NUMBER" -> N("Unexpected number in JSON") \o at
                    [] token = "STRING" -> N("Unexpected string in JSON") \o at
                    [] units \in {N("[object Object]"), N("undefined"), N("Infinity"), N("NaN")} -> <<34>> \o units \o <<34>> \o N(" is not valid JSON")
                    [] OTHER -> JsonErrorMessageWithEllipses(units, c)]`,
  String.raw`JsonErrorMessageWithEllipses(units, c) ==
  LET token == N("Unexpected token '") \o <<units[c + 1]>> \o N("', ")
      n == Len(units)
  IN CASE n < 21 -> token \o <<34>> \o units \o <<34>> \o N(" is not valid JSON")
       [] c < 10 -> token \o <<34>> \o SubSeq(units, 1, c + 10) \o <<34>> \o N("... is not valid JSON")
       [] c < n - 10 -> token \o N("...") \o <<34>> \o SubSeq(units, c - 9, c + 10) \o <<34>> \o N("... is not valid JSON")
       [] OTHER -> token \o N("...") \o <<34>> \o SubSeq(units, c - 9, n) \o <<34>> \o N(" is not valid JSON")`,
  String.raw`JsonFileLocation(units, c) ==
  <<1 + Cardinality({k \in 1..c : units[k] = 10 \/ (units[k] = 13 /\ ~(k < c /\ units[k + 1] = 10))}), 1 + c - JsonLineStart(units, c)>>`,
  String.raw`JsonLineStart(units, k) == IF k = 0 \/ units[k] \in {10, 13} THEN k ELSE JsonLineStart(units, k - 1)`,
];
