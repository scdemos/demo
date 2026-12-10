// The products a site plugs in: Adobe Web SDK (Analytics, Target, Experience Platform), Adobe tags
// (Launch), Journey Optimizer, Google Analytics 4 and Google Tag Manager. Each site sets them in its
// own integrations sheet (Experience Workspace: <site>/integrations, one row with url ** and a column
// per setting). The site config lists that sheet as a second bulk metadata source, so its values are
// in every page's head, read here without a request. A cloned demo gets a copy of the base demo's
// sheet and plugs in its own products by editing its copy: no code change, the base demo untouched.
//   martech-datastream  Web SDK datastream ID
//   martech-org         IMS org ID (...@AdobeOrg)
//   target-property     Target property token (optional)
//   launch-url          Adobe tags library, https://assets.adobedtm.com/... (optional)
//   ajo-surface-host    host the Journey Optimizer surfaces are named on, e.g. main--demo--scdemos.aem.live
//   ga4-measurement     GA4 measurement IDs, comma-separated (G-...)
//   gtm-containers      GTM container IDs, comma-separated (GTM-...)
// Empty means off: Web SDK needs both the datastream and the org; without a surface host Journey
// Optimizer isn't asked; without GA4 and GTM IDs Google loads nothing. A value that isn't in its
// expected form is left out, so the sheet can never load a script from anywhere else.

import { getMetadata } from './aem.js';

const FORMS = {
  'martech-datastream': /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?::[a-z0-9_-]+)?$/i,
  'martech-org': /^[0-9A-F]{24}@AdobeOrg$/i,
  'target-property': /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'launch-url': /^https:\/\/assets\.adobedtm\.com\/[A-Za-z0-9/_-]+\.min\.js$/,
  'ajo-surface-host': /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i,
  'ga4-measurement': /^G-[A-Z0-9]+$/,
  'gtm-containers': /^GTM-[A-Z0-9]+$/,
};

/** The values of a metadata column in their expected form (a comma-separated list for lists). */
function values(name, doc) {
  return getMetadata(name, doc).split(',').map((v) => v.trim()).filter((v) => FORMS[name].test(v));
}

/**
 * This page's integrations, from its metadata. `doc` for tests.
 * @returns {{datastream: string, org: string, targetProperty: string, launch: string[],
 *   ajoSurfaceHost: string, ga4: string[], gtm: string[]}}
 */
export function readIntegrations(doc = document) {
  return {
    datastream: values('martech-datastream', doc)[0] || '',
    org: values('martech-org', doc)[0] || '',
    targetProperty: values('target-property', doc)[0] || '',
    launch: values('launch-url', doc).slice(0, 1),
    ajoSurfaceHost: (values('ajo-surface-host', doc)[0] || '').toLowerCase(),
    ga4: values('ga4-measurement', doc),
    gtm: values('gtm-containers', doc),
  };
}

export const INTEGRATIONS = Object.freeze(readIntegrations());

/** Whether Web SDK (Analytics, Target, Experience Platform, Journey Optimizer) runs on this site. */
export const martechConfigured = () => !!(INTEGRATIONS.datastream && INTEGRATIONS.org);
