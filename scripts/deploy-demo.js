// Deploy Orbit Permit to Stellar testnet and run approve vs over-limit demo.
// Uses @stellar/stellar-sdk RPC (works through HTTP proxy; stellar CLI does not).
// Secrets are read from the local stellar identity files and never printed.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const StellarSdk = require('@stellar/stellar-sdk');
const { rpc, Keypair, TransactionBuilder, Networks, Operation, Contract,
        Address, nativeToScVal, scValToNative, xdr } = StellarSdk;

const RPC_URL = 'https://soroban-testnet.stellar.org';
const server = new rpc.Server(RPC_URL);
const ENDPOINT = 'https://api.example.com/weather';

function loadKey(name) {
  const toml = fs.readFileSync(path.join(os.homedir(), '.config/stellar/identity', name + '.toml'), 'utf8');
  const seed = toml.match(/seed_phrase\s*=\s*"([^"]+)"/);
  if (seed) {
    const HDWallet = require('stellar-hd-wallet').default;
    return Keypair.fromSecret(HDWallet.fromMnemonic(seed[1]).getSecret(0));
  }
  const m = toml.match(/secret_key\s*=\s*"([^"]+)"/) || toml.match(/(S[A-Z2-7]{55})/);
  return Keypair.fromSecret(m[1]);
}
async function fund(pub) {
  const r = await fetch('https://friendbot.stellar.org?addr=' + pub);
  const j = await r.json().catch(() => ({}));
  console.log('friendbot', pub.slice(0, 8), j.successful ? 'funded ' + j.hash : 'already funded / ' + (j.title || r.status));
}
async function sendAndWait(tx, signer) {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error('send error: ' + JSON.stringify(sent.errorResult));
  let got = await server.getTransaction(sent.hash);
  while (got.status === 'NOT_FOUND') {
    await new Promise(r => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash);
  }
  return { hash: sent.hash, result: got };
}
async function buildTx(pub, op) {
  const account = await server.getAccount(pub);
  return new TransactionBuilder(account, { fee: '1000000', networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(60).build();
}
async function invoke(contractId, signer, method, args) {
  const contract = new Contract(contractId);
  const tx = await buildTx(signer.publicKey(), contract.call(method, ...args));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { ok: false, simError: sim.error, tx, sim };
  const prepared = rpc.assembleTransaction(tx, sim).build();
  const { hash, result } = await sendAndWait(prepared, signer);
  let value = null;
  try { value = scValToNative(result.returnValue); } catch (e) {}
  return { ok: result.status === 'SUCCESS', hash, status: result.status, value, sim };
}

(async () => {
  const owner = loadKey('orbit-owner');
  const agent = loadKey('orbit-agent');
  console.log('owner', owner.publicKey());
  console.log('agent', agent.publicKey());
  await fund(owner.publicKey());
  await fund(agent.publicKey());

  const wasm = fs.readFileSync(path.join(__dirname, '..',
    'contracts/orbit-permit/target/wasm32v1-none/release/orbit_permit.wasm'));

  // 1. Upload WASM
  let tx = await buildTx(owner.publicKey(), Operation.uploadContractWasm({ wasm }));
  let sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error('upload sim: ' + sim.error);
  let up = await sendAndWait(rpc.assembleTransaction(tx, sim).build(), owner);
  console.log('upload result keys', Object.keys(up.result), 'returnValue:', up.result.returnValue);
  const wasmHash = scValToNative(up.result.returnValue);
  console.log('wasm uploaded tx', up.hash, up.result.status);

  // 2. Create contract instance
  const salt = crypto.randomBytes(32);
  tx = await buildTx(owner.publicKey(), Operation.createCustomContract({
    address: Address.fromString(owner.publicKey()), wasmHash, salt }));
  sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error('create sim: ' + sim.error);
  const created = await sendAndWait(rpc.assembleTransaction(tx, sim).build(), owner);
  console.log('create returnValue:', created.result.returnValue);
  const nativeAddr = scValToNative(created.result.returnValue);
  const contractId = typeof nativeAddr === 'string' ? nativeAddr : nativeAddr.toString();
  console.log('contract', contractId, 'deploy tx', created.hash, created.result.status);

  // 3. Issue permit: per-call 100, daily 150
  const issue = await invoke(contractId, owner, 'issue_permit', [
    Address.fromString(owner.publicKey()).toScVal(),
    Address.fromString(agent.publicKey()).toScVal(),
    nativeToScVal(100n, { type: 'i128' }),
    nativeToScVal(150n, { type: 'i128' }),
    nativeToScVal([ENDPOINT]),
  ]);
  console.log('issue_permit', issue.ok, issue.hash);

  // 4. Spend 1: 100 -> APPROVED
  const approveArgs = [
    Address.fromString(agent.publicKey()).toScVal(),
    nativeToScVal(ENDPOINT),
    nativeToScVal(100n, { type: 'i128' }),
  ];
  const approved = await invoke(contractId, agent, 'authorize', approveArgs);
  console.log('authorize #1 APPROVED', approved.ok, approved.hash, JSON.stringify(approved.value, (k, v) => typeof v === 'bigint' ? v.toString() : v));

  // 5. Spend 2: another 100 -> over daily cap. Simulation rejects it;
  //    submit the assembled tx anyway so the rejection lands on-chain.
  const contract = new Contract(contractId);
  const tx2 = await buildTx(agent.publicKey(), contract.call('authorize', ...approveArgs));
  const sim2 = await server.simulateTransaction(tx2);
  console.log('authorize #2 simulation error:', rpc.Api.isSimulationError(sim2) ? sim2.error : 'none');
  let rejectedHash = null, rejectedStatus = null;
  try {
    const assembled = rpc.assembleTransaction(tx2, approved.sim).build();
    const rej = await sendAndWait(assembled, agent);
    rejectedHash = rej.hash; rejectedStatus = rej.result.status;
    console.log('authorize #2 on-chain', rejectedStatus, rejectedHash);
  } catch (e) {
    console.log('authorize #2 submit failed:', e.message);
  }

  // 6. Read usage back
  const usage = await invoke(contractId, agent, 'get_usage', [
    Address.fromString(agent.publicKey()).toScVal()]);
  console.log('usage', JSON.stringify(usage.value, (k, v) => typeof v === 'bigint' ? v.toString() : v));

  const demo = {
    contract_id: contractId,
    owner: owner.publicKey(),
    agent: agent.publicKey(),
    agent_identity: 'orbit-agent',
    per_call_cap: 100, daily_cap: 150,
    endpoints: [ENDPOINT],
    deploy_tx: created.hash,
    issue_tx: issue.hash,
    approved_tx: approved.hash,
    rejected_tx: rejectedHash,
    rejected_status: rejectedStatus,
    network: 'stellar:testnet',
  };
  fs.writeFileSync(path.join(__dirname, '..', 'web/demo.json'), JSON.stringify(demo, null, 2));
  console.log(JSON.stringify(demo, null, 2));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
