'use strict';
(function () {
  let stepAtual = 1;
  let paramsReferencia = null;
  let paramsEditadosManualmente = false;
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  function parseOptionalNumber(el) {
    if (!el) return null;
    const raw = String(el.value || '').trim();
    if (raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  /** Valida content-type antes de chamar res.json(), evitando Unexpected token '<' caso venha HTML. */
  async function lerJsonSeguro(res, msgFallback) {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isJson = contentType.includes('application/json');
    if (!isJson) {
      await res.text().catch(() => '');
      throw new Error(msgFallback || `O servidor retornou uma resposta inesperada (HTTP ${res.status}). Você pode preencher os dados manualmente na tabela.`);
    }
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.erro || data.error || msgFallback || `Erro HTTP ${res.status}.`);
    }
    return data;
  }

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
    const dasTotal = dados.dasTotal ?? dados.totalDas ?? '';
    const dasConsumo = dados.dasConsumptionPortion ?? '';
    tr.innerHTML = `
      <td><input type="month" class="table-input" data-f="competencia" value="${dados.competencia || ''}" style="width:140px;text-align:left;" aria-label="Competência" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="receita" value="${dados.receita ?? ''}" placeholder="0,00" aria-label="Receita Bruta" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="dasTotal" value="${dasTotal}" placeholder="0,00" aria-label="DAS Total Pago" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="dasConsumptionPortion" value="${dasConsumo}" placeholder="0,00" aria-label="Parcela PIS/Cofins/ICMS/ISS no DAS" /></td>
      <td><button type="button" class="btn btn-danger-ghost btn-rm-mes">Remover</button></td>
    `;
    tr.querySelector('.btn-rm-mes').addEventListener('click', () => {
      if (document.querySelectorAll('#tbody-pgdas tr').length > 1) tr.remove();
    });
    return tr;
  }

  function criarLinhaEntrada(dados = {}) {
    const tr = document.createElement('tr');
    const eligible = dados.eligibleEntries ?? dados.regular ?? '';
    const cIbs = dados.creditIbs ?? '';
    const cCbs = dados.creditCbs ?? '';
    const totCred = Number(cIbs || 0) + Number(cCbs || 0);
    tr.innerHTML = `
      <td><input type="month" class="table-input" data-f="competencia" value="${dados.competencia || ''}" style="width:140px;text-align:left;" aria-label="Competência das entradas" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="eligibleEntries" value="${eligible}" placeholder="0,00" aria-label="Aquisições elegíveis" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="creditIbs" value="${cIbs}" placeholder="0,00" aria-label="Crédito IBS destacado" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="creditCbs" value="${cCbs}" placeholder="0,00" aria-label="Crédito CBS destacado" /></td>
      <td class="num-col"><strong class="total-credito-destacado">${brl(totCred)}</strong></td>
    `;
    const atualizarTot = () => {
      const ibs = Number(tr.querySelector('[data-f="creditIbs"]').value || 0);
      const cbs = Number(tr.querySelector('[data-f="creditCbs"]').value || 0);
      tr.querySelector('.total-credito-destacado').textContent = brl(ibs + cbs);
    };
    tr.querySelector('[data-f="creditIbs"]').addEventListener('input', atualizarTot);
    tr.querySelector('[data-f="creditCbs"]').addEventListener('input', atualizarTot);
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
        dasTotal: Number(tr.querySelector('[data-f="dasTotal"]')?.value || 0),
        dasConsumptionPortion: Number(tr.querySelector('[data-f="dasConsumptionPortion"]')?.value || 0),
      });
    });
    return meses;
  }

  function lerEntradasMapa() {
    const mapa = new Map();
    document.querySelectorAll('#tbody-entradas tr').forEach((tr) => {
      const comp = tr.querySelector('[data-f="competencia"]')?.value;
      if (!comp) return;
      const creditIbs = Number(tr.querySelector('[data-f="creditIbs"]')?.value || 0);
      const creditCbs = Number(tr.querySelector('[data-f="creditCbs"]')?.value || 0);
      mapa.set(comp, {
        eligibleEntries: Number(tr.querySelector('[data-f="eligibleEntries"]')?.value || 0),
        creditIbs,
        creditCbs,
        ibsCbsDestacado: Math.round((creditIbs + creditCbs) * 100) / 100,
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

  function aplicarReferenciaAno(forcar = false) {
    if (!paramsReferencia || (paramsEditadosManualmente && !forcar)) return;
    const ano = String(document.getElementById('ano-simulado')?.value || '2033');
    const redId = document.getElementById('reducao-aliquota')?.value || 'geral';
    const t = paramsReferencia.transicaoAnos && paramsReferencia.transicaoAnos[ano];
    const redObj = (paramsReferencia.reducoes || []).find((r) => r.id === redId);
    const reducao = redObj ? Number(redObj.reducao || 0) : 0;

    if (!t || !paramsReferencia.aliquotas) return;
    const cbsRef = Number(paramsReferencia.aliquotas.cbs.valor || 0);
    const ibsRef = Number(paramsReferencia.aliquotas.ibs.valor || 0);

    const cbsAno = Math.max(0, cbsRef * Number(t.cbs_fator || 0) - Number(t.cbs_reducao_pp || 0));
    const ibsAno = t.ibs_aliquota_fixa != null ? Number(t.ibs_aliquota_fixa) : ibsRef * Number(t.ibs_fator || 0);

    const aliqIbsEfetivaPct = +(ibsAno * (1 - reducao) * 100).toFixed(2);
    const aliqCbsEfetivaPct = +(cbsAno * (1 - reducao) * 100).toFixed(2);
    const creditRateSugeridoPct = +((ibsAno + cbsAno) * 100).toFixed(2);

    const elIbs = document.getElementById('param-aliq-ibs');
    const elCbs = document.getElementById('param-aliq-cbs');
    const elCred = document.getElementById('param-credit-rate');
    const elRef = document.getElementById('param-ref-normativa');
    const badge = document.getElementById('badge-params-origem');

    if (elIbs) elIbs.value = aliqIbsEfetivaPct;
    if (elCbs) elCbs.value = aliqCbsEfetivaPct;
    if (elCred) elCred.value = creditRateSugeridoPct;
    if (elRef) {
      elRef.value = ano === '2033'
        ? 'Vigência plena 2033 — LC 214/2025'
        : `Transição ${ano} — LC 214/2025`;
    }
    if (badge) {
      badge.textContent = `Referência ${ano} — LC 214/2025`;
      badge.className = 'badge badge-blue';
    }
    if (forcar) paramsEditadosManualmente = false;
  }

  async function carregarParametrosReferencia() {
    const apiBase = window.API_BASE_URL || '';
    try {
      const res = await fetch(`${apiBase}/api/parametros`);
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
        paramsReferencia = await res.json();
        aplicarReferenciaAno(true);
        return;
      }
    } catch (_) {
      // Servidor offline — usa referência local de transição LC 214/2025 para apoio de preenchimento
    }
    paramsReferencia = {
      versao: '2026.12-local',
      aliquotas: { cbs: { valor: 0.088 }, ibs: { valor: 0.177 } },
      reducoes: [
        { id: 'geral', reducao: 0 },
        { id: 'red30', reducao: 0.3 },
        { id: 'red60', reducao: 0.6 },
        { id: 'zero', reducao: 1 },
      ],
      transicaoAnos: {
        2027: { cbs_fator: 1, cbs_reducao_pp: 0.001, ibs_aliquota_fixa: 0.001, ibs_fator: null },
        2028: { cbs_fator: 1, cbs_reducao_pp: 0.001, ibs_aliquota_fixa: 0.001, ibs_fator: null },
        2029: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.1 },
        2030: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.2 },
        2031: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.3 },
        2032: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.4 },
        2033: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 1 },
      },
    };
    aplicarReferenciaAno(true);
  }

  function atualizarResumoRevisao() {
    const seg = document.getElementById('segmento').value || '—';
    const cnae = document.getElementById('cnae').value || '—';
    const uf = document.getElementById('uf').value || '—';
    const mun = document.getElementById('municipio').value || '—';
    const b2b = parseOptionalNumber(document.getElementById('percentual-b2b'));
    document.getElementById('rev-empresa').textContent =
      `Segmento: ${seg} | CNAE: ${cnae} | ${mun}/${uf}${b2b != null ? ` | Vendas B2B: ${b2b}%` : ''}`;

    const meses = lerLinhasPgdas();
    const rec = meses.reduce((a, b) => a + b.receita, 0);
    const das = meses.reduce((a, b) => a + b.dasTotal, 0);
    const cons = meses.reduce((a, b) => a + b.dasConsumptionPortion, 0);
    document.getElementById('rev-pgdas').textContent =
      `${meses.length} mês(es) • Receita: ${brl(rec)} • DAS: ${brl(das)} • Parcela consumo: ${brl(cons)}`;

    const ent = lerEntradasMapa();
    let totEnt = 0;
    let totCred = 0;
    ent.forEach((v) => {
      totEnt += v.eligibleEntries;
      totCred += v.creditIbs + v.creditCbs;
    });
    const ibs = parseOptionalNumber(document.getElementById('param-aliq-ibs'));
    const cbs = parseOptionalNumber(document.getElementById('param-aliq-cbs'));
    document.getElementById('rev-entradas').textContent =
      `Aquisições: ${brl(totEnt)} • Créditos destacados: ${brl(totCred)} • IBS: ${ibs != null ? ibs + '%' : 'não informado'} / CBS: ${cbs != null ? cbs + '%' : 'não informada'}`;
  }

  async function enviarPdfs(files, inputEl) {
    if (!files || !files.length) return;
    const lista = document.getElementById('lista-pdfs');
    lista.innerHTML = '<div class="file-item">Lendo PDFs do PGDAS-D localmente em memória (sem envio ao servidor)...</div>';

    const selecionados = [...files].slice(0, 12);
    try {
      if (!window.PgdasLocalParser || typeof window.PgdasLocalParser.extrairPgdasLocal !== 'function') {
        throw new Error('Módulo de leitura local de PDF indisponível. Preencha os valores manualmente na tabela abaixo.');
      }

      const itens = [];
      for (const file of selecionados) {
        const extraido = await window.PgdasLocalParser.extrairPgdasLocal(file);
        itens.push(extraido);
      }

      lista.innerHTML = '';
      const tbody = document.getElementById('tbody-pgdas');
      tbody.innerHTML = '';

      itens.forEach((it) => {
        const div = document.createElement('div');
        div.className = 'file-item';
        const info = document.createElement('span');
        const avisosTxt = it.avisos && it.avisos.length ? ` • ${it.avisos[0]}` : '';
        info.innerHTML = `<strong>${it.arquivo}</strong> • Competência: ${it.competencia || 'não identificada'} • Confiança: ${it.confianca}${avisosTxt}`;
        const badge = document.createElement('span');
        badge.className = `badge ${it.confianca === 'alta' ? 'badge-economia' : 'badge-inconclusivo'}`;
        badge.textContent = it.ok ? 'Extraído localmente' : 'Preencher/Revisar';
        div.appendChild(info);
        div.appendChild(badge);
        lista.appendChild(div);
        tbody.appendChild(criarLinhaPgdas(it));
      });

      const aviso = document.createElement('div');
      aviso.className = 'callout callout-info';
      aviso.style.marginTop = '8px';
      aviso.innerHTML = '<div><strong>Leitura local concluída (LGPD):</strong> Os arquivos PDF foram lidos exclusivamente na memória do seu navegador e descartados em seguida. Confira e ajuste, se necessário, todos os campos na tabela abaixo antes de avançar para a Etapa 3.</div>';
      lista.appendChild(aviso);
    } catch (e) {
      lista.innerHTML = `<div class="callout callout-warning"><div><strong>Atenção:</strong> ${e.message}</div></div>`;
    } finally {
      // LGPD: descarta referências de File do input e da lista local imediatamente
      selecionados.length = 0;
      if (inputEl) inputEl.value = '';
    }
  }

  function formatarCompBr(comp) {
    if (!comp || comp === 'sem-data') return 'Sem data';
    const m = String(comp).match(/^(\d{4})-(\d{2})$/);
    return m ? `${m[2]}/${m[1]}` : comp;
  }

  async function enviarXmls(files, inputEl) {
    if (!files || !files.length) return;
    const lista = document.getElementById('lista-xmls');
    lista.innerHTML = '<div class="file-item">Lendo e descompactando arquivos XML/ZIP localmente em memória (sem envio ao servidor)...</div>';

    const selecionados = [...files];
    try {
      if (!window.XmlLocalParser || typeof window.XmlLocalParser.processarArquivosLocais !== 'function') {
        throw new Error('Módulo local de leitura XML/ZIP (XmlLocalParser) não carregado.');
      }

      const data = await window.XmlLocalParser.processarArquivosLocais(selecionados);

      // Aloca na tabela de entradas preservando a janela de competências da Etapa 2
      const tbody = document.getElementById('tbody-entradas');
      const existentes = lerEntradasMapa();
      const compsJanela = [...existentes.keys()];
      const foraDaJanela = [];

      if (data.meses && data.meses.length) {
        if (compsJanela.length > 0) {
          const consolidado = new Map();
          compsJanela.forEach((c) => {
            consolidado.set(c, { competencia: c, eligibleEntries: 0, creditIbs: 0, creditCbs: 0 });
          });
          const primeiroMes = compsJanela[0];

          data.meses.forEach((m) => {
            if (consolidado.has(m.competencia)) {
              const alvo = consolidado.get(m.competencia);
              alvo.eligibleEntries = Math.round((alvo.eligibleEntries + m.eligibleEntries) * 100) / 100;
              alvo.creditIbs = Math.round((alvo.creditIbs + m.creditIbs) * 100) / 100;
              alvo.creditCbs = Math.round((alvo.creditCbs + m.creditCbs) * 100) / 100;
            } else {
              foraDaJanela.push(formatarCompBr(m.competencia));
              const alvo = consolidado.get(primeiroMes);
              alvo.eligibleEntries = Math.round((alvo.eligibleEntries + m.eligibleEntries) * 100) / 100;
              alvo.creditIbs = Math.round((alvo.creditIbs + m.creditIbs) * 100) / 100;
              alvo.creditCbs = Math.round((alvo.creditCbs + m.creditCbs) * 100) / 100;
            }
          });

          tbody.innerHTML = '';
          consolidado.forEach((row) => tbody.appendChild(criarLinhaEntrada(row)));
        } else {
          tbody.innerHTML = '';
          data.meses.forEach((m) => tbody.appendChild(criarLinhaEntrada(m)));
        }
      }

      const compsTexto = (data.meses || []).length
        ? data.meses.map((m) => formatarCompBr(m.competencia)).join(', ')
        : 'nenhuma identificada';

      lista.innerHTML = '';

      const resumo = document.createElement('div');
      resumo.className = 'file-item';
      resumo.innerHTML = `
        <span>
          <strong>${data.lidos}</strong> XML(s) válido(s) lido(s) •
          <strong>${data.duplicados}</strong> duplicidade(s) •
          <strong>${data.ignorados}</strong> ignorado(s)<br>
          <span class="hint">Competências: ${compsTexto} • Total consolidado: <strong>${brl(data.totais.eligibleEntries)}</strong> (IBS: ${brl(data.totais.creditIbs)} | CBS: ${brl(data.totais.creditCbs)})</span>
        </span>
        <span class="badge ${data.lidos > 0 ? 'badge-economia' : 'badge-inconclusivo'}">${data.lidos > 0 ? 'Consolidado localmente' : 'Nenhum XML válido'}</span>
      `;
      lista.appendChild(resumo);

      if (data.lidos > 0) {
        const avisoLgpd = document.createElement('div');
        avisoLgpd.className = 'callout callout-info';
        avisoLgpd.style.marginTop = '8px';
        avisoLgpd.innerHTML = '<div><strong>Leitura local concluída (LGPD):</strong> Os arquivos XML/ZIP foram processados exclusivamente na memória do navegador e descartados em seguida. Revise os valores consolidados na tabela abaixo antes de avançar.</div>';
        lista.appendChild(avisoLgpd);
      }

      if (foraDaJanela.length > 0) {
        const avisoJanela = document.createElement('div');
        avisoJanela.className = 'callout callout-warning';
        avisoJanela.style.marginTop = '8px';
        avisoJanela.innerHTML = `<div><strong>Competências fora do período do PGDAS-D:</strong> Notas de ${foraDaJanela.join(', ')} não correspondem aos meses informados na Etapa 2 e foram somadas na primeira competência (${formatarCompBr(compsJanela[0])}). Ajuste manualmente se necessário.</div>`;
        lista.appendChild(avisoJanela);
      }

      if (data.erros && data.erros.length > 0) {
        const avisoErros = document.createElement('div');
        avisoErros.className = 'callout callout-warning';
        avisoErros.style.marginTop = '8px';
        const detalhes = data.erros.slice(0, 5).map((msg) => `<li>${msg}</li>`).join('');
        const extra = data.erros.length > 5 ? `<li>... e mais ${data.erros.length - 5} ocorrência(s) (veja o console do navegador).</li>` : '';
        avisoErros.innerHTML = `<div><strong>Avisos na leitura de arquivos:</strong><ul style="margin:6px 0 0;padding-left:18px;">${detalhes}${extra}</ul></div>`;
        lista.appendChild(avisoErros);
      }
    } catch (e) {
      console.error('[Simulador Etapa 3 — XML/ZIP]', e);
      lista.innerHTML = `<div class="callout callout-warning"><div><strong>Erro na leitura local de XML/ZIP:</strong> ${e && e.message ? e.message : String(e)}</div></div>`;
    } finally {
      // LGPD: limpa referências de arquivos da memória imediatamente após atualizar a tabela
      selecionados.length = 0;
      if (inputEl) inputEl.value = '';
    }
  }

  function salvarEstatisticaLocalFallback(payload, relatorio) {
    if (!payload.consentimentoEstatistica || !relatorio || relatorio.situacao !== 'calculado' || relatorio.status === 'inconclusive') {
      return;
    }
    try {
      const chave = 'simulador_estatisticas_local';
      const lista = JSON.parse(localStorage.getItem(chave) || '[]');
      lista.push({
        segmento: payload.empresa && payload.empresa.segmento,
        diffPct: relatorio.results ? relatorio.results.diffPct : null,
        classificacao: relatorio.classificacao,
        anoSimulado: payload.anoSimulado,
        mesRegistro: new Date().toISOString().slice(0, 7),
        criadoEm: new Date().toISOString(),
      });
      localStorage.setItem(chave, JSON.stringify(lista.slice(-100)));
    } catch (_) {
      // Ignora erro de quota ou modo privado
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
      entradas: mapaEntradas.get(m.competencia) || { eligibleEntries: 0, creditIbs: 0, creditCbs: 0, ibsCbsDestacado: 0 },
    }));

    const segmento = document.getElementById('segmento').value;
    const b2bSalesPct = parseOptionalNumber(document.getElementById('percentual-b2b'));
    const anoSimulado = Number(document.getElementById('ano-simulado').value || 2033);

    const payload = {
      anoSimulado,
      empresa: {
        nome: document.getElementById('nome-empresa').value.trim(),
        email: document.getElementById('email').value.trim(),
        segmento,
        cnae: document.getElementById('cnae').value.trim(),
        uf: document.getElementById('uf').value,
        municipio: document.getElementById('municipio').value.trim(),
        faturamentoMedio: Number(document.getElementById('faturamento-medio').value || 0),
        b2bSalesPct,
      },
      enquadramento: {
        reducaoServicos: document.getElementById('reducao-aliquota').value,
        reducaoMercadorias: document.getElementById('reducao-aliquota').value,
        percentualServicos: segmento === 'misto' ? 50 : undefined,
        percentualB2B: b2bSalesPct,
      },
      officialParams: {
        aliqIbsPct: parseOptionalNumber(document.getElementById('param-aliq-ibs')),
        aliqCbsPct: parseOptionalNumber(document.getElementById('param-aliq-cbs')),
        creditRatePct: parseOptionalNumber(document.getElementById('param-credit-rate')),
        anoSimulado,
        referenciaNormativa: document.getElementById('param-ref-normativa')?.value.trim() || `Referência ${anoSimulado} — LC 214/2025`,
      },
      meses,
      consentimentoEstatistica: consentEst,
      consentimentoComercial: document.getElementById('consent-comercial').checked,
    };

    const btn = document.getElementById('btn-executar-simulacao');
    btn.disabled = true;
    btn.textContent = 'Processando simulação...';

    // 1. Executa o TaxEngine localmente primeiro para gerar o relatório individual imediatamente
    const relatorioLocal = window.TaxEngine && typeof window.TaxEngine.simulate === 'function'
      ? window.TaxEngine.simulate(payload, { versao: (paramsReferencia && paramsReferencia.versao) || 'local' })
      : null;

    const pacoteLocal = {
      nomeEmpresa: payload.empresa.nome || null,
      relatorio: relatorioLocal,
      servidorOffline: false,
      geradoEm: new Date().toISOString(),
    };
    try {
      sessionStorage.setItem('simulador_resultado_local', JSON.stringify(pacoteLocal));
    } catch (_) { /* noop */ }

    // 2. Tenta sincronizar com o servidor Node.js (estatísticas anonimizadas + opt-in + PDF/e-mail)
    const apiBase = window.API_BASE_URL || '';
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 5000) : null;

    try {
      const res = await fetch(`${apiBase}/api/simulations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined,
      });
      if (timeoutId) clearTimeout(timeoutId);
      const data = await lerJsonSeguro(res, 'Servidor indisponível.');
      if (data.id && data.token) {
        window.location.href = `resultado.html?id=${encodeURIComponent(data.id)}&token=${encodeURIComponent(data.token)}`;
        return;
      }
      // Servidor respondeu sem persistência (ex.: banco temporariamente fora)
      pacoteLocal.relatorio = data.relatorio || relatorioLocal;
      pacoteLocal.servidorOffline = true;
      sessionStorage.setItem('simulador_resultado_local', JSON.stringify(pacoteLocal));
      salvarEstatisticaLocalFallback(payload, pacoteLocal.relatorio);
      window.location.href = 'resultado.html?modo=local';
    } catch (e) {
      if (timeoutId) clearTimeout(timeoutId);
      console.warn('[Simulador Etapa 4] Servidor offline ou inacessível — usando fallback local:', e && e.message ? e.message : e);
      if (relatorioLocal) {
        pacoteLocal.servidorOffline = true;
        try {
          sessionStorage.setItem('simulador_resultado_local', JSON.stringify(pacoteLocal));
        } catch (_) { /* noop */ }
        salvarEstatisticaLocalFallback(payload, relatorioLocal);
        window.location.href = 'resultado.html?modo=local';
        return;
      }
      alert('Não foi possível calcular a simulação. Verifique os dados informados.');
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

    carregarParametrosReferencia();

    ['param-aliq-ibs', 'param-aliq-cbs', 'param-credit-rate', 'param-ref-normativa'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', () => {
        paramsEditadosManualmente = true;
        const badge = document.getElementById('badge-params-origem');
        if (badge) {
          badge.textContent = 'Personalizado pelo usuário';
          badge.className = 'badge badge-inconclusivo';
        }
      });
    });

    document.getElementById('ano-simulado')?.addEventListener('change', () => aplicarReferenciaAno(false));
    document.getElementById('reducao-aliquota')?.addEventListener('change', () => aplicarReferenciaAno(false));
    document.getElementById('btn-restaurar-params')?.addEventListener('click', () => aplicarReferenciaAno(true));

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

    document.getElementById('input-pgdas-pdf')?.addEventListener('change', (e) => enviarPdfs(e.target.files, e.target));
    document.getElementById('input-xml-files')?.addEventListener('change', (e) => enviarXmls(e.target.files, e.target));
    document.getElementById('form-simulacao')?.addEventListener('submit', executarSimulacao);
  });
})();
