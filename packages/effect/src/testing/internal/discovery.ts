import * as Struct from "../../Struct.ts"
import type * as TestSettings from "../TestSettings.ts"

// Environment overrides stay with the executable plan, even for in-process runs.
export const publicSettings = (settings: TestSettings.Overrides) =>
  "env" in settings ? Struct.omit(settings, ["env"]) : settings
