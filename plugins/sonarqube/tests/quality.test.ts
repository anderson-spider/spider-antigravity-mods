import { expect, test } from './expect.ts'
import { InputError } from '../server/input.ts'
import { fileMeasures, measures, qualityGate } from '../server/quality.ts'
import { fakeCtx, parsed } from './fake-api.ts'

const GATE = {
  projectStatus: {
    status: 'ERROR',
    ignoredConditions: false,
    conditions: [
      { status: 'ERROR', metricKey: 'new_branch_coverage', comparator: 'LT', periodIndex: 1, errorThreshold: '90', actualValue: '83.5' },
      { status: 'OK', metricKey: 'new_bugs', comparator: 'GT', errorThreshold: '0', actualValue: '0' },
    ],
  },
}

test('the quality gate answers every condition with its actual value and threshold, for the given pull request', async () => {
  const { ctx, calls } = fakeCtx({ qualityGate: GATE })

  const answer = parsed(await qualityGate(ctx, { projectKey: 'app', pullRequest: '259' }))

  expect(calls).toEqual([{ endpoint: 'qualityGate', params: { projectKey: 'app', pullRequest: '259' } }])
  expect(answer).toEqual({
    projectKey: 'app',
    pullRequest: '259',
    status: 'ERROR',
    ignoredConditions: false,
    conditions: [
      { status: 'ERROR', metricKey: 'new_branch_coverage', comparator: 'LT', errorThreshold: '90', actualValue: '83.5' },
      { status: 'OK', metricKey: 'new_bugs', comparator: 'GT', errorThreshold: '0', actualValue: '0' },
    ],
  })
})

test('branch and pullRequest together are refused before any request', async () => {
  const { ctx, calls } = fakeCtx()

  await expect(qualityGate(ctx, { projectKey: 'app', branch: 'b', pullRequest: '1' })).rejects.toThrow('mutually exclusive')
  expect(calls).toEqual([])
})

test('a call with no projectKey uses the detected one, and is refused when none is found', async () => {
  const detected = fakeCtx({ qualityGate: GATE }, 'from-file')
  await qualityGate(detected.ctx, { branch: 'main' })
  expect(detected.calls[0]!.params).toEqual({ projectKey: 'from-file', branch: 'main' })

  const none = fakeCtx()
  const error = await qualityGate(none.ctx, {}).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(InputError)
  expect((error as Error).message).toContain('Pass projectKey')
  expect(none.calls).toEqual([])
})

test('measures prefer the new-code period value, and list metrics with no value', async () => {
  const { ctx, calls } = fakeCtx({
    measures: {
      component: {
        key: 'app',
        name: 'App',
        measures: [
          { metric: 'new_bugs', periods: [{ index: 1, value: '0' }], period: { index: 1, value: '0', bestValue: true } },
          { metric: 'coverage', value: '97.4', bestValue: false },
        ],
      },
    },
  })

  const answer = parsed(await measures(ctx, { projectKey: 'app', metricKeys: ['new_bugs', 'coverage', 'new_coverage'], branch: 'dev' }))

  expect(calls).toEqual([{ endpoint: 'measures', params: { component: 'app', metricKeys: 'new_bugs,coverage,new_coverage', branch: 'dev' } }])
  expect(answer).toEqual({
    projectKey: 'app',
    name: 'App',
    branch: 'dev',
    measures: [
      { metric: 'new_bugs', value: '0', bestValue: true },
      { metric: 'coverage', value: '97.4', bestValue: false },
    ],
    noValue: ['new_coverage'],
  })
})

test('measures need one to 20 metric keys', async () => {
  const { ctx, calls } = fakeCtx()

  await expect(measures(ctx, { projectKey: 'app' })).rejects.toThrow('metricKeys is required')
  await expect(measures(ctx, { projectKey: 'app', metricKeys: [] })).rejects.toThrow('non-empty list')
  await expect(measures(ctx, { projectKey: 'app', metricKeys: Array.from({ length: 21 }, (_, i) => `m${i}`) })).rejects.toThrow('at most 20')
  expect(calls).toEqual([])
})

test('file measures list each file of a pull request with its new-code values, sorted by one metric', async () => {
  const { ctx, calls } = fakeCtx({
    measuresTree: {
      paging: { pageIndex: 1, pageSize: 20, total: 2 },
      components: [
        { path: 'src/A.kt', measures: [{ metric: 'new_uncovered_lines', periods: [{ index: 1, value: '5' }], period: { index: 1, value: '5' } }] },
        { name: 'B.kt', measures: [{ metric: 'new_uncovered_lines', period: { index: 1, value: '2' } }, { metric: 'coverage', value: '50' }] },
      ],
    },
  })

  const answer = parsed(
    await fileMeasures(ctx, { projectKey: 'app', metricKeys: ['new_uncovered_lines', 'coverage'], pullRequest: '71', sortMetric: 'new_uncovered_lines', descending: true, q: 'kt' }),
  )

  expect(calls).toEqual([
    {
      endpoint: 'measuresTree',
      params: {
        component: 'app', metricKeys: 'new_uncovered_lines,coverage', qualifiers: 'FIL', strategy: 'all', p: 1, ps: 20, pullRequest: '71', q: 'kt',
        s: 'metricPeriod', metricSort: 'new_uncovered_lines', metricPeriodSort: 1, metricSortFilter: 'withMeasuresOnly', asc: 'false',
      },
    },
  ])
  expect(answer).toEqual({
    projectKey: 'app',
    pullRequest: '71',
    total: 2,
    page: 1,
    pageSize: 20,
    files: [
      { path: 'src/A.kt', measures: { new_uncovered_lines: '5' } },
      { path: 'B.kt', measures: { new_uncovered_lines: '2', coverage: '50' } },
    ],
  })
})

test('file measures sort ascending by default, an overall metric on the metric value, and send no sort without sortMetric', async () => {
  const { ctx, calls } = fakeCtx()

  await fileMeasures(ctx, { projectKey: 'app', metricKeys: ['coverage'], sortMetric: 'coverage' })
  await fileMeasures(ctx, { projectKey: 'app', metricKeys: ['coverage'] })

  const base = { component: 'app', metricKeys: 'coverage', qualifiers: 'FIL', strategy: 'all', p: 1, ps: 20 }
  expect(calls).toEqual([
    { endpoint: 'measuresTree', params: { ...base, s: 'metric', metricSort: 'coverage', metricSortFilter: 'withMeasuresOnly', asc: 'true' } },
    { endpoint: 'measuresTree', params: base },
  ])
})

test('file measures refuse a missing metric list and a non-boolean descending, before any request', async () => {
  const { ctx, calls } = fakeCtx()

  await expect(fileMeasures(ctx, { projectKey: 'app' })).rejects.toThrow('metricKeys is required')
  await expect(fileMeasures(ctx, { projectKey: 'app', metricKeys: ['bugs'], descending: 'yes' })).rejects.toThrow('descending must be')
  expect(calls).toEqual([])
})
