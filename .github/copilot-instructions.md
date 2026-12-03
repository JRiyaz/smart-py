# Copilot Instructions — PyCharm Lite (`pycharm-lite`)

## 1. Overview

A lightweight, universal VS Code extension bringing PyCharm-style Python ergonomics (completions, intentions, editing commands) with no heavy indexer or external Python process.

- Works in Python files, untitled Python buffers, and Python cells in `.ipynb` notebooks. Analysis is local to the current document or cell; never assume cross-cell state.
- The feature list, triggers, settings, and limitations live **only** in [FEATURE.md](../FEATURE.md). Don't duplicate them here.
- Out of scope: project-wide type checking (left to Pylance / BasedPyright / `ty`) and OS-specific native binaries or Python subprocesses for editor features.

## 2. Stack

All dependencies and outputs must stay OS-agnostic so one `.vsix` runs on Windows, macOS, and Linux (x64 & ARM64).

TypeScript 5.x (`strict`, ESNext) · `pnpm` · `web-tree-sitter` + `tree-sitter-wasms` (Python WASM, no `node-gyp`) · VS Code API `^1.90.0` · `esbuild` (bundles and copies `.wasm` into `dist/`) · `vitest` · `@vscode/vsce`. Use Node.js 22.12+.

## 3. Coding Rules

### Syntax
- Modern TS 5.x / ES2024+: `import type`, `node:` specifiers, `satisfies`, `as const`, `readonly`, discriminated unions, `?.`, `??`, `??=`, `Object.hasOwn()`, `replaceAll()`, `.at()`.
- Never use `var`, `require()`, `namespace`, or `any`.

### Performance
- **Early exit:** cheap string/character checks on the current line before any AST parse.
- **AST cache:** reuse `PythonAstEngine.readDocument` (version-keyed, synchronous); never return a `Tree`/`Node` from the callback; delete owned transient trees in `finally`.
- **No blocking:** no sync filesystem calls during editor interactions; initialize WASM once as a shared lazy promise.
- Use `Map`/`Set` for lookups. Walk only relevant nodes; never scan a whole project or AST per keystroke.
- Honor cancellation, reject stale edits after async work, and measure hot-path changes.

### Architecture
- One feature per module; keep registration and provider entry points thin.
- Pure logic (AST inspection, expression extraction, naming, text-transform planning) goes in `src/core/` so it is shared and testable without an Electron host; VS Code adapters go in `src/features/`.
- Use declarative registries (postfix templates, dunder signatures, statement headers) instead of `if/else` chains.
- Paths: only `vscode.Uri.joinPath` or `node:path`; never hardcode separators.
- Safe rewrites: preserve evaluation order, indentation, line endings, and comments. If the AST is ambiguous or behavior can't be preserved, don't offer the action.

## 4. Testing & Verification

- Every module in `src/core/` or `src/features/` needs a matching `tests/core/<name>.test.ts` or `tests/features/<name>.test.ts`. Keep shared fixtures and mocks outside the suites.
- Add focused regression tests for new behavior and representative rejected inputs.
- `tests/extension.integration.test.ts` must cover every user-facing feature through the registered entry points; add a scenario for each new feature.
- For every code change run `pnpm typecheck`, unfiltered `pnpm test`, and `pnpm build` (focused runs are only for development). `pnpm package` builds the VSIX.
- Run `pnpm test:coverage` on the full suite. Target above 99.5% for statements, branches, functions, and lines; Vitest enforces 99.5% for statements, lines, and functions. Prioritize meaningful behavior over excluding code.

## 5. Documentation Upkeep (same change as the code)

- **Bug fix:** add or update an entry in [BUG.md](../BUG.md): symptom and context, cause, fix, verification (link issues/commits/tests). Don't list unresolved issues as fixed.
- **User-facing feature change:** update [FEATURE.md](../FEATURE.md): trigger, behavior, where it works, example, settings/shortcuts, limitations. Remove entries for removed features.
- **Keybindings:** [keybindings.json](../keybindings.json) is the reference source (JSONC, excluded from the VSIX). Update it first, then mirror only `key`, `command`, `when`, `args` into `package.json` `contributes.keybindings`. Never alter an existing binding unless asked, and update the Custom Keybindings section of FEATURE.md if the count or behavior changes.
