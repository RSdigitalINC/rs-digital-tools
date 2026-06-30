// push_product_details.js
// Place this file in your "RS Digital Tools" folder alongside sync-color-swatches.js
// Run: node push_product_details.js

const fs    = require('fs');
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const SHOP  = 'jslidesnyc.myshopify.com';              // ← change to target store
const TOKEN = process.env.SHOPIFY_ACCESS_TOKEN;    // ← set via env var
const API   = `https://${SHOP}/admin/api/2024-10/graphql.json`;
const CSV   = 'shopify_import_FW26.csv';        // ← place CSV in same folder

// ---------------------------------------------------------------------------
// Parse <ul><li> HTML → Shopify rich_text_field JSON schema
// ---------------------------------------------------------------------------
function buildRichText(html) {
  const items = [];
  const liRegex = /<li[^>]*>(.*?)<\/li>/gi;
  let match;
  while ((match = liRegex.exec(html)) !== null) {
    const text = match[1].replace(/<[^>]+>/g, '').trim();
    if (text) {
      items.push({
        type: 'list-item',
        children: [{ type: 'text', value: text }]
      });
    }
  }
  if (!items.length) return null;
  return JSON.stringify({
    type: 'root',
    children: [{ type: 'list', listType: 'unordered', children: items }]
  });
}

// ---------------------------------------------------------------------------
// Minimal CSV parser (handles quoted fields with commas and embedded newlines)
// ---------------------------------------------------------------------------
function parseCSV(text) {
  const rows = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const row = [];
    while (i < len) {
      if (text[i] === '"') {
        i++;
        let field = '';
        while (i < len) {
          if (text[i] === '"' && text[i + 1] === '"') { field += '"'; i += 2; }
          else if (text[i] === '"') { i++; break; }
          else { field += text[i++]; }
        }
        row.push(field);
        if (text[i] === ',') i++;
        else break;
      } else {
        let field = '';
        while (i < len && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') {
          field += text[i++];
        }
        row.push(field.trim());
        if (text[i] === ',') i++;
        else break;
      }
    }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    if (row.length > 0 && !(row.length === 1 && row[0] === '')) rows.push(row);
  }

  const headers = rows[0];
  return rows.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = row[idx] || ''; });
    return obj;
  });
}

// ---------------------------------------------------------------------------
// GraphQL helpers
// ---------------------------------------------------------------------------
async function graphql(query, variables = {}) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': TOKEN },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function getProductIdByHandle(handle) {
  const data = await graphql(`
    query getProduct($handle: String!) {
      productByHandle(handle: $handle) { id }
    }
  `, { handle });
  return data.productByHandle?.id || null;
}

async function setMetafield(productId, value) {
  const data = await graphql(`
    mutation updateProduct($input: ProductInput!) {
      productUpdate(input: $input) {
        product { id }
        userErrors { field message }
      }
    }
  `, {
    input: {
      id: productId,
      metafields: [{
        namespace: 'custom',
        key: 'product_details',
        type: 'rich_text_field',
        value,
      }],
    },
  });
  const errors = data.productUpdate.userErrors;
  if (errors.length) throw new Error(JSON.stringify(errors));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  if (!fs.existsSync(CSV)) {
    console.error(`❌ CSV not found: ${CSV}`);
    console.error('Place products_metafield_details.csv in the same folder as this script.');
    process.exit(1);
  }

  const rows = parseCSV(fs.readFileSync(CSV, 'utf8'));
  const metafieldCol = Object.keys(rows[0]).find(k => k.includes('custom.product_details'));

  if (!metafieldCol) {
    console.error('❌ Could not find product_details column in CSV');
    process.exit(1);
  }

  // Collect one entry per handle that has a metafield value
  const products = {};
  for (const row of rows) {
    const handle = row['Handle'];
    const html   = row[metafieldCol];
    if (handle && html && html.trim() && !products[handle]) {
      products[handle] = html.trim();
    }
  }

  const handles = Object.keys(products);
  console.log(`📦 Found ${handles.length} products to update\n`);

  let success = 0, failed = 0;

  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    try {
      const richText = buildRichText(products[handle]);
      if (!richText) {
        console.warn(`[${i + 1}/${handles.length}] ⚠️  SKIP ${handle} — no list items`);
        continue;
      }
      const productId = await getProductIdByHandle(handle);
      if (!productId) {
        console.warn(`[${i + 1}/${handles.length}] ⚠️  NOT FOUND ${handle}`);
        failed++;
        continue;
      }
      await setMetafield(productId, richText);
      console.log(`[${i + 1}/${handles.length}] ✅ ${handle}`);
      success++;
    } catch (err) {
      console.error(`[${i + 1}/${handles.length}] ❌ ${handle}: ${err.message}`);
      failed++;
    }
    await sleep(500);
  }

  console.log(`\n✅ Success: ${success} | ❌ Failed: ${failed}`);
}

main().catch(console.error);
