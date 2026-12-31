import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PythonAstEngine } from '../../src/core/parser.js';
import { registerPytestSkeletonCommand } from '../../src/features/pytest-skeleton-command.js';
import {
  appliedWorkspaceEdits, commands, createMockDocument, createMockEditor,   mockWorkspaceFiles, shownDocuments,
  shownMessages, showMockEditors, workspace,
} from '../__mocks__/vscode.js';

const root = path.resolve(path.sep, 'ws');
const testFile = path.join(root, 'tests', 'test_mod.py');
const originalFolder = workspace.getWorkspaceFolder;
let engine: PythonAstEngine;
let disposable: { dispose(): void };

beforeEach(() => {
  engine = new PythonAstEngine();
  disposable = registerPytestSkeletonCommand(engine);
  workspace.getWorkspaceFolder = () => ({ uri: { fsPath: root } });
  appliedWorkspaceEdits.length = 0;
  shownMessages.length = 0;
  shownDocuments.length = 0;
  mockWorkspaceFiles.clear();
});

afterEach(() => {
  workspace.getWorkspaceFolder = originalFolder;
  showMockEditors();
  disposable.dispose();
  engine.dispose();
  vi.restoreAllMocks();
});

function open(source: string, relative = 'src/pkg/mod.py', marker = '|') {
  const offset = source.indexOf(marker);
  const document = createMockDocument(source.replace(marker, ''));
  Object.assign(document.uri, { fsPath: path.join(root, ...relative.split('/')) });
  const editor = createMockEditor(document, document.positionAt(offset));
  showMockEditors(editor);
  return { document, editor };
}

it('creates tests/test_<module>.py with the import and a stub, then opens it', async () => {
  open('def lo|ad():\n    pass');
  vi.spyOn(workspace, 'applyEdit').mockImplementation(async (edit) => {
    appliedWorkspaceEdits.push(edit);
    mockWorkspaceFiles.set(testFile, createMockDocument(edit.edits[0]!.text));
    return true;
  });
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  const [edit] = appliedWorkspaceEdits;
  expect(edit?.createdFiles).toHaveLength(1);
  expect(edit?.edits.map(({ text }) => text)).toEqual(['from pkg.mod import load\n\n\ndef test_load():\n    raise NotImplementedError\n']);
  expect(shownDocuments).toEqual([mockWorkspaceFiles.get(testFile)]);
});

it('adds only missing tests to an existing file and reports when nothing is missing', async () => {
  mockWorkspaceFiles.set(testFile, createMockDocument('from pkg.mod import load\n\n\ndef test_other():\n    pass\n'));
  open('def lo|ad():\n    pass');
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  expect(appliedWorkspaceEdits[0]?.createdFiles).toEqual([]);
  expect(appliedWorkspaceEdits[0]?.edits.map(({ text }) => text)).toEqual(['\n\n\ndef test_load():\n    raise NotImplementedError\n']);

  appliedWorkspaceEdits.length = 0;
  mockWorkspaceFiles.set(testFile, createMockDocument('from pkg.mod import load\n\ndef test_load():\n    pass\n', undefined, 2));
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  expect(appliedWorkspaceEdits).toEqual([]);
  expect(shownMessages.at(-1)).toMatchObject({ level: 'info', text: expect.stringContaining('already has tests') });
});

it('explains when it cannot generate tests', async () => {
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  open('x = |1');
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  open('def f|(): ...', 'tests/test_mod.py');
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  expect(shownMessages.map(({ level }) => level)).toEqual(['info', 'info', 'warning']);
  expect(appliedWorkspaceEdits).toEqual([]);
});

it('stops when the file changes, an existing class cannot be extended, or the edit is rejected', async () => {
  const { document } = open('def lo|ad():\n    pass');
  const pending = commands.executeCommand('pycharmLite.generatePytestSkeleton');
  document.version = 2;
  await pending;
  expect(appliedWorkspaceEdits).toEqual([]);

  open('class Re|po:\n    def save(self): ...');
  mockWorkspaceFiles.set(testFile, createMockDocument('class TestRepo: pass\n'));
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  expect(shownMessages.at(-1)).toMatchObject({ level: 'warning' });

  mockWorkspaceFiles.clear();
  vi.spyOn(workspace, 'applyEdit').mockResolvedValue(false);
  await commands.executeCommand('pycharmLite.generatePytestSkeleton');
  expect(shownMessages.at(-1)).toMatchObject({ level: 'error' });
});
