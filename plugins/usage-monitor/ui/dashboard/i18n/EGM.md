# Dashboard i18n

## Overview

Bilingual (`en-US` / `pt-BR`) message dictionaries and the translation runtime. `index.js` keeps a reactive `i18nStore` (`../core/reactive.js`) with the user's language setting and the resolved locale. Components subscribe to `locale` to re-render. Language normalization comes from the external `shared/settings-normalization.mjs` (`normalizeLanguageSetting`).

## Interface

- `[index.js:t]` `t(key, vars?) -> string`. Translates a key with optional `{name}` interpolation.
- `[index.js:i18nStore]` Reactive store. Initial state is `{ language: 'auto', locale: detectHostSystemLocale() }`.
- `[index.js:setI18nLanguage]` `setI18nLanguage(rawLang) -> locale`. `[index.js:setHostLocaleHint]` `setHostLocaleHint(rawLocale) -> locale`. `[index.js:getHostLocaleHint]` returns the current hint.
- `[index.js:getEffectiveLocale]`, `[index.js:isEnglishLocale]`, `[index.js:isPortugueseLocale]`, `[index.js:detectHostSystemLocale]` and `[index.js:normalizeI18nLanguage]` Locale queries and language normalization.
- `[index.js:I18N_DICTIONARIES]` A frozen map `{ 'en-US', 'pt-BR' }`.
- `[en-US.js:I18N_MESSAGES_EN_US]` / `[pt-BR.js:I18N_MESSAGES_PT_BR]` Flat, frozen dictionaries keyed by dotted strings. Namespaces include `nav.`, `header.`, `fmt.`, `capsule.`, `health.`, `ctx.`, `quota.`, `live.`, `cons.`, `steps.`, `stepCol.`, `settings.` and `chart.`. Placeholders use single braces, such as `{count}`.

## Invariants

- `[index.js:I18N_DICTIONARIES]` Only `en-US` and `pt-BR` are supported.
- `[index.js:t]` Lookup order: the current locale's dictionary, then `I18N_MESSAGES_EN_US`, then the raw key. Placeholders are replaced only when `vars` is provided. A missing variable becomes `''`.
- `[index.js:setI18nLanguage]` The `'auto'` language resolves through `detectHostSystemLocale()`. The store is written only when the language or the locale changes.
- `[index.js:setHostLocaleHint]` The host hint changes the locale only while `language === 'auto'`. An explicit language is never overridden.
- `[index.js:normalizeHostLocaleHint]` A blank hint clears it. A hint starting with `pt` maps to `pt-BR`. Anything else maps to `en-US`.
- `[index.js:detectHostSystemLocale]` Precedence: the host hint, then `navigator.language`, then `en-US`.
- `[en-US.js:I18N_MESSAGES_EN_US]` / `[pt-BR.js:I18N_MESSAGES_PT_BR]` Both dictionaries must keep the same key set. Currently both have 645 keys in the same order. A key that is missing in `pt-BR` silently falls back to English.

## Side Effects

- `[index.js:detectHostSystemLocale]` Reads `navigator.language` inside a guard and `try/catch`, including once when the module is imported.
- `[index.js:hostLocaleHint]` Module-level mutable hint, written only by `setHostLocaleHint`.
- `[index.js:setI18nLanguage]` / `[index.js:setHostLocaleHint]` Write `{ language, locale }` to `i18nStore`. No DOM attribute writes, storage or network.

## Verification

- Run: `pnpm --filter usage-monitor test`
- Targeted, from `plugins/usage-monitor`: `node --test tests/modern-ui.test.mjs tests/surface-scope.test.mjs`
