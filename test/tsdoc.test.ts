import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { ENTRY_POINTS } from '../scripts/entry-points.ts';
import { exportsOf, program, root } from './helpers/exports.js';

// Each entry point's source; /backstage/ui's is ui-api.ts, which the build ships as its
// index.d.ts (decision 0045).
const ENTRIES = ENTRY_POINTS.map((entry) => `${root}${entry.source}`);

function documented(symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  return (
    symbol.getDocumentationComment(checker).length > 0 || symbol.getJsDocTags(checker).length > 0
  );
}

/** The public members of an exported class or interface: no `#private` or `private` ones. */
function publicMembers(symbol: ts.Symbol): ts.Symbol[] {
  if (!(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) return [];
  const members = [...(symbol.members?.values() ?? [])];
  return members.filter((member) => {
    const name = member.getName();
    if (name.startsWith('#') || name === '__constructor') return false;
    if (member.flags & ts.SymbolFlags.TypeParameter) return false;
    const modifiers = ts.getCombinedModifierFlags(member.declarations?.[0] as ts.Declaration);
    return !(modifiers & ts.ModifierFlags.Private);
  });
}

describe('TSDoc', () => {
  it('documents every public export and its public members', () => {
    const prog = program(ENTRIES);
    const checker = prog.getTypeChecker();
    const missing: string[] = [];
    for (const entry of ENTRIES) {
      for (const [name, symbol] of exportsOf(prog, entry)) {
        if (!documented(symbol, checker)) missing.push(name);
        for (const member of publicMembers(symbol)) {
          if (!documented(member, checker)) missing.push(`${name}.${member.getName()}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
