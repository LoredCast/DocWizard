// A document's text from what the server keeps, and the edits this browser couldn't send
// (ARCHITECTURE.md §15.1). Pure functions apart from the keys, tested in Node.

// The one replacement that turns *a* into *b*: {from, to, insert}. Surrogate pairs stay whole.
export function replacement(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (start > 0 && /[\uD800-\uDBFF]/.test(a[start - 1])) start--;
  if (endA < a.length && /[\uDC00-\uDFFF]/.test(a[endA])) { endA++; endB++; }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

// Edits made on *base* that never reached the server, moved onto the *current* text. Null when
// both changed the same passage: then nobody but the author can say what is right.
export function carryOver(base, draft, current) {
  if (draft === base || draft === current) return { from: 0, to: 0, insert: "" };
  const mine = replacement(base, draft);
  if (current === base) return mine;
  const theirs = replacement(base, current);
  if (mine.to < theirs.from) return mine;
  if (mine.from > theirs.to) {
    const shift = theirs.insert.length - (theirs.to - theirs.from);
    return { from: mine.from + shift, to: mine.to + shift, insert: mine.insert };
  }
  return null;
}

// "notes.md" -> "notes (unsent edits).md", numbered when that exists already.
export function copyName(path, taken, note) {
  const m = /^(.*?)(\.[^./]*)?$/.exec(path);
  for (let n = 1; ; n++) {
    const name = `${m[1]} (${note}${n > 1 ? ` ${n}` : ""})${m[2] ?? ""}`;
    if (!taken.has(name)) return name;
  }
}

export function kindOf(path) {
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  if (/\.(tex|sty|cls)$/i.test(path)) return "latex";
  return "text";
}

export const isText = (path) => /\.(md|markdown|tex|sty|cls|bib|json|ris|txt|csv|tsv|csl|ya?ml|typ|fountain)$/i.test(path);

// A path as DocWizard stores it, or null for one it doesn't take (§11.3).
export function cleanPath(path) {
  const parts = path.normalize("NFC").trim().split("/").map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.join("/").length > 200) return null;
  // eslint-disable-next-line no-control-regex
  if (parts.some((p) => p === "." || p === ".." || /[\x00-\x1f\\:*?"<>|]/.test(p))) return null;
  return parts.join("/");
}
