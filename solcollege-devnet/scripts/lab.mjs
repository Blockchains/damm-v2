// Shared helpers for the Sol.College Devnet Meteora DAMM v2 lab. Never prints keys or the RPC URL.
import fs from "node:fs";
import os from "node:os";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction,
  TOKEN_PROGRAM_ID, NATIVE_MINT, getAccount } from "@solana/spl-token";
import { CpAmm } from "@meteora-ag/cp-amm-sdk";

export const IDL = JSON.parse(fs.readFileSync(new URL("../idl.json", import.meta.url)));
export const PROGRAM = new PublicKey(IDL.address);
export const SCUSDC = new PublicKey("8i2keWjdoHm1ZHzSqkrSXUHxRW1nxmhQZEitnmBAz5hb"); // Sol.College practice quote token (shared with the Orca and Raydium labs)
export const WSOL = NATIVE_MINT;
export const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export { TOKEN_PROGRAM_ID, LAMPORTS_PER_SOL };
export const MIN_SQRT_PRICE = new anchor.BN("4295048016"), MAX_SQRT_PRICE = new anchor.BN("79226673521066979257578248091");

const cfg = fs.readFileSync(os.homedir() + "/.config/solana/cli/config.yml", "utf8");
const RPC_URL = process.env.RPC_URL || cfg.match(/json_rpc_url:\s*"?([^"\n]+)"?/)[1];
export const conn = new Connection(RPC_URL, "confirmed");
// Pure math only (quotes, liquidity deltas). The SDK's own instruction builders target Meteora's program id, so instructions here come from this deployment's IDL.
export const math = new CpAmm(conn);
const loadKp = (p) => Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(p))));
export const admin = loadKp(os.homedir() + "/.config/solana/id.json");
const KEYDIR = process.env.KEYDIR || os.homedir() + "/.config/solcollege-damm";
export function keyFile(name) {
  const p = `${KEYDIR}/${name}.json`;
  if (!fs.existsSync(p)) fs.writeFileSync(p, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return loadKp(p);
}
export const program = (kp) => new anchor.Program(IDL, new anchor.AnchorProvider(conn, new anchor.Wallet(kp), { commitment: "confirmed" }));

const STATE = new URL("./state.json", import.meta.url);
export const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE)) : {};
export const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1) + "\n");
fs.mkdirSync(new URL("./logs/", import.meta.url), { recursive: true });
const LOG = new URL(`./logs/meteora-damm-v2-${new Date().toISOString().slice(0, 10)}.jsonl`, import.meta.url);
// BN values are written in decimal (BN.toJSON would give hex).
const dec = (v) => (typeof v === "bigint" || anchor.BN.isBN(v) ? v.toString() : v);
export const log = (o) => { const r = { t: new Date().toISOString() }; for (const k in o) r[k] = dec(o[k]); const s = JSON.stringify(r); fs.appendFileSync(LOG, s + "\n"); console.log(s); };

const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const u64le = (n) => new anchor.BN(n).toArrayLike(Buffer, "le", 8);
const sorted = (a, b) => (Buffer.compare(a.toBuffer(), b.toBuffer()) > 0 ? [a.toBuffer(), b.toBuffer()] : [b.toBuffer(), a.toBuffer()]);
export const POOL_AUTHORITY = pda([Buffer.from("pool_authority")]);
export const EVENT_AUTHORITY = pda([Buffer.from("__event_authority")]);
export const configPda = (index) => pda([Buffer.from("config"), u64le(index)]);
export const operatorPda = (who) => pda([Buffer.from("operator"), who.toBuffer()]);
export const poolPda = (config, a, b) => pda([Buffer.from("pool"), config.toBuffer(), ...sorted(a, b)]);
export const positionPda = (nft) => pda([Buffer.from("position"), nft.toBuffer()]);
export const positionNftAccountPda = (nft) => pda([Buffer.from("position_nft_account"), nft.toBuffer()]);
export const vaultPda = (mint, pool) => pda([Buffer.from("token_vault"), mint.toBuffer(), pool.toBuffer()]);
export const ata = (owner, mint) => getAssociatedTokenAddressSync(mint, owner, true);

export async function send(label, ixs, signers, extra = {}) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...ixs);
  for (let attempt = 0; ; attempt++) {
    try {
      const sig = await anchor.web3.sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
      log({ label, ok: true, sig, ...extra }); return sig;
    } catch (e) {
      if (attempt < 2 && /blockhash|expired|timed out|429|fetch failed|TLS/i.test(String(e))) continue;
      log({ label, ok: false, err: String(e).slice(0, 400), logs: (e.logs || []).slice(-6) }); throw e;
    }
  }
}
// Negative case: skip preflight so the rejection lands on-chain with its error and signature.
export async function sendExpectFail(label, ixs, signers) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...ixs);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash; tx.feePayer = signers[0].publicKey; tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed").catch(() => {});
  let t; for (let i = 0; i < 20 && !t; i++) { t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (!t) await new Promise((r) => setTimeout(r, 1500)); }
  const logs = (t?.meta?.logMessages || []).filter((l) => /Error|failed|AnchorError/.test(l)).slice(0, 2);
  const rejected = !!t?.meta?.err;
  log({ label, ok: rejected, expected_failure: true, sig, err: t?.meta?.err, logs });
  if (!rejected) throw new Error("expected rejection did not happen: " + label);
  return sig;
}
export const wrapIxs = (owner, lamports) => [
  createAssociatedTokenAccountIdempotentInstruction(owner, ata(owner, WSOL), owner, WSOL),
  SystemProgram.transfer({ fromPubkey: owner, toPubkey: ata(owner, WSOL), lamports }), createSyncNativeInstruction(ata(owner, WSOL)),
];
export const ataIx = (payer, owner, mint) => createAssociatedTokenAccountIdempotentInstruction(payer, ata(owner, mint), owner, mint);
export const bal = async (acc) => { try { return (await getAccount(conn, acc)).amount; } catch { return 0n; } };
// Base fee: fee time scheduler with no periods = a flat fee. Borsh layout of BorshFeeTimeScheduler (27 bytes).
export function flatBaseFee(cliffFeeNumerator) {
  const b = Buffer.alloc(27); b.writeBigUInt64LE(BigInt(cliffFeeNumerator), 0); // number_of_period, period_frequency, reduction_factor, base_fee_mode = 0
  return { data: [...b] };
}
export const now = async () => new anchor.BN((await conn.getBlockTime(await conn.getSlot("confirmed"))) ?? Math.floor(Date.now() / 1000));
