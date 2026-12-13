# L030-with-functions

`with` can replace a user function or a builtin.

- `with f as value` makes every call to `f` return `value`.
- `with f as g` calls `g` with the original arguments.
- `with f as count` uses the builtin `count` as the replacement.
- `with count as value` replaces a builtin call.
- A replacement function sees the original target function, so `g(x) := f(x)` does not recurse through `with f as g`.
- Replacements apply to indirect rule calls and nest inside other `with` scopes.
- A captured output argument matches the replacement's result.
