import { INTEGRATIONS } from './integrations.js';

export const AJO_CONFIG = {
  // Journey Optimizer code-based channel configurations name pages on this host: the site's
  // ajo-surface-host (integrations.js). Every host the site runs on (localhost, .aem.page, .aem.live,
  // its own domain) asks for the same surfaces, so one channel configuration covers preview and
  // production. Without it, Journey Optimizer isn't asked.
  surfaceHost: INTEGRATIONS.ajoSurfaceHost,
  // Longest the first section waits for Journey Optimizer before the authored content shows.
  timeout: 1500,
};
