// LaTeX tables as rows and columns (ARCHITECTURE.md §6.3): reads a tabular's cells with their place
// in the text, and answers the changes that type into a cell or add, align and remove rows and
// columns. Works on text alone; latex-visual.js draws it.
import { closing } from "./latex-parse.js";

const RULE = /^\s*(\\(?:hline|toprule|midrule|bottomrule|cmidrule|cline|specialrule|addlinespace|endhead|endfirsthead|endfoot|endlastfoot)\b\*?(?:\([^)]*\))?(?:\[[^\]]*\])?(?:\{[^{}]*\})*)/;

// The columns of a specification such as "l|cp{3cm}": { align, from, to } in the text; from *at*.
export function parseSpec(spec, at = 0) {
  const cols = [];
  for (let i = 0; i < spec.length; i++) {
    const c = spec[i];
    if ("lcrXLCRS".includes(c)) cols.push({ align: { l: "left", c: "center", r: "right", C: "center", R: "right", S: "right" }[c] ?? "left", simple: "lcr".includes(c), from: at + i, to: at + i + 1 });
    else if ("pmb".includes(c) && spec[i + 1] === "{") {
      const end = closing(spec, i + 1);
      if (end < 0) break;
      cols.push({ align: "left", simple: false, from: at + i, to: at + end + 1 });
      i = end;
    } else if ("@!><".includes(c) && spec[i + 1] === "{") {
      const end = closing(spec, i + 1);
      if (end < 0) break;
      i = end;
    } else if (c === "*" && spec[i + 1] === "{") { // *{3}{c}
      const end = closing(spec, i + 1);
      const end2 = end > 0 && spec[end + 1] === "{" ? closing(spec, end + 1) : -1;
      if (end2 < 0) break;
      const n = Math.min(50, Number.parseInt(spec.slice(i + 2, end), 10) || 1);
      const inner = parseSpec(spec.slice(end + 2, end2)).map((x) => ({ ...x, simple: false, from: at + i, to: at + end2 + 1, repeated: true }));
      for (let k = 0; k < n; k++) cols.push(...inner);
      i = end2;
    }
  }
  return cols;
}

// The table of environment *env* (from latex-parse.js) in *text*, or null when it holds more than
// cells and lines (a nested table, say) and is better edited as code.
export function parseTable(text, env) {
  const specArg = [...env.args].reverse().find((a) => !a.optional);
  if (!specArg) return null;
  const cols = parseSpec(text.slice(specArg.from, specArg.to), specArg.from);
  if (!cols.length) return null;
  const rows = [];
  let row = null, cellFrom = 0, tail = "";
  const end = env.bodyTo;
  let i = env.bodyFrom;
  const rules = () => {
    const found = [];
    for (;;) {
      const m = RULE.exec(text.slice(i, Math.min(end, i + 200)));
      if (!m) return found;
      found.push(m[1].replace(/^\\(\w+)[\s\S]*$/, "$1"));
      i += m[0].length;
    }
  };
  const cell = (to) => {
    const raw = text.slice(cellFrom, to);
    const lead = raw.length - raw.trimStart().length;
    const tex = raw.trim();
    const c = tex ? { from: cellFrom + lead, to: cellFrom + lead + tex.length, tex, span: 1 } : { from: cellFrom + Math.min(1, raw.length), to: cellFrom + Math.min(1, raw.length), tex: "", span: 1 };
    c.start = cellFrom;
    c.end = to;
    const multi = /^\\multicolumn\s*\{(\d+)\}\s*\{([^{}]*)\}\s*\{/.exec(tex);
    if (multi) {
      const open = c.from + multi[0].length - 1;
      const close = closing(text, open);
      if (close === c.to - 1) Object.assign(c, { span: Number(multi[1]), align: /[cr]/.exec(multi[2])?.[0] === "r" ? "right" : /c/.test(multi[2]) ? "center" : "left", from: open + 1, to: close, tex: text.slice(open + 1, close) });
    }
    row.cells.push(c);
  };
  const begin = () => {
    const above = rules();
    row = { from: i, cells: [], above };
    cellFrom = i;
  };
  begin();
  while (i < end) {
    const c = text[i];
    if (c === "%") { return null; }
    if (c === "{") {
      const j = closing(text, i, { long: true });
      if (j < 0 || j > end) return null;
      i = j + 1;
      continue;
    }
    if (c === "&") { cell(i); i++; cellFrom = i; continue; }
    if (c === "\\") {
      if (text[i + 1] === "\\" || text.startsWith("\\tabularnewline", i)) {
        cell(i);
        row.to = i;
        i += text[i + 1] === "\\" ? 2 : 15;
        const extra = /^\*?(\[[^\]]*\])?/.exec(text.slice(i, i + 40));
        i += extra[0].length;
        row.end = i;
        rows.push(row);
        begin();
        continue;
      }
      if (text.startsWith("\\begin", i)) return null;
      i += 2;
      continue;
    }
    i++;
  }
  // A last row without \\, or only the lines below the table.
  const rest = text.slice(cellFrom, end);
  if (rest.trim() || row.cells.length) {
    cell(end);
    row.to = row.cells[row.cells.length - 1].to;
    row.end = row.to;
    row.open = true;
    rows.push(row);
    tail = "";
  } else tail = row.above.join(" ");
  if (!rows.length) return null;
  return { cols, rows, below: tail ? tail.split(" ") : [], spec: { from: specArg.from, to: specArg.to }, end };
}

// Typed text as LaTeX, and back. What is LaTeX already ($…$, \commands) stays.
export function encodeText(s) {
  let out = "", math = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { out += c + (s[i + 1] ?? ""); i++; continue; }
    if (c === "$") math = !math && s.indexOf("$", i + 1) >= 0;
    if (!math && "%&#_".includes(c)) out += "\\";
    else if (!math && c === "$" && s.indexOf("$", i + 1) < 0 && !/\$/.test(s.slice(0, i))) out += "\\";
    out += c;
  }
  // An unpaired brace would take the rest of the document with it.
  let depth = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === "\\") { i++; continue; }
    if (out[i] === "{") depth++;
    if (out[i] === "}" && --depth < 0) break;
  }
  if (depth !== 0) out = out.replace(/(?<!\\)[{}]/g, "\\$&");
  return out.replace(/\s*\n\s*/g, " ");
}
export function decodeText(s) {
  return s.replace(/\\([%&#_])/g, (m, c, at) => ((s.slice(0, at).match(/(?<!\\)\$/g) ?? []).length % 2 ? m : c));
}

const blankRow = (cols) => ` ${Array.from({ length: cols }, () => "").join(" & ")} \\\\`;
const lineIndent = (text, at) => /[^\n]*$/.exec(text.slice(0, at))[0].match(/^[ \t]*/)[0];

export function addRow(text, table, r) {
  const row = table.rows[r];
  const indent = lineIndent(text, row.from + (/^\s*/.exec(text.slice(row.from))[0].length)) || "  ";
  const line = `\n${indent}${blankRow(table.cols.length).trimStart()}`;
  return [{ from: row.end, insert: `${row.open ? " \\\\" : ""}${line}` }];
}
export function deleteRow(text, table, r) {
  if (table.rows.length < 2) return null;
  const row = table.rows[r];
  const lead = /^\s*/.exec(text.slice(row.from))[0];
  let from = row.from + lead.length;
  // The row's own line goes with it.
  const start = text.lastIndexOf("\n", from - 1);
  if (start >= 0 && !text.slice(start, from).trim()) from = start;
  return [{ from, to: row.end }];
}
export function addColumn(text, table, c) {
  const changes = [];
  const col = table.cols[c];
  changes.push({ from: col.to, insert: "l" });
  for (const row of table.rows) {
    let at = 0;
    for (const cell of row.cells) {
      at += cell.span;
      if (at <= c) continue;
      if (at === c + 1 || cell === row.cells[row.cells.length - 1]) changes.push({ from: cell.end, insert: cell.end > cell.start && /\s$/.test(text.slice(cell.start, cell.end)) ? "& " : " & " });
      break;
    }
  }
  return changes;
}
export function deleteColumn(text, table, c) {
  if (table.cols.length < 2 || table.cols.some((x) => x.repeated) || table.rows.some((r) => r.cells.some((x) => x.span > 1))) return null;
  const col = table.cols[c];
  const changes = [{ from: col.from, to: col.to }];
  for (const row of table.rows) {
    const cell = row.cells[c];
    if (!cell) continue;
    if (c > 0) changes.push({ from: row.cells[c - 1].end, to: cell.end });
    else if (row.cells[1]) {
      const lead = /^\s*/.exec(text.slice(cell.start))[0].length;
      changes.push({ from: Math.min(cell.start + lead, cell.end), to: row.cells[1].tex ? row.cells[1].start + /^\s*/.exec(text.slice(row.cells[1].start))[0].length : row.cells[1].start });
    }
  }
  return changes;
}
export function alignColumn(table, c) {
  const col = table.cols[c];
  if (!col.simple) return null;
  return [{ from: col.from, to: col.to, insert: { left: "c", center: "r", right: "l" }[col.align] }];
}

// The change that types *value* into a cell, spaces around it kept as the code has them.
export function cellChange(text, cell, value) {
  if (cell.tex && value) return { from: cell.from, to: cell.to, insert: value };
  if (cell.span > 1) return { from: cell.from, to: cell.to, insert: value };
  const lead = /^\s*\n[ \t]*/.exec(text.slice(cell.start, cell.end))?.[0].length ?? 0;
  return { from: cell.start + lead, to: cell.end, insert: value ? `${lead ? "" : " "}${value} ` : lead ? "" : " " };
}

// A new table: a header, rows, and lines above, below and under the header.
export function tableText(rows, cols, { caption, label, header, booktabs = true }) {
  const [top, mid, bottom] = booktabs ? ["\\toprule", "\\midrule", "\\bottomrule"] : ["\\hline", "\\hline", "\\hline"];
  const line = (cells) => `    ${cells.join(" & ")} \\\\`;
  return ["\\begin{table}[htbp]", "  \\centering", `  \\caption{${caption}}`, `  \\label{${label}}`, `  \\begin{tabular}{${"l".repeat(cols)}}`, `    ${top}`,
    line(Array.from({ length: cols }, (_, i) => header(i))), `    ${mid}`, ...Array.from({ length: Math.max(1, rows - 1) }, () => line(Array.from({ length: cols }, () => ""))),
    `    ${bottom}`, "  \\end{tabular}", "\\end{table}"].join("\n");
}
