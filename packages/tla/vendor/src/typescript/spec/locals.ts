import ts from "@typescript/typescript6";

const SK = ts.SyntaxKind;
const NF = ts.NodeFlags;
const forEachChild = ts.forEachChild;

const SK_IDENTIFIER = SK.Identifier;
const SK_LAST_TOKEN = SK.LastToken;
const SK_PROPERTY_ACCESS = SK.PropertyAccessExpression;
const SK_BINARY = SK.BinaryExpression;
const SK_CALL = SK.CallExpression;
const SK_NEW = SK.NewExpression;
const SK_EXPRESSION_STMT = SK.ExpressionStatement;
const SK_RETURN = SK.ReturnStatement;
const SK_IF = SK.IfStatement;
const SK_PAREN = SK.ParenthesizedExpression;
const SK_PREFIX_UNARY = SK.PrefixUnaryExpression;
const SK_POSTFIX_UNARY = SK.PostfixUnaryExpression;
const SK_CONDITIONAL = SK.ConditionalExpression;
const SK_ELEMENT_ACCESS = SK.ElementAccessExpression;
const SK_VAR_STMT = SK.VariableStatement;
const SK_VAR_DECL_LIST = SK.VariableDeclarationList;
const SK_VAR_DECL = SK.VariableDeclaration;
const SK_OBJECT_LIT = SK.ObjectLiteralExpression;
const SK_PROP_ASSIGN = SK.PropertyAssignment;
const SK_ARRAY_LIT = SK.ArrayLiteralExpression;
const SK_BLOCK = SK.Block;
const SK_MODULE_BLOCK = SK.ModuleBlock;
const SK_CASE_BLOCK = SK.CaseBlock;
const SK_FOR = SK.ForStatement;
const SK_FOR_IN = SK.ForInStatement;
const SK_FOR_OF = SK.ForOfStatement;
const SK_CATCH = SK.CatchClause;
const SK_FUNC_DECL = SK.FunctionDeclaration;
const SK_FUNC_EXPR = SK.FunctionExpression;
const SK_ARROW = SK.ArrowFunction;
const SK_METHOD = SK.MethodDeclaration;
const SK_GET_ACCESSOR = SK.GetAccessor;
const SK_SET_ACCESSOR = SK.SetAccessor;
const SK_CONSTRUCTOR = SK.Constructor;
const SK_CLASS_DECL = SK.ClassDeclaration;
const SK_CLASS_EXPR = SK.ClassExpression;
const SK_WITH = SK.WithStatement;
const SK_OBJECT_BINDING = SK.ObjectBindingPattern;
const SK_ARRAY_BINDING = SK.ArrayBindingPattern;
const SK_ENUM_DECL = SK.EnumDeclaration;
const SK_MODULE_DECL = SK.ModuleDeclaration;
const SK_DELETE = SK.DeleteExpression;
const SK_EQUALS = SK.EqualsToken;
const SK_COMPUTED_PROP = SK.ComputedPropertyName;
const SK_STATIC_BLOCK = SK.ClassStaticBlockDeclaration;
const SK_PROP_DECL = SK.PropertyDeclaration;
const NF_BLOCK_SCOPED = NF.BlockScoped;
const NF_USING = NF.Using;
const NF_AWAIT_USING = NF.AwaitUsing;
const NF_CONST = NF.Const;

// 0: always reference, 1: decl-or-ref (name !== node in isReference; always slot in visit),
// 2: non-decl named (name !== node), 3: labeled (label !== node), 4: never reference (MetaProperty)
const REF_PARENT_KIND = new Uint8Array(SK.Count);
REF_PARENT_KIND[SK_VAR_DECL] = 1;
REF_PARENT_KIND[SK.Parameter] = 1;
REF_PARENT_KIND[SK_FUNC_DECL] = 1;
REF_PARENT_KIND[SK_CLASS_DECL] = 1;
REF_PARENT_KIND[SK_PROPERTY_ACCESS] = 2;
REF_PARENT_KIND[SK_PROP_ASSIGN] = 2;
REF_PARENT_KIND[SK.BindingElement] = 2;
REF_PARENT_KIND[SK.LabeledStatement] = 3;
REF_PARENT_KIND[SK.BreakStatement] = 3;
REF_PARENT_KIND[SK.ContinueStatement] = 3;
REF_PARENT_KIND[SK.MetaProperty] = 4;

const IS_NESTED_KIND = new Uint8Array(SK.Count);
IS_NESTED_KIND[SK_FUNC_DECL] = 1;
IS_NESTED_KIND[SK_FUNC_EXPR] = 1;
IS_NESTED_KIND[SK_ARROW] = 1;
IS_NESTED_KIND[SK_METHOD] = 1;
IS_NESTED_KIND[SK_GET_ACCESSOR] = 1;
IS_NESTED_KIND[SK_SET_ACCESSOR] = 1;
IS_NESTED_KIND[SK_CONSTRUCTOR] = 1;
IS_NESTED_KIND[SK_CLASS_DECL] = 1;
IS_NESTED_KIND[SK_CLASS_EXPR] = 1;

export interface Locals {
  slots: ReadonlyMap<ts.Node, number>;
  constant: readonly boolean[];
  top: ReadonlyMap<string, number>;
}

export interface FunctionLocalsInfo {
  hasBarrier: boolean;
  hasArguments: boolean;
  directNested: ts.Node[];
}

export interface FileLocalsAnalysis {
  refNames: readonly string[];
  captured: ReadonlyMap<ts.Node, readonly number[]>;
  bodies: ReadonlyMap<ts.Node, FunctionLocalsInfo>;
}

export const isLocalsTypeNode = (node: ts.Node) =>
  ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node);

export const isLocalsBarrierNode = (node: ts.Node): boolean => {
  const kind = node.kind;
  if (
    kind === SK_WITH ||
    kind === SK_OBJECT_BINDING ||
    kind === SK_ARRAY_BINDING ||
    kind === SK_ENUM_DECL ||
    kind === SK_MODULE_DECL
  ) {
    return true;
  }
  if (kind === SK_DELETE) {
    return (node as ts.DeleteExpression).expression.kind === SK_IDENTIFIER;
  }
  if (kind === SK_BINARY) {
    const binary = node as ts.BinaryExpression;
    if (binary.operatorToken.kind !== SK_EQUALS) return false;
    const leftKind = binary.left.kind;
    return leftKind === SK_OBJECT_LIT || leftKind === SK_ARRAY_LIT;
  }
  if (kind === SK_FOR_IN || kind === SK_FOR_OF) {
    const initializer = (node as ts.ForInOrOfStatement).initializer;
    const initKind = initializer.kind;
    return (
      initKind === SK_OBJECT_LIT ||
      initKind === SK_ARRAY_LIT ||
      (initKind === SK_VAR_DECL_LIST &&
        (initializer as ts.VariableDeclarationList).declarations.length === 0)
    );
  }
  if (kind === SK_VAR_DECL_LIST) {
    const blockScoped = node.flags & NF_BLOCK_SCOPED;
    return blockScoped === NF_USING || blockScoped === NF_AWAIT_USING;
  }
  return false;
};

export const isReference = (node: ts.Identifier) => {
  const parent = node.parent;
  const mode = REF_PARENT_KIND[parent.kind];
  if (mode === 0) return true;
  if (mode <= 2) return (parent as ts.NamedDeclaration).name !== node;
  if (mode === 3)
    return (parent as ts.LabeledStatement | ts.BreakOrContinueStatement).label !== node;
  return false;
};

const getComputedName = (node: ts.ClassElement | ts.SignatureDeclaration) =>
  node.name !== undefined && node.name.kind === SK_COMPUTED_PROP ? [node.name] : [];

export const getOuterParts = (node: ts.Node): readonly ts.Node[] | undefined => {
  const kind = node.kind;
  if (kind === SK_CLASS_DECL || kind === SK_CLASS_EXPR) {
    const cls = node as ts.ClassLikeDeclaration;
    return [...(cls.heritageClauses ?? []), ...cls.members.flatMap(getComputedName)];
  }
  if (kind === SK_STATIC_BLOCK) return [];
  return (IS_NESTED_KIND[kind] === 1 && kind !== SK_ARROW) || kind === SK_PROP_DECL
    ? getComputedName(node as ts.ClassElement | ts.SignatureDeclaration)
    : undefined;
};

const collectCaptured = (root: ts.Node, names: Set<string>): void => {
  const visit = (node: ts.Node): void => {
    const kind = node.kind;
    if (kind === SK_IDENTIFIER) {
      if (isReference(node as ts.Identifier)) names.add((node as ts.Identifier).text);
      return;
    }
    if (kind <= SK_LAST_TOKEN || isLocalsTypeNode(node)) return;
    forEachChild(node, visit);
  };
  visit(root);
};

const scanReachingAndNested = (
  root: ts.Node,
  isArgumentsBound: boolean,
  nestedNodes: ts.Node[],
): boolean => {
  const visit = (node: ts.Node): boolean | undefined => {
    const kind = node.kind;
    if (kind <= SK_LAST_TOKEN) {
      if (
        !isArgumentsBound &&
        kind === SK_IDENTIFIER &&
        (node as ts.Identifier).text === "arguments" &&
        isReference(node as ts.Identifier)
      ) {
        return true;
      }
      return undefined;
    }
    if (IS_NESTED_KIND[kind] === 1) {
      nestedNodes.push(node);
      return undefined;
    }
    if (isLocalsTypeNode(node)) return undefined;
    if (isLocalsBarrierNode(node)) return true;
    return forEachChild(node, visit);
  };
  return visit(root) === true;
};

interface Declared {
  names: string[];
  isConst: boolean;
}

export const getLocals = (
  node: ts.Node,
  parameters: readonly ts.ParameterDeclaration[],
  body: ts.ConciseBody,
  top: Declared[],
  getBlockDeclarations: (statements: readonly ts.Statement[]) => Declared[],
  kept: ReadonlySet<string> = new Set(),
  precomputed?: FileLocalsAnalysis,
): Locals | undefined => {
  let isArgumentsBound = ts.isArrowFunction(node);
  if (!isArgumentsBound) {
    for (let index = 0; index < top.length; index++) {
      if (top[index].names.includes("arguments")) {
        isArgumentsBound = true;
        break;
      }
    }
  }
  const nestedNodes: ts.Node[] = [];
  let hasComplexParameter = false;
  for (let index = 0; index < parameters.length; index++) {
    const parameter = parameters[index];
    if (ts.isIdentifier(parameter.name) && parameter.initializer === undefined) continue;
    hasComplexParameter = true;
    if (scanReachingAndNested(parameter, isArgumentsBound, nestedNodes)) return undefined;
  }
  const bodyInfo = precomputed?.bodies.get(node);
  const captured = new Set<string>(kept);
  if (bodyInfo !== undefined) {
    if (bodyInfo.hasBarrier || (!isArgumentsBound && bodyInfo.hasArguments)) return undefined;
    const directNested = bodyInfo.directNested;
    const refNames = precomputed?.refNames;
    const precomputedCaptured = precomputed?.captured;
    for (let index = 0; index < directNested.length; index++) {
      const ids = precomputedCaptured?.get(directNested[index]);
      if (ids !== undefined && refNames !== undefined) {
        for (let refIndex = 0; refIndex < ids.length; refIndex++) {
          captured.add(refNames[ids[refIndex]]);
        }
      } else {
        collectCaptured(directNested[index], captured);
      }
    }
    for (let index = 0; index < nestedNodes.length; index++) {
      const ids = precomputedCaptured?.get(nestedNodes[index]);
      if (ids !== undefined && refNames !== undefined) {
        for (let refIndex = 0; refIndex < ids.length; refIndex++) {
          captured.add(refNames[ids[refIndex]]);
        }
      } else {
        collectCaptured(nestedNodes[index], captured);
      }
    }
  } else {
    if (scanReachingAndNested(body, isArgumentsBound, nestedNodes)) return undefined;
    for (let index = 0; index < nestedNodes.length; index++) {
      collectCaptured(nestedNodes[index], captured);
    }
  }
  if (hasComplexParameter) {
    for (let index = 0; index < parameters.length; index++) {
      const parameter = parameters[index];
      if (ts.isIdentifier(parameter.name) && parameter.initializer === undefined) continue;
      collectCaptured(parameter, captured);
    }
  }
  const slots = new Map<ts.Node, number>();
  const constant: boolean[] = [];
  const slotByName = new Map<string, number>();
  const savedNames: string[] = [];
  const savedSlots: number[] = [];
  const pushScope = (declared: Declared[]) => {
    const mark = savedNames.length;
    for (let index = 0; index < declared.length; index++) {
      const declaration = declared[index];
      const names = declaration.names;
      const isConst = declaration.isConst;
      for (let nameIndex = 0; nameIndex < names.length; nameIndex++) {
        const name = names[nameIndex];
        const previous = slotByName.get(name);
        savedNames.push(name);
        savedSlots.push(previous === undefined ? -1 : previous);
        if (captured.has(name)) {
          slotByName.set(name, 0);
        } else {
          constant.push(isConst);
          slotByName.set(name, constant.length);
        }
      }
    }
    return mark;
  };
  const popScope = (mark: number) => {
    for (let index = savedNames.length - 1; index >= mark; index--) {
      const previous = savedSlots[index];
      if (previous === -1) slotByName.delete(savedNames[index]);
      else slotByName.set(savedNames[index], previous);
    }
    savedNames.length = mark;
    savedSlots.length = mark;
  };
  const topScope = new Map<string, number>();
  for (let index = 0; index < top.length; index++) {
    const declaration = top[index];
    const names = declaration.names;
    const isConst = declaration.isConst;
    for (let nameIndex = 0; nameIndex < names.length; nameIndex++) {
      const name = names[nameIndex];
      let slot = 0;
      if (!captured.has(name)) {
        constant.push(isConst);
        slot = constant.length;
      }
      topScope.set(name, slot);
      slotByName.set(name, slot);
    }
  }
  const isJsFile = /\.[cm]?js$/.test(node.getSourceFile().fileName);
  const visit = (child: ts.Node): void => {
    const kind = child.kind;
    if (kind === SK_IDENTIFIER) {
      if (slotByName.size === 0) return;
      const idNode = child as ts.Identifier;
      const slot = slotByName.get(idNode.text);
      if (slot !== undefined && slot !== 0) {
        const parent = idNode.parent;
        const mode = REF_PARENT_KIND[parent.kind];
        if (
          mode <= 1 ||
          (mode === 2
            ? (parent as ts.NamedDeclaration).name !== idNode
            : mode === 3 &&
              (parent as ts.LabeledStatement | ts.BreakOrContinueStatement).label !== idNode)
        ) {
          slots.set(idNode, slot);
        }
      }
      return;
    }
    if (kind <= SK_LAST_TOKEN || (!isJsFile && isLocalsTypeNode(child))) return;
    switch (kind) {
      case SK_PROPERTY_ACCESS:
        visit((child as ts.PropertyAccessExpression).expression);
        return;
      case SK_BINARY: {
        const binary = child as ts.BinaryExpression;
        visit(binary.left);
        visit(binary.right);
        return;
      }
      case SK_CALL: {
        const call = child as ts.CallExpression;
        visit(call.expression);
        const args = call.arguments;
        for (let index = 0; index < args.length; index++) visit(args[index]);
        return;
      }
      case SK_EXPRESSION_STMT:
        visit((child as ts.ExpressionStatement).expression);
        return;
      case SK_RETURN: {
        const expr = (child as ts.ReturnStatement).expression;
        if (expr !== undefined) visit(expr);
        return;
      }
      case SK_IF: {
        const ifStmt = child as ts.IfStatement;
        visit(ifStmt.expression);
        visit(ifStmt.thenStatement);
        if (ifStmt.elseStatement !== undefined) visit(ifStmt.elseStatement);
        return;
      }
      case SK_PAREN:
        visit((child as ts.ParenthesizedExpression).expression);
        return;
      case SK_PREFIX_UNARY:
      case SK_POSTFIX_UNARY:
        visit((child as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression).operand);
        return;
      case SK_CONDITIONAL: {
        const cond = child as ts.ConditionalExpression;
        visit(cond.condition);
        visit(cond.whenTrue);
        visit(cond.whenFalse);
        return;
      }
      case SK_ELEMENT_ACCESS: {
        const elem = child as ts.ElementAccessExpression;
        visit(elem.expression);
        visit(elem.argumentExpression);
        return;
      }
      case SK_VAR_STMT: {
        const decls = (child as ts.VariableStatement).declarationList.declarations;
        for (let index = 0; index < decls.length; index++) visit(decls[index]);
        return;
      }
      case SK_VAR_DECL: {
        const decl = child as ts.VariableDeclaration;
        visit(decl.name);
        if (decl.initializer !== undefined) visit(decl.initializer);
        return;
      }
      case SK_OBJECT_LIT: {
        const props = (child as ts.ObjectLiteralExpression).properties;
        for (let index = 0; index < props.length; index++) visit(props[index]);
        return;
      }
      case SK_PROP_ASSIGN: {
        const prop = child as ts.PropertyAssignment;
        if (prop.name.kind > SK_LAST_TOKEN) visit(prop.name);
        visit(prop.initializer);
        return;
      }
      case SK_ARRAY_LIT: {
        const elems = (child as ts.ArrayLiteralExpression).elements;
        for (let index = 0; index < elems.length; index++) visit(elems[index]);
        return;
      }
      case SK_NEW: {
        const expr = child as ts.NewExpression;
        visit(expr.expression);
        const args = expr.arguments;
        if (args !== undefined) {
          for (let index = 0; index < args.length; index++) visit(args[index]);
        }
        return;
      }
      case SK_FUNC_DECL:
      case SK_FUNC_EXPR:
      case SK_ARROW:
      case SK_METHOD:
      case SK_GET_ACCESSOR:
      case SK_SET_ACCESSOR:
      case SK_CONSTRUCTOR:
      case SK_CLASS_DECL:
      case SK_CLASS_EXPR: {
        if (
          kind === SK_FUNC_DECL &&
          child.parent.kind === SK_IF &&
          (child as ts.FunctionDeclaration).name
        ) {
          const decl = child as ts.FunctionDeclaration;
          const declared = getBlockDeclarations([decl]);
          const mark = pushScope(declared);
          visit(decl.name!);
          popScope(mark);
          return;
        }
        if (
          (kind === SK_FUNC_DECL || kind === SK_CLASS_DECL) &&
          (child as ts.FunctionDeclaration | ts.ClassDeclaration).name
        ) {
          visit((child as ts.FunctionDeclaration | ts.ClassDeclaration).name!);
        }
        return;
      }
      case SK_BLOCK:
      case SK_MODULE_BLOCK: {
        const stmts = (child as ts.Block | ts.ModuleBlock).statements;
        const declared = getBlockDeclarations(stmts);
        if (declared.length === 0) {
          for (let index = 0; index < stmts.length; index++) visit(stmts[index]);
        } else {
          const mark = pushScope(declared);
          for (let index = 0; index < stmts.length; index++) visit(stmts[index]);
          popScope(mark);
        }
        return;
      }
      case SK_CASE_BLOCK: {
        const caseBlock = child as ts.CaseBlock;
        const clauses = caseBlock.clauses;
        const statements: ts.Statement[] = [];
        for (let index = 0; index < clauses.length; index++) {
          const clauseStatements = clauses[index].statements;
          for (let stmtIndex = 0; stmtIndex < clauseStatements.length; stmtIndex++) {
            statements.push(clauseStatements[stmtIndex]);
          }
        }
        const declared = getBlockDeclarations(statements);
        if (declared.length === 0) {
          forEachChild(caseBlock, visit);
        } else {
          const mark = pushScope(declared);
          forEachChild(caseBlock, visit);
          popScope(mark);
        }
        return;
      }
      case SK_FOR:
      case SK_FOR_IN:
      case SK_FOR_OF: {
        const loop = child as ts.ForStatement | ts.ForInStatement | ts.ForOfStatement;
        const initializer = loop.initializer;
        if (initializer !== undefined && initializer.kind === SK_VAR_DECL_LIST) {
          const init = initializer as ts.VariableDeclarationList;
          if ((init.flags & NF_BLOCK_SCOPED) !== 0) {
            const names: string[] = [];
            const declarations = init.declarations;
            for (let index = 0; index < declarations.length; index++) {
              const declName = declarations[index].name;
              if (declName.kind === SK_IDENTIFIER) names.push((declName as ts.Identifier).text);
            }
            if (names.length === 0) {
              forEachChild(child, visit);
            } else {
              const isConst = (init.flags & NF_BLOCK_SCOPED) === NF_CONST;
              const mark = pushScope([{ names, isConst }]);
              forEachChild(child, visit);
              popScope(mark);
            }
            return;
          }
        }
        forEachChild(child, visit);
        return;
      }
      case SK_CATCH: {
        const catchVar = (child as ts.CatchClause).variableDeclaration;
        if (catchVar !== undefined) {
          const catchName = catchVar.name;
          if (catchName.kind === SK_IDENTIFIER) {
            const mark = pushScope([
              { names: [(catchName as ts.Identifier).text], isConst: false },
            ]);
            forEachChild(child, visit);
            popScope(mark);
          } else {
            forEachChild(child, visit);
          }
          return;
        }
        forEachChild(child, visit);
        return;
      }
      default:
        forEachChild(child, visit);
    }
  };
  for (let index = 0; index < parameters.length; index++) visit(parameters[index]);
  if (body.kind === SK_BLOCK) {
    const statements = (body as ts.Block).statements;
    for (let index = 0; index < statements.length; index++) visit(statements[index]);
  } else {
    visit(body);
  }
  return { slots, constant, top: topScope };
};
