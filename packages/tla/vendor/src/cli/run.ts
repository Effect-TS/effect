import { delimiter } from "node:path";
import { getTlcVersion } from "../tlc/version";
import { getOverriddenModules, getToolsJar, reportErrors, type JavaProperties } from "./shared";
import { streamWorkerOutput } from "./held-output";
import { checkSpecs } from "./tlc";

const JAVA_MAIN_CLASSES = ["tlc2.TLC", "tla2sany.xml.XMLExporter"];

const TLA_LIBRARY_PROPERTY = "-DTLA-Library=";

const TLC_VERSION_PROPERTY = "-Dtla-ts.tlc=";

const getJavaLaunch = (args: string[]) => {
  const java: JavaProperties = { systemProperties: new Map(), libraries: [] };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    const property = /^-D([^=]*)=?(.*)$/s.exec(argument);
    if (property) java.systemProperties.set(property[1], property[2]);
    if (argument === "-cp" || argument === "-classpath" || argument === "--class-path") {
      index++;
      java.classPath = args[index];
    } else if (argument === "-jar") {
      java.classPath = args[index + 1];
      return { mainClass: "tlc2.TLC", args: args.slice(index + 2), java };
    } else if (argument.startsWith(TLA_LIBRARY_PROPERTY)) {
      java.libraries.push(...argument.slice(TLA_LIBRARY_PROPERTY.length).split(delimiter));
    } else if (argument.startsWith(TLC_VERSION_PROPERTY)) {
      java.tlcVersion =
        argument.slice(TLC_VERSION_PROPERTY.length) === "1.7.4" ? "1.7.4" : "master";
    } else if (!argument.startsWith("-D") && !argument.startsWith("-X")) {
      const isLaunch = index > 0 || JAVA_MAIN_CLASSES.includes(argument);
      return isLaunch ? { mainClass: argument, args: args.slice(index + 1), java } : undefined;
    }
  }
  return undefined;
};

const run = async (args: string[]) => {
  if (args[0] === "tlapm") {
    streamWorkerOutput();
    return reportErrors(async () => (await import("./tlapm")).runTlapm(args.slice(1)));
  }
  const launch = getJavaLaunch(args);
  if (launch === undefined) return checkSpecs(args, { systemProperties: new Map(), libraries: [] });
  launch.java.tlcVersion ??= getTlcVersion(getToolsJar(launch.java));
  if (launch.mainClass === "tlc2.TLC") {
    return checkSpecs(launch.args, {
      ...launch.java,
      overriddenModules: getOverriddenModules(launch.java),
    });
  }
  if (launch.mainClass === "tla2sany.xml.XMLExporter") {
    streamWorkerOutput();
    const exporter = await import("./xml-exporter");
    return reportErrors(() =>
      launch.java.tlcVersion === "1.7.4"
        ? exporter.exportXml174(launch.args, getToolsJar(launch.java))
        : exporter.exportXml(launch.args),
    );
  }
  console.error(
    `Error: tla-ts runs the Java classes ${JAVA_MAIN_CLASSES.join(" and ")}, not ${launch.mainClass}.`,
  );
  return 1;
};

export const runCli = async () => {
  process.exitCode = await run(process.argv.slice(2));
};
