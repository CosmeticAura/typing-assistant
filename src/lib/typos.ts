/**
 * Realistic typos: a typo is a key that physically touches the intended one on a
 * US QWERTY keyboard. Offsets are the real row stagger (in key widths), and
 * , . / sit on the bottom row after M, where they are on a real keyboard.
 */
const ROWS = [
  { keys: "qwertyuiop", offset: 0 },
  { keys: "asdfghjkl", offset: 0.25 },
  { keys: "zxcvbnm,./", offset: 0.75 }
];

const LETTER = /[a-z]/;

function buildNeighborMap(): Map<string, string[]> {
  const positions = new Map<string, { row: number; column: number }>();
  ROWS.forEach((row, rowIndex) => {
    [...row.keys].forEach((key, columnIndex) => {
      positions.set(key, { row: rowIndex, column: row.offset + columnIndex });
    });
  });

  const map = new Map<string, string[]>();
  positions.forEach((position, key) => {
    const neighbors: string[] = [];
    positions.forEach((other, otherKey) => {
      if (key === otherKey) return;
      // A letter only slips onto another letter: "teh" reads as a typo, "t,e" reads as a glitch.
      if (LETTER.test(key) && !LETTER.test(otherKey)) return;
      // Touching keys only: same row next door, or the row above/below within about one key.
      if (Math.abs(position.row - other.row) <= 1 && Math.abs(position.column - other.column) <= 1) {
        neighbors.push(otherKey);
      }
    });
    map.set(key, neighbors);
  });
  return map;
}

export const NEIGHBORS = buildNeighborMap();

/** A wrong key next to `char`, keeping its case, or null for keys with no typo (digits, symbols, spaces). */
export function getNearbyTypo(char: string, random = Math.random): string | null {
  const lowercase = char.toLowerCase();
  const neighbors = NEIGHBORS.get(lowercase);
  if (!neighbors?.length) return null;
  const typo = neighbors[Math.floor(random() * neighbors.length)];
  return char === lowercase ? typo : typo.toUpperCase();
}
