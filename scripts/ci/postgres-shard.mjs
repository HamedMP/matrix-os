// Picks one shard's batches for the serial PostgreSQL runners. POSTGRES_SHARD is "<index>/<count>";
// unset runs everything, as local runs do. Round-robin keeps neighbouring (similar-cost) batches apart.
export function selectShard(batches, value) {
  if (value === undefined) return batches;
  const match = /^([1-9])\/([1-9])$/.exec(value);
  const index = Number(match?.[1]), count = Number(match?.[2]);
  if (!match || index > count) throw Error('POSTGRES_SHARD must be <index>/<count>');
  const selected = batches.filter((_, position) => position % count === index - 1);
  // A shard that ran nothing would report success without testing anything.
  if (!selected.length) throw Error('POSTGRES_SHARD selects no PostgreSQL batches');
  return selected;
}
