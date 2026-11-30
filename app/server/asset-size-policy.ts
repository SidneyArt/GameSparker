import { AsyncLocalStorage } from 'node:async_hooks';

export const assetSizePolicy = new AsyncLocalStorage<boolean>();
export const unlimitedAssetBytes = () => assetSizePolicy.getStore() === true;
