import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';

const repo = path.resolve(import.meta.dirname, '../../..');

// sh has no `**`: unquoted, `test/**/*.test.ts` means `test/*/*.test.ts` and silently skips tests at other depths.
// Quoted, node --test expands it itself, at every depth.
test("every package's test glob reaches node --test unexpanded by the shell", () => {
  const scripts = ['packages', 'apps'].flatMap(group =>
    readdirSync(path.join(repo, group)).flatMap(name => {
      try {
        const pkg = JSON.parse(
          readFileSync(path.join(repo, group, name, 'package.json'), 'utf8'),
        ) as {scripts?: Record<string, string>};

        return pkg.scripts?.test
          ? [[`${group}/${name}`, pkg.scripts.test]]
          : [];
      } catch {
        return [];
      }
    }),
  );

  assert.ok(scripts.length >= 5);

  for (const [where, script] of scripts)
    for (const word of script!.split(/\s+/))
      if (word.includes('**'))
        assert.match(word, /^(['"]).*\1$/, `${where}: quote ${word}`);
});
