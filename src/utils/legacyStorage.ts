/**
 * 2026-10 命名清理：localStorage 的 key 前缀从 `nezha` 改为 `lingmiao`。
 *
 * key 换名意味着老用户的偏好读不到，会静默回落到默认值——其中
 * `rail-projects-ordered` 是一次性迁移哨兵，丢了会让 rail 排序迁移重跑一次，
 * 打乱用户手排的项目顺序。所以读取点一律经过这里：新 key 优先，缺失时回落旧
 * key 并就地搬迁，让迁移在第一次读取时自然完成。
 */

import { load } from "../utils";

/** localStorage 在隐私模式 / 配额耗尽下会抛，读不到就当缺失。 */
function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * 读取偏好值，必要时把旧 key 的值搬到新 key。
 *
 * 新 key 有值 → 直接返回（不动旧 key）；新 key 缺失而旧 key 有值 → 写入新 key、
 * 删除旧 key、返回旧值；两者都缺 → `null`。
 *
 * 空串是合法值（`""` 与 `"0"` 都有语义），判定缺失只看 `=== null`。
 * 搬迁失败时仍返回旧值并保留旧 key，下次启动再试。
 */
export function readWithLegacyKey(key: string, legacyKey: string): string | null {
  const current = safeGet(key);
  if (current !== null) return current;

  const legacy = safeGet(legacyKey);
  if (legacy === null) return null;

  try {
    localStorage.setItem(key, legacy);
    localStorage.removeItem(legacyKey);
  } catch {
    // 写不进去就保持原状：旧值还在，功能不受影响
  }
  return legacy;
}

/**
 * `utils.ts` 的 `load()`（JSON 反序列化 + fallback）配上同样的旧 key 回落。
 *
 * 大半偏好走的是 `load`/`save` 而非裸 `getItem`，直接用 `readWithLegacyKey` 会
 * 把 JSON 字符串当成值返回。这里先完成搬迁，再交给 `load` 按原语义解析。
 */
export function loadWithLegacyKey<T>(key: string, legacyKey: string, fallback: T): T {
  readWithLegacyKey(key, legacyKey);
  return load<T>(key, fallback);
}
