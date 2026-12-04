// Path cases shared by API and host tests.
import { BASE } from '../server/api.ts'

/** Inputs `buildUrl` must refuse, grouped by the guard that refuses them. */
export const REJECTED_GROUPS: Record<string, readonly unknown[]> = {
  'a value that is not a string': [undefined, null, 42, {}, { a: 1 }, ['/a']],
  'a path that does not start with a slash': ['https://evil.com', 'devices', ''],
  'two dots anywhere': ['/a/../b', '/a/..', '/a..b'],
  'a blank, a backslash or a fragment': ['/a b', '/a\tb', '/a\nb', '/a\\b', '/a#b'],
  'a control character': [
    '/tailnet/-/\x00',
    '/tailnet/-/\x01',
    '/tailnet/-/\x7f',
    '/tailnet/-/.\x00',
    '/tailnet/-/.\x01',
    '/tailnet/\x01-',
    '/tailnet/-\x7f/x',
    '/tailnet/-/devices?x=\x01',
    '/TAILNET/-/\x01',
  ],
  'a "%" in the path': ['/a/%2e%2e/b', '/a/%2E%2E/b', '/a%2Fb', '/a%5cb', '/%74ailnet/-', '/tailne%74/-', '/tailnet/%2d'],
  'an empty segment': [
    '//evil.com/x',
    '/tailnet//-',
    '/tailnet/-//',
    '/tailnet///-',
    '//tailnet/-',
    '/tailnet//',
    '/TAILNET//-',
  ],
  'a lone dot segment': [
    '/.',
    '/./',
    '/./tailnet/-',
    '/tailnet/./-',
    '/tailnet/-/.',
    '/tailnet/-/./',
    '/tailnet/-/.?x=1',
    '/tailnet/./-?x=1',
    '/tailnet/-/devices/.',
    '/tailnet/././-',
    '/tailnet/./-/devices',
  ],
  'a path the URL parser rewrites': [
    '/a<b',
    '/tailnet/-/devices"x',
    '/tailnet/{x}',
    '/tailnet/-/。',
    '/tailnet/é/devices',
    '/a^b',
    '/a`b',
    '/tailnet/{x}?q=1',
  ],
}

export const REJECTED: readonly unknown[] = Object.values(REJECTED_GROUPS).flat()

/** Paths `buildUrl` maps to `BASE + path`, query string untouched. */
export const ACCEPTED: readonly string[] = [
  '/',
  '/tailnet/-/devices',
  '/tailnet/-/devices/',
  '/tailnet/-/',
  '/tailnet/-/devices?x=%20',
  '/tailnet/-/devices?x=%2f',
  '/a?q=%20b',
  '/tailnet/-/keys?all=true&x=1',
  '/tailnet/-/keys?host=a.b&v=1.2',
  '/tailnet/-/keys?fields=all&host=a.b',
  '/tailnet/-/devices?fields=all&host=a.b',
  '/tailnet/example.com/devices',
  '/device/100.64.0.1',
  '/device/100.64.0.1/tags',
  '/tailnet/.hidden/x',
  '/tailnet/a./x',
  '/tailnet/user@example.com/keys',
  '/device/abc123/routes',
  '/tailnet/-/devices?q="a"',
]

export const urlOf = (path: string): string => BASE + path

/** Paths that DELETE the whole tailnet, in any case, with a trailing slash or a query string. */
export const TAILNET_DELETES: readonly string[] = [
  '/tailnet/-',
  '/tailnet/T1234CNTRL/',
  '/tailnet/-?x=1',
  '/tailnet/-?next=/x',
  '/TAILNET/-',
  '/Tailnet/T1234CNTRL/',
  '/tailnet/example.com',
]

/** DELETEs the write tool must still send: only whole-tailnet deletion is forbidden. */
export const ALLOWED_DELETES: readonly string[] = ['/tailnet/-/keys/k1', '/tailnet/-/keys/k1?x=1', '/device/1', '/tailnet/-/x']

export const invalidPathText = (path: unknown): string =>
  `Invalid path: ${String(path)}. Use something like /tailnet/-/devices.`
