// F12 logado no Azure, dentro de "Board" -> aba Console -> cole o script.
// Gera o arquivo que o azure-sheets-sync lê no modo offline (sync-planilha-LIVRE.json).
// Só traz os campos que o sync usa de verdade.

(async () => {
  const ORG = "UnidasLocadoras";
  const PROJECT = "Projeto Funil de Vendas Ongoing";
  const API = "7.1";

  const TAG = "Livre";             // mesma tag do config.json -> query.extraWiqlWhere
  const INCLUIR_REMOVIDOS = true;  // true = traz State "Removed" (viram Cancelado na planilha) | false = exclui
  const DESDE = "";                // opcional, ex.: "2026-01-01". Vazio = sem filtro (o sync aplica a própria data de corte)
  const TIPOS = ["Feature", "User Story", "Tech Story", "Sustentação", "Administrativo"];

  const ARQUIVO = "sync-planilha-LIVRE.json";

  // Campos que o sync usa:
  //  - Id, Title ............ Nº Azure e "Resumo Melhoria" (o nº de chamado C2600-00000 sai do título)
  //  - WorkItemType, Tags ... filtros (User Story / Barramento), proativo, Bug/Melhoria, Bloqueado...
  //  - State, BoardColumn ... Status da planilha (Entregue, GMUD, Em Desenvolvimento...)
  //  - IterationPath ........ coluna Sprint
  //  - CreatedDate .......... "Data da Inserção" das linhas novas (ou em branco)
  //  - ClosedDate ........... apoio à data de corte
  const FIELDS = [
    "System.Id", "System.Title", "System.WorkItemType", "System.State", "System.Tags",
    "System.IterationPath", "System.BoardColumn",
    "System.CreatedDate", "Microsoft.VSTS.Common.ClosedDate",
  ];

  const base = `https://dev.azure.com/${ORG}/${encodeURIComponent(PROJECT)}/_apis`;
  const tipos = TIPOS.map((t) => `'${t}'`).join(", ");
  const wiql =
    `SELECT [System.Id] FROM WorkItems WHERE [System.WorkItemType] IN (${tipos}) ` +
    `AND [System.AreaPath] UNDER '${PROJECT}' ` +
    `AND [System.Tags] CONTAINS '${TAG}'` +
    (INCLUIR_REMOVIDOS ? "" : ` AND [System.State] <> 'Removed'`) +
    (DESDE ? ` AND [System.CreatedDate] >= '${DESDE}'` : "") +
    ` ORDER BY [System.Id]`;

  async function chamar(url, opts) {
    const res = await fetch(url, { credentials: "include", ...opts });
    const txt = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`);
    try { return JSON.parse(txt); }
    catch { throw new Error("Resposta não é JSON (sessão expirada ou página de login). Recarregue a página e tente de novo."); }
  }

  console.log(`Rodando WIQL (tag "${TAG}")...`);
  const q = await chamar(`${base}/wit/wiql?api-version=${API}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: wiql }),
  });
  const ids = (q.workItems || []).map((w) => w.id);
  console.log(`${ids.length} work item(s) encontrados. Buscando detalhes...`);

  const itens = [];
  for (let i = 0; i < ids.length; i += 200) {
    const lote = ids.slice(i, i + 200);
    const d = await chamar(
      `${base}/wit/workitems?ids=${lote.join(",")}&fields=${FIELDS.join(",")}&api-version=${API}`
    );
    itens.push(...(d.value || []));
  }

  const tem = (campo) => itens.filter((x) => x.fields && x.fields[campo]).length;
  console.log(`${tem("System.CreatedDate")} de ${itens.length} vieram com System.CreatedDate.`);
  console.log(`${tem("System.BoardColumn")} de ${itens.length} vieram com System.BoardColumn.`);
  console.log(`${tem("System.IterationPath")} de ${itens.length} vieram com System.IterationPath.`);

  const blob = new Blob([JSON.stringify(itens, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = ARQUIVO;
  document.body.appendChild(a);
  a.click();
  a.remove();
  console.log(`Pronto: ${itens.length} item(s) salvos em ${ARQUIVO}`);
})();
