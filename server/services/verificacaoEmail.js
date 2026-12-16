'use strict';
/**
 * Serviço anti-robô de verificação por código de 6 dígitos via e-mail (API Brevo).
 * - LGPD: armazena apenas email_hash (HMAC-SHA256 com DEDUP_SECRET_SALT) e code_hash em memória.
 * - Validade de 10 minutos, máximo de 5 tentativas e rate limit de 1 envio a cada 60s por IP/e-mail.
 * - Fallback de desenvolvimento local: sem BREVO_API_KEY, registra o código apenas no console do servidor.
 */
const crypto = require('node:crypto');
const config = require('../config');

const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutos
const RATE_LIMIT_MS = 60 * 1000; // 60 segundos
const MAX_ATTEMPTS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const codesByEmailHash = new Map();
const lastSendByKey = new Map();

function hmac(valor) {
  return crypto.createHmac('sha256', config.secret).update(String(valor)).digest('hex');
}

function normalizarEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function limparExpirados() {
  const agora = Date.now();
  for (const [k, reg] of codesByEmailHash.entries()) {
    if (reg.expiresAt < agora) codesByEmailHash.delete(k);
  }
  for (const [k, ts] of lastSendByKey.entries()) {
    if (agora - ts > RATE_LIMIT_MS * 2) lastSendByKey.delete(k);
  }
}

setInterval(limparExpirados, 5 * 60 * 1000).unref();

async function enviarCodigo({ email, ip }) {
  const norm = normalizarEmail(email);
  if (!EMAIL_RE.test(norm)) {
    return { ok: false, status: 400, erro: 'Informe um endereço de e-mail válido.' };
  }

  const emailHash = hmac(`email:${norm}`);
  const ipKey = `ip:${hmac(ip || 'unknown')}`;
  const emailKey = `em:${emailHash}`;
  const agora = Date.now();

  const ultimoEnvio = Math.max(lastSendByKey.get(ipKey) || 0, lastSendByKey.get(emailKey) || 0);
  const decorrido = agora - ultimoEnvio;
  if (ultimoEnvio > 0 && decorrido < RATE_LIMIT_MS) {
    const retryAfterSeconds = Math.ceil((RATE_LIMIT_MS - decorrido) / 1000);
    return {
      ok: false,
      status: 429,
      retryAfterSeconds,
      erro: `Aguarde ${retryAfterSeconds}s antes de solicitar um novo código de verificação.`,
    };
  }

  const codigo = String(crypto.randomInt(100000, 1000000));
  const codeHash = hmac(`code:${emailHash}:${codigo}`);

  codesByEmailHash.set(emailHash, {
    emailHash,
    codeHash,
    expiresAt: agora + CODE_TTL_MS,
    attempts: 0,
    verified: false,
    verificationToken: null,
  });
  lastSendByKey.set(ipKey, agora);
  lastSendByKey.set(emailKey, agora);

  if (!config.brevo.apiKey) {
    console.log(`[TributoSimples][DEV] Código de verificação gerado (válido por 10 min): ${codigo}`);
    return {
      ok: true,
      devMode: true,
      expiresInSeconds: 600,
      retryAfterSeconds: 60,
      mensagem: 'Modo de desenvolvimento local: código de 6 dígitos exibido no console do servidor Node.js (válido por 10 minutos).',
    };
  }

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': config.brevo.apiKey,
      },
      body: JSON.stringify({
        sender: {
          email: config.brevo.senderEmail,
          name: config.brevo.senderName,
        },
        to: [{ email: norm }],
        subject: 'Seu código de verificação — TributoSimples',
        htmlContent: `
          <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;color:#0f172a;">
            <h2 style="color:#0f2544;margin-bottom:8px;">Código de verificação — TributoSimples</h2>
            <p style="color:#475569;font-size:15px;">Use o código abaixo na Etapa 4 do simulador para confirmar seu e-mail e liberar o processamento da sua simulação:</p>
            <div style="font-family:monospace;font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;padding:18px;margin:20px 0;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;color:#0f2544;">
              ${codigo}
            </div>
            <p style="color:#64748b;font-size:13px;">Este código expira em <strong>10 minutos</strong> e permite até 5 tentativas. Se você não solicitou esta verificação, ignore esta mensagem.</p>
          </div>
        `,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      return {
        ok: false,
        status: 502,
        erro: `Falha ao enviar e-mail pela API do Brevo (HTTP ${res.status}). ${detail.slice(0, 120)}`.trim(),
      };
    }

    return {
      ok: true,
      devMode: false,
      expiresInSeconds: 600,
      retryAfterSeconds: 60,
      mensagem: 'Código de 6 dígitos enviado para o seu e-mail (válido por 10 minutos).',
    };
  } catch (e) {
    return {
      ok: false,
      status: 502,
      erro: `Não foi possível conectar à API do Brevo: ${e.message}`,
    };
  }
}

function verificarCodigo({ email, code }) {
  const norm = normalizarEmail(email);
  const cleanCode = String(code || '').replace(/\D/g, '');
  if (!EMAIL_RE.test(norm)) {
    return { ok: false, status: 400, erro: 'E-mail inválido.' };
  }
  if (cleanCode.length !== 6) {
    return { ok: false, status: 400, erro: 'Informe o código numérico de 6 dígitos.' };
  }

  const emailHash = hmac(`email:${norm}`);
  const reg = codesByEmailHash.get(emailHash);
  if (!reg) {
    return { ok: false, status: 400, erro: 'Nenhum código ativo encontrado para este e-mail. Solicite um novo código.' };
  }
  if (Date.now() > reg.expiresAt) {
    codesByEmailHash.delete(emailHash);
    return { ok: false, status: 400, erro: 'Código expirado (validade de 10 minutos). Solicite um novo código.' };
  }
  if (reg.attempts >= MAX_ATTEMPTS) {
    codesByEmailHash.delete(emailHash);
    return { ok: false, status: 429, erro: 'Limite máximo de 5 tentativas excedido. Solicite um novo código.' };
  }

  const expected = Buffer.from(reg.codeHash, 'hex');
  const actual = Buffer.from(hmac(`code:${emailHash}:${cleanCode}`), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    reg.attempts += 1;
    const restantes = Math.max(0, MAX_ATTEMPTS - reg.attempts);
    return {
      ok: false,
      status: 400,
      attemptsRemaining: restantes,
      erro: restantes > 0
        ? `Código inválido. Restam ${restantes} tentativa(s).`
        : 'Código inválido e limite de tentativas atingido. Solicite um novo código.',
    };
  }

  reg.verified = true;
  if (!reg.verificationToken) {
    reg.verificationToken = crypto.randomBytes(24).toString('hex');
  }
  return {
    ok: true,
    verified: true,
    verificationToken: reg.verificationToken,
    mensagem: 'E-mail verificado com sucesso.',
  };
}

function validarParaSimulacao({ email, verificationToken, verificationCode }) {
  const norm = normalizarEmail(email);
  if (!EMAIL_RE.test(norm)) {
    return { ok: false, fornecido: Boolean(verificationToken || verificationCode), erro: 'E-mail inválido para verificação.' };
  }
  const emailHash = hmac(`email:${norm}`);
  const reg = codesByEmailHash.get(emailHash);

  if (verificationToken) {
    if (!reg || !reg.verified || Date.now() > reg.expiresAt || !reg.verificationToken) {
      return { ok: false, fornecido: true, erro: 'Token de verificação expirado ou inválido. Solicite um novo código.' };
    }
    const a = Buffer.from(String(verificationToken));
    const b = Buffer.from(String(reg.verificationToken));
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { ok: true, fornecido: true };
    }
    return { ok: false, fornecido: true, erro: 'Token de verificação inválido.' };
  }

  if (verificationCode) {
    const res = verificarCodigo({ email: norm, code: verificationCode });
    return { ...res, fornecido: true };
  }

  return { ok: false, fornecido: false, erro: 'Código de verificação por e-mail não informado.' };
}

function resetarParaTestes() {
  codesByEmailHash.clear();
  lastSendByKey.clear();
}

module.exports = {
  enviarCodigo,
  verificarCodigo,
  validarParaSimulacao,
  resetarParaTestes,
  CODE_TTL_MS,
  RATE_LIMIT_MS,
  MAX_ATTEMPTS,
};
