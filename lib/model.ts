// Token Launch Radar model — written for token-radar-01.
//
// Idea: do not guess a token price from a protocol's name. Learn what the
// market already pays for a launched token, per unit of TVL, from the
// snapshot itself, then apply that yardstick to protocols that record
// no token yet.
//
//   1. For every protocol in the snapshot whose token already trades
//      (mcap_usd present), compute ratio = mcap_usd / tvl_usd.
//   2. Group those ratios by category and take the median per category,
//      then shrink it toward the global median by sample count:
//      multiple = (n x category median + 3 x global median) / (n + 3).
//      A category with no launched peers at all borrows its business-
//      similarity group's median (shrunk the same way); only a category
//      outside every group uses the raw global median. Each row records
//      the sample count behind its multiple and a confidence level
//      (n>=5 high, 3-4 medium, under 3 low).
//   3. For a pre-token protocol:
//        implied = TVL x category_multiple
//                      x growth_factor   (7-day TVL change, clamped)
//                      x age_factor      (days running with no token)
//                      x breadth_factor  (how many chains it runs on)
//      growth_factor  = 1 + clamp(change_7d, -50, 100) / 100 x 0.35
//      age_factor     = 0.78 + min(age_days, 1095) / 1095 x 0.44,
//                       x 0.82 when younger than 30 days,
//                       0.92 when the listing date is unknown
//      breadth_factor = 1 + min(chains - 1, 7) x 0.03
//   4. The board is every watchlist protocol plus the highest-implied
//      pre-token protocols outside it, up to TARGET_ROWS rows. Protocols
//      whose token already trades are counted and set aside, never ranked.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface Breakdown {
  multiple: number;
  multiple_source: string;
  samples: number;
  confidence: 'high' | 'medium' | 'low';
  growth_factor: number;
  age_factor: number;
  breadth_factor: number;
  age_days: number | null;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  model: Breakdown;
  tier: 'Prime' | 'Strong' | 'Watch';
  thesis: string;
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  pretoken_size: number;
  global_multiple: number;
  rows: RadarRow[];
}

export const MODEL_VERSION = 'launch-radar-4';
export const TARGET_ROWS = 288;
/** Shrinkage strength: a category median is blended with the global median
 *  as if the global median were worth this many extra samples. */
export const SHRINK_K = 3;
const DAY_MS = 86_400_000;

/**
 * Business-similarity groups for categories with no launched peers of
 * their own. The grouping is by what the protocol does (risk management,
 * wrappers, lending, trading, staking, infrastructure), never by name of
 * any single protocol, and the group median is still computed from the
 * snapshot's own launched protocols.
 */
const CATEGORY_GROUPS: Record<string, string> = {
  'Risk Curators': 'Risk & insurance',
  'Insurance': 'Risk & insurance',
  'Collateral Management': 'Risk & insurance',
  'Collateral Markets': 'Risk & insurance',
  'Risk': 'Risk & insurance',
  'CeDeFi': 'Wrappers & CeDeFi',
  'Stablecoin Wrapper': 'Wrappers & CeDeFi',
  'Dual-Token Stablecoin': 'Wrappers & CeDeFi',
  'Governance Incentives': 'Wrappers & CeDeFi',
  'Token Locker': 'Wrappers & CeDeFi',
  'CDP': 'Lending & credit',
  'CDP Manager': 'Lending & credit',
  'Uncollateralized Lending': 'Lending & credit',
  'Lending': 'Lending & credit',
  'Dexs': 'Trading venues',
  'Derivatives': 'Trading venues',
  'Options': 'Trading venues',
  'Options Vault': 'Trading venues',
  'Prediction Market': 'Trading venues',
  'OTC Marketplace': 'Trading venues',
  'Interest Rate Derivatives': 'Trading venues',
  'Liquid Staking': 'Staking & restaking',
  'Liquid Restaking': 'Staking & restaking',
  'Restaking': 'Staking & restaking',
  'Restaked BTC': 'Staking & restaking',
  'Staking Pool': 'Staking & restaking',
  'Anchor BTC': 'Staking & restaking',
  'Decentralized BTC': 'Staking & restaking',
  'Yield': 'Yield & allocation',
  'Yield Aggregator': 'Yield & allocation',
  'Onchain Capital Allocator': 'Yield & allocation',
  'Leveraged Farming': 'Yield & allocation',
  'Farm': 'Yield & allocation',
  'Liquidity Manager': 'Yield & allocation',
  'Basis Trading': 'Yield & allocation',
  'Bridge': 'Chains & bridges',
  'Canonical Bridge': 'Chains & bridges',
  'Cross Chain Bridge': 'Chains & bridges',
  'Chain': 'Chains & bridges',
  'Launchpad': 'Chains & bridges',
  'DOR': 'Chains & bridges',
  'Decentralized AI': 'Chains & bridges',
  'AI Agents': 'Chains & bridges',
  'NFT Marketplace': 'Chains & bridges',
  'Payments': 'Chains & bridges',
  'Crypto Card Issuer': 'Chains & bridges',
};

export function groupOf(category: string | null): string {
  if (category === null) return 'Unclassified';
  return CATEGORY_GROUPS[category] ?? category;
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing protocols or watchlist');
  }
  return raw;
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface LearnedMultiples {
  /** category -> { median, n } over launched protocols in that category */
  byCategory: Map<string, { median: number; n: number }>;
  /** similarity group -> { median, n } over launched protocols in that group */
  byGroup: Map<string, { median: number; n: number }>;
  global: number;
  globalN: number;
}

/** Category and group mcap/TVL medians learned from launched protocols. */
export function learnMultiples(snapshot: Snapshot): LearnedMultiples {
  // Winsorise first: a launched protocol with a tiny TVL and a large token
  // can carry a mcap/TVL ratio in the hundreds, and one such outlier must
  // not become a whole category's yardstick. Every ratio is clamped to
  // the snapshot's own 90th percentile before any median is taken.
  const rawRatios: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const r = p.mcap_usd / p.tvl_usd;
    if (Number.isFinite(r) && r > 0) rawRatios.push(r);
  }
  const sortedRatios = [...rawRatios].sort((a, b) => a - b);
  const cap = sortedRatios.length > 0 ? sortedRatios[Math.min(sortedRatios.length - 1, Math.floor(sortedRatios.length * 0.9))]! : 3;
  const catLists = new Map<string, number[]>();
  const groupLists = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = Math.min(p.mcap_usd / p.tvl_usd, cap);
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    const key = p.category ?? '(none)';
    const cl = catLists.get(key) ?? [];
    cl.push(ratio);
    catLists.set(key, cl);
    const g = groupOf(p.category);
    const gl = groupLists.get(g) ?? [];
    gl.push(ratio);
    groupLists.set(g, gl);
  }
  const toStats = (m: Map<string, number[]>): Map<string, { median: number; n: number }> =>
    new Map([...m.entries()].map(([k, v]) => [k, { median: median(v), n: v.length }]));
  return {
    byCategory: toStats(catLists),
    byGroup: toStats(groupLists),
    global: all.length > 0 ? median(all) : 0.2,
    globalN: all.length,
  };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Blend a local median toward the global median by sample count. */
function shrink(local: number, n: number, global: number): number {
  return (n * local + SHRINK_K * global) / (n + SHRINK_K);
}

export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  multiples: LearnedMultiples,
): { implied: number; breakdown: Breakdown } {
  const key = p.category ?? '(none)';
  const cat = multiples.byCategory.get(key);
  const grp = multiples.byGroup.get(groupOf(p.category));
  let multiple: number;
  let source: string;
  let samples: number;
  if (cat !== undefined) {
    multiple = shrink(cat.median, cat.n, multiples.global);
    source = `category median (${key}), shrunk toward global`;
    samples = cat.n;
  } else if (grp !== undefined) {
    multiple = shrink(grp.median, grp.n, multiples.global);
    source = `similarity-group median (${groupOf(p.category)}), shrunk toward global`;
    samples = grp.n;
  } else {
    multiple = multiples.global;
    source = 'global median (no launched peers in category or group)';
    samples = 0;
  }
  const confidence: Breakdown['confidence'] = samples >= 5 ? 'high' : samples >= 3 ? 'medium' : 'low';

  const rawGrowth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const growth = Math.min(100, Math.max(-50, rawGrowth));
  const growthFactor = 1 + (growth / 100) * 0.35;

  const age = ageDays(asOf, p.listed_at);
  let ageFactor: number;
  if (age === null) ageFactor = 0.92;
  else if (age < 30) ageFactor = (0.78 + (age / 1095) * 0.44) * 0.82;
  else ageFactor = 0.78 + (Math.min(age, 1095) / 1095) * 0.44;

  const breadthFactor = 1 + Math.min(Math.max(p.chains.length - 1, 0), 7) * 0.03;

  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthFactor * ageFactor * breadthFactor));
  return {
    implied,
    breakdown: {
      multiple: round4(multiple),
      multiple_source: source,
      samples,
      confidence,
      growth_factor: round4(growthFactor),
      age_factor: round4(ageFactor),
      breadth_factor: round4(breadthFactor),
      age_days: age,
    },
  };
}

// ---- farm plans -----------------------------------------------------------

const L2_CHAINS = new Set(['Arbitrum', 'Base', 'Optimism', 'zkSync Era', 'Linea', 'Scroll', 'Mantle', 'Blast', 'Mode', 'Taiko', 'Polygon', 'Polygon zkEVM']);

/** A plain-language gas estimate for the protocol's first chain. */
export function gasFor(chain: string): string {
  if (chain === 'Ethereum') return 'about $5-$25 in ETH gas per transaction at normal congestion';
  if (chain === 'Solana') return 'about $0.05 in SOL fees per transaction';
  if (chain === 'BSC') return 'about $0.20 in BNB fees per transaction';
  if (L2_CHAINS.has(chain)) return 'about $0.10-$1 in gas per transaction on this layer-2';
  return 'about $0.50-$2 in gas per transaction on this chain';
}

function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 500;
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 250_000_000) return 150;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

function weeksFor(age: number | null): number {
  if (age === null) return 10;
  if (age < 180) return 12;
  if (age < 540) return 10;
  return 8;
}

/** The category playbook: the concrete first action for this kind of protocol. */
function openingAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('dex') || c.includes('liquidity')) return `Add $${capital} of liquidity to the busiest USDC pair on ${n} (${chain}) and keep the LP position open instead of hopping pools.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('un collateral') || c.includes('uncollateral')) return `Supply $${capital} of USDC as collateral on ${n} (${chain}), then borrow no more than 40% against it so the health factor stays safely above 1.5.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC from Ethereum to ${chain} through ${n}, then use the bridged funds in one app on the far side the same day.`;
  if (c.includes('staking') || c.includes('restaking') || c.includes('restaked')) return `Stake $${capital} of ETH or its liquid staking token through ${n} on ${chain} and hold the receipt token in the same wallet for the full season.`;
  if (c.includes('deriv') || c.includes('option') || c.includes('prediction')) return `Open one small hedged position of about $${capital} notional on ${n} (${chain}) each week, sized so a full loss costs under $10.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('allocator') || c.includes('curator')) return `Deposit $${capital} of USDC into the main ${n} vault on ${chain} and leave it compounding instead of rotating between vaults weekly.`;
  if (c.includes('rwa') || c.includes('stablecoin') || c.includes('basis') || c.includes('btc')) return `Buy or mint $${capital} of the flagship asset on ${n} (${chain}) and hold it in your own wallet rather than on an exchange.`;
  if (c.includes('cex') || c.includes('cedefi') || c.includes('card') || c.includes('payment')) return `Complete KYC on ${n}, deposit $${capital}, and make two or three genuine spot trades a week on ${chain === 'its main chain' ? 'its exchange' : chain} instead of wash volume.`;
  if (c.includes('chain')) return `Deploy or use one live contract interaction a week on ${n}: bridge $${capital} in, swap, lend and withdraw so the wallet shows real usage of the chain.`;
  return `Use the core product of ${n} on ${chain} with about $${capital} at stake: one real deposit, trade or stake that you keep open for the whole farming window.`;
}

const fmtUsd = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

/** The one risk that actually matters for this protocol's kind of product. */
function riskNote(p: SnapshotProtocol, capital: number): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('bridge')) return `Know the bridge risk on ${n}: bridges are the most hacked contracts in crypto, so never leave more than $${capital} parked on the far side overnight; bridge in, act, and bridge back the same day.`;
  if (c.includes('restaking') || c.includes('staking')) return `Know the staking risk on ${n}: staked positions can be locked or slashed, so keep the $${capital} in the most liquid staking option it offers and check the unbonding period before depositing, not after.`;
  if (c.includes('lending') || c.includes('credit') || c.includes('cdp')) return `Know the lending risk on ${n}: if you borrow against the $${capital} deposit, keep the health factor above 2.0 and set a price alert, because a fast drawdown can liquidate the position you are farming with.`;
  if (c.includes('perps') || c.includes('derivative') || c.includes('trading') || c.includes('options')) return `Know the trading risk on ${n}: farm with spot or hedged size only, never leverage, because one liquidation wipes out weeks of accumulated activity on ${n} and the $${capital} with it.`;
  if (c.includes('curator') || c.includes('risk') || c.includes('yield') || c.includes('vault')) return `Know the vault risk on ${n}: a curator can change the underlying strategy without asking you, so re-read its vault allocation page monthly and be ready to withdraw the $${capital} if it moves into assets you would not hold directly.`;
  if (c.includes('prediction')) return `Know the resolution risk on ${n}: only trade markets with an unambiguous resolution source, and never hold a position through a disputed settlement, where the $${capital} can be stuck for weeks.`;
  if (c.includes('dex') || c.includes('amm') || c.includes('liquidity')) return `Know the liquidity risk on ${n}: if you provide liquidity with the $${capital}, prefer the deepest pair it has and check impermanent loss monthly against simply holding, exiting if the gap passes 10%.`;
  return `Know the contract risk on ${n}: it is a ${p.category ?? 'DeFi'} protocol holding real funds, so keep total exposure at $${capital}, use the dedicated wallet only, and revoke approvals on ${n} the week you stop farming it.`;
}

/** Conviction tier: rank earns the tier, weak evidence caps it. */
export function tierOf(rank: number, confidence: 'high' | 'medium' | 'low'): 'Prime' | 'Strong' | 'Watch' {
  if (rank <= 20 && confidence !== 'low') return 'Prime';
  if (rank <= 60) return 'Strong';
  return 'Watch';
}

/** One plain sentence saying why this row sits where it sits. */
export function thesisOf(p: SnapshotProtocol, b: Breakdown): string {
  const growth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d)
    ? (p.change_7d >= 0 ? `TVL up ${p.change_7d.toFixed(1)}% in 7 days` : `TVL down ${Math.abs(p.change_7d).toFixed(1)}% in 7 days`)
    : 'no 7-day TVL change recorded';
  const age = b.age_days === null ? 'age unrecorded' : `${b.age_days} days tracked with no token yet`;
  const src = b.multiple_source.startsWith('category') ? `the ${p.category} category median` : b.multiple_source.startsWith('group') ? `its similarity-group median (${b.multiple_source.replace('group:', '')})` : 'the global median';
  return `${p.name} holds ${fmtUsd(p.tvl_usd)} across ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}; ${growth}; priced at ${b.multiple.toFixed(3)}x ${src} from ${b.samples} launched peer${b.samples === 1 ? '' : 's'} (${b.confidence} confidence); ${age}.`;
}

export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const capital = capitalFor(p.tvl_usd);
  const weeks = weeksFor(age);
  const gas = gasFor(chain);
  const growth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null;
  const tvlFloor = fmtUsd(p.tvl_usd * 0.6);
  const steps = [
    `Set up one dedicated wallet for ${p.name} and fund it with $${capital + 50} on ${chain}: $${capital} to farm with and $50 spare for fees, costing ${gas}. ${p.name} currently holds ${fmtUsd(p.tvl_usd)} of TVL, so a $${capital} position is a realistic retail size for it. Time: 20 minutes once.`,
    openingAction(p, capital, chain),
  ];
  if (growth !== null && growth >= 5) {
    steps.push(`Ride the momentum, carefully: ${p.name}'s TVL grew ${growth.toFixed(1)}% in the last 7 days, so farm twice a week instead of once while growth stays above +5% a week, adding no more than $${capital} extra; drop back to weekly the first week growth turns negative.`);
  }
  if (age !== null && age < 30) {
    steps.push(`Act as an early user: ${p.name} has only been tracked for ${age} days, so in week 1 also finish its onboarding, testnet, points or waitlist tasks if it offers any (usually free, 30-45 minutes), and screenshot the completion as proof of early activity.`);
  }
  if (p.chains.length >= 3) {
    const legs = p.chains.slice(0, 3).map((c) => `${c} (${gasFor(c)})`).join('; ');
    steps.push(`Rotate across chains: ${p.name} runs on ${p.chains.length} chains, so split the $${capital} across ${legs}, doing one genuine action per chain each week (about 25 minutes total) instead of concentrating everything on ${chain}.`);
  }
  steps.push(riskNote(p, capital));
  steps.push(
    `Repeat one genuine action on ${p.name} every week for ${weeks} weeks (a swap, a supply top-up or a claim-and-restake), about 15 minutes a week, costing ${gas} each time; ${p.name} has run ${age === null ? 'for an unrecorded length of time' : `for ${age} days`} with no token recorded, so consistency over ${weeks} weeks matters more than size.`,
    `Keep a simple log of every transaction hash, date and fee for ${p.name}; raise activity to twice a week in the final 2 weeks before any announced snapshot, still never exceeding $${capital * 2} total at risk.`,
    `Review the position every Sunday for 10 minutes: exit if ${p.name} is exploited, if its TVL falls below ${tvlFloor} (60% of today's ${fmtUsd(p.tvl_usd)}), or if weekly fees pass $15 with no points or rewards program live.`,
  );
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---- board ----------------------------------------------------------------

const WRAPPED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/**
 * For rows beyond the watchlist, apply the same wrapped/staked/exchange
 * exclusions the watchlist rule uses: a wrapped or staked product of a
 * token that already trades is not a launch candidate, however large
 * its TVL is, and ranking one would poison the board's top rows.
 */
export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && WRAPPED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED_NAME.test(p.name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const multiples = learnMultiples(snapshot);
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(isPreToken);
  const liveSize = snapshot.protocols.length - preToken.length;

  const scored = preToken.filter((p) => watch.has(p.slug) || isLaunchCandidate(p)).map((p) => {
    const { implied, breakdown } = scoreProtocol(p, snapshot.as_of, multiples);
    return { p, implied, breakdown };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const chosen = new Map<string, (typeof scored)[number]>();
  for (const s of scored.slice(0, TARGET_ROWS)) chosen.set(s.p.slug, s);
  for (const s of scored) if (watch.has(s.p.slug)) chosen.set(s.p.slug, s);

  const finalList = [...chosen.values()].sort(
    (a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1),
  );
  const board: BoardRow[] = finalList.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.breakdown.age_days,
    watchlist: watch.has(s.p.slug),
    implied_value_usd: s.implied,
    model: s.breakdown,
    tier: tierOf(i + 1, s.breakdown.confidence),
    thesis: thesisOf(s.p, s.breakdown),
    farm_steps: farmSteps(s.p, s.breakdown.age_days),
  }));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: liveSize,
    pretoken_size: preToken.length,
    global_multiple: round4(multiples.global),
    rows: board,
  };
  return { board, radar };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  for (const slug of snapshot.watchlist) if (!slugs.has(slug)) return `watchlist slug missing: ${slug}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank gap at ${r.slug}`;
    if (i > 0 && board[i - 1]!.implied_value_usd < r.implied_value_usd) return `values rise at rank ${r.rank}`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `bad implied value at ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `farm step count at ${r.slug}`;
    for (const step of r.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `farm step length ${len} at ${r.slug}`;
    }
  }
  if (new Set(board.map((r) => r.implied_value_usd)).size < 2) return 'all implied values equal';
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR_DATA = ${JSON.stringify(radar)};\n`;
}
