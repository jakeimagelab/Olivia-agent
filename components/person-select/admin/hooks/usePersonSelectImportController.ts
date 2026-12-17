"use client";

import { useState } from "react";

import { usePersonSelectGroupPhotoUpload } from "@/components/person-select/admin/hooks/usePersonSelectGroupPhotoUpload";
import { usePersonSelectDeliveryImportController } from "@/components/person-select/admin/hooks/usePersonSelectDeliveryImportController";
import { usePersonSelectColorMatchController } from "@/components/person-select/admin/hooks/usePersonSelectColorMatchController";
import {
  usePersonSelectOriginalImportController,
  type PersonSelectSourceMode,
} from "@/components/person-select/admin/hooks/usePersonSelectOriginalImportController";
import type { PersonSelectImportLayout } from "@/lib/person-select/localImport";
import type { PersonSelectDeliveryMode } from "@/lib/person-select/gallery";

export type { PersonSelectSourceMode };
export type PersonSelectUploadKind = "original" | "delivery";

export function usePersonSelectImportController({
  eventId,
  projectTitle,
  layout,
  isShared,
  deliveryMode,
  load,
  onOriginalImportComplete,
  setMessage,
}: {
  eventId: string;
  projectTitle: string;
  layout: PersonSelectImportLayout;
  isShared: boolean;
  deliveryMode?: PersonSelectDeliveryMode;
  load: (options?: { preserveAssignments?: boolean }) => Promise<void>;
  onOriginalImportComplete: () => void;
  setMessage: (message: string) => void;
}) {
  const [uploadKind, setUploadKind] = useState<PersonSelectUploadKind>("original");
  const groupPhotoUpload = usePersonSelectGroupPhotoUpload(eventId, () => load({ preserveAssignments: true }));
  const originalController = usePersonSelectOriginalImportController({
    eventId,
    projectTitle,
    layout,
    load,
    onComplete: onOriginalImportComplete,
    setMessage,
  });
  const deliveryController = usePersonSelectDeliveryImportController({
    eventId,
    isShared,
    deliveryMode,
    path: originalController.path,
    load,
    setMessage,
  });
  const colorMatchController = usePersonSelectColorMatchController({
    eventId,
    path: originalController.path,
    setPath: originalController.setPath,
    setMessage,
  });

  return {
    ...originalController,
    groupPhotoUpload,
    uploadKind,
    setUploadKind,
    deliveryJobId: deliveryController.deliveryJobId,
    deliveryBusy: deliveryController.deliveryBusy,
    deliveryKind: deliveryController.deliveryKind,
    setDeliveryKind: deliveryController.setDeliveryKind,
    deliveryResult: deliveryController.deliveryResult,
    deliveryAssignments: deliveryController.deliveryAssignments,
    startDeliveryImport: deliveryController.startDeliveryImport,
    cancelDeliveryImport: deliveryController.cancelDeliveryImport,
    deliveryCancelState: deliveryController.deliveryCancelState,
    assignDelivery: deliveryController.assignDelivery,
    changeDeliveryOwner: deliveryController.changeDeliveryOwner,
    updateDeliveryAssignment: deliveryController.updateDeliveryAssignment,
    ...colorMatchController,
  };
}
