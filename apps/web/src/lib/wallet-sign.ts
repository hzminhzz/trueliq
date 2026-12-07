'use client';

import { getBase58Decoder, getBase64Encoder } from '@solana/kit';
import {
  SolanaSignAndSendTransaction,
  getWalletAccountFeature,
  type SolanaSignAndSendTransactionFeature,
  type UiWalletAccount,
} from '@wallet-ui/react';

const base64Encoder = getBase64Encoder();
const base58Decoder = getBase58Decoder();

export const SOLANA_MAINNET_CHAIN = 'solana:mainnet' as const;

export interface SignAndSendResult {
  signature: string;
}

/**
 * Signs and submits a base64-encoded Solana transaction via Wallet Standard
 * using the connected UiWalletAccount and @solana/kit codecs.
 */
export async function signAndSendBase64Transaction(
  account: UiWalletAccount,
  swapTransactionBase64: string,
  chain: `solana:${string}` = SOLANA_MAINNET_CHAIN,
): Promise<SignAndSendResult> {
  if (!swapTransactionBase64 || swapTransactionBase64.trim().length === 0) {
    throw new Error('Missing serialized swap transaction payload.');
  }

  const feature = getWalletAccountFeature(
    account,
    SolanaSignAndSendTransaction,
  ) as SolanaSignAndSendTransactionFeature[typeof SolanaSignAndSendTransaction];

  if (!feature || typeof feature.signAndSendTransaction !== 'function') {
    throw new Error('Connected wallet does not support solana:signAndSendTransaction.');
  }

  const encoded = base64Encoder.encode(swapTransactionBase64.trim());
  const transactionBytes = new Uint8Array(encoded);

  const outputs = await feature.signAndSendTransaction({
    account,
    chain,
    transaction: transactionBytes,
    options: {
      commitment: 'confirmed',
    },
  });

  const first = outputs[0];
  if (!first || !(first.signature instanceof Uint8Array) || first.signature.length === 0) {
    throw new Error('Wallet did not return a transaction signature.');
  }

  const signature = base58Decoder.decode(first.signature);
  return { signature };
}
