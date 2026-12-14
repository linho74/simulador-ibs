'use strict';
/**
 * Motor de simulação tributária — IBS/CBS fora do DAS (Simples Nacional).
 *
 * Separação conceitual obrigatória:
 *   - dadosInformados  : o que o empresário informou (entrada)
 *   - parametros       : parâmetros tributários (com status oficial/estimativa/hipótese/pendente)
 *   - hipoteses        : premissas metodológicas utilizadas
 *   - resultados       : valores calculados
 *
 * O motor NÃO inventa valores: quando falta informação essencial, retorna
 * situacao = "insuficiente" com a lista de limitações, sem números.
 */

const SEGMENTOS = ['servicos', 'varejo', 'misto'];
const TRIBUTOS_DAS = ['irpj', 'csll', 'cofins', 'pis', 'cpp', 'icms', 'iss', 'ipi'];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const round4 = (v) => Math.round((v + Number.EPSILON) * 10000) / 10000;

function sumDas(das) {
  return TRIBUTOS_DAS.reduce((s, k) => s + num(das && das[k]), 0);
}

/** Alíquotas de CBS e IBS aplicáveis no ano, opcionalmente reescalonadas para uma alíquota total de referência. */
function aliquotasAno(params, ano, totalReferencia) {
  const t = params.transicao && params.transicao.anos && params.transicao.anos[String(ano)];
  if (!t) return null;
  let cbsRef = params.aliquotas_referencia.cbs.valor;
  let ibsRef = params.aliquotas_referencia.ibs.valor;
  if (cbsRef == null || ibsRef == null) return null;
  if (totalReferencia) {
    const fator = totalReferencia / (cbsRef + ibsRef);
    cbsRef *= fator;
    ibsRef *= fator;
  }
  const cbs = Math.max(0, cbsRef * num(t.cbs_fator) - num(t.cbs_reducao_pp));
  const ibs = t.ibs_aliquota_fixa != null ? num(t.ibs_aliquota_fixa) : ibsRef * num(t.ibs_fator);
  return { cbs, ibs, total: cbs + ibs, icmsIssFator: num(t.icms_iss_fator), statusAno: t.status };
}

function reducaoPorId(params, id) {
  const op = (params.reducoes_aliquota.opcoes || []).find((o) => o.id === id);
  return op ? op : params.reducoes_aliquota.opcoes[0];
}

/** Valida entrada e retorna { erros (bloqueantes), avisos }. */
function validar(entrada, params) {
  const erros = [];
  const avisos = [];
  const e = entrada || {};
  if (!e.empresa || !SEGMENTOS.includes(e.empresa.segmento)) erros.push('Segmento de atuação não informado ou inválido.');
  if (!Array.isArray(e.meses) || e.meses.length === 0) erros.push('Nenhum mês informado para análise.');
  if (Array.isArray(e.meses) && e.meses.length > 12) erros.push('O período de análise deve ter no máximo 12 meses.');
  if (!params.transicao.anos[String(e.anoSimulado)]) erros.push('Ano de simulação sem parâmetros de transição cadastrados.');
  if (params.aliquotas_referencia.cbs.valor == null || params.aliquotas_referencia.ibs.valor == null) {
    erros.push('Alíquotas de referência de CBS/IBS não cadastradas pelo administrador.');
  }
  const comps = new Set();
  (e.meses || []).forEach((m, i) => {
    const rot = m.competencia || `mês ${i + 1}`;
    if (!/^\d{4}-\d{2}$/.test(m.competencia || '')) erros.push(`Competência inválida no ${rot}.`);
    if (comps.has(m.competencia)) erros.push(`Competência ${rot} informada mais de uma vez.`);
    comps.add(m.competencia);
    const receita = num(m.receita);
    const das = sumDas(m.das);
    if (receita < 0 || das < 0) erros.push(`Valores negativos em ${rot}.`);
    if (receita > 0 && das === 0) {
      erros.push(`Em ${rot} há receita, mas os valores do DAS por tributo não foram informados. Sem a composição do DAS não é possível separar as parcelas de PIS/Cofins e ICMS/ISS.`);
    }
    if (num(m.exportacao) > receita) erros.push(`Em ${rot}, a receita de exportação é maior que a receita bruta.`);
    if (receita > 0 && das > 0 && num(m.das && m.das.pis) + num(m.das && m.das.cofins) === 0) {
      avisos.push(`Em ${rot}, PIS/Cofins no DAS estão zerados (pode indicar tributação monofásica ou ausência de composição). Verifique os valores.`);
    }
    if (receita > 0 && das / receita > 0.33) {
      avisos.push(`Em ${rot}, o DAS representa mais de 33% da receita — confira os valores informados.`);
    }
  });
  if (e.empresa && e.empresa.segmento === 'misto') {
    const p = num(e.enquadramento && e.enquadramento.percentualServicos);
    if (!(p > 0 && p < 100)) erros.push('Para o segmento Misto, informe o percentual da receita proveniente de serviços (entre 1% e 99%).');
  }
  return { erros, avisos };
}

/** Núcleo de cálculo para um conjunto de alíquotas. */
function calcularCenarios(entrada, params, aliq) {
  const seg = entrada.empresa.segmento;
  const enq = entrada.enquadramento || {};
  const pServ = seg === 'servicos' ? 1 : seg === 'varejo' ? 0 : num(enq.percentualServicos) / 100;
  const redS = reducaoPorId(params, enq.reducaoServicos || 'geral').reducao;
  const redM = reducaoPorId(params, enq.reducaoMercadorias || 'geral').reducao;
  const aliqEfetivaVenda = aliq.total * (pServ * (1 - redS) + (1 - pServ) * (1 - redM));
  const aliqSimples = entrada.aliquotaCreditoSimples != null && entrada.aliquotaCreditoSimples !== ''
    ? Math.max(0, num(entrada.aliquotaCreditoSimples))
    : null;

  let saldoCredor = 0;
  const meses = [...entrada.meses]
    .sort((a, b) => a.competencia.localeCompare(b.competencia))
    .map((m) => {
      const receita = num(m.receita);
      const exportacao = num(m.exportacao);
      const das = m.das || {};
      const dasAtual = sumDas(das);
      const parcelaCbsNoDas = num(das.pis) + num(das.cofins);
      const parcelaIbsNoDas = (num(das.icms) + num(das.iss)) * (1 - aliq.icmsIssFator);
      const dasSimulado = Math.max(0, dasAtual - parcelaCbsNoDas - parcelaIbsNoDas);

      const tributavel = Math.max(0, receita - exportacao);
      const base = entrada.precoMantido ? tributavel / (1 + aliqEfetivaVenda) : tributavel;
      const debito = base * aliqEfetivaVenda;

      const ent = m.entradas || {};
      const credRegular = num(ent.regular) * aliq.total;
      const credDestacado = num(ent.ibsCbsDestacado);
      const credSimples = aliqSimples != null ? num(ent.simples) * aliqSimples : 0;
      const creditoMes = credRegular + credDestacado + credSimples;

      const disponivel = creditoMes + saldoCredor;
      const creditoUtilizado = Math.min(disponivel, debito);
      saldoCredor = disponivel - creditoUtilizado;
      const ibsCbsAPagar = debito - creditoUtilizado;
      const custoSimulado = dasSimulado + ibsCbsAPagar;

      return {
        competencia: m.competencia,
        receita: round2(receita),
        custoAtual: round2(dasAtual),
        dasSimulado: round2(dasSimulado),
        parcelaRetiradaDoDas: round2(dasAtual - dasSimulado),
        debitoIbsCbs: round2(debito),
        creditoApurado: round2(creditoMes),
        creditoUtilizado: round2(creditoUtilizado),
        ibsCbsAPagar: round2(ibsCbsAPagar),
        custoSimulado: round2(custoSimulado),
        diferenca: round2(custoSimulado - dasAtual),
        cargaAtual: receita > 0 ? round4(dasAtual / receita) : null,
        cargaSimulada: receita > 0 ? round4(custoSimulado / receita) : null,
        _raw: { dasAtual, dasSimulado, debito, creditoMes, creditoUtilizado, ibsCbsAPagar, custoSimulado, credSimplesPossivel: num(ent.simples) },
      };
    });

  const tot = meses.reduce(
    (acc, m) => {
      const r = m._raw;
      acc.receita += m.receita;
      acc.custoAtual += r.dasAtual;
      acc.dasSimulado += r.dasSimulado;
      acc.debito += r.debito;
      acc.creditoApurado += r.creditoMes;
      acc.creditoUtilizado += r.creditoUtilizado;
      acc.ibsCbsAPagar += r.ibsCbsAPagar;
      acc.custoSimulado += r.custoSimulado;
      acc.comprasSimples += r.credSimplesPossivel;
      return acc;
    },
    { receita: 0, custoAtual: 0, dasSimulado: 0, debito: 0, creditoApurado: 0, creditoUtilizado: 0, ibsCbsAPagar: 0, custoSimulado: 0, comprasSimples: 0 }
  );
  meses.forEach((m) => delete m._raw);
  const diferenca = tot.custoSimulado - tot.custoAtual;
  return {
    aliquotas: { cbs: round4(aliq.cbs), ibs: round4(aliq.ibs), total: round4(aliq.total), efetivaSobreVendas: round4(aliqEfetivaVenda) },
    meses,
    totais: tot,
    saldoCredorFinal: saldoCredor,
    diferenca,
    percentual: tot.custoAtual > 0 ? diferenca / tot.custoAtual : null,
    aliqSimples,
  };
}

function statusParametrosUsados(params, ano) {
  const lista = [
    { nome: 'Alíquota de referência da CBS', valor: params.aliquotas_referencia.cbs.valor, tipo: 'percentual', status: params.aliquotas_referencia.cbs.status, fonte: params.aliquotas_referencia.cbs.fonte },
    { nome: 'Alíquota de referência do IBS', valor: params.aliquotas_referencia.ibs.valor, tipo: 'percentual', status: params.aliquotas_referencia.ibs.status, fonte: params.aliquotas_referencia.ibs.fonte },
    { nome: `Regras de transição para ${ano}`, valor: null, tipo: 'texto', status: params.transicao.anos[String(ano)].status, fonte: params.transicao.fonte },
    { nome: 'Faixa de sensibilidade (alíquota total)', valor: `${(params.sensibilidade.aliquota_total_minima.valor * 100).toFixed(1)}% a ${(params.sensibilidade.aliquota_total_maxima.valor * 100).toFixed(1)}%`, tipo: 'texto', status: params.sensibilidade.aliquota_total_minima.status, fonte: params.sensibilidade.aliquota_total_minima.fonte },
    { nome: 'Crédito sobre aquisições do regime regular', valor: null, tipo: 'texto', status: params.creditos.fornecedores_regime_regular.status, fonte: params.creditos.fornecedores_regime_regular.fonte + ' ' + params.creditos.fornecedores_regime_regular.observacao },
    { nome: 'Crédito sobre aquisições de optantes do Simples', valor: params.creditos.fornecedores_simples.valor, tipo: 'percentual', status: params.creditos.fornecedores_simples.status, fonte: params.creditos.fornecedores_simples.fonte },
  ];
  return lista;
}

/**
 * Executa a simulação completa.
 * @returns {object} relatório estruturado
 */
function simular(entrada, params) {
  const { erros, avisos } = validar(entrada, params);
  const ano = entrada && entrada.anoSimulado;
  const base = {
    versaoParametros: params.versao,
    anoSimulado: ano,
    geradoEm: new Date().toISOString(),
    dadosInformados: resumoEntrada(entrada),
    hipoteses: params.hipoteses_gerais,
    avisos,
  };
  if (erros.length) {
    return {
      ...base,
      situacao: 'insuficiente',
      classificacao: 'inconclusivo',
      limitacoes: erros,
      mensagem: 'Não há informações suficientes para um cálculo confiável. Corrija os itens indicados para obter o resultado.',
    };
  }

  const aliq = aliquotasAno(params, ano);
  const principal = calcularCenarios(entrada, params, aliq);
  const sMin = calcularCenarios(entrada, params, aliquotasAno(params, ano, params.sensibilidade.aliquota_total_minima.valor));
  const sMax = calcularCenarios(entrada, params, aliquotasAno(params, ano, params.sensibilidade.aliquota_total_maxima.valor));

  const limitacoes = [];
  if (principal.totais.custoAtual <= 0) {
    return {
      ...base,
      situacao: 'insuficiente',
      classificacao: 'inconclusivo',
      limitacoes: ['O custo tributário atual (DAS) do período é zero; não é possível calcular variação percentual.'],
      mensagem: 'Não há informações suficientes para um cálculo confiável.',
    };
  }

  const n = principal.meses.length;
  const pct = principal.percentual;
  const limiar = params.sensibilidade.limiar_neutralidade.valor;
  const motivosAmarelo = [];

  const pcts = [sMin.percentual, sMax.percentual, pct];
  if (Math.sign(sMin.percentual) !== Math.sign(sMax.percentual)) {
    motivosAmarelo.push('O resultado muda de sentido (aumento/redução) dentro da faixa de alíquotas considerada na análise de sensibilidade.');
  }
  if (Math.abs(pct) < limiar) {
    motivosAmarelo.push(`A diferença entre os cenários é inferior a ${(limiar * 100).toFixed(1)}%, o que é tratado como neutro/inconclusivo.`);
  }
  const semDadosCompras = !entrada.semCompras && principal.totais.creditoApurado === 0 && principal.totais.comprasSimples === 0;
  if (semDadosCompras) {
    limitacoes.push('Nenhuma aquisição foi informada e não foi declarada a inexistência de compras. Créditos de IBS/CBS podem estar subestimados.');
    if (principal.diferenca > 0) motivosAmarelo.push('Há indicação de aumento, mas as aquisições (que geram créditos) não foram informadas — o resultado depende dessa validação.');
  }
  if (principal.aliqSimples == null && principal.totais.comprasSimples > 0) {
    limitacoes.push('Créditos sobre compras de fornecedores optantes do Simples não foram estimados (não há percentual padrão oficial). O cálculo é conservador nesse ponto.');
    const creditoMaximoPossivel = principal.totais.comprasSimples * aliq.total;
    if (principal.diferenca > 0 && creditoMaximoPossivel >= principal.diferenca) {
      motivosAmarelo.push('Os créditos de compras de optantes do Simples, não estimados, poderiam alterar o sentido do resultado.');
    }
  }
  if (principal.saldoCredorFinal > 0.005) {
    limitacoes.push('Restou saldo credor de IBS/CBS ao final do período. Ele foi apresentado separadamente e não reduziu o custo calculado (possível ressarcimento, conforme LC 214/2025).');
  }
  const paramsNaoOficiais = statusParametrosUsados(params, ano).filter((p) => p.status !== 'oficial');
  if (paramsNaoOficiais.length) {
    limitacoes.push(`${paramsNaoOficiais.length} parâmetro(s) utilizado(s) não são oficiais (estimativas ou hipóteses) e dependem de validação por especialista tributário.`);
  }

  let classificacao;
  if (motivosAmarelo.length) classificacao = 'inconclusivo';
  else classificacao = principal.diferenca < 0 ? 'economia' : 'aumento';

  const t = principal.totais;
  const resultados = {
    custoAtual: round2(t.custoAtual),
    custoSimulado: round2(t.custoSimulado),
    dasSimulado: round2(t.dasSimulado),
    debitoIbsCbs: round2(t.debito),
    creditosApurados: round2(t.creditoApurado),
    creditosUtilizados: round2(t.creditoUtilizado),
    ibsCbsAPagar: round2(t.ibsCbsAPagar),
    saldoCredorFinal: round2(principal.saldoCredorFinal),
    impactoPeriodo: round2(principal.diferenca),
    impactoMensalMedio: round2(principal.diferenca / n),
    impactoAnualEstimado: round2((principal.diferenca / n) * 12),
    percentual: round4(pct),
    receitaPeriodo: round2(t.receita),
    cargaAtual: t.receita > 0 ? round4(t.custoAtual / t.receita) : null,
    cargaSimulada: t.receita > 0 ? round4(t.custoSimulado / t.receita) : null,
    sensibilidade: {
      aliquotaMinima: params.sensibilidade.aliquota_total_minima.valor,
      aliquotaMaxima: params.sensibilidade.aliquota_total_maxima.valor,
      percentualMinimo: round4(Math.min(...pcts)),
      percentualMaximo: round4(Math.max(...pcts)),
      percentualComAliquotaMinima: round4(sMin.percentual),
      percentualComAliquotaMaxima: round4(sMax.percentual),
    },
    aliquotas: principal.aliquotas,
    meses: principal.meses,
    composicao: {
      retiradoDoDas: round2(t.custoAtual - t.dasSimulado),
      debitoIbsCbs: round2(t.debito),
      creditosUtilizados: round2(t.creditoUtilizado),
    },
  };

  return {
    ...base,
    situacao: 'calculado',
    classificacao,
    motivosInconclusivo: motivosAmarelo,
    limitacoes,
    parametrosUtilizados: statusParametrosUsados(params, ano),
    resultados,
    fatores: explicarFatores(entrada, resultados),
  };
}

function resumoEntrada(e) {
  if (!e || !e.empresa) return {};
  return {
    segmento: e.empresa.segmento,
    cnae: e.empresa.cnae || null,
    uf: e.empresa.uf || null,
    municipio: e.empresa.municipio || null,
    faturamentoMedio: num(e.empresa.faturamentoMedio),
    quantidadeMeses: Array.isArray(e.meses) ? e.meses.length : 0,
    competencias: Array.isArray(e.meses) ? e.meses.map((m) => m.competencia).sort() : [],
    enquadramento: e.enquadramento || {},
    semCompras: !!e.semCompras,
    aliquotaCreditoSimples: e.aliquotaCreditoSimples ?? null,
    precoMantido: !!e.precoMantido,
    percentualVendasB2B: e.enquadramento && e.enquadramento.percentualB2B != null ? num(e.enquadramento.percentualB2B) : null,
  };
}

function brl(v) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function explicarFatores(entrada, r) {
  const f = [];
  f.push({
    titulo: 'Parcelas que deixam o DAS',
    efeito: 'reduz',
    valor: r.composicao.retiradoDoDas,
    texto: `Ao recolher IBS/CBS fora do DAS, as parcelas de PIS/Cofins (e a parcela de ICMS/ISS convertida em IBS no ano simulado) deixam de ser pagas no DAS: ${brl(r.composicao.retiradoDoDas)} no período.`,
  });
  f.push({
    titulo: 'Débito de IBS/CBS no regime regular',
    efeito: 'aumenta',
    valor: r.composicao.debitoIbsCbs,
    texto: `Aplicando a alíquota efetiva de ${(r.aliquotas.efetivaSobreVendas * 100).toFixed(2)}% sobre a receita tributável, o débito estimado é de ${brl(r.composicao.debitoIbsCbs)}.`,
  });
  f.push({
    titulo: 'Créditos sobre aquisições',
    efeito: 'reduz',
    valor: r.composicao.creditosUtilizados,
    texto: `Créditos de IBS/CBS das aquisições informadas abatem ${brl(r.composicao.creditosUtilizados)} do débito. Quanto maior a proporção de compras de fornecedores do regime regular, maior o crédito.`,
  });
  const cargaAt = r.cargaAtual != null ? (r.cargaAtual * 100).toFixed(2) + '%' : 'n/d';
  f.push({
    titulo: 'Alíquota efetiva atual do Simples',
    efeito: 'contexto',
    valor: null,
    texto: `A carga atual do DAS sobre a receita é de ${cargaAt}. Empresas com baixa alíquota efetiva no Simples e poucas compras tendem a ter aumento de custo ao optar pelo regime regular.`,
  });
  const b2b = entrada.enquadramento && entrada.enquadramento.percentualB2B;
  if (b2b != null && b2b !== '') {
    f.push({
      titulo: 'Clientes pessoa jurídica (efeito comercial, não quantificado)',
      efeito: 'contexto',
      valor: null,
      texto: `Você informou que cerca de ${num(b2b)}% das vendas são para empresas. Clientes do regime regular aproveitam crédito integral do IBS/CBS destacado por fornecedores do regime regular, o que pode ser uma vantagem competitiva não refletida no custo tributário.`,
    });
  }
  return f;
}

module.exports = { simular, validar, aliquotasAno, sumDas, TRIBUTOS_DAS, SEGMENTOS };
