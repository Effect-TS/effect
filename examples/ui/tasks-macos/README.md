# Tasks for macOS

A notes and tasks app built with `@effect/ui-native/kit` on [react-native-macos](https://github.com/microsoft/react-native-macos) 0.83. Its three panes show notebooks and tags, matching notes and tasks, and the open note.

## Run the app

Install Xcode and CocoaPods, then run `pnpm install` at the repository root.

In the Nix development shell, put Apple's tools on the path and clear the compiler overrides before building:

```sh
export PATH="/usr/bin:$PATH"
unset CC CXX LD AR NM RANLIB SDKROOT
```

From this directory, install the pods and launch the app:

```sh
pnpm pods
pnpm macos
```

`pnpm macos` builds and launches the Debug app and starts Metro. The SwiftUI window uses `EffectUIWindow` for its glass backdrop, toolbar and text field blur.

## Check native interactions

- The sidebar is glass, and the desktop shows through the window behind the task list.
- Clicking a checkbox, or a task's text in the note, toggles completion in both the list and the note. The sidebar's Tasks count and the notes' progress indicators update too.
- Today shows tasks due today or earlier; Upcoming shows tasks due after today. All includes tasks without due dates. The filters refresh at local midnight and when the app becomes active.
- Notebooks, tags, Inbox, Pinned and Archive select notes. Search matches note titles, body text and task text.
- Pressing Escape or clicking outside the search field ends editing.
- Quick Note adds a note to the Inbox and opens it. Typing in "Add a task" and pressing Return adds a task.
- The list's ⋯ button and the note's checklist button toggle completed tasks. Aa cycles the text size, the window button toggles the sidebar, and the pin button toggles the note's pin.
- Dragging an empty part of a header row moves the window, and double clicking follows the macOS title bar setting.
