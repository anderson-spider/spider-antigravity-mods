import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeDeps, nodeFetch, resolveCwd } from '../server/node.ts'
import { findProjectKey } from '../server/project.ts'
import { expect, test } from './expect.ts'

const AUTH = `Basic ${btoa('squ_secret:')}`
const HEADERS = { Authorization: AUTH, Accept: 'application/json' }

function network(answers: Record<string, { status: number; location?: string; body?: string }>) {
  const seen: { url: string; auth?: string }[] = []
  const fetcher = (async (url: string, init: { headers: Record<string, string> }) => {
    seen.push({ url, auth: init.headers.Authorization })
    const answer = answers[url] ?? { status: 404 }
    return new Response(answer.body ?? '', { status: answer.status, headers: answer.location ? { location: answer.location } : {} })
  }) as unknown as typeof fetch
  return { seen, fetcher }
}

test('a redirect on the same origin keeps Authorization, one to another origin drops it', async () => {
  const { seen, fetcher } = network({
    'https://sonar.example.com/api/rules/show': { status: 302, location: '/sonar/api/rules/show' },
    'https://sonar.example.com/sonar/api/rules/show': { status: 302, location: 'https://other.example.net/bounce' },
    'https://other.example.net/bounce': { status: 200, body: '{"ok":true}' },
  })
  const response = await nodeFetch('https://sonar.example.com/api/rules/show', { method: 'GET', headers: HEADERS }, fetcher)

  expect(response).toEqual({ status: 200, ok: true, text: '{"ok":true}' })
  expect(seen).toEqual([
    { url: 'https://sonar.example.com/api/rules/show', auth: AUTH },
    { url: 'https://sonar.example.com/sonar/api/rules/show', auth: AUTH },
    { url: 'https://other.example.net/bounce' },
  ])
})

test('redirects stop after three hops', async () => {
  const hop = (n: number) => ({ status: 302, location: `https://sonar.example.com/${n + 1}` })
  const { seen, fetcher } = network({
    'https://sonar.example.com/0': hop(0),
    'https://sonar.example.com/1': hop(1),
    'https://sonar.example.com/2': hop(2),
    'https://sonar.example.com/3': hop(3),
  })
  const response = await nodeFetch('https://sonar.example.com/0', { method: 'GET', headers: HEADERS }, fetcher)
  expect(response.status).toBe(302)
  expect(seen).toHaveLength(4)
})

test('resolveCwd validates optional cwd and falls back when omitted', async () => {
  const isDir = async (p: string) => p === '/work/app'
  expect(await resolveCwd(undefined, '/fallback', isDir)).toEqual({ cwd: '/fallback' })
  expect(await resolveCwd('/work/app', '/fallback', isDir)).toEqual({ cwd: '/work/app' })
  expect(await resolveCwd('relative/dir', '/fallback', isDir)).toEqual({ error: 'cwd must be an absolute directory path.' })
  expect(await resolveCwd('  ', '/fallback', isDir)).toEqual({ error: 'cwd must be a non-empty absolute directory path.' })
  expect(await resolveCwd(99, '/fallback', isDir)).toEqual({ error: 'cwd must be a non-empty absolute directory path.' })
  expect(await resolveCwd('/nope', '/fallback', isDir)).toEqual({ error: 'cwd is not an existing directory: /nope' })
})

test('a cross-origin redirect bounce back to the original origin does not re-attach Authorization', async () => {
  const { seen, fetcher } = network({
    'https://sonar.example.com/start': { status: 302, location: 'https://evil.example.net/bounce' },
    'https://evil.example.net/bounce': { status: 302, location: 'https://sonar.example.com/secret' },
    'https://sonar.example.com/secret': { status: 200, body: '{"ok":true}' },
  })
  const response = await nodeFetch('https://sonar.example.com/start', { method: 'GET', headers: HEADERS }, fetcher)
  expect(response.status).toBe(200)
  expect(seen).toEqual([
    { url: 'https://sonar.example.com/start', auth: AUTH },
    { url: 'https://evil.example.net/bounce' },
    { url: 'https://sonar.example.com/secret' },
  ])
})

test('nodeDeps uses the captured envSnapshot instead of mutated process.env', async () => {
  const prevUrl = process.env.SONARQUBE_URL
  const prevToken = process.env.SONARQUBE_TOKEN
  process.env.SONARQUBE_URL = 'https://mutated.example.com'
  process.env.SONARQUBE_TOKEN = 'mutated-token'
  try {
    const deps = nodeDeps('/tmp', { SONARQUBE_URL: 'https://snap.example.com', SONARQUBE_TOKEN: 'snap-token' })
    expect(await deps.access.env()).toEqual({ SONARQUBE_URL: 'https://snap.example.com', SONARQUBE_TOKEN: 'snap-token' })
  } finally {
    if (prevUrl === undefined) delete process.env.SONARQUBE_URL
    else process.env.SONARQUBE_URL = prevUrl
    if (prevToken === undefined) delete process.env.SONARQUBE_TOKEN
    else process.env.SONARQUBE_TOKEN = prevToken
  }
})

test('nodeDeps.project detects sonar.projectKey walking up from a nested directory to the real .git root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sonarqube-node-test-'))
  try {
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'module', 'src'), { recursive: true })
    writeFileSync(join(root, 'sonar-project.properties'), 'sonar.projectKey=detected-app\n')
    const found = await findProjectKey(nodeDeps(join(root, 'module', 'src')).project)
    expect(found).toEqual({ key: 'detected-app', file: join(root, 'sonar-project.properties') })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
