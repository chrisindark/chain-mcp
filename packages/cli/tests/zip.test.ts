import { describe, expect, it } from "vitest";

import { createZipArchive } from "../src/zip.js";
import { readZipEntries } from "./support/zip.js";

describe("bundle zip writer", () => {
  it("writes deterministic deflated entries that round-trip", () => {
    const entries = [
      { path: "project/README.md", content: "# Hello\n" },
      { path: "project/nested/config.json", content: '{"ok":true}\n' },
      { path: "project/bytes.bin", content: new Uint8Array([1, 2, 3, 4]) },
    ];
    const first = createZipArchive(entries);
    const second = createZipArchive(entries);
    expect(Buffer.from(first)).toEqual(Buffer.from(second));

    const extracted = readZipEntries(first);
    expect([...extracted.keys()]).toEqual([
      "project/README.md",
      "project/nested/config.json",
      "project/bytes.bin",
    ]);
    expect(extracted.get("project/README.md")?.toString("utf8")).toBe(
      "# Hello\n",
    );
    expect(extracted.get("project/nested/config.json")?.toString("utf8")).toBe(
      '{"ok":true}\n',
    );
    expect(extracted.get("project/bytes.bin")).toEqual(
      Buffer.from([1, 2, 3, 4]),
    );
  });

  it("rejects duplicate entry paths and normalizes backslashes", () => {
    expect(() =>
      createZipArchive([
        { path: "a.txt", content: "one" },
        { path: "a.txt", content: "two" },
      ]),
    ).toThrow(/Duplicate zip entry/);
    const bytes = createZipArchive([
      { path: "/dir\\file.txt", content: "value" },
    ]);
    expect([...readZipEntries(bytes).keys()]).toEqual(["dir/file.txt"]);
  });
});
