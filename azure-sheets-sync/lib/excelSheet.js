// lib/excelSheet.js
// REESCRITO em 02/12/2026 -- agora fala com lib/xlsxBook.js (edição direta do
// XML do .xlsx, sem ExcelJS). Mantém os mesmos nomes de função que o sync.js
// já usava. NUNCA apaga linhas/colunas existentes.

const fs = require("fs");
const path = require("path");
const { XlsxBook, validateZipXmlPartsWellFormed, numToCol } = require("./xlsxBook");

/** Lê a linha de cabeçalho e devolve { "Nome da Coluna": número da coluna }. */
function readHeaderMap(worksheet, headerRow) {
  const map = {};
  const row = worksheet.peekRow(headerRow);
  if (!row) return map;
  row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const name = (cell.value ?? "").toString().trim();
    if (name && !map[name]) map[name] = colNumber; // se o nome repetir, vale a primeira coluna
  });
  return map;
}

function assertColumns(headerMap, expectedNames, sheetName) {
  const faltando = expectedNames.filter((name) => !headerMap[name]);
  if (faltando.length > 0) {
    throw new Error(
      `Na aba "${sheetName}" não encontrei a(s) coluna(s): ${faltando.join(", ")}. ` +
        `Confira se o nome no config.json bate exatamente com o cabeçalho da planilha (maiúsculas/acentos incluídos).`
    );
  }
}

/**
 * Normaliza "Nº Azure" pra comparação. Só conta como número de card se for
 * composto só de dígitos (aceita espaços nas pontas e ".0"). "N/A", "-",
 * "a definir" etc. viram null = "sem Nº Azure".
 */
function normalizeAzureId(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().replace(/\.0+$/, "");
  return /^\d+$/.test(text) ? text : null;
}

/** TODAS as linhas cujo Nº Azure bate (a planilha tem cards repetidos em várias linhas). */
function findRowsByAzureId(worksheet, azureIdCol, headerRow, azureId) {
  const target = normalizeAzureId(azureId);
  if (target === null) return [];
  const found = [];
  for (let r = headerRow + 1; r <= worksheet.rowCount; r++) {
    const row = worksheet.peekRow(r);
    if (!row) continue;
    if (normalizeAzureId(row.getCell(azureIdCol).value) === target) found.push(row);
  }
  return found;
}

function findRowByAzureId(worksheet, azureIdCol, headerRow, azureId) {
  return findRowsByAzureId(worksheet, azureIdCol, headerRow, azureId)[0] || null;
}

function normalizarTexto(v) {
  return String(v === null || v === undefined ? "" : v)
    .toLowerCase()
    .replace(/[“”"']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Nº Azure repetido na aba: mantém a PRIMEIRA linha, copia pra ela o que as outras
 * têm preenchido e a primeira não (ex.: Chamado) e ESVAZIA as repetidas.
 * Não apaga a linha do Excel (isso deslocaria comentários, hiperlinks, filtros e
 * formatação condicional): deixa uma linha em branco, que você exclui com um filtro.
 * Só consolida quando o Resumo Melhoria é o mesmo (se o texto difere, são histórias
 * diferentes do mesmo card: só avisa).
 * @returns {{ limpas: {azure:string, linha:number, mantida:number}[], divergentes: {azure:string, linhas:number[]}[] }}
 */
function consolidarDuplicados(worksheet, headerRow, azureIdCol, resumoCol, opcoes = {}) {
  const grupos = new Map();
  for (let r = headerRow + 1; r <= worksheet.rowCount; r++) {
    const row = worksheet.peekRow(r);
    if (!row) continue;
    const id = normalizeAzureId(row.getCell(azureIdCol).value);
    if (id === null) continue;
    if (!grupos.has(id)) grupos.set(id, []);
    grupos.get(id).push(row);
  }

  const out = { limpas: [], divergentes: [] };
  for (const [azure, rows] of grupos) {
    if (rows.length < 2) continue;
    const [manter, ...outras] = rows;
    const resumos = new Set(rows.map((r) => normalizarTexto(r.getCell(resumoCol).value)));
    if (opcoes.somenteSeResumoIgual !== false && resumos.size > 1) {
      out.divergentes.push({ azure, linhas: rows.map((r) => r.number) });
      continue;
    }
    for (const dup of outras) {
      if (opcoes.apenasAvisar) {
        out.limpas.push({ azure, linha: dup.number, mantida: manter.number });
        continue;
      }
      for (const [col] of dup.cells) {
        const origem = dup.getCell(col).value;
        const destino = manter.getCell(col);
        const vazio = destino.value === null || destino.value === undefined || destino.value === "";
        const temValor = origem !== null && origem !== undefined && origem !== "";
        if (vazio && temValor) destino.value = origem;
      }
      worksheet.clearRow(dup.number);
      out.limpas.push({ azure, linha: dup.number, mantida: manter.number });
    }
  }
  return out;
}

function isRowEmpty(worksheet, rowNumber) {
  return worksheet.isRowEmpty(rowNumber);
}

/** Cria linha nova copiando o estilo da última linha de dados. */
function appendStyledRow(worksheet, headerRow, values) {
  return worksheet.appendRow(values, headerRow);
}

/** Registra as linhas novas pra receberem a cor de Status que a planilha já usa (Entregue/Cancelado). */
function addStatusColorRuleForNewRows(worksheet, statusColNumber, newRowNumbers) {
  if (!newRowNumbers || newRowNumbers.length === 0) return;
  worksheet.cfCol = numToCol(statusColNumber);
  worksheet.cfRows.push(...newRowNumbers);
}

/** Lista de Status válidos da aba "Status" (coluna configurada), sem o cabeçalho. */
async function readStatusList(book, validationConfig) {
  if (!validationConfig) return [];
  const sheet = await book.getWorksheet(validationConfig.sheet);
  if (!sheet) return [];
  const col = (validationConfig.column || "A").toUpperCase().charCodeAt(0) - 64;
  const out = [];
  for (let r = (validationConfig.headerRow || 1) + 1; r <= sheet.rowCount; r++) {
    const row = sheet.peekRow(r);
    const v = row && row.getCell(col).value;
    if (v !== null && v !== undefined && String(v).trim() !== "") out.push(String(v).trim());
  }
  return out;
}

async function computeStatusListFormula(book, validationConfig) {
  if (!validationConfig) return null;
  const sheet = await book.getWorksheet(validationConfig.sheet);
  if (!sheet) return null;
  const colLetter = validationConfig.column || "A";
  const headerRow = validationConfig.headerRow || 1;
  const col = colLetter.toUpperCase().charCodeAt(0) - 64;
  let lastRow = headerRow;
  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.peekRow(r);
    const v = row && row.getCell(col).value;
    if (v !== null && v !== undefined && String(v).trim() !== "") lastRow = r;
  }
  if (lastRow <= headerRow) return null;
  return `${validationConfig.sheet}!$${colLetter}$${headerRow + 1}:$${colLetter}$${lastRow}`;
}

/** Garante o dropdown (Listbox) de Status na linha escrita. */
function applyStatusListValidation(worksheet, statusCol, rowNumber, formula) {
  if (!formula) return;
  worksheet.dvCol = numToCol(statusCol);
  worksheet.dvFormula = formula;
  worksheet.dvRows.push(rowNumber);
}

async function openWorkbook(filePath, makeBackup) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Arquivo não encontrado: ${filePath}. Confira o caminho em config.json -> excel.filePath.`);
  }
  if (makeBackup) {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath));
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(filePath, path.join(dir, `${base}.backup-${stamp}${path.extname(filePath)}`));
  }
  return XlsxBook.open(fs.readFileSync(filePath));
}

/** Salva de forma atômica (tmp + rename) e só depois de validar que todo XML abre. */
async function saveWorkbook(book, filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.tmp-${process.pid}-${Date.now()}`);
  const cleanup = () => {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
  };

  const buffer = await book.build();
  const errors = await validateZipXmlPartsWellFormed(buffer);
  if (errors.length > 0) {
    throw new Error(
      `Abortei o salvamento: XML inválido em ${errors.length} parte(s). O arquivo original NÃO foi alterado.\n` +
        errors.map((e) => `  - ${e.path}: ${e.error}`).join("\n")
    );
  }

  try {
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    cleanup();
    if (err && (err.code === "EBUSY" || err.code === "EPERM")) {
      throw new Error(
        `Não consegui substituir "${filePath}" — o arquivo está aberto no Excel (ou o OneDrive está sincronizando). Feche a planilha, espere o OneDrive terminar e rode de novo.`
      );
    }
    throw err;
  }
}

module.exports = {
  readHeaderMap,
  assertColumns,
  normalizeAzureId,
  findRowByAzureId,
  findRowsByAzureId,
  consolidarDuplicados,
  isRowEmpty,
  appendStyledRow,
  addStatusColorRuleForNewRows,
  readStatusList,
  computeStatusListFormula,
  applyStatusListValidation,
  openWorkbook,
  saveWorkbook,
};
