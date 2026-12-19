"""Decide whether a query written by a model may run (ADR-005).

This is the first of three guards. The database role can read only the same views, and each view
returns rows for one workspace only, so a mistake here still can't expose another customer.
"""

from __future__ import annotations

from typing import Final

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

VIEWS: Final = frozenset({"v_sensor_summary", "v_drift_events", "v_exceedances"})
MAX_ROWS: Final = 200
MAX_LENGTH: Final = 4000

_FUNCTIONS: Final = (
    exp.Abs, exp.And, exp.Avg, exp.Case, exp.Cast, exp.Ceil, exp.Coalesce, exp.Count,
    exp.CurrentDate, exp.CurrentTimestamp, exp.Extract, exp.Floor, exp.Greatest, exp.If,
    exp.Least, exp.Lower, exp.Max, exp.Min, exp.Nullif, exp.Or, exp.PercentileCont, exp.Round,
    exp.RowNumber, exp.Stddev, exp.Sum, exp.TimestampTrunc, exp.Upper,
)  # fmt: skip
_TYPES: Final = {
    exp.DataType.Type.DATE, exp.DataType.Type.TIMESTAMP, exp.DataType.Type.TIMESTAMPTZ,
    exp.DataType.Type.INT, exp.DataType.Type.BIGINT, exp.DataType.Type.DOUBLE,
    exp.DataType.Type.FLOAT, exp.DataType.Type.DECIMAL, exp.DataType.Type.TEXT,
    exp.DataType.Type.VARCHAR, exp.DataType.Type.INTERVAL, exp.DataType.Type.BOOLEAN,
}  # fmt: skip
_FORBIDDEN: Final = (exp.Into, exp.Lock, exp.Placeholder, exp.Parameter, exp.Command)


class UnsafeQuery(ValueError):
    """The message goes back to the model, so it says what to change."""


def check(sql: str) -> str:
    """The query to run, rebuilt from its syntax tree with a row limit. Raises ``UnsafeQuery``."""
    if len(sql) > MAX_LENGTH:
        raise UnsafeQuery("The query is too long")
    try:
        statements = sqlglot.parse(sql, read="postgres")
    except (SqlglotError, RecursionError) as error:
        raise UnsafeQuery("The query isn't valid PostgreSQL") from error
    if len(statements) != 1 or not isinstance(statements[0], exp.Query):
        raise UnsafeQuery("Send one SELECT statement")
    query = statements[0]

    names = set()
    for with_ in query.find_all(exp.With):
        if with_.args.get("recursive"):
            raise UnsafeQuery("Recursive queries aren't allowed")
        for cte in with_.expressions:
            if not isinstance(cte.this, exp.Query):
                raise UnsafeQuery("Only SELECT is allowed")
            names.add(cte.alias.lower())
    if names & VIEWS:
        raise UnsafeQuery("Give the WITH query a name that isn't a view's")

    for node in query.walk():
        if isinstance(node, _FORBIDDEN):
            raise UnsafeQuery(f"{node.key.upper()} isn't allowed")
        if isinstance(node, exp.Table):
            simple = isinstance(node.this, exp.Identifier) and not node.args.get("db")
            if not simple or node.name.lower() not in VIEWS | names:
                raise UnsafeQuery(f"Use only these views: {', '.join(sorted(VIEWS))}")
        elif isinstance(node, exp.Func) and not isinstance(node, _FUNCTIONS):
            name = node.name if isinstance(node, exp.Anonymous) else node.sql_name()
            raise UnsafeQuery(f"The function {name.lower()} isn't allowed")
        elif isinstance(node, exp.DataType) and node.this not in _TYPES:
            raise UnsafeQuery(f"The type {node.sql()} isn't allowed")
    return f"SELECT * FROM ({query.sql(dialect='postgres')}) AS answer LIMIT {MAX_ROWS}"
