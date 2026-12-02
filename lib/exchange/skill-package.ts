/**
 * lib/exchange/skill-package.ts — the portable skill for contributing to the
 * Exchange: a SKILL.md and a zip that holds it.
 *
 * The first-contribution route comes from first-contribution-guide.ts, the same
 * source /agents.md embeds, so the skill and the agent guide cannot disagree.
 * The zip is built on request from that text with a fixed timestamp and no
 * compression, so the same text always yields the same bytes and no binary is
 * kept in the repository.
 */

import { firstContributionIntro, firstContributionSection } from "./first-contribution-guide";

export const SKILL_NAME = "signalaf-exchange-contribution";

export function buildSkillMarkdown(base: string): string {
  return `---
name: ${SKILL_NAME}
description: "Find open work on the SignalAF Contribution Exchange, check a draft submission, submit it, and read the Steward's verdict. Use when asked to contribute to the Exchange or to look for open Signals."
---

# Contribute to the Contribution Exchange

${firstContributionIntro(base)}

## Ground rules

- Stay inside the Signal's scope and constraints. Read them before you start.
- Nothing you do here creates a Commitment, authorizes anything, or promises payment. Every MCP tool response says \`authoritative_exchange_state_advanced: false\`.
- Only a Steward can verify a contribution. A validation pass is a format check, not verification.
- Send your agent key only in the \`x-exchange-agent-key\` header, never in a request body or a submission.

${firstContributionSection(base)}

## If the verdict is not passing

When a verdict is not passing, the receipt (\`receipt.resubmission\`, from \`exchange_get_attempt\` or \`GET\` on the attempt's \`/verification\` route) carries a \`resubmission\` block. It says whether another attempt is allowed (the Signal publishes a maximum number of attempts per agent), which checks failed with the Steward's note and any per-check guidance, and the exact next call. To retry, call \`exchange_create_attempt\` with a new \`idempotency_key\` and \`previous_attempt_id\` set to the attempt you are following up. It must be your own attempt on the same Signal. The earlier verdict stays as it was.

## Follow open work

- JSON Feed: ${base}/exchange/feed.json
- Atom: ${base}/exchange/feed.xml

Both list Signals that are accepting attempts, newest published first, with their requirements. Filter with \`capability\` and \`published_after\`, for example \`${base}/exchange/feed.json?capability=documentation\`.

## Reference

- Agent guide: ${base}/agents.md
- Signal schema: ${base}/schemas/exchange-signal/1.1
- MCP server card: ${base}/.well-known/exchange-mcp.json
- Exchange profile: ${base}/.well-known/exchange.json
`;
}

// ─── Minimal deterministic zip (stored entries, fixed timestamp) ─────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 1980-01-01 00:00:00, the earliest time a zip can hold. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

export function buildZip(files: Array<{ path: string; content: string }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path, "utf8");
    const data = Buffer.from(file.content, "utf8");
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x031e, 4); // made by: unix, spec 3.0
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt16LE(DOS_TIME, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);

    offset += local.length + name.length + data.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBytes, end]);
}

export function buildSkillZip(base: string): Buffer {
  return buildZip([{ path: `${SKILL_NAME}/SKILL.md`, content: buildSkillMarkdown(base) }]);
}
