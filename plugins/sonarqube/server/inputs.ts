// The inputs of the eight read-only SonarQube tools, tied to their inputSchemas in tools.ts via `SchemaFor`.
// Types only: Node strips the imports of this file.
export type Environment = 'prod' | 'stage'

export interface ToolInputs {
  sonarqube_quality_gate: {
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
    pullRequest?: string
  }
  sonarqube_measures: {
    metricKeys: string[]
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
    pullRequest?: string
  }
  sonarqube_file_measures: {
    metricKeys: string[]
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
    pullRequest?: string
    q?: string
    sortMetric?: string
    descending?: boolean
    page?: number
    pageSize?: number
  }
  sonarqube_issues: {
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
    pullRequest?: string
    statuses?: ('OPEN' | 'CONFIRMED' | 'REOPENED' | 'RESOLVED' | 'CLOSED')[]
    severities?: ('BLOCKER' | 'CRITICAL' | 'MAJOR' | 'MINOR' | 'INFO')[]
    type?: 'BUG' | 'VULNERABILITY' | 'CODE_SMELL'
    page?: number
    pageSize?: number
  }
  sonarqube_issue: {
    issueKey: string
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
    pullRequest?: string
  }
  sonarqube_rule: {
    ruleKey: string
    environment?: Environment
  }
  sonarqube_hotspots: {
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
    pullRequest?: string
    status?: 'TO_REVIEW' | 'REVIEWED'
    page?: number
    pageSize?: number
  }
  sonarqube_branches: {
    environment?: Environment
    cwd?: string
    projectKey?: string
    branch?: string
  }
}
