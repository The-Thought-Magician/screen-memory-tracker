export type Step = { name: string; input: unknown; output: string; error?: boolean }

const line = (event: unknown) => `${JSON.stringify(event)}\n`

// Builds the stdout of one `claude -p --output-format stream-json` run.
export function streamOutput(opts: {
  steps?: Step[]
  output?: unknown
  isError?: boolean
  text?: string
  usage?: { input: number; output: number }
}): string {
  const { steps = [], usage = { input: 1000, output: 200 } } = opts
  let out = line({ type: 'system', subtype: 'init', tools: ['StructuredOutput'], mcp_servers: [] })
  steps.forEach((step, i) => {
    const id = `toolu_${i}`
    out += line({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id, name: `mcp__memory__${step.name}`, input: step.input }],
      },
    })
    out += line({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: id,
            is_error: step.error === true,
            content: [{ type: 'text', text: step.output }],
          },
        ],
      },
    })
  })
  out += line({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'so', name: 'StructuredOutput', input: {} }] },
  })
  out += line({
    type: 'result',
    subtype: 'success',
    is_error: opts.isError === true,
    result: opts.text ?? '',
    ...(opts.output === undefined ? {} : { structured_output: opts.output }),
    usage: { input_tokens: usage.input, output_tokens: usage.output },
  })
  return out
}
