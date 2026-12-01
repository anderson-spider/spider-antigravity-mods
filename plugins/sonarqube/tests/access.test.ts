import { expect, test } from './expect.ts'
import { OFF_TEXT, STAGE_OFF_TEXT, checkToken, checkUrl, offText, resolveAccess, type AccessIo, type EnvName } from '../server/access.ts'

const URL_A = 'https://sonar.example.com'
const URL_B = 'https://other.example.com'

function io(env: Partial<Record<EnvName, string>> = {}): AccessIo {
  return {
    env: async () => env,
  }
}

test('prod resolution follows options, SONARQUBE_URL/SONARQUBE_TOKEN, then SONAR_URL/SONAR_TOKEN', async () => {
  const env = { SONARQUBE_URL: URL_A, SONARQUBE_TOKEN: 'env-a', SONAR_URL: URL_B, SONAR_TOKEN: 'env-b' }

  expect(await resolveAccess(io(env), { url: 'https://opt.example.com/', token: 'opt' })).toEqual({ base: 'https://opt.example.com', token: 'opt', source: 'options' })
  expect(await resolveAccess(io(env), {})).toEqual({ base: URL_A, token: 'env-a', source: 'SONARQUBE_*' })
  expect(await resolveAccess(io({ SONAR_URL: URL_B, SONAR_TOKEN: 'env-b' }), { url: '', token: '  ' })).toEqual({ base: URL_B, token: 'env-b', source: 'SONAR_*' })
})

test('a source counts only whole: a url never gets the token of another source', async () => {
  expect(await resolveAccess(io({ SONARQUBE_URL: URL_A, SONAR_TOKEN: 'b' }), {})).toEqual({ off: 'none' })
  expect(await resolveAccess(io({ SONARQUBE_URL: URL_A, SONAR_URL: URL_B, SONAR_TOKEN: 'b' }), {})).toEqual({ base: URL_B, token: 'b', source: 'SONAR_*' })
  expect(await resolveAccess(io({ SONAR_URL: URL_B, SONAR_TOKEN: 'b' }), { url: URL_A })).toEqual({ off: 'half-option' })
  expect(await resolveAccess(io({ SONAR_URL: URL_B, SONAR_TOKEN: 'b' }), { token: 'opt' })).toEqual({ off: 'half-option' })
  expect(await resolveAccess(io(), {})).toEqual({ off: 'none' })
})

test('unexpanded Antigravity placeholders are treated as unset', async () => {
  expect(await resolveAccess(io({ SONARQUBE_URL: '${SONARQUBE_URL}', SONARQUBE_TOKEN: '${SONARQUBE_TOKEN}' }), {})).toEqual({ off: 'none' })
  expect(
    await resolveAccess(
      io({ SONARQUBE_URL: '${SONARQUBE_URL}', SONARQUBE_TOKEN: '${SONARQUBE_TOKEN}', SONAR_URL: URL_B, SONAR_TOKEN: 'env-b' }),
      {},
    ),
  ).toEqual({ base: URL_B, token: 'env-b', source: 'SONAR_*' })
  expect(await resolveAccess(io(), { url: URL_A, token: '${SONARQUBE_TOKEN}' })).toEqual({ off: 'half-option' })
  expect(await resolveAccess(io(), { url: '${SONARQUBE_URL}', token: 'opt' })).toEqual({ off: 'half-option' })
})

test('only https urls with no credentials, query or fragment pass; a context path is kept', () => {
  expect(checkUrl('https://sonar.example.com')).toBe('https://sonar.example.com')
  expect(checkUrl(' https://sonar.example.com:9443/sonar/ ')).toBe('https://sonar.example.com:9443/sonar')
  for (const bad of ['http://sonar.example.com', 'https://u:p@sonar.example.com', 'https://sonar.example.com/?a=1', 'https://sonar.example.com#x', 'sonar.example.com', 42]) {
    expect(checkUrl(bad), String(bad)).toBeUndefined()
  }
})

test('a token with spaces or control characters, or that is not a string, is refused', async () => {
  expect(checkToken(' squ_abc ')).toBe('squ_abc')
  expect(checkToken('a b')).toBeUndefined()
  expect(checkToken('a\nb')).toBeUndefined()
  expect(await resolveAccess(io(), { url: URL_A, token: 'a b' })).toEqual({ off: 'bad-token' })
  expect(await resolveAccess(io(), { url: 'http://sonar.example.com', token: 't' })).toEqual({ off: 'bad-url' })
  expect(await resolveAccess(io({ SONAR_URL: 'http://x', SONAR_TOKEN: 't' }), {})).toEqual({ off: 'bad-url' })
})

test('stage resolution follows stage options, STAGE_SONARQUBE_*, then STAGE_SONAR_*', async () => {
  const stageEnv = {
    STAGE_SONARQUBE_URL: 'https://stage-sq.example.com',
    STAGE_SONARQUBE_TOKEN: 'stage-sq',
    STAGE_SONAR_URL: 'https://stage-s.example.com',
    STAGE_SONAR_TOKEN: 'stage-s',
  }

  expect(await resolveAccess(io(stageEnv), { stageUrl: 'https://stage-opt.example.com/', stageToken: 'stage-opt' }, 'stage')).toEqual({
    base: 'https://stage-opt.example.com',
    token: 'stage-opt',
    source: 'options',
  })
  expect(await resolveAccess(io(stageEnv), {}, 'stage')).toEqual({
    base: 'https://stage-sq.example.com',
    token: 'stage-sq',
    source: 'STAGE_SONARQUBE_*',
  })
  expect(
    await resolveAccess(
      io({ STAGE_SONARQUBE_URL: 'https://incomplete.example.com', STAGE_SONAR_URL: 'https://stage-s.example.com', STAGE_SONAR_TOKEN: 'stage-s' }),
      {},
      'stage',
    ),
  ).toEqual({
    base: 'https://stage-s.example.com',
    token: 'stage-s',
    source: 'STAGE_SONAR_*',
  })
  expect(
    await resolveAccess(io({ STAGE_SONAR_URL: 'https://stage-s.example.com', STAGE_SONAR_TOKEN: 'stage-s' }), { stageUrl: '  ', stageToken: '' }, 'stage'),
  ).toEqual({
    base: 'https://stage-s.example.com',
    token: 'stage-s',
    source: 'STAGE_SONAR_*',
  })
})

test('prod and stage are strictly isolated: no fallback, no cross-env or cross-source mixing, and stage option/url/token errors work', async () => {
  const onlyStageEnv = { STAGE_SONAR_URL: 'https://stage.example.com', STAGE_SONAR_TOKEN: 'stage-tok' }
  const onlyProdEnv = { SONAR_URL: URL_A, SONAR_TOKEN: 'prod-tok' }

  // Prod ignores stage env and stage options
  expect(await resolveAccess(io(onlyStageEnv), { stageUrl: 'https://stage.example.com', stageToken: 'stage-tok' }, 'prod')).toEqual({ off: 'none' })
  // Stage ignores prod env and prod options
  expect(await resolveAccess(io(onlyProdEnv), { url: URL_A, token: 'prod-tok' }, 'stage')).toEqual({ off: 'none' })
  // No cross-mixing between STAGE_SONARQUBE_URL and STAGE_SONAR_TOKEN
  expect(await resolveAccess(io({ STAGE_SONARQUBE_URL: URL_A, STAGE_SONAR_TOKEN: 't' }), {}, 'stage')).toEqual({ off: 'none' })

  // Half-options stay isolated per environment
  expect(await resolveAccess(io(onlyStageEnv), { url: URL_A, token: 'prod-tok', stageUrl: 'https://stage.example.com' }, 'stage')).toEqual({ off: 'half-option' })
  expect(await resolveAccess(io(onlyStageEnv), { url: URL_A, token: 'prod-tok', stageToken: 'stage-tok' }, 'stage')).toEqual({ off: 'half-option' })
  expect(await resolveAccess(io(onlyProdEnv), { stageUrl: 'https://stage.example.com', stageToken: 'stage-tok', url: URL_A }, 'prod')).toEqual({ off: 'half-option' })

  // Bad URL and bad token on stage
  expect(await resolveAccess(io(), { stageUrl: URL_A, stageToken: 'a b' }, 'stage')).toEqual({ off: 'bad-token' })
  expect(await resolveAccess(io({ STAGE_SONAR_URL: 'http://stage.example.com', STAGE_SONAR_TOKEN: 't' }), {}, 'stage')).toEqual({ off: 'bad-url' })
})

test('OFF_TEXT and STAGE_OFF_TEXT document Antigravity settings plus prod and stage env vars', () => {
  expect(OFF_TEXT.none).toContain("Configure SONARQUBE_URL and SONARQUBE_TOKEN in Antigravity's plugin settings")
  expect(OFF_TEXT.none).toContain('SONAR_URL and SONAR_TOKEN')
  expect(OFF_TEXT.none).toContain('STAGE_SONARQUBE_URL')
  expect(OFF_TEXT.none).toContain('STAGE_SONAR_URL')
  expect(OFF_TEXT['half-option']).toContain('SONARQUBE_URL and SONARQUBE_TOKEN')

  expect(offText('none', 'prod')).toBe(OFF_TEXT.none)
  expect(offText('none', 'stage')).toBe(STAGE_OFF_TEXT.none)
  expect(STAGE_OFF_TEXT.none).toContain('STAGE_SONARQUBE_URL')
  expect(STAGE_OFF_TEXT.none).toContain('STAGE_SONAR_URL')
  expect(STAGE_OFF_TEXT['half-option']).toContain('stage url and token')
})
