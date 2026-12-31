# Feature guide

This guide covers the features implemented in the repository. Python editor features work in `.py` files, untitled Python buffers, and Python code cells in `.ipynb` notebooks. Analysis is local to the current document or cell: a name, class, or dictionary defined in another cell or file isn't available to these features.

## Postfix completions

Type `.` after a Python expression, then choose a PyCharm Lite suggestion. The extension replaces the expression and the typed suffix with the snippet. Statement templates such as `.return` and `.for` need a standalone expression; expression templates such as `.len` also work inside assignments and calls.

| Trigger | Example result |
| --- | --- |
| `.print` | `value.print` → `print(value)` |
| `.return` (`.ret` filters to it) | `value.return` → `return value` |
| `.if` | `ready.if` → `if ready:` with an editable body |
| `.nn`, `.notnull` | `value.nn` → `if value is not None:` |
| `.none`, `.null` | `value.none` → `if value is None:` |
| `.not` | `ready.not` → `not ready`; adds parentheses around compound operands when needed |
| `.len` | `items.len` → `len(items)` |
| `.for` | `users.for` → `for user in users:` |
| `.enum`, `.enumerate` | `users.enum` → `for i, user in enumerate(users):` |
| `.var`, `.let` | `UserService().var` → `user_service = UserService()` |
| `.try` | Wraps `work()` in `try` / `except Exception as err`, with an editable handler |
| `.await` | `task.await` → `await task` |
| `.isinst`, `.isinstance` | `value.isinst` → `isinstance(value, object)` with an editable type |

## Smart signatures and local completions

| Feature | How it works |
| --- | --- |
| Function and method signatures | Type `def ` and choose the signature snippet. Inside a class it inserts `self`, uses `cls` under `@classmethod`, and omits the receiver under `@staticmethod`. Outside a class it offers a standalone function signature. |
| Class templates | Type `class ` to get a class with an `__init__` or a subclass that calls `super().__init__()`. |
| Same-document overrides | Type `def ` in a top-level subclass and select a method from a base class defined in the same file or cell. The snippet follows Python's method resolution order, copies the signature, and creates a `super().method(...)` body with forwarded parameters. Async overrides use `async def` and `await`. Overrides are skipped if the hierarchy cannot be resolved from plain local class definitions. |
| Dunder signatures | Type `def __` in a class and choose a template: `__init__`, `__post_init__`, `__repr__`, `__str__`, `__len__`, `__iter__`, `__getitem__`, `__setitem__`, `__contains__`, `__eq__`, `__hash__`, `__call__`, `__enter__`, or `__exit__`. Type `async def __` for `__aenter__` and `__aexit__`. |
| Contextual `main` and `super` | Complete `main` at module level to insert `if __name__ == "__main__":`. Complete `super` inside a method to call the corresponding base method with the current arguments. |
| Constructor naming | Start typing a variable name such as `user_s` when `UserService` is defined in the current document. The completion inserts `user_service = UserService(...)` with an editable argument placeholder. |
| Loop variable naming | Invoke completion in the target position of `for <cursor> in users:` to suggest `user`. The `.for` and `.enum` postfix templates infer names the same way. |
| Dictionary keys | Type an opening quote in `settings["`, `settings.get("`, `settings.pop("`, or `settings.setdefault("` to suggest known literal keys from earlier assignments in the current or an enclosing scope. Same-named dictionaries in unrelated functions aren't included. |

## String editing and conversion

| Feature | How it works |
| --- | --- |
| Auto f-string upgrade | Opt in with `pycharmLite.enableAutoFString`. Typing a placeholder such as `{user}` in a supported plain string adds the `f` prefix once the extension recognizes a local identifier. It skips raw and byte strings. |
| Convert to f-string | Open code actions (`Ctrl+.` / `Cmd+.`) on simple one-field formatting. `"Hi {}".format(name)` becomes `f"Hi {name}"`; `"Hi %s" % (name,)` becomes `f"Hi {name!s}"`, preserving `%s` string conversion. Simple scalar literals also work on the right of `%`. Unsupported format specs and unknown bare operands such as `% name` are left alone. |
| Convert between constructs | Put the cursor on the first line of the statement and open code actions. **Lambda ↔ def**: `f = lambda a: a + 1` ↔ `def f(a): return a + 1` (def → lambda only for an undecorated, non-async, unannotated function whose body is a single `return`). **For loop ↔ list comprehension**: `out = []` followed by a `for` that only appends (optionally under nested `if`s) becomes `out = [x for x in xs if c]`, and a single-line list comprehension expands back to nested loops. The loop → comprehension direction is skipped when the loop variable is mentioned after the loop, the list is used inside the loop, or the loop has `else`, `async`, `await`, walrus, comments, or multi-line parts. **if/elif → match**: a chain that compares one identifier or attribute chain with `==` against int, float, or plain string literals (`or` becomes `case 1 \| 2`; `else` becomes `case _`; `x is None`/`True`/`False` becomes `case None`; `x in (1, 2)` over a literal tuple or list becomes `case 1 \| 2`) becomes a `match` statement (Python 3.10+). It is skipped for `==` against `True`/`False`/`None`, `is not`, `not in`, non-literal operands, other subjects, inline bodies, comments, and multi-line strings. **dict() ↔ literal**: `dict(a=1, b=2)` ↔ `{"a": 1, "b": 2}`; the literal converts back only when every key is a plain identifier-like string (no keywords, duplicates, `**` unpacking, or prefixes) and the whole expression is on one line. Governed by `pycharmLite.enableCodeActions`. |
| Split / join lines | Put the cursor inside a call's arguments, a `def` parameter list, or a list, tuple, set, or dict literal and open code actions. **Split into one item per line** turns `print(a, b=2)` into one item per line with a trailing comma and the closing bracket on its own line (it needs at least two items). **Join items onto one line** collapses a multi-line bracket back to one line and drops the trailing comma (kept for one-element tuples). The innermost bracket that qualifies is used. Not offered for a sole generator argument, comprehensions, subscripts, unparenthesized tuples, syntax errors, comments inside the brackets, or items that themselves span lines (join). Plain Join Lines remains VS Code's built-in command. Governed by `pycharmLite.enableCodeActions`. |
| Convert method kind | Put the cursor on the `def` (or its decorator) line of a method directly inside a class and open code actions. **Instance → static / class**: adds `@staticmethod` and removes the receiver, or adds `@classmethod` and renames it to `cls`. **Static → instance / class**: removes the decorator or switches it to `@classmethod`, and inserts `self` / `cls`. **Class → instance / static**: removes the decorator (renaming the receiver to `self`) or switches to `@staticmethod` and drops `cls`. Only offered when the receiver is not used in the body (including `super`), so behavior is preserved; also skipped for dunder methods, methods with other decorators (such as `@property`), and when `self` / `cls` is already a name in the function. Callers need no change. Enabled by default; turn off with `pycharmLite.enableMethodKindConversion`. |
| Split / join declarations | Put the cursor on an assignment line and open code actions. **Split chained assignment**: `a = b = f()` becomes `a = f()` and `b = a`. **Split tuple assignment**: `a, b = 1, f(2)` becomes one assignment per name. **Join into chained assignment**: `a = f()` followed by `b = a` becomes `a = b = f()`. **Join into tuple assignment**: adjacent single-name assignments such as `a = 1` / `b = 2` become `a, b = 1, 2`. All targets must be distinct plain names, the statements must be single-line and (for joins) on adjacent lines with the same indentation and no comments between. A split or tuple join is skipped whenever a later value reads an earlier target (for example swaps like `a, b = b, a`, or `a = b = a + 1`), because that would change the result. Also skipped for attribute/subscript/starred targets, annotations, `await`, `yield`, and walrus. Governed by `pycharmLite.enableCodeActions`. |
| Cycle string quotes | Open code actions inside a string to cycle single → double → triple double → single quotes. Multiline strings stay triple-quoted. The action adjusts escapes and is withheld when it can't safely rewrite the delimiter. |
| Smart String Split | Press `Enter` within a supported single-line Python string to split it into adjacent literals, preserving its prefix and quote style. Parentheses are added when needed for implicit concatenation. Normal Enter still works outside strings, and the extension won't split inside an f-string interpolation. The Command Palette also exposes **PyCharm Lite: Split String Literal Across Lines**. |

## Block, class, and selection tools

**Delete empty pairs:** In a Python editor or Python notebook cell, place the cursor between `(` and `)`, `[` and `]`, or `{` and `}`, then press **Backspace** to remove both characters. For example, `items[|]` becomes `items|` (`|` marks the cursor). This works for typed, pasted, and auto-inserted pairs, and also applies to empty quote pairs. It doesn't apply to forward **Delete**, pairs with content, or pairs whose auto-closing is disabled. To keep VS Code's default of deleting only auto-inserted pairs, set `"editor.autoClosingDelete": "auto"` in your `[python]` settings.

| Feature | How it works |
| --- | --- |
| Complete Current Statement | Press `Ctrl+Shift+Enter` (`Cmd+Shift+Enter` on macOS) to complete missing delimiters, add a colon to a compound header when needed, and start an indented next line. For example, `if check(x` becomes `if check(x):` followed by an indented line. |
| Introduce Variable | Select one complete single-line Python expression and choose **Introduce variable** from code actions (`Ctrl+.` / `Cmd+.`). For example, selecting `load_config()` in `return load_config()` inserts `config = load_config()` above the return. Editing the suggested name also updates the replacement. It works in Python files, untitled editors, and notebook cells. It replaces only the selected occurrence and skips selections whose evaluation order, scope, or indentation cannot be preserved, including call arguments, conditional branches, loop conditions, and class-body assignments. |
| Generate pytest Skeleton | Put the cursor in a function, method, or class and run **PyCharm Lite: Generate pytest Skeleton** from the Command Palette. Tests go to `tests/test_<module>.py` in the workspace folder, which is created if missing and then opened (unsaved, so review and save it). A function gets `def test_<name>():`; a method or class gets a `Test<Class>` class with `def test_<method>(self):` (a class gets one stub per public method, or `test_init` if it has none). Each stub is `raise NotImplementedError`, so it fails until you fill it in. The import is derived from the path inside the workspace (a leading `src/` is dropped, e.g. `src/pkg/mod.py` gives `from pkg.mod import Name`). If the test file exists, only missing tests and a missing import are added, and existing code is left alone. It skips files that are already tests, files outside a workspace folder, paths that aren't valid module names, and existing `Test` classes with inline bodies. |
| Extract Method | Select one or more complete statements inside a function or method and choose **Extract method** (or **Extract function**) from code actions. The selection moves into a new definition placed right after the enclosing function, and a call replaces it. Names the selection reads from outside become parameters; names it assigns that are used afterwards are returned (`a, b = extracted_function(x)`). In a method the call is `self.extracted_method(...)`; the new method takes `self` only if the selection uses it, otherwise it gets `@staticmethod`. The name is an editable linked placeholder. It is skipped (nothing offered) for module-level or class-body code, `return`, `yield`, `await`, async loops, `global`/`nonlocal`/`del`, `match`, wildcard imports, nested `def`/`class`, `break`/`continue` leaving the selection, values assigned only conditionally but used afterwards, docstrings, multiline strings, partial statements, and static/class methods. |
| Invert If | Place the cursor on the header of an `if`/`else` and choose **Invert if** from code actions. The condition is negated and the two bodies swap, for example `if ready: start() else: wait()` becomes `if not ready: wait() else: start()`. `==`/`!=`, `is`/`is not`, `in`/`not in` flip, `not x` becomes `x`, and other conditions get `not` (with parentheses when needed). It is skipped for `elif` chains, an `if` without `else`, comments around the headers, bodies with different indentation, mixed inline and block bodies, and syntax errors. |
| Initialize fields from `__init__` | Open code actions in a constructor to generate missing assignments such as `self.host = host`. Existing assignments are kept, variadic parameters are skipped, and a placeholder `pass` or `...` can be replaced. |
| Surround With | Select complete sibling statements, open code actions, and choose **Surround with if**, **Surround with try/except**, or **Surround with context manager**. Use `Tab` to move between editable placeholders. Partial selections and selections containing multiline string literals are skipped. |
| Unwrap If Block | Place the cursor inside a simple `if` and select **Unwrap if block** from code actions. It lifts and dedents the body. An `if` with `elif` or `else`, a header comment that would be lost, or an unsafe indentation change is skipped. |
| Create Method from Usage | Open code actions at a call such as `self.load(path, retries=3)` to generate `def load(self, path, *, retries):` with a `raise NotImplementedError` stub. It works for simple local classes and skips cases such as inherited or existing members and calls with unpacked arguments. |
| Syntax sibling selection | Run **PyCharm Lite: Select Next Syntax Sibling** or **PyCharm Lite: Select Previous Syntax Sibling** from the Command Palette. For example, from `first` in `send(first, second)`, the next command selects `second`. It doesn't wrap at the end of the syntax group. |
| Move Statement Up/Down | Run **PyCharm Lite: Move Statement Up** or **PyCharm Lite: Move Statement Down** from the Command Palette (no default shortcut, so the existing `Shift+Alt+Up/Down` line-move bindings are unchanged). With the cursor anywhere in a statement, or a selection inside it, the whole statement swaps with its neighbor in the same block, including decorators, multiline bodies, leading comments directly above it, and a trailing same-line comment. The selection moves with it. It does nothing at the first or last statement of a block, doesn't move a statement out of or into another block, and skips docstrings, statements sharing a line (`a; b`), multi-cursor use, and statements with syntax errors. |

## Docstring parameter hints

Enabled by default (disable with `pycharmLite.enableDocstringHints`), this shows VS Code's subtle hint marker on parameter names in Python files, untitled Python buffers, and Python notebook cells. Hover over a marked name for an explanation, then choose a Quick Fix from the hover or press `Ctrl+.` / `Cmd+.`:

- **No docstring:** Create a Google-style template with an `Args:` section for all parameters, excluding the implicit method receiver.
- **Missing parameter:** Add just that parameter or all missing parameters to the existing docstring. For example, `limit: int` gets `limit (int): Describe limit.`
- **Different type:** Update only the docstring type to match the signature, keeping its description. A signature of `limit: int` and a docstring entry of `limit (str): Maximum results.` become `limit (int): Maximum results.`

Types come from explicit, supported annotations, not from inference or default values. A documented parameter may omit its type, and type spellings are compared without resolving aliases or imports. Hints and fixes are local to the current file or cell. NumPy and Sphinx/reST docstrings and ambiguous docstrings are left alone. Quick fixes also require `pycharmLite.enableCodeActions`.

## Code quality checks (on demand)

Nothing here runs in the background. A check only runs when you run one of these Command Palette commands, and results stay until you edit the file, close it, or run **PyCharm Lite: Clear Quality Diagnostics**.

| Command | What it does |
| --- | --- |
| Run All Quality Checks | Runs every tool listed in `pycharmLite.quality.tools` in parallel and merges the results. |
| Run Ruff Check / Run Flake8 / Run Pylint / Run Mypy | Runs one tool on the current file, notebook cell or untitled buffer. Unsaved edits are checked. |
| Check Complexity (built-in) | No external tool needed. Computes Sonar-style cognitive complexity, cyclomatic complexity, parameter count and statement count per function. |
| Ruff Format File / Ruff Format Selection | Formats the buffer (or only the selected range) with `ruff format` and applies just the changed span. |

Findings appear as squiggles and in the Problems panel. Ruff, Flake8 and Pylint read the buffer through stdin; Mypy, which can't, analyses a temporary copy for notebook cells, untitled buffers and unsaved edits. In a `.ipynb` the commands check the current cell only, and "missing final newline" findings (W292, C0304) are hidden there. Sample files to try are in [samples/](samples). Function-level issues highlight the function name. The hover shows the message, a **Recommended** fix when the extension knows one, and the rule code as a link to its documentation when the tool provides one. Tools are launched from the project's `.venv` (default) or `uv run` when `pycharmLite.quality.environment` is `uv`, and show an install hint if missing. A notification lets you cancel a running tool.

Example: with the default limits, a function with cognitive complexity 18 is flagged on its `def` name with "Cognitive complexity of "process" is 18 (allowed 15)" and advice to use guard clauses or extract helpers.

Limitations: nested functions are measured separately and not added to their parent. Results are dropped if the file changes while a tool is running. Run All checks only and never rewrites your code; formatting is a separate command. Install tools in the project, for example `uv add --dev ruff flake8 flake8-cognitive-complexity mypy pylint`.

### Prerequisites and required packages

The extension bundles no linters. Each tool must be installed in the project you are editing, and the extension only launches it.

| Tool / command | Required package(s) | Notes |
| --- | --- | --- |
| Run Ruff Check, Ruff Format File / Selection | `ruff` | Formatting also uses `ruff`; no extra plugin. The separate Ruff VS Code extension is only needed for the `[python]` format-on-save default. |
| Run Flake8 | `flake8`, `flake8-cognitive-complexity` | The plugin is required for the default `--max-cognitive-complexity` flag; without it Flake8 rejects the option. |
| Run Pylint | `pylint` | The default args load `pylint.extensions.mccabe`, which ships with Pylint. |
| Run Mypy | `mypy` | Default args use `--strict`. |
| Check Complexity (built-in) | none | Works with no Python environment. |
| Run All Quality Checks | the packages for every tool in `pycharmLite.quality.tools` | A missing tool shows an install hint; the others still run. |

Common requirements: a Python project with a virtual environment (or `uv`), and a workspace folder opened in VS Code.

Install everything at once:

```bash
# uv (recommended)
uv add --dev ruff flake8 flake8-cognitive-complexity mypy pylint
# or pip inside .venv
.venv/Scripts/python -m pip install ruff flake8 flake8-cognitive-complexity mypy pylint   # Windows
.venv/bin/python -m pip install ruff flake8 flake8-cognitive-complexity mypy pylint       # macOS / Linux
```

### How to run and configure

1. Open a Python file, untitled buffer or notebook cell.
2. Press `Ctrl+Shift+P` / `Cmd+Shift+P` and run a **PyCharm Lite: …** command from the table above. Nothing runs automatically.
3. Pick the launch mode with `pycharmLite.quality.environment`:
   - `.venv` (default): runs `<workspace>/.venv/Scripts/<tool>.exe` on Windows or `<workspace>/.venv/bin/<tool>` elsewhere. Create it first, e.g. `uv venv` or `python -m venv .venv`.
   - `uv`: runs `uv run <tool>`. Requires [uv](https://docs.astral.sh/uv/) on `PATH` and the tool in the project's dependencies.
4. Tune behavior in `settings.json`:

```jsonc
{
  "pycharmLite.quality.environment": "uv",
  "pycharmLite.quality.tools": ["ruff", "mypy", "complexity"],   // used by Run All
  "pycharmLite.quality.ruffArgs": ["--select", "E,F,I", "--line-length", "100"],
  "pycharmLite.quality.mypyArgs": [],                             // drop --strict
  "pycharmLite.quality.maxCognitiveComplexity": 20                // 0 disables a limit
}
```

Troubleshooting: "was not found in .venv" means the tool isn't installed there or the `.venv` is not in the workspace root; install it or switch to `uv`. Setting a `*Args` array replaces its default list entirely.

## Run Py and Debug Py

Replaces a `launch.json` "Run Current File" entry, so no per-project configuration is needed.

| Command | What it does |
| --- | --- |
| **PyCharm Lite: Run Py** | Runs the active saved `.py` file without the debugger. |
| **PyCharm Lite: Debug Py** | Runs it under debugpy so breakpoints are hit. |

Both save the file first if it has unsaved edits, use the workspace folder as the working directory, and start a `debugpy` launch session. Untitled buffers and notebook cells are not supported (open a saved `.py` file).

**Run and Debug picker:** the configuration dropdown also lists **Run/Debug…**, which offers **Run Py** and **Debug Py**, with or without a `launch.json`. Selecting one starts the session directly and never creates or edits `launch.json`. With no `launch.json`, pick **Run/Debug** when "Run and Debug" asks which debugger to use (needs a Python file open). The built-in "Python Debugger…" entry is a separate Microsoft feature and uses the terminal by default.

**Prerequisites:** the Microsoft **Python Debugger** extension (`ms-python.debugpy`, installed with the Python extension), plus either a project `.venv` or [uv](https://docs.astral.sh/uv/). The script's own dependencies must be installed in that environment; no extra packages are needed for the commands themselves.

**Configuration:**
- `pycharmLite.run.environment`: `.venv` (default) runs `<workspace>/.venv/Scripts/python.exe` (Windows) or `<workspace>/.venv/bin/python`; `uv` runs `uv run`. It is separate from `pycharmLite.quality.environment`.
- `pycharmLite.run.console`: `internalConsole` (default), `integratedTerminal` (needed for `input()`) or `externalTerminal`.
- `pycharmLite.run.args`: arguments passed to your script (default none).
- `pycharmLite.run.pythonArgs`: arguments for the interpreter itself, e.g. `["-X", "dev"]`.
- `pycharmLite.run.env`: extra environment variables; they win over the env file.
- `pycharmLite.run.envFile`: env file to load, default `${workspaceFolder}/.env`. Use an absolute path, a path relative to the workspace (`config/.env`), or `${fileDirname}/.env` for a file next to the script being run. Used only if the file exists; set `""` to disable.
- `pycharmLite.run.justMyCode`: default `true`; turn off to step into library code while debugging.

```jsonc
{
  "pycharmLite.run.environment": "uv",
  "pycharmLite.run.console": "integratedTerminal",
  "pycharmLite.run.args": ["--verbose"],
  "pycharmLite.run.env": { "APP_ENV": "dev" },
  "pycharmLite.run.envFile": "${workspaceFolder}/.env.local",
  "pycharmLite.run.justMyCode": false
}
```

These commands never read or change `launch.json`; for anything beyond these settings, use a normal launch configuration.

If the `.venv` interpreter is missing, the debugger reports it; create it with `uv venv` or `python -m venv .venv`, or switch to `uv`.

## Optional colors

Both settings are off by default and independent. Neither switches your theme.

- **Docstring colors:** Enable `pycharmLite.enableDocstringColors` to render triple-quoted docstrings in italic `#5F826B`. Module, class, and function docstrings are styled; other string literals aren't. Disabling it removes the styling immediately. This uses editor decorations, not `editor.tokenColorCustomizations`.
- **Debug Console colors:** Enable `pycharmLite.enableDebugConsoleColors` to set the error and warning text to `#bbbbbb`, info to `#9cdcfe`, source labels to `#888888`, and the input icon to `#3399ff`. VS Code requires these five keys to be written to user-level `workbench.colorCustomizations`. Other keys and theme-specific overrides are left alone. Disable the option to restore the prior values, or remove values that weren't originally set. If you change one of those values yourself after enabling, disabling won't overwrite your change. Turn the option off before uninstalling to restore the backed-up settings.

## Recommended VS Code settings

- **Python defaults (always on):** The extension ships Python-focused defaults through `contributes.configurationDefaults`: Pylance (`python.analysis.*`), pytest, Jupyter and notebook settings, and Ruff formatting plus Python-scoped editor settings under `[python]`, `[pyi]` and `[jupyter]`. Nothing is written to your `settings.json`; your own values always win, and you override a default the normal way. Ruff formatting needs the Ruff extension, ; if it is missing, a one-time prompt on startup offers to install it (with "Don't ask again"). It is never installed automatically. Format on paste and on type are off (format on save stays on), and `python.analysis.generateWithTypeAnnotation` is on. The Python defaults include `python.languageServer: Pylance`, `python.envFile`, terminal settings that don't auto-activate the environment (`python.terminal.activateEnvironment: false`, `python.terminal.useEnvFile: true`), `python.analysis.*` (standard type checking, inlay hints, auto-import, indexing, excludes, diagnostic severity overrides) and `python.testing.*` (pytest on, unittest off, discover on save). The Pylance and Python extensions are required for these to have any effect. See `contributes.configurationDefaults` in [package.json](package.json) for the full list.
- **Optional groups (off by default):** Each group has one toggle, `pycharmLite.settings.<group>`. Enabling it writes that group's settings to your **user** `settings.json`, backing up your previous values. Disabling restores them, or removes keys you hadn't set. Values you changed yourself after enabling are kept. Turn a group off before uninstalling to restore your settings.

| Toggle | Applies |
| --- | --- |
| `settings.editor` | Global `editor.*` (fonts, suggestions, auto-closing, sticky scroll, navigation, indentation, rulers) |
| `settings.formatters` | Formatters and rulers for YAML, JS, TS, JSON, HTML, Markdown |
| `settings.workbench` | Workbench, Explorer, Breadcrumbs |
| `settings.search` | Search and search excludes |
| `settings.files` | Files, hidden files, watcher excludes |
| `settings.debug` | Debug and debugpy |
| `settings.terminal` | Integrated terminal (JetBrains Mono font, copy on select, line cursor, 10000 scrollback, zsh on macOS) |
| `settings.git` | Git, blame, diff editor |
| `settings.extensions` | Extension recommendations and auto-update |
| `settings.chat` | Copilot and Chat |
| `settings.telemetry` | Telemetry off |
| `settings.security` | Workspace Trust |
| `settings.window` | Updates and window restore |

Personal items (spell-check words, project-specific excludes) are deliberately not included.

## Custom Keybindings

The extension contributes 149 PyCharm-style shortcuts (Windows and macOS keys, with their original `when` clauses and `args`) via `contributes.keybindings` in `package.json`, mirroring [keybindings.json](keybindings.json). They apply globally, not only to Python files, and may override VS Code defaults (for example `Ctrl+N` opens Go to Symbol).

## Planned features

| Feature | Notes |
| --- | --- |
| Change Signature | PyCharm's `Ctrl+F6`: add, remove, reorder or rename parameters and update callers. Callers live across the project, which conflicts with the extension's local-only analysis, so it is not built yet. Possible scopes: current file/cell only, signature plus docstring `Args:` update only, or using the language server's find-references to locate callers. |

## Settings

| Setting | Default | Controls |
| --- | --- | --- |
| `pycharmLite.enablePostfix` | On | Postfix completions |
| `pycharmLite.enableSmartSignatures` | On | Signatures, overrides, contextual snippets, naming, and dictionary keys |
| `pycharmLite.enableAutoFString` | Off | Automatic f-string upgrade while typing; does not control the manual conversion action |
| `pycharmLite.enableSmartStringSplit` | On | Automatic string splitting on Enter; the explicit command remains available |
| `pycharmLite.enableCodeActions` | On | Introduce Variable, field assignment, quote cycling, Surround With, Unwrap, f-string conversion, and method generation |
| `pycharmLite.enableDocstringHints` | On | Subtle Google-style docstring parameter hints and quick fixes |
| `pycharmLite.enableMethodKindConversion` | On | Instance / static / class method conversion actions (also requires `enableCodeActions`) |
| `pycharmLite.enableDocstringColors` | Off | Italic green styling for triple-quoted Python docstrings |
| `pycharmLite.enableDebugConsoleColors` | Off | Palette for five Debug Console colors only |
| `pycharmLite.settings.*` | Off | Optional VS Code settings groups (see Recommended VS Code settings) |
| `pycharmLite.quality.environment` | `.venv` | Launch quality tools from the project `.venv` or through `uv run` |
| `pycharmLite.run.environment` | `.venv` | Interpreter for Run Py / Debug Py: project `.venv` or `uv run` |
| `pycharmLite.run.console` | `internalConsole` | Console used by Run Py / Debug Py |
| `pycharmLite.run.args`, `run.pythonArgs`, `run.env` | empty | Script arguments, interpreter arguments and extra environment variables |
| `pycharmLite.run.envFile` | `${workspaceFolder}/.env` | Env file for Run Py / Debug Py; skipped if missing, `""` disables |
| `pycharmLite.run.justMyCode` | On | Debug Py skips library code; turn off to step into it |
| `pycharmLite.quality.tools` | all five | Tools included in Run All Quality Checks |
| `pycharmLite.quality.ruffArgs`, `ruffFormatArgs`, `flake8Args`, `pylintArgs`, `mypyArgs` | Your `alias.sh` options (e.g. line length 120, mypy `--strict`) | Extra arguments for each tool; a value replaces the default list |
| `pycharmLite.settings.<group>` | Off | 13 optional groups: editor, formatters, workbench, search, files, debug, terminal, git, extensions, chat, telemetry, security, window |
| `pycharmLite.quality.maxCognitiveComplexity`, `maxCyclomaticComplexity`, `maxParameters`, `maxStatements` | 15, 10, 5, 30 | Limits for the built-in check (0 disables one) |

See [BUG.md](BUG.md) for fixed defects and their solutions.
