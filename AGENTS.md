# Agent instructions

## Project

FACTR runs Factorio's headless tests from a TypeScript ESM CLI and Node API.
Requires Node.js 22.18 or newer.

- `src/index.ts`: public `factr(options)` API returning `{ tap }`. Keep raw TAP
  streaming separate from terminal output and process exit-status handling.
- `src/cli.ts`: CLI options, terminal formatting, raw TAP output, and exit status.
- `src/test.ts`: discovery, glob expansion, and scheduling. Each `Test` represents
  one Factorio run; `Tests` expands scenarios and saves into individual tests.
- `src/factorio/`: Factorio configuration, mods, discovery, and process-launching
  helpers. Reuse these helpers; low-level spawning lives in `src/util/spawn.ts`.
- `src/cleanroom.ts`: per-run isolation. Always clean up, including on failure;
  remove mod symlinks without deleting their targets or modifying the base install.

## Development

- Follow existing TypeScript types, explicit `.ts` import extensions, and
  `.prettierrc`. Edit source, not generated `dist/` files.
- Preserve promise-based concurrency and the shared `jobs` limit; do not add
  test-runner worker subprocesses or unbounded parallel execution.
- Keep cancellation scoped to a runner's AbortSignal. Stop scheduling, terminate
  its active children, and await hooks/cleanup; only the CLI owns process signals.
- Keep mod selection explicit. Do not automatically enable or disable built-in
  mods in cleanroom setup. ZIP mods support exact scenario names, not globbing.
- Update relevant JSON schemas and documentation when changing test specs or APIs.
- Maintain the standalone mod-testing skill in `src/agent-skill.ts`. Update it
  whenever runner behavior, CLI options, test layout, schemas, or configuration
  changes affect its guidance. Keep its examples runnable and ensure the published
  CLI emits the complete skill with `factr --agent-skill`.
- Keep the agent skill token-efficient without losing actionable detail:
  consolidate repeated guidance, use compact examples, and retain runner-specific
  requirements, limitations, and failure semantics.

## Validation

- `npm run typecheck`: check TypeScript.
- `npm run build`: compile to `dist/`, including API declarations.
- After building, run affected tests with `node --test test/<name>.test.js`.
  Tests import compiled modules; `npm test` builds and runs the default suite.
- `npm run test:all`: also enable real Factorio integration tests, using
  `FACTR_INTEGRATION_FACTORIO` or automatic detection. Missing Factorio fails;
  platform-specific skips still apply.
- Real Factorio integration tests are opt-in: set `FACTR_INTEGRATION_FACTORIO`
  to the executable path before running `test/runner.test.js`.
- Use `npm run dev -- <args>` for local CLI checks. Release scripts create a
  version commit and tag; do not run them unless explicitly requested. Pushing
  a version tag triggers npm publishing.
