#!/usr/bin/env node

import { getSupabaseAdmin } from "@/lib/supabase";
import { PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { PERSON_SELECT_DOWNLOAD_BUCKET } from "@/lib/person-select/downloads";
import { isDeliveryExpired, selectExpiredDeliveryOwners } from "@/lib/person-select/deliveries";
import { galleryDeliveryArchiveOwnerPrefix } from "@/lib/person-select/deliveryNasDownload";
import { galleryPhotoOwnerIds, galleryRetentionExtension, type PersonSelectDeliveryMode } from "@/lib/person-select/gallery";
import { loadGalleryBundleRows, loadGalleryDeliveryRows } from "@/lib/person-select/galleryDeliveryRepository";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";

async function expiredGalleryPhotos(eventId: string, personId: string | undefined, retainedOwners?: ReadonlySet<string>) {
  const db = getSupabaseAdmin();
  if (!retainedOwners) return loadGalleryBundleRows(db, eventId, { scope: personId ? "mine" : "group", personId });
  const rows = await loadGalleryDeliveryRows(db, eventId, personId ? { scope: "mine", personId, includeSpeaker: true } : { scope: "shared" }, true);
  return rows.filter((photo) => {
    if (!personId && photo.delivery_kind !== "speaker") return true;
    const owners = galleryPhotoOwnerIds(photo);
    return (!personId || owners.includes(personId)) && owners.every((owner) => !retainedOwners.has(owner));
  });
}

async function removeOriginals(eventId: string, personId?: string, mode?: PersonSelectDeliveryMode, retainedOwners?: ReadonlySet<string>) {
  const db = getSupabaseAdmin();
  const deliveries = mode === "gallery"
    ? await expiredGalleryPhotos(eventId, personId, retainedOwners)
    : await readAllPersonSelectRows((from, to) => {
      const query = db.from("person_select_deliveries").select("id").eq("event_id", eventId);
      if (personId) query.eq("person_id", personId);
      else query.is("person_id", null);
      if (mode === "review") query.is("delivery_kind", null);
      return query.order("id").range(from, to);
    });
  const paths = new Set<string>();
  for (let offset = 0; offset < deliveries.length; offset += 150) {
    const ids = deliveries.slice(offset, offset + 150).map((delivery) => delivery.id);
    const versions = await readAllPersonSelectRows((from, to) => db.from("person_select_delivery_versions")
      .select("storage_path_original,storage_path_preview").in("delivery_id", ids).order("id").range(from, to));
    for (const version of versions) {
      if (version.storage_path_original && version.storage_path_original !== version.storage_path_preview) paths.add(version.storage_path_original);
    }
  }
  const originals = [...paths];
  for (let index = 0; index < originals.length; index += 100) {
    const { error: removeError } = await db.storage.from(PERSON_SELECT_BUCKET).remove(originals.slice(index, index + 100));
    if (removeError && !/not found/i.test(removeError.message)) throw removeError;
  }
  return originals.length;
}

async function removeDeliveryArchives(eventId: string, personId?: string, mode?: PersonSelectDeliveryMode) {
  const storage = getSupabaseAdmin().storage.from(PERSON_SELECT_DOWNLOAD_BUCKET);
  const prefix = mode === "gallery" ? galleryDeliveryArchiveOwnerPrefix(eventId, personId) : `deliveries/${eventId}/${personId ?? "shared"}`;
  async function list(folder: string) {
    const items = [];
    for (let offset = 0; ; offset += 1_000) {
      const { data, error } = await storage.list(folder, { limit: 1_000, offset, sortBy: { column: "name", order: "asc" } });
      if (error && !/not found/i.test(error.message)) throw error;
      items.push(...(data ?? []));
      if (!data || data.length < 1_000) return items;
    }
  }
  const ownerItems = await list(prefix);
  const paths = [];
  for (const item of ownerItems) {
    if (item.name.endsWith(".zip")) paths.push(`${prefix}/${item.name}`);
    else if (mode === "gallery" && !item.id) {
      const bundle = `${prefix}/${item.name}`;
      const archives = await list(bundle);
      paths.push(...archives.filter((archive) => archive.name.endsWith(".zip")).map((archive) => `${bundle}/${archive.name}`));
    }
  }
  for (let index = 0; index < paths.length; index += 100) {
    const { error: removeError } = await storage.remove(paths.slice(index, index + 100));
    if (removeError && !/not found/i.test(removeError.message)) throw removeError;
  }
  return paths.length;
}

async function main() {
  const db = getSupabaseAdmin();
  const [events, people] = await Promise.all([
    readAllPersonSelectRows((from, to) => db.from("person_select_events").select("*").order("id").range(from, to)),
    readAllPersonSelectRows((from, to) => db.from("person_select_people")
      .select("id,event_id,delivery_approved_at,delivery_retention_extended_until,delivery_files_purged_at").order("id").range(from, to)),
  ]);
  const eventsById = new Map(events.map((event) => [event.id, event]));
  const expiredEvents = selectExpiredDeliveryOwners(events.filter((event) => event.delivery_mode === "gallery" || event.access_mode === "project_shared").map((event) => ({
    id: event.id,
    mode: event.delivery_mode as PersonSelectDeliveryMode | undefined,
    approvedAt: event.delivery_mode === "gallery" ? event.delivery_published_at : event.delivery_approved_at,
    retentionDays: Number(event.delivery_retention_days) || 30,
    extendedUntil: event.delivery_retention_extended_until,
    purgedAt: event.delivery_files_purged_at,
  })));
  const owners = people.map((person) => {
    const event = eventsById.get(person.event_id);
    const mode = event?.delivery_mode as PersonSelectDeliveryMode | undefined;
    return {
      id: person.id,
      eventId: person.event_id,
      mode,
      approvedAt: mode === "gallery" ? event?.delivery_published_at : person.delivery_approved_at,
      retentionDays: Number(event?.delivery_retention_days) || 30,
      extendedUntil: mode === "gallery"
        ? galleryRetentionExtension(event?.delivery_retention_extended_until, person.delivery_retention_extended_until)
        : person.delivery_retention_extended_until,
      purgedAt: person.delivery_files_purged_at,
    };
  });
  const expiredPeople = selectExpiredDeliveryOwners(owners);
  const retainedGalleryOwners = new Set(owners.filter((owner) => owner.mode === "gallery" && !owner.purgedAt && !isDeliveryExpired(owner)).map((owner) => owner.id));
  const galleryRetention = (eventId: string) => eventsById.get(eventId)?.staff_label_value !== undefined ? retainedGalleryOwners : undefined;
  let deletedCount = 0;
  const now = new Date().toISOString();
  for (const event of expiredEvents) {
    deletedCount += await removeOriginals(event.id, undefined, event.mode, galleryRetention(event.id));
    deletedCount += await removeDeliveryArchives(event.id, undefined, event.mode);
    await db.from("person_select_events").update({ delivery_files_purged_at: now, updated_at: now }).eq("id", event.id);
  }
  for (const person of expiredPeople) {
    deletedCount += await removeOriginals(person.eventId, person.id, person.mode, galleryRetention(person.eventId));
    deletedCount += await removeDeliveryArchives(person.eventId, person.id, person.mode);
    await db.from("person_select_people").update({ delivery_files_purged_at: now, updated_at: now }).eq("id", person.id);
  }
  process.stdout.write(`${JSON.stringify({ ok: true, purgedProjects: expiredEvents.length, purgedPeople: expiredPeople.length, deletedCount })}\n`);
}

if (process.env.NODE_ENV !== "test") main().catch((error) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : "보정본 보관 정리 실패", stage: "delivery_purge" })}\n`);
  process.exitCode = 1;
});
