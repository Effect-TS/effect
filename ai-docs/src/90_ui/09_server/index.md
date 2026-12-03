---
title: "Server rendering Effect UI apps"
description: "Server rendering, hydration and Markdown pages with component islands."
---

The same components render on the server and hydrate in the browser, adopting
the server's DOM, Models and query results. For Vite setup and
`ssr.noExternal`, see the `effect/ui/html/HtmlServerVite` module docs.

`effect/ui` runs development checks and the hot-reload runtime unless
`NODE_ENV` is `production` or `effect` resolves with the `production` import
condition. Start a production server with `NODE_ENV=production`, so it renders
what the production client renders. Only the condition drops the development
code from a bundle. The `HtmlServerVite` module docs list which tools set it.
