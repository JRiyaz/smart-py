export type QualityToolId = 'ruff' | 'flake8' | 'pylint' | 'mypy';
export type QualitySource = QualityToolId | 'complexity';
export type QualitySeverity = 'error' | 'warning' | 'info';

/** A tool finding with zero-based positions; a missing end means "to the end of the line". */
export interface QualityIssue {
  readonly source: QualitySource;
  readonly code: string;
  readonly message: string;
  readonly severity: QualitySeverity;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
  readonly docUrl?: string;
}

export interface QualityToolSpec {
  readonly id: QualityToolId;
  /** Whether the tool can lint the editor buffer through stdin (otherwise it reads the saved file). */
  readonly stdin: boolean;
  readonly installHint: string;
  buildArgs(userArgs: readonly string[], filename: string): string[];
  parse(stdout: string): QualityIssue[];
}

export interface RuffFormatRange {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

interface RuffPosition {
  readonly row: number;
  readonly column: number;
}

interface RuffDiagnostic {
  readonly code: string | null;
  readonly message: string;
  readonly url?: string | null;
  readonly location: RuffPosition;
  readonly end_location?: RuffPosition;
}

interface PylintMessage {
  readonly type: string;
  readonly symbol: string;
  readonly message: string;
  readonly 'message-id': string;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number | null;
  readonly endColumn?: number | null;
}

const FLAKE8_LINE = /^(\d+):(\d+):([A-Z]+\d+):(.*)$/;
const MYPY_LINE = /^.*?:(\d+):(?:(\d+):)? (error|warning|note): (.*?)(?:\s{2}\[([\w-]+)\])?$/;
const PYLINT_SEVERITY = { fatal: 'error', error: 'error', warning: 'warning' } as const satisfies Record<string, QualitySeverity>;

function asArray<T>(stdout: string): T[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) throw new TypeError('Expected a JSON array');
  return parsed as T[];
}

export function ruffFormatArgs(userArgs: readonly string[], filename: string, range?: RuffFormatRange): string[] {
  const rangeArgs = range
    ? ['--range', `${range.startLine + 1}:${range.startColumn + 1}-${range.endLine + 1}:${range.endColumn + 1}`]
    : [];
  return ['format', ...userArgs, ...rangeArgs, '--stdin-filename', filename, '-'];
}

export const QUALITY_TOOLS = {
  ruff: {
    id: 'ruff',
    stdin: true,
    installHint: 'uv add --dev ruff',
    buildArgs: (userArgs, filename) => ['check', ...userArgs, '--output-format', 'json', '--stdin-filename', filename, '-'],
    parse: (stdout) => asArray<RuffDiagnostic>(stdout).map((item) => ({
      source: 'ruff',
      code: item.code ?? 'syntax-error',
      message: item.message,
      severity: item.code === null || item.code.startsWith('E9') ? 'error' : 'warning',
      line: item.location.row - 1,
      column: item.location.column - 1,
      ...(item.end_location && { endLine: item.end_location.row - 1, endColumn: item.end_location.column - 1 }),
      ...(item.url && { docUrl: item.url }),
    })),
  },
  flake8: {
    id: 'flake8',
    stdin: true,
    installHint: 'uv add --dev flake8 flake8-cognitive-complexity',
    buildArgs: (userArgs, filename) => [
      ...userArgs, '--format=%(row)d:%(col)d:%(code)s:%(text)s', '--stdin-display-name', filename, '-',
    ],
    parse: (stdout) => stdout.split(/\r?\n/).flatMap((text) => {
      const match = FLAKE8_LINE.exec(text);
      if (!match) return [];
      const code = match[3]!;
      return [{
        source: 'flake8',
        code,
        message: match[4]!.trim(),
        severity: code.startsWith('E9') || code.startsWith('F82') ? 'error' : 'warning',
        line: Number(match[1]) - 1,
        column: Math.max(0, Number(match[2]) - 1),
      } satisfies QualityIssue];
    }),
  },
  pylint: {
    id: 'pylint',
    stdin: true,
    installHint: 'uv add --dev pylint',
    buildArgs: (userArgs, filename) => [...userArgs, '--output-format=json', '--from-stdin', filename],
    parse: (stdout) => asArray<PylintMessage>(stdout).map((item) => ({
      source: 'pylint',
      code: `${item['message-id']} ${item.symbol}`,
      message: item.message,
      severity: PYLINT_SEVERITY[item.type as keyof typeof PYLINT_SEVERITY] ?? 'info',
      line: item.line - 1,
      column: item.column,
      ...(item.endLine != null && item.endColumn != null && { endLine: item.endLine - 1, endColumn: item.endColumn }),
      docUrl: `https://pylint.readthedocs.io/en/stable/user_guide/messages/${item.type}/${item.symbol}.html`,
    })),
  },
  mypy: {
    id: 'mypy',
    stdin: false,
    installHint: 'uv add --dev mypy',
    buildArgs: (userArgs, filename) => [
      ...userArgs, '--show-column-numbers', '--show-error-codes', '--no-error-summary', '--no-pretty',
      '--no-color-output', filename,
    ],
    parse: (stdout) => stdout.split(/\r?\n/).flatMap((text) => {
      const match = MYPY_LINE.exec(text);
      if (!match) return [];
      const kind = match[3]!;
      return [{
        source: 'mypy',
        code: match[5] ?? kind,
        message: match[4]!,
        severity: kind === 'error' ? 'error' : kind === 'warning' ? 'warning' : 'info',
        line: Number(match[1]) - 1,
        column: Math.max(0, Number(match[2] ?? 1) - 1),
        ...(match[5] && { docUrl: `https://mypy.readthedocs.io/en/stable/error_code_list.html#code-${match[5]}` }),
      } satisfies QualityIssue];
    }),
  },
} as const satisfies Record<QualityToolId, QualityToolSpec>;

export const QUALITY_TOOL_IDS = Object.keys(QUALITY_TOOLS) as readonly QualityToolId[];
