'use strict';
/**
 * Leitura e descompactação 100% local em memória de arquivos XML (NF-e / NFC-e / NFS-e) e ZIP.
 * - LGPD: nenhum arquivo fiscal é enviado ao servidor nem gravado em disco.
 * - Usa JSZip para descompactação recursiva em memória e DOMParser tolerante a namespaces (xmlns).
 * - Limpa referências de arquivos, buffers e strings XML imediatamente após o processamento.
 */
(function (global) {
  function num(v) {
    if (v == null) return 0;
    const cleaned = String(v).trim().replace(',', '.');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }

  function round2(v) {
    return Math.round((v + Number.EPSILON) * 100) / 100;
  }

  /** Busca elementos por localName ignorando namespace (funciona com ou sem xmlns). */
  function findTags(root, tagName) {
    if (!root) return [];
    let list = [];
    if (typeof root.getElementsByTagNameNS === 'function') {
      list = Array.from(root.getElementsByTagNameNS('*', tagName));
    }
    if (!list.length && typeof root.getElementsByTagName === 'function') {
      list = Array.from(root.getElementsByTagName(tagName));
    }
    return list;
  }

  function firstTagText(root, tagNames) {
    for (const name of tagNames) {
      const nodes = findTags(root, name);
      for (const n of nodes) {
        const txt = (n.textContent || '').trim();
        if (txt) return txt;
      }
    }
    return '';
  }

  function sumTagNumbers(root, tagName) {
    const nodes = findTags(root, tagName);
    let total = 0;
    for (const n of nodes) {
      total += num(n.textContent);
    }
    return total;
  }

  function extrairCompetencia(doc) {
    const raw = firstTagText(doc, ['dCompet', 'Competencia', 'dhEmi', 'dEmi', 'DataEmissao', 'dtEmi', 'dhProc']);
    if (!raw) return null;
    const iso = raw.match(/(\d{4})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}`;
    const br = raw.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (br) return `${br[3]}-${br[2]}`;
    const mAno = raw.match(/(\d{2})\/(\d{4})/);
    if (mAno) return `${mAno[2]}-${mAno[1]}`;
    return null;
  }

  function extrairChaveAcesso(doc) {
    // 1. Atributo Id de <infNFe>
    const infNFe = findTags(doc, 'infNFe')[0];
    if (infNFe) {
      const idAttr = (infNFe.getAttribute('Id') || infNFe.getAttribute('id') || '').trim();
      if (idAttr) return idAttr.replace(/^NFe/i, '');
    }
    // 2. Tag <chNFe> (protocolo de autorização)
    const chNFe = firstTagText(doc, ['chNFe']);
    if (chNFe) return chNFe.replace(/^NFe/i, '');

    // 3. Fallback NF-e sem Id: CNPJ + nNF + serie
    const emit = findTags(doc, 'emit')[0];
    const ide = findTags(doc, 'ide')[0];
    if (emit && ide) {
      const cnpj = firstTagText(emit, ['CNPJ', 'CPF']);
      const nNF = firstTagText(ide, ['nNF']);
      const serie = firstTagText(ide, ['serie']);
      if (cnpj && nNF) return `${cnpj}-${nNF}-${serie}`;
    }

    // 4. Fallback NFS-e (Padrão Nacional e ABRASF): Id ou Numero + CNPJ do prestador
    const infNfse = findTags(doc, 'infNFSe')[0] || findTags(doc, 'InfNfse')[0] || findTags(doc, 'CompNfse')[0];
    if (infNfse) {
      const idNfse = (infNfse.getAttribute('Id') || infNfse.getAttribute('id') || '').trim();
      if (idNfse) return idNfse;
      const numero = firstTagText(infNfse, ['nNFSe', 'Numero']);
      const prest = findTags(infNfse, 'prest')[0] || findTags(infNfse, 'PrestadorServico')[0] || infNfse;
      const cnpj = firstTagText(prest, ['CNPJ', 'Cnpj', 'CPF', 'Cpf']);
      if (numero && cnpj) return `NFSE-${cnpj}-${numero}`;
    }

    return '';
  }

  function extrairValorTotal(doc) {
    // Prioriza ICMSTot > vNF para NF-e/NFC-e
    const icmsTot = findTags(doc, 'ICMSTot')[0];
    if (icmsTot) {
      const vNF = num(firstTagText(icmsTot, ['vNF', 'vProd']));
      if (vNF > 0) return round2(vNF);
    }
    // Fallback direto para vNF ou tags de NFS-e (ValorServicos / vServ / vLiq)
    const val = num(firstTagText(doc, ['vNF', 'ValorServicos', 'vServ', 'ValorLiquidoNfse', 'vLiq', 'vProd']));
    return round2(val);
  }

  // Prefixos NCM tipicamente associados a bens de uso e consumo pessoal (art. 57 da LC 214/2025)
  const NCM_USO_PESSOAL_PREFIXOS = [
    '2203', '2204', '2205', '2206', '2207', '2208', // bebidas alcoólicas
    '2401', '2402', '2403', '2404', // tabaco e derivados
    '7113', '7114', '7115', '7116', // joias e pedras preciosas
    '9301', '9302', '9303', '9304', '9305', '9306', '9307', // armas e munições
  ];

  function inspecionarRessalvasXml(doc) {
    const emit = findTags(doc, 'emit')[0];
    const crt = emit ? firstTagText(emit, ['CRT']) : '';
    const fornecedorSimples = crt === '1' || crt === '4';
    const ncms = findTags(doc, 'NCM').map((n) => (n.textContent || '').replace(/\D/g, ''));
    const possivelUsoPessoal = ncms.some((ncm) => NCM_USO_PESSOAL_PREFIXOS.some((p) => ncm.startsWith(p)));
    return { fornecedorSimples, possivelUsoPessoal };
  }

  function extrairIbsCbs(doc) {
    // Prioriza totalizador <IBSCBSTot> para não somar duas vezes com tags por item
    const ibsCbsTot = findTags(doc, 'IBSCBSTot')[0];
    const escopo = ibsCbsTot || doc;

    let vIBS = sumTagNumbers(escopo, 'vIBS');
    if (vIBS === 0) {
      vIBS = sumTagNumbers(escopo, 'vIBSUF') + sumTagNumbers(escopo, 'vIBSMun');
    }
    const vCBS = sumTagNumbers(escopo, 'vCBS');

    return {
      vIBS: round2(vIBS),
      vCBS: round2(vCBS),
    };
  }

  function extrairDeXmlString(xmlText, nomeArquivo, ParserCtor) {
    const trimmed = String(xmlText || '').trim();
    if (!trimmed) {
      return { ok: false, arquivo: nomeArquivo, erro: 'Arquivo XML vazio.' };
    }

    const DOMParserImpl = ParserCtor || global.DOMParser;
    if (typeof DOMParserImpl !== 'function') {
      return { ok: false, arquivo: nomeArquivo, erro: 'DOMParser não disponível neste ambiente.' };
    }

    const doc = new DOMParserImpl().parseFromString(trimmed, 'text/xml');
    const parseErr = findTags(doc, 'parsererror')[0];
    if (parseErr) {
      const detalhe = (parseErr.textContent || 'XML malformado').replace(/\s+/g, ' ').trim().slice(0, 180);
      return { ok: false, arquivo: nomeArquivo, erro: `XML inválido: ${detalhe}` };
    }

    const isNfe = findTags(doc, 'infNFe').length > 0 || findTags(doc, 'NFe').length > 0;
    const isNfse = findTags(doc, 'InfNfse').length > 0
      || findTags(doc, 'infNFSe').length > 0
      || findTags(doc, 'CompNfse').length > 0
      || findTags(doc, 'NFSe').length > 0
      || findTags(doc, 'ValorServicos').length > 0
      || findTags(doc, 'vServ').length > 0;

    if (!isNfe && !isNfse) {
      return { ok: false, arquivo: nomeArquivo, erro: 'Documento XML não reconhecido como NF-e, NFC-e ou NFS-e.' };
    }

    const chave = extrairChaveAcesso(doc);
    const competencia = extrairCompetencia(doc);
    const vNF = extrairValorTotal(doc);
    const { vIBS, vCBS } = extrairIbsCbs(doc);
    const { fornecedorSimples, possivelUsoPessoal } = inspecionarRessalvasXml(doc);

    return {
      ok: true,
      arquivo: nomeArquivo,
      tipo: isNfe ? 'NF-e/NFC-e' : 'NFS-e',
      chave,
      competencia,
      vNF,
      vIBS,
      vCBS,
      ibsCbsDestacado: round2(vIBS + vCBS),
      fornecedorSimples,
      possivelUsoPessoal,
    };
  }

  function isIgnoredZipEntry(entryName) {
    if (!entryName) return true;
    if (/(^|\/)__MACOSX(\/|$)/i.test(entryName)) return true;
    if (/(^|\/)\._/.test(entryName)) return true;
    return !/\.xml$/i.test(entryName);
  }

  /**
   * Processa FileList ou array de File (XML e ZIP) 100% em memória no navegador.
   */
  async function processarArquivosLocais(files) {
    const chavesVistas = new Set();
    const porMes = new Map();
    let lidos = 0;
    let duplicados = 0;
    let ignorados = 0;
    let notasSimples = 0;
    let notasUsoPessoal = 0;
    const erros = [];

    function acumular(res) {
      if (!res.ok) {
        ignorados++;
        const msg = `${res.arquivo}: ${res.erro}`;
        erros.push(msg);
        if (typeof console !== 'undefined' && console.warn) console.warn('[XmlLocalParser]', msg);
        return;
      }
      if (res.chave && chavesVistas.has(res.chave)) {
        duplicados++;
        return;
      }
      if (res.chave) chavesVistas.add(res.chave);
      lidos++;
      if (res.fornecedorSimples) notasSimples++;
      if (res.possivelUsoPessoal) notasUsoPessoal++;

      const comp = res.competencia || 'sem-data';
      if (!porMes.has(comp)) {
        porMes.set(comp, {
          competencia: comp,
          eligibleEntries: 0,
          creditIbs: 0,
          creditCbs: 0,
          ibsCbsDestacado: 0,
          quantidadeNotas: 0,
        });
      }
      const bucket = porMes.get(comp);
      bucket.quantidadeNotas++;
      bucket.eligibleEntries += res.vNF;
      bucket.creditIbs += res.vIBS;
      bucket.creditCbs += res.vCBS;
      bucket.ibsCbsDestacado += res.ibsCbsDestacado;
    }

    const lista = Array.from(files || []);
    for (const file of lista) {
      const nome = file && file.name ? file.name : 'arquivo';
      if (/\.zip$/i.test(nome)) {
        let arrayBuffer = null;
        let zip = null;
        try {
          if (!global.JSZip || typeof global.JSZip.loadAsync !== 'function') {
            throw new Error('Biblioteca JSZip não carregada no navegador. Verifique a conexão ou recarregue a página.');
          }
          arrayBuffer = await file.arrayBuffer();
          zip = await global.JSZip.loadAsync(arrayBuffer);
          const entries = Object.values(zip.files || {});
          for (const entry of entries) {
            if (entry.dir) continue;
            if (isIgnoredZipEntry(entry.name)) {
              if (!/(^|\/)__MACOSX(\/|$)/i.test(entry.name) && !/(^|\/)\._/.test(entry.name)) {
                ignorados++;
              }
              continue;
            }
            let xmlText = null;
            try {
              xmlText = await entry.async('string');
              if (!xmlText || !xmlText.trim()) {
                ignorados++;
                continue;
              }
              acumular(extrairDeXmlString(xmlText, `${nome} -> ${entry.name}`));
            } catch (entryErr) {
              ignorados++;
              const msg = `${nome} -> ${entry.name}: ${entryErr && entryErr.message ? entryErr.message : String(entryErr)}`;
              erros.push(msg);
              if (typeof console !== 'undefined' && console.error) console.error('[XmlLocalParser]', entryErr);
            } finally {
              xmlText = null;
            }
          }
        } catch (zipErr) {
          ignorados++;
          const msg = `${nome}: falha ao abrir ZIP (${zipErr && zipErr.message ? zipErr.message : String(zipErr)})`;
          erros.push(msg);
          if (typeof console !== 'undefined' && console.error) console.error('[XmlLocalParser]', zipErr);
        } finally {
          zip = null;
          arrayBuffer = null;
        }
      } else if (/\.xml$/i.test(nome)) {
        let xmlText = null;
        try {
          xmlText = await file.text();
          acumular(extrairDeXmlString(xmlText, nome));
        } catch (xmlErr) {
          ignorados++;
          const msg = `${nome}: falha ao ler XML (${xmlErr && xmlErr.message ? xmlErr.message : String(xmlErr)})`;
          erros.push(msg);
          if (typeof console !== 'undefined' && console.error) console.error('[XmlLocalParser]', xmlErr);
        } finally {
          xmlText = null;
        }
      } else {
        ignorados++;
        erros.push(`${nome}: formato ignorado (selecione arquivos .xml ou .zip).`);
      }
    }

    const meses = Array.from(porMes.values())
      .map((m) => ({
        competencia: m.competencia,
        eligibleEntries: round2(m.eligibleEntries),
        creditIbs: round2(m.creditIbs),
        creditCbs: round2(m.creditCbs),
        ibsCbsDestacado: round2(m.ibsCbsDestacado),
        quantidadeNotas: m.quantidadeNotas,
      }))
      .sort((a, b) => a.competencia.localeCompare(b.competencia));

    const totais = meses.reduce(
      (acc, m) => {
        acc.eligibleEntries = round2(acc.eligibleEntries + m.eligibleEntries);
        acc.creditIbs = round2(acc.creditIbs + m.creditIbs);
        acc.creditCbs = round2(acc.creditCbs + m.creditCbs);
        return acc;
      },
      { eligibleEntries: 0, creditIbs: 0, creditCbs: 0 }
    );

    return { lidos, duplicados, ignorados, notasSimples, notasUsoPessoal, meses, totais, erros };
  }

  const api = {
    processarArquivosLocais,
    extrairDeXmlString,
    inspecionarRessalvasXml,
    isIgnoredZipEntry,
    NCM_USO_PESSOAL_PREFIXOS,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.XmlLocalParser = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
