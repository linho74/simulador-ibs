'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const AdmZip = require('adm-zip');

// Usa banco temporário isolado para não poluir data/plataforma.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simulador-ibs-cbs-test-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const { TaxEngine } = require('../server/engine/simulador');
const { processarArquivosXml, extrairDeXml } = require('../server/parsers/xmlEntradas');
const { gerarPdfRelatorio } = require('../server/services/pdfRelatorio');
const { interpretar: interpretarPgdas } = require('../server/parsers/pgdas');
const xmlLocal = require('../public/js/xmlLocal');
const pgdasLocal = require('../public/js/pgdasLocal');
const cnpjService = require('../server/services/cnpj');
const verificacaoEmail = require('../server/services/verificacaoEmail');
const serverConfig = require('../server/config');
const parametros = require('../server/engine/parametros');
const estatisticas = require('../server/services/estatisticas');
const app = require('../server/index');

test('TaxEngine: regra de segurança retorna inconclusive e lista parâmetros ausentes sem inventar alíquotas', () => {
  const rel = TaxEngine.simulate({
    empresa: { segmento: 'varejo' },
    officialParams: { aliqIbsPct: null, aliqCbsPct: undefined },
    meses: [{ competencia: '2026-01', receita: 0, dasTotal: 0, dasConsumptionPortion: 0 }],
  });

  assert.equal(rel.status, 'inconclusive');
  assert.equal(rel.situacao, 'insuficiente');
  assert.equal(rel.results, null);
  assert.ok(rel.missingParams.includes('revenueTotal'));
  assert.ok(rel.missingParams.includes('dasTotal'));
  assert.ok(rel.missingParams.includes('aliqIbsPct'));
  assert.ok(rel.missingParams.includes('aliqCbsPct'));
  assert.ok(rel.declaredData);
  assert.ok(rel.officialParams);
  assert.ok(Array.isArray(rel.assumptions));
});

test('TaxEngine: calcula Cenário A vs Cenário B com créditos destacados e competitividade B2B', () => {
  const rel = TaxEngine.simulate({
    anoSimulado: 2033,
    empresa: { segmento: 'varejo', b2bSalesPct: 60 },
    officialParams: {
      aliqIbsPct: 17.7,
      aliqCbsPct: 8.8,
      creditRatePct: 20, // deve ser ignorado nos meses com crédito destacado
      referenciaNormativa: 'Vigência plena 2033 — LC 214/2025',
    },
    meses: [
      {
        competencia: '2026-01',
        receita: 100000,
        dasTotal: 10000,
        dasConsumptionPortion: 5500,
        entradas: { eligibleEntries: 60000, creditIbs: 15000, creditCbs: 7500 },
      },
      {
        competencia: '2026-02',
        receita: 100000,
        dasTotal: 10000,
        dasConsumptionPortion: 5500,
        entradas: { eligibleEntries: 60000, creditIbs: 15000, creditCbs: 7500 },
      },
    ],
  });

  assert.equal(rel.status, 'economia');
  assert.equal(rel.situacao, 'calculado');
  const r = rel.results;
  assert.equal(r.revenueTotal, 200000);
  assert.equal(r.dasTotal, 20000);
  assert.equal(r.dasConsumptionPortion, 11000);
  assert.equal(r.dasResidual, 9000);
  assert.equal(r.grossIbs, 35400);
  assert.equal(r.grossCbs, 17600);
  assert.equal(r.grossIvaTotal, 53000);
  assert.equal(r.estimatedCredits, 45000); // priorizou 22.500 * 2 destacados, sem duplicar com eligibleEntries
  assert.equal(r.netIvaOutside, 8000);
  assert.equal(r.accumulatedCredit, 0);
  assert.equal(r.simulatedTotal, 17000); // 9000 + 8000
  assert.equal(r.diffPeriod, -3000);
  assert.equal(r.diffPct, -15);
  assert.equal(r.monthlyImpact, -1500);
  assert.equal(r.annualImpact, -18000);
  // B2B (60%): Cenário A = 11000 * 0.6 = 6600; Cenário B = 53000 * 0.6 = 31800; Delta = 25200
  assert.equal(r.b2bCreditTransferScenarioA, 6600);
  assert.equal(r.b2bCreditTransferScenarioB, 31800);
  assert.equal(r.b2bCreditTransferDelta, 25200);
});

test('TaxEngine: gera alerta quando parcela de consumo do DAS não é informada e quando há saldo credor acumulado (forçando crédito = IBS + CBS)', () => {
  const rel = TaxEngine.evaluate({
    anoSimulado: 2027,
    empresa: { segmento: 'servicos' },
    officialParams: {
      aliqIbsPct: 0.1,
      aliqCbsPct: 10.4,
      creditRatePct: 99, // divergente — o motor deve ignorar e aplicar 0.1 + 10.4 = 10.5%
      referenciaNormativa: 'Transição 2027 — LC 214/2025',
    },
    meses: [
      {
        competencia: '2026-03',
        receita: 50000,
        dasTotal: 6000,
        dasConsumptionPortion: 0, // não informada
        entradas: { eligibleEntries: 80000, creditIbs: 0, creditCbs: 0 }, // 10,5% de 80.000 = 8.400 > débito 5.250
      },
    ],
  });

  const r = rel.results;
  assert.equal(rel.officialParams.creditRatePct, 10.5);
  assert.equal(r.dasConsumptionPortionInformed, false);
  assert.equal(r.b2bCreditTransferScenarioA, null);
  assert.equal(r.grossIvaTotal, 5250);
  assert.equal(r.estimatedCredits, 8400);
  assert.equal(r.netIvaOutside, 0);
  assert.equal(r.accumulatedCredit, 3150);
  assert.ok(rel.alerts.some((a) => a.code === 'missing_das_consumption_portion'));
  assert.ok(rel.alerts.some((a) => a.code === 'accumulated_credit'));
});

test('XML Parser: extrai vNF, vIBS e vCBS separadamente e deduplica por Id de infNFe (inclusive em ZIP)', () => {
  const xml1 = `<?xml version="1.0" encoding="UTF-8"?>
  <nfeProc><NFe><infNFe Id="NFe35260111111111000101550010000000011000000010">
    <ide><dhEmi>2026-01-15T10:00:00-03:00</dhEmi><nNF>1</nNF><serie>1</serie></ide>
    <emit><CNPJ>11111111000101</CNPJ><CRT>3</CRT></emit>
    <total>
      <ICMSTot><vNF>10000.00</vNF></ICMSTot>
      <IBSCBSTot><vIBS>1770.00</vIBS><vCBS>880.00</vCBS></IBSCBSTot>
    </total>
  </infNFe></NFe></nfeProc>`;

  const xml2Nested = `<?xml version="1.0" encoding="UTF-8"?>
  <NFe><infNFe Id="NFe35260122222222000102550010000000021000000020">
    <ide><dhEmi>2026-01-20T12:00:00-03:00</dhEmi><nNF>2</nNF><serie>1</serie></ide>
    <emit><CNPJ>22222222000102</CNPJ><CRT>3</CRT></emit>
    <total>
      <ICMSTot><vNF>5000.00</vNF></ICMSTot>
      <IBSCBSTot><gIBS><vIBS>500.00</vIBS></gIBS><gCBS><vCBS>250.00</vCBS></gCBS></IBSCBSTot>
    </total>
  </infNFe></NFe>`;

  const parsed1 = extrairDeXml(xml1, 'n1.xml');
  assert.equal(parsed1.ok, true);
  assert.equal(parsed1.vNF, 10000);
  assert.equal(parsed1.vIBS, 1770);
  assert.equal(parsed1.vCBS, 880);

  const zip = new AdmZip();
  zip.addFile('nota1.xml', Buffer.from(xml1, 'utf8'));
  zip.addFile('nota1_dup.xml', Buffer.from(xml1, 'utf8')); // duplicada
  zip.addFile('nota2.xml', Buffer.from(xml2Nested, 'utf8'));

  const res = processarArquivosXml([{ originalname: 'lote.zip', buffer: zip.toBuffer() }]);
  assert.equal(res.lidos, 2);
  assert.equal(res.duplicados, 1);
  assert.equal(res.meses.length, 1);
  assert.equal(res.meses[0].competencia, '2026-01');
  assert.equal(res.meses[0].eligibleEntries, 15000);
  assert.equal(res.meses[0].creditIbs, 2270);
  assert.equal(res.meses[0].creditCbs, 1130);
});

test('Estatísticas e LGPD: ignora inconclusivos e aplica quórum k = 3 por segmento', () => {
  const params = parametros.ativos();
  assert.equal(params.estatisticas.minimo_participantes_grupo.valor, 3);

  const inconclusivo = TaxEngine.simulate({
    anoSimulado: 2033,
    empresa: { segmento: 'varejo', email: 'inc@teste.com' },
    officialParams: { aliqIbsPct: null, aliqCbsPct: null },
    meses: [{ competencia: '2026-01', receita: 10000, dasTotal: 1000 }],
  }, params);
  assert.equal(estatisticas.registrarEstatistica({ anoSimulado: 2033, empresa: { segmento: 'varejo', email: 'inc@teste.com' }, meses: [] }, inconclusivo, params).salvo, false);

  for (let i = 1; i <= 3; i++) {
    const entrada = {
      anoSimulado: 2033,
      empresa: { segmento: 'varejo', email: `emp${i}@teste.com`, faturamentoMedio: 100000, uf: 'SP' },
      officialParams: { aliqIbsPct: 17.7, aliqCbsPct: 8.8, creditRatePct: 26.5 },
      meses: [{ competencia: '2026-01', receita: 100000, dasTotal: 10000, dasConsumptionPortion: 5000, entradas: { eligibleEntries: 80000 } }],
    };
    const rel = TaxEngine.simulate(entrada, params);
    const reg = estatisticas.registrarEstatistica(entrada, rel, params);
    assert.equal(reg.salvo, true);

    const painel = estatisticas.obterPainelPublico(2033, params);
    if (i < 3) {
      assert.equal(painel.segmentos.varejo.consolidado, false);
      assert.equal(painel.segmentos.varejo.media, null);
    } else {
      assert.equal(painel.segmentos.varejo.consolidado, true);
      assert.equal(painel.segmentos.varejo.participantes, 3);
      assert.notEqual(painel.segmentos.varejo.media, null);
    }
  }
});

test('PDF Relatório: gera PDF válido em memória para relatório calculado', async () => {
  const rel = TaxEngine.simulate({
    anoSimulado: 2033,
    empresa: { segmento: 'servicos', cnae: '6201-5/01', uf: 'SP', municipio: 'São Paulo', b2bSalesPct: 80 },
    officialParams: { aliqIbsPct: 17.7, aliqCbsPct: 8.8, creditRatePct: 15, referenciaNormativa: 'Vigência plena 2033 — LC 214/2025' },
    meses: [{ competencia: '2026-01', receita: 80000, dasTotal: 9600, dasConsumptionPortion: 4200, entradas: { eligibleEntries: 20000 } }],
  });
  const pdfBuf = await gerarPdfRelatorio(rel, 'Empresa Teste Ltda');
  assert.ok(Buffer.isBuffer(pdfBuf));
  assert.equal(pdfBuf.slice(0, 5).toString('latin1'), '%PDF-');
  assert.ok(pdfBuf.length > 1000);
});

test('PGDAS-D Parser: extrai competência, RPA, DAS Total e parcela PIS/Cofins/ICMS/ISS', () => {
  const linhas = [
    'Simples Nacional — PGDAS-D',
    'Período de Apuração: 03/2026',
    'Receita Bruta do PA (RPA) 100.000,00 0,00 100.000,00',
    'Total Geral da Empresa',
    'IRPJ CSLL COFINS PIS INSS/CPP ICMS IPI ISS TOTAL',
    '500,00 400,00 1.200,00 300,00 3.000,00 2.500,00 0,00 0,00 7.900,00',
  ];
  const r = interpretarPgdas(linhas);
  assert.equal(r.competencia, '2026-03');
  assert.equal(r.receita, 100000);
  assert.equal(r.dasTotal, 7900);
  assert.equal(r.dasConsumptionPortion, 4000); // 1200 + 300 + 2500 + 0
  assert.equal(r.confianca, 'alta');
});

test('API Express: 404 em /api/* retorna JSON (nunca HTML) e /vendor/pdfjs serve pdf.min.mjs', async () => {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  try {
    const res404 = await fetch(`http://127.0.0.1:${port}/api/rota-que-nao-existe`);
    assert.equal(res404.status, 404);
    assert.ok((res404.headers.get('content-type') || '').includes('application/json'));
    const body404 = await res404.json();
    assert.ok(body404.erro && body404.error);

    const resPdfJs = await fetch(`http://127.0.0.1:${port}/vendor/pdfjs/pdf.min.mjs`);
    assert.equal(resPdfJs.status, 200);
    await resPdfJs.arrayBuffer();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('XmlLocalParser: ignora __MACOSX, arquivos ocultos e não-XML em ZIPs', () => {
  assert.equal(xmlLocal.isIgnoredZipEntry('__MACOSX/nota.xml'), true);
  assert.equal(xmlLocal.isIgnoredZipEntry('pasta/__MACOSX/._nota.xml'), true);
  assert.equal(xmlLocal.isIgnoredZipEntry('._nota.xml'), true);
  assert.equal(xmlLocal.isIgnoredZipEntry('relatorio.pdf'), true);
  assert.equal(xmlLocal.isIgnoredZipEntry('notas/2026-01/nfe123.XML'), false);
});

test('PgdasLocalParser: extrai competência em YYYY-MM por rótulo, intervalo de datas, MM/AAAA isolado e nome do arquivo', () => {
  // a) Rótulo explícito com MM/AAAA e com 01/MM/AAAA
  assert.equal(pgdasLocal.extrairCompetencia('Período de Apuração: 01/2026', 'doc.pdf'), '2026-01');
  assert.equal(pgdasLocal.extrairCompetencia('Período de Apuração (PA): 01/05/2026 a 31/05/2026', 'doc.pdf'), '2026-05');
  // b) Intervalo de datas sem rótulo explícito
  assert.equal(pgdasLocal.extrairCompetencia('Apuração referente a 01/02/2026 a 28/02/2026', 'doc.pdf'), '2026-02');
  // c) MM/AAAA isolado ignorando data de emissão/transmissão
  assert.equal(pgdasLocal.extrairCompetencia('Emitido em 04/2026 | Apuração 03/2026', 'doc.pdf'), '2026-03');
  // d) Fallback pelo nome do arquivo
  assert.equal(pgdasLocal.extrairCompetencia('Texto sem data', 'PGDASD-202601.pdf'), '2026-01');
  assert.equal(pgdasLocal.extrairCompetencia('Texto sem data', 'extrato_07-2026.pdf'), '2026-07');
  assert.equal(pgdasLocal.extrairCompetencia('Texto sem data', 'pgdas_2026_11.pdf'), '2026-11');
  assert.equal(pgdasLocal.extrairCompetencia('Texto sem data', 'sem_data.pdf'), null);
});

test('API Express: CORS para localhost:5500 e POST /api/simulations retornam JSON estruturado', async () => {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  try {
    const resOpt = await fetch(`http://127.0.0.1:${port}/api/simulations`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5500' },
    });
    assert.equal(resOpt.status, 204);
    assert.equal(resOpt.headers.get('access-control-allow-origin'), 'http://localhost:5500');

    const resSim = await fetch(`http://127.0.0.1:${port}/api/simulations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:5500',
      },
      body: JSON.stringify({
        anoSimulado: 2033,
        empresa: { segmento: 'varejo', email: 'cors@teste.com', faturamentoMedio: 50000, uf: 'SP' },
        officialParams: { aliqIbsPct: 17.7, aliqCbsPct: 8.8, creditRatePct: 26.5 },
        meses: [{ competencia: '2026-01', receita: 50000, dasTotal: 5000, dasConsumptionPortion: 2500, entradas: { eligibleEntries: 40000 } }],
        consentimentoEstatistica: true,
      }),
    });
    assert.equal(resSim.status, 200);
    assert.equal(resSim.headers.get('access-control-allow-origin'), 'http://localhost:5500');
    const body = await resSim.json();
    assert.ok(body.id && body.token && body.relatorio);
    assert.equal(body.relatorio.situacao, 'calculado');

    // GET /api/stats/public
    const resStats = await fetch(`http://127.0.0.1:${port}/api/stats/public?ano=2027`);
    assert.equal(resStats.status, 200);
    const statsBody = await resStats.json();
    assert.equal(statsBody.minimoPorGrupo, 3);

    // GET /api/cnpj/:cnpj inválido retorna 400 JSON
    const resCnpj = await fetch(`http://127.0.0.1:${port}/api/cnpj/11111111111111`);
    assert.equal(resCnpj.status, 400);
    const cnpjErr = await resCnpj.json();
    assert.ok(cnpjErr.erro);

    // DELETE /api/lgpd/marketing
    const resDel = await fetch(`http://127.0.0.1:${port}/api/lgpd/marketing`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cors@teste.com' }),
    });
    assert.equal(resDel.status, 200);
    const delBody = await resDel.json();
    assert.equal(typeof delBody.ok, 'boolean');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CNPJ Service: valida dígitos verificadores, sugere segmento por divisão CNAE e normaliza publica.cnpj.ws', () => {
  assert.equal(cnpjService.validarCnpj('11.222.333/0001-81'), true);
  assert.equal(cnpjService.validarCnpj('11.222.333/0001-82'), false);
  assert.equal(cnpjService.validarCnpj('00.000.000/0000-00'), false);
  assert.equal(cnpjService.sugerirSegmentoPorCnae('4711-3/02'), 'varejo');
  assert.equal(cnpjService.sugerirSegmentoPorCnae('6201-5/01'), 'servicos');
  assert.equal(cnpjService.sugerirSegmentoPorCnae('4711-3/02', [{ codigo: '6201-5/01' }]), 'misto');

  const padWs = cnpjService.padronizarRespostaCnpjWs({
    razao_social: 'EMPRESA EXEMPLO LTDA',
    estabelecimento: {
      nome_fantasia: 'EXEMPLO TECH',
      atividade_principal: { id: '6201501', descricao: 'Desenvolvimento de programas de computador sob encomenda' },
      atividades_secundarias: [],
      estado: { sigla: 'SP' },
      cidade: { nome: 'São Paulo' },
    },
  });
  assert.equal(padWs.razaoSocial, 'EMPRESA EXEMPLO LTDA');
  assert.equal(padWs.nomeFantasia, 'EXEMPLO TECH');
  assert.equal(padWs.cnaeCodigo, '6201-5/01');
  assert.equal(padWs.uf, 'SP');
  assert.equal(padWs.municipio, 'São Paulo');
  assert.equal(padWs.segmentoSugerido, 'servicos');
  assert.equal(padWs.fonte, 'CNPJ.ws');
});

test('Parâmetros Transição 2027: CBS 10,40% + IBS 0,10% = 10,50%', () => {
  const p = parametros.ativos();
  const aliq2027 = TaxEngine.aliquotasAno(p, 2027);
  assert.equal(Number((aliq2027.cbs * 100).toFixed(2)), 10.4);
  assert.equal(Number((aliq2027.ibs * 100).toFixed(2)), 0.1);
  assert.equal(Number((aliq2027.total * 100).toFixed(2)), 10.5);
});

test('Verificação Anti-Robô por E-mail: send-code (devMode + rate limit), verify-code e trava em /api/simulations', async () => {
  verificacaoEmail.resetarParaTestes();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const email = 'verificado@empresa.com.br';

  // Captura código emitido no console em devMode (isolando BREVO_API_KEY nos testes)
  let codigoCapturado = null;
  const origLog = console.log;
  const origBrevoKey = serverConfig.brevo.apiKey;
  serverConfig.brevo.apiKey = null;
  console.log = (...args) => {
    const m = String(args.join(' ')).match(/\b(\d{6})\b/);
    if (m) codigoCapturado = m[1];
  };

  try {
    // 1. Envia código (devMode sem BREVO_API_KEY)
    const resSend = await fetch(`http://127.0.0.1:${port}/api/auth/send-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(resSend.status, 200);
    const sendBody = await resSend.json();
    assert.equal(sendBody.ok, true);
    assert.equal(sendBody.devMode, true);
    assert.ok(/^\d{6}$/.test(codigoCapturado));

    // 2. Rate limit imediato (< 60s) retorna 429
    const resRate = await fetch(`http://127.0.0.1:${port}/api/auth/send-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(resRate.status, 429);

    // 3. Código errado retorna 400 e decrementa tentativas
    const resWrong = await fetch(`http://127.0.0.1:${port}/api/auth/verify-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: '000000' === codigoCapturado ? '111111' : '000000' }),
    });
    assert.equal(resWrong.status, 400);
    const wrongBody = await resWrong.json();
    assert.equal(wrongBody.attemptsRemaining, 4);

    // 4. Código correto retorna verificationToken
    const resOk = await fetch(`http://127.0.0.1:${port}/api/auth/verify-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: codigoCapturado }),
    });
    assert.equal(resOk.status, 200);
    const okBody = await resOk.json();
    assert.equal(okBody.verified, true);
    assert.ok(okBody.verificationToken);

    // 5. /api/simulations sem token NÃO grava estatística; com token válido GRAVA
    const payloadBase = {
      anoSimulado: 2027,
      empresa: { segmento: 'servicos', email, faturamentoMedio: 50000, uf: 'SP' },
      officialParams: { aliqIbsPct: 0.1, aliqCbsPct: 10.4, creditRatePct: 10.5 },
      meses: [{ competencia: '2026-01', receita: 50000, dasTotal: 6000, dasConsumptionPortion: 2500, entradas: { eligibleEntries: 10000 } }],
      consentimentoEstatistica: true,
    };

    const resSemToken = await fetch(`http://127.0.0.1:${port}/api/simulations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadBase),
    });
    const bodySemToken = await resSemToken.json();
    assert.equal(bodySemToken.emailVerificado, false);
    assert.equal(bodySemToken.estatisticaRegistrada, false);

    const resComToken = await fetch(`http://127.0.0.1:${port}/api/simulations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payloadBase, verificationToken: okBody.verificationToken }),
    });
    assert.equal(resComToken.status, 200);
    const bodyComToken = await resComToken.json();
    assert.equal(bodyComToken.emailVerificado, true);
    assert.equal(bodyComToken.estatisticaRegistrada, true);

    // 6. GET /api/stats/public inclui formato completo do Termômetro Real • Ref. 2027
    const resStats = await fetch(`http://127.0.0.1:${port}/api/stats/public?ano=2027`);
    const stats = await resStats.json();
    assert.equal(stats.yearRef, 2027);
    assert.equal(stats.quorumTarget, 5);
    assert.equal(typeof stats.totalSimulations, 'number');
    assert.equal(typeof stats.meanDiffPct, 'number');
    assert.equal(typeof stats.medianDiffPct, 'number');
    assert.ok(['Preliminar', 'Consolidada'].includes(stats.baseStatus));
    assert.equal(typeof stats.increaseCount, 'number');
    assert.equal(typeof stats.increasePct, 'number');
    assert.equal(typeof stats.decreaseCount, 'number');
    assert.equal(typeof stats.decreasePct, 'number');
    assert.equal(typeof stats.segments['Serviços'], 'number');
    assert.equal(typeof stats.segments.Varejo, 'number');
    assert.equal(typeof stats.segments.Misto, 'number');
    assert.ok(typeof stats.updatedAt === 'string');
    assert.ok(stats.geral);
    assert.equal(stats.geral.minimoNecessario, 3);

    // 7. GET /api/config/tax-rates retorna alíquotas centralizadas do .env
    const resRates = await fetch(`http://127.0.0.1:${port}/api/config/tax-rates`);
    assert.equal(resRates.status, 200);
    const rates = await resRates.json();
    assert.equal(rates.aliqIbs, 0.1);
    assert.equal(rates.aliqCbs, 10.4);
    assert.equal(rates.defaultCreditRate, 10.5);
    assert.ok(typeof rates.taxRef === 'string' && rates.taxRef.length > 0);
  } finally {
    serverConfig.brevo.apiKey = origBrevoKey;
    console.log = origLog;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('TaxEngine (art. 53 LC 214/2025): veda compensação cruzada entre crédito excedente de IBS e débito de CBS', () => {
  const rel = TaxEngine.evaluate({
    anoSimulado: 2027,
    empresa: { segmento: 'varejo' },
    officialParams: {
      aliqIbsPct: 0.1,
      aliqCbsPct: 10.4,
      referenciaNormativa: 'Transição 2027 — LC 214/2025',
    },
    meses: [
      {
        competencia: '2026-01',
        receita: 100000, // grossIbs = 100, grossCbs = 10400
        dasTotal: 10000,
        dasConsumptionPortion: 5000, // dasResidual = 5000
        entradas: {
          eligibleEntries: 50000,
          creditIbs: 1000, // excede grossIbs em 900 (NÃO pode abater CBS!)
          creditCbs: 4000, // abate apenas CBS -> netCbs = 6400
        },
      },
    ],
  });

  const r = rel.results;
  assert.equal(r.grossIbs, 100);
  assert.equal(r.grossCbs, 10400);
  assert.equal(r.creditsUsedIbs, 100);
  assert.equal(r.creditsUsedCbs, 4000);
  assert.equal(r.creditsUsed, 4100);
  assert.equal(r.netIbsOutside, 0);
  assert.equal(r.netCbsOutside, 6400);
  assert.equal(r.netIvaOutside, 6400); // NÃO 5500!
  assert.equal(r.accumulatedCreditIbs, 900);
  assert.equal(r.accumulatedCreditCbs, 0);
  assert.equal(r.accumulatedCredit, 900);
  assert.equal(r.simulatedTotal, 11400); // 5000 + 6400
  assert.ok(rel.assumptions.some((h) => /art\.\s*47/i.test(h.texto)));
  assert.ok(rel.assumptions.some((h) => /art\.\s*53/i.test(h.texto)));
  assert.ok(rel.assumptions.some((h) => /art\.\s*57/i.test(h.texto)));
});

test('POST /api/report/send: valida e-mail e retorna configured:false quando Brevo e SMTP não estão configurados', async () => {
  const origEnvKey = process.env.BREVO_API_KEY;
  const origCfgKey = serverConfig.brevo.apiKey;
  const origSmtp = serverConfig.smtp.host;
  delete process.env.BREVO_API_KEY;
  serverConfig.brevo.apiKey = null;
  serverConfig.smtp.host = null;

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  try {
    const resInv = await fetch(`http://127.0.0.1:${port}/api/report/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'invalido', pdfBase64: 'JVBERi0xLjQ=' }),
    });
    assert.equal(resInv.status, 400);

    const resUnconf = await fetch(`http://127.0.0.1:${port}/api/report/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'cliente@empresa.com.br',
        companyName: 'Empresa Teste',
        pdfBase64: 'data:application/pdf;base64,JVBERi0xLjQ=',
        fileName: 'relatorio-teste.pdf',
      }),
    });
    assert.equal(resUnconf.status, 503);
    const body = await resUnconf.json();
    assert.equal(body.configured, false);
    assert.match(body.error, /Nenhum serviço de e-mail configurado/i);
  } finally {
    if (origEnvKey !== undefined) process.env.BREVO_API_KEY = origEnvKey;
    serverConfig.brevo.apiKey = origCfgKey;
    serverConfig.smtp.host = origSmtp;
    await new Promise((resolve) => server.close(resolve));
  }
});
