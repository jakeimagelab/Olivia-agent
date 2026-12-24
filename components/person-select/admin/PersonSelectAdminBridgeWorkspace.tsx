"use client";

import { PersonInvitationDialog } from "./PersonInvitationDialog";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Clock3,
  Clipboard,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Link2,
  ListOrdered,
  Mail,
  Minus,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  Star,
  Trash2,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { OriginalFolders } from "../OriginalFolders";
import { OriginalFolderTree } from "./OriginalFolderTree";
import { buildPersonSelectFolderManifest } from "@/lib/person-select/imagePaging";
import { galleryFolderPath } from "@/lib/select-gallery/customerBridgeFolders";
import { listIndividualRawChoices } from "@/lib/person-select/rawMatchAdmin";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import {
  PERSON_SELECT_ADMIN_STATUS_LABELS,
  compactPersonSelectFilename,
  pairSelectedImagesWithDeliveries,
  resolvePersonSelectAdminStatus,
  togglePersonSelectRetouchKey,
  type PersonSelectAdminStatus,
} from "@/lib/person-select/adminWorkspace";
import type {
  PersonSelectAdminData,
  PersonSelectAdminImage,
  PersonSelectSharedSelectionItem,
} from "@/lib/person-select/adminData";
import type { PersonSelectAdminChoice, PersonSelectAdminDeliveryItem, PersonSelectAdminPerson } from "@/lib/person-select/adminPerson";
import { formatRelativeTime, formatWon } from "@/lib/person-select/format";
import { formatSeoulDeadlineCompact } from "@/lib/person-select/date";
import {
  compareGalleryFolderSortKeys, galleryPhotoDisplayKind, galleryPhotoFolderSortKey, GALLERY_STAFF_PHOTO_ZONE,
  PERSON_SELECT_GALLERY_DISPLAY_LABELS, PERSON_SELECT_GALLERY_PERSONAL_KINDS, PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS,
} from "@/lib/person-select/gallery";
import { GALLERY_SETUP_STEP_COUNT, type PersonSelectGallerySetup } from "@/lib/person-select/gallerySetup";
import {
  BRIDGE_COLOR_LABELS,
  EMPTY_BRIDGE_LABEL_FILTERS,
  bridgeLabelFilterName,
  matchesBridgeFilenameSearch,
  matchesBridgeLabelFilters,
  updateBridgeLabelFilters,
  type BridgeLabelFilterCommand,
  type BridgeLabelFilters,
  type BridgeColorLabels,
} from "@/lib/photo-bridge/labels";
import { useBridgeSearchFilterShortcuts } from "@/lib/photo-bridge/useBridgeSearchFilterShortcuts";
import { mergeSelectionMediaUrlRecords, type SelectionMediaUrls, type SelectionMediaVariant } from "@/lib/select-gallery/mediaLoading";
import type { GallerySettingsDrawer } from "./PersonSelectGallerySettings";
import { BridgeFullscreenFrame } from "@/components/olivia-bridge/OliviaBridgeMedia";
import { OliviaBridgePhotoMenu } from "@/components/olivia-bridge/OliviaBridgePhotoMenu";
import { useOliviaBridgeMarqueeSelection } from "@/components/olivia-bridge/useOliviaBridgeMarqueeSelection";
import { isMacControlClick } from "@/components/olivia-bridge/useOliviaBridgePhotoNavigation";
import {
  adminMarkOf, adminMarkOwnerId, EMPTY_ADMIN_MARK, isPendingAdminChoice, nextAdminMarks,
  type AdminMarkCommand, type AdminMarkEdit,
} from "@/lib/person-select/adminMarks";
import { updateBridgeSelection } from "@/lib/photo-bridge/bridgeFiles";
import type { BridgeVirtualLayout } from "@/lib/photo-bridge/gridWindow";
import { bridgeKeyboardRangeSelection } from "@/lib/photo-bridge/reviewMode";
import { usePersonSelectAdminPhotoNavigation } from "./hooks/usePersonSelectAdminPhotoNavigation";
import bridgeStyles from "@/components/olivia-bridge/OliviaBridgeWorkspace.module.css";
import adminStyles from "@/components/person-select/PersonSelectAdmin.module.css";
import styles from "./PersonSelectAdminBridgeWorkspace.module.css";

type TreeFilter = "all" | "retouch" | "revision" | "unsubmitted";
type NodeKind = "all-selected" | "originals" | "all" | "selected" | "deliveries" | "group" | "review-group";
type SelectedNode = { ownerId: string; kind: NodeKind; groupLabel?: string; folderPath?: string };

type WorkspacePhoto = PersonSelectAdminImage & {
  thumbnail_url?: string;
  preview_url?: string;
  galleryOrderKey?: string;
  choice?: PersonSelectAdminChoice | PersonSelectSharedSelectionItem | null;
  selectedOrder?: number | null;
};

function adminGalleryDisplayKind(photo: PersonSelectAdminDeliveryItem, eventSlug: string) {
  return photo.delivery_kind ? galleryPhotoDisplayKind(photo.delivery_kind, photo.source_path, photo.display_name, eventSlug) : undefined;
}

const STATUS_COLORS: Record<PersonSelectAdminStatus, string> = {
  selecting: "#8E9A98",
  submitted: "#4B82C3",
  retouch_pending: "#D97A2B",
  approval_pending: "#D2A72C",
  revision_requested: "#D54D43",
  approved: "#4C9A5C",
};

const MEDIA_BATCH_SIZE = 72;
const MIN_THUMBNAIL_SIZE = 104;
const MAX_THUMBNAIL_SIZE = 224;
const THUMBNAIL_STEP = 12;

export function PersonSelectAdminBridgeWorkspace({
  eventId,
  data,
  selectedPersonId,
  selectedReviewerId,
  rawBusy,
  rawDisabled,
  rawDisabledReason,
  rawStatus,
  onMarksChange,
  uploadPanel,
  renderSettingsPanel,
  gallerySetup,
  loadImages,
  loadImageUrls,
  onPersonSelect,
  onReviewerSelect,
  onRawOpen,
  covered = false,
  onReload,
  onMessage,
  onOpenPinList,
  onOpenSync,
  onCopyNotice,
  onDeliveryAction,
  onDeliveryDrop,
  onOffersOpenChange,
  onBack,
  initialModal,
}: {
  eventId: string;
  data: PersonSelectAdminData;
  selectedPersonId: string | null;
  selectedReviewerId: string | null;
  rawBusy: boolean;
  rawDisabled: boolean;
  rawDisabledReason: string;
  rawStatus: ReactNode;
  uploadPanel: ReactNode;
  renderSettingsPanel: (drawer?: GallerySettingsDrawer) => ReactNode;
  gallerySetup: PersonSelectGallerySetup | null;
  loadImages: (scope: { kind: "all" | "person" | "group"; ownerId?: string; groupLabel?: string }) => Promise<PersonSelectAdminImage[]>;
  loadImageUrls: (imageIds: string[], options?: { variant: SelectionMediaVariant }) => Promise<Record<string, SelectionMediaUrls>>;
  onPersonSelect: (personId: string) => void;
  onReviewerSelect: (reviewerId: string) => void;
  /** 관리자가 고친 선택·별점·컬러. 고객 선택본에 바로 저장된다. */
  onMarksChange: (edits: readonly AdminMarkEdit[]) => void;
  /** pickedPaths가 있으면 화면에서 고른 사진만 매칭한다. */
  onRawOpen: (mode: "copy" | "mark", pickedPaths?: string[]) => void;
  /** RAW 매칭 화면이 위를 덮고 있으면 뒤쪽은 조작하지 못하게 한다. */
  covered?: boolean;
  onReload: () => Promise<void>;
  onMessage: (message: string) => void;
  onOpenPinList: () => void;
  onOpenSync: () => void;
  onCopyNotice: () => void;
  onDeliveryAction: (action: "reopen" | "extend", personId?: string) => void | Promise<void>;
  onDeliveryDrop: (fileNames: string[], linkedImageId?: string) => void | Promise<void>;
  onOffersOpenChange: (open: boolean) => void | Promise<void>;
  onBack: () => void;
  initialModal?: "upload" | "settings" | null;
}) {
  const isGallery = data.event.delivery_mode === "gallery";
  const isShared = !isGallery && data.event.access_mode === "project_shared";
  const reviewGroupPhotos = !isGallery && !isShared ? data.groupPhotos : undefined;
  const reviewers = useMemo(() => data.shared?.reviewers ?? [], [data.shared?.reviewers]);
  const selectedReviewer = reviewers.find((reviewer) => reviewer.id === selectedReviewerId) ?? reviewers[0] ?? null;
  const [treeFilter, setTreeFilter] = useState<TreeFilter>("all");
  const [treeQuery, setTreeQuery] = useState("");
  const defaultOwnerId = isShared ? selectedReviewer?.id ?? "shared" : selectedPersonId ?? data.people[0]?.id ?? "";
  const [expandedOwnerId, setExpandedOwnerId] = useState<string | null>(() => defaultOwnerId || null);
  const [node, setNode] = useState<SelectedNode>(() => ({ ownerId: defaultOwnerId, kind: isGallery ? "all" : "originals", folderPath: "" }));
  const hasReviewGroup = reviewGroupPhotos !== undefined;
  const showReviewGroup = hasReviewGroup && node.kind === "review-group";
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [previewPhotoId, setPreviewPhotoId] = useState<string | null>(null);
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pickAnchorId, setPickAnchorId] = useState<string | null>(null);
  const [photoMenu, setPhotoMenu] = useState<{ anchor: HTMLElement; x: number; y: number; photoId: string; photoIds: string[] } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [labelFilters, setLabelFilters] = useState<BridgeLabelFilters>(() => ({ ...EMPTY_BRIDGE_LABEL_FILTERS }));
  const [scopedImages, setScopedImages] = useState<PersonSelectAdminImage[]>([]);
  const [imagesLoading, setImagesLoading] = useState(false);
  const [imagesError, setImagesError] = useState("");
  const [imageUrls, setImageUrls] = useState<Record<string, SelectionMediaUrls>>({});
  const [visibleLimit, setVisibleLimit] = useState(96);
  const [thumbnailSize, setThumbnailSize] = useState(140);
  const [sortMode, setSortMode] = useState<"filename" | "capture">("capture");
  const [inspectorTab, setInspectorTab] = useState<"customer" | "preview">("customer");
  const [invitePersonId, setInvitePersonId] = useState<string | null>(null);
  const [modal, setModal] = useState<"upload" | "settings" | "gallery-settings" | null>(initialModal ?? null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (initialModal) setModal(initialModal);
  }, [initialModal]);

  useEffect(() => {
    const nextOwner = isShared ? selectedReviewer?.id ?? "shared" : selectedPersonId ?? data.people[0]?.id ?? "";
    if (!nextOwner) return;
    setNode((current) => (
      current.kind === "originals" || (current.kind === "all-selected" && !isShared && !isGallery) || current.ownerId === nextOwner ||
      (current.kind === "group" && (isGallery || data.groups.some((group) => group.label === current.groupLabel))) ||
      (hasReviewGroup && current.kind === "review-group")
    ) ? current : { ownerId: nextOwner, kind: "all", folderPath: "" });
    setExpandedOwnerId(nextOwner);
  }, [data.groups, data.people, hasReviewGroup, isGallery, isShared, selectedPersonId, selectedReviewer?.id]);

  const statusForPerson = useCallback((person: PersonSelectAdminPerson) => resolvePersonSelectAdminStatus({
    submittedAt: person.submitted_at,
    rawMatched: Boolean(data.event.raw_matched_at),
    deliveryState: person.delivery_state,
    deliveries: person.deliveries,
  }), [data.event.raw_matched_at]);

  const filteredPeople = useMemo(() => data.people.filter((person) => {
    const status = statusForPerson(person);
    if (treeQuery && !person.display_name.normalize("NFC").toLocaleLowerCase("ko-KR").includes(treeQuery.normalize("NFC").toLocaleLowerCase("ko-KR"))) return false;
    if (isGallery) return true;
    if (treeFilter === "retouch") return status === "retouch_pending";
    if (treeFilter === "revision") return status === "revision_requested";
    if (treeFilter === "unsubmitted") return !person.submitted_at;
    return true;
  }), [data.people, isGallery, statusForPerson, treeFilter, treeQuery]);

  const isIndividual = !isGallery && !isShared;
  const showAllSelections = isIndividual && node.kind === "all-selected";
  const projectSelections = useMemo(() => {
    const items = isIndividual ? listIndividualRawChoices(data.people) : [];
    const owners = new Map<string, PersonSelectAdminPerson>();
    const order = new Map<string, number>();
    const ownerCounts = new Map<string, number>();
    for (const { person, choice } of items) {
      const index = (ownerCounts.get(person.id) ?? 0) + 1;
      ownerCounts.set(person.id, index);
      owners.set(choice.image_id, person);
      order.set(choice.image_id, index);
    }
    return { choices: items.map(({ choice }) => choice), owners, order, ownerCounts };
  }, [data.people, isIndividual]);
  // 원본·그룹 화면에도 모든 고객의 선택 표시가 보여야 바로 고칠 수 있다.
  const acrossOwners = isIndividual && (showAllSelections || node.kind === "originals" || node.kind === "group");
  const imageById = useMemo(() => new Map(scopedImages.map((image) => [image.id, image])), [scopedImages]);
  const focusedOwner = acrossOwners && selectedPhotoId ? projectSelections.owners.get(selectedPhotoId)
    ?? data.people.find((person) => person.id === imageById.get(selectedPhotoId)?.owner_person_id) : undefined;
  const activePerson = showAllSelections
    ? focusedOwner ?? null
    : focusedOwner ? focusedOwner : !isShared && !showReviewGroup && !(isGallery && node.kind === "group")
    ? data.people.find((person) => person.id === node.ownerId) ?? data.people[0] ?? null : null;
  const sharedItems = useMemo(() => selectedReviewer?.selection?.items ?? selectedReviewer?.draft?.items ?? [], [selectedReviewer]);
  const originalCount = data.originalImageCount ?? data.shared?.image_count;
  useEffect(() => {
    if (isGallery) return;
    let active = true;
    setScopedImages([]);
    setImagesLoading(true);
    setImagesError("");
    void loadImages({ kind: "all" })
      .then((images) => { if (active) setScopedImages(images); })
      .catch((error) => { if (active) { setScopedImages([]); setImagesError(error instanceof Error ? error.message : "사진 목록을 불러오지 못했습니다."); } })
      .finally(() => { if (active) setImagesLoading(false); });
    return () => { active = false; };
  }, [eventId, isGallery, loadImages, originalCount]);
  const allImages = scopedImages;

  const selectedChoices = useMemo(() => {
    if (acrossOwners) return projectSelections.choices;
    if (isShared) return sharedItems;
    return activePerson?.choices ?? [];
  }, [acrossOwners, activePerson?.choices, isShared, projectSelections.choices, sharedItems]);
  const selectedOrder = useMemo(() => acrossOwners ? projectSelections.order
    : new Map(selectedChoices.map((choice, index) => [choice.image_id, index + 1])),
  [acrossOwners, projectSelections.order, selectedChoices]);
  const choiceByImageId = useMemo(() => new Map(selectedChoices.map((choice) => [choice.image_id, choice])), [selectedChoices]);
  const ratings = useMemo<Record<string, number>>(() => Object.fromEntries(selectedChoices.flatMap((choice) => {
    const { rating } = adminMarkOf(choice);
    return rating ? [[choice.image_id, rating]] : [];
  })), [selectedChoices]);
  const colors = useMemo<BridgeColorLabels>(() => Object.fromEntries(selectedChoices.flatMap((choice) => {
    const color = "customer_color_label" in choice ? choice.customer_color_label : null;
    return color ? [[choice.image_id, color]] : [];
  })) as BridgeColorLabels, [selectedChoices]);

  const originalManifest = useMemo(() => {
    if (isGallery) return null;
    const manifest = buildPersonSelectFolderManifest(allImages, data.originalFolders);
    return manifest.folders.length || manifest.rootPhotoCount ? manifest : null;
  }, [allImages, data.originalFolders, isGallery]);
  const browsingOriginals = node.kind === "originals" || (isShared && node.kind === "all");
  const personOriginals = !isGallery && !isShared && node.kind === "all";
  const scopeImages = useMemo(() => {
    if (node.kind === "group") return allImages.filter((image) => image.owner_group === node.groupLabel);
    if (!browsingOriginals && !isShared) return allImages.filter((image) => image.owner_person_id === activePerson?.id);
    return allImages;
  }, [activePerson?.id, allImages, browsingOriginals, isShared, node.groupLabel, node.kind]);
  const folderManifest = useMemo(() => personOriginals ? buildPersonSelectFolderManifest(scopeImages)
    : browsingOriginals ? originalManifest : null, [browsingOriginals, originalManifest, personOriginals, scopeImages]);
  const folderPath = folderManifest && node.folderPath !== undefined
    ? folderManifest.folders.some((folder) => folder.path === node.folderPath) ? node.folderPath : "" : undefined;
  const selectFolder = (path: string | undefined, stayWithPerson = false) => {
    setNode(stayWithPerson ? { ...node, folderPath: path } : { kind: "originals", ownerId: defaultOwnerId, folderPath: path });
    setSelectedPhotoId(null);
    setSearchQuery("");
    setLabelFilters({ ...EMPTY_BRIDGE_LABEL_FILTERS });
  };
  const filteringOriginals = Boolean(searchQuery.trim() || labelFilters.rating || labelFilters.color);
  const childFolders = folderManifest?.folders.filter((folder) => folder.parentPath === folderPath) ?? [];
  const ownerImages = useMemo(() => {
    if (folderPath === undefined) return scopeImages;
    return scopeImages.filter((image) => {
      const path = galleryFolderPath(image.source_rel_path);
      return path === folderPath || (filteringOriginals && (!folderPath || path.startsWith(`${folderPath}/`)));
    });
  }, [filteringOriginals, folderPath, scopeImages]);

  const selectedPhotos = useMemo<WorkspacePhoto[]>(() => selectedChoices.flatMap((choice): WorkspacePhoto[] => {
    const imageId = choice.image_id;
    const base = imageById.get(imageId);
    const linked = "person_select_images" in choice ? choice.person_select_images : choice.image;
    if (base) return [{ ...base, thumbnail_url: linked?.thumb_url, choice, selectedOrder: selectedOrder.get(imageId) ?? null }];
    if (!linked) return [];
    const owner = showAllSelections ? projectSelections.owners.get(imageId) : activePerson;
    return [{
      id: imageId,
      owner_person_id: owner?.id ?? null,
      owner_group: owner?.group_label ?? null,
      category_key: "category_key" in choice ? choice.category_key : "photo",
      original_file_name: linked.original_file_name,
      source_rel_path: linked.source_rel_path,
      sort_order: selectedOrder.get(imageId) ?? 0,
      thumbnail_url: linked.thumb_url,
      choice,
      selectedOrder: selectedOrder.get(imageId) ?? null,
    }];
  }), [activePerson, imageById, projectSelections.owners, selectedChoices, selectedOrder, showAllSelections]);

  const galleryKind = PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS.find((kind) => kind === node.groupLabel);
  const gallerySharedByKind = useMemo(() => new Map(PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS.map((kind) =>
    [kind, (data.gallerySharedPhotos ?? []).filter((photo) => adminGalleryDisplayKind(photo, data.event.slug) === kind)])), [data.event.slug, data.gallerySharedPhotos]);
  const deliveries = useMemo(
    () => isGallery && node.kind === "group"
      ? galleryKind ? gallerySharedByKind.get(galleryKind) ?? [] : []
      : isShared ? data.shared?.deliveries ?? [] : activePerson?.deliveries ?? [],
    [activePerson?.deliveries, data.shared?.deliveries, galleryKind, gallerySharedByKind, isGallery, isShared, node.kind],
  );
  const deliveryPairs = useMemo(() => pairSelectedImagesWithDeliveries(selectedPhotos, deliveries), [deliveries, selectedPhotos]);
  const basePhotos = useMemo<WorkspacePhoto[]>(() => showReviewGroup ? (reviewGroupPhotos ?? []).map((photo, index) => ({
    id: photo.id,
    owner_person_id: null,
    owner_group: null,
    category_key: "group",
    original_file_name: photo.fileName,
    source_rel_path: "",
    sort_order: index,
    thumbnail_url: photo.thumbnailUrl || photo.previewUrl,
    preview_url: photo.previewUrl,
  })) : isGallery ? deliveries.map((photo, index) => ({
    id: photo.id,
    owner_person_id: photo.person_id,
    owner_group: photo.group_label,
    category_key: adminGalleryDisplayKind(photo, data.event.slug) ?? "",
    original_file_name: photo.display_name,
    source_rel_path: "",
    sort_order: index,
    galleryOrderKey: galleryPhotoFolderSortKey(photo.display_name, photo.source_path),
    thumbnail_url: photo.preview_url,
  })) : node.kind === "selected" || showAllSelections
    ? selectedPhotos
    : ownerImages.map((image) => ({ ...image, choice: choiceByImageId.get(image.id) ?? null, selectedOrder: selectedOrder.get(image.id) ?? null })),
  [choiceByImageId, data.event.slug, deliveries, isGallery, node.kind, ownerImages, reviewGroupPhotos, selectedOrder, selectedPhotos, showAllSelections, showReviewGroup]);
  const filteredPhotos = useMemo(() => basePhotos.filter((photo) => {
    if (!matchesBridgeFilenameSearch(photo.original_file_name, searchQuery)) return false;
    return isGallery || showReviewGroup || matchesBridgeLabelFilters(photo.id, labelFilters, ratings, colors);
  }).sort((left, right) => {
    const categoryOrder = isGallery && node.kind !== "group"
      ? Number(right.category_key === "portrait") - Number(left.category_key === "portrait") : 0;
    if (categoryOrder) return categoryOrder;
    if (sortMode === "filename") return left.original_file_name.localeCompare(right.original_file_name, "ko-KR", { numeric: true, sensitivity: "base" });
    const order = isGallery
      ? compareGalleryFolderSortKeys(left.galleryOrderKey ?? "", right.galleryOrderKey ?? "")
      : left.sort_order - right.sort_order;
    return order || left.id.localeCompare(right.id);
  }), [basePhotos, colors, isGallery, labelFilters, node.kind, ratings, searchQuery, showReviewGroup, sortMode]);
  const selectionSections = useMemo(() => {
    if (!showAllSelections) return [];
    const grouped = new Map<string, WorkspacePhoto[]>();
    for (const photo of filteredPhotos) {
      const owner = projectSelections.owners.get(photo.id);
      if (!owner) continue;
      const group = grouped.get(owner.id) ?? [];
      group.push(photo);
      grouped.set(owner.id, group);
    }
    let remaining = visibleLimit;
    return data.people.flatMap((person) => {
      const group = grouped.get(person.id);
      if (!group || remaining <= 0) return [];
      const photos = group.slice(0, remaining);
      remaining -= photos.length;
      return [{ person, photos, count: group.length }];
    });
  }, [data.people, filteredPhotos, projectSelections.owners, showAllSelections, visibleLimit]);
  const visiblePhotos = useMemo(() => showAllSelections
    ? selectionSections.flatMap(({ photos }) => photos)
    : filteredPhotos.slice(0, visibleLimit),
  [filteredPhotos, selectionSections, showAllSelections, visibleLimit]);
  const privateGallerySections = isGallery && node.kind !== "group" ? PERSON_SELECT_GALLERY_PERSONAL_KINDS.map((kind) => ({
    kind, photos: visiblePhotos.filter((photo) => photo.category_key === kind),
    count: filteredPhotos.filter((photo) => photo.category_key === kind).length,
  })).filter(({ photos }) => photos.length > 0) : [];

  useEffect(() => {
    setVisibleLimit(96);
    setSelectedPhotoId(null);
    setPickedIds(new Set());
    setPickAnchorId(null);
    setPhotoMenu(null);
  }, [node.kind, node.ownerId, node.groupLabel, folderPath, searchQuery, labelFilters.color, labelFilters.rating]);

  useEffect(() => {
    if (isGallery || showReviewGroup || node.kind === "deliveries") return;
    const missing = visiblePhotos.filter((photo) => !photo.thumbnail_url && imageUrls[photo.id]?.thumbnail_url === undefined)
      .slice(0, MEDIA_BATCH_SIZE).map((photo) => photo.id);
    if (!missing.length) return;
    let active = true;
    void loadImageUrls(missing, { variant: "thumbnail" })
      .then((urls) => { if (active) setImageUrls((current) => mergeSelectionMediaUrlRecords(current, urls)); })
      .catch((error) => { if (active) onMessage(error instanceof Error ? error.message : "사진 주소를 불러오지 못했습니다."); });
    return () => { active = false; };
  }, [imageUrls, isGallery, loadImageUrls, node.kind, onMessage, showReviewGroup, visiblePhotos]);

  useEffect(() => {
    if (isGallery || showReviewGroup || !selectedPhotoId || imageUrls[selectedPhotoId]?.image_url !== undefined) return;
    let active = true;
    void loadImageUrls([selectedPhotoId], { variant: "preview" })
      .then((urls) => { if (active) setImageUrls((current) => mergeSelectionMediaUrlRecords(current, urls)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [imageUrls, isGallery, loadImageUrls, selectedPhotoId, showReviewGroup]);

  const applyFilterCommand = useCallback((command: BridgeLabelFilterCommand) => {
    setLabelFilters((current) => updateBridgeLabelFilters(current, command));
  }, []);
  const handleSearchFilterShortcut = useBridgeSearchFilterShortcuts({
    searchInputRef,
    searchQuery,
    onSearchQueryChange: setSearchQuery,
    onFilterCommand: applyFilterCommand,
  });

  const ownerIds = useMemo(
    () => isShared ? reviewers.map((reviewer) => reviewer.id) : filteredPeople.map((person) => person.id),
    [filteredPeople, isShared, reviewers],
  );
  const selectOwner = useCallback((ownerId: string) => {
    setNode({ ownerId, kind: "all", folderPath: "" });
    setExpandedOwnerId(ownerId);
    setInspectorTab("customer");
    if (isShared) onReviewerSelect(ownerId);
    else onPersonSelect(ownerId);
  }, [isShared, onPersonSelect, onReviewerSelect]);
  const moveOwner = useCallback((delta: -1 | 1) => {
    const index = ownerIds.indexOf(node.ownerId);
    const next = ownerIds[index + delta];
    if (index >= 0 && next) selectOwner(next);
  }, [node.ownerId, ownerIds, selectOwner]);

  // Bridge의 ⌘[ · ⌘] 처럼 방금 보던 폴더·고객으로 오간다.
  const nodeHistoryRef = useRef({ entries: [node], index: 0 });
  useEffect(() => {
    const history = nodeHistoryRef.current;
    if (history.entries[history.index] === node) return;
    const entries = [...history.entries.slice(0, history.index + 1), node];
    nodeHistoryRef.current = { entries, index: entries.length - 1 };
  }, [node]);
  const moveHistory = useCallback((step: -1 | 1) => {
    const { entries, index } = nodeHistoryRef.current;
    const entry = entries[index + step];
    if (!entry) return;
    nodeHistoryRef.current = { entries, index: index + step };
    setNode(entry);
    if (entry.kind !== "all" && entry.kind !== "selected" && entry.kind !== "deliveries") return;
    setExpandedOwnerId(entry.ownerId);
    if (isShared) onReviewerSelect(entry.ownerId);
    else onPersonSelect(entry.ownerId);
  }, [isShared, onPersonSelect, onReviewerSelect]);

  const showDeliverySlots = !isGallery && node.kind === "deliveries";
  const navigablePhotoIds = useMemo(() => {
    if (showDeliverySlots) return deliveryPairs.slots.map(({ image }) => image.id);
    if (!showAllSelections) return filteredPhotos.map((photo) => photo.id);
    const byOwner = new Map<string, string[]>(data.people.map((person) => [person.id, []]));
    for (const photo of filteredPhotos) byOwner.get(projectSelections.owners.get(photo.id)?.id ?? "")?.push(photo.id);
    return [...byOwner.values()].flat();
  }, [data.people, deliveryPairs.slots, filteredPhotos, projectSelections.owners, showAllSelections, showDeliverySlots]);
  const canEditMarks = !isGallery && !showReviewGroup && !showDeliverySlots;
  // 목록에서 사라진 사진은 고른 사진으로 세지 않는다.
  const pickedPhotoIds = useMemo(() => canEditMarks ? navigablePhotoIds.filter((id) => pickedIds.has(id)) : [], [canEditMarks, navigablePhotoIds, pickedIds]);
  const focusPhoto = useCallback((photoId: string) => {
    setSelectedPhotoId(photoId);
    if (!showReviewGroup) setInspectorTab("preview");
  }, [showReviewGroup]);
  const selectPhoto = useCallback((photoId: string, extend = false) => {
    const anchorId = extend ? [pickAnchorId, selectedPhotoId].find((id) => id && navigablePhotoIds.includes(id)) ?? photoId : photoId;
    setPickedIds(extend ? bridgeKeyboardRangeSelection({ orderedIds: navigablePhotoIds, anchorId, targetId: photoId }) : new Set([photoId]));
    setPickAnchorId(anchorId);
    focusPhoto(photoId);
  }, [focusPhoto, navigablePhotoIds, pickAnchorId, selectedPhotoId]);
  const clickPhoto = useCallback((photoId: string, event: ReactMouseEvent) => {
    setPickedIds(updateBridgeSelection({
      current: new Set(pickedPhotoIds), orderedIds: navigablePhotoIds, clickedId: photoId, anchorId: pickAnchorId,
      additive: canEditMarks && (event.metaKey || event.ctrlKey), range: canEditMarks && event.shiftKey,
    }));
    setPickAnchorId(photoId);
    focusPhoto(photoId);
  }, [canEditMarks, focusPhoto, navigablePhotoIds, pickAnchorId, pickedPhotoIds]);
  const selectAllPhotos = useCallback(() => {
    if (!navigablePhotoIds.length) return;
    const focused = selectedPhotoId && navigablePhotoIds.includes(selectedPhotoId) ? selectedPhotoId : navigablePhotoIds[0];
    setPickedIds(new Set(navigablePhotoIds));
    setPickAnchorId(focused);
    focusPhoto(focused);
  }, [focusPhoto, navigablePhotoIds, selectedPhotoId]);
  const clearPicked = () => {
    setPickedIds(new Set());
    setPickAnchorId(null);
    setSelectedPhotoId(null);
  };
  const virtualLayoutRef = useRef<BridgeVirtualLayout | null>(null);
  const marquee = useOliviaBridgeMarqueeSelection({
    selectedIds: useMemo(() => new Set(pickedPhotoIds), [pickedPhotoIds]),
    visibleJpgs: useMemo(() => navigablePhotoIds.map((id) => ({ id })), [navigablePhotoIds]),
    virtualLayoutRef,
    onCommit: (selection, focusedId) => {
      setPickedIds(selection);
      setPickAnchorId(focusedId);
      if (focusedId) focusPhoto(focusedId);
      else setSelectedPhotoId(null);
      rootRef.current?.focus({ preventScroll: true });
    },
  });

  const markPhotos = (command: AdminMarkCommand, photoIds: readonly string[] | null) => {
    const ids = photoIds ?? (pickedPhotoIds.length ? pickedPhotoIds : selectedPhotoId ? [selectedPhotoId] : []);
    const wanted = new Set(ids);
    let unowned = 0;
    const targets = basePhotos.filter((photo) => wanted.has(photo.id)).flatMap((image) => {
      const ownerId = isShared ? selectedReviewer?.id
        : showAllSelections ? projectSelections.owners.get(image.id)?.id
        : acrossOwners ? adminMarkOwnerId(image, data.people) : activePerson?.id;
      if (!ownerId) { unowned += 1; return []; }
      const choice = isShared ? choiceByImageId.get(image.id)
        : data.people.find((person) => person.id === ownerId)?.choices.find((item) => item.image_id === image.id);
      return [{ image, ownerId, mark: choice ? adminMarkOf(choice) : EMPTY_ADMIN_MARK }];
    });
    onMessage("");
    const next = nextAdminMarks(targets.map(({ mark }) => mark), command);
    onMarksChange(targets.flatMap(({ image, ownerId, mark }, index) => (
      next[index].rating === mark.rating && next[index].colorLabel === mark.colorLabel
        ? [] : [{ ownerId, imageId: image.id, image, ...next[index] }]
    )));
    if (unowned) {
      onMessage(isShared ? "검토자가 없어 선택을 저장할 수 없습니다. 설정에서 검토자를 추가해 주세요."
        : `${unowned}장은 어느 고객의 선택인지 정할 수 없습니다. 왼쪽에서 고객을 고른 뒤 바꿔 주세요.`);
    }
  };
  const { rootRef, handleKeyboard, openPreview, closePreview, movePreview, previewIndex } = usePersonSelectAdminPhotoNavigation({
    photoIds: navigablePhotoIds,
    loadedCount: showDeliverySlots ? navigablePhotoIds.length : visibleLimit,
    onLoadMore: useCallback((minimum: number) => setVisibleLimit((count) => Math.max(count + 96, minimum)), []),
    selectedPhotoId,
    onSelect: selectPhoto,
    onSelectAll: canEditMarks ? selectAllPhotos : undefined,
    onMark: canEditMarks ? markPhotos : undefined,
    previewPhotoId,
    onPreviewChange: setPreviewPhotoId,
    blocked: Boolean(covered || modal || invitePersonId || photoMenu),
    scope: `${node.kind}:${node.ownerId}:${node.groupLabel ?? ""}:${folderPath ?? "/"}:${imagesLoading}:${searchQuery}:${labelFilters.rating ?? ""}:${labelFilters.color ?? ""}`,
    handleSearchFilterShortcut,
    onResizeThumbnails: useCallback((direction: -1 | 1) => setThumbnailSize((current) => (
      Math.min(MAX_THUMBNAIL_SIZE, Math.max(MIN_THUMBNAIL_SIZE, current + direction * THUMBNAIL_STEP))
    )), []),
    onMoveOwner: moveOwner,
    onOpenParentFolder: () => {
      if (folderPath) selectFolder(folderPath.split("/").slice(0, -1).join("/"), personOriginals);
      else if (folderManifest && folderPath === undefined) selectFolder("", personOriginals);
    },
    onOpenFolder: (path) => selectFolder(path, personOriginals),
    onMoveHistory: moveHistory,
  });

  function selectNode(ownerId: string, kind: NodeKind, groupLabel?: string) {
    setNode({ ownerId, kind, groupLabel, folderPath: "" });
    if (kind !== "group") setExpandedOwnerId(ownerId);
    if (kind !== "group") {
      if (isShared) onReviewerSelect(ownerId);
      else onPersonSelect(ownerId);
    }
  }

  function openReviewGroup() {
    setNode({ kind: "review-group", ownerId: "" });
    setInspectorTab("customer");
  }

  function openAllSelections() {
    setNode({ kind: "all-selected", ownerId: "" });
    setSelectedPhotoId(null);
    setInspectorTab("customer");
    setSearchQuery("");
    setLabelFilters({ ...EMPTY_BRIDGE_LABEL_FILTERS });
  }

  function toggleExpanded(ownerId: string) {
    setExpandedOwnerId((current) => current === ownerId ? null : ownerId);
  }

  const selectedPhoto = [...basePhotos, ...selectedPhotos].find((photo) => photo.id === selectedPhotoId) ?? null;
  const selectedChoice = selectedChoices.find((choice) => choice.image_id === selectedPhotoId) ?? null;
  const selectedDelivery = deliveries.find((delivery) => (isGallery ? delivery.id : delivery.linked_image_id) === selectedPhotoId) ?? null;
  const selectedGalleryKind = selectedDelivery ? adminGalleryDisplayKind(selectedDelivery, data.event.slug) : undefined;
  const previewPhoto = [...basePhotos, ...selectedPhotos].find((photo) => photo.id === previewPhotoId) ?? null;
  const previewDelivery = showDeliverySlots && previewPhoto
    ? deliveryPairs.slots.find(({ image }) => image.id === previewPhoto.id)?.delivery ?? null : null;
  const previewPhotoUrl = previewPhoto && (previewDelivery?.preview_url || previewPhoto.preview_url || imageUrls[previewPhoto.id]?.image_url || imageUrls[previewPhoto.id]?.thumbnail_url || previewPhoto.thumbnail_url);

  async function deleteDelivery(delivery: PersonSelectAdminDeliveryItem) {
    const label = isGallery ? "사진" : "보정본";
    if (!window.confirm(`${delivery.display_name} ${label}을 삭제할까요?\n모든 버전과 업로드 파일이 삭제됩니다.`)) return;
    const response = await fetch(`/api/person-select/${eventId}/deliveries/${delivery.id}`, { method: "DELETE" });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(body.error || "보정본을 삭제하지 못했습니다.");
    await onReload();
    onMessage(`${delivery.display_name} ${label}을 삭제했습니다.`);
  }

  function droppedFileNames(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    return [...event.dataTransfer.files].map((file) => file.name).filter(Boolean);
  }

  const statusCounts = data.people.reduce<Record<PersonSelectAdminStatus, number>>((counts, person) => {
    const status = statusForPerson(person);
    counts[status] += 1;
    return counts;
  }, { selecting: 0, submitted: 0, retouch_pending: 0, approval_pending: 0, revision_requested: 0, approved: 0 });
  const treeFilterCounts: Record<TreeFilter, number> = {
    all: data.people.length,
    retouch: statusCounts.retouch_pending,
    revision: statusCounts.revision_requested,
    unsubmitted: data.people.filter((person) => !person.submitted_at).length,
  };
  const browserTitle = showAllSelections ? "전체 선택본" : browsingOriginals ? (folderPath === "" ? "원본 폴더" : folderPath ?? "전체 사진") : showReviewGroup ? "단체사진" : isGallery ? (galleryKind ? PERSON_SELECT_GALLERY_DISPLAY_LABELS[galleryKind] : activePerson?.display_name ?? "행사 사진")
    : node.kind === "selected" ? "선택본" : node.kind === "deliveries" ? "보정본" : node.kind === "group" ? node.groupLabel : activePerson?.display_name ?? selectedReviewer?.display_name ?? "사진";
  const totalOwners = data.people.length || reviewers.length;
  const submittedOwnerCount = isShared
    ? reviewers.filter((reviewer) => Boolean(reviewer.selection?.submitted_at)).length
    : data.people.filter((person) => Boolean(person.submitted_at)).length;
  const needsFirstUpload = !isGallery && browsingOriginals && !originalManifest && !originalCount;
  const hasPhotoFilters = Boolean(searchQuery.trim() || (!showReviewGroup && (labelFilters.rating || labelFilters.color)));
  const showUploadModal = modal === "upload" && !isGallery;
  const gallerySettingsOpen = isGallery && (modal === "gallery-settings" || modal === "upload");
  const modalTitle = isGallery ? "행사 갤러리 설정" : showUploadModal ? "사진 올리기" : "프로젝트 설정";
  const closeGallerySettings = () => {
    setModal(null);
    settingsButtonRef.current?.focus();
  };
  const folderTree = originalManifest ? <OriginalFolderTree manifest={originalManifest} current={browsingOriginals ? folderPath : null} onSelect={selectFolder} /> : null;
  const filenameSearch = <label className={`${bridgeStyles.filenameSearch} ${styles.searchWrap}`}>
    <Search size={14} />
    <input ref={searchInputRef} type="search" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="파일명 검색" aria-label="파일명 검색" />
    {searchQuery ? <button type="button" aria-label="검색 지우기" onClick={() => setSearchQuery("")}><X size={13} /></button> : <kbd>⌘F</kbd>}
  </label>;
  const pickedSet = new Set(pickedPhotoIds);
  const pathsOf = (photoIds: readonly string[]) => {
    const wanted = new Set(photoIds);
    return basePhotos.filter((photo) => wanted.has(photo.id)).map((photo) => photo.source_rel_path || photo.original_file_name);
  };
  const menuPhoto = photoMenu ? basePhotos.find((photo) => photo.id === photoMenu.photoId) : undefined;
  const menuRating = photoMenu?.photoIds.every((id) => (ratings[id] ?? 0) === (ratings[photoMenu.photoId] ?? 0)) ? ratings[photoMenu.photoId] ?? 0 : null;
  const closePhotoMenu = (restoreFocus = false) => {
    if (restoreFocus) (photoMenu?.anchor.isConnected ? photoMenu.anchor : rootRef.current)?.focus({ preventScroll: true });
    setPhotoMenu(null);
  };
  const openPhotoMenu = (event: ReactMouseEvent<HTMLElement>, photoId: string) => {
    if (!canEditMarks) return;
    event.preventDefault();
    if (isMacControlClick(event)) {
      clickPhoto(photoId, event);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    focusPhoto(photoId);
    setPhotoMenu({
      anchor: event.currentTarget, x: event.clientX || rect.left, y: event.clientY || rect.bottom,
      photoId, photoIds: pickedSet.has(photoId) ? pickedPhotoIds : [photoId],
    });
  };
  const photoGrid = (photos: readonly WorkspacePhoto[]) => <div className={`${bridgeStyles.thumbnailGrid} ${styles.photoGrid}`} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${thumbnailSize}px, ${thumbnailSize}px))` }}>
    {photos.map((photo) => {
      const thumb = imageUrls[photo.id]?.thumbnail_url || photo.thumbnail_url || imageUrls[photo.id]?.image_url;
      return <button key={photo.id} type="button" data-bridge-photo-id={photo.id} aria-keyshortcuts="Space"
        title={photo.source_rel_path || photo.original_file_name} className={`${bridgeStyles.thumbnailCard} ${styles.photoCard} ${pickedSet.has(photo.id) ? `${bridgeStyles.selected} ${bridgeStyles.manualSelected}` : ""} ${selectedPhotoId === photo.id ? bridgeStyles.focused : ""}`}
        onClick={(event) => {
          if (canEditMarks && isMacControlClick(event)) return;
          event.currentTarget.focus({ preventScroll: true });
          clickPhoto(photo.id, event);
        }} onContextMenu={(event) => openPhotoMenu(event, photo.id)} onDoubleClick={() => openPreview(photo.id)}>
        <span className={`${bridgeStyles.thumbnailMedia} ${styles.photoFrame}`}>{thumb ? <img src={thumb} alt={photo.original_file_name} loading="lazy" draggable={false} /> : <span className={styles.photoPlaceholder}><ImageIcon /></span>}{photo.selectedOrder ? <b className={styles.selectionOrder}>{photo.selectedOrder}</b> : null}{ratings[photo.id] ? <span className={bridgeStyles.rating}>★{ratings[photo.id]}</span> : null}{colors[photo.id] ? <span className={bridgeStyles.colorLabelMark} style={{ background: BRIDGE_COLOR_LABELS[colors[photo.id] as 6 | 7 | 8 | 9].color }} /> : null}</span>
        <span className={bridgeStyles.photoName}>{compactPersonSelectFilename(photo.original_file_name)}</span>
      </button>;
    })}
  </div>;

  return <section ref={rootRef} className={`${bridgeStyles.bridge} ${styles.workspace}`} data-desktop-ui="true" data-gallery={isGallery} inert={covered} tabIndex={-1} onKeyDown={handleKeyboard}>
    {gallerySetup ? <header className={`${bridgeStyles.bridgeBar} ${styles.galleryTopBar}`}>
      <button type="button" className={styles.backButton} aria-label="사진공유로 돌아가기" onClick={onBack}><ArrowLeft size={19} /></button>
      <div className={styles.galleryTitle}>
        <span>사진공유 <ChevronRight size={12} aria-hidden="true" /> 행사 갤러리</span>
        <h1>{data.event.title}</h1>
      </div>
      <ul className={styles.galleryStatus} aria-label="행사 상태">
        <li>참석자 <strong>{gallerySetup.attendeeCount.toLocaleString()}</strong></li>
        <li>사진 <strong>{gallerySetup.photoCount.toLocaleString()}</strong></li>
        <li data-published={Boolean(data.event.delivery_published_at)}>{data.event.delivery_published_at ? "공개 중" : "공개 전"}</li>
      </ul>
      <div className={styles.galleryTopActions}>
        <a href={`/e/${encodeURIComponent(data.event.slug)}?preview=1`} target="_blank" rel="noopener noreferrer" className={styles.gallerySettingsButton}>미리보기</a>
        <button type="button" ref={settingsButtonRef} className={styles.gallerySettingsButton} aria-expanded={gallerySettingsOpen}
          aria-controls={gallerySettingsOpen ? "person-select-gallery-settings" : undefined}
          onClick={() => gallerySettingsOpen ? closeGallerySettings() : setModal("gallery-settings")}><Settings size={15} />설정</button>
      </div>
    </header> : <header className={`${bridgeStyles.bridgeBar} ${styles.topBar}`}>
      <button className={styles.backButton} aria-label={`${PHOTO_PROJECTS_LABEL}로 돌아가기`} onClick={onBack}><ArrowLeft size={17} /></button>
      <div className={styles.projectSummary}><strong>{data.event.title}</strong><span>{`${data.event.categories.map((category) => category.label).join(" · ") || "고객 사진"} · ${totalOwners}명 · 마감 ${formatSeoulDeadlineCompact(data.event.deadline_at)}`}</span></div>
      <div className={styles.topControls}>
        {filenameSearch}
        {originalManifest ? <select className={styles.compactFolderSelect} aria-label="원본 폴더 선택"
          value={showAllSelections ? "//selected" : browsingOriginals ? folderPath ?? "/" : "//"}
          onChange={(event) => event.target.value === "//selected" ? openAllSelections() : selectFolder(event.target.value === "/" ? undefined : event.target.value)}>
          {!browsingOriginals && !showAllSelections ? <option value="//" disabled>{browserTitle}</option> : null}
          {isIndividual ? <option value="//selected">전체 선택본 · {projectSelections.choices.length}장</option> : null}
          <option value="">원본 폴더 · {originalManifest.totalCount}장</option>
          <option value="/">전체 사진 · {originalManifest.totalCount}장</option>
          {originalManifest.folders.map((folder) => <option key={folder.path} value={folder.path}>{folder.path} · {folder.totalCount}장</option>)}
        </select> : null}
        {reviewGroupPhotos ? <button type="button" className={styles.compactGroupToggle} onClick={showReviewGroup ? () => setNode({ kind: "originals", ownerId: defaultOwnerId, folderPath: "" }) : openReviewGroup}>
          {showReviewGroup ? "고객 사진" : `단체사진 ${reviewGroupPhotos.length.toLocaleString()}장`}
        </button> : null}
        {!showReviewGroup ? <><select aria-label="별점 필터" value={labelFilters.rating ?? ""} onChange={(event) => applyFilterCommand(event.target.value ? { kind: "rating", rating: Number(event.target.value) as 1 | 2 | 3 | 4 | 5 } : { kind: "all" })}><option value="">별점</option>{[1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>★{rating} 이상</option>)}</select>
        <select aria-label="컬러 필터" value={labelFilters.color ?? ""} onChange={(event) => applyFilterCommand(event.target.value ? { kind: "color", label: Number(event.target.value) as 6 | 7 | 8 | 9 } : { kind: "all" })}><option value="">컬러</option>{([6, 7, 8, 9] as const).map((label) => <option key={label} value={label}>{label} · {BRIDGE_COLOR_LABELS[label].name}</option>)}</select>
        {labelFilters.rating ? <button className={styles.filterChip} onClick={() => applyFilterCommand({ kind: "rating", rating: labelFilters.rating! })}>{bridgeLabelFilterName({ kind: "rating", rating: labelFilters.rating })}<X size={12} /></button> : null}
        {labelFilters.color ? <button className={styles.filterChip} onClick={() => applyFilterCommand({ kind: "color", label: labelFilters.color! })}>{bridgeLabelFilterName({ kind: "color", label: labelFilters.color })}<X size={12} /></button> : null}</> : null}
      </div>
      {!isGallery && <button type="button" className={`${adminStyles.primary} ${styles.uploadButton}`} onClick={() => setModal("upload")}><Upload size={15} aria-hidden="true" />사진 올리기</button>}
    </header>}

    <main className={`${bridgeStyles.workspace} ${styles.panes}`} data-gallery-settings-open={gallerySettingsOpen}>
      <aside className={`${bridgeStyles.folderPanel} ${styles.treePane}`}>
        <div className={bridgeStyles.panelTitle}><strong>{isGallery ? "참석자" : isShared ? "검토자" : "고객"}</strong><span>{isShared ? reviewers.length : data.people.length}</span></div>
        <div className={styles.treeControls}>
          <label className={styles.treeSearch}><Search size={13} aria-hidden="true" /><input type="search" value={treeQuery} onChange={(event) => setTreeQuery(event.target.value)} placeholder={isGallery ? "참석자 검색" : "고객 검색"} aria-label={isGallery ? "참석자 검색" : "고객 검색"} /></label>
          {!isGallery && !isShared ? <div className={styles.treeFilters}>{([ ["all", "전체"], ["retouch", "보정 대기"], ["revision", "수정 요청"], ["unsubmitted", "미제출"] ] as const).map(([key, label]) => <button key={key} className={treeFilter === key ? styles.treeFilterActive : ""} onClick={() => setTreeFilter(key)}>{label} <b>{treeFilterCounts[key]}</b></button>)}</div> : null}
        </div>
        <div className={`${bridgeStyles.folderPanelScroll} ${styles.treeScroll}`}><div className={`${bridgeStyles.folderList} ${styles.ownerList}`}>
          {isIndividual ? <div className={showAllSelections ? styles.treeRowActive : styles.treeRow}>
            <button type="button" className={styles.projectFolderButton} aria-current={showAllSelections ? "location" : undefined} onClick={openAllSelections}>
              <FolderOpen size={14} aria-hidden="true" /><strong>전체 선택본</strong><b>{projectSelections.choices.length.toLocaleString()}장</b>
            </button>
          </div> : null}
          {reviewGroupPhotos ? <div className={showReviewGroup ? styles.treeRowActive : styles.treeRow}>
            <button type="button" className={styles.projectFolderButton} aria-current={showReviewGroup ? "location" : undefined} onClick={openReviewGroup}>
              <FolderOpen size={14} aria-hidden="true" /><strong>단체사진</strong><b>{reviewGroupPhotos.length.toLocaleString()}장</b>
            </button>
          </div> : null}
          {folderTree}
          {(isShared ? reviewers : filteredPeople).map((owner) => {
            const ownerId = owner.id;
            const person = !isShared ? owner as PersonSelectAdminPerson : null;
            const reviewer = isShared ? owner as typeof reviewers[number] : null;
            const ownerChoices = person?.choices ?? reviewer?.selection?.items ?? reviewer?.draft?.items ?? [];
            const ownerDeliveries = person?.deliveries ?? data.shared?.deliveries ?? [];
            if (isGallery) return <div key={ownerId} className={node.ownerId === ownerId ? styles.treeRowActive : styles.treeRow}>
              <button type="button" className={styles.ownerButton} onClick={() => selectOwner(ownerId)}>
                <UserRound size={14} /><strong>{person?.display_name}</strong><small>{person?.group_label}</small><b>{ownerDeliveries.length}장</b>
              </button>
            </div>;
            const status = person ? statusForPerson(person) : resolvePersonSelectAdminStatus({ submittedAt: reviewer?.selection?.submitted_at, rawMatched: Boolean(data.event.raw_matched_at), deliveryState: data.event.delivery_state, deliveries: ownerDeliveries });
            const open = expandedOwnerId === ownerId;
            return <div className={styles.treeOwner} key={ownerId}>
              <div className={node.ownerId === ownerId && node.kind === "all" ? styles.treeRowActive : styles.treeRow}>
                <button className={styles.disclosure} aria-label={open ? "접기" : "펼치기"} onClick={() => toggleExpanded(ownerId)}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>
                <button className={styles.ownerButton} onClick={() => selectOwner(ownerId)}><span className={styles.statusDot} style={{ background: STATUS_COLORS[status] }} /><strong>{person?.display_name ?? reviewer?.display_name}</strong><small>{PERSON_SELECT_ADMIN_STATUS_LABELS[status]}</small><b>{ownerDeliveries.length}/{ownerChoices.length}</b></button>
              </div>
              {open ? <div className={styles.virtualFolders}><button className={node.ownerId === ownerId && node.kind === "selected" ? styles.virtualActive : ""} onClick={() => selectNode(ownerId, "selected")}><Folder size={14} /><span>선택본</span><b>{ownerChoices.length}</b></button><button className={node.ownerId === ownerId && node.kind === "deliveries" ? styles.virtualActive : ""} onClick={() => selectNode(ownerId, "deliveries")}><PackageCheck size={14} /><span>보정본</span><b>{ownerDeliveries.length}</b></button></div> : null}
            </div>;
          })}
        </div></div>
        {isGallery ? <div className={styles.groupSection}><strong>공용 사진</strong>
          {PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS
            .filter((kind) => kind !== GALLERY_STAFF_PHOTO_ZONE || gallerySharedByKind.get(kind)?.length)
            .map((kind) => <button type="button" key={kind}
            className={galleryKind === kind ? styles.virtualActive : ""} onClick={() => selectNode(`group:${kind}`, "group", kind)}>
            <FolderOpen size={14} /><span>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind]}</span><b>{gallerySharedByKind.get(kind)?.length ?? 0}</b>
          </button>)}
        </div> : data.groups.length ? <div className={styles.groupSection}><strong>그룹사진</strong>{data.groups.map((group) => <button key={group.label} className={node.kind === "group" && node.groupLabel === group.label ? styles.virtualActive : ""} onClick={() => selectNode(`group:${group.label}`, "group", group.label)}><FolderOpen size={14} /><span>{group.label}</span><b>{group.image_count}</b></button>)}</div> : <div />}
        <label className={bridgeStyles.folderThumbnailGauge}><span>썸네일 크기</span><input type="range" min={MIN_THUMBNAIL_SIZE} max={MAX_THUMBNAIL_SIZE} step={THUMBNAIL_STEP} value={thumbnailSize} onChange={(event) => setThumbnailSize(Number(event.target.value))} /><small>⌘− / ⌘+</small></label>
      </aside>
      <span className={bridgeStyles.paneDivider} aria-hidden="true" />

      <section className={`${bridgeStyles.browserPanel} ${styles.gridPane}`} data-review-group={showReviewGroup} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const names = droppedFileNames(event); if (!showReviewGroup && names.length) void onDeliveryDrop(names); }}>
        <header className={`${bridgeStyles.browserHeader} ${styles.gridHeader}`}><div className={bridgeStyles.browserTitle}><strong title={browserTitle}>{browserTitle}</strong><span>{!isGallery && node.kind === "deliveries" ? `${deliveryPairs.slots.length}개 슬롯` : searchQuery ? `검색 ${filteredPhotos.length.toLocaleString()}장` : childFolders.length && !filteringOriginals ? `폴더 ${childFolders.length}개 · ${(filteredPhotos.length + childFolders.reduce((sum, folder) => sum + folder.totalCount, 0)).toLocaleString()}장` : `${filteredPhotos.length.toLocaleString()}장`}{pickedPhotoIds.length > 1 ? ` · ${pickedPhotoIds.length.toLocaleString()}장 선택` : ""}</span></div><div className={`${bridgeStyles.thumbnailControls} ${styles.sortControls}`}>{isGallery ? filenameSearch : null}<button aria-label="파일명 순서" title="파일명 순서" aria-pressed={sortMode === "filename"} onClick={() => setSortMode("filename")}><ListOrdered size={15} /></button><button aria-label={isGallery ? "폴더·파일 번호 순서" : "촬영 순서"} title={isGallery ? "폴더·파일 번호 순서" : "촬영 순서"} aria-pressed={sortMode === "capture"} onClick={() => setSortMode("capture")}>{isGallery ? <FolderOpen size={15} /> : <Clock3 size={15} />}</button></div></header>
        <div className={`${bridgeStyles.fileArea} ${styles.fileArea}`} ref={marquee.fileAreaRef}
          onPointerDown={(event) => {
            if (canEditMarks && !(event.target instanceof Element && event.target.closest("[data-no-marquee]"))) marquee.handleFileAreaPointerDown(event);
          }}
          onPointerMove={marquee.handleFileAreaPointerMove} onPointerUp={marquee.handleFileAreaPointerUp} onPointerCancel={marquee.handleFileAreaPointerCancel}
          onClickCapture={(event) => {
            if (!marquee.suppressThumbnailClickRef.current) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            if (canEditMarks && event.target instanceof Element && !event.target.closest("[data-bridge-photo-id], [data-no-marquee], button, a, input, select, summary")) clearPicked();
          }}>
          <div ref={marquee.marqueeRef} className={bridgeStyles.selectionMarquee} aria-hidden="true" />
          {folderManifest && !filteringOriginals && <OriginalFolders manifest={folderManifest} current={folderPath} onOpen={(path) => selectFolder(path, personOriginals)} />}
          {!isGallery && !showReviewGroup && rawStatus ? <div className={styles.rawStatus} data-no-marquee>{rawStatus}</div> : null}
          {!isGallery && node.kind === "deliveries" ? <div className={styles.deliveryGrid}>{deliveryPairs.slots.map(({ image, delivery }) => {
            const thumb = imageUrls[image.id]?.thumbnail_url || image.thumbnail_url || imageUrls[image.id]?.image_url;
            return <article key={image.id} data-bridge-photo-id={image.id} tabIndex={-1} className={`${styles.deliverySlot} ${selectedPhotoId === image.id ? styles.photoSelected : ""}`} onClick={() => selectPhoto(image.id)} onDoubleClick={() => openPreview(image.id)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.stopPropagation(); const names = droppedFileNames(event); if (names.length) void onDeliveryDrop(names, image.id); }}>
              <div className={styles.compareThumb}>{thumb ? <img src={thumb} alt={image.original_file_name} /> : <span><ImageIcon /></span>}{delivery?.preview_url ? <img src={delivery.preview_url} alt={delivery.display_name} /> : <div className={styles.waitingSlot}><Upload size={20} /><b>업로드 대기</b><small>여기에 놓기</small></div>}</div>
              <strong title={image.original_file_name}>{compactPersonSelectFilename(image.original_file_name)}</strong>{delivery ? <p>v{delivery.current_version} · {delivery.status === "revision_requested" ? "수정 요청" : delivery.status === "approved" ? "확정" : delivery.status === "revised" ? "수정됨" : "확인 대기"}</p> : <p>선택 원본에 연결된 보정본 없음</p>}
            </article>;
          })}{deliveryPairs.unlinked.map((delivery) => <article key={delivery.id} className={styles.unlinkedDelivery}><div>{delivery.preview_url ? <img src={delivery.preview_url} alt={delivery.display_name} /> : <ImageIcon />}</div><strong>{delivery.display_name}</strong><p>연결 안 됨 · 수동 지정 필요</p></article>)}</div> : <>
            {showAllSelections ? selectionSections.map(({ person, photos, count }) => <section key={person.id} className={styles.galleryPhotoGroup}>
              <h3>{person.display_name} <span>{count.toLocaleString()}장 · {person.submitted_at ? "제출" : "미제출"}</span></h3>
              {photoGrid(photos)}
            </section>) : privateGallerySections.length ? privateGallerySections.map(({ kind, photos, count }) => <section key={kind} className={styles.galleryPhotoGroup}>
              <h3>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind]} <span>{count.toLocaleString()}장</span></h3>
              {photoGrid(photos)}
            </section>) : photoGrid(visiblePhotos)}
            {visibleLimit < filteredPhotos.length ? <button className={styles.loadMore} onClick={() => setVisibleLimit((count) => count + 96)}>더 보기 · {Math.min(96, filteredPhotos.length - visibleLimit)}장</button> : null}
            {!filteredPhotos.length && (filteringOriginals || !childFolders.length) && (isGallery || showReviewGroup || (!imagesLoading && !imagesError)) ? (
              <div className={`${styles.empty} ${needsFirstUpload ? styles.firstUploadEmpty : ""}`}>
                <ImageIcon aria-hidden="true" />
                <strong>{needsFirstUpload ? "아직 올린 사진이 없어요."
                  : hasPhotoFilters ? "조건에 맞는 사진이 없어요."
                  : node.kind === "selected" || showAllSelections ? "아직 선택한 사진이 없어요." : folderPath !== undefined ? "이 폴더에 사진이 없습니다." : "올라온 사진이 없습니다."}</strong>
                {needsFirstUpload ? <span>상단의 사진 올리기에서 원본 폴더를 선택하세요.</span>
                  : !isGallery && hasPhotoFilters ? <span>검색어나 필터를 지워 보세요.</span>
                  : showReviewGroup ? <span>사진 올리기에서 단체사진 폴더를 선택하세요.</span> : null}
              </div>
            ) : null}
            {!isGallery && !showReviewGroup && imagesLoading ? <div className={styles.empty}><ImageIcon /><strong>사진 목록을 불러오고 있어요.</strong></div> : null}
            {!isGallery && !showReviewGroup && imagesError ? <div className={styles.empty}><ImageIcon /><strong>{imagesError}</strong><span>고객을 다시 선택해 주세요.</span></div> : null}
          </>}
        </div>
      </section>
      <span className={bridgeStyles.paneDivider} aria-hidden="true" />

      {gallerySettingsOpen ? <aside id="person-select-gallery-settings" className={styles.gallerySettingsPane} aria-label="행사 설정"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") closeGallerySettings();
        }}>
        {renderSettingsPanel({ onClose: closeGallerySettings, initialStep: modal === "upload" ? "photos" : undefined })}
      </aside> : <aside className={`${bridgeStyles.previewPanel} ${styles.inspector}`} data-review-group={showReviewGroup}>
        <header className={bridgeStyles.previewHeader}><strong>{showReviewGroup ? "공유 정보" : "선택 정보"}</strong><UserRound size={16} aria-hidden="true" /></header>
        {showReviewGroup ? null : <div className={bridgeStyles.previewTabs} role="tablist"><button role="tab" aria-selected={inspectorTab === "customer"} onClick={() => setInspectorTab("customer")}>{isGallery ? "갤러리" : "고객"}</button><button role="tab" aria-selected={inspectorTab === "preview"} onClick={() => setInspectorTab("preview")}>미리보기</button></div>}
        <div className={styles.inspectorScroll}>{showReviewGroup ? <div className={styles.inspectorBody}>
          <div className={styles.inspectorTitle}><FolderOpen aria-hidden="true" /><div><h2>단체사진</h2><p>고객 전원이 같은 링크에서 보고 다운로드할 수 있습니다.</p></div></div>
          <dl className={styles.infoList}><div><dt>올린 사진</dt><dd>{reviewGroupPhotos?.length.toLocaleString()}장</dd></div></dl>
        </div> : isGallery && inspectorTab !== "preview" ? <div className={styles.inspectorBody}>
          <div className={styles.inspectorTitle}><UserRound /><div><h2>{browserTitle}</h2><p>{activePerson?.group_label || (node.kind === "group" ? "모든 참석자에게 공개" : "")}</p></div></div>
          <dl className={styles.infoList}><div><dt>올린 사진</dt><dd>{deliveries.length}장</dd></div><div><dt>공개 상태</dt><dd>{data.event.delivery_published_at ? "공개 중" : "공개 전"}</dd></div></dl>
          {data.event.delivery_published_at && (activePerson || galleryKind === "group") ? <button type="button" className={styles.inspectorEditButton}
            onClick={() => void onDeliveryAction("extend", activePerson?.id)}>원본 보관 기간 30일 연장</button> : null}
        </div> : isGallery && selectedDelivery ? <div className={styles.inspectorBody}>
          <div className={styles.previewCanvas}>{selectedDelivery.preview_url ? <img src={selectedDelivery.preview_url} alt={selectedDelivery.display_name} /> : <ImageIcon />}</div>
          <div className={styles.inspectorTitle}><ImageIcon /><div><h2>{selectedDelivery.display_name}</h2><p>{selectedGalleryKind ? PERSON_SELECT_GALLERY_DISPLAY_LABELS[selectedGalleryKind] : ""}</p></div></div>
          <button type="button" className={styles.deleteButton} onClick={() => void deleteDelivery(selectedDelivery).catch((error) => onMessage(error instanceof Error ? error.message : "사진을 삭제하지 못했습니다."))}><Trash2 size={14} />사진 삭제</button>
        </div> : showAllSelections && inspectorTab === "customer" && !activePerson ? <div className={styles.inspectorBody}>
          <div className={styles.inspectorTitle}><FolderOpen aria-hidden="true" /><div>
            <h2>전체 선택본</h2>
            <p>고객 {projectSelections.ownerCounts.size}명 · {projectSelections.choices.length.toLocaleString()}장</p>
          </div></div>
          <dl className={styles.infoList}>{data.people.map((person) => <div key={person.id}>
            <dt>{person.display_name}</dt>
            <dd>{person.submitted_at ? "제출" : "미제출"} · {projectSelections.ownerCounts.get(person.id) ?? 0}장</dd>
          </div>)}</dl>
          <div className={styles.inspectorSection}>
            <h3>전체 RAW 매칭</h3>
            <p>선택본에 맞는 RAW 파일을 Selected_RAW 폴더 바로 아래에 복사하거나 옮깁니다. 미제출 사진을 포함할지는 실행 전에 선택하세요.</p>
          </div>
        </div> : inspectorTab === "customer"
          ? activePerson ? <PersonInspector onInvite={() => setInvitePersonId(activePerson.id)} person={activePerson} eventSlug={data.event.slug} rawMatchedAt={data.event.raw_matched_at} onOpenPinList={onOpenPinList} onDeliveryAction={onDeliveryAction} /> : selectedReviewer ? <SharedInspector reviewer={selectedReviewer} deliveryCount={deliveries.length} orderOpen={data.event.offers_open === true} /> : <div className={styles.emptyInspector}><UserRound /><span>고객을 선택하세요.</span></div>
          : selectedPhoto ? <><div className={styles.previewCanvas}>{imageUrls[selectedPhoto.id]?.image_url || imageUrls[selectedPhoto.id]?.thumbnail_url || selectedPhoto.thumbnail_url ? <img src={imageUrls[selectedPhoto.id]?.image_url || imageUrls[selectedPhoto.id]?.thumbnail_url || selectedPhoto.thumbnail_url} alt={selectedPhoto.original_file_name} /> : <ImageIcon />}</div><PhotoInspector eventId={eventId} photo={selectedPhoto} choice={selectedChoice} delivery={selectedDelivery} labels={data.event.retouch_options} onDeleteDelivery={deleteDelivery} onReload={onReload} onMessage={onMessage} /></> : <div className={styles.emptyInspector}><ImageIcon /><span>사진을 선택하면 크게 볼 수 있어요.</span></div>}
        </div>
      </aside>}
    </main>

    {!isGallery ? <section className={`${bridgeStyles.actionBar} ${styles.actionBar}`}>
      <ul className={styles.actionSummary} aria-label="진행 현황">
        <li>{isShared ? "검토자" : "고객"} <b>{totalOwners}</b></li>
        <li>제출 <b>{submittedOwnerCount}</b></li>
        <li>보정 대기 <b>{statusCounts.retouch_pending}</b></li>
        <li>수정 요청 <b>{statusCounts.revision_requested}</b></li>
        <li>확정 <b>{statusCounts.approved}</b></li>
        {rawDisabledReason && !rawBusy ? <li className={styles.rawHint} role="status">{rawDisabledReason}</li> : null}
      </ul>
      <div className={`${bridgeStyles.actionTools} ${styles.actionTools}`}>
        <button disabled={rawBusy || (rawDisabled && pickedPhotoIds.length < 2)} title="선택본에 맞는 RAW를 Selected_RAW로 복사하거나 이동" onClick={() => onRawOpen("copy", pickedPhotoIds.length > 1 ? pathsOf(pickedPhotoIds) : undefined)}><Link2 size={13} />{rawBusy ? "실행 중" : isShared ? "RAW 매칭" : "전체 RAW 매칭"}</button>
        <button disabled={rawDisabled} title={rawDisabledReason || (isShared ? "로우 셀렉" : "프로젝트 선택본의 별점과 컬러를 XMP에 기록")} onClick={() => onRawOpen("mark")}><Star size={13} />{isShared ? "로우 셀렉" : "전체 로우 셀렉"}</button>
        <button data-active={data.event.offers_open === true} onClick={() => void onOffersOpenChange(!data.event.offers_open)}><ShoppingBag size={13} />액자·앨범 {data.event.offers_open ? "공개" : "비공개"}</button>
        <button onClick={onOpenSync}><RefreshCw size={13} />동기화 확인</button>
        {!isShared && data.people.length > 0 && <button type="button" onClick={() => setInvitePersonId(activePerson?.id ?? data.people[0].id)}><Mail size={13} />개인별 전달</button>}
        <button onClick={onCopyNotice}><Clipboard size={13} />안내 문구 복사</button>
        <button onClick={() => setModal("settings")}><Settings size={13} />설정</button>
      </div>
    </section> : null}
    <footer className={`${bridgeStyles.shortcutBar} ${styles.shortcutBar}`}><div className={bridgeStyles.shortcutHints}>{canEditMarks ? <><span>0–5 별점 · 6–9 컬러</span><span>X 빼기</span><span>⇧·⌘·드래그 여러 장</span><span>Space 확대</span><span>←→↑↓ 사진 이동</span></> : <><span>←→↑↓ 사진 이동</span><span>Space 확대</span></>}<span>⌥↑↓ {isGallery ? "참석자" : isShared ? "검토자" : "고객"} 이동</span>{!isGallery ? <span>⌥⌘숫자 필터</span> : null}<span>⌘F 검색</span><span>⌘+/− 썸네일</span></div><div className={styles.zoomButtons}><button aria-label="썸네일 축소" onClick={() => setThumbnailSize((value) => Math.max(MIN_THUMBNAIL_SIZE, value - THUMBNAIL_STEP))}><Minus size={13} /></button><span>{thumbnailSize}</span><button aria-label="썸네일 확대" onClick={() => setThumbnailSize((value) => Math.min(MAX_THUMBNAIL_SIZE, value + THUMBNAIL_STEP))}><Plus size={13} /></button></div></footer>
    {invitePersonId && !isShared && !isGallery && <PersonInvitationDialog key={eventId} eventId={eventId} people={data.people}
      initialPersonId={invitePersonId} onClose={() => setInvitePersonId(null)} />}
    {modal && !gallerySettingsOpen ? <div className={styles.modalBackdrop} onClick={() => setModal(null)}>
      <section className={styles.modal} data-gallery={isGallery} role="dialog" aria-modal="true" aria-label={modalTitle} onClick={(event) => event.stopPropagation()}>
        {gallerySetup ? <header className={styles.galleryWizardHeader}>
          <div><strong>{data.event.title}</strong><span>{modalTitle}</span></div>
          <b>{gallerySetup.completedCount} / {GALLERY_SETUP_STEP_COUNT} 완료</b>
          <button type="button" aria-label="닫기" onClick={() => setModal(null)}><X size={19} /></button>
        </header> : <header><div><strong>{modalTitle}</strong><span>{data.event.title}</span></div><button aria-label="닫기" onClick={() => setModal(null)}><X /></button></header>}
        <div className={styles.modalBody}>{showUploadModal ? uploadPanel : renderSettingsPanel()}</div>
      </section>
    </div> : null}
    {photoMenu && menuPhoto ? <OliviaBridgePhotoMenu
      context={{ x: photoMenu.x, y: photoMenu.y, isPhoto: true, photo: { name: menuPhoto.original_file_name }, files: photoMenu.photoIds }}
      onClose={closePhotoMenu} onOpen={() => openPreview(photoMenu.photoId)} rating={menuRating} tools={["raw-match"]} excludeLabel="선택에서 빼기"
      onRating={(value) => markPhotos({ kind: "rating", rating: value as 0 | 1 | 2 | 3 | 4 | 5 }, photoMenu.photoIds)}
      onColor={(label) => markPhotos({ kind: "color", label }, photoMenu.photoIds)}
      onExcluded={() => markPhotos({ kind: "remove" }, photoMenu.photoIds)}
      sendReason={() => rawBusy ? "RAW 작업을 처리하고 있습니다." : undefined}
      onSend={() => onRawOpen("copy", pathsOf(photoMenu.photoIds))}
    /> : null}
    {previewPhoto ? <BridgeFullscreenFrame name={previewDelivery?.display_name ?? previewPhoto.original_file_name} hint={canEditMarks ? "←→ 이동 · 0–5 별점 · 6–9 컬러 · X 빼기 · Space 닫기" : "←→ 사진 이동 · Space 닫기"}
      position={previewIndex + 1} total={navigablePhotoIds.length} rating={ratings[previewPhoto.id] ?? 0} colorLabel={colors[previewPhoto.id]}
      canMovePrevious={previewIndex > 0} canMoveNext={previewIndex >= 0 && previewIndex < navigablePhotoIds.length - 1}
      onMove={(delta) => { rootRef.current?.focus({ preventScroll: true }); movePreview(delta); }} onClose={closePreview}>
      {previewPhotoUrl ? <img src={previewPhotoUrl} alt={previewPhoto.original_file_name} /> : <ImageIcon />}
    </BridgeFullscreenFrame> : null}
  </section>;
}

function PersonInspector({ onInvite, person, eventSlug, rawMatchedAt, onOpenPinList, onDeliveryAction }: {
  person: PersonSelectAdminPerson;
  onInvite: () => void;
  eventSlug: string;
  rawMatchedAt?: string | null;
  onOpenPinList: () => void;
  onDeliveryAction: (action: "reopen" | "extend", personId?: string) => void | Promise<void>;
}) {
  const status = resolvePersonSelectAdminStatus({ submittedAt: person.submitted_at, rawMatched: Boolean(rawMatchedAt), deliveryState: person.delivery_state, deliveries: person.deliveries });
  const retouchLabels = [...new Set(person.choices.flatMap((choice) => choice.retouch_keys))];
  return <div className={styles.inspectorBody}>
    <div className={styles.inspectorTitle}><span className={styles.statusDot} style={{ background: STATUS_COLORS[status] }} /><div><h2>{person.display_name}</h2><p>{PERSON_SELECT_ADMIN_STATUS_LABELS[status]}</p></div></div>
    <dl className={styles.infoList}><div><dt>고객 선택</dt><dd>{person.choices.length}장</dd></div><div><dt>기준 수</dt><dd>{Object.values(person.need_counts).reduce((sum, count) => sum + count, 0)}장</dd></div><div><dt>보정본 진행</dt><dd>{person.delivery_count ?? 0}장</dd></div><div><dt>RAW 매칭</dt><dd>{rawMatchedAt ? formatRelativeTime(rawMatchedAt) : "실행 전"}</dd></div><div><dt>보정 항목</dt><dd>{retouchLabels.length ? `${retouchLabels.length}개` : "기본"}</dd></div></dl>
    {person.choices.some((choice) => choice.memo) ? <section className={styles.inspectorSection}><h3>고객 메모</h3>{person.choices.filter((choice) => choice.memo).map((choice) => <p key={choice.id}>{choice.person_select_images?.original_file_name}<br /><b>{choice.memo}</b></p>)}</section> : null}
    {person.order?.lines.length ? <section className={styles.inspectorSection}><h3>주문 · {formatWon(person.order.total)}</h3>{person.order.lines.map((line, index) => <p key={index}>{line.label}{line.detail ? ` · ${line.detail}` : ""}<b>{line.qty}개 · {formatWon(line.amount)}</b></p>)}</section> : null}
    <div className={styles.inspectorActions}><button type="button" onClick={onInvite}><Mail size={14} />개인별 전달</button><button onClick={() => void navigator.clipboard.writeText(`${location.origin}/pick/${eventSlug}`)}><Clipboard size={14} />링크 복사</button><button onClick={onOpenPinList}><UserRound size={14} />비밀번호</button>{person.delivery_count ? <button onClick={() => void onDeliveryAction("reopen", person.id)}><RefreshCw size={14} />선택 다시 열기</button> : null}</div>
  </div>;
}

function SharedInspector({ reviewer, deliveryCount, orderOpen }: { reviewer: NonNullable<PersonSelectAdminData["shared"]>["reviewers"][number]; deliveryCount: number; orderOpen: boolean }) {
  const selectedCount = reviewer.selection?.items.length ?? reviewer.draft?.selected_count ?? 0;
  return <div className={styles.inspectorBody}><div className={styles.inspectorTitle}><UserRound /><div><h2>{reviewer.display_name}</h2><p>{reviewer.selection ? "최종 제출" : selectedCount ? "선택 중" : "미선택"}</p></div></div><dl className={styles.infoList}><div><dt>선택 사진</dt><dd>{selectedCount}장</dd></div><div><dt>보정본</dt><dd>{deliveryCount}장</dd></div><div><dt>액자·앨범</dt><dd>{orderOpen ? "공개" : "비공개"}</dd></div><div><dt>마지막 저장</dt><dd>{formatRelativeTime(reviewer.server_last_saved_at ?? null)}</dd></div></dl>{reviewer.selection?.customer_memo || reviewer.draft?.customerMemo ? <section className={styles.inspectorSection}><h3>전체 메모</h3><p>{reviewer.selection?.customer_memo || reviewer.draft?.customerMemo}</p></section> : null}</div>;
}

function PhotoInspector({ eventId, photo, choice, delivery, labels, onDeleteDelivery, onReload, onMessage }: {
  eventId: string;
  photo: WorkspacePhoto;
  choice: PersonSelectAdminChoice | PersonSelectSharedSelectionItem | null;
  delivery: PersonSelectAdminDeliveryItem | null;
  labels: { key: string; label: string }[];
  onDeleteDelivery: (delivery: PersonSelectAdminDeliveryItem) => void | Promise<void>;
  onReload: () => Promise<void>;
  onMessage: (message: string) => void;
}) {
  const editableChoice = choice && "retouch_keys" in choice && !isPendingAdminChoice(choice) ? choice : null;
  const labelMap = new Map(labels.map((label) => [label.key, label.label]));
  const memo = choice && "memo" in choice ? choice.memo : "";
  const retouchKeys = choice && "retouch_keys" in choice ? choice.retouch_keys : [];
  const customerRating = choice && "customer_rating" in choice ? choice.customer_rating : null;
  const customerColor = choice && "customer_color_label" in choice ? choice.customer_color_label : null;
  const [editing, setEditing] = useState(false);
  const [editKeys, setEditKeys] = useState<string[]>(retouchKeys);
  const [editMemo, setEditMemo] = useState(memo);
  const [saving, setSaving] = useState(false);
  const retouchKeySignature = retouchKeys.join("\u0000");
  useEffect(() => { setEditing(false); setEditKeys(retouchKeySignature ? retouchKeySignature.split("\u0000") : []); setEditMemo(memo); }, [editableChoice?.id, memo, retouchKeySignature]);

  async function saveChoice() {
    if (!editableChoice) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/person-select/${eventId}/choices/${editableChoice.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ retouch_keys: editKeys, memo: editMemo }) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error || "보정 요청을 저장하지 못했습니다.");
      await onReload();
      setEditing(false);
      onMessage(`${photo.original_file_name} 보정 요청을 저장했습니다.`);
    } catch (error) {
      onMessage(error instanceof Error ? error.message : "보정 요청을 저장하지 못했습니다.");
    } finally { setSaving(false); }
  }

  return <div className={styles.inspectorBody}><div className={styles.inspectorTitle}><ImageIcon /><div><h2>{photo.original_file_name}</h2><p>{photo.source_rel_path}</p></div></div><dl className={styles.infoList}><div><dt>촬영시각</dt><dd>정보 없음</dd></div><div><dt>고객 선택</dt><dd>{choice ? [customerRating ? `★${customerRating}` : "선택", customerColor ? BRIDGE_COLOR_LABELS[customerColor as 6 | 7 | 8 | 9]?.name : ""].filter(Boolean).join(" · ") : "미선택"}</dd></div><div><dt>보정 요청</dt><dd>{retouchKeys.map((key) => labelMap.get(key) ?? key).join(" · ") || "기본"}</dd></div></dl>{editableChoice ? <section className={styles.inspectorSection}><h3>보정 요청·메모</h3>{editing ? <><div className={styles.editChips}>{labels.map((label) => <button key={label.key} className={editKeys.includes(label.key) ? styles.editChipActive : ""} onClick={() => setEditKeys(togglePersonSelectRetouchKey(editKeys, label.key))}>{label.label}</button>)}</div><textarea className={styles.inspectorTextarea} value={editMemo} maxLength={2_000} onChange={(event) => setEditMemo(event.target.value)} /><div className={styles.editActions}><button disabled={saving} onClick={() => setEditing(false)}>취소</button><button className={styles.saveButton} disabled={saving} onClick={() => void saveChoice()}>{saving ? "저장 중" : "관리자 수정 저장"}</button></div></> : <><p>{memo || "메모 없음"}</p><button className={styles.inspectorEditButton} onClick={() => setEditing(true)}>관리자 수정</button></>}</section> : memo ? <section className={styles.inspectorSection}><h3>고객 메모</h3><p>{memo}</p></section> : null}{delivery ? <section className={styles.inspectorSection}><h3>보정본 버전</h3>{delivery.preview_url ? <img className={styles.inspectorPreview} src={delivery.preview_url} alt={delivery.display_name} /> : null}<p>{delivery.display_name}<b>v{delivery.current_version} · {delivery.status}</b></p>{delivery.customer_memo ? <p className={styles.revisionMemo}>{delivery.customer_memo}</p> : null}<div className={styles.versionList}>{(delivery.versions ?? []).map((version) => <span key={version.version}>v{version.version} · {formatRelativeTime(version.uploaded_at)}</span>)}</div><button className={styles.deleteButton} onClick={() => void onDeleteDelivery(delivery)}><Trash2 size={14} />해당 보정본 삭제</button></section> : <section className={styles.inspectorSection}><h3>보정본</h3><p>아직 연결된 보정본이 없습니다.</p></section>}</div>;
}

