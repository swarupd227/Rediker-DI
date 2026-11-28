// The structured semantic query request. Agents build this; they never write SQL.
import { z } from 'zod';

const name = z.string().regex(/^[a-z][a-z0-9_]*$/);

export const SemanticQueryRequest = z
  .object({
    metrics: z.array(name).min(1).max(4).describe('Metric names from the catalog, e.g. ["chronically_absent_students"].'),
    dimensions: z.array(name).max(2).default([]).describe('Dimensions to group by, e.g. ["grade_level"]. Use "school_year" to compare years.'),
    filters: z
      .array(
        z
          .object({
            dimension: name,
            op: z.enum(['in', 'not_in']),
            values: z.array(z.string().min(1).max(80)).min(1).max(20),
          })
          .strict(),
      )
      .max(4)
      .default([])
      .describe('Filters by dimension value, e.g. {"dimension":"school_year","op":"in","values":["2024-25"]}. Without a school_year filter or breakdown, the current school year is used.'),
    order: z
      .array(z.object({ field: z.string(), dir: z.enum(['asc', 'desc']) }).strict())
      .max(2)
      .default([]),
    limit: z.number().int().min(1).max(500).default(100),
  })
  .strict();

export type SemanticQueryRequest = z.infer<typeof SemanticQueryRequest>;
export type SemanticQueryInput = z.input<typeof SemanticQueryRequest>;

/** Who is asking. Purview is applied by the service, never sent to a model. */
export interface QueryContext {
  /** Grade levels the user may see; undefined means the whole school. */
  purviewGrades?: string[];
  /** Query Browser permission: compiled SQL is returned. */
  canViewSql: boolean;
}

export type SemanticErrorCode = 'UNKNOWN_METRIC' | 'UNKNOWN_DIMENSION' | 'DIMENSION_NOT_ALLOWED' | 'UNKNOWN_FILTER_VALUE' | 'NO_SOURCE' | 'NO_ACCESS' | 'INVALID_REQUEST';

export class SemanticError extends Error {
  constructor(
    readonly code: SemanticErrorCode,
    message: string,
    readonly suggestions: string[] = [],
  ) {
    super(message);
  }
}
