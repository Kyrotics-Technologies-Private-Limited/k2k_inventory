/**
 * server/scripts/updateGheeVariantsToMl.js
 *
 * Updates Home Made Desi Cow Ghee variants' `weight` and `weightUnit`
 * from grams (`g`) to milliliters (`ml`) in Firestore.
 *
 * Usage:
 *   node server/scripts/updateGheeVariantsToMl.js testing --dry-run
 *   node server/scripts/updateGheeVariantsToMl.js testing --apply
 *   node server/scripts/updateGheeVariantsToMl.js production --apply
 *   node server/scripts/updateGheeVariantsToMl.js all --apply
 */

const path = require('path');
const fs = require('fs');
const dotenv = require(path.resolve(__dirname, '../node_modules/dotenv'));
const admin = require(path.resolve(__dirname, '../node_modules/firebase-admin'));

const TARGETS = {
  testing: 'univillage-testing-a640c',
  production: 'univillage-503009',
};

function convertWeightToMl(rawWeight) {
  if (typeof rawWeight === 'number' && Number.isFinite(rawWeight)) {
    return `${rawWeight} ml`;
  }
  const str = String(rawWeight ?? '').trim();
  if (!str) return null;
  const match = str.match(/^(\d+(?:\.\d+)?)\s*(?:g|gm|gms|gram|grams|ml)$/i);
  if (match) {
    return `${match[1]} ml`;
  }
  return str.replace(/\b(?:grams?|gms?|g)\b/gi, 'ml');
}

async function runForEnv(envName, apply) {
  const projectId = TARGETS[envName];
  const envFile = path.resolve(__dirname, `../.env.${envName}`);
  const fileSettings = fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile, 'utf8')) : {};

  const appName = `ghee-ml-${envName}`;
  let app;
  const hasServiceAccount = Boolean(fileSettings.FIREBASE_CLIENT_EMAIL && fileSettings.FIREBASE_PRIVATE_KEY);
  if (hasServiceAccount) {
    app = admin.initializeApp({
      credential: admin.credential.cert({
        projectId,
        clientEmail: fileSettings.FIREBASE_CLIENT_EMAIL,
        privateKey: fileSettings.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      }),
      projectId,
    }, appName);
  } else {
    app = admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId,
    }, appName);
  }

  const db = app.firestore();
  console.log(`\n[${envName}] Connected to Firestore project: ${projectId} (${apply ? 'APPLY' : 'DRY-RUN'})`);

  const productsSnap = await db.collection('products').get();
  let updatedCount = 0;

  for (const productDoc of productsSnap.docs) {
    const product = productDoc.data() || {};
    if (!String(product.name || '').toLowerCase().includes('ghee')) continue;

    const variantsSnap = await db.collection('products').doc(productDoc.id).collection('variants').get();
    for (const variantDoc of variantsSnap.docs) {
      const data = variantDoc.data() || {};
      const nextWeight = convertWeightToMl(data.weight);
      const nextWeightUnit = 'ml';

      if (!nextWeight) {
        console.log(`  SKIP ${productDoc.id}/${variantDoc.id} (missing weight)`);
        continue;
      }

      if (data.weight === nextWeight && data.weightUnit === nextWeightUnit) {
        console.log(`  OK   ${productDoc.id}/${variantDoc.id} already ${nextWeight} (${nextWeightUnit})`);
        continue;
      }

      console.log(`  ${apply ? 'UPDATE' : 'PLAN  '} ${productDoc.id}/${variantDoc.id}: weight "${data.weight}" -> "${nextWeight}", weightUnit "${data.weightUnit}" -> "${nextWeightUnit}"`);
      if (apply) {
        await variantDoc.ref.update({
          weight: nextWeight,
          weightUnit: nextWeightUnit,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      updatedCount += 1;
    }
  }

  console.log(`[${envName}] ${apply ? 'Updated' : 'Would update'} ${updatedCount} variant(s).`);
  await app.delete();
}

async function main() {
  const args = process.argv.slice(2);
  const envArg = (args.find((a) => !a.startsWith('--')) || '').toLowerCase();
  const apply = args.includes('--apply');

  if (!['testing', 'production', 'all', 'both'].includes(envArg)) {
    console.error('Usage: node server/scripts/updateGheeVariantsToMl.js <testing|production|all> [--dry-run|--apply]');
    process.exit(1);
  }

  const envs = envArg === 'all' || envArg === 'both' ? ['testing', 'production'] : [envArg];
  for (const envName of envs) {
    await runForEnv(envName, apply);
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
