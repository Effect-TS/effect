import * as Schema from "effect/Schema"

export const Task = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  done: Schema.Boolean,
  // An ISO date, such as "2026-06-12".
  due: Schema.NullOr(Schema.String)
})

export type Task = typeof Task.Type

export const Block = Schema.Union([
  Schema.TaggedStruct("Tasks", { title: Schema.String }),
  Schema.TaggedStruct("Heading", { text: Schema.String }),
  Schema.TaggedStruct("Lead", { text: Schema.String }),
  Schema.TaggedStruct("Paragraph", { text: Schema.String })
])

export type Block = typeof Block.Type

export const Note = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  notebook: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  tasks: Schema.Array(Task),
  body: Schema.Array(Block)
})

export type Note = typeof Note.Type

export const notebooks = [
  { name: "Itineraries", symbol: "map", color: "#6ee7a0" },
  { name: "Naples", symbol: "sun.max", color: "#fcd34d" },
  { name: "Cinque Terre", symbol: "water.waves", color: "#7dd3d8" },
  { name: "Turin", symbol: "tram", color: "#f0abfc" },
  { name: "Mont Blanc", symbol: "mountain.2", color: "#f5f5f5" },
  { name: "Milan", symbol: "building.columns", color: "#fb7185" },
  { name: "Zermatt", symbol: "snowflake", color: "#93c5fd" }
] as const

export const isoDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec"
]

export const formatDue = (due: string, today: string) => {
  if (due === today) return "Today"
  const [, month, day] = due.split("-")
  return `${months[Number(month) - 1]} ${Number(day)}`
}

const addDays = (today: Date, days: number) =>
  isoDate(
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + days)
  )

export const note = (
  fields: Pick<Note, "id" | "title" | "notebook" | "tags"> & Partial<Note>
): Note => ({ pinned: false, archived: false, tasks: [], body: [], ...fields })

export const task = (
  id: string,
  text: string,
  done: boolean,
  due: string | null = null
): Task => ({ id, text, done, due })

// Due dates are relative to the day the app starts, so Today and Upcoming
// always have something in them.
export const seed = (today: Date): ReadonlyArray<Note> => [
  note({
    id: "naples",
    title: "Postcards from Naples",
    notebook: "Naples",
    tags: ["food", "journal"],
    tasks: [
      task("naples-1", "Post the cards from the old town", true),
      task("naples-2", "Develop the roll from the bay", true),
      task(
        "naples-3",
        "Paste the ferry tickets into the journal",
        false,
        addDays(today, 0)
      ),
      task("naples-4", "Write down Rosa's pasta recipe", true)
    ],
    body: [
      { _tag: "Tasks", title: "Loose ends" },
      { _tag: "Heading", text: "The last morning" },
      {
        _tag: "Paragraph",
        text:
          "Coffee standing up at the bar, then the long walk down Spaccanapoli with the cards in my bag. Rosa wrote the recipe on the back of a receipt, which I will lose if I don't copy it tonight."
      }
    ]
  }),
  note({
    id: "alps",
    title: "From Naples to the Alps",
    notebook: "Itineraries",
    tags: ["rail", "hiking"],
    pinned: true,
    tasks: [
      task("alps-1", "Book a room in Levanto", true),
      task("alps-2", "Choose the train to Turin", true),
      task("alps-3", "Reserve a bunk near Courmayeur", false),
      task(
        "alps-4",
        "Pack the Tour du Mont Blanc map",
        false,
        addDays(today, 3)
      ),
      task("alps-5", "Find a small hotel in Milan", false, addDays(today, 5)),
      task(
        "alps-6",
        "Save the train times to Zermatt",
        false,
        addDays(today, 7)
      )
    ],
    body: [
      { _tag: "Tasks", title: "Before we go" },
      { _tag: "Heading", text: "The route" },
      {
        _tag: "Lead",
        text: "Last time I went south for Naples. This summer I'm taking the slow way north."
      },
      {
        _tag: "Paragraph",
        text:
          "First, a few days by the water in Cinque Terre. Then Turin for the market at Porta Palazzo, and Courmayeur for a stretch of the Tour du Mont Blanc. I'm saving Milan for the journey east and Zermatt for the last few days. No plans for the final morning except a window seat."
      },
      { _tag: "Heading", text: "First stop" },
      {
        _tag: "Paragraph",
        text:
          "Cinque Terre. I'm looking for a room in Levanto so I can leave the bag behind. One day for the villages by train, one for a walk, and a spare afternoon for whichever beach I want to go back to."
      },
      { _tag: "Heading", text: "Into the mountains" },
      {
        _tag: "Paragraph",
        text:
          "From Turin the valley train climbs to Aosta, and a bus does the rest. Two nights in a rifugio above Courmayeur, then down to Milan with tired legs and a full camera roll."
      }
    ]
  }),
  note({
    id: "cinque-terre",
    title: "Five villages, one bag",
    notebook: "Cinque Terre",
    tags: ["coast", "rail", "hiking"],
    body: [{
      _tag: "Paragraph",
      text:
        "The regional train stops at every village, so a day ticket and a swimsuit is all it takes. The coast path from Monterosso to Vernazza is the one to walk early, before the boats arrive."
    }]
  }),
  note({
    id: "turin",
    title: "Porta Palazzo on Saturday",
    notebook: "Turin",
    tags: ["food", "markets", "rail"],
    body: [{
      _tag: "Paragraph",
      text:
        "The biggest open market in Europe, they say. Go hungry, bring cash, and finish with a bicerin at the café across the square."
    }]
  }),
  note({
    id: "mont-blanc",
    title: "Nights in the rifugi",
    notebook: "Mont Blanc",
    tags: ["hiking", "hut-nights"],
    body: [{
      _tag: "Paragraph",
      text:
        "Sheet sleeping bag, earplugs and a headtorch. Dinner is at seven whether you're ready or not, and breakfast comes with a view of the glacier."
    }]
  }),
  note({
    id: "milan",
    title: "A spare day in Milan",
    notebook: "Milan",
    tags: ["rail"],
    body: [{
      _tag: "Paragraph",
      text: "Leave the bag at Centrale, walk to the Duomo roof, and catch the evening train north."
    }]
  }),
  note({
    id: "zermatt",
    title: "Last stop, Zermatt",
    notebook: "Zermatt",
    tags: ["hut-nights"],
    body: [{
      _tag: "Paragraph",
      text:
        "No cars, one long street, and the Matterhorn at the end of it. A night at the Hörnli hut if the weather holds."
    }]
  }),
  note({
    id: "lisbon",
    title: "Lisbon, last spring",
    notebook: null,
    tags: [],
    archived: true,
    body: [{
      _tag: "Paragraph",
      text: "Tram 28 at dawn before the queues, and custard tarts still warm from the oven in Belém."
    }]
  })
]
