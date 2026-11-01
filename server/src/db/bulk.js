/**
 * unnest ile toplu ekleme: tek sorguda binlerce satır, tamamen parametreli.
 * `table` ve `columns` sadece koddaki sabitlerden gelir, kullanıcı girdisinden asla.
 * Dizi kolonları ('text[]' gibi) unnest ile düzleşmesin diye JSON metni olarak taşınır.
 * `rows` dizi veya üreteç olabilir: yüz binlerce satır önce bellekte biriktirilmeden parça parça yazılır.
 */
export async function bulkInsert(client, table, columns, types, rows, chunkSize = 5_000) {
  const isArray = types.map((t) => t.endsWith('[]'));
  const placeholders = columns.map((_, i) => `$${i + 1}::${isArray[i] ? 'text' : types[i]}[]`).join(', ');
  const aliases = columns.map((_, i) => `c${i}`);
  const exprs = aliases.map((a, i) => (isArray[i] ? `ARRAY(SELECT jsonb_array_elements_text(u.${a}::jsonb))::${types[i]}` : `u.${a}`));
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) SELECT ${exprs.join(', ')} FROM unnest(${placeholders}) AS u(${aliases.join(', ')})`;
  const flush = (slice) => client.query(sql, columns.map((_, c) => slice.map((r) => (isArray[c] ? JSON.stringify(r[c] ?? []) : r[c]))));
  let slice = [];
  for (const row of rows) {
    slice.push(row);
    if (slice.length >= chunkSize) {
      await flush(slice);
      slice = [];
    }
  }
  if (slice.length) await flush(slice);
}
