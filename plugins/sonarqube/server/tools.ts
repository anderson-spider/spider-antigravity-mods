// The eight read-only SonarQube tools as the MCP server lists them: name, description, inputSchema (checked against
// ToolInputs by `SchemaFor`), and the handler function.
import { ENVIRONMENTS } from './access.ts'
import { branches } from './branches.ts'
import { HOTSPOT_STATUSES, hotspots } from './hotspots.ts'
import type { ToolInputs } from './inputs.ts'
import { SEVERITIES, STATUSES, TYPES, issue, issues, rule } from './issues.ts'
import { fileMeasures, measures, qualityGate } from './quality.ts'
import type { Tool } from './run.ts'
import { allOf, type SchemaFor } from './schema.ts'

type Inputs = ToolInputs

const INSTANCE_ENVIRONMENTS = allOf<Inputs['sonarqube_quality_gate']['environment']>()(...ENVIRONMENTS)
const ENVIRONMENT = { type: 'string', enum: INSTANCE_ENVIRONMENTS, description: 'prod (default) or stage.' } as const
const CWD = { type: 'string', description: 'Local repo path.' } as const
const PROJECT = { type: 'string', description: 'Project key. Default: sonar.projectKey of the nearest sonar-project.properties.' } as const
const BRANCH = { type: 'string', description: 'Branch name. Omit it and pullRequest for the main branch.' } as const
const PULL_REQUEST = { type: 'string', description: 'Pull request key (the PR/MR number); not with branch.' } as const
const PAGE = { type: 'integer' } as const
const PAGE_SIZE = { type: 'integer', description: '20 by default, 100 at most.' } as const

const ISSUE_STATUSES = allOf<NonNullable<Inputs['sonarqube_issues']['statuses']>[number]>()(...STATUSES)
const ISSUE_SEVERITIES = allOf<NonNullable<Inputs['sonarqube_issues']['severities']>[number]>()(...SEVERITIES)
const ISSUE_TYPES = allOf<Inputs['sonarqube_issues']['type']>()(...TYPES)
const HOTSPOT_STATUS = allOf<Inputs['sonarqube_hotspots']['status']>()(...HOTSPOT_STATUSES)

export type ToolSpec = {
  name: keyof ToolInputs
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: readonly string[] }
}

export const SPECS: readonly ToolSpec[] = [
  {
    name: 'sonarqube_quality_gate',
    description:
      'Read the SonarQube quality gate of a project, branch or pull request: its status and every condition with actual value and threshold. ' +
      'Call it first when an analysis failed, then sonarqube_measures and sonarqube_issues for the same scope.',
    inputSchema: {
      type: 'object',
      properties: { environment: ENVIRONMENT, cwd: CWD, projectKey: PROJECT, branch: BRANCH, pullRequest: PULL_REQUEST },
      required: [],
    } satisfies SchemaFor<Inputs['sonarqube_quality_gate']>,
  },
  {
    name: 'sonarqube_measures',
    description:
      'Read SonarQube metrics of a project, branch or pull request; a new-code period value takes precedence. Metrics with no value are listed in noValue.',
    inputSchema: {
      type: 'object',
      properties: {
        metricKeys: { type: 'array', items: { type: 'string' }, description: '1 to 20 keys, such as new_coverage, new_bugs, coverage.' },
        environment: ENVIRONMENT,
        cwd: CWD,
        projectKey: PROJECT,
        branch: BRANCH,
        pullRequest: PULL_REQUEST,
      },
      required: ['metricKeys'],
    } satisfies SchemaFor<Inputs['sonarqube_measures']>,
  },
  {
    name: 'sonarqube_file_measures',
    description:
      'Read SonarQube metrics per file of a project, branch or pull request, paged, for coverage by file (new_uncovered_lines, new_lines_to_cover, new_coverage). ' +
      'Files without a value for a metric lack it. sortMetric orders by one metric and keeps only files with a value for it.',
    inputSchema: {
      type: 'object',
      properties: {
        metricKeys: { type: 'array', items: { type: 'string' }, description: '1 to 20 keys.' },
        environment: ENVIRONMENT,
        cwd: CWD,
        projectKey: PROJECT,
        branch: BRANCH,
        pullRequest: PULL_REQUEST,
        q: { type: 'string', description: 'Keep files whose name or path contains this text.' },
        sortMetric: { type: 'string', description: 'A metric key from metricKeys; ascending unless descending.' },
        descending: { type: 'boolean' },
        page: PAGE,
        pageSize: PAGE_SIZE,
      },
      required: ['metricKeys'],
    } satisfies SchemaFor<Inputs['sonarqube_file_measures']>,
  },
  {
    name: 'sonarqube_issues',
    description:
      'List SonarQube issues (bugs, vulnerabilities, code smells) of a project, branch or pull request, paged: open ones (OPEN, CONFIRMED, REOPENED) unless statuses says otherwise. ' +
      'Each issue carries its key, rule, severity, type, status, component, line and message; read its rule with sonarqube_rule. ' +
      'Security hotspots are not issues: list them with sonarqube_hotspots.',
    inputSchema: {
      type: 'object',
      properties: {
        environment: ENVIRONMENT,
        cwd: CWD,
        projectKey: PROJECT,
        branch: BRANCH,
        pullRequest: PULL_REQUEST,
        statuses: { type: 'array', items: { type: 'string', enum: ISSUE_STATUSES } },
        severities: { type: 'array', items: { type: 'string', enum: ISSUE_SEVERITIES } },
        type: { type: 'string', enum: ISSUE_TYPES },
        page: PAGE,
        pageSize: PAGE_SIZE,
      },
      required: [],
    } satisfies SchemaFor<Inputs['sonarqube_issues']>,
  },
  {
    name: 'sonarqube_issue',
    description:
      'Read one open SonarQube issue by key; null when it is resolved, closed or absent. For an issue of a branch or pull request, pass that scope.',
    inputSchema: {
      type: 'object',
      properties: { issueKey: { type: 'string' }, environment: ENVIRONMENT, cwd: CWD, projectKey: PROJECT, branch: BRANCH, pullRequest: PULL_REQUEST },
      required: ['issueKey'],
    } satisfies SchemaFor<Inputs['sonarqube_issue']>,
  },
  {
    name: 'sonarqube_rule',
    description: "Read a SonarQube rule (an issue's rule, such as kotlin:S3776): name, type, severity and its description with how to fix it, as text.",
    inputSchema: {
      type: 'object',
      properties: { ruleKey: { type: 'string' }, environment: ENVIRONMENT },
      required: ['ruleKey'],
    } satisfies SchemaFor<Inputs['sonarqube_rule']>,
  },
  {
    name: 'sonarqube_hotspots',
    description: 'List SonarQube security hotspots of a project, branch or pull request, paged: those TO_REVIEW unless status is REVIEWED.',
    inputSchema: {
      type: 'object',
      properties: {
        environment: ENVIRONMENT,
        cwd: CWD,
        projectKey: PROJECT,
        branch: BRANCH,
        pullRequest: PULL_REQUEST,
        status: { type: 'string', enum: HOTSPOT_STATUS },
        page: PAGE,
        pageSize: PAGE_SIZE,
      },
      required: [],
    } satisfies SchemaFor<Inputs['sonarqube_hotspots']>,
  },
  {
    name: 'sonarqube_branches',
    description:
      "List a SonarQube project's analyzed branches and pull requests with each one's gate, newest first (30 of each). " +
      'Pass branch to find the pull request key of a source branch.',
    inputSchema: {
      type: 'object',
      properties: {
        environment: ENVIRONMENT,
        cwd: CWD,
        projectKey: PROJECT,
        branch: { type: 'string', description: 'Keep only this branch and pull requests from it.' },
      },
      required: [],
    } satisfies SchemaFor<Inputs['sonarqube_branches']>,
  },
]

/** What answers each tool. */
export const TOOLS: Readonly<Record<keyof ToolInputs, Tool>> = {
  sonarqube_quality_gate: qualityGate,
  sonarqube_measures: measures,
  sonarqube_file_measures: fileMeasures,
  sonarqube_issues: issues,
  sonarqube_issue: issue,
  sonarqube_rule: rule,
  sonarqube_hotspots: hotspots,
  sonarqube_branches: branches,
}
