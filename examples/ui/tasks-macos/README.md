# Tasks for macOS

A three-pane notes and tasks app on [react-native-macos](https://github.com/microsoft/react-native-macos) 0.83: notebooks and tags in a Liquid Glass sidebar, the tasks of the notes they select, and the open note.

## Running

The commands run from this directory after `pnpm install` at the repository root, with Xcode and CocoaPods installed.

```sh
pnpm pods     # pod install in macos/
pnpm macos    # react-native run-macos: builds the Debug app, starts Metro and launches it
```

In the Nix development shell, put Apple's tools on the path and clear the compiler overrides before building:

```sh
export PATH="/usr/bin:$PATH"
unset CC CXX LD AR NM RANLIB SDKROOT
```

The sidebar, SF Symbols, progress indicators and interactive controls come from `@effect/ui-native/kit`. The SwiftUI window uses `EffectUIWindow` for its glass backdrop, toolbar and text field blur.

## What to check

- The sidebar is glass, and the desktop shows through the window behind the task list.
- Clicking a checkbox, or a task's text in the note, completes the task in both the list and the note. The sidebar's Tasks count and the notes' progress pies follow. In an inactive window the first click on a checkbox only activates it, as in other Mac apps.
- All, Today and Upcoming filter the list by due date. Notebooks, tags, Inbox, Pinned and Archive select which notes it shows, and the search field narrows them.
- Quick Note adds a note to the Inbox and opens it. Typing in "Add a task" and pressing Return adds a task.
- The list's ⋯ button and the note's checklist button hide completed tasks. Aa cycles the text size, the window button hides the sidebar, and the pin button pins the note.
- Dragging an empty part of a header row moves the window, and double clicking follows the macOS title bar setting.
