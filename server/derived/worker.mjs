// Transient child process: reads the big history files, writes packs, exits.
import { setPriority } from "node:os";

import { buildDetailFromSource, runTasks } from "./builders.mjs";
import { PackWriter } from "./pack.mjs";

const sent = [];

function send(message) {
  sent.push(new Promise((resolve) => { process.send(message, () => resolve()); }));
}

function isFileError(error) {
  return Boolean(error?.syscall);
}

function writePack(target, inputs, fill) {
  let pack;
  try {
    pack = new PackWriter(target);
    pack.inputs = inputs;
    fill(pack);
    return pack.finish();
  } catch (error) {
    pack?.abort();
    throw error;
  }
}

function emitter({ paths, stamps }) {
  return (task, fill) => {
    try {
      let inline;
      try {
        inline = writePack(paths[task] ?? null, stamps, fill);
      } catch (error) {
        if (!isFileError(error)) throw error;
        // Cache directory full or read-only: answer from memory instead.
        inline = writePack(null, stamps, fill);
      }
      send({ type: "pack", task, inline });
    } catch (error) {
      send({ type: "failed", task, error: error?.message ?? String(error) });
    }
  };
}

process.once("message", async (job) => {
  // Requests are served by the parent on the same two slow cores.
  try { setPriority(10); } catch { /* not permitted: run at normal priority */ }
  try {
    if (job.detail) send({ type: "detail", json: Buffer.from(JSON.stringify(buildDetailFromSource(job.dataDir, job.detail))) });
    else {
      await runTasks({
        dataDir: job.dataDir,
        tasks: job.tasks,
        candidateFile: job.candidateFile,
        emit: emitter(job),
        flush: () => Promise.all(sent.splice(0))
      });
    }
    send({ type: "usage", peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024) });
  } catch (error) {
    send({ type: "crashed", error: error?.stack ?? String(error) });
  }
  await Promise.all(sent);
  if (process.connected) process.disconnect();
});
// The parent is gone: nobody is left to use the result.
process.on("disconnect", () => process.exit(0));
