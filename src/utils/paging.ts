import type { Request } from "express";

export function paging(query: Request["query"]) {
  const page = Math.max(Number(query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 50);
  return { page, limit, from: (page - 1) * limit };
}
