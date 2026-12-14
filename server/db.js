'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS parametros_versoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  versao TEXT NOT NULL,
  conteudo TEXT NOT NULL,
  autor TEXT,
  nota TEXT,
  ativo INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL
);

-- Resultado individual temporário (expira conforme política de retenção). Não contém arquivos fiscais.
CREATE TABLE IF NOT EXISTS simulacoes_temp (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  resultado TEXT NOT NULL,
  email TEXT,
  nome_empresa TEXT,
  criado_em TEXT NOT NULL,
  expira_em TEXT NOT NULL
);

-- Base estatística ANONIMIZADA: sem e-mail, nome, CNPJ, município ou valores absolutos.
CREATE TABLE IF NOT EXISTS estatisticas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  segmento TEXT NOT NULL,
  faixa_faturamento TEXT NOT NULL,
  regiao TEXT,
  ano_simulado INTEGER NOT NULL,
  impacto_percentual REAL NOT NULL,
  classificacao TEXT NOT NULL,
  meses_analisados INTEGER NOT NULL,
  versao_parametros TEXT NOT NULL,
  chave_participante TEXT NOT NULL,
  chave_dados TEXT NOT NULL,
  mes_registro TEXT NOT NULL,
  criado_em TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_estat_part ON estatisticas(chave_participante);
CREATE INDEX IF NOT EXISTS ix_estat_dados ON estatisticas(chave_dados);

-- Contatos comerciais: SOMENTE com consentimento específico.
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  segmento TEXT NOT NULL,
  versao_termo TEXT NOT NULL,
  consentimento_em TEXT NOT NULL,
  token_descadastro TEXT NOT NULL,
  ativo INTEGER NOT NULL DEFAULT 1,
  revogado_em TEXT
);
`);

module.exports = db;
