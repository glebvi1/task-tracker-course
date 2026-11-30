import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as v from "valibot";

import { config } from "#src/server/config.ts";
import { runTool } from "#src/server/listen/tool.ts";

const ProbeSchema = v.object({
  format: v.optional(v.object({ duration: v.optional(v.string()) })),
  packets: v.optional(
    v.array(
      v.object({
        pts_time: v.optional(v.string()),
        duration_time: v.optional(v.string()),
      }),
    ),
  ),
});

export async function audioDuration(bytes: Buffer): Promise<number | null> {
  const directory = await mkdtemp(path.join(tmpdir(), "tracker-voice-"));
  try {
    const audio = path.join(directory, "recording");
    await writeFile(audio, bytes, { mode: 0o600 });
    // MediaRecorder пишет WebM без общей длительности: последние packet timestamps надёжнее
    // клиентского таймера и работают также для старых записей в IndexedDB.
    const probe = await runTool(
      [config.listen.ffprobe],
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "format=duration:packet=pts_time,duration_time",
        "-of",
        "json",
        audio,
      ],
      { signal: AbortSignal.timeout(30_000), quietMs: 30_000, collect: true },
    );
    if (probe.code !== 0) {
      return null;
    }
    const body: unknown = JSON.parse(probe.stdout);
    return duration(body);
  } catch {
    return null;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function duration(body: unknown): number | null {
  const parsed = v.safeParse(ProbeSchema, body);
  if (!parsed.success) {
    return null;
  }
  const total = Number(parsed.output.format?.duration);
  if (Number.isFinite(total) && total > 0) {
    return total;
  }
  let end = 0;
  for (const packet of parsed.output.packets ?? []) {
    const start = Number(packet.pts_time);
    const length = Number(packet.duration_time ?? "0");
    if (Number.isFinite(start) && Number.isFinite(length)) {
      end = Math.max(end, start + length);
    }
  }
  return end > 0 ? end : null;
}

export const onlyForTesting = { duration };
