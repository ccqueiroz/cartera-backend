# STATE

## Testing

> From `AGENTS.md`, `package.json`, `.github/workflows/ci-cd.yml` - confirmed by the user on 2026-12-17.

| Code layer | Test type | Depth | Location | Command |
| --- | --- | --- | --- | --- |
| Entity / VO | unit, no doubles | red first by an assertion; `src/features/` at 85% or more | next to the file, `src/features/**/domain/` | `npm run --silent test:ci:unit` |
| Use case / schema | unit, no IO: the feature's in-memory repository, other features' ports as literals | red first by an assertion; errors asserted by `code`; `src/features/` at 85% or more | next to the file, `src/features/**/application/` | `npm run --silent test:ci:unit` |
| Shared kernel | unit | red first by an assertion; `src/shared/kernel/` at 90% or more | next to the file, `src/shared/kernel/` | `npm run --silent test:ci:unit` |
| Repository | contract, the same `describe.each` on the in-memory adapter and on the Firestore adapter over the emulator | each `infra/persistence/` folder at 95% or more in lines, statements and functions and 90% or more in branches | next to the file, `src/features/**/infra/persistence/` | `npm run --silent test:ci:unit` |
| Controller, routes registry, factory, gateway adapter, `src/bootstrap/`, `src/shared/http/` | unit, use cases and middleware as `jest.fn` | one small spec each; outside the coverage gate | next to the file | `npm run --silent test:ci:unit` |
| Slice | in process: factory, emulator db, real `VerifyTokenMiddleware` and `ErrorMiddleware` | wiring, guard, validation and the `{message, code}` envelope | `src/features/<feature>/<feature>.slice.spec.ts` | `npm run --silent test:ci:unit` |
| e2e-live | e2e against the staging project | run only by the maintainer, never by an agent | `test/e2e/*.e2e-live.spec.ts` | - |
