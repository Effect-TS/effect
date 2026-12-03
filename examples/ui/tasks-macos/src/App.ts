// A three-pane notes app: notebooks and tags, the tasks of the notes they
// select, and the open note.
import {
  AppState,
  Button,
  Css,
  Glass,
  LayoutAnimation,
  Pressable,
  Progress,
  Segmented,
  SFSymbol,
  Switch,
  WindowDragArea
} from "@effect/ui-native/kit"
import * as Native from "@effect/ui-native/Native"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"
import { type Block, formatDue, isoDate, Note, note, notebooks, seed, type Task, task } from "./Notes.ts"

const Scope = UiSchema.TaggedEnum({
  Inbox: {},
  Tasks: {},
  Pinned: {},
  Archive: {},
  Notebook: { name: Schema.String },
  Tag: { name: Schema.String }
})

type Scope = typeof Scope.Type

const Filter = Schema.Literals(["All", "Today", "Upcoming"])

type Filter = typeof Filter.Type

const Message = UiSchema.TaggedEnum({
  DayChanged: { today: Schema.String },
  Selected: { scope: Scope },
  ClickedQuickNote: {},
  Searched: { value: Schema.String },
  Filtered: { filter: Filter },
  Opened: { note: Schema.String },
  Closed: {},
  Toggled: { note: Schema.String, task: Schema.String },
  ToggledSidebar: {},
  ToggledDone: {},
  ToggledPin: {},
  CycledSize: {},
  ChangedDraft: { value: Schema.String },
  AddedTask: { value: Schema.String }
})

type Message = typeof Message.Type

type H = Native.H<Message>

const Model = Schema.Struct({
  today: Schema.String,
  notes: Schema.Array(Note),
  scope: Scope,
  filter: Filter,
  query: Schema.String,
  open: Schema.NullOr(Schema.String),
  sidebar: Schema.Boolean,
  showDone: Schema.Boolean,
  // An index into `textScales`.
  textSize: Schema.Number,
  draft: Schema.String,
  // Numbers the notes and tasks the user adds.
  created: Schema.Number
})

type Model = typeof Model.Type

const textScales = [0.9, 1, 1.15]

const color = {
  text: "#ffffff",
  secondary: "rgba(255,255,255,0.72)",
  tertiary: "rgba(255,255,255,0.5)",
  done: "rgba(255,255,255,0.45)",
  accentText: "#6cb2ff",
  detail: "#2b2024",
  fill: "rgba(255,255,255,0.08)"
}

// The height of the window's title bar row, which the traffic lights sit in.
const titlebar = 52

const segmentTint = "rgba(0,0,0,0.6)"

const buttonGroup = (
  h: H,
  buttons: ReadonlyArray<{ readonly label: string; readonly symbol?: string; readonly onPress: Message }>
) =>
  Segmented(h, {
    props: {
      segments: buttons.map(({ label, symbol }) => ({ label, symbol })),
      momentary: true,
      size: "large",
      tint: segmentTint
    },
    onActivate: ({ index }) => buttons[index]!.onPress
  })

const button = (h: H, symbol: string, label: string, onPress: Message, plain = false) =>
  Button(h, {
    props: {
      symbol,
      accessibilityLabel: label,
      bezel: plain ? "plain" : "glass",
      size: "large",
      tint: plain ? undefined : "rgba(115,115,115,0.4)"
    },
    onActivate: onPress
  }).key(label).style({ width: 34, height: 34 })

const icon = (h: H, symbol: string, color: Native.Color, size = 18) =>
  SFSymbol(h, { props: { name: symbol, size: size * 0.75, tint: color } }).style({ width: size, height: size })

const progress = (h: H, tasks: ReadonlyArray<Task>, size: number) =>
  Progress(h, {
    props: {
      shape: "circle",
      value: tasks.length === 0 ? 0 : tasks.filter((task) => task.done).length / tasks.length
    }
  }).style({ width: size, height: size })

const scopeTitle = (scope: Scope) =>
  scope._tag === "Notebook"
    ? scope.name
    : scope._tag === "Tag"
    ? `#${scope.name}`
    : scope._tag

const inScope = (note: Note, scope: Scope) => {
  if (scope._tag === "Archive") return note.archived
  if (note.archived) return false
  switch (scope._tag) {
    case "Inbox":
      return note.notebook === null
    case "Tasks":
      return note.tasks.length > 0
    case "Pinned":
      return note.pinned
    case "Notebook":
      return note.notebook === scope.name
    case "Tag":
      return note.tags.includes(scope.name)
  }
}

const blockText = (block: Block) => block._tag === "Tasks" ? block.title : block.text

// `query` is trimmed and lower case.
const matches = (note: Note, query: string) => {
  const hit = (text: string) => text.toLowerCase().includes(query)
  return query === "" || hit(note.title) || note.tasks.some((task) => hit(task.text)) ||
    note.body.some((block) => hit(blockText(block)))
}

const visibleTask = (model: Model, task: Task) =>
  (model.showDone || !task.done) &&
  (model.filter === "All" ||
    task.due !== null &&
      (model.filter === "Today"
        ? task.due <= model.today
        : task.due > model.today))

const live = (notes: ReadonlyArray<Note>) => notes.filter((note) => !note.archived)

const updateNote = (
  notes: ReadonlyArray<Note>,
  id: string,
  f: (note: Note) => Note
) => notes.map((note) => note.id === id ? f(note) : note)

const currentDay = () => Message.DayChanged({ today: isoDate(new Date()) })

const midnight = Subscription.make(
  "local-midnight",
  Stream.fromEffectRepeat(Effect.gen(function*() {
    const now = new Date()
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    yield* Effect.sleep(nextMidnight.getTime() - now.getTime())
    return currentDay()
  }))
)

export const App = Native.component({
  name: "App",
  model: Model,
  message: Message
}).make({
  init: () => {
    const now = new Date()
    return {
      today: isoDate(now),
      notes: seed(now),
      scope: Scope.Tasks(),
      filter: "All",
      query: "",
      open: "alps",
      sidebar: true,
      showDone: true,
      textSize: 1,
      draft: "",
      created: 0
    }
  },
  subscriptions: () => [
    midnight,
    AppState.onChange((state) => state === "active" ? currentDay() : undefined)
  ],
  update: {
    DayChanged: ($, { today }) => today === $.model.today ? $ : $.evolve({ today }),
    Selected: ($, { scope }) => $.evolve({ scope }),
    ClickedQuickNote: ($) => {
      const id = `quick-${$.model.created}`
      return $.evolve({
        notes: (notes) => [
          ...notes,
          note({ id, title: "Quick note", notebook: null, tags: [], body: [{ _tag: "Tasks", title: "To do" }] })
        ],
        scope: Scope.Inbox(),
        filter: "All",
        open: id,
        draft: "",
        created: (n) => n + 1
      })
    },
    Searched: ($, { value }) => $.evolve({ query: value }),
    Filtered: ($, { filter }) => $.evolve({ filter }),
    Opened: ($, { note }) => $.evolve({ open: note, draft: "" }),
    Closed: ($) => $.evolve({ open: null }).viewTransition([LayoutAnimation.easeInEaseOut]),
    Toggled: ($, { note, task }) =>
      $.evolve({
        notes: (notes) =>
          updateNote(notes, note, (n) => ({
            ...n,
            tasks: n.tasks.map((t) => t.id === task ? { ...t, done: !t.done } : t)
          }))
      }),
    ToggledSidebar: ($) =>
      $.evolve({ sidebar: (open) => !open }).viewTransition([
        LayoutAnimation.easeInEaseOut
      ]),
    ToggledDone: ($) => $.evolve({ showDone: (show) => !show }),
    ToggledPin: ($) => {
      const open = $.model.open
      return open === null ? $ : $.evolve({
        notes: (notes) => updateNote(notes, open, (n) => ({ ...n, pinned: !n.pinned }))
      })
    },
    CycledSize: ($) => $.evolve({ textSize: (size) => (size + 1) % textScales.length }),
    ChangedDraft: ($, { value }) => $.evolve({ draft: value }),
    AddedTask: ($, { value }) => {
      const open = $.model.open
      const text = value.trim()
      if (open === null || text === "") return $
      return $.evolve({
        notes: (notes) =>
          updateNote(notes, open, (n) => ({
            ...n,
            tasks: [...n.tasks, task(`task-${$.model.created}`, text, false)]
          })),
        draft: "",
        created: (n) => n + 1
      })
    }
  },
  view: (h, model) => {
    const note = model.notes.find((n) => n.id === model.open)
    return h.view.style({
      flex: 1,
      flexDirection: "row"
    }).children(
      model.sidebar ? sidebar(h, model) : null,
      list(h, model, note !== undefined),
      note === undefined ? null : detail(h, model, note)
    )
  }
})

// A vertical list. Widths animate when the sidebar or the note opens or
// closes, and AppKit would show a horizontal scroller for that moment.
const vertical = (h: H) => h.scroll.props({ showsHorizontalScrollIndicator: false }).style({ flex: 1 })

// Sidebar

const sidebar = (h: H, model: Model) => {
  const notes = live(model.notes)
  const openTasks = notes.reduce(
    (n, note) => n + note.tasks.filter((t) => !t.done).length,
    0
  )
  const tags = [...new Set(notes.flatMap((note) => note.tags))].sort()
  const row = (
    scope: Scope,
    symbol: string,
    tint: string,
    label: string,
    count?: number
  ) =>
    sidebarRow(h, {
      onPress: Message.Selected({ scope }),
      selected: Equal.equals(scope, model.scope),
      symbol,
      tint,
      label,
      count
    })
  return Glass(h, { props: { cornerRadius: 16, material: "sidebar" } }).style({ width: 210, margin: 8, marginRight: 0 })
    .children(
      // In line with the traffic lights, which sit inside the glass.
      WindowDragArea(h).style({
        height: titlebar - 16,
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 80
      }).children(
        button(h, "sidebar.left", "Hide sidebar", Message.ToggledSidebar(), true)
      ),
      h.view.style({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        marginHorizontal: 12,
        marginTop: 4,
        marginBottom: 10,
        paddingHorizontal: 8,
        height: 30,
        borderRadius: 8,
        backgroundColor: "rgba(255,255,255,0.1)"
      }).children(
        icon(h, "magnifyingglass", color.tertiary, 16),
        h.input.value(model.query).placeholder("Search trip notes...")
          .prop("placeholderTextColor", color.tertiary)
          .style({ flex: 1, fontSize: 13, color: color.text, padding: 0 })
          .on("input", ({ value }) => Message.Searched({ value }))
      ),
      vertical(h).children(
        h.view.style({ paddingHorizontal: 10, paddingBottom: 16 }).children(
          sidebarRow(h, {
            onPress: Message.ClickedQuickNote(),
            selected: false,
            symbol: "square.and.pencil",
            tint: color.text,
            label: "Quick Note"
          }),
          row(Scope.Inbox(), "tray", color.text, "Inbox"),
          row(Scope.Tasks(), "checklist", color.text, "Tasks", openTasks),
          row(Scope.Pinned(), "pin", color.text, "Pinned"),
          row(Scope.Archive(), "archivebox", color.text, "Archive"),
          sectionLabel(h, "Travel notebook"),
          ...notebooks.map((notebook) =>
            row(
              Scope.Notebook({ name: notebook.name }),
              notebook.symbol,
              notebook.color,
              notebook.name,
              notes.filter((n) => n.notebook === notebook.name).length
            )
          ),
          sectionLabel(h, "Tags"),
          ...tags.map((tag) =>
            row(
              Scope.Tag({ name: tag }),
              "tag",
              color.text,
              `#${tag}`,
              notes.filter((n) => n.tags.includes(tag)).length
            )
          )
        )
      )
    )
}

const sidebarRow = (h: H, options: {
  readonly onPress: Message
  readonly selected: boolean
  readonly symbol: string
  readonly tint: string
  readonly label: string
  readonly count?: number | undefined
}) =>
  Pressable(h, {
    onPress: options.onPress,
    props: { pressedStyle: { backgroundColor: "rgba(255,255,255,0.12)" } }
  }).key(options.label).style({
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: options.selected ? "rgba(255,255,255,0.2)" : "transparent"
  }).children(
    icon(h, options.symbol, options.tint),
    h.text.prop("numberOfLines", 1).style({
      flex: 1,
      fontSize: 14,
      color: color.text
    }).children(options.label),
    options.count === undefined || options.count === 0
      ? null
      : h.text.style({
        fontSize: 12,
        color: color.secondary,
        fontVariant: ["tabular-nums"]
      }).children(String(options.count))
  )

const sectionLabel = (h: H, text: string) =>
  h.text.key(text).style({
    fontSize: 11,
    fontWeight: "700",
    color: color.tertiary,
    paddingHorizontal: 8,
    paddingTop: 18,
    paddingBottom: 6
  }).children(text)

// Task list

const list = (h: H, model: Model, detailOpen: boolean) => {
  const query = model.query.trim().toLowerCase()
  const groups = model.notes
    .filter((note) => inScope(note, model.scope) && matches(note, query))
    .map((note) => ({
      note,
      tasks: note.tasks.filter((t) => visibleTask(model, t))
    }))
    .filter(({ tasks }) => model.filter === "All" || tasks.length > 0)
  return h.view.style({
    width: detailOpen ? (model.sidebar ? 340 : 470) : undefined,
    flex: detailOpen ? 0 : 1
  })
    .children(
      WindowDragArea(h).style({
        height: titlebar,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingLeft: model.sidebar ? 20 : 88,
        paddingRight: 12
      }).children(
        model.sidebar
          ? null
          : button(h, "sidebar.left", "Show sidebar", Message.ToggledSidebar(), true),
        h.text.prop("numberOfLines", 1).style({
          flexShrink: 1,
          fontSize: 17,
          fontWeight: "700",
          color: color.text
        }).children(scopeTitle(model.scope)),
        h.view.style({ flex: 1 }),
        segmented(h, model.filter),
        button(h, "ellipsis", model.showDone ? "Hide completed" : "Show completed", Message.ToggledDone())
      ),
      vertical(h).children(
        h.view.style({
          paddingHorizontal: 20,
          paddingTop: 8,
          paddingBottom: 24
        })
          .children(
            ...(groups.length === 0
              ? [
                h.text.key("empty").style({
                  fontSize: 14,
                  color: color.tertiary,
                  paddingTop: 40,
                  textAlign: "center"
                }).children(
                  query === "" ? "Nothing here" : "No matches"
                )
              ]
              : groups.map(({ note, tasks }) => group(h, model, note, tasks)))
          )
      )
    )
}

const group = (
  h: H,
  model: Model,
  note: Note,
  tasks: ReadonlyArray<Task>
) =>
  h.view.key(note.id).style({ marginBottom: 18 }).children(
    Pressable(h, {
      onPress: Message.Opened({ note: note.id }),
      props: { pressedStyle: { opacity: 0.7 } }
    }).style({
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingVertical: 8
    }).children(
      progress(h, note.tasks, 20),
      h.text.prop("numberOfLines", 1).style({
        flex: 1,
        fontSize: 16,
        fontWeight: "700",
        color: color.text
      }).children(note.title)
    ),
    ...(tasks.length === 0
      ? [
        h.text.key("excerpt").prop("numberOfLines", 2).style({
          fontSize: 13,
          lineHeight: 18,
          color: color.secondary,
          paddingLeft: 30
        }).children(
          note.tasks.length === 0
            ? note.body.filter((b) => b._tag !== "Tasks").map(blockText)
              .join(" ")
            : "All done"
        )
      ]
      : tasks.map((task) =>
        taskRow(h, model, note.id, task, {
          fontSize: 15,
          height: 40,
          badge: { text: color.accentText, fill: "rgba(108,178,255,0.18)" },
          onPress: Message.Opened({ note: note.id })
        })
      ))
  )

const segmented = (h: H, active: Filter) =>
  Segmented(h, {
    props: { segments: Filter.literals, selected: Filter.literals.indexOf(active), size: "large", tint: segmentTint },
    onChange: ({ index }) => Message.Filtered({ filter: Filter.literals[index]! })
  })

// Tasks, in the list and in the open note.

const taskRow = (
  h: H,
  model: Model,
  note: string,
  task: Task,
  options: {
    readonly fontSize: number
    readonly height: number
    readonly badge: { readonly text: string; readonly fill: string }
    readonly onPress?: Message | undefined
  }
) =>
  h.view.key(task.id).style({
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: options.height
  }).children(
    // Outside the Pressable, so a click on the checkbox reaches only it.
    Switch(h, {
      props: { checked: task.done, appearance: "checkbox" },
      onToggle: () => Message.Toggled({ note, task: task.id })
    }).prop("accessibilityLabel", task.text).style({ alignSelf: "center", width: 22, height: 22 }),
    Pressable(h, {
      onPress: options.onPress ?? Message.Toggled({ note, task: task.id })
    }).style({
      flexDirection: "row",
      alignItems: "center",
      flexShrink: 1,
      gap: 12,
      minHeight: options.height
    }).children(
      h.text.prop("numberOfLines", 1).style({
        flexShrink: 1,
        fontSize: options.fontSize,
        color: task.done ? color.done : color.text,
        textDecorationLine: task.done ? "line-through" : "none"
      }).children(task.text),
      task.due === null || task.done ? null : h.view.style({
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
        backgroundColor: options.badge.fill
      }).children(
        h.text.style({
          fontSize: options.fontSize - 3,
          fontWeight: "600",
          color: options.badge.text
        }).children(formatDue(task.due, model.today))
      )
    )
  )

// The open note

const detail = (h: H, model: Model, note: Note) => {
  const scale = textScales[model.textSize]!
  const size = (n: number) => Math.round(n * scale)
  const tasks = note.tasks.filter((t) => model.showDone || !t.done)
  const block = (block: Block, i: number) => {
    switch (block._tag) {
      case "Tasks":
        return h.view.key(`tasks-${i}`).style({ marginBottom: 36, gap: 2 })
          .children(
            h.text.style({
              fontSize: size(19),
              fontWeight: "700",
              color: color.text,
              marginBottom: 8
            }).children(block.title),
            ...tasks.map((task) =>
              taskRow(h, model, note.id, task, {
                fontSize: size(15),
                height: size(26),
                badge: { text: color.secondary, fill: color.fill }
              })
            ),
            h.view.style({
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              minHeight: size(26)
            }).children(
              h.view.style({
                width: 20,
                height: 20,
                borderRadius: 6,
                borderWidth: 1.5,
                borderStyle: "dashed",
                borderColor: color.tertiary
              }),
              h.input.key(note.id).value(model.draft).placeholder("Add a task")
                .prop("placeholderTextColor", color.tertiary)
                .style({
                  flex: 1,
                  fontSize: size(15),
                  color: color.text,
                  padding: 0
                })
                .on("input", ({ value }) => Message.ChangedDraft({ value }))
                .on("submit", ({ value }) => Message.AddedTask({ value }))
            )
          )
      case "Heading":
        return h.text.key(`heading-${i}`).style({
          fontSize: size(24),
          fontWeight: "700",
          color: color.text,
          marginTop: 12,
          marginBottom: 16
        }).children(block.text)
      case "Lead":
        return h.text.key(`lead-${i}`).style({
          fontSize: size(16),
          lineHeight: size(23),
          fontWeight: "700",
          color: color.text,
          marginBottom: 16
        }).children(block.text)
      case "Paragraph":
        return h.text.key(`paragraph-${i}`).style({
          fontSize: size(16),
          lineHeight: size(23),
          color: "rgba(255,255,255,0.88)",
          marginBottom: 24
        }).children(block.text)
    }
  }
  return h.view.style({
    flex: 1,
    backgroundColor: color.detail,
    borderTopLeftRadius: 14,
    borderBottomLeftRadius: 14,
    boxShadow: Css.boxShadow("-4px 0 24px rgba(0,0,0,0.25)")
  }).children(
    WindowDragArea(h).style({
      height: titlebar,
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 14,
      gap: 8
    }).children(
      button(h, "xmark", "Close", Message.Closed()),
      h.view.style({ flex: 1 }),
      buttonGroup(h, [
        { label: "Aa", onPress: Message.CycledSize() },
        {
          label: model.showDone ? "Hide completed" : "Show completed",
          symbol: "checklist",
          onPress: Message.ToggledDone()
        }
      ]),
      buttonGroup(h, [
        {
          label: "Toggle sidebar",
          symbol: "macwindow",
          onPress: Message.ToggledSidebar()
        },
        {
          label: note.pinned ? "Unpin" : "Pin",
          symbol: note.pinned ? "pin.fill" : "pin",
          onPress: Message.ToggledPin()
        }
      ])
    ),
    vertical(h).children(
      h.view.style({
        paddingHorizontal: 40,
        paddingTop: 36,
        paddingBottom: 48,
        maxWidth: 760
      }).children(
        h.view.style({
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          marginBottom: 32
        }).children(
          progress(h, note.tasks, size(26)),
          h.text.style({
            flexShrink: 1,
            fontSize: size(30),
            fontWeight: "800",
            color: color.text
          }).children(note.title)
        ),
        ...note.body.map(block)
      )
    )
  )
}
