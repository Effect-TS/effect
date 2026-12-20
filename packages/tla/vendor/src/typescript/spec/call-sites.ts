import ts from "@typescript/typescript6";
import { findPackageDirectory, readPackage } from "../common-js";
import { skipCasts } from "../context";
import { createCallerProgram, type Library } from "../program";
import type { ProgramSystem } from "../system";

interface PrimitiveLiteral {
  kind: "primitive";
  value: string | number | boolean | null | undefined;
}

interface ArrayLiteral {
  kind: "array";
  elements: LiteralValue[];
}

interface ObjectLiteral {
  kind: "object";
  entries: [string, LiteralValue][];
}

export type LiteralValue = PrimitiveLiteral | ArrayLiteral | ObjectLiteral;

export interface CallSite {
  origin: string;
  args: LiteralValue[];
}

interface CheckedProgram {
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
}

interface CallerProgram {
  checker: ts.TypeChecker;
  files: CallerFile[];
  root: string | undefined;
}

interface CallerFile {
  file: ts.SourceFile;
  calls: ts.CallExpression[];
  imported: Set<string>;
}

const CODE_EXTENSIONS = [".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx"];

const getCalleeName = (call: ts.CallExpression) => {
  const callee = skipCasts(call.expression);
  return ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : undefined;
};

const isModuleValue = (node: ts.Expression): boolean => {
  const inner = skipCasts(node);
  return ts.isAwaitExpression(inner) || ts.isPropertyAccessExpression(inner)
    ? isModuleValue(inner.expression)
    : ts.isCallExpression(inner) &&
        (inner.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(inner.expression) && inner.expression.text === "require"));
};

const getCallerFile = (file: ts.SourceFile): CallerFile => {
  const calls: ts.CallExpression[] = [];
  const imported = new Set<string>();
  const bind = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) imported.add(name.text);
    else if (ts.isObjectBindingPattern(name))
      for (const element of name.elements)
        if (ts.isIdentifier(element.name)) imported.add(element.name.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isImportClause(node) && node.name !== undefined) imported.add(node.name.text);
    if (
      ts.isNamespaceImport(node) ||
      ts.isImportSpecifier(node) ||
      ts.isImportEqualsDeclaration(node)
    )
      imported.add(node.name.text);
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isModuleValue(node.initializer)
    )
      bind(node.name);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { file, calls, imported };
};

const isCalling = (file: ts.SourceFile, names: ReadonlySet<string>, isDefaultExported: boolean) => {
  const callees = new Set(names);
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isImportClause(node) && node.name !== undefined && isDefaultExported)
      callees.add(node.name.text);
    if (ts.isImportEqualsDeclaration(node)) callees.add(node.name.text);
    if (ts.isImportSpecifier(node) && names.has((node.propertyName ?? node.name).text))
      callees.add(node.name.text);
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isModuleValue(node.initializer)
    ) {
      if (ts.isIdentifier(node.name)) callees.add(node.name.text);
      else if (ts.isObjectBindingPattern(node.name))
        for (const element of node.name.elements) {
          const property = element.propertyName ?? element.name;
          if (
            ts.isIdentifier(element.name) &&
            (!(ts.isIdentifier(property) || ts.isStringLiteral(property)) ||
              names.has(property.text))
          )
            callees.add(element.name.text);
        }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return calls.some((call) => {
    const name = getCalleeName(call);
    return name !== undefined && callees.has(name);
  });
};

const getLiteral = (checker: ts.TypeChecker, node: ts.Expression): LiteralValue | undefined => {
  const inner = skipCasts(node);
  if (ts.isStringLiteralLike(inner)) return { kind: "primitive", value: inner.text };
  if (ts.isNumericLiteral(inner)) return { kind: "primitive", value: Number(inner.text) };
  if (
    ts.isPrefixUnaryExpression(inner) &&
    inner.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(inner.operand)
  )
    return { kind: "primitive", value: -Number(inner.operand.text) };
  if (inner.kind === ts.SyntaxKind.TrueKeyword) return { kind: "primitive", value: true };
  if (inner.kind === ts.SyntaxKind.FalseKeyword) return { kind: "primitive", value: false };
  if (inner.kind === ts.SyntaxKind.NullKeyword) return { kind: "primitive", value: null };
  if (ts.isIdentifier(inner))
    return inner.text === "undefined" &&
      (checker.getSymbolAtLocation(inner)?.declarations ?? []).length === 0
      ? { kind: "primitive", value: undefined }
      : undefined;
  if (ts.isArrayLiteralExpression(inner)) {
    const elements: LiteralValue[] = [];
    for (const element of inner.elements) {
      const value = ts.isSpreadElement(element) ? undefined : getLiteral(checker, element);
      if (value === undefined) return undefined;
      elements.push(value);
    }
    return { kind: "array", elements };
  }
  if (!ts.isObjectLiteralExpression(inner)) return undefined;
  const entries = new Map<string, LiteralValue>();
  for (const property of inner.properties) {
    const key =
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))
        ? property.name.text
        : undefined;
    const value =
      ts.isPropertyAssignment(property) &&
      key !== undefined &&
      key !== "__proto__" &&
      !/^(?:0|[1-9]\d*)$/.test(key)
        ? getLiteral(checker, property.initializer)
        : undefined;
    if (key === undefined || value === undefined) return undefined;
    entries.set(key, value);
  }
  return { kind: "object", entries: [...entries] };
};

const getDeclaredValue = (declaration: ts.Declaration): ts.Node | undefined => {
  if (ts.isFunctionLike(declaration)) return declaration;
  if (ts.isVariableDeclaration(declaration))
    return declaration.initializer === undefined ? undefined : skipCasts(declaration.initializer);
  if (ts.isPropertyAssignment(declaration)) return skipCasts(declaration.initializer);
  if (ts.isExportAssignment(declaration)) return skipCasts(declaration.expression);
  if (ts.isBinaryExpression(declaration)) return skipCasts(declaration.right);
  return ts.isPropertyAccessExpression(declaration) &&
    ts.isBinaryExpression(declaration.parent) &&
    declaration.parent.left === declaration
    ? skipCasts(declaration.parent.right)
    : undefined;
};

export const createCallSiteFinder = (
  checked: CheckedProgram,
  source: string,
  path: string,
  names: ReadonlySet<string>,
  library: Library | undefined,
  system: ProgramSystem,
) => {
  const realPath = system.realpath(path);
  let found: CallerProgram | undefined;
  const load = (): CallerProgram => {
    const exports = checked.checker.getSymbolAtLocation(checked.sourceFile)?.exports;
    const isDefaultExported =
      exports === undefined ||
      exports.has(ts.InternalSymbolName.Default) ||
      exports.has(ts.InternalSymbolName.ExportEquals);
    const root = findPackageDirectory(system, path);
    const packageName = root === undefined ? undefined : readPackage(system, root)?.name;
    const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.[cm]?[jt]sx?$/, "");
    const callers = (
      root === undefined ? [] : system.readDirectory(root, CODE_EXTENSIONS, ["**/node_modules"])
    ).filter((caller) => {
      if (/\.d\.[^/]*$|\.test-d\.[cm]?tsx?$/.test(caller) || system.realpath(caller) === realPath)
        return false;
      const text = system.readFile(caller) ?? "";
      return (
        [...names].some((name) => text.includes(name)) &&
        (text.includes(base) || (typeof packageName === "string" && text.includes(packageName))) &&
        isCalling(
          ts.createSourceFile(caller, text, ts.ScriptTarget.Latest),
          names,
          isDefaultExported,
        )
      );
    });
    if (root === undefined || callers.length === 0)
      return { checker: checked.checker, files: [getCallerFile(checked.sourceFile)], root };
    const program = createCallerProgram(source, path, callers, library, system);
    const realRoot = system.realpath(root);
    return {
      checker: program.getTypeChecker(),
      files: program
        .getSourceFiles()
        .filter((file) => {
          const realFile = system.realpath(file.fileName);
          return (
            !file.isDeclarationFile &&
            !/\.test-d\.[cm]?tsx?$/.test(file.fileName) &&
            !(
              realFile.startsWith(`${realRoot}/`) ? realFile.slice(realRoot.length) : realFile
            ).includes("/node_modules/")
          );
        })
        .map(getCallerFile),
      root,
    };
  };
  return (target: ts.Node, targetNames: ReadonlySet<string>): CallSite[] => {
    if (target.getSourceFile() !== checked.sourceFile) return [];
    const loaded = (found ??= load());
    const checker = loaded.checker;
    const isTarget = (node: ts.Node) =>
      node.pos === target.pos &&
      node.end === target.end &&
      node.kind === target.kind &&
      system.realpath(node.getSourceFile().fileName) === realPath;
    const reachesTarget = (symbol: ts.Symbol | undefined, visited: Set<ts.Symbol>): boolean => {
      if (symbol === undefined || visited.has(symbol)) return false;
      visited.add(symbol);
      const resolved =
        symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return (resolved.declarations ?? []).some((declaration) => {
        if (ts.isShorthandPropertyAssignment(declaration))
          return reachesTarget(checker.getShorthandAssignmentValueSymbol(declaration), visited);
        const value = getDeclaredValue(declaration);
        return (
          value !== undefined &&
          (isTarget(value) ||
            (ts.isIdentifier(value) && reachesTarget(checker.getSymbolAtLocation(value), visited)))
        );
      });
    };
    const sites: CallSite[] = [];
    for (const caller of loaded.files) {
      for (const call of caller.calls) {
        const name = getCalleeName(call);
        if (name === undefined || (!targetNames.has(name) && !caller.imported.has(name))) continue;
        const callee = skipCasts(call.expression);
        if (
          !reachesTarget(
            checker.getSymbolAtLocation(
              ts.isPropertyAccessExpression(callee) ? callee.name : callee,
            ),
            new Set(),
          )
        )
          continue;
        const args: LiteralValue[] = [];
        for (const argument of call.arguments) {
          const value = ts.isSpreadElement(argument) ? undefined : getLiteral(checker, argument);
          if (value === undefined) break;
          args.push(value);
        }
        if (args.length < call.arguments.length) continue;
        const fileName = caller.file.fileName;
        sites.push({
          origin: `${loaded.root !== undefined && fileName.startsWith(`${loaded.root}/`) ? fileName.slice(loaded.root.length + 1) : fileName}:${caller.file.getLineAndCharacterOfPosition(call.getStart()).line + 1}`,
          args,
        });
      }
    }
    return sites;
  };
};
