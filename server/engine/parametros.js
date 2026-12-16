'use strict';
/**
 * Gestão versionada dos parâmetros tributários.
 * Especialistas atualizam os parâmetros pela área administrativa; cada alteração gera nova versão
 * e cada simulação registra a versão utilizada.
 */
const fs = require('node:fs');
const db = require('../db');
const config = require('../config');

const STATUS_VALIDOS = ['oficial', 'estimativa', 'hipotese', 'pendente'];
let cache = null;

function seedSeNecessario() {
  const row = db.prepare('SELECT COUNT(*) AS n FROM parametros_versoes').get();
  if (row.n === 0) {
    const conteudo = fs.readFileSync(config.parametrosPadrao, 'utf8');
    const p = JSON.parse(conteudo);
    db.prepare('INSERT INTO parametros_versoes (versao, conteudo, autor, nota, ativo, criado_em) VALUES (?,?,?,?,1,?)')
      .run(p.versao, JSON.stringify(p), 'sistema', 'Carga inicial a partir de config/parametros.json', new Date().toISOString());
  }
}

function ativos() {
  if (cache) return cache;
  seedSeNecessario();
  const row = db.prepare('SELECT conteudo FROM parametros_versoes WHERE ativo = 1 ORDER BY id DESC LIMIT 1').get();
  cache = JSON.parse(row.conteudo);
  return cache;
}

function validarEstrutura(p) {
  const erros = [];
  const chkPerc = (v, nome, permiteNulo = false) => {
    if (v == null) { if (!permiteNulo) erros.push(`${nome}: valor obrigatório.`); return; }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) erros.push(`${nome}: deve ser número entre 0 e 1 (fração).`);
  };
  const chkStatus = (s, nome) => { if (!STATUS_VALIDOS.includes(s)) erros.push(`${nome}: status inválido.`); };
  if (!p || typeof p !== 'object') return ['Conteúdo inválido.'];
  if (!p.versao || typeof p.versao !== 'string') erros.push('versao: obrigatória.');
  try {
    chkPerc(p.aliquotas_referencia.cbs.valor, 'CBS', true); chkStatus(p.aliquotas_referencia.cbs.status, 'CBS');
    chkPerc(p.aliquotas_referencia.ibs.valor, 'IBS', true); chkStatus(p.aliquotas_referencia.ibs.status, 'IBS');
    chkPerc(p.sensibilidade.aliquota_total_minima.valor, 'Sensibilidade mínima');
    chkPerc(p.sensibilidade.aliquota_total_maxima.valor, 'Sensibilidade máxima');
    if (p.sensibilidade.aliquota_total_minima.valor > p.sensibilidade.aliquota_total_maxima.valor) erros.push('Sensibilidade: mínimo maior que máximo.');
    chkPerc(p.sensibilidade.limiar_neutralidade.valor, 'Limiar de neutralidade');
    chkPerc(p.creditos.fornecedores_simples.valor, 'Crédito fornecedores Simples', true);
    for (const [ano, t] of Object.entries(p.transicao.anos)) {
      if (!/^\d{4}$/.test(ano)) erros.push(`Transição: ano inválido ${ano}.`);
      chkPerc(t.cbs_fator, `Transição ${ano} cbs_fator`);
      chkPerc(t.icms_iss_fator, `Transição ${ano} icms_iss_fator`);
      if (t.ibs_aliquota_fixa == null && t.ibs_fator == null) erros.push(`Transição ${ano}: informe ibs_aliquota_fixa ou ibs_fator.`);
      chkStatus(t.status, `Transição ${ano}`);
    }
    if (!Array.isArray(p.reducoes_aliquota.opcoes) || !p.reducoes_aliquota.opcoes.some((o) => o.id === 'geral')) erros.push('Reduções: a opção "geral" é obrigatória.');
    p.reducoes_aliquota.opcoes.forEach((o) => chkPerc(o.reducao, `Redução ${o.id}`));
    if (!Number.isInteger(p.estatisticas.minimo_participantes_grupo.valor) || p.estatisticas.minimo_participantes_grupo.valor < 3) erros.push('Mínimo de participantes por grupo deve ser inteiro ≥ 3.');
  } catch (e) {
    erros.push('Estrutura incompleta: ' + e.message);
  }
  return erros;
}

function salvarNovaVersao(p, autor, nota) {
  const erros = validarEstrutura(p);
  if (erros.length) return { ok: false, erros };
  const existe = db.prepare('SELECT 1 FROM parametros_versoes WHERE versao = ?').get(p.versao);
  if (existe) return { ok: false, erros: ['Já existe uma versão com esse identificador. Informe um novo identificador de versão.'] };
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE parametros_versoes SET ativo = 0').run();
    db.prepare('INSERT INTO parametros_versoes (versao, conteudo, autor, nota, ativo, criado_em) VALUES (?,?,?,?,1,?)')
      .run(p.versao, JSON.stringify(p), String(autor || 'não informado').slice(0, 120), String(nota || '').slice(0, 1000), new Date().toISOString());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  cache = null;
  return { ok: true };
}

function historico() {
  return db.prepare('SELECT id, versao, autor, nota, ativo, criado_em FROM parametros_versoes ORDER BY id DESC').all();
}

function ativarVersao(id) {
  const row = db.prepare('SELECT id FROM parametros_versoes WHERE id = ?').get(id);
  if (!row) return false;
  db.exec('BEGIN');
  db.prepare('UPDATE parametros_versoes SET ativo = 0').run();
  db.prepare('UPDATE parametros_versoes SET ativo = 1 WHERE id = ?').run(id);
  db.exec('COMMIT');
  cache = null;
  return true;
}

/** Visão pública (sem notas internas) usada pelo front-end. */
function publicos() {
  const p = ativos();
  return {
    versao: p.versao,
    anosDisponiveis: Object.keys(p.transicao.anos),
    transicaoAnos: p.transicao.anos,
    reducoes: p.reducoes_aliquota.opcoes,
    reducoesFonte: p.reducoes_aliquota.fonte,
    aliquotas: {
      cbs: { valor: p.aliquotas_referencia.cbs.valor, status: p.aliquotas_referencia.cbs.status },
      ibs: { valor: p.aliquotas_referencia.ibs.valor, status: p.aliquotas_referencia.ibs.status },
    },
    hipoteses: p.hipoteses_gerais,
    minimoParticipantes: p.estatisticas.minimo_participantes_grupo.valor,
  };
}

module.exports = { ativos, publicos, salvarNovaVersao, historico, ativarVersao, validarEstrutura, STATUS_VALIDOS };
