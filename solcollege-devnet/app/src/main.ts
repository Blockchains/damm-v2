// Sol.College Devnet app for Meteora DAMM v2 (cp-amm). Instructions are built from this deployment's IDL with Anchor;
// quotes and liquidity maths come from @meteora-ag/cp-amm-sdk (its instruction builders target Meteora's own program id, so they are not used).
import { Buffer } from "buffer";
(globalThis as any).Buffer = Buffer;
import "./style.css";
import { AnchorProvider, Program, BN } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, Transaction, SystemProgram, ComputeBudgetProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createCloseAccountInstruction, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CpAmm, getUnClaimLpFee, getPriceFromSqrtPrice } from "@meteora-ag/cp-amm-sdk";
import { getWallets } from "@wallet-standard/app";
import idl from "./idl.json";
import deployment from "./deployment.json";

const RPC = "https://api.devnet.solana.com";
const CHAIN = "solana:devnet";
const conn = new Connection(RPC, "confirmed");
const PROGRAM = new PublicKey(idl.address);
const POOL = new PublicKey(deployment.pool), AUTH = new PublicKey(deployment.poolAuthority);
const WSOL = NATIVE_MINT, USDC = new PublicKey(deployment.tokenBMint); // token A = SOL, token B = scUSDC
const VA = new PublicKey(deployment.tokenAVault), VB = new PublicKey(deployment.tokenBVault);
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const EXPLORER = (k: string, t = "address") => `https://explorer.solana.com/${t}/${k}?cluster=devnet`;
const $ = (id: string) => document.getElementById(id)!;
const tid = (t: string) => document.querySelector(`[data-testid="${t}"]`) as HTMLElement;
const short = (s: string) => s.slice(0, 4) + "…" + s.slice(-4);
const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const positionPda = (nft: PublicKey) => pda([Buffer.from("position"), nft.toBuffer()]);
const nftAccountPda = (nft: PublicKey) => pda([Buffer.from("position_nft_account"), nft.toBuffer()]);

const readOnly = { publicKey: PublicKey.default, signTransaction: async (t: any) => t, signAllTransactions: async (t: any) => t };
const program = new Program(idl as any, new AnchorProvider(conn, readOnly as any, { commitment: "confirmed" }));
const math = new CpAmm(conn);
const ata = (o: PublicKey, m: PublicKey) => getAssociatedTokenAddressSync(m, o, true);
const big = (b: any) => BigInt(b.toString());

let me: PublicKey | null = null, wallet: any = null, account: any = null;
let pool: any = null, feeRate = 0n;
let pos: { nft: PublicKey; state: any } | null = null;
let bal = { sol: 0n, usdc: 0n, liq: 0n };
let dirSolIn = true, busy = false;

// ---------- reading chain state ----------
const tokenBal = async (a: PublicKey) => { try { return BigInt((await conn.getTokenAccountBalance(a)).value.amount); } catch { return 0n; } };
async function loadPool() {
  pool = await (program.account as any).pool.fetch(POOL);
  feeRate = Buffer.from(pool.poolFees.baseFee.baseFeeInfo.data).readBigUInt64LE(0); // cliff_fee_numerator of the fee time scheduler (per 1e9)
  tid("price").textContent = `${Number(getPriceFromSqrtPrice(pool.sqrtPrice, 9, 6)).toFixed(3)} scUSDC per SOL`;
  tid("reserve-sol").textContent = fmt(big(pool.tokenAAmount), 9) + " SOL";
  tid("reserve-usdc").textContent = fmt(big(pool.tokenBAmount), 6) + " scUSDC";
  tid("liquidity").textContent = pool.liquidity.toString();
  tid("fee").textContent = `${Number(feeRate) / 10_000_000}%`;
}
async function findPosition() {
  if (!me) return null;
  const { value } = await conn.getParsedTokenAccountsByOwner(me, { programId: TOKEN_2022 });
  const nfts = value.map((a: any) => a.account.data.parsed.info).filter((i: any) => i.tokenAmount.amount === "1").map((i: any) => new PublicKey(i.mint));
  if (!nfts.length) return null;
  const states = await (program.account as any).position.fetchMultiple(nfts.map(positionPda));
  const mine = nfts.map((nft, i) => ({ nft, state: states[i] })).filter((p) => p.state && p.state.pool.equals(POOL));
  mine.sort((a, b) => (big(b.state.unlockedLiquidity) > big(a.state.unlockedLiquidity) ? 1 : -1));
  return mine[0] || null;
}
async function loadWallet() {
  if (!me) return;
  const [sol, usdc, p] = await Promise.all([conn.getBalance(me).then(BigInt), tokenBal(ata(me, USDC)), findPosition()]);
  pos = p; bal = { sol, usdc, liq: p ? big(p.state.unlockedLiquidity) : 0n };
  tid("wallet").textContent = me.toBase58();
  tid("bal-sol").textContent = fmt(sol, 9); tid("bal-usdc").textContent = fmt(usdc, 6);
  if (!p) { tid("pos-nft").textContent = "none yet"; tid("pos-liq").textContent = "0"; tid("pos-share").textContent = "0%"; tid("pos-worth").textContent = "–"; tid("pos-fees").textContent = "–"; return; }
  tid("pos-nft").innerHTML = `<a href="${EXPLORER(p.nft.toBase58())}" target="_blank" rel="noopener">${short(p.nft.toBase58())}</a>`;
  tid("pos-liq").textContent = bal.liq.toString();
  const L = big(pool.liquidity);
  tid("pos-share").textContent = L ? `${fmt((bal.liq * 100_000_000n) / L, 6)}%` : "0%";
  tid("pos-worth").textContent = bal.liq > 0n ? `${fmt((bal.liq * big(pool.tokenAAmount)) / L, 9)} SOL + ${fmt((bal.liq * big(pool.tokenBAmount)) / L, 6)} scUSDC` : "–";
  const f = getUnClaimLpFee(pool, p.state);
  tid("pos-fees").textContent = `${fmt(big(f.feeTokenA), 9)} SOL + ${fmt(big(f.feeTokenB), 6)} scUSDC`;
}
const refresh = async () => { await loadPool(); await loadWallet(); quote(); lpQuote(); };

// ---------- numbers ----------
function fmt(v: bigint, dec: number) { const neg = v < 0n; if (neg) v = -v; const s = v.toString().padStart(dec + 1, "0"); const i = s.slice(0, s.length - dec), d = s.slice(s.length - dec).replace(/0+$/, ""); return (neg ? "-" : "") + i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d ? "." + d : ""); }
function parse(str: string, dec: number): bigint | null {
  const t = str.trim(); if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [i, d = ""] = t.split("."); if (d.length > dec) return null;
  return BigInt(i || "0") * 10n ** BigInt(dec) + BigInt((d + "0".repeat(dec)).slice(0, dec) || "0");
}

// ---------- UI: quotes ----------
function quote() {
  const el = $("quote"), raw = ($("swap-amt") as HTMLInputElement).value;
  if (!pool || !raw) { el.textContent = "Enter an amount to see the quote."; return null; }
  const amt = parse(raw, dirSolIn ? 9 : 6);
  if (!amt) { el.textContent = "Enter an amount greater than 0."; return null; }
  try {
    const q: any = math.getQuote2({ inputTokenMint: dirSolIn ? WSOL : USDC, slippage: 0, currentPoint: new BN(Math.floor(Date.now() / 1000)), poolState: pool, tokenADecimal: 9, tokenBDecimal: 6, hasReferral: false, swapMode: 0, amountIn: new BN(amt.toString()) } as any);
    const out = big(q.outputAmount), min = (out * 99n) / 100n, fee = big(q.tradingFee ?? 0) + big(q.protocolFee ?? 0) + big(q.referralFee ?? 0);
    el.textContent = `You receive about ${fmt(out, dirSolIn ? 6 : 9)} ${dirSolIn ? "scUSDC" : "SOL"} (at least ${fmt(min, dirSolIn ? 6 : 9)}). Fee ${fmt(fee, dirSolIn ? 6 : 9)} ${dirSolIn ? "scUSDC" : "SOL"}.`;
    return { amt, min };
  } catch (e: any) { el.textContent = "No quote: " + String(e?.message || e).slice(0, 120); return null; }
}
function lpQuote() {
  const el = $("lp-quote"), raw = ($("lp-amt") as HTMLInputElement).value;
  if (!pool || !raw) { el.textContent = "Enter an amount to see the matching scUSDC."; return null; }
  const sol = parse(raw, 9); if (!sol) { el.textContent = "Enter an amount greater than 0."; return null; }
  const d: any = math.getDepositQuote({ inAmount: new BN(sol.toString()), isTokenA: true, minSqrtPrice: pool.sqrtMinPrice, maxSqrtPrice: pool.sqrtMaxPrice, sqrtPrice: pool.sqrtPrice,
    collectFeeMode: pool.collectFeeMode, tokenAAmount: pool.tokenAAmount, tokenBAmount: pool.tokenBAmount, liquidity: pool.liquidity } as any);
  if (d.liquidityDelta.isZero()) { el.textContent = "Amount too small to add liquidity."; return null; }
  const usdc = big(d.outputAmount);
  el.textContent = `Adds liquidity ${d.liquidityDelta.toString()} for ${fmt(sol, 9)} SOL + ${fmt(usdc, 6)} scUSDC (up to 1% more if the price moves)${pos ? "" : ", and mints your position NFT"}.`;
  return { liq: d.liquidityDelta as BN, maxS: (sol * 101n) / 100n + 1n, maxU: (usdc * 101n) / 100n + 1n };
}

// ---------- sending ----------
function status(html: string, cls = "") { const s = $("status"); s.className = "break small " + cls; s.innerHTML = html; }
async function sendIxs(label: string, ixs: TransactionInstruction[], extraSigners: Keypair[] = []) {
  if (!me || busy) return; busy = true; setBusy(true);
  try {
    status(`${label}: waiting for wallet…`);
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }), ...ixs);
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash; tx.feePayer = me;
    if (extraSigners.length) tx.partialSign(...extraSigners); // the new position NFT mint signs its own creation
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    let sig: string;
    const st = wallet.features["solana:signTransaction"];
    if (st) {
      const [{ signedTransaction }] = await st.signTransaction({ account, chain: CHAIN, transaction: bytes });
      sig = await conn.sendRawTransaction(signedTransaction, { skipPreflight: false });
    } else {
      const [{ signature }] = await wallet.features["solana:signAndSendTransaction"].signAndSendTransaction({ account, chain: CHAIN, transaction: bytes });
      sig = (await import("bs58")).default.encode(signature);
    }
    status(`${label}: sent, confirming… <a href="${EXPLORER(sig, "tx")}" target="_blank" rel="noopener">/tx/${short(sig)}</a>`);
    const r = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (r.value.err) throw new Error("transaction failed on chain: " + JSON.stringify(r.value.err));
    // RPC nodes can lag a slot or two behind the confirmation: re-read until the wallet reflects this transaction.
    const snap = () => JSON.stringify([bal.sol, bal.usdc, bal.liq].map(String)) + (pos ? JSON.stringify(pos.state.metrics) : "");
    const before = snap();
    for (let i = 0; i < 10; i++) { await refresh(); if (snap() !== before) break; await new Promise((r) => setTimeout(r, 1500)); }
    status(`${label} confirmed · <a href="${EXPLORER(sig, "tx")}" target="_blank" rel="noopener">/tx/${sig}</a>`, "ok");
  } catch (e: any) {
    const logs = (e?.logs || []).find((l: string) => /Error Message|Error:/.test(l)) || "";
    status(`${label} failed: ${String(e?.message || e).slice(0, 220)} ${logs}`, "err");
  } finally { busy = false; setBusy(false); }
}
function setBusy(b: boolean) { for (const id of ["swap", "deposit", "withdraw", "claim"]) ($(id) as HTMLButtonElement).disabled = b; }
const wrap = (o: PublicKey, lamports: bigint) => [createAssociatedTokenAccountIdempotentInstruction(o, ata(o, WSOL), o, WSOL),
  ...(lamports > 0n ? [SystemProgram.transfer({ fromPubkey: o, toPubkey: ata(o, WSOL), lamports }), createSyncNativeInstruction(ata(o, WSOL))] : [])];
const unwrap = (o: PublicKey) => createCloseAccountInstruction(ata(o, WSOL), o, o); // returns any wrapped SOL to the wallet
const ataIx = (o: PublicKey, m: PublicKey) => createAssociatedTokenAccountIdempotentInstruction(o, ata(o, m), o, m);
const common = { poolAuthority: AUTH, pool: POOL, tokenAVault: VA, tokenBVault: VB, tokenAMint: WSOL, tokenBMint: USDC, tokenAProgram: TOKEN_PROGRAM_ID, tokenBProgram: TOKEN_PROGRAM_ID };
const posAccounts = (o: PublicKey, nft: PublicKey) => ({ ...common, position: positionPda(nft), tokenAAccount: ata(o, WSOL), tokenBAccount: ata(o, USDC), positionNftAccount: nftAccountPda(nft), signer: o });

async function doSwap() {
  if (!me) return; if (!quote()) { status("Enter a swap amount greater than 0.", "err"); return; }
  await refresh(); const q = quote(); if (!q) return;
  if (dirSolIn ? q.amt > bal.sol : q.amt > bal.usdc) { status(`Not enough ${dirSolIn ? "SOL" : "scUSDC"} for that swap.`, "err"); return; }
  const inMint = dirSolIn ? WSOL : USDC, outMint = dirSolIn ? USDC : WSOL;
  const ix = await (program.methods as any).swap2({ amount0: new BN(q.amt.toString()), amount1: new BN(q.min.toString()), swapMode: 0 }).accountsPartial({
    ...common, inputTokenAccount: ata(me, inMint), outputTokenAccount: ata(me, outMint), payer: me, referralTokenAccount: null }).instruction();
  await sendIxs(dirSolIn ? "Swap SOL → scUSDC" : "Swap scUSDC → SOL", [...wrap(me, dirSolIn ? q.amt : 0n), ataIx(me, USDC), ix, unwrap(me)]);
}
async function doDeposit() {
  if (!me) return; if (!lpQuote()) { status("Enter a SOL amount greater than 0.", "err"); return; }
  await refresh(); const q = lpQuote(); if (!q) return;
  if (q.maxU > bal.usdc) { status("Not enough scUSDC for that deposit: swap some SOL to scUSDC first.", "err"); return; }
  if (q.maxS + 20_000_000n > bal.sol) { status("Not enough SOL for that deposit (a new position also needs about 0.015 SOL of rent).", "err"); return; }
  const ixs: TransactionInstruction[] = [], signers: Keypair[] = [];
  let nft = pos?.nft;
  if (!nft) {
    const kp = Keypair.generate(); nft = kp.publicKey; signers.push(kp);
    ixs.push(await (program.methods as any).createPosition().accountsPartial({ owner: me, positionNftMint: nft, positionNftAccount: nftAccountPda(nft), pool: POOL,
      position: positionPda(nft), poolAuthority: AUTH, payer: me, tokenProgram: TOKEN_2022, systemProgram: SystemProgram.programId }).instruction());
  }
  ixs.push(await (program.methods as any).addLiquidity({ liquidityDelta: q.liq, tokenAAmountThreshold: new BN(q.maxS.toString()), tokenBAmountThreshold: new BN(q.maxU.toString()) })
    .accountsPartial(posAccounts(me, nft)).instruction());
  await sendIxs(signers.length ? "Open position and add liquidity" : "Add liquidity", [...wrap(me, q.maxS), ataIx(me, USDC), ...ixs, unwrap(me)], signers);
}
async function doClaim() {
  if (!me) return; await refresh();
  if (!pos) { status("You have no position in this pool yet: add liquidity first.", "err"); return; }
  const ix = await (program.methods as any).claimPositionFee().accountsPartial(posAccounts(me, pos.nft)).instruction();
  await sendIxs("Claim fees", [...wrap(me, 0n), ataIx(me, USDC), ix, unwrap(me)]);
}
async function doWithdraw() {
  if (!me || !pool) return; const raw = ($("wd-pct") as HTMLInputElement).value; const pct = parse(raw, 2);
  await refresh(); // remove a percent of the liquidity actually held now
  if (!pct || pct > 10_000n) { status("Enter a percent between 0.01 and 100.", "err"); return; }
  if (!pos || bal.liq === 0n) { status("You have no liquidity in this pool yet: add liquidity first.", "err"); return; }
  const liq = (bal.liq * pct) / 10_000n; if (liq === 0n) { status("That percent is less than one unit of liquidity.", "err"); return; }
  const w: any = math.getWithdrawQuote({ liquidityDelta: new BN(liq.toString()), minSqrtPrice: pool.sqrtMinPrice, maxSqrtPrice: pool.sqrtMaxPrice, sqrtPrice: pool.sqrtPrice,
    collectFeeMode: pool.collectFeeMode, tokenAAmount: pool.tokenAAmount, tokenBAmount: pool.tokenBAmount, liquidity: pool.liquidity } as any);
  const minA = new BN(((big(w.outAmountA) * 99n) / 100n).toString()), minB = new BN(((big(w.outAmountB) * 99n) / 100n).toString());
  const acc = posAccounts(me, pos.nft), ixs: TransactionInstruction[] = [];
  if (pct === 10_000n) {
    ixs.push(await (program.methods as any).removeAllLiquidity(minA, minB).accountsPartial(acc).instruction());
    ixs.push(await (program.methods as any).claimPositionFee().accountsPartial(acc).instruction());
    ixs.push(await (program.methods as any).closePosition().accountsPartial({ positionNftMint: pos.nft, positionNftAccount: nftAccountPda(pos.nft), pool: POOL, position: positionPda(pos.nft),
      poolAuthority: AUTH, rentReceiver: me, owner: me, tokenProgram: TOKEN_2022 }).instruction());
  } else ixs.push(await (program.methods as any).removeLiquidity({ liquidityDelta: new BN(liq.toString()), tokenAAmountThreshold: minA, tokenBAmountThreshold: minB }).accountsPartial(acc).instruction());
  await sendIxs(pct === 10_000n ? "Remove 100% and close position" : `Remove ${fmt(pct, 2)}% liquidity`, [...wrap(me, 0n), ataIx(me, USDC), ...ixs, unwrap(me)]);
}

// ---------- wallet (Wallet Standard: Phantom, Solflare, Backpack…) ----------
const { get, on } = getWallets();
const solWallets = () => get().filter((w: any) => w.chains.some((c: string) => c.startsWith("solana:")) && w.features["standard:connect"] && (w.features["solana:signTransaction"] || w.features["solana:signAndSendTransaction"]));
function showList() {
  const list = $("wallet-list"); list.innerHTML = ""; list.hidden = false;
  const ws = solWallets();
  if (!ws.length) { list.innerHTML = '<p class="small">No Solana wallet found. Install Phantom or Solflare, switch it to Devnet, then reload.</p>'; return; }
  for (const w of ws) { const b = document.createElement("button"); b.innerHTML = `<img alt="" src="${w.icon}"> ${w.name}`; b.onclick = () => connect(w); list.appendChild(b); }
}
async function connect(w: any) {
  const { accounts } = await w.features["standard:connect"].connect();
  if (!accounts?.length) return;
  wallet = w; account = accounts[0]; me = new PublicKey(account.address);
  $("connect-area").hidden = true; $("account").hidden = false;
  for (const id of ["swap-card", "lp-card", "pos-card"]) $(id).hidden = false;
  status(`Connected ${w.name} ${short(me.toBase58())} on Devnet.`); await refresh();
}
on("register", () => { if (!$("wallet-list").hidden) showList(); });

$("connect").onclick = showList;
$("dir-sol").onclick = () => { dirSolIn = true; $("dir-sol").classList.add("on"); $("dir-usdc").classList.remove("on"); $("swap-unit").textContent = "You pay (SOL)"; ($("swap-amt") as HTMLInputElement).placeholder = "e.g. 0.05"; quote(); };
$("dir-usdc").onclick = () => { dirSolIn = false; $("dir-usdc").classList.add("on"); $("dir-sol").classList.remove("on"); $("swap-unit").textContent = "You pay (scUSDC)"; ($("swap-amt") as HTMLInputElement).placeholder = "e.g. 2"; quote(); };
$("swap-amt").oninput = quote; $("lp-amt").oninput = lpQuote;
$("swap").onclick = doSwap; $("deposit").onclick = doDeposit; $("withdraw").onclick = doWithdraw; $("claim").onclick = doClaim;
const pl = $("prog-link") as HTMLAnchorElement; pl.href = EXPLORER(PROGRAM.toBase58()); pl.textContent = short(PROGRAM.toBase58());
const po = $("pool-link") as HTMLAnchorElement; po.href = EXPLORER(POOL.toBase58()); po.textContent = short(POOL.toBase58());
loadPool().catch((e) => status("Could not read the pool: " + e.message, "err"));
setInterval(() => { if (!busy) refresh().catch(() => {}); }, 20000);
