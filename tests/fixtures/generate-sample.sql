-- ParquetCat synthetic fixture. Run from the repository root:
--   duckdb -c ".read tests/fixtures/generate-sample.sql"
-- The generated files are committed so tests do not need DuckDB installed.

COPY (
  SELECT
    i::BIGINT AS id,
    CASE WHEN i = 5 THEN 9007199254740993::BIGINT ELSE i::BIGINT END AS id_big,
    i::INTEGER AS tiny_int,
    CASE
      WHEN i % 13 = 0 THEN NULL
      WHEN i = 0 THEN '<script>alert("xss")</script>'
      WHEN i = 1 THEN 'line one' || chr(10) || 'line two'
      WHEN i = 2 THEN ''
      ELSE 'name-' || i::VARCHAR
    END AS nullable_text,
    CASE WHEN i % 4 = 0 THEN 'alpha' WHEN i % 4 = 1 THEN 'beta' WHEN i % 4 = 2 THEN 'gamma' ELSE 'delta' END AS category,
    CASE WHEN i = 1 THEN 'NaN'::DOUBLE WHEN i = 2 THEN 'Infinity'::DOUBLE ELSE (i * 1.5)::DOUBLE END AS score,
    (i % 3 = 0) AS active,
    TIMESTAMP '2024-01-01 00:00:00' + to_microseconds(i::BIGINT * 1000003) AS created_at,
    DATE '2024-01-01' + (i % 365)::INTEGER AS event_date,
    (i::DECIMAL(18,4) * 1.2345) AS price,
    CASE WHEN i % 7 = 0 THEN NULL ELSE encode('row-' || i::VARCHAR) END AS payload,
    CASE
      WHEN i % 5 = 0 THEN NULL
      ELSE ['tag-' || (i % 3)::VARCHAR, 'tag-' || (i % 4)::VARCHAR]
    END AS tags,
    CASE
      WHEN i % 11 = 0 THEN NULL
      ELSE {'street': 'Street ' || i::VARCHAR, 'zip': (i % 99999)::INTEGER}
    END AS address,
    CASE WHEN i = 0 THEN 18446744073709551615::UBIGINT ELSE i::UBIGINT END AS big_unsigned
  FROM range(0, 12000) AS t(i)
) TO 'tests/fixtures/sample.parquet'
  (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 1000);

COPY (
  SELECT
    i::BIGINT AS id,
    'snappy-' || category::VARCHAR AS label
  FROM (
    SELECT
      i,
      CASE WHEN i % 3 = 0 THEN 'red' WHEN i % 3 = 1 THEN 'blue' ELSE 'green' END AS category
    FROM range(0, 3000) AS t(i)
  ) AS src
) TO 'tests/fixtures/sample-snappy.parquet'
  (FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 500);

COPY (
  SELECT
    i::BIGINT AS id,
    'gzip-' || (i % 10)::VARCHAR AS label
  FROM range(0, 2000) AS t(i)
) TO 'tests/fixtures/sample-gzip.parquet'
  (FORMAT PARQUET, COMPRESSION GZIP, ROW_GROUP_SIZE 500);
