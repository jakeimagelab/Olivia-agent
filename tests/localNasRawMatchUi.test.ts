import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Bridge 셀렉의 RAW 매칭", () => {
  it("retains the RAW-only Mac Studio workspace and opens the local matcher with local JPGs offline", () => {
    const raw = readFileSync("components/photo-workspace/PhotoRawMatchWorkspace.tsx", "utf8");
    const embedded = readFileSync("components/photo-workspace/PhotoWorkspace.tsx", "utf8");
    const launch = readFileSync("components/olivia-bridge/useOliviaBridgeToolLaunch.ts", "utf8");
    expect(embedded).toContain("sourceFolder={initialRemoteSelection}");
    expect(embedded).not.toContain("RemoteBridgeRawMatchWorkspace");
    expect(raw).toContain('purpose="raw-match"');
    expect(raw).toContain("readNasRawMatchPreference");
    expect(raw).toContain("rawOnly");
    expect(raw).toContain("Mac Studio가 꺼져 있어요");
    expect(raw).toContain("canUseLocal && workerPresence.online !== true");
    expect(raw).toContain("rawMatchOnThisMac");
    expect(launch).toContain('key === "raw-match" && !currentLocalFolder && rawMatchWorkerReason');
  });

  it("does not scan browser files before sending confirmed names and known capture metadata", () => {
    const remote = readFileSync("components/photo-workspace/RemoteBridgeRawMatchWorkspace.tsx", "utf8");
    expect(remote).toContain('action: "PHOTO_BRIDGE_RAW_MATCH"');
    expect(remote).toContain("moveJpgs: false");
    expect(remote).not.toContain("getFile()");
    expect(remote).not.toContain("readLocalJpgCaptureMetadata");
  });

  it("keeps the direct filename entry point on the existing browser workspace", () => {
    const raw = readFileSync("components/photo-workspace/PhotoRawMatchWorkspace.tsx", "utf8");
    expect(raw).toContain('<SelectMatchWorkspace embedded initialView="raw" selectedJpgNames={props.selectedJpgNames} />');
  });
});
