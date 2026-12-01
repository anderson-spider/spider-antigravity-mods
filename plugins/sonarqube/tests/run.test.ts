import { expect } from './expect.ts'
import { AUTH, BASE, TOKEN, hostTest as test, id, started, world } from './host.ts'

const TOOLS = [
  'sonarqube_quality_gate',
  'sonarqube_measures',
  'sonarqube_file_measures',
  'sonarqube_issues',
  'sonarqube_issue',
  'sonarqube_rule',
  'sonarqube_hotspots',
  'sonarqube_branches',
]

const ON = { options: { url: BASE, token: TOKEN } }
const GATE_URL = `${BASE}/api/qualitygates/project_status?projectKey=app`
const GATE = { text: JSON.stringify({ projectStatus: { status: 'OK', conditions: [] } }) }

const text = (result: { result?: unknown }) => String(result.result)

test('server lists the eight read-only tools and no other', ON, async ($, on) => {
  const { tools } = world(on)

  expect((await started($, tools)).sort()).toEqual([...TOOLS].sort())
})

/** Sums every description string (tool and schema properties) in a tool spec. */
function descriptionChars(node: unknown): number {
  if (Array.isArray(node)) return node.reduce((n: number, v) => n + descriptionChars(v), 0)
  if (node === null || typeof node !== 'object') return 0
  return Object.entries(node).reduce((n, [k, v]) => n + (k === 'description' && typeof v === 'string' ? v.length : descriptionChars(v)), 0)
}

const TOOL_BUDGET = 650

test('each tool keeps its tool and schema descriptions within the prompt budget and exposes optional environment', ON, async ($, on) => {
  const { tools } = world(on)
  await started($, tools)

  for (const tool of tools) {
    expect(descriptionChars(tool), tool.name).toBeLessThanOrEqual(TOOL_BUDGET)
    expect(tool.inputSchema.properties.environment, tool.name).toEqual({
      type: 'string',
      enum: ['prod', 'stage'],
      description: 'prod (default) or stage.',
    })
    expect(tool.inputSchema.required ?? [], tool.name).not.toContain('environment')
  }
})

test('the token goes only in the Authorization header of a GET to the url option', ON, async ($, on) => {
  const { tools, sent } = world(on, { api: { [GATE_URL]: GATE } })
  await started($, tools)

  const result = await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app' } as never)

  expect(sent).toEqual([{ url: GATE_URL, method: 'GET', headers: { Authorization: AUTH, Accept: 'application/json' } }])
  expect(JSON.parse(text(result))).toEqual({ projectKey: 'app', status: 'OK', ignoredConditions: false, conditions: [] })
  expect(text(result)).not.toContain(TOKEN)
})

test('without the options, the SONAR_URL and SONAR_TOKEN environment variables are used', async ($, on) => {
  const { tools, sent } = world(on, { env: { SONAR_URL: BASE, SONAR_TOKEN: TOKEN }, api: { [GATE_URL]: GATE } })
  await started($, tools)

  await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app' } as never)

  expect(sent.map((s) => [s.url, s.headers?.Authorization])).toEqual([[GATE_URL, AUTH]])
})

test('with no url and token, nothing is sent and the answer says where to configure them', async ($, on) => {
  const { tools, sent } = world(on)
  await started($, tools)

  const none = await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app' } as never)
  expect(none.isError).toBe(true)
  expect(text(none)).toContain("Configure SONARQUBE_URL and SONARQUBE_TOKEN in Antigravity's plugin settings")
  expect(sent).toEqual([])
})

test('a call with no projectKey reads sonar-project.properties from the working folder up to its git root', ON, async ($, on) => {
  const { tools, sent } = world(on, { cwd: '/proj/app', files: { '/proj/sonar-project.properties': 'sonar.projectKey=app\n' }, api: { [GATE_URL]: GATE } })
  await started($, tools)

  const result = await $.tool.call({ tool: id('sonarqube_quality_gate') } as never)

  expect(sent.map((s) => s.url)).toEqual([GATE_URL])
  expect(JSON.parse(text(result)).projectKey).toBe('app')
})

test('input errors and API errors answer as errors', ON, async ($, on) => {
  const { tools, sent, host } = world(on)
  await started($, tools)

  const input = await $.tool.call({ tool: id('sonarqube_issues'), projectKey: 'app', branch: 'a', pullRequest: '1' } as never)
  expect(input.isError).toBe(true)
  expect(text(input)).toContain('mutually exclusive')
  expect(sent).toEqual([])

  host.api = { [GATE_URL]: { status: 401, text: '' } }
  const refused = await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app' } as never)
  expect(refused.isError).toBe(true)
  expect(text(refused)).toContain('refused the token (HTTP 401)')
})

test('an answer or error echoing the raw token or its Basic base64 form masks both as [token]', ON, async ($, on) => {
  const basic = btoa(`${TOKEN}:`)
  const url = `${BASE}/api/rules/show?key=r1`
  const { tools } = world(on, {
    api: {
      [url]: { text: JSON.stringify({ rule: { key: 'r1', name: `echo ${TOKEN} and ${basic}`, htmlDesc: '' } }) },
      [GATE_URL]: { status: 500, text: `proxy leaked ${basic} / ${TOKEN}` },
    },
  })
  await started($, tools)

  const ok = await $.tool.call({ tool: id('sonarqube_rule'), ruleKey: 'r1' } as never)
  expect(text(ok)).toContain('echo [token] and [token]')
  expect(text(ok)).not.toContain(TOKEN)
  expect(text(ok)).not.toContain(basic)

  const err = await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app' } as never)
  expect(err.isError).toBe(true)
  expect(text(err)).toContain('proxy leaked [token] / [token]')
  expect(text(err)).not.toContain(TOKEN)
  expect(text(err)).not.toContain(basic)
})

test('an answer past 60,000 characters is cut, saying how to get less', ON, async ($, on) => {
  const url = `${BASE}/api/issues/search?componentKeys=app&p=1&ps=100&statuses=OPEN%2CCONFIRMED%2CREOPENED`
  const issue = { key: 'K', rule: 'r', severity: 'MAJOR', type: 'BUG', status: 'OPEN', component: 'c', message: 'm'.repeat(1_000) }
  const { tools } = world(on, { api: { [url]: { text: JSON.stringify({ total: 100, p: 1, ps: 100, issues: Array.from({ length: 100 }, () => issue) }) } } })
  await started($, tools)

  const result = await $.tool.call({ tool: id('sonarqube_issues'), projectKey: 'app', pageSize: 100 } as never)

  expect(text(result).length).toBeLessThan(60_100)
  expect(text(result)).toContain('[cut at 60000 characters: page or filter for less]')
})

test('environment defaults to prod, forwards stage to stage credentials, rejects invalid values, and masks stage tokens', async ($, on) => {
  const stageBase = 'https://stage-sonar.example.com'
  const stageToken = 'squ_stage-secret'
  const stageAuth = `Basic ${btoa(`${stageToken}:`)}`
  const stageGateUrl = `${stageBase}/api/qualitygates/project_status?projectKey=app`
  const stageRuleUrl = `${stageBase}/api/rules/show?key=r1`

  const { tools, sent, host } = world(on, {
    env: { SONAR_URL: BASE, SONAR_TOKEN: TOKEN, STAGE_SONAR_URL: stageBase, STAGE_SONAR_TOKEN: stageToken },
    api: {
      [GATE_URL]: GATE,
      [stageGateUrl]: GATE,
      [stageRuleUrl]: { status: 500, text: `stage leaked ${btoa(`${stageToken}:`)} / ${stageToken}` },
    },
  })
  await started($, tools)

  await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app' } as never)
  await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app', environment: 'prod' } as never)
  await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app', environment: 'stage' } as never)
  await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app', environment: 'STAGE' } as never)

  expect(sent.map((s) => [s.url, s.headers?.Authorization])).toEqual([
    [GATE_URL, AUTH],
    [GATE_URL, AUTH],
    [stageGateUrl, stageAuth],
    [stageGateUrl, stageAuth],
  ])

  const ruleErr = await $.tool.call({ tool: id('sonarqube_rule'), ruleKey: 'r1', environment: 'stage' } as never)
  expect(ruleErr.isError).toBe(true)
  expect(text(ruleErr)).toContain('stage leaked [token] / [token]')
  expect(text(ruleErr)).not.toContain(stageToken)
  expect(text(ruleErr)).not.toContain(btoa(`${stageToken}:`))

  const beforeBad = sent.length
  for (const bad of ['staging', '', 123]) {
    const res = await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app', environment: bad } as never)
    expect(res.isError, String(bad)).toBe(true)
  }
  expect(sent).toHaveLength(beforeBad)

  // Stage does not fall back to prod when unconfigured
  host.env = { SONAR_URL: BASE, SONAR_TOKEN: TOKEN }
  const missingStage = await $.tool.call({ tool: id('sonarqube_quality_gate'), projectKey: 'app', environment: 'stage' } as never)
  expect(missingStage.isError).toBe(true)
  expect(text(missingStage)).toContain('STAGE_SONAR_URL')
  expect(sent).toHaveLength(beforeBad)
})
