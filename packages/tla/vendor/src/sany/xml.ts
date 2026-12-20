import { TlaInvariantError, TlaJavaException, TlaUnsupportedError } from "../errors";
import { setExitCode } from "../exit-codes";
import { getHashMapBucket, getHashMapCapacity } from "../java-hash";
import { trimJava } from "../java-string";
import type { TlcVersion } from "../tlc/version";
import type { SanySpecification } from "./generator";
import {
  CONSTANT_DECL_KIND,
  VARIABLE_DECL_KIND,
  getDeclarations,
  getOpDefs,
  formatSanyLocation,
  isAbsent,
  type AssumeNode,
  type FactNode,
  type LevelNode,
  type ModuleNode,
  type OpDeclNode,
  type OpDefNode,
  type OpApplNode,
  type SanyLocation,
  type Subst,
  type SymbolNode,
  type TheoremNode,
  type ProofPartNode,
  type InstanceNode,
  type LevelFields,
  type UseOrHideNode,
} from "./nodes";

export const XML_EXPORT_EXIT_CODE = {
  uncaughtException: 1,
  argsParsingFailure: 1,
  specParsingFailure: 2,
  unrepresentableCharacter: 7,
} as const;

interface XmlElement {
  tag: string;
  text?: string;
  cdata?: string;
  children: XmlElement[];
}

const getUnsupportedKind = (kind: number) =>
  `java.lang.IllegalArgumentException: unsupported kind: ${kind} in xml export`;

const createElement = (tag: string, children: XmlElement[] = []): XmlElement => ({
  tag,
  children,
});

const createText = (tag: string, text: string | number): XmlElement => ({
  tag,
  text: String(text),
  children: [],
});

const XML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "\r": "&#13;",
};

const escapeXml = (text: string) =>
  text.replace(/[&<>\r]|[\u{10000}-\u{10FFFF}]/gu, (character) =>
    character.length === 2 ? `&#${character.codePointAt(0)};` : XML_ENTITIES[character],
  );

const UNREPRESENTABLE_CHARACTER = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

interface UnrepresentableCharacter {
  tag: string;
  character: string;
}

const findUnrepresentable = (element: XmlElement): UnrepresentableCharacter | undefined => {
  const character = (element.cdata ?? element.text)?.match(UNREPRESENTABLE_CHARACTER)?.[0];
  if (character !== undefined) return { tag: element.tag, character };
  for (const child of element.children) {
    const found = findUnrepresentable(child);
    if (found) return found;
  }
  return undefined;
};

const printElement = (
  element: XmlElement,
  depth: number,
  indentAmount: number,
  lines: string[],
): void => {
  const indent = " ".repeat(depth * indentAmount);
  if (element.cdata) {
    const data = element.cdata.replaceAll("]]>", "]]]]><![CDATA[>");
    lines.push(`${indent}<${element.tag}><![CDATA[${data}]]></${element.tag}>`);
    return;
  }
  if (element.text) {
    lines.push(`${indent}<${element.tag}>${escapeXml(element.text)}</${element.tag}>`);
    return;
  }
  if (element.children.length === 0) {
    lines.push(`${indent}<${element.tag}/>`);
    return;
  }
  lines.push(`${indent}<${element.tag}>`);
  for (const child of element.children) printElement(child, depth + 1, indentAmount, lines);
  lines.push(`${indent}</${element.tag}>`);
};

const getLocationElement = (location: SanyLocation) =>
  createElement("location", [
    createElement("column", [
      createText("begin", location.beginColumn),
      createText("end", location.endColumn),
    ]),
    createElement("line", [
      createText("begin", location.beginLine),
      createText("end", location.endLine),
    ]),
    createText("filename", location.file),
  ]);

type ContextNode = SymbolNode | TheoremNode | AssumeNode;

const getReferenceTag = (node: ContextNode) => {
  switch (node.kind) {
    case "FormalParam":
      return "FormalParamNodeRef";
    case "OpDecl":
      return "OpDeclNodeRef";
    case "Module":
      return "ModuleNodeRef";
    case "Theorem":
      return "TheoremNodeRef";
    case "Assume":
      return "AssumeNodeRef";
    case "ThmOrAssumpDef":
      return node.isTheorem ? "TheoremDefRef" : "AssumeDefRef";
    case "OpDef":
      return node.defKind === "UserDefined"
        ? "UserDefinedOpKindRef"
        : node.defKind === "BuiltIn"
          ? "BuiltInKindRef"
          : "ModuleInstanceKindRef";
  }
};

interface JavaFrame {
  at: string;
  failedFor?: string;
}

interface JavaExpressionCall extends JavaFrame {
  nullType: string;
  nullValue: string;
}

const JAVA_CALLS = {
  main: { at: "xml.XMLExporter.main(XMLExporter.java:145)" },
  constant: { at: "semantic.ModuleNode.getSymbolElement(ModuleNode.java:1228)" },
  variable: { at: "semantic.ModuleNode.getSymbolElement(ModuleNode.java:1236)" },
  definition: { at: "semantic.ModuleNode.getSymbolElement(ModuleNode.java:1244)" },
  topLevel: { at: "semantic.ModuleNode.getSymbolElement(ModuleNode.java:1268)" },
  body: {
    at: "semantic.OpDefNode.getSymbolElement(OpDefNode.java:1392)",
    nullType: "ExprNode",
    nullValue: '"this.body"',
  },
  param: { at: "semantic.OpDefNode.getSymbolElement(OpDefNode.java:1397)" },
  builtInParam: { at: "semantic.OpDefNode.getSymbolElement(OpDefNode.java:1413)" },
  theoremDefinitionBody: {
    at: "semantic.ThmOrAssumpDefNode.getSymbolElement(ThmOrAssumpDefNode.java:663)",
    nullType: "LevelNode",
    nullValue: '"this.body"',
  },
  theoremDefinition: { at: "semantic.TheoremNode.getLevelElement(TheoremNode.java:439)" },
  theorem: {
    at: "semantic.TheoremNode.getLevelElement(TheoremNode.java:444)",
    nullType: "LevelNode",
    nullValue: 'the return value of "tla2sany.semantic.TheoremNode.getTheorem()"',
  },
  proof: { at: "semantic.TheoremNode.getLevelElement(TheoremNode.java:447)" },
  assumeDefinition: { at: "semantic.AssumeNode.getLevelElement(AssumeNode.java:249)" },
  assume: {
    at: "semantic.AssumeNode.getLevelElement(AssumeNode.java:254)",
    nullType: "ExprNode",
    nullValue: 'the return value of "tla2sany.semantic.AssumeNode.getAssume()"',
  },
  operator: { at: "semantic.OpApplNode.getLevelElement(OpApplNode.java:1315)" },
  operand: {
    at: "semantic.OpApplNode.getLevelElement(OpApplNode.java:1326)",
    nullType: "ExprOrOpArgNode",
    nullValue: '"this.operands[i]"',
  },
  unbound: { at: "semantic.OpApplNode.getLevelElement(OpApplNode.java:1337)" },
  bound: { at: "semantic.OpApplNode.getLevelElement(OpApplNode.java:1347)" },
  range: {
    at: "semantic.OpApplNode.getLevelElement(OpApplNode.java:1349)",
    nullType: "ExprNode",
    nullValue: '"this.ranges[i]"',
  },
  letBody: {
    at: "semantic.LetInNode.getLevelElement(LetInNode.java:301)",
    nullType: "ExprNode",
    nullValue: '"this.body"',
  },
  letDefinition: { at: "semantic.LetInNode.getLevelElement(LetInNode.java:303)" },
  labelBody: {
    at: "semantic.LabelNode.getLevelElement(LabelNode.java:341)",
    nullType: "LevelNode",
    nullValue: '"this.body"',
  },
  labelParam: { at: "semantic.LabelNode.getLevelElement(LabelNode.java:343)" },
  argument: { at: "semantic.OpArgNode.getLevelElement(OpArgNode.java:150)" },
  exceptObject: { at: "semantic.AtNode.getLevelElement(AtNode.java:180)" },
  exceptComponents: { at: "semantic.AtNode.getLevelElement(AtNode.java:181)" },
  substOperator: { at: "semantic.Subst.export(Subst.java:258)" },
  substExpression: {
    at: "semantic.Subst.export(Subst.java:259)",
    nullType: "ExprOrOpArgNode",
    nullValue: '"this.expr"',
  },
  instanceSubst: { at: "semantic.InstanceNode.getLevelElement(InstanceNode.java:447)" },
  instanceParam: { at: "semantic.InstanceNode.getLevelElement(InstanceNode.java:452)" },
  useFact: {
    at: "semantic.UseOrHideNode.getLevelElement(UseOrHideNode.java:175)",
    nullType: "LevelNode",
    nullValue: '"this.facts[i]"',
  },
  useDefinition: { at: "semantic.UseOrHideNode.getLevelElement(UseOrHideNode.java:176)" },
  newDeclaration: { at: "semantic.NewSymbNode.getLevelElement(NewSymbNode.java:202)" },
  newSet: { at: "semantic.NewSymbNode.getLevelElement(NewSymbNode.java:204)" },
  assumption: {
    at: "semantic.AssumeProveNode.getLevelElement(AssumeProveNode.java:404)",
    nullType: "SemanticNode",
    nullValue: '"assumes[i]"',
  },
  goal: {
    at: "semantic.AssumeProveNode.getLevelElement(AssumeProveNode.java:406)",
    nullType: "ExprNode",
    nullValue: 'the return value of "tla2sany.semantic.AssumeProveNode.getProve()"',
  },
  byFact: {
    at: "semantic.LeafProofNode.getLevelElement(LeafProofNode.java:154)",
    nullType: "LevelNode",
    nullValue: '"this.facts[i]"',
  },
  byDefinition: { at: "semantic.LeafProofNode.getLevelElement(LeafProofNode.java:155)" },
  step: {
    at: "semantic.NonLeafProofNode.getLevelElement(NonLeafProofNode.java:228)",
    nullType: "LevelNode",
    nullValue: '"this.steps[i]"',
  },
  defStep: { at: "semantic.DefStepNode.getLevelElement(DefStepNode.java:99)" },
} satisfies Record<string, JavaFrame | JavaExpressionCall>;

const SUBST_IN_CALLS = {
  SubstIn: {
    subst: { at: "semantic.SubstInNode.getLevelElement(SubstInNode.java:530)" },
    body: {
      at: "semantic.SubstInNode.getLevelElement(SubstInNode.java:533)",
      nullType: "ExprNode",
      nullValue: '"this.body"',
    },
    from: { at: "semantic.SubstInNode.getLevelElement(SubstInNode.java:536)" },
    to: { at: "semantic.SubstInNode.getLevelElement(SubstInNode.java:540)" },
  },
  APSubstIn: {
    subst: { at: "semantic.APSubstInNode.getLevelElement(APSubstInNode.java:460)" },
    body: {
      at: "semantic.APSubstInNode.getLevelElement(APSubstInNode.java:463)",
      nullType: "LevelNode",
      nullValue: '"this.body"',
    },
    from: { at: "semantic.APSubstInNode.getLevelElement(APSubstInNode.java:466)" },
    to: { at: "semantic.APSubstInNode.getLevelElement(APSubstInNode.java:470)" },
  },
};

const SEMANTIC_EXPORT = "semantic.SemanticNode.export(SemanticNode.java:379)";
const LEVEL_EXPORT = "semantic.LevelNode.getSemanticElement(LevelNode.java:333)";
const UNSUPPORTED_KIND_FRAME = { at: "semantic.OpDefNode.getSymbolElement(OpDefNode.java:1424)" };
const IN_BUILTINS = formatSanyLocation("--TLA+ BUILTINS--");

const getDefinitionFrames = (kind: ContextNode["kind"], location: string): JavaFrame[] => {
  const [exportAt, putLine, definitionAt] =
    kind === "Theorem"
      ? [
          "TheoremNode.export(TheoremNode.java:456)",
          70,
          "TheoremNode.exportDefinition(TheoremNode.java:404)",
        ]
      : kind === "Assume"
        ? [
            "AssumeNode.export(AssumeNode.java:263)",
            80,
            "AssumeNode.exportDefinition(AssumeNode.java:207)",
          ]
        : [
            kind === "ThmOrAssumpDef"
              ? "ThmOrAssumpDefNode.export(ThmOrAssumpDefNode.java:671)"
              : "SymbolNode.export(SymbolNode.java:177)",
            60,
            "SymbolNode.exportDefinition(SymbolNode.java:138)",
          ];
  return [
    { at: `semantic.${exportAt}` },
    { at: `xml.SymbolContext.put(SymbolContext.java:${putLine})` },
    { at: `semantic.${definitionAt}`, failedFor: location },
  ];
};

const splitLines = (text: string) => {
  const lines = text.split(/\r?\n/);
  while (lines.at(-1) === "") lines.pop();
  return lines;
};

const TRAILING_WHITESPACE =
  // eslint-disable-next-line no-control-regex
  /[\t-\r\x1C-\x20\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]+$/;

const unboxComment = (text: string) => {
  const start = text.indexOf("(**");
  const end = text.lastIndexOf("**)");
  if (start < 0 || end <= start) return text;
  const lines = splitLines(text);
  const beginLine = lines.findIndex((line) => line.includes("(**"));
  const endLine = lines.findLastIndex((line) => line.includes("**)"));
  if (beginLine < 0 || beginLine >= endLine) return text;
  return lines
    .slice(beginLine + 1, endLine)
    .map((line) => {
      const begin = line.indexOf("(*");
      const finish = line.indexOf("*)");
      if (begin < 0 || finish <= begin) return line;
      return line.slice(begin + 3, Math.max(begin + 3, finish)).replace(TRAILING_WHITESPACE, "");
    })
    .join("\n");
};

const unboxBackslashStarComment = (text: string) => {
  const lines = splitLines(text);
  const isCommentLine = (line: string) => trimJava(line).startsWith("\\*");
  if (lines.filter(isCommentLine).length < Math.floor(lines.length / 2)) return text;
  return lines
    .map((line) => {
      if (!isCommentLine(line)) return line;
      const start = line.indexOf("\\*") + 2;
      return line.slice(line[start] === " " ? start + 1 : start);
    })
    .join("\n");
};

export interface XmlExportOptions {
  version: TlcVersion;
  isRestricted: boolean;
  isUncommented: boolean;
  isTerse: boolean;
}

interface LocatedLevelFields extends LevelFields {
  location: SanyLocation | undefined;
}

const exportSpecification = (
  modules: ModuleNode[],
  root: ModuleNode,
  options: XmlExportOptions,
) => {
  const isTlc174 = options.version === "1.7.4";
  const keys = new Set<number>();
  const entries = new Map<number, XmlElement>();
  let isOtherBugSet = false;
  const javaStack: JavaFrame[] = [];

  const withFrames = <Result>(frames: JavaFrame[], run: () => Result) => {
    if (!isTlc174) return run();
    javaStack.push(...frames);
    const result = run();
    javaStack.length -= frames.length;
    return result;
  };

  const getJavaException = (exception: string, frames: JavaFrame[]) => {
    const trace = [...javaStack, ...frames].reverse();
    const stackTrace = [exception, ...trace.map((frame) => `\tat tla2sany.${frame.at}`)].join("\n");
    const unwound = trace
      .filter((frame) => frame.failedFor !== undefined)
      .map(
        (frame) => `failed for node.toString(): ${frame.failedFor}\n with error \n${stackTrace}\n`,
      )
      .join("");
    return setExitCode(
      new TlaJavaException(stackTrace, unwound),
      XML_EXPORT_EXIT_CODE.uncaughtException,
    );
  };

  const getNullPointerException = (call: JavaExpressionCall) =>
    getJavaException(
      `java.lang.NullPointerException: Cannot invoke "tla2sany.semantic.${call.nullType}.export(org.w3c.dom.Document, tla2sany.xml.SymbolContext)" because ${call.nullValue} is null`,
      [call],
    );

  const getReference = (node: ContextNode, call?: JavaFrame): XmlElement => {
    if (!keys.has(node.id)) {
      keys.add(node.id);
      entries.set(
        node.id,
        withFrames(
          [
            ...(call ? [call] : []),
            ...getDefinitionFrames(node.kind, formatSanyLocation(node.location)),
          ],
          () => exportDefinition(node),
        ),
      );
    }
    return createElement(getReferenceTag(node), [createText("UID", node.id)]);
  };

  const withLevel = (element: XmlElement, node: LocatedLevelFields) => {
    const level = node.levelChecked === 0 ? [] : [createText("level", node.level)];
    const head = node.location ? [getLocationElement(node.location), ...level] : level;
    return { ...element, children: [...head, ...element.children] };
  };

  const getParamsElement = (
    params: SymbolNode[],
    isLeibnizArg: boolean[] | undefined,
    call: JavaFrame,
  ) =>
    createElement(
      "params",
      params.map((param, index) =>
        createElement("leibnizparam", [
          getReference(param, call),
          ...(isLeibnizArg?.[index] ? [createElement("leibniz")] : []),
        ]),
      ),
    );

  const getPreCommentsElement = (comments: string[]) => {
    const text = comments
      .map((comment) => comment.trimEnd())
      .filter((comment) => comment.length > 0)
      .join("\n");
    const cdata = options.isUncommented ? unboxBackslashStarComment(unboxComment(text)) : text;
    return comments.length > 0 ? [{ tag: "pre-comments", cdata, children: [] }] : [];
  };

  const exportDefinition = (node: ContextNode): XmlElement => {
    switch (node.kind) {
      case "FormalParam":
        return withLevel(
          createElement("FormalParamNode", [
            createText("uniquename", node.name),
            createText("arity", node.arity),
          ]),
          node,
        );
      case "OpDecl":
        return withLevel(
          createElement("OpDeclNode", [
            createText("uniquename", node.name),
            createText("arity", node.arity),
            createText("kind", node.declKind),
          ]),
          node,
        );
      case "OpDef": {
        if (node.defKind === "NumberedProofStep") {
          throw isTlc174
            ? getJavaException(getUnsupportedKind(37), [UNSUPPORTED_KIND_FRAME])
            : setExitCode(
                new TlaUnsupportedError(getUnsupportedKind(37)),
                XML_EXPORT_EXIT_CODE.uncaughtException,
              );
        }
        if (node.defKind === "ModuleInstance") {
          return withLevel(
            createElement("ModuleInstanceKind", [
              createText("uniquename", node.name),
              ...(node.isLocal && !isTlc174 ? [createElement("local")] : []),
            ]),
            node,
          );
        }
        const params = node.params ?? [];
        if (node.defKind === "BuiltIn") {
          return withLevel(
            createElement("BuiltInKind", [
              createText("uniquename", node.name),
              createText("arity", node.arity),
              ...(node.params
                ? [getParamsElement(params, node.isLeibnizArg, JAVA_CALLS.builtInParam)]
                : []),
            ]),
            node,
          );
        }
        const body = node.body;
        const module = node.module;
        if (body === undefined && isTlc174) throw getNullPointerException(JAVA_CALLS.body);
        if (body === undefined || module === undefined) {
          throw new TlaInvariantError(`The definition of ${node.name} has no body`);
        }
        return withLevel(
          createElement("UserDefinedOpKind", [
            createText("uniquename", node.name),
            createText("arity", node.arity),
            ...(isTlc174
              ? []
              : [
                  createElement("originalOperator", [getReference(node.source ?? node)]),
                  createElement("originallyDefinedInModule", [getReference(module)]),
                ]),
            createElement("body", [exportExpression(body, JAVA_CALLS.body)]),
            ...(node.params || !isTlc174
              ? [getParamsElement(params, node.isLeibnizArg, JAVA_CALLS.param)]
              : []),
            ...(isTlc174 ? [] : getPreCommentsElement(node.preComments)),
            ...(node.inRecursive ? [createElement("recursive")] : []),
            ...(node.recursiveSection >= 0 && !isTlc174
              ? [createText("recursiveSection", node.recursiveSection)]
              : []),
            ...(node.isLocal && !isTlc174 ? [createElement("local")] : []),
          ]),
          node,
        );
      }
      case "ThmOrAssumpDef":
        return withLevel(
          createElement(node.isTheorem ? "TheoremDefNode" : "AssumeDef", [
            createText("uniquename", node.name),
            exportExpression(node.body, JAVA_CALLS.theoremDefinitionBody),
          ]),
          node,
        );
      case "Module":
        return createElement("ModuleNode", [
          getLocationElement(node.location),
          ...exportModuleChildren(node),
        ]);
      case "Theorem":
        return withLevel(
          createElement("TheoremNode", [
            ...(node.definition
              ? [
                  createElement("definition", [
                    getReference(node.definition, JAVA_CALLS.theoremDefinition),
                  ]),
                ]
              : []),
            createElement("body", [exportExpression(node.body, JAVA_CALLS.theorem)]),
            ...(node.proof ? [exportExpression(node.proof, JAVA_CALLS.proof)] : []),
            ...(node.isSuffices ? [createElement("suffices")] : []),
          ]),
          node,
        );
      case "Assume":
        return createElement("AssumeNode", [
          getLocationElement(node.location),
          ...(node.body.levelChecked === 0 ? [] : [createText("level", node.body.level)]),
          ...(node.definition
            ? [
                createElement("definition", [
                  getReference(node.definition, JAVA_CALLS.assumeDefinition),
                ]),
              ]
            : []),
          createElement("body", [exportExpression(node.body, JAVA_CALLS.assume)]),
        ]);
    }
  };

  const exportModuleChildren = (module: ModuleNode): XmlElement[] => {
    const isExported = (node: OpDeclNode | OpDefNode) =>
      !options.isRestricted || node.module === module;
    return [
      createText("uniquename", module.name),
      ...(isTlc174
        ? []
        : [
            createElement(
              "extends",
              [...new Set(module.extendees.map((extendee) => extendee.name))]
                .toSorted()
                .map((name) => createText("uniquename", name)),
            ),
          ]),
      ...getDeclarations(module, CONSTANT_DECL_KIND)
        .filter(isExported)
        .map((declaration) => getReference(declaration, JAVA_CALLS.constant)),
      ...getDeclarations(module, VARIABLE_DECL_KIND)
        .filter(isExported)
        .map((declaration) => getReference(declaration, JAVA_CALLS.variable)),
      ...getOpDefs(module)
        .filter(isExported)
        .map((definition) => getReference(definition, JAVA_CALLS.definition)),
      ...module.topLevel.map((topLevel) =>
        topLevel.kind === "Instance" || topLevel.kind === "UseOrHide"
          ? exportExpression(topLevel, JAVA_CALLS.topLevel)
          : getReference(topLevel, JAVA_CALLS.topLevel),
      ),
      ...module.definitions
        .filter((definition): definition is ModuleNode => !isTlc174 && definition.kind === "Module")
        .map((inner) => getReference(inner)),
    ];
  };

  const exportSubst = (subst: Subst, call: JavaFrame) =>
    withFrames([call], () =>
      createElement("Subst", [
        getReference(subst.op, JAVA_CALLS.substOperator),
        exportExpression(subst.expr, JAVA_CALLS.substExpression),
      ]),
    );

  const exportApplication = (node: OpApplNode) => {
    if (node.nullKind !== undefined && isTlc174) {
      throw getJavaException(getUnsupportedKind(0), [
        JAVA_CALLS.operator,
        ...getDefinitionFrames("OpDef", IN_BUILTINS),
        UNSUPPORTED_KIND_FRAME,
      ]);
    }
    const last = node.operands[node.operands.length - 1];
    if (
      node.operator.name === "$Case" &&
      node.operands.length > 1 &&
      last?.kind === "OpAppl" &&
      last.operator.name === "$Pair" &&
      last.operands[0] === undefined
    ) {
      isOtherBugSet = true;
    }
    const operator = getReference(node.operator, JAVA_CALLS.operator);
    const operands = node.operands.map((operand, index) =>
      operand === undefined || (index === 0 && isOtherBugSet && isAbsent(operand))
        ? isTlc174
          ? createText("StringNode", "$Other")
          : createElement("StringNode", [createText("StringValue", "$Other")])
        : exportExpression(operand, JAVA_CALLS.operand),
    );
    const tupleOrs = node.tupleOrs;
    const boundSymbols =
      node.unbounded === undefined && node.bounded === undefined
        ? []
        : [
            createElement("boundSymbols", [
              ...(node.unbounded ?? []).map((symbol, index) =>
                createElement("unbound", [
                  getReference(symbol, JAVA_CALLS.unbound),
                  ...(tupleOrs?.[index] ? [createElement("tuple")] : []),
                ]),
              ),
              ...(node.bounded ?? []).map((symbols, index) =>
                createElement("bound", [
                  ...symbols.map((symbol) => getReference(symbol, JAVA_CALLS.bound)),
                  ...(tupleOrs?.[index] ? [createElement("tuple")] : []),
                  exportExpression(node.ranges[index], JAVA_CALLS.range),
                ]),
              ),
            ]),
          ];
    return createElement("OpApplNode", [
      createElement("operator", [operator]),
      createElement("operands", operands),
      ...boundSymbols,
    ]);
  };

  const exportFact = (fact: FactNode, call: JavaExpressionCall) =>
    fact.kind === "Module" || fact.kind === "OpDef"
      ? getReference(fact, call)
      : exportExpression(fact, call);

  const exportExpression = (
    node: ExportedNode,
    call: JavaFrame | JavaExpressionCall,
  ): XmlElement => {
    if (!isTlc174) return exportLevelNode(node);
    if (node.kind === "OpAppl" && node.nullKind === "absent" && "nullType" in call) {
      throw getNullPointerException(call);
    }
    return withFrames(
      [
        call,
        { at: SEMANTIC_EXPORT, failedFor: formatSanyLocation(node.location) },
        { at: LEVEL_EXPORT },
      ],
      () => exportLevelNode(node),
    );
  };

  const exportLevelNode = (node: ExportedNode): XmlElement => {
    switch (node.kind) {
      case "OpAppl":
        return withLevel(exportApplication(node), node);
      case "Numeral":
        return withLevel(createElement("NumeralNode", [createText("IntValue", node.value)]), node);
      case "String":
        return withLevel(
          createElement("StringNode", [createText("StringValue", node.value)]),
          node,
        );
      case "Decimal":
        return withLevel(
          createElement("DecimalNode", [
            createText("mantissa", node.mantissa),
            createText("exponent", node.exponent),
            ...(isTlc174
              ? []
              : [
                  createText("integralPart", node.integralPart),
                  createText("fractionalPart", node.fractionalPart),
                ]),
          ]),
          node,
        );
      case "LetIn": {
        const body = exportExpression(node.body, JAVA_CALLS.letBody);
        return withLevel(
          createElement("LetInNode", [
            createElement("body", [body]),
            createElement(
              "opDefs",
              node.opDefs.map((definition) => getReference(definition, JAVA_CALLS.letDefinition)),
            ),
          ]),
          node,
        );
      }
      case "Label":
        return withLevel(
          createElement("LabelNode", [
            createText("uniquename", node.name),
            createText("arity", node.params.length),
            createElement("body", [exportExpression(node.body, JAVA_CALLS.labelBody)]),
            createElement(
              "params",
              node.params.map((param) => getReference(param, JAVA_CALLS.labelParam)),
            ),
          ]),
          node,
        );
      case "OpArg":
        return withLevel(
          createElement("OpArgNode", [
            createElement("argument", [getReference(node.op, JAVA_CALLS.argument)]),
          ]),
          node,
        );
      case "At": {
        const object = node.except.operands[0];
        const components = node.component.operands[0];
        if (object === undefined || components === undefined) {
          throw new TlaInvariantError("An @ refers to an incomplete EXCEPT");
        }
        return withLevel(
          createElement("AtNode", [
            exportExpression(object, JAVA_CALLS.exceptObject),
            exportExpression(components, JAVA_CALLS.exceptComponents),
          ]),
          node,
        );
      }
      case "SubstIn":
      case "APSubstIn": {
        const calls = SUBST_IN_CALLS[node.kind];
        const substs = node.substs.map((subst) => exportSubst(subst, calls.subst));
        const body = exportExpression(node.body, calls.body);
        return withLevel(
          createElement(node.kind === "SubstIn" ? "SubstInNode" : "APSubstInNode", [
            createElement("substs", substs),
            createElement("body", [body]),
            createElement("instFrom", [getReference(node.instantiatingModule, calls.from)]),
            createElement("instTo", [getReference(node.instantiatedModule, calls.to)]),
          ]),
          node,
        );
      }
      case "Instance": {
        const substs = node.substs.map((subst) => exportSubst(subst, JAVA_CALLS.instanceSubst));
        const params = node.params.map((param) => getReference(param, JAVA_CALLS.instanceParam));
        return createElement("InstanceNode", [
          getLocationElement(node.location),
          createText("level", 0),
          ...(node.name === undefined ? [] : [createText("uniquename", node.name)]),
          createText("module", node.module.name),
          createElement("substs", substs),
          createElement("params", params),
          ...(node.isLocal && !isTlc174 ? [createElement("local")] : []),
        ]);
      }
      case "UseOrHide":
        return withLevel(
          createElement("UseOrHideNode", [
            createElement(
              "facts",
              node.facts.map((fact) => exportFact(fact, JAVA_CALLS.useFact)),
            ),
            createElement(
              "defs",
              node.defs.map((definition) => getReference(definition, JAVA_CALLS.useDefinition)),
            ),
            ...(node.isOnly ? [createElement("only")] : []),
            ...(node.isHide ? [createElement("hide")] : []),
          ]),
          node,
        );
      case "NewSymb":
        return withLevel(
          createElement("NewSymbNode", [
            getReference(node.declaration, JAVA_CALLS.newDeclaration),
            ...(node.set && !(isTlc174 && isAbsent(node.set))
              ? [exportExpression(node.set, JAVA_CALLS.newSet)]
              : []),
          ]),
          node,
        );
      case "AssumeProve":
        return withLevel(
          createElement("AssumeProveNode", [
            createElement(
              "assumes",
              node.assumptions.map((assumption) =>
                exportExpression(assumption, JAVA_CALLS.assumption),
              ),
            ),
            createElement("prove", [exportExpression(node.goal, JAVA_CALLS.goal)]),
            ...(node.isSuffices ? [createElement("suffices")] : []),
            ...(node.isBoxed ? [createElement("boxed")] : []),
          ]),
          node,
        );
      case "LeafProof": {
        const isObvious = node.facts.length === 0 && node.defs.length === 0;
        const element = node.isOmitted
          ? createElement("omitted")
          : isObvious
            ? createElement("obvious")
            : createElement("by", [
                createElement(
                  "facts",
                  node.facts.map((fact) => exportFact(fact, JAVA_CALLS.byFact)),
                ),
                createElement(
                  "defs",
                  node.defs.map((definition) => getReference(definition, JAVA_CALLS.byDefinition)),
                ),
                ...(node.isOnly ? [createElement("only")] : []),
              ]);
        return withLevel(element, node);
      }
      case "NonLeafProof":
        return withLevel(
          createElement("steps", [
            ...(isTlc174 ? [] : [createText("proofLevel", node.proofLevel)]),
            ...node.steps.map((step) =>
              step.kind === "Theorem"
                ? getReference(step, JAVA_CALLS.step)
                : exportExpression(step, JAVA_CALLS.step),
            ),
          ]),
          node,
        );
      case "DefStep":
        return withLevel(
          createElement(
            "DefStepNode",
            node.defs.map((definition) => getReference(definition, JAVA_CALLS.defStep)),
          ),
          node,
        );
    }
  };

  const moduleReferences = (options.isRestricted ? [root] : modules).map((module) =>
    getReference(module, JAVA_CALLS.main),
  );
  const capacity = getHashMapCapacity(entries.size);
  const context = createElement(
    "context",
    [...entries]
      .sort(
        (left, right) => getHashMapBucket(left[0], capacity) - getHashMapBucket(right[0], capacity),
      )
      .map((pair) => createElement("entry", [createText("UID", pair[0]), pair[1]])),
  );
  return createElement("modules", [
    createText("RootModule", root.name),
    context,
    ...moduleReferences,
  ]);
};

type ExportedNode = LevelNode | InstanceNode | UseOrHideNode | ProofPartNode;

export const exportSanyXml = (
  specification: SanySpecification,
  options: XmlExportOptions = {
    version: "master",
    isRestricted: false,
    isUncommented: false,
    isTerse: false,
  },
) => {
  const document = exportSpecification(specification.modules, specification.root, options);
  const unrepresentable = findUnrepresentable(document);
  if (unrepresentable) {
    const codePoint = unrepresentable.character.codePointAt(0) ?? 0;
    throw setExitCode(
      new TlaUnsupportedError(
        `The spec contains the character U+${codePoint.toString(16).toUpperCase().padStart(4, "0")} in the ${unrepresentable.tag} element. XML 1.0 cannot represent that character in character data, not even as a numeric character reference, so the spec cannot be exported until the character is removed from it.`,
      ),
      XML_EXPORT_EXIT_CODE.unrepresentableCharacter,
    );
  }
  const lines = ['<?xml version="1.0" encoding="UTF-8" standalone="no"?>'];
  printElement(document, 0, options.isTerse ? 0 : 2, lines);
  return options.isTerse ? lines.join("") : `${lines.join("\n")}\n`;
};
