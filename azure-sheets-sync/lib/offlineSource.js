// lib/offlineSource.js
// CRIADO em 04/12/2026 -- lê os work items de um arquivo .json (exportado do
// Azure DevOps) em vez de chamar a API. Não precisa de PAT nem de internet.
//
// O arquivo pode ser:
//   - uma lista de work items:            [ { id, fields: {...} }, ... ]
//   - o retorno cru da API:               { value: [ ... ] }  ou  { workItems: [ ... ] }
// O mesmo formato do retorno de /wit/workitems, então o resto do programa
// (normalizeWorkItem etc.) não muda.
//
// Aplica aqui os MESMOS filtros que a WIQL aplicaria online (tipos de work
// item e tag obrigatória), pra offline e online darem o mesmo resultado.

const fs = require("fs");
const path = require("path");

function lerJson(filePath) {
  const texto = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""); // remove BOM (Windows)
  try {
    return JSON.parse(texto);
  } catch (err) {
    throw new Error(`O arquivo "${filePath}" não é um JSON válido (${err.message}).`);
  }
}

function extrairLista(dados, filePath) {
  if (Array.isArray(dados)) return dados;
  if (dados && Array.isArray(dados.value)) return dados.value;
  if (dados && Array.isArray(dados.workItems)) return dados.workItems;
  throw new Error(
    `Não reconheci o formato de "${filePath}". Esperava uma lista de work items (ou um objeto com "value" / "workItems").`
  );
}

function temTag(item, tag) {
  const alvo = tag.toLowerCase();
  const tags = String((item.fields && item.fields["System.Tags"]) || "")
    .split(";")
    .map((t) => t.trim().toLowerCase());
  return tags.includes(alvo);
}

/**
 * @returns {{ items: object[], arquivo: string, resumo: object }}
 */
function loadOfflineWorkItems(config, caminhoInformado) {
  const origem = config.origem || {};
  const bruto = caminhoInformado || origem.arquivoOffline;
  if (!bruto) {
    throw new Error(
      'Nenhum arquivo offline informado. Passe o caminho (node sync.js --offline "workitems-LIVRE.json") ou preencha config.json -> origem.arquivoOffline.'
    );
  }
  const arquivo = path.isAbsolute(bruto) ? bruto : path.resolve(process.cwd(), bruto);
  if (!fs.existsSync(arquivo)) {
    throw new Error(`Arquivo offline não encontrado: ${arquivo}`);
  }

  const lista = extrairLista(lerJson(arquivo), arquivo);
  const tiposPermitidos = new Set((config.query && config.query.workItemTypes) || []);
  const tagObrigatoria = origem.tagObrigatoria;

  const resumo = { lidos: lista.length, tipoForaDaLista: 0, semTagObrigatoria: 0, semId: 0, duplicados: 0 };
  const vistos = new Set();
  const items = [];

  for (const item of lista) {
    const f = (item && item.fields) || {};
    const id = f["System.Id"] ?? (item && item.id);
    if (id === undefined || id === null) {
      resumo.semId++;
      continue;
    }
    if (vistos.has(String(id))) {
      resumo.duplicados++;
      continue;
    }
    if (tiposPermitidos.size > 0 && f["System.WorkItemType"] && !tiposPermitidos.has(f["System.WorkItemType"])) {
      resumo.tipoForaDaLista++;
      continue;
    }
    if (tagObrigatoria && !temTag(item, tagObrigatoria)) {
      resumo.semTagObrigatoria++;
      continue;
    }
    vistos.add(String(id));
    items.push(item);
  }

  // Campos que o programa usa e que o arquivo pode não ter (export enxuto).
  const quantos = (campo) => items.filter((i) => i.fields && i.fields[campo] !== undefined && i.fields[campo] !== null && i.fields[campo] !== "").length;
  const campos = {
    "System.CreatedDate": "Data da Inserção das linhas novas (data de criação do card)",
    "System.BoardColumn": "Status pela coluna do board (sem ela o Status sai do State do card)",
    "System.IterationPath": "coluna Sprint",
  };
  const faltando = [];
  for (const [campo, uso] of Object.entries(campos)) {
    if (items.length > 0 && quantos(campo) === 0) faltando.push(`${campo} -> ${uso}`);
  }
  resumo.camposFaltando = faltando;

  return { items, arquivo, resumo };
}

module.exports = { loadOfflineWorkItems };
