import { RE2JS } from 're2js';

// Xray treats a bare "regexp:" as a literal account. Only a nonempty
// expression after the prefix switches its UserMatcher to Go regexp syntax.
const userPattern = (user: string) => user.startsWith('regexp:') && user.length > 7;

export function intersectUsers(a: string[], b: string[], maxTerms: number): string[] | null {
  // (C or A) and (C or B) = C or (A and B). Common patterns can pass
  // through verbatim. Of the remaining terms one side must be finite.
  const left = new Set(a.filter(Boolean));
  const right = new Set(b.filter(Boolean));
  const result = new Set<string>();
  for (const user of left) if (right.has(user)) result.add(user);
  const leftOnly = [...left].filter((user) => !right.has(user));
  const rightOnly = [...right].filter((user) => !left.has(user));
  const [terms, users] = leftOnly.some(userPattern) ? [leftOnly, rightOnly] : [rightOnly, leftOnly];
  if (users.some(userPattern))
    throw new Error('Different user regular expressions require literal emails in one filter');
  for (const term of terms) {
    if (!users.length || !userPattern(term)) continue;
    // Use unanchored RE2 matching like Xray, including for imported rules.
    const pattern = RE2JS.compile(term.slice(7));
    for (const user of users) if (pattern.test(user)) result.add(user);
  }
  if (result.size > maxTerms) throw new Error('User predicate term budget exceeded');
  return result.size ? [...result] : null;
}

// Match the pinned Xray ProcessNameMatcher on Windows. These are OR lists;
// their conjunction must never become a broader union.
function process(value: string) {
  if (value === 'self/' || value === 'xray/') return { kind: 'runtime', value } as const;
  const path = value.replaceAll('\\', '/');
  if (path.endsWith('/')) return { kind: 'folder', value: path } as const;
  if (path.includes('/')) return { kind: 'path', value: path } as const;
  return { kind: 'name', value: path.replace(/\.exe$/, '') } as const;
}
function processPair(a: string, b: string): string | null {
  const x = process(a),
    y = process(b);
  if (x.kind === y.kind && x.value === y.value) return a;
  if (x.kind === 'runtime' || y.kind === 'runtime')
    throw new Error('Runtime process aliases cannot be combined with another process predicate');
  if (x.kind === 'name' && y.kind === 'name') return null;
  if (x.kind === 'path' && y.kind === 'path') return null;
  if (x.kind === 'folder' && y.kind === 'folder')
    return x.value.startsWith(y.value) ? a : y.value.startsWith(x.value) ? b : null;
  if (x.kind === 'path' && y.kind === 'folder') return x.value.startsWith(y.value) ? a : null;
  if (x.kind === 'folder' && y.kind === 'path') return y.value.startsWith(x.value) ? b : null;
  const name = x.kind === 'name' ? x : y;
  const path = x.kind === 'name' ? y : x;
  if (path.kind === 'folder')
    throw new Error(
      'A process name AND folder cannot be represented in one native Xray process list',
    );
  return path.value.slice(path.value.lastIndexOf('/') + 1).replace(/\.exe$/, '') === name.value
    ? x.kind === 'path'
      ? a
      : b
    : null;
}
export function intersectNativeProcesses(
  a: string[],
  b: string[],
  maxTerms: number,
): string[] | null {
  const result = new Set<string>();
  for (const x of a)
    for (const y of b) {
      const intersection = processPair(x, y);
      if (intersection !== null) result.add(intersection);
      if (result.size > maxTerms) throw new Error('Process predicate term budget exceeded');
    }
  return result.size ? [...result] : null;
}
export function intersectProtocolPrefixes(
  a: string[],
  b: string[],
  maxTerms: number,
): string[] | null {
  const result = new Set<string>();
  for (const x of a)
    for (const y of b) {
      if (x.startsWith(y)) result.add(x);
      else if (y.startsWith(x)) result.add(y);
      if (result.size > maxTerms) throw new Error('Protocol predicate term budget exceeded');
    }
  return result.size ? [...result] : null;
}
