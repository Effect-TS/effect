import { Schema } from "effect"

export const Post = Schema.Struct({
  id: Schema.String,
  title: Schema.String
})
export type Post = typeof Post.Type
