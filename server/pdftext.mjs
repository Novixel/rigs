// Just enough of a PDF reader to get the text of a simple, text-based PDF (like Alberta's Road Ban
// List) out as positioned runs, page by page, with Node's own zlib: no PDF library. It handles
// FlateDecode streams, object streams, the page tree, and the text operators (Tm, Td, TD, T*, Tj,
// TJ, ', "). Fonts are read as single-byte text (WinAnsi), which is what such lists use. It doesn't
// try to be a full PDF reader: a document it can't read gives no pages, and the caller says so.
import { inflateSync } from 'node:zlib';

const latin1 = (buf) => Buffer.from(buf).toString('latin1');

/** Every object in the file, as raw text (and, for streams, the inflated bytes). */
function objects(pdf) {
  const s = latin1(pdf), out = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start);
    if (end < 0) break;
    let body = s.slice(start, end), stream = null;
    const si = body.search(/\bstream\r?\n/);
    if (si >= 0) {
      const dataStart = start + si + body.slice(si).match(/^stream\r?\n/)[0].length;
      const dataEnd = s.lastIndexOf('endstream', end);
      const raw = pdf.subarray(dataStart, dataEnd);
      const dict = body.slice(0, si);
      try { stream = /FlateDecode/.test(dict) ? inflateSync(raw) : raw; } catch { try { stream = inflateSync(raw.subarray(0, raw.length - 2)); } catch { stream = null; } }
      body = dict;
    }
    out.set(+m[1], { dict: body, stream });
    re.lastIndex = end;
  }
  // objects kept inside object streams
  for (const [, o] of [...out]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const n = +(o.dict.match(/\/N\s+(\d+)/)?.[1] || 0), first = +(o.dict.match(/\/First\s+(\d+)/)?.[1] || 0);
    const t = latin1(o.stream), head = t.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[i * 2], off = head[i * 2 + 1], next = i + 1 < n ? head[i * 2 + 3] : t.length - first;
      if (!out.has(num)) out.set(num, { dict: t.slice(first + off, first + next), stream: null });
    }
  }
  return out;
}

const refs = (txt) => [...String(txt).matchAll(/(\d+)\s+0\s+R/g)].map((m) => +m[1]);

/** The page objects in reading order, from the page tree. */
function pageList(objs) {
  const root = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  const pagesRef = root?.dict.match(/\/Pages\s+(\d+)\s+0\s+R/)?.[1];
  const out = [], seen = new Set();
  const walk = (num) => {
    if (seen.has(num)) return;
    seen.add(num);
    const o = objs.get(num);
    if (!o) return;
    if (/\/Type\s*\/Pages\b/.test(o.dict)) {
      const kids = o.dict.match(/\/Kids\s*\[([^\]]*)\]/)?.[1];
      for (const k of refs(kids || '')) walk(k);
    } else if (/\/Type\s*\/Page\b/.test(o.dict)) out.push(o);
  };
  if (pagesRef) walk(+pagesRef);
  return out;
}

/** A PDF literal string's bytes as text. */
function literal(s, i) {
  let depth = 1, out = '';
  for (i++; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const n = s[++i];
      if (n === 'n') out += '\n'; else if (n === 'r') out += '\r'; else if (n === 't') out += '\t';
      else if (n === 'b' || n === 'f') { /* skip */ } else if (/[0-7]/.test(n)) {
        let o = n;
        while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i];
        out += String.fromCharCode(parseInt(o, 8));
      } else if (n === '\r' || n === '\n') { if (n === '\r' && s[i + 1] === '\n') i++; } else out += n;
    } else if (c === '(') { depth++; out += c; } else if (c === ')') { if (--depth === 0) return [out, i + 1]; out += c; } else out += c;
  }
  return [out, i];
}

/** The text runs of one content stream: [{ x, y, size, text }]. */
export function textRuns(content) {
  const s = latin1(content), runs = [], stack = [];
  let ctm = [1, 0, 0, 1, 0, 0], tm = [1, 0, 0, 1, 0, 0], lm = [1, 0, 0, 1, 0, 0], size = 10, leading = 0;
  const ops = [];   // operands since the last operator
  const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
  const at = () => { const m = mul(tm, ctm); return { x: m[4], y: m[5] }; };
  const show = (text) => { if (text) { const p = at(); runs.push({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, size, text }); } };
  const moveLine = (tx, ty) => { lm = mul([1, 0, 0, 1, tx, ty], lm); tm = lm.slice(); };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '(') { const [t, j] = literal(s, i); ops.push({ str: t }); i = j; continue; }
    if (c === '<' && s[i + 1] === '<') { i += 2; let d = 1; while (i < s.length && d) { if (s.startsWith('<<', i)) { d++; i += 2; } else if (s.startsWith('>>', i)) { d--; i += 2; } else i++; } ops.push({}); continue; }
    if (c === '<') { const j = s.indexOf('>', i); const hex = s.slice(i + 1, j).replace(/\s/g, ''); ops.push({ str: Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex').toString('latin1') }); i = j + 1; continue; }
    if (c === '[') {
      const arr = []; i++;
      while (i < s.length && s[i] !== ']') {
        if (/\s/.test(s[i])) { i++; continue; }
        if (s[i] === '(') { const [t, j] = literal(s, i); arr.push(t); i = j; continue; }
        if (s[i] === '<') { const j = s.indexOf('>', i); const hex = s.slice(i + 1, j).replace(/\s/g, ''); arr.push(Buffer.from(hex, 'hex').toString('latin1')); i = j + 1; continue; }
        const m = /^[-+]?[\d.]+/.exec(s.slice(i, i + 20));
        if (m) { arr.push(+m[0]); i += m[0].length; continue; }
        i++;
      }
      ops.push({ arr }); i++; continue;
    }
    if (c === '/') { const m = /^\/[^\s/<>[\]()]+/.exec(s.slice(i, i + 128)); ops.push({ name: m[0] }); i += m[0].length; continue; }
    const num = /^[-+]?(?:\d+\.?\d*|\.\d+)/.exec(s.slice(i, i + 32));
    if (num) { ops.push({ n: +num[0] }); i += num[0].length; continue; }
    const op = /^[A-Za-z'"*]+/.exec(s.slice(i, i + 8));
    if (!op) { i++; continue; }
    i += op[0].length;
    const o = op[0], n = ops.map((x) => x.n);
    if (o === 'BI') { const e = s.indexOf('EI', i); i = e < 0 ? s.length : e + 2; }
    else if (o === 'q') stack.push(ctm.slice());
    else if (o === 'Q') ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (o === 'cm' && n.length >= 6) ctm = mul(n.slice(-6), ctm);
    else if (o === 'BT') { tm = [1, 0, 0, 1, 0, 0]; lm = tm.slice(); }
    else if (o === 'Tf' && n.length) size = n[n.length - 1] || size;
    else if (o === 'TL' && n.length) leading = n[n.length - 1];
    else if (o === 'Tm' && n.length >= 6) { tm = n.slice(-6); lm = tm.slice(); }
    else if (o === 'Td' && n.length >= 2) moveLine(n[n.length - 2], n[n.length - 1]);
    else if (o === 'TD' && n.length >= 2) { leading = -n[n.length - 1]; moveLine(n[n.length - 2], n[n.length - 1]); }
    else if (o === 'T*') moveLine(0, -leading);
    else if (o === 'Tj') show(ops.at(-1)?.str);
    else if (o === "'" || o === '"') { moveLine(0, -leading); show(ops.at(-1)?.str); }
    else if (o === 'TJ') {
      const arr = ops.at(-1)?.arr || [];
      // a big gap inside one TJ is a space between words
      show(arr.map((x) => (typeof x === 'number' ? (x < -200 ? ' ' : '') : x)).join(''));
    }
    ops.length = 0;
  }
  return runs;
}

/**
 * The text of a PDF as lines, page by page: [{ page, y, cells: [{ x, text }] }], top of page 1 first.
 * Runs on the same line (within 2 pt) are one line, left to right.
 */
export function pdfLines(pdf) {
  const objs = objects(pdf), out = [];
  pageList(objs).forEach((page, p) => {
    const c = page.dict.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/)?.[1] || '';
    const runs = refs(c).flatMap((num) => { const o = objs.get(num); return o?.stream ? textRuns(o.stream) : []; });
    runs.sort((a, b) => b.y - a.y || a.x - b.x);
    for (const r of runs) {
      if (!r.text.trim()) continue;
      const line = out.find((l) => l.page === p + 1 && Math.abs(l.y - r.y) <= 2);
      if (line) line.cells.push({ x: r.x, text: r.text }); else out.push({ page: p + 1, y: r.y, cells: [{ x: r.x, text: r.text }] });
    }
  });
  for (const l of out) {
    l.cells.sort((a, b) => a.x - b.x);
    // runs that touch (a word split for kerning) join into one cell
    const merged = [];
    for (const cell of l.cells) {
      const last = merged.at(-1);
      if (last && cell.x - last.end < 3) { last.text += cell.text; last.end = cell.x + cell.text.length * 4.5; } else merged.push({ ...cell, end: cell.x + cell.text.length * 4.5 });
    }
    l.cells = merged.map(({ x, text }) => ({ x, text: text.replace(/\s+/g, ' ').trim() })).filter((x) => x.text);
  }
  return out.sort((a, b) => a.page - b.page || b.y - a.y);
}
