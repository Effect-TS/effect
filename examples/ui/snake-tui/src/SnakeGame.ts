import {
  OpenTui,
  OpenTuiCommand,
  OpenTuiSubscription
} from "@effect/ui-opentui"
import { RGBA } from "@opentui/core"
import { Array } from "effect"
import { UiSchema } from "effect/ui"
import * as Position from "snake/domain/snake/position"
import * as Snake from "snake/domain/snake/snake"
import {
  GAME_STATE_TEXT,
  keyTable,
  SnakeGameLogic,
  type SnakeGameModel
} from "snake/SnakeGameLogic"

// Quitting is the terminal's: the browser game has no such message.
export const TuiMessage = UiSchema.TaggedEnum({ PressedQuit: {} })

const KEYS = [
  ...keyTable({
    Up: "up",
    Down: "down",
    Left: "left",
    Right: "right",
    toggle: "space"
  }),
  { key: "q", message: TuiMessage.PressedQuit() }
]

// Terminal palette colours, so the user's theme supplies the actual colours
const ANSI = {
  default: RGBA.defaultForeground(),
  red: RGBA.fromIndex(1),
  green: RGBA.fromIndex(2),
  brightBlack: RGBA.fromIndex(8),
  brightGreen: RGBA.fromIndex(10)
}

const GLYPH = {
  head: { char: "@@", fg: ANSI.brightGreen },
  body: { char: "[]", fg: ANSI.green },
  apple: { char: "()", fg: ANSI.red },
  empty: { char: " .", fg: ANSI.brightBlack }
}

const cellGlyph = (cell: Position.Position, model: SnakeGameModel) => {
  if (Position.equivalence(cell, model.snake[0])) return GLYPH.head
  if (Snake.contains(model.snake, cell)) return GLYPH.body
  if (Position.equivalence(cell, model.apple)) return GLYPH.apple
  return GLYPH.empty
}

export const SnakeGame = OpenTui.component(SnakeGameLogic, {
  message: TuiMessage
}).make({
  update: { PressedQuit: ($) => $.run(OpenTuiCommand.quit()) },
  subscriptions: () => [OpenTuiSubscription.shortcuts(KEYS)],
  view: (h, model) =>
    h.box
      .style({
        flexDirection: "column",
        padding: 1,
        gap: 1,
        width: Position.GRID_SIZE * 2 + 4
      })
      .children(
        h.text
          .style({ fg: ANSI.default })
          .children(
            h.b("Snake"),
            `  Score: ${model.points}  High: ${model.highScore}`
          ),
        h.text
          .style({ fg: ANSI.default })
          .children(GAME_STATE_TEXT[model.gameState]),
        h.box
          .style({
            border: true,
            borderColor: ANSI.brightBlack,
            flexDirection: "column",
            width: Position.GRID_SIZE * 2 + 2,
            height: Position.GRID_SIZE + 2
          })
          .children(
            Array.makeBy(Position.GRID_SIZE, (y) =>
              h.text(
                Array.makeBy(Position.GRID_SIZE, (x) => {
                  const glyph = cellGlyph({ x, y }, model)
                  return h.span
                    .style({ fg: glyph.fg })
                    .children(glyph.char)
                })
              ))
          ),
        h.text
          .style({ fg: ANSI.brightBlack })
          .children(
            "Arrows/WASD: move  SPACE: start/pause  R: restart  Q: quit"
          )
      )
})
