use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

declare_id!("Ds4eE9epLCkZxLrjMSCoRbT7fR9DpnQQJB86WCmj2PyK");

pub const MAX_REASON_LEN: usize = 64;
pub const PENDING_TX_TTL_SECONDS: i64 = 300; // 5 minutes
pub const DAY_SECONDS: i64 = 86_400;
/// Addresses the agent may pay on the fast path. Anything else needs owner approval.
pub const MAX_ALLOWED_DESTINATIONS: usize = 8;

/// The treasury is a data-less system account. The runtime refuses any transfer that
/// leaves it between 0 and the rent-exempt minimum, with an opaque error. Check it up
/// front so callers get a clear `TreasuryRentViolation` instead.
fn require_rent_safe_debit(treasury_lamports: u64, amount: u64) -> Result<()> {
    let remaining = treasury_lamports
        .checked_sub(amount)
        .ok_or(AgentGuardError::InsufficientVaultFunds)?;
    if remaining > 0 {
        let min_balance = Rent::get()?.minimum_balance(0);
        require!(
            remaining >= min_balance,
            AgentGuardError::TreasuryRentViolation
        );
    }
    Ok(())
}

#[program]
pub mod agentguard {
    use super::*;

    /// Owner initializes the PolicyVault PDA, authorizes an AI agent pubkey and sets the
    /// first allow-list of destinations the agent may pay without approval.
    pub fn initialize_vault(
        ctx: Context<InitializeVault>,
        tx_limit_lamports: u64,
        daily_limit_lamports: u64,
        allowed_destinations: Vec<Pubkey>,
    ) -> Result<()> {
        require!(tx_limit_lamports > 0, AgentGuardError::InvalidLimit);
        require!(
            daily_limit_lamports >= tx_limit_lamports,
            AgentGuardError::InvalidLimit
        );
        require!(
            allowed_destinations.len() <= MAX_ALLOWED_DESTINATIONS,
            AgentGuardError::AllowListFull
        );
        for (i, address) in allowed_destinations.iter().enumerate() {
            require!(
                !allowed_destinations[..i].contains(address),
                AgentGuardError::DestinationAlreadyAllowed
            );
        }

        let clock = Clock::get()?;
        let vault = &mut ctx.accounts.vault;
        vault.owner = ctx.accounts.owner.key();
        vault.agent = ctx.accounts.agent.key();
        vault.tx_limit_lamports = tx_limit_lamports;
        vault.daily_limit_lamports = daily_limit_lamports;
        vault.spent_today_lamports = 0;
        vault.last_reset_ts = clock.unix_timestamp;
        vault.is_frozen = false;
        vault.tx_nonce = 0;
        vault.bump = ctx.bumps.vault;
        vault.treasury_bump = ctx.bumps.treasury;
        vault.allowed_destinations = allowed_destinations;

        emit!(VaultInitializedEvent {
            vault: vault.key(),
            owner: vault.owner,
            agent: vault.agent,
            tx_limit_lamports,
            daily_limit_lamports,
            timestamp: clock.unix_timestamp,
        });

        Ok(())
    }

    /// Deposit SOL into the vault treasury PDA.
    pub fn deposit(ctx: Context<Deposit>, amount_lamports: u64) -> Result<()> {
        require!(amount_lamports > 0, AgentGuardError::InvalidAmount);

        // An empty treasury can't be funded with less than the rent-exempt minimum
        let balance_after = ctx
            .accounts
            .treasury
            .lamports()
            .checked_add(amount_lamports)
            .ok_or(AgentGuardError::MathOverflow)?;
        require!(
            balance_after >= Rent::get()?.minimum_balance(0),
            AgentGuardError::DepositBelowRentMinimum
        );

        let cpi_ctx = CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            Transfer {
                from: ctx.accounts.depositor.to_account_info(),
                to: ctx.accounts.treasury.to_account_info(),
            },
        );
        system_program::transfer(cpi_ctx, amount_lamports)?;

        emit!(VaultDepositedEvent {
            vault: ctx.accounts.vault.key(),
            depositor: ctx.accounts.depositor.key(),
            amount_lamports,
            new_balance: ctx.accounts.treasury.lamports(),
        });

        Ok(())
    }

    /// Owner updates single-tx and daily spending limits (UI or voice command).
    pub fn update_policy(
        ctx: Context<OwnerVaultAction>,
        tx_limit_lamports: u64,
        daily_limit_lamports: u64,
    ) -> Result<()> {
        require!(tx_limit_lamports > 0, AgentGuardError::InvalidLimit);
        require!(
            daily_limit_lamports >= tx_limit_lamports,
            AgentGuardError::InvalidLimit
        );

        let vault = &mut ctx.accounts.vault;
        vault.tx_limit_lamports = tx_limit_lamports;
        vault.daily_limit_lamports = daily_limit_lamports;

        emit!(PolicyUpdatedEvent {
            vault: vault.key(),
            owner: vault.owner,
            tx_limit_lamports,
            daily_limit_lamports,
        });

        Ok(())
    }

    /// Owner adds a destination the agent may pay on the fast path.
    pub fn add_allowed_destination(
        ctx: Context<OwnerVaultAction>,
        destination: Pubkey,
    ) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        require!(
            !vault.allowed_destinations.contains(&destination),
            AgentGuardError::DestinationAlreadyAllowed
        );
        require!(
            vault.allowed_destinations.len() < MAX_ALLOWED_DESTINATIONS,
            AgentGuardError::AllowListFull
        );
        vault.allowed_destinations.push(destination);

        emit!(AllowListChangedEvent {
            vault: vault.key(),
            destination,
            allowed: true,
        });
        Ok(())
    }

    /// Owner removes a destination: from then on every transfer to it needs approval.
    pub fn remove_allowed_destination(
        ctx: Context<OwnerVaultAction>,
        destination: Pubkey,
    ) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        let index = vault
            .allowed_destinations
            .iter()
            .position(|a| *a == destination)
            .ok_or(AgentGuardError::DestinationNotAllowed)?;
        vault.allowed_destinations.swap_remove(index);

        emit!(AllowListChangedEvent {
            vault: vault.key(),
            destination,
            allowed: false,
        });
        Ok(())
    }

    /// Owner activates or deactivates the Kill-Switch.
    pub fn set_frozen(ctx: Context<OwnerVaultAction>, frozen: bool) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.is_frozen = frozen;

        emit!(AgentFreezeToggledEvent {
            vault: vault.key(),
            owner: vault.owner,
            is_frozen: frozen,
            timestamp: Clock::get()?.unix_timestamp,
        });

        Ok(())
    }

    /// Fast path: Agent executes a transfer strictly within on-chain single & daily limits,
    /// and only to an address on the vault's allow-list.
    /// Reverts on-chain if frozen, over a limit, not allow-listed, or insufficient balance.
    pub fn agent_execute_transfer(
        ctx: Context<AgentExecuteTransfer>,
        amount_lamports: u64,
        reason: String,
    ) -> Result<()> {
        require!(amount_lamports > 0, AgentGuardError::InvalidAmount);
        require!(reason.len() <= MAX_REASON_LEN, AgentGuardError::ReasonTooLong);

        let clock = Clock::get()?;
        let vault = &mut ctx.accounts.vault;

        require!(!vault.is_frozen, AgentGuardError::AgentFrozen);

        if clock.unix_timestamp.saturating_sub(vault.last_reset_ts) >= DAY_SECONDS {
            vault.spent_today_lamports = 0;
            vault.last_reset_ts = clock.unix_timestamp;
        }

        require!(
            amount_lamports <= vault.tx_limit_lamports,
            AgentGuardError::ExceedsTxLimit
        );

        let new_spent = vault
            .spent_today_lamports
            .checked_add(amount_lamports)
            .ok_or(AgentGuardError::MathOverflow)?;
        require!(
            new_spent <= vault.daily_limit_lamports,
            AgentGuardError::ExceedsDailyLimit
        );

        // A stolen agent key can't pay an arbitrary address, even below the limits
        require!(
            vault
                .allowed_destinations
                .contains(&ctx.accounts.destination.key()),
            AgentGuardError::DestinationNotAllowed
        );

        require_rent_safe_debit(ctx.accounts.treasury.lamports(), amount_lamports)?;

        // Effects before interactions
        vault.spent_today_lamports = new_spent;

        let vault_key = vault.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"treasury",
            vault_key.as_ref(),
            &[vault.treasury_bump],
        ]];

        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.system_program.to_account_info(),
            Transfer {
                from: ctx.accounts.treasury.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
            },
            signer_seeds,
        );
        system_program::transfer(cpi_ctx, amount_lamports)?;

        emit!(TransferExecutedEvent {
            vault: vault_key,
            agent: ctx.accounts.agent.key(),
            destination: ctx.accounts.destination.key(),
            amount_lamports,
            spent_today_lamports: new_spent,
            reason,
            timestamp: clock.unix_timestamp,
        });

        Ok(())
    }

    /// Guarded path: Agent creates a PendingTx PDA when a transfer exceeds policy or is flagged risky.
    /// Zero SOL leaves the vault until the owner explicitly signs `approve_pending_tx`.
    pub fn agent_request_transfer(
        ctx: Context<AgentRequestTransfer>,
        amount_lamports: u64,
        risk_score: u8,
        reason: String,
    ) -> Result<()> {
        require!(amount_lamports > 0, AgentGuardError::InvalidAmount);
        require!(reason.len() <= MAX_REASON_LEN, AgentGuardError::ReasonTooLong);
        require!(risk_score <= 100, AgentGuardError::InvalidRiskScore);

        let clock = Clock::get()?;
        let vault = &mut ctx.accounts.vault;
        require!(!vault.is_frozen, AgentGuardError::AgentFrozen);

        let nonce = vault.tx_nonce;
        vault.tx_nonce = nonce
            .checked_add(1)
            .ok_or(AgentGuardError::MathOverflow)?;

        let pending = &mut ctx.accounts.pending_tx;
        pending.vault = vault.key();
        pending.nonce = nonce;
        pending.destination = ctx.accounts.destination.key();
        pending.amount_lamports = amount_lamports;
        pending.risk_score = risk_score;
        pending.reason = reason.clone();
        pending.created_at = clock.unix_timestamp;
        pending.expires_at = clock
            .unix_timestamp
            .checked_add(PENDING_TX_TTL_SECONDS)
            .ok_or(AgentGuardError::MathOverflow)?;
        pending.status = TxStatus::Pending;
        pending.bump = ctx.bumps.pending_tx;

        emit!(PendingTxCreatedEvent {
            vault: vault.key(),
            pending_tx: pending.key(),
            nonce,
            destination: pending.destination,
            amount_lamports,
            risk_score,
            reason,
            expires_at: pending.expires_at,
        });

        Ok(())
    }

    /// Owner approves a non-expired PendingTx after 2FA voice/biometric verification.
    pub fn approve_pending_tx(ctx: Context<ApprovePendingTx>) -> Result<()> {
        let clock = Clock::get()?;
        let pending = &mut ctx.accounts.pending_tx;

        require!(
            pending.status == TxStatus::Pending,
            AgentGuardError::TxNotPending
        );
        require!(
            clock.unix_timestamp <= pending.expires_at,
            AgentGuardError::TxExpired
        );
        require_rent_safe_debit(ctx.accounts.treasury.lamports(), pending.amount_lamports)?;

        let amount_lamports = pending.amount_lamports;
        let nonce = pending.nonce;

        // Effects before interactions (replay protection)
        pending.status = TxStatus::Approved;

        let vault = &ctx.accounts.vault;
        let vault_key = vault.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"treasury",
            vault_key.as_ref(),
            &[vault.treasury_bump],
        ]];

        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.system_program.to_account_info(),
            Transfer {
                from: ctx.accounts.treasury.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
            },
            signer_seeds,
        );
        system_program::transfer(cpi_ctx, amount_lamports)?;

        emit!(PendingTxApprovedEvent {
            vault: vault_key,
            pending_tx: pending.key(),
            nonce,
            destination: ctx.accounts.destination.key(),
            amount_lamports,
            timestamp: clock.unix_timestamp,
        });

        Ok(())
    }

    /// Owner rejects a PendingTx and can atomically freeze the agent (Kill-Switch).
    pub fn reject_pending_tx(ctx: Context<RejectPendingTx>, also_freeze: bool) -> Result<()> {
        let clock = Clock::get()?;
        let pending = &mut ctx.accounts.pending_tx;

        require!(
            pending.status == TxStatus::Pending,
            AgentGuardError::TxNotPending
        );

        pending.status = TxStatus::Rejected;

        let vault = &mut ctx.accounts.vault;
        if also_freeze {
            vault.is_frozen = true;
        }

        emit!(PendingTxRejectedEvent {
            vault: vault.key(),
            pending_tx: pending.key(),
            nonce: pending.nonce,
            also_freeze,
            timestamp: clock.unix_timestamp,
        });

        Ok(())
    }

    /// Anyone may clean up an expired PendingTx: the account is closed and its rent goes
    /// back to the agent that paid for it. No SOL leaves the treasury.
    pub fn expire_pending_tx(ctx: Context<ExpirePendingTx>) -> Result<()> {
        let clock = Clock::get()?;
        let pending = &mut ctx.accounts.pending_tx;

        require!(
            pending.status == TxStatus::Pending,
            AgentGuardError::TxNotPending
        );
        require!(
            clock.unix_timestamp > pending.expires_at,
            AgentGuardError::TxNotExpired
        );

        pending.status = TxStatus::Expired;

        emit!(PendingTxExpiredEvent {
            vault: ctx.accounts.vault.key(),
            pending_tx: pending.key(),
            nonce: pending.nonce,
            timestamp: clock.unix_timestamp,
        });

        Ok(())
    }

    /// Owner withdraws SOL directly from the treasury (works even while agent is frozen).
    pub fn withdraw_owner(ctx: Context<WithdrawOwner>, amount_lamports: u64) -> Result<()> {
        require!(amount_lamports > 0, AgentGuardError::InvalidAmount);
        // Withdrawing everything (to 0) is allowed; leaving dust below rent is not
        require_rent_safe_debit(ctx.accounts.treasury.lamports(), amount_lamports)?;

        let vault = &ctx.accounts.vault;
        let vault_key = vault.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"treasury",
            vault_key.as_ref(),
            &[vault.treasury_bump],
        ]];

        let cpi_ctx = CpiContext::new_with_signer(
            ctx.accounts.system_program.to_account_info(),
            Transfer {
                from: ctx.accounts.treasury.to_account_info(),
                to: ctx.accounts.owner.to_account_info(),
            },
            signer_seeds,
        );
        system_program::transfer(cpi_ctx, amount_lamports)?;

        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    /// CHECK: Agent public key authorized to initiate policy-checked transfers.
    pub agent: UncheckedAccount<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + VaultConfig::INIT_SPACE,
        seeds = [b"vault", owner.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, VaultConfig>,

    /// CHECK: System-owned PDA holding vault SOL funds (no data).
    #[account(
        mut,
        seeds = [b"treasury", vault.key().as_ref()],
        bump
    )]
    pub treasury: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub depositor: Signer<'info>,

    #[account(
        seeds = [b"vault", vault.owner.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    #[account(
        mut,
        seeds = [b"treasury", vault.key().as_ref()],
        bump = vault.treasury_bump
    )]
    pub treasury: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerVaultAction<'info> {
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner @ AgentGuardError::UnauthorizedOwner,
        seeds = [b"vault", owner.key().as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,
}

#[derive(Accounts)]
pub struct AgentExecuteTransfer<'info> {
    pub agent: Signer<'info>,

    #[account(
        mut,
        has_one = agent @ AgentGuardError::UnauthorizedAgent,
        seeds = [b"vault", vault.owner.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    #[account(
        mut,
        seeds = [b"treasury", vault.key().as_ref()],
        bump = vault.treasury_bump
    )]
    pub treasury: SystemAccount<'info>,

    /// CHECK: Transfer recipient account.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AgentRequestTransfer<'info> {
    #[account(mut)]
    pub agent: Signer<'info>,

    #[account(
        mut,
        has_one = agent @ AgentGuardError::UnauthorizedAgent,
        seeds = [b"vault", vault.owner.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    /// CHECK: Proposed transfer recipient stored in PendingTx.
    pub destination: UncheckedAccount<'info>,

    #[account(
        init,
        payer = agent,
        space = 8 + PendingTx::INIT_SPACE,
        seeds = [b"pending", vault.key().as_ref(), &vault.tx_nonce.to_le_bytes()],
        bump
    )]
    pub pending_tx: Account<'info, PendingTx>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ApprovePendingTx<'info> {
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AgentGuardError::UnauthorizedOwner,
        seeds = [b"vault", owner.key().as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    #[account(
        mut,
        seeds = [b"treasury", vault.key().as_ref()],
        bump = vault.treasury_bump
    )]
    pub treasury: SystemAccount<'info>,

    /// Closed after approval: rent goes back to the agent, and the closed account
    /// also makes a replayed approval impossible.
    #[account(
        mut,
        has_one = vault,
        has_one = destination,
        close = agent,
        seeds = [b"pending", vault.key().as_ref(), &pending_tx.nonce.to_le_bytes()],
        bump = pending_tx.bump
    )]
    pub pending_tx: Account<'info, PendingTx>,

    /// CHECK: Verified via `has_one = destination` on `pending_tx`.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,

    /// CHECK: Rent refund target; must be the vault's agent, which paid the PendingTx rent.
    #[account(mut, address = vault.agent @ AgentGuardError::UnauthorizedAgent)]
    pub agent: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct RejectPendingTx<'info> {
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner @ AgentGuardError::UnauthorizedOwner,
        seeds = [b"vault", owner.key().as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    #[account(
        mut,
        has_one = vault,
        close = agent,
        seeds = [b"pending", vault.key().as_ref(), &pending_tx.nonce.to_le_bytes()],
        bump = pending_tx.bump
    )]
    pub pending_tx: Account<'info, PendingTx>,

    /// CHECK: Rent refund target; must be the vault's agent, which paid the PendingTx rent.
    #[account(mut, address = vault.agent @ AgentGuardError::UnauthorizedAgent)]
    pub agent: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ExpirePendingTx<'info> {
    /// Anyone can trigger cleanup; it only pays the transaction fee.
    pub caller: Signer<'info>,

    #[account(
        seeds = [b"vault", vault.owner.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    #[account(
        mut,
        has_one = vault,
        close = agent,
        seeds = [b"pending", vault.key().as_ref(), &pending_tx.nonce.to_le_bytes()],
        bump = pending_tx.bump
    )]
    pub pending_tx: Account<'info, PendingTx>,

    /// CHECK: Rent refund target; must be the vault's agent, which paid the PendingTx rent.
    #[account(mut, address = vault.agent @ AgentGuardError::UnauthorizedAgent)]
    pub agent: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct WithdrawOwner<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        has_one = owner @ AgentGuardError::UnauthorizedOwner,
        seeds = [b"vault", owner.key().as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, VaultConfig>,

    #[account(
        mut,
        seeds = [b"treasury", vault.key().as_ref()],
        bump = vault.treasury_bump
    )]
    pub treasury: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct VaultConfig {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub tx_limit_lamports: u64,
    pub daily_limit_lamports: u64,
    pub spent_today_lamports: u64,
    pub last_reset_ts: i64,
    pub is_frozen: bool,
    pub tx_nonce: u64,
    pub bump: u8,
    pub treasury_bump: u8,
    // Kept last so the byte offsets of the fields above stay the same for clients
    #[max_len(8)] // MAX_ALLOWED_DESTINATIONS
    pub allowed_destinations: Vec<Pubkey>,
}

#[account]
#[derive(InitSpace)]
pub struct PendingTx {
    pub vault: Pubkey,
    pub nonce: u64,
    pub destination: Pubkey,
    pub amount_lamports: u64,
    pub risk_score: u8,
    #[max_len(64)]
    pub reason: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub status: TxStatus,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum TxStatus {
    Pending,
    Approved,
    Rejected,
    Expired,
}

#[event]
pub struct VaultInitializedEvent {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub tx_limit_lamports: u64,
    pub daily_limit_lamports: u64,
    pub timestamp: i64,
}

#[event]
pub struct VaultDepositedEvent {
    pub vault: Pubkey,
    pub depositor: Pubkey,
    pub amount_lamports: u64,
    pub new_balance: u64,
}

#[event]
pub struct PolicyUpdatedEvent {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub tx_limit_lamports: u64,
    pub daily_limit_lamports: u64,
}

#[event]
pub struct AllowListChangedEvent {
    pub vault: Pubkey,
    pub destination: Pubkey,
    pub allowed: bool,
}

#[event]
pub struct AgentFreezeToggledEvent {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub is_frozen: bool,
    pub timestamp: i64,
}

#[event]
pub struct TransferExecutedEvent {
    pub vault: Pubkey,
    pub agent: Pubkey,
    pub destination: Pubkey,
    pub amount_lamports: u64,
    pub spent_today_lamports: u64,
    pub reason: String,
    pub timestamp: i64,
}

#[event]
pub struct PendingTxCreatedEvent {
    pub vault: Pubkey,
    pub pending_tx: Pubkey,
    pub nonce: u64,
    pub destination: Pubkey,
    pub amount_lamports: u64,
    pub risk_score: u8,
    pub reason: String,
    pub expires_at: i64,
}

#[event]
pub struct PendingTxApprovedEvent {
    pub vault: Pubkey,
    pub pending_tx: Pubkey,
    pub nonce: u64,
    pub destination: Pubkey,
    pub amount_lamports: u64,
    pub timestamp: i64,
}

#[event]
pub struct PendingTxRejectedEvent {
    pub vault: Pubkey,
    pub pending_tx: Pubkey,
    pub nonce: u64,
    pub also_freeze: bool,
    pub timestamp: i64,
}

#[event]
pub struct PendingTxExpiredEvent {
    pub vault: Pubkey,
    pub pending_tx: Pubkey,
    pub nonce: u64,
    pub timestamp: i64,
}

// New variants are appended at the end so existing error codes stay the same.
#[error_code]
pub enum AgentGuardError {
    #[msg("Unauthorized: only vault owner can perform this action.")]
    UnauthorizedOwner,
    #[msg("Unauthorized: only the registered AI agent can perform this action.")]
    UnauthorizedAgent,
    #[msg("Agent is frozen by Guardian Kill-Switch.")]
    AgentFrozen,
    #[msg("Transfer amount must be greater than zero.")]
    InvalidAmount,
    #[msg("Policy limits must be positive and daily limit >= tx limit.")]
    InvalidLimit,
    #[msg("Transfer exceeds single-transaction auto-approval limit.")]
    ExceedsTxLimit,
    #[msg("Transfer exceeds daily auto-approval spending limit.")]
    ExceedsDailyLimit,
    #[msg("Insufficient SOL balance in vault treasury.")]
    InsufficientVaultFunds,
    #[msg("Reason string exceeds 64 bytes.")]
    ReasonTooLong,
    #[msg("Risk score must be between 0 and 100.")]
    InvalidRiskScore,
    #[msg("Pending transaction is no longer pending.")]
    TxNotPending,
    #[msg("Pending transaction has expired.")]
    TxExpired,
    #[msg("Arithmetic overflow.")]
    MathOverflow,
    #[msg("Pending transaction has not expired yet.")]
    TxNotExpired,
    #[msg("Transfer would leave the treasury below the rent-exempt minimum (withdraw all or leave enough).")]
    TreasuryRentViolation,
    #[msg("Deposit would leave the treasury below the rent-exempt minimum.")]
    DepositBelowRentMinimum,
    #[msg("Destination is not on the vault allow-list; the transfer needs owner approval.")]
    DestinationNotAllowed,
    #[msg("Destination is already on the allow-list.")]
    DestinationAlreadyAllowed,
    #[msg("Allow-list is full (max 8 addresses).")]
    AllowListFull,
}
