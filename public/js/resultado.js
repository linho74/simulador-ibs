'use strict';
(function () {
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const pctRatio = (v) => (v == null ? '—' : `${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
  const pctSigned = (v) => {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    const absFmt = Math.abs(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (Math.abs(n) < 0.005) return '0,00%';
    return `${n > 0 ? '+' : '-'}${absFmt}%`;
  };
  const escapeHtml = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const token = params.get('token');
  const modoLocal = params.get('modo') === 'local';
  const apiBase = window.API_BASE_URL || '';
  let dadosAtuais = null;

  function mostrarFeedbackEmail(mensagem, tipo = 'info') {
    const box = document.getElementById('email-feedback');
    if (!box) return;
    const cls = tipo === 'success'
      ? 'callout callout-economia'
      : tipo === 'error'
        ? 'callout callout-aumento'
        : 'callout callout-info';
    box.className = cls;
    box.style.display = 'flex';
    box.innerHTML = '';
    const inner = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = tipo === 'success' ? 'Sucesso: ' : tipo === 'error' ? 'Atenção: ' : 'Status: ';
    inner.appendChild(strong);
    inner.appendChild(document.createTextNode(mensagem));
    box.appendChild(inner);
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function exibirAvisoOffline() {
    const el = document.getElementById('aviso-servidor-offline');
    if (el) el.style.display = 'block';
  }

  function carregarFallbackLocal() {
    try {
      const raw = sessionStorage.getItem('simulador_resultado_local');
      if (!raw) return false;
      const pacote = JSON.parse(raw);
      if (!pacote || !pacote.relatorio) return false;
      renderizar(pacote);
      if (pacote.servidorOffline || modoLocal) exibirAvisoOffline();
      return true;
    } catch (_) {
      return false;
    }
  }

  async function lerJsonSeguro(res, msgFallback) {
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      await res.text().catch(() => '');
      throw new Error(msgFallback || `Resposta inesperada do servidor (HTTP ${res.status}).`);
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.erro || data.error || msgFallback || `Erro HTTP ${res.status}.`);
    return data;
  }

  async function carregarResultado() {
    if (modoLocal || !id || !token) {
      carregarFallbackLocal();
      return;
    }
    try {
      const res = await fetch(`${apiBase}/api/simulacoes/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`);
      const data = await lerJsonSeguro(res, 'Não foi possível carregar a simulação.');
      renderizar(data);
    } catch (e) {
      if (carregarFallbackLocal()) {
        exibirAvisoOffline();
        return;
      }
      document.getElementById('verdict-title').textContent = 'Simulação indisponível';
      document.getElementById('verdict-desc').textContent = e.message;
    }
  }

  function renderAlertas(alerts) {
    const wrap = document.getElementById('alertas-automaticos');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!alerts || !alerts.length) return;
    alerts.forEach((a) => {
      const div = document.createElement('div');
      const cls = a.severity === 'warning' ? 'callout-warning' : 'callout-info';
      div.className = `callout ${cls}`;
      const strong = document.createElement('strong');
      strong.textContent = a.severity === 'warning' ? 'Atenção: ' : 'Nota técnica: ';
      const inner = document.createElement('div');
      inner.appendChild(strong);
      inner.appendChild(document.createTextNode(a.message));
      div.appendChild(inner);
      wrap.appendChild(div);
    });
  }

  function renderTabelaComparativa(r, op, d) {
    const tbody = document.getElementById('tbody-comparativo');
    if (!tbody) return;

    const sub = document.getElementById('sub-parametros-usados');
    if (sub && op) {
      const comb = op.aliqIbsPct != null && op.aliqCbsPct != null
        ? (op.aliqIbsPct + op.aliqCbsPct).toFixed(2) + '%'
        : '—';
      sub.textContent = `Parâmetros validados: IBS ${op.aliqIbsPct != null ? op.aliqIbsPct.toFixed(2) + '%' : '—'} • CBS ${op.aliqCbsPct != null ? op.aliqCbsPct.toFixed(2) + '%' : '—'} • Crédito sobre aquisições elegíveis: ${comb} (soma integral IBS + CBS)`;
    }

    const b2bLabel = d.b2bSalesPct != null ? ` (${d.b2bSalesPct}% B2B)` : ' (base total)';
    const b2bA = r.b2bCreditTransferScenarioA != null
      ? brl(r.b2bCreditTransferScenarioA)
      : '<span class="badge badge-inconclusivo">Não informada</span>';
    const b2bB = `${brl(r.b2bCreditTransferScenarioB)} <span class="hint">(+${brl(r.b2bCreditTransferDelta)} vs. Cenário A)</span>`;
    const saldoPartes = [];
    if (r.accumulatedCreditIbs > 0) saldoPartes.push(`IBS ${brl(r.accumulatedCreditIbs)}`);
    if (r.accumulatedCreditCbs > 0) saldoPartes.push(`CBS ${brl(r.accumulatedCreditCbs)}`);
    const saldoNota = r.accumulatedCredit > 0
      ? `<br><span class="hint">Saldo credor acumulado: ${brl(r.accumulatedCredit)}${saldoPartes.length ? ` (${saldoPartes.join(' | ')})` : ''}</span>`
      : '';

    const credDetalhe = (r.creditsUsedIbs != null && r.creditsUsedCbs != null)
      ? ` <span class="hint">(IBS ${brl(r.creditsUsedIbs)} + CBS ${brl(r.creditsUsedCbs)})</span>`
      : '';
    const netDetalhe = (r.netIbsOutside != null && r.netCbsOutside != null)
      ? ` <span class="hint">(IBS ${brl(r.netIbsOutside)} + CBS ${brl(r.netCbsOutside)})</span>`
      : '';

    const rows = [
      { label: 'Receita Bruta no período', a: brl(r.revenueTotal), b: brl(r.revenueTotal) },
      { label: 'DAS Atual (Cenário A) vs. DAS Residual (Cenário B)', a: brl(r.dasTotal), b: `${brl(r.dasResidual)} <span class="hint">(dedução: ${brl(r.dasConsumptionPortion)})</span>` },
      { label: 'Débito Bruto IBS + CBS', a: brl(0), b: `${brl(r.grossIvaTotal)} <span class="hint">(IBS ${brl(r.grossIbs)} + CBS ${brl(r.grossCbs)})</span>` },
      { label: 'Créditos Aproveitados nas Entradas (segregados — art. 53)', a: brl(0), b: `${brl(r.creditsUsed)}${credDetalhe}${saldoNota}` },
      { label: 'IBS/CBS Líquido fora do DAS (sem compensação cruzada)', a: brl(0), b: `${brl(r.netIvaOutside)}${netDetalhe}` },
      { label: 'Total Tributário no Período', a: brl(r.dasTotal), b: brl(r.simulatedTotal), cls: 'row-total' },
      { label: 'Carga Tributária Efetiva sobre Receita', a: pctRatio(r.effectiveRateA), b: pctRatio(r.effectiveRateB) },
      { label: 'Impacto Mensal Médio (R$) / Anual Projetado (R$) / Variação (%)', a: 'Base de referência', b: `${brl(r.monthlyImpact)}/mês • ${brl(r.annualImpact)}/ano • <strong>${pctSigned(r.diffPct)}</strong>` },
      { label: `Crédito transferido a clientes B2B${b2bLabel}`, a: b2bA, b: b2bB, cls: 'row-b2b' },
    ];

    tbody.innerHTML = '';
    rows.forEach((row) => {
      const tr = document.createElement('tr');
      if (row.cls) tr.className = row.cls;
      tr.innerHTML = `
        <td>${row.label}</td>
        <td class="num-col">${row.a}</td>
        <td class="num-col">${row.b}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  function renderizar(data) {
    dadosAtuais = data;
    const rel = data.relatorio;
    const d = rel.declaredData || rel.dadosInformados || {};
    const op = rel.officialParams || {};
    const r = rel.results || rel.resultados;

    document.getElementById('meta-relatorio').textContent =
      `${data.nomeEmpresa ? data.nomeEmpresa + ' • ' : ''}Período: ${(d.competencias || []).join(', ') || '—'} • ${rel.referenciaNormativa || ('Ano ' + (rel.anoSimulado || '—'))} • Versão: ${rel.versaoParametros || '—'}`;

    const badgeRef = document.getElementById('badge-ref-normativa');
    if (badgeRef && rel.referenciaNormativa) badgeRef.textContent = rel.referenciaNormativa;

    const banner = document.getElementById('verdict-banner');
    const badge = document.getElementById('verdict-badge');
    const title = document.getElementById('verdict-title');
    const desc = document.getElementById('verdict-desc');
    const percEl = document.getElementById('verdict-percent');

    const cls = rel.classificacao || (rel.status === 'economia' ? 'economia' : rel.status === 'aumento' ? 'aumento' : 'inconclusivo');
    banner.className = `verdict-banner ${cls}`;
    badge.className = `badge badge-${cls}`;

    renderAlertas(rel.alerts);

    if (rel.situacao !== 'calculado' || !r) {
      badge.textContent = 'Inconclusivo — Dados insuficientes';
      title.textContent = 'Não foi possível concluir o cálculo';
      desc.textContent = rel.mensagem || 'Revise os parâmetros obrigatórios ausentes listados abaixo.';
      percEl.textContent = '—';
      renderLimitacoes(rel.limitacoes, rel.assumptions || rel.hipoteses);
      return;
    }

    if (cls === 'economia') {
      badge.textContent = 'Possível economia';
      title.textContent = 'Simples Híbrido (IBS/CBS fora do DAS) indica redução estimada de custos';
    } else if (cls === 'aumento') {
      badge.textContent = 'Possível aumento de custos';
      title.textContent = 'Simples Híbrido (IBS/CBS fora do DAS) indica aumento estimado da carga tributária';
    } else {
      badge.textContent = 'Resultado inconclusivo';
      title.textContent = 'Resultado próximo da neutralidade ou dependente de validação';
    }
    desc.textContent = `Diferença estimada no período: ${brl(r.diffPeriod)} (${brl(r.monthlyImpact)}/mês • ${brl(r.annualImpact)}/ano projetado).`;
    percEl.textContent = pctSigned(r.diffPct);

    // Bloco KPI principal em alto destaque no topo da página de resultados
    const kpiBox = document.getElementById('result-kpi-destaque');
    const kpiBadge = document.getElementById('result-kpi-badge');
    const kpiVal = document.getElementById('result-kpi-valor');
    const kpiSub = document.getElementById('result-kpi-sub');
    if (kpiBox && kpiBadge && kpiVal) {
      kpiBox.style.display = 'flex';
      const diffNum = Number(r.diffPct || 0);
      kpiVal.textContent = pctSigned(diffNum);
      if (diffNum < -0.005) {
        kpiBox.className = 'result-hero-kpi reducao';
        kpiBadge.textContent = 'Redução média estimada na carga/preços';
      } else if (diffNum > 0.005) {
        kpiBox.className = 'result-hero-kpi aumento';
        kpiBadge.textContent = 'Aumento médio estimado na carga/preços';
      } else {
        kpiBox.className = 'result-hero-kpi neutro';
        kpiBadge.textContent = 'Impacto neutro estimado';
      }
      if (kpiSub) {
        kpiSub.textContent = `Comparativo Cenário A (${brl(r.dasTotal)}) vs. Cenário B (${brl(r.simulatedTotal)}) • Impacto mensal médio: ${brl(r.monthlyImpact)}.`;
      }
    }

    document.getElementById('res-custo-atual').textContent = brl(r.dasTotal);
    document.getElementById('res-carga-atual').textContent = `Carga efetiva atual: ${pctRatio(r.effectiveRateA)}`;
    document.getElementById('res-custo-simulado').textContent = brl(r.simulatedTotal);
    document.getElementById('res-carga-simulada').textContent = `Carga efetiva simulada: ${pctRatio(r.effectiveRateB)}`;
    document.getElementById('res-creditos').textContent = brl(r.creditsUsed);
    document.getElementById('res-saldo-credor').textContent = `Saldo credor acumulado: ${brl(r.accumulatedCredit)}`;
    document.getElementById('res-impacto-anual').textContent = brl(r.annualImpact);
    document.getElementById('res-impacto-mensal').textContent = `Impacto mensal médio: ${brl(r.monthlyImpact)}`;

    renderTabelaComparativa(r, op, d);

    const listaFatores = document.getElementById('lista-fatores');
    listaFatores.innerHTML = '';
    (rel.fatores || []).forEach((f) => {
      const div = document.createElement('div');
      div.className = 'factor-item';
      div.innerHTML = `<div><strong>${escapeHtml(f.titulo)}</strong><p>${escapeHtml(f.texto)}</p></div>`;
      listaFatores.appendChild(div);
    });

    renderLimitacoes(rel.limitacoes, rel.assumptions || rel.hipoteses);

    const tbody = document.getElementById('tbody-resultado-mensal');
    tbody.innerHTML = '';
    (r.meses || []).forEach((m) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${m.competencia}</td>
        <td class="num-col">${brl(m.receita)}</td>
        <td class="num-col">${brl(m.dasTotal)}</td>
        <td class="num-col">${brl(m.dasResidual)}</td>
        <td class="num-col">${brl(m.grossIvaTotal)}</td>
        <td class="num-col">${brl(m.creditoUtilizado)}</td>
        <td class="num-col">${brl(m.simulatedTotal)}</td>
        <td class="num-col"><strong>${brl(m.diferenca)}</strong></td>
      `;
      tbody.appendChild(tr);
    });

    if (window.Chart) {
      new window.Chart(document.getElementById('chart-cenarios'), {
        type: 'bar',
        data: {
          labels: ['Cenário A (DAS Atual)', 'Cenário B (Simples Híbrido)'],
          datasets: [{
            label: 'Custo Tributário (R$)',
            data: [r.dasTotal, r.simulatedTotal],
            backgroundColor: ['#0f2544', cls === 'economia' ? '#059669' : cls === 'aumento' ? '#dc2626' : '#d97706'],
            borderRadius: 8,
          }],
        },
        options: { responsive: true, plugins: { legend: { display: false } } },
      });

      new window.Chart(document.getElementById('chart-mensal'), {
        type: 'line',
        data: {
          labels: r.meses.map((m) => m.competencia),
          datasets: [
            { label: 'DAS Atual (R$)', data: r.meses.map((m) => m.dasTotal), borderColor: '#0f2544', tension: 0.2 },
            { label: 'Simulado Fora do DAS (R$)', data: r.meses.map((m) => m.simulatedTotal), borderColor: '#1e3a5f', tension: 0.2 },
          ],
        },
        options: { responsive: true, plugins: { legend: { position: 'bottom' } } },
      });
    }
  }

  function renderLimitacoes(limitacoes, hipoteses) {
    const ul = document.getElementById('lista-limitacoes');
    if (!ul) return;
    ul.innerHTML = '';
    const itens = [];
    (limitacoes || []).forEach((l) => itens.push({ tipo: 'Ressalva', texto: l }));
    (hipoteses || []).forEach((h) => itens.push({ tipo: h.titulo || h.id || 'Hipótese', texto: h.texto }));
    if (!itens.length) {
      const li = document.createElement('li');
      li.textContent = 'Nenhuma ressalva adicional registrada para esta simulação.';
      ul.appendChild(li);
      return;
    }
    itens.forEach((it) => {
      const li = document.createElement('li');
      li.style.marginBottom = '6px';
      const strong = document.createElement('strong');
      strong.textContent = `${it.tipo}: `;
      li.appendChild(strong);
      li.appendChild(document.createTextNode(it.texto));
      ul.appendChild(li);
    });
  }

  function construirPdfNoNavegador(rel, nomeEmpresa) {
    if (!window.jspdf || typeof window.jspdf.jsPDF !== 'function' || !rel) return null;
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const r = rel.results || rel.resultados;
    const d = rel.declaredData || rel.dadosInformados || {};
    const op = rel.officialParams || {};

    doc.setFillColor(15, 37, 68);
    doc.rect(0, 0, 595, 76, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text('TributoSimples — Relatório de Simulação (IBS/CBS)', 40, 34);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(`Simples Nacional • ${rel.referenciaNormativa || ('Ano ' + (rel.anoSimulado || '2027'))}`, 40, 54);

    let y = 102;
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    if (nomeEmpresa) {
      doc.text(`Empresa: ${nomeEmpresa}`, 40, y);
      y += 16;
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(`Segmento: ${d.segmento || '—'} | CNAE: ${d.cnae || '—'} | Localidade: ${d.municipio || '—'}/${d.uf || '—'}`, 40, y);
    y += 14;
    doc.text(`Período: ${(d.competencias || []).join(', ') || '—'} (${d.quantidadeMeses || 0} mês(es))`, 40, y);
    y += 22;

    if (!r || rel.situacao !== 'calculado') {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text('Resultado inconclusivo / dados insuficientes', 40, y);
      return doc;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(`Variação estimada: ${pctSigned(r.diffPct)} (${brl(r.diffPeriod)} no período)`, 40, y);
    y += 22;

    doc.setFontSize(10);
    doc.text('Quadro Comparativo — Cenário A (DAS) vs. Cenário B (Simples Híbrido)', 40, y);
    y += 16;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.2);

    const linhas = [
      `Receita Bruta no período: ${brl(r.revenueTotal)}`,
      `Cenário A — DAS Atual: ${brl(r.dasTotal)} (carga: ${pctRatio(r.effectiveRateA)})`,
      `Cenário B — DAS Residual: ${brl(r.dasResidual)} (dedução consumo: ${brl(r.dasConsumptionPortion)})`,
      `Débito Bruto IBS + CBS: ${brl(r.grossIvaTotal)} (IBS ${brl(r.grossIbs)} + CBS ${brl(r.grossCbs)})`,
      `Créditos Aproveitados (art. 53): ${brl(r.creditsUsed)} (IBS ${brl(r.creditsUsedIbs || 0)} + CBS ${brl(r.creditsUsedCbs || 0)})`,
      `IBS/CBS Líquido fora do DAS: ${brl(r.netIvaOutside)} (IBS ${brl(r.netIbsOutside || 0)} + CBS ${brl(r.netCbsOutside || 0)})`,
      `Total Tributário Cenário B: ${brl(r.simulatedTotal)} (carga: ${pctRatio(r.effectiveRateB)})`,
      `Impacto mensal médio: ${brl(r.monthlyImpact)} | Impacto anual projetado: ${brl(r.annualImpact)}`,
      `Parâmetros: IBS ${op.aliqIbsPct != null ? op.aliqIbsPct.toFixed(2) + '%' : '—'} | CBS ${op.aliqCbsPct != null ? op.aliqCbsPct.toFixed(2) + '%' : '—'}`,
    ];
    if (r.accumulatedCredit > 0) {
      linhas.push(`Saldo credor acumulado: ${brl(r.accumulatedCredit)} (IBS ${brl(r.accumulatedCreditIbs || 0)} | CBS ${brl(r.accumulatedCreditCbs || 0)})`);
    }
    linhas.forEach((l) => {
      doc.text(`• ${l}`, 44, y);
      y += 15;
    });

    y += 10;
    doc.setFontSize(8.2);
    doc.setTextColor(100, 116, 139);
    doc.text('Estimativa baseada nos dados declarados e na EC 132/2023 e LC 214/2025. Recomenda-se validação contábil.', 40, y);
    return doc;
  }

  function gerarResumoHtmlEmail(rel, nomeEmpresa) {
    const r = rel && (rel.results || rel.resultados);
    if (!r) return '<p>Segue em anexo o relatório da sua simulação tributária no <strong>TributoSimples</strong>.</p>';
    return `
      <div style="font-family:Inter,Arial,sans-serif;max-width:560px;color:#0f172a;">
        <h2 style="color:#0f2544;margin-bottom:8px;">Relatório de Simulação Tributária — TributoSimples</h2>
        ${nomeEmpresa ? `<p><strong>Empresa:</strong> ${escapeHtml(nomeEmpresa)}</p>` : ''}
        <p>Segue em anexo o relatório completo em PDF comparando o <strong>Cenário A (DAS Atual)</strong> e o <strong>Cenário B (Simples Híbrido — IBS/CBS fora do DAS)</strong>.</p>
        <ul>
          <li><strong>DAS Atual (Cenário A):</strong> ${brl(r.dasTotal)}</li>
          <li><strong>Custo Simulado (Cenário B):</strong> ${brl(r.simulatedTotal)}</li>
          <li><strong>Variação estimada:</strong> ${pctSigned(r.diffPct)} (${brl(r.monthlyImpact)}/mês • ${brl(r.annualImpact)}/ano)</li>
        </ul>
        <p style="font-size:12px;color:#64748b;">Processamento em conformidade com a LGPD — nenhum arquivo fiscal é armazenado permanentemente.</p>
      </div>
    `;
  }

  function baixarPdf() {
    if (id && token && !modoLocal) {
      window.location.href = `${apiBase}/api/simulacoes/${encodeURIComponent(id)}/pdf?token=${encodeURIComponent(token)}`;
      return;
    }
    if (dadosAtuais && dadosAtuais.relatorio) {
      const doc = construirPdfNoNavegador(dadosAtuais.relatorio, dadosAtuais.nomeEmpresa);
      if (doc) {
        doc.save('relatorio-simulacao-tributosimples.pdf');
        return;
      }
    }
    window.print();
  }

  async function enviarEmail() {
    if (!dadosAtuais || !dadosAtuais.relatorio) {
      mostrarFeedbackEmail('Execute uma simulação primeiro antes de enviar o relatório por e-mail.', 'error');
      return;
    }

    let emailDestino = dadosAtuais.email || '';
    if (!emailDestino) {
      try {
        const local = JSON.parse(sessionStorage.getItem('simulador_resultado_local') || '{}');
        emailDestino = local.email || '';
      } catch (_) { /* noop */ }
    }
    if (!emailDestino) {
      emailDestino = (window.prompt('Informe o e-mail de destino para receber o relatório em PDF:') || '').trim();
      if (!emailDestino) return;
    }

    const btns = [document.getElementById('btn-enviar-email'), document.getElementById('btn-enviar-email-2')].filter(Boolean);
    const textosOriginais = btns.map((b) => b.textContent);
    btns.forEach((b) => { b.disabled = true; b.textContent = 'Enviando PDF...'; });
    mostrarFeedbackEmail('Gerando PDF em memória e enviando por e-mail...', 'info');

    let pdfBase64 = null;
    try {
      const doc = construirPdfNoNavegador(dadosAtuais.relatorio, dadosAtuais.nomeEmpresa);
      if (doc) {
        pdfBase64 = doc.output('datauristring').replace(/^data:application\/pdf[^,]*,/i, '');
      }

      const fileName = 'relatorio-simulacao-tributosimples.pdf';
      const summaryHtml = gerarResumoHtmlEmail(dadosAtuais.relatorio, dadosAtuais.nomeEmpresa);

      const endpoint = (id && token && !modoLocal)
        ? `${apiBase}/api/simulacoes/${encodeURIComponent(id)}/email`
        : `${apiBase}/api/report/send`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: token || undefined,
          email: emailDestino,
          companyName: dadosAtuais.nomeEmpresa || '',
          pdfBase64,
          fileName,
          summaryHtml,
        }),
      });
      const data = await lerJsonSeguro(res, 'Não foi possível enviar o relatório por e-mail. Utilize o botão "Baixar relatório em PDF".');
      mostrarFeedbackEmail(data.mensagem || `Relatório enviado com sucesso para ${emailDestino}.`, 'success');
    } catch (e) {
      mostrarFeedbackEmail(e && e.message ? e.message : 'Falha ao enviar e-mail.', 'error');
    } finally {
      pdfBase64 = null;
      btns.forEach((b, i) => { b.disabled = false; b.textContent = textosOriginais[i]; });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    carregarResultado();
    document.getElementById('btn-baixar-pdf')?.addEventListener('click', baixarPdf);
    document.getElementById('btn-baixar-pdf-2')?.addEventListener('click', baixarPdf);
    document.getElementById('btn-enviar-email')?.addEventListener('click', enviarEmail);
    document.getElementById('btn-enviar-email-2')?.addEventListener('click', enviarEmail);
  });
})();
