import { deflateRawSync } from 'node:zlib';

export interface FixtureEntry {
  name: string;
  data: Buffer | string;
  store?: boolean;
  /** Forge the declared uncompressed size (zip bomb / lying header). */
  declaredSize?: number;
  encrypted?: boolean;
}

/** A minimal ZIP writer for tests: local headers, data, central directory, EOCD. */
export function buildZip(entries: FixtureEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const body = entry.store ? raw : deflateRawSync(raw);
    const name = Buffer.from(entry.name, 'utf8');
    const size = entry.declaredSize ?? raw.length;
    const flags = entry.encrypted ? 1 : 0;
    const method = entry.store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export function chatgptConversation(id: string, turns: Array<[role: string, text: string]>, extra: Record<string, unknown> = {}) {
  const mapping: Record<string, unknown> = { root: { id: 'root', message: null, parent: null, children: [] } };
  let parent = 'root';
  turns.forEach(([role, text], index) => {
    const nodeId = `${id}-n${index}`;
    mapping[nodeId] = { id: nodeId, parent, children: [], message: {
      id: nodeId, author: { role }, create_time: 1_765_000_000 + index, recipient: 'all',
      content: { content_type: 'text', parts: [text] }, metadata: {},
    } };
    parent = nodeId;
  });
  return { id, conversation_id: id, title: `Chat ${id}`, create_time: 1_765_000_000, update_time: 1_765_000_100, current_node: parent, mapping, ...extra };
}

const SENTENCES = [
  'Sure, here is a plan for your trip to Lisbon.', 'Can you make it shorter and add restaurants?',
  'Day one starts in Alfama with a tram ride.', 'Here is the updated itinerary with prices.', 'Thanks, that looks great!',
  'Let me explain how the function works step by step.', 'The error happens because the variable is undefined.',
];

/** Conversations shaped like a real ChatGPT export (UUID nodes, metadata, natural text): about 10-16x compressible. */
export function realShapedExport(count: number, sentencesPerMessage: number): unknown[] {
  let seed = 7;
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  const hex = (length: number) => Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join('');
  const uuid = () => `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`;
  return Array.from({ length: count }, () => {
    const mapping: Record<string, unknown> = { root: { id: 'root', message: null, parent: null, children: [] } };
    let parent = 'root';
    for (let turn = 0; turn < 10; turn += 1) {
      const id = uuid();
      const text = Array.from({ length: sentencesPerMessage }, () => SENTENCES[Math.floor(random() * SENTENCES.length)]).join(' ');
      mapping[id] = { id, parent, children: [], message: {
        id, author: { role: turn % 2 ? 'assistant' : 'user', name: null, metadata: {} }, create_time: 1_765_000_000 + random() * 1e6,
        update_time: null, content: { content_type: 'text', parts: [text] }, status: 'finished_successfully', end_turn: true, weight: 1,
        metadata: { model_slug: 'gpt-4o', default_model_slug: 'gpt-4o', parent_id: parent, request_id: hex(16), timestamp_: 'absolute' }, recipient: 'all',
      } };
      parent = id;
    }
    const id = uuid();
    return { title: 'Trip planning', create_time: 1_765_000_000, update_time: 1_765_000_100, mapping, moderation_results: [], current_node: parent,
      plugin_ids: null, conversation_id: id, id, default_model_slug: 'gpt-4o', safe_urls: [], is_archived: false };
  });
}
