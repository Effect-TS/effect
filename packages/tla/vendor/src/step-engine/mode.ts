type StepEngineMode = "off" | "on" | "differential" | "differential-nested";

export const STEP_ENGINE_MODE: StepEngineMode = ((text) =>
  text === "off" || text === "differential" || text === "differential-nested" ? text : "on")(
  globalThis.process?.env?.TLA_TS_STEP_ENGINE,
);
