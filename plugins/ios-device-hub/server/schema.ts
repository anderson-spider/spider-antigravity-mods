// Compile-time JSON Schema verification helpers tied to ToolInputs.
// Supports nested object schemas (e.g. ios_ui_prefs_update.lastFilter) under strict + erasableSyntaxOnly.

/** Every ordering of the union `U`, so a tuple of this type lists each member exactly once. */
type Permutations<U, A = U> = [U] extends [never] ? [] : A extends unknown ? [A, ...Permutations<Exclude<U, A>>] : never

type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T]

declare const ALL_OF: unique symbol

/** An `enum` built by `allOf` for exactly the union `V`: keeps hand-written, subset, or superset arrays out. */
export type AllOf<V extends string> = readonly V[] & { readonly [ALL_OF]: (value: V) => V }

/** True when a member of the tuple `A` appears twice. */
type HasDuplicate<A extends readonly unknown[]> = A extends readonly [infer H, ...infer R]
  ? H extends R[number]
    ? true
    : HasDuplicate<R>
  : false

/**
 * The JSON Schema of one property, tied to the type `V` of the same property in `ToolInputs`.
 * Supports primitives, string literal unions via `allOf`, arrays, `string | number`, nullable unions (`T | null`),
 * and nested objects. Number/boolean literals and functions fail closed (`never`).
 */
type ObjectSchemaBody<T> = {
  properties: { [K in keyof T]-?: PropertySchema<Required<T>[K]> }
} & ([RequiredKeys<T>] extends [never] ? { required?: [] } : { required: Permutations<RequiredKeys<T>> })

type NonNullPropertySchema<V> = [V] extends [boolean]
  ? boolean extends V
    ? { type: 'boolean' }
    : never
  : [V] extends [number]
    ? number extends V
      ? { type: 'number' } | { type: 'integer' }
      : never
    : [V] extends [string]
      ? string extends V
        ? { type: 'string' }
        : { type: 'string'; enum: AllOf<V> }
      : [V] extends [readonly (infer I)[]]
        ? { type: 'array'; items: PropertySchema<I> }
        : [V] extends [string | number]
          ? [string | number] extends [V]
            ? { type: readonly ['string', 'number'] } | { type: readonly ['string', 'integer'] }
            : never
          : [V] extends [object]
            ? V extends (...args: never[]) => unknown
              ? never
              : SchemaFor<V>
            : never

type NullablePropertySchema<V> = [V] extends [never]
  ? { type: 'null' }
  : [V] extends [boolean]
    ? boolean extends V
      ? { type: readonly ['boolean', 'null'] }
      : never
    : [V] extends [number]
      ? number extends V
        ? { type: readonly ['number', 'null'] } | { type: readonly ['integer', 'null'] }
        : never
      : [V] extends [string]
        ? string extends V
          ? { type: readonly ['string', 'null'] }
          : { type: readonly ['string', 'null']; enum: AllOf<V> }
        : [V] extends [readonly (infer I)[]]
          ? { type: readonly ['array', 'null']; items: PropertySchema<I> }
          : [V] extends [string | number]
            ? [string | number] extends [V]
              ? { type: readonly ['string', 'number', 'null'] } | { type: readonly ['string', 'integer', 'null'] }
              : never
            : [V] extends [object]
              ? V extends (...args: never[]) => unknown
                ? never
                : { type: readonly ['object', 'null'] } & ObjectSchemaBody<V>
              : never

type PropertySchema<V> = { description?: string } & (unknown extends V
  ? unknown
  : [null] extends [V]
    ? NullablePropertySchema<Exclude<V, null>>
    : NonNullPropertySchema<V>)

/**
 * Ties a tool's `inputSchema` to its `ToolInputs` entry: `satisfies SchemaFor<ToolInputs[...]>` fails tsc when
 * properties mismatch, `required` keys disagree, property types/items disagree, or enum members are incomplete/duplicated.
 */
export type SchemaFor<T> = {
  type: 'object'
} & ObjectSchemaBody<T>

/**
 * Returns the members of string union `V` unchanged at runtime while verifying exhaustiveness and uniqueness at compile time.
 */
export const allOf =
  <V extends string | undefined>() =>
  <const A extends readonly Exclude<V, undefined>[]>(
    ...values: A &
      (number extends A['length']
        ? never
        : [Exclude<V, undefined | A[number]>] extends [never]
          ? HasDuplicate<A> extends true
            ? never
            : unknown
          : never)
  ): A & AllOf<Exclude<V, undefined>> =>
    values as unknown as A & AllOf<Exclude<V, undefined>>
