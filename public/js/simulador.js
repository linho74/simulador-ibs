'use strict';
(function () {
  let stepAtual = 1;
  let paramsReferencia = null;
  let paramsEditadosManualmente = false;
  let ultimoCnpjConsultado = '';
  let codigoEnviadoParaEmail = '';
  let servidorVerificacaoOffline = false;
  let timerReenvio = null;
  const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function mascararCnpj(valor) {
    const d = String(valor || '').replace(/\D/g, '').slice(0, 14);
    return d
      .replace(/^(\d{2})(\d)/, '$1.$2')
      .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d)/, '.$1/$2')
      .replace(/(\d{4})(\d)/, '$1-$2');
  }

  function validarCnpj(raw) {
    const cnpj = String(raw || '').replace(/\D/g, '');
    if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
    const calc = (base, pesos) => {
      let s = 0;
      for (let i = 0; i < pesos.length; i++) s += Number(base[i]) * pesos[i];
      const r = s % 11;
      return r < 2 ? 0 : 11 - r;
    };
    const d1 = calc(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    if (d1 !== Number(cnpj[12])) return false;
    const d2 = calc(cnpj.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return d2 === Number(cnpj[13]);
  }

  function sugerirSegmentoLocal(cnaeCod, secList = []) {
    const classif = (cod) => {
      const d = Number(String(cod || '').replace(/\D/g, '').slice(0, 2));
      if (!Number.isFinite(d)) return null;
      if (d >= 45 && d <= 47) return 'varejo';
      if (d >= 49) return 'servicos';
      return null;
    };
    const p = classif(cnaeCod);
    const secs = new Set((secList || []).map((c) => classif(typeof c === 'object' ? c.codigo : c)).filter(Boolean));
    if ((p === 'varejo' && secs.has('servicos')) || (p === 'servicos' && secs.has('varejo'))) return 'misto';
    return p || (secs.has('varejo') ? 'varejo' : secs.has('servicos') ? 'servicos' : 'misto');
  }

  function formatarCnaeLocal(codigo) {
    const d = String(codigo || '').replace(/\D/g, '');
    if (d.length === 7) return `${d.slice(0, 4)}-${d[4]}/${d.slice(5)}`;
    return String(codigo || '').trim();
  }

  function definirStatusCnpj(texto, tipo = 'neutral') {
    const statusEl = document.getElementById('cnpj-status');
    if (!statusEl) return;
    statusEl.textContent = texto;
    statusEl.style.color = tipo === 'error'
      ? 'var(--red-700)'
      : tipo === 'success'
        ? 'var(--green-700)'
        : 'var(--gray-500)';
  }

  function fetchComTimeout(url, ms = 6000) {
    const opts = { headers: { Accept: 'application/json' } };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      opts.signal = AbortSignal.timeout(ms);
    }
    return fetch(url, opts);
  }

  async function buscarDadosCnpj(forcar = false) {
    const input = document.getElementById('cnpj');
    const btn = document.getElementById('btn-buscar-cnpj');
    if (!input) return;

    const cleanCnpj = input.value.replace(/\D/g, '');
    if (!cleanCnpj) {
      definirStatusCnpj('Informe um CNPJ com 14 dígitos para consultar.', 'error');
      return;
    }
    if (cleanCnpj.length !== 14 || !validarCnpj(cleanCnpj)) {
      definirStatusCnpj('CNPJ inválido — verifique os dígitos informados.', 'error');
      return;
    }
    if (!forcar && cleanCnpj === ultimoCnpjConsultado) return;
    ultimoCnpjConsultado = cleanCnpj;

    if (btn) { btn.disabled = true; btn.textContent = 'Buscando CNPJ...'; }
    definirStatusCnpj('Buscando CNPJ...', 'neutral');

    const apiBase = window.API_BASE_URL || '';
    let dados = null;
    let ultimoStatus = null;

    try {
      // 1. Tenta rota local do backend (/api/cnpj/:cleanCnpj)
      try {
        const res = await fetchComTimeout(`${apiBase}/api/cnpj/${cleanCnpj}`, 6000);
        const isJson = (res.headers.get('content-type') || '').toLowerCase().includes('application/json');
        if (res.ok && isJson) {
          const j = await res.json();
          if (j && (j.razaoSocial || j.nomeFantasia || j.cnaeCodigo)) {
            dados = j;
          }
        }
      } catch (_) {
        // Backend offline ou inacessível — segue para fallback BrasilAPI
      }

      // 2. Fallback direto no navegador para BrasilAPI pública
      if (!dados) {
        try {
          const resBr = await fetchComTimeout(`https://brasilapi.com.br/api/cnpj/v1/${cleanCnpj}`, 6000);
          ultimoStatus = resBr.status;
          if (resBr.ok) {
            const br = await resBr.json();
            const cnaeCod = formatarCnaeLocal(br.cnae_fiscal);
            dados = {
              razaoSocial: String(br.razao_social || '').trim(),
              nomeFantasia: String(br.nome_fantasia || '').trim(),
              cnaeCodigo: cnaeCod,
              cnaeFormatado: br.cnae_fiscal_descricao ? `${cnaeCod} — ${br.cnae_fiscal_descricao}` : cnaeCod,
              uf: String(br.uf || '').trim().toUpperCase(),
              municipio: String(br.municipio || '').trim(),
              segmentoSugerido: sugerirSegmentoLocal(cnaeCod, br.cnaes_secundarios),
              fonte: 'BrasilAPI',
            };
          }
        } catch (_) {
          // Segue para segundo fallback (publica.cnpj.ws)
        }
      }

      // 3. Segundo fallback: publica.cnpj.ws (quando BrasilAPI retornar 404, 429 ou falhar)
      if (!dados) {
        try {
          const resWs = await fetchComTimeout(`https://publica.cnpj.ws/cnpj/${cleanCnpj}`, 6000);
          if (resWs.ok) {
            const ws = await resWs.json();
            const est = (ws && ws.estabelecimento) || {};
            const atv = est.atividade_principal || {};
            const cnaeCod = formatarCnaeLocal(atv.id || atv.subclasse || atv.codigo);
            const secs = Array.isArray(est.atividades_secundarias)
              ? est.atividades_secundarias.map((a) => ({ codigo: a.id || a.subclasse || a.codigo }))
              : [];
            dados = {
              razaoSocial: String(ws.razao_social || '').trim(),
              nomeFantasia: String(est.nome_fantasia || '').trim(),
              cnaeCodigo: cnaeCod,
              cnaeFormatado: atv.descricao ? `${cnaeCod} — ${atv.descricao}` : cnaeCod,
              uf: String((est.estado && est.estado.sigla) || '').trim().toUpperCase(),
              municipio: String((est.cidade && est.cidade.nome) || '').trim(),
              segmentoSugerido: sugerirSegmentoLocal(cnaeCod, secs),
              fonte: 'CNPJ.ws',
            };
          } else {
            ultimoStatus = resWs.status;
          }
        } catch (_) {
          // Todas as fontes falharam
        }
      }

      if (dados && (dados.razaoSocial || dados.nomeFantasia || dados.cnaeCodigo)) {
        const nomeEl = document.getElementById('nome-empresa');
        const cnaeEl = document.getElementById('cnae');
        const ufEl = document.getElementById('uf');
        const munEl = document.getElementById('municipio');
        const segEl = document.getElementById('segmento');

        if (nomeEl && (dados.nomeFantasia || dados.razaoSocial)) nomeEl.value = dados.nomeFantasia || dados.razaoSocial;
        if (cnaeEl && (dados.cnaeFormatado || dados.cnaeCodigo)) cnaeEl.value = dados.cnaeFormatado || dados.cnaeCodigo;
        if (ufEl && dados.uf) ufEl.value = dados.uf;
        if (munEl && dados.municipio) munEl.value = dados.municipio;
        if (segEl && dados.segmentoSugerido) segEl.value = dados.segmentoSugerido;

        definirStatusCnpj(
          `Dados carregados com sucesso via ${dados.fonte || 'base pública'}. Todos os campos permanecem editáveis (CNPJ não é gravado).`,
          'success'
        );
        atualizarResumoParcial();
      } else if (ultimoStatus === 404) {
        definirStatusCnpj('CNPJ não encontrado na base pública da Receita Federal. Confira os dígitos ou preencha manualmente.', 'error');
      } else if (ultimoStatus === 429) {
        definirStatusCnpj('Limite temporário de consultas atingido (HTTP 429). Tente novamente em instantes ou preencha manualmente.', 'error');
      } else {
        definirStatusCnpj('Não foi possível consultar o CNPJ nas bases públicas no momento. Preencha os campos manualmente.', 'error');
      }
    } catch (e) {
      definirStatusCnpj(`${e && e.message ? e.message : 'Falha ao consultar CNPJ.'} Preencha os campos manualmente.`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Buscar dados'; }
    }
  }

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

  function normalizarCompetenciaIso(valor) {
    if (!valor) return '';
    const s = String(valor).trim();
    const iso = s.match(/^(20\d{2})-(\d{1,2})$/);
    if (iso) {
      const m = Number(iso[2]);
      if (m >= 1 && m <= 12) return `${iso[1]}-${String(m).padStart(2, '0')}`;
    }
    const br = s.match(/^(\d{1,2})\/(20\d{2})$/);
    if (br) {
      const m = Number(br[1]);
      if (m >= 1 && m <= 12) return `${br[2]}-${String(m).padStart(2, '0')}`;
    }
    return '';
  }

  function preencherLinhaPgdas(tr, dados = {}) {
    const compIso = normalizarCompetenciaIso(dados.competencia);
    const inputComp = tr.querySelector('[data-f="competencia"]');
    const inputRec = tr.querySelector('[data-f="receita"]');
    const inputDas = tr.querySelector('[data-f="dasTotal"]');
    const inputCons = tr.querySelector('[data-f="dasConsumptionPortion"]');

    if (inputComp) {
      inputComp.value = compIso;
      if (dados.destacarCompetencia && !compIso) {
        inputComp.classList.add('input-needs-review');
        inputComp.title = 'Competência não identificada automaticamente — selecione o mês manualmente.';
      } else {
        inputComp.classList.remove('input-needs-review');
        inputComp.title = '';
      }
    }
    if (inputRec && dados.receita != null && dados.receita !== '') inputRec.value = dados.receita;
    const dasTotal = dados.dasTotal ?? dados.totalDas;
    if (inputDas && dasTotal != null && dasTotal !== '') inputDas.value = dasTotal;
    if (inputCons && dados.dasConsumptionPortion != null && dados.dasConsumptionPortion !== '') {
      inputCons.value = dados.dasConsumptionPortion;
    }
  }

  function criarLinhaPgdas(dados = {}) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="month" class="table-input" data-f="competencia" style="width:148px;text-align:left;" aria-label="Competência" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="receita" placeholder="0,00" aria-label="Receita Bruta" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="dasTotal" placeholder="0,00" aria-label="DAS Total Pago" /></td>
      <td class="num-col"><input type="number" step="0.01" min="0" class="table-input" data-f="dasConsumptionPortion" placeholder="0,00" aria-label="Parcela PIS/Cofins/ICMS/ISS no DAS" /></td>
      <td><button type="button" class="btn btn-danger-ghost btn-rm-mes">Remover</button></td>
    `;
    preencherLinhaPgdas(tr, dados);
    const inputComp = tr.querySelector('[data-f="competencia"]');
    inputComp.addEventListener('change', () => {
      if (inputComp.value) {
        inputComp.classList.remove('input-needs-review');
        inputComp.title = '';
      }
    });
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

  function sincronizarCreditoCombinado() {
    const elIbs = document.getElementById('param-aliq-ibs');
    const elCbs = document.getElementById('param-aliq-cbs');
    const elCred = document.getElementById('param-credit-rate');
    if (!elCred) return;
    const ibs = parseOptionalNumber(elIbs);
    const cbs = parseOptionalNumber(elCbs);
    if (ibs != null && cbs != null) {
      elCred.value = (ibs + cbs).toFixed(2);
    } else {
      elCred.value = '';
    }
  }

  function aplicarReferenciaAno(forcar = false) {
    if (!paramsReferencia || (paramsEditadosManualmente && !forcar)) return;
    const ano = String(document.getElementById('ano-simulado')?.value || '2027');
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

    const elIbs = document.getElementById('param-aliq-ibs');
    const elCbs = document.getElementById('param-aliq-cbs');
    const elRef = document.getElementById('param-ref-normativa');
    const badge = document.getElementById('badge-params-origem');

    if (elIbs) elIbs.value = aliqIbsEfetivaPct.toFixed(2);
    if (elCbs) elCbs.value = aliqCbsEfetivaPct.toFixed(2);
    sincronizarCreditoCombinado();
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

  let taxRatesEnv = {
    aliqIbs: 0.1,
    aliqCbs: 10.4,
    defaultCreditRate: 10.5,
    taxRef: 'Transição Reforma Tributária (CBS 10,4% + IBS 0,1%)',
  };

  async function carregarParametrosReferencia() {
    const apiBase = window.API_BASE_URL || '';

    // 1. Carrega alíquotas padrão centralizadas no .env via GET /api/config/tax-rates
    try {
      const resRates = await fetch(`${apiBase}/api/config/tax-rates`);
      if (resRates.ok && (resRates.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
        const rates = await resRates.json();
        if (rates && Number.isFinite(Number(rates.aliqIbs)) && Number.isFinite(Number(rates.aliqCbs))) {
          taxRatesEnv = {
            aliqIbs: Number(rates.aliqIbs),
            aliqCbs: Number(rates.aliqCbs),
            defaultCreditRate: Number((Number(rates.aliqIbs) + Number(rates.aliqCbs)).toFixed(4)),
            taxRef: rates.taxRef || taxRatesEnv.taxRef,
          };
        }
      }
    } catch (_) {
      // Servidor offline — mantém fallback 0.1 / 10.4 / 10.5
    }

    // 2. Carrega tabela de transição/reduções
    try {
      const res = await fetch(`${apiBase}/api/parametros`);
      if (res.ok && (res.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
        paramsReferencia = await res.json();
        aplicarTaxRatesEnv(true);
        atualizarResumoParcial();
        return;
      }
    } catch (_) {
      // Servidor offline — usa referência local de transição LC 214/2025 para apoio de preenchimento
    }
    paramsReferencia = {
      versao: '2027.1-transicao',
      aliquotas: { cbs: { valor: taxRatesEnv.aliqCbs / 100 }, ibs: { valor: 0.177 } },
      reducoes: [
        { id: 'geral', reducao: 0 },
        { id: 'red30', reducao: 0.3 },
        { id: 'red60', reducao: 0.6 },
        { id: 'zero', reducao: 1 },
      ],
      transicaoAnos: {
        2027: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: taxRatesEnv.aliqIbs / 100, ibs_fator: null },
        2028: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: taxRatesEnv.aliqIbs / 100, ibs_fator: null },
        2029: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.1 },
        2030: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.2 },
        2031: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.3 },
        2032: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 0.4 },
        2033: { cbs_fator: 1, cbs_reducao_pp: 0, ibs_aliquota_fixa: null, ibs_fator: 1 },
      },
    };
    aplicarTaxRatesEnv(true);
    atualizarResumoParcial();
  }

  function aplicarTaxRatesEnv(forcar = false) {
    if (paramsEditadosManualmente && !forcar) return;
    const elIbs = document.getElementById('param-aliq-ibs');
    const elCbs = document.getElementById('param-aliq-cbs');
    const elRef = document.getElementById('param-ref-normativa');
    const badge = document.getElementById('badge-params-origem');
    if (elIbs) elIbs.value = taxRatesEnv.aliqIbs.toFixed(2);
    if (elCbs) elCbs.value = taxRatesEnv.aliqCbs.toFixed(2);
    sincronizarCreditoCombinado();
    if (elRef) elRef.value = taxRatesEnv.taxRef;
    if (badge) {
      badge.textContent = 'Configuração padrão (.env)';
      badge.className = 'badge badge-blue';
    }
    if (forcar) paramsEditadosManualmente = false;
  }

  function atualizarResumoParcial() {
    const seg = document.getElementById('segmento')?.value || '';
    const segLabels = { servicos: 'Serviços', varejo: 'Varejo', misto: 'Misto' };
    const b2b = parseOptionalNumber(document.getElementById('percentual-b2b'));
    const meses = lerLinhasPgdas();
    const rec = meses.reduce((a, b) => a + b.receita, 0);
    const das = meses.reduce((a, b) => a + b.dasTotal, 0);
    const cons = meses.reduce((a, b) => a + b.dasConsumptionPortion, 0);

    const entMapa = lerEntradasMapa();
    let totEnt = 0;
    entMapa.forEach((v) => { totEnt += v.eligibleEntries; });

    const ibs = parseOptionalNumber(document.getElementById('param-aliq-ibs'));
    const cbs = parseOptionalNumber(document.getElementById('param-aliq-cbs'));
    const credRate = ibs != null && cbs != null ? Number((ibs + cbs).toFixed(4)) : null;

    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set('side-segmento', segLabels[seg] || '—');
    set('side-b2b', b2b != null ? `${b2b}%` : '—');
    set('side-meses', String(meses.length));
    set('side-receita', brl(rec));
    set('side-das', brl(das));
    set('side-consumo', brl(cons));
    set('side-entradas', brl(totEnt));
    set('side-aliquotas', `${ibs != null ? ibs.toFixed(2) + '%' : '—'} / ${cbs != null ? cbs.toFixed(2) + '%' : '—'}`);
    set('side-credito-taxa', credRate != null ? `${credRate.toFixed(2)}%` : '—');

    const prevBox = document.getElementById('side-preview');
    const prevTxt = document.getElementById('side-preview-text');
    if (!prevBox || !prevTxt) return;

    if (window.TaxEngine && rec > 0 && das > 0 && ibs != null && cbs != null && seg) {
      const sim = window.TaxEngine.simulate({
        anoSimulado: Number(document.getElementById('ano-simulado')?.value || 2027),
        empresa: { segmento: seg, b2bSalesPct: b2b },
        officialParams: { aliqIbsPct: ibs, aliqCbsPct: cbs, creditRatePct: credRate },
        meses: meses.map((m) => ({
          ...m,
          entradas: entMapa.get(m.competencia) || { eligibleEntries: 0, creditIbs: 0, creditCbs: 0, ibsCbsDestacado: 0 },
        })),
      });
      if (sim && sim.results) {
        const cls = sim.classificacao || 'inconclusivo';
        prevBox.className = `summary-preview ${cls}`;
        const sinal = sim.results.diffPct >= 0 ? '+' : '';
        prevTxt.textContent = `Cenário B: ${brl(sim.results.simulatedTotal)} (${sinal}${sim.results.diffPct.toFixed(2)}% • ${brl(sim.results.monthlyImpact)}/mês).`;
        return;
      }
    }
    prevBox.className = 'summary-preview';
    prevTxt.textContent = 'Preencha segmento, receita, DAS e alíquotas para ver a prévia comparativa em tempo real.';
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

    const emailAtual = document.getElementById('email')?.value.trim() || '';
    const displayEmail = document.getElementById('verif-email-display');
    if (displayEmail) displayEmail.textContent = emailAtual || 'não informado (volte à Etapa 1)';
  }

  function definirStatusVerif(texto, tipo = 'neutral') {
    const el = document.getElementById('verif-status');
    if (!el) return;
    el.textContent = texto;
    el.style.color = tipo === 'error'
      ? 'var(--red-700)'
      : tipo === 'success'
        ? 'var(--green-700)'
        : 'var(--gray-600)';
  }

  function iniciarContagemReenvio(segundos = 60) {
    const btn = document.getElementById('btn-enviar-codigo');
    const cnt = document.getElementById('verif-countdown');
    if (timerReenvio) clearInterval(timerReenvio);
    let restante = segundos;
    if (btn) btn.disabled = true;
    if (cnt) cnt.textContent = `Reenvio disponível em ${restante}s`;
    timerReenvio = setInterval(() => {
      restante -= 1;
      if (restante <= 0) {
        clearInterval(timerReenvio);
        timerReenvio = null;
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Reenviar código';
        }
        if (cnt) cnt.textContent = '';
      } else if (cnt) {
        cnt.textContent = `Reenvio disponível em ${restante}s`;
      }
    }, 1000);
  }

  async function solicitarCodigoVerificacao() {
    const email = document.getElementById('email')?.value.trim() || '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      definirStatusVerif('Informe um e-mail válido na Etapa 1 antes de solicitar o código.', 'error');
      return;
    }

    const btn = document.getElementById('btn-enviar-codigo');
    if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
    definirStatusVerif('Enviando código de 6 dígitos...', 'neutral');
    servidorVerificacaoOffline = false;

    const apiBase = window.API_BASE_URL || '';
    try {
      const res = await fetch(`${apiBase}/api/auth/send-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) {
        throw new Error('OFFLINE_SERVER');
      }
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 429 && data.retryAfterSeconds) {
          iniciarContagemReenvio(data.retryAfterSeconds);
        } else if (btn) {
          btn.disabled = false;
          btn.textContent = 'Enviar código de verificação';
        }
        definirStatusVerif(data.erro || data.error || 'Não foi possível enviar o código.', 'error');
        return;
      }

      codigoEnviadoParaEmail = email.toLowerCase();
      const wrap = document.getElementById('verif-code-wrap');
      if (wrap) wrap.style.display = 'block';
      document.getElementById('input-codigo-verificacao')?.focus();
      definirStatusVerif(data.mensagem || 'Código enviado! Verifique sua caixa de entrada.', 'success');
      iniciarContagemReenvio(data.retryAfterSeconds || 60);
    } catch (e) {
      servidorVerificacaoOffline = true;
      if (btn) { btn.disabled = false; btn.textContent = 'Tentar enviar novamente'; }
      definirStatusVerif(
        'Servidor de verificação offline no momento. Você ainda pode clicar em "Validar e executar simulação" para gerar seu relatório individual localmente.',
        'error'
      );
    }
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

      // Remove a linha inicial vazia caso o usuário ainda não tenha preenchido valores manuais
      const linhasAtuais = [...tbody.querySelectorAll('tr')];
      if (linhasAtuais.length === 1) {
        const tr0 = linhasAtuais[0];
        const temValores = ['receita', 'dasTotal', 'dasConsumptionPortion']
          .some((k) => Number(tr0.querySelector(`[data-f="${k}"]`)?.value || 0) > 0);
        if (!temValores) tr0.remove();
      }

      itens.forEach((it) => {
        const compIso = normalizarCompetenciaIso(it.competencia);
        const div = document.createElement('div');
        div.className = 'file-item';
        const info = document.createElement('span');
        const avisosTxt = it.avisos && it.avisos.length ? ` • ${escapeHtml(it.avisos[0])}` : '';
        info.innerHTML = `<strong>${escapeHtml(it.arquivo)}</strong> • Competência: ${compIso ? formatarCompBr(compIso) : 'não identificada'} • Confiança: ${escapeHtml(it.confianca)}${avisosTxt}`;
        const badge = document.createElement('span');
        badge.className = `badge ${it.confianca === 'alta' && compIso ? 'badge-economia' : 'badge-inconclusivo'}`;
        badge.textContent = it.ok && compIso ? 'Extraído localmente' : 'Preencher/Revisar';
        div.appendChild(info);
        div.appendChild(badge);
        lista.appendChild(div);

        // Se já existir linha com a mesma competência, atualiza sem duplicar
        const linhaExistente = compIso
          ? [...tbody.querySelectorAll('tr')].find((tr) => tr.querySelector('[data-f="competencia"]')?.value === compIso)
          : null;

        if (linhaExistente) {
          preencherLinhaPgdas(linhaExistente, { ...it, competencia: compIso });
        } else {
          tbody.appendChild(criarLinhaPgdas({
            ...it,
            competencia: compIso,
            destacarCompetencia: !compIso,
          }));
        }
      });

      const aviso = document.createElement('div');
      aviso.className = 'callout callout-info';
      aviso.style.marginTop = '8px';
      aviso.innerHTML = '<div><strong>Leitura local concluída (LGPD):</strong> Os arquivos PDF foram lidos exclusivamente na memória do seu navegador e descartados em seguida. Confira e ajuste, se necessário, todos os campos na tabela abaixo antes de avançar para a Etapa 3.</div>';
      lista.appendChild(aviso);
      atualizarResumoParcial();
    } catch (e) {
      lista.innerHTML = `<div class="callout callout-warning"><div><strong>Atenção:</strong> ${escapeHtml(e.message)}</div></div>`;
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
              foraDaJanela.push(`${formatarCompBr(m.competencia)} (${m.quantidadeNotas} nota(s), ${brl(m.eligibleEntries)})`);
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
        avisoJanela.innerHTML = `<div><strong>Competências divergentes / fora dos PGDAS-D informados:</strong> ${escapeHtml(foraDaJanela.join('; '))}. Esses documentos não foram somados às competências da Etapa 2 para manter o cruzamento exato por Período de Apuração (AAAA-MM).</div>`;
        lista.appendChild(avisoJanela);
      }

      if (data.notasSimples > 0) {
        const avisoSimples = document.createElement('div');
        avisoSimples.className = 'callout callout-warning';
        avisoSimples.style.marginTop = '8px';
        avisoSimples.innerHTML = `<div><strong>Fornecedores do Simples Nacional detectados (${data.notasSimples} nota(s) com CRT 1/4):</strong> Pela LC 214/2025 (art. 41, §1º), aquisições de optantes pelo Simples Tradicional geram crédito limitado ao IBS/CBS efetivamente recolhido no DAS. Revise o valor elegível na tabela se desejar adotar postura conservadora.</div>`;
        lista.appendChild(avisoSimples);
      }

      if (data.notasUsoPessoal > 0) {
        const avisoArt57 = document.createElement('div');
        avisoArt57.className = 'callout callout-warning';
        avisoArt57.style.marginTop = '8px';
        avisoArt57.innerHTML = `<div><strong>Possíveis itens de uso e consumo pessoal (${data.notasUsoPessoal} nota(s) — art. 57 da LC 214/2025):</strong> Foram detectados NCMs tipicamente vedados ao creditamento (bebidas alcoólicas, tabaco, joias ou armas/munições). Exclua esses valores da coluna "Aquisições Elegíveis" se não forem insumos diretos da atividade.</div>`;
        lista.appendChild(avisoArt57);
      }

      if (data.erros && data.erros.length > 0) {
        const avisoErros = document.createElement('div');
        avisoErros.className = 'callout callout-warning';
        avisoErros.style.marginTop = '8px';
        const detalhes = data.erros.slice(0, 5).map((msg) => `<li>${escapeHtml(msg)}</li>`).join('');
        const extra = data.erros.length > 5 ? `<li>... e mais ${data.erros.length - 5} ocorrência(s) (veja o console do navegador).</li>` : '';
        avisoErros.innerHTML = `<div><strong>Avisos na leitura de arquivos:</strong><ul style="margin:6px 0 0;padding-left:18px;">${detalhes}${extra}</ul></div>`;
        lista.appendChild(avisoErros);
      }
      atualizarResumoParcial();
    } catch (e) {
      console.error('[Simulador Etapa 3 — XML/ZIP]', e);
      lista.innerHTML = `<div class="callout callout-warning"><div><strong>Erro na leitura local de XML/ZIP:</strong> ${escapeHtml(e && e.message ? e.message : String(e))}</div></div>`;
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
    const apiBase = window.API_BASE_URL || '';
    const emailInformado = payload.empresa.email;
    const codigoDigitado = String(document.getElementById('input-codigo-verificacao')?.value || '').replace(/\D/g, '');
    let verificationToken = null;

    // 0. Validação anti-robô por código de 6 dígitos (quando servidor não está em modo offline)
    if (!servidorVerificacaoOffline) {
      if (codigoDigitado.length !== 6) {
        definirStatusVerif(
          codigoEnviadoParaEmail === emailInformado.toLowerCase()
            ? 'Digite o código de 6 dígitos recebido no seu e-mail antes de executar a simulação.'
            : 'Clique em "Enviar código de verificação" e informe o código de 6 dígitos recebido no seu e-mail.',
          'error'
        );
        document.getElementById('input-codigo-verificacao')?.focus();
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Validando código...';
      try {
        const resVer = await fetch(`${apiBase}/api/auth/verify-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: emailInformado, code: codigoDigitado }),
        });
        const ctVer = (resVer.headers.get('content-type') || '').toLowerCase();
        if (ctVer.includes('application/json')) {
          const dataVer = await resVer.json();
          if (!resVer.ok) {
            definirStatusVerif(dataVer.erro || dataVer.error || 'Código inválido ou expirado.', 'error');
            btn.disabled = false;
            btn.textContent = 'Validar e executar simulação';
            return;
          }
          verificationToken = dataVer.verificationToken || null;
          definirStatusVerif('E-mail verificado com sucesso! Processando simulação...', 'success');
        }
      } catch (_) {
        // Servidor ficou offline — prossegue no fallback local abaixo sem travar o relatório individual
        servidorVerificacaoOffline = true;
      }
    }

    if (verificationToken) {
      payload.verificationToken = verificationToken;
    }

    btn.disabled = true;
    btn.textContent = 'Processando simulação...';

    // 1. Executa o TaxEngine localmente primeiro para gerar o relatório individual imediatamente
    const relatorioLocal = window.TaxEngine && typeof window.TaxEngine.simulate === 'function'
      ? window.TaxEngine.simulate(payload, { versao: (paramsReferencia && paramsReferencia.versao) || 'local' })
      : null;

    const pacoteLocal = {
      nomeEmpresa: payload.empresa.nome || null,
      email: payload.empresa.email || null,
      relatorio: relatorioLocal,
      servidorOffline: false,
      geradoEm: new Date().toISOString(),
    };
    try {
      sessionStorage.setItem('simulador_resultado_local', JSON.stringify(pacoteLocal));
    } catch (_) { /* noop */ }

    // 2. Tenta sincronizar com o servidor Node.js (estatísticas anonimizadas + opt-in + PDF/e-mail)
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

    ['param-aliq-ibs', 'param-aliq-cbs', 'param-ref-normativa'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', () => {
        paramsEditadosManualmente = true;
        if (id === 'param-aliq-ibs' || id === 'param-aliq-cbs') {
          sincronizarCreditoCombinado();
        }
        const badge = document.getElementById('badge-params-origem');
        if (badge) {
          badge.textContent = 'Personalizado pelo usuário';
          badge.className = 'badge badge-inconclusivo';
        }
        atualizarResumoParcial();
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

    // Suporte visual e funcional a arrastar e soltar (drag & drop) nas dropzones das Etapas 2 e 3
    function configurarDropzone(selector, onDropFiles, inputId) {
      const dz = document.querySelector(selector);
      if (!dz) return;
      ['dragenter', 'dragover'].forEach((evName) => {
        dz.addEventListener(evName, (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          dz.classList.add('dragover');
        });
      });
      ['dragleave', 'drop'].forEach((evName) => {
        dz.addEventListener(evName, (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          dz.classList.remove('dragover');
        });
      });
      dz.addEventListener('drop', (ev) => {
        const files = ev.dataTransfer && ev.dataTransfer.files;
        if (files && files.length) {
          onDropFiles(files, document.getElementById(inputId));
        }
      });
    }

    configurarDropzone('#pgdas-upload-area .dropzone', enviarPdfs, 'input-pgdas-pdf');
    configurarDropzone('#xml-upload-area .dropzone', enviarXmls, 'input-xml-files');

    const inputCnpj = document.getElementById('cnpj');
    inputCnpj?.addEventListener('input', () => {
      inputCnpj.value = mascararCnpj(inputCnpj.value);
      const cleanCnpj = inputCnpj.value.replace(/\D/g, '');
      if (cleanCnpj.length === 14) {
        if (validarCnpj(cleanCnpj)) {
          buscarDadosCnpj(false);
        } else {
          ultimoCnpjConsultado = '';
          definirStatusCnpj('CNPJ inválido — verifique os dígitos informados.', 'error');
        }
      } else {
        ultimoCnpjConsultado = '';
        definirStatusCnpj('Consultado apenas para preencher os campos; não é salvo no banco (LGPD).', 'neutral');
      }
    });
    document.getElementById('btn-buscar-cnpj')?.addEventListener('click', () => buscarDadosCnpj(true));
    document.getElementById('btn-enviar-codigo')?.addEventListener('click', solicitarCodigoVerificacao);
    const inputCod = document.getElementById('input-codigo-verificacao');
    inputCod?.addEventListener('input', () => {
      inputCod.value = inputCod.value.replace(/\D/g, '').slice(0, 6);
    });

    document.getElementById('form-simulacao')?.addEventListener('input', atualizarResumoParcial);
    document.getElementById('form-simulacao')?.addEventListener('change', atualizarResumoParcial);
    document.getElementById('form-simulacao')?.addEventListener('submit', executarSimulacao);
    atualizarResumoParcial();
  });
})();
