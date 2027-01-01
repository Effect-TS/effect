---
title: "Server rendering Effect UI apps"
description: "Server rendering, hydration, Markdown pages with component islands, highlighted search excerpts and syntax-highlighted code."
---

The same components render on the server and hydrate in the browser, adopting
the server's DOM, Models and query results. For Vite setup and
`ssr.noExternal`, see the `effect/ui/html/HtmlServerVite` module docs.

Start a production server with `NODE_ENV=production` so it skips the
development checks, as the production client does. To drop their code from a
bundle, see development mode in the `HtmlServerVite` module docs.
