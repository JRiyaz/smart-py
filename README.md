# PyCharm Lite for VS Code (`pycharm-lite`)

Lightweight, cross-platform Python ergonomics inspired by JetBrains PyCharm—powered by **TypeScript** and **WebAssembly (`web-tree-sitter`)** with zero OS-specific binaries or Python runtime overhead.

Works in `.py` files, untitled Python buffers, and Python code cells in `.ipynb` notebooks. Analysis is scoped to the current cell, so names and dictionary keys defined in other cells aren't suggested.

## Features

See [FEATURE.md](FEATURE.md) for examples, settings, and limitations for every feature.

**Optional colors:** Python docstring styling and the Debug Console palette each have their own off-by-default setting. Neither changes your selected theme.

### 1. Postfix Completions
Type `.` after any Python expression (including calls, subscripts, and multiline chains):
- `expr.print` → `print(expr)`
- `expr.return` → `return expr` (typing `expr.ret` selects the same completion)
- `expr.if` → `if expr:`
- `expr.nn` → `if expr is not None:`
- `expr.none` → `if expr is None:`
- `expr.not` → `not expr` (auto-parenthesizes compound expressions)
- `expr.len` → `len(expr)`
- `expr.for` → `for item in expr:` (smart singularized loop variable)
- `expr.enum` → `for i, item in enumerate(expr):`
- `expr.var` → `inferred_name = expr`
- `expr.try` → wraps expression in `try / except`
- `expr.await` → `await expr`
- `expr.isinst` → `isinstance(expr, ...)`

### 2. Smart Signatures, Overrides & Contextual Snippets
- **Method Receiver Detection:** Typing `def ` inside a class automatically inserts `self`, `cls` (under `@classmethod`), or no receiver (under `@staticmethod`).
- **Base Class Overrides:** Suggests inherited parent methods in the file and fills `return super().method(...)` with forwarded arguments.
- **Dunder Catalogue:** Instant full signatures & return annotations for `__init__`, `__repr__`, `__eq__`, `__enter__`, `__exit__`, `__getitem__`, and more.
- **Contextual `super` & `main`:** Typing `super` inside any method expands to `super().current_method(args)`; typing `main` at module level expands to `if __name__ == "__main__":`.
- **Smart Naming & Dict Keys:** Suggests `user_service = UserService(...)`, loop variables (`for user in users:`), and known string keys when indexing local dicts (`config["..."]`).

### 3. Auto `f`-String Upgrade *(Optional — disabled by default)*
Disabled by default for seamless compatibility with Pyright / BasedPyright (`"pycharmLite.enableAutoFString": true` to opt in). When enabled, typing `{variable}` inside a plain string (`"Hello {user}"`) automatically prepends `f` → `f"Hello {user}"` when `user` is an identifier in scope.

### 4. Code Actions (`Ctrl+.` / `Cmd+.`)
- **Initialize Fields from `__init__`:** Generates `self.param = param` assignments for unassigned constructor parameters.
- **Cycle String Quotes:** Switches `'...'` ↔ `"..."` ↔ `"""..."""` with automatic escaping.
- **Surround With:** Select complete Python statements and wrap them in `if`, `try/except`, or `with` with editable placeholders.
- **Unwrap If Block:** Lift the body of an `if` without `elif` or `else` and dedent it.
- **Convert to f-string:** Rewrite simple one-field calls such as `"Hello, {}".format(name)` and `"Hello, %s" % (name,)`. `%s` preserves string conversion with `!s`; an unknown bare right operand is skipped because it could be the tuple of formatting arguments.
- **Create Method from Usage:** Generate a method stub for `self.load(path, retries=3)` in a simple local class when no existing member matches.

### 5. Smart Editing Shortcuts
- **Complete Current Statement (`Ctrl+Shift+Enter` / `Cmd+Shift+Enter`):** Closes unclosed quotes and brackets `()[]{}`, appends `:` on compound headers (`if`, `for`, `def`, `class`, etc.), and indents to the next line.
- **Smart String Split (`Enter` inside string):** Pressing `Enter` anywhere inside a single-line Python string literal splits it cleanly across lines with preserved prefixes, quotes, and indentation.
- **Syntax Siblings:** Run **PyCharm Lite: Select Next Syntax Sibling** or **Select Previous Syntax Sibling** from the Command Palette to move between arguments, collection elements, or sibling statements.

### 6. Code Quality Checks *(on demand, never in the background)*
Run from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`); results appear as squiggles and in Problems until you edit or close the file or run **PyCharm Lite: Clear Quality Diagnostics**. Works on files, untitled buffers and the current notebook cell.

| Command | Required packages |
| --- | --- |
| **Run Ruff Check**, **Ruff Format File / Selection** | `ruff` |
| **Run Flake8** | `flake8`, `flake8-cognitive-complexity` |
| **Run Pylint** | `pylint` |
| **Run Mypy** | `mypy` |
| **Check Complexity (built-in)** | none (cognitive/cyclomatic complexity, parameters, statements) |
| **Run All Quality Checks** | packages for every tool in `pycharmLite.quality.tools` |

**Prerequisites:** a Python project opened as a workspace folder with either a `.venv` in its root or [uv](https://docs.astral.sh/uv/). Install the tools in the project:
```bash
uv add --dev ruff flake8 flake8-cognitive-complexity mypy pylint
# or: .venv/Scripts/python -m pip install ...   (Windows)  |  .venv/bin/python -m pip install ...  (macOS/Linux)
```
Set `pycharmLite.quality.environment` to `.venv` (default; runs `.venv/Scripts/<tool>.exe` or `.venv/bin/<tool>`) or `uv` (runs `uv run <tool>`). A missing tool shows an install hint. See [FEATURE.md](FEATURE.md#code-quality-checks-on-demand) for configuration examples and troubleshooting.

### 7. Run Py / Debug Py
**PyCharm Lite: Run Py** and **Debug Py** (Command Palette) launch the active saved `.py` file through debugpy, replacing a `launch.json` "Run Current File" entry. Requires the Python Debugger extension and a `.venv` or `uv`. Choose the interpreter with `pycharmLite.run.environment` (`.venv` or `uv`), the console with `pycharmLite.run.console`, and optionally `run.args`, `run.env`, `run.envFile` (default `${workspaceFolder}/.env`, used if present) and `run.justMyCode`. See [FEATURE.md](FEATURE.md#run-py-and-debug-py).

### 8. Settings
- **Python defaults (always on):** shipped via `configurationDefaults` for Pylance (`python.analysis.*`), pytest, terminal activation (`python.terminal.*`), Jupyter and Ruff formatting under `[python]`. Nothing is written to your `settings.json`, and your own values win. Requires the Python, Pylance and (for formatting) Ruff extensions.
- **Optional groups (off by default):** `pycharmLite.settings.<group>` writes that group to your user settings with a backup and restores it when turned off. Groups: `editor`, `formatters`, `workbench`, `search`, `files`, `debug`, `terminal`, `git`, `extensions`, `chat`, `telemetry`, `security`, `window`.
- **Quality settings:** `pycharmLite.quality.environment`, `tools`, `ruffArgs`, `ruffFormatArgs`, `flake8Args`, `pylintArgs`, `mypyArgs`, `maxCognitiveComplexity`, `maxCyclomaticComplexity`, `maxParameters`, `maxStatements`, plus `run.environment`, `run.console`, `run.args`, `run.pythonArgs`, `run.env`, `run.envFile` and `run.justMyCode` for Run Py / Debug Py.
- **Custom keybindings:** 149 PyCharm-style shortcuts are contributed (see [keybindings.json](keybindings.json)).

## Development

Use Node.js 22.12 or later and pnpm.

See [BUG.md](BUG.md) for fixed bugs, their solutions, and how they were verified.

Run `pnpm test` for every code change. It runs the matching module tests in `tests/core` and `tests/features` plus the full extension integration suite, which uses the real Python WASM parser and a simulated VS Code host.

Run `pnpm test:coverage` to measure coverage across all extension source files and generate `coverage/index.html`.

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm package
```

## Run, Build & Install Locally

This extension is for personal use only and is **never published** to the Marketplace or Open VSX. It is installed from a local `.vsix` file.

### Run in a development host (no install)
1. `pnpm install`
2. Open this folder in VS Code and press `F5` (uses [.vscode/launch.json](.vscode/launch.json)). A new *Extension Development Host* window opens with the extension loaded.
3. Open a `.py` file or edit a Python code cell in an `.ipynb` notebook in that window. Use `pnpm dev` for rebuild-on-save, then `Ctrl+R` in the host window to reload.

### Build the `.vsix`
```bash
pnpm install
pnpm typecheck
pnpm test
pnpm package        # runs the production build, then creates pycharm-lite-<version>.vsix
```
The file is created in the project root (e.g. `pycharm-lite-0.1.5.vsix`).

### Install
Either use the command line:
```bash
code --install-extension pycharm-lite-0.1.5.vsix
```
or in VS Code: Extensions view → `...` menu → **Install from VSIX...** → pick the file. Then run **Developer: Reload Window**.

### Update an already installed version
1. Bump `"version"` in [package.json](package.json) (e.g. `0.1.5` → `0.1.6`). VS Code ignores an install with the same or a lower version unless forced.
2. Rebuild: `pnpm package`
3. Install the new file over the old one:
   ```bash
   code --install-extension pycharm-lite-0.1.6.vsix --force
   ```
   `--force` replaces the installed version (it also lets you reinstall the same version or downgrade). The Extensions UI **Install from VSIX...** does the same.
4. Run **Developer: Reload Window** (or restart VS Code).

### Verify / uninstall
```bash
code --list-extensions --show-versions | findstr pycharm-lite   # PowerShell/cmd; use grep on macOS/Linux
code --uninstall-extension local-poc.pycharm-lite
```
The extension id is `<publisher>.<name>` = `local-poc.pycharm-lite`.

> VS Code never auto-updates a locally installed `.vsix`, so you update it manually as above. Settings live under `pycharmLite.*` and are kept across updates.
