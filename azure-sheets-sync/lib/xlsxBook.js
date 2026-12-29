// lib/xlsxBook.js
// CRIADO em 02/12/2026 -- substitui o ExcelJS + lib/xlsxSurgery.js.
//
// Por quê: o ExcelJS reescrevia styles.xml / sharedStrings.xml e as abas
// editadas, e a "cirurgia" tentava remendar o resto. Na planilha nova isso
// quebrou de verdade: (1) o ExcelJS numera as abas por sheetId (LIVRE Oficial
// = sheetId 7 -> sheet7.xml) e a planilha original por ordem (sheet4.xml),
// então as partes trocadas ficavam trocadas de lugar; (2) os índices de estilo
// das outras abas deixavam de bater com o styles.xml novo (datas da capa viravam
// número); (3) o dropdown de Status (validação de dados estendida, x14) era
// descartado; (4) comentários/hiperlinks perdiam o rId.
//
// Agora o arquivo NUNCA é reescrito inteiro: abrimos o .xlsx como zip e só
// mexemos no <sheetData> (e em 4 atributos pontuais) das duas abas editadas.
// Todo o resto -- styles.xml, sharedStrings.xml, outras abas, comentários,
// pivot, gráficos, validações x14 -- fica byte a byte igual ao original.
// Textos novos entram como inlineStr (o Excel converte sozinho ao salvar),
// e linhas novas copiam o índice de estilo (s="N") de uma linha existente,
// então styles.xml não precisa mudar.

const JSZip = require("jszip");
const { SaxesParser } = require("saxes");

// ---------- utilitários ----------
function colToNum(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function numToCol(n) {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function xmlUnescape(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
function parseAttrs(str) {
  const out = {};
  const re = /([\w:.-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(str))) out[m[1]] = m[2];
  return out;
}
const DATE_EPOCH = 25569; // 1970-01-01 em serial do Excel
function dateToSerial(d) {
  return d.getTime() / 86400000 + DATE_EPOCH;
}
function serialToDate(n) {
  return new Date(Math.round((n - DATE_EPOCH) * 86400000));
}
/** Compacta [2,3,4,7] em [[2,4],[7,7]]. */
function compressRows(rows) {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r === last[1] + 1) last[1] = r;
    else out.push([r, r]);
  }
  return out;
}
function rowsToSqref(colLetter, rows) {
  return compressRows(rows)
    .map(([a, b]) => (a === b ? `${colLetter}${a}` : `${colLetter}${a}:${colLetter}${b}`))
    .join(" ");
}

// ---------- estilos: quais índices s="N" são formato de data ----------
function buildDateStyleSet(stylesXml) {
  const customFmts = {};
  const fmtRe = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
  let m;
  while ((m = fmtRe.exec(stylesXml))) customFmts[m[1]] = xmlUnescape(m[2]);

  const builtinDates = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const isDateFmt = (id) => {
    if (builtinDates.has(Number(id))) return true;
    const code = customFmts[id];
    if (!code) return false;
    const cleaned = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
    return /[dmyhs]/i.test(cleaned) && !/^[#0.,%\s]*$/.test(cleaned);
  };

  const set = new Set();
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
  if (cellXfs) {
    const xfRe = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
    let i = 0;
    let xm;
    while ((xm = xfRe.exec(cellXfs[1]))) {
      const attrs = parseAttrs(xm[1]);
      if (attrs.numFmtId && isDateFmt(attrs.numFmtId)) set.add(i);
      i++;
    }
  }
  return set;
}

// ---------- modelo de linha/célula ----------
class Row {
  constructor(sheet, number, attrs, raw) {
    this.sheet = sheet;
    this.number = number;
    this.attrs = attrs || ""; // atributos da <row> exceto r e spans
    this.raw = raw || null; // texto original (se não mexemos, sai idêntico)
    this.dirty = false;
    this.cells = new Map(); // col -> {col, s, t, other, inner}
  }

  getCell(col) {
    const row = this;
    return {
      row: row.number,
      col,
      get value() {
        return row.sheet._readValue(row.cells.get(col));
      },
      set value(v) {
        row.sheet._writeValue(row, col, v);
      },
    };
  }

  eachCell(opts, fn) {
    if (typeof opts === "function") fn = opts;
    const cols = [...this.cells.keys()].sort((a, b) => a - b);
    for (const c of cols) fn(this.getCell(c), c);
  }

  commit() {}
}

class Sheet {
  constructor(book, name, partPath, xml) {
    this.book = book;
    this.name = name;
    this.partPath = partPath;
    this.xml = xml;
    this.rows = new Map();
    this.newRowNumbers = [];
    this.dvRows = []; // linhas que ganharam dropdown de Status
    this.dvCol = null;
    this.dvFormula = null;
    this.cfRows = []; // linhas novas que precisam de cor de Status
    this.cfCol = null;
    this._parse();
  }

  _parse() {
    const m = /<sheetData\s*\/>|<sheetData>([\s\S]*?)<\/sheetData>/.exec(this.xml);
    this.sheetDataStart = m ? m.index : -1;
    this.sheetDataEnd = m ? m.index + m[0].length : -1;
    const body = m && m[1] ? m[1] : "";
    const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    let rm;
    while ((rm = rowRe.exec(body))) {
      const attrs = parseAttrs(rm[1]);
      const number = Number(attrs.r);
      const kept = rm[1].replace(/\s*\br="[^"]*"/, "").replace(/\s*\bspans="[^"]*"/, "").replace(/\/\s*$/, "").trim();
      const row = new Row(this, number, kept, rm[0]);
      const inner = rm[2] || "";
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cellRe.exec(inner))) {
        const a = parseAttrs(cm[1]);
        const ref = /^([A-Z]+)(\d+)$/.exec(a.r || "");
        if (!ref) continue;
        const col = colToNum(ref[1]);
        const other = cm[1]
          .replace(/\s*\br="[^"]*"/, "")
          .replace(/\s*\bs="[^"]*"/, "")
          .replace(/\s*\bt="[^"]*"/, "")
          .replace(/\/\s*$/, "")
          .trim();
        row.cells.set(col, { col, s: a.s, t: a.t, other, inner: cm[2] || "" });
      }
      this.rows.set(number, row);
    }
  }

  get rowCount() {
    let max = 0;
    for (const n of this.rows.keys()) if (n > max) max = n;
    return max;
  }

  getRow(n) {
    let row = this.rows.get(n);
    if (!row) {
      row = new Row(this, n, "", null);
      row.dirty = true;
      this.rows.set(n, row);
    }
    return row;
  }

  /** Só lê, sem criar linha nova no mapa. */
  peekRow(n) {
    return this.rows.get(n) || null;
  }

  _readValue(cell) {
    if (!cell) return null;
    const inner = cell.inner || "";
    const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
    const v = vMatch ? vMatch[1] : null;
    switch (cell.t) {
      case "s":
        return v === null ? null : this.book.sharedStrings[Number(v)] ?? null;
      case "inlineStr": {
        const parts = [];
        const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let m;
        while ((m = re.exec(inner))) parts.push(xmlUnescape(m[1]));
        return parts.join("");
      }
      case "str":
        return v === null ? null : xmlUnescape(v);
      case "b":
        return v === "1";
      case "e":
        return v === null ? null : xmlUnescape(v);
      default: {
        if (v === null || v === "") return null;
        const num = Number(v);
        if (Number.isNaN(num)) return xmlUnescape(v);
        if (cell.s !== undefined && this.book.dateStyles.has(Number(cell.s))) return serialToDate(num);
        return num;
      }
    }
  }

  _writeValue(row, col, value) {
    let cell = row.cells.get(col);
    if (!cell) {
      cell = { col, s: undefined, t: undefined, other: "", inner: "" };
      row.cells.set(col, cell);
    }
    cell.other = cell.other.replace(/\s*\b(cm|vm)="[^"]*"/g, "");
    if (value === null || value === undefined || value === "") {
      cell.t = undefined;
      cell.inner = "";
    } else if (value instanceof Date) {
      cell.t = undefined;
      cell.inner = `<v>${dateToSerial(value)}</v>`;
    } else if (typeof value === "number") {
      cell.t = undefined;
      cell.inner = `<v>${value}</v>`;
    } else if (typeof value === "boolean") {
      cell.t = "b";
      cell.inner = `<v>${value ? 1 : 0}</v>`;
    } else {
      cell.t = "inlineStr";
      cell.inner = `<is><t xml:space="preserve">${xmlEscape(value)}</t></is>`;
    }
    row.dirty = true;
  }

  /** Esvazia os valores da linha (mantém estilo, altura etc.). Não desloca nenhuma outra linha. */
  clearRow(n) {
    const row = this.rows.get(n);
    if (!row) return;
    for (const cell of row.cells.values()) {
      cell.t = undefined;
      cell.inner = "";
      cell.other = cell.other.replace(/\s*\b(cm|vm)="[^"]*"/g, "");
    }
    row.dirty = true;
  }

  /** Cria uma linha nova copiando o estilo (s=) da linha-modelo -- sempre LOGO ABAIXO da última linha com dados. */
  appendRow(values, headerRow) {
    const number = (this.lastDataRow(headerRow) || headerRow) + 1;
    const tmplNumber = this.lastDataRow(headerRow);
    const row = this.getRow(number);
    row.dirty = true;
    if (tmplNumber) {
      const tmpl = this.rows.get(tmplNumber);
      row.attrs = tmpl.attrs.replace(/\s*\bhidden="[^"]*"/, "").trim();
      for (const [col, c] of tmpl.cells) {
        if (!row.cells.has(col)) row.cells.set(col, { col, s: c.s, t: undefined, other: "", inner: "" });
      }
    }
    for (const [col, value] of Object.entries(values)) this._writeValue(row, Number(col), value);
    this.newRowNumbers.push(number);
    return row;
  }

  isRowEmpty(n) {
    const row = this.rows.get(n);
    if (!row) return true;
    for (const cell of row.cells.values()) {
      const v = this._readValue(cell);
      if (v !== null && v !== undefined && v !== "") return false;
    }
    return true;
  }

  lastDataRow(headerRow) {
    let last = null;
    for (let r = headerRow + 1; r <= this.rowCount; r++) if (!this.isRowEmpty(r)) last = r;
    return last;
  }

  firstFreeRow(headerRow) {
    for (let r = headerRow + 1; r <= this.rowCount + 1; r++) if (this.isRowEmpty(r)) return r;
    return this.rowCount + 1;
  }

  // ---------- serialização ----------
  _serializeRow(row) {
    if (!row.dirty && row.raw) return row.raw;
    const cols = [...row.cells.keys()].sort((a, b) => a - b);
    const cells = cols
      .map((c) => {
        const cell = row.cells.get(c);
        const ref = `${numToCol(c)}${row.number}`;
        const attrs =
          ` r="${ref}"` +
          (cell.s !== undefined ? ` s="${cell.s}"` : "") +
          (cell.t ? ` t="${cell.t}"` : "") +
          (cell.other ? ` ${cell.other}` : "");
        return cell.inner ? `<c${attrs}>${cell.inner}</c>` : `<c${attrs}/>`;
      })
      .join("");
    const attrs = row.attrs ? ` ${row.attrs}` : "";
    return cells ? `<row r="${row.number}"${attrs}>${cells}</row>` : `<row r="${row.number}"${attrs}/>`;
  }

  serialize() {
    if (this.sheetDataStart < 0) return this.xml;
    const numbers = [...this.rows.keys()].sort((a, b) => a - b);
    const body = numbers.map((n) => this._serializeRow(this.rows.get(n))).join("");
    let xml = this.xml.slice(0, this.sheetDataStart) + `<sheetData>${body}</sheetData>` + this.xml.slice(this.sheetDataEnd);

    const lastRow = this.rowCount;
    if (this.newRowNumbers.length > 0) {
      // dimension
      xml = xml.replace(/(<dimension ref="[A-Z]+\d+:[A-Z]+)\d+(")/, `$1${lastRow}$2`);
      // autoFilter (a faixa já existente passa a cobrir as linhas novas)
      xml = xml.replace(/(<autoFilter\b[^>]*\bref="[A-Z]+\d+:[A-Z]+)(\d+)(")/, (full, a, endRow, c) =>
        Number(endRow) < lastRow ? `${a}${lastRow}${c}` : full
      );
    }
    xml = this._applyDropdownRows(xml);
    xml = this._applyColorRows(xml);
    return xml;
  }

  /** Linhas de `rows` (na coluna `col`) que ainda NÃO estão cobertas por um sqref existente. */
  _uncovered(sqref, col, rows) {
    const covered = new Set();
    for (const tok of sqref.split(/\s+/)) {
      const m = new RegExp(`^${col}(\\d+)(?::${col}(\\d+))?$`).exec(tok);
      if (m) for (let r = Number(m[1]); r <= Number(m[2] || m[1]); r++) covered.add(r);
      const wide = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(tok); // faixa em várias colunas
      if (wide && colToNum(wide[1]) <= colToNum(col) && colToNum(col) <= colToNum(wide[3]))
        for (let r = Number(wide[2]); r <= Number(wide[4]); r++) covered.add(r);
    }
    return rows.filter((r) => !covered.has(r));
  }

  /** Estende a validação de dados (dropdown) de Status pras linhas que escrevemos e que ainda não tinham. */
  _applyDropdownRows(xml) {
    if (this.dvRows.length === 0 || !this.dvCol) return xml;
    const col = this.dvCol;

    // 1) validação estendida (x14) já existente que aponta pra aba de Status
    let done = false;
    xml = xml.replace(/(<x14:dataValidation\b[\s\S]*?<\/x14:dataValidation>)/g, (block) => {
      if (done || !/<xm:f>[^<]*Status[^<]*<\/xm:f>/.test(block)) return block;
      done = true;
      return block.replace(/<xm:sqref>([^<]*)<\/xm:sqref>/, (_, s) => {
        const missing = this._uncovered(s, col, this.dvRows);
        return missing.length ? `<xm:sqref>${s} ${rowsToSqref(col, missing)}</xm:sqref>` : `<xm:sqref>${s}</xm:sqref>`;
      });
    });
    if (done) return xml;

    // 2) validação comum já existente
    xml = xml.replace(/(<dataValidation\b[^>]*\btype="list"[^>]*\bsqref=")([^"]*)(")/, (full, a, s, c) => {
      if (done) return full;
      done = true;
      const missing = this._uncovered(s, col, this.dvRows);
      return missing.length ? `${a}${s} ${rowsToSqref(col, missing)}${c}` : full;
    });
    if (done) return xml;

    // 3) não existe nenhuma: cria uma comum
    if (!this.dvFormula) return xml;
    const dv =
      `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${rowsToSqref(col, this.dvRows)}">` +
      `<formula1>${xmlEscape(this.dvFormula)}</formula1></dataValidation></dataValidations>`;
    const anchor = /<hyperlinks\b|<printOptions\b|<pageMargins\b/.exec(xml);
    return anchor ? xml.slice(0, anchor.index) + dv + xml.slice(anchor.index) : xml;
  }

  /** Estende a formatação condicional de cor de Status (Entregue/Cancelado) pras linhas novas. */
  _applyColorRows(xml) {
    if (this.cfRows.length === 0 || !this.cfCol) return xml;
    const add = rowsToSqref(this.cfCol, this.cfRows);
    let bestIdx = -1;
    let bestEnd = -1;
    const re = /<conditionalFormatting\s+sqref="([^"]*)">([\s\S]*?)<\/conditionalFormatting>/g;
    let m;
    while ((m = re.exec(xml))) {
      if (!/<cfRule\b[^>]*type="cellIs"[\s\S]*?<formula>"Entregue"<\/formula>/.test(m[2])) continue;
      const refs = m[1].split(/\s+/);
      let end = -1;
      for (const r of refs) {
        const mm = new RegExp(`^${this.cfCol}\\d+(?::${this.cfCol}(\\d+))?$`).exec(r);
        if (mm) end = Math.max(end, Number(mm[1] || r.slice(this.cfCol.length)));
      }
      if (end > bestEnd) {
        bestEnd = end;
        bestIdx = m.index;
      }
    }
    if (bestIdx < 0) return xml;
    return xml.replace(
      new RegExp(`(<conditionalFormatting\\s+sqref=")([^"]*)(">)`, "g"),
      (full, a, s, c, offset) => (offset === bestIdx ? `${a}${s} ${add}${c}` : full)
    );
  }
}

class XlsxBook {
  constructor() {
    this.zip = null;
    this.sheets = new Map(); // nome -> Sheet
    this.sheetNames = [];
    this.sharedStrings = [];
    this.dateStyles = new Set();
    this.workbookXml = "";
  }

  static async open(buffer) {
    const book = new XlsxBook();
    book.zip = await JSZip.loadAsync(buffer);

    book.workbookXml = await book.zip.file("xl/workbook.xml").async("string");
    const relsXml = await book.zip.file("xl/_rels/workbook.xml.rels").async("string");
    const relToTarget = {};
    const relRe = /<Relationship\b[^>]*>/g;
    let rm;
    while ((rm = relRe.exec(relsXml))) {
      const a = parseAttrs(rm[0]);
      if (a.Id && a.Target) relToTarget[a.Id] = a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target}`;
    }
    const sheetRe = /<sheet\b[^>]*>/g;
    let sm;
    book.sheetParts = {};
    while ((sm = sheetRe.exec(book.workbookXml))) {
      const a = parseAttrs(sm[0]);
      const name = xmlUnescape(a.name);
      const target = relToTarget[a["r:id"]];
      if (target) {
        book.sheetParts[name] = target;
        book.sheetNames.push(name);
      }
    }

    const ssFile = book.zip.file("xl/sharedStrings.xml");
    if (ssFile) {
      const ssXml = await ssFile.async("string");
      const siRe = /<si>([\s\S]*?)<\/si>|<si\/>/g;
      let sim;
      while ((sim = siRe.exec(ssXml))) {
        const parts = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(sim[1] || ""))) parts.push(xmlUnescape(tm[1]));
        book.sharedStrings.push(parts.join(""));
      }
    }

    const stylesFile = book.zip.file("xl/styles.xml");
    if (stylesFile) book.dateStyles = buildDateStyleSet(await stylesFile.async("string"));
    return book;
  }

  async getWorksheet(name) {
    if (this.sheets.has(name)) return this.sheets.get(name);
    const part = this.sheetParts[name];
    if (!part) return null;
    const xml = await this.zip.file(part).async("string");
    const sheet = new Sheet(this, name, part, xml);
    this.sheets.set(name, sheet);
    return sheet;
  }

  async build() {
    let workbookXml = this.workbookXml;
    for (const sheet of this.sheets.values()) {
      const changed = sheet.newRowNumbers.length > 0 || [...sheet.rows.values()].some((r) => r.dirty);
      if (!changed) continue;
      this.zip.file(sheet.partPath, sheet.serialize());
      if (sheet.newRowNumbers.length > 0) {
        // mantém o nome oculto _FilterDatabase coerente com o autoFilter da aba
        const esc = sheet.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        workbookXml = workbookXml.replace(
          new RegExp(`(<definedName[^>]*_xlnm\\._FilterDatabase[^>]*>'?${esc}'?!\\$[A-Z]+\\$1:\\$[A-Z]+\\$)(\\d+)(<)`),
          (full, a, endRow, c) => (Number(endRow) < sheet.rowCount ? `${a}${sheet.rowCount}${c}` : full)
        );
      }
    }
    if (workbookXml !== this.workbookXml) this.zip.file("xl/workbook.xml", workbookXml);
    return this.zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  }
}

// ---------- validação ----------
function checkXmlWellFormed(xml) {
  return new Promise((resolve) => {
    const parser = new SaxesParser();
    let error = null;
    parser.on("error", (e) => {
      error = e.message;
    });
    try {
      parser.write(xml).close();
    } catch (e) {
      error = error || e.message;
    }
    resolve(error);
  });
}

async function validateZipXmlPartsWellFormed(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const errors = [];
  const entries = Object.values(zip.files).filter((f) => !f.dir && /\.(xml|vml|rels)$/i.test(f.name));
  for (const entry of entries) {
    const err = await checkXmlWellFormed(await entry.async("string"));
    if (err) errors.push({ path: entry.name, error: err });
  }
  return errors;
}

module.exports = { XlsxBook, validateZipXmlPartsWellFormed, numToCol, colToNum };
