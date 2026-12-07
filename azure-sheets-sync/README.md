# azure-sheets-sync

Sincroniza Work Items do Azure DevOps (tag "Livre") com a planilha local
`Backlog Funil de Vendas - BO + PO.xlsx` (sincronizada via OneDrive),
atualizando as abas **LIVRE Oficial** e **Pró ativos** — sem apagar nada que
já esteja lá.

Reaproveita a autenticação/consulta do projeto `Azure-Roadmap_Maker` (o que
já gera o PowerPoint), só que escrevendo direto no `.xlsx` em vez de gerar
slides.

## 1. Instalação

Precisa de **Node.js 18 ou mais novo**.

```bash
npm install
```

## 2. Configurar o token do Azure DevOps

Copie `.env.example` para `.env` e preencha com um Personal Access Token
(permissão de leitura em "Work Items" já basta):

```
AZURE_DEVOPS_PAT=seu_token_aqui
```

No Windows (PowerShell), se preferir não usar `.env`, dá pra exportar direto:

```powershell
$env:AZURE_DEVOPS_PAT = "seu_token_aqui"
```

**Mais fácil ainda:** dê duplo clique em `rodar_sync.bat`. Na primeira vez ele
pede o token e salva permanentemente na sua conta do Windows — nunca fica
escrito em nenhum arquivo dentro da pasta do projeto, e você não precisa
abrir terminal nem digitar comando. Como usa a mesma variável
`AZURE_DEVOPS_PAT`, é o **mesmo token** que o `gerar_roadmap.bat` do projeto
`Azure-Roadmap_Maker` já usa — configurando em um dos dois projetos, o outro
já enxerga.

⚠️ **Nunca preencha o `.env` com o token real se for compartilhar essa pasta
(zipar, subir pro GitHub, mandar por e-mail etc).** O `.gitignore` já
protege contra commit acidental, mas isso não impede de mandar o arquivo
manualmente sem perceber. Prefira sempre o `.bat`.

## 3. `config.json` -- caminho da planilha (`excel.filePath`)

Esse campo aceita dois formatos:

- **Caminho RELATIVO** (o padrão, ex: `"./planilha-teste/arquivo.xlsx"`) --
  sempre resolvido a partir da pasta ONDE O PROJETO ESTÁ, não da pasta em
  que você abriu o terminal ou o `.bat`. Assim, o projeto funciona igual
  não importa se está no Downloads, no `D:\GitHUB\...` ou em qualquer
  outro lugar -- não precisa reescrever o `config.json` toda vez que mudar
  a pasta do projeto de lugar.

  Por padrão já vem apontando pra `./planilha-teste/`, uma pasta dentro do
  próprio projeto (ignorada pelo Git) onde você pode colocar uma CÓPIA da
  planilha real pra testar sem mexer no arquivo oficial do OneDrive. Veja
  o `planilha-teste/LEIA-ME.txt`.

- **Caminho ABSOLUTO** -- quando estiver pronto pra rodar de verdade contra
  o arquivo oficial, troque pelo caminho completo do `.xlsx` dentro da
  pasta do OneDrive, por exemplo:

  ```json
  "filePath": "C:\\Users\\joaoa\\Unidas\\IT Transformação Digital - Backlog Funil de Vendas - BO + PO\\Ongoing - Melhorias Funil de Vendas - Livre.xlsx"
  ```

  (repare nas barras duplas `\\` — é assim que o JSON escreve uma barra
  invertida `\`). Um caminho absoluto sempre é usado do jeito que está
  escrito, ignorando a pasta do projeto.

Todo o resto do `config.json` (DE/PARA de status, nomes das colunas, cadência
de sprint) já reflete o que foi combinado. Os comentários (`_comment...`)
explicam cada bloco — o parser do Node ignora essas chaves, elas são só
documentação.

## 4. Rodar

**Feche a planilha no Excel antes de rodar** (o Windows trava o arquivo pra
escrita enquanto ele está aberto).

```bash
npm run sync
```

O script:
1. Busca no Azure todos os Work Items com a tag `Livre`.
2. Pra cada um, calcula o `Status` da planilha pelas regras combinadas (veja
   `lib/statusMapping.js`).
3. Na aba **LIVRE Oficial**: acha a linha pelo `Nº Azure` e atualiza `Status`,
   `Chamado` e `Resumo Melhoria`. Se o card não existir na planilha, cria uma
   linha nova. Nunca apaga linha.
4. Na aba **Pró ativos**: filtra só os cards com tag `Proativo` ou título
   começando com "Proativo" (tolera aspas/colchetes). Se o card já tem linha
   lá (por `Nº Azure`), só atualiza o `Resumo Melhoria` se o título mudou. Se
   não tem, cria uma linha nova com `Nº Azure`, `Resumo Melhoria` e
   `Solicitante = "Proativo"` — o resto fica em branco pro preenchimento
   manual. Nunca mexe em linhas/colunas já existentes.
5. Antes de salvar, faz uma cópia de segurança do arquivo original
   (`nome-do-arquivo.backup-<data-hora>.xlsx`, na mesma pasta) — assim, se
   algo sair errado, dá pra restaurar na hora.

## Regras de status implementadas (`lib/statusMapping.js`)

Ordem de prioridade — a primeira que bater, vence:

1. **State final do Azure**: `Removed` → `Removido` · `Closed` → `Entregue`
   (esses dois sempre vencem, não importa mais nada).
2. **Tag**: `Pausado` → `Paralisado` · `Bloqueado`/`Blocked` → `Bloqueado` ·
   `RASCUNHO` → `Aguardando Desenvolvimento da História`
3. **Coluna do board, SEM depender da sprint atual** (`byBoardColumnAlways`):
   - `Pronto para GMUD` → `Pronto GMUD`
   - `Priorizar proxima Sprint` → `Priorizado Proxima Sprint`
4. **Coluna do board, só se estiver na sprint atual** (`byBoardColumn`,
   calculada por `sprintCadence`):
   - `Pronto para Desenvolvimento/Spike` → `Na Sprint Atual`
   - `Em Desenvolvimento` → `Em Desenvolvimento`
   - `Em correção (Ambiente QA)` → `QA`
   - `Em testes - Ambiente QA` → `QA`
   - `Em correção (HML)` → `QA` (+ marca `HML` na coluna `OBS`)
5. **State `Resolved`** → `Entregue`, só como ÚLTIMO recurso (se nada acima
   bateu) — de propósito por último: um card pode continuar `Resolved` no
   Azure enquanto passa por várias colunas do board (ex: testes de QA) antes
   de virar `Closed` de verdade; se `Resolved` tivesse prioridade mais alta,
   essas colunas nunca seriam vistas.

Se nenhuma regra bater, o `Status` da linha **não é sobrescrito** — fica como
está (pode ser um status gerenciado manualmente, tipo `Priorizado`,
`Aguardando Refinamento de Negócio` etc).

**Linha já marcada `Removido` na planilha é intocável** — nenhum campo é
atualizado (nem título, nem chamado, nem status), EXCETO se o próprio card
no Azure também estiver com State `Removed` (aí segue o fluxo normal, que
mantém `Removido` e atualiza o título).

**`Nº Azure` em branco ou inválido** (não existe mais no Azure) → `Status`
vira `Backlog` — a menos que a linha já esteja travada como `Removido`
(regra acima).

**Classificação** (`lib/statusMapping.js` → `resolveClassificacao`): olha só
a tag `Bug` ou `Melhoria` (mutuamente exclusivas) e escreve na coluna
`Classificação`.

**Data de corte**: dinâmica, recalculada a cada execução — é sempre a data
mais antiga já presente na coluna `Data da Inserção` da aba LIVRE Oficial.
O valor fixo em `config.json` (`query.cutoffDate`) só é usado como reserva
se essa coluna estiver totalmente vazia.

### Testar as regras sem precisar do Azure nem da planilha real

```
node test-rules.js
```

Roda um teste rápido, todo em memória, cobrindo as regras acima (inclusive
um round-trip real de leitura/escrita `.xlsx` com dropdown, pra checar que a
formatação/validação sobrevive). Útil pra conferir depois de mexer no
`config.json` antes de rodar contra a planilha de verdade.

## O que ainda vale revisar

- **Sprint de referência** (`sprintCadence` no `config.json`) precisa ser
  atualizada de tempos em tempos, senão o cálculo de "sprint atual" desalinha
  — mesma manutenção que o projeto original de PowerPoint já exige.
- Os nomes exatos das colunas do board (`Pronto para Desenvolvimento/Spike`,
  `Em Desenvolvimento`, `Em correção (Ambiente QA)`, `Em correção (HML)`,
  `Pronto para GMUD`) precisam bater **exatamente** (acento, maiúscula etc.)
  com o que está configurado no board do Azure. Se algum dia renomearem uma
  coluna no board, é só ajustar aqui.
- Se quiser rodar automaticamente (ex: 1x por dia), dá pra agendar via Task
  Scheduler do Windows chamando `node sync.js` dentro da pasta do projeto.
- A coluna `Classificação` (`config.json` → `excel.livreColumns.classificacao`)
  precisa bater **exatamente** com o cabeçalho real da planilha (acento
  incluído). Se der erro de "coluna não encontrada", é só ajustar o nome aí.

## Corrupção do arquivo ao salvar (erro de XML no Excel)

Se o Excel já reclamou de "Parte Substituída... erro XML" ao abrir o
arquivo depois do sync: o `lib/excelSheet.js` agora salva de forma
**atômica** (escreve num arquivo temporário e só troca pelo original no
final, em vez de escrever direto em cima do arquivo do OneDrive) e o
`lib/normalize.js` remove caracteres de controle inválidos que às vezes
vêm colados no título/chamado do Azure — as duas causas mais prováveis de
corrupção nesse tipo de arquivo. Isso foi validado com um teste de
round-trip real (leitura → escrita → releitura, com dropdown incluído), mas
não com o arquivo de vocês especificamente (que é bem mais complexo). Se a
planilha real do OneDrive corromper de novo mesmo com essa correção, guarde
o backup gerado (`.backup-<data>.xlsx`, criado automaticamente antes de
cada salvamento) e avise — precisa investigar com o arquivo real.


## Mudanças de 02/12/2026 (planilha nova com colunas Prioridade, Sprint, Responsável, Projeto...)

- **Novo motor de escrita (`lib/xlsxBook.js`)**: o programa não usa mais o ExcelJS pra salvar. Ele edita só as linhas da LIVRE Oficial e da Pró ativos direto no XML; o resto do arquivo (outras abas, estilos, textos, comentários, dropdown de Status, tabela dinâmica) sai byte a byte igual. Isso corrigiu abas trocadas de lugar, datas da Capa virando número e o dropdown de Status sumindo.
- Status do GMUD agora é **"GMUD"** (nome da lista da aba Status) e o catch-all agora é **"Em Desenvolvimento"** ("Na sprint Atual" não existe mais na lista). Ajustável em `config.json -> statusMapping`.
- Card repetido em várias linhas: Status/Chamado/Classificação atualizam em todas; o Resumo só na primeira.
- "N/A", "-" no Nº Azure contam como sem Nº Azure. Chamado já digitado nunca é apagado. Classificação grava "BUG" e não sobrescreve valores manuais (Spike, Pesquisa).
- Data da Inserção de linha nova usa a data de criação no fuso de São Paulo.
- `npm test` roda `test-rules.js`.

## Modo OFFLINE (04/12/2026)

O `rodar_sync.bat` agora roda **offline por padrão**: não pede token e não conecta no Azure. Ele lê o `sync-planilha-LIVRE.json` (mesma pasta do `.bat`) — ou você **arrasta outro `.json` em cima do `.bat`**. Para consultar o Azure de verdade, use o `rodar_sync_online.bat`.

Linha de comando: `node sync.js` (usa `config.json -> origem.modo`), `node sync.js --offline [arquivo.json]`, `node sync.js arquivo.json`, `node sync.js --online`.

O JSON exportado **não traz** a coluna do board, a data de criação nem o Chamado, então no modo offline:
- **Status** vem do State do card quando não há coluna do board: `Closed -> Entregue`, `Resolved -> GMUD`, `Refined/Refinement -> Backlog`, `Active` -> Em Desenvolvimento (ou Em Análise Técnica TI com a tag, ou Backlog se estiver na raiz do projeto). Configurável em `statusMapping.stateFallback`.
- Card **finalizado** (Entregue/GMUD) agora vence a regra "Iteration Path na raiz = Backlog" (valia também online).
- **Data da Inserção** de linha nova = hoje (`origem.dataInsercaoSemCriacao`: "hoje" ou "vazio"). A data de corte usa a data de fechamento quando não há data de criação.
- **Chamado** não é tocado (o arquivo não tem).
- Nº Azure da planilha que **não está no arquivo** fica como está (o arquivo pode ser parcial). Para o comportamento antigo, `origem.marcarForaDoArquivoComoBacklog: true`.
- Cards sem a tag "Livre" e tipos fora de `query.workItemTypes` são filtrados como na consulta online.
- Classificação só é gravada na primeira linha de um card repetido, e não é decidida quando o card tem as duas tags (Bug e Melhoria).

## Regras do sync (versão final de 04/12/2026)

Origem dos dados: Azure (online) ou o JSON exportado (offline). Abas: **LIVRE Oficial** (todos os cards) e **Pró ativos** (só os proativos; um proativo vai para as duas abas).

**Linhas já existentes** (achadas pelo Nº Azure):
- Status **Entregue**: nada muda — exceto a coluna **Sprint** (`statusMapping.congeladosAtualizamSprint`).
- **Sem Nº Azure**: nada muda na linha.
- **Sprint** = número da sprint do Iteration Path do card, em qualquer status.
- **Resumo Melhoria** = título do Azure, sempre que mudou (num card repetido em várias linhas, só na primeira: `resumoEmLinhasRepetidas`).
- **Chamado** = nº `C2600-00000` que estiver no título. BUG sem nº no título e com a célula vazia recebe "Proativo".
- **Data da Inserção** em branco = data de criação do card.
- Status (só valores que o programa controla, nunca um status manual da BO) e Classificação (Melhoria/BUG pelas tags; Spike/Pesquisa ficam) seguem o Azure.

**Card do Azure que não está na planilha**: vira linha nova logo abaixo da última. Data da Inserção = criação do card, Solicitante = Funil, Área = Funil, Status pela coluna do board, Classificação pelas tags Bug/Melhoria, Chamado como acima, Sprint pelo Iteration Path. Projeto, Prioridade, Responsável etc. ficam em branco.

**Para o modo offline funcionar por completo, o JSON precisa ter** `System.CreatedDate` (data de criação) e `System.BoardColumn` (coluna do board). O programa avisa no log quando faltam.

## Atualização de 05/12/2026

- **Extração pelo navegador:** `script_console_offline_sync-planilha.js` (F12 logado no Azure -> Console -> colar). Gera o `sync-planilha-LIVRE.json` só com os campos que o sync usa: Id, Title, WorkItemType, State, Tags, IterationPath, BoardColumn, CreatedDate e ClosedDate. Tem outro nome que o `workitems-LIVRE.json` do roadmap para um não sobrescrever o outro.
- **Data da Inserção** das linhas novas = data de criação do card no Azure (`System.CreatedDate`, no fuso de São Paulo). Também é preenchida em linha existente com a data em branco, inclusive Entregue (`statusMapping.congeladosPreencheDataVazia`).
- **Nº Azure não se repete na aba** (`config.json -> duplicados`): linhas repetidas com o mesmo Resumo são consolidadas: a primeira linha do card é mantida (recebe o que só as repetidas tinham, ex. Chamado) e as demais são **esvaziadas** — a linha em branco fica no lugar porque apagar a linha no Excel deslocaria comentários, hiperlinks, filtro e formatação. Para removê-las, filtre "Resumo Melhoria" por (Vazias) e exclua. Se o Resumo diferir (histórias diferentes do mesmo card), só avisa no log. `duplicados.acao: "avisar"` só lista, sem mexer.
- Linha nova sempre entra **logo abaixo da última linha com dados** (não ocupa buracos).
