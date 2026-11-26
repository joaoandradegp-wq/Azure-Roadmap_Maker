<h1 align="center">📊 Azure Roadmap Maker</h1>

<p align="center">
O Azure Roadmap Maker automatiza a geração de roadmaps a partir de Work Items do Azure DevOps e cria apresentações de Status Report em PowerPoint. Permite selecionar produtos, sprints, template de apresentação e regras para inclusão de bugs, consultar dados online ou utilizar arquivos JSON locais, facilitando o acompanhamento de demandas, prazos e entregas.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Status-Em%20Evolução-brightgreen">
  <img src="https://img.shields.io/badge/Plataforma-Node.js-green">
  <img src="https://img.shields.io/badge/Fonte-Azure%20DevOps-blue">
  <img src="https://img.shields.io/badge/Saída-PowerPoint-orange">
  <img src="https://img.shields.io/badge/Idioma-PT--BR-purple">
</p>

---

## ✨ Funcionalidades

<table style="border: none; border-collapse: collapse;">
<tr>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### ☁️ CONEXÃO COM AZURE DEVOPS

Consulta Work Items diretamente no Azure DevOps usando a organização, o projeto e os filtros configurados para cada produto.

<br><br>
</td>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 📊 ROADMAP EM POWERPOINT

Gera uma apresentação com a linha do tempo das demandas, prazos e status, dividindo o conteúdo em várias páginas quando necessário.

<br>
</td>
</tr>
<tr>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 🎛️ SELEÇÃO DE PRODUTO E SPRINTS

Permite escolher o produto entre os configurados no `config.json`, além de filtrar uma ou mais sprints para montar o relatório desejado.

<br><br>
</td>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 🏷️ FILTRO DE BUGS E TAGS

Permite incluir ou excluir itens com a tag `Bug`. Demandas marcadas como `RASCUNHO` não são exibidas no roadmap.

<br>
</td>
</tr>
<tr>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 📴 GERAÇÃO OFFLINE

Utiliza arquivos JSON exportados anteriormente para gerar o relatório sem consultar o Azure DevOps durante a execução.

<br><br>
</td>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 🚦 INDICADORES DE STATUS E PRAZO

Organiza as demandas com indicadores visuais de andamento, risco, atraso, pausa e conclusão, facilitando a leitura do relatório.

<br>
</td>
</tr>
<tr>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 🎨 DOIS TEMPLATES DE POWERPOINT

Escolha entre o template atual e um template novo, a cada execução. O template atual continua intacto; o novo gera o roadmap em uma tabela com barras de período, ícones de entrega e coluna de highlights.

<br>
</td>
<td width="50%" valign="top" style="border: none; padding: 15px;">

#### 🖥️ MENU INTERATIVO

O `execute.bat` guia a execução com escolhas numeradas: modo (online ou offline), produto e template. Nada precisa ser digitado por extenso.

<br>
</td>
</tr>
</table>

---

## 🚀 Como executar

Execute o `execute.bat` e responda às perguntas na ordem:

| Etapa | Opções |
|---|---|
| **Modo** | `1` Online (busca no Azure DevOps com o PAT) · `2` Offline (lê o JSON local) |
| **Produto** | `1`, `2` ou `3`, conforme a ordem exibida no menu |
| **Template** | `1` Atual · `2` Novo |

Depois disso, o programa pergunta se deseja incluir itens com a tag `Bug` e quais sprints exportar (quando essas opções não são informadas por parâmetro).

Também é possível executar diretamente pelo terminal:

```bash
node azure.js --offline --produto=PRODUTO --template=2
```

---

## ⚙️ Configuração

<details>
<summary><b>☁️ Conexão com o Azure DevOps</b></summary>
  
#### 1. Configure o arquivo

Copie `config.example.json` para `config.json` e mantenha a estrutura do arquivo de exemplo.

No bloco `azure`, configure:

| Campo | Descrição |
|---|---|
| `organization` | Nome da organização do Azure DevOps |
| `patEnvVar` | Nome da variável de ambiente que armazenará o token |

O arquivo também deve conter um bloco para cada produto dentro de `products`. Para cada produto, configure o projeto, o `areaPath`, os tipos de Work Item, as condições adicionais da consulta e o título do relatório.

#### 2. Configure o token de acesso

Crie um Personal Access Token (PAT) no Azure DevOps com permissão de leitura de Work Items. Não coloque o token diretamente no `config.json`.

No PowerShell, para usar o token apenas na janela atual:

```powershell
$env:AZURE_DEVOPS_PAT="seu_token_aqui"
```

Para salvar a variável no perfil do Windows:

```powershell
setx AZURE_DEVOPS_PAT "seu_token_aqui"
```

Após usar `setx`, abra um novo terminal. O nome da variável deve corresponder ao valor configurado em `azure.patEnvVar`. O `execute.bat` também pede o token quando a variável não existe e o salva automaticamente.

#### 3. Execute o programa

```bash
execute.bat
```

ou, diretamente:

```bash
node azure.js
```

</details>

<b>🏷️ Tags e filtros</b>

| Tag ou opção | Comportamento |
|---|---|
| `Bug` | Pode ser incluída ou excluída na execução. No modo online, a consulta do produto precisa permitir esse filtro. |
| `RASCUNHO` | Itens com essa tag não aparecem no roadmap. |

A opção de incluir bugs remove da condição configurada a exclusão específica da tag `Bug`.

#### 📴 Modo Offline

Use arquivos JSON exportados anteriormente para gerar o relatório sem consultar o Azure DevOps.

| Produto | Arquivo |
|---|---|
| Cada produto configurado | `data/workitems-PRODUTO.json` |

Em `PRODUTO`, use o nome do produto em maiúsculas, exatamente como configurado em `products`.

O JSON pode ser uma lista de Work Items ou um objeto com a propriedade `value` contendo a lista. Cada item precisa ter a propriedade `fields`, incluindo os campos utilizados pelo roadmap, como tags e informações de sprint.

#### 🎛️ Opções de Execução

| Opção | Descrição |
|---|---|
| `--offline` | Lê os Work Items de um arquivo JSON local |
| `--produto=PRODUTO` | Seleciona o produto |
| `--template=1` ou `--template=2` | Escolhe o template: `1` atual, `2` novo |
| `--sprints=9,10` | Filtra uma ou mais sprints |
| `--bugs` | Inclui itens com tag `Bug` |
| `--sem-bugs` | Exclui itens com tag `Bug` |
| `--no-render` | Gera o JSON sem chamar o renderizador do PowerPoint |

Quando as opções não são informadas por parâmetro, o programa solicita as escolhas durante a execução. Se não encontrar sprints numeradas nos dados, utiliza todos os itens sem filtro de sprint.

---

## 🎨 Templates do PowerPoint

| Template | Gerador | Descrição |
|---|---|---|
| **1 - Atual** | `render.js` | Layout original do roadmap. Não é alterado pelo template novo. |
| **2 - Novo** | `render_novo.js` | Gera o roadmap sobre um arquivo de template do PowerPoint, com tabela, barras de período e ícones de entrega. |

<details>
<summary><b>🆕 Template novo: requisitos e funcionamento</b></summary>

#### Requisitos

- Colocar o arquivo de template do PowerPoint na pasta `templates`. O nome esperado está definido na função `findTemplate` do `render_novo.js`.
- Ter o pacote `jszip` disponível. Ele costuma vir junto com o `pptxgenjs`; se faltar, execute `npm install jszip`.

#### Saída

O arquivo é gerado em `output/roadmap_v2.pptx`. A pasta `output` é criada automaticamente quando não existe, e o arquivo é sobrescrito a cada execução (copie-o antes de gerar novamente, se quiser guardar a versão anterior).

#### O que é preenchido

| Elemento | Comportamento |
|---|---|
| **Título** | Nome do produto e ano do relatório (`reportDate` do `roadmap.json`) |
| **Meses e quinzenas** | Calculados a partir do `roadmap.json`, sem datas fixas. A coluna anterior ao primeiro mês é rotulada conforme o período (`1º Sem`, `2º Sem` ou `Antes`) |
| **Projetos** | Prefixo `SPxx - ONGOING Produto - Funil:` seguido do título da demanda. Tudo o que vem antes do caractere `\|` no título é removido |
| **Status** | Indicador na cor da fase da demanda (não iniciado, no prazo, risco de atraso, atraso ou pausado) |
| **Barra de período** | Fundo das quinzenas, em uma cor única, do início da demanda até a entrega (ou até a previsão, se ainda pendente) |
| **Ícone de entrega** | Previsão (cinza), concluída no prazo (verde) ou concluída com atraso (laranja), posicionado na data final |
| **Datas** | Data prevista riscada (quando diferente) seguida da data atual. Na última quinzena da escala, o texto passa para a esquerda do ícone |
| **Highlights** | Todas as linhas vêm apenas com o texto `Objetivo:`, para preenchimento manual |
| **Paginação** | 15 demandas por slide; havendo mais, são criados novos slides automaticamente |

#### Ajustes rápidos

Constantes no topo do `render_novo.js`:

| Constante | Função |
|---|---|
| `ROWS_PER_SLIDE` | Quantidade de demandas por slide |
| `STATUS_TAG` | Texto após o número da sprint no prefixo (deixe vazio para ocultar) |
| `FUNIL_LABEL` | Formato do trecho `Produto - Funil:` do prefixo |
| `BAR_COLOR` | Cor de fundo da barra de período |
| `HIGHLIGHT_TEXT` | Texto que vem em todas as linhas da coluna de highlights |
| `CORTAR_ATE_PIPE` | `true` remove o texto à esquerda do `\|` no título da demanda |
| `SHADE_TODAY` | `true` sombreia também a quinzena atual |

</details>

---

### 🚦 Indicadores Visuais

<table>
<tr><th>Status da demanda</th><th>Significado</th></tr>
<tr><td>⚪ <b>Não iniciado</b></td><td>Demanda ainda não iniciada</td></tr>
<tr><td>🟢 <b>No prazo</b></td><td>Dentro do prazo previsto</td></tr>
<tr><td>🟡 <b>Risco de atraso</b></td><td>Demanda sinalizada como risco</td></tr>
<tr><td>🔴 <b>Atraso</b></td><td>Previsão vencida ou entrega atrasada</td></tr>
<tr><td>🟠 <b>Pausado</b></td><td>Demanda pausada</td></tr>
</table>

<table>
<tr><th>Status da entrega</th><th>Significado</th></tr>
<tr><td>⚪ <b>Previsão</b></td><td>Demanda aberta com previsão</td></tr>
<tr><td>🟢 <b>Concluída no prazo</b></td><td>Entrega até a data prevista</td></tr>
<tr><td>🟠 <b>Concluída com atraso</b></td><td>Entrega após a data prevista</td></tr>
</table>

#### 📅 Regras de Datas

- 🚀 Deploys são planejados para terças e quintas-feiras, evitando a última semana do mês.
- ⏳ Previsões vencidas de demandas ainda abertas são movidas para uma próxima data prevista.
- 📑 A apresentação é dividida automaticamente em várias páginas quando necessário.

---

## 🛠 Tecnologias

<ul>
  <li>Node.js</li>
  <li>JavaScript</li>
  <li>Azure DevOps REST API</li>
  <li>WIQL</li>
  <li>PowerPoint / PPTX (geração por biblioteca e por edição direta do template)</li>
  <li>JSZip</li>
  <li>JSON</li>
  <li>Regex</li>
</ul>

---

<p align="center">
Feito para facilitar a criação de roadmaps e o acompanhamento de prazos, sprints e entregas. 🚀
</p>
