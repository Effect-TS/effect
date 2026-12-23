---
"effect": patch
---

Add `HtmlServer.renderToStream` and a `deadline` option to `HtmlServerHttp.layerHttp`, which send the results of queries that miss the server render's budget in the same response instead of fetching them again in the browser.
