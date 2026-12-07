import { WalletConnectControl } from './providers';

export default function HomePage() {
  return (
    <main>
      <h1>TrueLiq — Solana RWA Liquidity &amp; Rebalance Engine</h1>
      <section aria-label="Wallet connection">
        <WalletConnectControl />
      </section>
      <footer>
        <p>Data by CoinGecko API</p>
        <p>TrueLiq Truth Tiers are TrueLiq-computed, not CoinGecko fields.</p>
      </footer>
    </main>
  );
}
