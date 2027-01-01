export const agentSkill: string = `---
name: factorio-factr
description: Write and run Factorio mod unit tests, regressions, and headless integration tests via npx.
---

# Factorio mod testing

Requires Node.js 22.18+ and installed Factorio 2.1+ with headless testing support.
Inspect existing tests, mod APIs, dependencies, and supported game versions first.

## Run
\`\`\`sh
npx factorio-factr --tests-path ./tests
npx factorio-factr --tests-path ./tests --tests-filter 'suite*/test*' --output tap
\`\`\`

- --factorio-path "/path/to/factorio": executable override; otherwise auto-detected.
- --tests-filter (alias --test-filter): suite glob or suite-glob/test-glob;
  selects directories, not expanded scenario names.
- --jobs: positive integer or cores; default 2. --output: spec (default) or raw tap.
- Exit 0 means pass; nonzero means test/runner failure. Runner errors go to stderr.
- npx factorio-factr --help lists options; --agent-skill prints this guide.

## Layout
\`\`\`text
tests/                      --tests-path root
  smoke/                    suite
    item-registration/      test
      test.json             required, strict JSON
      control.lua           optional test scenario
      hooks.mjs             optional Node.js before/after hooks
    saved-world/            another test
      test.json
      saves/sample.zip      optional save
\`\`\`

Discovery requires root/suite/test/test.json, without extra suite nesting.
Names derive from directories. JSON must have no comments or trailing commas.

## Minimal test
tests/smoke/item-registration/test.json:

\`\`\`json
{"mods": {"base": true, "my-mod": true}, "ticks": 600}
\`\`\`

Adjacent control.lua (replace mod/prototype names with real ones from the mod):
\`\`\`lua
script.on_event(defines.events.on_tick, function()
  assert(prototypes.item["my-mod-item"], "Missing my-mod-item")
  script.finish_test(true)
end)
\`\`\`

## Modes and configuration
- control.lua overrides scenario/save; only that file is copied into a temporary
  mod's scenario, not adjacent helpers/assets.
- Otherwise set exactly one field: "scenario": "my-mod/test-*" matches directories
  in the installed mod's scenarios folder; "save": "saves/*.zip" matches files
  relative to the test directory. Each match runs separately. Scenario names are
  suite/test/mod/scenario. ZIP mods require exact scenarios, e.g. my-mod/test-basic;
  unpack the mod for globbing. Saves must contain their own test logic.
- Each run has isolated config, mod list, settings, and writable data; user
  settings/mod selections are not inherited. Put the current checkout and
  dependencies in the selected install's mods directory; prefer folders/links
  over stale ZIPs. FACTR downloads neither mods nor Factorio. Do not overwrite
  installations without consent.
- mods: map of info.json mod names to true, false, or version strings. Include
  required built-ins (base), the tested mod, and dependencies. Scenario mods are
  auto-enabled unless explicitly disabled; list them for clarity.
- ticks: nonnegative --test-ticks limit; without it a test can run indefinitely.
  arg: string passed as --test-arg, readable as script.test_arg.
- maxOutputBytes: optional positive safe integer in test.json; combined stdout/
  stderr cap, default 16777216 (16 MiB). Overflow kills Factorio and fails, retaining
  the captured prefix; after may override. Does not bound the logfile on disk.
- settings: [{scope, name, value}]; scopes: startup, runtime-global,
  runtime-per-user. Value: {type, value}; types: bool, string, number, int (decimal
  string), color ({r,g,b,a} numbers), or none (omit value).
- configIni: section/key maps with string, boolean, or null values.
  Never override path.read-data or path.write-data.

## Node.js hooks
- Optional hooks.mjs exports before({test, cleanroom}) and/or
  after({test, cleanroom, result}); async functions are awaited per resolved run
  within --jobs. Use ESM exports; no package.json needed, even inside CommonJS.
- before runs after configuration, before Factorio. test exposes path/name/suite,
  spec and resolved save/scenario_mod/scenario/control_lua; cleanroom.factorio
  exposes write_data_path, mods_dir.path, config_ini.path and helpers. Save any
  in-memory config/mod/settings edits explicitly.
- Arguments are BeforeHookContext/AfterHookContext instances exported by the package.
- before: await ctx.copyFileToDataDir(src, dest) copies from the test directory
  into the cleanroom write directory.
- after runs before teardown, even on preparation/before/Factorio failure once
  cleanroom setup succeeds. result: {passed, ran, timedOut, outputLimitExceeded,
  stdout?, error?}; timedOut/outputLimitExceeded identify their failures; ran means
  Factorio launched, regardless of exit/termination; false for preparation, before,
  or launch failures. stdout is text on success/process failure, prepared only for
  after hooks; error is the original failure. await context.readLog() reads
  factorio-current.log as UTF-8 before teardown; read errors reject.
- --timeout <milliseconds> limits each subprocess, not preparation/hooks; positive
  integer up to 2147483647, unlimited if omitted. Expiry kills Factorio and fails
  with timedOut: true; after may override. Independent of the game tick limit.
- after returns undefined to preserve the outcome or {passed: boolean} to override
  Factorio's result. Import/preparation/hook/teardown errors always fail; throwing
  fails. Modules are shared/cached across concurrent runs: avoid per-run globals,
  never edit linked mods/base files, log to stderr, copy artifacts before teardown.

## Test design and pitfalls
- Assert observable behavior and edge cases, not just startup. Arrange needed
  surfaces/entities/forces/inventories; use deterministic inputs and game ticks,
  not wall-clock delays, connected players, or interactive UI.
- Test pure Lua code via require("__my-mod__.scripts.scriptUnderTest"); keep integration
  tests separate where useful. Shared helpers/assets belong in an enabled mod or
  mod scenario. Mods have separate Lua state: use gameplay or existing remote
  interfaces, not another mod's storage or requiring its control.lua.
- Call script.finish_test(true) only after assertions pass; assert/error or
  script.finish_test(false) fails. FACTR follows Factorio's exit status.
  Reaching ticks can succeed WITHOUT finish_test(true): it is NOT a failing
  timeout. Async tests need a tick watchdog that errors before the outer limit;
  never swallow failures or silently exhaust the limit.
- Run focused tests, then suite/full runs; verify regressions catch the original
  bug. Check exit status/diagnostics; report unavailable Factorio as untested.
`;
