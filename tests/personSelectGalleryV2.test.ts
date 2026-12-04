import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as assignPhoto } from "@/app/api/person-select/[eventId]/deliveries/[deliveryId]/assign/route";
import { PATCH as saveSettings } from "@/app/api/person-select/[eventId]/gallery/route";
import { GET as readRoster, PATCH as finishUpload, POST as prepareUpload } from "@/app/api/person-select/[eventId]/gallery/upload/route";
import { GET as viewGallery } from "@/app/api/pick/[eventSlug]/gallery/route";
import { GET as searchGalleryPeople } from "@/app/api/pick/[eventSlug]/gallery/people/route";
import { GET as download } from "@/app/api/pick/[eventSlug]/gallery/download-urls/route";
import { GET as downloadWatermarkedPhoto } from "@/app/api/pick/[eventSlug]/gallery/files/[deliveryId]/route";
import { GET as pollArchive, POST as prepareArchive } from "@/app/api/pick/[eventSlug]/gallery/download/route";
import { GET as loadReview } from "@/app/api/pick/[eventSlug]/deliveries/route";
import { POST as login } from "@/app/api/pick/[eventSlug]/login/route";
import { galleryDeliveryArchivePrefix } from "@/lib/person-select/deliveryNasDownload";
import { galleryPhotoDisplayKind, galleryPhotoStoragePath } from "@/lib/person-select/gallery";
import { classifyGalleryPhoto, galleryImportItemSignature, galleryOwnerNames, galleryRosterNameIndex, planGalleryImportItem, summarizeGalleryImport } from "@/lib/person-select/galleryClassify";
import { createPersonSelectSession, createPersonSelectStaffSession, PERSON_SELECT_COOKIE, verifyPersonSelectSession } from "@/lib/person-select/session";
import { verifyGalleryStaffPin } from "@/lib/person-select/galleryStaffPin";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  rpc: vi.fn(),
  sign: vi.fn(),
  signPreviews: vi.fn(),
  signUpload: vi.fn(),
  upload: vi.fn(),
  storage: new Map<string, Uint8Array>(),
}));

vi.mock("@/lib/passkey", () => ({ isAdminSession: (request: NextRequest) => request.headers.get("x-admin-test") === "1" }));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: table,
    rpc: state.rpc,
    storage: {
      getBucket: async () => ({ data: { public: false, allowed_mime_types: ["image/jpeg", "application/json"] } }),
      from: () => ({
        exists: async (path: string) => ({ data: state.storage.has(path) }),
        download: async (path: string) => {
          const bytes = state.storage.get(path);
          return { data: bytes ? new Blob([Uint8Array.from(bytes)]) : null, error: null };
        },
        upload: state.upload,
        remove: vi.fn().mockResolvedValue({ error: null }),
        createSignedUploadUrl: state.signUpload,
        createSignedUrls: state.signPreviews,
        createSignedUrl: state.sign,
      }),
    },
  }),
}));

function table(name: string) {
  const filters: ((row: Row) => boolean)[] = [];
  let viewerId: unknown;
  let viewerIds: readonly unknown[] | undefined;
  let range: [number, number] | undefined;
  let patch: Row | undefined;
  let inserted: Row | undefined;
  const exec = () => {
    const rows = state.tables[name] ?? (state.tables[name] = []);
    if (inserted) rows.push(inserted);
    const selected = rows.filter((row) => filters.every((filter) => filter(row)));
    if (patch) for (const row of selected) Object.assign(row, patch);
    return { data: range ? selected.slice(...range) : selected, error: null, count: selected.length };
  };
  const single = async () => {
    const result = exec();
    return { ...result, data: result.data[0] ?? null };
  };
  const builder = {
    select: () => builder,
    eq(key: string, value: unknown) {
      if (key === "viewer_assignment.person_id") viewerId = value;
      else if (key.startsWith("payload->>")) filters.push((row) => (row.payload as Row)?.[key.slice(10)] === value);
      else filters.push((row) => row[key] === value);
      return builder;
    },
    is: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return builder; },
    in(key: string, values: readonly unknown[]) {
      if (key === "viewer_assignment.person_id") viewerIds = values;
      else filters.push((row) => values.includes(row[key]));
      return builder;
    },
    gte: () => builder,
    or(expression: string) {
      const ownerMatch = viewerIds ? `person_id.in.(${viewerIds.join(",")})` : `person_id.eq.${viewerId}`;
      expect(expression).toBe(`viewer_assignment.not.is.null,and(source_path.is.null,${ownerMatch})`);
      const allowed = (id: unknown) => viewerIds ? viewerIds.includes(id) : id === viewerId;
      filters.push((row) => (!row.source_path && allowed(row.person_id))
        || ((row.owners ?? []) as Row[]).some((owner) => allowed(owner.person_id)));
      return builder;
    },
    order: () => builder,
    limit: (count: number) => { range = [0, count]; return builder; },
    range: (from: number, to: number) => { range = [from, to + 1]; return builder; },
    update: (value: Row) => { patch = value; return builder; },
    insert: (value: Row) => { inserted = name === "remote_jobs" ? { id: ids.job, ...value } : value; return builder; },
    then: (onResult: (value: ReturnType<typeof exec>) => unknown) => Promise.resolve(exec()).then(onResult),
    maybeSingle: single,
    single,
  };
  return builder;
}

const uuid = (id: number) => `08b0bc4a-9ec8-478e-a349-${String(id).padStart(12, "0")}`;
const ids = {
  event: uuid(1), otherEvent: uuid(2), a: uuid(3), b: uuid(4), c: uuid(5), together: uuid(10),
  private: uuid(11), speaker: uuid(12), staffSketch: uuid(13), sketch: uuid(14), group: uuid(15),
  legacy: uuid(16), unassigned: uuid(17), otherPhoto: uuid(18), upload: uuid(20), job: uuid(30),
};
const roster = [
  { id: ids.a, displayName: "김하나" }, { id: ids.b, displayName: "이 두나" }, { id: ids.c, displayName: "최세나" },
];
const root = "Mobile_Infinity_Upload";
const portrait = `${root}/1. 포토존/포토존(원장)`;
const staffPortrait = `${root}/1. 포토존/포토존(앨러간)`;
const sketch = `${root}/2. 스케치`;
const defaultName = "AA_Infinity_001.jpg";
const xmp = (properties: string, labelElement = "") => `<rdf:Description xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ${properties}>${labelElement}</rdf:Description>`;

function jpegWithXmp(xml: string, source = Buffer.from([0xff, 0xd8, 0xff, 0xd9])) {
  const packet = Buffer.from(`http://ns.adobe.com/xap/1.0/\0${xml}`);
  const marker = Buffer.alloc(4);
  marker.writeUInt16BE(0xffe1, 0);
  marker.writeUInt16BE(packet.length + 2, 2);
  return Buffer.concat([source.subarray(0, 2), marker, packet, source.subarray(2)]);
}

describe("인피니티 사진 분류", () => {
  it("AA 앞의 이름만 추출하고 NFD를 NFC로 정규화한다", () => {
    expect(galleryOwnerNames("김하나_AA_Infinity_001.jpg")).toEqual(["김하나"]);
    expect(galleryOwnerNames("김하나_이두나_AA_Infinity_001.JPG".normalize("NFD"))).toEqual(["김하나", "이두나"]);
    expect(galleryOwnerNames("AA_Infinity_001.jpg")).toEqual([]);
    expect(galleryOwnerNames("DSC_001.jpg")).toEqual([]);
  });

  it.each([
    [`${sketch}/9. Group/김하나_${defaultName}`, "group", false],
    [`${portrait}/김하나_${defaultName}`, "portrait", false],
    [`${staffPortrait}/${defaultName}`.normalize("NFD"), "sketch", true],
    [`${sketch}/4. Lecture1_김하나/김하나_${defaultName}`, "speaker", false],
    [`${sketch}/1. Pre_Event/김하나_${defaultName}`, "closeup", false],
    [`${sketch}/8. ETC/${defaultName}`, "sketch", false],
  ])("폴더와 이름으로 분류한다 · %s", (path, kind, isStaffLabel) => {
    expect(classifyGalleryPhoto(path, new Uint8Array())).toMatchObject({ kind, isStaffLabel });
  });

  it("JPEG APP1에서 속성형·요소형 XMP 라벨을 읽는다", () => {
    const path = `${sketch}/1. Pre_Event/${defaultName}`;
    expect(classifyGalleryPhoto(path, jpegWithXmp(xmp('xmp:Label="선택"')))).toMatchObject({ xmpLabel: "선택", isStaffLabel: true });
    expect(classifyGalleryPhoto(path, jpegWithXmp(xmp("", "<xmp:Label>Red &amp; Blue</xmp:Label>")), "Red & Blue"))
      .toMatchObject({ xmpLabel: "Red & Blue", isStaffLabel: true });
    expect(classifyGalleryPhoto(path, jpegWithXmp(xmp('xmp:Rating="5"')))).toMatchObject({ xmpLabel: null, isStaffLabel: false });
    expect(classifyGalleryPhoto(path, Buffer.from(xmp('xmp:Label="선택"')))).toMatchObject({ xmpLabel: null, isStaffLabel: false });
  });

  it("다중 배정 장수와 미일치·보류를 함께 집계한다", () => {
    const index = galleryRosterNameIndex(roster);
    const paths = [
      `${portrait}/김하나_이두나_미등록_${defaultName}`.normalize("NFD"),
      `${portrait}/${defaultName}`,
      `${portrait}/미등록_${defaultName}`,
      `${portrait}/김하나_이두나_${defaultName}`,
    ];
    const items = paths.map((path) => planGalleryImportItem(path, classifyGalleryPhoto(path, new Uint8Array()), index));
    expect(items[0].owners.map((owner) => owner.id)).toEqual([ids.a, ids.b]);
    expect(items[0].sourcePath).toBe(paths[0].normalize("NFC"));
    expect(items[1]).toMatchObject({ kind: "portrait", owners: [], unassigned: true, heldReason: null });
    const summary = summarizeGalleryImport(items);
    expect(summary).toMatchObject({ fileCount: 4, readyCount: 2, unassignedCount: 1, byKind: { portrait: 2, closeup: 0 }, unmatchedNames: ["미등록"] });
    expect(summary.byPerson.map((person) => person.count)).toEqual([1, 1]);
    expect(summary.held).toHaveLength(2);
  });

  it("스케치로 저장된 직원 포토존을 표시 장수에서 분리하고 추가 포토존 파일만 보완한다", () => {
    const paths = [`${staffPortrait}/AA_Infinity_ptz_2.jpg`.normalize("NFD"), `${sketch}/8. ETC/AA_Infinity_skc_2.jpg`];
    const items = paths.map((path) => planGalleryImportItem(path, classifyGalleryPhoto(path, new Uint8Array()), galleryRosterNameIndex(roster)));
    const summary = summarizeGalleryImport(items);
    expect(summary.byKind.sketch).toBe(2);
    expect(summary.byDisplayKind).toMatchObject({ "staff-photozone": 1, sketch: 1 });
    expect(galleryPhotoDisplayKind("closeup", "추가/김하나_AA_Infinity_ptz_3.jpg", "김하나_AA_Infinity_ptz_3.jpg")).toBe("portrait");
    expect(galleryPhotoDisplayKind("closeup", `${sketch}/8. ETC/김하나_AA_Infinity_ptz_3.jpg`, "김하나_AA_Infinity_ptz_3.jpg")).toBe("closeup");
  });

  it.each([
    ["4. Lecture1_AI", 258, "aa-infinity-photo", "sketch"],
    ["5. Lecture2_AI_Practice_이승주원장", 306, "aa-infinity-photo", "speaker"],
    ["5. Lecture2_AI_Practice_이승주원장", 313, "aa-infinity-photo", "sketch"],
    ["5. Lecture2_AI_Practice_이승주원장", 320, "aa-infinity-photo", "speaker"],
    ["4. Lecture1_AI", 258, "another-event", "speaker"],
  ])("인피니티 강연의 확인된 객석 컷에만 표시 분류를 적용한다 · %s %s %s", (folder, number, slug, displayKind) => {
    const name = `이름_AA_Infinity_skc_${number}.jpg`;
    expect(galleryPhotoDisplayKind("speaker", `${sketch}/${folder}/${name}`.normalize("NFD"), name, slug)).toBe(displayKind);
  });

  it.each([
    [`${portrait}/전일근2_${defaultName}`, "portrait"],
    [`${portrait}/전일근2.jpg`, "portrait"],
    [`${root}/수정판/전일근 2.jpg`.normalize("NFD"), "closeup"],
  ])("이름에 번호가 붙은 추가 사진을 기존 참석자에게 배정한다 · %s", (path, kind) => {
    const doctor = { id: ids.a, displayName: "전일근" };
    const item = planGalleryImportItem(path, classifyGalleryPhoto(path, new Uint8Array()), galleryRosterNameIndex([doctor]));
    expect(item).toMatchObject({
      sourcePath: path.normalize("NFC"), kind, owners: [doctor], unassigned: false, unmatchedNames: [], heldReason: null,
    });
  });

  it("명단의 정확한 이름을 우선하고 동명이인은 자동 배정하지 않는다", () => {
    const path = `${portrait}/김하나2_${defaultName}`;
    const classification = classifyGalleryPhoto(path, new Uint8Array());
    const numberedPerson = { id: ids.b, displayName: "김하나2" };
    expect(planGalleryImportItem(path, classification, galleryRosterNameIndex([roster[0], numberedPerson])).owners)
      .toEqual([numberedPerson]);
    const ambiguous = galleryRosterNameIndex([roster[0], numberedPerson, { id: ids.c, displayName: "김하나2" }]);
    expect(planGalleryImportItem(path, classification, ambiguous)).toMatchObject({
      owners: [], unmatchedNames: ["김하나2"], heldReason: "명단에서 배정할 사람을 찾지 못했습니다.",
    });
  });

  it("사진 한 장에 같은 참석자 이름과 번호가 함께 있어도 한 번만 배정한다", () => {
    const path = `${portrait}/김하나_김하나2_이두나_${defaultName}`;
    expect(planGalleryImportItem(path, classifyGalleryPhoto(path, new Uint8Array()), galleryRosterNameIndex(roster)).owners)
      .toEqual(roster.slice(0, 2));
  });

  it.each([
    [`${staffPortrait}/김하나2.jpg`, "sketch", false],
    [`${portrait}/R5K0002.jpg`, "portrait", true],
  ])("직원 포토존과 촬영 파일명은 기존 분류를 유지한다 · %s", (path, kind, unassigned) => {
    expect(planGalleryImportItem(path, classifyGalleryPhoto(path, new Uint8Array()), galleryRosterNameIndex(roster)))
      .toMatchObject({ kind, unassigned, owners: [], heldReason: null });
  });
});

const galleryContext = { params: Promise.resolve({ eventSlug: "infinity" }) };
const adminContext = { params: Promise.resolve({ eventId: ids.event }) };
const testHash = "stored-staff-hash";
function publicRequest(suffix: string, token: string, method = "GET") {
  return new NextRequest(`https://example.test/api/pick/infinity${suffix}`, { method, headers: { cookie: `${PERSON_SELECT_COOKIE}=${token}` } });
}
function adminRequest(method: string, body?: object, admin = true) {
  return new NextRequest("https://example.test/api/person-select/infinity/gallery", {
    method, headers: { "Content-Type": "application/json", ...(admin ? { "x-admin-test": "1" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
function galleryRow(id: string, deliveryKind: string, people: typeof roster, staff = false) {
  return {
    id, event_id: ids.event, delivery_kind: deliveryKind, person_id: people[0]?.id ?? null,
    source_path: `${root}/${id}.jpg`, is_staff_label: staff, display_name: `${id}.jpg`, current_version: 1, updated_at: "2026-12-02T03:00:00.000Z",
    owners: people.map((person) => ({ person_id: person.id, person: { display_name: person.displayName } })),
  };
}

beforeEach(() => {
  vi.stubEnv("PERSON_SELECT_SESSION_SECRET", "gallery-v2-unit-secret");
  state.storage.clear();
  state.rpc.mockReset().mockImplementation(async (name, args) => ({
    data: name === "save_person_select_gallery_photo" ? args.p_delivery_id : true, error: null,
  }));
  state.sign.mockReset().mockImplementation(async (path: string) => ({ data: { signedUrl: `https://storage.test/${path}` }, error: null }));
  state.signPreviews.mockReset().mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({ signedUrl: `https://storage.test/${path}` })), error: null,
  }));
  state.signUpload.mockReset().mockResolvedValue({ data: { token: "test-upload-token" }, error: null });
  state.upload.mockReset().mockResolvedValue({ error: null });
  state.tables = {
    person_select_events: [{
      id: ids.event, slug: "infinity", delivery_mode: "gallery", staff_label_value: "선택",
      title: "INFINITY", brand_settings: { tagline: "행사 갤러리" },
      staff_pin_hash: testHash, delivery_published_at: new Date(Date.now() - 1000).toISOString(),
    }],
    person_select_people: [...roster].reverse().map((person) => ({ id: person.id, event_id: ids.event, display_name: person.displayName, group_label: `${person.displayName} 병원` })),
    person_select_deliveries: [
      galleryRow(ids.together, "portrait", roster.slice(0, 2)),
      galleryRow(ids.private, "closeup", roster.slice(2)),
      galleryRow(ids.speaker, "speaker", roster.slice(1, 2)),
      galleryRow(ids.staffSketch, "sketch", [], true),
      galleryRow(ids.sketch, "sketch", []),
      galleryRow(ids.group, "group", roster.slice(0, 1)),
      { ...galleryRow(ids.legacy, "portrait", roster.slice(0, 1)), source_path: null, owners: [] },
      galleryRow(ids.unassigned, "portrait", []),
      { ...galleryRow(ids.otherPhoto, "portrait", []), event_id: ids.otherEvent },
    ],
    remote_workers: [{ worker_id: getConfiguredWorkerId(), last_seen_at: new Date().toISOString() }],
  };
  state.tables.person_select_delivery_versions = state.tables.person_select_deliveries.map((photo) => ({
    delivery_id: photo.id, version: 1,
    storage_path_original: galleryPhotoStoragePath(ids.event, String(photo.id), 1, "original"),
    storage_path_preview: galleryPhotoStoragePath(ids.event, String(photo.id), 1, "preview"),
  }));
});
afterEach(() => vi.unstubAllEnvs());

describe("행사 갤러리 서버 권한", () => {
  it("스케치로 보이는 객석 사진에도 저장된 강연 분류의 다운로드 권한을 적용한다", async () => {
    const eventSlug = "aa-infinity-photo";
    state.tables.person_select_events[0].slug = eventSlug;
    const crowd = state.tables.person_select_deliveries.find(({ id }) => id === ids.speaker)!;
    crowd.source_path = `${sketch}/4. Lecture1_AI/이두나_AA_Infinity_skc_246.jpg`;
    const response = await viewGallery(publicRequest("/gallery", createPersonSelectSession(ids.b, ids.event)), {
      params: Promise.resolve({ eventSlug }),
    });
    expect(response.status).toBe(200);
    const { shared } = await response.json();
    expect(shared).toContainEqual(expect.objectContaining({ id: ids.speaker, kind: "speaker", displayKind: "sketch", downloadable: true }));
  });

  it("직원 포토존 표시를 구분하고 하위 폴더와 AA 파일 번호 순으로 조회한다", async () => {
    const photos = [
      { id: uuid(49), folder: `${sketch}/8. ETC`, name: "AA_Infinity_skc_2.jpg" },
      { id: uuid(46), folder: `${sketch}/1. Pre_Event`, name: "AA_Infinity_skc_10.jpg" },
      { id: uuid(48), folder: staffPortrait.normalize("NFD"), name: "AA_Infinity_ptz_3.jpg" },
      { id: uuid(47), folder: `${sketch}/1. Pre_Event`, name: "김하나_AA_Infinity_skc_2.jpg" },
    ];
    state.tables.person_select_deliveries = photos.map(({ id, folder, name }) => ({
      ...galleryRow(id, "sketch", []), source_path: `${folder}/${name}`, display_name: name, sort_order: 0,
    }));
    const response = await viewGallery(publicRequest("/gallery", createPersonSelectStaffSession(ids.event, testHash)), galleryContext);
    expect(response.status).toBe(200);
    const { shared } = await response.json();
    expect(shared.map(({ id, kind, displayKind }: { id: string; kind: string; displayKind: string }) => [id, kind, displayKind])).toEqual([
      [uuid(48), "sketch", "staff-photozone"],
      [uuid(47), "sketch", "sketch"],
      [uuid(46), "sketch", "sketch"],
      [uuid(49), "sketch", "sketch"],
    ]);
    expect(JSON.stringify(shared)).not.toContain("source_path");
  });

  it("공동 소유자에게만 사진을 노출하고 공동 배지 정보를 반환한다", async () => {
    const token = createPersonSelectSession(ids.b, ids.event);
    const response = await viewGallery(publicRequest("/gallery", token), galleryContext);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.mine).toMatchObject([{ id: ids.together, coOwnerNames: ["김하나"], downloadable: true }]);
    expect(result.shared).toMatchObject([{ id: ids.speaker }, { id: ids.sketch }, { id: ids.group }]);
    expect(result).not.toHaveProperty("staffPhotos");
    for (const id of [ids.private, ids.unassigned]) {
      expect(state.signPreviews.mock.calls.flat(2).join()).not.toContain(id);
      expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${id}`, token), galleryContext)).status).toBe(403);
    }
    expect(JSON.stringify(result)).not.toMatch(/staff_pin_hash|source_path|original\.jpg/);
    expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${ids.private}`, token), galleryContext)).status).toBe(403);
    expect(state.sign).not.toHaveBeenCalled();
  });

  it("직원 포토존과 라벨 사진을 참석자 목록·미리보기·원본에서 차단한다", async () => {
    const staffZone = uuid(31);
    const staffGroup = uuid(32);
    for (const row of state.tables.person_select_deliveries) {
      if (row.id === ids.together || row.id === ids.speaker) row.is_staff_label = true;
    }
    state.tables.person_select_deliveries.push({
      ...galleryRow(staffZone, "sketch", []), source_path: `${staffPortrait.normalize("NFD")}/AA_Infinity_ptz_003.jpg`,
    }, galleryRow(staffGroup, "group", [], true));
    const staffOnly = [staffZone, staffGroup, ids.staffSketch, ids.together, ids.speaker];
    for (const id of [staffZone, staffGroup]) {
      state.tables.person_select_delivery_versions.push({
        delivery_id: id, version: 1,
        storage_path_original: galleryPhotoStoragePath(ids.event, id, 1, "original"),
        storage_path_preview: galleryPhotoStoragePath(ids.event, id, 1, "preview"),
      });
    }

    const attendee = createPersonSelectSession(ids.b, ids.event);
    const response = await viewGallery(publicRequest("/gallery", attendee), galleryContext);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.mine).toEqual([]);
    expect(result.shared.map((photo: { id: string }) => photo.id)).toEqual([ids.sketch, ids.group]);
    for (const id of staffOnly) {
      expect(state.signPreviews.mock.calls.flat(2).join()).not.toContain(id);
      expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${id}`, attendee), galleryContext)).status).toBe(403);
      expect((await prepareArchive(publicRequest(`/gallery/download?deliveryId=${id}`, attendee, "POST"), galleryContext)).status).toBe(403);
    }
    expect(state.sign).not.toHaveBeenCalled();

    const groupLinks = await (await download(publicRequest("/gallery/download-urls?scope=group", attendee), galleryContext)).json();
    expect(groupLinks.files.map((file: { id: string }) => file.id)).toEqual([ids.group]);
    const groupArchive = await prepareArchive(publicRequest("/gallery/download?scope=group", attendee, "POST"), galleryContext);
    expect(groupArchive.status).toBe(200);
    expect(state.tables.remote_jobs[0].payload).toMatchObject({ gallery_scope: "group", photo_count: 1 });

    const staff = createPersonSelectStaffSession(ids.event, testHash);
    const staffGallery = await (await viewGallery(publicRequest("/gallery", staff), galleryContext)).json();
    expect(staffGallery.shared).toContainEqual(expect.objectContaining({
      id: staffZone, displayKind: "staff-photozone", isStaffLabel: true, preview_url: expect.stringContaining(staffZone),
    }));
    for (const id of [staffZone, staffGroup, ids.staffSketch, ids.speaker]) {
      const original = await download(publicRequest(`/gallery/download-urls?deliveryId=${id}`, staff), galleryContext);
      expect(original.status).toBe(200);
    }
  });

  it("강연 원본은 배정된 참석자에게만 주고 단체는 모두에게 제공한다", async () => {
    const a = createPersonSelectSession(ids.a, ids.event);
    const b = createPersonSelectSession(ids.b, ids.event);
    const speaker = `/gallery/download-urls?deliveryId=${ids.speaker}`;
    expect((await download(publicRequest(speaker, a), galleryContext)).status).toBe(403);
    expect((await download(publicRequest(speaker, b), galleryContext)).status).toBe(200);
    const mine = await (await download(publicRequest("/gallery/download-urls?scope=mine", a), galleryContext)).json();
    expect(mine.files.map((file: { id: string }) => file.id)).toEqual([ids.together, ids.legacy]);
    expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${ids.staffSketch}`, b), galleryContext)).status).toBe(403);
    expect((await download(publicRequest("/gallery/download-urls?scope=group", b), galleryContext)).status).toBe(200);
  });

  it("직원이 배정·미배정 개인 사진을 보고 기본 설정에서 그 원본은 받지 못한다", async () => {
    const token = createPersonSelectStaffSession(ids.event, testHash);
    expect(verifyPersonSelectSession(token)).toMatchObject({ role: "staff" });
    const result = await (await viewGallery(publicRequest("/gallery", token), galleryContext)).json();
    expect(result).toMatchObject({ role: "staff", viewer: { displayName: "앨러간" }, mine: [] });
    expect(result.shared.map((photo: { id: string; downloadable: boolean }) => [photo.id, photo.downloadable]))
      .toEqual([[ids.speaker, true], [ids.staffSketch, true], [ids.sketch, true], [ids.group, true]]);
    expect(result.staffPhotos).toMatchObject({
      personal: [{ id: ids.together, downloadable: false }, { id: ids.private, downloadable: false }, { id: ids.legacy, downloadable: false }],
      groups: [
        { displayName: "김하나", hospitalName: "김하나 병원", photoIds: [ids.together, ids.legacy] },
        { displayName: "이 두나", hospitalName: "이 두나 병원", photoIds: [ids.together] },
        { displayName: "최세나", hospitalName: "최세나 병원", photoIds: [ids.private] },
      ],
      unassigned: [{ id: ids.unassigned, downloadable: false, preview_url: expect.stringContaining("preview.jpg") }],
    });
    expect(JSON.stringify(result)).not.toMatch(/source_path|original\.jpg/);
    for (const id of [ids.together, ids.private, ids.unassigned, ids.otherPhoto]) {
      expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${id}`, token), galleryContext)).status).toBe(403);
    }
    expect((await download(publicRequest("/gallery/download-urls?scope=mine", token), galleryContext)).status).toBe(403);
    expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${ids.staffSketch}`, token), galleryContext)).status).toBe(200);
    expect((await download(publicRequest("/gallery/download-urls?scope=group", token), galleryContext)).status).toBe(200);
    expect((await loadReview(publicRequest("/deliveries", token), galleryContext)).status).toBe(401);
    expect((await viewGallery(publicRequest("/gallery", createPersonSelectStaffSession(ids.otherEvent, testHash)), galleryContext)).status).toBe(401);
  });

  it("관리자 설정으로 직원 원본을 열고, 원본·ZIP 요청마다 현재 권한을 확인한다", async () => {
    const token = createPersonSelectStaffSession(ids.event, testHash);
    const privateQuery = `deliveryId=${ids.unassigned}`;
    const archive = `/gallery/download?${privateQuery}`;
    expect((await prepareArchive(publicRequest(archive, token, "POST"), galleryContext)).status).toBe(403);
    expect((await saveSettings(adminRequest("PATCH", { staff_can_download_personal: true }, false), adminContext)).status).toBe(401);
    expect((await saveSettings(adminRequest("PATCH", { staff_can_download_personal: "true" }), adminContext)).status).toBe(400);
    const activated = await saveSettings(adminRequest("PATCH", { staff_can_download_personal: true }), adminContext);
    expect(activated.status).toBe(200);
    expect(await activated.json()).toMatchObject({ settings: { brand_settings: { tagline: "행사 갤러리", staffCanDownloadPersonal: true } } });
    expect((await saveSettings(adminRequest("PATCH", { brand_settings: { tagline: "새 제목" } }), adminContext)).status).toBe(200);
    expect(state.tables.person_select_events[0].brand_settings).toMatchObject({ tagline: "새 제목", staffCanDownloadPersonal: true });

    const data = await (await viewGallery(publicRequest("/gallery", token), galleryContext)).json();
    expect(data.event.brand_settings).not.toHaveProperty("staffCanDownloadPersonal");
    expect(data.staffPhotos.unassigned[0].downloadable).toBe(true);
    for (const id of [ids.together, ids.private, ids.unassigned]) {
      expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${id}`, token), galleryContext)).status).toBe(200);
    }
    for (const id of [ids.speaker, ids.sketch]) {
      expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${id}`, token), galleryContext)).status).toBe(200);
    }
    expect((await download(publicRequest(`/gallery/download-urls?deliveryId=${ids.otherPhoto}`, token), galleryContext)).status).toBe(403);
    const prepared = await prepareArchive(publicRequest(archive, token, "POST"), galleryContext);
    expect(prepared.status).toBe(200);
    const job = state.tables.remote_jobs[0];
    expect(job.payload).toMatchObject({ gallery_scope: "staff", delivery_id: ids.unassigned });
    const storagePath = `${galleryDeliveryArchivePrefix(ids.event, null, ids.unassigned)}/${(job.payload as Row).fingerprint}.zip`;
    Object.assign(job, { status: "COMPLETED", result: { storagePath } });
    const poll = `${archive}&jobId=${ids.job}`;
    expect((await pollArchive(publicRequest(poll, token), galleryContext)).status).toBe(200);
    expect((await saveSettings(adminRequest("PATCH", { staff_can_download_personal: false }), adminContext)).status).toBe(200);
    expect((await pollArchive(publicRequest(poll, token), galleryContext)).status).toBe(403);
    expect((await download(publicRequest(`/gallery/download-urls?${privateQuery}`, token), galleryContext)).status).toBe(403);
  });

  it("권한이 있는 직원이 강연과 미배정 사진까지 행사 원본 전체를 받을 수 있다", async () => {
    const token = createPersonSelectStaffSession(ids.event, testHash);
    const attendee = createPersonSelectSession(ids.a, ids.event);
    const urls = "/gallery/download-urls?scope=staff";
    const archive = "/gallery/download?scope=staff";
    expect((await prepareArchive(publicRequest(archive, token, "POST"), galleryContext)).status).toBe(403);
    state.tables.person_select_events[0].brand_settings = { staffCanDownloadPersonal: true };
    expect((await download(publicRequest(urls, attendee), galleryContext)).status).toBe(403);
    expect((await prepareArchive(publicRequest(archive, attendee, "POST"), galleryContext)).status).toBe(403);
    const direct = await download(publicRequest(urls, token), galleryContext);
    expect(direct.status).toBe(200);
    expect((await direct.json()).files.map((file: { id: string }) => file.id).sort()).toEqual([
      ids.together, ids.private, ids.legacy, ids.unassigned, ids.speaker, ids.staffSketch, ids.sketch, ids.group,
    ].sort());
    expect(state.signPreviews).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([galleryPhotoStoragePath(ids.event, ids.speaker, 1, "original")]),
      600,
    );
    expect(state.sign).not.toHaveBeenCalled();
    const prepared = await prepareArchive(publicRequest(archive, token, "POST"), galleryContext);
    expect(prepared.status).toBe(200);
    const job = state.tables.remote_jobs[0];
    expect(job.payload).toMatchObject({ gallery_scope: "staff", photo_count: 8 });
    expect(job.payload).not.toHaveProperty("delivery_id");
    const storagePath = `${galleryDeliveryArchivePrefix(ids.event, null, undefined, true)}/${(job.payload as Row).fingerprint}.zip`;
    Object.assign(job, { status: "COMPLETED", result: { storagePath } });
    const poll = `${archive}&jobId=${ids.job}`;
    expect((await pollArchive(publicRequest(poll, token), galleryContext)).status).toBe(200);
    state.tables.person_select_events[0].brand_settings = { staffCanDownloadPersonal: false };
    expect((await pollArchive(publicRequest(poll, token), galleryContext)).status).toBe(403);
  });

  it("미리보기는 기존 사진으로 표시하고 다운로드 JPG 하단 중앙에 등록 로고를 합성한다", async () => {
    const assetId = "a".repeat(32);
    const logoUrl = `/api/pick/infinity/gallery/brand/logo/${assetId}`;
    const originalPath = galleryPhotoStoragePath(ids.event, ids.group, 1, "original");
    const original = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#283848" } })
      .jpeg().toBuffer();
    const white = await sharp({ create: { width: 54, height: 18, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const logo = await sharp({ create: { width: 72, height: 30, channels: 3, background: "#030106" } })
      .composite([{ input: white, gravity: "centre" }]).jpeg().toBuffer();
    state.storage.set(originalPath, original);
    state.storage.set(`${ids.event}/gallery-brand/logo/${assetId}.jpg`, logo);
    const saved = await saveSettings(adminRequest("PATCH", { brand_settings: { logoUrl, downloadWatermark: true } }), adminContext);
    expect(saved.status).toBe(200);

    const token = createPersonSelectSession(ids.b, ids.event);
    const gallery = await (await viewGallery(publicRequest("/gallery", token), galleryContext)).json();
    expect(gallery.event.brand_settings).toMatchObject({ logoUrl, downloadWatermark: true });
    expect(gallery.event.brand_settings).not.toHaveProperty("previewWatermark");
    expect(gallery.shared).toContainEqual(expect.objectContaining({
      id: ids.group, preview_url: `https://storage.test/${galleryPhotoStoragePath(ids.event, ids.group, 1, "preview")}`,
    }));

    const links = await (await download(publicRequest("/gallery/download-urls?scope=group", token), galleryContext)).json();
    expect(links.files).toEqual([{ id: ids.group, fileName: `${ids.group}.jpg`, url: `/api/pick/infinity/gallery/files/${ids.group}` }]);
    expect(state.sign).not.toHaveBeenCalled();
    const getFile = (deliveryId: string) => downloadWatermarkedPhoto(publicRequest(`/gallery/files/${deliveryId}`, token), {
      params: Promise.resolve({ eventSlug: "infinity", deliveryId }),
    });
    expect((await getFile(ids.staffSketch)).status).toBe(403);
    const file = await getFile(ids.group);
    expect(file.status).toBe(200);
    expect(file.headers.get("Content-Type")).toBe("image/jpeg");
    expect(file.headers.get("Content-Disposition")).toContain(`${ids.group}.jpg`);
    const { data, info } = await sharp(Buffer.from(await file.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 320, height: 240, channels: 3 });
    const pixel = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    expect(pixel(160, 226)).toBeGreaterThan(170);
    expect(pixel(20, 226)).toBeLessThan(85);
    expect(pixel(160, 120)).toBeLessThan(85);
    expect(state.storage.get(originalPath)).toBe(original);
  });

  it("워터마크를 켜면 기존 원본 ZIP을 다시 내주지 않는다", async () => {
    const token = createPersonSelectSession(ids.b, ids.event);
    const path = "/gallery/download?scope=group";
    const initial = await prepareArchive(publicRequest(path, token, "POST"), galleryContext);
    expect(initial.status).toBe(200);
    const job = state.tables.remote_jobs[0];
    const fingerprint = (job.payload as Row).fingerprint;
    const storagePath = `${galleryDeliveryArchivePrefix(ids.event)}/${fingerprint}.zip`;
    Object.assign(job, { status: "COMPLETED", result: { storagePath } });
    expect((await pollArchive(publicRequest(`${path}&jobId=${ids.job}`, token), galleryContext)).status).toBe(200);

    state.tables.person_select_events[0].brand_settings = {
      logoUrl: `/api/pick/infinity/gallery/brand/logo/${"a".repeat(32)}`, downloadWatermark: true,
    };
    const stale = await pollArchive(publicRequest(`${path}&jobId=${ids.job}`, token), galleryContext);
    expect(stale.status).toBe(503);
    expect((await prepareArchive(publicRequest(path, token, "POST"), galleryContext)).status).toBe(200);
    expect((state.tables.remote_jobs.at(-1)?.payload as Row).fingerprint).not.toBe(fingerprint);
  });

  it("직원 PIN 원문은 발급 때만 주고 재발급 시 기존 세션을 무효화한다", async () => {
    const old = createPersonSelectStaffSession(ids.event, testHash);
    const issued = await saveSettings(adminRequest("PATCH", { generate_staff_pin: true, staff_label_value: "선택" }), adminContext);
    expect(issued.headers.get("Cache-Control")).toBe("private, no-store");
    const { settings, staffPin } = await issued.json();
    expect(staffPin).toMatch(/^\d{4}$/u);
    expect(settings).toMatchObject({ staff_label_value: "선택", staff_pin_configured: true });
    expect(settings).not.toHaveProperty("staff_pin_hash");
    const saved = state.tables.person_select_events[0].staff_pin_hash as string;
    expect(saved).not.toBe(staffPin);
    expect(await verifyGalleryStaffPin(staffPin, saved)).toBe(true);
    expect((await viewGallery(publicRequest("/gallery", old), galleryContext)).status).toBe(401);
    const response = await login(new NextRequest("https://example.test/api/pick/infinity/login", {
      method: "POST", body: JSON.stringify({ name: "앨러간".normalize("NFD"), pin: staffPin }),
    }), galleryContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ role: "staff" });
    expect(response.headers.get("Set-Cookie")).toContain("HttpOnly");
  });
});

describe("앨러간 직원 원장님 사진 검색", () => {
  const staff = () => createPersonSelectStaffSession(ids.event, testHash);
  const searchUrl = (query: string) => `/gallery/people?${new URLSearchParams({ q: query })}`;

  it("이름과 병원명의 부분 일치는 공백과 한글 조합 형태에 영향을 받지 않는다", async () => {
    const person = state.tables.person_select_people.find((row) => row.id === ids.b)!;
    person.group_label = "브이 의원 강남점".normalize("NFD");
    const otherPerson = uuid(60);
    state.tables.person_select_people.push({ id: otherPerson, event_id: ids.otherEvent, display_name: "이 두나", group_label: person.group_label });
    for (const q of ["이 두".normalize("NFD"), "이\t두", "의 원 강".normalize("NFD")]) {
      const response = await searchGalleryPeople(publicRequest(searchUrl(q), staff()), galleryContext);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toMatchObject({ groups: [{
        personId: ids.b, displayName: "이 두나", hospitalName: person.group_label, photoIds: [ids.together, ids.speaker],
      }] });
    }
    for (const q of ["일치 없음", " \t  "]) {
      const response = await searchGalleryPeople(publicRequest(searchUrl(q), staff()), galleryContext);
      expect(await response.json()).toEqual({ ok: true, groups: [], photos: [] });
    }
  });

  it("공동 배정 사진을 각 원장에 넣고 배정된 강연을 기존 다운로드 권한으로 보여준다", async () => {
    state.tables.person_select_events[0].brand_settings = { staffCanDownloadPersonal: true };
    const response = await searchGalleryPeople(publicRequest(searchUrl("병 원"), staff()), galleryContext);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.groups).toEqual([
      expect.objectContaining({ personId: ids.a, photoIds: [ids.together, ids.group, ids.legacy] }),
      expect.objectContaining({ personId: ids.b, photoIds: [ids.together, ids.speaker] }),
      expect.objectContaining({ personId: ids.c, photoIds: [ids.private] }),
    ]);
    expect(body.photos.filter((photo: { id: string }) => photo.id === ids.together)).toHaveLength(1);
    expect(body.photos).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: ids.together, downloadable: true }),
      expect.objectContaining({ id: ids.speaker, kind: "speaker", downloadable: true }),
      expect.objectContaining({ id: ids.group, downloadable: true }),
    ]));
    expect(JSON.stringify(body)).not.toMatch(/original\.jpg|source_path|staff_pin_hash/);
    expect(body.photos).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: ids.unassigned })]));
  });

  it("상세 사진 조회는 같은 행사의 지정된 원장만 대상으로 한다", async () => {
    const response = await searchGalleryPeople(publicRequest(`/gallery/people?personId=${ids.b}`, staff()), galleryContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      groups: [{ personId: ids.b, photoIds: [ids.together, ids.speaker] }],
      photos: [{ id: ids.together, downloadable: false }, { id: ids.speaker, downloadable: true }],
    });
    const outside = uuid(61);
    state.tables.person_select_people.push({ id: outside, event_id: ids.otherEvent, display_name: "다른 행사" });
    expect((await searchGalleryPeople(publicRequest(`/gallery/people?personId=${outside}`, staff()), galleryContext)).status).toBe(404);
  });

  it("참석자 세션은 검색과 원장별 조회 모두 403이며 사진과 명단을 받지 못한다", async () => {
    const token = createPersonSelectSession(ids.a, ids.event);
    for (const path of [searchUrl("이두"), `/gallery/people?personId=${ids.a}`, `/gallery/people?personId=${ids.b}`]) {
      const response = await searchGalleryPeople(publicRequest(path, token), galleryContext);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, error: "앨러간 직원만 사용할 수 있습니다." });
    }
    expect(state.signPreviews).not.toHaveBeenCalled();
  });
});

describe("관리자 개인 사진 배정", () => {
  it("미배정 사진을 지정하면 배정된 참석자에게만 보이고, 제거하면 직원만 본다", async () => {
    const context = { params: Promise.resolve({ eventId: ids.event, deliveryId: ids.unassigned }) };
    const rpc = "assign_person_select_gallery_photo_owners";
    const row = state.tables.person_select_deliveries.find((photo) => photo.id === ids.unassigned)!;
    const changedAt = "2026-12-03T03:00:00.000Z";
    state.rpc.mockImplementation(async (name, args) => {
      if (name !== rpc) return { data: true, error: null };
      if (args.p_expected_updated_at !== row.updated_at) return { data: null, error: { code: "40001" } };
      row.owners = (args.p_owner_ids as string[]).map((id) => ({ person_id: id }));
      row.person_id = args.p_owner_ids[0] ?? null;
      row.updated_at = changedAt;
      return { data: changedAt, error: null };
    });
    const attendee = (id: string) => createPersonSelectSession(id, ids.event);
    const list = async (token: string) => (await viewGallery(publicRequest("/gallery", token), galleryContext)).json();
    expect((await list(attendee(ids.b))).mine).not.toContainEqual(expect.objectContaining({ id: ids.unassigned }));
    const payload = { ownerIds: [ids.b], expectedUpdatedAt: row.updated_at };
    expect((await assignPhoto(adminRequest("PATCH", payload, false), context)).status).toBe(401);
    const assigned = await assignPhoto(adminRequest("PATCH", payload), context);
    expect(assigned.status).toBe(200);
    expect(state.rpc).toHaveBeenCalledWith(rpc, expect.objectContaining({ p_event_id: ids.event, p_delivery_id: ids.unassigned, p_owner_ids: [ids.b] }));
    expect((await list(attendee(ids.b))).mine).toContainEqual(expect.objectContaining({ id: ids.unassigned }));
    expect((await list(attendee(ids.a))).mine).not.toContainEqual(expect.objectContaining({ id: ids.unassigned }));
    expect((await assignPhoto(adminRequest("PATCH", { ...payload, ownerIds: [] }), context)).status).toBe(409);
    expect((await assignPhoto(adminRequest("PATCH", { ownerIds: [], expectedUpdatedAt: changedAt }), context)).status).toBe(200);
    expect((await list(attendee(ids.b))).mine).not.toContainEqual(expect.objectContaining({ id: ids.unassigned }));
    expect((await list(createPersonSelectStaffSession(ids.event, testHash))).staffPhotos.unassigned)
      .toContainEqual(expect.objectContaining({ id: ids.unassigned }));
  });
});

describe("관리자 폴더 업로드", () => {
  it("번호가 붙은 추가 파일을 기존 참석자의 별도 사진으로 저장한다", async () => {
    const registeredPath = `${portrait}/김하나_${defaultName}`;
    const fileName = `김하나2_${defaultName}`;
    const sourcePath = `${portrait}/${fileName}`;
    state.tables.person_select_deliveries.push({ id: uuid(22), event_id: ids.event, source_path: registeredPath });
    const original = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const classification = galleryImportItemSignature(planGalleryImportItem(
      sourcePath, classifyGalleryPhoto(sourcePath, original), galleryRosterNameIndex(roster),
    ));
    state.storage.set(galleryPhotoStoragePath(ids.event, ids.upload, 1, "original"), original);

    const response = await finishUpload(adminRequest("PATCH", { files: [{ id: ids.upload, sourcePath, size: original.length, classification }] }), adminContext);
    expect((await response.json()).results).toMatchObject([
      { id: ids.upload, status: "saved", photo: { kind: "portrait", owners: [roster[0]] } },
    ]);
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("save_person_select_gallery_photo", expect.objectContaining({
      p_delivery_id: ids.upload, p_source_path: sourcePath, p_file_name: fileName, p_owner_ids: [ids.a],
    }));
  });

  it("이름 없는 포토존 파일을 미배정으로 저장하고 미일치 파일을 보류한다", async () => {
    const original = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const files = [defaultName, `미등록_${defaultName}`].map((fileName, index) => {
      const id = index === 0 ? ids.upload : uuid(21);
      const sourcePath = `${portrait}/${fileName}`;
      state.storage.set(galleryPhotoStoragePath(ids.event, id, 1, "original"), original);
      return { id, sourcePath, size: original.length, classification: galleryImportItemSignature(planGalleryImportItem(
        sourcePath, classifyGalleryPhoto(sourcePath, original), galleryRosterNameIndex(roster),
      )) };
    });
    const response = await finishUpload(adminRequest("PATCH", { files }), adminContext);
    expect((await response.json()).results).toMatchObject([
      { id: ids.upload, status: "saved", photo: { kind: "portrait", owners: [], unassigned: true } },
      { id: uuid(21), error: "명단에서 배정할 사람을 찾지 못했습니다." },
    ]);
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("save_person_select_gallery_photo", expect.objectContaining({
      p_delivery_id: ids.upload, p_owner_ids: [], p_kind: "portrait",
    }));
  });
  it("명단 확인에서 저장하지 않고 확정 시에만 원본 경로와 1200px 미리보기를 등록한다", async () => {
    const sourcePath = `${portrait}/김하나_이두나_${defaultName}`;
    const image = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#204060" } }).jpeg().toBuffer();
    const original = jpegWithXmp(xmp('xmp:Label="선택"'), image);
    const file = {
      id: ids.upload, sourcePath, size: original.length,
      classification: galleryImportItemSignature(planGalleryImportItem(
        sourcePath, classifyGalleryPhoto(sourcePath, original), galleryRosterNameIndex(roster),
      )),
    };
    expect((await readRoster(adminRequest("GET", undefined, false), adminContext)).status).toBe(401);
    expect((await readRoster(adminRequest("GET"), adminContext)).status).toBe(200);
    expect(state.signUpload).not.toHaveBeenCalled();
    expect(state.rpc).not.toHaveBeenCalled();
    const ticket = await prepareUpload(adminRequest("POST", { files: [file] }), adminContext);
    expect((await ticket.json()).results).toMatchObject([{ id: ids.upload, status: "upload" }]);
    const path = galleryPhotoStoragePath(ids.event, ids.upload, 1, "original");
    state.storage.set(path, original);
    const response = await finishUpload(adminRequest("PATCH", { files: [file] }), adminContext);
    expect((await response.json()).results).toMatchObject([{ id: ids.upload, status: "saved", photo: { kind: "portrait", owners: roster.slice(0, 2) } }]);
    expect(state.rpc).toHaveBeenCalledWith("save_person_select_gallery_photo", expect.objectContaining({
      p_source_path: sourcePath, p_owner_ids: [ids.a, ids.b], p_kind: "portrait", p_xmp_label: "선택", p_is_staff_label: true,
    }));
    const [previewPath, preview] = state.upload.mock.calls[0];
    expect(previewPath).toBe(galleryPhotoStoragePath(ids.event, ids.upload, 1, "preview"));
    expect(await sharp(preview).metadata()).toMatchObject({ width: 1200, height: 900 });
    expect(state.storage.get(path)).toEqual(original);
    expect(state.upload).toHaveBeenCalledTimes(1);

    state.tables.person_select_deliveries.push({ id: ids.upload, event_id: ids.event, source_path: sourcePath });
    const repeated = await prepareUpload(adminRequest("POST", { files: [{ ...file, id: uuid(21) }] }), adminContext);
    expect((await repeated.json()).results).toEqual([{ id: uuid(21), status: "existing" }]);
    expect(state.signUpload).toHaveBeenCalledTimes(1);
  });

  it("미리보기 이후에 명단이 바뀌면 잘못된 배정으로 저장하지 않는다", async () => {
    const sourcePath = `${portrait}/김하나_이두나_${defaultName}`;
    const original = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    const classification = galleryImportItemSignature(planGalleryImportItem(
      sourcePath, classifyGalleryPhoto(sourcePath, original), galleryRosterNameIndex(roster),
    ));
    state.storage.set(galleryPhotoStoragePath(ids.event, ids.upload, 1, "original"), original);
    state.tables.person_select_people.pop();
    state.tables.person_select_people.pop();
    const response = await finishUpload(adminRequest("PATCH", { files: [{ id: ids.upload, sourcePath, size: original.length, classification }] }), adminContext);
    expect((await response.json()).results).toMatchObject([{ id: ids.upload, error: expect.stringContaining("명단 또는 라벨이 달라졌습니다.") }]);
    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
  });
});
