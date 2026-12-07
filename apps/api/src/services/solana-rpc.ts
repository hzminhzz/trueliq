import {
  address,
  createSolanaRpc,
  isAddress,
  isSignature,
  isSome,
  signature,
  type Address,
  type Base64EncodedWireTransaction,
} from "@solana/kit";
import {
  findAssociatedTokenPda as findSplAssociatedTokenPda,
  getMintDecoder as getSplMintDecoder,
} from "@solana-program/token";
import {
  AccountState,
  findAssociatedTokenPda as findToken2022AssociatedTokenPda,
  getMintDecoder as getToken2022MintDecoder,
} from "@solana-program/token-2022";
import { Context, Data, Duration, Effect, Layer } from "effect";
import { AppConfig } from "../config.ts";

export const SYSTEM_PROGRAM_ADDRESS = "11111111111111111111111111111111" as const;
export const SPL_TOKEN_PROGRAM_ADDRESS = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as const;
export const TOKEN_2022_PROGRAM_ADDRESS = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" as const;

const LAMPORTS_PER_SOL = 1_000_000_000;
const RPC_MAX_ATTEMPTS = 4;

export function sanitizeRpcJsonValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    const asNumber = Number(value);
    return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeRpcJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeRpcJsonValue(v);
    }
    return out;
  }
  return value;
}

export class SolanaInvalidAddressError extends Data.TaggedError("SolanaInvalidAddressError")<{
  readonly address: string;
  readonly message: string;
}> {}

export class SolanaRpcError extends Data.TaggedError("SolanaRpcError")<{
  readonly method: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class SolanaSignatureVerificationError extends Data.TaggedError(
  "SolanaSignatureVerificationError",
)<{
  readonly signature: string;
  readonly reason: "invalid_signature" | "not_found" | "not_confirmed" | "tx_failed";
  readonly err?: unknown;
  readonly message: string;
}> {}

export type SolanaError =
  | SolanaInvalidAddressError
  | SolanaRpcError
  | SolanaSignatureVerificationError;

export interface MintAudit {
  readonly mint: string;
  readonly tokenProgram: string;
  readonly tokenProgramLabel: "SPL" | "Token-2022";
  readonly decimals: number;
  readonly supplyRaw: string;
  readonly isInitialized: boolean;
  readonly mintAuthority: string | null;
  readonly freezeAuthority: string | null;
  readonly extensionKinds: ReadonlyArray<string>;
  readonly transferFeeBps: number;
  readonly permanentDelegate: string | null;
  readonly pausable: boolean;
  readonly paused: boolean;
  readonly defaultAccountStateFrozen: boolean;
  readonly scaledUiMultiplier: number | null;
  readonly nonTransferable: boolean;
  readonly transferHookProgramId: string | null;
}

export interface SolBalanceResult {
  readonly lamports: bigint;
  readonly sol: number;
}

export interface EpochAndSlotResult {
  readonly epoch: string;
  readonly slot: string;
}

export interface SimulateSwapParams {
  readonly swapTransactionBase64: string;
  readonly walletAddress: string;
  readonly outputMint: string;
  readonly outputTokenProgram: string;
}

export interface SimulateSwapResult {
  readonly destAta: string;
  readonly destTokenProgram: string;
  readonly err: unknown | null;
  readonly unitsConsumed: number | null;
  readonly postTokenBalancesReturned: boolean;
  readonly destAtaDeltaRaw: bigint;
  readonly logsPreview: ReadonlyArray<string>;
}

export interface VerifyConfirmedSignatureResult {
  readonly confirmed: boolean;
  readonly slot: number | null;
  readonly err: unknown | null;
}

export interface SolanaRpcClientShape {
  readonly auditMints: (
    mints: ReadonlyArray<string>,
  ) => Effect.Effect<Map<string, MintAudit>, SolanaInvalidAddressError | SolanaRpcError>;
  readonly getSolBalance: (
    walletAddress: string,
  ) => Effect.Effect<SolBalanceResult, SolanaInvalidAddressError | SolanaRpcError>;
  readonly getEpochAndSlot: () => Effect.Effect<EpochAndSlotResult, SolanaRpcError>;
  readonly simulateSwapTransaction: (
    params: SimulateSwapParams,
  ) => Effect.Effect<SimulateSwapResult, SolanaInvalidAddressError | SolanaRpcError>;
  readonly verifyConfirmedSignature: (
    txSignature: string,
  ) => Effect.Effect<
    VerifyConfirmedSignatureResult,
    SolanaSignatureVerificationError | SolanaRpcError
  >;
}

function readU64LeAtOffset(bytes: Uint8Array, offset: number): bigint {
  if (bytes.length < offset + 8) {
    throw new Error(`Account data too short (${bytes.length} bytes) for u64 at offset ${offset}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getBigUint64(offset, true);
}

function isRetryableRpcError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("429") ||
    msg.includes("Too Many Requests") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504") ||
    msg.includes("fetch failed") ||
    msg.includes("ECONNRESET")
  );
}

function withRpcRetry<T>(
  method: string,
  fn: () => Promise<T>,
): Effect.Effect<T, SolanaRpcError> {
  return Effect.gen(function* () {
    let lastError: unknown;
    for (let attempt = 0; attempt < RPC_MAX_ATTEMPTS; attempt++) {
      const result = yield* Effect.result(
        Effect.tryPromise({
          try: fn,
          catch: (cause) => cause,
        }),
      );
      if (result._tag === "Success") {
        return result.success;
      }
      lastError = result.failure;
      if (!isRetryableRpcError(lastError) || attempt === RPC_MAX_ATTEMPTS - 1) {
        return yield* Effect.fail(
          new SolanaRpcError({
            method,
            message: `Solana RPC ${method} failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
            cause: lastError,
          }),
        );
      }
      const backoffMs = Math.min(8_000, 750 * 2 ** attempt) + Math.floor(Math.random() * 250);
      yield* Effect.sleep(Duration.millis(backoffMs));
    }

    return yield* Effect.fail(
      new SolanaRpcError({
        method,
        message: `Solana RPC ${method} exhausted retries`,
        cause: lastError,
      }),
    );
  });
}

function validateAddress(
  value: string,
  label: string,
): Effect.Effect<Address, SolanaInvalidAddressError> {
  if (!isAddress(value)) {
    return Effect.fail(
      new SolanaInvalidAddressError({
        address: value,
        message: `Invalid Solana ${label} address`,
      }),
    );
  }
  return Effect.succeed(address(value));
}

export class SolanaRpcClient extends Context.Service<SolanaRpcClient, SolanaRpcClientShape>()(
  "@trueliq/api/SolanaRpcClient",
) {
  static readonly layer: Layer.Layer<SolanaRpcClient, never, AppConfig> = Layer.effect(
    SolanaRpcClient,
    Effect.gen(function* () {
      const cfg = yield* AppConfig;
      const rpc = createSolanaRpc(cfg.solanaRpcUrl);
      const splMintDecoder = getSplMintDecoder();
      const t22MintDecoder = getToken2022MintDecoder();

      const getEpochAndSlot: SolanaRpcClientShape["getEpochAndSlot"] = () =>
        withRpcRetry("getEpochInfo", () => rpc.getEpochInfo().send()).pipe(
          Effect.map((info) => ({
            epoch: info.epoch.toString(),
            slot: info.absoluteSlot.toString(),
          })),
        );

      const auditMints: SolanaRpcClientShape["auditMints"] = (mints) =>
        Effect.gen(function* () {
          const result = new Map<string, MintAudit>();
          if (mints.length === 0) {
            return result;
          }

          const uniqueMints = [...new Set(mints)];
          const parsedAddresses: Address[] = [];
          for (const mint of uniqueMints) {
            parsedAddresses.push(yield* validateAddress(mint, "mint"));
          }

          const epochInfo = yield* withRpcRetry("getEpochInfo", () =>
            rpc.getEpochInfo().send(),
          );
          const currentEpoch = epochInfo.epoch;
          const nowSec = BigInt(Math.floor(Date.now() / 1000));

          for (let offset = 0; offset < parsedAddresses.length; offset += 100) {
            const addrChunk = parsedAddresses.slice(offset, offset + 100);
            const mintChunk = uniqueMints.slice(offset, offset + 100);

            const multiResp = yield* withRpcRetry("getMultipleAccounts", () =>
              rpc.getMultipleAccounts(addrChunk, { encoding: "base64" }).send(),
            );

            for (let i = 0; i < mintChunk.length; i++) {
              const mint = mintChunk[i]!;
              const acct = multiResp.value[i];
              if (!acct) {
                return yield* Effect.fail(
                  new SolanaRpcError({
                    method: "auditMints",
                    message: `Mint account not found on-chain: ${mint}`,
                  }),
                );
              }

              const owner = String(acct.owner);
              if (
                owner !== SPL_TOKEN_PROGRAM_ADDRESS &&
                owner !== TOKEN_2022_PROGRAM_ADDRESS
              ) {
                return yield* Effect.fail(
                  new SolanaRpcError({
                    method: "auditMints",
                    message: `Account ${mint} is owned by ${owner}, not SPL Token or Token-2022`,
                  }),
                );
              }

              const tokenProgramLabel: "SPL" | "Token-2022" =
                owner === TOKEN_2022_PROGRAM_ADDRESS ? "Token-2022" : "SPL";
              const rawBytes = new Uint8Array(Buffer.from(acct.data[0], "base64"));

              const audit = yield* Effect.try({
                try: (): MintAudit => {
                  let decimals = 0;
                  let supplyRaw = "0";
                  let isInitialized = false;
                  let mintAuthority: string | null = null;
                  let freezeAuthority: string | null = null;
                  const extensionKinds: string[] = [];
                  let transferFeeBps = 0;
                  let permanentDelegate: string | null = null;
                  let pausable = false;
                  let paused = false;
                  let defaultAccountStateFrozen = false;
                  let scaledUiMultiplier: number | null = null;
                  let nonTransferable = false;
                  let transferHookProgramId: string | null = null;

                  if (tokenProgramLabel === "SPL") {
                    const decoded = splMintDecoder.decode(rawBytes);
                    decimals = decoded.decimals;
                    supplyRaw = decoded.supply.toString();
                    isInitialized = decoded.isInitialized;
                    mintAuthority = isSome(decoded.mintAuthority)
                      ? String(decoded.mintAuthority.value)
                      : null;
                    freezeAuthority = isSome(decoded.freezeAuthority)
                      ? String(decoded.freezeAuthority.value)
                      : null;
                  } else {
                    const decoded = t22MintDecoder.decode(rawBytes);
                    decimals = decoded.decimals;
                    supplyRaw = decoded.supply.toString();
                    isInitialized = decoded.isInitialized;
                    mintAuthority = isSome(decoded.mintAuthority)
                      ? String(decoded.mintAuthority.value)
                      : null;
                    freezeAuthority = isSome(decoded.freezeAuthority)
                      ? String(decoded.freezeAuthority.value)
                      : null;

                    if (isSome(decoded.extensions)) {
                      for (const ext of decoded.extensions.value) {
                        extensionKinds.push(ext.__kind);
                        switch (ext.__kind) {
                          case "TransferFeeConfig": {
                            const activeFee =
                              currentEpoch >= ext.newerTransferFee.epoch
                                ? ext.newerTransferFee
                                : ext.olderTransferFee;
                            transferFeeBps = activeFee.transferFeeBasisPoints;
                            break;
                          }
                          case "PermanentDelegate": {
                            permanentDelegate = String(ext.delegate);
                            break;
                          }
                          case "PausableConfig": {
                            pausable = true;
                            paused = ext.paused;
                            break;
                          }
                          case "DefaultAccountState": {
                            defaultAccountStateFrozen = ext.state === AccountState.Frozen;
                            break;
                          }
                          case "ScaledUiAmountConfig": {
                            scaledUiMultiplier =
                              nowSec >= ext.newMultiplierEffectiveTimestamp
                                ? ext.newMultiplier
                                : ext.multiplier;
                            break;
                          }
                          case "NonTransferable": {
                            nonTransferable = true;
                            break;
                          }
                          case "TransferHook": {
                            const hookId = String(ext.programId);
                            transferHookProgramId =
                              hookId === SYSTEM_PROGRAM_ADDRESS ? null : hookId;
                            break;
                          }
                          default:
                            break;
                        }
                      }
                    }
                  }

                  return {
                    mint,
                    tokenProgram: owner,
                    tokenProgramLabel,
                    decimals,
                    supplyRaw,
                    isInitialized,
                    mintAuthority,
                    freezeAuthority,
                    extensionKinds,
                    transferFeeBps,
                    permanentDelegate,
                    pausable,
                    paused,
                    defaultAccountStateFrozen,
                    scaledUiMultiplier,
                    nonTransferable,
                    transferHookProgramId,
                  };
                },
                catch: (cause) =>
                  new SolanaRpcError({
                    method: "auditMints",
                    message: `Failed to decode ${tokenProgramLabel} mint data for ${mint}`,
                    cause,
                  }),
              });

              result.set(mint, audit);
            }
          }

          return result;
        });

      const getSolBalance: SolanaRpcClientShape["getSolBalance"] = (walletAddress) =>
        Effect.gen(function* () {
          const walletAddr = yield* validateAddress(walletAddress, "wallet");
          const resp = yield* withRpcRetry("getBalance", () =>
            rpc.getBalance(walletAddr).send(),
          );
          const lamports = BigInt(resp.value);
          return {
            lamports,
            sol: Number(lamports) / LAMPORTS_PER_SOL,
          };
        });

      const simulateSwapTransaction: SolanaRpcClientShape["simulateSwapTransaction"] = ({
        swapTransactionBase64,
        walletAddress,
        outputMint,
        outputTokenProgram,
      }) =>
        Effect.gen(function* () {
          const walletAddr = yield* validateAddress(walletAddress, "wallet");
          const mintAddr = yield* validateAddress(outputMint, "outputMint");
          const programAddr = yield* validateAddress(outputTokenProgram, "outputTokenProgram");

          const isT22 = outputTokenProgram === TOKEN_2022_PROGRAM_ADDRESS;

          const [destAta] = yield* Effect.tryPromise({
            try: () =>
              isT22
                ? findToken2022AssociatedTokenPda({
                    owner: walletAddr,
                    tokenProgram: programAddr,
                    mint: mintAddr,
                  })
                : findSplAssociatedTokenPda({
                    owner: walletAddr,
                    tokenProgram: programAddr,
                    mint: mintAddr,
                  }),
            catch: (cause) =>
              new SolanaRpcError({
                method: "findAssociatedTokenPda",
                message: `Failed to derive destination ATA for mint ${outputMint}`,
                cause,
              }),
          });

          const preInfo = yield* withRpcRetry("getAccountInfo", () =>
            rpc.getAccountInfo(destAta, { encoding: "base64" }).send(),
          );

          let preDestBalance = 0n;
          if (preInfo.value?.data?.[0]) {
            const preBytes = new Uint8Array(Buffer.from(preInfo.value.data[0], "base64"));
            if (preBytes.length >= 72) {
              preDestBalance = readU64LeAtOffset(preBytes, 64);
            }
          }

          const simResp = yield* withRpcRetry("simulateTransaction", () =>
            rpc
              .simulateTransaction(swapTransactionBase64 as Base64EncodedWireTransaction, {
                encoding: "base64",
                replaceRecentBlockhash: true,
                sigVerify: false,
                innerInstructions: true,
                accounts: {
                  addresses: [walletAddr, destAta],
                  encoding: "base64",
                },
              })
              .send(),
          );

          const simVal = simResp.value as Record<string, unknown>;
          const postTokenBalancesField = simVal.postTokenBalances;
          const postTokenBalancesReturned =
            postTokenBalancesField !== undefined && postTokenBalancesField !== null;

          const simAccounts = simResp.value.accounts ?? [];
          const postDestAccount = simAccounts[1];
          let postDestBalance = preDestBalance;
          if (postDestAccount?.data?.[0]) {
            const postBytes = new Uint8Array(Buffer.from(postDestAccount.data[0], "base64"));
            if (postBytes.length >= 72) {
              postDestBalance = readU64LeAtOffset(postBytes, 64);
            }
          }

          const destAtaDeltaRaw = postDestBalance - preDestBalance;
          const logsPreview = (simResp.value.logs ?? []).slice(0, 20);

          return {
            destAta: String(destAta),
            destTokenProgram: outputTokenProgram,
            err: sanitizeRpcJsonValue(simResp.value.err ?? null),
            unitsConsumed:
              simResp.value.unitsConsumed !== undefined
                ? Number(simResp.value.unitsConsumed)
                : null,
            postTokenBalancesReturned,
            destAtaDeltaRaw,
            logsPreview,
          };
        });

      const verifyConfirmedSignature: SolanaRpcClientShape["verifyConfirmedSignature"] = (
        txSignature,
      ) =>
        Effect.gen(function* () {
          if (!isSignature(txSignature)) {
            return yield* Effect.fail(
              new SolanaSignatureVerificationError({
                signature: txSignature,
                reason: "invalid_signature",
                message: "Invalid Solana transaction signature format",
              }),
            );
          }

          const parsedSig = signature(txSignature);

          const statusResp = yield* withRpcRetry("getSignatureStatuses", () =>
            rpc
              .getSignatureStatuses([parsedSig], { searchTransactionHistory: true })
              .send(),
          );

          const status = statusResp.value[0];
          if (!status) {
            return yield* Effect.fail(
              new SolanaSignatureVerificationError({
                signature: txSignature,
                reason: "not_found",
                message: `Transaction signature not found: ${txSignature}`,
              }),
            );
          }

          if (status.err !== null) {
            const safeErr = sanitizeRpcJsonValue(status.err);
            return yield* Effect.fail(
              new SolanaSignatureVerificationError({
                signature: txSignature,
                reason: "tx_failed",
                err: safeErr,
                message: `Transaction failed on-chain: ${JSON.stringify(safeErr)}`,
              }),
            );
          }

          const confirmationStatus = status.confirmationStatus;
          const isConfirmed =
            confirmationStatus === "confirmed" || confirmationStatus === "finalized";
          if (!isConfirmed) {
            return yield* Effect.fail(
              new SolanaSignatureVerificationError({
                signature: txSignature,
                reason: "not_confirmed",
                message: `Transaction not yet confirmed (status=${String(confirmationStatus ?? "unknown")})`,
              }),
            );
          }

          const tx = yield* withRpcRetry("getTransaction", () =>
            rpc
              .getTransaction(parsedSig, {
                // Solana RPC supports maxSupportedTransactionVersion: 1 (legacy, v0, v1)
                maxSupportedTransactionVersion: 1 as unknown as 0,
                encoding: "jsonParsed",
              })
              .send(),
          );

          if (!tx) {
            return yield* Effect.fail(
              new SolanaSignatureVerificationError({
                signature: txSignature,
                reason: "not_found",
                message: `Confirmed signature transaction details unavailable: ${txSignature}`,
              }),
            );
          }

          if (tx.meta?.err !== null && tx.meta?.err !== undefined) {
            const safeErr = sanitizeRpcJsonValue(tx.meta.err);
            return yield* Effect.fail(
              new SolanaSignatureVerificationError({
                signature: txSignature,
                reason: "tx_failed",
                err: safeErr,
                message: `Transaction meta reports on-chain error: ${JSON.stringify(safeErr)}`,
              }),
            );
          }

          return {
            confirmed: true,
            slot: Number(tx.slot),
            err: null,
          };
        });

      return SolanaRpcClient.of({
        auditMints,
        getSolBalance,
        getEpochAndSlot,
        simulateSwapTransaction,
        verifyConfirmedSignature,
      });
    }),
  );
}
