// Demo paid API (x402 style) guarded by the Orbit Permit contract.
// GET /api/weather?amount=100
//   -> asks the Orbit Permit contract to authorize the agent's spend
//   -> APPROVED: returns the weather report + tx hash
//   -> OVER LIMIT: contract rejects on-chain, API returns HTTP 402 + tx hash
// The agent identity and contract id come from web/demo.json (written by demo.sh).
// No facilitator key needed for the permit check itself; payment settlement
// via an x402 facilitator (x402.org, no auth) is the documented next step.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const demo = JSON.parse(fs.readFileSync(path.join(root, 'web/demo.json'), 'utf8'));
const stellar = process.env.STELLAR_BIN || 'stellar';

function authorize(amount) {
  try {
    const out = execFileSync(stellar, [
      'contract', 'invoke', '--id', demo.contract_id,
      '--source-account', demo.agent_identity, '--network', 'testnet', '--',
      'authorize', '--agent', demo.agent,
      '--endpoint', demo.endpoints[0], '--amount', String(amount),
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out: out.trim() };
  } catch (e) {
    return { ok: false, out: String(e.stderr || e.stdout || e.message) };
  }
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname !== '/api/weather') {
    res.statusCode = 404; return res.end(JSON.stringify({ error: 'not found' }));
  }
  const amount = Number(url.searchParams.get('amount') || 100);
  const result = authorize(amount);
  if (result.ok) {
    res.end(JSON.stringify({
      stamp: 'APPROVED on-chain',
      weather: 'Clear skies over the permit office, 27°C, light orbital winds.',
      amount, contract: demo.contract_id, detail: result.out,
    }));
  } else {
    res.statusCode = 402;
    res.end(JSON.stringify({
      stamp: 'OVER LIMIT — refused by contract',
      error: 'Payment Required — Orbit Permit refused this spend on-chain.',
      amount, contract: demo.contract_id, detail: result.out.slice(-600),
    }));
  }
}).listen(8402, () => console.log('Paid API on http://localhost:8402/api/weather?amount=100'));
