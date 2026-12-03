/**
 * AutosaveStore over IndexedDB (available in a Worker). One database, one
 * object store, one key: the whole record is replaced in a single transaction,
 * so a write that fails or is aborted leaves the previous record as it was.
 * Not importable from Node tests (no indexedDB there); it is exercised by
 * check:ui in real Chrome.
 */
import {
  AutosaveCorruptError,
  AutosaveQuotaError,
  AutosaveUnavailableError,
  validateRecord,
  type AutosaveRecord,
  type AutosaveStore,
} from './autosave.js';

const DB_NAME = 'chronoimage';
const OBJECT_STORE = 'autosave';
const KEY = 'autosave';

const message = (error: unknown): string => (error instanceof Error ? error.message : error ? String(error) : 'unknown error');

/** Map a failed request or transaction to a typed autosave error. */
function mapFailure(error: DOMException | Error | null, fallback: string): Error {
  if (error?.name === 'QuotaExceededError') return new AutosaveQuotaError();
  return new AutosaveUnavailableError(`${fallback}: ${error ? `${error.name}: ${error.message}` : 'unknown error'}`);
}

export class IndexedDbStore implements AutosaveStore {
  private opening: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (!this.opening) {
      this.opening = new Promise<IDBDatabase>((resolve, reject) => {
        let request: IDBOpenDBRequest;
        try {
          request = indexedDB.open(DB_NAME, 1);
        } catch (error) {
          reject(new AutosaveUnavailableError(`IndexedDB refused to open: ${message(error)}`));
          return;
        }
        request.onupgradeneeded = () => {
          request.result.createObjectStore(OBJECT_STORE);
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close();
          db.onclose = () => {
            this.opening = null;
          };
          resolve(db);
        };
        request.onerror = () => reject(new AutosaveUnavailableError(`IndexedDB could not be opened: ${request.error?.name ?? 'Error'}: ${request.error?.message ?? 'unknown error'}`));
        request.onblocked = () => reject(new AutosaveUnavailableError('IndexedDB is blocked by another tab that holds an older version open'));
      });
      // A failed open is not cached: the next call tries again.
      this.opening.catch(() => {
        this.opening = null;
      });
    }
    return this.opening;
  }

  async read(): Promise<AutosaveRecord | null> {
    const db = await this.open();
    const value = await new Promise<unknown>((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, 'readonly');
      const request = transaction.objectStore(OBJECT_STORE).get(KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(mapFailure(request.error, 'Could not read the saved state'));
    });
    if (value === undefined) return null;
    try {
      return validateRecord(value);
    } catch (error) {
      throw error instanceof AutosaveCorruptError ? error : new AutosaveCorruptError(message(error));
    }
  }

  async write(record: AutosaveRecord): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(OBJECT_STORE, 'readwrite');
        transaction.objectStore(OBJECT_STORE).put(record, KEY);
      } catch (error) {
        reject(mapFailure(error as Error, 'Could not save the state'));
        return;
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(mapFailure(transaction.error, 'Could not save the state'));
      transaction.onabort = () => reject(mapFailure(transaction.error, 'Saving the state was aborted'));
    });
  }

  async clear(): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, 'readwrite');
      transaction.objectStore(OBJECT_STORE).delete(KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(mapFailure(transaction.error, 'Could not clear the saved state'));
      transaction.onabort = () => reject(mapFailure(transaction.error, 'Clearing the saved state was aborted'));
    });
  }
}
