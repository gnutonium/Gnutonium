import { expect, test } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import { RuntimeConfiguration } from "../../../src/config/runtime";
import { defaultDoc, loadDoc, writeDoc } from "../../../src/protocol";
import { withTempDir } from "../../helpers/protocol";

test("mode overrides legacy booleans, migrates them when absent and rejects typos", async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, "config.json");
    for (const [config, mode] of [
      [{}, "auto"],
      [{ ultrapeer: true }, "ultra"],
      [{ ultrapeer: false }, "leaf"],
      [{ mode: "auto", ultrapeer: true }, "auto"],
      [{ mode: "ultra", ultrapeer: false }, "ultra"],
      [{ mode: "leaf", ultrapeer: true }, "leaf"],
    ] as const) {
      await fs.writeFile(file, JSON.stringify({ config }));
      const doc = await loadDoc(file);
      expect(doc.config.mode).toBe(mode);
      await writeDoc(file, doc);
      const saved = JSON.parse(await fs.readFile(file, "utf8")).config;
      expect(saved.mode).toBe(mode);
      expect(saved).not.toHaveProperty("ultrapeer");
    }
    const invalid = '{"config":{"mode":"ulttra"}}';
    await fs.writeFile(file, invalid);
    await expect(loadDoc(file)).rejects.toThrow("config.mode");
    expect(await fs.readFile(file, "utf8")).toBe(invalid);
  });
});
test("automatic role changes preserve explicit limits and only persist the preference", () => {
  for (const limit of [undefined, 3, 18]) {
    const file = "/tmp/config.json";
    const doc = defaultDoc(file);
    doc.config.maxUltrapeerConnections = limit;
    const config = new RuntimeConfiguration(file, doc, {});
    expect(config.snapshot().maxConnections).toBe(limit ?? 3);
    config.selectRole("ultrapeer");
    config.update({ maxTtl: 3 });
    expect(config.snapshot()).toMatchObject({
      mode: "auto",
      ultrapeer: true,
      nodeMode: "ultrapeer",
      maxConnections: 100 + (limit ?? 40),
    });
    doc.config = config.persistedConfig();
    expect(doc.config.maxUltrapeerConnections).toBe(limit);
    const restarted = new RuntimeConfiguration(file, doc, {});
    expect(restarted.snapshot()).toMatchObject({
      mode: "auto",
      ultrapeer: false,
      nodeMode: "leaf",
      maxConnections: limit ?? 3,
    });
    config.update({ ultrapeer: false });
    config.selectRole("ultrapeer");
    expect(config.snapshot().mode).toBe("leaf");
    expect(config.snapshot().ultrapeer).toBe(false);
  }
});
