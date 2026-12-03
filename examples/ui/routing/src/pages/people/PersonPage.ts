import { findPerson } from "#domain/Person"
import { Option } from "effect"
import type { Html } from "effect/ui/html"
import { AppRoute } from "../../routes.ts"

const Detail = <M>(h: Html.H<M>, label: string, value: string) =>
  h.div.children(
    h.h2
      .class("text-sm font-medium text-gray-500 uppercase tracking-wide")
      .children(label),
    h.p
      .class("text-lg text-gray-900 mt-1")
      .children(value)
  )

export const PersonPage = <M>(h: Html.H<M>, personId: number) =>
  Option.match(findPerson(personId), {
    onNone: () =>
      h.div.children(
        h.h2
          .class("text-4xl font-bold text-red-600 mb-6")
          .children("Person Not Found"),
        h.p
          .class("text-lg text-gray-600 mb-4")
          .children(`No person found with ID: ${personId}`),
        h.a
          .attr("href", AppRoute.People.href())
          .class("text-blue-500 hover:underline")
          .children("← Back to People")
      ),
    onSome: (person) =>
      h.div.children(
        h.a
          .attr("href", AppRoute.People.href())
          .class("text-blue-500 hover:underline mb-4 inline-block")
          .children("← Back to People"),
        h.article.children(
          h.h2
            .class("text-4xl font-bold text-gray-800 mb-6")
            .children(person.name),
          h.div
            .class("bg-gray-50 border border-gray-200 rounded-lg p-6")
            .children(
              h.div
                .class("grid grid-cols-2 gap-4")
                .children(
                  Detail(h, "ID", String(person.id)),
                  Detail(h, "Role", person.role)
                )
            )
        )
      )
  })
