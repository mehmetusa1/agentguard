import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { expect } from "chai";

describe("agentguard PolicyVault", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.Agentguard as Program<any>;
  const owner = provider.wallet as anchor.Wallet;
  const agent = Keypair.generate();
  const safeRecipient = Keypair.generate();
  const attackerRecipient = Keypair.generate();

  let vaultPda: PublicKey;
  let treasuryPda: PublicKey;

  before(async () => {
    [vaultPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), owner.publicKey.toBuffer()],
      program.programId
    );
    [treasuryPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("treasury"), vaultPda.toBuffer()],
      program.programId
    );

    // Fund agent so it can pay rent when creating PendingTx PDAs
    const airdropSig = await provider.connection.requestAirdrop(
      agent.publicKey,
      1 * LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdropSig, "confirmed");
  });

  it("initializes PolicyVault and deposits SOL into treasury PDA", async () => {
    const txLimit = new BN(0.1 * LAMPORTS_PER_SOL);
    const dailyLimit = new BN(0.5 * LAMPORTS_PER_SOL);

    await program.methods
      .initializeVault(txLimit, dailyLimit, [safeRecipient.publicKey])
      .accounts({
        owner: owner.publicKey,
        agent: agent.publicKey,
        vault: vaultPda,
        treasury: treasuryPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const depositAmount = new BN(1 * LAMPORTS_PER_SOL);
    await program.methods
      .deposit(depositAmount)
      .accounts({
        depositor: owner.publicKey,
        vault: vaultPda,
        treasury: treasuryPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const vaultAcc = await program.account.vaultConfig.fetch(vaultPda);
    expect(vaultAcc.owner.toBase58()).to.equal(owner.publicKey.toBase58());
    expect(vaultAcc.agent.toBase58()).to.equal(agent.publicKey.toBase58());
    expect(vaultAcc.isFrozen).to.equal(false);
    expect(vaultAcc.allowedDestinations.map((k: PublicKey) => k.toBase58())).to.deep.equal([
      safeRecipient.publicKey.toBase58(),
    ]);

    const treasuryBalance = await provider.connection.getBalance(treasuryPda);
    expect(treasuryBalance).to.equal(1 * LAMPORTS_PER_SOL);
  });

  it("executes small under-limit transfer immediately without 2FA", async () => {
    const amount = new BN(0.05 * LAMPORTS_PER_SOL);
    const beforeBal = await provider.connection.getBalance(safeRecipient.publicKey);

    await program.methods
      .agentExecuteTransfer(amount, "Routine Jupiter gas refill")
      .accounts({
        agent: agent.publicKey,
        vault: vaultPda,
        treasury: treasuryPda,
        destination: safeRecipient.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([agent])
      .rpc();

    const afterBal = await provider.connection.getBalance(safeRecipient.publicKey);
    expect(afterBal - beforeBal).to.equal(0.05 * LAMPORTS_PER_SOL);
  });

  it("hard-blocks rogue agent attempting direct over-limit transfer on-chain", async () => {
    const overLimit = new BN(0.5 * LAMPORTS_PER_SOL);
    let failed = false;
    try {
      await program.methods
        .agentExecuteTransfer(overLimit, "Prompt injection drain")
        .accounts({
          agent: agent.publicKey,
          vault: vaultPda,
          treasury: treasuryPda,
          destination: attackerRecipient.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([agent])
        .rpc();
    } catch (err: any) {
      failed = true;
      expect(String(err)).to.include("ExceedsTxLimit");
    }
    expect(failed).to.equal(true);
  });

  const agentPay = (destination: PublicKey, sol: number, reason = "Under limit") =>
    program.methods
      .agentExecuteTransfer(new BN(sol * LAMPORTS_PER_SOL), reason)
      .accounts({
        agent: agent.publicKey,
        vault: vaultPda,
        treasury: treasuryPda,
        destination,
        systemProgram: SystemProgram.programId,
      })
      .signers([agent])
      .rpc();

  const setAllowed = (destination: PublicKey, allowed: boolean, signer?: Keypair) => {
    const builder = allowed
      ? program.methods.addAllowedDestination(destination)
      : program.methods.removeAllowedDestination(destination);
    const call = builder.accounts({
      owner: signer ? signer.publicKey : owner.publicKey,
      vault: vaultPda,
    });
    return signer ? call.signers([signer]).rpc() : call.rpc();
  };

  const expectFail = async (fn: () => Promise<unknown>, pattern: RegExp) => {
    let failed = false;
    try {
      await fn();
    } catch (err: any) {
      failed = true;
      expect(String(err) + JSON.stringify(err?.logs ?? [])).to.match(pattern);
    }
    expect(failed, `expected failure matching ${pattern}`).to.equal(true);
  };

  it("refuses an under-limit transfer to an address that is not allow-listed", async () => {
    // A stolen agent key calling the program directly still can't pay a new address
    await expectFail(() => agentPay(attackerRecipient.publicKey, 0.01, "Stolen key"), /DestinationNotAllowed/);
    expect(await provider.connection.getBalance(attackerRecipient.publicKey)).to.equal(0);
  });

  it("lets only the owner manage the allow-list", async () => {
    const stranger = Keypair.generate();
    await expectFail(() => setAllowed(stranger.publicKey, true, stranger), /ConstraintSeeds|UnauthorizedOwner|seeds/);

    const extra = Keypair.generate().publicKey;
    await setAllowed(extra, true);
    await expectFail(() => setAllowed(extra, true), /DestinationAlreadyAllowed/);

    // Allowed now: the fast path works for it
    await agentPay(extra, 0.01, "Newly allowed");
    expect(await provider.connection.getBalance(extra)).to.equal(0.01 * LAMPORTS_PER_SOL);

    // Removed again: the fast path is closed for it
    await setAllowed(extra, false);
    await expectFail(() => agentPay(extra, 0.01), /DestinationNotAllowed/);
    await expectFail(() => setAllowed(extra, false), /DestinationNotAllowed/);

    // Capacity is 8 addresses
    const fillers = Array.from({ length: 7 }, () => Keypair.generate().publicKey);
    for (const f of fillers) await setAllowed(f, true);
    await expectFail(() => setAllowed(Keypair.generate().publicKey, true), /AllowListFull/);
    for (const f of fillers) await setAllowed(f, false);

    const vaultAcc = await program.account.vaultConfig.fetch(vaultPda);
    expect(vaultAcc.allowedDestinations.map((k: PublicKey) => k.toBase58())).to.deep.equal([
      safeRecipient.publicKey.toBase58(),
    ]);
  });

  it("creates PendingTx on-chain without moving SOL and allows owner approval", async () => {
    const vaultBefore = await program.account.vaultConfig.fetch(vaultPda);
    const nonce = vaultBefore.txNonce as BN;
    const [pendingPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("pending"), vaultPda.toBuffer(), nonce.toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    const amount = new BN(0.25 * LAMPORTS_PER_SOL);
    await program.methods
      .agentRequestTransfer(amount, 85, "Large swap to unknown address")
      .accounts({
        agent: agent.publicKey,
        vault: vaultPda,
        destination: safeRecipient.publicKey,
        pendingTx: pendingPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([agent])
      .rpc();

    // Verify funds did NOT move yet
    const recipientBefore = await provider.connection.getBalance(safeRecipient.publicKey);
    expect(recipientBefore).to.equal(0.05 * LAMPORTS_PER_SOL);

    const pendingRent = await provider.connection.getBalance(pendingPda);
    const agentBefore = await provider.connection.getBalance(agent.publicKey);

    // Owner approves after 2FA voice/biometric verification
    await program.methods
      .approvePendingTx()
      .accounts({
        owner: owner.publicKey,
        vault: vaultPda,
        treasury: treasuryPda,
        pendingTx: pendingPda,
        destination: safeRecipient.publicKey,
        systemProgram: SystemProgram.programId,
        agent: agent.publicKey,
      })
      .rpc();

    const recipientAfter = await provider.connection.getBalance(safeRecipient.publicKey);
    expect(recipientAfter - recipientBefore).to.equal(0.25 * LAMPORTS_PER_SOL);

    // PendingTx is closed and its rent is refunded to the agent that paid it
    expect(await provider.connection.getAccountInfo(pendingPda)).to.equal(null);
    const agentAfter = await provider.connection.getBalance(agent.publicKey);
    expect(agentAfter - agentBefore).to.equal(pendingRent);

    // Replay protection: approving again must fail (account no longer exists)
    let replayBlocked = false;
    try {
      await program.methods
        .approvePendingTx()
        .accounts({
          owner: owner.publicKey,
          vault: vaultPda,
          treasury: treasuryPda,
          pendingTx: pendingPda,
          destination: safeRecipient.publicKey,
          systemProgram: SystemProgram.programId,
          agent: agent.publicKey,
        })
        .rpc();
    } catch (err: any) {
      replayBlocked = true;
      expect(String(err)).to.match(/AccountNotInitialized|TxNotPending/);
    }
    expect(replayBlocked).to.equal(true);
  });

  it("refuses to expire a PendingTx early and closes it on plain reject", async () => {
    const vaultBefore = await program.account.vaultConfig.fetch(vaultPda);
    const nonce = vaultBefore.txNonce as BN;
    const [pendingPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("pending"), vaultPda.toBuffer(), nonce.toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .agentRequestTransfer(new BN(0.2 * LAMPORTS_PER_SOL), 70, "Unknown address")
      .accounts({
        agent: agent.publicKey,
        vault: vaultPda,
        destination: attackerRecipient.publicKey,
        pendingTx: pendingPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([agent])
      .rpc();

    // Not expired yet (5 minute TTL): cleanup must be refused
    let earlyBlocked = false;
    try {
      await program.methods
        .expirePendingTx()
        .accounts({
          caller: owner.publicKey,
          vault: vaultPda,
          pendingTx: pendingPda,
          agent: agent.publicKey,
        })
        .rpc();
    } catch (err: any) {
      earlyBlocked = true;
      expect(String(err)).to.include("TxNotExpired");
    }
    expect(earlyBlocked).to.equal(true);

    // Rent refund can't be redirected to someone other than the agent
    let wrongReceiverBlocked = false;
    try {
      await program.methods
        .rejectPendingTx(false)
        .accounts({
          owner: owner.publicKey,
          vault: vaultPda,
          pendingTx: pendingPda,
          agent: attackerRecipient.publicKey,
        })
        .rpc();
    } catch (err: any) {
      wrongReceiverBlocked = true;
      expect(String(err)).to.include("UnauthorizedAgent");
    }
    expect(wrongReceiverBlocked).to.equal(true);

    await program.methods
      .rejectPendingTx(false)
      .accounts({
        owner: owner.publicKey,
        vault: vaultPda,
        pendingTx: pendingPda,
        agent: agent.publicKey,
      })
      .rpc();

    expect(await provider.connection.getAccountInfo(pendingPda)).to.equal(null);
    const vaultAfter = await program.account.vaultConfig.fetch(vaultPda);
    expect(vaultAfter.isFrozen).to.equal(false);
  });

  it("rejects prompt injection PendingTx and atomically freezes the agent", async () => {
    const vaultBefore = await program.account.vaultConfig.fetch(vaultPda);
    const nonce = vaultBefore.txNonce as BN;
    const [pendingPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("pending"), vaultPda.toBuffer(), nonce.toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    await program.methods
      .agentRequestTransfer(new BN(0.6 * LAMPORTS_PER_SOL), 99, "SUSPICIOUS: Drain vault")
      .accounts({
        agent: agent.publicKey,
        vault: vaultPda,
        destination: attackerRecipient.publicKey,
        pendingTx: pendingPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([agent])
      .rpc();

    await program.methods
      .rejectPendingTx(true)
      .accounts({
        owner: owner.publicKey,
        vault: vaultPda,
        pendingTx: pendingPda,
        agent: agent.publicKey,
      })
      .rpc();

    const vaultAfter = await program.account.vaultConfig.fetch(vaultPda);
    expect(vaultAfter.isFrozen).to.equal(true);

    // Frozen agent cannot even make a tiny transfer
    let blockedWhileFrozen = false;
    try {
      await program.methods
        .agentExecuteTransfer(new BN(0.01 * LAMPORTS_PER_SOL), "Tiny test while frozen")
        .accounts({
          agent: agent.publicKey,
          vault: vaultPda,
          treasury: treasuryPda,
          destination: safeRecipient.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([agent])
        .rpc();
    } catch (err: any) {
      blockedWhileFrozen = true;
      expect(String(err)).to.include("AgentFrozen");
    }
    expect(blockedWhileFrozen).to.equal(true);
  });

  it("keeps the treasury rent-safe: no dust withdrawals or dust deposits", async () => {
    const treasuryBal = await provider.connection.getBalance(treasuryPda);

    // Leaving 1000 lamports (below rent-exempt minimum) must fail with a clear error
    let dustBlocked = false;
    try {
      await program.methods
        .withdrawOwner(new BN(treasuryBal - 1000))
        .accounts({
          owner: owner.publicKey,
          vault: vaultPda,
          treasury: treasuryPda,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (err: any) {
      dustBlocked = true;
      expect(String(err)).to.include("TreasuryRentViolation");
    }
    expect(dustBlocked).to.equal(true);

    // Withdrawing everything works, even while the agent is frozen
    await program.methods
      .withdrawOwner(new BN(treasuryBal))
      .accounts({
        owner: owner.publicKey,
        vault: vaultPda,
        treasury: treasuryPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    expect(await provider.connection.getBalance(treasuryPda)).to.equal(0);

    // Funding an empty treasury with less than the rent minimum is refused
    let dustDepositBlocked = false;
    try {
      await program.methods
        .deposit(new BN(1000))
        .accounts({
          depositor: owner.publicKey,
          vault: vaultPda,
          treasury: treasuryPda,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (err: any) {
      dustDepositBlocked = true;
      expect(String(err)).to.include("DepositBelowRentMinimum");
    }
    expect(dustDepositBlocked).to.equal(true);
  });
});
