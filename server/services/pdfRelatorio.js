'use strict';
/**
 * Gerador de relatório individual em PDF (em memória, via PDFKit).
 */
const PDFDocument = require('pdfkit');

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(2)}%`);
const pctNum = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

function gerarPdfRelatorio(relatorio, nomeEmpresa) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const r = relatorio.results || relatorio.resultados;
    const d = relatorio.declaredData || relatorio.dadosInformados || {};
    const op = relatorio.officialParams || {};

    // Cabeçalho
    doc.rect(0, 0, doc.page.width, 86).fill('#0f2544');
    doc.fillColor('#ffffff').fontSize(17).font('Helvetica-Bold')
      .text('Relatório de Simulação — IBS e CBS fora do DAS', 48, 24);
    doc.fontSize(9.5).font('Helvetica')
      .text(`Simples Nacional • ${relatorio.referenciaNormativa || ('Ano ' + (relatorio.anoSimulado || '—'))} • Versão: ${relatorio.versaoParametros || '—'}`, 48, 50);

    doc.moveDown(3);
    doc.fillColor('#1e293b');

    if (nomeEmpresa) {
      doc.fontSize(12).font('Helvetica-Bold').text(`Empresa: ${nomeEmpresa}`);
    }
    doc.fontSize(9.5).font('Helvetica')
      .text(`Segmento: ${d.segmento || '—'} | CNAE: ${d.cnae || '—'} | Localidade: ${d.municipio || '—'}/${d.uf || '—'}${d.b2bSalesPct != null ? ` | Vendas B2B: ${d.b2bSalesPct}%` : ''}`)
      .text(`Período analisado: ${(d.competencias || []).join(', ') || '—'} (${d.quantidadeMeses || 0} mês(es))`)
      .text(`Gerado em: ${new Date(relatorio.geradoEm).toLocaleString('pt-BR')}`);

    doc.moveDown(1);

    if (relatorio.situacao !== 'calculado' || !r) {
      doc.fontSize(13).font('Helvetica-Bold').fillColor('#b45309').text('Resultado inconclusivo / dados insuficientes');
      doc.moveDown(0.5).fontSize(10).font('Helvetica').fillColor('#334155').text(relatorio.mensagem || '');
      (relatorio.limitacoes || []).forEach((l) => doc.text(`• ${l}`));
      doc.end();
      return;
    }

    // Veredito
    const corVeredito = relatorio.classificacao === 'economia' ? '#047857'
      : relatorio.classificacao === 'aumento' ? '#b91c1c' : '#b45309';
    const rotulo = relatorio.classificacao === 'economia' ? 'Possível economia tributária'
      : relatorio.classificacao === 'aumento' ? 'Possível aumento de custos tributários'
      : 'Resultado inconclusivo / neutro';

    doc.fontSize(13.5).font('Helvetica-Bold').fillColor(corVeredito)
      .text(`${rotulo}: ${pctNum(r.diffPct)}`);
    doc.moveDown(0.7);

    // Parâmetros Validados
    doc.fillColor('#0f172a').fontSize(10.5).font('Helvetica-Bold').text('Parâmetros Tributários Validados');
    const taxaComb = op.aliqIbsPct != null && op.aliqCbsPct != null ? (op.aliqIbsPct + op.aliqCbsPct).toFixed(2) + '%' : '—';
    doc.moveDown(0.25).fontSize(9.2).font('Helvetica').fillColor('#334155')
      .text(`IBS efetivo: ${op.aliqIbsPct != null ? op.aliqIbsPct.toFixed(2) + '%' : '—'} | CBS efetiva: ${op.aliqCbsPct != null ? op.aliqCbsPct.toFixed(2) + '%' : '—'} | Crédito sobre aquisições elegíveis: ${taxaComb} (soma integral IBS + CBS)`);
    doc.moveDown(0.8);

    // Quadro Comparativo Lado a Lado (Cenário A vs Cenário B)
    doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('Quadro Comparativo — Cenário A (DAS Atual) vs. Cenário B (Simples Híbrido)');
    doc.moveDown(0.35);

    const b2bA = r.b2bCreditTransferScenarioA != null ? brl(r.b2bCreditTransferScenarioA) : 'Não informada';
    const saldoDet = r.accumulatedCredit > 0
      ? ` (saldo credor: IBS ${brl(r.accumulatedCreditIbs || 0)} | CBS ${brl(r.accumulatedCreditCbs || 0)})`
      : '';
    const linhas = [
      ['Receita Bruta no período', brl(r.revenueTotal), brl(r.revenueTotal)],
      ['DAS (Atual vs. Residual)', brl(r.dasTotal), brl(r.dasResidual)],
      ['Débito Bruto IBS + CBS', 'R$ 0,00', `${brl(r.grossIvaTotal)} (IBS ${brl(r.grossIbs)} + CBS ${brl(r.grossCbs)})`],
      ['Créditos Aproveitados (art. 53)', 'R$ 0,00', `${brl(r.creditsUsed)} (IBS ${brl(r.creditsUsedIbs || 0)} + CBS ${brl(r.creditsUsedCbs || 0)})${saldoDet}`],
      ['IBS/CBS Líquido fora do DAS', 'R$ 0,00', `${brl(r.netIvaOutside)} (IBS ${brl(r.netIbsOutside || 0)} + CBS ${brl(r.netCbsOutside || 0)})`],
      ['TOTAL TRIBUTÁRIO NO PERÍODO', brl(r.dasTotal), brl(r.simulatedTotal)],
      ['Carga Efetiva sobre Receita', pct(r.effectiveRateA), pct(r.effectiveRateB)],
      ['Crédito transferido a clientes B2B', b2bA, `${brl(r.b2bCreditTransferScenarioB)} (Δ ${brl(r.b2bCreditTransferDelta)})`],
    ];

    const xLabel = 48;
    const xA = 250;
    const xB = 365;
    let y = doc.y;

    doc.fontSize(8.8).font('Helvetica-Bold').fillColor('#0f2544');
    doc.text('Indicador', xLabel, y, { width: 195 });
    doc.text('Cenário A (DAS)', xA, y, { width: 110 });
    doc.text('Cenário B (Híbrido)', xB, y, { width: 185 });
    y += 16;
    doc.moveTo(xLabel, y - 3).lineTo(548, y - 3).strokeColor('#cbd5e1').stroke();

    linhas.forEach(([label, valA, valB]) => {
      const isTotal = label.startsWith('TOTAL');
      doc.font(isTotal ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.8).fillColor(isTotal ? '#0f172a' : '#334155');
      doc.text(label, xLabel, y, { width: 195 });
      doc.text(valA, xA, y, { width: 110 });
      doc.text(valB, xB, y, { width: 185 });
      y = Math.max(doc.y, y + 15) + 2;
    });

    doc.y = y + 6;
    doc.fontSize(9.5).font('Helvetica-Bold').fillColor('#0f172a')
      .text(`Impacto no período: ${brl(r.diffPeriod)} (${pctNum(r.diffPct)}) | Mensal médio: ${brl(r.monthlyImpact)} | Anual projetado: ${brl(r.annualImpact)}`);

    doc.moveDown(0.9);
    doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('Principais Fatores');
    doc.moveDown(0.25).fontSize(9).font('Helvetica').fillColor('#334155');
    (relatorio.fatores || []).forEach((f) => {
      doc.font('Helvetica-Bold').text(`• ${f.titulo}: `, { continued: true });
      doc.font('Helvetica').text(f.texto);
      doc.moveDown(0.2);
    });

    if (relatorio.limitacoes && relatorio.limitacoes.length) {
      doc.moveDown(0.7);
      doc.fillColor('#b45309').fontSize(11).font('Helvetica-Bold').text('Ressalvas e Alertas Automáticos');
      doc.moveDown(0.25).fontSize(8.8).font('Helvetica').fillColor('#475569');
      relatorio.limitacoes.forEach((l) => doc.text(`• ${l}`));
    }

    doc.moveDown(0.9);
    doc.fontSize(8.2).fillColor('#64748b')
      .text('Aviso: Esta simulação constitui estimativa baseada nos dados declarados, nos parâmetros tributários validados e nas hipóteses metodológicas da plataforma (EC 132/2023 e LC 214/2025). Recomenda-se validação contábil e tributária antes de qualquer decisão fiscal.');

    doc.end();
  });
}

module.exports = { gerarPdfRelatorio };
