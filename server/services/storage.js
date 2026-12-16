'use strict';
/**
 * Camada de persistência LGPD-compliant em SQLite:
 * - simulacoes_temp: resultados individuais temporários (expiram automaticamente)
 * - leads: contatos comerciais armazenados SOMENTE com consentimento específico
 * Arquivos fiscais (PGDAS-D / XML / ZIP) nunca são gravados no banco ou em disco.
 */
const crypto = require('node:crypto');
const db = require('../db');
const config = require('../config');

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function salvarSimulacaoTemp({ resultado, email, nomeEmpresa }) {
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(24).toString('hex');
  const tokenHash = sha256(token);
  const agora = new Date();
  const expira = new Date(agora.getTime() + config.retencaoResultadoHoras * 3600 * 1000);

  db.prepare(`
    INSERT INTO simulacoes_temp (id, token_hash, resultado, email, nome_empresa, criado_em, expira_em)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    tokenHash,
    JSON.stringify(resultado),
    email ? String(email).trim().toLowerCase().slice(0, 200) : null,
    nomeEmpresa ? String(nomeEmpresa).trim().slice(0, 160) : null,
    agora.toISOString(),
    expira.toISOString()
  );

  return { id, token, expiraEm: expira.toISOString() };
}

function obterSimulacaoTemp(id, token) {
  if (!id || !token) return null;
  const row = db.prepare(`
    SELECT id, token_hash, resultado, email, nome_empresa, criado_em, expira_em
    FROM simulacoes_temp
    WHERE id = ?
  `).get(String(id));

  if (!row) return null;
  if (new Date(row.expira_em).getTime() < Date.now()) {
    db.prepare('DELETE FROM simulacoes_temp WHERE id = ?').run(row.id);
    return null;
  }

  const expected = Buffer.from(row.token_hash, 'hex');
  const actual = Buffer.from(sha256(token), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return null;
  }

  return {
    id: row.id,
    resultado: JSON.parse(row.resultado),
    email: row.email,
    nomeEmpresa: row.nome_empresa,
    criadoEm: row.criado_em,
    expiraEm: row.expira_em,
  };
}

function limparExpiradas() {
  const agora = new Date().toISOString();
  const info = db.prepare('DELETE FROM simulacoes_temp WHERE expira_em < ?').run(agora);
  return info.changes || 0;
}

function registrarLead({ email, segmento }) {
  if (!email) return null;
  const normEmail = String(email).trim().toLowerCase().slice(0, 200);
  const seg = String(segmento || 'nao_informado').slice(0, 40);
  const agora = new Date().toISOString();
  const tokenDescadastro = crypto.randomBytes(20).toString('hex');

  const existente = db.prepare('SELECT id, token_descadastro FROM leads WHERE email = ?').get(normEmail);
  if (existente) {
    db.prepare(`
      UPDATE leads
      SET segmento = ?, versao_termo = ?, consentimento_em = ?, ativo = 1, revogado_em = NULL
      WHERE id = ?
    `).run(seg, config.versaoTermos, agora, existente.id);
    return { tokenDescadastro: existente.token_descadastro };
  }

  db.prepare(`
    INSERT INTO leads (email, segmento, versao_termo, consentimento_em, token_descadastro, ativo)
    VALUES (?, ?, ?, ?, ?, 1)
  `).run(normEmail, seg, config.versaoTermos, agora, tokenDescadastro);

  return { tokenDescadastro };
}

function revogarLead(tokenDescadastro) {
  if (!tokenDescadastro) return false;
  const info = db.prepare(`
    UPDATE leads SET ativo = 0, revogado_em = ?
    WHERE token_descadastro = ? AND ativo = 1
  `).run(new Date().toISOString(), String(tokenDescadastro));
  return (info.changes || 0) > 0;
}

function revogarMarketing({ email, token }) {
  if (token) return revogarLead(token);
  if (!email) return false;
  const norm = String(email).trim().toLowerCase();
  const info = db.prepare(`
    DELETE FROM leads WHERE email = ?
  `).run(norm);
  return (info.changes || 0) > 0;
}

module.exports = {
  salvarSimulacaoTemp,
  obterSimulacaoTemp,
  limparExpiradas,
  registrarLead,
  revogarLead,
  revogarMarketing,
};
