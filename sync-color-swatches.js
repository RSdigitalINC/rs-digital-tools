// sync-color-swatches.js
// npm install node-vibrant node-fetch sharp

const { Vibrant } = require('node-vibrant/node');
const sharp       = require('sharp');
const fs          = require('fs');
const fetch       = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const SHOP    = 'jslidesnyc.myshopify.com';
const TOKEN   = process.env.SHOPIFY_ACCESS_TOKEN;
const API     = `https://${SHOP}/admin/api/2024-10/graphql.json`;
const HEADERS = {
  'Content-Type': 'application/json',
  'X-Shopify-Access-Token': TOKEN,
};

// ─── Fetch all active products ───────────────────────────────────────────────
async function fetchAllProducts() {
  let products = [];
  let cursor   = null;
  let hasNext  = true;

  while (hasNext) {
    const query = `{
      products(first: 100${cursor ? `, after: "${cursor}"` : ''}, query: "status:active") {
        edges {
          cursor
          node {
            id
            title
            handle
            featuredImage { url }
            options { id name values }
            onlineStoreUrl
          }
        }
        pageInfo { hasNextPage }
      }
    }`;

    const res  = await fetch(API, { method: 'POST', headers: HEADERS, body: JSON.stringify({ query }) });
    const data = await res.json();

    if (!data.data) {
      console.error('❌ Unexpected response:', JSON.stringify(data));
      process.exit(1);
    }

    const edges = data.data.products.edges;

    for (const edge of edges) {
      if (edge.node.onlineStoreUrl) {
        products.push(edge.node);
      }
    }

    if (edges.length > 0) {
      cursor = edges[edges.length - 1].cursor;
    }

    hasNext = data.data.products.pageInfo.hasNextPage;
  }

  return products;
}

// ─── Extract dominant color from shoe body area ──────────────────────────────
async function getDominantHex(imageUrl) {
  try {
    const res    = await fetch(imageUrl);
    const buffer = Buffer.from(await res.arrayBuffer());

    const meta   = await sharp(buffer).metadata();
    const width  = meta.width;
    const height = meta.height;

    const cropTop  = Math.floor(height * 0.35);
    const cropH    = Math.floor(height * 0.77) - cropTop;
    const cropLeft = Math.floor(width * 0.10);
    const cropW    = Math.floor(width * 0.80);

    const cropped = await sharp(buffer)
      .extract({ left: cropLeft, top: cropTop, width: cropW, height: cropH })
      .toBuffer();

    const palette = await Vibrant.from(cropped).getPalette();
    const swatch  = palette.Vibrant || palette.DarkVibrant || palette.LightVibrant || palette.Muted;
    return swatch ? swatch.hex : null;

  } catch (e) {
    console.warn(`  ⚠️  Color extract failed: ${e.message}`);
    return null;
  }
}

// ─── Rename "Shoe size" option to "Size" ─────────────────────────────────────
async function fixShoeSizeOption(product) {
  const opt = product.options.find(o => o.name.toLowerCase() === 'shoe size');
  if (!opt) return;

  const mutation = `
    mutation productOptionUpdate($productId: ID!, $option: OptionUpdateInput!) {
      productOptionUpdate(productId: $productId, option: $option) {
        product { id }
        userErrors { field message }
      }
    }
  `;

  const res  = await fetch(API, { method: 'POST', headers: HEADERS, body: JSON.stringify({ query: mutation, variables: { productId: product.id, option: { id: opt.id, name: 'Size' } } }) });
  const data = await res.json();
  if (data.errors?.length) {
    console.error(`  ❌ Failed to rename option for "${product.handle}":`, data.errors[0].message);
  } else if (data.data?.productOptionUpdate?.userErrors?.length) {
    console.error(`  ❌ Failed to rename option for "${product.handle}":`, data.data.productOptionUpdate.userErrors);
  } else {
    console.log(`   🔧 Renamed "Shoe size" → "Size" for "${product.handle}"`);
    opt.name = 'Size';
  }
}

// ─── Write metafields ────────────────────────────────────────────────────────
async function setMetafields(productId, metafields) {
  const mutation = `
    mutation metafieldsSet($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id key namespace value }
        userErrors  { field message }
      }
    }
  `;

  const variables = {
    metafields: metafields.map(m => ({
      ownerId:   productId,
      namespace: m.namespace,
      key:       m.key,
      value:     m.value,
      type:      m.type,
    })),
  };

  const res    = await fetch(API, { method: 'POST', headers: HEADERS, body: JSON.stringify({ query: mutation, variables }) });
  const data   = await res.json();
  const errors = data.data?.metafieldsSet?.userErrors;
  if (errors?.length) console.error(`  ❌ Errors:`, errors);
}

// ─── Main ────────────────────────────────────────────────────────────────────
async function main() {
  console.log('📦 Fetching all active products...');
  const products = await fetchAllProducts();
  console.log(`   Found ${products.length} products\n`);

  // Group by exact title
  const groups = {};
  for (const p of products) {
    if (!groups[p.title]) groups[p.title] = [];
    groups[p.title].push(p);
  }

  // Fix any products with "Shoe size" option before grouping
  const shoeSizeProducts = products.filter(p => p.options.some(o => o.name.toLowerCase() === 'shoe size'));
  if (shoeSizeProducts.length > 0) {
    console.log(`🔧 Fixing "Shoe size" → "Size" on ${shoeSizeProducts.length} products...`);
    for (const p of shoeSizeProducts) await fixShoeSizeOption(p);
    console.log('');
  }

  const linkedGroups = Object.entries(groups).filter(([title, g]) => g.length > 1);
  console.log(`🔗 ${linkedGroups.length} product groups to link\n`);

  if (linkedGroups.length === 0) {
    console.log('⚠️  No matching product groups found.');
    return;
  }

  for (const [title, group] of linkedGroups) {
    console.log(`🎨 "${title}" — ${group.length} variants`);

    // Debug — show all handles and colors in this group
    console.log(`   Full group handles: ${group.map(p => p.handle).join(', ')}`);
    console.log(`   Full group colors:  ${group.map(p => p.options.find(o => o.name.toLowerCase() === 'color')?.values[0] || 'NO COLOR').join(', ')}`);

    // Deduplicate by color label — keep only first product per unique color, skip products with no image
    const seen        = new Set();
    const uniqueGroup = group.filter(p => {
      if (!p.featuredImage?.url) {
        console.log(`   ⚠️  Skipping "${p.handle}" — no image`);
        return false;
      }
      const label = p.options
        .find(o => o.name.toLowerCase() === 'color')
        ?.values[0] || p.handle;
      if (seen.has(label)) {
        console.log(`   ⚠️  Skipping duplicate color "${label}" — handle: ${p.handle}`);
        return false;
      }
      seen.add(label);
      return true;
    });

    console.log(`   Unique group after dedup: ${uniqueGroup.map(p => p.handle).join(', ')}\n`);

    const siblingHandles = uniqueGroup.map(p => p.handle);

    for (const product of uniqueGroup) {
      const colorLabel = product.options
        .find(o => o.name.toLowerCase() === 'color')
        ?.values[0] || '';

      const imageUrl = product.featuredImage.url;
      console.log(`   → Extracting color for "${colorLabel}"...`);
      const colorHex = await getDominantHex(imageUrl);
      console.log(`     Hex: ${colorHex ?? 'n/a'}`);

      await setMetafields(product.id, [
        { namespace: 'custom', key: 'color_hex',      value: colorHex || '#cccccc',          type: 'single_line_text_field' },
        { namespace: 'custom', key: 'color_label',    value: colorLabel,                     type: 'single_line_text_field' },
        { namespace: 'custom', key: 'color_siblings', value: JSON.stringify(siblingHandles), type: 'json'                   },
      ]);

      console.log(`   ✅ Done — "${colorLabel}"`);
    }
    console.log('');
  }

  console.log('🎉 All done!');
}

main().catch(console.error);