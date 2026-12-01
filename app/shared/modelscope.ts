export type ModelScopeStatus =
  | { status: 'unavailable' | 'disconnected' | 'authorizing' }
  | { status: 'connected'; account: string; expiresAt: number }
  | { status: 'failed'; reason: 'denied' | 'expired' | 'service' };
