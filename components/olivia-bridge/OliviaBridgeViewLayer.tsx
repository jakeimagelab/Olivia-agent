"use client";

import dynamic from "next/dynamic";
import { useRef, type ComponentProps } from "react";

import { BridgeFloatingWindow } from "@/components/olivia-bridge/BridgeFloatingWindow";
import {
  BridgeFullscreenPreview,
  BridgeSelectionReview,
} from "@/components/olivia-bridge/OliviaBridgeMedia";
import { OliviaBridgeSceneReviewContent } from "@/components/olivia-bridge/OliviaBridgeSceneReviewContent";
import {
  BridgeFolderSourceDialog,
  BridgeGallerySelectionDialog,
  BridgeNasLinkDialog,
  BridgePersonSelectionDialog,
  BridgeRawRootPromptDialog,
} from "@/components/olivia-bridge/OliviaBridgeDialogs";
import type { BridgeFloatingWindowRect } from "@/lib/photo-bridge/floatingWindow";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import styles from "./OliviaBridgeWorkspace.module.css";

const PhotoSourcePicker = dynamic(
  () => import("@/components/photo-classifier/PhotoSourcePicker"),
  { ssr: false },
);

type SceneReviewWindow = {
  subtitle: string;
  rect?: BridgeFloatingWindowRect;
  onRectChange: (rect: BridgeFloatingWindowRect) => void;
  onClose: () => void;
  content: Omit<ComponentProps<typeof OliviaBridgeSceneReviewContent>, "onReturn">;
};

export function OliviaBridgeViewLayer({
  sceneReview,
  selectionReview,
  fullscreenPreview,
  folderSourceDialog,
  gallerySelectionDialog,
  personSelectionDialog,
  rawRootPromptDialog,
  nasLinkDialog,
  nasPicker,
}: {
  sceneReview: SceneReviewWindow | null;
  selectionReview: ComponentProps<typeof BridgeSelectionReview> | null;
  fullscreenPreview: ComponentProps<typeof BridgeFullscreenPreview> | null;
  folderSourceDialog: ComponentProps<typeof BridgeFolderSourceDialog> | null;
  gallerySelectionDialog: ComponentProps<typeof BridgeGallerySelectionDialog> | null;
  personSelectionDialog: ComponentProps<typeof BridgePersonSelectionDialog> | null;
  rawRootPromptDialog: ComponentProps<typeof BridgeRawRootPromptDialog> | null;
  nasLinkDialog: ComponentProps<typeof BridgeNasLinkDialog> | null;
  nasPicker: {
    initialPath?: string;
    purpose?: "nas-link";
    onCancel: () => void;
    onSelectRemote: (selection: RemoteNasSelection) => void;
  } | null;
}) {
  const reviewArea = useRef<HTMLDivElement>(null);

  return <>
    <div ref={reviewArea} className={styles.reviewSurface}>
      {sceneReview ? <BridgeFloatingWindow
        windowId="scene-review"
        variant="scene"
        title="AI Scene 분류 검토"
        subtitle={sceneReview.subtitle}
        ariaLabel="AI Scene 분류 검토"
        containerRef={reviewArea}
        rect={sceneReview.rect}
        onRectChange={sceneReview.onRectChange}
        onClose={sceneReview.onClose}
      >
        <OliviaBridgeSceneReviewContent {...sceneReview.content} onReturn={sceneReview.onClose} />
      </BridgeFloatingWindow> : null}
      {selectionReview ? <BridgeSelectionReview {...selectionReview} /> : null}
    </div>
    {fullscreenPreview ? <BridgeFullscreenPreview {...fullscreenPreview} /> : null}
    {folderSourceDialog ? <BridgeFolderSourceDialog {...folderSourceDialog} /> : null}
    {gallerySelectionDialog ? <BridgeGallerySelectionDialog {...gallerySelectionDialog} /> : null}
    {personSelectionDialog ? <BridgePersonSelectionDialog {...personSelectionDialog} /> : null}
    {rawRootPromptDialog ? <BridgeRawRootPromptDialog {...rawRootPromptDialog} /> : null}
    {nasLinkDialog ? <BridgeNasLinkDialog {...nasLinkDialog} /> : null}
    {nasPicker ? <PhotoSourcePicker sourceScope="person-select" {...nasPicker} /> : null}
  </>;
}
