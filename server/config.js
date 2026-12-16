'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');

function loadSecret() {
  if (process.env.DEDUP_SECRET_SALT) return process.env.DEDUP_SECRET_SALT;
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  // Em desenvolvimento, gera e persiste um segredo local (não versionar).
  const file = path.join(ROOT, 'data', '.secret');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

module.exports = {
  ROOT,
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL || null,
  apiBrasilToken: process.env.APIBRASIL_TOKEN || null,
  dbFile: process.env.DB_FILE || path.join(ROOT, 'data', 'plataforma.db'),
  parametrosPadrao: path.join(ROOT, 'config', 'parametros.json'),
  secret: loadSecret(),
  adminToken: process.env.ADMIN_TOKEN || null,
  // Retenção do resultado individual (para download do PDF/envio por e-mail). Arquivos fiscais NUNCA são gravados em disco.
  retencaoResultadoHoras: Number(process.env.RETENCAO_RESULTADO_HORAS || 24),
  limites: {
    pdfPorEnvio: 12,
    tamanhoPdfMb: 10,
    xmlArquivosPorEnvio: 200,
    tamanhoUploadMb: 50,
    zipEntradasMax: 5000,
    zipDescompactadoMaxMb: 200,
  },
  smtp: {
    host: process.env.SMTP_HOST || null,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || null,
    pass: process.env.SMTP_PASS || null,
    from: process.env.SMTP_FROM || 'Simulador IBS/CBS <nao-responda@localhost>',
  },
  urlPublica: process.env.URL_PUBLICA || null,
  versaoTermos: '2026-12-v1',
};
