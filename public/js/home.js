'use strict';
(function () {
  const fmtPct = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);

  async function carregarPainel() {
    try {
      const apiBase = window.API_BASE_URL || '';
      const res = await fetch(`${apiBase}/api/stats/public?ano=2027`);
      if (!res.ok) return;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return;
      const data = await res.json();

      const totalEl = document.getElementById('total-participantes');
      if (totalEl) {
        totalEl.textContent = data.totalParticipantes > 0
          ? `${data.totalParticipantes} empresa(s)`
          : 'Em consolidação';
      }

      const quorumBadge = document.getElementById('badge-quorum');
      if (quorumBadge && data.minimoPorGrupo) {
        quorumBadge.textContent = `Privacidade estatística: mínimo de ${data.minimoPorGrupo} empresas por grupo`;
      }

      // Painel de destaque na primeira dobra (média geral consolidada)
      const heroVal = document.getElementById('hero-media-geral');
      const heroBadge = document.getElementById('hero-badge-geral');
      const heroSub = document.getElementById('hero-sub-geral');
      const heroPart = document.getElementById('hero-participantes-geral');
      const geral = data.geral;
      if (geral && heroVal && heroBadge) {
        if (geral.consolidado && geral.media != null) {
          const isReducao = geral.media < 0;
          const isAumento = geral.media > 0;
          const cls = isReducao ? 'economia' : isAumento ? 'aumento' : 'inconclusivo';
          heroVal.className = `highlight-impact-value ${cls}`;
          heroVal.textContent = fmtPct(geral.media);
          heroBadge.className = `badge badge-${cls}`;
          heroBadge.textContent = isReducao ? 'Redução média estimada' : isAumento ? 'Aumento médio estimado' : 'Variação neutra';
          if (heroSub) {
            heroSub.textContent = `Mediana geral: ${fmtPct(geral.mediana)} • Baseada exclusivamente em simulações reais verificadas.`;
          }
          if (heroPart) heroPart.textContent = `Participantes válidos: ${geral.participantes} empresa(s)`;
        } else {
          heroVal.className = 'highlight-impact-value pendente';
          heroVal.textContent = 'Indicador em consolidação';
          heroBadge.className = 'badge badge-neutral';
          heroBadge.textContent = 'Em consolidação';
          if (heroSub) {
            heroSub.textContent = `Indicador em consolidação — aguardando primeiras simulações válidas (quórum mínimo: ${geral.minimoNecessario} empresas).`;
          }
          if (heroPart) heroPart.textContent = `Participantes válidos: ${geral.participantes}/${geral.minimoNecessario}`;
        }
      }

      const segs = ['servicos', 'varejo', 'misto'];
      let algumConsolidado = false;
      let todosConsolidados = true;

      segs.forEach((seg) => {
        const info = data.segmentos && data.segmentos[seg];
        if (!info) return;
        const badge = document.getElementById(`badge-${seg}`);
        const valor = document.getElementById(`valor-${seg}`);
        const med = document.getElementById(`mediana-${seg}`);
        const qtd = document.getElementById(`qtd-${seg}`);
        const mini = document.getElementById(`hero-mini-${seg}`);

        if (info.consolidado) {
          algumConsolidado = true;
          const cls = info.media < 0 ? 'economia' : info.media > 0 ? 'aumento' : 'inconclusivo';
          if (badge) {
            badge.className = `badge badge-${cls}`;
            badge.textContent = info.media < 0 ? 'Redução média' : info.media > 0 ? 'Aumento médio' : 'Neutro';
          }
          if (valor) {
            valor.className = `kpi-value ${cls}`;
            valor.textContent = fmtPct(info.media);
          }
          if (mini) {
            mini.className = cls;
            mini.textContent = fmtPct(info.media);
          }
          if (med) med.textContent = `Mediana: ${fmtPct(info.mediana)}`;
          if (qtd) qtd.textContent = `Participantes: ${info.participantes}`;
        } else {
          todosConsolidados = false;
          if (mini) mini.textContent = `${info.participantes}/${info.minimoNecessario}`;
          if (qtd) qtd.textContent = `Participantes: ${info.participantes}/${info.minimoNecessario}`;
        }
      });

      const aviso = document.getElementById('aviso-consolidacao');
      if (aviso && todosConsolidados) aviso.style.display = 'none';

      if (algumConsolidado && window.Chart) {
        renderGraficoComparativo(data.segmentos);
      }
      if (data.evolucao && data.evolucao.length > 0 && window.Chart) {
        renderGraficoEvolucao(data.evolucao);
      }
    } catch (_) {
      // Mantém estado padrão de consolidação quando aberto estaticamente sem servidor
    }
  }

  function renderGraficoComparativo(segmentos) {
    const canvas = document.getElementById('chart-comparativo');
    const empty = document.getElementById('chart-comparativo-empty');
    if (!canvas) return;
    canvas.style.display = 'block';
    if (empty) empty.style.display = 'none';

    const labels = ['Serviços', 'Varejo', 'Misto'];
    const keys = ['servicos', 'varejo', 'misto'];
    const medias = keys.map((k) => (segmentos[k] && segmentos[k].consolidado ? +(segmentos[k].media * 100).toFixed(2) : null));
    const medianas = keys.map((k) => (segmentos[k] && segmentos[k].consolidado ? +(segmentos[k].mediana * 100).toFixed(2) : null));

    new window.Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Média (%)', data: medias, backgroundColor: '#0f2544', borderRadius: 6 },
          { label: 'Mediana (%)', data: medianas, backgroundColor: '#3b6aa0', borderRadius: 6 },
        ],
      },
      options: {
        responsive: true,
        plugins: { legend: { position: 'bottom' } },
        scales: { y: { ticks: { callback: (v) => `${v}%` } } },
      },
    });
  }

  function renderGraficoEvolucao(evolucao) {
    const canvas = document.getElementById('chart-evolucao');
    const empty = document.getElementById('chart-evolucao-empty');
    if (!canvas) return;
    canvas.style.display = 'block';
    if (empty) empty.style.display = 'none';

    const labels = evolucao.map((e) => e.mes);
    new window.Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'Serviços (%)', data: evolucao.map((e) => (e.servicos != null ? +(e.servicos * 100).toFixed(2) : null)), borderColor: '#0f2544', tension: 0.25 },
          { label: 'Varejo (%)', data: evolucao.map((e) => (e.varejo != null ? +(e.varejo * 100).toFixed(2) : null)), borderColor: '#059669', tension: 0.25 },
          { label: 'Misto (%)', data: evolucao.map((e) => (e.misto != null ? +(e.misto * 100).toFixed(2) : null)), borderColor: '#d97706', tension: 0.25 },
        ],
      },
      options: {
        responsive: true,
        plugins: { legend: { position: 'bottom' } },
        scales: { y: { ticks: { callback: (v) => `${v}%` } } },
      },
    });
  }

  document.addEventListener('DOMContentLoaded', carregarPainel);
})();
