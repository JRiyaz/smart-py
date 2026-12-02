import { afterAll, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { planSplitStringAtOffset, registerSmartCommands } from '../../src/features/commands.js';
import { createMockDocument, createMockEditor, defaultTypeCalls, mockConfigValues, showMockEditors } from '../__mocks__/vscode.js';
import { PythonAstEngine } from '../../src/core/parser.js';

const engine = new PythonAstEngine();
afterAll(() => engine.dispose());

it('does not split at an opening quote or when the parser cannot provide a tree', async () => {
  const source = 'value = "hello"';
  expect(await planSplitStringAtOffset(engine, source, source.indexOf('"'))).toBeNull();
  const parse = vi.spyOn(engine, 'parseTransient').mockResolvedValueOnce(null);
  try {
    expect(await planSplitStringAtOffset(engine, source, source.indexOf('hello'))).toBeNull();
  } finally {
    parse.mockRestore();
  }
});

it('preserves CRLF in all three editor commands, including Enter in single-quoted strings', async () => {
  const disposables = registerSmartCommands(engine);
  const run = async (command: string, source: string, column: number) => {
    const editor = createMockEditor(createMockDocument(source), new vscode.Position(0, column));
    showMockEditors(editor);
    await vscode.commands.executeCommand(`pycharmLite.${command}`);
    return editor.edits[0]?.newText;
  };
  try {
    expect(await run('completeStatement', 'if ready\r\n    pass', 8)).toBe('if ready:\r\n    ');
    const source = "value = 'first second'\r\nother()";
    for (const command of ['splitStringLine', 'onEnterKey']) {
      expect(await run(command, source, source.indexOf('second')))
        .toBe("(\r\n    'first '\r\n    'second'\r\n)");
    }
  } finally {
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('preserves the cursor when VS Code rejects a statement completion or string split', async () => {
  const disposables = registerSmartCommands(engine);
  try {
    for (const [command, source, column] of [
      ['completeStatement', 'if ready', 8],
      ['splitStringLine', 'value = "first second"', 15],
    ] as const) {
      const position = new vscode.Position(0, column);
      const editor = createMockEditor(createMockDocument(source), position);
      const rejectEdit = vi.spyOn(editor, 'edit').mockResolvedValue(false);
      showMockEditors(editor);
      await vscode.commands.executeCommand(`pycharmLite.${command}`);
      expect(rejectEdit).toHaveBeenCalledOnce();
      expect(editor.selection.active).toEqual(position);
      expect(editor.edits).toEqual([]);
    }
  } finally {
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('leaves non-Python editors alone and delegates mid-line Enter outside strings without parsing', async () => {
  const disposables = registerSmartCommands(engine);
  const read = vi.spyOn(engine, 'readDocument');
  const other = { ...createMockDocument('unrelated'), languageId: 'plaintext' };
  const plain = createMockEditor(other, new vscode.Position(0, 4));
  const python = createMockEditor(createMockDocument('total = 1 + 2'), new vscode.Position(0, 9));
  defaultTypeCalls.length = 0;
  try {
    showMockEditors(plain);
    await vscode.commands.executeCommand('pycharmLite.completeStatement');
    await vscode.commands.executeCommand('pycharmLite.splitStringLine');
    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    showMockEditors(python);
    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    expect(read).not.toHaveBeenCalled();
    expect(plain.edits).toEqual([]);
    expect(python.edits).toEqual([]);
    expect(defaultTypeCalls).toEqual([{ text: '\n' }, { text: '\n' }]);
  } finally {
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
    read.mockRestore();
  }
});

it('splits string literals on Enter, preserves repeated-split indent, and skips f-string {...}', async () => {
  const source = 'msg = f"Hello world"';
  const splitOffset = source.indexOf('world');
  const splitPlan = await planSplitStringAtOffset(engine, source, splitOffset);
  expect(splitPlan).not.toBeNull();
  expect(splitPlan?.replacement).toBe('(\n    f"Hello "\n    f"world"\n)');

  // Repeated split inside parenthesized string keeps aligned 4-space indent (not 8 spaces)
  const alreadySplit = 'msg = (\n    "Hello "\n    "beautiful world"\n)';
  const secondSplitOffset = alreadySplit.indexOf('world');
  const secondPlan = await planSplitStringAtOffset(engine, alreadySplit, secondSplitOffset);
  expect(secondPlan?.replacement).toBe('"beautiful "\n    "world"');

  // Does NOT split inside `{...}` interpolation expression
  const interpSource = 'msg = f"total = {compute(a, b)} items"';
  const insideInterp = interpSource.indexOf('a, b') + 2;
  const interpPlan = await planSplitStringAtOffset(engine, interpSource, insideInterp, '\n', {
    requireContentBeforeCursor: true,
  });
  expect(interpPlan).toBeNull();
});


it.each([
  ['value = """one two"""', 15],
  ['value = "one"', 0],
  ['send(items)', 5],
  ['value = ""', 9],
])('does not split when there is no eligible string content before the cursor: %s', async (source, offset) => {
  expect(await planSplitStringAtOffset(engine, source, offset, '\n', { requireContentBeforeCursor: true })).toBeNull();
});

it('preserves CRLF and does not add another pair of parentheses inside a call', async () => {
  const source = 'send("first second")';
  const result = await planSplitStringAtOffset(engine, source, source.indexOf('second'), '\r\n');
  expect(result).toMatchObject({ replacement: '"first "\r\n    "second"', cursorRowOffset: 1 });
});

it('delegates Enter when disabled, with selected text, and inside a triple-quoted string', async () => {
  const disposables = registerSmartCommands(engine);
  defaultTypeCalls.length = 0;
  try {
    const position = new vscode.Position(0, 10);
    const doc = createMockDocument('value = "hello"');
    const editor = createMockEditor(doc, position);
    showMockEditors(editor);
    mockConfigValues.set('enableSmartStringSplit', false);
    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    mockConfigValues.clear();
    editor.selection = new vscode.Selection(position, new vscode.Position(0, 12));
    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    const triple = createMockEditor(createMockDocument('value = """hello"""'), new vscode.Position(0, 13));
    showMockEditors(triple);
    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    expect(defaultTypeCalls).toEqual(Array.from({ length: 3 }, () => ({ text: '\n' })));
    expect([...editor.edits, ...triple.edits]).toEqual([]);
  } finally {
    mockConfigValues.clear();
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
  }
});

it('discards a stale split plan instead of editing a changed document', async () => {
  const disposables = registerSmartCommands(engine);
  const document = createMockDocument('value = "first second"');
  const editor = createMockEditor(document, new vscode.Position(0, 15));
  showMockEditors(editor);
  const read = vi.spyOn(engine, 'readDocument');
  try {
    for (const command of ['pycharmLite.splitStringLine', 'pycharmLite.onEnterKey']) {
      read.mockClear();
      const task = vscode.commands.executeCommand(command);
      expect(read).toHaveBeenCalledOnce();
      document.version++;
      await task;
      expect(editor.edits).toEqual([]);
    }
  } finally {
    read.mockRestore();
    showMockEditors();
    disposables.forEach(({ dispose }) => dispose());
  }
});
it('executes Complete Statement and Enter-inside-string commands cleanly with fallback outside strings', async () => {
  const disposables = registerSmartCommands(engine);
  defaultTypeCalls.length = 0;
  try {
    const replaced: Array<{ range: vscode.Range; text: string }> = [];
    const doc = createMockDocument('if check(x');
    const mockEditor = {
      document: doc,
      selection: new vscode.Selection(new vscode.Position(0, 10), new vscode.Position(0, 10)),
      selections: [new vscode.Selection(new vscode.Position(0, 10), new vscode.Position(0, 10))],
      edit: async (cb: (builder: { replace: (range: vscode.Range, text: string) => void }) => void) => {
        cb({
          replace: (range, text) => {
            replaced.push({ range, text });
          },
        });
        return true;
      },
    };
    (vscode.window as { activeTextEditor: unknown }).activeTextEditor = mockEditor;

    await vscode.commands.executeCommand('pycharmLite.completeStatement');
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.text).toBe('if check(x):\n    ');
    expect(mockEditor.selection.active).toEqual(new vscode.Position(1, 4));

    // Plain Enter outside string delegates to `default:type` `\n`
    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    expect(defaultTypeCalls).toEqual([{ text: '\n' }]);

    // Plain Enter inside single-line string splits across lines automatically
    replaced.length = 0;
    const strCode = 'text = "hello world"';
    const strCol = 'text = "hello '.length;
    const strPos = new vscode.Position(0, strCol);
    const strSel = new vscode.Selection(strPos, strPos);
    const strDoc = createMockDocument(strCode);
    mockEditor.document = strDoc;
    mockEditor.selection = strSel;
    mockEditor.selections = [strSel];

    await vscode.commands.executeCommand('pycharmLite.onEnterKey');
    expect(defaultTypeCalls).toHaveLength(1); // Did NOT fallback to raw newline
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.text).toBe('(\n    "hello "\n    "world"\n)');
    expect(mockEditor.selection.active).toEqual(new vscode.Position(2, 5));
  } finally {
    (vscode.window as { activeTextEditor: unknown }).activeTextEditor = undefined;
    for (const d of disposables) d.dispose();
  }
});
