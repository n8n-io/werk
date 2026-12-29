import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

import {format} from 'oxfmt';
import ts from 'typescript';

/**
 * Writes `skills/mod-author/werk.d.ts`: what a mod exports and everything that mentions, in one file that needs no
 * other. Declarations are copied from the source with their comments. A type that comes out of a zod schema is written
 * out instead, as a mod's folder has no zod.
 *
 * Run `pnpm --filter @n8n-werk/host mod-types` after changing a type mods see; a test fails when it's out of date.
 */

const HOST_DIR = join(import.meta.dirname, '..');
const SOURCE = join(HOST_DIR, 'src/mods/types.ts');
const ROOT = 'HostModDefinition';

/** Large types that follow the app's own insides, which mods have no use for and which change most weeks. */
const LEFT_OUT = new Set(['AppProposal']);

export const MOD_TYPES_FILE = join(HOST_DIR, 'skills/mod-author/werk.d.ts');

const HEADER = `/**
 * Types for n8n Werk mods. n8n Werk writes this file and keeps it up to date, so changes to it are lost.
 *
 *   import type {HostModDefinition} from '../.types/werk.d.ts';
 *
 *   export default {
 *     onStart(ctx) {},
 *   } satisfies HostModDefinition;
 */
`;

type Declaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;

const isDeclaration = (node: ts.Node): node is Declaration =>
  ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);

const isFromPackage = (node: ts.Node) =>
  node.getSourceFile().fileName.includes('/node_modules/');

/** Declared by the language or Node, which a mod has too. */
const isBuiltIn = (node: ts.Node) =>
  /\/node_modules\/(typescript|@types\/node)\//.test(
    node.getSourceFile().fileName,
  );

const isObjects = (type: ts.Type) =>
  (type.isUnion() ? type.types : [type]).every(
    t => t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection),
  );

const LAST = ['null', 'undefined'];

/** The compiler's own order follows what it happened to read first, so a change elsewhere could move it. */
function printUnion(members: string[]): string {
  const sorted = [...new Set(members)].sort();
  const isBoolean = sorted.includes('true') && sorted.includes('false');
  const kept = isBoolean
    ? ['boolean', ...sorted.filter(m => m !== 'true' && m !== 'false')]
    : sorted;

  return [
    ...kept.filter(m => !LAST.includes(m)),
    ...LAST.filter(m => kept.includes(m)),
  ].join(' | ');
}

export async function generateModTypes(): Promise<string> {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(HOST_DIR, 'tsconfig.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: d => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      },
    },
  )!;

  const program = ts.createProgram([SOURCE], config.options);
  const checker = program.getTypeChecker();

  // Zod's types have no names of their own, so a schema used inside another is recognised by its type.
  const named = new Map<ts.Type, Declaration>();

  for (const file of program.getSourceFiles().filter(f => !isFromPackage(f))) {
    for (const node of file.statements) {
      if (!ts.isTypeAliasDeclaration(node) || node.typeParameters) continue;
      const type = checker.getTypeAtLocation(node);
      if (isObjects(type) && !named.has(type)) named.set(type, node);
    }
  }

  const found = new Map<string, Declaration>();
  const queue: Declaration[] = [];

  const add = (node: Declaration) => {
    const name = node.name.text;
    if (found.get(name) === node) return;
    if (found.has(name)) throw new Error(`Two types are named "${name}".`);
    found.set(name, node);
    queue.push(node);
  };

  /** The declarations this one names, or null when it needs a package. */
  const mentions = (declaration: Declaration): Declaration[] | null => {
    const out: Declaration[] = [];
    let needsPackage = false;

    const visit = (node: ts.Node) => {
      if (ts.isTypeQueryNode(node) || ts.isImportTypeNode(node)) {
        needsPackage = true;
      }

      const name = ts.isTypeReferenceNode(node)
        ? node.typeName
        : ts.isExpressionWithTypeArguments(node)
          ? node.expression
          : undefined;

      if (name) {
        let symbol = checker.getSymbolAtLocation(name);

        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          symbol = checker.getAliasedSymbol(symbol);
        }

        const declarations = symbol?.declarations ?? [];
        const own = declarations.find(isDeclaration);

        if (own && !isFromPackage(own)) out.push(own);
        else if (
          !declarations.some(
            d => ts.isTypeParameterDeclaration(d) || isBuiltIn(d),
          )
        ) {
          needsPackage = true;
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(declaration);

    return needsPackage ? null : out;
  };

  /** Writes a type out in full. Throws on a kind it doesn't know, so authors never get a wrong one. */
  const print = (type: ts.Type, at: Declaration): string => {
    const other = named.get(type);

    if (other && other !== at) {
      add(other);

      return other.name.text;
    }

    if (type.isUnion()) return printUnion(type.types.map(t => print(t, at)));

    const isSimple =
      type.flags &
      (ts.TypeFlags.String |
        ts.TypeFlags.Number |
        ts.TypeFlags.Unknown |
        ts.TypeFlags.Null |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Literal);

    if (isSimple) {
      return checker.typeToString(type, at, ts.TypeFormatFlags.NoTruncation);
    }

    if (checker.isArrayType(type)) {
      const [item] = checker.getTypeArguments(type as ts.TypeReference);

      return `Array<${print(item!, at)}>`;
    }

    if (
      !isObjects(type) ||
      checker.isTupleType(type) ||
      type.getCallSignatures().length > 0
    ) {
      throw new Error(
        `Can't write out "${checker.typeToString(type)}" in "${at.name.text}".`,
      );
    }

    const indexes = checker
      .getIndexInfosOfType(type)
      .map(
        i => `[key: ${checker.typeToString(i.keyType)}]: ${print(i.type, at)};`,
      );

    const properties = type.getProperties().map(property => {
      const comment = ts
        .displayPartsToString(property.getDocumentationComment(checker))
        .replaceAll('\n', '\n * ');

      const value = print(checker.getTypeOfSymbolAtLocation(property, at), at);
      const isOptional = property.flags & ts.SymbolFlags.Optional;

      return [
        comment ? `/** ${comment} */\n` : '',
        JSON.stringify(property.name),
        isOptional
          ? `?: ${value.replace(/ \| undefined$/, '')};`
          : `: ${value};`,
      ].join('');
    });

    return `{\n${[...indexes, ...properties].join('\n')}\n}`;
  };

  const write = (node: Declaration): string => {
    const name = node.name.text;

    if (LEFT_OUT.has(name)) {
      return `/** Something the agent proposes to change in the app. Its shape isn't promised to mods. */\nexport type ${name} = unknown;`;
    }

    const comment = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).at(-1);
    const doc = comment ? `${comment.getText()}\n` : '';
    const mentioned = mentions(node);
    for (const other of mentioned ?? []) add(other);

    if (!mentioned && (ts.isInterfaceDeclaration(node) || node.typeParameters))
      throw new Error(`"${name}" uses a type from a package.`);

    if (mentioned) {
      return `${doc}export ${node.getText().replace(/^export /, '')}`;
    }

    const type = checker.getTypeAtLocation(node);

    return type.isUnion() || !isObjects(type) || checker.isArrayType(type)
      ? `${doc}export type ${name} = ${print(type, node)};`
      : `${doc}export interface ${name} ${print(type, node)}`;
  };

  add(
    program
      .getSourceFile(SOURCE)!
      .statements.find(
        (s): s is Declaration => isDeclaration(s) && s.name.text === ROOT,
      )!,
  );

  const parts = [HEADER];
  for (let next = queue.shift(); next; next = queue.shift())
    parts.push(write(next));

  const {
    $schema: _schema,
    ignorePatterns: _ignored,
    ...style
  } = JSON.parse(readFileSync(join(HOST_DIR, '../../.oxfmtrc.json'), 'utf8'));

  const {code, errors} = await format(
    MOD_TYPES_FILE,
    `${parts.join('\n\n')}\n`.replaceAll('\r\n', '\n'),
    style,
  );

  if (errors.length) throw new Error(errors.map(e => e.message).join('\n'));

  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(MOD_TYPES_FILE, await generateModTypes());
}
