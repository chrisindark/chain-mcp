import { z } from "zod";

export const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).default(0),
});

export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export interface PaginationMeta {
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export function paginateItems<T>(
  items: readonly T[],
  query: PaginationQuery,
): { readonly items: readonly T[]; readonly pagination: PaginationMeta } {
  const offset = query.offset ?? 0;
  const limit = Math.min(query.limit ?? 50, 200);
  return {
    items: items.slice(offset, offset + limit),
    pagination: {
      total: items.length,
      limit,
      offset,
    },
  };
}
