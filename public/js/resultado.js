'use strict';
(function () {
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const pct = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`);

  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const token = params.get('token');

  async function carregarResultado() {
    if (!id || !token) return;
    try {
      const res = await fetch(`/api/simulacoes/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.erro || 'Não foi possível carregar a simulação.');
      renderizar(data);
    } catch (e) {
      document.getElementById('verdict-title').textContent = 'Simulação indisponível';
      document.getElementById('verdict-desc').textContent = e.message;
    }
  }

  function renderizar(data) {
    const rel = data.relatorio;
    const d = rel.dadosInformados || {};
    document.getElementById('meta-relatorio').textContent =
      `${data.nomeEmpresa ? data.nomeEmpresa + ' • ' : ''}Período: ${(d.competencias || []).join(', ')} • Ano de referência: ${rel.anoSimulado} • Parâmetros: ${rel.versaoParametros}`;

    const banner = document.getElementById('verdict-banner');
    const badge = document.getElementById('verdict-badge');
    const title = document.getElementById('verdict-title');
    const desc = document.getElementById('verdict-desc');
    const percEl = document.getElementById('verdict-percent');

    const cls = rel.classificacao || 'inconclusivo';
    banner.className = `verdict-banner ${cls}`;
    badge.className = `badge badge-${cls}`;

    if (rel.situacao !== 'calculado' || !rel.resultados) {
      badge.textContent = 'Dados insuficientes';
      title.textContent = 'Não foi possível concluir o cálculo';
      desc.textContent = rel.mensagem || 'Revise os dados informados.';
      percEl.textContent = '—';
      renderLimitacoes(rel.limitacoes);
      return;
    }

    const r = rel.resultados;
    if (cls === 'economia') {
      badge.textContent = 'Possível economia';
      title.textContent = 'IBS e CBS fora do DAS indica redução estimada de custos';
    } else if (cls === 'aumento') {
      badge.textContent = 'Possível aumento de custos';
      title.textContent = 'IBS e CBS fora do DAS indica aumento estimado da carga tributária';
    } else {
      badge.textContent = 'Resultado inconclusivo';
      title.textContent = 'Resultado próximo da neutralidade ou dependente de validação';
    }
    desc.textContent = `Diferença estimada no período: ${brl(r.impactoPeriodo)} (${brl(r.impactoMensalMedio)}/mês).`;
    percEl.textContent = pct(r.percentual);

    document.getElementById('res-custo-atual').textContent = brl(r.custoAtual);
    document.getElementById('res-carga-atual').textContent = `Carga efetiva atual: ${r.cargaAtual != null ? (r.cargaAtual * 100).toFixed(2) + '%' : '—'}`;
    document.getElementById('res-custo-simulado').textContent = brl(r.custoSimulado);
    document.getElementById('res-carga-simulada').textContent = `Carga efetiva simulada: ${r.cargaSimulada != null ? (r.cargaSimulada * 100).toFixed(2) + '%' : '—'}`;
    document.getElementById('res-creditos').textContent = brl(r.creditosUtilizados);
    document.getElementById('res-saldo-credor').textContent = `Saldo credor final: ${brl(r.saldoCredorFinal)}`;
    document.getElementById('res-impacto-anual').textContent = brl(r.impactoAnualEstimado);
    document.getElementById('res-impacto-mensal').textContent = `Impacto mensal médio: ${brl(r.impactoMensalMedio)}`;

    const listaFatores = document.getElementById('lista-fatores');
    listaFatores.innerHTML = '';
    (rel.fatores || []).forEach((f) => {
      const div = document.createElement('div');
      div.className = 'factor-item';
      div.innerHTML = `<div><strong>${f.titulo}</strong><p>${f.texto}</p></div>`;
      listaFatores.appendChild(div);
    });

    renderLimitacoes(rel.limitacoes);

    const tbody = document.getElementById('tbody-resultado-mensal');
    tbody.innerHTML = '';
    (r.meses || []).forEach((m) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${m.competencia}</td>
        <td class="num-col">${brl(m.receita)}</td>
        <td class="num-col">${brl(m.custoAtual)}</td>
        <td class="num-col">${brl(m.dasSimulado)}</td>
        <td class="num-col">${brl(m.debitoIbsCbs)}</td>
        <td class="num-col">${brl(m.creditoUtilizado)}</td>
        <td class="num-col">${brl(m.custoSimulado)}</td>
        <td class="num-col"><strong>${brl(m.diferenca)}</strong></td>
      `;
      tbody.appendChild(tr);
    });

    if (window.Chart) {
      new window.Chart(document.getElementById('chart-cenarios'), {
        type: 'bar',
        data: {
          labels: ['Cenário A (DAS Atual)', 'Cenário B (Fora do DAS)'],
          datasets: [{
            label: 'Custo Tributário (R$)',
            data: [r.custoAtual, r.custoSimulado],
            backgroundColor: ['#450a0a', cls === 'economia' ? '#059669' : '#dc2626'],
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
            { label: 'DAS Atual (R$)', data: r.meses.map((m) => m.custoAtual), borderColor: '#450a0a', tension: 0.2 },
            { label: 'Simulado Fora do DAS (R$)', data: r.meses.map((m) => m.custoSimulado), borderColor: '#dc2626', tension: 0.2 },
          ],
        },
        options: { responsive: true, plugins: { legend: { position: 'bottom' } } },
      });
    }
  }

  function renderLimitacoes(limitacoes) {
    const ul = document.getElementById('lista-limitacoes');
    if (!ul || !limitacoes || !limitacoes.length) return;
    ul.innerHTML = '';
    limitacoes.forEach((l) => {
      const li = document.createElement('li');
      li.textContent = l;
      ul.appendChild(li);
    });
  }

  function baixarPdf() {
    if (!id || !token) return alert('Execute uma simulação primeiro.');
    window.location.href = `/api/simulacoes/${encodeURIComponent(id)}/pdf?token=${encodeURIComponent(token)}`;
  }

  async function enviarEmail() {
    if (!id || !token) return alert('Execute uma simulação primeiro.');
    const res = await fetch(`/api/simulacoes/${encodeURIComponent(id)}/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const data = await res.json();
    alert(res.ok ? data.mensagem : (data.erro || 'Não foi possível enviar o e-mail.'));
  }

  document.addEventListener('DOMContentLoaded', () => {
    carregarResultado();
    document.getElementById('btn-baixar-pdf')?.addEventListener('click', baixarPdf);
    document.getElementById('btn-baixar-pdf-2')?.addEventListener('click', baixarPdf);
    document.getElementById('btn-enviar-email')?.addEventListener('click', enviarEmail);
    document.getElementById('btn-enviar-email-2')?.addEventListener('click', enviarEmail);
  });
})();
