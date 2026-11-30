#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as NodeTestRunner from "@effect/platform-node/NodeTestRunner"
import * as Command from "effect/cli/Command"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { createRequire } from "node:module"
import * as TestCli from "./TestCli.ts"

const { version } = createRequire(import.meta.url)("../package.json") as { readonly version: string }

Command.run(TestCli.command, { version }).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeTestRunner.layerWorkers)),
  NodeRuntime.runMain
)
