import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { SearchPosts } from "../queries/SearchPosts.ts"

export const PostSearchMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { search: Schema.String }
})

export const PostSearch = Html.component({
  name: "PostSearch",
  model: Schema.Struct({ search: Schema.String }),
  message: PostSearchMessage,
  queries: {
    posts: {
      query: SearchPosts,
      // The query's args, derived from the Model when it changes.
      args: ({ model }) => ({ search: model.search }),
      // New args wait this long before they fetch, and newer args
      // restart the wait. A fresh cached result is shown at once.
      debounce: "300 millis"
    }
  }
})
  .make({
    init: () => ({ search: "" }),
    update: {
      UpdatedSearch: ($, { search }) => $.evolve({ search })
    },
    view: (h, model) =>
      h.div.children(
        h.input
          .attr("aria-label", "Search posts")
          .value(model.search)
          .on("input", ({ value }) =>
            PostSearchMessage.UpdatedSearch({ search: value })),
        AsyncResult.match(h.queries.posts, {
          onInitial: () =>
            h.p.children("Loading posts"),
          onFailure: () => h.p.children("Could not load posts"),
          // waiting covers both a refetch and a changed search, including debounce.
          onSuccess: ({ value, waiting }) =>
            h.ul
              .attr("aria-busy", `${waiting}`)
              .children(
                value.map((post) =>
                  h.li
                    .key(post.id)
                    .children(post.title)
                )
              )
        })
      )
    // SearchPosts.layer needs PostsApi, which the app provides.
  })
  .pipe(Component.provide(SearchPosts.layer))
