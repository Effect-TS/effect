import { SFSymbol } from "@effect/ui-native/kit"
import type * as Native from "@effect/ui-native/Native"

const icons = {
  archive: "archivebox",
  building: "building.columns",
  checklist: "checklist",
  search: "magnifyingglass",
  map: "map",
  mountain: "mountain.2",
  pin: "pin",
  snowflake: "snowflake",
  compose: "square.and.pencil",
  sun: "sun.max",
  tag: "tag",
  tram: "tram",
  inbox: "tray",
  waves: "water.waves"
}

export type IconName = keyof typeof icons

export const icon = <Msg>(
  h: Native.H<Msg>,
  name: IconName,
  color: Native.Color,
  size = 18
) => SFSymbol(h, { props: { name: icons[name], size: size * 0.75, tint: color } }).style({ width: size, height: size })
