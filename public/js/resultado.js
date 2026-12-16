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

  function baixarPdf() {
    if (id && token && !modoLocal) {
      window.location.href = `${apiBase}/api/simulacoes/${encodeURIComponent(id)}/pdf?token=${encodeURIComponent(token)}`;
      return;
    }
    window.print();
  }

  async function enviarEmail() {
    if (!id || !token || modoLocal) {
      return alert('O servidor de envio de e-mail está offline no momento. Utilize o botão "Baixar relatório em PDF" para salvar/imprimir o relatório localmente.');
    }
    try {
      const res = await fetch(`${apiBase}/api/simulacoes/${encodeURIComponent(id)}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = await lerJsonSeguro(res, 'Não foi possível enviar o e-mail.');
      alert(data.mensagem);
    } catch (e) {
      alert(e.message);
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
