// wholesale-b2b.js
// Finds all orders tagged "wholesale", tags those customers, then creates a
// Shopify Company (name from shipping address company field) with the customer
// wired in as the owner contact and Net 30 payment terms on the location.
//
// Run: node wholesale-b2b.js

const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const SHOP    = 'jslidesnyc.myshopify.com';
const TOKEN   = process.env.SHOPIFY_ACCESS_TOKEN;
const VERSION = '2024-10';
const REST    = `https://${SHOP}/admin/api/${VERSION}`;
const GQL     = `https://${SHOP}/admin/api/${VERSION}/graphql.json`;
const HEADERS = { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': TOKEN };

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── GraphQL helper ────────────────────────────────────────────────────────────

async function graphql(query, variables = {}) {
  const res  = await fetch(GQL, {
    method:  'POST',
    headers: HEADERS,
    body:    JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors.map(e => e.message).join('; '));
  return json.data;
}

// ── Step 1: Net 30 template ID via GraphQL ────────────────────────────────────

async function fetchNet30TemplateId() {
  const data = await graphql(`{
    paymentTermsTemplates {
      id
      name
      dueInDays
    }
  }`);
  const net30 = data.paymentTermsTemplates?.find(t => t.dueInDays === 30);
  if (!net30) throw new Error('Net 30 payment terms template not found in this store');
  return net30.id; // GID e.g. gid://shopify/PaymentTermsTemplate/6
}

// ── Step 2: Customers tagged "wholesale" (REST, paginated) ───────────────────

async function fetchWholesaleCustomerIds() {
  const ids = new Set();
  let url = `${REST}/customers.json?tag=wholesale&limit=250&fields=id`;
  while (url) {
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`Fetch customers → ${res.status}: ${await res.text()}`);
    const data = await res.json();
    for (const customer of data.customers) ids.add(customer.id);
    const link  = res.headers.get('link') ?? '';
    const match = link.match(/<([^>]+)>;\s*rel="next"/);
    url = match ? match[1] : null;
  }
  return ids;
}

// ── Step 3: Per-customer helpers ─────────────────────────────────────────────

async function fetchCustomer(id) {
  const res = await fetch(`${REST}/customers/${id}.json`, { headers: HEADERS });
  if (!res.ok) throw new Error(`Fetch customer ${id} → ${res.status}`);
  return (await res.json()).customer;
}

async function tagCustomer(customer) {
  const existing = customer.tags
    ? customer.tags.split(',').map(t => t.trim()).filter(Boolean)
    : [];
  if (existing.includes('wholesale')) return;
  existing.push('wholesale');
  const res = await fetch(`${REST}/customers/${customer.id}.json`, {
    method:  'PUT',
    headers: HEADERS,
    body:    JSON.stringify({ customer: { id: customer.id, tags: existing.join(', ') } }),
  });
  if (!res.ok) throw new Error(`Tag customer → ${res.status}: ${await res.text()}`);
}

async function createCompany(name, customerId) {
  const data = await graphql(`
    mutation companyCreate($input: CompanyInput!) {
      companyCreate(input: $input) {
        company { id name }
        userErrors { field message }
      }
    }
  `, {
    input: { name, externalId: `wholesale-customer-${customerId}` },
  });
  const errs = data.companyCreate.userErrors;
  if (errs.length) throw new Error(errs.map(e => `${e.field}: ${e.message}`).join('; '));
  return data.companyCreate.company;
}

async function createLocation(companyId, addr, net30TemplateId) {
  const data = await graphql(`
    mutation companyLocationCreate($companyId: ID!, $input: CompanyLocationInput!) {
      companyLocationCreate(companyId: $companyId, input: $input) {
        companyLocation { id name }
        userErrors { field message }
      }
    }
  `, {
    companyId,
    input: {
      name:                 'Main Location',
      shippingAddress: {
        address1:     addr.address1      ?? '',
        address2:     addr.address2      ?? '',
        city:         addr.city          ?? '',
        provinceCode: addr.province_code ?? '',
        zip:          addr.zip           ?? '',
        countryCode:  addr.country_code  ?? '',
        phone:        addr.phone         ?? '',
      },
      billingSameAsShipping: true,
      paymentTerms: { paymentTermsTemplateId: net30TemplateId },
    },
  });
  const errs = data.companyLocationCreate.userErrors;
  if (errs.length) throw new Error(errs.map(e => `${e.field}: ${e.message}`).join('; '));
  return data.companyLocationCreate.companyLocation;
}

async function createContact(companyId, customerId) {
  const customerGid = `gid://shopify/Customer/${customerId}`;
  const data = await graphql(`
    mutation companyContactCreate($companyId: ID!, $input: CompanyContactInput!) {
      companyContactCreate(companyId: $companyId, input: $input) {
        companyContact { id }
        userErrors { field message }
      }
    }
  `, {
    companyId,
    input: { customerId: customerGid },
  });
  const errs = data.companyContactCreate.userErrors;
  if (errs.length) throw new Error(errs.map(e => `${e.field}: ${e.message}`).join('; '));
  return data.companyContactCreate.companyContact;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('🔍 Fetching Net 30 payment terms template...');
  const net30TemplateId = await fetchNet30TemplateId();
  console.log(`   ✅ Net 30 template id: ${net30TemplateId}\n`);

  console.log('📦 Fetching customers tagged "wholesale"...');
  const customerIds = await fetchWholesaleCustomerIds();
  console.log(`   Found ${customerIds.size} customers\n`);

  if (customerIds.size === 0) {
    console.log('⚠️  No wholesale-tagged orders found. Nothing to do.');
    return;
  }

  let success = 0, failed = 0;
  const ids = [...customerIds];

  for (let i = 0; i < ids.length; i++) {
    const customerId = ids[i];
    const prefix = `[${i + 1}/${ids.length}]`;
    try {
      const customer = await fetchCustomer(customerId);
      const addr = customer.default_address ?? {};

      const companyName =
        addr.company?.trim() ||
        `${customer.first_name ?? ''} ${customer.last_name ?? ''}`.trim() ||
        customer.email;

      await tagCustomer(customer);

      const company = await createCompany(companyName, customerId);
      await createLocation(company.id, addr, net30TemplateId);
      await createContact(company.id, customerId);

      console.log(`${prefix} ✅ ${companyName} (${customer.email})`);
      success++;
    } catch (err) {
      console.error(`${prefix} ❌ customer ${customerId}: ${err.message}`);
      failed++;
    }

    await sleep(500);
  }

  console.log(`\n✅ Created: ${success} | ❌ Failed: ${failed}`);
}

main().catch(console.error);
