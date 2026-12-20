import ts from "@typescript/typescript6";
import { getBoundNames, hasModifier } from "../context";

type Indirect =
  | { kind: "named"; file: ts.SourceFile | undefined; name: string }
  | { kind: "namespace"; file: ts.SourceFile | undefined };

interface ExportEntries {
  locals: Map<string, string>;
  indirects: Map<string, Indirect>;
  stars: (ts.SourceFile | undefined)[];
}

type ExportResolution =
  | { kind: "binding"; file: ts.SourceFile; name: string; local: string }
  | { kind: "namespace"; file: ts.SourceFile }
  | { kind: "ambiguous" }
  | { kind: "unknown" };

// https://tc39.es/ecma262/#sec-resolveexport
export const createModuleExports = (checker: ts.TypeChecker) => {
  const getModule = (specifier: ts.Expression) => {
    const declaration = checker.getSymbolAtLocation(specifier)?.valueDeclaration;
    return declaration !== undefined && ts.isSourceFile(declaration) ? declaration : undefined;
  };
  const getImported = (symbol: ts.Symbol | undefined): Indirect | undefined => {
    const declaration = symbol?.declarations?.[0];
    if (declaration === undefined) return undefined;
    if (ts.isImportSpecifier(declaration) && !declaration.isTypeOnly) {
      return {
        kind: "named",
        file: getModule(declaration.parent.parent.parent.moduleSpecifier),
        name: (declaration.propertyName ?? declaration.name).text,
      };
    }
    if (ts.isNamespaceImport(declaration)) {
      return { kind: "namespace", file: getModule(declaration.parent.parent.moduleSpecifier) };
    }
    return ts.isImportClause(declaration) && !declaration.isTypeOnly
      ? { kind: "named", file: getModule(declaration.parent.moduleSpecifier), name: "default" }
      : undefined;
  };
  const getEntries = (file: ts.SourceFile): ExportEntries => {
    const entries: ExportEntries = { locals: new Map(), indirects: new Map(), stars: [] };
    for (const statement of file.statements) {
      if (ts.isExportDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        const clause = statement.exportClause;
        const specifier = statement.moduleSpecifier;
        const target = specifier === undefined ? undefined : getModule(specifier);
        if (clause === undefined) entries.stars.push(target);
        else if (ts.isNamespaceExport(clause)) {
          entries.indirects.set(clause.name.text, { kind: "namespace", file: target });
        } else {
          for (const element of clause.elements) {
            if (element.isTypeOnly) continue;
            const local = (element.propertyName ?? element.name).text;
            if (specifier !== undefined) {
              entries.indirects.set(element.name.text, {
                kind: "named",
                file: target,
                name: local,
              });
              continue;
            }
            const symbol = checker.getExportSpecifierLocalTargetSymbol(element);
            const imported = getImported(symbol);
            if (imported !== undefined) entries.indirects.set(element.name.text, imported);
            else if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Value) !== 0) {
              entries.locals.set(element.name.text, local);
            }
          }
        }
        continue;
      }
      if (ts.isExportAssignment(statement)) {
        if (statement.isExportEquals !== true) entries.locals.set("default", "default");
        continue;
      }
      if (
        !hasModifier(statement, ts.SyntaxKind.ExportKeyword) ||
        (!file.isDeclarationFile && hasModifier(statement, ts.SyntaxKind.DeclareKeyword))
      ) {
        continue;
      }
      const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
      if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
        const local = statement.name?.text ?? "default";
        entries.locals.set(isDefault ? "default" : local, local);
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          for (const name of getBoundNames(declaration.name)) {
            entries.locals.set(name.text, name.text);
          }
        }
      } else if (
        ts.isEnumDeclaration(statement) &&
        !hasModifier(statement, ts.SyntaxKind.ConstKeyword)
      ) {
        entries.locals.set(statement.name.text, statement.name.text);
      }
    }
    return entries;
  };
  const getExportedNames = (file: ts.SourceFile, visited = new Set<ts.SourceFile>()): string[] => {
    if (visited.has(file)) return [];
    visited.add(file);
    const entries = getEntries(file);
    const names = [...entries.locals.keys(), ...entries.indirects.keys()];
    for (const star of entries.stars) {
      if (star === undefined) continue;
      for (const name of getExportedNames(star, visited)) {
        if (name !== "default" && !names.includes(name)) names.push(name);
      }
    }
    return names;
  };
  const isSame = (left: ExportResolution, right: ExportResolution) =>
    left.kind === "binding" && right.kind === "binding"
      ? left.file === right.file && left.local === right.local
      : left.kind === "namespace" && right.kind === "namespace" && left.file === right.file;
  const resolveExport = (
    file: ts.SourceFile,
    name: string,
    visited: readonly string[] = [],
  ): ExportResolution | undefined => {
    const key = `${file.fileName}\0${name}`;
    if (visited.includes(key)) return undefined;
    const reached = [...visited, key];
    const entries = getEntries(file);
    const local = entries.locals.get(name);
    if (local !== undefined) return { kind: "binding", file, name, local };
    const indirect = entries.indirects.get(name);
    if (indirect !== undefined) {
      if (indirect.file === undefined) return { kind: "unknown" };
      return indirect.kind === "namespace"
        ? { kind: "namespace", file: indirect.file }
        : resolveExport(indirect.file, indirect.name, reached);
    }
    if (name === "default") return undefined;
    let found: ExportResolution | undefined;
    for (const star of entries.stars) {
      const resolution =
        star === undefined ? { kind: "unknown" as const } : resolveExport(star, name, reached);
      if (resolution === undefined) continue;
      if (resolution.kind === "ambiguous" || resolution.kind === "unknown") return resolution;
      if (found === undefined) found = resolution;
      else if (!isSame(found, resolution)) return { kind: "ambiguous" };
    }
    return found;
  };
  return { getExportedNames, resolveExport };
};
