const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { parse } = require('dotenv');
const {
  canonicalWarehouseVariantsJson,
  assertWarehouseVariantsMatch,
} = require('../services/warehouseVariantMapping');

const PROJECTS = Object.freeze({
  testing: 'univillage-testing-a640c',
  production: 'univillage-503009',
});

const FORBIDDEN_PLAIN_SECRETS = new Set([
  'MEMBERSHIP_COUPON_ENCRYPTION_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_PRIVATE_KEY_ID',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'RAZORPAY_WEBHOOK_SECRETS',
  'ASSISTED_INTERNAL_SECRET',
  'ASSISTED_INTERNAL_SECRETS',
]);

function buildCloudRunEnv(mode, {
  serverDir = path.join(__dirname, '..'),
  processEnv = process.env,
  frontendUrlOverride = null,
  peerWarehouseVariants = null,
} = {}) {
  if (!Object.hasOwn(PROJECTS, mode)) {
    throw new Error('Select testing or production.');
  }
  const project = PROJECTS[mode];
  const envFile = path.join(serverDir, `.env.${mode}`);
  const exampleFile = `${envFile}.example`;
  const defaults = existsSync(exampleFile) ? parse(readFileSync(exampleFile, 'utf8')) : {};
  const fileSettings = existsSync(envFile) ? parse(readFileSync(envFile, 'utf8')) : {};
  // Testing may stage WAREHOUSE_VARIANTS in .env.warehouse.testing.local; production never reads testing files.
  const stagedWarehouse = mode === 'testing' && !fileSettings.WAREHOUSE_VARIANTS
    ? (() => {
        const stagedPath = path.join(serverDir, '.env.warehouse.testing.local');
        return existsSync(stagedPath) ? parse(readFileSync(stagedPath, 'utf8')) : {};
      })()
    : {};

  const settings = {
    ...defaults,
    ...stagedWarehouse,
    ...fileSettings,
    ...(processEnv.WAREHOUSE_VARIANTS && !fileSettings.WAREHOUSE_VARIANTS
      ? { WAREHOUSE_VARIANTS: processEnv.WAREHOUSE_VARIANTS }
      : {}),
  };

  if ((settings.APP_ENV || mode) !== mode) {
    throw new Error(`APP_ENV must match ${mode}.`);
  }
  if ((settings.FIREBASE_PROJECT_ID || project) !== project) {
    throw new Error(`FIREBASE_PROJECT_ID must match ${project}.`);
  }

  const buckets = [`${project}.firebasestorage.app`, `${project}.appspot.com`];
  const bucket = settings.FIREBASE_STORAGE_BUCKET || buckets[0];
  if (!buckets.includes(bucket)) {
    throw new Error(`FIREBASE_STORAGE_BUCKET must belong to ${project}.`);
  }

  const warehouseVariants = canonicalWarehouseVariantsJson(settings.WAREHOUSE_VARIANTS);
  if (peerWarehouseVariants !== null && peerWarehouseVariants !== undefined) {
    assertWarehouseVariantsMatch(warehouseVariants, peerWarehouseVariants);
  }

  const frontendUrl = frontendUrlOverride || (mode === 'testing'
    ? 'https://univillage-inventory-testing.web.app'
    : settings.FRONTEND_URL);
  if (!frontendUrl) {
    throw new Error(`FRONTEND_URL is required for ${mode}.`);
  }

  const env = {
    NODE_ENV: 'production',
    APP_ENV: mode,
    FIREBASE_PROJECT_ID: project,
    FIREBASE_STORAGE_BUCKET: bucket,
    FRONTEND_URL: frontendUrl,
    WAREHOUSE_VARIANTS: warehouseVariants,
  };
  if (settings.ALLOWED_ORIGINS) {
    env.ALLOWED_ORIGINS = settings.ALLOWED_ORIGINS;
  }
  const explicitStorefrontUrl = fileSettings.STOREFRONT_API_URL || processEnv.STOREFRONT_API_URL;
  if (explicitStorefrontUrl) {
    const parsed = new URL(explicitStorefrontUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
      throw new Error(`Cloud Run STOREFRONT_API_URL for ${mode} must be a non-local HTTPS URL.`);
    }
    env.STOREFRONT_API_URL = parsed.origin;
  } else if (mode === 'testing') {
    env.STOREFRONT_API_URL = 'https://k2k-storefront-api-42827689186.us-central1.run.app';
  }

  for (const key of Object.keys(env)) {
    if (FORBIDDEN_PLAIN_SECRETS.has(key)) {
      throw new Error(`Refusing to serialize secret variable ${key} into --update-env-vars.`);
    }
  }
  return { '--update-env-vars': env };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const mode = args[0];
  let frontendUrlOverride = null;
  let peerWarehouseVariants = null;
  for (let i = 1; i < args.length; i += 1) {
    if (args[i] === '--frontend-url' && args[i + 1]) {
      frontendUrlOverride = args[++i];
    } else if (args[i] === '--peer-warehouse-variants' && args[i + 1]) {
      peerWarehouseVariants = args[++i];
    }
  }
  const payload = buildCloudRunEnv(mode, { frontendUrlOverride, peerWarehouseVariants });
  process.stdout.write(JSON.stringify(payload));
}

module.exports = { buildCloudRunEnv, PROJECTS, FORBIDDEN_PLAIN_SECRETS };
