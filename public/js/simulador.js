'use strict';
(function () {
  let stepAtual = 1;
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  function irParaEtapa(n) {
    stepAtual = n;
    document.querySelectorAll('.wizard-panel').forEach((p, idx) => {
      p.classList.toggle('active', idx + 1 === n);
    });
    document.querySelectorAll('.stepper-item').forEach((btn) => {
      const s = Number(btn.dataset.step);
      btn.classList.toggle('active', s === n);
      btn.classList.toggle('done', s < n);
    });
    if (n === 3) sincronizarTabelaEntradas();
    if (n === 4) atualizarResumoRevisao();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function criarLinhaPgdas(dados = {}) {
    const tr = document.createElement('tr');
    const das = dados.das || {};
    const outros = Number(das.irpj || 0) + Number(das.csll || 0) + Number(das.cpp || 0) + Number(das.ipi || 0);
    tr.innerHTML = `
      <td><input type="month" class="table-input" data-f="competencia" value="${dados.competencia || ''}" style="width:140px;text-align:left;" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="receita" value="${dados.receita ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="pis" value="${das.pis ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="cofins" value="${das.cofins ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="icms" value="${das.icms ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="iss" value="${das.iss ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="outros" value="${outros || ''}" placeholder="0,00" /></td>
      <td><button type="button" class="btn btn-danger-ghost btn-rm-mes">Remover</button></td>
    `;
    tr.querySelector('.btn-rm-mes').addEventListener('click', () => {
      if (document.querySelectorAll('#tbody-pgdas tr').length > 1) tr.remove();
    });
    return tr;
  }

  function criarLinhaEntrada(dados = {}) {
    const tr = document.createElement('tr');
    const tot = Number(dados.regular || 0) + Number(dados.simples || 0);
    tr.innerHTML = `
      <td><input type="month" class="table-input" data-f="competencia" value="${dados.competencia || ''}" style="width:140px;text-align:left;" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="regular" value="${dados.regular ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="simples" value="${dados.simples ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="ibsCbsDestacado" value="${dados.ibsCbsDestacado ?? ''}" placeholder="0,00" /></td>
      <td class="num-col"><strong class="total-entrada">${brl(tot)}</strong></td>
    `;
    tr.querySelectorAll('input[type="number"]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const reg = Number(tr.querySelector('[data-f="regular"]').value || 0);
        const sim = Number(tr.querySelector('[data-f="simples"]').value || 0);
        tr.querySelector('.total-entrada').textContent = brl(reg + sim);
      });
    });
    return tr;
  }

  function lerLinhasPgdas() {
    const meses = [];
    document.querySelectorAll('#tbody-pgdas tr').forEach((tr) => {
      const comp = tr.querySelector('[data-f="competencia"]')?.value;
      if (!comp) return;
      meses.push({
        competencia: comp,
        receita: Number(tr.querySelector('[data-f="receita"]')?.value || 0),
        exportacao: 0,
        das: {
          pis: Number(tr.querySelector('[data-f="pis"]')?.value || 0),
          cofins: Number(tr.querySelector('[data-f="cofins"]')?.value || 0),
          icms: Number(tr.querySelector('[data-f="icms"]')?.value || 0),
          iss: Number(tr.querySelector('[data-f="iss"]')?.value || 0),
          irpj: Number(tr.querySelector('[data-f="outros"]')?.value || 0),
          csll: 0,
          cpp: 0,
          ipi: 0,
        },
      });
    });
    return meses;
  }

  function lerEntradasMapa() {
    const mapa = new Map();
    document.querySelectorAll('#tbody-entradas tr').forEach((tr) => {
      const comp = tr.querySelector('[data-f="competencia"]')?.value;
      if (!comp) return;
      mapa.set(comp, {
        regular: Number(tr.querySelector('[data-f="regular"]')?.value || 0),
        simples: Number(tr.querySelector('[data-f="simples"]')?.value || 0),
        ibsCbsDestacado: Number(tr.querySelector('[data-f="ibsCbsDestacado"]')?.value || 0),
      });
    });
    return mapa;
  }

  function sincronizarTabelaEntradas() {
    const existentes = lerEntradasMapa();
    const mesesPgdas = lerLinhasPgdas();
    if (!mesesPgdas.length) return;
    const tbody = document.getElementById('tbody-entradas');
    tbody.innerHTML = '';
    mesesPgdas.forEach((m) => {
      const prev = existentes.get(m.competencia) || {};
      tbody.appendChild(criarLinhaEntrada({ competencia: m.competencia, ...prev }));
    });
  }

  function atualizarResumoRevisao() {
    const seg = document.getElementById('segmento').value || '—';
    const cnae = document.getElementById('cnae').value || '—';
    const uf = document.getElementById('uf').value || '—';
    const mun = document.getElementById('municipio').value || '—';
    document.getElementById('rev-empresa').textContent = `Segmento: ${seg} | CNAE: ${cnae} | ${mun}/${uf}`;

    const meses = lerLinhasPgdas();
    const rec = meses.reduce((a, b) => a + b.receita, 0);
    document.getElementById('rev-pgdas').textContent = `${meses.length} mês(es) informado(s) • Receita bruta total: ${brl(rec)}`;

    const ent = lerEntradasMapa();
    let totEnt = 0;
    ent.forEach((v) => { totEnt += v.regular + v.simples; });
    document.getElementById('rev-entradas').textContent = `Total de aquisições informadas: ${brl(totEnt)}`;
  }

  async function enviarPdfs(files) {
    if (!files || !files.length) return;
    const fd = new FormData();
    [...files].slice(0, 12).forEach((f) => fd.append('arquivos', f));
    const lista = document.getElementById('lista-pdfs');
    lista.innerHTML = '<div class="file-item">Processando PDFs em memória...</div>';

    try {
      const res = await fetch('/api/parse/pgdas', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.erro || 'Erro ao ler PDFs');

      lista.innerHTML = '';
      const tbody = document.getElementById('tbody-pgdas');
      tbody.innerHTML = '';

      (data.itens || []).forEach((it) => {
        const div = document.createElement('div');
        div.className = 'file-item';
        div.innerHTML = `
          <span><strong>${it.arquivo}</strong> • Competência: ${it.competencia || 'não identificada'} • Confiança: ${it.confianca}</span>
          <span class="badge ${it.confianca === 'alta' ? 'badge-economia' : 'badge-inconclusivo'}">${it.ok ? 'Extraído' : 'Revisar'}</span>
        `;
        lista.appendChild(div);
        tbody.appendChild(criarLinhaPgdas(it));
      });
    } catch (e) {
      lista.innerHTML = `<div class="callout callout-aumento">${e.message}</div>`;
    }
  }

  async function enviarXmls(files) {
    if (!files || !files.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append('arquivos', f));
    const lista = document.getElementById('lista-xmls');
    lista.innerHTML = '<div class="file-item">Processando XML/ZIP em memória...</div>';

    try {
      const res = await fetch('/api/parse/xml', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.erro || 'Erro ao ler XML/ZIP');

      lista.innerHTML = `
        <div class="file-item">
          <span><strong>${data.lidos}</strong> nota(s) processada(s) • <strong>${data.duplicados}</strong> duplicidade(s) ignorada(s)</span>
          <span class="badge badge-economia">Consolidado</span>
        </div>
      `;

      if (data.meses && data.meses.length) {
        const tbody = document.getElementById('tbody-entradas');
        tbody.innerHTML = '';
        data.meses.forEach((m) => tbody.appendChild(criarLinhaEntrada(m)));
      }
    } catch (e) {
      lista.innerHTML = `<div class="callout callout-aumento">${e.message}</div>`;
    }
  }

  async function executarSimulacao(ev) {
    ev.preventDefault();
    const consentEst = document.getElementById('consent-estatistica').checked;
    if (!consentEst) {
      alert('Para prosseguir, autorize o uso anonimizado dos dados para as estatísticas da plataforma.');
      return;
    }

    const mesesPgdas = lerLinhasPgdas();
    const mapaEntradas = lerEntradasMapa();
    const meses = mesesPgdas.map((m) => ({
      ...m,
      entradas: mapaEntradas.get(m.competencia) || { regular: 0, simples: 0, ibsCbsDestacado: 0 },
    }));

    const segmento = document.getElementById('segmento').value;
    const payload = {
      anoSimulado: Number(document.getElementById('ano-simulado').value || 2033),
      empresa: {
        nome: document.getElementById('nome-empresa').value.trim(),
        email: document.getElementById('email').value.trim(),
        segmento,
        cnae: document.getElementById('cnae').value.trim(),
        uf: document.getElementById('uf').value,
        municipio: document.getElementById('municipio').value.trim(),
        faturamentoMedio: Number(document.getElementById('faturamento-medio').value || 0),
      },
      enquadramento: {
        reducaoServicos: document.getElementById('reducao-aliquota').value,
        reducaoMercadorias: document.getElementById('reducao-aliquota').value,
        percentualServicos: segmento === 'misto' ? 50 : undefined,
      },
      meses,
      consentimentoEstatistica: consentEst,
      consentimentoComercial: document.getElementById('consent-comercial').checked,
    };

    const btn = document.getElementById('btn-executar-simulacao');
    btn.disabled = true;
    btn.textContent = 'Processando simulação...';

    try {
      const res = await fetch('/api/simular', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.erro || 'Falha ao processar simulação.');
      window.location.href = `resultado.html?id=${encodeURIComponent(data.id)}&token=${encodeURIComponent(data.token)}`;
    } catch (e) {
      alert(e.message);
      btn.disabled = false;
      btn.textContent = 'Executar simulação tributária';
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    // Inicializa tabela PGDAS com a primeira linha funcional
    const tbody = document.getElementById('tbody-pgdas');
    if (tbody) {
      tbody.innerHTML = '';
      const agora = new Date();
      const compPadrao = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}`;
      tbody.appendChild(criarLinhaPgdas({ competencia: compPadrao }));
    }

    document.querySelectorAll('[data-next]').forEach((b) => b.addEventListener('click', () => irParaEtapa(Number(b.dataset.next))));
    document.querySelectorAll('[data-prev]').forEach((b) => b.addEventListener('click', () => irParaEtapa(Number(b.dataset.prev))));
    document.querySelectorAll('.stepper-item').forEach((b) => b.addEventListener('click', () => irParaEtapa(Number(b.dataset.step))));

    // Alternância de abas (PDF/Manual e XML/Manual)
    document.querySelectorAll('.segmented-control').forEach((group) => {
      group.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', () => {
          group.querySelectorAll('button').forEach((x) => { x.classList.remove('active'); x.setAttribute('aria-selected', 'false'); });
          btn.classList.add('active');
          btn.setAttribute('aria-selected', 'true');
          const mode = btn.dataset.mode;
          if (mode === 'pgdas-pdf' || mode === 'pgdas-manual') {
            document.getElementById('pgdas-upload-area').style.display = mode === 'pgdas-pdf' ? 'block' : 'none';
          }
          if (mode === 'xml-upload' || mode === 'xml-manual') {
            document.getElementById('xml-upload-area').style.display = mode === 'xml-upload' ? 'block' : 'none';
          }
        });
      });
    });

    document.getElementById('btn-add-mes')?.addEventListener('click', () => {
      if (document.querySelectorAll('#tbody-pgdas tr').length < 12) {
        document.getElementById('tbody-pgdas').appendChild(criarLinhaPgdas());
      }
    });

    document.getElementById('input-pgdas-pdf')?.addEventListener('change', (e) => enviarPdfs(e.target.files));
    document.getElementById('input-xml-files')?.addEventListener('change', (e) => enviarXmls(e.target.files));
    document.getElementById('form-simulacao')?.addEventListener('submit', executarSimulacao);
  });
})();
