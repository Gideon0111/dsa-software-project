import { DomainError, ErrorCode } from "./errors.js";
import { requireInteger } from "./validation.js";

export const DEFAULT_PAGE_SIZE = 12;
export const MAX_PAGE_SIZE = 100;

/** Validate page and pageSize (whole numbers; page 1 or more; pageSize 1 to 100). */
export function parsePageParams({ page = 1, pageSize = DEFAULT_PAGE_SIZE } = {}) {
  return {
    page: requireInteger(page, "page", { min: 1 }),
    pageSize: requireInteger(pageSize, "pageSize", { min: 1, max: MAX_PAGE_SIZE }),
  };
}

/** Cut one page out of an already sorted list. Returns a NEW list; the input is not changed. */
export function paginate(items, params) {
  if (!Array.isArray(items)) {
    throw new DomainError(ErrorCode.VALIDATION, "items: must be an array", { field: "items" });
  }
  const { page, pageSize } = parsePageParams(params);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), page, pageSize, total, totalPages };
}
