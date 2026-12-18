/**
 * Production (Vercel) build: static demo. No backend is deployed, so
 * demoInterceptor answers API calls from a bundled snapshot of the database.
 */
export const environment = {
  apiUrl: '/api',
  demo: true,
  pythonDashboardUrl: '/python/',
};
