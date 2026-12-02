import { expect, it, vi } from 'vitest';
import { PythonAstEngine } from '../../src/core/parser.js';
import { registerDocstringColors } from '../../src/features/docstring-colors.js';
import { createMockDocument, createMockEditor, mockConfigValues, Position, Range, showMockEditors, workspace } from '../__mocks__/vscode.js';

it('does not parse non-Python editors or reparse a styled document just because focus changes', async () => {
  const engine = new PythonAstEngine();
  const read = vi.spyOn(engine, 'readDocument');
  const document = createMockDocument('"""docs"""');
  const styled = createMockEditor(document);
  const plain = createMockEditor({ ...document, languageId: 'plaintext' });
  const registration = registerDocstringColors(engine, { language: 'python' });
  try {
    showMockEditors(plain, styled);
    await workspace.getConfiguration('pycharmLite').update('enableDocstringColors', true);
    await vi.waitFor(() => expect(styled.decorations.size).toBe(1));
    expect(read).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    showMockEditors(styled, plain);
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledOnce();
    expect(plain.decorations.size).toBe(0);
  } finally {
    registration.dispose();
    vi.useRealTimers();
    showMockEditors();
    mockConfigValues.clear();
    engine.dispose();
  }
});

it('does not decorate editors that become hidden while the AST is loading', async () => {
  const engine = new PythonAstEngine();
  const originalRead = engine.readDocument.bind(engine);
  const document = createMockDocument('"""docs"""');
  const editor = createMockEditor(document);
  const read = vi.spyOn(engine, 'readDocument').mockImplementationOnce(async (...args) => {
    showMockEditors();
    return originalRead(...args);
  });
  const registration = registerDocstringColors(engine, { language: 'python' });
  try {
    await engine.ensureParser();
    vi.useFakeTimers();
    showMockEditors(editor);
    await workspace.getConfiguration('pycharmLite').update('enableDocstringColors', true);
    await vi.runAllTimersAsync();
    expect(read).toHaveBeenCalledOnce();
    expect(editor.decorations.size).toBe(0);
    showMockEditors(editor);
    await vi.runAllTimersAsync();
    expect(editor.decorations.size).toBe(1);
  } finally {
    registration.dispose();
    vi.useRealTimers();
    showMockEditors();
    mockConfigValues.clear();
    engine.dispose();
  }
});

it('colors visible docstrings only while enabled and reapplies styling on the same document after re-enabling', async () => {
  const engine = new PythonAstEngine();
  const document = createMockDocument('"""docs"""\nvalue = """other"""');
  const editor = createMockEditor(document);
  const config = workspace.getConfiguration('pycharmLite');
  const setting = 'enableDocstringColors';
  const disposable = registerDocstringColors(engine, { language: 'python' });
  function expectStyle() {
    expect([...editor.decorations.values()]).toEqual([[new Range(new Position(0, 0), new Position(0, 10))]]);
  }
  try {
    showMockEditors(editor);
    expect(editor.decorations.size).toBe(0);
    await config.update(setting, true);
    await vi.waitFor(expectStyle);
    await config.update(setting, false);
    expect(editor.decorations.size).toBe(0);
    await config.update(setting, true);
    await vi.waitFor(expectStyle);
  } finally {
    disposable.dispose();
    showMockEditors();
    mockConfigValues.clear();
    engine.dispose();
  }
});

it('refreshes changed docstring ranges in split editors and stops parsing hidden documents', async () => {
  const engine = new PythonAstEngine();
  const read = vi.spyOn(engine, 'readDocument');
  const document = createMockDocument('"""docs"""');
  const first = createMockEditor(document);
  const second = createMockEditor(document);
  const registration = registerDocstringColors(engine, { language: 'python' });
  try {
    showMockEditors(first, second);
    await workspace.getConfiguration('pycharmLite').update('enableDocstringColors', true);
    await vi.waitFor(() => {
      expect(first.decorations.size).toBe(1);
      expect(second.decorations.size).toBe(1);
    });
    expect(read).toHaveBeenCalledOnce();
    document.version++;
    vi.spyOn(document, 'getText').mockReturnValue('value = 1');
    await workspace.emitDidChangeTextDocument({ document, contentChanges: [{ text: 'value = 1' }] });
    await vi.waitFor(() => {
      expect([...first.decorations.values()]).toEqual([[]]);
      expect([...second.decorations.values()]).toEqual([[]]);
    });
    expect(read).toHaveBeenCalledTimes(2);
    showMockEditors();
    await workspace.emitDidChangeTextDocument({ document, contentChanges: [{ text: 'x' }] });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    registration.dispose();
    showMockEditors();
    mockConfigValues.clear();
    engine.dispose();
  }
});

it('ignores stale AST work and recovers after a parser error', async () => {
  const engine = new PythonAstEngine();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const read = vi.spyOn(engine, 'readDocument');
  const document = createMockDocument('"""docs"""');
  const editor = createMockEditor(document);
  const registration = registerDocstringColors(engine, { language: 'python' });
  const change = () => workspace.emitDidChangeTextDocument({ document, contentChanges: [{ text: 'x' }] });
  try {
    const getText = document.getText.bind(document);
    vi.spyOn(document, 'getText').mockImplementationOnce(() => {
      document.version++;
      return getText();
    });
    showMockEditors(editor);
    await workspace.getConfiguration('pycharmLite').update('enableDocstringColors', true);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(editor.decorations.size).toBe(0);
    read.mockRejectedValueOnce(new Error('parser unavailable'));
    await change();
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce());
    expect(editor.decorations.size).toBe(0);
    await change();
    await vi.waitFor(() => expect(editor.decorations.size).toBe(1));
  } finally {
    registration.dispose();
    showMockEditors();
    mockConfigValues.clear();
    log.mockRestore();
    engine.dispose();
  }
});
