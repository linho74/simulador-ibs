'use strict';
/**
 * Parser em memória para arquivos XML (NF-e / NFC-e / NFS-e) e pacotes ZIP.
 * - Descompacta ZIP em memória com limites de segurança.
 * - Identifica chave de acesso para eliminar duplicidades.
 * - Classifica aquisições por mês e regime do fornecedor (CRT Simples vs Regular).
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

function extrairDeXml(xmlTexto, nomeArquivo) {
  try {
    const obj = parser.parse(xmlTexto);
    const nfe = (obj.nfeProc && obj.nfeProc.NFe) || obj.NFe || null;
    if (nfe && nfe.infNFe) {
      const inf = nfe.infNFe;
      const ide = inf.ide || {};
      const emit = inf.emit || {};
      const total = (inf.total && inf.total.ICMSTot) || {};
      const ibsCbsTot = (inf.total && inf.total.IBSCBSTot) || {};

      const dhEmi = String(ide.dhEmi || ide.dEmi || '');
      const mData = dhEmi.match(/^(\d{4})-(\d{2})/);
      const competencia = mData ? `${mData[1]}-${mData[2]}` : null;
      const chave = (inf['@_Id'] || '').replace(/^NFe/i, '') || `${emit.CNPJ || ''}-${ide.nNF || ''}-${ide.serie || ''}`;
      const crt = String(emit.CRT || '');
      const fornecedorSimples = crt === '1' || crt === '4';
      const valorTotal = num(total.vNF || total.vProd);
      const ibsCbsDestacado = num(ibsCbsTot.vIBS) + num(ibsCbsTot.vCBS);

      return {
        ok: true,
        arquivo: nomeArquivo,
        chave,
        competencia,
        fornecedorSimples,
        valorTotal,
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
      porMes.set(comp, { competencia: comp, regular: 0, simples: 0, ibsCbsDestacado: 0, quantidadeNotas: 0 });
    }
    const bucket = porMes.get(comp);
    bucket.quantidadeNotas++;
    if (res.ibsCbsDestacado > 0) {
      bucket.ibsCbsDestacado += res.ibsCbsDestacado;
    } else if (res.fornecedorSimples) {
      bucket.simples += res.valorTotal;
    } else {
      bucket.regular += res.valorTotal;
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
      regular: Math.round(m.regular * 100) / 100,
      simples: Math.round(m.simples * 100) / 100,
      ibsCbsDestacado: Math.round(m.ibsCbsDestacado * 100) / 100,
      quantidadeNotas: m.quantidadeNotas,
    }))
    .sort((a, b) => a.competencia.localeCompare(b.competencia));

  return { lidos, duplicados, meses, erros };
}

module.exports = { processarArquivosXml, extrairDeXml };
