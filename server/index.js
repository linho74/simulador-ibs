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

const app = express();
app.use(express.json({ limit: '5mb' }));

// Upload estritamente em memória (LGPD: nenhum arquivo fiscal gravado em disco)
const uploadPdf = multer({
  storage: multer.memoryStorage(),
  limits: { files: config.limites.pdfPorEnvio, fileSize: config.limites.tamanhoPdfMb * 1024 * 1024 },
});

const uploadXml = multer({
  storage: multer.memoryStorage(),
  limits: { files: config.limites.xmlArquivosPorEnvio, fileSize: config.limites.tamanhoUploadMb * 1024 * 1024 },
});

// Arquivos estáticos e Chart.js local
app.use('/vendor/chart.umd.min.js', express.static(path.join(config.ROOT, 'node_modules/chart.js/dist/chart.umd.min.js')));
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

app.get('/api/estatisticas', (req, res) => {
  const ano = Number(req.query.ano || 2033);
  res.json(estatisticas.obterPainelPublico(ano, parametros.ativos()));
});

app.post('/api/parse/pgdas', uploadPdf.array('arquivos', config.limites.pdfPorEnvio), async (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ erro: 'Nenhum arquivo PDF enviado.' });
    const resultados = [];
    for (const f of files) {
      const extraido = await extrairPgdas(f.buffer);
      resultados.push({ arquivo: f.originalname, ...extraido });
    }
    res.json({ itens: resultados });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao processar PDFs: ' + e.message });
  }
});

app.post('/api/parse/xml', uploadXml.array('arquivos', config.limites.xmlArquivosPorEnvio), (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ erro: 'Nenhum arquivo XML ou ZIP enviado.' });
    res.json(processarArquivosXml(files));
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao processar XMLs: ' + e.message });
  }
});

app.post('/api/simular', (req, res) => {
  try {
    const body = req.body || {};
    const params = parametros.ativos();
    const relatorio = simular(body, params);

    const salvoTemp = storage.salvarSimulacaoTemp({
      resultado: relatorio,
      email: body.empresa && body.empresa.email,
      nomeEmpresa: body.empresa && body.empresa.nome,
    });

    let estatisticaRegistrada = false;
    if (body.consentimentoEstatistica && relatorio.situacao === 'calculado') {
      const rEst = estatisticas.registrarEstatistica(body, relatorio, params);
      estatisticaRegistrada = rEst.salvo;
    }

    let leadRegistrado = false;
    if (body.consentimentoComercial && body.empresa && body.empresa.email) {
      storage.registrarLead({ email: body.empresa.email, segmento: body.empresa.segmento });
      leadRegistrado = true;
    }

    res.json({
      id: salvoTemp.id,
      token: salvoTemp.token,
      expiraEm: salvoTemp.expiraEm,
      estatisticaRegistrada,
      leadRegistrado,
      relatorio,
    });
  } catch (e) {
    res.status(500).json({ erro: 'Erro ao executar a simulação: ' + e.message });
  }
});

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

app.post('/api/simulacoes/:id/email', async (req, res) => {
  try {
    const reg = storage.obterSimulacaoTemp(req.params.id, req.body && req.body.token);
    if (!reg) return res.status(404).json({ erro: 'Simulação não encontrada ou expirada.' });
    const destino = (req.body && req.body.email) || reg.email;
    if (!destino) return res.status(400).json({ erro: 'Informe o e-mail de destino.' });
    if (!config.smtp.host) {
      return res.status(503).json({
        erro: 'Servidor SMTP não configurado neste ambiente. Utilize o botão "Baixar relatório em PDF".',
      });
    }
    const pdf = await gerarPdfRelatorio(reg.resultado, reg.nomeEmpresa);
    const transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
    await transporter.sendMail({
      from: config.smtp.from,
      to: destino,
      subject: 'Seu Relatório de Simulação — IBS e CBS no Simples Nacional',
      text: 'Segue em anexo o relatório em PDF com a estimativa comparativa do recolhimento de IBS e CBS fora do DAS.',
      attachments: [{ filename: 'relatorio-ibs-cbs.pdf', content: pdf }],
    });
    res.json({ ok: true, mensagem: `Relatório enviado para ${destino}.` });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao enviar e-mail: ' + e.message });
  }
});

app.post('/api/leads/revogar', (req, res) => {
  const ok = storage.revogarLead(req.body && req.body.token);
  res.json({ ok });
});

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`Simulador IBS/CBS rodando em http://localhost:${config.port}`);
  });
}

module.exports = app;
