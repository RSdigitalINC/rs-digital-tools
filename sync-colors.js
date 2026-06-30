import { Vibrant } from "node-vibrant/node";
import sharp from "sharp";

// ─── Fetch all active products ────────────────────────────────────────────────
async function fetchAllProducts(shop, token) {
  const API = `https://${shop}/admin/api/2024-10/graphql.json`;
  const HEADERS = {
    "Content-Type": "application/json",
    "X-Shopify-Access-Token": token,
  };

  let products = [];
  let cursor = null;
  let hasNext = true;

  while (hasNext) {
    const query = `{
      products(first: 100${cursor ? `, after: "${cursor}"` : ""}, query: "status:active") {
        edges {
          cursor
          node {
            id
            title
            handle
            featuredImage { url }
            options { id name values }
            onlineStoreUrl
            colorHex: metafield(namespace: "custom", key: "color_hex") { value }
          }
        }
        pageInfo { hasNextPage }
      }
    }`;

    const res = await fetch(API, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ query }),
    });
    const data = await res.json();

    if (!data.data) {
      throw new Error(`Unexpected Shopify response: ${JSON.stringify(data)}`);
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

// ─── Extract dominant color from shoe body area ───────────────────────────────
async function getDominantHex(imageUrl) {
  try {
    const res = await fetch(imageUrl);
    const buffer = Buffer.from(await res.arrayBuffer());

    const meta = await sharp(buffer).metadata();
    const width = meta.width;
    const height = meta.height;

    const cropTop = Math.floor(height * 0.35);
    const cropH = Math.floor(height * 0.77) - cropTop;
    const cropLeft = Math.floor(width * 0.1);
    const cropW = Math.floor(width * 0.8);

    const cropped = await sharp(buffer)
      .extract({ left: cropLeft, top: cropTop, width: cropW, height: cropH })
      .toBuffer();

    const palette = await Vibrant.from(cropped).getPalette();
    const swatch =
      palette.Vibrant ||
      palette.DarkVibrant ||
      palette.LightVibrant ||
      palette.Muted;
    return swatch ? swatch.hex : null;
  } catch (e) {
    console.warn(`  ⚠️  Color extract failed: ${e.message}`);
    return null;
  }
}

// ─── Rename "Shoe size" option to "Size" ─────────────────────────────────────
async function fixShoeSizeOption(shop, token, product) {
  const API = `https://${shop}/admin/api/2024-10/graphql.json`;
  const HEADERS = {
    "Content-Type": "application/json",
    "X-Shopify-Access-Token": token,
  };

  const opt = product.options.find(
    (o) => o.name.toLowerCase() === "shoe size"
  );
  if (!opt) return;

  const mutation = `
    mutation productOptionUpdate($productId: ID!, $option: OptionUpdateInput!) {
      productOptionUpdate(productId: $productId, option: $option) {
        product { id }
        userErrors { field message }
      }
    }
  `;

  const res = await fetch(API, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      query: mutation,
      variables: { productId: product.id, option: { id: opt.id, name: "Size" } },
    }),
  });
  const data = await res.json();

  if (data.errors?.length) {
    console.error(`  ❌ Failed to rename option for "${product.handle}":`, data.errors[0].message);
  } else if (data.data?.productOptionUpdate?.userErrors?.length) {
    console.error(`  ❌ Failed to rename option for "${product.handle}":`, data.data.productOptionUpdate.userErrors);
  } else {
    opt.name = "Size";
  }
}

// ─── Write metafields ─────────────────────────────────────────────────────────
async function setMetafields(shop, token, productId, metafields) {
  const API = `https://${shop}/admin/api/2024-10/graphql.json`;
  const HEADERS = {
    "Content-Type": "application/json",
    "X-Shopify-Access-Token": token,
  };

  const mutation = `
    mutation metafieldsSet($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id key namespace value }
        userErrors  { field message }
      }
    }
  `;

  const variables = {
    metafields: metafields.map((m) => ({
      ownerId: productId,
      namespace: m.namespace,
      key: m.key,
      value: m.value,
      type: m.type,
    })),
  };

  const res = await fetch(API, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ query: mutation, variables }),
  });
  const data = await res.json();
  const errors = data.data?.metafieldsSet?.userErrors;
  if (errors?.length) console.error(`  ❌ Metafield errors:`, errors);
}

// ─── Run tasks with limited concurrency ──────────────────────────────────────
async function parallel(tasks, concurrency = 5) {
  let index = 0;
  let completed = 0;
  await new Promise((resolve, reject) => {
    function next() {
      if (index >= tasks.length) {
        if (completed === tasks.length) resolve();
        return;
      }
      const task = tasks[index++];
      task()
        .then(() => { completed++; next(); if (completed === tasks.length) resolve(); })
        .catch(reject);
    }
    for (let i = 0; i < Math.min(concurrency, tasks.length); i++) next();
  });
}

// ─── Main sync function ───────────────────────────────────────────────────────
export async function runColorSync(shop, token, force = false) {
  const products = await fetchAllProducts(shop, token);

  // Group by exact title
  const groups = {};
  for (const p of products) {
    if (!groups[p.title]) groups[p.title] = [];
    groups[p.title].push(p);
  }

  // Fix any products with "Shoe size" option
  const shoeSizeProducts = products.filter((p) =>
    p.options.some((o) => o.name.toLowerCase() === "shoe size")
  );
  for (const p of shoeSizeProducts) {
    await fixShoeSizeOption(shop, token, p);
  }

  const linkedGroups = Object.entries(groups).filter(([, g]) => g.length > 1);

  if (linkedGroups.length === 0) {
    return { updated: 0, groups: 0 };
  }

  // Build a flat list of all products to process across all groups
  const workItems = [];
  for (const [, group] of linkedGroups) {
    const seen = new Set();
    const uniqueGroup = group.filter((p) => {
      if (!p.featuredImage?.url) return false;
      const label =
        p.options.find((o) => o.name.toLowerCase() === "color")?.values[0] ||
        p.handle;
      if (seen.has(label)) return false;
      seen.add(label);
      // Skip if already synced and not forcing
      if (!force && p.colorHex?.value) return false;
      return true;
    });

    const siblingHandles = uniqueGroup.map((p) => p.handle);

    for (const product of uniqueGroup) {
      workItems.push({ product, siblingHandles });
    }
  }

  let updatedCount = 0;
  const totalItems = workItems.length;

  // Process 5 products at a time
  await parallel(
    workItems.map(({ product, siblingHandles }) => async () => {
      const colorLabel =
        product.options.find((o) => o.name.toLowerCase() === "color")
          ?.values[0] || "";

      const colorHex = await getDominantHex(product.featuredImage.url);

      await setMetafields(shop, token, product.id, [
        {
          namespace: "custom",
          key: "color_hex",
          value: colorHex || "#cccccc",
          type: "single_line_text_field",
        },
        {
          namespace: "custom",
          key: "color_label",
          value: colorLabel,
          type: "single_line_text_field",
        },
        {
          namespace: "custom",
          key: "color_siblings",
          value: JSON.stringify(siblingHandles),
          type: "json",
        },
      ]);

      updatedCount++;
    }),
    5
  );

  return { updated: updatedCount, groups: linkedGroups.length, skipped: workItems.length - totalItems };
}
