import { Injectable, inject } from '@angular/core';
import { liveQuery } from 'dexie';
import { db, type AccountBindingRecord } from './tracker-db';
import { LocalMutationRepository } from './local-mutation.repository';

@Injectable({ providedIn: 'root' })
export class AccountBindingService {
  private readonly mutations = inject(LocalMutationRepository);

  async getOrCreate(): Promise<AccountBindingRecord> {
    return db.transaction('rw', db.accountBinding, async () => {
      const existing = await db.accountBinding.get('binding');
      if (existing) return existing;
      const binding = this.mutations.newBinding();
      await db.accountBinding.add(binding);
      return binding;
    });
  }

  async assertAccount(userId: string): Promise<void> {
    const binding = await this.getOrCreate();
    if (binding.userId && binding.userId !== userId) throw new Error('ACCOUNT_MISMATCH');
  }

  async assertPeerAllowed(): Promise<void> {
    const binding = await this.getOrCreate();
    if (binding.userId || binding.transportMode === 'https') throw new Error('PEER_TRANSPORT_DISABLED');
  }

  watchPeerAllowed() {
    return liveQuery(async () => {
      const binding = await db.accountBinding.get('binding');
      return !binding?.userId && binding?.transportMode !== 'https';
    });
  }
}
