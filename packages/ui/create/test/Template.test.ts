import { describe, expect, it } from "@effect/vitest"
import * as Template from "../src/Template.ts"

const template: Template.Template = {
  name: "counter",
  description: "A counter",
  target: "web",
  start: "dev",
  files: {
    "package.json": JSON.stringify({ name: "counter", private: true, scripts: { dev: "vite" } }),
    "src/main.ts": "export {}\n",
    "public/icon.png": { base64: "AAEC" }
  }
}

describe("Template", () => {
  it("detects the package manager from npm_config_user_agent", () => {
    expect(Template.detectPackageManager("pnpm/11.20.0 npm/? node/v26.13.0 linux x64")).toBe("pnpm")
    expect(Template.detectPackageManager("bun/1.3.0 npm/? node/v24.3.0 darwin arm64")).toBe("bun")
    expect(Template.detectPackageManager("deno/2.5.0")).toBeUndefined()
    expect(Template.detectPackageManager(undefined)).toBeUndefined()
  })

  it("names the package after the directory", () => {
    expect(Template.packageName("My App")).toBe("my-app")
    expect(Template.packageName(".hidden_app")).toBe("hidden_app")
    expect(Template.packageName("...")).toBe("effect-ui-app")
  })

  it("runs scripts the way each package manager expects", () => {
    expect(Template.runScript("pnpm", "dev")).toBe("pnpm dev")
    expect(Template.runScript("yarn", "dev")).toBe("yarn dev")
    expect(Template.runScript("npm", "dev")).toBe("npm run dev")
    expect(Template.runScript("bun", "dev")).toBe("bun run dev")
  })

  it("renames the package and keeps the other files", () => {
    const files = Template.render(template, { name: "my-app", packageManager: "npm" })
    expect(JSON.parse(files["package.json"] as string)).toEqual({
      name: "my-app",
      private: true,
      scripts: { dev: "vite" }
    })
    expect(files["src/main.ts"]).toBe("export {}\n")
    expect(files["public/icon.png"]).toEqual({ base64: "AAEC" })
    expect(Object.keys(files).sort()).toEqual(["package.json", "public/icon.png", "src/main.ts"])
  })

  it("adds the config each package manager needs", () => {
    expect(Template.render(template, { name: "a", packageManager: "pnpm" })["pnpm-workspace.yaml"]).toContain(
      "dprint: false"
    )
    expect(Template.render(template, { name: "a", packageManager: "yarn" })[".yarnrc.yml"]).toBe(
      "nodeLinker: node-modules\n"
    )
    expect(Object.keys(Template.render(template, { name: "a", packageManager: "bun" }))).toHaveLength(3)
  })
})
