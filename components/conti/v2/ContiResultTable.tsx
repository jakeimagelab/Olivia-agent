"use client";

import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Copy, GripVertical, Sparkles, Trash2 } from "lucide-react";
import ContiSceneAddDialog from "@/components/conti/v2/ContiSceneAddDialog";
import type { ContiEditableSceneField, ContiGroupRow, ContiMedia, ContiSceneRow } from "@/components/conti/v2/types";
import type { ContiStudioController } from "@/components/conti/v2/useContiStudio";
import { CONTI_GROUP_COLORS } from "@/lib/conti/departmentTaxonomy";
import { sceneShootingTime } from "@/lib/conti/exportModel";
import { sharedMinutesLabel } from "@/lib/conti/excelColumns";
import { formatShootDay, type ContiShootDay } from "@/lib/conti/shootDays";
import { contiSceneStats } from "@/lib/conti/documentSummary";
import styles from "@/components/conti/v2/ContiV2.module.css";

const COLUMNS = [
  ["No", 102], ["구분", 142], ["장면", 170], ["촬영일", 170], ["촬영시간", 100], ["분", 66],
  ["사진/영상", 100], ["키워드", 140], ["설명", 300], ["장소", 145], ["인물", 185],
  ["환자 역할", 125], ["준비사항 (병원요청)", 240], ["촬영순서", 120], ["비고", 150],
] as const;
const ORIGIN_LABELS = { fixed: "고정", specialty: "진료과 기본", homepage: "홈페이지", excel: "엑셀" } as const;

export default function ContiResultTable({ controller }: { controller: ContiStudioController }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [widths, setWidths] = useState<number[]>(() => COLUMNS.map(([, width]) => width));
  const resizing = useRef<{ index: number; start: number; width: number } | null>(null);
  const document = controller.document;
  const groups = useMemo(() => document?.groups ?? [], [document?.groups]);
  const scenes = useMemo(() => document?.scenes ?? [], [document?.scenes]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function handleDragEnd(event: DragEndEvent) {
    if (event.over && event.active.id !== event.over.id) controller.reorderScenes(String(event.active.id), String(event.over.id));
  }

  function moveFocus(event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, rowIndex: number, field: ContiEditableSceneField) {
    if (event.key === "Tab") {
      const cells = [...(tableRef.current?.querySelectorAll<HTMLElement>("[data-conti-cell='true']") ?? [])];
      const index = cells.indexOf(event.currentTarget);
      const target = cells[index + (event.shiftKey ? -1 : 1)];
      if (target) { event.preventDefault(); target.focus(); }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && event.currentTarget.tagName !== "TEXTAREA") {
      const target = tableRef.current?.querySelector<HTMLElement>(`[data-row='${rowIndex + 1}'][data-field='${field}']`);
      if (target) { event.preventDefault(); target.focus(); }
    }
  }

  if (!document) return null;
  const stats = contiSceneStats(scenes);

  function resizeColumn(index: number, width: number) {
    setWidths((current) => current.map((value, column) => column === index ? Math.max(index === 1 ? 124 : 58, Math.min(640, width)) : value));
  }

  return (
    <section className={styles.tableSection} aria-label="콘티 편집 표">
      <div className={styles.tableViewport}>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <table ref={tableRef} className={styles.resultTable} style={{ width: widths.reduce((sum, width) => sum + width, 0), minWidth: "100%" }}>
            <thead><tr>
              {COLUMNS.map(([label], index) => <th key={label} scope="col" style={{ width: widths[index] }}>
                {label}
                <span className={styles.contiColumnResize} tabIndex={0} role="separator" aria-orientation="vertical" aria-label={`${label} 열 너비`}
                  onPointerDown={(event) => {
                    resizing.current = { index, start: event.clientX, width: widths[index] };
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    const drag = resizing.current;
                    if (drag?.index === index) resizeColumn(index, drag.width + event.clientX - drag.start);
                  }}
                  onLostPointerCapture={() => { resizing.current = null; }}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                    event.preventDefault();
                    resizeColumn(index, widths[index] + (event.key === "ArrowRight" ? 12 : -12));
                  }} />
              </th>)}
            </tr></thead>
            <SortableContext items={scenes.map((scene) => scene.id)} strategy={verticalListSortingStrategy}>
              <tbody>{scenes.map((scene, index) => <Fragment key={scene.id}>
                {scene.repeat_scope === "per_doctor" && !scenes.slice(0, index).some((item) => item.repeat_scope === "per_doctor") ? <tr className={styles.repeatBand}><td colSpan={COLUMNS.length}>의료진 개인 촬영 · × {document.run.doctors?.length || document.run.doctor_count || 1}명 · 타임테이블에서 전개</td></tr> : null}
                <SortableSceneRow
                  key={scene.id}
                  scene={scene}
                  groups={groups}
                  shootDays={document.shootDays ?? []}
                  rowIndex={index}
                  shootingTime={sceneShootingTime(document, controller.schedule, scene.id)}
                  onMoveFocus={moveFocus}
                  onUpdate={controller.updateSceneFields}
                  onUpdateGroup={controller.updateSceneGroup}
                  onUpdateMedia={controller.updateSceneMedia}
                  onUpdateShootDay={controller.updateSceneShootDay}
                  onReviewHospitalEdit={controller.reviewHospitalEdit}
                  onDuplicate={controller.duplicateScene}
                  onDelete={async (sceneId) => { if (window.confirm("이 장면을 삭제할까요?")) await controller.deleteScene(sceneId); }}
                />
              </Fragment>)}</tbody>
            </SortableContext>
          </table>
        </DndContext>
      </div>
      <footer className={styles.tableFooter}>
        <span>총 {scenes.length} Scene · {stats.minutes}분{stats.missingMinutes ? ` · 분 미입력 ${stats.missingMinutes}개` : ""}</span>
        <div className={styles.contiOriginLegend}>{Object.entries(ORIGIN_LABELS).map(([key, label]) => <span key={key}><i data-origin={key} />{label}</span>)}</div>
        <button type="button" onClick={() => setAddDialogOpen(true)}><Sparkles size={14} />장면 추가</button>
      </footer>
      <ContiSceneAddDialog open={addDialogOpen} controller={controller} onClose={() => setAddDialogOpen(false)} />
    </section>
  );
}

function SortableSceneRow({ scene, groups, shootDays, rowIndex, shootingTime, onMoveFocus, onUpdate, onUpdateGroup, onUpdateMedia, onUpdateShootDay, onReviewHospitalEdit, onDuplicate, onDelete }: {
  scene: ContiSceneRow;
  groups: ContiGroupRow[];
  shootDays: ContiShootDay[];
  rowIndex: number;
  shootingTime: string;
  onMoveFocus: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, rowIndex: number, field: ContiEditableSceneField) => void;
  onUpdate: (sceneId: string, fields: Partial<Record<ContiEditableSceneField, string | number | null>>) => void;
  onUpdateGroup: (sceneId: string, groupId: string | null) => void;
  onUpdateMedia: ContiStudioController["updateSceneMedia"];
  onUpdateShootDay: ContiStudioController["updateSceneShootDay"];
  onReviewHospitalEdit: ContiStudioController["reviewHospitalEdit"];
  onDuplicate: (sceneId: string) => Promise<boolean>;
  onDelete: (sceneId: string) => Promise<void>;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: scene.id });
  const style: React.CSSProperties = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.58 : 1, position: "relative", zIndex: isDragging ? 3 : undefined };
  const groupIndex = Math.max(0, groups.findIndex((group) => group.id === scene.group_id));
  const hospitalEdit = scene.hospital_edit;
  const assignedGroup = groups.find((group) => group.id === scene.group_id);
  const origin = scene.field_sources?.origin ?? (scene.field_sources?.scene_code === "excel" ? "excel" : "");
  const originLabel = typeof origin === "string" && Object.hasOwn(ORIGIN_LABELS, origin) ? ORIGIN_LABELS[origin as keyof typeof ORIGIN_LABELS] : "";

  return (
    <tr ref={setNodeRef} style={style}>
      <td className={`${styles.numberColumn} ${hospitalEdit?.fields.some((field) => ["sort", "delete_requested", "created"].includes(field)) ? styles.hospitalEditedCell : ""}`}>
        <div className={styles.sceneCodeCell}>
          <button type="button" className={styles.dragHandle} aria-label={`${scene.name || "장면"} 순서 이동`} {...attributes} {...listeners}><GripVertical size={15} /></button>
          <span>{scene.scene_code || `S${rowIndex + 1}`}</span>
          {originLabel ? <i className={styles.contiOriginDot} data-origin={origin} title={originLabel} aria-label={originLabel} /> : null}
          <div className={styles.rowActions}>
            <button type="button" title="복제" aria-label={`${scene.name} 복제`} onClick={() => void onDuplicate(scene.id)}><Copy size={12} /></button>
            <button type="button" title="삭제" aria-label={`${scene.name} 삭제`} onClick={() => void onDelete(scene.id)}><Trash2 size={12} /></button>
          </div>
        </div>
        {hospitalEdit || scene.delete_requested ? <div className={styles.hospitalReviewActions}>
          {hospitalEdit ? <>
            <span className={styles.hospitalEditBadge}>병원 수정</span>
            <button type="button" className={styles.secondaryAction} aria-label={`${scene.name || "장면"} 병원 수정 확인`} onClick={() => void onReviewHospitalEdit(scene.id, hospitalEdit.through)}>확인</button>
          </> : null}
          {scene.delete_requested ? <span className={styles.hospitalEditBadge}>삭제 요청</span> : null}
        </div> : null}
      </td>
      <td><div className={styles.groupAndShotType}><select className={styles.groupSelect} style={{ "--group-color": assignedGroup?.color || CONTI_GROUP_COLORS[groupIndex % CONTI_GROUP_COLORS.length] } as React.CSSProperties} value={scene.group_id ?? ""} aria-label={`${scene.name || "장면"} 구분`} onChange={(event) => onUpdateGroup(scene.id, event.target.value || null)}>
        <option value="">미지정</option>
        {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></div></td>
      <EditableCell scene={scene} field="name" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <td><select className={styles.contiDaySelect} value={scene.shoot_day_id ?? ""} disabled={!shootDays.length} aria-label={`${scene.scene_code || `S${rowIndex + 1}`} 촬영일`} onChange={(event) => onUpdateShootDay(scene.id, event.target.value || null)}>
        <option value="">미지정</option>
        {shootDays.map((day) => <option key={day.id} value={day.id}>{formatShootDay(day)}</option>)}
      </select></td>
      <EditableCell scene={scene} field="fixed_time_text" displayValue={shootingTime} rowIndex={rowIndex} textarea className={styles.timeCell} onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="minutes" rowIndex={rowIndex} numeric onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <td className={styles.mediaCell}><select aria-label={`${scene.name || "장면"} 사진·영상`} value={scene.media ?? "photo"} onChange={(event) => onUpdateMedia(scene.id, event.target.value as ContiMedia)}><option value="photo">사진</option><option value="video">영상</option><option value="photo_video">사진 + 영상</option><option value="none">없음</option></select></td>
      <EditableCell scene={scene} field="keyword" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="description" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="space_text" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="people_text" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="patient_role_text" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="preparation_text" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <EditableCell scene={scene} field="note" rowIndex={rowIndex} textarea onMoveFocus={onMoveFocus} onUpdate={onUpdate} />
      <td className={styles.excelRemarks}>
        {Object.entries(scene.field_sources?.extra ?? {}).filter(([, value]) => value !== "").map(([label, value]) => (
          <div key={label}><strong>{label}</strong><span>{value}</span></div>
        ))}
        {scene.internal_note ? <div><strong>내부 메모</strong><span>{scene.internal_note}</span></div> : null}
      </td>
    </tr>
  );
}

function EditableCell({ scene, field, rowIndex, textarea, numeric, displayValue, className, onMoveFocus, onUpdate }: {
  scene: ContiSceneRow;
  field: ContiEditableSceneField;
  rowIndex: number;
  textarea?: boolean;
  numeric?: boolean;
  displayValue?: string;
  className?: string;
  onMoveFocus: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, rowIndex: number, field: ContiEditableSceneField) => void;
  onUpdate: (sceneId: string, fields: Partial<Record<ContiEditableSceneField, string | number | null>>) => void;
}) {
  const value = displayValue ?? String(scene[field] ?? "");
  const style = [className, scene.field_sources?.[field] === "blank" ? styles.blankCell : "", scene.hospital_edit?.fields.includes(field) ? styles.hospitalEditedCell : ""].filter(Boolean).join(" ");
  const shared = {
    value,
    "aria-label": `${scene.scene_code || `S${rowIndex + 1}`} ${PLACEHOLDERS[field]}`,
    placeholder: PLACEHOLDERS[field],
    "data-conti-cell": "true",
    "data-row": String(rowIndex),
    "data-field": field,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const raw = event.currentTarget.value;
      if (!numeric) onUpdate(scene.id, { [field]: raw });
      else if (event.currentTarget.validity.valid) onUpdate(scene.id, { [field]: raw.trim() ? Number(raw) : null });
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => onMoveFocus(event, rowIndex, field),
    className: styles.cellInput,
  };
  return <td className={style || undefined}>
    {textarea ? <GrowingContiCell {...shared} />
      : <input {...shared} type={numeric ? "number" : "text"} min={numeric ? 0 : undefined} step={numeric ? 1 : undefined} max={numeric ? 2147483647 : undefined} />}
    {field === "minutes" && scene.minutes == null && scene.field_sources?.minutes_with ? <small className={styles.sharedMinutes}>{sharedMinutesLabel(scene.field_sources.minutes_with)}</small> : null}
  </td>;
}

function GrowingContiCell(props: ComponentPropsWithoutRef<"textarea">) {
  const elementRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    function fit() {
      if (!element || !element.clientWidth) return;
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`;
    }
    fit();
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.value]);
  return <textarea {...props} ref={elementRef} rows={1} className={`${props.className ?? ""} ${styles.contiGrowingCell}`} />;
}

const PLACEHOLDERS: Record<ContiEditableSceneField, string> = {
  name: "장면 이름", space_text: "장소", minutes: "분", fixed_time_text: "촬영시간", keyword: "키워드", description: "촬영 포인트", people_text: "필요 인원", patient_role_text: "환자 역할", preparation_text: "준비사항", note: "촬영순서",
};
