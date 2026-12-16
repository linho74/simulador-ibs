'use strict';
/**
 * Extração local em memória de demonstrativos PGDAS-D (PDF) diretamente no navegador.
 * - LGPD: o arquivo PDF nunca é enviado pela rede nem gravado em disco.
 * - Usa pdfjs-dist servido localmente (/vendor/pdfjs/) com fallback para CDN oficial.
 * - Descarta referências de ArrayBuffer/Uint8Array e destrói o documento imediatamente após a leitura.
 */
(function (global) {
  const MONEY_RE = /\d{1,3}(?:\.\d{3})*,\d{2}/g;
  const parseMoney = (s) => Number(String(s).replace(/\./g, '').replace(',', '.'));
  const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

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

  let pdfjsPromise = null;

  async function carregarPdfJs() {
    if (pdfjsPromise) return pdfjsPromise;
    pdfjsPromise = (async () => {
      const fontes = [
        {
          lib: '/vendor/pdfjs/pdf.min.mjs',
          worker: '/vendor/pdfjs/pdf.worker.min.mjs',
        },
        {
          lib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
          worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
        },
      ];
      let ultimoErro = null;
      for (const f of fontes) {
        try {
          const mod = await import(f.lib);
          const lib = mod.default || mod;
          if (lib && lib.GlobalWorkerOptions) {
            lib.GlobalWorkerOptions.workerSrc = f.worker;
          }
          if (lib && typeof lib.getDocument === 'function') {
            return lib;
          }
        } catch (err) {
          ultimoErro = err;
        }
      }
      pdfjsPromise = null;
      throw ultimoErro || new Error('Biblioteca pdfjs-dist indisponível.');
    })();
    return pdfjsPromise;
  }

  function cabecalhoTributos(linha) {
    const tokens = linha.split(' ').map((t) => t.replace(/[^\wÀ-ú/]/g, ''));
    const chaves = [];
    for (const t of tokens) {
      const m = MAPA_TRIBUTOS.find((x) => x.re.test(t));
      if (m && !chaves.includes(m.chave)) chaves.push(m.chave);
    }
    return chaves.length >= 6 && chaves.includes('irpj') && chaves.includes('cofins') ? chaves : null;
  }

  function extrairValorRotulo(linhas, regex) {
    for (let i = 0; i < linhas.length; i++) {
      if (!regex.test(linhas[i])) continue;
      const vals = (linhas[i].match(MONEY_RE) || []).map(parseMoney);
      if (vals.length) return vals[vals.length - 1];
      if (i + 1 < linhas.length) {
        const nextVals = (linhas[i + 1].match(MONEY_RE) || []).map(parseMoney);
        if (nextVals.length) return nextVals[nextVals.length - 1];
      }
    }
    return null;
  }

  function interpretarLinhasPgdas(linhas) {
    const avisos = [];
    const texto = linhas.join('\n');
    const out = {
      competencia: null,
      receita: null,
      exportacao: 0,
      das: null,
      totalDas: null,
      dasTotal: null,
      dasConsumptionPortion: null,
    };

    // 1. Competência (MM/AAAA -> AAAA-MM)
    const mPa = texto.match(/Per[ií]odo\s+de\s+Apura[cç][aã]o[^0-9]{0,25}(\d{2})\/(\d{4})/i)
      || texto.match(/\bPA[:\s]+(\d{2})\/(\d{4})/i)
      || texto.match(/Compet[eê]ncia[^0-9]{0,20}(\d{2})\/(\d{4})/i);
    if (mPa) out.competencia = `${mPa[2]}-${mPa[1]}`;
    else avisos.push('Período de apuração (MM/AAAA) não identificado.');

    // 2. Receita Bruta do Período (RPA)
    const linhaRpa = linhas.find((l) => /Receita\s+Bruta\s+do\s+PA\s*\(RPA\)|Receita\s+Bruta\s+do\s+Per[ií]odo/i.test(l));
    if (linhaRpa) {
      const vals = (linhaRpa.match(MONEY_RE) || []).map(parseMoney);
      if (vals.length >= 3) {
        out.receita = vals[vals.length - 1];
        out.exportacao = vals[vals.length - 2];
      } else if (vals.length >= 1) {
        out.receita = vals[vals.length - 1];
      }
    }
    if (out.receita == null) {
      avisos.push('Receita bruta do período (RPA) não identificada.');
    }

    // 3. Tabela de tributos do DAS (priorizando "Total Geral da Empresa")
    const idxTotalGeral = linhas.findIndex((l) => /Total\s+Geral\s+da\s+Empresa/i.test(l));
    const candidatos = [];
    linhas.forEach((l, i) => {
      const cab = cabecalhoTributos(l);
      if (cab) candidatos.push({ i, cab });
    });
    const escolhido = candidatos.find((c) => idxTotalGeral >= 0 && c.i > idxTotalGeral)
      || candidatos[candidatos.length - 1];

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

    // 4. Fallback para Valor Total do Débito Declarado / Total Geral
    if (out.totalDas == null) {
      out.totalDas = extrairValorRotulo(
        linhas,
        /Valor\s+Total\s+do\s+D[eé]bito\s+Declarado|Total\s+do\s+D[eé]bito\s+Declarado|Total\s+Geral\s+do\s+DAS|Total\s+a\s+Pagar/i
      );
    }

    if (out.das) {
      const soma = Object.values(out.das).reduce((a, b) => a + b, 0);
      out.dasTotal = out.totalDas != null ? round2(out.totalDas) : round2(soma);
      out.dasConsumptionPortion = round2(out.das.pis + out.das.cofins + out.das.icms + out.das.iss);
    } else if (out.totalDas != null) {
      out.dasTotal = round2(out.totalDas);
      avisos.push('Composição por tributo (PIS/Cofins/ICMS/ISS) não identificada — informe a parcela manualmente.');
    } else {
      avisos.push('Valores do DAS não identificados — preencha manualmente na tabela.');
    }

    // 5. Grau de confiança
    let confianca = 'baixa';
    if (out.das && out.competencia && out.receita != null) {
      const soma = Object.values(out.das).reduce((a, b) => a + b, 0);
      if (out.totalDas != null && Math.abs(soma - out.totalDas) > 0.05) {
        avisos.push(`A soma dos tributos (${soma.toFixed(2)}) difere do total identificado (${out.totalDas.toFixed(2)}).`);
        confianca = 'media';
      } else {
        confianca = out.totalDas != null ? 'alta' : 'media';
      }
    } else if (out.dasTotal != null || out.receita != null) {
      confianca = 'media';
    }

    return { ...out, confianca, avisos };
  }

  async function extrairPgdasLocal(file) {
    let arrayBuffer = null;
    let bytes = null;
    let doc = null;

    try {
      arrayBuffer = await file.arrayBuffer();
      bytes = new Uint8Array(arrayBuffer);

      // Verifica assinatura %PDF-
      const header = String.fromCharCode(bytes[0] || 0, bytes[1] || 0, bytes[2] || 0, bytes[3] || 0, bytes[4] || 0);
      if (header !== '%PDF-') {
        return {
          ok: false,
          arquivo: file.name,
          confianca: 'baixa',
          avisos: ['O arquivo selecionado não é um PDF válido.'],
        };
      }

      const pdfjs = await carregarPdfJs();
      doc = await pdfjs.getDocument({
        data: bytes,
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
          const y = Math.round(it.transform[5] / 2) * 2;
          if (!grupos.has(y)) grupos.set(y, []);
          grupos.get(y).push({ x: it.transform[4], s: it.str });
        }
        [...grupos.entries()]
          .sort((a, b) => b[0] - a[0])
          .forEach(([, items]) => {
            linhas.push(items.sort((a, b) => a.x - b.x).map((i) => i.s.trim()).join(' ').replace(/\s+/g, ' '));
          });
      }

      if (!linhas.length) {
        return {
          ok: false,
          arquivo: file.name,
          confianca: 'baixa',
          avisos: ['Não foi possível extrair texto do PDF (pode ser uma imagem digitalizada). Preencha os valores manualmente na tabela.'],
        };
      }

      const resultado = interpretarLinhasPgdas(linhas);
      const pareceSimples = /Simples\s+Nacional|PGDAS/i.test(linhas.join(' '));
      if (!pareceSimples) {
        resultado.avisos.unshift('O documento não parece ser um demonstrativo PGDAS-D. Revise os valores preenchidos.');
      }

      return { ok: true, arquivo: file.name, ...resultado };
    } catch (err) {
      return {
        ok: false,
        arquivo: file.name,
        confianca: 'baixa',
        avisos: [`Não foi possível ler o PDF localmente (${err && err.message ? err.message : 'erro inesperado'}). Preencha os valores manualmente na tabela.`],
      };
    } finally {
      // LGPD: libera documento PDF e descarta referências do ArrayBuffer/Uint8Array da memória imediatamente
      if (doc && typeof doc.destroy === 'function') {
        try { await doc.destroy(); } catch (_) { /* noop */ }
      }
      doc = null;
      bytes = null;
      arrayBuffer = null;
    }
  }

  global.PgdasLocalParser = {
    extrairPgdasLocal,
    interpretarLinhasPgdas,
  };
})(window);
