import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { agentsSection } from '../src/lib/copy.js'

const mcpSource = fs.readFileSync(new URL('../src/hook/mcp.js', import.meta.url), 'utf8')
const tools = [...mcpSource.matchAll(/^\s{4}name: '(leftoff_[a-z]+)'/gm)].map((match) => match[1])

test('the MCP server has six tools, and the README and the AGENTS.md section name every one', () => {
  assert.equal(tools.length, 6)
  assert.ok(tools.includes('leftoff_search'))
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const mcpLine = readme.split('\n').find((line) => line.includes('speaks MCP on stdin and stdout'))
  assert.match(mcpLine, /six tools/)
  const agents = agentsSection(true)
  for (const name of tools) {
    assert.ok(mcpLine.includes(`\`${name}\``), `README is missing ${name}`)
    assert.ok(agents.includes(name), `AGENTS.md section is missing ${name}`)
  }
  assert.doesNotMatch(readme, /\bfive (MCP )?tools\b|\b5 (MCP )?tools\b/i)
})
