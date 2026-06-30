const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const SHOP          = 'jslidesnyc.myshopify.com'; // ← fill in
const CLIENT_ID     = '70b1c76e53236a621a8dd20b029c9280';
const CLIENT_SECRET = process.env.SHOPIFY_API_SECRET;
const CODE          = '1a9faea5517875567bf489c2e7922cac'; // ← paste the code from the URL

async function main() {
  const res = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code: CODE }),
  });
  const data = await res.json();
  console.log('✅ Access Token:', data.access_token);
}

main().catch(console.error);