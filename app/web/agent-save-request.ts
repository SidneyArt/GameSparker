import type { Reference } from '../shared/contracts.ts';

export function unconfirmedSave(error: unknown) {
  return error instanceof TypeError || (error instanceof Error &&
    (error.cause === 'missing-receipt' || Number(error.cause) >= 500 || error.cause === 408));
}

// Run saves have stable operation IDs. A missing reply can be retried with the same
// destination before the next batch resolves filename collisions again.
export async function saveCandidateReference(write: () => Promise<Reference>): Promise<Reference> {
  async function send() {
    const ref = await write();
    if (!ref?.assetId || !ref.versionId) throw new Error('未收到保存文件的确认。', { cause: 'missing-receipt' });
    return ref;
  }
  try { return await send(); }
  catch (error) {
    if (!unconfirmedSave(error)) throw error;
    return send();
  }
}
