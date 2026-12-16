'use strict';
(function (global) {
/**
 * Motor de cálculo tributário (TaxEngine) — IBS/CBS fora do DAS (Simples Nacional).
 * Base normativa: EC 132/2023 e LC 214/2025 (art. 41, §3º — Simples Híbrido).
 *
 * Separação rigorosa de dados no retorno:
 *   - declaredData   : dados informados pelo usuário ou extraídos dos arquivos revisados
 *   - officialParams : alíquotas e percentuais informados/validados pelo usuário ou especialista
 *   - assumptions    : hipóteses metodológicas aplicadas
 *   - results        : valores calculados (null quando status === 'inconclusive' por falta de dados)
 *
 * Regra de segurança: o motor NÃO inventa alíquotas padrão. Se revenueTotal <= 0,
 * dasTotal <= 0 ou aliqIbsPct / aliqCbsPct não forem informadas, retorna
 * status = "inconclusive" listando exatamente quais parâmetros estão ausentes.
 */

const SEGMENTOS = ['servicos', 'varejo', 'misto'];
const TRIBUTOS_DAS = ['irpj', 'csll', 'cofins', 'pis', 'cpp', 'icms', 'iss', 'ipi'];

function toNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const round4 = (v) => Math.round((v + Number.EPSILON) * 10000) / 10000;

function brl(v) {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function sumDas(das) {
  return TRIBUTOS_DAS.reduce((s, k) => s + num(das && das[k]), 0);
}

/** Alíquotas de referência da tabela versionada (usadas apenas como apoio, nunca inventadas pelo motor). */
function aliquotasAno(params, ano, totalReferencia) {
  const t = params && params.transicao && params.transicao.anos && params.transicao.anos[String(ano)];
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

/** Extrai os parâmetros oficiais/validados informados na entrada (sem inventar defaults). */
function extrairParametrosOficiais(entrada) {
  const e = entrada || {};
  const p = e.officialParams || e.parametrosValidados || {};
  const aliqIbsPct = toNumOrNull(p.aliqIbsPct ?? e.aliqIbsPct);
  const aliqCbsPct = toNumOrNull(p.aliqCbsPct ?? e.aliqCbsPct);
  const creditRatePct = toNumOrNull(p.creditRatePct ?? e.creditRatePct);
  const anoSimulado = toNumOrNull(p.anoSimulado ?? e.anoSimulado);
  const referenciaNormativa = String(
    p.referenciaNormativa || e.referenciaNormativa || (anoSimulado ? `Referência ${anoSimulado} — LC 214/2025` : 'LC 214/2025')
  ).trim();

  return {
    aliqIbsPct,
    aliqCbsPct,
    aliqTotalPct: aliqIbsPct != null && aliqCbsPct != null ? round4(aliqIbsPct + aliqCbsPct) : null,
    creditRatePct,
    anoSimulado,
    referenciaNormativa,
  };
}

/** Normaliza cada mês da entrada, aceitando formato novo (dasTotal + dasConsumptionPortion) e legado (das por tributo). */
function normalizarMeses(entrada) {
  const rawMeses = Array.isArray(entrada && entrada.meses) ? entrada.meses : [];
  return rawMeses.map((m) => {
    const receita = num(m.receita ?? m.revenue);
    const exportacao = num(m.exportacao);
    const dasObj = m.das || null;
    const dasTotalInformado = toNumOrNull(m.dasTotal);
    const dasTotal = dasTotalInformado != null ? dasTotalInformado : sumDas(dasObj);

    const consumoInformado = toNumOrNull(m.dasConsumptionPortion ?? m.parcelaConsumoDas);
    let dasConsumptionPortion = 0;
    if (consumoInformado != null) {
      dasConsumptionPortion = consumoInformado;
    } else if (dasObj) {
      dasConsumptionPortion = num(dasObj.pis) + num(dasObj.cofins) + num(dasObj.icms) + num(dasObj.iss);
    }

    const ent = m.entradas || {};
    const eligibleEntries = num(ent.eligibleEntries ?? ent.aquisicoesElegiveis ?? ent.regular);
    const creditIbs = num(ent.creditIbs);
    const creditCbs = num(ent.creditCbs);
    const ibsCbsDestacado = num(ent.ibsCbsDestacado);
    const highlightedCredits = (creditIbs > 0 || creditCbs > 0)
      ? creditIbs + creditCbs
      : ibsCbsDestacado;

    return {
      competencia: String(m.competencia || '').trim(),
      receita,
      exportacao,
      dasTotal,
      dasConsumptionPortion,
      entradas: {
        eligibleEntries,
        creditIbs,
        creditCbs,
        ibsCbsDestacado: highlightedCredits,
        simples: num(ent.simples),
      },
    };
  });
}

function extrairB2bSalesPct(entrada) {
  const e = entrada || {};
  const raw = e.empresa?.b2bSalesPct
    ?? e.empresa?.percentualB2B
    ?? e.enquadramento?.percentualB2B
    ?? e.b2bSalesPct;
  return toNumOrNull(raw);
}

/** Valida entrada e retorna { missingParams, erros, avisos, mesesNorm, officialParams, b2bSalesPct }. */
function validar(entrada, _params) {
  const missingParams = [];
  const erros = [];
  const avisos = [];
  const e = entrada || {};
  const officialParams = extrairParametrosOficiais(e);
  const mesesNorm = normalizarMeses(e);
  const b2bSalesPct = extrairB2bSalesPct(e);

  if (!e.empresa || !SEGMENTOS.includes(e.empresa.segmento)) {
    missingParams.push('segmento');
    erros.push('Segmento de atuação (Serviços, Varejo ou Misto) não informado ou inválido.');
  }

  if (mesesNorm.length === 0) {
    missingParams.push('meses');
    erros.push('Nenhum mês informado para análise (informe de 1 a 12 meses).');
  } else if (mesesNorm.length > 12) {
    erros.push('O período de análise deve ter no máximo 12 meses.');
  }

  const comps = new Set();
  mesesNorm.forEach((m, i) => {
    const rot = m.competencia || `mês ${i + 1}`;
    if (!/^\d{4}-\d{2}$/.test(m.competencia)) {
      erros.push(`Competência inválida no ${rot} (use o formato AAAA-MM).`);
    } else if (comps.has(m.competencia)) {
      erros.push(`Competência ${rot} informada mais de uma vez.`);
    }
    comps.add(m.competencia);

    if (m.receita < 0 || m.dasTotal < 0 || m.dasConsumptionPortion < 0) {
      erros.push(`Valores negativos informados em ${rot}.`);
    }
    if (m.exportacao > m.receita) {
      erros.push(`Em ${rot}, a receita de exportação é maior que a receita bruta.`);
    }
    if (m.dasConsumptionPortion > m.dasTotal + 0.01 && m.dasTotal > 0) {
      avisos.push(`Em ${rot}, a parcela de PIS/Cofins/ICMS/ISS (${brl(m.dasConsumptionPortion)}) supera o DAS total pago (${brl(m.dasTotal)}); o DAS residual foi limitado a R$ 0,00.`);
    }
    if (m.receita > 0 && m.dasTotal / m.receita > 0.33) {
      avisos.push(`Em ${rot}, o DAS representa mais de 33% da receita bruta — confira os valores informados.`);
    }
  });

  const revenueTotal = mesesNorm.reduce((s, m) => s + m.receita, 0);
  const dasTotal = mesesNorm.reduce((s, m) => s + m.dasTotal, 0);

  if (revenueTotal <= 0) {
    missingParams.push('revenueTotal');
    erros.push('Receita bruta total do período (revenueTotal) deve ser maior que zero.');
  }
  if (dasTotal <= 0) {
    missingParams.push('dasTotal');
    erros.push('DAS total pago no período (dasTotal) deve ser maior que zero.');
  }
  if (officialParams.aliqIbsPct == null || officialParams.aliqIbsPct < 0) {
    missingParams.push('aliqIbsPct');
    erros.push('Alíquota efetiva de IBS (aliqIbsPct) não informada. O motor não assume alíquota padrão inventada.');
  }
  if (officialParams.aliqCbsPct == null || officialParams.aliqCbsPct < 0) {
    missingParams.push('aliqCbsPct');
    erros.push('Alíquota efetiva de CBS (aliqCbsPct) não informada. O motor não assume alíquota padrão inventada.');
  }
  if (officialParams.creditRatePct != null && (officialParams.creditRatePct < 0 || officialParams.creditRatePct > 100)) {
    erros.push('Percentual médio de crédito sobre aquisições elegíveis deve estar entre 0% e 100%.');
  }
  if (b2bSalesPct != null && (b2bSalesPct < 0 || b2bSalesPct > 100)) {
    erros.push('Percentual estimado de vendas B2B deve estar entre 0% e 100%.');
  }

  return { missingParams, erros, avisos, mesesNorm, officialParams, b2bSalesPct };
}

function montarHipoteses({ dasConsumptionPortionInformed, creditMethodUsed, b2bSalesPct, totalCombinedRatePct }) {
  const taxaTxt = totalCombinedRatePct != null ? `${Number(totalCombinedRatePct).toFixed(2)}% (soma integral IBS + CBS)` : 'soma integral IBS + CBS';
  const list = [
    {
      id: 'H1',
      titulo: 'Dedução da parcela de consumo do DAS (DAS Residual)',
      texto: dasConsumptionPortionInformed
        ? 'No Cenário B (Simples Híbrido — art. 41, §3º da LC 214/2025), a parcela de tributos sobre consumo (PIS, Cofins, ICMS e/ou ISS) informada é deduzida do DAS total pago, permanecendo no DAS residual IRPJ, CSLL, CPP e eventuais parcelas ainda não substituídas.'
        : 'A parcela de PIS/Cofins/ICMS/ISS dentro do DAS não foi informada; o DAS residual foi mantido igual ao DAS total informado (postura conservadora que pode superestimar o custo no Cenário B).',
      status: 'hipotese',
    },
    {
      id: 'H2',
      titulo: 'Apuração "por fora" de IBS e CBS no regime regular',
      texto: 'Os débitos brutos de IBS e CBS são calculados separadamente sobre a receita bruta tributável do período (excluídas exportações), sem integrar a base de cálculo do DAS residual.',
      status: 'oficial',
    },
    {
      id: 'H3',
      titulo: 'Critério de aproveitamento de créditos nas entradas',
      texto: creditMethodUsed === 'highlighted'
        ? 'Foram utilizados os créditos de IBS e CBS efetivamente destacados nos XMLs importados ou informados diretamente na tabela de entradas.'
        : creditMethodUsed === 'mixed'
          ? `Para competências com IBS/CBS destacados utilizou-se o valor destacado; nas demais competências aplicou-se a soma integral IBS + CBS (${taxaTxt}) sobre as aquisições elegíveis.`
          : creditMethodUsed === 'estimated_rate'
            ? `Como não houve destaque direto de <vIBS>/<vCBS> nos XMLs, os créditos sobre aquisições elegíveis foram apurados aplicando a soma integral IBS + CBS: ${taxaTxt}.`
            : `Nenhuma aquisição elegível ou crédito destacado foi informado; quando houver aquisições sem destaque, aplica-se a soma integral IBS + CBS (${taxaTxt}).`,
      status: 'hipotese',
    },
    {
      id: 'H4',
      titulo: 'Vedação de compensação cruzada e saldo credor (arts. 53 e 54 da LC 214/2025)',
      texto: 'A apuração é segregada entre IBS (Estados/Municípios) e CBS (União): créditos de IBS abatem exclusivamente débitos de IBS e créditos de CBS abatem exclusivamente débitos de CBS, sendo vedada a compensação cruzada (art. 53). Eventual saldo credor de cada tributo não gera imposto negativo e fica disponível para compensação ou ressarcimento.',
      status: 'oficial',
    },
    {
      id: 'H5',
      titulo: 'Condição de extinção do débito anterior (art. 47 da LC 214/2025)',
      texto: 'Pela não cumulatividade financeira da LC 214/2025 (art. 47), o aproveitamento efetivo dos créditos de IBS e CBS pressupõe a extinção do débito na operação anterior (pagamento, split payment ou compensação), e não apenas a emissão formal do documento fiscal.',
      status: 'oficial',
    },
    {
      id: 'H6',
      titulo: 'Vedações e limites de creditamento (arts. 12, 41 §1º e 57 da LC 214/2025)',
      texto: 'Bens e serviços de uso e consumo pessoal não geram crédito (art. 57). Aquisições de fornecedores no Simples Tradicional geram crédito limitado ao IBS/CBS efetivamente recolhido no DAS (art. 41, §1º). Em notas de transição com tributos atuais "por dentro", o crédito estimado sobre vNF bruto é uma aproximação sujeita à base "por fora" (art. 12, §2º) e a eventuais reduções de alíquota (30%/60%/zero).',
      status: 'hipotese',
    },
    {
      id: 'H7',
      titulo: 'Transferência de crédito a clientes PJ (Competitividade B2B)',
      texto: b2bSalesPct != null
        ? `A transferência estimada de crédito aos clientes PJ considera o percentual informado de ${b2bSalesPct}% de vendas B2B, comparando a parcela de consumo no DAS (Cenário A) com o débito integral de IBS/CBS destacado no regime regular (Cenário B).`
        : 'A transferência estimada de crédito aos clientes PJ foi projetada sobre 100% da base tributável (informe o % de vendas B2B na Etapa 1 para refinar este indicador).',
      status: 'hipotese',
    },
    {
      id: 'H8',
      titulo: 'Escopo da simulação',
      texto: 'Imposto Seletivo, regimes específicos (combustíveis, financeiros, imobiliário etc.) e substituição tributária não são simulados. Recomenda-se validação contábil antes de qualquer decisão fiscal.',
      status: 'hipotese',
    },
  ];
  return list;
}

function resumoDadosDeclarados(entrada, mesesNorm, b2bSalesPct) {
  const emp = (entrada && entrada.empresa) || {};
  const revenueTotal = round2(mesesNorm.reduce((s, m) => s + m.receita, 0));
  const dasTotal = round2(mesesNorm.reduce((s, m) => s + m.dasTotal, 0));
  const dasConsumptionPortion = round2(mesesNorm.reduce((s, m) => s + m.dasConsumptionPortion, 0));
  const eligibleEntriesTotal = round2(mesesNorm.reduce((s, m) => s + m.entradas.eligibleEntries, 0));
  const highlightedCreditIbsTotal = round2(mesesNorm.reduce((s, m) => s + m.entradas.creditIbs, 0));
  const highlightedCreditCbsTotal = round2(mesesNorm.reduce((s, m) => s + m.entradas.creditCbs, 0));
  const highlightedCreditsTotal = round2(mesesNorm.reduce((s, m) => s + m.entradas.ibsCbsDestacado, 0));

  return {
    segmento: emp.segmento || null,
    cnae: emp.cnae || null,
    uf: emp.uf || null,
    municipio: emp.municipio || null,
    faturamentoMedio: mesesNorm.length > 0 ? round2(revenueTotal / mesesNorm.length) : 0,
    b2bSalesPct,
    quantidadeMeses: mesesNorm.length,
    competencias: mesesNorm.map((m) => m.competencia).filter(Boolean).sort(),
    revenueTotal,
    dasTotal,
    dasConsumptionPortion,
    eligibleEntriesTotal,
    highlightedCreditIbsTotal,
    highlightedCreditCbsTotal,
    highlightedCreditsTotal,
    enquadramento: (entrada && entrada.enquadramento) || {},
  };
}

function explicarFatores(results, officialParams, declaredData) {
  const f = [];
  f.push({
    titulo: 'DAS Atual (Cenário A) vs. DAS Residual (Cenário B)',
    efeito: results.dasConsumptionPortion > 0 ? 'reduz' : 'contexto',
    valor: results.dasConsumptionPortion,
    texto: results.dasConsumptionPortionInformed
      ? `Ao optar pelo Simples Híbrido, a parcela de tributos sobre consumo no DAS (${brl(results.dasConsumptionPortion)}) é deduzida, reduzindo o DAS de ${brl(results.dasTotal)} para o DAS residual de ${brl(results.dasResidual)}.`
      : `A parcela de PIS/Cofins/ICMS/ISS dentro do DAS não foi informada. Por segurança, o DAS residual foi mantido em ${brl(results.dasResidual)} (igual ao DAS atual).`,
  });

  f.push({
    titulo: 'Débito bruto de IBS e CBS fora do DAS',
    efeito: 'aumenta',
    valor: results.grossIvaTotal,
    texto: `Com alíquota efetiva de ${officialParams.aliqIbsPct.toFixed(2)}% de IBS (${brl(results.grossIbs)}) e ${officialParams.aliqCbsPct.toFixed(2)}% de CBS (${brl(results.grossCbs)}), o débito bruto no regime regular soma ${brl(results.grossIvaTotal)}.`,
  });

  f.push({
    titulo: 'Créditos de IBS/CBS aproveitados nas entradas',
    efeito: 'reduz',
    valor: results.creditsUsed,
    texto: results.accumulatedCredit > 0
      ? `Os créditos estimados (${brl(results.estimatedCredits)}) zeraram o IBS/CBS líquido a pagar (${brl(0)}) e ainda geraram saldo credor acumulado de ${brl(results.accumulatedCredit)}.`
      : `Os créditos aproveitados nas aquisições abatem ${brl(results.estimatedCredits)} do débito bruto, resultando em ${brl(results.netIvaOutside)} de IBS/CBS líquido a recolher fora do DAS.`,
  });

  const b2bLabel = declaredData.b2bSalesPct != null ? `${declaredData.b2bSalesPct}% de vendas B2B` : 'base total (sem % B2B específico)';
  f.push({
    titulo: 'Competitividade B2B (transferência de crédito aos clientes PJ)',
    efeito: 'contexto',
    valor: results.b2bCreditTransferDelta,
    texto: results.dasConsumptionPortionInformed
      ? `Considerando ${b2bLabel}, a empresa passa de ${brl(results.b2bCreditTransferScenarioA)} (Cenário A) para ${brl(results.b2bCreditTransferScenarioB)} (Cenário B) em créditos transferidos aos clientes PJ — um ganho de ${brl(results.b2bCreditTransferDelta)} em poder de crédito comercial.`
      : `Considerando ${b2bLabel}, no Cenário B a empresa transfere ${brl(results.b2bCreditTransferScenarioB)} em créditos integrais de IBS/CBS aos clientes PJ (no Cenário A, a parcela de consumo no DAS não foi informada).`,
  });

  return f;
}

/**
 * Executa a simulação completa (TaxEngine.simulate / simular).
 * @param {object} entrada
 * @param {object} [params] parâmetros versionados da plataforma (para limiar de neutralidade e versão)
 * @returns {object} relatório auditável
 */
function simular(entrada, params) {
  const { missingParams, erros, avisos, mesesNorm, officialParams, b2bSalesPct } = validar(entrada, params);
  const declaredData = resumoDadosDeclarados(entrada, mesesNorm, b2bSalesPct);
  const versaoParametros = (params && params.versao) || 'validado-usuario';
  const anoSimulado = officialParams.anoSimulado || (entrada && entrada.anoSimulado) || null;
  const geradoEm = new Date().toISOString();

  if (erros.length > 0) {
    const assumptions = montarHipoteses({
      dasConsumptionPortionInformed: declaredData.dasConsumptionPortion > 0,
      creditMethodUsed: 'none',
      b2bSalesPct,
    });
    return {
      status: 'inconclusive',
      situacao: 'insuficiente',
      classificacao: 'inconclusivo',
      versaoParametros,
      anoSimulado,
      referenciaNormativa: officialParams.referenciaNormativa,
      geradoEm,
      missingParams,
      declaredData,
      officialParams,
      assumptions,
      results: null,
      alerts: erros.map((msg) => ({ code: 'missing_required_param', severity: 'warning', message: msg })),
      // Aliases de compatibilidade
      dadosInformados: declaredData,
      hipoteses: assumptions,
      resultados: null,
      avisos,
      limitacoes: erros,
      mensagem: 'Parâmetros obrigatórios ausentes ou inválidos. O motor não inventa alíquotas padrão — informe os itens listados para concluir o cálculo.',
    };
  }

  const aliqIbsPct = officialParams.aliqIbsPct;
  const aliqCbsPct = officialParams.aliqCbsPct;
  const totalCombinedRatePct = Number((aliqIbsPct + aliqCbsPct).toFixed(4));
  const aliqTotalPct = totalCombinedRatePct;
  // Garantia metodológica: o percentual médio de crédito sobre aquisições elegíveis é sempre IBS + CBS
  officialParams.creditRatePct = totalCombinedRatePct;
  officialParams.totalCombinedRatePct = totalCombinedRatePct;
  const creditRatePct = totalCombinedRatePct;

  const mesesOrdenados = [...mesesNorm].sort((a, b) => a.competencia.localeCompare(b.competencia));
  const monthsCount = mesesOrdenados.length;

  let usedHighlighted = false;
  let usedEstimatedRate = false;

  const mesesCalculados = mesesOrdenados.map((m) => {
    const taxableRevenue = Math.max(0, m.receita - m.exportacao);
    const dasResidualMes = Math.max(0, m.dasTotal - m.dasConsumptionPortion);
    const grossIbsMes = taxableRevenue * (aliqIbsPct / 100);
    const grossCbsMes = taxableRevenue * (aliqCbsPct / 100);
    const grossIvaMes = grossIbsMes + grossCbsMes;

    const highlightedMes = m.entradas.ibsCbsDestacado;
    let creditMes = 0;
    let creditIbsMes = 0;
    let creditCbsMes = 0;
    let creditSource = 'none';

    if (highlightedMes > 0) {
      usedHighlighted = true;
      creditSource = 'highlighted';
      creditMes = highlightedMes;
      if (m.entradas.creditIbs > 0 || m.entradas.creditCbs > 0) {
        creditIbsMes = m.entradas.creditIbs;
        creditCbsMes = m.entradas.creditCbs;
      } else if (aliqTotalPct > 0) {
        creditIbsMes = highlightedMes * (aliqIbsPct / aliqTotalPct);
        creditCbsMes = highlightedMes * (aliqCbsPct / aliqTotalPct);
      }
    } else if (m.entradas.eligibleEntries > 0 && creditRatePct != null && creditRatePct > 0) {
      usedEstimatedRate = true;
      creditSource = 'estimated_rate';
      creditMes = m.entradas.eligibleEntries * (creditRatePct / 100);
      if (aliqTotalPct > 0) {
        creditIbsMes = creditMes * (aliqIbsPct / aliqTotalPct);
        creditCbsMes = creditMes * (aliqCbsPct / aliqTotalPct);
      }
    }

    // Encontro de contas estritamente segregado entre IBS e CBS (art. 53 da LC 214/2025 — vedada compensação cruzada)
    const creditsUsedIbsMes = Math.min(grossIbsMes, creditIbsMes);
    const netIbsMes = Math.max(0, grossIbsMes - creditIbsMes);
    const saldoCredorIbsMes = Math.max(0, creditIbsMes - grossIbsMes);

    const creditsUsedCbsMes = Math.min(grossCbsMes, creditCbsMes);
    const netCbsMes = Math.max(0, grossCbsMes - creditCbsMes);
    const saldoCredorCbsMes = Math.max(0, creditCbsMes - grossCbsMes);

    const creditsUsedMes = creditsUsedIbsMes + creditsUsedCbsMes;
    const netIvaMes = netIbsMes + netCbsMes;
    const saldoCredorMes = saldoCredorIbsMes + saldoCredorCbsMes;
    const simulatedMes = dasResidualMes + netIvaMes;
    const diffMes = simulatedMes - m.dasTotal;

    return {
      competencia: m.competencia,
      receita: round2(m.receita),
      dasTotal: round2(m.dasTotal),
      dasConsumptionPortion: round2(m.dasConsumptionPortion),
      dasResidual: round2(dasResidualMes),
      grossIbs: round2(grossIbsMes),
      grossCbs: round2(grossCbsMes),
      grossIvaTotal: round2(grossIvaMes),
      eligibleEntries: round2(m.entradas.eligibleEntries),
      estimatedCredits: round2(creditMes),
      creditIbs: round2(creditIbsMes),
      creditCbs: round2(creditCbsMes),
      creditsUsedIbs: round2(creditsUsedIbsMes),
      creditsUsedCbs: round2(creditsUsedCbsMes),
      netIbsOutside: round2(netIbsMes),
      netCbsOutside: round2(netCbsMes),
      accumulatedCreditIbs: round2(saldoCredorIbsMes),
      accumulatedCreditCbs: round2(saldoCredorCbsMes),
      creditSource,
      netIvaOutside: round2(netIvaMes),
      accumulatedCredit: round2(saldoCredorMes),
      simulatedTotal: round2(simulatedMes),
      diferenca: round2(diffMes),
      // Aliases usados na tabela mensal do relatório
      custoAtual: round2(m.dasTotal),
      dasSimulado: round2(dasResidualMes),
      debitoIbsCbs: round2(grossIvaMes),
      creditoUtilizado: round2(creditsUsedMes),
      ibsCbsAPagar: round2(netIvaMes),
      custoSimulado: round2(simulatedMes),
      _raw: {
        receita: m.receita,
        taxableRevenue,
        dasTotal: m.dasTotal,
        dasConsumptionPortion: m.dasConsumptionPortion,
        grossIbs: grossIbsMes,
        grossCbs: grossCbsMes,
        grossIva: grossIvaMes,
        creditMes,
        creditIbsMes,
        creditCbsMes,
        eligibleEntries: m.entradas.eligibleEntries,
        highlightedMes,
      },
    };
  });

  // Totais do período (seguindo exatamente as fórmulas auditáveis de período)
  const rawTot = mesesCalculados.reduce(
    (acc, m) => {
      const r = m._raw;
      acc.revenueTotal += r.receita;
      acc.taxableRevenueTotal += r.taxableRevenue;
      acc.dasTotal += r.dasTotal;
      acc.dasConsumptionPortion += r.dasConsumptionPortion;
      acc.estimatedCredits += r.creditMes;
      acc.estimatedCreditIbs += r.creditIbsMes;
      acc.estimatedCreditCbs += r.creditCbsMes;
      acc.eligibleEntriesTotal += r.eligibleEntries;
      acc.highlightedCreditsTotal += r.highlightedMes;
      return acc;
    },
    {
      revenueTotal: 0,
      taxableRevenueTotal: 0,
      dasTotal: 0,
      dasConsumptionPortion: 0,
      estimatedCredits: 0,
      estimatedCreditIbs: 0,
      estimatedCreditCbs: 0,
      eligibleEntriesTotal: 0,
      highlightedCreditsTotal: 0,
    }
  );
  mesesCalculados.forEach((m) => delete m._raw);

  // Passo 3.1 — DAS Residual
  const dasResidual = Math.max(0, rawTot.dasTotal - rawTot.dasConsumptionPortion);
  const dasConsumptionPortionInformed = rawTot.dasConsumptionPortion > 0;

  // Passo 3.2 — Débito Bruto de IBS e CBS
  const grossIbs = rawTot.taxableRevenueTotal * (aliqIbsPct / 100);
  const grossCbs = rawTot.taxableRevenueTotal * (aliqCbsPct / 100);
  const grossIvaTotal = grossIbs + grossCbs;

  // Passo 3.3 e 3.4 — Créditos e IBS/CBS Líquidos fora do DAS (segregados — art. 53 da LC 214/2025)
  const estimatedCredits = rawTot.estimatedCredits;
  const creditsUsedIbs = Math.min(grossIbs, rawTot.estimatedCreditIbs);
  const netIbsOutside = Math.max(0, grossIbs - rawTot.estimatedCreditIbs);
  const accumulatedCreditIbs = Math.max(0, rawTot.estimatedCreditIbs - grossIbs);

  const creditsUsedCbs = Math.min(grossCbs, rawTot.estimatedCreditCbs);
  const netCbsOutside = Math.max(0, grossCbs - rawTot.estimatedCreditCbs);
  const accumulatedCreditCbs = Math.max(0, rawTot.estimatedCreditCbs - grossCbs);

  const creditsUsed = creditsUsedIbs + creditsUsedCbs;
  const netIvaOutside = netIbsOutside + netCbsOutside;
  const accumulatedCredit = accumulatedCreditIbs + accumulatedCreditCbs;

  // Passo 3.5 — Custo Tributário Total no Cenário B
  const simulatedTotal = dasResidual + netIvaOutside;

  // Passo 4 — Indicadores Comparativos e Competitividade B2B
  const diffPeriod = simulatedTotal - rawTot.dasTotal;
  const diffRatio = rawTot.dasTotal > 0 ? diffPeriod / rawTot.dasTotal : 0;
  const diffPct = diffRatio * 100;
  const monthlyImpact = diffPeriod / monthsCount;
  const annualImpact = monthlyImpact * 12;

  const b2bFactor = b2bSalesPct != null ? b2bSalesPct / 100 : 1;
  const b2bCreditTransferScenarioA = dasConsumptionPortionInformed
    ? rawTot.dasConsumptionPortion * b2bFactor
    : null;
  const b2bCreditTransferScenarioB = grossIvaTotal * b2bFactor;
  const b2bCreditTransferDelta = (grossIvaTotal - rawTot.dasConsumptionPortion) * b2bFactor;

  // Alertas automáticos e ressalvas
  const alerts = [];
  const limitacoes = [...avisos];

  if (!dasConsumptionPortionInformed) {
    const msg = 'A parcela de tributos sobre consumo dentro do DAS (PIS/Cofins/ICMS/ISS) não foi informada. O DAS residual no Cenário B pode estar superestimado por falta da segregação dessa parcela do PGDAS-D.';
    alerts.push({ code: 'missing_das_consumption_portion', severity: 'warning', message: msg });
    limitacoes.push(msg);
  }

  if (accumulatedCredit > 0.005) {
    const detalhesSaldo = [];
    if (accumulatedCreditIbs > 0.005) detalhesSaldo.push(`IBS: ${brl(accumulatedCreditIbs)}`);
    if (accumulatedCreditCbs > 0.005) detalhesSaldo.push(`CBS: ${brl(accumulatedCreditCbs)}`);
    const msg = `Há saldo credor acumulado de ${brl(accumulatedCredit)} (${detalhesSaldo.join(' | ')}). Conforme o art. 53 da LC 214/2025, a apuração é segregada (crédito de IBS não compensa débito de CBS e vice-versa), não gera imposto negativo e o excedente poderá ser compensado ou ressarcido.`;
    alerts.push({ code: 'accumulated_credit', severity: 'info', message: msg });
    limitacoes.push(msg);
  }

  if (rawTot.eligibleEntriesTotal > 0 && rawTot.highlightedCreditsTotal === 0 && (creditRatePct == null || creditRatePct === 0)) {
    const msg = 'Foram informadas aquisições elegíveis sem destaque de IBS/CBS nos XMLs e sem percentual médio de crédito preenchido. Os créditos estimados foram considerados como R$ 0,00.';
    alerts.push({ code: 'missing_credit_rate', severity: 'warning', message: msg });
    limitacoes.push(msg);
  }

  // Classificação (verde = economia, vermelho = aumento, amarelo = inconclusivo)
  const limiarNeutralidadePct = ((params && params.sensibilidade && params.sensibilidade.limiar_neutralidade && params.sensibilidade.limiar_neutralidade.valor) || 0.01) * 100;
  let status;
  let classificacao;
  const motivosInconclusivo = [];

  if (Math.abs(diffPct) < limiarNeutralidadePct) {
    status = 'inconclusive';
    classificacao = 'inconclusivo';
    motivosInconclusivo.push(`A diferença percentual (${diffPct.toFixed(2)}%) está dentro da faixa de neutralidade (±${limiarNeutralidadePct.toFixed(1)}%), sendo tratada como resultado inconclusivo.`);
  } else if (diffPeriod < 0) {
    status = 'economia';
    classificacao = 'economia';
  } else {
    status = 'aumento';
    classificacao = 'aumento';
  }

  const creditMethodUsed = usedHighlighted && usedEstimatedRate
    ? 'mixed'
    : usedHighlighted
      ? 'highlighted'
      : usedEstimatedRate
        ? 'estimated_rate'
        : 'none';

  const assumptions = montarHipoteses({
    dasConsumptionPortionInformed,
    creditMethodUsed,
    b2bSalesPct,
    totalCombinedRatePct,
  });

  const results = {
    // Valores principais padronizados (TaxEngine)
    monthsCount,
    revenueTotal: round2(rawTot.revenueTotal),
    dasTotal: round2(rawTot.dasTotal),
    dasConsumptionPortion: round2(rawTot.dasConsumptionPortion),
    dasConsumptionPortionInformed,
    creditsScenarioA: 0,
    dasResidual: round2(dasResidual),
    grossIbs: round2(grossIbs),
    grossCbs: round2(grossCbs),
    grossIvaTotal: round2(grossIvaTotal),
    estimatedCredits: round2(estimatedCredits),
    estimatedCreditIbs: round2(rawTot.estimatedCreditIbs),
    estimatedCreditCbs: round2(rawTot.estimatedCreditCbs),
    creditsUsed: round2(creditsUsed),
    creditsUsedIbs: round2(creditsUsedIbs),
    creditsUsedCbs: round2(creditsUsedCbs),
    netIbsOutside: round2(netIbsOutside),
    netCbsOutside: round2(netCbsOutside),
    netIvaOutside: round2(netIvaOutside),
    accumulatedCredit: round2(accumulatedCredit),
    accumulatedCreditIbs: round2(accumulatedCreditIbs),
    accumulatedCreditCbs: round2(accumulatedCreditCbs),
    simulatedTotal: round2(simulatedTotal),
    diffPeriod: round2(diffPeriod),
    diffPct: round2(diffPct),
    monthlyImpact: round2(monthlyImpact),
    annualImpact: round2(annualImpact),
    b2bSalesPct,
    b2bCreditTransferScenarioA: b2bCreditTransferScenarioA != null ? round2(b2bCreditTransferScenarioA) : null,
    b2bCreditTransferScenarioB: round2(b2bCreditTransferScenarioB),
    b2bCreditTransferDelta: round2(b2bCreditTransferDelta),
    effectiveRateA: rawTot.revenueTotal > 0 ? round4(rawTot.dasTotal / rawTot.revenueTotal) : null,
    effectiveRateB: rawTot.revenueTotal > 0 ? round4(simulatedTotal / rawTot.revenueTotal) : null,

    // Aliases de compatibilidade com a camada de visualização e estatísticas
    custoAtual: round2(rawTot.dasTotal),
    custoSimulado: round2(simulatedTotal),
    dasSimulado: round2(dasResidual),
    debitoIbsCbs: round2(grossIvaTotal),
    creditosApurados: round2(estimatedCredits),
    creditosUtilizados: round2(creditsUsed),
    ibsCbsAPagar: round2(netIvaOutside),
    saldoCredorFinal: round2(accumulatedCredit),
    impactoPeriodo: round2(diffPeriod),
    impactoMensalMedio: round2(monthlyImpact),
    impactoAnualEstimado: round2(annualImpact),
    percentual: round4(diffRatio),
    receitaPeriodo: round2(rawTot.revenueTotal),
    cargaAtual: rawTot.revenueTotal > 0 ? round4(rawTot.dasTotal / rawTot.revenueTotal) : null,
    cargaSimulada: rawTot.revenueTotal > 0 ? round4(simulatedTotal / rawTot.revenueTotal) : null,
    aliquotas: {
      ibsPct: aliqIbsPct,
      cbsPct: aliqCbsPct,
      totalPct: round4(aliqTotalPct),
      ibs: round4(aliqIbsPct / 100),
      cbs: round4(aliqCbsPct / 100),
      total: round4(aliqTotalPct / 100),
    },
    meses: mesesCalculados,
  };

  return {
    status,
    situacao: 'calculado',
    classificacao,
    versaoParametros,
    anoSimulado,
    referenciaNormativa: officialParams.referenciaNormativa,
    geradoEm,
    missingParams: [],
    declaredData,
    officialParams,
    assumptions,
    results,
    alerts,
    motivosInconclusivo,
    limitacoes,
    avisos,
    fatores: explicarFatores(results, officialParams, declaredData),
    // Aliases de compatibilidade
    dadosInformados: declaredData,
    hipoteses: assumptions,
    resultados: results,
  };
}

const TaxEngine = {
  evaluate: simular,
  simulate: simular,
  simular,
  validate: validar,
  validar,
  aliquotasAno,
  sumDas,
  TRIBUTOS_DAS,
  SEGMENTOS,
};

const exportsObj = {
  TaxEngine,
  evaluate: simular,
  simulate: simular,
  simular,
  validate: validar,
  validar,
  aliquotasAno,
  sumDas,
  TRIBUTOS_DAS,
  SEGMENTOS,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = exportsObj;
}
if (global) {
  global.TaxEngine = TaxEngine;
}
})(typeof window !== 'undefined' ? window : globalThis);
