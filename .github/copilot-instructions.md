# AGENT.md — PyCharm Lite for VS Code (`pycharm-lite`)

## 1. Project Overview & Scope

`pycharm-lite` is a lightweight, universal VS Code extension that brings PyCharm's high-productivity Python micro-ergonomics, smart completions, and code intentions to VS Code—without running a heavy background indexer or external Python process.

### In-Scope Features
1. **Postfix Completions** (`CompletionItemProvider`)
   - Transform preceding expressions cleanly via dot-triggers:
     - `.print` → `print(expr)`
     - `.return` / `.ret` → `return expr`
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
6. **Smart Editing Commands** (`TextEditorCommand`)
   - **Complete Current Statement (`Ctrl+Shift+Enter` / `Cmd+Shift+Enter`):** Balance unclosed `()`, `[]`, `{}`, append `:` when on compound statement headers (`if`, `elif`, `else`, `for`, `while`, `def`, `class`, `with`, `try`, `except`, `finally`, `match`, `case`), and insert a properly indented newline.
   - **Smart String Split:** Split long string literals across lines cleanly with preserved quotes and indentation.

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
| **AST Parser** | `web-tree-sitter` + `tree-sitter-wasms` (`tree-sitter-python.wasm`) | Fault-tolerant <2ms incremental Python parsing via WebAssembly (zero `node-gyp`) |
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
- **Version-Keyed AST Cache:** Cache parsed Tree-sitter `Tree` instances keyed by document URI + `document.version`. Dispose stale `Tree` objects (`tree.delete()`) to prevent WASM heap leaks.
- **Zero Main-Thread Blocking:** Never use synchronous filesystem calls (`fs.readFileSync`) during editor interactions; initialize WASM once lazily as a shared singleton promise.
- **Algorithmic Efficiency:** Use `Map` and `Set` for symbol/key lookups (`O(1)`) instead of repeated linear array scans.

### C. Reusable, Decoupled Architecture
- **Pure Core vs. VS Code Adapter:** Keep AST inspection, expression extraction, naming heuristics, and text-transform planners in reusable pure modules (`src/core/`) so multiple features share the same helpers and Vitest can test them directly without launching an Electron host.
- **Data-Driven Registries:** Implement postfix templates, dunder signatures, and statement headers as declarative, extensible registries rather than monolithic `if/else` chains.
- **Cross-Platform Paths:** Exclusively use `vscode.Uri.joinPath` or `node:path`—never hardcode `/` or `\` separators.
