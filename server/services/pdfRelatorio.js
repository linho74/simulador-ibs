'use strict';
/**
 * Gerador de relatório individual em PDF (em memória, via PDFKit).
 */
const PDFDocument = require('pdfkit');

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(2)}%`);

function gerarPdfRelatorio(relatorio, nomeEmpresa) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const r = relatorio.resultados;
    const d = relatorio.dadosInformados || {};

    // Cabeçalho
    doc.rect(0, 0, doc.page.width, 86).fill('#450a0a');
    doc.fillColor('#ffffff').fontSize(18).font('Helvetica-Bold')
      .text('Relatório de Simulação — IBS e CBS fora do DAS', 48, 26);
    doc.fontSize(10).font('Helvetica')
      .text(`Simples Nacional • Ano de referência: ${relatorio.anoSimulado} • Parâmetros: ${relatorio.versaoParametros}`, 48, 52);

    doc.moveDown(3);
    doc.fillColor('#1e293b');

    if (nomeEmpresa) {
      doc.fontSize(12).font('Helvetica-Bold').text(`Empresa: ${nomeEmpresa}`);
    }
    doc.fontSize(10).font('Helvetica')
      .text(`Segmento: ${d.segmento || '—'} | CNAE: ${d.cnae || '—'} | Localidade: ${d.municipio || '—'}/${d.uf || '—'}`)
      .text(`Período analisado: ${(d.competencias || []).join(', ') || '—'} (${d.quantidadeMeses || 0} mês(es))`)
      .text(`Gerado em: ${new Date(relatorio.geradoEm).toLocaleString('pt-BR')}`);

    doc.moveDown(1.2);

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
      : 'Resultado inconclusivo / dependente de validação';

    doc.fontSize(14).font('Helvetica-Bold').fillColor(corVeredito)
      .text(`${rotulo}: ${r.percentual >= 0 ? '+' : ''}${pct(r.percentual)}`);
    doc.moveDown(0.8);

    // Resumo numérico
    doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('Resumo Comparativo');
    doc.moveDown(0.4).fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`• Custo tributário atual (DAS no período): ${brl(r.custoAtual)} (carga efetiva: ${pct(r.cargaAtual)})`);
    doc.text(`• Custo tributário simulado (fora do DAS): ${brl(r.custoSimulado)} (carga efetiva: ${pct(r.cargaSimulada)})`);
    doc.text(`• Créditos estimados aproveitados (IBS/CBS): ${brl(r.creditosUtilizados)}`);
    doc.text(`• Impacto financeiro mensal médio: ${brl(r.impactoMensalMedio)}`);
    doc.text(`• Impacto financeiro anual estimado: ${brl(r.impactoAnualEstimado)}`);
    if (r.saldoCredorFinal > 0) {
      doc.text(`• Saldo credor final acumulado (não deduzido do custo): ${brl(r.saldoCredorFinal)}`);
    }

    doc.moveDown(1);
    doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('Principais Fatores');
    doc.moveDown(0.3).fontSize(9.5).font('Helvetica').fillColor('#334155');
    (relatorio.fatores || []).forEach((f) => {
      doc.font('Helvetica-Bold').text(`• ${f.titulo}: `, { continued: true });
      doc.font('Helvetica').text(f.texto);
      doc.moveDown(0.2);
    });

    if (relatorio.limitacoes && relatorio.limitacoes.length) {
      doc.moveDown(0.8);
      doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('Limitações e Ressalvas');
      doc.moveDown(0.3).fontSize(9).font('Helvetica').fillColor('#475569');
      relatorio.limitacoes.forEach((l) => doc.text(`• ${l}`));
    }

    doc.moveDown(1);
    doc.fontSize(8.5).fillColor('#64748b')
      .text('Aviso: Esta simulação constitui estimativa baseada nos dados informados, nos parâmetros tributários cadastrados e nas hipóteses metodológicas da plataforma. Recomenda-se validação contábil e tributária antes de qualquer decisão fiscal.');

    doc.end();
  });
}

module.exports = { gerarPdfRelatorio };
