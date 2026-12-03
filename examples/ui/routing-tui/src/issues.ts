export interface Issue {
  readonly id: number
  readonly title: string
  readonly body: string
}

export const issues: ReadonlyArray<Issue> = [
  {
    id: 1,
    title: "Crash on start",
    body: "The app exits before the first frame when TERM is unset."
  },
  {
    id: 2,
    title: "Slow search",
    body: "Searching 10k rows takes a second on every key."
  },
  {
    id: 3,
    title: "Resize flicker",
    body: "The border redraws twice when the terminal shrinks."
  },
  {
    id: 4,
    title: "Paste drops newlines",
    body: "A bracketed paste into the editor joins its lines."
  },
  {
    id: 5,
    title: "Wrong title",
    body: "The window title still names the last page after Back."
  },
  { id: 6, title: "Mouse wheel", body: "The list ignores the wheel in tmux." }
]
