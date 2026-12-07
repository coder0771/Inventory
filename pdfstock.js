/* 📄 Stock from a PDF without AI: reads the text inside a PDF (a bill, challan, price list or stock list
   exported from billing software) and turns the table rows into products for the review screen.
   Scanned PDFs (pictures with no text) need the AI reader instead. */

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/";
let loadingLib = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (loadingLib) return loadingLib;
  loadingLib = new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = PDFJS + "pdf.min.js";
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; res(window.pdfjsLib); };
    s.onerror = () => { loadingLib = null; rej(new Error("The PDF reader could not be downloaded. Check the internet connection and try again.")); };
    document.head.appendChild(s);
  });
  return loadingLib;
}

/* <pdfpure> pure helpers (also used by the tests) */
const SKIP = /\b(sub\s*-?total|grand\s*total|total|cgst|sgst|igst|gst\s*no|gstin|tax|round(ed)?\s*off|discount|freight|transport|packing|invoice|bill\s*no|challan\s*no|date|phone|mobile|ph\.|e-?mail|address|bank|a\/c|ifsc|page\s*\d|amount\s*in\s*words|rupees|signature|authori[sz]ed|terms|thank)/i;
const HEAD = {
  name: /^(item|items|product|products|description|particulars?|name|goods|item\s*name|product\s*name|description\s*of\s*goods)$/i,
  qty: /^(qty|qnty|quantity|pcs|nos|boxes|box|units|stock|opening|in\s*stock|quantity\s*\(.*\))$/i,
  price: /^(rate|price|mrp|unit\s*price|rate\s*\(.*\)|price\s*\(.*\)|mrp\s*\(.*\)|selling\s*price)$/i,
  size: /^(size|dimension|dimensions)$/i,
  unit: /^(unit|uom|per|units\s*of\s*measure)$/i,
  category: /^(category|group|type|brand)$/i,
  skip: /^(s\.?\s*no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?|#|no\.?|hsn|hsn\/sac|sac|amount|total|value|tax|gst%?|disc%?|discount)$/i
};
const SIZE_RE = /(\d+(?:\.\d+)?\s*[x×*X]\s*\d+(?:\.\d+)?(?:\s*[x×*X]\s*\d+(?:\.\d+)?)?(?:\s*(?:mm|cm|in|inch|ft))?|\d+(?:\.\d+)?\s*(?:mm|inch|in|ft|ltr|l|kg|g|ml|w|watt|v|hp|amp)\b|\d+\s*")/i;
export const num = (s) => { const v = parseFloat(String(s || "").replace(/[₹,\s]|rs\.?/gi, "")); return isFinite(v) ? v : NaN; };
const isNum = (s) => /^[₹rRsS.\s]*-?[\d,]+(\.\d+)?\s*(\/-)?$/.test(String(s).trim());
const hasLetters = (s) => /[A-Za-zऀ-ॿ]{2,}/.test(s);

// text pieces of the PDF -> lines -> cells (pieces that are close together join into one cell)
export function toLines(items) {
  const rows = [];
  items.filter((i) => i.str && i.str.trim()).forEach((i) => {
    const y = i.y, row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2.5, i.h * 0.45) && r.page === i.page);
    if (row) row.items.push(i); else rows.push({ y, page: i.page, items: [i] });
  });
  rows.sort((a, b) => a.page - b.page || b.y - a.y);
  return rows.map((r) => {
    const its = r.items.sort((a, b) => a.x - b.x), cells = [];
    its.forEach((i) => {
      const last = cells[cells.length - 1], gap = last ? i.x - last.x2 : 99;
      if (last && gap < Math.max(3, i.h * 0.6)) { last.text += (gap > i.h * 0.15 ? " " : "") + i.str; last.x2 = i.x + i.w; }
      else cells.push({ text: i.str, x: i.x, x2: i.x + i.w });
    });
    cells.forEach((c) => { c.text = c.text.replace(/\s+/g, " ").trim(); c.mid = (c.x + c.x2) / 2; });
    // the separate words too: a header like "Sr No  Description" can sit very close together
    const raw = its.map((i) => ({ text: i.str.replace(/\s+/g, " ").trim(), x: i.x, x2: i.x + i.w })).filter((i) => i.text);
    return { page: r.page, y: r.y, cells: cells.filter((c) => c.text), raw };
  });
}
const FIELDS = ["name", "qty", "price", "size", "unit", "category", "skip"];
const fieldOf = (t) => { t = t.replace(/[:.]+$/, "").trim(); return FIELDS.find((k) => HEAD[k].test(t)); };
function headerOf(line) {
  // join up to 4 neighbouring words when together they make a heading ("Description of Goods")
  const w = line.raw && line.raw.length ? line.raw : line.cells, cols = [];
  for (let i = 0; i < w.length;) {
    let hit = null;
    for (let n = Math.min(4, w.length - i); n >= 1; n--) {
      const t = w.slice(i, i + n).map((x) => x.text).join(" "), f = fieldOf(t);
      if (f) { hit = { field: f, x: w[i].x, x2: w[i + n - 1].x2, n }; break; }
    }
    if (hit) { hit.mid = (hit.x + hit.x2) / 2; cols.push(hit); i += hit.n; }
    else { if (/\d/.test(w[i].text) && !/%|\(/.test(w[i].text)) return null; i++; }
  }
  const named = cols.some((c) => c.field === "name"), counted = cols.some((c) => c.field === "qty" || c.field === "price");
  return named && counted ? cols : null;
}
function cleanRow(o) {
  let name = (o.name || "").replace(/^\d+[.)]?\s+/, "").replace(/\s+/g, " ").trim();
  let size = (o.size || "").trim();
  if (!size) { const m = name.match(SIZE_RE); if (m) { size = m[1].trim(); name = (name.slice(0, m.index) + name.slice(m.index + m[0].length)).replace(/\s+/g, " ").replace(/[-,(]\s*$/, "").trim(); } }
  const qty = Math.max(0, Math.round((num(o.qty) || 0) * 1000) / 1000), price = Math.max(0, num(o.price) || 0);
  return { name, size, unit: (o.unit || "").trim(), category: (o.category || "").trim(), qty, price, stockName: "" };
}
// lines -> product rows. Uses the table header when there is one, else a simple guess per line.
export function parseLines(lines) {
  const out = [];
  let cols = null;
  for (const line of lines) {
    const h = headerOf(line);
    if (h) { cols = h; continue; }
    const joined = line.cells.map((c) => c.text).join(" ");
    if (!hasLetters(joined) || SKIP.test(joined)) continue;
    if (cols) {
      const o = {};
      line.cells.forEach((c) => {
        // the column this cell sits under (overlap first, then the nearest middle)
        let best = cols.find((k) => c.mid >= k.x - 4 && c.mid <= k.x2 + 4) || cols.reduce((a, k) => (Math.abs(k.mid - c.mid) < Math.abs(a.mid - c.mid) ? k : a), cols[0]);
        if (best.field === "skip") return;
        if ((best.field === "qty" || best.field === "price") && !isNum(c.text)) {
          if (hasLetters(c.text) && !o.unit && /^[\d.,]+\s*[A-Za-z]+$/.test(c.text)) { o.unit = c.text.replace(/^[\d.,\s]+/, ""); o[best.field] = c.text.replace(/[A-Za-z\s]+$/, ""); }
          else if (hasLetters(c.text)) o.name = ((o.name || "") + " " + c.text).trim();
          return;
        }
        const had = o[best.field];
        o[best.field] = !had ? c.text : had.toLowerCase() === c.text.toLowerCase() ? had : had + " " + c.text;
      });
      if (o.name && hasLetters(o.name) && ((num(o.qty) || 0) > 0 || (num(o.price) || 0) > 0)) out.push(cleanRow(o));
      continue;
    }
    // no header: text cells make the name, the first number is the quantity and the next one the rate
    const text = [], nums = [];
    line.cells.forEach((c, i) => {
      if (!isNum(c.text)) return text.push(c.text);
      if (i === 0 && /^\d{1,3}[.)]?$/.test(c.text.trim()) && line.cells.filter((x) => isNum(x.text)).length >= 3) return; // serial number
      nums.push(num(c.text));
    });
    const name = text.join(" ");
    if (!hasLetters(name) || !nums.length) continue;
    const qty = nums.find((v) => Number.isInteger(v) && v > 0 && v < 100000);
    const price = nums.find((v, i) => v > 0 && i > nums.indexOf(qty));
    if (qty === undefined) continue;
    out.push(cleanRow({ name, qty, price }));
  }
  // the same product listed twice (e.g. on two pages): add the quantities
  const merged = [];
  out.forEach((r) => {
    const same = merged.find((m) => m.name.toLowerCase() === r.name.toLowerCase() && m.size === r.size && m.price === r.price);
    if (same) same.qty += r.qty; else merged.push(r);
  });
  return merged;
}
/* </pdfpure> */

// a PDF file -> { items, pages, scanned }
export async function pdfItems(file, maxPages = 30) {
  const lib = await loadPdfJs();
  const buf = await file.arrayBuffer();
  let doc;
  try { doc = await lib.getDocument({ data: buf }).promise; }
  catch (e) { throw new Error(/password/i.test(e.message || "") ? "This PDF is locked with a password. Remove the password and try again." : "This file could not be opened as a PDF."); }
  const items = [];
  let chars = 0;
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const page = await doc.getPage(p), tc = await page.getTextContent();
    tc.items.forEach((i) => {
      if (!i.str) return;
      chars += i.str.trim().length;
      items.push({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || i.str.length * Math.abs(i.transform[0]) * 0.5, h: Math.abs(i.transform[3]) || 10, page: p });
    });
  }
  const pages = doc.numPages;
  try { doc.destroy(); } catch (e) {}
  return { items: chars < 20 ? [] : parseLines(toLines(items)), pages, scanned: chars < 20 };
}
