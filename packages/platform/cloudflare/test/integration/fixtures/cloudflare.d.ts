// Use the module types here to keep Workers globals out of the shared Node test project.
declare module "cloudflare:workers" {
  import { CloudflareWorkersModule } from "@cloudflare/workers-types"
  export import DurableObject = CloudflareWorkersModule.DurableObject
}
