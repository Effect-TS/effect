import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Assert } from "effect/testing"
import { Story } from "effect/ui/testing"
import {
  FAKE_FILES,
  UploadFile,
  Uploads,
  UploadsMessage,
  type UploadsModel
} from "./Uploads.ts"

const [firstFile, secondFile, thirdFile] = FAKE_FILES

const firstUploadCommand = UploadFile.make({
  uploadId: 0,
  sizeMegabytes: firstFile.sizeMegabytes
})
const secondUploadCommand = UploadFile.make({
  uploadId: 1,
  sizeMegabytes: secondFile.sizeMegabytes
})
const thirdUploadCommand = UploadFile.make({
  uploadId: 2,
  sizeMegabytes: thirdFile.sizeMegabytes
})

const completedFirst = UploadsMessage.CompletedUploadFile({ uploadId: 0 })
const completedSecond = UploadsMessage.CompletedUploadFile({ uploadId: 1 })

const clickedStartUpload = UploadsMessage.ClickedStartUpload()
const clickedCancelFirstUpload = UploadsMessage.ClickedCancelUpload({
  uploadId: 0
})

const statuses = (model: UploadsModel) =>
  model.uploads.map((upload) => upload.status)

describe("Uploads", () => {
  it.effect("starting an upload appends an Uploading entry and runs UploadFile", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
      Assert.equals(story.model.uploads, [
        {
          id: 0,
          fileName: firstFile.name,
          sizeMegabytes: firstFile.sizeMegabytes,
          status: "Uploading"
        }
      ])
      Assert.strictEquals(story.model.uploadId, 1)
      story.expectExact(firstUploadCommand).resolve(
        firstUploadCommand,
        completedFirst
      )
      Assert.equals(statuses(story.model), ["Done"])
    }))

  it.effect("cancelling an upload interrupts it and marks it Cancelled", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
        .send(clickedCancelFirstUpload)
      Assert.equals(story.interrupted.map((command) => command.args), [
        firstUploadCommand.args
      ])
      story.expectNone()
      Assert.equals(statuses(story.model), ["Cancelled"])
    }))

  it.effect("cancelling a finished upload changes nothing and interrupts nothing", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
        .resolve(firstUploadCommand, completedFirst)
        .send(clickedCancelFirstUpload)
      Assert.equals(story.interrupted, [])
      story.expectNone()
      Assert.equals(statuses(story.model), ["Done"])
    }))

  it.effect("cancelling one upload leaves the other running", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
        .send(clickedStartUpload)
        .send(clickedCancelFirstUpload)
      Assert.equals(story.interrupted.map((command) => command.args), [
        firstUploadCommand.args
      ])
      story.expectExact(secondUploadCommand).resolve(
        secondUploadCommand,
        completedSecond
      )
      Assert.equals(statuses(story.model), ["Cancelled", "Done"])
    }))

  it.effect("a new upload can start right after another is cancelled", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
        .send(clickedCancelFirstUpload)
        .send(clickedStartUpload)
      Assert.equals(story.interrupted.map((command) => command.args), [
        firstUploadCommand.args
      ])
      story.expectExact(secondUploadCommand).resolve(
        secondUploadCommand,
        completedSecond
      )
      Assert.equals(statuses(story.model), ["Cancelled", "Done"])
    }))

  it.effect("restarting a cancelled upload reuses its id and file", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
        .send(clickedCancelFirstUpload)
        .send(UploadsMessage.ClickedRestartUpload({ uploadId: 0 }))
      Assert.equals(statuses(story.model), ["Uploading"])
      story.expectExact(firstUploadCommand).resolve(
        firstUploadCommand,
        completedFirst
      )
      Assert.equals(statuses(story.model), ["Done"])
    }))

  it.effect("cancel all interrupts every running upload and only those", () =>
    Effect.gen(function*() {
      const story = yield* Story.make(Uploads, {})
      story.send(clickedStartUpload)
        .send(clickedStartUpload)
        .send(clickedStartUpload)
        .resolve(secondUploadCommand, completedSecond)
        .send(UploadsMessage.ClickedCancelAllUploads())
      Assert.equals(story.interrupted.map((command) => command.args), [
        firstUploadCommand.args,
        thirdUploadCommand.args
      ])
      story.expectNone()
      Assert.equals(statuses(story.model), [
        "Cancelled",
        "Done",
        "Cancelled"
      ])
    }))
})
