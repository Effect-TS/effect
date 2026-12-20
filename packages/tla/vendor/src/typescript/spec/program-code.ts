import type { Module, OperatorDefinition } from "../../ast";
import { type LetOwners, noteLetOwners } from "../../dependencies";
import { decodeGraph, type EncodedGraph } from "../../graph-codec";
import type { TreeNameIndex } from "../../lazy-body";
import type { ModuleTexts, PreparedModule } from "../../tlc/order";
import {
  layOutLazyModule,
  layOutLazyModuleFromHeader,
  layOutStoredModule,
  patchCachedStringModuleDef,
  printStoredModule,
  type ShippedLayout,
} from "./code-tree";
import {
  type CodeNode,
  type CodeRows,
  createCodeStoreFromRows,
  getCodeStore,
  installCodeStore,
} from "./code-store";
import type { LazyProgramHeader } from "./module-unit";

// A scope of its own, so that V8's closure context for getText doesn't hold compileToJsTla's files.
const getProgramCode = (
  module: Module,
  texts: ModuleTexts,
  getText: () => string,
  facts: Pick<
    PreparedModule,
    "hasLetInstances" | "checkedLiterals" | "isStoredLiteralsChecked" | "layout" | "letOwners"
  >,
) => {
  const programCode: PreparedModule = {
    name: "ProgramCode",
    get text() {
      return getText();
    },
    tokens: [],
    module,
    levels: undefined,
    texts,
    ...facts,
  };
  return {
    programCode,
    loadModule: (name: string) => (name === "ProgramCode" ? getText() : undefined),
  };
};

export const getCodeFacts = (
  parts: readonly (string | number)[],
  _trees: readonly OperatorDefinition[],
) => ({
  hasLetInstances: parts.some((part) => typeof part === "string" && /\bINSTANCE\b/.test(part)),
  isStoredLiteralsChecked: getCodeStore().isEveryNumberTlc() ? true : undefined,
});

export const layOutProgramCode = (parts: readonly (string | CodeNode)[], cacheKey?: string) => {
  const letOwners: LetOwners = new WeakMap();
  const laidOut = layOutStoredModule(
    "ProgramCode",
    parts,
    (definition) => {
      noteLetOwners(definition, letOwners);
    },
    cacheKey,
  );
  return {
    laidOut,
    ...getProgramCode(laidOut.module, laidOut.texts, laidOut.getText, {
      ...getCodeFacts(parts, laidOut.trees),
      layout: { rows: getCodeStore().getRowsView(), parts, shipped: laidOut.shipped, cacheKey },
      letOwners,
    }),
  };
};

const textDecoder = new TextDecoder();

const decodeCachedStringModule = (bytes: Uint8Array | undefined): Module | undefined => {
  if (bytes === undefined || bytes.byteLength < 4) return undefined;
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerLen = view.getInt32(0, true);
    if (headerLen < 0 || 4 + headerLen > bytes.byteLength) return undefined;
    const headerJson =
      typeof Buffer !== "undefined"
        ? Buffer.from(bytes.buffer, bytes.byteOffset + 4, headerLen).toString("utf8")
        : textDecoder.decode(bytes.subarray(4, 4 + headerLen));
    const encoded = JSON.parse(headerJson) as EncodedGraph;
    encoded.streamBytes = bytes.subarray(4 + headerLen);
    encoded.isBinaryStream = true;
    return decodeGraph(encoded) as Module;
  } catch {
    return undefined;
  }
};

export const layOutDeferredProgramCode = (
  lazyHeader: LazyProgramHeader,
  texts: ModuleTexts,
  cacheKey?: string,
  stringModuleBytes?: Uint8Array,
  treeNameIndex?: TreeNameIndex,
  hostProcessPatch?: readonly [oldPart: string, newPart: string],
) => {
  let cachedStringModule = decodeCachedStringModule(stringModuleBytes);
  if (cachedStringModule === undefined) {
    const body = lazyHeader.loadBody();
    return layOutLazyProgramCode(
      body.rows,
      body.parts,
      body.shipped,
      texts,
      cacheKey,
      stringModuleBytes,
      treeNameIndex,
      hostProcessPatch,
    );
  }
  if (hostProcessPatch !== undefined) {
    cachedStringModule = patchCachedStringModuleDef(
      cachedStringModule,
      "ProgramHostProcess",
      hostProcessPatch[0],
      hostProcessPatch[1],
    );
    if (cachedStringModule === undefined) {
      const body = lazyHeader.loadBody();
      return layOutLazyProgramCode(
        body.rows,
        body.parts,
        body.shipped,
        texts,
        cacheKey,
        stringModuleBytes,
        treeNameIndex,
        hostProcessPatch,
      );
    }
  }
  const letOwners: LetOwners = new WeakMap();
  const laidOut = layOutLazyModuleFromHeader(
    "ProgramCode",
    lazyHeader,
    cachedStringModule,
    (definition) => {
      noteLetOwners(definition, letOwners);
    },
    cacheKey,
    treeNameIndex,
  );
  const getText = () => {
    const body = lazyHeader.loadBody();
    return printStoredModule("ProgramCode", createCodeStoreFromRows(body.rows), body.parts);
  };
  return getProgramCode(laidOut.module, texts, getText, {
    hasLetInstances: lazyHeader.hasLetInstances,
    isStoredLiteralsChecked: lazyHeader.hasNonTlcNumber ? undefined : true,
    layout: {
      get rows() {
        return lazyHeader.loadBody().rows;
      },
      get parts() {
        return lazyHeader.loadBody().parts;
      },
      get shipped() {
        return lazyHeader.loadBody().shipped;
      },
      cacheKey,
    },
    letOwners,
  });
};

export const layOutLazyProgramCode = (
  rows: CodeRows,
  parts: readonly (string | CodeNode)[],
  shipped: ShippedLayout,
  texts: ModuleTexts,
  cacheKey?: string,
  stringModuleBytes?: Uint8Array,
  treeNameIndex?: TreeNameIndex,
  hostProcessPatch?: readonly [oldPart: string, newPart: string],
) => {
  const store = installCodeStore(rows);
  const letOwners: LetOwners = new WeakMap();
  let cachedStringModule = decodeCachedStringModule(stringModuleBytes);
  if (cachedStringModule !== undefined && hostProcessPatch !== undefined) {
    cachedStringModule = patchCachedStringModuleDef(
      cachedStringModule,
      "ProgramHostProcess",
      hostProcessPatch[0],
      hostProcessPatch[1],
    );
  }
  const laidOut = layOutLazyModule(
    "ProgramCode",
    parts,
    shipped,
    (definition) => {
      noteLetOwners(definition, letOwners);
    },
    cacheKey,
    cachedStringModule,
    treeNameIndex,
  );
  const getText = () => printStoredModule("ProgramCode", store, parts);
  const codeFacts = getCodeFacts(parts, laidOut.trees);
  installCodeStore();
  return getProgramCode(laidOut.module, texts, getText, {
    ...codeFacts,
    layout: { rows, parts, shipped, cacheKey },
    letOwners,
  });
};
