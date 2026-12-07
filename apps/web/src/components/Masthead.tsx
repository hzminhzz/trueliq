'use client';

import { isAddress } from '@solana/kit';
import { WalletUiDropdown, useWalletUi } from '@wallet-ui/react';
import { useState, type FormEvent } from 'react';
import { formatUsd, truncateAddress } from '@/lib/api';
import type { WhalePreset } from '@/lib/types';

export type ActiveTab = 'pipeline' | 'truth-matrix';

interface MastheadProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  whalePresets: WhalePreset[];
  activeAddress: string;
  isConnectedMode: boolean;
  isLoadingDiagnose: boolean;
  onSelectAddress: (address: string, mode: 'watch' | 'connected') => void;
}

export function Masthead({
  activeTab,
  onTabChange,
  whalePresets,
  activeAddress,
  isConnectedMode,
  isLoadingDiagnose,
  onSelectAddress,
}: MastheadProps) {
  const { account } = useWalletUi();
  const connectedAddress = account?.address ?? null;
  const connectedValid = connectedAddress ? isAddress(connectedAddress) : false;

  const [pasteValue, setPasteValue] = useState('');
  const [addressError, setAddressError] = useState<string | null>(null);

  const matchingPreset = whalePresets.find((p) => p.address === activeAddress);
  const selectValue = matchingPreset ? matchingPreset.address : '__custom__';

  function handlePresetChange(nextValue: string) {
    setAddressError(null);
    if (nextValue === '__custom__') {
      return;
    }
    const mode =
      connectedValid && connectedAddress === nextValue ? 'connected' : 'watch';
    onSelectAddress(nextValue, mode);
  }

  function handleAddressSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = pasteValue.trim();
    if (!candidate) {
      setAddressError('Enter a Solana wallet address.');
      return;
    }
    if (!isAddress(candidate)) {
      setAddressError('Invalid Solana address. Expected a valid base58 public key.');
      return;
    }
    setAddressError(null);
    setPasteValue('');
    const mode =
      connectedValid && connectedAddress === candidate ? 'connected' : 'watch';
    onSelectAddress(candidate, mode);
  }

  return (
    <header className="masthead">
      <div className="masthead-inner">
        <div className="masthead-left">
          <div className="wordmark" aria-label="TrueLiq">
            <span className="wordmark-mark" aria-hidden="true" />
            <span>TrueLiq</span>
          </div>

          <div
            className="segmented"
            role="tablist"
            aria-label="Workspace view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pipeline'}
              className="segmented-btn"
              onClick={() => onTabChange('pipeline')}
            >
              Portfolio Pipeline
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'truth-matrix'}
              className="segmented-btn"
              onClick={() => onTabChange('truth-matrix')}
            >
              RWA Truth Matrix
            </button>
          </div>
        </div>

        <div className="masthead-controls">
          <label className="meta-pair" aria-label="Watch mode preset">
            <select
              className="select-field"
              value={selectValue}
              disabled={isLoadingDiagnose}
              onChange={(e) => handlePresetChange(e.target.value)}
              aria-label="Select watch mode whale preset"
            >
              {whalePresets.map((preset) => (
                <option key={preset.id} value={preset.address}>
                  {preset.label} ({formatUsd(preset.analyzedNavUsd, true)})
                </option>
              ))}
              {!matchingPreset ? (
                <option value="__custom__">
                  {isConnectedMode ? 'Connected: ' : 'Custom: '}
                  {truncateAddress(activeAddress)}
                </option>
              ) : null}
            </select>
          </label>

          <form className="address-form" onSubmit={handleAddressSubmit} noValidate>
            <input
              type="text"
              className="text-input address-input"
              value={pasteValue}
              onChange={(e) => {
                setPasteValue(e.target.value);
                if (addressError) {
                  setAddressError(null);
                }
              }}
              placeholder="Paste Solana address"
              aria-label="Paste Solana wallet address"
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="submit"
              className="btn"
              disabled={isLoadingDiagnose}
            >
              Inspect
            </button>
          </form>

          {connectedValid && connectedAddress && connectedAddress !== activeAddress ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={isLoadingDiagnose}
              onClick={() => onSelectAddress(connectedAddress, 'connected')}
            >
              Use Connected ({truncateAddress(connectedAddress, 4, 4)})
            </button>
          ) : null}

          <div className="wallet-slot">
            <WalletUiDropdown label="Connect Wallet" />
          </div>
        </div>
      </div>

      {addressError ? (
        <div className="address-error" role="alert">
          {addressError}
        </div>
      ) : null}
    </header>
  );
}
