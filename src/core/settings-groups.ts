import { isDeepStrictEqual } from 'node:util';

export type SettingEntries = Readonly<Record<string, unknown>>;
export type SettingsBackup = Readonly<Record<string, { readonly previous?: unknown }>>;

export interface SettingsGroup {
  readonly id: string;
  readonly title: string;
  readonly entries: SettingEntries;
}

const JETBRAINS_MONO = 'JetBrains Mono';

export const SETTINGS_GROUPS = [
  {
    id: 'editor',
    title: 'Editor',
    entries: {
      'editor.suggest.showSnippets': true,
      'editor.suggest.showWords': true,
      'editor.fontFamily': `${JETBRAINS_MONO}, Consolas, monospace`,
      'editor.fontWeight': 'normal',
      'editor.fontSize': 13,
      'editor.inlineSuggest.fontFamily': JETBRAINS_MONO,
      'editor.codeLensFontFamily': JETBRAINS_MONO,
      'editor.inlayHints.fontFamily': JETBRAINS_MONO,
      'editor.formatOnSave': true,
      'editor.rulers': [120],
      'editor.codeActionsOnSave': {
        'source.fixAll.ruff': 'always',
        'source.organizeImports.ruff': 'always',
        'source.organizeImports': 'always',
        'source.removeUnusedImports': 'explicit',
        'source.fixAll.ts': 'explicit',
        'source.fixAll.eslint': 'explicit',
      },
      'editor.suggestOnTriggerCharacters': true,
      'editor.wordBasedSuggestions': 'off',
      'editor.suggestSelection': 'recentlyUsedByPrefix',
      'editor.suggest.insertMode': 'replace',
      'editor.acceptSuggestionOnEnter': 'smart',
      'editor.occurrencesHighlight': 'singleFile',
      'editor.selectionHighlight': true,
      'editor.inlayHints.enabled': 'on',
      'editor.guides.bracketPairs': true,
      'editor.rename.enablePreview': true,
      'editor.gotoLocation.multipleDefinitions': 'goto',
      'editor.gotoLocation.multipleDeclarations': 'goto',
      'editor.gotoLocation.multipleReferences': 'peek',
      'editor.gotoLocation.multipleImplementations': 'peek',
      'editor.bracketPairColorization.independentColorPoolPerBracketType': true,
      'editor.autoClosingBrackets': 'always',
      'editor.autoClosingQuotes': 'always',
      'editor.autoSurround': 'languageDefined',
      'editor.autoIndent': 'full',
      'editor.tabCompletion': 'on',
      'editor.inlineSuggest.enabled': true,
      'editor.snippetSuggestions': 'top',
      'editor.parameterHints.enabled': true,
      'editor.suggest.snippetsPreventQuickSuggestions': false,
      'editor.quickSuggestions': { other: true, comments: false, strings: true },
      'editor.multiCursorModifier': 'alt',
      'editor.cursorSmoothCaretAnimation': 'on',
      'editor.matchBrackets': 'always',
      'editor.smoothScrolling': true,
      'editor.minimap.enabled': true,
      'editor.bracketPairColorization.enabled': true,
      'editor.semanticHighlighting.enabled': true,
      'editor.stickyScroll.enabled': true,
      'editor.stickyScroll.maxLineCount': 5,
      'editor.linkedEditing': true,
      'editor.scrollBeyondLastLine': true,
      'editor.guides.highlightActiveIndentation': 'always',
      'editor.renderWhitespace': 'selection',
      'editor.hover.delay': 300,
      'editor.suggest.preview': true,
      'editor.suggest.shareSuggestSelections': true,
      'editor.tabSize': 4,
      'editor.insertSpaces': true,
      'editor.detectIndentation': false,
    },
  },
  {
    id: 'formatters',
    title: 'Formatters for other languages',
    entries: {
      '[yaml]': { 'editor.defaultFormatter': 'redhat.vscode-yaml' },
      'js/ts.updateImportsOnFileMove.enabled': 'always',
      '[javascript]': {
        'editor.rulers': [120],
        'editor.defaultFormatter': 'vscode.typescript-language-features',
      },
      '[typescript]': {
        'editor.defaultFormatter': 'vscode.typescript-language-features',
        'editor.rulers': [120],
      },
      '[json]': { 'editor.defaultFormatter': 'vscode.json-language-features', 'editor.rulers': [120] },
      '[html]': { 'editor.defaultFormatter': 'vscode.html-language-features', 'editor.rulers': [120] },
      '[markdown]': {
        'editor.defaultFormatter': 'vscode.markdown-language-features',
        'editor.formatOnSave': true,
        'files.insertFinalNewline': true,
      },
    },
  },
  {
    id: 'workbench',
    title: 'Workbench, Explorer and Breadcrumbs',
    entries: {
      'workbench.secondarySideBar.defaultVisibility': 'hidden',
      'workbench.secondarySideBar.showLabels': false,
      'workbench.editor.highlightModifiedTabs': true,
      'workbench.editor.enablePreview': false,
      'workbench.list.horizontalScrolling': true,
      'workbench.startupEditor': 'welcomePage',
      'workbench.tips.enabled': false,
      'explorer.autoReveal': false,
      'explorer.sortOrder': 'type',
      'explorer.compactFolders': false,
      'explorer.decorations.colors': true,
      'explorer.decorations.badges': true,
      'explorer.confirmDelete': false,
      'breadcrumbs.enabled': true,
      'breadcrumbs.filePath': 'on',
      'breadcrumbs.symbolPath': 'on',
    },
  },
  {
    id: 'search',
    title: 'Search',
    entries: {
      'search.exclude': {
        '**/.git': true,
        '**/__pycache__': true,
        '**/.pytest_cache': true,
        '**/.mypy_cache': true,
        '**/.ruff_cache': true,
        '**/.ipynb_checkpoints': true,
        '**/node_modules': true,
        '**/.tox': true,
        '**/.nox': true,
        '**/.coverage': true,
        '**/.hypothesis': true,
        '**/build': true,
        '**/dist': true,
        '**/*.egg-info': true,
        '**/.eggs': true,
        '**/.venv': true,
        '**/venv': true,
        '**/env': true,
        '**/.cache': true,
        '**/*.pyc': true,
        '**/*.pyo': true,
        '**/*.pyd': true,
      },
      'search.quickOpen.includeHistory': true,
      'search.quickOpen.includeSymbols': false,
      'search.useIgnoreFiles': false,
      'search.followSymlinks': true,
      'search.smartCase': true,
      'search.quickAccess.preserveInput': true,
    },
  },
  {
    id: 'files',
    title: 'Files',
    entries: {
      'files.autoSave': 'onFocusChange',
      'files.trimTrailingWhitespace': true,
      'files.insertFinalNewline': true,
      'files.exclude': {
        '**/.git': true,
        '**/__pycache__': true,
        '**/.pytest_cache': true,
        '**/.mypy_cache': true,
        '**/.ruff_cache': true,
        '**/.ipynb_checkpoints': true,
        '**/dist': true,
        '**/build': true,
        '**/.tox': true,
        '**/.nox': true,
        '**/.coverage': true,
        '**/.hypothesis': true,
        '**/*.egg-info': true,
        '**/.eggs': true,
        '**/.svn': true,
        '**/.DS_Store': true,
        '**/Thumbs.db': true,
        '**/.idea': true,
        '**/*.pyc': true,
        '**/*.pyo': true,
        '**/*.pyd': true,
        '**/.cache': true,
        '**/.sass-cache': true,
      },
      'files.watcherExclude': {
        '**/.git/objects/**': true,
        '**/.git/subtree-cache/**': true,
        '**/.venv/**': true,
        '**/venv/**': true,
        '**/__pycache__/**': true,
        '**/.pytest_cache/**': true,
        '**/.mypy_cache/**': true,
        '**/.ruff_cache/**': true,
        '**/build/**': true,
        '**/dist/**': true,
        '**/.tox/**': true,
        '**/.nox/**': true,
        '**/.ipynb_checkpoints/**': true,
      },
    },
  },
  {
    id: 'debug',
    title: 'Debug',
    entries: {
      'debug.closeReadonlyTabsOnEnd': true,
      'debug.toolBarLocation': 'docked',
      'debugpy.debugJustMyCode': false,
      'debug.inlineValues': 'on',
      'debug.console.fontFamily': JETBRAINS_MONO,
      'debug.confirmOnExit': 'never',
      'debug.focusEditorOnBreak': true,
      'debug.openDebug': 'openOnDebugBreak',
    },
  },
  {
    id: 'terminal',
    title: 'Terminal',
    entries: {
      'terminal.integrated.fontFamily': JETBRAINS_MONO,
      'terminal.integrated.fontWeightBold': 'normal',
      'terminal.integrated.copyOnSelection': true,
      'terminal.integrated.cursorStyle': 'line',
      'terminal.integrated.hideOnStartup': 'never',
      'terminal.integrated.cursorStyleInactive': 'line',
      'terminal.integrated.defaultProfile.osx': 'zsh',
      'terminal.integrated.scrollback': 10000,
    },
  },
  {
    id: 'git',
    title: 'Git and Diff',
    entries: {
      'git.enabled': true,
      'git.autofetch': false,
      'git.confirmSync': false,
      'git.openRepositoryInParentFolders': 'prompt',
      'git.enableSmartCommit': true,
      'git.smartCommitChanges': 'tracked',
      'git.decorations.enabled': true,
      'git.autorefresh': true,
      'git.detectSubmodules': true,
      'git.followTagsWhenSync': true,
      'git.untrackedChanges': 'separate',
      'git.enableCommitSigning': true,
      'git.useForcePushWithLease': true,
      'git.ignoreLimitWarning': true,
      'scm.diffDecorations': 'all',
      'diffEditor.ignoreTrimWhitespace': true,
      'diffEditor.renderSideBySide': true,
      'git.mergeEditor': true,
      'git.blame.editorDecoration.enabled': true,
      'git.blame.statusBarItem.enabled': true,
      'git.blame.editorDecoration.template': '${authorName} (${authorDateAgo}) -> ${subject}',
      'git.blame.editorDecoration.disableHover': true,
      'git.blame.statusBarItem.template': '${authorName} (${authorDateAgo})',
      'git.defaultBranchName': 'main',
      'git.detectWorktrees': true,
      'git.terminalAuthentication': true,
      'git.terminalGitEditor': true,
    },
  },
  {
    id: 'extensions',
    title: 'Extensions',
    entries: {
      'extensions.ignoreRecommendations': true,
      'extensions.autoUpdate': 'off',
    },
  },
  {
    id: 'chat',
    title: 'Copilot and Chat',
    entries: {
      'chat.extensionTools.enabled': true,
      'chat.viewSessions.orientation': 'stacked',
    },
  },
  {
    id: 'telemetry',
    title: 'Telemetry',
    entries: {
      'telemetry.feedback.enabled': false,
      'telemetry.editStats.enabled': false,
      'telemetry.editStats.showStatusBar': false,
      'telemetry.telemetryLevel': 'off',
    },
  },
  {
    id: 'security',
    title: 'Security and Trust',
    entries: {
      'security.workspace.trust.untrustedFiles': 'open',
    },
  },
  {
    id: 'window',
    title: 'Window and Updates',
    entries: {
      'update.mode': 'manual',
      'window.restoreWindows': 'none',
    },
  },
] as const satisfies readonly SettingsGroup[];

export const SETTINGS_GROUP_PREFIX = 'pycharmLite.settings';

export function settingsGroupKey(group: Pick<SettingsGroup, 'id'>): string {
  return `${SETTINGS_GROUP_PREFIX}.${group.id}`;
}

/** Plans writes for enabling a group; keys the user already has at the target value are left unmanaged. */
export function planGroupApply(
  entries: SettingEntries,
  current: Readonly<Record<string, unknown>>,
): { readonly backup: SettingsBackup; readonly writes: SettingEntries } {
  const backup: Record<string, { previous?: unknown }> = {};
  const writes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (isDeepStrictEqual(current[key], value)) continue;
    backup[key] = Object.hasOwn(current, key) && current[key] !== undefined ? { previous: current[key] } : {};
    writes[key] = value;
  }
  return { backup, writes };
}

/** Plans writes for disabling a group; values the user changed after enabling are kept. `undefined` removes a key. */
export function planGroupRestore(
  entries: SettingEntries,
  current: Readonly<Record<string, unknown>>,
  backup: SettingsBackup,
): SettingEntries {
  const writes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (!Object.hasOwn(backup, key) || !isDeepStrictEqual(current[key], value)) continue;
    writes[key] = backup[key]?.previous;
  }
  return writes;
}
