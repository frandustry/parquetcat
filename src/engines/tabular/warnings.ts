import type { DatasetSourceKind } from '../../dataset/types.js'
import type { TabularFormat } from './types.js'

export function formatWarnings(format: TabularFormat, sourceKind: DatasetSourceKind): string[] {
  const warnings: string[] = []
  if (format === 'csv' || format === 'tsv') {
    warnings.push(
      'Column names and types are inferred by DuckDB from a sample of the delimited text. Values that do not match the inferred types may become NULL or fail to parse.',
    )
  } else if (format === 'json' || format === 'ndjson') {
    warnings.push(
      'Column names and types are inferred by DuckDB from the JSON records. Heterogeneous records may be widened or rejected.',
    )
  } else if (format === 'xlsx') {
    warnings.push(
      'Column types are inferred from the first data row of each worksheet. Empty cells may become NULL, and legacy .xls files are not supported.',
    )
  } else if (format === 'sqlite') {
    warnings.push(
      'SQLite is opened read-only with sql.js. SQLite integers are represented as JavaScript numbers, so values beyond ±2^53 may lose precision.',
    )
  } else if (format === 'duckdb') {
    warnings.push(
      'The DuckDB file is attached read-only and must be compatible with DuckDB 1.4.3 storage. Newer database files may not open.',
    )
  }
  if (sourceKind === 'drive') {
    if (format === 'csv' || format === 'tsv' || format === 'json' || format === 'ndjson') {
      warnings.push(
        'This Drive file is previewed with sequential byte-range requests. The row count and schema are based on rows read so far; loading SQL requires an explicit full-file snapshot.',
      )
    } else {
      warnings.push(
        'Excel, SQLite and DuckDB Drive files are downloaded in full into this tab’s memory instead of using byte-range previews.',
      )
    }
  }
  return warnings
}
