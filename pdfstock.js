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
/* 📷 PHOTO lines (free reader). A photo is read line by line, and lines can be messy: two bill rows can come out
   as one line, a shop receipt puts the name on one line and "12 x 850.00  10200.00" on the next, and "1 inch" or
   "20kg" are part of the name, not the quantity. Each line is cut into products wherever a new name starts after
   numbers, and quantity × rate = amount is used to tell the quantity, the rate and the amount apart. */
const UNIT_RE = /^(box|boxes|bx|pcs|pc|pcs\.|pes|pce|nos|no|n0s|nes|bag|bags|pkt|pkts|packet|set|sets|pair|pairs|prs|sqft|sft|sq\.?ft|sqm|rft|mtr|mtrs|meter|ltr|ltrs|roll|rolls|bundle|bdl|dozen|dz|unit|units|ea|each|kgs)$/i;
const UNIT_FIX = { pes: "pcs", pce: "pcs", "pcs.": "pcs", n0s: "nos", nes: "nos", bx: "box" };
const SIZE_UNIT_RE = /^(inch|inches|in|"|mm|cm|ft|feet|kg|g|gm|ltr|l|ml|w|watt|v|hp|amp|a|mtr)$/i;
const TIMES_RE = /^[x×*@]$/i;
const OCR_SKIP = /\b(sub\s*-?total|grand\s*total|total|net\s*amount|cgst|sgst|igst|gst|gstin|tax|round(ed)?\s*off|discount|freight|transport|packing|invoice|estimate\s*no|bill\s*no|bill\s*to|challan|date|dt|phone|ph|mobile|mob|e-?mail|address|bank|a\/c|ifsc|page|amount\s*in\s*words|rupees|signature|authori[sz]ed|signatory|terms|thank|visit)\b/i;
const HEAD_WORD = /^(sr|s\.?no|no\.?|item|items|description|particulars|product|qty|quantity|unit|uom|rate|price|mrp|amount|amt|total|hsn|value)\.?:?$/i;
// "1,450.00" -> 1450, "95,00" -> 95, "O" / "l" misread inside numbers -> 0 / 1
export function ocrNum(t) {
  let s = String(t || "").replace(/^(rs\.?|₹)/i, "").replace(/\/-$/, "").trim();
  if (/^[\dOoIl|,.]+$/.test(s) && /\d/.test(s)) s = s.replace(/[Oo]/g, "0").replace(/[Il|]/g, "1");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return parseFloat(s);
}
const close = (a, b) => b > 0 && Math.abs(a - b) / b < 0.03;
// numbers of one product -> qty, price
function pickQtyRate(nums, unitAfter) {
  // a number written just before the unit ("12 box") is the quantity
  if (unitAfter >= 0) { const q = nums[unitAfter], rest = nums.slice(unitAfter + 1); return { qty: q, price: rest.length >= 2 && close(q * rest[0], rest[1]) ? rest[0] : rest[0] || 0 }; }
  // qty × rate = amount, looking at every three numbers in a row (right side first)
  for (let i = nums.length - 3; i >= 0; i--) { const [q, r, a] = nums.slice(i, i + 3); if (close(q * r, a) && Number.isInteger(q)) return { qty: q, price: r }; }
  for (let i = nums.length - 3; i >= 0; i--) { const [r, q, a] = nums.slice(i, i + 3); if (close(q * r, a) && Number.isInteger(q)) return { qty: q, price: r }; }
  if (nums.length >= 2) {
    const [a, b] = nums;
    if (Number.isInteger(a) && a > 0 && a < 100000) return { qty: a, price: b };
    if (Number.isInteger(b) && b > 0 && b < 100000) return { qty: b, price: a };
  }
  return Number.isInteger(nums[0]) && nums[0] > 0 && nums[0] < 100000 ? { qty: nums[0], price: 0 } : null;
}
// one line of words -> pieces: { name: [words], nums: [numbers], unit, unitAfter }
function ocrPieces(words) {
  const toks = words.map((w) => String(w).trim()).filter(Boolean).map((t) => t.replace(/^[|!\[\]{}]+|[|!\[\]{}]+$/g, "")).filter(Boolean);
  // "1/" + "2" split by the reader -> "1/2"
  for (let i = 0; i < toks.length - 1; i++) if (/^\d+\/$/.test(toks[i]) && /^\d/.test(toks[i + 1])) { toks[i] += toks[i + 1]; toks.splice(i + 1, 1); }
  // sizes belong to the name: "1 inch", "1/2 inch", "800x 1600", "600 x 600"
  const merged = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], n = toks[i + 1], n2 = toks[i + 2];
    if (/^\d+(\.\d+)?$|^\d+\/\d+$/.test(t) && n && SIZE_UNIT_RE.test(n) && !(n === "a" || n === "A")) { merged.push({ t: t + " " + n, size: true }); i++; continue; }
    if (/^\d+[x×]$/i.test(t) && n && /^\d+/.test(n)) { merged.push({ t: t + n, size: true }); i++; continue; }
    if (/^\d+$/.test(t) && n && /^[x×]$/i.test(n) && n2 && /^\d+$/.test(n2) && merged.length && merged[merged.length - 1].text && !(toks[i + 3] && /^\d/.test(toks[i + 3]) && toks[i + 4] === undefined)) {
      // "600 x 600" inside a name (but "12 x 850.00 10200.00" on a receipt is quantity x rate)
      const after = toks.slice(i + 3).filter((x) => !isNaN(ocrNum(x))).length;
      if (after === 0) { merged.push({ t: t + "x" + n2, size: true }); i += 2; continue; }
    }
    const v = ocrNum(t);
    // letters and digits together ("20kg", "600x600", "2mm") are part of the name
    if (isNaN(v) && /\d/.test(t) && /[a-z]/i.test(t)) { merged.push({ t, size: true }); continue; }
    if (!isNaN(v)) { merged.push({ t, num: v }); continue; }
    if (UNIT_RE.test(t)) { merged.push({ t: UNIT_FIX[t.toLowerCase()] || t.toLowerCase(), unit: true }); continue; }
    if (TIMES_RE.test(t)) { merged.push({ t, times: true }); continue; }
    if (/^[\-–—_=.:,;'"`~]+$/.test(t)) continue;
    merged.push({ t, text: true });
  }
  // leading serial number ("1", "2.", "3)") before the name
  if (merged[0] && merged[0].num !== undefined && Number.isInteger(merged[0].num) && merged[0].num < 1000 && /^\d+[.)]?$/.test(merged[0].t) && merged[1] && (merged[1].text || merged[1].size)) merged.shift();
  const out = [];
  let cur = null;
  merged.forEach((m) => {
    if (m.text || m.size) {
      // a name after numbers starts the next product
      if (!cur || cur.nums.length) { cur = { name: [], nums: [], unit: "", unitAfter: -1 }; out.push(cur); }
      cur.name.push(m.t);
    } else {
      if (!cur) { cur = { name: [], nums: [], unit: "", unitAfter: -1 }; out.push(cur); }
      if (m.times) cur.times = true;
      if (m.num !== undefined) cur.nums.push(m.num);
      else if (m.unit && !cur.unit) { cur.unit = m.t; if (cur.nums.length) cur.unitAfter = cur.nums.length - 1; }
    }
  });
  return out;
}
// all lines of a photo -> products [{ name, size, unit, qty, price }]
export function parseOcrLines(lines) {
  const cands = [];
  let pending = null; // a name line waiting for its numbers on the next line (shop receipts)
  lines.forEach((line) => {
    const words = (Array.isArray(line) ? line : String(line).split(/\s+/)).filter(Boolean);
    if (!words.length) return;
    const heads = words.filter((w) => HEAD_WORD.test(w)).length, junk = words.filter((w) => w.length === 1 && !/\d/.test(w)).length;
    if (heads && heads + junk >= words.length) { pending = null; return; } // the table heading
    if (heads >= 2 && heads >= words.length / 2) { pending = null; return; }
    const pieces = ocrPieces(words);
    pieces.forEach((pc, k) => {
      let name = pc.name.join(" ").replace(/\s+/g, " ").trim();
      // the numbers line under a name line: only when it looks like "12 x 850.00" or qty × rate = amount
      if (!name && k === 0 && pending && pc.nums.length && (pc.times || pc.unit || pc.nums.some((q, i) => i + 2 < pc.nums.length && close(q * pc.nums[i + 1], pc.nums[i + 2])))) { name = pending; pending = null; }
      if (!name || !/[a-zऀ-ॿ]{2,}/i.test(name)) return;
      if (OCR_SKIP.test(name)) { pending = null; return; }
      if (!pc.nums.length) { pending = name; return; }
      pending = null;
      const qr = pickQtyRate(pc.nums, pc.unitAfter);
      if (!qr) return;
      cands.push({ name, unit: pc.unit, qty: qr.qty, price: qr.price || 0, n: pc.nums.length + (pc.unit ? 1 : 0) });
    });
  });
  // when the bill has proper rows (two or more numbers, or a unit), a line with a single number is not a product
  const strong = cands.some((c) => c.n >= 2);
  const out = cands.filter((c) => !strong || c.n >= 2).map((c) => {
    let name = c.name, size = "";
    const m = name.match(/(\d+\/\d+\s*(?:inch|inches|in|"|mm|cm))/i) || name.match(SIZE_RE);
    if (m) { size = m[1].trim(); name = (name.slice(0, m.index) + name.slice(m.index + m[0].length)).replace(/\s+/g, " ").replace(/[-,(]\s*$/, "").trim() || name; }
    return { name: name.replace(/^[‘’'"`.,:;\-–]+/, "").trim(), size, unit: c.unit, category: "", qty: Math.round(c.qty * 1000) / 1000, price: Math.max(0, c.price), stockName: "" };
  }).filter((r) => r.name && r.qty > 0);
  const merged = [];
  out.forEach((r) => { const same = merged.find((m) => m.name.toLowerCase() === r.name.toLowerCase() && m.size === r.size && m.price === r.price); if (same) same.qty += r.qty; else merged.push(r); });
  return merged;
}
/* 🖼 CATALOGUE / PROFORMA PDFs: one product per box with its photo beside it (name, size, quantity, finish).
   The text at the same height as a photo belongs to that photo. Inside a box, words that repeat in every box
   (the brand, "PRE", the box type) are not the name; the line that is different in every box is the name. */
const GRADE_RE = /^(pre|premium|std|standard|eco|economy|com|commercial|exp|export|1st|first|2nd|second|3rd|third|a|b)$/i;
const LABEL_RE = /:\s*$|^(no|date|city|party name|remark|approx weight|page|sr\.?\s*no|particulars|description)\b|^item\s*desc/i;
export function parseCards(items, images) {
  const pics = images.filter((im) => im.w >= 30 && im.h >= 20);
  if (pics.length < 2) return null;
  const cards = pics.map((im) => ({ im, items: [] }));
  items.forEach((it) => {
    const t = String(it.str || "").trim();
    if (!t) return;
    const yc = it.y + it.h * 0.35, xc = it.x + (it.w || 0) / 2;
    let best = null, bd = Infinity;
    cards.forEach((c) => {
      const im = c.im;
      if (im.page !== it.page) return;
      const pad = Math.max(8, im.h * 0.3);
      if (yc < im.y - pad || yc > im.y + im.h + pad) return;
      const d = Math.abs(xc - (im.x + im.w / 2));
      if (d < bd) { bd = d; best = c; }
    });
    if (best) best.items.push({ ...it, str: t });
  });
  const used = cards.filter((c) => c.items.some((i) => /[a-z]{2,}/i.test(i.str)));
  if (used.length < 2) return null;
  // phrases of each box (pieces close together on one line join)
  used.forEach((c) => { c.phrases = toLines(c.items).flatMap((l) => l.cells.map((cell) => {
    const src = c.items.filter((i) => Math.abs(i.y - l.y) < 4 && i.x >= cell.x - 1 && i.x <= cell.x2 + 1);
    return { text: cell.text, h: Math.max(...src.map((i) => i.h), 0) || 10, font: (src[0] && src[0].font) || "" };
  })); });
  const key = (t) => t.toLowerCase().replace(/\s+/g, " ").trim();
  const freq = {};
  used.forEach((c) => new Set(c.phrases.map((p) => key(p.text))).forEach((k) => (freq[k] = (freq[k] || 0) + 1)));
  const many = used.length >= 3;
  const rows = used.map((c) => {
    let size = "", unit = "", per = 0, words = [];
    const nums = [];
    c.phrases.forEach((p) => {
      const t = p.text;
      if (LABEL_RE.test(t) || SKIP.test(t)) return;
      if (/^[₹rs.\s]*\d[\d,]*(\.\d+)?$/i.test(t)) return nums.push({ v: num(t), h: p.h, dec: /\.\d/.test(t) });
      const m = t.match(SIZE_RE);
      if (m && !size) {
        size = m[1].replace(/\s+/g, "");
        const pc = t.match(/\(?\s*(\d+)\s*(pcs?|pieces?|nos)\s*\)?/i); if (pc) per = Number(pc[1]);
        const rest = t.replace(m[0], "").replace(/\(?\s*\d+\s*(pcs?|pieces?|nos)\s*\)?/i, "").trim();
        if (/[a-z]{2,}/i.test(rest)) words.push({ text: rest, h: p.h, font: p.font });
        return;
      }
      if (GRADE_RE.test(t)) return;
      if (/\bbox(es)?\b/i.test(t)) unit = "box";
      words.push({ text: t, h: p.h, font: p.font });
    });
    // the quantity is the whole number written biggest; a number with paise is the rate
    const ints = nums.filter((n) => Number.isInteger(n.v) && n.v > 0 && !n.dec).sort((a, b) => b.h - a.h);
    const qty = ints.length ? ints[0].v : 0, rate = nums.find((n) => n !== ints[0] && n.v > 0);
    // the name: the line least repeated in other boxes (then the longest)
    // (when two lines are equally rare, the one in the box's least used font - usually bold - is the name)
    const fontUse = {}; words.forEach((w) => (fontUse[w.font] = (fontUse[w.font] || 0) + 1));
    const cand = words.map((w) => ({ ...w, f: freq[key(w.text)] || 1, fu: fontUse[w.font] || 1 }));
    const pick = [...cand].sort((a, b) => a.f - b.f || a.fu - b.fu || b.text.length - a.text.length)[0];
    const name = pick ? pick.text : "";
    const common = (w) => many && w.f >= used.length * 0.8;
    const cat = [...new Set(cand.filter((w) => w !== pick && !common(w) && !/\bbox(es)?\b/i.test(w.text)).map((w) => w.text))].join(" ");
    if (unit && per) unit = `box (${per} pcs)`;
    return { name, size, unit, category: cat, qty, price: rate ? rate.v : 0, stockName: "", img: c.im.idx };
  }).filter((r) => r.name && /[a-z]{2,}/i.test(r.name));
  return rows.length >= 2 ? rows : null;
}
/* </pdfpure> */

// opens a PDF: its text pieces, and where each picture is drawn on which page
async function openPdf(file, maxPages) {
  const lib = await loadPdfJs();
  const buf = await file.arrayBuffer();
  let doc;
  try { doc = await lib.getDocument({ data: buf }).promise; }
  catch (e) { throw new Error(/password/i.test(e.message || "") ? "This PDF is locked with a password. Remove the password and try again." : "This file could not be opened as a PDF."); }
  const items = [], images = [], pageOf = {};
  let chars = 0;
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const page = await doc.getPage(p), tc = await page.getTextContent();
    pageOf[p] = page;
    tc.items.forEach((i) => {
      if (!i.str) return;
      chars += i.str.trim().length;
      items.push({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || i.str.length * Math.abs(i.transform[0]) * 0.5, h: Math.abs(i.transform[3]) || 10, page: p, font: i.fontName || "" });
    });
    // where each picture is drawn on the page
    try { (await pageImages(lib, page)).forEach((im) => images.push({ ...im, page: p, idx: images.length })); } catch (e) { console.warn("pictures in the PDF could not be found", e); }
  }
  return { doc, items, images, pageOf, chars, pages: doc.numPages };
}

// a PDF file -> { items, pages, scanned }
export async function pdfItems(file, maxPages = 30) {
  const { doc, items, images, pageOf, chars, pages } = await openPdf(file, maxPages);
  let rows = null, photos = 0, photoError = "";
  let parseCardsUsed = false;
  if (chars >= 20) rows = parseCards(items, images);
  if (rows) {
    parseCardsUsed = true;
    // the photo of every product, ready to save with it
    for (const r of rows) {
      const im = images[r.img];
      try { r.photo = await withTimeout(imageFile(pageOf[im.page], im.name), 20000); if (r.photo) photos++; else photoError = photoError || "empty picture"; }
      catch (e) { console.warn("photo could not be taken from the PDF", e); photoError = photoError || (e && e.message) || String(e); }
      delete r.img;
    }
  } else {
    rows = chars < 20 ? [] : parseLines(toLines(items));
    // a table with a small picture in each row: the picture drawn at the same height as the product's name
    if (rows.length && images.length) {
      const idx = matchPhotos(rows.map((r) => r.name), items, images), cache = {};
      for (let k = 0; k < rows.length; k++) {
        if (idx[k] < 0) continue;
        const im = images[idx[k]];
        try {
          if (!(idx[k] in cache)) cache[idx[k]] = await withTimeout(imageFile(pageOf[im.page], im.name), 20000);
          if (cache[idx[k]]) { rows[k].photo = cache[idx[k]]; photos++; } else photoError = photoError || "empty picture";
        } catch (e) { console.warn("photo could not be taken from the PDF", e); photoError = photoError || (e && e.message) || String(e); }
      }
    }
  }
  try { doc.destroy(); } catch (e) {}
  // cards: products in boxes beside pictures (read here, even when a photo could not be taken)
  const cards = !!rows && rows.length > 0 && images.length >= 2 && rows !== null && parseCardsUsed;
  return { items: rows, pages, scanned: chars < 20, photos, pictures: images.length, photoError, cards };
}
/* 🖼 pictures for products that were read from a table or by the AI (no picture position known):
   find the line of the PDF that holds the product's name; the picture drawn at the same height (or just above /
   below it) belongs to that product. A picture that more than one product would take (a logo, a letterhead) is left out. */
export function matchPhotos(names, items, images) {
  const pics = images.filter((im) => im.w >= 30 && im.h >= 20);
  const out = names.map(() => -1);
  if (!pics.length) return out;
  const lines = toLines(items);
  const tok = (s) => String(s || "").toLowerCase().split(/[^a-z0-9ऀ-ॿ]+/).filter((w) => w.length > 1);
  const lt = lines.map((l) => tok(l.cells.map((c) => c.text).join(" ")));
  const has = (set, w) => set.some((h) => h === w || (w.length > 3 && h.length > 3 && (h.startsWith(w) || w.startsWith(h))));
  const found = names.map((n) => {
    const want = tok(n);
    if (!want.length) return null;
    let best = null;
    const tryLine = (i, set, span) => {
      const hit = want.filter((w) => has(set, w)).length, score = hit / want.length;
      if (score < 0.6 || (want.length === 1 && score < 1)) return;
      if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && span < best.span)) best = { i, score, span };
    };
    lines.forEach((l, i) => {
      tryLine(i, lt[i], 1);
      // a long name wrapped onto the next line
      const nx = lines[i + 1];
      if (nx && nx.page === l.page && Math.abs(l.y - nx.y) < 40) tryLine(i, lt[i].concat(lt[i + 1]), 2);
    });
    if (!best) return null;
    // the piece of the line (one column / one box) that holds the name: two boxes side by side share one line
    const line = lines[best.i], mine = new Set(want);
    let cell = line.cells[0], cs = -1;
    line.cells.forEach((c) => { const sc = tok(c.text).filter((w) => [...mine].some((x) => has([w], x))).length; if (sc > cs) { cs = sc; cell = c; } });
    return { line, mid: cell ? cell.mid : 0 };
  });
  const pick = found.map((f) => {
    if (!f) return null;
    const { line, mid } = f;
    const here = pics.filter((im) => im.page === line.page);
    // how far the name is to the left / right of a picture (0 = right above or below it)
    const dx = (im) => (mid >= im.x && mid <= im.x + im.w ? 0 : Math.min(Math.abs(mid - im.x), Math.abs(mid - (im.x + im.w))));
    let best = null, bd = Infinity;
    here.forEach((im) => {
      const pad = Math.max(10, im.h * 0.35);
      if (line.y < im.y - pad || line.y > im.y + im.h + pad) return;
      const cost = Math.abs(line.y - (im.y + im.h / 2)) + 2 * dx(im);
      if (cost < bd) { bd = cost; best = im; }
    });
    if (!best) {
      // a name written right under or above its picture (catalogue pages)
      here.forEach((im) => {
        const gap = line.y < im.y ? im.y - line.y : line.y - (im.y + im.h);
        if (dx(im) <= 20 && gap <= Math.max(60, im.h * 0.9) && gap + dx(im) < bd) { bd = gap + dx(im); best = im; }
      });
    }
    return best;
  });
  const users = {};
  pick.forEach((im, k) => { if (im) (users[im.idx] = users[im.idx] || new Set()).add(String(names[k]).toLowerCase().trim()); });
  pick.forEach((im, k) => { out[k] = im && users[im.idx].size === 1 ? im.idx : -1; });
  return out;
}
// the pictures of a PDF for products read some other way (the AI, a table): { photos: [File|null per name], pictures, error }
export async function pdfPhotos(file, names, maxPages = 30) {
  const { doc, items, images, pageOf } = await openPdf(file, maxPages);
  const photos = names.map(() => null);
  let error = "";
  try {
    const idx = matchPhotos(names, items, images), cache = {};
    for (let k = 0; k < names.length; k++) {
      if (idx[k] < 0) continue;
      const im = images[idx[k]];
      try {
        if (!(idx[k] in cache)) cache[idx[k]] = await withTimeout(imageFile(pageOf[im.page], im.name), 20000);
        photos[k] = cache[idx[k]] || null;
        if (!photos[k]) error = error || "empty picture";
      } catch (e) { console.warn("photo could not be taken from the PDF", e); error = error || (e && e.message) || String(e); }
    }
  } finally { try { doc.destroy(); } catch (e) {} }
  return { photos, pictures: images.length, error };
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("the picture took too long to open")), ms))]);
// pictures drawn on a page: name and box (in the same units as the text positions)
export async function pageImages(lib, page) {
  const ops = await page.getOperatorList(), O = lib.OPS, out = [];
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [], mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  ops.fnArray.forEach((fn, k) => {
    const a = ops.argsArray[k];
    if (fn === O.save) stack.push(m);
    else if (fn === O.restore) m = stack.pop() || m;
    else if (fn === O.transform) m = mul(m, a);
    // pictures inside a nested layer (a form or a group, common in PDFs from Word, Excel, Google and billing software) are placed by that layer's matrix too
    else if (fn === O.paintFormXObjectBegin) { stack.push(m); if (a && a[0] && a[0].length === 6) m = mul(m, a[0]); }
    else if (fn === O.paintFormXObjectEnd) m = stack.pop() || m;
    else if (O.beginGroup !== undefined && fn === O.beginGroup) stack.push(m);
    else if (O.endGroup !== undefined && fn === O.endGroup) m = stack.pop() || m;
    else if ((fn === O.paintImageXObject || fn === O.paintJpegXObject) && typeof a[0] === "string") {
      const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]], ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
      out.push({ name: a[0], x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
    }
  });
  return out;
}
// one picture of the PDF -> a JPEG file (at most 1600 px), for the product photo
async function imageFile(page, name) {
  const store = name.startsWith("g_") ? page.commonObjs : page.objs;
  const obj = await new Promise((res) => { try { const v = store.get(name, res); if (v) res(v); } catch (e) { try { store.get(name, res); } catch (e2) { res(null); } } });
  if (!obj || !obj.width) return null;
  const W = obj.width, H = obj.height, k = Math.min(1, 1600 / Math.max(W, H));
  const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  if (obj.bitmap) g.drawImage(obj.bitmap, 0, 0, c.width, c.height);
  else if (obj.data) {
    const full = document.createElement("canvas"); full.width = W; full.height = H;
    const fg = full.getContext("2d"), id = fg.createImageData(W, H), d = id.data, src = obj.data;
    if (obj.kind === 3) d.set(src.subarray ? src.subarray(0, d.length) : src.slice(0, d.length));
    else if (obj.kind === 2) for (let i = 0, j = 0; i < W * H; i++, j += 3) { d[i * 4] = src[j]; d[i * 4 + 1] = src[j + 1]; d[i * 4 + 2] = src[j + 2]; d[i * 4 + 3] = 255; }
    else { const rowBytes = (W + 7) >> 3; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = (src[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0, i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; } }
    fg.putImageData(id, 0, 0);
    g.drawImage(full, 0, 0, c.width, c.height);
  } else return null;
  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.88));
  return blob ? new File([blob], name + ".jpg", { type: "image/jpeg" }) : null;
}
