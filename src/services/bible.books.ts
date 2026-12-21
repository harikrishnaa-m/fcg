/* the 66 books: OSIS id, English name, extra abbreviations */
const RAW: [string, string, ...string[]][] = [
  ["Gen", "Genesis", "gn", "ge"],
  ["Exod", "Exodus", "ex", "exo"],
  ["Lev", "Leviticus", "lv", "le"],
  ["Num", "Numbers", "nu", "nm", "nb"],
  ["Deut", "Deuteronomy", "dt", "de"],
  ["Josh", "Joshua", "jos", "jsh"],
  ["Judg", "Judges", "jdg", "jg"],
  ["Ruth", "Ruth", "ru"],
  ["1Sam", "1 Samuel", "1sa", "1sm"],
  ["2Sam", "2 Samuel", "2sa", "2sm"],
  ["1Kgs", "1 Kings", "1ki", "1kg"],
  ["2Kgs", "2 Kings", "2ki", "2kg"],
  ["1Chr", "1 Chronicles", "1ch"],
  ["2Chr", "2 Chronicles", "2ch"],
  ["Ezra", "Ezra", "ezr"],
  ["Neh", "Nehemiah", "ne"],
  ["Esth", "Esther", "est", "es"],
  ["Job", "Job", "jb"],
  ["Ps", "Psalms", "psalm", "psa", "pss", "psm"],
  ["Prov", "Proverbs", "pr", "prv"],
  ["Eccl", "Ecclesiastes", "ecc", "ec", "qoh"],
  ["Song", "Song of Solomon", "song of songs", "sos", "sg", "canticles"],
  ["Isa", "Isaiah", "is"],
  ["Jer", "Jeremiah", "jr"],
  ["Lam", "Lamentations", "la"],
  ["Ezek", "Ezekiel", "eze", "ezk"],
  ["Dan", "Daniel", "dn", "da"],
  ["Hos", "Hosea", "ho"],
  ["Joel", "Joel", "jl"],
  ["Amos", "Amos", "am"],
  ["Obad", "Obadiah", "ob"],
  ["Jonah", "Jonah", "jon", "jnh"],
  ["Mic", "Micah", "mc"],
  ["Nah", "Nahum", "na"],
  ["Hab", "Habakkuk", "hb"],
  ["Zeph", "Zephaniah", "zep", "zp"],
  ["Hag", "Haggai", "hg"],
  ["Zech", "Zechariah", "zec", "zc"],
  ["Mal", "Malachi", "ml"],
  ["Matt", "Matthew", "mt"],
  ["Mark", "Mark", "mk", "mr", "mrk"],
  ["Luke", "Luke", "lk", "luk"],
  ["John", "John", "jn", "jhn"],
  ["Acts", "Acts", "ac"],
  ["Rom", "Romans", "ro", "rm"],
  ["1Cor", "1 Corinthians", "1co"],
  ["2Cor", "2 Corinthians", "2co"],
  ["Gal", "Galatians", "ga"],
  ["Eph", "Ephesians", "ephes"],
  ["Phil", "Philippians", "php", "pp"],
  ["Col", "Colossians"],
  ["1Thess", "1 Thessalonians", "1th"],
  ["2Thess", "2 Thessalonians", "2th"],
  ["1Tim", "1 Timothy", "1ti"],
  ["2Tim", "2 Timothy", "2ti"],
  ["Titus", "Titus", "tit"],
  ["Phlm", "Philemon", "phm", "philem"],
  ["Heb", "Hebrews"],
  ["Jas", "James", "jm"],
  ["1Pet", "1 Peter", "1pe", "1pt"],
  ["2Pet", "2 Peter", "2pe", "2pt"],
  ["1John", "1 John", "1jn", "1jo"],
  ["2John", "2 John", "2jn", "2jo"],
  ["3John", "3 John", "3jn", "3jo"],
  ["Jude", "Jude", "jd"],
  ["Rev", "Revelation", "revelations", "re", "rv"],
];

export function normBook(s: string): string {
  let t = s.toLowerCase().trim();
  t = t
    .replace(/^(first|1st)\s+/, "1 ")
    .replace(/^(second|2nd)\s+/, "2 ")
    .replace(/^(third|3rd)\s+/, "3 ");
  t = t
    .replace(/^iii\s+/, "3 ")
    .replace(/^ii\s+/, "2 ")
    .replace(/^i\s+(?=\p{L})/u, "1 ");
  return t.replace(/[.\s]/g, "");
}

export const BOOK_NAME = new Map<string, string>(
  RAW.map(([osis, name]) => [osis, name])
);

const ALIASES = new Map<string, string>();
for (const [osis, name, ...extra] of RAW)
  for (const a of [osis, name, ...extra]) {
    const k = normBook(a);
    if (!ALIASES.has(k)) ALIASES.set(k, osis);
  }

/* book name or abbreviation -> OSIS id; `extra` holds a version's own book names */
export function lookupBook(
  input: string,
  extra?: Map<string, string>
): string | null {
  const k = normBook(input);
  return extra?.get(k) ?? ALIASES.get(k) ?? null;
}
