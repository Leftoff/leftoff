// Leftoff plugin MCP server entry (stdio). Same server as `node .handoff/leftoff.mjs mcp`.
// Claude Code may start a plugin server with a cwd outside the project, so prefer
// CLAUDE_PROJECT_DIR when it is set.
import { findProjectRoot, runMcp } from './mcp.mjs'

const start = process.env.CLAUDE_PROJECT_DIR || process.cwd()
process.exitCode = await runMcp(findProjectRoot(start))
