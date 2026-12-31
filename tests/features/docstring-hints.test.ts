import { expect, it, vi } from 'vitest';
import { PythonAstEngine } from '../../src/core/parser.js';
import { registerDocstringHints } from '../../src/features/docstring-hints.js';
import { createMockDocument, diagnosticCollections, DiagnosticSeverity, mockConfigValues, workspace } from '../__mocks__/vscode.js';

const source = 'def f(host: str):\n    return host';
const setting = 'enableDocstringHints';

it('opts in, publishes subtle name-only hints, and clears them after a fix, close, or disable', async () => {
  const document = createMockDocument(source, 'untitled:///docstring-hints');
  workspace.textDocuments.push(document);
  const engine = new PythonAstEngine();
  const read = vi.spyOn(engine, 'readDocument');
  const registration = registerDocstringHints(engine, { language: 'python' });
  const collection = diagnosticCollections.at(-1)!;
  const config = workspace.getConfiguration('pycharmLite');
  const change = () => workspace.emitDidChangeTextDocument({ document, contentChanges: [{}] });
  try {
    expect(collection.get(document.uri)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    await config.update(setting, true);
    await vi.waitFor(() => {
      expect(collection.get(document.uri)).toEqual([
        expect.objectContaining({
          range: expect.objectContaining({ start: { line: 0, character: 6 }, end: { line: 0, character: 10 } }),
          severity: DiagnosticSeverity.Hint, message: 'Create a docstring with all parameters.',
        }),
      ]);
    });
    await workspace.emitDidChangeTextDocument({ document, contentChanges: [] });
    expect(read).toHaveBeenCalledOnce();
    document.version++;
    const text = vi.spyOn(document, 'getText').mockReturnValue(source.replace('    return', '    """Summary.\n    Args:\n        host (str): Host.\n    """\n    return'));
    await change();
    await vi.waitFor(() => expect(collection.get(document.uri)).toEqual([]));

    text.mockRestore();
    document.version++;
    await change();
    await vi.waitFor(() => expect(collection.get(document.uri)).toHaveLength(1));
    workspace.emitDidCloseTextDocument(document);
    expect(collection.get(document.uri)).toBeUndefined();
    workspace.emitDidOpenTextDocument(document);
    await vi.waitFor(() => expect(collection.get(document.uri)).toHaveLength(1));
    await config.update(setting, false);
    expect(collection.get(document.uri)).toBeUndefined();
  } finally {
    registration.dispose();
    engine.dispose();
    workspace.textDocuments.length = 0;
    diagnosticCollections.pop();
    mockConfigValues.clear();
  }
});

it('ignores unrelated documents, rejects stale results, and logs parsing errors', async () => {
  const engine = new PythonAstEngine();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const read = vi.spyOn(engine, 'readDocument');
  const registration = registerDocstringHints(engine, { language: 'python' });
  const collection = diagnosticCollections.at(-1)!;
  const document = createMockDocument(source);
  mockConfigValues.set(setting, true);
  try {
    workspace.emitDidOpenTextDocument({ ...createMockDocument(source), languageId: 'plaintext' });
    const pass = createMockDocument('pass');
    const getText = vi.spyOn(pass, 'getText');
    workspace.emitDidOpenTextDocument(pass);
    await vi.waitFor(() => expect(getText).toHaveBeenCalledOnce());
    expect(read).not.toHaveBeenCalled();

    vi.spyOn(document, 'getText').mockImplementationOnce(() => {
      document.version++;
      return source;
    });

    workspace.emitDidOpenTextDocument(document);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(collection.get(document.uri)).toBeUndefined();

    read.mockRejectedValueOnce(new Error('parse failed'));
    workspace.emitDidOpenTextDocument(document);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(
      '[pycharm-lite] Docstring hints failed:', expect.objectContaining({ message: 'parse failed' }),
    ));
    const delayed = createMockDocument(source);
    workspace.emitDidOpenTextDocument(delayed);
    workspace.emitDidCloseTextDocument(delayed);
    workspace.emitDidOpenTextDocument(document);
    await vi.waitFor(() => expect(collection.get(document.uri)).toHaveLength(1));
    expect(collection.get(delayed.uri)).toBeUndefined();
  } finally {
    registration.dispose();
    engine.dispose();
    diagnosticCollections.pop();
    mockConfigValues.clear();
    log.mockRestore();
  }
});

it('cancels queued analysis when disabled or disposed before the debounce expires', async () => {
  vi.useFakeTimers();
  const engine = new PythonAstEngine();
  const read = vi.spyOn(engine, 'readDocument');
  const registration = registerDocstringHints(engine, { language: 'python' });
  const config = workspace.getConfiguration('pycharmLite');
  try {
    await config.update(setting, true);
    workspace.emitDidOpenTextDocument(createMockDocument(source));
    await config.update(setting, false);
    await vi.runAllTimersAsync();
    expect(read).not.toHaveBeenCalled();

    await config.update(setting, true);
    workspace.emitDidOpenTextDocument(createMockDocument(source));
  } finally {
    registration.dispose();
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    engine.dispose();
    diagnosticCollections.pop();
    mockConfigValues.clear();
  }
  expect(read).not.toHaveBeenCalled();
});
