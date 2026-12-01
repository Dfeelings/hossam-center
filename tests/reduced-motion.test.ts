import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * WCAG 2.2.2 / 2.3.3: every class that runs an infinite CSS animation must be
 * switched off inside a `@media (prefers-reduced-motion: reduce)` block in the
 * same file, so visitors who ask for reduced motion get a static page.
 */
const ROOTS = ['app', 'src'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(css|tsx|jsx)$/.test(name) ? [path] : [];
  });
}

/** Bodies of every `@media (prefers-reduced-motion: reduce) { ... }` block. */
function reduceBlocks(source: string): string[] {
  const blocks: string[] = [];
  const re = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let depth = 1;
    let i = re.lastIndex;
    while (depth > 0 && i < source.length) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      i++;
    }
    blocks.push(source.slice(re.lastIndex, i - 1));
  }
  return blocks;
}

describe('reduced motion', () => {
  const sources = ROOTS.flatMap(files).map((path) => ({ path, source: readFileSync(path, 'utf8') }));
  const infinite = sources.flatMap(({ path, source }) =>
    Array.from(source.matchAll(/(\.[\w-]+)\s*\{[^}]*animation:[^;}]*\binfinite\b/g)).map((m) => ({ path, source, cls: m[1] })),
  );

  it('finds the infinite animations it guards', () => {
    expect(infinite.map((f) => f.cls)).toContain('.animate-infinite-slider');
  });

  it.each(infinite.map((f) => [f.cls, f.path, f.source] as const))(
    '%s (%s) stops under prefers-reduced-motion: reduce',
    (cls, _path, source) => {
      const stopped = reduceBlocks(source).some((block) =>
        new RegExp(`\\${cls}(?![\\w-])[^{]*\\{[^}]*animation:\\s*none`).test(block),
      );
      expect(stopped).toBe(true);
    },
  );
});
