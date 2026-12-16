'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');

// Carrega variáveis de .env na raiz sem sobrescrever variáveis já definidas no ambiente
(function loadDotEnv() {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return;
  try {
    const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch (_) {
    // Ignora falha de leitura de .env opcional
  }
})();

function envNum(key, fallback) {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(String(raw).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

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
  taxRates: (() => {
    const aliqIbs = envNum('DEFAULT_ALIQ_IBS', 0.1);
    const aliqCbs = envNum('DEFAULT_ALIQ_CBS', 10.4);
    const defaultCreditRate = Number((aliqIbs + aliqCbs).toFixed(4));
    const taxRef = process.env.DEFAULT_TAX_REF || 'Transição Reforma Tributária (CBS 10,4% + IBS 0,1%)';
    return { aliqIbs, aliqCbs, defaultCreditRate, taxRef };
  })(),
  databaseUrl: process.env.DATABASE_URL || null,
  apiBrasilToken: process.env.APIBRASIL_TOKEN || null,
  brevo: {
    apiKey: process.env.BREVO_API_KEY || null,
    senderEmail: process.env.BREVO_SENDER_EMAIL || 'nao-responda@tributosimples.local',
    senderName: process.env.BREVO_SENDER_NAME || 'TributoSimples',
  },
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
