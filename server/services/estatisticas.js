'use strict';
/**
 * Base estatística anonimizada da plataforma.
 * - Armazena somente indicadores agregáveis (sem nome, CNPJ, e-mail, município ou valores absolutos).
 * - Evita distorção por duplicidade via chave HMAC do participante (upsert).
 * - Respeita k-anonimato (minimo_participantes_grupo) antes de divulgar médias por grupo.
 */
const crypto = require('node:crypto');
const db = require('../db');
const config = require('../config');
const { SEGMENTOS } = require('../engine/simulador');

const REGIOES = {
  AC: 'Norte', AM: 'Norte', AP: 'Norte', PA: 'Norte', RO: 'Norte', RR: 'Norte', TO: 'Norte',
  AL: 'Nordeste', BA: 'Nordeste', CE: 'Nordeste', MA: 'Nordeste', PB: 'Nordeste', PE: 'Nordeste', PI: 'Nordeste', RN: 'Nordeste', SE: 'Nordeste',
  DF: 'Centro-Oeste', GO: 'Centro-Oeste', MS: 'Centro-Oeste', MT: 'Centro-Oeste',
  ES: 'Sudeste', MG: 'Sudeste', RJ: 'Sudeste', SP: 'Sudeste',
  PR: 'Sul', RS: 'Sul', SC: 'Sul',
};

function hmac(valor) {
  return crypto.createHmac('sha256', config.secret).update(String(valor)).digest('hex');
}

function faixaFaturamento(mensal) {
  const anual = Number(mensal || 0) * 12;
  if (anual <= 180000) return 'ate_180k';
  if (anual <= 360000) return '180k_360k';
  if (anual <= 720000) return '360k_720k';
  if (anual <= 1800000) return '720k_1800k';
  if (anual <= 3600000) return '1800k_3600k';
  return 'acima_3600k';
}

function registrarEstatistica(entrada, relatorio, params) {
  if (!relatorio || relatorio.situacao !== 'calculado' || relatorio.status === 'inconclusive' || !relatorio.resultados) {
    return { salvo: false, motivo: 'nao_calculado_ou_inconclusivo' };
  }
  const pct = relatorio.resultados.percentual;
  const maxValido = params.estatisticas.impacto_maximo_valido.valor;
  if (pct == null || !Number.isFinite(pct) || Math.abs(pct) > maxValido) {
    return { salvo: false, motivo: 'fora_da_faixa_valida' };
  }

  const seg = entrada.empresa && entrada.empresa.segmento;
  if (!SEGMENTOS.includes(seg)) return { salvo: false, motivo: 'segmento_invalido' };

  const receitaMediaMensal = relatorio.results && relatorio.results.monthsCount > 0
    ? relatorio.results.revenueTotal / relatorio.results.monthsCount
    : Number((entrada.empresa && entrada.empresa.faturamentoMedio) || 0);

  const idParticipante = (entrada.empresa.email || '').trim().toLowerCase()
    || `${seg}|${entrada.empresa.cnae || ''}|${entrada.empresa.uf || ''}|${faixaFaturamento(receitaMediaMensal)}`;
  const chaveParticipante = hmac(`part:${idParticipante}:${entrada.anoSimulado}`);

  const resumoMeses = (entrada.meses || [])
    .map((m) => `${m.competencia}:${Math.round(Number(m.receita || 0))}`)
    .sort()
    .join(',');
  const chaveDados = hmac(`dados:${seg}:${entrada.anoSimulado}:${resumoMeses}`);

  const agora = new Date();
  const iso = agora.toISOString();
  const mesRegistro = iso.slice(0, 7);
  const faixa = faixaFaturamento(receitaMediaMensal);
  const regiao = REGIOES[String(entrada.empresa.uf || '').toUpperCase()] || null;

  db.prepare(`
    INSERT INTO estatisticas (
      segmento, faixa_faturamento, regiao, ano_simulado, impacto_percentual,
      classificacao, meses_analisados, versao_parametros, chave_participante,
      chave_dados, mes_registro, criado_em, atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chave_participante) DO UPDATE SET
      segmento = excluded.segmento,
      faixa_faturamento = excluded.faixa_faturamento,
      regiao = excluded.regiao,
      impacto_percentual = excluded.impacto_percentual,
      classificacao = excluded.classificacao,
      meses_analisados = excluded.meses_analisados,
      versao_parametros = excluded.versao_parametros,
      chave_dados = excluded.chave_dados,
      mes_registro = excluded.mes_registro,
      atualizado_em = excluded.atualizado_em
  `).run(
    seg,
    faixa,
    regiao,
    Number(entrada.anoSimulado),
    pct,
    relatorio.classificacao,
    relatorio.dadosInformados.quantidadeMeses,
    relatorio.versaoParametros,
    chaveParticipante,
    chaveDados,
    mesRegistro,
    iso,
    iso
  );

  return { salvo: true };
}

function mediana(ordenado) {
  const n = ordenado.length;
  if (!n) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 0 ? (ordenado[mid - 1] + ordenado[mid]) / 2 : ordenado[mid];
}

function mediaAparada(ordenado, minParaAparar, pctAparo) {
  const n = ordenado.length;
  if (!n) return null;
  let fatia = ordenado;
  if (n >= minParaAparar) {
    const corte = Math.floor(n * pctAparo);
    if (corte > 0 && n - 2 * corte > 0) fatia = ordenado.slice(corte, n - corte);
  }
  return fatia.reduce((a, b) => a + b, 0) / fatia.length;
}

function obterPainelPublico(ano, params) {
  const anoNum = Number(ano || 2033);
  const minGrupo = params.estatisticas.minimo_participantes_grupo.valor;
  const minAparar = params.estatisticas.minimo_para_aparar.valor;
  const pctAparo = params.estatisticas.percentual_aparo.valor;

  const linhas = db.prepare(`
    SELECT segmento, impacto_percentual, classificacao, mes_registro
    FROM estatisticas
    WHERE ano_simulado = ?
  `).all(anoNum);

  const porSegmento = {};
  for (const seg of SEGMENTOS) {
    const regs = linhas.filter((r) => r.segmento === seg);
    const n = regs.length;
    if (n < minGrupo) {
      porSegmento[seg] = {
        consolidado: false,
        participantes: n,
        minimoNecessario: minGrupo,
        media: null,
        mediana: null,
        distribuicao: null,
      };
    } else {
      const vals = regs.map((r) => r.impacto_percentual).sort((a, b) => a - b);
      const dist = { economia: 0, aumento: 0, inconclusivo: 0 };
      regs.forEach((r) => {
        if (dist[r.classificacao] != null) dist[r.classificacao]++;
      });
      porSegmento[seg] = {
        consolidado: true,
        participantes: n,
        minimoNecessario: minGrupo,
        media: Math.round(mediaAparada(vals, minAparar, pctAparo) * 10000) / 10000,
        mediana: Math.round(mediana(vals) * 10000) / 10000,
        distribuicao: dist,
      };
    }
  }

  // Evolução mensal (somente meses com >= minGrupo participantes no total)
  const mesesUnicos = [...new Set(linhas.map((r) => r.mes_registro))].sort();
  const evolucao = [];
  for (const mes of mesesUnicos) {
    const ateMes = linhas.filter((r) => r.mes_registro <= mes);
    if (ateMes.length < minGrupo) continue;
    const ponto = { mes, totalParticipantes: ateMes.length };
    for (const seg of SEGMENTOS) {
      const vals = ateMes.filter((r) => r.segmento === seg).map((r) => r.impacto_percentual).sort((a, b) => a - b);
      ponto[seg] = vals.length >= minGrupo ? Math.round(mediaAparada(vals, minAparar, pctAparo) * 10000) / 10000 : null;
    }
    evolucao.push(ponto);
  }

  // Média consolidada geral (somente quando total de simulações válidas >= minGrupo)
  const todosVals = linhas.map((r) => r.impacto_percentual).sort((a, b) => a - b);
  const totalSimulations = todosVals.length;
  const quorumTarget = 5;
  const meanRatio = totalSimulations > 0 ? mediaAparada(todosVals, minAparar, pctAparo) : null;
  const medianRatio = totalSimulations > 0 ? mediana(todosVals) : null;
  const meanDiffPct = meanRatio != null ? Math.round(meanRatio * 1000) / 10 : 0;
  const medianDiffPct = medianRatio != null ? Math.round(medianRatio * 1000) / 10 : 0;
  const increaseCount = linhas.filter((r) => r.impacto_percentual > 0).length;
  const decreaseCount = linhas.filter((r) => r.impacto_percentual < 0).length;
  const increasePct = totalSimulations > 0 ? Math.round((increaseCount / totalSimulations) * 100) : 0;
  const decreasePct = totalSimulations > 0 ? Math.round((decreaseCount / totalSimulations) * 100) : 0;
  const baseStatus = totalSimulations >= quorumTarget ? 'Consolidada' : 'Preliminar';

  const segments = {
    'Serviços': linhas.filter((r) => r.segmento === 'servicos').length,
    Varejo: linhas.filter((r) => r.segmento === 'varejo').length,
    Misto: linhas.filter((r) => r.segmento === 'misto').length,
  };

  const geral = totalSimulations >= minGrupo
    ? {
        consolidado: true,
        participantes: totalSimulations,
        minimoNecessario: minGrupo,
        media: Math.round(meanRatio * 10000) / 10000,
        mediana: Math.round(medianRatio * 10000) / 10000,
      }
    : {
        consolidado: false,
        participantes: totalSimulations,
        minimoNecessario: minGrupo,
        media: null,
        mediana: null,
      };

  return {
    // Formato padronizado do Termômetro Real • Ref. 2027
    yearRef: anoNum,
    quorumTarget,
    totalSimulations,
    meanDiffPct,
    medianDiffPct,
    baseStatus,
    increaseCount,
    increasePct,
    decreaseCount,
    decreasePct,
    segments,
    updatedAt: new Date().toISOString(),
    // Campos complementares para gráficos e cards por segmento
    anoReferencia: anoNum,
    minimoPorGrupo: minGrupo,
    totalParticipantes: totalSimulations,
    geral,
    segmentos: porSegmento,
    evolucao,
  };
}

module.exports = { registrarEstatistica, obterPainelPublico };
