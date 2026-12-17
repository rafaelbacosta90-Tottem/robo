import fs from 'fs';
import path from 'path';
import https from 'https';
import forge from 'node-forge';
import { getConfig } from '../config/index.js';
import { getLogger, auditAuth } from '../utils/logger.js';

const logger = getLogger();

/**
 * Classe para gerenciar autenticação via Certificado Digital A1 (mTLS)
 * Carrega .pfx, extrai certificado e chave privada para uso com axios/https
 */
export class CertificateAuth {
  constructor() {
    this.config = getConfig().certificate;
    this.pfx = null;
    this.cert = null;
    this.key = null;
    this.ca = null;
    this.subject = null;
    this.expiresAt = null;
    this.httpsAgent = null;
  }

  /**
   * Carrega e parseia o arquivo .pfx
   */
  async load() {
    if (!this.config.path || !fs.existsSync(this.config.path)) {
      throw new Error(`Arquivo de certificado não encontrado: ${this.config.path}`);
    }

    if (!this.config.password) {
      throw new Error('Senha do certificado não configurada (certificate.password)');
    }

    const pfxBuffer = fs.readFileSync(this.config.path);

    try {
      this.pfx = forge.pkcs12.pkcs12FromAsn1(
        forge.asn1.fromDer(forge.util.createBuffer(pfxBuffer).toString('binary')),
        this.config.password
      );
    } catch (e) {
      throw new Error(`Falha ao ler .pfx (senha incorreta?): ${e.message}`);
    }

    // Extrair certificado, chave privada e CAs
    const bags = this.pfx.getBags({ bagType: forge.pki.oids.certBag });
    const certBags = bags[forge.pki.oids.certBag] || [];

    const keyBags = this.pfx.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag });
    const keyBag = keyBags[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0];

    if (certBags.length === 0) {
      throw new Error('Nenhum certificado encontrado no .pfx');
    }
    if (!keyBag) {
      throw new Error('Nenhuma chave privada encontrada no .pfx');
    }

    this.cert = certBags[0].cert;
    this.key = keyBag.key;

    // Extrair cadeia de certificação (CAs)
    this.ca = certBags.slice(1).map(b => b.cert);

    // Extrair subject (CNPJ/CPF)
    this.subject = this.extractSubject(this.cert);

    // Verificar validade
    this.expiresAt = this.cert.validity.notAfter;
    const now = new Date();
    if (now > this.expiresAt) {
      throw new Error(`Certificado expirado em ${this.expiresAt.toISOString()}`);
    }
    const daysUntilExpiry = Math.ceil((this.expiresAt - now) / (1000 * 60 * 60 * 24));
    if (daysUntilExpiry <= 30) {
      logger.warn({ daysUntilExpiry }, 'Certificado expira em breve');
    }

    // Criar agente HTTPS com mTLS
    this.createHttpsAgent();

    logger.info({
      subject: this.subject,
      expiresAt: this.expiresAt.toISOString(),
      daysUntilExpiry
    }, 'Certificado A1 carregado com sucesso');

    auditAuth({
      action: 'CERT_VALIDATION',
      method: 'certificate',
      subject: this.subject,
      success: true,
    });

    return this;
  }

  /**
   * Extrai CNPJ/CPF do subject do certificado
   */
  extractSubject(cert) {
    const subject = cert.subject;
    // Procurar CN (Common Name) ou serialNumber
    const cn = subject.getField('CN')?.[0]?.value;
    const serial = subject.getField('serialNumber')?.[0]?.value;

    // CNPJ/CPF geralmente está no serialNumber ou CN
    const cnpjCpf = serial || cn;

    if (cnpjCpf) {
      // Limpar formatação
      return cnpjCpf.replace(/[^\d]/g, '');
    }
    return 'unknown';
  }

  /**
   * Cria agente HTTPS com certificado para mTLS
   */
  createHttpsAgent() {
    // Converter certificado e chave para formato PEM (Node.js https)
    const certPem = forge.pki.certificateToPem(this.cert);
    const keyPem = forge.pki.privateKeyToPem(this.key);
    const caPems = this.ca.map(c => forge.pki.certificateToPem(c));

    this.httpsAgent = new https.Agent({
      cert: certPem,
      key: keyPem,
      ca: caPems,
      // Verificar certificado do servidor
      rejectUnauthorized: true,
      // Manter conexões vivas
      keepAlive: true,
      keepAliveMsecs: 30000,
      maxSockets: 10,
    });

    return this.httpsAgent;
  }

  /**
   * Retorna agente HTTPS para uso com axios
   */
  getHttpsAgent() {
    if (!this.httpsAgent) {
      throw new Error('Certificado não carregado. Chame load() primeiro.');
    }
    return this.httpsAgent;
  }

  /**
   * Obtém dados do certificado para exibição
   */
  getInfo() {
    if (!this.cert) return null;

    return {
      subject: this.subject,
      issuer: this.cert.issuer?.attributes?.map(a => `${a.name}=${a.value}`).join(', '),
      validFrom: this.cert.validity.notBefore.toISOString(),
      validTo: this.cert.validity.notAfter.toISOString(),
      daysUntilExpiry: Math.ceil((this.expiresAt - new Date()) / (1000 * 60 * 60 * 24)),
      serialNumber: this.cert.serialNumber,
      fingerprint: forge.md.sha1.create().update(forge.asn1.toDer(forge.pki.certificateToAsn1(this.cert)).getBytes()).digest().toHex(),
    };
  }

  /**
   * Verifica se certificado ainda é válido
   */
  isValid() {
    return this.cert && new Date() < this.expiresAt;
  }
}

/**
 * Singleton para gerenciar instância do certificado
 */
let certificateInstance = null;

export async function getCertificateAuth() {
  if (!certificateInstance) {
    certificateInstance = new CertificateAuth();
    await certificateInstance.load();
  }
  return certificateInstance;
}

export function resetCertificateAuth() {
  certificateInstance = null;
}