import { MSSQLServerContainer } from "@testcontainers/mssqlserver"
import type { TestProject } from "vitest/node"

declare module "vitest" {
  export interface ProvidedContext {
    readonly mssqlServer: {
      readonly server: string
      readonly port: number
      readonly username: string
      readonly password: string
    }
  }
}

// One server for every integration file, including the cluster storage suites
// of @effect/platform-node. Each MssqlDatabase.layer build creates its own
// database on it, so files can run in parallel.
export default async function setup(project: TestProject) {
  // Vitest sets up projects one at a time; a later one reuses the server.
  if (project.getProvidedContext().mssqlServer !== undefined) return
  const container = await new MSSQLServerContainer("mcr.microsoft.com/mssql/server:2022-latest")
    .acceptLicense()
    .withEnvironment({ MSSQL_MEMORY_LIMIT_MB: "2048" })
    .start()
  project.vitest.provide("mssqlServer", {
    server: container.getHost(),
    port: container.getPort(),
    username: container.getUsername(),
    password: container.getPassword()
  })
  return () => container.stop().then(() => undefined)
}
