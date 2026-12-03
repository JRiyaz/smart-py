interface Advice {
  readonly match: string;
  readonly text: string;
}

// Exact codes are checked before prefixes; pylint codes are matched on their message id (e.g. "R0913").
const EXACT_ADVICE = new Map<string, string>([
  ['PCL-COGNITIVE', 'Reduce nesting with early returns/guard clauses, extract nested branches into helper functions, and simplify long boolean chains.'],
  ['PCL-CYCLOMATIC', 'Split the function into smaller functions, replace if/elif chains with a dict lookup or `match`, and flatten loops with comprehensions.'],
  ['PCL-PARAMETERS', 'Group related parameters into a dataclass or TypedDict, or split the function so each part needs fewer inputs.'],
  ['PCL-STATEMENTS', 'Extract cohesive blocks into well-named helper functions.'],
  ['CCR001', 'Cognitive complexity is too high: use guard clauses, extract nested logic, and avoid deeply nested conditions.'],
  ['C901', 'Cyclomatic complexity is too high: extract branches into helpers or replace conditional chains with a lookup table.'],
  ['R1260', 'Cyclomatic complexity is too high: extract branches into helpers or replace conditional chains with a lookup table.'],
  ['R0912', 'Too many branches: extract branches into helper functions or use a dispatch table.'],
  ['R0913', 'Too many arguments: group related values into a dataclass or make some parameters keyword-only with defaults.'],
  ['R0914', 'Too many local variables: extract cohesive blocks into helper functions.'],
  ['R0915', 'Too many statements: split the function into smaller single-purpose functions.'],
  ['R0917', 'Too many positional arguments: make trailing parameters keyword-only using `*`.'],
  ['F401', 'Remove the unused import, or re-export it via `__all__` if it is intentional.'],
  ['F841', 'Remove the unused variable, or prefix it with `_` if the value is intentionally ignored.'],
  ['E501', 'Wrap the line, extract a variable, or split long strings.'],
  ['I001', 'Sort imports (stdlib, third-party, local); `ruff check --select I --fix` does it automatically.'],
  ['E731', 'Replace the assigned lambda with a `def` for better tracebacks.'],
  ['no-untyped-def', 'Add type annotations to all parameters and the return type.'],
  ['no-untyped-call', 'Annotate the called function, or add types/stubs for the library.'],
  ['arg-type', 'Pass a value matching the declared parameter type, or widen the parameter annotation.'],
  ['return-value', 'Return a value matching the declared return type, or fix the annotation.'],
  ['assignment', 'Make the assigned value match the variable’s declared type, or widen the declaration.'],
  ['attr-defined', 'Check the attribute name, narrow the type first, or declare the attribute on the class.'],
  ['import-untyped', 'Install the library’s type stubs (e.g. `types-<package>`) or add a mypy override for it.'],
  ['union-attr', 'Narrow the Optional/Union with an `is not None` or `isinstance` check before using the attribute.'],
  ['C0103', 'Rename to match PEP 8 naming (snake_case for functions and variables, PascalCase for classes).'],
  ['C0114', 'Add a module docstring.'],
  ['C0115', 'Add a class docstring.'],
  ['C0116', 'Add a function docstring.'],
  ['W0613', 'Remove the unused argument or rename it with a leading `_`.'],
]);

const PREFIX_ADVICE: readonly Advice[] = [
  { match: 'B', text: 'flake8-bugbear flagged a likely bug or pitfall; see the rule documentation for the safer pattern.' },
  { match: 'UP', text: 'Modernise the syntax; `ruff check --select UP --fix` can usually apply this automatically.' },
  { match: 'SIM', text: 'Simplify the construct as described in the rule; most SIM fixes are mechanical.' },
  { match: 'N8', text: 'Rename to follow PEP 8 naming conventions.' },
  { match: 'W', text: 'Whitespace issue; running Format File normally fixes it.' },
  { match: 'E1', text: 'Indentation issue; running Format File normally fixes it.' },
  { match: 'E2', text: 'Whitespace issue; running Format File normally fixes it.' },
  { match: 'E3', text: 'Blank-line issue; running Format File normally fixes it.' },
];

export function adviceFor(code: string): string | undefined {
  const id = code.split(' ')[0]!;
  const exact = EXACT_ADVICE.get(id);
  if (exact || code.includes(' ')) return exact;
  return PREFIX_ADVICE.find(({ match }) => id.startsWith(match) && /\d/.test(id.slice(match.length, match.length + 1)))?.text;
}
