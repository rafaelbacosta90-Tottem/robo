import axios from 'axios';
import { getConfig } from '../config/index.js';
import { getLogger, auditAuth } from '../utils/logger.js';

const logger = getLogger();

/**
 * Autenticação via Gov.br (selo prata/ouro com 2FA TOTP)
 * Fallback quando não há certificado A1
 * NOTA: Reaproveita session_token/cookies se fornecidos
 */
export class GovBrAuth {
  constructor() {
    this.config = getConfig().govbr;
    this.sessionToken = this.config.session_token || null;
    this.cookies = this.parseCookies(this.config.session_cookies) || {};
    this.expiresAt = null;
    this.axiosInstance = null;
  }

  parseCookies(cookieString) {
    if (!cookieString) return null;
    const cookies = {};
    for (const part of cookieString.split(';')) {
      const [name, ...valueParts] = part.trim().split('=');
      if (name && valueParts.length > 0) {
        cookies[name.trim()] = valueParts.join('=').trim();
      }
    }
    return Object.keys(cookies).length > 0 ? cookies : null;
  }

  formatCookies() {
    return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /**
   * Cria instância axios com cookies/token
   */
  createAxiosInstance() {
    const portalConfig = getConfig().portal;

    this.axiosInstance = axios.create({
      baseURL: portalConfig.base_url,
      timeout: portalConfig.request_timeout_ms || 15000,
      headers: {
        ...portalConfig.headers,
        Cookie: this.formatCookies(),
      },
      withCredentials: true,
    });

    // Interceptor para adicionar Bearer token se disponível
    this.axiosInstance.interceptors.request.use((config) => {
      if (this.sessionToken) {
        config.headers.Authorization = `Bearer ${this.sessionToken}`;
      }
      return config;
    });

    // Interceptor para capturar cookies de resposta
    this.axiosInstance.interceptors.response.use((response) => {
      const setCookie = response.headers['set-cookie'];
      if (setCookie) {
        for (const cookie of setCookie) {
          const [cookiePart] = cookie.split(';');
          const [name, value] = cookiePart.split('=');
          if (name && value) {
            this.cookies[name.trim()] = value.trim();
          }
        }
        logger.debug('Cookies de sessão atualizados');
      }
      return response;
    });

    return this.axiosInstance;
  }

  /**
   * Login completo com CPF, senha e TOTP
   */
  async login() {
    if (!this.config.enabled) {
      throw new Error('Gov.br não habilitado (govbr.enabled=false)');
    }

    if (!this.config.cpf || !this.config.password) {
      throw new Error('CPF e senha do Gov.br são obrigatórios');
    }

    // Se já tem token/cookies válidos, testar
    if (this.sessionToken || Object.keys(this.cookies).length > 0) {
      const valid = await this.validateSession();
      if (valid) {
        logger.info('Sessão Gov.br existente válida');
        return this.createAxiosInstance();
      }
      logger.info('Sessão Gov.br expirada, fazendo novo login');
    }

    // TODO: Implementar fluxo real de login Gov.br
    // O portal Gov.br usa OAuth2/OpenID Connect com múltiplos passos:
    // 1. Acessar página de login -> obter CSRF token
    // 2. POST /login com CPF -> redireciona para senha
    // 3. POST /password com senha -> redireciona para 2FA
    // 4. POST /totp com código -> obtém token de sessão
    //
    // Como o fluxo exato muda e requer engenharia reversa constante,
    // RECOMENDA-SE USAR CERTIFICADO A1 (mTLS) que é mais estável.
    //
    // Abaixo, implementação simplificada para reaproveitar token/cookies

    throw new Error(
      'Login automático Gov.br não implementado (fluxo complexo e instável). ' +
      'Use: 1) Certificado A1 (recomendado) OU 2) Forneça session_token/cookies válidos em config.local.yaml'
    );
  }

  /**
   * Valida se sessão atual ainda funciona
   */
  async validateSession() {
    if (!this.axiosInstance) {
      this.createAxiosInstance();
    }

    try {
      const portalConfig = getConfig().portal;
      const response = await this.axiosInstance.get(portalConfig.endpoints.session_status);
      return response.status === 200 && response.data?.authenticated === true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Obtém instância axios autenticada
   */
  async getAxiosInstance() {
    if (!this.axiosInstance) {
      await this.login();
    }
    return this.axiosInstance;
  }

  /**
   * Atualiza token/cookies manualmente (para uso externo)
   */
  updateSession(token, cookies) {
    if (token) this.sessionToken = token;
    if (cookies) this.cookies = { ...this.cookies, ...cookies };
    this.axiosInstance = null; // Força recriação
  }
}

let govbrInstance = null;

export async function getGovBrAuth() {
  if (!govbrInstance) {
    govbrInstance = new GovBrAuth();
    await govbrInstance.login();
  }
  return govbrInstance;
}

export function resetGovBrAuth() {
  govbrInstance = null;
}