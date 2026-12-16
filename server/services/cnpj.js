'use strict';
/**
 * Serviço de consulta pública de CNPJ (LGPD-by-Design).
 * - Valida matematicamente os dígitos verificadores do CNPJ.
 * - Prioriza APIBrasil quando process.env.APIBRASIL_TOKEN está configurado.
 * - Faz fallback automático para BrasilAPI com AbortSignal.timeout(6000).
 * - LGPD: nunca persiste o CNPJ consultado nem registra o número completo em logs.
 */
const config = require('../config');

function limparCnpj(raw) {
  return String(raw || '').replace(/\D/g, '');
}

function validarCnpj(raw) {
  const cnpj = limparCnpj(raw);
  if (cnpj.length !== 14) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;

  const calcDigito = (base, pesos) => {
    let soma = 0;
    for (let i = 0; i < pesos.length; i++) {
      soma += Number(base[i]) * pesos[i];
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };

  const d1 = calcDigito(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  if (d1 !== Number(cnpj[12])) return false;
  const d2 = calcDigito(cnpj.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return d2 === Number(cnpj[13]);
}

function divisaoCnae(codigo) {
  const digits = String(codigo || '').replace(/\D/g, '');
  if (digits.length < 2) return null;
  const div = Number(digits.slice(0, 2));
  return Number.isFinite(div) ? div : null;
}

function classificarDivisao(div) {
  if (div == null) return null;
  if (div >= 45 && div <= 47) return 'varejo';
  if (div >= 49) return 'servicos';
  return null;
}

function sugerirSegmentoPorCnae(cnaePrincipal, cnaesSecundarios = []) {
  const principalTipo = classificarDivisao(divisaoCnae(cnaePrincipal));
  const secTipos = new Set(
    (cnaesSecundarios || [])
      .map((c) => classificarDivisao(divisaoCnae(typeof c === 'object' ? c.codigo : c)))
      .filter(Boolean)
  );

  if (principalTipo === 'varejo' && secTipos.has('servicos')) return 'misto';
  if (principalTipo === 'servicos' && secTipos.has('varejo')) return 'misto';
  if (principalTipo) return principalTipo;
  if (secTipos.has('varejo') && secTipos.has('servicos')) return 'misto';
  if (secTipos.has('varejo')) return 'varejo';
  if (secTipos.has('servicos')) return 'servicos';
  return 'misto';
}

function formatarCnae(codigo) {
  const d = String(codigo || '').replace(/\D/g, '');
  if (d.length === 7) return `${d.slice(0, 4)}-${d[4]}/${d.slice(5)}`;
  return String(codigo || '').trim();
}

function padronizarRespostaBrasilApi(data) {
  const cnaeCod = formatarCnae(data.cnae_fiscal);
  const cnaeDesc = String(data.cnae_fiscal_descricao || '').trim();
  const cnaesSec = Array.isArray(data.cnaes_secundarios) ? data.cnaes_secundarios : [];
  return {
    razaoSocial: String(data.razao_social || '').trim(),
    nomeFantasia: String(data.nome_fantasia || '').trim(),
    cnaeCodigo: cnaeCod,
    cnaeDescricao: cnaeDesc,
    cnaeFormatado: cnaeDesc ? `${cnaeCod} — ${cnaeDesc}` : cnaeCod,
    uf: String(data.uf || '').trim().toUpperCase(),
    municipio: String(data.municipio || '').trim(),
    segmentoSugerido: sugerirSegmentoPorCnae(cnaeCod, cnaesSec),
    fonte: 'BrasilAPI',
  };
}

function padronizarRespostaApiBrasil(payload) {
  const d = (payload && (payload.response?.cnpj || payload.data || payload.response || payload)) || {};
  const cnaePrincipalObj = d.cnae_principal || d.atividade_principal?.[0] || {};
  const cnaeCod = formatarCnae(d.cnae_fiscal || cnaePrincipalObj.codigo || cnaePrincipalObj.code);
  const cnaeDesc = String(d.cnae_fiscal_descricao || cnaePrincipalObj.descricao || cnaePrincipalObj.text || '').trim();
  const cnaesSec = Array.isArray(d.cnaes_secundarios || d.atividades_secundarias)
    ? (d.cnaes_secundarios || d.atividades_secundarias)
    : [];

  return {
    razaoSocial: String(d.razao_social || d.nome || '').trim(),
    nomeFantasia: String(d.nome_fantasia || d.fantasia || '').trim(),
    cnaeCodigo: cnaeCod,
    cnaeDescricao: cnaeDesc,
    cnaeFormatado: cnaeDesc ? `${cnaeCod} — ${cnaeDesc}` : cnaeCod,
    uf: String(d.uf || d.endereco?.uf || '').trim().toUpperCase(),
    municipio: String(d.municipio || d.cidade || d.endereco?.municipio || '').trim(),
    segmentoSugerido: sugerirSegmentoPorCnae(cnaeCod, cnaesSec),
    fonte: 'APIBrasil',
  };
}

function padronizarRespostaCnpjWs(data) {
  const est = (data && data.estabelecimento) || {};
  const atv = est.atividade_principal || {};
  const cnaeCod = formatarCnae(atv.id || atv.subclasse || atv.codigo);
  const cnaeDesc = String(atv.descricao || '').trim();
  const cnaesSec = Array.isArray(est.atividades_secundarias)
    ? est.atividades_secundarias.map((a) => ({ codigo: a.id || a.subclasse || a.codigo }))
    : [];
  return {
    razaoSocial: String(data.razao_social || '').trim(),
    nomeFantasia: String(est.nome_fantasia || '').trim(),
    cnaeCodigo: cnaeCod,
    cnaeDescricao: cnaeDesc,
    cnaeFormatado: cnaeDesc ? `${cnaeCod} — ${cnaeDesc}` : cnaeCod,
    uf: String((est.estado && est.estado.sigla) || '').trim().toUpperCase(),
    municipio: String((est.cidade && est.cidade.nome) || '').trim(),
    segmentoSugerido: sugerirSegmentoPorCnae(cnaeCod, cnaesSec),
    fonte: 'CNPJ.ws',
  };
}

async function consultarCnpj(rawCnpj) {
  const cnpj = limparCnpj(rawCnpj);
  if (!validarCnpj(cnpj)) {
    const err = new Error('CNPJ inválido — verifique os dígitos informados.');
    err.status = 400;
    throw err;
  }

  // 1. Tenta APIBrasil se o token estiver configurado no .env
  if (config.apiBrasilToken) {
    try {
      const resApi = await fetch('https://gateway.apibrasil.io/api/v2/dados/cnpj', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiBrasilToken}`,
        },
        body: JSON.stringify({ cnpj }),
        signal: AbortSignal.timeout(6000),
      });
      if (resApi.ok) {
        const json = await resApi.json();
        const pad = padronizarRespostaApiBrasil(json);
        if (pad.razaoSocial || pad.cnaeCodigo) return pad;
      }
    } catch (_) {
      // Fallback silencioso para BrasilAPI (sem logar o número completo do CNPJ)
    }
  }

  // 2. Fallback automático para BrasilAPI
  let statusBrasilApi = null;
  try {
    const resBr = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    statusBrasilApi = resBr.status;
    if (resBr.ok) {
      const data = await resBr.json();
      const pad = padronizarRespostaBrasilApi(data);
      if (pad.razaoSocial || pad.cnaeCodigo) return pad;
    }
  } catch (_) {
    // Segue para segundo fallback (publica.cnpj.ws)
  }

  // 3. Segundo fallback: publica.cnpj.ws (quando BrasilAPI retornar 404, 429 ou falhar)
  try {
    const resWs = await fetch(`https://publica.cnpj.ws/cnpj/${cnpj}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (resWs.ok) {
      const dataWs = await resWs.json();
      const padWs = padronizarRespostaCnpjWs(dataWs);
      if (padWs.razaoSocial || padWs.cnaeCodigo) return padWs;
    }
    if (resWs.status === 404 && statusBrasilApi === 404) {
      const err = new Error('CNPJ não encontrado na base pública da Receita Federal.');
      err.status = 404;
      throw err;
    }
    if (resWs.status === 429 || statusBrasilApi === 429) {
      const err = new Error('Limite temporário de consultas públicas atingido (HTTP 429). Aguarde instantes ou preencha os campos manualmente.');
      err.status = 429;
      throw err;
    }
  } catch (wsErr) {
    if (wsErr && wsErr.status) throw wsErr;
  }

  const err = new Error(
    statusBrasilApi === 404
      ? 'CNPJ não encontrado na base pública da Receita Federal.'
      : 'Serviço público de CNPJ indisponível no momento. Preencha os campos manualmente.'
  );
  err.status = statusBrasilApi === 404 ? 404 : 502;
  throw err;
}

module.exports = {
  limparCnpj,
  validarCnpj,
  sugerirSegmentoPorCnae,
  formatarCnae,
  padronizarRespostaBrasilApi,
  padronizarRespostaCnpjWs,
  consultarCnpj,
};
