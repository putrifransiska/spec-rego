# L029-with-docs

Implements `with input as ...` and `with data.... as ...` in `src/lang/with-docs.js`.

- Intercepts literals carrying `with` modifiers and evaluates their values in the surrounding body scope.
- Replaces the whole input document or a ground input path, then restores the outer context after the literal.
- Applies several modifiers in order and reads overridden data documents through `data` references.
- Evaluates negated literals against the replaced documents, so `not false with input as {}` holds.
