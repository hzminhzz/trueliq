'use client';

import type { ReactNode } from 'react';
import { isAddress } from '@solana/kit';
import {
  WalletUi,
  WalletUiDropdown,
  createSolanaMainnet,
  createWalletUiConfig,
  useWalletUi,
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

export function WalletConnectControl() {
  const { account, cluster } = useWalletUi();
  const connectedAddress = account?.address;
  const hasValidAddress = connectedAddress ? isAddress(connectedAddress) : false;

  return (
    <div>
      <WalletUiDropdown label="Connect Wallet" />
      <p>
        Cluster: {cluster.label} ({cluster.id})
      </p>
      {connectedAddress ? (
        <p>
          Connected ({hasValidAddress ? 'valid Solana address' : 'unrecognized address'}):{' '}
          <code>{connectedAddress}</code>
        </p>
      ) : null}
    </div>
  );
}
