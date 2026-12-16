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

      // Painel "Termômetro Real • Ref. 2027"
      const yearRef = data.yearRef || data.anoReferencia || 2027;
      const quorum = data.quorumTarget || 5;
      const totalSim = Number(data.totalSimulations ?? data.totalParticipantes ?? 0);
      const meanPct = Number(data.meanDiffPct || 0);
      const medianPct = Number(data.medianDiffPct || 0);
      const incCount = Number(data.increaseCount || 0);
      const incPct = Number(data.increasePct || 0);
      const decCount = Number(data.decreaseCount || 0);
      const decPct = Number(data.decreasePct || 0);

      const fmtPct1 = (v) => `${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}%`;
      const fmtEmp = (n) => (n === 0 ? '0 emp.' : n < quorum ? `${n}/${quorum} emp.` : `${n} emp.`);

      const setTxt = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
      setTxt('termo-header', `TERMÔMETRO REAL • REF. ${yearRef}`);

      const termoBadge = document.getElementById('termo-badge');
      const termoVal = document.getElementById('termo-kpi-valor');
      const termoTexto = document.getElementById('termo-texto');

      if (totalSim > 0) {
        const isAumento = meanPct > 0;
        const isReducao = meanPct < 0;
        const cls = isAumento ? 'aumento' : isReducao ? 'economia' : 'inconclusivo';
        if (termoBadge) {
          termoBadge.className = `badge badge-${cls}`;
          termoBadge.textContent = isAumento
            ? '▲ Aumento médio estimado'
            : isReducao
              ? '▼ Redução média estimada'
              : 'Impacto neutro estimado';
        }
        if (termoVal) {
          termoVal.className = `termo-kpi-value ${cls}`;
          const seta = isAumento ? '▲ ' : isReducao ? '▼ ' : '';
          termoVal.textContent = `${seta}${fmtPct1(meanPct)}`;
        }
        if (termoTexto) {
          const palavraSim = totalSim === 1 ? 'simulação válida' : 'simulações válidas';
          const sentido = isAumento ? 'aumento' : isReducao ? 'redução' : 'estabilidade';
          termoTexto.textContent = `Com base em ${totalSim} ${palavraSim} (${yearRef}), estima-se ${sentido} médio na carga tributária ao recolher IBS/CBS fora do DAS.`;
        }
        setTxt('termo-mediana', fmtPct1(medianPct));
      } else {
        if (termoBadge) {
          termoBadge.className = 'badge badge-neutral';
          termoBadge.textContent = 'Base em consolidação';
        }
        if (termoVal) {
          termoVal.className = 'termo-kpi-value pendente';
          termoVal.textContent = 'Aguardando simulações';
        }
        if (termoTexto) {
          termoTexto.textContent = `Nenhuma simulação válida registrada para ${yearRef} até o momento. Faça a primeira simulação para iniciar o termômetro setorial em tempo real.`;
        }
        setTxt('termo-mediana', '—');
      }

      setTxt('termo-total', String(totalSim));
      setTxt(
        'termo-base-status',
        totalSim >= quorum ? `Consolidada (${totalSim})` : `Preliminar (${totalSim}/${quorum})`
      );
      setTxt('termo-lbl-aumento', `▲ Aumento: ${incPct}% (${incCount})`);
      setTxt('termo-lbl-reducao', `▼ Redução: ${decPct}% (${decCount})`);

      const barInc = document.getElementById('termo-bar-increase');
      const barDec = document.getElementById('termo-bar-decrease');
      if (barInc) barInc.style.width = `${incPct}%`;
      if (barDec) barDec.style.width = `${decPct}%`;

      const segCounts = data.segments || {};
      setTxt('termo-seg-servicos', fmtEmp(Number(segCounts['Serviços'] || 0)));
      setTxt('termo-seg-varejo', fmtEmp(Number(segCounts.Varejo || 0)));
      setTxt('termo-seg-misto', fmtEmp(Number(segCounts.Misto || 0)));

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
          if (med) med.textContent = `Mediana: ${fmtPct(info.mediana)}`;
          if (qtd) qtd.textContent = `Participantes: ${info.participantes}`;
        } else {
          todosConsolidados = false;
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
