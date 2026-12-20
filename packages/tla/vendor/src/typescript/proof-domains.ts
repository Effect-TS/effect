import ts from "@typescript/typescript6";
import { TlaTypeScriptError } from "../errors";
import { formatString } from "../printer";
import { isTypeReference } from "./context";

const isTlaString = (text: string) => !/[^\t\n\f\r\x20-\x7e]/.test(text);

export const formatProofString = (value: string, node: ts.Node) => {
  if (!isTlaString(value)) {
    throw new TlaTypeScriptError(
      `tla-ts can't prove a string with a character TLA+ strings lack: ${JSON.stringify(value)}`,
      node,
    );
  }
  return formatString(value);
};

const getTypeName = (type: ts.Type) => type.getSymbol()?.getName() ?? "";

export const isSetType = (type: ts.Type) => ["Set", "ReadonlySet"].includes(getTypeName(type));

const isMapType = (type: ts.Type) => ["Map", "ReadonlyMap"].includes(getTypeName(type));

const isEveryMember = (type: ts.Type, flags: ts.TypeFlags): boolean =>
  type.isUnion()
    ? type.types.every((member) => isEveryMember(member, flags))
    : (type.flags & flags) !== 0;

export const isBooleanType = (type: ts.Type) => isEveryMember(type, ts.TypeFlags.BooleanLike);

export const isNumberType = (type: ts.Type) =>
  isEveryMember(type, ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike);

export const isStringType = (type: ts.Type) => isEveryMember(type, ts.TypeFlags.StringLike);

export const isPrimitiveType = (type: ts.Type): boolean =>
  type.isUnion()
    ? type.types.every(isPrimitiveType)
    : isBooleanType(type) || isNumberType(type) || isStringType(type);

export const getIndexValueType = (checker: ts.TypeChecker, type: ts.Type) =>
  checker.getIndexInfoOfType(type, ts.IndexKind.String)?.type;

const getUnprovableKind = (type: ts.Type) => {
  if (type.flags & ts.TypeFlags.Any) return "any";
  if (type.flags & ts.TypeFlags.Unknown) return "unknown";
  if (type.flags & ts.TypeFlags.Never) return "never";
  if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return "undefined";
  if (type.flags & ts.TypeFlags.Null) return "null";
  if (type.flags & ts.TypeFlags.ESSymbolLike) return "a symbol";
  if (type.flags & ts.TypeFlags.EnumLike) return "an enum";
  if (isMapType(type)) return "a Map";
  if (type.getCallSignatures().length > 0) return "a function";
  const declaration = type.getSymbol()?.valueDeclaration;
  return declaration !== undefined && ts.isClassLike(declaration)
    ? "an instance of a class"
    : undefined;
};

const getLiteral = (checker: ts.TypeChecker, type: ts.Type, node: ts.Node) => {
  if (type.isStringLiteral()) return formatProofString(type.value, node);
  if (type.isNumberLiteral()) return Number.isInteger(type.value) ? String(type.value) : undefined;
  if (type.isLiteral() && typeof type.value === "object") {
    return `${type.value.negative ? "-" : ""}${type.value.base10Value}`;
  }
  if (type.flags & ts.TypeFlags.BooleanLiteral) {
    return checker.typeToString(type) === "true" ? "TRUE" : "FALSE";
  }
  return undefined;
};

/** The TLA+ set of the values a TypeScript type takes, with number as Int. */
export const getDomain = (checker: ts.TypeChecker, type: ts.Type, node: ts.Node): string => {
  if (type.flags & ts.TypeFlags.Boolean) return "BOOLEAN";
  const literal = getLiteral(checker, type, node);
  if (literal !== undefined) return `{${literal}}`;
  if (type.isUnion()) {
    const literals = type.types.map((member) => getLiteral(checker, member, node));
    if (literals.every((member) => member !== undefined)) return `{${literals.join(", ")}}`;
    return type.types.map((member) => getDomain(checker, member, node)).join(" \\cup ");
  }
  if (type.flags & (ts.TypeFlags.Number | ts.TypeFlags.BigInt)) return "Int";
  if (type.flags & ts.TypeFlags.String) return "STRING";
  const typeArguments = isTypeReference(type) ? checker.getTypeArguments(type) : [];
  if (checker.isTupleType(type)) {
    return typeArguments.length === 0
      ? "{<<>>}"
      : typeArguments.map((element) => getDomain(checker, element, node)).join(" \\X ");
  }
  if (checker.isArrayType(type)) return `Seq(${getDomain(checker, typeArguments[0], node)})`;
  if (isSetType(type)) return `SUBSET ${getDomain(checker, typeArguments[0], node)}`;
  const kind = getUnprovableKind(type) ?? checker.typeToString(type);
  if (getUnprovableKind(type) !== undefined || (type.flags & ts.TypeFlags.Object) === 0) {
    throw new TlaTypeScriptError(`tla-ts can't prove a value of type ${kind}`, node);
  }
  const indexValue = getIndexValueType(checker, type);
  if (indexValue !== undefined) return `[STRING -> ${getDomain(checker, indexValue, node)}]`;
  const properties = type.getProperties();
  if (properties.length === 0) {
    throw new TlaTypeScriptError(
      `tla-ts can't prove a value of type ${kind}, which has no fields`,
      node,
    );
  }
  const fields = properties.map((property) => {
    if (property.flags & ts.SymbolFlags.Optional) {
      throw new TlaTypeScriptError(
        `tla-ts can't prove an optional field: give ${property.name} a value in every ${kind}`,
        node,
      );
    }
    return `${property.name}: ${getDomain(checker, checker.getTypeOfSymbol(property), node)}`;
  });
  return `[${fields.join(", ")}]`;
};
