// Fund the hosted-app test wallet (ui-tester) with Devnet SOL from the lab deployer. Prints only public data.
import { SystemProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import * as L from "./lab.mjs";
const t = L.keyFile("ui-tester"), want = 0.6 * LAMPORTS_PER_SOL, has = await L.conn.getBalance(t.publicKey);
if (has < want) await L.send("Fund the hosted-app test wallet ui-tester", [SystemProgram.transfer({ fromPubkey: L.admin.publicKey, toPubkey: t.publicKey, lamports: Math.ceil(want - has) })], [L.admin]);
L.log({ label: "ui-tester", address: t.publicKey.toBase58(), lamports: await L.conn.getBalance(t.publicKey) });
