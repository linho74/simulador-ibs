'use strict';
/**
 * Parser em memória para arquivos XML (NF-e / NFC-e) e pacotes ZIP.
 * - Descompacta ZIP em memória com limites de segurança (sem gravar em disco).
 * - Identifica chave de acesso (Id de <infNFe>) para eliminar duplicidades.
 * - Extrai separadamente <vNF>, <vIBS> e <vCBS> (incluindo estrutura NT 2025.002).
 */
const AdmZip = require('adm-zip');
const { XMLParser } = require('fast-xml-parser');
const config = require('../config');

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: true,
  trimValues: true,
});

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round2(v) {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/**
 * Extrai vIBS e vCBS do bloco IBSCBSTot (direto ou aninhado em gIBS/gCBS)
 * ou, na ausência do totalizador, soma a partir dos itens (<det>).
 */
function extrairIbsCbs(inf) {
  const ibsCbsTot = (inf.total && inf.total.IBSCBSTot) || null;
  let vIBS = 0;
  let vCBS = 0;

  if (ibsCbsTot) {
    vIBS = num(
      ibsCbsTot.vIBS
      ?? (ibsCbsTot.gIBS && ibsCbsTot.gIBS.vIBS)
      ?? (ibsCbsTot.gIBSUF && ibsCbsTot.gIBSUF.vIBSUF)
    );
    if (vIBS === 0 && ibsCbsTot.gIBS) {
      const uf = num(ibsCbsTot.gIBS.gIBSUF && ibsCbsTot.gIBS.gIBSUF.vIBSUF);
      const mun = num(ibsCbsTot.gIBS.gIBSMun && ibsCbsTot.gIBS.gIBSMun.vIBSMun);
      vIBS = uf + mun;
    }
    vCBS = num(ibsCbsTot.vCBS ?? (ibsCbsTot.gCBS && ibsCbsTot.gCBS.vCBS));
  }

  if (vIBS === 0 && vCBS === 0 && inf.det) {
    const itens = Array.isArray(inf.det) ? inf.det : [inf.det];
    for (const det of itens) {
      const ibscbs = det && det.imposto && det.imposto.IBSCBS;
      if (!ibscbs) continue;
      const g = ibscbs.gIBSCBS || ibscbs;
      vIBS += num(g.vIBS ?? (g.gIBSUF && g.gIBSUF.vIBSUF)) + num(g.gIBSMun && g.gIBSMun.vIBSMun);
      vCBS += num(g.vCBS ?? (g.gCBS && g.gCBS.vCBS));
    }
  }

  return { vIBS: round2(vIBS), vCBS: round2(vCBS) };
}

function extrairDeXml(xmlTexto, nomeArquivo) {
  try {
    const obj = parser.parse(xmlTexto);
    const nfe = (obj.nfeProc && obj.nfeProc.NFe) || obj.NFe || null;
    if (nfe && nfe.infNFe) {
      const inf = nfe.infNFe;
      const ide = inf.ide || {};
      const emit = inf.emit || {};
      const total = (inf.total && inf.total.ICMSTot) || {};

      const dhEmi = String(ide.dhEmi || ide.dEmi || '');
      const mData = dhEmi.match(/^(\d{4})-(\d{2})/);
      const competencia = mData ? `${mData[1]}-${mData[2]}` : null;
      const chave = String(inf['@_Id'] || '').replace(/^NFe/i, '').trim()
        || `${emit.CNPJ || ''}-${ide.nNF || ''}-${ide.serie || ''}`;
      const crt = String(emit.CRT || '');
      const fornecedorSimples = crt === '1' || crt === '4';
      const vNF = round2(num(total.vNF || total.vProd));
      const { vIBS, vCBS } = extrairIbsCbs(inf);
      const ibsCbsDestacado = round2(vIBS + vCBS);

      return {
        ok: true,
        arquivo: nomeArquivo,
        chave,
        competencia,
        fornecedorSimples,
        vNF,
        vIBS,
        vCBS,
        valorTotal: vNF,
        ibsCbsDestacado,
      };
    }

    return { ok: false, arquivo: nomeArquivo, erro: 'Formato XML não reconhecido como NF-e/NFC-e.' };
  } catch (e) {
    return { ok: false, arquivo: nomeArquivo, erro: 'XML inválido: ' + e.message };
  }
}

function processarArquivosXml(arquivos) {
  const chavesVistas = new Set();
  const porMes = new Map();
  let lidos = 0;
  let duplicados = 0;
  const erros = [];

  function ingerirXml(texto, nome) {
    const res = extrairDeXml(texto, nome);
    if (!res.ok) {
      erros.push(`${nome}: ${res.erro}`);
      return;
    }
    if (res.chave && chavesVistas.has(res.chave)) {
      duplicados++;
      return;
    }
    if (res.chave) chavesVistas.add(res.chave);
    lidos++;

    const comp = res.competencia || 'sem-data';
    if (!porMes.has(comp)) {
      porMes.set(comp, {
        competencia: comp,
        eligibleEntries: 0,
        creditIbs: 0,
        creditCbs: 0,
        ibsCbsDestacado: 0,
        regular: 0,
        simples: 0,
        quantidadeNotas: 0,
      });
    }
    const bucket = porMes.get(comp);
    bucket.quantidadeNotas++;
    bucket.eligibleEntries += res.vNF;
    bucket.creditIbs += res.vIBS;
    bucket.creditCbs += res.vCBS;
    bucket.ibsCbsDestacado += res.ibsCbsDestacado;
    if (res.fornecedorSimples) {
      bucket.simples += res.vNF;
    } else {
      bucket.regular += res.vNF;
    }
  }

  let totalEntradasZip = 0;
  let totalBytesDescompactados = 0;
  const maxBytes = config.limites.zipDescompactadoMaxMb * 1024 * 1024;

  for (const arq of arquivos || []) {
    const nome = arq.originalname || 'arquivo';
    if (/\.zip$/i.test(nome)) {
      try {
        const zip = new AdmZip(arq.buffer);
        const entries = zip.getEntries();
        for (const entry of entries) {
          if (entry.isDirectory || !/\.xml$/i.test(entry.entryName)) continue;
          totalEntradasZip++;
          if (totalEntradasZip > config.limites.zipEntradasMax) {
            erros.push('Limite máximo de arquivos XML dentro do ZIP atingido.');
            break;
          }
          const data = entry.getData();
          totalBytesDescompactados += data.length;
          if (totalBytesDescompactados > maxBytes) {
            erros.push('Limite máximo de tamanho descompactado do ZIP atingido.');
            break;
          }
          ingerirXml(data.toString('utf8'), entry.entryName);
        }
      } catch (e) {
        erros.push(`${nome}: falha ao descompactar ZIP (${e.message}).`);
      }
    } else if (/\.xml$/i.test(nome)) {
      ingerirXml(arq.buffer.toString('utf8'), nome);
    } else {
      erros.push(`${nome}: extensão ignorada (envie XML ou ZIP).`);
    }
  }

  const meses = [...porMes.values()]
    .map((m) => ({
      competencia: m.competencia,
      eligibleEntries: round2(m.eligibleEntries),
      creditIbs: round2(m.creditIbs),
      creditCbs: round2(m.creditCbs),
      ibsCbsDestacado: round2(m.ibsCbsDestacado),
      regular: round2(m.regular),
      simples: round2(m.simples),
      quantidadeNotas: m.quantidadeNotas,
    }))
    .sort((a, b) => a.competencia.localeCompare(b.competencia));

  return { lidos, duplicados, meses, erros };
}

module.exports = { processarArquivosXml, extrairDeXml };
