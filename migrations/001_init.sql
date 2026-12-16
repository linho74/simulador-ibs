-- TributoSimples — Schema PostgreSQL (LGPD-by-Design)
-- Nenhum CNPJ, arquivo PDF, XML ou valor monetário absoluto é gravado na base estatística.

CREATE TABLE IF NOT EXISTS tax_parameters (
  id SERIAL PRIMARY KEY,
  version_code VARCHAR(40) NOT NULL UNIQUE,
  reference_label VARCHAR(160) NOT NULL,
  aliq_cbs_pct NUMERIC(6, 3) NOT NULL,
  aliq_ibs_pct NUMERIC(6, 3) NOT NULL,
  default_credit_rate_pct NUMERIC(6, 3),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Carga inicial de referência editável da transição (CBS 10,40% + IBS 0,10% = 10,50%)
INSERT INTO tax_parameters (version_code, reference_label, aliq_cbs_pct, aliq_ibs_pct, default_credit_rate_pct, is_active)
VALUES ('2027.1-transicao', 'Transição 2027 — LC 214/2025 (CBS 10,40% + IBS 0,10%)', 10.400, 0.100, 10.500, TRUE)
ON CONFLICT (version_code) DO NOTHING;

-- Base estatística estritamente anonimizada (k-anonimato >= 3 via HAVING COUNT(*) >= 3)
CREATE TABLE IF NOT EXISTS anon_simulations (
  id BIGSERIAL PRIMARY KEY,
  segment VARCHAR(20) NOT NULL CHECK (segment IN ('servicos', 'varejo', 'misto')),
  diff_pct NUMERIC(8, 2) NOT NULL,
  dedup_hash CHAR(64) NOT NULL UNIQUE,
  recorded_month DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_anon_simulations_segment_month
  ON anon_simulations (segment, recorded_month);

-- Opt-in comercial separado (gravado SOMENTE quando o usuário marca o checkbox opcional)
CREATE TABLE IF NOT EXISTS marketing_optin (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(200) NOT NULL UNIQUE,
  segment VARCHAR(20) NOT NULL CHECK (segment IN ('servicos', 'varejo', 'misto')),
  consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Códigos temporários de verificação anti-robô por e-mail (sem armazenar e-mail em claro)
CREATE TABLE IF NOT EXISTS verification_codes (
  id BIGSERIAL PRIMARY KEY,
  email_hash CHAR(64) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_verification_codes_email_hash
  ON verification_codes (email_hash, expires_at);
