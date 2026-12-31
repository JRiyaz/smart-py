import * as vscode from 'vscode';
import type { Node } from 'web-tree-sitter';
import {
  buildForwardedArgs,
  collectInheritedMethods,
  collectLocalDictKeys,
  resolveMethodScopeContext,
} from '../core/ast-utils.js';
import { sharedAstEngine, type PythonAstEngine } from '../core/parser.js';
import {
  escapeSnippetPlaceholder,
  inferLoopVariableName,
  toSnakeCase,
} from '../core/text-utils.js';

interface DunderSpec {
  readonly name: string;
  readonly params: string;
  readonly returnType: string;
  readonly body: string;
  readonly summary: string;
  readonly asyncOnly?: boolean;
}

const DUNDER_SPECS = [
  {
    name: '__init__',
    params: '${1}',
    returnType: 'None',
    body: '${0:pass}',
    summary: 'Initialize a new class instance',
  },
  {
    name: '__post_init__',
    params: '',
    returnType: 'None',
    body: '${0:pass}',
    summary: 'Dataclass post-initialization hook',
  },
  {
    name: '__repr__',
    params: '',
    returnType: 'str',
    body: 'return "${self.__class__.__name__}(${0})"',
    summary: 'Developer-facing string representation',
  },
  {
    name: '__str__',
    params: '',
    returnType: 'str',
    body: 'return ${0:""}',
    summary: 'Informal/human-readable string representation',
  },
  {
    name: '__len__',
    params: '',
    returnType: 'int',
    body: 'return ${0:0}',
    summary: 'Return container item count for len()',
  },
  {
    name: '__iter__',
    params: '',
    returnType: 'Iterator[${1:Any}]',
    body: 'yield ${0}',
    summary: 'Return an iterator over container items',
  },
  {
    name: '__getitem__',
    params: 'key: ${1:str}',
    returnType: '${2:Any}',
    body: 'return ${0}',
    summary: 'Index/key lookup via obj[key]',
  },
  {
    name: '__setitem__',
    params: 'key: ${1:str}, value: ${2:Any}',
    returnType: 'None',
    body: '${0:pass}',
    summary: 'Index/key assignment via obj[key] = value',
  },
  {
    name: '__contains__',
    params: 'item: ${1:object}',
    returnType: 'bool',
    body: 'return ${0:False}',
    summary: 'Membership check via `item in obj`',
  },
  {
    name: '__eq__',
    params: 'other: object',
    returnType: 'bool',
    body: 'if not isinstance(other, ${1:Self}):\n\treturn NotImplemented\nreturn ${0:True}',
    summary: 'Equality comparison operator ==',
  },
  {
    name: '__hash__',
    params: '',
    returnType: 'int',
    body: 'return hash((${0}))',
    summary: 'Compute hash value for set/dict keys',
  },
  {
    name: '__call__',
    params: '${1:*args: Any, **kwargs: Any}',
    returnType: '${2:Any}',
    body: '${0:pass}',
    summary: 'Make instance callable like a function',
  },
  {
    name: '__enter__',
    params: '',
    returnType: '${1:Self}',
    body: 'return self$0',
    summary: 'Enter synchronous context manager',
  },
  {
    name: '__exit__',
    params: 'exc_type: type[BaseException] | None, exc_val: BaseException | None, exc_tb: object',
    returnType: 'bool | None',
    body: '${0:return None}',
    summary: 'Exit synchronous context manager',
  },
  {
    name: '__aenter__',
    params: '',
    returnType: '${1:Self}',
    body: 'return self$0',
    summary: 'Enter asynchronous context manager',
    asyncOnly: true,
  },
  {
    name: '__aexit__',
    params: 'exc_type: type[BaseException] | None, exc_val: BaseException | None, exc_tb: object',
    returnType: 'bool | None',
    body: '${0:return None}',
    summary: 'Exit asynchronous context manager',
    asyncOnly: true,
  },
] as const satisfies readonly DunderSpec[];

const DEF_LINE_RE = /^(\s*)(async\s+)?def\s+([A-Za-z_]\w*)?$/;
const CLASS_LINE_RE = /^(\s*)class\s+([A-Za-z_]\w*)?$/;
const DICT_BRACKET_KEY_RE = /\b([A-Za-z_]\w*)\[\s*(['"])([A-Za-z0-9_.-]*)$/;
const DICT_GET_KEY_RE = /\b([A-Za-z_]\w*)\.(?:get|pop|setdefault)\(\s*(['"])([A-Za-z0-9_.-]*)$/;
const FOR_TARGET_RE = /^\s*(?:async\s+)?for\s+([A-Za-z_]\w*)?$/;
const FOR_EXISTING_IN_RE = /^\s*(?:async\s+)?for\s+([A-Za-z_]\w*)?\s+in\s+(.+?):?\s*$/;
const BARE_IDENT_STATEMENT_RE = /^\s*([a-z][a-z0-9_]*)$/;
const SIGNATURE_TRIGGER_RES = [
  DICT_BRACKET_KEY_RE,
  DICT_GET_KEY_RE,
  DEF_LINE_RE,
  CLASS_LINE_RE,
  FOR_TARGET_RE,
  BARE_IDENT_STATEMENT_RE,
] as const;

export class SmartSignatureCompletionProvider implements vscode.CompletionItemProvider {
  readonly #engine: PythonAstEngine;

  constructor(engine: PythonAstEngine = sharedAstEngine) {
    this.#engine = engine;
  }

  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionList | undefined> {
    const config = vscode.workspace.getConfiguration('smartPy', document.uri);
    if (!config.get<boolean>('enableSmartSignatures', true)) {
      return undefined;
    }

    const lineText = document.lineAt(position.line).text;
    const linePrefix = lineText.slice(0, position.character);

    // Quick exit if empty whitespace line
    if (!linePrefix.trim()) {
      return undefined;
    }

    // Cheap line-level gate: skip full-document parsing unless a feature can apply
    if (!SIGNATURE_TRIGGER_RES.some((re) => re.test(linePrefix))) {
      return undefined;
    }

    const sourceText = document.getText();
    const version = document.version;
    const offset = document.offsetAt(position);
    const result = await this.#engine.readDocument(
      document.uri.toString(),
      version,
      sourceText,
      (tree) => this.#provideFromTree(tree.rootNode, sourceText, lineText, position, offset),
    );
    return document.version === version ? result ?? undefined : undefined;
  }

  #provideFromTree(
    rootNode: Node,
    sourceText: string,
    lineText: string,
    position: vscode.Position,
    offset: number,
  ): vscode.CompletionList | undefined {
    const linePrefix = lineText.slice(0, position.character);
    // Text after the cursor means a previously inserted snippet is being edited (e.g. `class |Name|:`),
    // so declaration templates must not be offered again.
    const hasTrailingText = lineText.slice(position.character).trim() !== '';
    // 1. Dict key completion: data["..."] or data.get("...")
    const dictMatch = DICT_BRACKET_KEY_RE.exec(linePrefix) ?? DICT_GET_KEY_RE.exec(linePrefix);
    if (dictMatch?.[1]) {
      const [, dictName, , typedKey = ''] = dictMatch;
      const keys = collectLocalDictKeys(rootNode, dictName, offset - linePrefix.length + dictMatch.index);
      if (keys.length === 0) {
        return undefined;
      }

      const keyReplaceRange = new vscode.Range(
        new vscode.Position(position.line, position.character - typedKey.length),
        position,
      );

      const dictItems = keys
        .filter((k) => k.startsWith(typedKey))
        .map((key, idx) => {
          const item = new vscode.CompletionItem(
            { label: key, description: `${dictName} key` },
            vscode.CompletionItemKind.Constant,
          );
          item.detail = `Known key of '${dictName}'`;
          item.insertText = key;
          item.range = keyReplaceRange;
          item.sortText = `\u0000_dictkey_${String(idx).padStart(2, '0')}`;
          return item;
        });

      return dictItems.length > 0 ? new vscode.CompletionList(dictItems, true) : undefined;
    }

    // 2. Method / Function `def ...` smart signatures, dunders, and base overrides
    const defMatch = hasTrailingText ? null : DEF_LINE_RE.exec(linePrefix);
    if (defMatch) {
      const [, indent = '', asyncKeyword, typedName = ''] = defMatch;
      const isAsyncTyped = Boolean(asyncKeyword);
      const scope = resolveMethodScopeContext(rootNode, sourceText, position.line, position.character);
      const replaceRange = new vscode.Range(
        new vscode.Position(position.line, position.character - typedName.length),
        position,
      );

      const items: vscode.CompletionItem[] = [];

      if (scope.enclosingClass) {
        const receiver = scope.receiverKind;
        const receiverPrefix = receiver ? `${receiver}, ` : '';
        const receiverAlone = receiver ?? '';

        // 2a. Generic method signature template
        const genericItem = new vscode.CompletionItem(
          {
            label: typedName || 'method',
            description: receiver ? `(${receiver}, ...) -> ...` : '(...) -> ...',
          },
          vscode.CompletionItemKind.Method,
        );
        genericItem.detail = 'Smart Py: Smart method signature';
        genericItem.insertText = new vscode.SnippetString(
          `\${1:${escapeSnippetPlaceholder(typedName || 'method_name')}}(${receiver ? `${receiver}\${2:, args}` : '${2}'}) -> \${3:None}:\n\t\${0:pass}`,
        );
        genericItem.range = replaceRange;
        genericItem.sortText = '\u0000_sig_00';
        items.push(genericItem);

        // 2b. Inherited parent method overrides
        const inherited = collectInheritedMethods(
          rootNode,
          scope.enclosingClass.baseClasses,
          scope.enclosingClass.existingMethods,
          scope.enclosingClass.startIndex,
        );

        for (const [idx, method] of inherited.entries()) {
          if (typedName && !method.name.startsWith(typedName)) {
            continue;
          }
          const returnSuffix = method.returnAnnotation ? ` -> ${method.returnAnnotation}` : '';
          const superCallPrefix = method.isAsync ? 'return await super()' : 'return super()';
          const bodyText = `${superCallPrefix}.${method.name}(${method.forwardedArgsText})`;

          const overrideItem = new vscode.CompletionItem(
            {
              label: method.name,
              description: `override ${method.baseClassName}.${method.name}`,
            },
            vscode.CompletionItemKind.Method,
          );
          overrideItem.detail = `Override ${method.baseClassName}.${method.name}(${method.paramsText})${returnSuffix}`;
          overrideItem.insertText = new vscode.SnippetString(
            `${escapeSnippetPlaceholder(`${method.name}(${method.paramsText})${returnSuffix}`)}:\n\t\${0:${escapeSnippetPlaceholder(bodyText)}}`,
          );
          if (method.isAsync && !isAsyncTyped) {
            const defStart = new vscode.Position(position.line, indent.length);
            overrideItem.additionalTextEdits = [new vscode.TextEdit(new vscode.Range(defStart, defStart), 'async ')];
          }
          overrideItem.range = replaceRange;
          overrideItem.sortText = `\u0000_override_${String(idx).padStart(2, '0')}`;
          items.push(overrideItem);
        }

        // 2c. Dunder method catalogue
        for (const [idx, dunder] of (DUNDER_SPECS as readonly DunderSpec[]).entries()) {
          if (scope.enclosingClass.existingMethods.has(dunder.name)) {
            continue;
          }
          if (typedName && !dunder.name.startsWith(typedName)) {
            continue;
          }
          if (dunder.asyncOnly && !isAsyncTyped) {
            continue;
          }

          const paramList = dunder.name === '__init__'
            ? `${receiverAlone}${dunder.params}`
            : dunder.params
            ? `${receiverPrefix}${dunder.params}`
            : receiverAlone;

          const dunderItem = new vscode.CompletionItem(
            {
              label: dunder.name,
              description: `(${receiver ?? ''}) -> ${dunder.returnType}`,
            },
            vscode.CompletionItemKind.Constructor,
          );
          dunderItem.detail = `Smart Py Dunder: ${dunder.summary}`;
          dunderItem.insertText = new vscode.SnippetString(
            `${dunder.name}(${paramList}) -> ${dunder.returnType}:\n\t${dunder.body.replaceAll('${self.__class__.__name__}', scope.enclosingClass.name || 'ClassName')}`,
          );
          dunderItem.range = replaceRange;
          dunderItem.sortText = `\u0000_dunder_${String(idx).padStart(2, '0')}`;
          items.push(dunderItem);
        }
      } else {
        // Standalone function template
        const fnItem = new vscode.CompletionItem(
          {
            label: typedName || 'function_name',
            description: '(...) -> ReturnType',
          },
          vscode.CompletionItemKind.Function,
        );
        fnItem.detail = 'Smart Py: Function signature template';
        fnItem.insertText = new vscode.SnippetString(
          `\${1:${escapeSnippetPlaceholder(typedName || 'function_name')}}(\${2}) -> \${3:None}:\n\t\${0:pass}`,
        );
        fnItem.range = replaceRange;
        fnItem.sortText = '\u0000_fn_00';
        items.push(fnItem);
      }

      return new vscode.CompletionList(items, true);
    }

    // 3. Smart Class signature completion
    const classMatch = hasTrailingText ? null : CLASS_LINE_RE.exec(linePrefix);
    if (classMatch) {
      const [, , typedClass = ''] = classMatch;
      const replaceRange = new vscode.Range(
        new vscode.Position(position.line, position.character - typedClass.length),
        position,
      );
      const defaultClassName = escapeSnippetPlaceholder(typedClass || 'ClassName');

      const classWithInit = new vscode.CompletionItem(
        { label: `${typedClass || 'ClassName'}`, description: 'class + __init__' },
        vscode.CompletionItemKind.Class,
      );
      classWithInit.detail = 'Smart Py: Class with __init__ constructor';
      classWithInit.insertText = new vscode.SnippetString(
        `\${1:${defaultClassName}}:\n\tdef __init__(self, \${2}) -> None:\n\t\t\${0:pass}`,
      );
      classWithInit.range = replaceRange;
      classWithInit.sortText = '\u0000_cls_00';

      const subClassItem = new vscode.CompletionItem(
        { label: `${typedClass || 'SubClass'}(Base)`, description: 'subclass + super().__init__' },
        vscode.CompletionItemKind.Class,
      );
      subClassItem.detail = 'Smart Py: Subclass with super().__init__()';
      subClassItem.insertText = new vscode.SnippetString(
        `\${1:${defaultClassName}}(\${2:BaseClass}):\n\tdef __init__(self, \${3:*args: object, **kwargs: object}) -> None:\n\t\tsuper().__init__(\${4:*args, **kwargs})\n\t\t\${0}`,
      );
      subClassItem.range = replaceRange;
      subClassItem.sortText = '\u0000_cls_01';

      return new vscode.CompletionList([classWithInit, subClassItem], true);
    }

    // 4. Smart loop variable naming: `for | in users:` or `for |`
    const existingForIn = FOR_EXISTING_IN_RE.exec(lineText);
    if (existingForIn && FOR_TARGET_RE.test(linePrefix)) {
      const [, typedVar = '', iterableExpr = ''] = existingForIn;
      const suggestedVar = inferLoopVariableName(iterableExpr);
      if (suggestedVar.startsWith(typedVar)) {
        const replaceRange = new vscode.Range(
          new vscode.Position(position.line, position.character - typedVar.length),
          position,
        );
        const loopVarItem = new vscode.CompletionItem(
          { label: suggestedVar, description: `in ${iterableExpr.trim()}` },
          vscode.CompletionItemKind.Variable,
        );
        loopVarItem.detail = `Smart loop variable for '${iterableExpr.trim()}'`;
        loopVarItem.insertText = suggestedVar;
        loopVarItem.range = replaceRange;
        loopVarItem.sortText = '\u0000_loopvar_00';
        return new vscode.CompletionList([loopVarItem], true);
      }
    }

    // 5. Contextual `main`, `super`, and Constructor Variable Naming (`user_service = UserService(...)`)
    const bareMatch = hasTrailingText ? null : BARE_IDENT_STATEMENT_RE.exec(linePrefix);
    if (bareMatch?.[1]) {
      const typedIdent = bareMatch[1];
      const replaceRange = new vscode.Range(
        new vscode.Position(position.line, position.character - typedIdent.length),
        position,
      );
      const items: vscode.CompletionItem[] = [];
      const scope = resolveMethodScopeContext(rootNode, sourceText, position.line, position.character);

      // 5a. Top-level `main`
      if (!scope.enclosingClass && !scope.enclosingFunction && 'main'.startsWith(typedIdent)) {
        const mainItem = new vscode.CompletionItem(
          { label: 'main', description: 'if __name__ == "__main__":' },
          vscode.CompletionItemKind.Snippet,
        );
        mainItem.detail = 'Smart Py: Entry-point guard';
        mainItem.insertText = new vscode.SnippetString('if __name__ == "__main__":\n\t${0:main()}');
        mainItem.range = replaceRange;
        mainItem.sortText = '\u0000_ctx_main';
        items.push(mainItem);
      }

      // 5b. Contextual `super` inside a method
      if (scope.enclosingClass && scope.enclosingFunction && 'super'.startsWith(typedIdent)) {
        const fn = scope.enclosingFunction;
        const forwarded = buildForwardedArgs(
          fn.params.filter((p, idx) => !(idx === 0 && (p.name === 'self' || p.name === 'cls'))),
        );
        const awaitPrefix = fn.isAsync ? 'await ' : '';
        const superCall = `${awaitPrefix}super().${fn.name}(${forwarded})`;

        const superItem = new vscode.CompletionItem(
          { label: 'super', description: superCall },
          vscode.CompletionItemKind.Snippet,
        );
        superItem.detail = `Smart Py: Forward call to super().${fn.name}(...)`;
        superItem.insertText = new vscode.SnippetString(`${escapeSnippetPlaceholder(superCall)}$0`);
        superItem.range = replaceRange;
        superItem.sortText = '\u0000_ctx_super';
        items.push(superItem);
      }

      // 5c. Smart class instance variable naming: `user_repo` -> `user_repo = UserRepo(...)`
      for (const classDef of rootNode.descendantsOfType('class_definition')) {
        const className = classDef?.childForFieldName('name')?.text;
        if (!className || className === scope.enclosingClass?.name) {
          continue;
        }
        const suggestedVar = toSnakeCase(className);
        if (suggestedVar.startsWith(typedIdent) && suggestedVar !== className) {
          const instItem = new vscode.CompletionItem(
            { label: `${suggestedVar} = ${className}(...)`, description: 'smart instance' },
            vscode.CompletionItemKind.Variable,
          );
          instItem.filterText = suggestedVar;
          instItem.detail = `Smart Py: Instantiate ${className} with idiomatic variable name`;
          instItem.insertText = new vscode.SnippetString(
            `\${1:${escapeSnippetPlaceholder(suggestedVar)}} = ${className}(\${2})$0`,
          );
          instItem.range = replaceRange;
          instItem.sortText = `\u0000_inst_${suggestedVar}`;
          items.push(instItem);
        }
      }

      return items.length > 0 ? new vscode.CompletionList(items, true) : undefined;
    }

    return undefined;
  }
}
