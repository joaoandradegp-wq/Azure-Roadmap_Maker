/**
 * render_novo.js — gera o PPTX do roadmap usando o TEMPLATE NOVO (template_douglas.pptx).
 *
 * O render.js atual NÃO é tocado: este arquivo é um gerador paralelo ("template 2").
 *
 * Uso:
 *   node render_novo.js [data/roadmap.json] [--produto=LIVRE] [--out=arquivo.pptx]
 *                       [--pptx-template=caminho/do/template.pptx]
 *
 * Onde colocar o template: templates/template_douglas.pptx (ao lado deste arquivo).
 * Dependência: jszip (já vem junto com o pptxgenjs; se faltar: npm install jszip).
 */
const fs = require("fs");
const path = require("path");

let JSZip;
try {
  JSZip = require("jszip");
} catch (e) {
  try {
    JSZip = require("pptxgenjs/node_modules/jszip");
  } catch (e2) {
    console.error('Falta o pacote "jszip". Rode na pasta do projeto: npm install jszip');
    process.exit(1);
  }
}

// ---------------------------------------------------------------- ajustes rápidos
const ROWS_PER_SLIDE = 15;      // linhas de projeto por slide
const ROW_H = 340000;           // altura fixa de cada linha (EMU) — os ícones são posicionados com base nela
const STATUS_TAG = "ONGOING";   // texto após "SP15 – " na coluna Projetos (deixe "" para não mostrar)
const FUNIL_LABEL = (produto) => `${produto} - Funil: `; // 2º trecho do texto da coluna Projetos
const BAR_COLOR = "DCEAF7";     // cor única do fundo da barra (início -> entrega/previsão)
const HIGHLIGHT_TEXT = "Objetivo:"; // texto que vem em todas as linhas da coluna HIGHLIGHTS
const CORTAR_ATE_PIPE = true;   // true = no texto da demanda, remove tudo à esquerda do primeiro "|" (ex.: "OPORTUNIDADE | Novas Tentativas" -> "Novas Tentativas")
const SHADE_TODAY = false;      // true = sombreia também a quinzena de hoje (todayPeriod); a barra já usa essa mesma cor

// ---------------------------------------------------------------- geometria do template
const TBL_X = 104777;
const TBL_Y = 1136349;
const HDR1_H = 200000;   // cabeçalho um pouco mais alto que o template: assim PowerPoint e outros leitores usam a mesma altura
const HDR2_H = 140000;
const HDR_H = HDR1_H + HDR2_H;
const FIXED_COLS = [143764, 3228084, 304800, 410210]; // nº, Projetos, Status, "1º Sem"
const HIGHLIGHT_W = 2906397;
const MONTHS_TOTAL_W = 12 * 410210;                   // largura da área de meses (6 meses x 2 quinzenas)
const X0 = TBL_X + FIXED_COLS.reduce((a, b) => a + b, 0); // onde começa a 1ª quinzena
const ICON_W = 249047;
const ICON_H = 252130;
const DATE_BOX_W = 900000;
const DATE_BOX_H = 215444;

// cores do ícone de entrega = cores do tema do template (mesmas da legenda)
const DELIVERY_CLR = { previsao: "bg2", concluidaPrazo: "accent6", concluidaAtraso: "accent2" };

const MONTH_ABBR = {
  janeiro: "Jan", fevereiro: "Fev", "março": "Mar", marco: "Mar", abril: "Abr", maio: "Mai", junho: "Jun",
  julho: "Jul", agosto: "Ago", setembro: "Set", outubro: "Out", novembro: "Nov", dezembro: "Dez",
};

// ---------------------------------------------------------------- utilidades
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sumArr = (a) => a.reduce((x, y) => x + y, 0);

function parseArgs() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const a = args.find((x) => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : null;
  };
  const positional = args.filter((a) => !a.startsWith("--"));
  return {
    jsonPath: positional[0] || path.join(__dirname, "data", "roadmap.json"),
    produto: flag("produto"),
    out: flag("out"),
    tpl: flag("pptx-template"),
  };
}

function findTemplate(custom) {
  const candidatos = [
    custom,
    path.join(__dirname, "templates", "template_douglas.pptx"),
    path.join(__dirname, "template_douglas.pptx"),
  ].filter(Boolean);
  const achado = candidatos.find((p) => fs.existsSync(p));
  if (!achado) {
    throw new Error(
      "Template não encontrado. Coloque o arquivo em templates/template_douglas.pptx\n" +
      "(procurei em: " + candidatos.join(" | ") + ")"
    );
  }
  return achado;
}

function detectProduto(flagValue, project) {
  if (flagValue) return flagValue.toUpperCase();
  const m = String((project && project.title) || "").match(/\b(livre|fleet|rac)\b/i);
  return m ? m[1].toUpperCase() : "LIVRE";
}

function produtoLabel(p) {
  return p === "RAC" ? "RAC" : p.charAt(0) + p.slice(1).toLowerCase();
}

// remove tudo à esquerda do primeiro "|" (se houver texto depois dele)
function cutBeforePipe(text) {
  const i = String(text).indexOf("|");
  if (i < 0) return text;
  const depois = String(text).slice(i + 1).trim();
  return depois || text;
}

function splitTitle(title) {
  const m = String(title || "").match(/^\s*(SP\s*\d+)\s*[-–—:]\s*([\s\S]*)$/i);
  if (m) return { sprint: m[1].replace(/\s+/g, "").toUpperCase(), rest: m[2].trim() };
  return { sprint: null, rest: String(title || "").trim() };
}

// ---------------------------------------------------------------- partes do template
function extractPrototypes(slideXml) {
  const tbl = (slideXml.match(/<a:tbl>[\s\S]*<\/a:tbl>/) || [])[0];
  if (!tbl) throw new Error("Template inesperado: tabela não encontrada no slide 1.");
  const trs = tbl.match(/<a:tr [\s\S]*?<\/a:tr>/g) || [];
  if (trs.length < 8) throw new Error("Template inesperado: a tabela deveria ter pelo menos 8 linhas.");
  const tcs = (tr) => tr.match(/<a:tc[ >][\s\S]*?<\/a:tc>/g) || [];

  const H0 = tcs(trs[0]);
  const H1 = tcs(trs[1]);
  const D = tcs(trs[2]);
  const S = tcs(trs[7]);
  if (H0.length !== 17 || H1.length !== 17 || D.length !== 17 || S.length !== 17) {
    throw new Error("Template inesperado: esperava 17 colunas na tabela.");
  }

  const gfEnd = slideXml.indexOf("</p:graphicFrame>") + "</p:graphicFrame>".length;
  const spEnd = slideXml.indexOf("</p:spTree>");
  if (gfEnd < 20 || spEnd < 0) throw new Error("Template inesperado: estrutura do slide não reconhecida.");
  const tail = slideXml.slice(gfEnd, spEnd);
  const pic = (tail.match(/<p:pic>[\s\S]*?<\/p:pic>/) || [])[0];
  if (!pic) throw new Error("Template inesperado: ícone de entrega (imagem) não encontrado.");

  return { H0, H1, D, statusProto: S[2], pic, gfEnd, spEnd };
}

// ---------------------------------------------------------------- barra (fundo das células)
// posição fracionária (em quinzenas) de um período do roadmap.json; null se não houver
function periodPos(months, p) {
  if (!p) return null;
  const mi = months.findIndex((m) => m.name === p.month);
  const nSub = months.length * 2;
  const k = mi < 0 ? 0 : mi * 2 + (p.subcolIndex || 0) + (p.fraction || 0);
  return Math.max(0, Math.min(nSub, k));
}

// intervalo de células (quinzenas) a pintar: do início da demanda até a entrega/previsão
function barRange(months, it) {
  const nSub = months.length * 2;
  let s = periodPos(months, it.startPeriod);
  let e = periodPos(months, it.endPeriod);
  if (s === null && e === null) return null;
  if (s === null) s = e;
  if (e === null) e = s;
  if (e < s) [s, e] = [e, s];
  const k0 = Math.min(nSub - 1, Math.floor(s));
  // termina exatamente na borda esquerda de uma quinzena -> aquela quinzena não entra
  let k1 = e > s && Number.isInteger(e) ? e - 1 : Math.floor(e);
  k1 = Math.max(k0, Math.min(nSub - 1, k1));
  return { k0, k1 };
}

// ---------------------------------------------------------------- tabela
function buildTable(proto, ctx, items, startNumber) {
  const { months, phaseColors, produto, todayCol } = ctx;
  const N = months.length;
  const nSub = N * 2;
  const colW = Math.round(MONTHS_TOTAL_W / nSub);
  const { H0, H1, D, statusProto } = proto;

  // rótulo da coluna "1º Sem" (período anterior ao primeiro mês exibido)
  const firstIdx = Object.keys(MONTH_ABBR).findIndex((k) => k === String(months[0].name).toLowerCase());
  const lblAnterior = firstIdx === 6 ? "1º Sem" : firstIdx === 0 ? "2º Sem" : "Antes";
  const semCell = H0[3].replace(/<a:t>[^<]*<\/a:t>/, () => `<a:t>${lblAnterior}</a:t>`);

  let top = "";
  let sub = "";
  months.forEach((m, mi) => {
    const nome = MONTH_ABBR[String(m.name).toLowerCase()] || String(m.name).slice(0, 3);
    top += H0[4].replace(/<a:t>[^<]*<\/a:t>/, () => `<a:t>${esc(nome)}</a:t>`) + H0[5];
    for (let s = 0; s < 2; s++) {
      const label = (m.subcols && m.subcols[s]) || (s === 0 ? "1-15" : "16-31");
      sub += H1[4 + s].replace(/<a:t>[^<]*<\/a:t>/, () => `<a:t>${esc(label)}</a:t>`);
    }
  });

  const hdr0 = `<a:tr h="${HDR1_H}">${H0[0]}${H0[1]}${H0[2]}${semCell}${top}${H0[16]}</a:tr>`;
  const hdr1 = `<a:tr h="${HDR2_H}">${H1[0]}${H1[1]}${H1[2]}${H1[3]}${sub}${H1[16]}</a:tr>`;

  // células de período (todas iguais; a quinzena de hoje pode ser sombreada)
  const blank = D[10];
  const SHADE = `<a:solidFill><a:srgbClr val="${BAR_COLOR}"/></a:solidFill>`;
  const withFill = (cell, fillXml) =>
    cell.endsWith("<a:noFill/></a:tcPr></a:tc>")
      ? cell.replace(/<a:noFill\/><\/a:tcPr><\/a:tc>$/, () => `${fillXml}</a:tcPr></a:tc>`)
      : cell.replace(/<\/a:tcPr><\/a:tc>$/, () => `${fillXml}</a:tcPr></a:tc>`);
  const shaded = withFill(blank, SHADE);

  // trechos (runs) da coluna Projetos
  const runs = D[1].match(/<a:r>[\s\S]*?<\/a:r>/g);
  if (!runs || runs.length < 3) throw new Error("Template inesperado: coluna Projetos sem os 3 trechos de texto.");
  const setText = (run, text) => run.replace(/<a:t>[^<]*<\/a:t>/, () => `<a:t>${esc(text)}</a:t>`);

  // coluna HIGHLIGHTS: só o texto "Objetivo:" (o resto é preenchido à mão); mantém a formatação do template
  const hlRun = (D[16].match(/<a:r>[\s\S]*?<\/a:r>/) || [])[0];
  if (!hlRun) throw new Error("Template inesperado: coluna HIGHLIGHTS sem texto de exemplo.");
  const highlightCell = D[16].replace(/<a:r>[\s\S]*<\/a:r>/, () =>
    hlRun.replace(/<a:t>[^<]*<\/a:t>/, () => `<a:t>${HIGHLIGHT_TEXT}</a:t>`)
  );

  const rows = items.map((it, i) => {
    const { sprint, rest: restRaw } = splitTitle(it.title);
    const rest = CORTAR_ATE_PIPE ? cutBeforePipe(restRaw) : restRaw;
    const run1 = sprint ? setText(runs[0], `${sprint} - ${STATUS_TAG ? STATUS_TAG + " " : ""}`) : "";
    const run2 = setText(runs[1], FUNIL_LABEL(produtoLabel(produto)));
    const run3 = setText(runs[2], rest);
    const projCell = D[1].replace(/<a:r>[\s\S]*<\/a:r>/, () => run1 + run2 + run3);

    const clr = String((phaseColors && phaseColors[it.phaseStatus]) || "BFBFBF").replace("#", "");
    const stCell = statusProto
      .replace(/<a:schemeClr val="accent6"\/>/g, () => `<a:srgbClr val="${clr}"/>`)
      .replace(/4EA72E/g, clr);

    const numCell = D[0].replace(/<a:t>[^<]*<\/a:t>/, () => `<a:t>${startNumber + i}</a:t>`);

    const bar = barRange(months, it);
    const barCell = shaded; // barra de uma cor só (azul claro do template); a cor do status fica na coluna Status
    let periodCells = "";
    for (let k = 0; k < nSub; k++) {
      if (bar && k >= bar.k0 && k <= bar.k1) periodCells += barCell;
      else periodCells += SHADE_TODAY && k === todayCol ? shaded : blank;
    }

    return `<a:tr h="${ROW_H}">${numCell}${projCell}${stCell}${D[3]}${periodCells}${highlightCell}</a:tr>`;
  });

  const gridCols = [...FIXED_COLS, ...Array(nSub).fill(colW), HIGHLIGHT_W]
    .map((w) => `<a:gridCol w="${w}"/>`)
    .join("");

  const xml = `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${hdr0}${hdr1}${rows.join("")}</a:tbl>`;
  return { xml, height: HDR_H + items.length * ROW_H };
}

// ---------------------------------------------------------------- ícones e datas
function makeXAt(months) {
  const nSub = months.length * 2;
  const colW = MONTHS_TOTAL_W / nSub;
  return (p) => {
    if (!p) return null;
    const mi = months.findIndex((m) => m.name === p.month);
    let k = mi < 0 ? 0 : mi * 2 + (p.subcolIndex || 0) + (p.fraction || 0);
    k = Math.max(0, Math.min(nSub, k));
    return X0 + k * colW;
  };
}

function dateRun(text, strike, color) {
  const fill = color ? `<a:srgbClr val="${color}"/>` : `<a:prstClr val="black"/>`;
  return (
    `<a:r><a:rPr lang="pt-BR" sz="800" b="0" i="0" u="none" strike="${strike ? "sngStrike" : "noStrike"}">` +
    `<a:solidFill>${fill}</a:solidFill>` +
    `<a:latin typeface="Aptos" panose="02110004020202020204"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`
  );
}

function dateBox(id, x, y, runsXml, algn) {
  const lIns = algn === "r" ? 0 : 91440;
  const rIns = algn === "r" ? 91440 : 0;
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Data ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${DATE_BOX_W}" cy="${DATE_BOX_H}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" tIns="45720" rIns="${rIns}" bIns="45720" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr>` +
    `<a:lstStyle/><a:p><a:pPr algn="${algn}"/>${runsXml}</a:p></p:txBody></p:sp>`
  );
}

function iconXml(protoPic, id, x, y, clrName) {
  return protoPic
    .replace(/<p:cNvPr id="\d+"/, () => `<p:cNvPr id="${id}"`)
    .replace(/<a:extLst><a:ext uri="\{FF2B5EF4-FFF2-40B4-BE49-F238E27FC236\}">[\s\S]*?<\/a:ext><\/a:extLst>/, "")
    .replace(/(<a:duotone><a:schemeClr val=")[^"]+(")/, (m, a, b) => a + clrName + b)
    .replace(
      /<a:xfrm><a:off x="\d+" y="\d+"\/><a:ext cx="\d+" cy="\d+"\/><\/a:xfrm>/,
      () => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${ICON_W}" cy="${ICON_H}"/></a:xfrm>`
    );
}

function buildShapes(protoPic, items, months, firstId) {
  const xAt = makeXAt(months);
  const limitRight = X0 + MONTHS_TOTAL_W;
  let id = firstId;
  let out = "";

  items.forEach((it, j) => {
    const cx = xAt(it.endPeriod);
    if (cx === null) return;
    const rowTop = TBL_Y + HDR_H + j * ROW_H;
    const iconY = Math.round(rowTop + ROW_H / 2 - ICON_H / 2);
    let iconX = Math.round(cx - ICON_W / 2);
    iconX = Math.max(X0, Math.min(limitRight - ICON_W, iconX));

    out += iconXml(protoPic, id++, iconX, iconY, DELIVERY_CLR[it.deliveryStatus] || "bg2");

    // datas: previsto riscado + data atual (como no template)
    const atual = it.actualDate || "";
    const showPlanned = it.plannedDate && it.plannedDate !== atual && it.deliveryStatus !== "concluidaPrazo";
    if (!atual && !showPlanned) return;

    const textW = (showPlanned ? 2 : 1) * 283235;
    const dateY = iconY + 20214;
    const mkRuns = (color) =>
      (showPlanned ? dateRun(it.plannedDate, true, color) : "") +
      (atual ? dateRun((showPlanned ? " " : "") + atual, false, color) : "");

    const textStart = iconX + ICON_W + 34440;

    if (textStart + textW > limitRight + 60000) {
      // não cabe à direita (última quinzena): texto vai para a esquerda do ícone
      out += dateBox(id++, iconX - 30000 + 91440 - DATE_BOX_W, dateY, mkRuns(null), "r");
    } else {
      out += dateBox(id++, textStart - 91440, dateY, mkRuns(null), "l");
    }
  });

  return { xml: out, nextId: id };
}

// ---------------------------------------------------------------- pacote (multi-slides)
async function addSlideParts(zip, n) {
  const rels = await zip.file("ppt/slides/_rels/slide1.xml.rels").async("string");
  zip.file(
    `ppt/slides/_rels/slide${n}.xml.rels`,
    rels.replace(/<Relationship [^>]*notesSlide[^>]*\/>/, "")
  );

  let ct = await zip.file("[Content_Types].xml").async("string");
  ct = ct.replace(
    "</Types>",
    `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`
  );
  zip.file("[Content_Types].xml", ct);

  const rId = `rId${100 + n}`;
  let prels = await zip.file("ppt/_rels/presentation.xml.rels").async("string");
  prels = prels.replace(
    "</Relationships>",
    `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/></Relationships>`
  );
  zip.file("ppt/_rels/presentation.xml.rels", prels);

  let pres = await zip.file("ppt/presentation.xml").async("string");
  const ids = [...pres.matchAll(/<p:sldId id="(\d+)"/g)].map((m) => parseInt(m[1], 10));
  const newId = Math.max(...ids) + 1;
  pres = pres.replace("</p:sldIdLst>", `<p:sldId id="${newId}" r:id="${rId}"/></p:sldIdLst>`);
  zip.file("ppt/presentation.xml", pres);
}

// ---------------------------------------------------------------- principal
async function main() {
  const opts = parseArgs();
  if (!fs.existsSync(opts.jsonPath)) throw new Error(`roadmap.json não encontrado: ${opts.jsonPath}`);
  const data = JSON.parse(fs.readFileSync(opts.jsonPath, "utf-8").replace(/^\uFEFF/, ""));
  const items = data.roadmap || [];
  const months = data.months || [];
  if (months.length === 0) throw new Error("O roadmap.json não tem a lista de meses (months).");

  const produto = detectProduto(opts.produto, data.project);
  const year = String((data.project && data.project.reportDate) || new Date().toISOString()).slice(0, 4);

  const tplPath = findTemplate(opts.tpl);
  console.log(`Template 2: ${tplPath}`);
  const zip = await JSZip.loadAsync(fs.readFileSync(tplPath));
  const slideXml = await zip.file("ppt/slides/slide1.xml").async("string");
  const proto = extractPrototypes(slideXml);

  let todayCol = -1;
  if (data.todayPeriod) {
    const mi = months.findIndex((m) => m.name === data.todayPeriod.month);
    if (mi >= 0) todayCol = mi * 2 + (data.todayPeriod.subcolIndex || 0);
  }
  const ctx = { months, phaseColors: data.phaseColors, produto, todayCol };

  const head0 = slideXml.slice(0, proto.gfEnd);
  const end0 = slideXml.slice(proto.spEnd);

  const chunks = [];
  for (let i = 0; i < items.length; i += ROWS_PER_SLIDE) chunks.push(items.slice(i, i + ROWS_PER_SLIDE));
  if (chunks.length === 0) chunks.push([]);

  let number = 1;
  for (let s = 0; s < chunks.length; s++) {
    const part = chunks[s];
    const tbl = buildTable(proto, ctx, part, number);
    const shapes = buildShapes(proto.pic, part, months, 1000);

    let head = head0
      .replace(/<a:tbl>[\s\S]*<\/a:tbl>/, () => tbl.xml)
      .replace(/(<p:xfrm><a:off x="\d+" y="\d+"\/><a:ext cx=")\d+(" cy=")\d+(")/, (m, a, b, c) =>
        a + (sumArr(FIXED_COLS) + MONTHS_TOTAL_W + HIGHLIGHT_W) + b + tbl.height + c)
      .replace(/<a:t>LIVRE \| Roadmap de Projetos 2026<\/a:t>/, () =>
        `<a:t>${esc(produto)} | Roadmap de Projetos ${esc(year)}</a:t>`);

    const xml = head + shapes.xml + end0;
    const n = s + 1;
    if (n === 1) {
      zip.file("ppt/slides/slide1.xml", xml);
    } else {
      zip.file(`ppt/slides/slide${n}.xml`, xml);
      await addSlideParts(zip, n);
    }
    number += part.length;
  }

  const appFile = zip.file("docProps/app.xml");
  if (appFile) {
    const app = await appFile.async("string");
    zip.file("docProps/app.xml", app.replace(/<Slides>\d+<\/Slides>/, `<Slides>${chunks.length}</Slides>`));
  }

  // saída padrão: pasta "output" do projeto (criada se não existir), arquivo roadmap_v2.pptx
  const outPath = opts.out || path.join(__dirname, "output", "roadmap_v2.pptx");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  fs.writeFileSync(outPath, buf);
  console.log(`Gerado: ${outPath}  (${items.length} demanda(s) em ${chunks.length} slide(s))`);
}

main().catch((err) => {
  console.error("Erro (render_novo):", err.message);
  process.exit(1);
});
