'use strict';
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const nodemailer = require('nodemailer');

const config = require('./config');
const parametros = require('./engine/parametros');
const { simular } = require('./engine/simulador');
const { extrairPgdas } = require('./parsers/pgdas');
const { processarArquivosXml } = require('./parsers/xmlEntradas');
const storage = require('./services/storage');
const estatisticas = require('./services/estatisticas');
const { gerarPdfRelatorio } = require('./services/pdfRelatorio');
const { consultarCnpj } = require('./services/cnpj');
const verificacaoEmail = require('./services/verificacaoEmail');

const app = express();
app.use(express.json({ limit: '15mb' }));

// CORS para desenvolvimento local (Live Server em localhost / 127.0.0.1 / file://)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const isLocalOrigin = !origin
    || origin === 'null'
    || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (isLocalOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin && origin !== 'null' ? origin : '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Upload estritamente em memória (LGPD: nenhum arquivo fiscal gravado em disco)
const uploadPdf = multer({
  storage: multer.memoryStorage(),
  limits: { files: config.limites.pdfPorEnvio, fileSize: config.limites.tamanhoPdfMb * 1024 * 1024 },
});

const uploadXml = multer({
  storage: multer.memoryStorage(),
  limits: { files: config.limites.xmlArquivosPorEnvio, fileSize: config.limites.tamanhoUploadMb * 1024 * 1024 },
});

// Arquivos estáticos, Chart.js e pdfjs-dist locais
app.use('/vendor/chart.umd.min.js', express.static(path.join(config.ROOT, 'node_modules/chart.js/dist/chart.umd.min.js')));
app.use('/vendor/pdfjs', express.static(path.join(config.ROOT, 'node_modules/pdfjs-dist/build')));
app.use(express.static(path.join(config.ROOT, 'public')));

// Limpeza automática de simulações temporárias expiradas
storage.limparExpiradas();
setInterval(() => {
  try { storage.limparExpiradas(); } catch (_) { /* noop */ }
}, 30 * 60 * 1000).unref();

// --- Rotas da API ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, versaoParametros: parametros.ativos().versao });
});

app.get('/api/parametros', (_req, res) => {
  res.json(parametros.publicos());
});

app.get('/api/config/tax-rates', (_req, res) => {
  const aliqIbs = Number(process.env.DEFAULT_ALIQ_IBS ?? config.taxRates.aliqIbs);
  const aliqCbs = Number(process.env.DEFAULT_ALIQ_CBS ?? config.taxRates.aliqCbs);
  const safeIbs = Number.isFinite(aliqIbs) ? aliqIbs : 0.1;
  const safeCbs = Number.isFinite(aliqCbs) ? aliqCbs : 10.4;
  const defaultCreditRate = Number((safeIbs + safeCbs).toFixed(4));
  const taxRef = process.env.DEFAULT_TAX_REF || config.taxRates.taxRef;
  res.json({
    aliqIbs: safeIbs,
    aliqCbs: safeCbs,
    defaultCreditRate,
    taxRef,
  });
});

app.get('/api/estatisticas', (req, res) => {
  const ano = Number(req.query.ano || 2027);
  res.json(estatisticas.obterPainelPublico(ano, parametros.ativos()));
});

app.get('/api/stats/public', (req, res) => {
  const ano = Number(req.query.ano || 2027);
  res.json(estatisticas.obterPainelPublico(ano, parametros.ativos()));
});

app.get('/api/cnpj/:cnpj', async (req, res) => {
  try {
    const dados = await consultarCnpj(req.params.cnpj);
    res.json(dados);
  } catch (e) {
    const status = e && e.status ? e.status : 502;
    res.status(status).json({
      erro: e.message || 'Falha ao consultar CNPJ.',
      error: e.message || 'Falha ao consultar CNPJ.',
    });
  }
});

app.post('/api/parse/pgdas', uploadPdf.array('arquivos', config.limites.pdfPorEnvio), async (req, res) => {
  const files = req.files || [];
  try {
    if (!files.length) return res.status(400).json({ erro: 'Nenhum arquivo PDF enviado.' });
    const resultados = [];
    for (const f of files) {
      const extraido = await extrairPgdas(f.buffer);
      resultados.push({ arquivo: f.originalname, ...extraido });
    }
    res.json({ itens: resultados });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao processar PDFs: ' + e.message });
  } finally {
    // LGPD: descarte imediato dos buffers da memória após o processamento
    files.forEach((f) => { f.buffer = null; });
    req.files = null;
  }
});

app.post('/api/parse/xml', uploadXml.array('arquivos', config.limites.xmlArquivosPorEnvio), (req, res) => {
  const files = req.files || [];
  try {
    if (!files.length) return res.status(400).json({ erro: 'Nenhum arquivo XML ou ZIP enviado.' });
    res.json(processarArquivosXml(files));
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao processar XMLs: ' + e.message });
  } finally {
    // LGPD: descarte imediato dos buffers da memória após o processamento
    files.forEach((f) => { f.buffer = null; });
    req.files = null;
  }
});

app.post('/api/auth/send-code', async (req, res) => {
  try {
    const email = req.body && req.body.email;
    const ip = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0] || 'unknown';
    const r = await verificacaoEmail.enviarCodigo({ email, ip });
    if (!r.ok) {
      return res.status(r.status || 400).json({ erro: r.erro, error: r.erro, retryAfterSeconds: r.retryAfterSeconds });
    }
    res.json(r);
  } catch (e) {
    res.status(500).json({ erro: 'Erro ao enviar código: ' + e.message, error: 'Erro ao enviar código: ' + e.message });
  }
});

app.post('/api/auth/verify-code', (req, res) => {
  const email = req.body && req.body.email;
  const code = req.body && req.body.code;
  const r = verificacaoEmail.verificarCodigo({ email, code });
  if (!r.ok) {
    return res.status(r.status || 400).json({ erro: r.erro, error: r.erro, attemptsRemaining: r.attemptsRemaining });
  }
  res.json(r);
});

function handleSimulacao(req, res) {
  try {
    const body = req.body || {};
    const verif = verificacaoEmail.validarParaSimulacao({
      email: body.empresa && body.empresa.email,
      verificationToken: body.verificationToken,
      verificationCode: body.verificationCode,
    });
    if (verif.fornecido && !verif.ok) {
      return res.status(403).json({
        erro: verif.erro || 'Código de verificação inválido ou expirado.',
        error: verif.erro || 'Código de verificação inválido ou expirado.',
      });
    }

    let params = null;
    try {
      params = parametros.ativos();
    } catch (dbErr) {
      console.error('[API /api/simulations] Falha ao ler parâmetros do banco:', dbErr.message);
    }

    const relatorio = simular(body, params);

    let salvoTemp = { id: null, token: null, expiraEm: null };
    let estatisticaRegistrada = false;
    let leadRegistrado = false;
    let dbWarning = null;

    try {
      salvoTemp = storage.salvarSimulacaoTemp({
        resultado: relatorio,
        email: body.empresa && body.empresa.email,
        nomeEmpresa: body.empresa && body.empresa.nome,
      });

      // Anti-robô: só grava em anon_simulations e marketing_optin se o e-mail tiver sido verificado
      if (verif.ok) {
        if (body.consentimentoEstatistica && relatorio.situacao === 'calculado' && relatorio.status !== 'inconclusive' && params) {
          const rEst = estatisticas.registrarEstatistica(body, relatorio, params);
          estatisticaRegistrada = rEst.salvo;
        }

        if (body.consentimentoComercial && body.empresa && body.empresa.email) {
          storage.registrarLead({ email: body.empresa.email, segmento: body.empresa.segmento });
          leadRegistrado = true;
        }
      }
    } catch (dbErr) {
      console.error('[API /api/simulations] Erro de persistência no banco:', dbErr.message);
      dbWarning = 'Simulação calculada, mas o armazenamento no banco de dados está temporariamente indisponível.';
    }

    res.json({
      id: salvoTemp.id,
      token: salvoTemp.token,
      expiraEm: salvoTemp.expiraEm,
      emailVerificado: verif.ok,
      estatisticaRegistrada,
      leadRegistrado,
      dbWarning,
      relatorio,
    });
  } catch (e) {
    res.status(500).json({
      erro: 'Erro ao executar a simulação: ' + e.message,
      error: 'Erro ao executar a simulação: ' + e.message,
    });
  }
}

app.post('/api/simular', handleSimulacao);
app.post('/api/simulations', handleSimulacao);

app.get('/api/simulacoes/:id', (req, res) => {
  const reg = storage.obterSimulacaoTemp(req.params.id, req.query.token);
  if (!reg) return res.status(404).json({ erro: 'Simulação não encontrada ou expirada.' });
  res.json({
    id: reg.id,
    nomeEmpresa: reg.nomeEmpresa,
    expiraEm: reg.expiraEm,
    relatorio: reg.resultado,
  });
});

app.get('/api/simulacoes/:id/pdf', async (req, res) => {
  try {
    const reg = storage.obterSimulacaoTemp(req.params.id, req.query.token);
    if (!reg) return res.status(404).json({ erro: 'Simulação não encontrada ou expirada.' });
    const pdf = await gerarPdfRelatorio(reg.resultado, reg.nomeEmpresa);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio-ibs-cbs-${reg.id.slice(0, 8)}.pdf"`);
    res.send(pdf);
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao gerar PDF: ' + e.message });
  }
});

async function enviarRelatorioPorEmail({ destino, nomeEmpresa, pdfBase64, fileName, summaryHtml }) {
  const emailDestino = String(destino || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailDestino)) {
    const err = new Error('Informe um endereço de e-mail de destino válido.');
    err.status = 400;
    throw err;
  }

  const pureBase64 = pdfBase64
    ? String(pdfBase64).replace(/^data:application\/pdf[^,]*,/i, '').trim()
    : null;
  const nomeAnexo = String(fileName || 'relatorio-simulacao-tributosimples.pdf').replace(/[^\w.-]/g, '_');

  const brevoApiKey = process.env.BREVO_API_KEY || config.brevo.apiKey;
  const brevoSenderEmail = process.env.BREVO_SENDER_EMAIL || '';
  const brevoSenderName = process.env.BREVO_SENDER_NAME || config.brevo.senderName || 'TributoSimples';

  // 1. Prioridade: API transacional v3 do Brevo (sem exigir SMTP_HOST)
  if (brevoApiKey) {
    if (!brevoSenderEmail) {
      const err = new Error('BREVO_SENDER_EMAIL não configurado no arquivo .env. Configure um e-mail remetente verificado no Brevo ou utilize "Baixar relatório em PDF".');
      err.status = 503;
      err.configured = false;
      throw err;
    }

    const payload = {
      sender: {
        name: brevoSenderName,
        email: brevoSenderEmail,
      },
      to: [{ email: emailDestino }],
      subject: `Relatório de Simulação Tributária (IBS/CBS) — TributoSimples${nomeEmpresa ? ` (${nomeEmpresa})` : ''}`,
      htmlContent: summaryHtml || '<p>Segue em anexo o relatório completo da sua simulação tributária no <strong>TributoSimples</strong>.</p>',
    };

    if (pureBase64) {
      payload.attachment = [
        {
          content: pureBase64,
          name: nomeAnexo,
        },
      ];
    }

    const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': brevoApiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000),
    });

    if (!brevoRes.ok) {
      const detail = await brevoRes.text().catch(() => '');
      const err = new Error(`Falha ao enviar e-mail via Brevo (HTTP ${brevoRes.status}). ${detail.slice(0, 160)}`.trim());
      err.status = 502;
      throw err;
    }

    return { ok: true, provider: 'brevo', mensagem: `Relatório enviado com sucesso para ${emailDestino}.` };
  }

  // 2. Fallback: SMTP Nodemailer (se configurado)
  if (config.smtp.host) {
    const transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
    const attachments = pureBase64
      ? [{ filename: nomeAnexo, content: Buffer.from(pureBase64, 'base64') }]
      : [];
    await transporter.sendMail({
      from: config.smtp.from,
      to: emailDestino,
      subject: 'Relatório de Simulação Tributária (IBS/CBS) — TributoSimples',
      html: summaryHtml || '<p>Segue em anexo o relatório completo da sua simulação tributária no <strong>TributoSimples</strong>.</p>',
      attachments,
    });
    return { ok: true, provider: 'smtp', mensagem: `Relatório enviado com sucesso para ${emailDestino}.` };
  }

  // 3. Nenhum provedor configurado
  const err = new Error("Nenhum serviço de e-mail configurado no servidor. Utilize o botão 'Baixar relatório em PDF'.");
  err.status = 503;
  err.configured = false;
  throw err;
}

app.post('/api/report/send', async (req, res) => {
  let pdfBase64 = req.body && req.body.pdfBase64 ? req.body.pdfBase64 : null;
  try {
    const { email, companyName, fileName, summaryHtml } = req.body || {};
    const r = await enviarRelatorioPorEmail({
      destino: email,
      nomeEmpresa: companyName,
      pdfBase64,
      fileName,
      summaryHtml,
    });
    res.json(r);
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    res.status(status).json({
      configured: e && e.configured === false ? false : undefined,
      erro: e.message || 'Falha ao enviar relatório por e-mail.',
      error: e.message || 'Falha ao enviar relatório por e-mail.',
    });
  } finally {
    // LGPD: descarte imediato do PDF em memória após o envio
    pdfBase64 = null;
    if (req.body) req.body.pdfBase64 = null;
  }
});

app.post('/api/simulacoes/:id/email', async (req, res) => {
  let pdfBase64 = req.body && req.body.pdfBase64 ? req.body.pdfBase64 : null;
  try {
    const reg = storage.obterSimulacaoTemp(req.params.id, req.body && req.body.token);
    if (!reg) return res.status(404).json({ erro: 'Simulação não encontrada ou expirada.', error: 'Simulação não encontrada ou expirada.' });
    const destino = (req.body && req.body.email) || reg.email;
    if (!pdfBase64) {
      const pdfBuf = await gerarPdfRelatorio(reg.resultado, reg.nomeEmpresa);
      pdfBase64 = pdfBuf.toString('base64');
    }
    const r = await enviarRelatorioPorEmail({
      destino,
      nomeEmpresa: (req.body && req.body.companyName) || reg.nomeEmpresa,
      pdfBase64,
      fileName: (req.body && req.body.fileName) || `relatorio-ibs-cbs-${reg.id.slice(0, 8)}.pdf`,
      summaryHtml: req.body && req.body.summaryHtml,
    });
    res.json(r);
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    res.status(status).json({
      configured: e && e.configured === false ? false : undefined,
      erro: e.message || 'Falha ao enviar e-mail.',
      error: e.message || 'Falha ao enviar e-mail.',
    });
  } finally {
    pdfBase64 = null;
    if (req.body) req.body.pdfBase64 = null;
  }
});

app.post('/api/leads/revogar', (req, res) => {
  const ok = storage.revogarLead(req.body && req.body.token);
  res.json({ ok });
});

app.delete('/api/lgpd/marketing', (req, res) => {
  const email = (req.body && req.body.email) || req.query.email;
  const token = (req.body && req.body.token) || req.query.token;
  if (!email && !token) {
    return res.status(400).json({ erro: 'Informe o e-mail ou token de descadastro.', error: 'Informe o e-mail ou token de descadastro.' });
  }
  const ok = storage.revogarMarketing({ email, token });
  res.json({ ok, mensagem: ok ? 'Consentimento comercial revogado e removido com sucesso.' : 'Nenhum cadastro ativo encontrado para os dados informados.' });
});

// 404 em JSON para qualquer rota /api/* inexistente (nunca HTML)
app.use('/api', (_req, res) => {
  res.status(404).json({
    erro: 'Endpoint da API não encontrado.',
    error: 'Endpoint da API não encontrado.',
  });
});

// Handler global de exceções (Multer, JSON malformado, erros internos) retornando sempre JSON
app.use((err, req, res, _next) => {
  const status = err && err.status ? err.status : (err instanceof multer.MulterError ? 400 : 500);
  let mensagem = (err && err.message) || 'Erro interno ao processar a requisição.';
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') mensagem = 'Um dos arquivos excede o tamanho máximo permitido.';
    else if (err.code === 'LIMIT_FILE_COUNT') mensagem = 'Quantidade de arquivos acima do limite permitido por envio.';
    else mensagem = `Erro no upload de arquivos: ${err.message}`;
  }
  if (req.path && req.path.startsWith('/api')) {
    return res.status(status).json({ erro: mensagem, error: mensagem });
  }
  res.status(status).json({ erro: mensagem, error: mensagem });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`Simulador IBS/CBS rodando em http://localhost:${config.port}`);
  });
}

module.exports = app;
