import { fileSystem } from "../file-system";
import { readJarEntry } from "./jar";

export type TlcVersion = "1.7.4" | "master";

export const getTlcVersion = (jar: string | undefined): TlcVersion => {
  if (jar === undefined || !fileSystem.existsSync(jar)) return "master";
  const manifest = readJarEntry(jar, "META-INF/MANIFEST.MF")?.toString();
  const tag = manifest && /^X-Git-Tag: *(\S*)/m.exec(manifest)?.[1];
  return tag === "v1.7.4" ? "1.7.4" : "master";
};
