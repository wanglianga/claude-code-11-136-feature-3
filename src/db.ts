// IndexedDB 持久化：实验以原文、输入与执行设置保存；
// 重新打开时不恢复旧结果，而是按同一语义重新编译、重新匹配。
// 词法规则集同样只保存规则与原文，重开时按相同优先次序重新编译并复算词流。

import type { EngineKind, MatchBudget } from './engine/types';
import type { LexerSpec } from './lex/types';

export interface SavedExperiment {
  id: string;
  name: string;
  pattern: string;
  input: string;
  engine: EngineKind;
  budget: MatchBudget;
  createdAt: number;
  updatedAt: number;
  /** 词法规则集（可选）：仅保存规则与源码，不保存任何旧词流。 */
  lexSpec?: LexerSpec;
  lexInput?: string;
}

const DB_NAME = 'regex-lab-db';
const DB_VERSION = 2;
const STORE = 'experiments';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function listExperiments(): Promise<SavedExperiment[]> {
  const all = await tx<SavedExperiment[]>('readonly', (s) => s.getAll() as IDBRequest<SavedExperiment[]>);
  return [...all].sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveExperiment(exp: SavedExperiment): Promise<void> {
  await tx('readwrite', (s) => s.put(exp));
}

export async function deleteExperiment(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'exp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}
