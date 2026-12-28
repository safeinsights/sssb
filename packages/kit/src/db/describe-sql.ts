/**
 * The SQL that names the types of a prepared statement, written once for everything that reads them: the RDS Data API
 * driver's three calls (../adapters/real/rds-data-dialect.ts) and the functions that do it in one (migration 0047).
 *
 * FROZEN once released: an applied migration holds this text. A change is a new constant and a new migration.
 */

/**
 * An expression over `types`, an expression of type `regtype[]`: the names of its types in order, as `text[]`, each as an
 * explicit cast must write it.
 *
 * - `format_type(oid, -1)`, not `regtype::text`, which prints `character` and `bit`: a CAST reads those as `char(1)` and
 *   `bit(1)`, and truncates.
 * - A domain is walked down to the type under it. A cast to a domain over `varchar(3)` truncates a value that
 *   node-postgres, which casts nothing, would have refused; storing it in the column still checks the domain.
 *
 * Every function, type and operator is `pg_catalog`'s by name, since it runs under the caller's `search_path`.
 */
export const baseTypeNames = (types: string): string => `ARRAY(
        WITH RECURSIVE walk(i, oid) AS (
            SELECT u.i, u.t::pg_catalog.oid
            FROM pg_catalog.unnest(${types}) WITH ORDINALITY AS u(t, i)
            UNION ALL
            SELECT w.i, ty.typbasetype
            FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid OPERATOR(pg_catalog.=) w.oid
            WHERE ty.typtype OPERATOR(pg_catalog.=) 'd'
        )
        SELECT pg_catalog.format_type(w.oid, -1)
        FROM walk w JOIN pg_catalog.pg_type ty ON ty.oid OPERATOR(pg_catalog.=) w.oid
        WHERE ty.typtype OPERATOR(pg_catalog.<>) 'd'
        ORDER BY w.i
    )`
