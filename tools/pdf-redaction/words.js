const MASK = "[redacted]";
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const COMMON = new Set("the and for are was were with that this from have has had not you your our his her its will can but all any per who one two new out off use via yes".split(" "));
const LETTER = /[\p{L}\p{N}\p{M}]/u;

const folded = (text) => text.normalize("NFKC").toLowerCase().replace(/[\s\u200b-\u200f\u00ad]+/g, " ");

export function searchWords(phrases) {
  const words = new Set();
  const both = phrases.flatMap((p) => (RIGHT_TO_LEFT.test(p) ? [p, [...p].reverse().join("")] : [p]));
  for (const phrase of both) {
    if ([...phrase].length >= 3 && !COMMON.has(phrase.toLowerCase())) words.add(phrase);
    for (const word of phrase.split(/[\s,;:()[\]{}"']+/)) {
      const bare = word.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, "");
      if (!/^\p{Ll}+$/u.test(bare) && [...bare].length >= 4) words.add(bare);
    }
  }
  return [...words];
}

export function wordFinder(words) {
  const written = new Map(words.map((w) => [folded(w).trim(), w]).filter(([w]) => w));
  const list = [...written.keys()].sort((a, b) => b.length - a.length);
  const at = (text, word, from) => {
    for (let i = text.indexOf(word, from); i >= 0; i = text.indexOf(word, i + 1)) {
      const joined = (outer, inner) => LETTER.test(outer || " ") && LETTER.test(inner);
      if (!joined(text[i - 1], word[0]) && !joined(text[i + word.length], word.at(-1))) return i;
    }
    return -1;
  };
  const find = (text) => {
    const plain = folded(text);
    const tight = plain.replace(/ /g, "");
    const seen = list.filter((w) => {
      const bare = w.replace(/ /g, "");
      return at(plain, w, 0) >= 0 || ([...bare].length >= 6 && tight.includes(bare));
    });
    return seen.map((w) => written.get(w));
  };
  return {
    has: (text) => find(text).length > 0,
    find,
    mask(text) {
      let out = text.normalize("NFKC").replace(/[\s\u200b-\u200f\u00ad]+/g, " ");
      if (out.toLowerCase().length !== out.length) return MASK;
      for (const w of list) {
        for (let i = at(out.toLowerCase(), w, 0); i >= 0; i = at(out.toLowerCase(), w, i + MASK.length)) out = out.slice(0, i) + MASK + out.slice(i + w.length);
      }
      return out;
    },
  };
}
