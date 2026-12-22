/**
 * @title Testing the whole app in Chromium with Bombadil
 *
 * A Bombadil specification that compares the page with the encoded Model,
 * and checks for failures and Commands that never end.
 */
import { always, eventually } from "@antithesishq/bombadil"
import { actions, extract, type State, weighted } from "@antithesishq/bombadil/browser"
import { defaultActions } from "@antithesishq/bombadil/browser/defaults"

// Bombadil clicks, types and navigates at random in a real browser, and checks
// every property below in each state it reaches. `Story.explore` does the same
// for one component's `update`, and is much faster. Use this for what only a
// browser shows: focus, history, popovers, and many components together.
//
// Build and serve the page from `96_browser-inspector.ts`, then run this file:
//
//   vite build fixtures/bombadil
//   vite preview fixtures/bombadil --port 4180
//   bombadil browser test --headless --exit-on-violation --time-limit 1m \
//     http://localhost:4180 97_bombadil.ts

export { noUncaughtExceptions } from "@antithesishq/bombadil/browser/defaults/properties"

// An extractor runs in the page, so it can call the live Inspector. Only what
// it returns has to be JSON.
//
// `96_browser-inspector.ts` declares `window.__inspector`. Don't import
// that module here: importing it mounts the app.
//
// Every mounted root logs its own session. Read all of them, so nothing is
// missed when a page has more than one.
const sessions = (state: State) => state.window.__inspector?.sessions() ?? []

const editor = extract((state) => ({
  shown: state.document.querySelector<HTMLTextAreaElement>("textarea.note-body")?.value ?? null,
  // An instance number is never used again in its session. Opening another note
  // mounts another editor, and the old one stays in `instances()` for as long
  // as the Inspector holds its entries, so leave out the ones that unmounted.
  drafts: sessions(state).flatMap((session) =>
    session.instances()
      .filter((instance) =>
        instance.component === "NoteEditor" &&
        instance.mounted !== undefined && instance.unmounted === undefined
      )
      // `state` has the encoded Model of the instance's last entry.
      .map(({ instance }) => (session.state(instance)!.model as { readonly draft: string }).draft)
  )
}))

// The app shows one editor at a time. The browser host renders in a microtask
// of the event that changed the Model, so no state Bombadil captures falls in
// between and the two are always equal.
export const editorShowsItsDraft = always(() => {
  const { drafts, shown } = editor.current
  return shown === null
    ? drafts.length === 0
    : drafts.length === 1 && drafts[0] === shown
})

// A failure the app recovers from, with a `fallback` for example, never reaches
// the browser's console or `noUncaughtExceptions`. The log has it. A reload
// starts a new Inspector, so a failure logged just before one can be missed.
const failures = extract((state) =>
  sessions(state).flatMap((session) =>
    session.entries().flatMap((entry) =>
      entry._tag === "Failed" || entry._tag === "LayerFailed" || entry._tag === "CommandDropped"
        ? [`${entry._tag} at ${entry.path} (${session.id}#${entry.seq})`]
        : []
    )
  )
)

export const nothingFails = always(() => failures.current.length === 0)

// A run is identified by the entry that issued it and its index there, so two
// saves of one note are told apart. A record with no `end` is still open,
// which includes a run that is queued and hasn't started. Subscriptions are
// records too, but one is open for as long as its instance lists it.
const openCommands = extract((state) =>
  sessions(state).flatMap((session) =>
    session.records().flatMap((record) =>
      record.kind === "command" && record.end === undefined
        ? [`${session.id}#${record.issued!.seq}.${record.issued!.index} ${record.name}`]
        : []
    )
  )
)

// Follow the runs that are open now. "Eventually nothing is open" would fail
// an app that is only busy, since Bombadil keeps starting new ones.
export const everyCommandEnds = always(() => {
  const open = openCommands.current
  return eventually(() => open.every((run) => !openCommands.current.includes(run)))
    .within(2, "seconds")
})

// Leaving a page unmounts its components, which interrupts their Commands. The
// default actions (clicks, typing, scrolling and history) leave so often that
// a Command that hangs would nearly always be interrupted before the deadline
// above. So while one is open, mostly wait. The default actions still run now
// and then, which tests what happens when the user doesn't wait.
const waitForCommands = actions(() => openCommands.current.length > 0 ? ["Wait"] : [])

export const act = weighted([[1, defaultActions], [20, waitForCommands]])
