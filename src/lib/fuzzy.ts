/**
 * Subsequence fuzzy matcher for quick-open lists.
 *
 * The rules matter more than the code: a file whose *name* the user typed must
 * beat a longer path that merely happens to contain the letters in order. So
 * the score rewards contiguity, word starts, prefix matches and coverage of the
 * name, and pays for every character that had to be skipped or left unmatched.
 * Penalties are bounded so a bad path match cannot drift into the thousands and
 * swamp the ordering.
 */

export type FuzzyHit = { score: number; ranges: number[] };

const isWordChar = (ch: string) => /[a-zA-Z0-9]/.test(ch);

/** Places where a match looks deliberate: start, or after `.` `/` `_` `-`. */
const isBoundary = (target: string, index: number) =>
  index === 0 || !isWordChar(target[index - 1]);

export function fuzzy(input: string, target: string): FuzzyHit | null {
  const needle = input.replace(/\s+/g, "");
  if (!needle) return { score: 0, ranges: [] };

  const lowerInput = needle.toLowerCase();
  const lowerTarget = target.toLowerCase();
  const ranges: number[] = [];

  let ti = 0;
  let score = 0;
  let streak = 0; // consecutive matches immediately behind us
  let gap = 0; // characters skipped since the last match

  for (let ii = 0; ii < lowerInput.length; ii++) {
    const ch = lowerInput[ii];
    let found = -1;
    while (ti < lowerTarget.length) {
      if (lowerTarget[ti] === ch) {
        found = ti;
        break;
      }
      ti++;
      gap++;
    }
    if (found === -1) return null;

    if (ii > 0 && found === ranges[ii - 1] + 1) {
      // Contiguous run — the strongest sign the user meant this exact name.
      streak++;
      score += 6 + streak * 4;
    } else {
      streak = 0;
      score += 6;
      // A jump at the very start means the name does not begin where the user
      // began typing, which is much weaker evidence than a jump mid-word.
      score -= Math.min(gap, 20) * (ii === 0 ? 1.4 : 0.7);
    }

    if (isBoundary(target, found)) score += 10;
    if (target[found] === needle[ii]) score += 3; // case matches
    ranges.push(found);
    gap = 0;
    ti = found + 1;
  }

  const nameStart = target.lastIndexOf("/") + 1;
  const name = lowerTarget.slice(nameStart);
  const inName = ranges.filter((r) => r >= nameStart).length;
  const inPath = ranges.length - inName;

  // Longest contiguous run, and whether it begins at the name. "Main…" typed as
  // `main` is four letters in a row starting at the start of the name — much
  // stronger evidence than `Machine.cs`, which needs a jump after `ma`.
  let bestRun = 0;
  let run = 0;
  let bestRunStart = -1;
  for (let i = 0; i < ranges.length; i++) {
    run = i > 0 && ranges[i] === ranges[i - 1] + 1 ? run + 1 : 1;
    if (run > bestRun) {
      bestRun = run;
      bestRunStart = i - run + 1;
    }
  }
  if (bestRun > 0) {
    const atNameStart = ranges[bestRunStart] === nameStart;
    score += bestRun * bestRun * (atNameStart ? 5 : 2);
  }

  // Same name wins outright: typing "Main.cs" must surface Main.cs.
  if (name === lowerInput) score += 300;
  else if (name.startsWith(lowerInput)) score += 110;
  else if (lowerInput.startsWith(name)) score += 40; // user typed more than the name

  // Characters of the name the query did not account for all argue for a
  // shorter, closer file. Bounded so long names order sanely instead of
  // exploding to -600.
  score -= Math.min(name.length - inName, 30) * 2.0;
  if (inName > 0 && inName >= name.length) score += 30; // the name is fully covered

  // Reaching into the directory part is a hint of last resort.
  score -= inPath * 8;

  // Favour names that start where the match starts.
  if (ranges[0] === nameStart) score += 25;

  return { score, ranges };
}
