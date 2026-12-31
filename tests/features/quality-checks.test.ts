import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Disposable } from 'vscode';
import { PythonAstEngine } from '../../src/core/parser.js';
import * as runner from '../../src/core/quality-runner.js';
import { registerQualityChecks } from '../../src/features/quality-checks.js';
import {
  appliedWorkspaceEdits, cancelProgress, commands, createMockDocument, createMockEditor, diagnosticCollections, mockConfigValues,
  Position, Selection, shownMessages, showMockEditors, workspace,
} from '../__mocks__/vscode.js';

vi.mock('../../src/core/quality-runner.js', () => ({ runQualityTool: vi.fn(), runFormatter: vi.fn() }));

const runQualityTool = vi.mocked(runner.runQualityTool);
const runFormatter = vi.mocked(runner.runFormatter);
const BUSY = 'def busy(a, b, c, d, e, f):\n    if a:\n        if b:\n            if c:\n                return d and e\n    return f\n';

let engine: PythonAstEngine;
let disposables: Disposable[];

function open(source: string, uri = 'file:///proj/app.py', position = new Position(0, 0)) {
  const document = createMockDocument(source, uri);
  const editor = createMockEditor(document, position);
  showMockEditors(editor);
  return { document, editor, key: document.uri.toString() };
}

const collection = () => diagnosticCollections.at(-1)!;

beforeEach(() => {
  engine = new PythonAstEngine();
  disposables = registerQualityChecks(engine);
});

afterEach(() => {
  disposables.forEach((disposable) => disposable.dispose());
  engine.dispose();
  showMockEditors();
  mockConfigValues.clear();
  shownMessages.length = 0;
  appliedWorkspaceEdits.length = 0;
  diagnosticCollections.length = 0;
  vi.clearAllMocks();
});

describe('on-demand checks', () => {
  it('runs nothing until a command is invoked', () => {
    open(BUSY);
    expect(runQualityTool).not.toHaveBeenCalled();
    expect(runFormatter).not.toHaveBeenCalled();
    expect(collection().entries.size).toBe(0);
  });

  it('asks for a Python editor', async () => {
    showMockEditors();
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    expect(shownMessages).toEqual([{ level: 'info', text: expect.stringContaining('open a Python file') }]);
    await commands.executeCommand('pycharmLite.quality.formatFile');
    expect(shownMessages).toHaveLength(2);
    expect(runFormatter).not.toHaveBeenCalled();
  });

  it('reports a document the parser cannot read', async () => {
    open('x = 1\n');
    vi.spyOn(engine, 'readDocument').mockResolvedValueOnce(null);
    await commands.executeCommand('pycharmLite.quality.complexity');
    expect(shownMessages.at(-1)?.text).toContain('could not parse');
  });

  it('highlights complex functions with advice, and drops stale results after an edit', async () => {
    mockConfigValues.set('maxCognitiveComplexity', 3);
    mockConfigValues.set('maxCyclomaticComplexity', 3);
    mockConfigValues.set('maxStatements', 0);
    const { key, document } = open(BUSY);
    await commands.executeCommand('pycharmLite.quality.complexity');
    const [cognitive, , parameters] = collection().get({ toString: () => key })!;
    expect(cognitive).toMatchObject({ source: 'PyCharm Lite (complexity)', code: 'PCL-COGNITIVE', severity: 1 });
    expect(cognitive?.message).toContain('is 7 (allowed 3).\n\nRecommended: Reduce nesting');
    expect(cognitive?.range).toMatchObject({ start: { line: 0, character: 4 }, end: { line: 0, character: 8 } });
    expect(parameters?.code).toBe('PCL-PARAMETERS');
    expect(shownMessages.at(-1)).toEqual({ level: 'status', text: 'PyCharm Lite: 3 issues found.' });

    await workspace.emitDidChangeTextDocument({ document, contentChanges: [] });
    expect(collection().get(document.uri)).toHaveLength(3);
    await workspace.emitDidChangeTextDocument({ document, contentChanges: [{}] });
    expect(collection().get(document.uri)).toBeUndefined();
  });

  it('publishes tool findings with a documentation link and the configured arguments', async () => {
    mockConfigValues.set('environment', 'uv');
    mockConfigValues.set('ruffArgs', ['--select', 'F']);
    const { document } = open('import os\n');
    runQualityTool.mockResolvedValueOnce({
      ok: true,
      issues: [
        { source: 'ruff', code: 'F401', message: '`os` imported but unused', severity: 'warning', line: 0, column: 7, endLine: 0, endColumn: 9, docUrl: 'https://docs/F401' },
        { source: 'ruff', code: 'X1', message: 'past the end', severity: 'error', line: 9, column: 99 },
      ],
    });
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    expect(runQualityTool).toHaveBeenCalledWith(expect.objectContaining({
      environment: 'uv', userArgs: ['--select', 'F'], text: 'import os\n', filename: document.uri.fsPath,
      workspaceRoot: path.dirname(document.uri.fsPath),
    }));
    const [unused, clamped] = collection().get(document.uri)!;
    expect(unused?.code).toEqual({ value: 'F401', target: expect.objectContaining({ fsPath: 'https://docs/F401' }) });
    expect(unused?.message).toContain('Recommended: Remove the unused import');
    expect(clamped).toMatchObject({ severity: 0, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } } });
  });

  it('keeps other tools’ findings when one tool is re-run', async () => {
    const { document } = open('x = 1\n');
    const issue = (source: 'ruff' | 'flake8'): runner.QualityRunResult => ({
      ok: true, issues: [{ source, code: 'E1', message: source, severity: 'info', line: 0, column: 0 }],
    });
    runQualityTool.mockResolvedValueOnce(issue('ruff')).mockResolvedValueOnce(issue('flake8')).mockResolvedValueOnce({ ok: true, issues: [] });
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    await commands.executeCommand('pycharmLite.quality.flake8');
    expect(collection().get(document.uri)?.map(({ message }) => message)).toEqual(['ruff', 'flake8']);
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    expect(collection().get(document.uri)?.map(({ message }) => message)).toEqual(['flake8']);
    await commands.executeCommand('pycharmLite.quality.clear');
    expect(collection().entries.size).toBe(0);
  });

  it('runs every enabled tool for Run All and aggregates failures', async () => {
    mockConfigValues.set('tools', ['ruff', 'pylint', 'complexity']);
    const { document } = open('def f():\n    pass\n');
    runQualityTool.mockResolvedValueOnce({ ok: true, issues: [] }).mockResolvedValueOnce({ ok: false, error: 'pylint was not found' });
    await commands.executeCommand('pycharmLite.quality.runAll');
    expect(runQualityTool.mock.calls.map(([request]) => request.spec.id)).toEqual(['ruff', 'pylint']);
    expect(shownMessages.at(-1)).toEqual({ level: 'error', text: 'PyCharm Lite: pylint was not found' });
    expect(collection().get(document.uri)).toEqual([]);
  });

  it('reports crashes, unsaved-file limits for mypy, and documents edited while running', async () => {
    const { document } = open('x = 1\n');
    runQualityTool.mockRejectedValueOnce(new Error('spawn exploded')).mockRejectedValueOnce('plain');
    await commands.executeCommand('pycharmLite.quality.pylint');
    expect(shownMessages.at(-1)?.text).toBe('PyCharm Lite: pylint: spawn exploded');
    await commands.executeCommand('pycharmLite.quality.flake8');
    expect(shownMessages.at(-1)?.text).toBe('PyCharm Lite: flake8: plain');

    (document as { isDirty: boolean }).isDirty = true;
    runQualityTool.mockResolvedValueOnce({ ok: true, issues: [] });
    await commands.executeCommand('pycharmLite.quality.mypy');
    expect(runQualityTool).toHaveBeenLastCalledWith(expect.objectContaining({ useTempFile: true }));
    (document as { isDirty: boolean }).isDirty = false;
    expect(runQualityTool).toHaveBeenCalledTimes(3);

    runQualityTool.mockImplementationOnce(async () => {
      (document as { version: number }).version++;
      return { ok: true, issues: [] };
    });
    await commands.executeCommand('pycharmLite.quality.mypy');
    expect(shownMessages.at(-1)?.text).toContain('changed while running');
    expect(collection().get(document.uri)).toEqual([]);
  });

  it('analyses a temporary copy for notebook cells and untitled buffers', async () => {
    const { document } = open('x = 1\n', 'vscode-notebook-cell:///nb.ipynb#1');
    runQualityTool.mockResolvedValueOnce({ ok: true, issues: [] });
    await commands.executeCommand('pycharmLite.quality.mypy');
    expect(runQualityTool).toHaveBeenCalledWith(expect.objectContaining({ useTempFile: true, filename: 'untitled.py', text: 'x = 1\n' }));
    expect(collection().get(document.uri)).toEqual([]);
  });

  it('hides missing-final-newline findings in notebook cells only', async () => {
    const newline = { source: 'ruff', code: 'W292', message: 'no newline', severity: 'warning', line: 0, column: 5 } as const;
    const real = { source: 'ruff', code: 'F401', message: 'unused', severity: 'warning', line: 0, column: 0 } as const;
    const cell = open('x = 1', 'vscode-notebook-cell:///nb.ipynb#1');
    runQualityTool.mockResolvedValueOnce({ ok: true, issues: [newline, { ...newline, code: 'C0304 missing-final-newline' }, real] });
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    expect(collection().get(cell.document.uri)?.map(({ code }) => code)).toEqual(['F401']);
    const file = open('x = 1', 'file:///proj/other.py');
    runQualityTool.mockResolvedValueOnce({ ok: true, issues: [newline] });
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    expect(collection().get(file.document.uri)).toHaveLength(1);
  });

  it('aborts a running tool when the progress notification is cancelled', async () => {
    open('x = 1\n');
    let signal: AbortSignal | undefined;
    runQualityTool.mockImplementationOnce(async (request) => {
      signal = request.signal;
      cancelProgress();
      return { ok: false, error: 'ruff was cancelled.' };
    });
    await commands.executeCommand('pycharmLite.quality.ruffCheck');
    expect(signal?.aborted).toBe(true);
    expect(shownMessages.at(-1)?.text).toBe('PyCharm Lite: ruff was cancelled.');
  });

  it('forgets diagnostics for closed documents', async () => {
    mockConfigValues.set('maxStatements', 1);
    const { document } = open(BUSY);
    await commands.executeCommand('pycharmLite.quality.complexity');
    expect(collection().get(document.uri)?.length).toBeGreaterThan(0);
    workspace.emitDidCloseTextDocument(document);
    expect(collection().get(document.uri)).toBeUndefined();
  });
});

describe('Ruff formatting', () => {
  it('reports a rejected formatting edit instead of claiming success', async () => {
    open('x=1\n');
    runFormatter.mockResolvedValueOnce({ ok: true, text: 'x = 1\n' });
    const apply = vi.spyOn(workspace, 'applyEdit').mockResolvedValueOnce(false);
    try {
      await commands.executeCommand('pycharmLite.quality.formatFile');
      expect(apply).toHaveBeenCalledOnce();
      expect(shownMessages).toEqual([{ level: 'error', text: expect.stringContaining('could not apply') }]);
    } finally {
      apply.mockRestore();
    }
  });

  it('applies only the changed span, or reports an already formatted file', async () => {
    const { document } = open('x=1\ny = 2\n');
    runFormatter.mockResolvedValueOnce({ ok: true, text: 'x = 1\ny = 2\n' }).mockResolvedValueOnce({ ok: true, text: 'x=1\ny = 2\n' });
    await commands.executeCommand('pycharmLite.quality.formatFile');
    expect(runFormatter).toHaveBeenCalledWith(expect.objectContaining({
      environment: '.venv', args: ['format', '--line-length', '120', '--no-cache', '--stdin-filename', document.uri.fsPath, '-'],
    }));
    expect(appliedWorkspaceEdits[0]?.edits).toMatchObject([{
      uri: document.uri, text: ' = ', range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } },
    }]);
    expect(shownMessages.at(-1)?.text).toBe('PyCharm Lite: formatted.');
    await commands.executeCommand('pycharmLite.quality.formatFile');
    expect(appliedWorkspaceEdits).toHaveLength(1);
    expect(shownMessages.at(-1)?.text).toBe('PyCharm Lite: already formatted.');
  });

  it('formats only the selected range and requires a selection', async () => {
    const { editor } = open('x=1\ny=2\n');
    await commands.executeCommand('pycharmLite.quality.formatSelection');
    expect(shownMessages.at(-1)?.text).toContain('select the code to format');
    expect(runFormatter).not.toHaveBeenCalled();

    editor.selection = new Selection(new Position(1, 0), new Position(1, 3));
    runFormatter.mockResolvedValueOnce({ ok: true, text: 'x=1\ny = 2\n' });
    await commands.executeCommand('pycharmLite.quality.formatSelection');
    expect(runFormatter.mock.calls[0]?.[0].args).toContain('2:1-2:4');
    expect(appliedWorkspaceEdits).toHaveLength(1);
  });

  it('reports failures and documents edited while formatting', async () => {
    const { document } = open('x=1\n');
    runFormatter.mockResolvedValueOnce({ ok: false, error: 'ruff failed' });
    await commands.executeCommand('pycharmLite.quality.formatFile');
    expect(shownMessages.at(-1)).toEqual({ level: 'error', text: 'PyCharm Lite: ruff failed' });

    runFormatter.mockImplementationOnce(async () => {
      (document as { version: number }).version++;
      return { ok: true, text: 'x = 1\n' };
    });
    await commands.executeCommand('pycharmLite.quality.formatFile');
    expect(shownMessages.at(-1)).toEqual({ level: 'warning', text: expect.stringContaining('changed while formatting') });
    expect(appliedWorkspaceEdits).toHaveLength(0);
  });
});
