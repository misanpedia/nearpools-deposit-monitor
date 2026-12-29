// Background monitor for NEAR Pools automatic on-chain deposits.
// Runs on a GitHub Actions schedule. Fetches recent treasury transfers from NearBlocks
// (indexer), then reports each candidate transaction hash to the app. The app verifies
// every transaction on chain with NEAR RPC before activating a contract.

const ORIGIN = process.env.NEARPOOLS_ORIGIN ?? 'https://www.nearpools.com';
const LOOKBACK_NS = BigInt(process.env.LOOKBACK_MINUTES ?? '180') * 60n * 1_000_000_000n;
const MAX_CANDIDATES = Number(process.env.MAX_CANDIDATES ?? '12');

async function getJson(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

async function postIngest(body) {
  return getJson(`${ORIGIN}/api/v1/public/contracts/deposits/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
}

async function main() {
  const context = await getJson(`${ORIGIN}/api/v1/public/contracts/deposits/context`);
  const deposit = context.payload?.data?.deposit?.accountId ?? null;
  const pending = Number(context.payload?.data?.pending ?? 0);
  if (!deposit) {
    console.log('No active Treasury deposit account.');
    return;
  }
  if (pending === 0) {
    console.log('No deposit order is waiting. Nothing to scan.');
    return;
  }
  // Testnet account IDs end with .testnet; all other account IDs are mainnet.
  const network = deposit.toLowerCase().endsWith('.testnet') ? 'testnet' : 'mainnet';
  const indexer = network === 'mainnet' ? 'https://api.nearblocks.io' : 'https://api-testnet.nearblocks.io';
  const txns = await getJson(`${indexer}/v3/accounts/${encodeURIComponent(deposit)}/txns?limit=100`);
  if (txns.status !== 200) {
    console.log(`Indexer returned HTTP ${txns.status}. The app manual check stays available.`);
    process.exitCode = 1;
    return;
  }
  const rows = Array.isArray(txns.payload?.data) ? txns.payload.data : [];
  const cutoff = BigInt(Date.now()) * 1_000_000n - LOOKBACK_NS;
  const seen = new Set();
  const candidates = [];
  for (const row of rows) {
    const txHash = row?.transaction_hash;
    const signerId = row?.signer_account_id ?? row?.predecessor_account_id;
    if (!txHash || !signerId || seen.has(txHash)) continue;
    if ((row.receiver_account_id ?? '').toLowerCase() !== deposit.toLowerCase()) continue;
    if (row.outcomes && row.outcomes.status === false) continue;
    const actions = Array.isArray(row.actions) ? row.actions : [];
    if (actions.length === 0 || actions.some((action) => String(action?.action ?? '').toUpperCase() !== 'TRANSFER')) continue;
    const depositAmount = row.actions_agg?.deposit;
    if (depositAmount === undefined || depositAmount === null || String(depositAmount) === '0') continue;
    const timestamp = row.block_timestamp ? BigInt(row.block_timestamp) : null;
    if (timestamp !== null && timestamp < cutoff) continue;
    seen.add(txHash);
    candidates.push({ txHash, signerId });
    if (candidates.length >= MAX_CANDIDATES) break;
  }
  console.log(`Treasury ${deposit} (${network} indexer): ${pending} pending order(s), ${candidates.length} candidate transfer(s) in lookback window.`);
  if (candidates.length === 0) {
    const beat = await postIngest({ heartbeat: true });
    console.log(`Heartbeat: HTTP ${beat.status} ${beat.payload?.data?.message ?? ''}`);
  }
  let activated = 0;
  for (const candidate of candidates) {
    const result = await postIngest(candidate);
    const data = result.payload?.data;
    console.log(`tx ${candidate.txHash}: HTTP ${result.status} checked=${data?.checked} activated=${data?.activated} message=${data?.message ?? JSON.stringify(result.payload?.error ?? {})}`);
    if (Number(data?.activated ?? 0) > 0) activated += Number(data.activated);
  }
  console.log(`Done. Activated ${activated} contract(s).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
