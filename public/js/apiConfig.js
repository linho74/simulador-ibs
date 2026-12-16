'use strict';
/**
 * Resolução automática da URL base da API:
 * - Se a página estiver rodando em file:// ou em outra porta local (ex.: Live Server 5500),
 *   aponta automaticamente para http://localhost:3000.
 * - Caso contrário (servida pelo próprio Express), usa URL relativa ("").
 */
(function (global) {
  function resolverApiBaseUrl() {
    if (typeof window === 'undefined' || !window.location) return '';
    const { protocol, hostname, port } = window.location;
    if (protocol === 'file:') return 'http://localhost:3000';
    const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
    if (isLocal && port && port !== '3000') {
      return 'http://localhost:3000';
    }
    return '';
  }

  const API_BASE_URL = resolverApiBaseUrl();
  global.API_BASE_URL = API_BASE_URL;
  global.resolverApiBaseUrl = resolverApiBaseUrl;
})(typeof window !== 'undefined' ? window : globalThis);
