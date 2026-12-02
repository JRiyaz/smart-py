# Copilot Instructions — PyCharm Lite for VS Code (`pycharm-lite`)

## 1. Project Overview & Scope

`pycharm-lite` is a lightweight, universal VS Code extension that brings PyCharm's high-productivity Python micro-ergonomics, smart completions, and code intentions to VS Code—without running a heavy background indexer or external Python process.

Support Python files, untitled Python buffers, and Python code cells in `.ipynb` notebooks. Analysis is local to the current document or cell; do not assume cross-cell state.

### In-Scope Features
1. **Postfix Completions** (`CompletionItemProvider`)
   - Transform preceding expressions cleanly via dot-triggers:
     - `.print` → `print(expr)`
     - `.return` → `return expr` (`.ret` filters to the same item; don't duplicate completion entries)
     - `.if` → `if expr:`
     - `.nn` → `if expr is not None:`
     - `.none` → `if expr is None:`
     - `.not` → `not expr`
     - `.len` → `len(expr)`
     - `.for` → `for item in expr:` (with smart singularized loop variable naming)
     - `.enum` → `for i, item in enumerate(expr):`
     - `.var` → `inferred_name = expr`
     - `.try` → `try:\n    expr\nexcept Exception as err:`
     - `.await` → `await expr`
     - `.isinst` → `isinstance(expr, Type)`
2. **Smart Signatures, Overrides & Contextual Snippets** (`CompletionItemProvider`)
   - Auto-complete `def` method signatures inside classes with automatic `self` or `cls` (`@classmethod`) and none for `@staticmethod`.
   - Full Python dunder method signature templates (`__init__`, `__repr__`, `__str__`, `__eq__`, `__enter__`, `__exit__`, `__len__`, `__iter__`, `__getitem__`, `__call__`, `__post_init__`).
   - Same-file base class method override completion with automatic `super().method(...)` body generation.
   - Contextual snippets: `main` → `if __name__ == "__main__":`, `super` → `super().current_method(forwarded_args)`.
3. **Smart Naming & Local Structure Completions** (`CompletionItemProvider`)
   - Suggest idiomatic `snake_case` variable names from class constructors/calls (`user_service = UserService()`) and plural iterables (`for user in users:`).
   - Suggest known string literal keys from in-scope dictionaries when indexing `data["..."]` or calling `data.get("...")`.
4. **Auto `f`-String Upgrade** (`workspace.onDidChangeTextDocument`)
   - Automatically prepend `f` to plain string literals (`"hello {user}"` → `f"hello {user}"`) when `{identifier}` interpolation is typed inside a non-raw, non-byte string, and verified against known identifiers in the document.
5. **Code Intentions / Quick Actions** (`CodeActionProvider`)
   - **`__init__` Field Assignment:** Generate missing `self.param = param` assignments from `__init__` parameters in one click (`Alt+Enter` / `Ctrl+.`).
   - **Cycle String Quotes:** Seamlessly convert `'...'` ↔ `"..."` ↔ `"""..."""` while handling inner quote escaping cleanly.
   - **Surround With / Unwrap:** Wrap complete sibling statements in a Python block, or lift a simple block's body without discarding alternative branches.
   - **Convert to f-string:** Rewrite conservative, semantics-preserving subsets of `.format()` and `%s` formatting. Do not confuse this with the opt-in auto f-string listener.
   - **Create Method from Usage:** Generate a local instance method stub from a `self.method(...)` call when the target can be resolved conservatively.
6. **Smart Editing Commands** (`TextEditorCommand`)
   - **Complete Current Statement (`Ctrl+Shift+Enter` / `Cmd+Shift+Enter`):** Balance unclosed `()`, `[]`, `{}`, append `:` when on compound statement headers (`if`, `elif`, `else`, `for`, `while`, `def`, `class`, `with`, `try`, `except`, `finally`, `match`, `case`), and insert a properly indented newline.
   - **Smart String Split:** Split long string literals across lines cleanly with preserved quotes and indentation.
   - **Syntax-aware Selection:** Navigate between meaningful Python syntax siblings without duplicating VS Code's built-in Expand Selection.

### Out-of-Scope
- Full project-wide static type checking (delegated to Pylance / BasedPyright / `ty`).
- OS-specific native binaries or Python subprocesses.

---

## 2. Technology Stack & Cross-OS Architecture

All dependencies and build outputs **must** remain 100% OS-agnostic so a single `.vsix` runs identically on **Windows, macOS, and Linux** (x64 & ARM64):

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Language** | TypeScript 5.x (`strict: true`, ESNext target) | Type-safe extension & AST logic |
| **Package Manager** | `pnpm` | Fast, deterministic dependency management |
| **AST Parser** | `web-tree-sitter` + `tree-sitter-wasms` (`tree-sitter-python.wasm`) | Fault-tolerant incremental Python parsing via WebAssembly (zero `node-gyp`) |
| **Extension Host** | VS Code Extension API (`^1.90.0`) | Completion, CodeAction, DocumentChange, and Command providers |
| **Bundler** | `esbuild` | Bundles extension + copies `.wasm` runtime assets into `dist/` |
| **Test Runner** | `vitest` | Fast ESM unit & AST transformation tests |
| **Packager** | `@vscode/vsce` | Universal cross-platform `.vsix` packaging |

---

## 3. Mandatory Coding Rules for Agents

Every contribution by an agent or developer **must** adhere to these rules:

### A. Always Use Latest Syntax
- Write modern **TypeScript 5.x+ / ES2024+** syntax everywhere:
  - Use `import type` for type-only imports and `node:` specifiers (`node:path`, `node:fs/promises`, `node:url`) for Node built-ins.
  - Prefer `satisfies`, `as const`, `readonly` tuples/arrays, discriminated unions, optional chaining (`?.`), nullish coalescing (`??`), logical assignment (`??=`, `||=`), `Object.hasOwn()`, `String.prototype.replaceAll()`, and `Array.prototype.at()`.
  - Never use `var`, CommonJS `require()`, TypeScript `namespace`, or untyped `any`.

### B. Optimized for Sub-Millisecond Latency
- **Early Exit First:** Perform cheap string/character checks on the current line *before* requesting an AST parse or walking nodes.
- **Version-Keyed AST Cache:** Reuse `PythonAstEngine.readDocument` for incremental, version-aware parsing; keep reads synchronous and never return a `Tree` or `Node` from the callback. Delete owned transient trees in `finally`.
- **Zero Main-Thread Blocking:** Never use synchronous filesystem calls (`fs.readFileSync`) during editor interactions; initialize WASM once lazily as a shared singleton promise.
- **Algorithmic Efficiency:** Use `Map` and `Set` for symbol/key lookups (`O(1)`) instead of repeated linear array scans.
- **Keep Work Local:** Walk only the relevant nodes; don't scan a project or a whole AST on every keystroke. Reuse one parse across related actions, honor cancellation where available, and reject stale edits after async work. Measure hot-path changes rather than assuming a latency target was met.

### C. Reusable, Decoupled Architecture
- **One Feature per File:** Put each new feature in its own named module. Keep registration and provider entry points thin; don't add unrelated feature logic to an existing feature file.
- **Pure Core vs. VS Code Adapter:** Keep AST inspection, expression extraction, naming heuristics, and text-transform planners in reusable pure modules (`src/core/`) so multiple features share the same helpers and Vitest can test them directly without launching an Electron host.
- **Data-Driven Registries:** Implement postfix templates, dunder signatures, and statement headers as declarative, extensible registries rather than monolithic `if/else` chains.
- **Cross-Platform Paths:** Exclusively use `vscode.Uri.joinPath` or `node:path`—never hardcode `/` or `\` separators.
- **Safe Rewrites:** Preserve evaluation order, indentation, line endings, and comments. If the AST is ambiguous or a rewrite cannot preserve intended behavior, don't offer the action.
- **Verification:** Add focused regression tests for new behavior and representative rejected inputs. Run `pnpm typecheck`, `pnpm test`, and `pnpm build` as applicable. `pnpm package` rebuilds production assets before creating the universal VSIX. Use Node.js 22.12 or later.
- **Test Layout:** Every source module in `src/core/` or `src/features/` must have a matching `tests/core/<name>.test.ts` or `tests/features/<name>.test.ts`, respectively. Keep reusable fixtures and mocks outside the module suites. Add or update the matching suite when adding, changing, or moving a module.
- **Full Regression Run:** Keep `tests/extension.integration.test.ts` covering all user-facing features through the registered extension entry points and add a scenario for each new feature. Run unfiltered `pnpm test` for every code change, even a one-file fix, so all module tests and the integration suite run together. Focused runs are useful during development but do not replace the full run.
- **Coverage:** Run `pnpm test:coverage` on the full suite and review the V8 report for all `src/**/*.ts`, including extension activation. The goal is **above 99.5%** for statements, branches, functions, and lines. Vitest enforces a **99.5% minimum** for statements, lines, and functions; branches are still below target. Prioritize meaningful behavior and failure paths rather than excluding source or adding tests just to raise the number.
  - Verified baseline (211 passing tests): **99.52% statements**, **96.52% branches**, **100% functions**, **99.63% lines**. The report is generated at `coverage/index.html`, with machine-readable totals in `coverage/coverage-summary.json`.
- **Bug Log:** In the same change as every bug fix, add or update an entry in the root [BUG.md](../BUG.md). Record the symptom and affected context, the reason it happened if known, what fixed it, and how the fix was verified. Link relevant issues, commits, or regression tests when available. Group related fixes without omitting distinct symptoms, and don't list an unresolved issue as fixed.
- **Feature Guide:** In the same change that adds or changes a user-facing feature, update the root [FEATURE.md](../FEATURE.md). Explain how to trigger it, what it does, and where it works. Include an example, relevant settings or shortcuts, and important limitations when applicable. Update or remove the entry when the behavior changes or the feature is removed.
- **Keybindings:** [keybindings.json](../keybindings.json) is the reference source (JSONC with notes; excluded from the VSIX) for the shortcuts contributed in `package.json` under `contributes.keybindings`. Keep both in sync: when adding, changing, or removing a keybinding, update `keybindings.json` first and mirror only `key`, `command`, `when`, and `args` into `package.json` unchanged. Never alter an existing binding unless asked, and update the Custom Keybindings section of [FEATURE.md](../FEATURE.md) if the count or behavior changes.
