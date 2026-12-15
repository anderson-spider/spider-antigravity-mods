# Code Smells Baseline (Fowler)

On-demand heuristic baseline for the **Standards** axis of `gitlab-code-review`, adapted from chapter 3 of Martin Fowler's *Refactoring*.

## Rules

- **Repo standards always override:** If the repository documents a pattern or convention, follow the repository's rules instead of flagging a smell.
- **Heuristics, never hard violations:** Always label findings as judgement calls (`possible <Smell>`), quote the exact hunk, and attach a concrete suggested fix.
- **Skip linter/CI territory:** Never flag formatting, naming casing, or rules already enforced by linters or CI.
- **Report-only:** Smells stay in the chat report and are **never** saved as GitLab draft notes on their own.

## The 12 Smells

| Smell | Signal in the diff | Suggested fix |
| :--- | :--- | :--- |
| **Mysterious Name** | A function, variable, type, or flag hides its intent or misleads readers about side effects. | Rename to state the behavior or domain concept plainly. |
| **Duplicated Code** | The same non-trivial logic or branch structure is repeated across blocks or files. | Extract a shared helper or parameterize the varying part (only when the shared concept is real, not coincidental). |
| **Feature Envy** | A function reaches repeatedly into another module or object's data to compute a result. | Move the logic closer to the data owner or expose a cohesive method on that module. |
| **Data Clumps** | The same 3+ parameters or fields travel together across signatures or helpers. | Group them into a named object/type with a clear domain boundary. |
| **Primitive Obsession** | Raw strings, numbers, or booleans encode domain states, units, or structured identifiers with scattered parsing/validation. | Introduce a narrow union type, value object, or dedicated parser at the boundary. |
| **Repeated Switches** | Multiple `switch`/`if-else` chains dispatch on the same type/status tag across files. | Centralize dispatch in a lookup map, discriminated handler table, or polymorphism. |
| **Shotgun Surgery** | One small conceptual change requires synchronized tiny edits across many unrelated files. | Consolidate the scattered responsibility behind a single cohesive module or interface. |
| **Divergent Change** | One file or module is modified for multiple unrelated reasons or layers in the same change. | Split along the distinct axes of change so each unit owns one responsibility. |
| **Speculative Generality** | Unused hooks, single-use abstraction layers, dead parameters, or flags added "just in case". | Inline or remove the unused indirection until a second concrete caller exists. |
| **Message Chains** | Deep chained navigation (`a.b().c().d()`) couples callers to internal object graphs. | Hide the traversal behind a narrow helper or method on the immediate collaborator. |
| **Middle Man** | A class or wrapper delegates almost every call straight through without adding policy or translation. | Remove the pass-through layer and talk to the underlying collaborator directly. |
| **Refused Bequest** | A subclass or implementation ignores, stubs out, or throws on inherited/interface behavior. | Replace inheritance with composition or narrow the interface to the contract actually upheld. |
