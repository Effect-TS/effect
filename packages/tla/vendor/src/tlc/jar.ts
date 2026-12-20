import { fileSystem } from "../file-system";

const END_OF_DIRECTORY_SIGNATURE = 0x06054b50;

const END_OF_DIRECTORY_SIZE = 22;

const MAX_ZIP_COMMENT_SIZE = 0xffff;

const DIRECTORY_ENTRY_SIZE = 46;

const LOCAL_HEADER_SIZE = 30;

const DEFLATED = 8;

const readBytes = (descriptor: number, start: number, length: number) => {
  const bytes = Buffer.alloc(length);
  fileSystem.readSync(descriptor, bytes, 0, length, start);
  return bytes;
};

const readDirectory = (descriptor: number) => {
  const size = fileSystem.fstatSync(descriptor).size;
  const tailStart = Math.max(0, size - END_OF_DIRECTORY_SIZE - MAX_ZIP_COMMENT_SIZE);
  const tail = readBytes(descriptor, tailStart, size - tailStart);
  let end = tail.length - END_OF_DIRECTORY_SIZE;
  while (tail.readUInt32LE(end) !== END_OF_DIRECTORY_SIGNATURE) end--;
  return readBytes(descriptor, tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
};

const getUint16 = (bytes: Buffer, offset: number) => bytes[offset] | (bytes[offset + 1] << 8);

const getNameLength = (directory: Buffer, entry: number) => getUint16(directory, entry + 28);

const findEntries = (directory: Buffer, text: string, prefix: string) => {
  const entries: number[] = [];
  for (let entry = 0; entry < directory.length;) {
    const nameStart = entry + DIRECTORY_ENTRY_SIZE;
    const nameLength = getNameLength(directory, entry);
    if (nameLength >= prefix.length && text.startsWith(prefix, nameStart)) entries.push(entry);
    entry =
      nameStart + nameLength + getUint16(directory, entry + 30) + getUint16(directory, entry + 32);
  }
  return entries;
};

export const getJarEntryNames = (jar: string, prefix: string) => {
  const descriptor = fileSystem.openSync(jar, "r");
  const directory = readDirectory(descriptor);
  fileSystem.closeSync(descriptor);
  const text = directory.toString("latin1");
  return findEntries(directory, text, prefix).map((entry) =>
    text.slice(
      entry + DIRECTORY_ENTRY_SIZE,
      entry + DIRECTORY_ENTRY_SIZE + getNameLength(directory, entry),
    ),
  );
};

const readEntry = (descriptor: number, directory: Buffer, entry: number) => {
  const localHeader = directory.readUInt32LE(entry + 42);
  const header = readBytes(descriptor, localHeader, LOCAL_HEADER_SIZE);
  const data = readBytes(
    descriptor,
    localHeader + LOCAL_HEADER_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28),
    directory.readUInt32LE(entry + 20),
  );
  return getUint16(directory, entry + 10) === DEFLATED
    ? process.getBuiltinModule("node:zlib").inflateRawSync(data)
    : data;
};

export const readJarEntry = (jar: string, name: string) => {
  const descriptor = fileSystem.openSync(jar, "r");
  const directory = readDirectory(descriptor);
  const entry = findEntries(directory, directory.toString("latin1"), name).findLast(
    (offset) => getNameLength(directory, offset) === name.length,
  );
  const data = entry === undefined ? undefined : readEntry(descriptor, directory, entry);
  fileSystem.closeSync(descriptor);
  return data;
};
