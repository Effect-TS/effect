import * as Position from "#domain/snake/position"
import * as Snake from "#domain/snake/snake"
import { Array } from "effect"
import { Html, HtmlSubscription } from "effect/ui/html"
import {
  GAME_STATE_TEXT,
  keyTable,
  SnakeGameLogic,
  type SnakeGameModel
} from "./SnakeGameLogic.ts"

const KEYS = keyTable({
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
  toggle: " "
})

const cellClass = (x: number, y: number, model: SnakeGameModel): string => {
  const cell = { x, y }
  if (Position.equivalence(cell, model.snake[0])) return "bg-green-700"
  if (Snake.contains(model.snake, cell)) return "bg-green-500"
  if (Position.equivalence(cell, model.apple)) return "bg-red-500"
  return "bg-gray-800"
}

export const SnakeGame = Html.component(SnakeGameLogic).make({
  subscriptions: () => [HtmlSubscription.shortcuts(KEYS)],
  view: (h, model) =>
    h.div
      .class(
        "flex flex-col items-center justify-center min-h-screen bg-black text-white p-8"
      )
      .children(
        h.h1
          .class("text-4xl font-bold mb-4")
          .children("Snake Game"),
        h.div
          .class("flex gap-8 mb-4")
          .children(
            h.p
              .class("text-xl")
              .children(`Score: ${model.points}`),
            h.p
              .class("text-xl")
              .children(`High Score: ${model.highScore}`)
          ),
        h.p
          .class("text-lg mb-4")
          .children(GAME_STATE_TEXT[model.gameState]),
        h.div
          .class("inline-block border-2 border-gray-600")
          .children(
            Array.makeBy(Position.GRID_SIZE, (y) =>
              h.div
                .class("flex")
                .children(
                  Array.makeBy(
                    Position.GRID_SIZE,
                    (x) => h.div.class("w-6 h-6", cellClass(x, y, model))
                  )
                ))
          ),
        h.div
          .class("mt-4 text-sm text-gray-400")
          .children(
            h.p("Use ARROW KEYS or WASD to move"),
            h.p("SPACE to pause/start"),
            h.p("R to restart")
          )
      )
})
