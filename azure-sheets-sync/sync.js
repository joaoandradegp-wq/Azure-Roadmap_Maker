// sync.js
// REESCRITO em 28/08/2026 -- fluxo simplificado, seguindo a lista de regras
// definida do zero (ver mensagem original, resumida nos comentários abaixo).
//
// Entrypoint único: busca os Work Items no Azure DevOps, aplica as regras de
// status/proativo, e atualiza a planilha local (.xlsx no OneDrive).
//
// Uso:
//   node sync.js                              -> usa config.json -> origem.modo
//   node sync.js --offline [arquivo.json]     -> lê o JSON exportado (sem token, sem internet)
//   node sync.js arquivo.json                 -> idem (atalho: .json = offline)
//   node sync.js --online                     -> consulta o Azure DevOps
//
// Só o modo online exige a variável de ambiente AZURE_DEVOPS_PAT.

const path = require("path");
const config = require("./config.json");
const { loadOfflineWorkItems } = require("./lib/offlineSource");
const { normalizeWorkItem } = require("./lib/normalize");
const { resolveStatus, resolveClassificacao, podeAtualizarStatus, podeAtualizarClassificacao } = require("./lib/statusMapping");
const { isProativo } = require("./lib/proativo");
const { isIgnoredCard } = require("./lib/cardFilters");
const {
  readHeaderMap,
  assertColumns,
  normalizeAzureId,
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
} = require("./lib/excelSheet");

/** Lê --online / --offline [arquivo] / arquivo.json da linha de comando. */
function lerArgumentos(argv) {
  const out = { modo: null, arquivo: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--online") out.modo = "online";
    else if (a === "--offline") {
      out.modo = "offline";
      if (argv[i + 1] && !argv[i + 1].startsWith("--")) out.arquivo = argv[++i];
    } else if (/\.json$/i.test(a)) {
      out.modo = "offline";
      out.arquivo = a;
    }
  }
  return out;
}
const args = lerArgumentos(process.argv.slice(2));
const modoOffline = (args.modo || (config.origem && config.origem.modo) || "online") === "offline";

function log(msg) {
  console.log(`[sync] ${msg}`);
}

// excel.filePath no config.json pode ser um caminho ABSOLUTO (ex: o endereço
// oficial na pasta do OneDrive) ou um caminho RELATIVO — nesse caso, é
// resolvido a partir da pasta do próprio projeto (onde este arquivo está),
// não da pasta em que o terminal/`.bat` foi aberto. Isso permite testar com
// uma cópia local da planilha (ex: "./planilha-teste/arquivo.xlsx") antes de
// apontar pro endereço oficial definitivo, e continua funcionando não
// importa em qual pasta o projeto inteiro for colocado (Downloads, GitHub
// local, etc.) — sem precisar reescrever o config.json toda vez que o
// projeto mudar de lugar.
const excelFilePath = path.isAbsolute(config.excel.filePath)
  ? config.excel.filePath
  : path.join(__dirname, config.excel.filePath);

function parseCutoffDateFromConfig(config) {
  const raw = config.query && config.query.cutoffDate;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Sem System.CreatedDate (JSON offline): hoje, ou vazio se config.origem.dataInsercaoSemCriacao = "vazio". */
function dataInsercaoFallback() {
  const modo = (config.origem && config.origem.dataInsercaoSemCriacao) || "hoje";
  return modo === "hoje" ? new Date() : null;
}

/** Data de criação do card -> só a DATA (meia-noite UTC) no fuso do Brasil, igual às datas já digitadas na planilha. */
function soData(date, timeZone) {
  if (!date) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(date)
    .split("-")
    .map(Number);
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
}

/** Avisa se algum Status que o programa escreve não existe na lista da aba "Status" (o dropdown rejeitaria). */
async function avisarStatusForaDaLista(workbook) {
  const lista = await readStatusList(workbook, config.excel.statusValidation);
  if (lista.length === 0) return;
  const m = config.statusMapping || {};
  const escreve = new Set((m.managedStatuses || []).filter((v) => v !== "Pronto GMUD" && v !== "Na sprint Atual")); // legado
  const faltando = [...escreve].filter((s) => !lista.includes(s));
  if (faltando.length > 0) {
    log(`ATENÇÃO: estes Status que o programa escreve NÃO estão na aba "Status" da planilha: ${faltando.join(", ")}.`);
  }
}

/**
 * Data de corte DINÂMICA (regra 1, ajustada em 28/08/2026): a data mais
 * antiga já presente na coluna "Data da Inserção" (coluna B) da aba
 * LIVRE Oficial, mas só CONTANDO datas a partir de `query.cutoffMinYear`
 * (config.json, default 2026) — datas de 2025 (lixo antigo da planilha)
 * são ignoradas nesse cálculo, senão a data de corte volta lá pra trás e
 * enche a planilha de card antigo de novo. Recalculado a cada execução.
 * Se não sobrar nenhuma data válida (>= cutoffMinYear), cai no valor fixo
 * do config (fallback).
 */
function computeDynamicCutoffDate(worksheet, headerRow, dataInsercaoCol, config) {
  if (!dataInsercaoCol) return parseCutoffDateFromConfig(config);

  const minYear = (config.query && config.query.cutoffMinYear) || null;

  let earliest = null;
  for (let r = headerRow + 1; r <= worksheet.rowCount; r++) {
    if (isRowEmpty(worksheet, r)) continue;
    const raw = worksheet.peekRow(r).getCell(dataInsercaoCol).value;
    if (!raw) continue;
    const d = raw instanceof Date ? raw : new Date(raw);
    if (Number.isNaN(d.getTime())) continue;
    if (minYear && d.getUTCFullYear() < minYear) continue; // ignora "lixo" de anos anteriores
    if (!earliest || d < earliest) earliest = d;
  }

  return earliest || parseCutoffDateFromConfig(config);
}

/** true se o item pode ser usado pra CRIAR uma linha nova (respeita a data de corte quando ela existe e o item tem createdDate). */
function passesCutoff(item, cutoffDate) {
  if (!cutoffDate) return true;
  if (item.createdDate) return item.createdDate >= cutoffDate;
  // Sem data de criação (JSON offline): um card nunca é fechado ANTES de ser
  // criado, então se foi fechado antes da data de corte, foi criado antes também.
  if (item.closedDate) return item.closedDate >= cutoffDate;
  return true; // sem nenhuma data conhecida, não bloqueia a criação
}

/**
 * Regras 2 e 3: para cada card retornado pelo Azure (já filtrado pela tag
 * "Livre" na própria WIQL, ver config.json -> query.extraWiqlWhere),
 * localiza a linha correspondente pelo "Nº Azure" e atualiza
 * Resumo Melhoria / Chamado / Classificação / Status, ou cria uma linha
 * nova (regra 4) se o card ainda não estiver na planilha.
 *
 * O Status só é sobrescrito se a célula já estava vazia OU já continha um
 * dos "managedStatuses" -- nunca em cima de um valor que a BO colocou
 * manualmente (podeAtualizarStatus, ver lib/statusMapping.js).
 */
/** Nº Azure repetido na aba -> consolida (ver config.duplicados) e registra no log. */
function tratarDuplicados(worksheet, sheetName, headerRow, headerMap, azureCol, resumoCol) {
  const cfg = config.duplicados || {};
  const apenasAvisar = cfg.acao === "avisar";
  const r = consolidarDuplicados(worksheet, headerRow, headerMap[azureCol], headerMap[resumoCol], {
    somenteSeResumoIgual: cfg.somenteSeResumoIgual !== false,
    apenasAvisar,
  });
  if (r.limpas.length > 0) {
    const detalhe = r.limpas.map((d) => `Nº ${d.azure}: linha ${d.linha} (igual à ${d.mantida})`).join("; ");
    log(
      `${sheetName}: ${r.limpas.length} linha(s) com Nº Azure REPETIDO ${apenasAvisar ? "encontrada(s) (só aviso)" : "esvaziada(s) — a primeira linha do card foi mantida"}: ${detalhe}.`
    );
    if (!apenasAvisar) log(`${sheetName}: as linhas esvaziadas ficam em branco; para removê-las, filtre a coluna "${resumoCol}" por (Vazias) e exclua as linhas.`);
  }
  if (r.divergentes.length > 0) {
    log(
      `${sheetName}: ATENÇÃO — ${r.divergentes.length} Nº Azure repetido(s) com Resumo DIFERENTE (histórias distintas do mesmo card), não mexi: ` +
        r.divergentes.map((d) => `${d.azure} (linhas ${d.linhas.join(", ")})`).join("; ") + "."
    );
  }
  return r;
}

async function syncLivreOficial(workbook, items) {
  const sheetName = config.excel.sheets.livre;
  const worksheet = await workbook.getWorksheet(sheetName);
  if (!worksheet) throw new Error(`Aba "${sheetName}" não encontrada no arquivo.`);

  const headerRow = config.excel.headerRow;
  const cols = config.excel.livreColumns;
  const headerMap = readHeaderMap(worksheet, headerRow);
  assertColumns(
    headerMap,
    Object.values(cols).filter((v) => typeof v === "string" && v),
    sheetName
  );

  const cutoffDate = computeDynamicCutoffDate(
    worksheet,
    headerRow,
    cols.dataInsercao && headerMap[cols.dataInsercao],
    config
  );
  if (cutoffDate) {
    log(`Data de corte (mais antiga já na coluna "${cols.dataInsercao}"): ${cutoffDate.toISOString().slice(0, 10)}.`);
  }

  // Nº Azure não pode se repetir (feito DEPOIS de calcular a data de corte, que olha as datas existentes).
  tratarDuplicados(worksheet, sheetName, headerRow, headerMap, cols.azureId, cols.resumo);

  const colors = (config.statusMapping && config.statusMapping.colors) || {};
  const statusListFormula = await computeStatusListFormula(workbook, config.excel.statusValidation);
  await avisarStatusForaDaLista(workbook);
  const novaLinhaCfg = config.excel.novaLinha || {};
  const newRowNumbers = [];
  const criadosNestaRodada = new Set();
  // TODOS os itens entram aqui (inclusive os ignorados pelo cardFilters) --
  // (linhas cujo Nº Azure não veio do Azure, ou cujo card é ignorado pelo
  // cardFilters, ficam exatamente como estavam).
  const itemsById = new Map(items.map((item) => [String(item.id), item]));

  const stats = {
    atualizadas: 0, criadas: 0, statusIgnorado: 0, forCutoff: 0, ignoradosPeloFiltro: 0,
    congeladas: 0, sprintAtualizada: 0, resumoAtualizado: 0, chamadoAtualizado: 0, dataPreenchida: 0,
  };

  for (const item of items) {
    if (isIgnoredCard(item, config)) {
      stats.ignoradosPeloFiltro++;
      continue;
    }

    const { status } = resolveStatus(item, config);
    const classificacao = resolveClassificacao(item, config);
    // A planilha tem o MESMO card em várias linhas (histórias diferentes do
    // mesmo Nº Azure). Status/Chamado/Classificação valem pro card inteiro,
    // então atualizamos TODAS as linhas; o Resumo (texto de cada linha) só
    // na primeira, pra não apagar o texto próprio das outras.
    const existingRows = findRowsByAzureId(worksheet, headerMap[cols.azureId], headerRow, item.id);
    if (existingRows.length === 0 && criadosNestaRodada.has(String(item.id))) continue; // nunca cria o mesmo Nº Azure duas vezes

    if (existingRows.length > 0) {
      const mapping = config.statusMapping || {};
      const congelados = new Set(mapping.statusCongelados || []);
      const colSprint = cols.sprint && headerMap[cols.sprint];
      const colData = cols.dataInsercao && headerMap[cols.dataInsercao];

      existingRows.forEach((existingRow, idx) => {
        const statusAtual = String(existingRow.getCell(headerMap[cols.status]).value || "").trim();

        // Sprint (Iteration Path): atualiza em QUALQUER status, inclusive Entregue.
        const sprintOk = !congelados.has(statusAtual) || mapping.congeladosAtualizamSprint !== false;
        if (colSprint && sprintOk && item.sprintIteration !== null && item.sprintIteration !== undefined) {
          const cell = existingRow.getCell(colSprint);
          if (Number(cell.value) !== item.sprintIteration || cell.value === null) {
            cell.value = item.sprintIteration;
            stats.sprintAtualizada++;
          }
        }

        // Linha ENTREGUE: nada mais muda (só uma Data da Inserção EM BRANCO é preenchida).
        if (congelados.has(statusAtual)) {
          if (mapping.congeladosPreencheDataVazia !== false && colData && item.createdDate) {
            const dc = existingRow.getCell(colData);
            if (dc.value === null || dc.value === "") {
              dc.value = soData(item.createdDate, novaLinhaCfg.timeZone);
              stats.dataPreenchida++;
            }
          }
          stats.congeladas++;
          return;
        }

        // Resumo Melhoria = título do Azure, sempre que mudou (só na 1ª linha de um card repetido).
        if (idx === 0 || mapping.resumoEmLinhasRepetidas === true) {
          const resumoCell = existingRow.getCell(headerMap[cols.resumo]);
          if (String(resumoCell.value || "").trim() !== item.title) {
            resumoCell.value = item.title;
            stats.resumoAtualizado++;
          }
        }

        // Chamado: nº "C2600-00000" do título. Sem nº e card BUG -> "Proativo" (só se a célula estiver vazia).
        const chamadoCell = existingRow.getCell(headerMap[cols.chamado]);
        if (item.chamado) {
          if (String(chamadoCell.value || "").trim() !== item.chamado) {
            chamadoCell.value = item.chamado;
            stats.chamadoAtualizado++;
          }
        } else if (classificacao === "BUG" && mapping.chamadoBugSemNumero && String(chamadoCell.value || "").trim() === "") {
          chamadoCell.value = mapping.chamadoBugSemNumero;
          stats.chamadoAtualizado++;
        }

        // Data da Inserção em branco -> data de criação do card no Azure.
        if (colData && item.createdDate) {
          const dataCell = existingRow.getCell(colData);
          if (dataCell.value === null || dataCell.value === "") {
            dataCell.value = soData(item.createdDate, novaLinhaCfg.timeZone);
            stats.dataPreenchida++;
          }
        }

        // Status conforme o Azure (só sobrescreve valores que o programa controla; nunca um status manual da BO).
        if (status && podeAtualizarStatus(existingRow.getCell(headerMap[cols.status]).value, config)) {
          if (statusAtual !== status) stats.atualizadas++;
          existingRow.getCell(headerMap[cols.status]).value = status;
          applyStatusListValidation(worksheet, headerMap[cols.status], existingRow.number, statusListFormula);
        } else {
          stats.statusIgnorado++;
        }

        // Classificação só na PRIMEIRA linha do card (as repetidas são histórias diferentes).
        if (idx === 0 && cols.classificacao && headerMap[cols.classificacao] && classificacao) {
          const clsCell = existingRow.getCell(headerMap[cols.classificacao]);
          if (podeAtualizarClassificacao(clsCell.value, config)) clsCell.value = classificacao;
        }
      });
    } else {
      if (!passesCutoff(item, cutoffDate)) {
        stats.forCutoff++;
        continue;
      }

      // Regra 4: linha nova -- Data da Inserção = data de criação do card,
      // Área = "Funil", e se tiver tag "Proativo", Solicitante = "Proativo".
      const values = {
        [headerMap[cols.azureId]]: item.id,
        [headerMap[cols.resumo]]: item.title,
        };
      if (item.chamado) values[headerMap[cols.chamado]] = item.chamado;
      else if (classificacao === "BUG" && (config.statusMapping || {}).chamadoBugSemNumero) {
        values[headerMap[cols.chamado]] = config.statusMapping.chamadoBugSemNumero;
      }
      if (cols.sprint && headerMap[cols.sprint] && item.sprintIteration !== null && item.sprintIteration !== undefined) {
        values[headerMap[cols.sprint]] = item.sprintIteration;
      }
      if (status) values[headerMap[cols.status]] = status;
      if (cols.classificacao && headerMap[cols.classificacao] && classificacao) {
        values[headerMap[cols.classificacao]] = classificacao;
      }
      if (cols.dataInsercao && headerMap[cols.dataInsercao]) {
        const dataIns = soData(item.createdDate || dataInsercaoFallback(), novaLinhaCfg.timeZone);
        if (dataIns) values[headerMap[cols.dataInsercao]] = dataIns;
      }
      if (cols.area && headerMap[cols.area] && novaLinhaCfg.area) {
        values[headerMap[cols.area]] = novaLinhaCfg.area;
      }
      if (cols.solicitante && headerMap[cols.solicitante] && novaLinhaCfg.solicitante) {
        values[headerMap[cols.solicitante]] = novaLinhaCfg.solicitante;
      }

      const newRow = appendStyledRow(worksheet, headerRow, values);

      if (status) {
        applyStatusListValidation(worksheet, headerMap[cols.status], newRow.number, statusListFormula);
      }

      newRowNumbers.push(newRow.number);
      criadosNestaRodada.add(String(item.id));
      stats.criadas++;
    }
  }

  // Cor das linhas novas: uma regra de formatação condicional só pra elas,
  // nunca mexendo em estilo de célula já existente (ver comentário na função).
  addStatusColorRuleForNewRows(worksheet, headerMap[cols.status], newRowNumbers, colors);

  log(
    `LIVRE Oficial: ${stats.criadas} linha(s) criada(s); ${stats.congeladas} linha(s) Entregue sem mudança; ` +
      `Sprint atualizada em ${stats.sprintAtualizada}, Resumo em ${stats.resumoAtualizado}, Chamado em ${stats.chamadoAtualizado}, ` +
      `Status em ${stats.atualizadas}, Data da Inserção preenchida em ${stats.dataPreenchida}. ` +
      `${stats.statusIgnorado} com Status manual da BO preservado, ` +
      `${stats.forCutoff} ignorada(s) por serem anteriores à data de corte, ` +
      `${stats.ignoradosPeloFiltro} ignorado(s) pelo filtro de card (tag/título "Barramento" ou tipo diferente de "${
        (config.cardFilters && config.cardFilters.onlyWorkItemType) || "User Story"
      }").`
  );

  return { worksheet, headerRow, headerMap, cols, cutoffDate, itemsById, statusListFormula };
}

async function syncProativos(workbook, items, cutoffDate) {
  const sheetName = config.excel.sheets.proativos;
  const worksheet = await workbook.getWorksheet(sheetName);
  if (!worksheet) throw new Error(`Aba "${sheetName}" não encontrada no arquivo.`);

  const headerRow = config.excel.headerRow;
  const cols = config.excel.proativosColumns;
  const headerMap = readHeaderMap(worksheet, headerRow);
  assertColumns(headerMap, Object.values(cols), sheetName);

  // Colunas opcionais (se existirem na aba): Status, Chamado, Data da Inserção.
  const opt = config.excel.proativosColumnsOpcionais || {};
  const colStatus = opt.status && headerMap[opt.status];
  const colChamado = opt.chamado && headerMap[opt.chamado];
  const colData = opt.dataInsercao && headerMap[opt.dataInsercao];
  const congelados = new Set((config.statusMapping || {}).statusCongelados || []);
  const tz = (config.excel.novaLinha || {}).timeZone;

  tratarDuplicados(worksheet, sheetName, headerRow, headerMap, cols.azureId, cols.resumo);

  const proativos = items.filter((item) => isProativo(item, config) && !isIgnoredCard(item, config));

  const stats = { atualizadas: 0, criadas: 0, semMudanca: 0, forCutoff: 0, congeladas: 0 };

  for (const item of proativos) {
    const existingRow = findRowsByAzureId(worksheet, headerMap[cols.azureId], headerRow, item.id)[0];
    const classificacao = resolveClassificacao(item, config);

    if (existingRow) {
      // Linha Entregue: nada muda.
      if (colStatus && congelados.has(String(existingRow.getCell(colStatus).value || "").trim())) {
        stats.congeladas++;
        continue;
      }
      let mudou = false;
      const resumoCell = existingRow.getCell(headerMap[cols.resumo]);
      if (String(resumoCell.value || "").trim() !== item.title) {
        resumoCell.value = item.title;
        mudou = true;
      }
      if (colChamado && item.chamado) {
        const ch = existingRow.getCell(colChamado);
        if (String(ch.value || "").trim() !== item.chamado) {
          ch.value = item.chamado;
          mudou = true;
        }
      }
      if (colData && item.createdDate) {
        const dc = existingRow.getCell(colData);
        if (dc.value === null || dc.value === "") {
          dc.value = soData(item.createdDate, tz);
          mudou = true;
        }
      }
      if (mudou) stats.atualizadas++;
      else stats.semMudanca++;
    } else {
      if (!passesCutoff(item, cutoffDate)) {
        stats.forCutoff++;
        continue;
      }

      const values = {
        [headerMap[cols.azureId]]: item.id,
        [headerMap[cols.resumo]]: item.title,
        [headerMap[cols.solicitante]]: "Proativo",
      };
      if (colData) {
        const d = soData(item.createdDate || dataInsercaoFallback(), tz);
        if (d) values[colData] = d;
      }
      if (colChamado) {
        if (item.chamado) values[colChamado] = item.chamado;
        else if (classificacao === "BUG" && (config.statusMapping || {}).chamadoBugSemNumero) {
          values[colChamado] = config.statusMapping.chamadoBugSemNumero;
        }
      }
      if (colStatus) {
        const { status } = resolveStatus(item, config);
        if (status) values[colStatus] = status;
      }
      appendStyledRow(worksheet, headerRow, values);
      stats.criadas++;
    }
  }

  log(
    `Pró ativos: ${proativos.length} card(s) proativo(s) no Azure — ${stats.criadas} linha(s) criada(s), ` +
      `${stats.atualizadas} atualizada(s), ${stats.semMudanca} sem mudança, ${stats.congeladas} Entregue sem mudança, ` +
      `${stats.forCutoff} ignorada(s) por serem anteriores à data de corte.`
  );
}

async function main() {
  if (config.excel.filePath.includes("NOME_DO_ARQUIVO")) {
    throw new Error(
      "Preencha o caminho completo do arquivo em config.json -> excel.filePath (falta o nome do arquivo .xlsx)."
    );
  }

  let rawItems;
  if (modoOffline) {
    const { items: lidos, arquivo, resumo } = loadOfflineWorkItems(config, args.arquivo);
    rawItems = lidos;
    log(`MODO OFFLINE -- lendo ${arquivo} (sem conexão com o Azure).`);
    log(
      `${resumo.lidos} work item(s) no arquivo; ${lidos.length} valem (` +
        `${resumo.tipoForaDaLista} de tipo fora da lista, ${resumo.semTagObrigatoria} sem a tag "${(config.origem || {}).tagObrigatoria}", ` +
        `${resumo.duplicados} repetido(s)).`
    );
    for (const f of resumo.camposFaltando || []) log(`AVISO: o arquivo não tem o campo ${f}.`);
  } else {
    log("Buscando work items no Azure DevOps...");
    const { fetchWorkItems } = require("./lib/azureClient"); // só carrega no modo online
    rawItems = await fetchWorkItems(config);
  }
  const items = rawItems.map((raw) => normalizeWorkItem(raw, config.fields));
  log(`${items.length} work item(s) com a tag "Livre" para processar.`);

  log(`Abrindo planilha: ${excelFilePath}`);
  const writableSheetNames = [config.excel.sheets.livre, config.excel.sheets.proativos];
  const workbook = await openWorkbook(excelFilePath, config.excel.makeBackup, writableSheetNames);

  const { worksheet, headerRow, headerMap, cols, itemsById, statusListFormula } = await syncLivreOficial(
    workbook,
    items
  );

  const cutoffDate = computeDynamicCutoffDate(worksheet, headerRow, cols.dataInsercao && headerMap[cols.dataInsercao], config);
  await syncProativos(workbook, items, cutoffDate);

  await saveWorkbook(workbook, excelFilePath);
  log("Planilha salva com sucesso.");
}

main().catch((err) => {
  console.error(`[sync] ERRO: ${err.message}`);
  process.exitCode = 1;
});
