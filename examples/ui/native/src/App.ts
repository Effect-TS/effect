// Keep exports component-only so Fast Refresh preserves state.
import {
  Animation,
  Image,
  LayoutAnimation,
  Link,
  Pan,
  Pressable,
  Stack,
  StackSwipe,
  StackTransition,
  VirtualView
} from "@effect/ui-native/kit"
import * as Native from "@effect/ui-native/Native"
import * as Effect from "effect/Effect"
import { pipe } from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as Router from "effect/ui/Router"
import * as RouterStack from "effect/ui/RouterStack"
import * as UiSchema from "effect/ui/UiSchema"
import mark from "./assets/mark.png"
import { ControlsDemo } from "./ControlsDemo.ts"
import { ListDemo } from "./ListDemo.ts"
import { AppRoute } from "./routes.ts"

const Rect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number
})

const Message = UiSchema.TaggedEnum({
  ClickedDecrement: {},
  ClickedIncrement: {},
  ClickedReset: {},
  ChangedName: { value: Schema.String },
  ChangedNotes: { value: Schema.String },
  ClickedAdd: {},
  SelectedItem: { item: Schema.String },
  HoveredItem: { item: Schema.String },
  Pointed: { pointer: Schema.String },
  Dragged: { dx: Schema.Number },
  Dropped: {},
  CancelledDrag: {},
  ToggledVirtual: {},
  ToggledList: {},
  ToggledControls: {},
  JumpedFar: {},
  ModeChanged: {
    id: Schema.String,
    mode: Schema.Literals(["visible", "prerender", "hidden"]),
    rect: Rect
  }
})

const virtualScroll = Native.ref("virtualScroll")

const ScrollFar = Command.make(
  "ScrollFar",
  {},
  () =>
    Renderer.Refs.use((refs) =>
      Effect.flatMap(refs.lookup(virtualScroll), (node) =>
        Option.isNone(node)
          ? Effect.succeed(Component.noop)
          : Native.Host.useSync((host) => {
            host.scrollTo(node.value, 0, 20_000, false)
            return Component.noop
          }))
    )
)

const virtualRows = Array.from({ length: 300 }, (_, i) => String(i + 1))

const button = {
  backgroundColor: "#111827",
  paddingHorizontal: 20,
  paddingVertical: 12,
  borderRadius: 8
} as const

const label = { color: "white", fontSize: 18, textAlign: "center" } as const

const rowButton = { ...button, flexGrow: 1, paddingHorizontal: 8 } as const

const rowLabel = { ...label, fontSize: 16 } as const

const field = {
  borderWidth: 1,
  borderColor: "#9ca3af",
  borderRadius: 8,
  padding: 8
} as const

const pressable = (
  h: Native.H<typeof Message.Type>,
  message: typeof Message.Type,
  text: string,
  box: Native.ViewStyle = button,
  textStyle: Native.TextStyle = label
) =>
  Pressable(h, {
    onPress: message,
    props: {
      pressedStyle: { backgroundColor: "#374151" },
      android_ripple: { color: "#ffffff40" }
    }
  })
    .style(box)
    .children(
      h.text
        .style(textStyle)
        .children(text)
    )

export const Home = Native.component({
  name: "Home",
  props: Schema.Struct({ backdrop: Schema.Boolean, apple: Schema.Boolean }),
  model: Schema.Struct({
    count: Schema.Number,
    name: Schema.String,
    notes: Schema.String,
    items: Schema.Array(Schema.String),
    selected: Schema.String,
    hovered: Schema.String,
    pointer: Schema.String,
    // The handle's offset while dragged, and where it was last dropped.
    dragged: Schema.Number,
    dropped: Schema.Number,
    showVirtual: Schema.Boolean,
    showList: Schema.Boolean,
    showControls: Schema.Boolean,
    hidden: Schema.Record(Schema.String, Rect)
  }),
  message: Message
}).make({
  init: () => ({
    count: 0,
    name: "",
    notes: "",
    items: [],
    selected: "",
    hovered: "",
    pointer: "",
    dragged: 0,
    dropped: 0,
    showVirtual: false,
    showList: false,
    showControls: false,
    hidden: {}
  }),
  update: {
    ClickedDecrement: ($) => $.evolve({ count: (count) => count - 1 }),
    ClickedIncrement: ($) => $.evolve({ count: (count) => count + 1 }),
    ClickedReset: ($) => $.evolve({ count: 0, name: "", notes: "" }),
    ChangedName: ($, { value }) => $.evolve({ name: value }),
    ChangedNotes: ($, { value }) => $.evolve({ notes: value }),
    ClickedAdd: ($) =>
      $.evolve({
        items: (
          items
        ) => [
          ...items,
          `Item ${items.length + 1}: ${$.model.name || "stranger"}`
        ]
      }).viewTransition([LayoutAnimation.easeInEaseOut]),
    SelectedItem: ($, { item }) => $.evolve({ selected: item }),
    HoveredItem: ($, { item }) => $.evolve({ hovered: item }),
    Pointed: ($, { pointer }) => $.evolve({ pointer }),
    Dragged: ($, { dx }) => $.evolve({ dragged: $.model.dropped + dx }),
    Dropped: ($) => $.evolve({ dropped: $.model.dragged }),
    CancelledDrag: ($) => $.evolve({ dragged: $.model.dropped }),
    ToggledVirtual: ($) =>
      $.evolve({ showVirtual: (show) => !show, hidden: () => ({}) }),
    ToggledList: ($) => $.evolve({ showList: (show) => !show }),
    ToggledControls: ($) => $.evolve({ showControls: (show) => !show }),
    JumpedFar: ($) => $.run(ScrollFar.make()),
    ModeChanged: ($, { id, mode, rect }) =>
      $.evolve({
        hidden: (hidden) => {
          if (mode === "hidden") return { ...hidden, [id]: rect }
          if (!(id in hidden)) return hidden
          const next = { ...hidden }
          delete next[id]
          return next
        }
      })
  },
  view: (h, model) => {
    const backgroundColor = h.props.backdrop ? undefined : "white"
    if (model.showList) {
      return h.view
        .style({ flex: 1, paddingTop: 48, backgroundColor })
        .children(
          h.view
            .style({
              paddingHorizontal: 12,
              paddingBottom: 8,
              alignItems: "flex-start"
            })
            .children(pressable(h, Message.ToggledList(), "Back")),
          ListDemo(h, {})
        )
    }
    if (model.showControls) {
      return h.view
        .style({ flex: 1, paddingTop: 48, backgroundColor })
        .children(
          h.view
            .style({ paddingHorizontal: 12, alignItems: "flex-start" })
            .children(pressable(h, Message.ToggledControls(), "Back")),
          ControlsDemo(h, { props: { apple: h.props.apple } })
        )
    }
    if (model.showVirtual) {
      const rendered = virtualRows.length - Object.keys(model.hidden).length
      return h.view
        .style({
          flex: 1,
          paddingTop: 48,
          backgroundColor
        })
        .children(
          h.view
            .style({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              paddingBottom: 12,
              gap: 8
            })
            .children(
              pressable(h, Message.ToggledVirtual(), "Back"),
              pressable(h, Message.JumpedFar(), "Jump"),
              h.text
                .style({ fontSize: 13, color: "#374151", flex: 1 })
                .children(`${rendered}/${virtualRows.length} rendered`)
            ),
          h.scroll
            .ref(virtualScroll)
            .style({ flex: 1 })
            .children(
              ...virtualRows.map((row) =>
                VirtualView(h, {
                  hidden: model.hidden[row],
                  children: () =>
                    h.view
                      .style({
                        height: 92,
                        marginHorizontal: 16,
                        marginVertical: 4,
                        padding: 16,
                        borderRadius: 10,
                        backgroundColor: "#f3f4f6",
                        justifyContent: "center"
                      })
                      .children(
                        h.text
                          .style({
                            fontSize: 18,
                            fontWeight: "bold",
                            color: "#111827"
                          })
                          .children(`Row ${row}`)
                      )
                })
                  .key(row)
                  .on("modeChange", ({ mode, targetRect }) =>
                    Message.ModeChanged({ id: row, mode, rect: targetRect }))
              )
            )
        )
    }
    const list = h.id("list")
    const scrolled = Animation.scroll(list, "y")
    const pointed = (event: string) => (p: Native.ClickPayload) =>
      Message.Pointed({
        pointer: p.pointerId === undefined
          ? `${event} without a pointer`
          : `${p.pointerType} ${event} at ${Math.round(p.x)}, ${
            Math.round(p.y)
          }`
      })
    const screen = h.view
      .style({
        flex: 1,
        paddingTop: 64,
        paddingHorizontal: 24,
        gap: 20,
        backgroundColor
      })
      .on("pointerDown", pointed("down"))
      .on("pointerUp", pointed("up"))
      .on("pointerMove", pointed("move"))
      .on("click", pointed("click"))
    return screen.children(
      h.view
        .style({
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 12
        })
        .children(
          Image(h, { source: mark }),
          h.text
            .style({
              fontSize: 64,
              fontWeight: "bold",
              color: "#1f2937",
              textAlign: "center"
            })
            .children(String(model.count))
        ),
      h.view
        .style({ flexDirection: "row", justifyContent: "center", gap: 16 })
        .children(
          pressable(h, Message.ClickedDecrement(), "-"),
          pressable(h, Message.ClickedReset(), "Reset"),
          pressable(h, Message.ClickedIncrement(), "+")
        ),
      h.view
        .style({ flexDirection: "row", gap: 12 })
        .children(
          h.input
            .value(model.name)
            .placeholder("Your name")
            .style({ ...field, flex: 1, fontSize: 18 })
            .on("input", ({ value }) => Message.ChangedName({ value })),
          pressable(h, Message.ClickedAdd(), "Add to list")
        ),
      // Keep navigation above Notes: only the list scrolls, and larger text can wrap this row.
      h.view
        .style({ flexDirection: "row", flexWrap: "wrap", gap: 12 })
        .children(
          pressable(
            h,
            Message.ToggledVirtual(),
            "Virtual list",
            rowButton,
            rowLabel
          ),
          pressable(h, Message.ToggledList(), "Long list", rowButton, rowLabel),
          pressable(
            h,
            Message.ToggledControls(),
            "Controls",
            rowButton,
            rowLabel
          ),
          Link(h, { href: AppRoute.About.href() })
            .style(rowButton)
            .children(
              h.text
                .style(rowLabel)
                .children("About")
            )
        ),
      h.input
        .value(model.notes)
        .placeholder("Notes")
        .prop("multiline", true)
        .style({ ...field, minHeight: 72, fontSize: 16 })
        .on("input", ({ value }) => Message.ChangedNotes({ value })),
      Pan(h, {
        onMove: ({ dx }) => Message.Dragged({ dx }),
        onEnd: Message.Dropped(),
        onCancel: Message.CancelledDrag(),
        props: { axis: "x" }
      })
        .style({
          left: model.dragged,
          alignSelf: "flex-start",
          padding: 12,
          borderRadius: 8,
          backgroundColor: "#e5e7eb"
        })
        .children(
          h.text
            .style({ fontSize: 16 })
            .children("Drag me")
        ),
      h.text
        .style({ fontSize: 18, color: "#374151" })
        .children(
          "Hello, ",
          h.text
            .style({ fontWeight: "bold" })
            .children(model.name || "stranger")
        ),
      h.text
        .style({ fontSize: 16, color: "#374151" })
        .children(
          model.selected === "" ? "Tap an item" : `Selected ${model.selected}`,
          model.hovered === "" ? "" : `, hovering ${model.hovered}`,
          model.pointer === "" ? "" : `\nPointer: ${model.pointer}`
        ),
      h.view
        .style({ flex: 1 })
        .children(
          h.text
            .style({ fontSize: 14, color: "#6b7280", paddingVertical: 8 })
            .children(`${model.items.length} items`),
          pipe(
            h.view.style({ height: 1, backgroundColor: "#d1d5db" }),
            Animation.style({
              opacity: Animation.interpolate(scrolled, [0, 24], [0, 1], "clamp")
            })
          ),
          pipe(h.scroll.style({ flex: 1 }), Animation.source(list)).children(
            ...model.items.map((item) =>
              Pressable(h, {
                onPress: Message.SelectedItem({ item }),
                onHoverIn: Message.HoveredItem({ item }),
                onHoverOut: Message.HoveredItem({ item: "" }),
                props: { pressedStyle: { backgroundColor: "#f3f4f6" } }
              })
                .key(item)
                .style({ paddingVertical: 8 })
                .children(
                  h.text
                    .style({ fontSize: 16, color: "#111827" })
                    .children(item)
                )
            )
          )
        )
    )
  }
})

const AboutMessage = UiSchema.TaggedEnum({ PressedBack: {} })

export const About = Native.component({
  name: "About",
  props: Schema.Struct({ backdrop: Schema.Boolean }),
  model: Schema.Null,
  message: AboutMessage
}).make({
  init: () => null,
  // Android Back and the iOS edge swipe go back too; macOS has only this.
  update: {
    PressedBack: ($) =>
      $.run(
        Router.Back
          .make()
          .pipe(Command.asNoop)
      )
  },
  view: (h) =>
    h.view
      .style({
        flex: 1,
        paddingTop: 64,
        paddingHorizontal: 24,
        gap: 16,
        backgroundColor: h.props.backdrop ? undefined : "white"
      })
      .children(
        h.text
          .style({ fontSize: 32, fontWeight: "bold", color: "#1f2937" })
          .children("About"),
        h.text
          .style({ fontSize: 18, color: "#374151" })
          .children(
            "A second screen, over the first. Back returns to it, and keeps its count."
          ),
        Pressable(h, {
          onPress: AboutMessage.PressedBack(),
          props: { pressedStyle: { backgroundColor: "#374151" } }
        })
          .style({ ...button, alignSelf: "flex-start" })
          .children(
            h.text
              .style(label)
              .children("Back")
          )
      )
})

const AppMessage = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) }
})

export const App = Native.component({
  name: "App",
  props: Schema.Struct({
    stack: RouterStack.Stack(AppRoute),
    backdrop: Schema.Boolean,
    // iOS or macOS, which have the app's own native views.
    apple: Schema.Boolean
  }),
  model: RouterStack.Stack(AppRoute),
  message: AppMessage
}).make({
  init: ($) => $.props.stack,
  update: {
    Navigated: ($, { navigation }) =>
      $.set(RouterStack.follow(AppRoute, $.model, navigation))
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(
      AppRoute,
      model,
      (navigation) => AppMessage.Navigated({ navigation })
    )
  ],
  view: (h, stack) =>
    Stack(h, {
      entries: stack,
      screen: (s, { route }): Native.NoTextInput<never, Router.Services> =>
        AppRoute.match(route, {
          Home: () =>
            Home(s, {
              key: "home",
              props: { backdrop: h.props.backdrop, apple: h.props.apple }
            }),
          About: () =>
            About(s, { key: "about", props: { backdrop: h.props.backdrop } })
        }),
      transition: StackTransition.slide({ swipeBack: StackSwipe.swipeBack() })
    })
})
