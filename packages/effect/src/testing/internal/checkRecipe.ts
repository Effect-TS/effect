import * as Engine from "../../internal/arbitrary/replay.ts"
import * as Option from "../../Option.ts"
import * as Schema from "../../Schema.ts"

// Zero records a clock advance. Otherwise one of the six actor slots
// in the ready set must have been chosen.
const Step = Schema.Tuple([Schema.Number, Schema.Number]).check(
  Schema.makeFilter(([mask, choice]) =>
    Number.isInteger(mask) && mask >= 0 && mask < 64 && Number.isFinite(choice) && choice >= 0 &&
    (mask === 0 || (Number.isInteger(choice) && choice < 6 && (mask & (1 << choice)) !== 0))
  )
)

export const Schedule = Schema.Struct({
  version: Schema.Literal(1),
  steps: Schema.Array(Step).check(Schema.isMaxLength(256))
})
export type Schedule = typeof Schedule.Type
const parseSchedule = Schema.decodeUnknownOption(Schedule, { onExcessProperty: "error" })

export interface Recipe extends Engine.Recipe {
  readonly schedule?: Schedule | undefined
}

export const encode = (data: Recipe): string =>
  data.schedule ? JSON.stringify({ version: 3, ...data }) : Engine.encode(data)

export const generator = ({ schedule: _, ...data }: Recipe) => Engine.encode(data)

export const decode = (text: string): Recipe | "InvalidReplay" | "UnsupportedVersion" | "ReplayLimit" => {
  const parsed = Engine.parse(text)
  if (typeof parsed === "string") return parsed
  const raw = parsed.value
  if (typeof raw !== "object" || raw === null || !("version" in raw) || raw.version !== 3) {
    return Engine.decodeFields(raw)
  }
  if (!("schedule" in raw)) return "InvalidReplay"
  const { schedule, ...fields } = raw
  if (
    typeof schedule === "object" && schedule && "steps" in schedule && Array.isArray(schedule.steps) &&
    schedule.steps.length > 256
  ) return "ReplayLimit"
  const decoded = parseSchedule(schedule)
  if (Option.isNone(decoded)) return "InvalidReplay"
  const data = Engine.decodeFields({ ...fields, version: "choices" in fields ? 2 : 1 })
  return typeof data === "string" ? data : { ...data, schedule: decoded.value }
}

export const tryEncode = (data: Recipe): string | null => {
  const text = encode(data)
  return typeof decode(text) === "string" ? null : text
}
