# Fixed bugs

This log records fixed defects, not open issues or a feature changelog. Update it alongside each bug fix.

## Completions, formatting, and typing latency

| Bug | Solution | Verification |
| --- | --- | --- |
| After accepting `class`/`def` templates, typing the name in the snippet placeholder re-offered the same templates, and Tab/Enter accepted one instead of jumping to the next field. | Smart signature and bare-identifier templates are skipped when text follows the cursor. | `tests/features/signature-provider.test.ts` covers class, subclass, function, method, and instance-variable lines. |
| In multiple inheritance, an override could take its signature from a different base than the one called by `super()`. | Use Python's C3 method resolution order for resolvable local class hierarchies. Skip unresolved or inconsistent hierarchies. | `tests/core/ast-utils.test.ts` and `tests/extension.integration.test.ts` cover diamonds, conflicting order, and the generated `super()` call. |
| Same-named dictionaries in unrelated scopes leaked keys into each other's completions. | Resolve keys from recognized bindings and subscript assignments in visible scopes, not sibling scopes. | `tests/core/ast-utils.test.ts` and `tests/extension.integration.test.ts` cover nested scopes, parameters that shadow dictionaries, and notebook completion. |
| Ruff formatting could say it formatted a buffer even when VS Code rejected the edit. | Check the result of applying the edit and show an error on rejection. | `tests/features/quality-checks.test.ts` checks that rejection does not report success. |
| Opt-in auto f-string reparsed a qualifying document even when its AST was already cached. | Read it through the shared, versioned AST cache. | `tests/features/auto-fstring.test.ts` checks that an already parsed notebook cell upgrades without another parse. |

## Run Py / Debug Py

| Bug | Solution | Verification |
| --- | --- | --- |
| With `smartPy.run.environment` set to `uv`, Run Py and Debug Py failed with `TypeError: e.replace is not a function` in the Python Debugger extension, because the launch config passed `python` as the array `["uv", "run"]`. | Resolve the interpreter with `uv run python -c "import sys; print(sys.executable)"` (which also syncs the project) and pass that path as a string. If uv fails, show an error instead of starting a session. | `tests/core/run-config.test.ts`, `tests/features/run-file.test.ts` (including the uv failure path) and a live VS Code run of `.venv` and `uv` in both Run and Debug modes. |

## Code action development

| Bug | Solution | Verification |
| --- | --- | --- |
| Initializing a field after a constructor docstring at EOF could append the assignment to the docstring's line. | Insert at the document's actual end and prefix the assignment with the document's newline sequence. | `tests/features/code-actions.test.ts` checks the insertion position and text for both LF and CRLF files without a final newline. |
| Unwrap If Block could remove the header of an incomplete suite that contained no statements. | Require a parsed body statement before offering the refactoring. | `tests/core/unwrap-block.test.ts` checks that an incomplete suite with only a comment is left unchanged. |
| A set or dict expression at the start of an f-string replacement could be mistaken for escaped literal braces. | Parenthesize replacement expressions that start with `{`, so the braces remain part of the Python expression. | `tests/core/convert-fstring.test.ts` checks set conversion and parses the generated f-string. |
| Unwrapping an `if` could discard a comment inside a multiline condition. | Suppress the action if removing the header would discard comments. | `tests/core/unwrap-block.test.ts` checks both inline and multiline header comments. |

## Notebook support and bug-fix review (0.1.4)

| Bug | Solution | Verification |
| --- | --- | --- |
| Python notebook cells had no postfix, signature, dictionary-key, or code-action providers. | Register providers for `vscode-notebook-cell` as well as file and untitled Python documents. Analyze each cell independently. | Provider registration test and a real `.ipynb` smoke test in VS Code. |
| `.re` and `.ret` offered duplicate `ret` and `return` items for the same snippet. | Offer only `return`; typing `ret` still matches that item. | `tests/features/postfix-provider.test.ts` checks `.re`, `.ret`, and `.return`. |
| Postfix completion parsed the whole document for each query, and typing after `.` retriggered it. The signature provider also read and parsed unrelated lines. | Gate both providers with cheap prefix checks, reuse incremental parses for postfix expressions, and return a complete postfix list so VS Code filters it as typing continues. | `tests/features/postfix-provider.test.ts`, `tests/features/signature-provider.test.ts`, `tests/core/parser.test.ts` checks the complete list, retained aliases, incremental parse results, and that unrelated input avoids fetching the document. |
| Concurrent parser initialization could reset the shared WASM runtime. Concurrent cache reads could also see stale or deleted trees. | Initialize WASM through a shared promise; use version-aware incremental caching and consume cached trees only inside synchronous read callbacks. | `tests/core/parser.test.ts` checks concurrent document versions against a fresh parse; notebook and production build checks exercised initialization. |
| `__init__` planning could reuse the wrong tree for two same-length inputs without a document URI. | Parse URI-less inputs transiently and delete each owned tree after use. | `tests/features/code-actions.test.ts` checks two same-length constructors with different parameters. |
| Auto f-string and smart string splitting could apply an edit based on an outdated cursor position if the document changed during parsing. | Check the captured document version before applying planned edits; providers also drop stale completion and code-action results. | `tests/features/auto-fstring.test.ts` simulates typing during f-string planning and checks that no stale edit is applied. |
| Loop variable suggestions mangled plurals such as `databases`, `responses`, `statuses`, and `quizzes`. | Keep stem endings where appropriate and handle irregular singulars explicitly. | `tests/core/text-utils.test.ts` checks `database`, `response`, `status`, and `quiz`. |
| Complete Statement added colons to `match`/`case` assignments and one-line bodies, lost delimiters opened more than 20 lines earlier, and misread punctuation in multiline triple-quoted strings. | Scan the full preceding statement context, track quotes and delimiters across lines, and distinguish real block headers from assignments and inline bodies. | `tests/core/statement-utils.test.ts` covers soft-keyword assignments, inline bodies, a long continuation, and multiline strings. |
| Quote cycling could emit an invalid triple-quoted literal when its content ended in `"` or mishandle runs of backslashes. | Track escape pairs and delimiter runs; skip raw strings or f-string cases when rewriting them safely isn't possible. | `tests/core/text-utils.test.ts` checks trailing quotes, backslash parity, and a rejected raw string. |
| Generated `super()` calls forwarded keyword-only arguments positionally or mishandled positional-only defaults and `*args`. Some async overrides also produced `await` inside a plain `def`. | Track Python parameter kinds in a shared forwarding helper, and add `async` to the override declaration when the base method requires it. | `tests/features/signature-provider.test.ts` covers `/`, `*`, typed `*args`, and async override insertion. |
| The dunder templates could leave a dangling comma in `__init__` and generate a redundant `f` prefix in `__repr__`. | Make the `__init__` parameter placeholder empty by default and emit a plain representation string. | `tests/features/signature-provider.test.ts` checks both generated snippets. |
| The Enter keybinding targeted a command missing from the manifest. | Declare Smart Enter and hide it from the Command Palette, since the keybinding is its normal entry point. | Inspected the packaged manifest and exercised Smart Enter in a real notebook. |
| Packaging could ship stale `dist` output and include files under `.github`. | Run the production build before VSCE and exclude `.github` from the package. | `pnpm package` rebuilt the bundle and listed the expected files, including both WASM assets. |
| The one-shot VS Code build task used watch and TypeScript problem matchers that didn't describe its output. | Remove those matchers from the one-shot task configuration. | Checked the task definition against the build script. |
| The locked test and packaging tools pulled in dependencies flagged by `pnpm audit`. | Upgrade Vitest and VSCE, and override VSCE's `minimatch` dependency to a patched version. | `pnpm audit` reported no known vulnerabilities after the upgrades; tests and packaging passed. |

## Earlier editor fixes (0.1.1–0.1.3)

| Bug | Solution | Verification |
| --- | --- | --- |
| The CommonJS bundle lacked a usable `import.meta.url` for Tree-sitter, and an initialization failure couldn't be retried. | Supply the bundle's file URL to the runtime and clear the failed initialization promise. | Production build and activation in a VS Code extension host. |
| Postfix suggestions used a replacement range and filter text that included the dot; embedded snippet metacharacters could also corrupt Python expressions. | Filter on the suffix, delete the expression and dot with a separate edit, and escape embedded expression text. Sort postfix items after regular Python member suggestions. | `tests/features/postfix-provider.test.ts` checks replacement boundaries, dictionary expressions, and sort order. |
| Smart signatures could stop refreshing while the user typed a name or dictionary key. | Mark prefix-dependent signature and dictionary-key completion lists as incomplete so VS Code re-queries them. | `tests/features/signature-provider.test.ts` covers signature refresh behavior and dictionary-key suggestions. |
| Smart editing could move the cursor even when the editor rejected the edit. Smart Enter also needed to preserve normal typing outside strings, avoid splitting an interpolation, and avoid adding extra indent on repeated splits. | Guard editing commands by active Python editor, move the cursor only after a successful edit, and delegate normal Enter back to VS Code when the split doesn't apply. | `tests/features/commands.test.ts` checks normal Enter fallback, repeated-split indentation, and interpolation rejection. |
| Auto f-string detection could probe just beyond the typed character, and enabling it by default could overlap with language-server behavior. | Probe the last typed character and make the feature opt-in. | `tests/features/auto-fstring.test.ts` verifies the disabled default and successful explicit opt-in. |
