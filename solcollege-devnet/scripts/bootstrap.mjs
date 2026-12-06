// Sol.College Devnet Meteora DAMM v2: bootstrap the lab deployment (operator, static config, SOL/scUSDC pool) and run the proof flow.
// Usage: npm install && node bootstrap.mjs [all|bootstrap|student|negative]. Idempotent; state.json holds public addresses only.
import anchor from "@coral-xyz/anchor";
import { Keypair, SystemProgram, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { createMintToInstruction, createCloseAccountInstruction } from "@solana/spl-token";
import * as L from "./lab.mjs";
const { BN } = anchor;
const step = process.argv[2] || "all";
const { admin, state, save, log, send, sendExpectFail, ata, WSOL, SCUSDC, TOKEN_PROGRAM_ID: TP, math } = L;
const A = L.program(admin);
const CONFIG_INDEX = 0, FEE_NUMERATOR = 2_500_000; // 0.25% of 1e9
const SEED_SOL = 40n * BigInt(LAMPORTS_PER_SOL), SEED_USDC = 6000n * 1_000_000n; // 150 scUSDC per SOL
const isqrt = (n) => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };
const SQRT_PRICE = new BN(String(isqrt((SEED_USDC << 128n) / SEED_SOL))); // sqrt(token_b / token_a) as Q64.64, raw units

const config = L.configPda(CONFIG_INDEX), operator = L.operatorPda(admin.publicKey);
const pool = L.poolPda(config, WSOL, SCUSDC), vA = L.vaultPda(WSOL, pool), vB = L.vaultPda(SCUSDC, pool);
Object.assign(state, { program: L.PROGRAM.toBase58(), operator: operator.toBase58(), config: config.toBase58(), pool: pool.toBase58(), tokenAMint: WSOL.toBase58(), tokenBMint: SCUSDC.toBase58(),
  tokenAVault: vA.toBase58(), tokenBVault: vB.toBase58(), poolAuthority: L.POOL_AUTHORITY.toBase58(), eventAuthority: L.EVENT_AUTHORITY.toBase58() }); save();
const common = { poolAuthority: L.POOL_AUTHORITY, pool, tokenAVault: vA, tokenBVault: vB, tokenAMint: WSOL, tokenBMint: SCUSDC, tokenAProgram: TP, tokenBProgram: TP };
const liqAccts = (owner, nft) => ({ ...common, position: L.positionPda(nft), tokenAAccount: ata(owner, WSOL), tokenBAccount: ata(owner, SCUSDC), positionNftAccount: L.positionNftAccountPda(nft), signer: owner });
const swapAccts = (payer, inMint) => ({ ...common, inputTokenAccount: ata(payer, inMint), outputTokenAccount: ata(payer, inMint.equals(WSOL) ? SCUSDC : WSOL), payer, referralTokenAccount: null });
const poolState = () => A.account.pool.fetch(pool);
async function quote(inMint, mode, amount) {
  const p = await poolState();
  const q = math.getQuote2({ inputTokenMint: inMint, slippage: 0, currentPoint: await L.now(), poolState: p, tokenADecimal: 9, tokenBDecimal: 6, hasReferral: false,
    swapMode: mode, ...(mode === 2 ? { amountOut: new BN(String(amount)) } : { amountIn: new BN(String(amount)) }) });
  return q;
}

if (["all", "bootstrap"].includes(step)) {
  if (!(await L.conn.getAccountInfo(operator)))
    await send("create_operator_account: admin whitelists the lab deployer as operator with the CreateConfigKey permission", [await A.methods.createOperatorAccount(new BN(1))
      .accountsPartial({ operator, whitelistedAddress: admin.publicKey, signer: admin.publicKey, payer: admin.publicKey, systemProgram: SystemProgram.programId }).instruction()], [admin]);
  if (!(await L.conn.getAccountInfo(config)))
    await send(`create_config index ${CONFIG_INDEX} by the operator: flat 0.25% base fee, full price range, fees in both tokens, timestamp activation, open to any pool creator`,
      [await A.methods.createConfig(new BN(CONFIG_INDEX), { poolFees: { baseFee: L.flatBaseFee(FEE_NUMERATOR), compoundingFeeBps: 0, padding: 0, dynamicFee: null },
        sqrtMinPrice: L.MIN_SQRT_PRICE, sqrtMaxPrice: L.MAX_SQRT_PRICE, vaultConfigKey: PublicKey.default, poolCreatorAuthority: PublicKey.default, activationType: 1, collectFeeMode: 0, permission: new BN(0) })
        .accountsPartial({ config, operator, signer: admin.publicKey, payer: admin.publicKey, systemProgram: SystemProgram.programId }).instruction()], [admin]);
  if (!(await L.conn.getAccountInfo(pool))) {
    // Pools are permissionless on this config: a separate lab identity creates and seeds it.
    const creator = L.keyFile("pool-creator"), c = creator.publicKey;
    const want = Number(SEED_SOL) + 0.5 * LAMPORTS_PER_SOL, has = await L.conn.getBalance(c);
    const pre = [L.ataIx(admin.publicKey, c, SCUSDC), createMintToInstruction(SCUSDC, ata(c, SCUSDC), admin.publicKey, SEED_USDC)];
    if (has < want) pre.push(SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: c, lamports: Math.ceil(want - has) }));
    await send("Fund the pool-creator identity: 40.5 SOL + 6,000 scUSDC minted to it", pre, [admin]);
    await send("pool-creator wraps 40 SOL to WSOL", L.wrapIxs(c, Number(SEED_SOL)), [creator]);
    const liquidity = math.getLiquidityDelta({ maxAmountTokenA: new BN(String(SEED_SOL)), maxAmountTokenB: new BN(String(SEED_USDC)), sqrtPrice: SQRT_PRICE,
      sqrtMinPrice: L.MIN_SQRT_PRICE, sqrtMaxPrice: L.MAX_SQRT_PRICE, collectFeeMode: 0 });
    const nft = Keypair.generate(); const C = L.program(creator);
    await send(`initialize_pool: SOL/scUSDC pool on config ${CONFIG_INDEX} at 150 scUSDC per SOL, liquidity ${liquidity} (≤40 SOL + ≤6,000 scUSDC), creator gets position NFT ${nft.publicKey.toBase58()}`,
      [await C.methods.initializePool({ liquidity, sqrtPrice: SQRT_PRICE, activationPoint: null }).accountsPartial({ creator: c, positionNftMint: nft.publicKey,
        positionNftAccount: L.positionNftAccountPda(nft.publicKey), payer: c, config, poolAuthority: L.POOL_AUTHORITY, pool, position: L.positionPda(nft.publicKey),
        tokenAMint: WSOL, tokenBMint: SCUSDC, tokenAVault: vA, tokenBVault: vB, payerTokenA: ata(c, WSOL), payerTokenB: ata(c, SCUSDC), tokenAProgram: TP, tokenBProgram: TP,
        token2022Program: L.TOKEN_2022, systemProgram: SystemProgram.programId }).instruction()], [creator, nft]);
    Object.assign(state, { poolCreator: c.toBase58(), creatorPositionNft: nft.publicKey.toBase58(), creatorPosition: L.positionPda(nft.publicKey).toBase58() }); save();
  }
  const p = await poolState();
  log({ label: "pool state", pool: pool.toBase58(), liquidity: p.liquidity, sqrtPrice: p.sqrtPrice, tokenAAmount: p.tokenAAmount, tokenBAmount: p.tokenBAmount, vaultA: await L.bal(vA), vaultB: await L.bal(vB) });
}

const student = L.keyFile("student-1"), me = student.publicKey, S = L.program(student);
if (["all", "student"].includes(step)) {
  const need = 1.5 * LAMPORTS_PER_SOL, have = await L.conn.getBalance(me);
  if (have < need) await send("Fund practice identity student-1 with SOL for the flow", [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: me, lamports: Math.ceil(need - have + 0.3 * LAMPORTS_PER_SOL) })], [admin]);
  // swap exact in: 0.5 SOL -> scUSDC (gives the student scUSDC to deposit)
  let q = await quote(WSOL, 0, 500_000_000n); let minOut = q.outputAmount.muln(99).divn(100);
  let u0 = await L.bal(ata(me, SCUSDC));
  await send(`student-1 swap2 exact-in 0.5 SOL -> scUSDC (quote ${q.outputAmount}, min ${minOut})`, [...L.wrapIxs(me, 500_000_000), L.ataIx(me, me, SCUSDC),
    await S.methods.swap2({ amount0: new BN(500_000_000), amount1: minOut, swapMode: 0 }).accountsPartial(swapAccts(me, WSOL)).instruction()], [student]);
  let got = (await L.bal(ata(me, SCUSDC))) - u0; log({ label: "check swap exact-in SOL->scUSDC", quote: q.outputAmount, received: got, ok: String(got) === q.outputAmount.toString() });
  // create a position and add liquidity worth ~0.2 SOL + matching scUSDC
  const nft = Keypair.generate(); state.studentPositionNft = nft.publicKey.toBase58(); state.studentPosition = L.positionPda(nft.publicKey).toBase58(); save();
  await send(`student-1 create_position (NFT ${nft.publicKey.toBase58()})`, [await S.methods.createPosition().accountsPartial({ owner: me, positionNftMint: nft.publicKey,
    positionNftAccount: L.positionNftAccountPda(nft.publicKey), pool, position: L.positionPda(nft.publicKey), poolAuthority: L.POOL_AUTHORITY, payer: me, tokenProgram: L.TOKEN_2022, systemProgram: SystemProgram.programId }).instruction()], [student, nft]);
  let p = await poolState();
  const dq = math.getDepositQuote({ inAmount: new BN(200_000_000), isTokenA: true, minSqrtPrice: p.sqrtMinPrice, maxSqrtPrice: p.sqrtMaxPrice, sqrtPrice: p.sqrtPrice, collectFeeMode: p.collectFeeMode, tokenAAmount: p.tokenAAmount, tokenBAmount: p.tokenBAmount, liquidity: p.liquidity });
  await send(`student-1 add_liquidity: liquidity ${dq.liquidityDelta} for 0.2 SOL + ${dq.outputAmount} scUSDC (1% max slippage)`, [...L.wrapIxs(me, 205_000_000),
    await S.methods.addLiquidity({ liquidityDelta: dq.liquidityDelta, tokenAAmountThreshold: new BN(202_000_000), tokenBAmountThreshold: dq.outputAmount.muln(101).divn(100) }).accountsPartial(liqAccts(me, nft.publicKey)).instruction()], [student]);
  let pos = await S.account.position.fetch(L.positionPda(nft.publicKey)); log({ label: "check add_liquidity", unlockedLiquidity: pos.unlockedLiquidity, ok: pos.unlockedLiquidity.eq(dq.liquidityDelta) });
  // swap exact in: 10 scUSDC -> SOL
  q = await quote(SCUSDC, 0, 10_000_000n); minOut = q.outputAmount.muln(99).divn(100); const w0 = await L.bal(ata(me, WSOL));
  await send(`student-1 swap2 exact-in 10 scUSDC -> SOL (quote ${q.outputAmount}, min ${minOut})`, [await S.methods.swap2({ amount0: new BN(10_000_000), amount1: minOut, swapMode: 0 }).accountsPartial(swapAccts(me, SCUSDC)).instruction()], [student]);
  got = (await L.bal(ata(me, WSOL))) - w0; log({ label: "check swap exact-in scUSDC->SOL", quote: q.outputAmount, received: got, ok: String(got) === q.outputAmount.toString() });
  // swap exact out: exactly 1 scUSDC out for SOL
  q = await quote(WSOL, 2, 1_000_000n); const maxIn = q.includedFeeInputAmount.muln(101).divn(100); u0 = await L.bal(ata(me, SCUSDC));
  await send(`student-1 swap2 exact-out: exactly 1 scUSDC out, max ${maxIn} lamports in`, [await S.methods.swap2({ amount0: new BN(1_000_000), amount1: maxIn, swapMode: 2 }).accountsPartial(swapAccts(me, WSOL)).instruction()], [student]);
  got = (await L.bal(ata(me, SCUSDC))) - u0; log({ label: "check swap exact-out", wanted: 1_000_000, received: got, ok: got === 1_000_000n });
  // claim the position's share of swap fees
  const a0 = await L.bal(ata(me, WSOL)), b0 = await L.bal(ata(me, SCUSDC));
  await send("student-1 claim_position_fee", [await S.methods.claimPositionFee().accountsPartial(liqAccts(me, nft.publicKey)).instruction()], [student]);
  pos = await S.account.position.fetch(L.positionPda(nft.publicKey));
  log({ label: "check claim_position_fee", claimedA: (await L.bal(ata(me, WSOL))) - a0, claimedB: (await L.bal(ata(me, SCUSDC))) - b0, totalClaimedA: pos.metrics.totalClaimedAFee, totalClaimedB: pos.metrics.totalClaimedBFee, ok: pos.metrics.totalClaimedAFee.gtn(0) || pos.metrics.totalClaimedBFee.gtn(0) });
  // remove half the liquidity with 1% slippage floors
  p = await poolState(); const half = pos.unlockedLiquidity.divn(2);
  const wq = math.getWithdrawQuote({ liquidityDelta: half, minSqrtPrice: p.sqrtMinPrice, maxSqrtPrice: p.sqrtMaxPrice, sqrtPrice: p.sqrtPrice, collectFeeMode: p.collectFeeMode, tokenAAmount: p.tokenAAmount, tokenBAmount: p.tokenBAmount, liquidity: p.liquidity });
  await send(`student-1 remove_liquidity half (${half}): ≥${wq.outAmountA.muln(99).divn(100)} lamports, ≥${wq.outAmountB.muln(99).divn(100)} scUSDC units`, [await S.methods.removeLiquidity({ liquidityDelta: half,
    tokenAAmountThreshold: wq.outAmountA.muln(99).divn(100), tokenBAmountThreshold: wq.outAmountB.muln(99).divn(100) }).accountsPartial(liqAccts(me, nft.publicKey)).instruction()], [student]);
  const before = pos.unlockedLiquidity; pos = await S.account.position.fetch(L.positionPda(nft.publicKey));
  log({ label: "check remove_liquidity", left: pos.unlockedLiquidity, ok: pos.unlockedLiquidity.eq(before.sub(half)) });
}
if (["all", "negative"].includes(step)) {
  const nft = new PublicKey(state.studentPositionNft);
  const q = await quote(WSOL, 0, 10_000_000n);
  await sendExpectFail("Rejected: swap 0.01 SOL with minimum out 50% above the quote (ExceededSlippage)", [...L.wrapIxs(me, 10_000_000),
    await S.methods.swap2({ amount0: new BN(10_000_000), amount1: q.outputAmount.muln(3).divn(2), swapMode: 0 }).accountsPartial(swapAccts(me, WSOL)).instruction()], [student]);
  await sendExpectFail("Rejected: student-1 tries create_config index 7 (not an operator)", [await S.methods.createConfig(new BN(7), { poolFees: { baseFee: L.flatBaseFee(FEE_NUMERATOR), compoundingFeeBps: 0, padding: 0, dynamicFee: null },
    sqrtMinPrice: L.MIN_SQRT_PRICE, sqrtMaxPrice: L.MAX_SQRT_PRICE, vaultConfigKey: PublicKey.default, poolCreatorAuthority: PublicKey.default, activationType: 1, collectFeeMode: 0, permission: new BN(0) })
    .accountsPartial({ config: L.configPda(7), operator, signer: me, payer: me, systemProgram: SystemProgram.programId }).instruction()], [student]);
  const pos = await S.account.position.fetch(L.positionPda(nft));
  await sendExpectFail("Rejected: remove more liquidity than the position holds", [await S.methods.removeLiquidity({ liquidityDelta: pos.unlockedLiquidity.addn(1_000_000), tokenAAmountThreshold: new BN(0), tokenBAmountThreshold: new BN(0) })
    .accountsPartial(liqAccts(me, nft)).instruction()], [student]);
  const creator = new PublicKey(state.creatorPositionNft);
  await sendExpectFail("Rejected: student-1 tries to claim fees from the pool creator's position (not the NFT holder)", [await S.methods.claimPositionFee().accountsPartial({ ...liqAccts(me, creator) }).instruction()], [student]);
}
