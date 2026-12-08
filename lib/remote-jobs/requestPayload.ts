import { normalizePersonSelectRequestPayload } from "./personSelectRequestPayload";
import { normalizePhotoBrowseRequestPayload } from "./photoBrowseRequestPayload";
import { normalizePhotoOperationRequestPayload } from "./photoOperationRequestPayload";
import { normalizePhotoColorRequestPayload } from "./photoColorRequestPayload";
import { normalizeRawMatchCopyRequestPayload } from "./rawMatchCopyRequestPayload";
import { normalizeBridgeRawCopyRequestPayload, normalizeBridgeRawMatchRequestPayload, normalizeCheckedBridgeRawCopyRequestPayload } from "./bridgeRawMatchRequestPayload";
import { BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_COPY_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";
import type { RemoteJobAction } from "./requestValidation";
import { normalizePhotoXmpRatingWritePayload } from "./photoXmpRatingWriteRequestPayload";
import { normalizeVideoRequestPayload } from "./videoRequestPayload";

type RemoteJobPayload = Record<string, unknown>;

export function normalizeRemoteJobRequestPayload(
  action: RemoteJobAction,
  requested: RemoteJobPayload,
): RemoteJobPayload {
  const photoBrowse = normalizePhotoBrowseRequestPayload(action, requested);
  if (photoBrowse !== null) return photoBrowse;

  const photoOperation = normalizePhotoOperationRequestPayload(action, requested);
  if (photoOperation !== null) return photoOperation;

  const photoColor = normalizePhotoColorRequestPayload(action, requested);
  if (photoColor !== null) return photoColor;

  if (action === "PHOTO_XMP_RATING_WRITE") return normalizePhotoXmpRatingWritePayload(requested);
  if (action === "PHOTO_RAW_MATCH_COPY") return normalizeRawMatchCopyRequestPayload(requested);
  if (action === "PHOTO_BRIDGE_RAW_MATCH") return normalizeBridgeRawMatchRequestPayload(requested);
  if (action === BRIDGE_RAW_COPY_ACTION) return normalizeBridgeRawCopyRequestPayload(requested);
  if (action === BRIDGE_RAW_CHECKED_ACTION) return normalizeCheckedBridgeRawCopyRequestPayload(requested);

  const video = normalizeVideoRequestPayload(action, requested);
  if (video !== null) return video;

  const personSelect = normalizePersonSelectRequestPayload(action, requested);
  if (personSelect !== null) return personSelect;

  return requested;
}
