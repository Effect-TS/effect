import { TlaTypeScriptError } from "../../errors";
import { findPackageDirectory, readPackage } from "../common-js";
import type { ProgramSystem } from "../system";
import type { ProgramFile } from "./specialize";

const KEY_SPACE = 36n ** 8n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

const getHashKey = (text: string) => {
  let hash = FNV_OFFSET;
  for (let index = 0; index < text.length; index++) {
    hash = ((hash ^ BigInt(text.charCodeAt(index))) * FNV_PRIME) & FNV_MASK;
  }
  return (hash % KEY_SPACE).toString(36).padStart(8, "0");
};

const getKeyText = (system: ProgramSystem, path: string) => {
  if (!path.startsWith("/")) return `\0${path}`;
  const installed = path.indexOf("/node_modules/");
  if (installed !== -1) return `\0${path.slice(installed + 1)}`;
  const directory = findPackageDirectory(system, path);
  if (directory === undefined) {
    const cwd = system.getCurrentDirectory();
    return `\0${path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path}`;
  }
  const name = readPackage(system, directory)?.name;
  return `${typeof name === "string" ? name : ""}\0${path.slice(directory.length + 1)}`;
};

export const MODULE_ID_BASE = 65536;

export const getModuleId = (key: string) =>
  MODULE_ID_BASE + (Number.parseInt(key, 36) % (2 ** 30 - MODULE_ID_BASE));

export const checkModuleKeys = (keys: ReadonlyMap<string, string>) => {
  const paths = new Map<number, string>();
  for (const [path, key] of keys) {
    const id = getModuleId(key);
    const other = paths.get(id);
    if (other !== undefined) {
      throw new TlaTypeScriptError(
        keys.get(other) === key
          ? `tla-ts can't tell the modules ${other} and ${path} apart, as both hash to the module key ${key}`
          : `tla-ts can't tell the modules ${other} and ${path} apart, as both get the module id ${id}`,
      );
    }
    paths.set(id, path);
  }
};

const getStrongGroups = (edges: readonly (readonly number[])[]) => {
  const count = edges.length;
  const indexes = new Int32Array(count).fill(-1);
  const lowLinks = new Int32Array(count);
  const isOnStack = new Uint8Array(count);
  const stack: number[] = [];
  const groups: number[][] = [];
  const frames: number[] = [];
  const nextEdges: number[] = [];
  let index = 0;
  for (let root = 0; root < count; root++) {
    if (indexes[root] !== -1) continue;
    frames.push(root);
    nextEdges.push(0);
    indexes[root] = index;
    lowLinks[root] = index;
    index += 1;
    stack.push(root);
    isOnStack[root] = 1;
    while (frames.length > 0) {
      const node = frames[frames.length - 1];
      const edge = nextEdges[nextEdges.length - 1];
      if (edge < edges[node].length) {
        nextEdges[nextEdges.length - 1] = edge + 1;
        const target = edges[node][edge];
        if (indexes[target] !== -1) {
          if (isOnStack[target] === 1) lowLinks[node] = Math.min(lowLinks[node], indexes[target]);
          continue;
        }
        indexes[target] = index;
        lowLinks[target] = index;
        index += 1;
        stack.push(target);
        isOnStack[target] = 1;
        frames.push(target);
        nextEdges.push(0);
        continue;
      }
      frames.pop();
      nextEdges.pop();
      if (frames.length > 0) {
        const parent = frames[frames.length - 1];
        lowLinks[parent] = Math.min(lowLinks[parent], lowLinks[node]);
      }
      if (lowLinks[node] !== indexes[node]) continue;
      const group: number[] = [];
      let member = -1;
      while (member !== node) {
        member = stack[stack.length - 1];
        stack.length -= 1;
        isOnStack[member] = 0;
        group.push(member);
      }
      groups.push(group);
    }
  }
  return groups;
};

export const getModuleKeys = (
  files: readonly Pick<ProgramFile, "path">[],
  system: ProgramSystem,
) => {
  const keys = files.map((file) => getHashKey(getKeyText(system, file.path)));
  checkModuleKeys(new Map(files.map((file, index) => [file.path, keys[index]])));
  return keys;
};

export const getModuleBlocks = (
  files: readonly Pick<ProgramFile, "targets">[],
  keys: readonly string[],
) => {
  const edges = files.map((file) =>
    [...file.targets.values()].flatMap((target) =>
      target > 0 && target <= files.length ? [target - 1] : [],
    ),
  );
  const groups = getStrongGroups(edges).map((members) =>
    members.toSorted((left, right) => (keys[left] < keys[right] ? -1 : 1)),
  );
  const groupOf = new Int32Array(files.length);
  for (const [group, members] of groups.entries()) {
    for (const member of members) groupOf[member] = group;
  }
  const dependents = groups.map((): number[] => []);
  const waiting = new Int32Array(groups.length);
  for (const [group, members] of groups.entries()) {
    for (const member of members) {
      for (const target of edges[member]) {
        if (groupOf[target] === group) continue;
        waiting[group] += 1;
        dependents[groupOf[target]].push(group);
      }
    }
  }
  const getKey = (group: number) => keys[groups[group][0]];
  const available = groups.flatMap((_members, group) => (waiting[group] === 0 ? [group] : []));
  const blocks: number[][] = [];
  while (available.length > 0) {
    let least = 0;
    for (let position = 1; position < available.length; position++) {
      if (getKey(available[position]) < getKey(available[least])) least = position;
    }
    const group = available[least];
    available.splice(least, 1);
    blocks.push(groups[group]);
    for (const dependent of dependents[group]) {
      waiting[dependent] -= 1;
      if (waiting[dependent] === 0) available.push(dependent);
    }
  }
  return blocks;
};
