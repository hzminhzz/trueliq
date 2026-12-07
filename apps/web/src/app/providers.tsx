'use client';

import type { ReactNode } from 'react';
import {
  WalletUi,
  createSolanaMainnet,
  createWalletUiConfig,
} from '@wallet-ui/react';

const PUBLIC_MAINNET_RPC_URL = 'https://api.mainnet-beta.solana.com';

const walletUiConfig = createWalletUiConfig({
  clusters: [
    createSolanaMainnet({
      label: 'Solana Mainnet',
      url: PUBLIC_MAINNET_RPC_URL,
    }),
  ],
});

export function Providers({ children }: { children: ReactNode }) {
  return <WalletUi config={walletUiConfig}>{children}</WalletUi>;
}
