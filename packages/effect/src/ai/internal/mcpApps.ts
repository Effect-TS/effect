/**
 * Constants of the MCP Apps extension (SEP-1865), shared by the client, the
 * server and the public `McpApps` module.
 */

/**
 * @internal
 */
export const EXTENSION_ID = "io.modelcontextprotocol/ui"

/**
 * @internal
 */
export const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app"

/**
 * Key of the `McpApps.ToolUi` annotation. `McpServer` reads the annotation by
 * key because `McpApps` imports `McpServer`.
 *
 * @internal
 */
export const TOOL_UI_KEY = "effect/ai/McpApps/ToolUi"
