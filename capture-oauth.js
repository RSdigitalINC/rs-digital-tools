// capture-oauth.js
// Starts a local server on port 3000, catches the Shopify OAuth redirect,
// exchanges the code for an access token, and prints it.
//
// Run BEFORE reinstalling the app:  node capture-oauth.js

const http  = require('http');
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const SHOP          = 'jslidesnyc.myshopify.com';
const CLIENT_ID     = '70b1c76e53236a621a8dd20b029c9280';
const CLIENT_SECRET = process.env.SHOPIFY_API_SECRET;

http.createServer(async (req, res) => {
  const url  = new URL(req.url, 'http://localhost:3000');
  const code = url.searchParams.get('code');

  if (!code) {
    res.writeHead(200); res.end('Waiting for OAuth callback…');
    return;
  }

  try {
    const tokenRes = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code }),
    });
    const data = await tokenRes.json();

    if (data.access_token) {
      console.log('\n✅ Access token:\n');
      console.log(data.access_token);
      console.log('\nPaste this into wholesale-b2b.js line 9, then Ctrl+C to stop this server.\n');
      res.writeHead(200); res.end('Token captured — check your terminal.');
    } else {
      console.error('❌ No token in response:', JSON.stringify(data));
      res.writeHead(500); res.end('Token exchange failed — check terminal.');
    }
  } catch (err) {
    console.error('❌ Error:', err.message);
    res.writeHead(500); res.end('Error — check terminal.');
  }
}).listen(3000, () => {
  console.log('Listening on http://localhost:3000');
  console.log('Now uninstall the app from the store, then reinstall from your Partner dashboard.\n');
});
