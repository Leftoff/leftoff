// A stand-in for the OpenAI Responses API, so a real Codex CLI can run a session with no account.
// It records every request body. plan[i] shapes the reply to request i:
//   { call: { name, namespace?, args? } }  reply with one function call
//   { tokens: 5000 }                       report this many input tokens (to trigger compaction)
//   { delayMs: 6000 }                      wait before replying
// Any request without a plan entry gets the assistant message "ok".
import http from 'node:http'

export function startCodexMock(plan = []) {
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      const index = requests.length
      let parsed = null
      try {
        parsed = JSON.parse(body)
      } catch {
        parsed = null
      }
      requests.push({ method: req.method, url: req.url, body: parsed, raw: body })
      if (req.method !== 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"data":[],"models":[]}')
        return
      }
      const step = plan[index] || {}
      if (step.delayMs) await new Promise((resolve) => setTimeout(resolve, step.delayMs))
      const id = `resp_${index}`
      const tokens = step.tokens || 1
      const send = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      send('response.created', { response: { id } })
      const item = step.call
        ? {
            type: 'function_call',
            id: `fc_${index}`,
            call_id: `call_${index}`,
            name: step.call.name,
            arguments: JSON.stringify(step.call.args || {}),
            status: 'completed',
            ...(step.call.namespace ? { namespace: step.call.namespace } : {}),
          }
        : { type: 'message', role: 'assistant', id: `msg_${index}`, status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }
      send('response.output_item.done', { output_index: 0, item })
      send('response.completed', {
        response: {
          id,
          usage: {
            input_tokens: tokens,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 1,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: tokens + 1,
          },
        },
      })
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        requests,
        posts: () => requests.filter((request) => request.method === 'POST' && request.body),
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}

// Text of every input item in one request, for simple "does the model see X" checks.
export function inputText(request) {
  return JSON.stringify(request?.body?.input || [])
}

export function leftoffTools(request) {
  const namespace = (request?.body?.tools || []).find((tool) => tool.name === 'mcp__leftoff')
  return namespace ? namespace.tools.map((tool) => tool.name).sort() : []
}
