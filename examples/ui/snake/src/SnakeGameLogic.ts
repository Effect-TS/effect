import * as Apple from "#domain/snake/apple"
import * as Direction from "#domain/snake/direction"
import * as Position from "#domain/snake/position"
import * as Snake from "#domain/snake/snake"
import { Duration, Effect, Schema, Stream } from "effect"
import { Command, Component, Head, Subscription, UiSchema } from "effect/ui"
import { GAME, GAME_SPEED } from "./constants.ts"

// The game on every host: no host import. `SnakeGame.ts` adds a view and keys,
// and `examples/ui/snake-tui` keeps a copy for the terminal.

export const GameState = Schema.Literals([
  "NotStarted",
  "Playing",
  "Paused",
  "GameOver"
])
export type GameState = typeof GameState.Type

export const SnakeGameModel = Schema.Struct({
  snake: Snake.Snake,
  apple: Position.Position,
  direction: Direction.Direction,
  nextDirection: Direction.Direction,
  gameState: GameState,
  points: Schema.Finite,
  highScore: Schema.Finite
})
export type SnakeGameModel = typeof SnakeGameModel.Type

// Named after what the player asks for, not the key, which differs by host.
export const SnakeGameMessage = UiSchema.TaggedEnum({
  TickedClock: {},
  RequestedTurn: { direction: Direction.Direction },
  RequestedToggle: {},
  RequestedRestart: {},
  CompletedGenerateApplePosition: { position: Position.Position }
})

export const GenerateApplePosition = Command.make(
  "GenerateApplePosition",
  { args: { snake: Snake.Snake } },
  ({ snake }) =>
    Apple.generatePosition(snake).pipe(
      Effect.map((position) =>
        SnakeGameMessage.CompletedGenerateApplePosition({ position })
      )
    )
)

const NEW_GAME = {
  snake: Snake.create(GAME.INITIAL_POSITION),
  direction: GAME.INITIAL_DIRECTION,
  nextDirection: GAME.INITIAL_DIRECTION,
  gameState: "NotStarted",
  points: 0
} satisfies Partial<SnakeGameModel>

const WASD: Record<Direction.Direction, string> = {
  Up: "w",
  Down: "s",
  Left: "a",
  Right: "d"
}

/** A host's shortcuts, from its names for the arrow keys and for the key that starts and pauses. */
export const keyTable = (
  keys: Record<Direction.Direction | "toggle", string>
) => [
  ...Direction.Direction.literals.flatMap((direction) =>
    [keys[direction], WASD[direction]].map((key) => ({
      key,
      message: SnakeGameMessage.RequestedTurn({ direction }),
      repeat: true
    }))
  ),
  {
    key: keys.toggle,
    message: SnakeGameMessage.RequestedToggle(),
    repeat: true
  },
  { key: "r", message: SnakeGameMessage.RequestedRestart(), repeat: true }
]

const NEXT_ON_TOGGLE: Record<GameState, GameState> = {
  NotStarted: "Playing",
  Playing: "Paused",
  Paused: "Playing",
  GameOver: "GameOver"
}

export const GAME_STATE_TEXT: Record<GameState, string> = {
  NotStarted: "Press SPACE to start",
  Playing: "Playing - SPACE to pause",
  Paused: "Paused - SPACE to continue",
  GameOver: "Game Over - Press R to restart"
}

const tickInterval = (points: number): number =>
  Math.max(GAME_SPEED.MIN_INTERVAL, GAME_SPEED.BASE_INTERVAL - points)

export const SnakeGameLogic = Component.define({
  name: "SnakeGame",
  model: SnakeGameModel,
  message: SnakeGameMessage
}).logic({
  init: ($) =>
    $.set({ ...NEW_GAME, apple: { x: 15, y: 15 }, highScore: 0 })
      .run(GenerateApplePosition.make({ snake: NEW_GAME.snake })),
  update: {
    RequestedTurn: ($, { direction }) =>
      $.model.gameState === "Playing"
        ? $.evolve({ nextDirection: direction })
        : $.model,

    RequestedToggle: ($) =>
      $.evolve({ gameState: (gameState) => NEXT_ON_TOGGLE[gameState] }),

    RequestedRestart: ($) =>
      $.evolve(NEW_GAME).run(
        GenerateApplePosition.make({ snake: NEW_GAME.snake })
      ),

    TickedClock: ($) => {
      if ($.model.gameState !== "Playing") return $.model

      const direction =
        Direction.isOpposite($.model.direction, $.model.nextDirection)
          ? $.model.direction
          : $.model.nextDirection
      const willEatApple = Position.equivalence(
        Position.move($.model.snake[0], direction),
        $.model.apple
      )
      const snake = willEatApple
        ? Snake.grow($.model.snake, direction)
        : Snake.move($.model.snake, direction)

      if (Snake.hasCollision(snake)) {
        return $.evolve({
          gameState: "GameOver",
          highScore: Math.max($.model.points, $.model.highScore)
        })
      }

      const next: SnakeGameModel = {
        ...$.model,
        snake,
        direction,
        points: willEatApple
          ? $.model.points + GAME.POINTS_PER_APPLE
          : $.model.points
      }
      return willEatApple
        ? $.set(next).run(GenerateApplePosition.make({ snake }))
        : next
    },

    CompletedGenerateApplePosition: ($, { position }) =>
      $.evolve({ apple: position })
  },
  subscriptions: ({ model }) => [
    model.gameState === "Playing" &&
    Subscription.make(
      "gameClock",
      tickInterval(model.points),
      (interval) =>
        Stream.tick(Duration.millis(interval)).pipe(
          Stream.drop(1),
          Stream.as(SnakeGameMessage.TickedClock())
        )
    )
  ],
  head: ({ model }) => [Head.title(`Snake | ${model.points} pts`)]
})
