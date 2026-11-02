import '@angular/compiler';
import { Injector } from '@angular/core';
import { SyncStorageService } from '../../src/app/core/sync/sync-storage.service';
import { LocalMutationRepository } from '../../src/app/core/db/local-mutation.repository';
import { StorageStatusService } from '../../src/app/core/db/storage-status.service';

const output = document.querySelector<HTMLElement>('#result')!;
const injector = Injector.create({providers: [SyncStorageService, LocalMutationRepository, StorageStatusService]});
document.querySelector<HTMLButtonElement>('#create')!.onclick = () => {
  void (async () => {
    if (location.hostname !== '127.0.0.1' || location.port !== '43231') throw new Error('Wrong test origin');
    const service = injector.get(SyncStorageService);
    const dateKey = '2026-10-15';
    const timestamp = '2026-10-15T12:00:00.000Z';
    const local = await service.recordLocalUpsert('logEntry', {dateKey, flowIntensity: 'light', symptoms: ['cramps'], mood: 'calm', sexualActivity: false, vaginalDischarge: false, notes: 'Synthetic local candidate', createdAt: timestamp, updatedAt: timestamp});
    const result = await service.applyRemoteChange({...local, changeId: 'synthetic-remote-change', deviceId: 'synthetic-remote-device', payload: {...local.payload!, flowIntensity: 'heavy', symptoms: ['headache'], notes: 'Synthetic remote candidate'}});
    if (!result.conflict) throw new Error('P2P conflict not produced');
    output.textContent = 'Conflict created using SyncStorageService.recordLocalUpsert and applyRemoteChange. Open /profile and export.';
  })().catch((error: unknown) => { output.textContent = `ERROR: ${String(error)}`; });
};
