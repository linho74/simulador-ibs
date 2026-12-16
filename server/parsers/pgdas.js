'use strict';
/**
 * Extração heurística de valores de demonstrativos PGDAS-D (PDF).
 * O processamento ocorre integralmente em memória; nenhum arquivo é gravado em disco.
 * Os valores extraídos SEMPRE passam por revisão do empresário antes da simulação.
 */

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

const MONEY_RE = /\d{1,3}(?:\.\d{3})*,\d{2}/g;
const parseMoney = (s) => Number(String(s).replace(/\./g, '').replace(',', '.'));

async function extrairLinhas(buffer) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  const linhas = [];
  const maxPages = Math.min(doc.numPages, 30);
  for (let p = 1; p <= maxPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const grupos = new Map();
    for (const it of content.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 2) * 2; // tolerância de 2pt
      if (!grupos.has(y)) grupos.set(y, []);
      grupos.get(y).push({ x: it.transform[4], s: it.str });
    }
    [...grupos.entries()]
      .sort((a, b) => b[0] - a[0])
      .forEach(([, items]) => {
        linhas.push(items.sort((a, b) => a.x - b.x).map((i) => i.s.trim()).join(' ').replace(/\s+/g, ' '));
      });
  }
  await doc.destroy();
  return linhas;
}

const MAPA_TRIBUTOS = [
  { re: /^IRPJ$/i, chave: 'irpj' },
  { re: /^CSLL$/i, chave: 'csll' },
  { re: /^COFINS$/i, chave: 'cofins' },
  { re: /^PIS(\/PASEP)?$/i, chave: 'pis' },
  { re: /^(INSS\/CPP|CPP|INSS)$/i, chave: 'cpp' },
  { re: /^ICMS$/i, chave: 'icms' },
  { re: /^IPI$/i, chave: 'ipi' },
  { re: /^ISS$/i, chave: 'iss' },
  { re: /^TOTAL$/i, chave: 'total' },
];

function cabecalhoTributos(linha) {
  const tokens = linha.split(' ').map((t) => t.replace(/[^\wÀ-ú/]/g, ''));
  const chaves = [];
  for (const t of tokens) {
    const m = MAPA_TRIBUTOS.find((x) => x.re.test(t));
    if (m && !chaves.includes(m.chave)) chaves.push(m.chave);
  }
  return chaves.length >= 6 && chaves.includes('irpj') && chaves.includes('cofins') ? chaves : null;
}

function interpretar(linhas) {
  const avisos = [];
  const texto = linhas.join('\n');
  const out = { competencia: null, receita: null, exportacao: null, rbt12: null, das: null, totalDas: null };

  const textoNorm = texto.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ');
  const mPa = textoNorm.match(/Per[ií]odo\s+de\s+Apura[cç][aã]o(?:\s*\(PA\))?[\s:.-]*(?:01\/)?(0[1-9]|1[0-2])\/(20\d{2})/i)
    || textoNorm.match(/\bPA[\s:.-]*(?:01\/)?(0[1-9]|1[0-2])\/(20\d{2})/i)
    || textoNorm.match(/01\/(0[1-9]|1[0-2])\/(20\d{2})\s+(?:a|at[eé]|-)\s+\d{2}\/\1\/\2/i)
    || textoNorm.match(/(?:^|[^\d/])(0[1-9]|1[0-2])\/(20\d{2})(?=[^\d/]|$)/);
  if (mPa) out.competencia = `${mPa[2]}-${String(mPa[1]).padStart(2, '0')}`;
  else avisos.push('Período de apuração não identificado.');

  const linhaRpa = linhas.find((l) => /Receita\s+Bruta\s+do\s+PA\s*\(RPA\)/i.test(l));
  if (linhaRpa) {
    const vals = (linhaRpa.match(MONEY_RE) || []).map(parseMoney);
    if (vals.length >= 3) { out.receita = vals[vals.length - 1]; out.exportacao = vals[vals.length - 2]; }
    else if (vals.length >= 1) { out.receita = vals[vals.length - 1]; out.exportacao = 0; }
  }
  if (out.receita == null) avisos.push('Receita bruta do período (RPA) não identificada.');

  const linhaRbt = linhas.find((l) => /\(RBT12\)/i.test(l) && MONEY_RE.test(l));
  MONEY_RE.lastIndex = 0;
  if (linhaRbt) {
    const vals = (linhaRbt.match(MONEY_RE) || []).map(parseMoney);
    if (vals.length) out.rbt12 = vals[vals.length - 1];
  }

  // Localiza tabela de tributos, priorizando "Total Geral da Empresa".
  const idxTotalGeral = linhas.findIndex((l) => /Total\s+Geral\s+da\s+Empresa/i.test(l));
  const candidatos = [];
  linhas.forEach((l, i) => {
    const cab = cabecalhoTributos(l);
    if (cab) candidatos.push({ i, cab });
  });
  let escolhido = candidatos.find((c) => idxTotalGeral >= 0 && c.i > idxTotalGeral) || candidatos[candidatos.length - 1];
  if (escolhido) {
    for (let j = escolhido.i + 1; j < Math.min(linhas.length, escolhido.i + 6); j++) {
      const vals = (linhas[j].match(MONEY_RE) || []).map(parseMoney);
      if (vals.length >= escolhido.cab.length) {
        const usados = vals.slice(vals.length - escolhido.cab.length);
        const das = { irpj: 0, csll: 0, cofins: 0, pis: 0, cpp: 0, icms: 0, ipi: 0, iss: 0 };
        escolhido.cab.forEach((k, idx) => {
          if (k === 'total') out.totalDas = usados[idx];
          else das[k] = usados[idx];
        });
        out.das = das;
        break;
      }
    }
  }
  if (!out.das) {
    // Fallback para "Valor Total do Débito Declarado" quando a tabela por tributo não é localizada
    const linhaTotalDecl = linhas.find((l) => /Valor\s+Total\s+do\s+D[eé]bito\s+Declarado|Total\s+do\s+D[eé]bito\s+Declarado|Total\s+Geral\s+do\s+DAS/i.test(l));
    if (linhaTotalDecl) {
      const vals = (linhaTotalDecl.match(MONEY_RE) || []).map(parseMoney);
      if (vals.length) out.totalDas = vals[vals.length - 1];
    }
    avisos.push('Valores do DAS por tributo não identificados — preencha manualmente.');
  }

  let confianca = 'baixa';
  if (out.das && out.competencia && out.receita != null) {
    const soma = Object.values(out.das).reduce((a, b) => a + b, 0);
    if (out.totalDas != null && Math.abs(soma - out.totalDas) > 0.05) {
      avisos.push(`A soma dos tributos (${soma.toFixed(2)}) difere do total identificado (${out.totalDas.toFixed(2)}).`);
      confianca = 'media';
    } else confianca = out.totalDas != null ? 'alta' : 'media';
  } else if (out.das || out.receita != null) confianca = 'media';

  let dasTotal = out.totalDas;
  let dasConsumptionPortion = null;
  if (out.das) {
    const soma = Object.values(out.das).reduce((a, b) => a + b, 0);
    if (dasTotal == null) dasTotal = Math.round(soma * 100) / 100;
    dasConsumptionPortion = Math.round((out.das.pis + out.das.cofins + out.das.icms + out.das.iss) * 100) / 100;
  }

  return { ...out, dasTotal, dasConsumptionPortion, confianca, avisos };
}

async function extrairPgdas(buffer) {
  if (!buffer || buffer.slice(0, 5).toString('latin1') !== '%PDF-') {
    return { ok: false, confianca: 'baixa', avisos: ['O arquivo não é um PDF válido.'] };
  }
  try {
    const linhas = await extrairLinhas(buffer);
    if (!linhas.length) return { ok: false, confianca: 'baixa', avisos: ['Não foi possível ler texto do PDF (o arquivo pode ser uma imagem digitalizada). Preencha os valores manualmente.'] };
    const r = interpretar(linhas);
    const pareceSimples = /Simples\s+Nacional|PGDAS/i.test(linhas.join(' '));
    if (!pareceSimples) r.avisos.unshift('O documento não parece ser um demonstrativo PGDAS-D. Revise os valores.');
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, confianca: 'baixa', avisos: ['Falha ao ler o PDF: ' + (e && e.message ? e.message : 'erro desconhecido')] };
  }
}

module.exports = { extrairPgdas, interpretar, extrairLinhas };
